#!/usr/bin/env node
/*
 * 출시 전 안정화 테스트 — O7(인증 시도 원자성) / LLM 오류 처리 / 마이그레이션 / 안전.
 *
 *   node scripts/test-release.js
 *
 * ── 안전성 ───────────────────────────────────────────────────────────
 * 실제 LLM 호출 0회 /
 * 운영 Supabase 접근 0회 / 메일 발송 0회.
 *
 * LLM 은 fetch 를 가로채 응답을 만들어 넣는다(scripts/_openai-stub.js 가 OpenAI 호출을 잇는다).
 * 여기서 확인하는 것은 "업스트림이 어떤 식으로 실패하든 사용자 쿼터가 손해를 보지 않는가" 뿐이다.
 */
'use strict';

const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');

process.env.AUTH_SECRET = 'test-secret-release';
require('./_openai-stub').install();
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SECRET_KEY;

/* ------------------------------------------------------------------ *
 *  가짜 Supabase
 *
 *  ★ 왜 await 지점을 일부러 두는가 (O7 의 핵심)
 *
 *  동시성 버그는 "읽고 → 판단하고 → 쓰는" 사이에 다른 요청이 끼어들 때 난다.
 *  JS 는 단일 스레드라 그 틈이 await 지점에만 생긴다. 그래서 select 와 update 를
 *  각각 한 틱씩 쉬게 만들어야 실제 DB 왕복과 같은 인터리빙이 재현된다.
 *  그렇게 하지 않으면 잘못된 코드도 테스트를 통과해 버린다.
 *
 *  반대로 rpc 는 "SQL 한 문장" 이므로 틈 없이 처리한다 — Postgres 의
 *  UPDATE ... WHERE 가 행 잠금으로 직렬화하는 것과 같은 성질이다.
 * ------------------------------------------------------------------ */
const tick = () => new Promise(r => setImmediate(r));

const db = {
  subscriptions: [],
  payments: [],
  auth_codes: [],
  ai_usage: []
};
const rpcCalls = [];

function resetDb() {
  db.subscriptions = []; db.payments = []; db.auth_codes = []; db.ai_usage = [];
  rpcCalls.length = 0;
}

function cmpVal(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

const fakeSupabase = {
  from(table) {
    const eqs = [], ins = [], nots = [], ltes = [];
    let sort = null, cap = null, patch = null, mode = '';

    const match = r =>
      eqs.every(([c, v]) => String(r[c]) === String(v))
      && ins.every(([c, vs]) => vs.map(String).indexOf(String(r[c])) > -1)
      && nots.every(([c]) => r[c] !== null && r[c] !== undefined)
      && ltes.every(([c, v]) => cmpVal(r[c], v) <= 0);

    const q = {
      select() { return q; },
      eq(c, v) { eqs.push([c, v]); return q; },
      in(c, vs) { ins.push([c, vs]); return q; },
      not(c) { nots.push([c]); return q; },
      lte(c, v) { ltes.push([c, v]); return q; },
      order(c, o) { sort = { col: c, asc: !o || o.ascending !== false }; return q; },
      limit(n) { cap = n; return q; },
      update(p) { mode = 'update'; patch = p; return q; },
      async maybeSingle() {
        await tick();                       // DB 왕복 — 여기서 다른 요청이 끼어든다
        return { data: (db[table] || []).filter(match)[0] || null, error: null };
      },
      async insert(row) {
        await tick();
        const dup = (db[table] || []).some(r =>
          (row.order_id !== undefined && r.order_id === row.order_id)
          || (row.payment_key !== undefined && r.payment_key === row.payment_key));
        if (dup) return { error: { code: '23505', message: 'duplicate key' } };
        db[table].push(Object.assign({}, row));
        return { error: null };
      },
      async upsert(row, opts) {
        await tick();
        const key = (opts && opts.onConflict) || 'email';
        const i = (db[table] || []).findIndex(r => String(r[key]) === String(row[key]));
        if (i > -1) db[table][i] = Object.assign({}, db[table][i], row);
        else db[table].push(Object.assign({}, row));
        return { error: null };
      },
      async delete() {
        await tick();
        db[table] = (db[table] || []).filter(r => !match(r));
        return { error: null };
      },
      then(resolve, reject) {
        return tick().then(() => {
          let rows = (db[table] || []).filter(match);
          if (mode === 'update') {
            rows.forEach(r => Object.assign(r, patch));
            return { data: rows.map(r => Object.assign({}, r)), error: null };
          }
          if (sort) rows = rows.slice().sort((a, b) => (sort.asc ? 1 : -1) * cmpVal(a[sort.col], b[sort.col]));
          if (cap !== null) rows = rows.slice(0, cap);
          return { data: rows, error: null };
        }).then(resolve, reject);
      }
    };
    // delete() 는 eq() 뒤에 오므로 체이닝을 위해 별도 래핑
    const withDelete = Object.assign(q, {
      delete() {
        return {
          eq(c, v) {
            eqs.push([c, v]);
            return tick().then(() => {
              db[table] = (db[table] || []).filter(r => !match(r));
              return { error: null };
            });
          }
        };
      }
    });
    return withDelete;
  },

  /*
   * RPC = SQL 한 문장. 중간에 await 를 두지 않는다.
   * 이것이 Postgres 의 UPDATE ... WHERE 가 주는 원자성을 흉내 낸 것이다.
   */
  rpc(name, args) {
    rpcCalls.push({ name, args });

    if (name === 'auth_code_attempt') {
      const row = db.auth_codes.find(r => r.email === args.p_email);
      if (!row) return Promise.resolve({ data: [{ allowed: false, matched: false, attempt_count: args.p_max, expired: false }], error: null });
      if ((row.attempts || 0) >= args.p_max) {
        return Promise.resolve({ data: [{ allowed: false, matched: false, attempt_count: row.attempts, expired: false }], error: null });
      }
      row.attempts = (row.attempts || 0) + 1;          // ← 증가와 판정이 한 덩어리
      if (new Date(row.expires_at).getTime() < Date.now()) {
        return Promise.resolve({ data: [{ allowed: false, matched: false, attempt_count: row.attempts, expired: true }], error: null });
      }
      const matched = row.code_hash === args.p_hash;
      if (matched) db.auth_codes = db.auth_codes.filter(r => r.email !== args.p_email);
      return Promise.resolve({ data: [{ allowed: true, matched, attempt_count: row.attempts, expired: false }], error: null });
    }

    if (name === 'ai_quota_reserve') {
      let row = db.ai_usage.find(r => r.email === args.p_email && r.usage_date === args.p_date);
      if (!row) { row = { email: args.p_email, usage_date: args.p_date, used: 0 }; db.ai_usage.push(row); }
      if (row.used >= args.p_limit) return Promise.resolve({ data: [{ allowed: false, used: row.used }], error: null });
      row.used++;
      return Promise.resolve({ data: [{ allowed: true, used: row.used }], error: null });
    }

    if (name === 'ai_quota_release') {
      const row = db.ai_usage.find(r => r.email === args.p_email && r.usage_date === args.p_date);
      if (row && row.used > 0) row.used--;
      return Promise.resolve({ data: null, error: null });
    }

    return Promise.resolve({ data: null, error: null });
  }
};

function inject(rel, exportsObj) {
  const p = require.resolve(path.join(ROOT, rel));
  require.cache[p] = new Module(p, null);
  require.cache[p].filename = p;
  require.cache[p].loaded = true;
  require.cache[p].exports = exportsObj;
}
inject('api/_supabase.js', fakeSupabase);

/* ------------------------------------------------------------------ *
 *  가짜 외부 API (LLM)
 * ------------------------------------------------------------------ */
const ext = {
  /** 'ok' | '402' | '429' | '500' | 'timeout' | 'malformed' */
  aiMode: 'ok',
  aiCalls: 0
};
function resetExt() {
  ext.aiMode = 'ok'; ext.aiCalls = 0;
  /*
   * LLM 응답 캐시를 비운다 (2026-09-02 캐시 기본값 ON 이후 필수).
   *
   * 아래 시나리오들은 업스트림을 일부러 402·429·500·timeout 으로 만들고
   * 사용자에게 오류가 제대로 전달되는지 본다. 캐시가 남아 있으면 앞 시나리오의
   * 성공 응답이 그대로 나와서, 실패를 검사하는 시나리오가 통째로 무력해진다.
   */
  try { require('../api/_llm')._internal._reset(); } catch (e) { /* 없으면 그만 */ }
}

global.fetch = async function (url, opts = {}) {
  const u = String(url);
  const body = opts.body ? JSON.parse(opts.body) : {};
  const json = (status, data) => ({
    ok: status < 400, status,
    json: async () => data,
    text: async () => JSON.stringify(data)
  });

  /* ── OpenRouter ────────────────────────────────────────────────── */
  if (u.indexOf('openrouter.ai') > -1) {
    ext.aiCalls++;
    if (ext.aiMode === 'timeout') {
      const e = new Error('The operation was aborted'); e.name = 'AbortError'; throw e;
    }
    if (ext.aiMode === '402') {
      return json(402, { error: { message: 'Insufficient credits. This account never purchased credits.' } });
    }
    if (ext.aiMode === '429') return json(429, { error: { message: 'Rate limit exceeded' } });
    if (ext.aiMode === '500') return json(500, { error: { message: 'Internal Server Error' } });
    if (ext.aiMode === 'malformed') {
      return { ok: true, status: 200, json: async () => { throw new Error('Unexpected token'); }, text: async () => '<html>' };
    }
    // 분류기 호출과 본답변을 구분한다 (max_tokens 로 판별).
    const isClassifier = body.max_tokens && body.max_tokens <= 32;
    const content = isClassifier ? 'A|' : '안녕하세요. 무엇을 도와드릴까요?';
    return json(200, { choices: [{ message: { content } }] });
  }

  return json(404, { code: 'UNKNOWN', message: u });
};

const auth = require(path.join(ROOT, 'api/_auth.js'));
const aiHandler = require(path.join(ROOT, 'api/ai.js'));
const { kstToday } = require(path.join(ROOT, 'api/_kst.js'));

/* ------------------------------------------------------------------ *
 *  유틸
 * ------------------------------------------------------------------ */
const results = {};
let current = null;
function suite(id, title) {
  current = id;
  results[id] = results[id] || { pass: 0, fail: 0 };
  console.log(`\n${'─'.repeat(66)}\n${id} — ${title}\n${'─'.repeat(66)}`);
}
function check(ok, label, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail !== undefined && detail !== '' ? '  — ' + detail : ''}`);
  ok ? results[current].pass++ : results[current].fail++;
  return ok;
}
function note(m) { console.log(`        ${m}`); }

function mkRes() {
  return {
    code: 200, payload: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.code = c; return this; },
    json(b) { this.payload = b; return this; },
    end() { return this; }
  };
}

/* ================================================================== *
 *  O7 — 인증 코드 시도 원자성
 * ================================================================== */
async function runO7() {
  suite('O7', '인증 코드 — 동시 요청으로 시도 횟수 제한을 우회할 수 없다');

  const EMAIL = 'victim@example.com';
  const RIGHT = '123456';
  const MAX = auth.MAX_ATTEMPTS;

  function seedCode() {
    resetDb();
    db.auth_codes.push({
      email: EMAIL,
      // hashCode 는 내부 함수라 노출되지 않는다. 실제 발급 경로를 그대로 쓴다.
      code_hash: null,
      expires_at: new Date(Date.now() + 10 * 60000).toISOString(),
      attempts: 0,
      created_at: new Date().toISOString()
    });
  }

  /* 실제 해시를 얻으려면 createCode 를 태워야 한다 */
  async function seedRealCode() {
    resetDb();
    const made = await auth.createCode(EMAIL);
    if (!made.ok) throw new Error('코드 발급 실패: ' + made.error);
    return made.code;
  }

  /* O7-1. 정상 동작 확인 */
  {
    const code = await seedRealCode();
    const r = await auth.consumeCode(EMAIL, code);
    check(r.ok === true, '올바른 코드는 통과한다');
    check(db.auth_codes.length === 0, '성공하면 코드를 즉시 폐기한다 ★ (재사용 방지)');
  }

  /* O7-2. 사용한 코드는 다시 쓸 수 없다 */
  {
    const code = await seedRealCode();
    await auth.consumeCode(EMAIL, code);
    const again = await auth.consumeCode(EMAIL, code);
    check(!again.ok, '같은 코드 재사용 거부 ★', again.error);
  }

  /* O7-3. 순차 오입력 — 정확히 MAX 회까지만 시도할 수 있다 */
  {
    await seedRealCode();
    const outcomes = [];
    for (let i = 0; i < MAX + 5; i++) outcomes.push(await auth.consumeCode(EMAIL, '000000'));
    const overLimit = outcomes.filter(o => /초과/.test(o.error || '')).length;
    check(overLimit === 5, `${MAX}회 뒤부터는 "시도 횟수 초과"`, `초과 응답 ${overLimit}건`);
    const row = db.auth_codes.find(r => r.email === EMAIL);
    check(row && row.attempts === MAX, `DB attempts 가 정확히 ${MAX}`, String(row && row.attempts));
  }

  /* O7-4. ★ 동시 10건 — 정확히 MAX 회만 소비되어야 한다 */
  {
    await seedRealCode();
    const N = 10;
    const rs = await Promise.all(
      Array.from({ length: N }, () => auth.consumeCode(EMAIL, '000000')));
    const mismatch = rs.filter(o => /일치하지/.test(o.error || '')).length;
    const blocked = rs.filter(o => /초과/.test(o.error || '')).length;
    const row = db.auth_codes.find(r => r.email === EMAIL);

    check(mismatch === MAX, `동시 ${N}건 중 정확히 ${MAX}건만 시도로 소비된다 ★`, `소비 ${mismatch}건`);
    check(blocked === N - MAX, `나머지 ${N - MAX}건은 차단된다`, `차단 ${blocked}건`);
    check(row && row.attempts === MAX, `최종 DB count 가 정확히 ${MAX} ★`, String(row && row.attempts));
    check(rs.every(o => !o.ok), '동시 요청 중 어느 것도 통과하지 않는다');
  }

  /* O7-5. 동시 요청 중 하나가 정답이어도 시도 상한은 지켜진다 */
  {
    const code = await seedRealCode();
    const attempts = ['000000', '111111', code, '222222', '333333', '444444', '555555'];
    const rs = await Promise.all(attempts.map(c => auth.consumeCode(EMAIL, c)));
    const ok = rs.filter(o => o.ok).length;
    check(ok === 1, '정답 1건만 통과한다 ★', `통과 ${ok}건`);
    check(db.auth_codes.length === 0, '통과 후 코드가 폐기된다');
  }

  /* O7-6. 만료된 코드는 통과하지 않는다 */
  {
    const code = await seedRealCode();
    db.auth_codes[0].expires_at = new Date(Date.now() - 1000).toISOString();
    const r = await auth.consumeCode(EMAIL, code);
    check(!r.ok && /만료/.test(r.error), '만료 코드 거부', r.error);
  }

  /* O7-7. 구현이 원자적 경로를 쓰는지 (정적) */
  {
    const fs = require('fs');
    const src = fs.readFileSync(path.join(ROOT, 'api/_auth.js'), 'utf8');
    check(/rpc\('auth_code_attempt'/.test(src),
      'consumeCode 가 auth_code_attempt RPC 를 쓴다 ★');
    const usedRpc = rpcCalls.some(c => c.name === 'auth_code_attempt');
    check(usedRpc, '실제 호출 경로에서도 RPC 를 탄다', `RPC 호출 ${rpcCalls.filter(c => c.name === 'auth_code_attempt').length}회`);
  }

  /* O7-8. 마이그레이션 전 환경 — 폴백이 동작하되 위험을 로그로 알린다 */
  note('※ RPC 가 없는 환경에서는 예전 방식으로 폴백하며 경고를 남긴다.');
  note('   그 상태는 동시 요청에 취약하므로 마이그레이션 적용이 전제다.');
}

/* ================================================================== *
 *  LLM — 실패 처리와 무제한 정책 (실제 호출 0회)
 * ================================================================== */
async function runAI() {
  suite('AI', '기존 엔진 LLM 실패 처리 — 제품 질문 quota 없음');

  const EMAIL = 'ai@example.com';
  const token = auth.issueToken(EMAIL);
  const today = kstToday();

  function aiReq(question) {
    return {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token },
      query: {},
      body: { question, engine: 'legacy' },
      socket: { remoteAddress: '10.9.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250) }
    };
  }
  const usedNow = () => {
    const r = db.ai_usage.find(x => x.email === EMAIL && x.usage_date === today);
    return r ? r.used : 0;
  };

  async function callAi(mode, question) {
    resetDb(); resetExt();
    ext.aiMode = mode;
    const res = mkRes();
    // «안녕하세요» 에는 이제 LLM 을 부르지 않고 바로 답한다 (_ai-about.js) — LLM 이 필요한 말로 묻는다.
    await aiHandler(aiReq(question || '코덱 차이가 뭐야?'), res);
    return res;
  }

  /* AI-1. 정상 응답 — 제품 질문 quota 없음 */
  {
    const res = await callAi('ok');
    check(res.payload && typeof res.payload.text === 'string' && res.payload.text.length > 0,
      '정상 응답에 본문이 있다', String(res.code));
    check(usedNow() === 0, '제품 질문 quota를 기록하지 않는다', String(usedNow()));
    check(!Object.prototype.hasOwnProperty.call(res.payload, 'usage'), '사용량 payload가 없다');
  }

  /* AI-2. ★ 402 크레딧 부족 */
  {
    const res = await callAi('402');
    check(res.code === 200 && res.payload.degraded === true && /확인되지 않은 내용은 안내하지/.test(res.payload.text || ''),
      '402 에도 확인되지 않은 내용을 배제한 degraded 응답', JSON.stringify({ code: res.code, degraded: res.payload.degraded }));
    check(usedNow() === 0, '제품 quota 기록 없음 ★', String(usedNow()));
    const blob = JSON.stringify(res.payload);
    check(blob.indexOf('Insufficient credits') === -1, '"Insufficient credits" 가 새지 않는다 ★');
    check(blob.indexOf('OpenRouter') === -1, '공급자 이름이 새지 않는다 ★');
    check(blob.indexOf('402') === -1, '업스트림 상태코드가 새지 않는다');
    check(/잠시 후 다시 질문해 주세요/.test(res.payload.text || ''), '사람 말로 다시 질문을 안내한다', res.payload.text);
    check(!Object.prototype.hasOwnProperty.call(res.payload, 'usage'), 'usage payload를 내보내지 않는다');
  }

  /* AI-3. provider 429 */
  {
    const res = await callAi('429');
    check(res.code === 200 && res.payload.degraded === true && /확인되지 않은 내용은 안내하지/.test(res.payload.text || ''),
      '429 에도 확인되지 않은 내용을 배제한 degraded 응답', JSON.stringify({ code: res.code, degraded: res.payload.degraded }));
    check(usedNow() === 0, '제품 quota 기록 없음 ★', String(usedNow()));
    check(JSON.stringify(res.payload).indexOf('Rate limit') === -1, '업스트림 문구가 새지 않는다');
  }

  /* AI-4. 500 — 쿼터 복구 */
  {
    const res = await callAi('500');
    check(res.code === 200 && res.payload.degraded === true && /확인되지 않은 내용은 안내하지/.test(res.payload.text || ''),
      '업스트림 500 에도 확인되지 않은 내용을 배제한 degraded 응답', JSON.stringify({ code: res.code, degraded: res.payload.degraded }));
    check(usedNow() === 0, '제품 quota 기록 없음 ★', String(usedNow()));
  }

  /* AI-5. timeout — 안전한 일반 오류 (쇼핑 데이터가 있으면 결정론 fallback) */
  {
    const res = await callAi('timeout');
    check(res.code === 200 && res.payload.degraded === true && /확인되지 않은 내용은 안내하지/.test(res.payload.text || ''),
      '데이터 없는 timeout → 확인되지 않은 내용을 배제한 degraded 응답', JSON.stringify({ code: res.code, degraded: res.payload.degraded }));
    check(usedNow() === 0, '제품 quota 기록 없음 ★', String(usedNow()));
    check(/시간|다시/.test(res.payload.text || ''), '사람 말로 안내한다', res.payload.text);
  }

  /* AI-6. malformed 응답 — 죽지 않고 쿼터 복구 */
  {
    const res = await callAi('malformed');
    check(res.code === 200 && res.payload.degraded === true && /확인되지 않은 내용은 안내하지/.test(res.payload.text || ''),
      '파싱 불가 응답도 degraded 상태로 처리한다', JSON.stringify({ code: res.code, degraded: res.payload.degraded }));
    check(usedNow() === 0, '제품 quota 기록 없음 ★', String(usedNow()));
  }

  /* AI-7. 과거 사용량 행이 있어도 제품 한도로 차단하지 않는다 */
  {
    resetDb(); resetExt();
    db.ai_usage.push({ email: EMAIL, usage_date: today, used: 999999 });
    const res = mkRes();
    await aiHandler(aiReq('코덱 차이가 뭐야?'), res);
    check(res.code === 200, '과거 ai_usage 값과 무관하게 정상 응답', String(res.code));
    check(ext.aiCalls === 1, '정상 요청은 무료 LLM을 호출한다 ★', `${ext.aiCalls}회`);
    check(!res.payload.upgradeRequired, 'AI 횟수 때문에 PRO 업그레이드를 요구하지 않는다');
  }

  /*
   * AI-8. 비로그인 — 게스트도 무료 LLM(200), 제품 quota 없음
   *
   * 토큰이 아예 없으면 기본 컨텍스트로 :free 모델 체인을 사용한다.
   * 토큰이 "있는데 틀린" 경우는 여전히 401 이다 (재인증 안내).
   */
  {
    resetDb(); resetExt();
    const res = mkRes();
    await aiHandler({ method: 'POST', headers: {}, query: {}, body: { question: '코덱 차이가 뭐야?', engine: 'legacy' }, socket: { remoteAddress: '10.9.1.1' } }, res);
    check(res.code === 200, '토큰 없음 → 200 게스트 응답', String(res.code));
    check(res.payload && res.payload.guest === true, '응답에 guest:true 가 실린다');
    check(ext.aiCalls >= 1, '게스트도 무료 LLM을 호출한다 ★', `${ext.aiCalls}회`);
    check(usedNow() === 0, '게스트는 쿼터를 쓰지 않는다 ★', String(usedNow()));
  }
  {
    resetDb(); resetExt();
    const res = mkRes();
    await aiHandler({ method: 'POST', headers: { authorization: 'Bearer v1.bad.token' }, query: {}, body: { question: '안녕' }, socket: { remoteAddress: '10.9.1.2' } }, res);
    check(res.code === 401, '틀린 토큰 → 401 (게스트로 떨어뜨리지 않는다) ★', String(res.code));
    check(ext.aiCalls === 0, '틀린 토큰으로도 요금이 나가지 않는다');
  }

  /* AI-9. 빈 질문 — 쿼터를 깎지 않는다 */
  {
    resetDb(); resetExt();
    const res = mkRes();
    await aiHandler(aiReq('   '), res);
    check(res.code === 400, '빈 질문 → 400', String(res.code));
    check(usedNow() === 0, '사용자 잘못이 아닌 입력 오류로 쿼터를 깎지 않는다 ★', String(usedNow()));
    check(ext.aiCalls === 0, '업스트림 호출 없음');
  }

  note('※ OpenRouter 크레딧 부족(402)은 코드 문제가 아니다. 위 테스트가 확인하는 것은');
  note('   "크레딧이 없어도 사용자 쿼터가 손해를 보지 않는가" 뿐이다.');
}


/* ================================================================== *
 *  MIG — 마이그레이션 미적용 상태에서의 동작
 *
 *  ★ 이건 가상의 상황이 아니라 지금 운영 상태다.
 *
 *  2026-08-24 확인: subscriptions.last_renew_at / renew_failures 없음,
 *  auth_code_attempt() RPC 없음, price_drop_top 뷰 미적용.
 *  코드는 이미 배포될 수 있으므로, 스키마가 따라오기 전 구간에서
 *  "조용히 잘못되는" 것이 하나도 없어야 한다.
 *
 *  각 항목이 답하는 질문은 하나다 — 못 하는 것과 틀리게 하는 것을 구분하는가.
 * ================================================================== */
async function runLite() {
  suite('LITE', '기본 Lite 엔진 — 실제 호출 없이 장애 시 안전·게스트·쿼터 확인');
  const saved = process.env.AI_LITE_ENABLED;
  process.env.AI_LITE_ENABLED = '1';
  try {
    const token = auth.issueToken('lite@example.com');
    const request = async (mode, question, headers = {}, extra = {}) => {
      resetDb(); resetExt(); ext.aiMode = mode;
      const res = mkRes();
      await aiHandler({ method: 'POST', headers, query: {}, body: { question, ...extra },
        socket: { remoteAddress: '10.8.' + Math.floor(Math.random()*250) + '.' + Math.floor(Math.random()*250) } }, res);
      return res;
    };
    for (const mode of ['402', '429', '500', 'timeout', 'malformed']) {
      const res = await request(mode, '코덱 차이가 뭐야?', { authorization: 'Bearer ' + token });
      const out = res.payload || {}, blob = JSON.stringify(out);
      check(res.code === 200 && out.engine === 'lite' && out.degraded === true && !out.items.length &&
        /지금은 답하기 어려워요.*잠시 뒤 다시 물어봐 주세요/.test(out.text || ''),
        'Lite ' + mode + ' — 확인되지 않은 답·상품 대신 재시도 안내', JSON.stringify({ code: res.code, text: out.text, degraded: out.degraded }));
      check(!/Insufficient credits|OpenRouter|Rate limit exceeded|Internal Server Error/.test(blob), '상위 공급자 오류가 노출되지 않는다 — ' + mode);
      check(!db.ai_usage.length && !Object.hasOwn(out, 'usage'), '사용량을 차감하거나 공개하지 않는다 — ' + mode);
    }
    const guest = await request('ok', '코덱 차이가 뭐야?');
    check(guest.code === 200 && guest.payload.engine === 'lite' && guest.payload.guest === true, '기본 Lite 비로그인 응답에 guest:true');
    const greeting = await request('timeout', '안녕하세요');
    check(greeting.code === 200 && greeting.payload.guest === true && greeting.payload.degraded !== true && ext.aiCalls === 0, '의도적으로 모델을 부르지 않는 인사는 장애가 아니다');
    const AC = require('../api/_aicontext');
    const ref = AC.createRecommendationRef({productId:'7001',vendorItemId:'V-BLACK',mallId:'쿠팡'});
    const remembered = await request('timeout', '고마워', {}, {prevTopRef:ref});
    check(!!ref && remembered.payload.topRecommendationRef === ref && !remembered.payload.items.length,
      '새 상품 카드가 없는 답에서도 유효한 이전 상품 참조를 그대로 유지한다');
    const forged = await request('timeout', '고마워', {}, {prevTopRef:ref + 'forged'});
    check(!forged.payload.topRecommendationRef, '서명이 틀린 이전 상품 참조는 응답에 복사하지 않는다');
    const invalid = await request('ok', '코덱 차이가 뭐야?', {authorization:'Bearer v1.bad.token'});
    check(invalid.code === 401 && ext.aiCalls === 0, '잘못된 서명 토큰은 Lite에서도 모델 호출 전에 거부한다');
  } finally {
    if (saved === undefined) delete process.env.AI_LITE_ENABLED;
    else process.env.AI_LITE_ENABLED = saved;
  }
}

async function runMIG() {
  suite('MIG', '마이그레이션 미적용 구간 — 못 하더라도 틀리지는 않는다');

  /* ── 3) 인증: RPC 가 없으면 폴백하되 한도는 그대로 지킨다 ── */
  {
    resetDb(); resetExt();
    const realRpc = fakeSupabase.rpc;
    fakeSupabase.rpc = function (name, args) {
      if (name === 'auth_code_attempt') {
        return Promise.resolve({
          data: null,
          error: { message: 'Could not find the function public.auth_code_attempt' }
        });
      }
      return realRpc.call(fakeSupabase, name, args);
    };

    // 폴백 플래그는 모듈 내부 상태다. 새로 로드해 깨끗한 상태에서 시작한다.
    const authPath = require.resolve(path.join(ROOT, 'api/_auth.js'));
    delete require.cache[authPath];
    const auth2 = require(authPath);

    const EMAIL = 'fallback@example.com';
    const made = await auth2.createCode(EMAIL);
    check(made.ok, '폴백 환경에서도 코드 발급은 된다');

    const wrong = [];
    for (let i = 0; i < auth2.MAX_ATTEMPTS + 3; i++) {
      wrong.push(await auth2.consumeCode(EMAIL, '000000'));
    }
    /*
     * 메시지로 세지 않는다. 폴백은 한도에 닿는 순간 코드 행을 지우므로
     * 그 뒤로는 "초과" 가 아니라 "먼저 코드를 요청해 주세요" 가 돌아온다.
     * RPC 경로는 행을 남겨 "초과" 를 계속 준다. 문구는 갈리지만 지켜야 할
     * 성질은 하나다 — 시도로 소비되는 횟수가 정확히 MAX 이고, 그 뒤로는
     * 어떤 요청도 통과하지 못한다.
     */
    const consumed = wrong.filter(o => /일치하지/.test(o.error || '')).length;
    check(consumed === auth2.MAX_ATTEMPTS,
      `폴백에서도 시도로 소비되는 횟수는 정확히 ${auth2.MAX_ATTEMPTS}회`, `소비 ${consumed}건`);
    check(wrong.every(o => !o.ok), '한도 이후 어떤 요청도 통과하지 않는다 ★');

    // 올바른 코드도 통과해야 한다 (기능이 죽지 않았는지)
    const made2 = await auth2.createCode('fallback2@example.com');
    const okr = await auth2.consumeCode('fallback2@example.com', made2.code);
    check(okr.ok === true, '폴백에서도 올바른 코드는 통과한다 ★ (로그인이 막히지 않는다)');

    fakeSupabase.rpc = realRpc;
    delete require.cache[authPath];
    require(authPath);   // 다른 스위트를 위해 정상 상태로 되돌린다
  }

  /* ── 5) 뷰 미적용 구간에서도 틀린 가격이 노출되지 않는다 ── */
  {
    /*
     * 옛 뷰는 고아 이력을 title/link NULL 로 올린다. 그 행이 사용자에게
     * 새어 나가지 않는 근거는 노출 단계의 plausibleDrop 이다 — 뷰를 아직
     * 못 바꾼 상태에서도 이 방어가 유효한지 확인한다.
     */
    const { plausibleDrop } = require(path.join(ROOT, 'api/_price.js'));
    const orphanRows = [
      { product_id: '500', mall: '네이버', title: null, link: null, current_price: 40000, prev_price: 80000, drop_pct: 50 },
      { product_id: '삼성 갤럭시 핏3', mall: '쿠팡', title: null, link: null, current_price: 30000, prev_price: 50000, drop_pct: 40 },
      { product_id: '600', mall: '쿠팡', title: '정상', link: null, current_price: 30000, prev_price: 50000, drop_pct: 40 }
    ];
    check(orphanRows.every(r => plausibleDrop(r) === false),
      '뷰 미적용 상태에서도 고아 행은 노출되지 않는다 ★',
      `통과 ${orphanRows.filter(plausibleDrop).length}행`);
  }

  note('※ 위 항목은 "마이그레이션 없이도 괜찮다" 는 뜻이 아니다.');
  note('   자동결제는 돌지 않고, 인증 시도 제한은 동시 요청에 취약한 상태로 남는다.');
  note('   확인한 것은 "그 구간에서 조용히 틀리지는 않는다" 뿐이다.');
}


/* ================================================================== *
 *  SAFE — 테스트가 돈을 쓰거나 운영 데이터를 망가뜨리지 않는가
 *
 *  ★ 이 검사는 테스트 스위트 안에 있어야 한다.
 *
 *  "실제 결제 호출 금지 / 실제 OpenRouter 호출 금지 / 운영 DB 파괴 금지" 는
 *  사람이 매번 기억해서 지키는 규칙이 아니라 자동으로 깨져야 하는 규칙이다.
 *  누군가 나중에 스위트를 하나 추가하면서 mock 을 빠뜨리면, 그 순간 npm test 가
 *  진짜 카드와 진짜 크레딧을 쓴다. 그때 알아채는 방법이 지금은 없다.
 *
 *  아래는 npm test / test:all 체인에 들어가는 파일만 검사한다.
 * ================================================================== */
async function runSAFE() {
  suite('SAFE', '테스트 체인이 실제 요금·운영 데이터를 건드리지 않는가');

  const fs = require('fs');

  /** package.json 의 test / test:all 체인에 실제로 들어가는 스크립트. */
  function chainScripts() {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const seen = new Set();
    const expand = (name, depth) => {
      if (depth > 5) return;
      const cmd = (pkg.scripts || {})[name] || '';
      cmd.split('&&').forEach(part => {
        const m = /node\s+scripts\/([\w.-]+)\.js/.exec(part.trim());
        if (m) { seen.add(m[1]); return; }
        const nm = /npm\s+(?:run\s+)?([\w:]+)/.exec(part.trim());
        if (nm) expand(nm[1] === 'test' ? 'test' : nm[1], depth + 1);
      });
    };
    expand('test:all', 0);
    return [...seen];
  }

  const scripts = chainScripts();
  check(scripts.length >= 8, 'test:all 체인의 스크립트를 찾았다', scripts.join(', '));

  /** 주석을 벗긴다 — 설명문에 적힌 URL 을 호출로 오인하지 않기 위해. */
  const strip = s => s
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

  const offenders = { paid: [], db: [], coupang: [] };

  for (const name of scripts) {
    const p = path.join(ROOT, 'scripts', name + '.js');
    if (!fs.existsSync(p)) { check(false, `${name}.js 존재`); continue; }
    const src = strip(fs.readFileSync(p, 'utf8'));

    // vm 격리 테스트는 VM 전용 fetch가 예외를 던져 외부 요청을 차단한다.
    const mocksFetch = /global\.fetch\s*=/.test(src)
      || (/vm\.runInNewContext/.test(src) && /fetch\s*\(\s*\)\s*\{\s*throw\s+new\s+Error/.test(src));
    /*
     * "실제 호출" 의 판정은 URL 문자열이 아니라 fetch 호출이다.
     * scripts/test-ai-monetization.js 는 api/ai.js 소스에서 호출 순서를
     * 정적으로 검사하느라 OpenRouter URL 을 문자열로 들고 있을 뿐, fetch 를
     * 한 번도 부르지 않는다. 문자열만 보면 그런 파일이 전부 오탐이 된다.
     */
    const callsFetch = /(^|[^.\w])fetch\s*\(/.test(src);
    if (callsFetch && !mocksFetch) offenders.paid.push(name);

    // 운영 Supabase 로 나가는 경로: _supabase 를 require 하면서 가짜를 심지 않음
    const usesSupabase = /require\((['"])\.\.\/api\/_supabase\1\)/.test(src);
    const mocksSupabase = /require\.cache\[[^\]]*_supabase/.test(src)
      || /supabasePath/.test(src)
      || /inject\((['"])api\/_supabase\.js\1/.test(src);
    if (usesSupabase && !mocksSupabase) offenders.db.push(name);

    // 진짜 쿠팡 호스트를 그대로 두고 검색을 부르는가
    const realCoupangHost = /COUPANG_API_HOST\s*=\s*['"]https:\/\/api-gateway/.test(src);
    if (realCoupangHost) offenders.coupang.push(name);
  }

  check(offenders.paid.length === 0,
    '체인 안에 실제 fetch 를 mock 없이 부르는 테스트가 없다 ★ (유료 API 방지)',
    offenders.paid.join(', '));
  check(offenders.db.length === 0,
    '체인 안에 운영 Supabase 를 그대로 쓰는 테스트가 없다 ★',
    offenders.db.join(', '));
  check(offenders.coupang.length === 0,
    '체인 안에 진짜 쿠팡 호스트를 쓰는 테스트가 없다 ★',
    offenders.coupang.join(', '));

  /* 유료 호출을 하는 스크립트는 체인 밖에 있어야 한다. */
  {
    const paidScripts = ['test-intent', 'test-ai-e2e', 'test-e2e'];
    const leaked = paidScripts.filter(s => scripts.indexOf(s) > -1);
    check(leaked.length === 0,
      '실제 외부 호출 스크립트가 체인에 들어와 있지 않다 ★',
      leaked.length ? leaked.join(', ') : 'test-intent / test-ai-e2e / test-e2e 모두 체인 밖');
  }

  /* 운영 DB 를 지우는 문장이 체인 안에 없어야 한다. */
  {
    const destructive = [];
    for (const name of scripts) {
      const p = path.join(ROOT, 'scripts', name + '.js');
      if (!fs.existsSync(p)) continue;
      const src = strip(fs.readFileSync(p, 'utf8'));
      if (/\.delete\(\)/.test(src) && !/require\.cache|inject\(/.test(src)) destructive.push(name);
    }
    check(destructive.length === 0,
      '체인 안에 가짜 DB 없이 delete 를 부르는 테스트가 없다 ★',
      destructive.join(', '));
  }

  note('※ npm test / npm run test:all 에서 실제로 나가는 네트워크 호출은 0건이다.');
  note('   test-intent / test-ai-e2e / test-e2e 는 의도적으로 체인 밖에 둔다.');
}

/* ------------------------------------------------------------------ *
 *  실행
 * ------------------------------------------------------------------ */
(async () => {
  await runO7();
  await runAI();
  await runLite();
  await runMIG();
  await runSAFE();

  const order = ['O7', 'AI', 'LITE', 'MIG', 'SAFE'];
  let pass = 0, fail = 0;
  console.log('\n' + '='.repeat(66));
  console.log('출시 전 안정화 테스트 요약');
  console.log('='.repeat(66));
  order.forEach(id => {
    const r = results[id] || { pass: 0, fail: 0 };
    pass += r.pass; fail += r.fail;
    console.log(`  ${id}  ${r.fail ? 'FAIL' : 'PASS'}   ${r.pass} pass / ${r.fail} fail`);
  });
  console.log('-'.repeat(66));
  console.log(`  합계  ${pass} PASS / ${fail} FAIL\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('\n오류:', e && e.stack || e); process.exit(1); });
