'use strict';
/*
 * AI lite 엔진 — «코드는 앞뒤만, 가운데는 AI» (2026-12-06).
 *
 *   [코드] 질문 → 쿠팡 검색 + 가격 기록·판정 붙이기 (+ 화면 상품 서버 검증)
 *      ↓
 *   [AI]  이해·비교·추천·설명 — 규칙 없이 모델에게 맡긴다
 *      ↓
 *   [코드] 사실 확인: 고른 상품이 준 목록에 있나 · 금액이 데이터에 있나 · 링크는 서버 값만
 *
 * 프로덕션 기본 엔진. engine:'legacy' 명시 시에만 기존 api/ai.js 로 전환.
 * 롤백: Vercel env AI_LITE_ENABLED=0 → 전부 기존 엔진.
 *
 * 틀리면 안 되는 세 가지만 코드가 지킨다.
 *   1) 가격 — 답변의 원 단위 금액은 상품 데이터·사용자 질문에 있는 값만. 아니면 AI 문장을 버린다.
 *   2) 상품 — 카드는 서버가 찾은 목록에서만. 모델이 지어낸 번호는 버린다.
 *   3) 링크 — 카드 링크는 toCard(_affiliate)가 만든 값만. 답변 속 URL 은 지운다.
 */

const MAX_PRODUCTS = 8;
const MAX_CARDS = 4;
const MAX_QUERIES = 3;
const MAX_HISTORY_TURNS = 6;
const PLAN_TOKENS = 200;
const ANSWER_TOKENS = 900;
const PLAN_MS = 8000;
const ANSWER_MS = 25000;
const SEARCH_MS = 9000;

/**
 * lite 엔진 활성 여부.
 * 프로덕션 기본값: true (항상 켜짐).
 * 롤백: Vercel env AI_LITE_ENABLED=0 → 기존 엔진으로 전환.
 */
function enabled(env = process.env) {
  return env.AI_LITE_ENABLED !== '0';
}

/**
 * 이 요청을 lite 로 보낼까.
 * 기본: lite — engine:'legacy' 명시 시에만 기존 엔진.
 * 롤백: Vercel env AI_LITE_ENABLED=0 → 전부 기존 엔진.
 */
function shouldUse(body, env = process.env) {
  if (!enabled(env) || !body) return false;
  return body.engine !== 'legacy';
}

function legacy() { return require('./ai')._internal; }

/** 핫딜 질문인지 감지 — _hotdealtool 의 패턴을 그대로 쓴다. */
function asksHotdeal(text) {
  try { return require('./_hotdealtool').asksHotdeal(text); } catch (_) { return false; }
}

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
      queries: { type: 'array', items: { type: 'string' } },
      maxPrice: { type: ['number', 'null'] },
      minPrice: { type: ['number', 'null'] }
    },
    required: ['search', 'query', 'queries', 'maxPrice', 'minPrice'],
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
  '{"search": true|false, "query": "쿠팡 검색어", "queries": ["검색어", ...], "maxPrice": 숫자|null, "minPrice": 숫자|null}',
  '- 상품을 찾거나·추천·비교·가격·최저가를 묻는 새 질문이면 search=true. query 는 짧은 한국어 상품 검색어(브랜드·모델·종류).',
  '- 두세 상품을 비교하는 질문이면 queries 에 상품마다 검색어를 하나씩 넣는다 (최대 3개). 아니면 queries 는 [query] 하나.',
  '- 검색어에는 예산·조건 말(«이하», «추천», «지금 사도 돼»)을 넣지 않는다.',
  '- «새 제품», «중고 말고», «정품» 같은 상태 말도 넣지 않는다. 사용자가 중고를 원할 때만 «중고»를 넣는다.',
  '- 화면에 이미 나온 상품에 대한 후속 질문("그중", "첫 번째 거", "아까 그거")이면 search=false.',
  '- 쇼핑과 무관한 잡담·일반 지식 질문이면 search=false.',
  '- «선물 추천»처럼 품목이 정해지지 않은 질문이면 search=true 로 두고, queries 에 무난한 대표 품목 검색어 2~3개를 넣는다 (예: «핸드크림 선물세트», «머그컵 세트», «무선 충전기»). 받는 사람·예산이 나와 있으면 그에 맞춘다.',
  '- 예산은 사용자가 말한 금액만 원 단위 정수로. 말하지 않았으면 null.',
  '  «5만원 이하» → maxPrice 50000. «3만원대» → minPrice 30000, maxPrice 39999. «100만원대» → minPrice 1000000, maxPrice 1999999.'
].join('\n');

async function plan(question, history, hasContext, deps) {
  const fallback = { search: !hasContext, query: clean(question, 60), queries: [clean(question, 60)], maxPrice: null, minPrice: null, planned: false };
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
  const queries = (Array.isArray(j.queries) ? j.queries : [])
    .map(q => clean(q, 60)).filter((q, i, a) => q && a.indexOf(q) === i).slice(0, MAX_QUERIES);
  if (!queries.length && query) queries.push(query);
  return {
    search: j.search && queries.length > 0,
    query: query || queries[0] || fallback.query,
    queries: queries.length ? queries : fallback.queries,
    maxPrice: num(j.maxPrice) || null,
    minPrice: num(j.minPrice) || null,
    planned: true
  };
}

/* ── 2) 상품 데이터 (코드) ─────────────────────────────────────── */

/*
 * 답변 속 상품 이름 — 쿠팡 제목은 «[평생 A/S] 볼티움 … , 그래파이트 그레이, 에어코어» 처럼 길다.
 * 예전에는 [P1] 을 24자로 잘라 «「필립스 무선 ENC노이즈캔슬링 블루투스 이어…」» 가 됐다.
 * 앞의 괄호 광고말을 떼고, 첫 쉼표(옵션 나열) 앞까지, 낱말 경계에서 32자 안으로 줄인다. «…» 는 붙이지 않는다.
 */
/*
 * 상품 상태 표시 — shortName 이 뒤를 자르면서 «중고»·«아랍어 버전» 같은 말이 사라졌다
 * (eval 2026-12-13 2차 Q8·Q12: 중고 에어팟을 새 제품처럼 말함). 잘린 이름 뒤에 괄호로 붙인다.
 */
const CONDITION_TAGS = [
  ['중고', /중고|used/i],
  ['리퍼', /리퍼|refurb/i],
  ['반품', /반품/],
  ['전시품', /전시/],
  ['해외판', /해외|병행|직구|(?:아랍어|영문|영어|중국어|일본어)\s*버전|글로벌\s*버전/],
  ['부품', /한쪽|왼쪽\s*(?:이어폰|유닛)|오른쪽\s*(?:이어폰|유닛)|유닛\b/]
];
function conditionTags(title) {
  const t = String(title || '');
  return CONDITION_TAGS.filter(([, re]) => re.test(t)).map(([tag]) => tag);
}

function shortName(title) {
  const base = cutName(title);
  const tags = conditionTags(title).filter(tag => base.indexOf(tag) < 0);
  return tags.length ? `${base} (${tags.join('·')})` : base;
}

function cutName(title) {
  let s = clean(title, 200).replace(/^(?:\s*[\[(【][^\])】]{0,20}[\])】]\s*)+/, '');
  s = s.split(/\s*,\s*/)[0].replace(/\s+/g, ' ').trim();
  if (s.length <= 32) return s;
  const words = s.split(' ');
  let out = '';
  for (const w of words) {
    if ((out ? out.length + 1 : 0) + w.length > 32) break;
    out = out ? out + ' ' + w : w;
  }
  return out || s.slice(0, 32);
}

/** 모델에게 보여 줄 한 상품. 숫자는 전부 서버 값이다 — 모델은 이 값만 말할 수 있다. */
function productLine(ref, it, today, deps) {
  const o = { ref, name: shortName(it.title), title: clean(it.title, 120), price: num(it.price), priceText: won(it.price) };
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
    // 가격 적정성 — assess 점수·라벨 (역대 최저가 근처인지, 평균보다 비싼지 등)
    try {
      const a = require('./_pricestat').assess(h, o.price, today);
      if (a && a.verdict) o.priceLevel = { score: a.score, verdict: a.verdict, label: a.label };
    } catch (_) { /* 없이 */ }
  }
  if (it.trust && it.trust.label) o.trust = clean(it.trust.label, 40);
  // 스펙 추출 — 제목에서 용량·크기·무게 등 핵심 수치를 뽑는다
  try {
    const sp = require('./_specs').extractSpecs(it.title);
    const line = require('./_specs').specLine(sp);
    if (line) o.specs = line;
  } catch (_) { /* 스펙 없이 */ }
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
  '아래 <상품> 목록이 네가 아는 상품·가격의 전부다. 상품과 가격은 이 목록만 근거로 답한다.',
  '- 상품을 말할 때는 name 을 「」로 감싸 그대로 쓴다 (예: 「소니 WH-1000XM5」). [P1] 같은 번호는 text 에 쓰지 않는다 — 번호는 picks 에만.',
  '- name 의 괄호 표시(중고·리퍼·해외판·부품 등)는 사용자에게 꼭 알린다. 중고를 새 제품처럼, 부품을 본품처럼 말하지 않는다.',
  '- 금액은 목록에 있는 값만, priceText 와 같은 꼴(예: 289,000원)로 쓴다. 금액에 따옴표·꺾쇠를 두르지 않는다. 더하거나 빼거나 어림한 금액, 목록에 없는 금액은 쓰지 않는다.',
  '- 사용자가 본품을 찾는데 목록에 부품·한쪽 유닛·케이스·이어팁·호환 액세서리만 있으면, 그것을 본품처럼 추천하거나 «최저가»라고 하지 않는다. 본품은 찾지 못했다고 말하고 picks 는 비운다.',
  '- 비교 질문이면 두 상품을 같은 기준(가격·가격 판정·기록)으로 나란히 말한다. 한쪽이 목록에 없으면 없다고 말한다.',
  '- verdict(서버의 가격 판정)와 history(가격 기록)가 있으면 «지금 사도 되는지»를 그 근거로 설명한다. 없으면 기록이 부족하다고 말한다.',
  '- priceLevel 이 있으면 가격 적정성 판단에 활용한다 (score 0~100, verdict: good/neutral/wait/unknown, label 은 한글 판정).',
  '- specs 가 있으면 스펙 비교·추천에 활용한다. 목록의 specs 에 없는 스펙은 단정하지 않는다.',
  '- <핫딜> 블록이 있으면 핫딜 질문에 그 내용으로 답한다. 블록의 지시를 따른다.',
  '- 링크나 URL 은 쓰지 않는다 (카드에 구매 버튼이 따로 있다).',
  '- <예산밖> 이 있으면 예산 안에는 상품이 없다는 뜻이다. 예산 밖 가장 싼 상품의 이름과 금액을 알려 주고, 예산을 바꿔도 되는지 묻는다. picks 는 비운다.',
  '- 같은 모델로 보이는 상품의 가격 차이가 크면(가장 싼 것이 다른 것의 절반 안팎) 가장 싼 것을 «최저가»라고 단정하지 말고, 정품·병행수입·벌크·라이트 같은 구성 차이를 확인하라고 말한다.',
  '- 품목이 정해지지 않은 질문(«선물 추천»)이면 찾은 품목 중 무난한 것 2~3개를 고르고, 받는 사람이나 예산을 알려 주면 더 맞춰 준다고 덧붙인다.',
  '- 용어·원리·구매 시기·종류 비교·고르는 법 같은 일반 지식 질문(«노이즈캔슬링이 뭐야», «OLED 랑 LCD 차이», «맥북 언제 사는 게 싸», «기계식 키보드 축 차이»)은 목록이 없어도 상식으로 2~4문장 설명한다. 이때 금액·특정 제품 가격은 말하지 않는다.',
  '- 상품을 찾는 질문인데 목록이 비어 있으면, 먼저 질문이 «구매 시기»·«종류 차이»·«고르는 법» 처럼 일반 조언으로 답할 수 있는지 본다. 답할 수 있으면 상식으로 답하고(금액은 빼고), 그래도 구체적 상품이 필요하면 조건을 바꿔 물어봐 달라고 덧붙인다.',
  'text 필드에 답변을 쓰고, picks 필드에 카드로 보여 줄 상품 번호를 추천 순으로 넣는다 (최대 4개). 추천할 게 없으면 빈 배열.',
  'text 필드에는 순수한 답변 텍스트만 넣는다. JSON 문법(따옴표, 대괄호, picks= 등)을 텍스트 안에 섞지 않는다.'
].join('\n');

function fallbackText(lines, reason, outside) {
  if (!lines.length && outside) {
    return `예산 안에서는 상품을 찾지 못했어요. 예산 밖에서 가장 가까운 건 「${outside.name}」 ${outside.priceText}예요. 예산을 바꿔도 괜찮으면 알려 주세요.`;
  }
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

/* ── 검색 (코드) ───────────────────────────────────────────────── */

/*
 * 본품을 찾는 검색이면 케이스·이어팁·필름 같은 부속을 먼저 뺀다 — 기존 검색의
 * _search.filterMainProductCandidates 를 그대로 쓴다 (사전 두 벌로 두지 않는다).
 * 다 빠지면 원래 목록을 그대로 둔다: 그때는 답변 프롬프트가 «본품 없음»을 말하게 한다.
 * (eval 2026-12-13 Q12·Q29 — 비교·본품 질문에 이어팁·케이스가 카드로 나갔다.)
 */
function mainOnly(query, items) {
  try {
    const r = require('./_search').filterMainProductCandidates(query, items);
    return r && r.items && r.items.length ? r.items : items;
  } catch (_) { return items; }
}

/**
 * 검색어 여러 개(비교 질문)를 나란히 찾고, 검색어마다 고르게 섞는다.
 * 하나라도 되면 ok. 전부 실패해야 실패.
 */
async function searchAll(queries, deps) {
  const qs = (queries || []).slice(0, MAX_QUERIES);
  const results = await Promise.all(qs.map(q =>
    Promise.resolve().then(() => deps.search(q, SEARCH_MS)).catch(() => null)));
  const lists = results.map((r, i) => (r && r.ok && Array.isArray(r.items) ? mainOnly(qs[i], r.items) : null));
  if (!lists.some(Boolean)) return { ok: false, items: [] };
  const per = Math.max(2, Math.floor(MAX_PRODUCTS / Math.max(1, qs.length)));
  const seen = new Set();
  const out = [];
  lists.forEach(list => {
    let n = 0;
    (list || []).forEach(it => {
      const key = it && (it.productId || it.link || it.title);
      if (!it || n >= per || seen.has(key)) return;
      seen.add(key); out.push(it); n++;
    });
  });
  return { ok: true, items: out };
}

/** 원 없이 쓴 금액 꼴 — «379000입니다» «1940250으로». */
const BARE_WON = /(?<![\d,.\w-])(\d{4,9})(?=\s*(?:입니다|이에요|예요|이며|이고|으로|로|에|이|은|과|와|을|부터|까지)(?![가-힣]))/g;

/** 원 없이 쓴 금액 중 데이터에 없는 것 — 사실 확인에서 지어낸 금액으로 다룬다. */
function bareUnknownWon(text, known) {
  const out = [];
  String(text || '').replace(BARE_WON, (m, d) => { const n = Number(d); if (n >= 1000 && !known.has(n)) out.push(n); return m; });
  return out;
}

/*
 * «379000입니다» 처럼 원·쉼표 없이 쓴 금액을 «379,000원» 으로 고친다.
 * 상품 데이터에 있는 금액과 정확히 같은 숫자만 — 모델코드·용량(60000mAh)은 건드리지 않는다.
 */
function formatBareWon(text, known) {
  return String(text || '').replace(/(?<![\d,.\w-])(\d{4,9})(?![\d,.]|\s*(?:원|[a-zA-Z가-힣%㎡]))/g, (m, d) => {
    const n = Number(d);
    return known.has(n) ? won(n) : m;
  }).replace(BARE_WON, (m, d) => {
    const n = Number(d);
    return known.has(n) ? won(n) : m;
  });
}

/*
 * 혹시 모델이 [P3] 을 text 에 썼다면 짧은 이름으로 바꾼다 (자르지 않는 shortName).
 * 기존 derefRefs 는 24자에서 잘라 «…» 를 붙였다.
 */
/** «17,910원» → 17,910원, «상품명» → 「상품명」 (2차 평가: 모든 금액에 «» 가 붙어 나갔다). */
function fixQuotes(text) {
  return String(text || '')
    .replace(/«\s*(\d[\d,]*\s*원)\s*»/g, '$1')
    .replace(/«([^«»\n]{1,80})»/g, '「$1」');
}

function nameRefs(text, lines) {
  const names = new Map(lines.map(o => [o.ref, o.name]));
  return String(text || '').replace(/\[?\b(P[1-9])\b\]?/g, (m, ref) => (names.has(ref) ? `「${names.get(ref)}」` : m));
}

/*
 * 검색 재시도용 — «목 아파 안마기 추천해줘» → «안마기», «캠핑 의자 가성비 추천» → «캠핑 의자».
 * 추천·가성비·인기 같은 수식어와 증상·이유 말을 빼고 상품 키워드만 남긴다.
 */
const MODIFIER_RE = /(?:추천|가성비|인기|베스트|최고|좋은|괜찮은|무난한|사도\s*돼|사도\s*될까|사야\s*하나|사줘|해줘|해\s*주세요|알려\s*줘|알려줘|좀|부탁|해주세요|있을까|없을까|뭐가\s*좋|어때|어떄|어디서|싸게|저렴한?|비싼?|좋을까|살\s*만한|쓸\s*만한|쓸만한|살만한|지금|요즘|요새|올해|이번|목\s*아파|허리\s*아파|다리\s*아파|피곤|스트레스)\s*/g;

function stripModifiers(q) {
  return String(q || '').replace(MODIFIER_RE, '').replace(/\s+/g, ' ').trim();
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
    let got = await searchAll(p.queries, deps);
    // 검색어가 너무 좁아 0건이면 질문 그대로 한 번 더 (eval 2026-12-13 Q15 «3만원대 기계식 키보드» 0건).
    const retryQuery = clean(question, 60);
    if (got.ok && !got.items.length && !p.queries.includes(retryQuery)) {
      trace.retried = true;
      got = await searchAll([retryQuery], deps);
    }
    // 2차 재시도: 수식어(추천·가성비·인기 등)를 빼고 핵심 키워드만 (eval Q21 안마기·Q37 캠핑의자·Q38 러닝화).
    if (got.ok && !got.items.length) {
      const core = stripModifiers(retryQuery);
      if (core && core !== retryQuery && !p.queries.includes(core)) {
        trace.retried2 = true;
        got = await searchAll([core], deps);
      }
    }
    if (got.ok) {
      raw = got.items;
      try { await deps.attachHistory(raw); } catch (_) { /* 기록 없이 */ }
    } else searchFailed = true;
  }

  // 예산은 코드가 먼저 거른다 — 모델에게 예산 밖 상품을 보여 주지 않는다.
  const inBudget = it => (!p.maxPrice || num(it.lprice) <= p.maxPrice) && (!p.minPrice || num(it.lprice) >= p.minPrice);
  const pool = contextItems.concat(raw.filter(inBudget)).slice(0, MAX_PRODUCTS);

  // 예산 안이 비었으면 예산 밖 가장 싼 상품 하나를 «참고»로만 준다 — 카드로는 안 나간다
  // (eval 2026-12-13 Q28 «1000원짜리 무선 이어폰»: 기존은 «제일 싼 게 15,900원» 을 알려 줬다).
  let outside = null;
  if (!pool.length && (p.maxPrice || p.minPrice)) {
    const rest = raw.filter(it => num(it.lprice) && !inBudget(it))
      .sort((a, b) => (p.maxPrice ? num(a.lprice) - num(b.lprice) : num(b.lprice) - num(a.lprice)));
    if (rest[0]) outside = { name: shortName(rest[0].title), price: num(rest[0].lprice), priceText: won(rest[0].lprice) };
  }
  trace.outsideBudget = !!outside;
  const items = pool.map(it => L.normItem(L.fromSearchResult(it)));
  const lines = items.map((it, i) => productLine('P' + (i + 1), it, today, deps));
  trace.products = lines.length;

  const byRef = new Map(lines.map((o, i) => [o.ref, i]));
  const cardFor = i => L.toCard(pool[i], items[i] && items[i].hist);
  const reason = searchFailed ? 'search-failed' : 'empty';

  // ── 핫딜 블록 ──────────────────────────────────────────────────
  // 핫딜을 묻는 질문이면 검증된 핫딜 목록을 읽어 프롬프트에 싣는다.
  // _hotdealtool.searchHotdeals → hotdealBlock 으로 조립.
  let hotdealBlock = '';
  if (asksHotdeal(question)) {
    try {
      const HT = require('./_hotdealtool');
      const deals = await HT.searchHotdeals({
        product: (p.queries && p.queries[0]) || '',
        userText: question,
        budgetMax: p.maxPrice || 0,
        budgetMin: p.minPrice || 0,
        excludedConditions: []
      });
      const block = HT.hotdealBlock(deals);
      if (block) hotdealBlock = `\n<핫딜>\n${block}\n</핫딜>\n`;
      trace.hotdeal = { state: deals.state, verified: deals.verified.length, community: deals.community.length };
    } catch (e) {
      console.warn(`[ai-lite] 핫딜 블록 조립 실패(없이 진행): ${e.message}`);
    }
  }

  const r = await deps.chat({
    role: 'answer',
    messages: [
      { role: 'system', content: ANSWER_SYSTEM },
      ...history,
      { role: 'user', content: `<상품>\n${lines.map(o => JSON.stringify(o)).join('\n') || '(없음)'}\n</상품>\n`
        + (outside ? `<예산밖>\n${JSON.stringify(outside)}\n</예산밖>\n` : '')
        + hotdealBlock + `\n${question}` }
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
    if (outside) known.add(outside.price);
    // 핫딜 블록의 금액도 허용 — 핫딜 답변에서 가격이 사실 확인에 걸리지 않게
    wonAmounts(hotdealBlock).forEach(n => known.add(n));
    text = formatBareWon(text, known);
    const bad = L.unverifiedWon(text, known).concat(wonAmounts(text).filter(n => !known.has(n)), bareUnknownWon(text, known));
    if (bad.length) { trace.gate.push('UNVERIFIED_PRICE'); text = ''; }
  }
  if (!text) {
    // 모델이 실패했거나 근거 없는 금액을 말했다 — 데이터만으로 답한다.
    text = fallbackText(lines, reason, outside);
    picks = lines.slice(0, Math.min(3, MAX_CARDS)).map(o => o.ref);
  }
  text = cleanLlmArtifacts(text);
  text = fixQuotes(L.stripRefs(nameRefs(text, lines)));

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
  _internal: { parseJson, refsIn, wonAmounts, plan, productLine, allowedWon, fallbackText, cleanLlmArtifacts,
    shortName, conditionTags, fixQuotes, formatBareWon, bareUnknownWon, nameRefs, mainOnly, searchAll, stripModifiers,
    asksHotdeal, PLAN_SYSTEM, ANSWER_SYSTEM, PLAN_SCHEMA, ANSWER_SCHEMA }
};
