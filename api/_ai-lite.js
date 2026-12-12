'use strict';
/*
 * AI lite 엔진 — «코드는 앞뒤만, 가운데는 AI» (2026-12-06, AI 단순화 1단계).
 *
 *   [코드] 질문 → 쿠팡 검색 + 가격 기록·판정 붙이기 (+ 화면 상품 서버 검증)
 *      ↓
 *   [AI]  이해·비교·추천·설명 — 규칙 없이 모델에게 맡긴다
 *      ↓
 *   [코드] 사실 확인: 고른 상품이 준 목록에 있나 · 금액이 데이터에 있나 · 링크는 서버 값만
 *
 * 기존 api/ai.js(7천 줄 규칙 엔진)는 그대로 두고 옆에 둔다. AI_LITE_ENABLED=1 이고
 * 요청이 engine:'lite' 일 때만 탄다 — 운영 기본값은 꺼짐. 비교 평가 뒤에 넓힌다.
 *
 * 틀리면 안 되는 세 가지만 코드가 지킨다.
 *   1) 가격 — 답변의 원 단위 금액은 상품 데이터·사용자 질문에 있는 값만. 아니면 AI 문장을 버린다.
 *   2) 상품 — 카드는 서버가 찾은 목록에서만. 모델이 지어낸 번호는 버린다.
 *   3) 링크 — 카드 링크는 toCard(_affiliate)가 만든 값만. 답변 속 URL 은 지운다.
 */

const MAX_PRODUCTS = 8;
const MAX_CARDS = 4;
const MAX_HISTORY_TURNS = 6;
const PLAN_TOKENS = 200;
const ANSWER_TOKENS = 900;
const PLAN_MS = 8000;
const ANSWER_MS = 25000;
const SEARCH_MS = 9000;

function enabled(env = process.env) {
  return env.AI_LITE_ENABLED === '1';
}

/** 이 요청을 lite 로 보낼까. 1단계는 명시 요청만 — 사용자 일부 자동 배정은 2단계. */
function shouldUse(body, env = process.env) {
  return enabled(env) && !!body && body.engine === 'lite';
}

function legacy() { return require('./ai')._internal; }

const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const won = n => Number(n).toLocaleString('ko-KR') + '원';
const num = v => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };

/* ── Structured Output 스키마 ──────────────────────────────────── */

/** plan() 용 JSON 스키마 — 검색 계획을 구조화된 JSON 으로 받는다. */
const PLAN_SCHEMA = {
  name: 'search_plan',
  schema: {
    type: 'object',
    properties: {
      search: { type: 'boolean' },
      query: { type: 'string' },
      maxPrice: { type: ['number', 'null'] },
      minPrice: { type: ['number', 'null'] }
    },
    required: ['search', 'query', 'maxPrice', 'minPrice'],
    additionalProperties: false
  }
};

/** answer() 용 JSON 스키마 — 답변과 추천 상품을 구조화된 JSON 으로 받는다. */
const ANSWER_SCHEMA = {
  name: 'shopping_answer',
  schema: {
    type: 'object',
    properties: {
      text: { type: 'string' },
      picks: { type: 'array', items: { type: 'string' } }
    },
    required: ['text', 'picks'],
    additionalProperties: false
  }
};

/* ── 모델 출력 읽기 ────────────────────────────────────────────── */

/** Structured Output 의 JSON 을 파싱. 실패 시 자유 텍스트 fallback 도 시도. */
function parseJson(text) {
  const s = String(text || '');
  // structured output 이면 텍스트 전체가 JSON
  try { return JSON.parse(s); } catch (_) { /* fallback */ }
  // 모델이 JSON 앞뒤에 말을 붙여도 첫 객체만 읽는다. 못 읽으면 null.
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch (_) { return null; }
}

/** 답변 본문의 [P3] 들 — picks 가 비었을 때 카드 후보로 쓴다. */
function refsIn(text) {
  const out = [];
  String(text || '').replace(/\[?P([1-9])\]?/g, (_m, d) => { const r = 'P' + d; if (!out.includes(r)) out.push(r); return _m; });
  return out;
}

/* ── 1) 검색 계획 (AI) ─────────────────────────────────────────── */

const PLAN_SYSTEM = [
  '너는 쇼핑 도우미의 검색 계획 담당이다. 대화와 사용자의 마지막 메시지를 읽고 JSON 하나만 출력한다.',
  '{"search": true|false, "query": "쿠팡 검색어", "maxPrice": 숫자|null, "minPrice": 숫자|null}',
  '- 상품을 찾거나·추천·비교·가격·최저가를 묻는 새 질문이면 search=true. query 는 짧은 한국어 상품 검색어(브랜드·모델·종류).',
  '- 화면에 이미 나온 상품에 대한 후속 질문("그중", "첫 번째 거", "아까 그거")이면 search=false.',
  '- 쇼핑과 무관한 잡담·일반 지식 질문이면 search=false.',
  '- 예산은 사용자가 말한 금액만 원 단위 정수로. 말하지 않았으면 null.'
].join('\n');

async function plan(question, history, hasContext, deps) {
  const fallback = { search: !hasContext, query: clean(question, 60), maxPrice: null, minPrice: null, planned: false };
  const r = await deps.chat({
    role: 'classify',
    messages: [{ role: 'system', content: PLAN_SYSTEM }, ...history,
      { role: 'user', content: question }],
    maxTokens: PLAN_TOKENS, temperature: 0, perCallMs: PLAN_MS, budgetMs: PLAN_MS,
    jsonSchema: PLAN_SCHEMA
  });
  const j = r && r.ok ? parseJson(r.text) : null;
  if (!j || typeof j.search !== 'boolean') return fallback;
  const query = clean(j.query, 60);
  return {
    search: j.search && !!query,
    query: query || fallback.query,
    maxPrice: num(j.maxPrice) || null,
    minPrice: num(j.minPrice) || null,
    planned: true
  };
}

/* ── 2) 상품 데이터 (코드) ─────────────────────────────────────── */

/** 모델에게 보여 줄 한 상품. 숫자는 전부 서버 값이다 — 모델은 이 값만 말할 수 있다. */
function productLine(ref, it, today, deps) {
  const o = { ref, title: clean(it.title, 120), price: num(it.price) };
  if (num(it.listPrice) > o.price) { o.listPrice = num(it.listPrice); o.discountPct = num(it.discountPct); }
  const h = it.hist;
  if (h && num(h.low)) {
    o.history = {
      records: num(h.count), low: num(h.low), lowDate: h.lowDate || undefined,
      high: num(h.high) || undefined, avg30: num(h.avg30) || undefined,
      trendPct: Number.isFinite(Number(h.trendPct)) ? Number(h.trendPct) : undefined
    };
    try {
      const d = deps.dealOf(h, o.price, today);
      if (d && d.verdict && d.verdict !== 'UNKNOWN') o.verdict = { label: d.label, reasons: (d.reasons || []).slice(0, 2) };
    } catch (_) { /* 판정 없이 */ }
  }
  if (it.trust && it.trust.label) o.trust = clean(it.trust.label, 40);
  return o;
}

/*
 * 글 속 원 단위 금액. «289,000원» 뿐 아니라 «29만원» «10만 원대» «3만 5천원» «5천원» 도 읽는다
 * (기존 unverifiedWon 은 숫자+원 꼴만 본다 — «보통 10만원쯤» 같은 지어낸 시세가 빠져나간다).
 */
function wonAmounts(text) {
  const out = [];
  const s = String(text || '');
  const push = n => { n = Math.round(n); if (n > 0 && !out.includes(n)) out.push(n); };
  const MAN = /(\d+(?:\.\d+)?)\s*만\s*(?:(\d+)\s*천\s*)?(?=원|\s*원|대|\s*원대)/g;
  let m;
  while ((m = MAN.exec(s))) push(Number(m[1]) * 10000 + (m[2] ? Number(m[2]) * 1000 : 0));
  const CHEON = /(?<![\d만])\s?(\d[\d,]*)\s*천\s*원/g;
  while ((m = CHEON.exec(s))) push(Number(m[1].replace(/,/g, '')) * 1000);
  const PLAIN = /(?<![\d.])(\d[\d,]*)\s*원/g;
  while ((m = PLAIN.exec(s))) push(Number(m[1].replace(/,/g, '')));
  return out;
}

/** 답변에 나와도 되는 금액 — 상품 데이터의 모든 숫자 + 사용자가 직접 쓴 금액. */
function allowedWon(lines, question) {
  const known = new Set();
  const add = v => { const n = num(v); if (n) known.add(n); };
  lines.forEach(o => {
    add(o.price); add(o.listPrice);
    if (o.history) { add(o.history.low); add(o.history.high); add(o.history.avg30); }
  });
  wonAmounts(question).forEach(add);
  // 질문의 «30만 이하» 처럼 원이 생략된 예산도 사용자가 말한 금액이다.
  String(question || '').replace(/(\d+(?:\.\d+)?)\s*만/g, (_m, d) => { add(Number(d) * 10000); return _m; });
  return known;
}

/* ── 3) 답변 (AI) ──────────────────────────────────────────────── */

const ANSWER_SYSTEM = [
  '너는 가격 비교 서비스 SEOSA 의 쇼핑 도우미다. 한국어로 친절하고 짧게 답한다.',
  '아래 <상품> 목록이 네가 아는 상품·가격의 전부다. 이 목록만 근거로 답한다.',
  '- 상품을 말할 때는 [P1] 처럼 번호를 붙인다.',
  '- 금액은 목록에 있는 숫자를 그대로만 쓴다. 더하거나 빼거나 어림한 금액, 목록에 없는 금액은 쓰지 않는다.',
  '- verdict(서버의 가격 판정)와 history(가격 기록)가 있으면 «지금 사도 되는지»를 그 근거로 설명한다. 없으면 기록이 부족하다고 말한다.',
  '- 목록에 없는 스펙·성능을 단정하지 않는다. 모르면 모른다고 한다.',
  '- 링크나 URL 은 쓰지 않는다 (카드에 구매 버튼이 따로 있다).',
  '- 목록이 비어 있으면 상품을 추천하지 말고, 더 구체적으로 물어봐 달라고 한다.',
  'text 필드에 답변을 쓰고, picks 필드에 카드로 보여 줄 상품 번호를 추천 순으로 넣는다 (최대 4개). 추천할 게 없으면 빈 배열.',
  'text 필드에는 순수한 답변 텍스트만 넣는다. JSON 문법(따옴표, 대괄호, picks= 등)을 텍스트 안에 섞지 않는다.'
].join('\n');

function fallbackText(lines, reason) {
  if (!lines.length) {
    return reason === 'search-failed'
      ? '지금은 상품 검색이 잘 되지 않아요. 잠시 뒤 다시 물어봐 주세요.'
      : '조건에 맞는 상품을 찾지 못했어요. 브랜드나 모델명을 넣어 다시 물어봐 주세요.';
  }
  const rows = lines.slice(0, 3).map(o =>
    `· ${o.title} — ${won(o.price)}${o.verdict ? ` (${o.verdict.label})` : ''}`);
  return ['찾은 상품을 가격 기록 기준으로 정리했어요.', ...rows].join('\n');
}

/*
 * LLM 출력에 JSON 잔해가 남는 세 가지 꼴을 정리한다 (derefRefs/stripRefs 전에 호출).
 *
 *   버그 1: picks=["P2","P3"]  — JSON 키·배열이 텍스트에 삽입됨
 *   버그 2: []                 — 빈 배열 리터럴이 남음
 *   버그 3: "으로는,,,"        — ref 치환 뒤 쉼표·공백이 겹침
 */
function cleanLlmArtifacts(text) {
  let s = String(text || '');
  // 1) picks=["P2","P3"] 등 JSON 배열 꼴 제거 (따옴표 유무 무관)
  s = s.replace(/picks\s*[:=]\s*\[.*?\]/gi, '');
  // 2) 빈 배열/객체 리터럴 제거
  s = s.replace(/\[\s*\]/g, '');
  s = s.replace(/\{\s*\}/g, '');
  // 3) JSON 따옴표 안 P-ref: "P2" "P3" 등의 따옴표 벗기기 (stripRefs 가 잡을 수 있게)
  s = s.replace(/"(P[1-8])"/g, '$1');
  // 4) 반복 쉼표 · 쉼표 뒤 쉼표 정리
  s = s.replace(/,{2,}/g, ',');
  s = s.replace(/,\s*([.!?)])/g, '$1');
  s = s.replace(/([(\s]),\s/g, '$1');
  // 5) 앞뒤 공백 · 연속 공백 정리
  s = s.replace(/  +/g, ' ').trim();
  return s;
}

/* ── 본체 ──────────────────────────────────────────────────────── */

function defaultDeps() {
  const L = legacy();
  return {
    chat: o => require('./_llm').chat(o),
    search: (query, ms) => L.searchProducts(query, ms),
    attachHistory: items => L.attachHistory(items),
    resolveContext: selectors => L.resolveContext(selectors),
    selectorsFrom: cp => require('./_aicontext').selectorsFrom(cp),
    dealOf: (h, p, t) => require('./_deal').dealOf(h, p, t),
    today: () => require('./_price').kstToday()
  };
}

/**
 * @param {{question:string, history?:Array<{role,content}>, contextProducts?:Array}} input
 *   history 는 호출부가 서명 검증을 마친 모델 메시지(api/ai.js historyMessage).
 * @returns {Promise<{text:string, items:Array, followups:Array, engine:'lite', lite:Object}>}
 */
async function answer(input, depsIn) {
  const deps = { ...defaultDeps(), ...(depsIn || {}) };
  const L = depsIn && depsIn.legacy ? depsIn.legacy : legacy();
  const question = clean(input && input.question, 800);
  const history = (Array.isArray(input && input.history) ? input.history : []).slice(-MAX_HISTORY_TURNS);
  const today = deps.today();
  const trace = { planned: false, searched: false, products: 0, llm: 'skip', gate: [] };

  // 화면 상품 — 브라우저 값은 선택자만 쓰고 서버 카탈로그로 다시 확인한 것만 (api/ai.js resolveContext).
  let contextItems = [];
  const selectors = deps.selectorsFrom(input && input.contextProducts) || [];
  if (selectors.length) {
    try { contextItems = ((await deps.resolveContext(selectors)) || {}).verified || []; } catch (_) { contextItems = []; }
  }

  const p = await plan(question, history, contextItems.length > 0, deps);
  trace.planned = p.planned;

  let raw = [];
  let searchFailed = false;
  if (p.search) {
    trace.searched = true;
    const r = await deps.search(p.query, SEARCH_MS);
    if (r && r.ok) {
      raw = Array.isArray(r.items) ? r.items : [];
      try { await deps.attachHistory(raw); } catch (_) { /* 기록 없이 */ }
    } else searchFailed = true;
  }

  // 예산은 코드가 먼저 거른다 — 모델에게 예산 밖 상품을 보여 주지 않는다.
  const inBudget = it => (!p.maxPrice || num(it.lprice) <= p.maxPrice) && (!p.minPrice || num(it.lprice) >= p.minPrice);
  const pool = contextItems.concat(raw.filter(inBudget)).slice(0, MAX_PRODUCTS);
  const items = pool.map(it => L.normItem(L.fromSearchResult(it)));
  const lines = items.map((it, i) => productLine('P' + (i + 1), it, today, deps));
  trace.products = lines.length;

  const byRef = new Map(lines.map((o, i) => [o.ref, i]));
  const cardFor = i => L.toCard(pool[i], items[i] && items[i].hist);
  const reason = searchFailed ? 'search-failed' : 'empty';

  const r = await deps.chat({
    role: 'answer',
    messages: [
      { role: 'system', content: ANSWER_SYSTEM },
      ...history,
      { role: 'user', content: `<상품>\n${lines.map(o => JSON.stringify(o)).join('\n') || '(없음)'}\n</상품>\n\n${question}` }
    ],
    maxTokens: ANSWER_TOKENS, temperature: 0.3, perCallMs: ANSWER_MS, budgetMs: ANSWER_MS,
    jsonSchema: ANSWER_SCHEMA
  });

  let text = '';
  let picks = [];
  if (r && r.ok && r.finish !== 'length') {
    const j = parseJson(r.text);
    if (j && typeof j.text === 'string') {
      // Structured Output 성공 — text 와 picks 가 깔끔하게 분리됨
      text = clean(j.text, 4000);
      picks = Array.isArray(j.picks) ? j.picks.map(x => clean(x, 4)) : [];
    } else {
      // 스키마 파싱 실패 fallback — 자유 텍스트에서 추출
      text = clean(r.text, 4000);
      picks = refsIn(text);
    }
    trace.llm = 'ok';
  } else trace.llm = r && r.finish === 'length' ? 'truncated' : 'failed';

  // ── 사실 확인 (코드) ──
  picks = picks.filter((x, i, a) => byRef.has(x) && a.indexOf(x) === i).slice(0, MAX_CARDS);
  if (text) {
    text = L.stripUrls(text);
    const known = allowedWon(lines, question);
    const bad = L.unverifiedWon(text, known).concat(wonAmounts(text).filter(n => !known.has(n)));
    if (bad.length) { trace.gate.push('UNVERIFIED_PRICE'); text = ''; }
  }
  if (!text) {
    // 모델이 실패했거나 근거 없는 금액을 말했다 — 데이터만으로 답한다.
    text = fallbackText(lines, reason);
    picks = lines.slice(0, Math.min(3, MAX_CARDS)).map(o => o.ref);
  }
  const named = items.map((it, i) => ({ ...it, ref: 'P' + (i + 1) }));
  text = cleanLlmArtifacts(text);
  text = L.stripRefs(L.derefRefs(text, named));

  const cards = picks.map(ref => cardFor(byRef.get(ref))).filter(Boolean);
  const FACT = require('./_ai-fact-gate');
  const gated = FACT.applyFactGate({ text, items: cards }, {
    trustedCards: cards,
    eligibleItems: pool,
    enforceBudget: !!(p.maxPrice || p.minPrice),
    maxPrice: p.maxPrice || undefined,
    minPrice: p.minPrice || undefined
  });
  trace.gate.push(...gated.failures);

  return { ...gated.payload, followups: [], engine: 'lite', lite: trace };
}

module.exports = {
  enabled, shouldUse, answer,
  _internal: { parseJson, refsIn, wonAmounts, plan, productLine, allowedWon, fallbackText, cleanLlmArtifacts, PLAN_SYSTEM, ANSWER_SYSTEM, PLAN_SCHEMA, ANSWER_SCHEMA }
};
