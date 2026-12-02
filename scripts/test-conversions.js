#!/usr/bin/env node
'use strict';
/*
 * 전환(conversion) · GMV — 완전 오프라인.
 *
 * ★ 외부 호출 0회. 쿠팡·운영 Supabase 를 한 번도 부르지 않는다.
 *
 * ★ 여기서 지키는 것은 회계다.
 *     1) 클릭은 절대 구매가 되지 않는다
 *     2) '정상' 은 확정이 아니다
 *     3) 취소는 매출에서 빠진다
 *     4) 일부 provider 만 연결됐으면 전체 GMV 를 숫자로 말하지 않는다
 *     5) API 키가 어떤 출력에도 남지 않는다
 */

const path = require('path');
const Module = require('module');

delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SECRET_KEY;

/* ── 가짜 Supabase ─────────────────────────────────────────────── */
const db = { conversions: [], funnel_events: [] };
let missingColumns = [];

function cmp(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (a == null && b == null) return 0;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

const fakeSupabase = {
  from(table) {
    const filters = [];
    let cols = '*', inserted = null, upserted = null, conflict = '';
    let limitN = null, missing = '';
    const q = {
      select(c) {
        cols = c || '*';
        String(cols).split(',').forEach(x => {
          const n = x.trim();
          if (missingColumns.indexOf(n) > -1 && !missing) missing = n;
        });
        return q;
      },
      insert(r) { inserted = r; return q; },
      upsert(r, o) { upserted = r; conflict = (o && o.onConflict) || ''; return q; },
      eq(c, v) { filters.push(r => String(r[c]) === String(v)); return q; },
      gte(c, v) { filters.push(r => cmp(r[c], v) >= 0); return q; },
      in(c, vs) { filters.push(r => vs.map(String).indexOf(String(r[c])) > -1); return q; },
      order() { return q; },
      limit(n) { limitN = n; return q; },
      then(resolve) {
        if (missing) {
          return resolve({ data: null, error: { message: `column conversions.${missing} does not exist` } });
        }
        if (inserted) { db[table].push(Object.assign({}, inserted)); return resolve({ data: null, error: null }); }
        if (upserted) {
          const keys = conflict.split(',').map(s => s.trim()).filter(Boolean);
          const rows = Array.isArray(upserted) ? upserted : [upserted];
          rows.forEach(row => {
            const i = db[table].findIndex(x => keys.every(k => String(x[k]) === String(row[k])));
            if (i > -1) db[table][i] = Object.assign({}, db[table][i], row);   // 갱신 — 행이 늘지 않는다
            else db[table].push(Object.assign({}, row));
          });
          return resolve({ data: null, error: null });
        }
        let rows = (db[table] || []).filter(r => filters.every(f => f(r)));
        if (limitN != null) rows = rows.slice(0, limitN);
        return resolve({ data: rows.map(r => Object.assign({}, r)), error: null });
      }
    };
    return q;
  },
  rpc() { return Promise.resolve({ data: null, error: null }); }
};

const supabasePath = path.resolve(__dirname, '..', 'api', '_supabase.js');
const realLoad = Module._load;
Module._load = function(request) {
  if (request === './_supabase' || request === '../api/_supabase' || request === supabasePath) return fakeSupabase;
  return realLoad.apply(this, arguments);
};

/* ★ 이 파일은 네트워크를 한 번도 타지 않는다 (test-release SAFE 검사 관례). */
global.fetch = async url => { throw new Error(`오프라인 테스트에서 외부 호출: ${url}`); };

const C = require('../api/_conversion');
const funnel = require('../api/_funnel');

/* ── 도구 ───────────────────────────────────────────────────────── */
let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  [PASS] ${name}${detail ? `  — ${detail}` : ''}`); }
  else { fail++; failures.push(name); console.log(`  [FAIL] ${name}${detail ? `  — ${detail}` : ''}`); }
}
function eq(a, b, name) { ok(a === b, name, a === b ? String(a) : `기대 ${b} / 실제 ${a}`); }
function section(t) { console.log(`\n[${t}]`); }

/*
 * ── fixture 날짜는 «상대» 로 만든다 ───────────────────────────────
 *
 * ★ 여기에 날짜를 못 박으면 테스트가 시한폭탄이 된다.
 *
 *   funnel.report(n) 은 «오늘 기준 n일» 이라는 움직이는 창으로 조회한다
 *   (api/_funnel.js: since = kstToday(now - (n-1)일)). 그런데 7·8·9 절의
 *   fixture 는 order_date/event_date 를 '2026-09-07' 로 못 박아 두었다.
 *   그래서 벽시계가 2026-09-14 를 넘긴 순간 fixture 가 통째로 창 밖으로
 *   나갔고, report() 가 빈 결과를 돌려주면서 회계 단언들이 «제품 버그 없이»
 *   무너졌다 (2026-09-20 실측: 측정 GMV·전체 GMV·클릭 집계 3건 FAIL 뒤
 *   topProducts[0] 이 undefined 라 TypeError).
 *
 *   못 박힌 날짜가 통과하던 동안에도 그 단언들은 «이유가 틀린 채» 통과했다.
 *   창 밖이라 데이터가 0건이면 GMV 는 커버리지와 무관하게 null 이 되므로,
 *   "일부만 연결됐으면 null" 이 정말로 커버리지 때문인지 알 수 없었다.
 *
 * ★ 창을 만드는 쪽과 «같은» kstToday() 를 쓴다. 날짜 경계를 두 군데서 서로
 *   다르게 해석할 자리를 아예 없앤다. scripts/test-price-integrity.js 의
 *   daysAgo() 와 같은 관례다.
 */
const { kstToday } = require('../api/_kst');
function daysAgo(n) { return kstToday(new Date(Date.now() - n * 86400000)); }

const ORDER_DAY   = daysAgo(3);   // 주문한 날
const CANCEL_DAY  = daysAgo(2);   // 주문 다음날 취소
const CONFIRM_DAY = daysAgo(1);   // 주문 이틀 뒤 확정
/*
 * report(7) 의 창 «안». 창은 오늘 포함 7일(since = 6일 전)이므로 1일 전이면
 * 실행 도중 KST 자정을 넘겨도 양쪽으로 여유가 남는다.
 */
const IN_WINDOW   = daysAgo(1);

/** conversions 표에 들어가는 내부 표준 행 하나 (파트너 정규화 이후의 모양). */
const conv = (over) => Object.assign({
  source: 'test-report', external_id: 'TRL-1', order_date: ORDER_DAY,
  product_id: 'PROD-1', mall: '쿠팡', gmv: 50000, commission: 2500, quantity: 1,
  partner: 'test', partner_status: '', status: 'ORDERED', sub_id: 'hotdeal-ab12cd34',
  confirmed_at: null, cancelled_at: null
}, over || {});

const ENV_KEYS = ['COUPANG_ACCESS_KEY', 'COUPANG_SECRET_KEY', 'ANALYTICS_DISABLED'];
const saved = {};
ENV_KEYS.forEach(k => { saved[k] = process.env[k]; delete process.env[k]; });

(async () => {
  console.log('=== SEOSA 전환 · GMV (외부 호출 0회) ===');

  /* ───────────────────────────────────────────────────────────── */
  section('1) 파트너 status → 내부 표준');
  eq(C.canonicalStatus('test', '확정'), 'UNKNOWN', '매핑이 확인되지 않은 파트너는 UNKNOWN');
  eq(C.canonicalStatus('coupang', '확정'), 'UNKNOWN', '★ 쿠팡은 의미 미확인이라 매핑하지 않는다');
  eq(C.countsAsRevenue('CONFIRMED'), true, 'CONFIRMED 만 매출');
  ['ORDERED', 'PENDING', 'CANCELLED', 'UNKNOWN'].forEach(s =>
    eq(C.countsAsRevenue(s), false, `${s} 은 매출이 아니다`));

  section('4) attribution — 개인정보 금지');
  eq(C.attributionToken('hotdeal', 'ab12cd34'), 'hotdeal-ab12cd34', '캠페인 + 난수');
  eq(C.attributionToken('hotdeal'), 'hotdeal', '난수 없으면 캠페인만');
  eq(C.attributionToken('없는캠페인', 'x'), '', '화이트리스트 밖은 빈 값');
  eq(C.attributionToken('hotdeal', 'user@example.com'), 'hotdeal', '★ 이메일은 붙이지 않는다');
  eq(C.safeSubId('a@b.com'), '', '★ 이메일 모양은 저장하지 않는다');
  eq(C.safeSubId('01012345678'), '', '★ 전화번호 모양은 저장하지 않는다');
  eq(C.safeSubId('x'.repeat(60)), '', `${C.SUBID_MAX}자 초과는 버린다`);
  eq(C.safeSubId('hotdeal-ab12'), 'hotdeal-ab12', '정상 토큰은 통과');

  section('5) GMV 회계 — ordered / confirmed / cancelled');
  {
    const s = C.summarize([
      { status: 'CONFIRMED', gmv: 100000, commission: 5000 },
      { status: 'CONFIRMED', gmv: 50000, commission: 2500 },
      { status: 'ORDERED', gmv: 900000, commission: 40000 },
      { status: 'PENDING', gmv: 700000, commission: 30000 },
      { status: 'CANCELLED', gmv: 300000, commission: 15000 },
      { status: 'UNKNOWN', gmv: 999999, commission: 99999 }
    ]);
    eq(s.confirmedGmv, 150000, '★ 확정만 합산');
    eq(s.commissionRevenue, 7500, '★ 확정 건의 수수료만');
    eq(s.cancelledGmv, 300000, '취소는 따로');
    eq(s.orderedGmv, 1600000, '주문/검수중은 따로 (매출 아님)');
    eq(s.byStatus.UNKNOWN, 1, 'UNKNOWN 도 세지만 어느 금액에도 안 들어간다');
    ok(s.confirmedGmv !== s.confirmedGmv + s.cancelledGmv, '★ 취소가 확정에 섞이지 않는다');
    eq(C.summarize([]).confirmedGmv, 0, '빈 입력');
    eq(C.summarize(null).total, 0, 'null 입력');
  }

  section('6) importer 멱등성 · 상태 갱신 · 취소');
  {
    db.conversions.length = 0;
    const { upsert } = require('./import-conversions.js');
    const mk = st => conv({
      status: st,
      confirmed_at: st === 'CONFIRMED' ? CONFIRM_DAY + 'T00:00:00+09:00' : null,
      cancelled_at: st === 'CANCELLED' ? CANCEL_DAY + 'T00:00:00+09:00' : null
    });

    await upsert([mk('ORDERED')]);
    eq(db.conversions.length, 1, '첫 적재 1행');
    eq(db.conversions[0].status, 'ORDERED', '상태 ORDERED');

    await upsert([mk('ORDERED')]);
    eq(db.conversions.length, 1, '★ 같은 전환 재적재해도 행이 늘지 않는다');

    await upsert([mk('PENDING')]);
    eq(db.conversions.length, 1, '행 수 유지');
    eq(db.conversions[0].status, 'PENDING', '상태가 갱신된다');

    await upsert([mk('CONFIRMED')]);
    eq(db.conversions[0].status, 'CONFIRMED', '확정으로 갱신');
    ok(!!db.conversions[0].confirmed_at, 'confirmed_at 채워짐');

    await upsert([mk('CANCELLED')]);
    eq(db.conversions.length, 1, '★ 취소도 새 행이 아니라 갱신');
    eq(db.conversions[0].status, 'CANCELLED', '★ 이전에 확정이었어도 취소로 내려간다');
    eq(C.summarize(db.conversions).confirmedGmv, 0, '★ 취소 뒤 확정 매출 0');

    // 서로 다른 전환은 각각 행이 생긴다
    await upsert([conv({ external_id: 'TRL-2' })]);
    eq(db.conversions.length, 2, '다른 전환은 새 행');
  }

  section('7) 부분 커버리지 — 가장 중요한 회계 방어선');
  {
    db.conversions.length = 0;
    db.funnel_events.length = 0;
    funnel._internal._reset();
    process.env.COUPANG_ACCESS_KEY = 'a'; process.env.COUPANG_SECRET_KEY = 'b';

    // 쿠팡 미검증 → 커버리지 불완전
    let cov = funnel.conversionCoverage();
    eq(cov.byProvider.coupang, 'not_verified', '★ 쿠팡은 not_verified');
    eq(cov.complete, false, '커버리지 불완전');

    // 확정 전환이 있어도 전체 GMV 는 null 이어야 한다
    db.conversions.push({ status: 'CONFIRMED', gmv: 500000, commission: 25000, order_date: IN_WINDOW });
    let rep = await funnel.report(7);
    eq(rep.measuredConfirmedGmv, 500000, '측정된 확정 매출은 숫자로 낸다');
    eq(rep.gmv, null, '★★ 일부만 연결됐으면 전체 GMV 는 null');
    eq(rep.coverageComplete, false, 'coverageComplete false');
    eq(rep.conversionCoverage.coupang, 'not_verified', '응답에 커버리지가 실린다');

    // 연결된 provider 가 하나도 없으면 «전부 연결» 이 아니다
    delete process.env.COUPANG_ACCESS_KEY; delete process.env.COUPANG_SECRET_KEY;
    cov = funnel.conversionCoverage();
    eq(cov.byProvider.coupang, 'inactive', '자격증명 없으면 inactive (트래픽 없음)');
    eq(cov.complete, false, '★ 활성 provider 가 없으면 complete 아님');
    rep = await funnel.report(7);
    eq(rep.gmv, null, '★ 연결된 provider 가 없으면 전체 GMV 는 null');
    process.env.COUPANG_ACCESS_KEY = 'a'; process.env.COUPANG_SECRET_KEY = 'b';
  }

  section('8) 클릭 100개 · 전환 0 → GMV null');
  {
    db.conversions.length = 0;
    db.funnel_events.length = 0;
    funnel._internal._reset();
    for (let i = 0; i < 100; i++) {
      db.funnel_events.push({ event: 'affiliate_click', product_id: 'P1', mall: '쿠팡',
        price: 50000, event_date: IN_WINDOW });
    }
    const rep = await funnel.report(7);
    eq(rep.events.affiliate_click, 100, '클릭 100건 집계');
    eq(rep.gmv, null, '★★ 클릭이 100개여도 GMV 는 null');
    eq(rep.measuredConfirmedGmv, null, '확정 매출 없음 → null (0 아님)');
    eq(rep.conversionsPending, true, '전환 없음을 명시');
    ok(rep.topProducts[0].clicks === 100, '클릭은 클릭으로만 센다');
    ok(!('estimatedGmv' in rep) && !('projectedGmv' in rep), '★ 추정 GMV 필드가 존재하지 않는다');
  }

  section('9) pending only → confirmedGmv 0');
  {
    db.conversions.length = 0;
    db.conversions.push({ status: 'PENDING', gmv: 800000, commission: 40000, order_date: IN_WINDOW });
    db.conversions.push({ status: 'ORDERED', gmv: 200000, commission: 10000, order_date: IN_WINDOW });
    const rep = await funnel.report(7);
    eq(rep.confirmedGmv, 0, '★ 확정이 없으면 0 (주문액을 매출로 세지 않는다)');
    eq(rep.orderedGmv, 1000000, '주문액은 따로 보인다');
    eq(rep.commissionRevenue, 0, '확정 수수료 0');
    eq(rep.gmv, null, '커버리지 불완전이라 전체 GMV 는 여전히 null');
  }

  section('10) 안전 — 클릭 경로가 conversions 를 만들 수 없다');
  {
    db.conversions.length = 0;
    funnel._internal._reset();
    const before = db.conversions.length;
    for (const ev of funnel.FUNNEL_EVENTS) {
      await funnel.track({ event: ev, productId: 'P1', mall: '쿠팡', price: 9999, visitorId: 'abcd1234efgh' });
    }
    eq(db.conversions.length, before, '★★ 모든 퍼널 이벤트를 눌러도 conversions 는 0');
    const src = require('fs').readFileSync(path.resolve(__dirname, '..', 'api', '_funnel.js'), 'utf8');
    ok(!/from\(['"]conversions['"]\)\s*\.\s*(insert|upsert|update|delete)/.test(src),
      '★ _funnel.js 에 conversions 쓰기 코드가 없다');
    const cs = require('fs').readFileSync(path.resolve(__dirname, '..', 'api', '_conversion.js'), 'utf8');
    ok(!/click/i.test(cs.replace(/\/\*[\s\S]*?\*\//g, '')),
      '★ _conversion.js 코드에 click 을 읽는 경로가 없다');
  }

  section('12) 미검증 provider 는 돌지 않는다');
  {
    const { PROVIDERS } = require('./import-conversions.js');
    eq(PROVIDERS.coupang.verified, false, '★ COUPANG_CONVERSION = NOT VERIFIED');
    eq(PROVIDERS.coupang.fetch, null, '★ 쿠팡 fetch 구현 자체가 없다 (추측 금지)');
    eq(PROVIDERS.coupang.normalize, null, '★ 쿠팡 정규화도 없다');
    ok(/NOT VERIFIED/.test(PROVIDERS.coupang.note), '미검증 사유가 코드에 적혀 있다');
  }

  console.log('\n====================================================');
  console.log(`PASS ${pass}  /  FAIL ${fail}`);
  ENV_KEYS.forEach(k => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
  if (fail) { console.log('실패: ' + failures.join(', ')); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
