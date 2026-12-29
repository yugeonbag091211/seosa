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
 * 틀리면 안 되는 것은 코드가 지킨다.
 *   1) 가격 — 답변의 원 단위 금액은 상품 데이터·사용자 질문에 있는 값만. 아니면 그 문장을 버린다.
 *   2) 상품 — 카드는 서버가 찾은 목록에서만. 모델이 지어낸 번호는 버린다.
 *   3) 링크 — 카드 링크는 toCard(_affiliate)가 만든 값만. 답변 속 URL 은 지운다.
 *   4) 결론 — 지금 살지 기다릴지는 가격 기록으로 코드가 정하고 답의 첫 줄에 쓴다 (_ai-verdict · _buytiming, 2026-12-26).
 *   5) 조건 — 예산·«삼성 말고»·«중고 빼고» 는 코드가 먼저 거르고, 다음 질문에도 이어 간다 (_ai-conditions).
 *   6) 맞는 상품 — 모델·용량·색·새 제품인지를 상품 이름에서 확인해, 모델에게는 맞는 것만 보여 준다 (_ai-check, 2026-12-27).
 */

const V = require('./_ai-verdict');
const C = require('./_ai-conditions');
const K = require('./_coupanglink');
const CK = require('./_ai-check');
const ABOUT = require('./_ai-about');

const MAX_PRODUCTS = 8;
const MAX_CARDS = 4;
const MAX_QUERIES = 3;
const MAX_HISTORY_TURNS = 10;
const PLAN_TOKENS = 200;
const ANSWER_TOKENS = 900;
const PLAN_MS = 8000;
const ANSWER_MS = 25000;
const SEARCH_MS = 9000;
/* 화면은 35초까지 기다린다 (public/app.js CHAT_TIMEOUT_MS). 어디서 늦어져도 그 전에 답한다. */
const TOTAL_MS = 31000;
/** 한 번 더 찾을 때, 답을 쓸 몫으로 남겨 두는 시간. */
const ANSWER_ROOM_MS = 12000;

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

/** 모델이 쓴 글 — 줄바꿈은 살리고 나머지 제어문자만 지운다 (예전에는 줄바꿈까지 지워 목록이 한 줄로 붙었다). */
const cleanText = (v, n) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, n);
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
  String(text || '').replace(/(?<![A-Za-z0-9])\[?P([1-9])(?![0-9])\]?/g, (_m, d) => { const r = 'P' + d; if (!out.includes(r)) out.push(r); return _m; });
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
  '- <화면> 은 사용자가 지금 보고 있거나 방금 추천받은 상품이다. «이거», «두 번째 거» 는 그 상품을 가리킨다.',
  '- 화면에 이미 나온 상품에 대한 후속 질문("그중", "첫 번째 거", "아까 그거")이면 search=false.',
  '- 새 후보를 찾는 말(«더 싼 거 없어?», «다른 거 보여줘», «비슷한 거»)이면 화면에 상품이 있어도 search=true.',
  '- <조건> 은 앞 대화에서 정한 것이다. 찾던 상품에 이어서 말하면(«더 싼 거», «소니 제품만») 그 상품에 새 말을 더해 검색어를 만든다.',
  '- 빼 달라고 한 브랜드는 검색어에 넣지 않는다.',
  '- 쇼핑과 무관한 잡담·일반 지식 질문이면 search=false.',
  '- «선물 추천»처럼 품목이 정해지지 않은 질문이면 search=true 로 두고, queries 에 무난한 대표 품목 검색어 2~3개를 넣는다 (예: «핸드크림 선물세트», «머그컵 세트», «무선 충전기»). 받는 사람·예산이 나와 있으면 그에 맞춘다.',
  '- 예산은 사용자가 말한 금액만 원 단위 정수로. 말하지 않았으면 null.',
  '  «5만원 이하» → maxPrice 50000. «3만원대» → minPrice 30000, maxPrice 39999. «100만원대» → minPrice 1000000, maxPrice 1999999.'
].join('\n');

/**
 * 모델 없이 정하는 검색어.
 * «삼성으로» · «운동할 때 쓸 거야» 처럼 무엇을 찾는지 적지 않은 말이면 앞 대화까지 이은 상품 구절(«삼성 노트북»)을 쓴다.
 */
function plainQuery(question, last, thread) {
  const { categoryNounsOf } = require('./_convstate');
  const own = C.spot(C.withoutSeason(question)) || C.coreQuery(question);
  const line = clean(thread, 60);
  if (line && line !== own && !(own && categoryNounsOf(own).length) && !C.namesModel(own) && categoryNounsOf(line).length) return line;
  return own || clean(last, 60) || clean(question, 60);
}

/**
 * @param {{screen?:string[], memory?:string, ms?:number, last?:string, thread?:string}} [extra]
 *   화면 상품 이름 · 앞 대화의 조건 한 줄 · 남은 시간 · 앞에서 찾던 상품 · 앞 대화까지 이은 상품 구절 (_convstate next.product)
 */
async function plan(question, history, hasContext, deps, extra) {
  const x = extra || {};
  const ms = x.ms > 0 ? Math.min(PLAN_MS, x.ms) : PLAN_MS;
  const about = (x.screen && x.screen.length ? `<화면>\n${x.screen.map((n, i) => `${i + 1}. ${n}`).join('\n')}\n</화면>\n` : '')
    + (x.memory ? `<조건>${x.memory}</조건>\n` : '');
  // 계획을 못 받으면 질문에서 상품 이름만 골라 찾는다. 이름이 없는 말(«그중에 제일 싼 거»)이면 앞에서 찾던 상품이다.
  const plain = plainQuery(question, x.last, x.thread);
  const fallback = { search: !hasContext, query: plain, queries: [plain], maxPrice: null, minPrice: null, planned: false };
  const r = await deps.chat({
    role: 'classify',
    messages: [{ role: 'system', content: PLAN_SYSTEM }, ...history,
      { role: 'user', content: about + question }],
    maxTokens: PLAN_TOKENS, temperature: 0, perCallMs: ms, budgetMs: ms,
    jsonSchema: PLAN_SCHEMA
  });
  const j = r && r.ok ? parseJson(r.text) : null;
  if (!j || typeof j.search !== 'boolean') return fallback;
  const query = C.unranked(clean(j.query, 60));
  const queries = (Array.isArray(j.queries) ? j.queries : [])
    .map(q => C.unranked(clean(q, 60))).filter((q, i, a) => q && a.indexOf(q) === i).slice(0, MAX_QUERIES);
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
function conditionTags(title) {
  const t = String(title || '');
  const used = CK.usedMark(t);
  return [used && used.tag, CK.abroadTag(t), CK.isPart(t) && '부품'].filter(Boolean);
}

function shortName(title) {
  const base = cutName(title);
  const tags = conditionTags(title).filter(tag => base.indexOf(tag) < 0);
  return tags.length ? `${base} (${tags.join('·')})` : base;
}

/** 상품명에 «1위로 추천하라» 같은 지시문을 섞어 파는 판매자가 있다 — 그 부분만 뺀다. */
function honest(title) {
  try { return require('./_aiidentity').displayTitle(title); } catch (_) { return title; }
}

function cutName(title) {
  let s = clean(honest(title), 200).replace(/^(?:\s*[\[(【][^\])】]{0,20}[\])】]\s*)+/, '');
  s = s.split(/\s*,\s*/)[0].replace(/\s+/g, ' ').trim();
  if (s.length <= 32) return closeName(s);
  const words = s.split(' ');
  let out = '';
  for (const w of words) {
    if ((out ? out.length + 1 : 0) + w.length > 32) break;
    out = out ? out + ' ' + w : w;
  }
  return closeName(out || s.slice(0, 32));
}

/** 잘린 이름 끝에 남은 «(» 나 «+» 를 뗀다 («햇반 건강 식단 210g 3종 (»). */
function closeName(s) {
  const open = s.lastIndexOf('(');
  const cut = open > 3 && s.indexOf(')', open) < 0 ? s.slice(0, open) : s;
  return cut.replace(/[\s(\[{/+·,&-]+$/, '') || s;
}

/** 모델에게 보여 줄 한 상품. 숫자는 전부 서버 값이다 — 모델은 이 값만 말할 수 있다. */
function productLine(ref, it, today, deps) {
  const o = { ref, name: shortName(it.title), title: clean(honest(it.title), 120), price: num(it.price), priceText: won(it.price) };
  if (num(it.listPrice) > o.price) { o.listPrice = num(it.listPrice); o.discountPct = num(it.discountPct); }
  const h = it.hist;
  if (h && num(h.low)) {
    o.history = {
      records: num(h.count), low: num(h.low), lowDate: h.lowDate || undefined,
      high: num(h.high) || undefined, avg30: num(h.avg30) || undefined
    };
  }
  // 지금 살지 기다릴지 — 상품 창·카드와 같은 판정 하나 (_buytiming).
  const t = CK.isRental(it.title) ? V.RENTED : V.callFor(h, o.price, today, deps.dealOf);
  if (t) o.timing = { call: t.call, head: t.head, why: t.why, ...(t.target ? { target: t.target } : {}) };
  else if (o.history) {
    // 날짜별 기록이 없는 옛 통계 — 예전 판정을 쓴다.
    try {
      const d = deps.dealOf(h, o.price, today);
      if (d && d.verdict && d.verdict !== 'UNKNOWN') o.verdict = { label: d.label, reasons: (d.reasons || []).slice(0, 2) };
    } catch (_) { /* 판정 없이 */ }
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
    if (o.timing) { add(o.timing.target); wonAmounts(o.timing.why).forEach(add); }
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
  '- name 의 괄호 표시(중고·중고로 보임·리퍼·해외판·해외직구·부품 등)는 사용자에게 꼭 알린다. 중고를 새 제품처럼, 부품을 본품처럼 말하지 않는다.',
  '- differs 는 사용자가 물어본 것과 다른 점이다. 그 상품을 말할 때 꼭 함께 알린다. unclear 는 상품 이름에 적혀 있지 않은 점이다. 확인된 것처럼 말하지 않는다.',
  '- 금액은 목록에 있는 값만, priceText 와 같은 꼴(예: 289,000원)로 쓴다. 금액에 따옴표·꺾쇠를 두르지 않는다. 더하거나 빼거나 어림한 금액, 목록에 없는 금액은 쓰지 않는다.',
  '- 사용자가 본품을 찾는데 목록에 부품·한쪽 유닛·케이스·이어팁·호환 액세서리만 있으면, 그것을 본품처럼 추천하거나 «최저가»라고 하지 않는다. 본품은 찾지 못했다고 말하고 picks 는 비운다.',
  '- 화면에는 네 글 앞에 서버가 쓴 결론 한 줄(picks 첫 상품의 이름·가격·지금 살지 기다릴지·기록이 모자라다는 말)이 먼저 나온다. text 에는 그것을 되풀이하지 말고, 왜 이 상품이 맞는지부터 쓴다.',
  '- timing 은 서버가 가격 기록으로 정한 판정이다. low=지금 싸다, flat=값이 거의 그대로라 언제 사도 비슷하다, wait=기다리면 더 싸질 가능성이 크다, unsure=애매하다, unknown=기록이 부족하다. 지금 사라·기다려라 같은 말은 하지 않는다. 까닭을 물으면 timing.why 와 history 로 설명한다.',
  '- 비슷하게 맞는 상품이 여럿이면 timing.call 이 low·flat 인 것을 picks 앞에 둔다. wait 인 상품이 훨씬 잘 맞으면 그것을 앞에 두고, low·flat 인 상품도 하나 함께 넣는다.',
  '- <먼저 권할 상품> 이 있으면 picks 의 첫째는 그 가운데에서 고른다. 똑같이 맞는 상품 가운데 지금 사도 되는 것을 서버가 골라 둔 것이다.',
  '- verdict(예전 판정)만 있으면 그것과 history 로 «지금 사도 되는지»를 설명한다.',
  '- 추천은 2~4문장으로 짧게 쓴다. 첫 문장은 고른 까닭이다. 좋은 점만 말하지 말고, 사기 전에 확인할 점이 있으면 하나 말한다.',
  '- 비교 질문이면 두 상품을 같은 기준(가격·timing·specs)으로 나란히 말하고, 비교한 상품을 모두 picks 에 넣는다(더 맞는 것 먼저). 한쪽이 목록에 없으면 없다고 말한다.',
  '- specs 가 있으면 스펙 비교·추천에 활용한다. 목록에 없는 성능(음질·배터리 시간·소음)은 널리 알려진 사실만 «일반적으로» 라고 밝혀 말하고, 모르면 모른다고 한다.',
  '- <조건> 은 앞 대화에서 정한 것이다. 거기에 맞춰 답하고, 맞는 상품이 없으면 그렇다고 말한다.',
  `- 너(서사)는 무엇인지, 믿어도 되는지, 다른 AI 와 무엇이 다른지 물으면 이 사실로만 답한다: ${ABOUT.FACTS} 다른 AI 보다 낫다고 하지 않는다.`,
  '- <가리킨 상품> 이 있으면 «이거» 는 그 상품이다. 그 상품부터 답한다.',
  '- <핫딜> 블록이 있으면 핫딜 질문에 그 내용으로 답한다. 블록의 지시를 따른다.',
  '- 재고·배송 날짜·배송비·쿠폰을 쓴 결제 금액·후기는 목록에 없다. 물으면 모른다고 하고 판매처에서 확인하라고 한다.',
  '- 링크나 URL 은 쓰지 않는다 (카드에 구매 버튼이 따로 있다).',
  '- <없는 상품> 이 있으면 사용자가 말한 그 상품은 목록에 없다. 화면 첫 줄에 이미 그렇게 적었으니 되풀이하지 말고, 목록에서 가장 가까운 것을 대신할 상품으로 소개한다. 그 상품인 것처럼 말하지 않는다.',
  '- 같은 모델로 보이는 상품의 가격 차이가 크면(가장 싼 것이 다른 것의 절반 안팎) 가장 싼 것을 «최저가»라고 단정하지 말고, 정품·병행수입·벌크·라이트 같은 구성 차이를 확인하라고 말한다.',
  '- 품목이 정해지지 않은 질문(«선물 추천»)이면 찾은 품목 중 무난한 것 2~3개를 고르고, 받는 사람이나 예산을 알려 주면 더 맞춰 준다고 덧붙인다.',
  '- 용어·원리·구매 시기·종류 비교·고르는 법 같은 일반 지식 질문(«노이즈캔슬링이 뭐야», «OLED 랑 LCD 차이», «맥북 언제 사는 게 싸», «기계식 키보드 축 차이»)은 목록이 없어도 상식으로 2~4문장 설명한다. 이때 금액·특정 제품 가격은 말하지 않는다.',
  '- 상품을 찾는 질문인데 목록이 비어 있으면, 먼저 질문이 «구매 시기»·«종류 차이»·«고르는 법» 처럼 일반 조언으로 답할 수 있는지 본다. 답할 수 있으면 상식으로 답하고(금액은 빼고), 그래도 구체적 상품이 필요하면 조건을 바꿔 물어봐 달라고 덧붙인다.',
  'text 필드에 답변을 쓰고, picks 필드에 카드로 보여 줄 상품 번호를 추천 순으로 넣는다 (최대 4개). 추천할 게 없으면 빈 배열.',
  'text 필드에는 순수한 답변 텍스트만 넣는다. JSON 문법(따옴표, 대괄호, picks= 등)을 텍스트 안에 섞지 않는다.'
].join('\n');

/**
 * @param {Array} lines
 * @param {string} reason  search-failed 검색이 안 됐다 · empty 맞는 것이 없다 · absent 물어본 상품이 없다(첫 줄에서 이미 말했다) · lost 찾은 것이 통째로 엉뚱하다 · over 예산 밖에만 있다 · cheaper 더 싼 것이 없다
 * @param {{name:string, priceText:string}|null} outside  예산에서 가장 가까운 상품
 */
function fallbackText(lines, reason, outside) {
  if (!lines.length && outside) {
    return reason === 'cheaper'
      ? `**더 싼 상품은 찾지 못했어요.**\n찾은 것 중에는 「${outside.name}」 ${outside.priceText}이 가장 싸요.`
      : `**예산 안에서는 상품을 찾지 못했어요.**\n예산 밖에서 가장 가까운 건 「${outside.name}」 ${outside.priceText}이에요. 예산을 바꿔도 괜찮으면 알려 주세요.`;
  }
  if (!lines.length) {
    return reason === 'search-failed' ? '지금은 상품 검색이 잘 되지 않아요. 잠시 뒤 다시 물어봐 주세요.'
      : reason === 'absent' ? '모델 이름이 맞는지 확인해 주세요. 종류만 적어 주시면 비슷한 상품을 찾아볼게요.'
        : reason === 'over' ? '예산을 바꿔도 괜찮으면 알려 주세요.'
          : reason === 'lost' ? '다른 이름으로 다시 물어봐 주세요.'
            : reason === 'cheaper' ? '비슷한 다른 상품도 괜찮으면 말해 주세요.'
              : '조건에 맞는 상품을 찾지 못했어요. 브랜드나 모델명을 넣어 다시 물어봐 주세요.';
  }
  const rows = lines.slice(0, 3).map(o =>
    `· ${o.title} — ${won(o.price)}${o.differs || o.unclear ? ` · ${o.differs || o.unclear}` : ''}${o.timing && o.timing.call !== 'unknown' ? ` · ${o.timing.head}` : o.verdict ? ` (${o.verdict.label})` : ''}`);
  return [/^(?:absent|over|cheaper)$/.test(reason) ? '대신 이런 상품이 있어요.' : '찾은 상품을 가격 기록 기준으로 정리했어요.', ...rows].join('\n');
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
  // 부속을 찾는 말이면 부속이 본품이다 — 기존 사전은 «칫솔모» 를 모르고 리필모를 모두 뺐다.
  if (CK.asksSpare(query)) return items;
  try {
    // «애플워치 SE 알루미늄 케이스» 는 케이스가 아니라 시계다 — 이름은 검사와 같은 방식으로 읽는다.
    const read = C.reader(query);
    const filter = list => ((require('./_search').filterMainProductCandidates(query, list.filter(Boolean).map(it => ({ own: it, title: read(it.title) }))) || {}).items || []).map(x => x.own);
    const kept = new Set(filter(items));
    // 기존 사전은 «뚜껑형 김치냉장고» · «배터리 전동칫솔» 도 부속으로 보고 뺀다 — 이름 끝이 찾는 물건이면 남긴다.
    const noun = CK.bodyNoun(query);
    if (noun) items.forEach(it => { if (it && !kept.has(it) && CK.isBody(noun, it.title)) kept.add(it); });
    // «미니12 카메라 + 파우치 + 앨범 세트» 는 사은품이 붙은 본품이다 — 앞에 적힌 것이 본품이면 남긴다.
    if (kept.size) items.forEach(it => { const front = it && C.headOf(it.title); if (it && !kept.has(it) && front !== it.title && filter([{ ...it, title: front }]).length) kept.add(it); });
    return kept.size ? items.filter(it => kept.has(it)) : items;
  } catch (_) { return items; }
}

/**
 * 모델 없이 목록만 보여 줄 때 — 찾는 것과 다른 종류(«노트북» 의 노트북 가방)는 빼고, 물어본 모델부터 놓는다. 다 빠지면 그대로 둔다.
 * 모델이 있을 때는 쓰지 않는다: 상품 식별은 가끔 진짜 상품도 의심하고, 그 판단은 모델이 더 잘한다.
 */
function sameKind(lines, query) {
  if (!query) return lines;
  const ok = ofKind(lines, query);
  return ok.length ? ok : lines;
}

/** 본품이 아닌 것 — 부속과 한쪽 유닛. */
const PART = /한쪽|왼쪽|오른쪽|유닛|부품|리필|호환|전용|케이스|커버|필름|파우치|가방|거치대|받침|보호|스트랩|이어팁|충전기|케이블|어댑터/;

/** 찾는 것과 같은 종류만, 물어본 모델·용량에 가까운 것부터 («에어팟 프로 3» 에 프로 2 가 먼저 나오지 않게). strict = 다른 모델이나 다른 종류일 수 있으면 뺀다. */
function ofKind(lines, query, strict) {
  try {
    const AIID = require('./_aiidentity');
    const c = AIID.buildContract({ query, userText: query, titles: lines.map(o => o.title) });
    const rank = x => (x.v.tier || 0) * 30 + C.optionGap(query, x.o.title) * 10 + C.missing(query, x.o.title);
    return lines.map(o => ({ o, v: AIID.verdict(c, o) }))
      .filter(x => !x.v.reasons.some(r => (strict ? /^(?:type|product-type|category|family|variant|model|model-line|brand)$/ : /^(?:type|product-type)$/).test(String(r.kind || ''))))
      .sort((a, b) => rank(a) - rank(b)).map(x => x.o);
  } catch (_) { return lines; }
}

/**
 * 물어본 모델과 똑같은 상품들의 번호 — 고른 상품(ref)이 다른 모델일 때만. 확실하지 않으면 [].
 * sharp = 값이나 살 때를 물었다: «갤럭시 S25 얼마야?» 에 S25 울트라도 다른 상품으로 본다.
 */
function exactRefs(question, lines, ref, sharp, name) {
  const asked = name || C.coreQuery(question);
  if (!C.namesModel(asked) || C.aside(question)) return [];
  try {
    const AIID = require('./_aiidentity');
    const c = AIID.buildContract({ query: asked, userText: asked, titles: lines.map(o => o.title) });
    const of = o => AIID.verdict(c, o);
    const gap = o => C.optionGap(asked, o.title);
    const other = o => !!sharp && C.extraGrade(asked, o.title);
    if (ref) {
      const chosen = lines.find(o => o.ref === ref);
      if (!chosen || (gap(chosen) < 2 && !other(chosen) && !of(chosen).reasons.some(r => /^(?:model|variant|family|product-type|storage|color)$/.test(String(r.kind || ''))))) return [];
    }
    // 물어본 용량·색이 상품명에 적힌 것부터.
    const plain = o => gap(o) * 20 + (C.coloursOf(asked).size && !C.coloursOf(o.title).size ? 10 : 0) + C.missing(asked, o.title);
    return lines.filter(o => of(o).tier === AIID.TIER.EXACT && gap(o) < 2 && !other(o)).sort((a, b) => plain(a) - plain(b)).map(o => o.ref);
  } catch (_) { return []; }
}

/**
 * 검색어 여러 개(비교 질문)를 나란히 찾는다. 하나라도 되면 ok. 전부 실패해야 실패.
 * lists = 검색어마다 찾은 것 전부, queries = 그 검색어, items = 고르게 섞어 줄인 것.
 */
const NOMINAL = 100;
async function searchAll(queries, deps, ms) {
  const qs = (queries || []).slice(0, MAX_QUERIES);
  const cap = ms > 0 ? Math.min(SEARCH_MS, ms) : SEARCH_MS;
  const results = await Promise.all(qs.map(q =>
    Promise.resolve().then(() => deps.search(q, cap)).catch(() => null)));
  // 1원 같은 값은 «문의하세요» 라는 뜻이라 최저가로 말하면 안 된다 (상담·렌탈 글).
  const lists = results.map((r, i) => (r && r.ok && Array.isArray(r.items) ? mainOnly(qs[i], r.items.filter(it => !it || !C.priceOf(it) || C.priceOf(it) >= NOMINAL)) : null));
  if (!lists.some(Boolean)) return { ok: false, items: [], lists: [], queries: [] };
  return { ok: true, items: pickAcross(lists), lists: lists.filter(Boolean), queries: qs.filter((q, i) => lists[i]) };
}

const keyOf = it => it && (it.productId ? `${it.productId}|${it.vendorItemId || ''}` : it.link || it.title);

/**
 * 검색어마다 한 개씩 번갈아 고른다. 조건(keep)은 줄이기 «전» 에 건다 —
 * 예전에는 8개로 줄인 뒤 예산을 걸어, 예산에 맞는 9번째 상품을 두고 «없어요» 라고 했다.
 */
function pickAcross(lists, keep, max) {
  const limit = max || MAX_PRODUCTS;
  const queues = (lists || []).map(l => (l || []).filter(it => it && (!keep || keep(it))));
  const seen = new Set();
  const out = [];
  for (let i = 0; out.length < limit && queues.some(q => q.length > i); i++) {
    queues.forEach(q => {
      const it = q[i];
      if (!it || out.length >= limit || seen.has(keyOf(it))) return;
      seen.add(keyOf(it));
      out.push(it);
    });
  }
  return out;
}

/**
 * 카드 번호를 빠뜨린 답에서 권한 상품을 찾는다. 권하는 문장이 가리키는 상품이 먼저고(«그램15를 추천해요»),
 * 그다음이 글에 이름이 그대로 적힌 순서다.
 */
function toldRefs(text, lines, L) {
  const only = s => {
    const full = lines.filter(o => s.includes(o.name));
    const got = full.length || !L.namesProduct ? full : lines.filter(o => L.namesProduct(s, o, lines));
    // 같은 상품을 파는 곳이 둘이면 앞의 것.
    return got.length && new Set(got.map(o => o.name)).size === 1 ? got[0].ref : '';
  };
  const out = [];
  V._internal.sentences(text).flat().forEach(s => {
    const m = RECOMMENDS.exec(s);
    if (!m || REFUSES.test(s)) return;
    // «A도 있지만 B를 추천해요» — 권한 것은 B 다.
    const ref = only(s.slice(0, m.index).split(/지만|는데|보다는?|대신|말고/).pop()) || only(s);
    if (ref && !out.includes(ref)) out.push(ref);
  });
  const written = lines.map(o => ({ ref: o.ref, at: text.indexOf(o.name) })).filter(x => x.at >= 0).sort((a, b) => a.at - b.at).map(x => x.ref);
  return out.concat(written.filter(ref => !out.includes(ref))).slice(0, 3);
}

/** 고른 상품(ref)이 아예 다른 모델인데, 물어본 그 모델의 다른 옵션(색·용량)은 목록에 있을 때 그 상품들. 아니면 []. */
function sameModel(question, lines, ref, name) {
  const asked = name || C.coreQuery(question);
  if (!C.namesModel(asked)) return [];
  try {
    const AIID = require('./_aiidentity');
    const c = AIID.buildContract({ query: asked, userText: asked, titles: lines.map(o => o.title) });
    const other = o => C.extraGrade(asked, o.title) || AIID.verdict(c, o).tier >= AIID.TIER.SIBLING;
    const chosen = lines.find(o => o.ref === ref);
    return chosen && other(chosen) ? lines.filter(o => !other(o)) : [];
  } catch (_) { return []; }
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
// 온전한 낱말일 때만 뗀다 — «비스포크 냉장고» 가 «스포크 냉장고» 가 되고, «비타민» 이 «타민», «좀약» 이 «약» 이 됐다.
const MODIFIER_RE = /(?<![가-힣])(?:(?:가성비|인기)(?:템|있는|좋은|많은)?|베스트|최고(?:의|로)?|좋은|괜찮은|무난한|좀|싸게|저렴(?:한|하게)?|비싼|지금|요즘|요새|올해|이번(?:에|엔)?|피곤[가-힣]*(?:\s*때)?|스트레스)(?![가-힣])\s*|(?:추천(?:템|좀)?(?!서)|사도\s*돼|사도\s*될까|사야\s*하나|사줘|해줘|해\s*주세요|알려\s*줘|알려줘|부탁(?:해요?|드려요|드립니다|합니다)?|해주세요|있을까|없을까|뭐가\s*좋|어때|어떄|어디서|좋을까|살\s*만한|쓸\s*만한|쓸만한|살만한|(?:목|허리|다리)\s*아(?:파(?:서|요)?|픈데?))\s*/g;

function stripModifiers(q) {
  return String(q || '').replace(MODIFIER_RE, '').replace(/\s+/g, ' ').trim();
}

/* ── 바깥 의존 ─────────────────────────────────────────────────── */

function defaultDeps() {
  const L = legacy();
  return {
    chat: o => require('./_llm').chat(o),
    search: (query, ms) => L.searchProducts(query, ms),
    attachHistory: items => L.attachHistory(items),
    resolveContext: selectors => L.resolveContext(selectors),
    selectorsFrom: cp => require('./_aicontext').selectorsFrom(cp),
    drops: () => require('./_hotdealtool').todayDrops(),
    catalog: async pid => (await require('./_aicontext').loadCatalogRows([pid])).map(require('./_aicontext').rowToItem),
    dealOf: (h, p, t) => require('./_deal').dealOf(h, p, t),
    today: () => require('./_price').kstToday()
  };
}

/* ── 지금 사기 좋은 것 ─────────────────────────────────────────── */

const BROWSE_HINT = '이 목록은 오늘 값이 내린 상품 중에서 지금이 살 때인 것만 서버가 골라 둔 것이다. 서로 다른 종류로 3개를 picks 에 넣고, text 에는 상품마다 누구에게 맞는지 짧게 한 문장씩만 쓴다.';

const DROPS_MS = 6000;
const DROPS_LOOK = 24;
const DROPS_TTL_MS = 10 * 60 * 1000;
let dropsMemo = { at: 0, items: null };

/** 오늘 값이 내린 상품 목록. 목록은 수집기가 돌 때만 바뀌므로 10분 동안 다시 읽지 않는다. 못 읽으면 빈 목록. */
async function loadDrops(deps, ms) {
  if (typeof deps.drops !== 'function' || ms < 500) return [];
  if (dropsMemo.items && Date.now() - dropsMemo.at < DROPS_TTL_MS && dropsMemo.from === deps.drops) return dropsMemo.items;
  let timer;
  try {
    const got = await Promise.race([Promise.resolve().then(() => deps.drops()), new Promise(r => { timer = setTimeout(r, Math.min(DROPS_MS, ms), null); })]);
    if (!Array.isArray(got)) return [];
    if (got.length) dropsMemo = { at: Date.now(), items: got, from: deps.drops };
    return got;
  } catch (e) {
    console.warn(`[ai-lite] 오늘 내린 상품을 읽지 못함(검색만으로 진행): ${e.message}`);
    return [];
  } finally { clearTimeout(timer); }
}

/** 상품 이름이 적힌 질문이면 그 상품만 — 낱말이 모두 들어 있어야 한다. */
function dropsOf(noun, items) {
  const words = noun.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  const hit = items.filter(it => { const t = String(it.title || '').toLowerCase().replace(/\s+/g, ''); return words.every(w => t.includes(w)); });
  return hit.length ? mainOnly(noun, hit) : [];
}

/**
 * 지금 사도 되는 것만, 많이 싸진 것부터. 하나도 없으면 null (그때는 고르지 않고 사실대로 보여 준다).
 * 판정은 카드·상품 창과 같은 _buytiming 이다. 할인 폭은 30%까지만 센다 — 그보다 큰 것은 대개 부풀린 값이다.
 */
const FAMILIAR = new RegExp(C.MAKERS.flat().concat('위닉스', '앤커').filter(n => n.length > 1).join('|').replace(/[.+]/g, '[$&]'), 'i');
function buyableOf(items, today, statOf, browse) {
  const T = require('./_buytiming');
  // 이름난 상품을 먼저 — 아무거나 싸다고 권하지 않는다.
  const known = t => { try { return FAMILIAR.test(t) || require('./_aiidentity').namesBrand(t) ? 1 : 0; } catch (_) { return 0; } };
  const rows = items.map((it, i) => {
    const st = statOf(it);
    const t = st && T.timingOf(st.recent, C.priceOf(it), today);
    if (!t || (t.call !== 'low' && t.call !== 'flat')) return null;
    return { it, i, low: t.call === 'low', off: Math.min(0.3, Math.max(0, 1 - C.priceOf(it) / t.typical)), brand: known(it.title) };
  }).filter(Boolean);
  if (!rows.length) return null;
  // 상품 이름 없이 «살 만한 거» 를 물었으면 정말 싸진 것만 — 값이 그대로인 것은 «오늘 싸게 나온 것» 이 아니다.
  const lows = rows.filter(r => r.low);
  return (browse && lows.length >= 3 ? lows : rows).sort((a, b) => (b.low - a.low) || (b.brand - a.brand) || (b.off - a.off) || (a.i - b.i)).map(r => r.it);
}

/* ── 화면 상품 ─────────────────────────────────────────────────── */

const sameOffer = (it, sel) => !!it && !!sel && String(it.productId || '') === String(sel.productId || '')
  && (!sel.vendorItemId || String(it.vendorItemId || '') === String(sel.vendorItemId));

/** 화면에는 있는데 서버가 지금 가격을 모르는 상품 — 이름으로 한 번 찾아 «같은 상품·같은 옵션» 일 때만 쓴다. */
async function relocate(sel, deps, ms) {
  const name = cutName(sel && sel.title);
  if (!name || ms < 1500) return null;
  let hit = null;
  try {
    const r = await deps.search(name, Math.min(SEARCH_MS, ms));
    hit = ((r && r.ok && r.items) || []).find(it => sameOffer(it, sel)) || null;
    if (hit) await deps.attachHistory([hit]);
  } catch (_) { /* 못 찾은 것으로 */ }
  return hit;
}

/**
 * 붙여넣은 쿠팡 링크의 상품. 우리 기록 → 이름으로 검색(같은 상품·같은 옵션) → 기록이 있는 다른 옵션 순으로 찾는다.
 * @returns {Promise<{sel:object, ctx:object, item:object|null, note:string}>}
 *   note = 링크와 딱 맞지 않을 때 함께 밝힐 말
 */
async function openLink(link, deps, left) {
  const sel = { productId: link.productId, vendorItemId: link.vendorItemId, mall: '쿠팡', mallId: '쿠팡', title: link.name };
  let known = null;
  try { known = ((await deps.catalog(link.productId)) || []).find(it => it && it.isCoupang) || null; } catch (_) { /* 기록 없이 */ }
  if (known) {
    sel.title = known.title;
    if (!sel.vendorItemId) sel.vendorItemId = known.vendorItemId;
  }
  const check = async s => { try { return (await deps.resolveContext([s])) || {}; } catch (_) { return {}; } };
  const ctx = await check(sel);
  let item = (ctx.verified || [])[0] || await relocate(sel, deps, left(SEARCH_MS));
  let note = item && !link.vendorItemId ? '옵션마다 값이 다를 수 있어요.' : '';
  if (!item && known && known.vendorItemId !== sel.vendorItemId) {
    item = ((await check({ ...sel, vendorItemId: known.vendorItemId })).verified || [])[0] || null;
    if (item) note = '링크의 옵션은 아직 기록이 없어서, 같은 상품의 다른 옵션으로 답했어요.';
  }
  return { sel, ctx, item, note };
}

/** «50% 할인이라는데 진짜야?» — 사용자가 말한 정가·할인율을 우리가 본 값과 견준다. */
function discountText(line, hist, today, question) {
  const T = require('./_buytiming');
  const recent = (hist && hist.recent) || [];
  const t = recent.length ? T.timingOf(recent, line.price, today) : null;
  // 평소의 3배가 넘는 값은 다른 상품 값이다 — 판정과 같은 기준으로 뺀다.
  const high = t ? Math.max(0, ...recent.map(x => Number(x.p)).filter(v => v < t.typical * T.OUTLIER)) : 0;
  const pct = /(\d{1,2})\s*(?:%|퍼센트|프로(?![가-힣]))/.exec(question);
  return V.discount(line, t, high, { list: Math.max(0, ...wonAmounts(question), ...bareMan(question)), pct: pct ? Number(pct[1]) : 0 });
}

/** «정가 6만인데» — 원을 붙이지 않은 금액. */
function bareMan(text) {
  return (String(text || '').match(/\d+(?:\.\d+)?(?=\s*만)/g) || []).map(n => Math.round(Number(n) * 10000));
}

/* ── 물어본 것과 맞는 상품만 (_ai-check) ───────────────────────── */

/**
 * 무엇과 맞춰 볼지. 질문에 상품이 적혀 있으면 그 말로 찾은 것 전부를 보고, «더 싼 거 없어?» 처럼 적지 않았거나
 * 비교·선물처럼 검색어가 여럿인 질문이면 검색어마다 따로 본다.
 * @param {{name:string}} o  name = 말이 길 때 상품 이름만 (C.aim), buyable = «지금 싸게 나온 ○○» 처럼 할인을 물었나
 * @returns {Array<{text:string, queries:string[], M:object, lists:Array[]}>}  text = 맞춰 볼 말, queries = 이 상품들을 찾은 검색어
 */
function fitGroups(o) {
  const own = o.buyable ? o.name || o.noun : C.coreQuery(o.target);
  // «삼성으로» 처럼 무엇을 찾는지 적지 않은 말이면 앞 대화까지 이은 상품 구절이다.
  const text = o.buyable ? own : o.option || (own && !o.name && plainQuery(o.question, '', o.thread) !== own ? plainQuery(o.question, '', o.thread) : o.question);
  const used = CK.asksUsed([o.question, ...(o.queries || [])].join(' '));
  const titles = lists => [].concat(...lists).map(it => it && it.title);
  const group = (words, lists, queries, want, name, other) => ({ text: name || words, queries, lists, M: CK.matcher(words, titles(lists), { used, name, other, searched: o.planned ? (o.queries || []).join(' ') : '', ...(want === undefined ? {} : { want }) }) });
  // «비슷한 거 찾아줘» — 검색어에 앞 상품의 이름이 남아 있어도 종류만 맞춰 본다.
  if (!o.compared && !o.name && !o.option && !o.want && C.wantsOther(o.question)) {
    // «비슷한 거 삼성으로» 라고 회사를 말했으면 그 회사 것이어야 한다.
    const maker = C.addedMaker(o.question);
    return o.lists.map((l, i) => {
      const q = o.askedFor[i] || own || '';
      return group(!maker || q.includes(maker) ? q : `${maker} ${C.kindOf(q)}`.trim(), [l], [q], maker ? undefined : null, '', !maker);
    }).filter(g => g.lists[0].length);
  }
  // 비교 질문을 한 검색어로 찾았으면 상품마다 따로 맞춰 본다 — «그램15 그램16» 이라는 상품은 없다.
  // 오늘 내린 상품의 목록은 검색 결과와 같은 이름으로 찾은 것이라 함께 본다.
  const many = o.buyable ? (o.queries || []).length > 1 : o.lists.length > 1;
  const sides = o.compared && !many ? sideNames(o.question, o.queries) : [];
  if (sides.length > 1) return sides.map(side => group(side, o.lists, [side]));
  if (own && !(many && (o.compared || !o.want))) return [group(text, o.lists, o.askedFor, text === o.target ? o.want : undefined, text === o.question ? o.name : '')];
  return o.lists.map((l, i) => group(o.askedFor[i] || own || '', [l], [o.askedFor[i] || own])).filter(g => g.lists[0].length);
}

function siftGroup(g, allowed, inBudget) {
  const items = [].concat(...g.lists);
  const all = pickAcross(g.lists, allowed, items.length);
  // 질문의 말(«운동할 때 쓸 거야»)로도, 검색어로도 아무 상관이 없을 때만.
  if ([g.text, ...g.queries].every(q => CK.unrelated(q, items.map(it => it && it.title)))) return { state: 'none', items: [], beyond: [], far: [], lost: true };
  const got = CK.sift(all, g.M, { fits: inBudget, price: C.priceOf });
  // 종류로 물었는데 맞는 것이 하나도 없으면 맞춰 보는 규칙이 틀렸을 수 있다 — 거르지 않고 모델에게 맡긴다.
  if (got.state !== 'none' || g.M.named || got.beyond.length || got.far.length) return got;
  const rest = all.filter(it => !g.M.of(it.title).sure);
  return { ...got, items: rest.filter(inBudget), lost: all.length > 0 && !rest.length };
}

/* ── 문장 단위 금액 확인 ───────────────────────────────────────── */

/**
 * 근거 없는 금액이 든 문장만 버린다. 남은 말이 절반도 안 되면 그 답은 통째로 믿지 않는다.
 * (예전에는 한 문장 때문에 글 전체를 버리고 상품 목록만 내보냈다.)
 */
function dropUnknownPrices(text, known, L) {
  const bad = s => L.unverifiedWon(s, known).length > 0 || wonAmounts(s).some(n => !known.has(n)) || bareUnknownWon(s, known).length > 0;
  if (!bad(text)) return { text, dropped: 0 };
  let kept = 0, dropped = 0;
  const out = V._internal.sentences(text).map(line => line.filter(s => {
    if (!s.trim()) return true;
    if (bad(s)) { dropped++; return false; }
    kept++;
    return true;
  }).join(' ')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text: kept >= dropped && !bad(out) ? out : '', dropped: Math.max(1, dropped) };
}

/* ── 본체 ──────────────────────────────────────────────────────── */

/** 글이 상품을 권하는 말인가 · «권할 만한 게 없다» 는 말인가. */
const RECOMMENDS = /추천(?:해|드|합|할)|권(?:해|합|할|하고)|골랐|고르면|제격/;
const REFUSES = /확인된\s*(?:상품|제품)[^.!?\n]{0,4}없|추천(?:하지|드리지|(?:하|드리)기\s*어(?:렵|려)|할\s*(?:만한\s*)?(?:상품|제품|것|게)[^.!?\n]{0,8}없)|권하지|찾지\s*못|못\s*찾|맞는\s*(?:상품|제품|것|게)[^.!?\n]{0,8}없/;
const FOUND_ONE = /(?:상품|제품|모델)\s*(?:이에요|예요|입니다|이\s*있|을\s*(?:찾|골))|추천(?:해|드|합)|골랐|찾았|정리했/;
const NEGATIVE = /없|못|않|아니|아닙|아닌|다르|다른|다릅|모르|몰라|어렵|어려|힘들|힘드|실패|불가|품절|단종|비어/;
const WANTS = /사려|사고\s*싶|필요|부탁|구해|구하|찾고|찾는/;
const PRICE_ASK = /얼마|최저가|가격|판매가|현재가|결제(?:가|액|\s*금액)|실구매가|몇\s*원|어디서\s*(?:사|파|팔|구)|파는\s*(?:곳|데)/;
/** 사거나 찾는 말인가 («써 달라 · 지어 달라» 는 아니다). 검색 계획을 못 받았을 때만 쓴다. */
const shops = q => !/(?:써|지어)\s*(?:줘|주)/.test(q)
  && (V.asksTiming(q) || PRICE_ASK.test(q) || WANTS.test(q) || /추천|찾아|검색해|보여|골라|뭐\s*(?:사|살)|살\s*만|어떤\s*(?:게|거|걸|것|제품)|주문|구매/.test(q));
/**
 * «제일 싼 세탁기» · «노트북 최저가» — 맞는 것 가운데 가장 싼 하나를 묻는 말. 때를 묻는 말(«언제가 제일 싸?» · «지금 최저가야?» · «역대 최저가»)은 아니다.
 * 검색 순서대로 여덟 개만 모델에게 보여 주었더니 열째에 있던 가장 싼 무선청소기를 빼놓았고, 목록으로 답할 때도 380,000원짜리를 249,000원짜리보다 먼저 적었다 (실제 검색 결과로 잼 2026-12-28).
 */
const ASKS_CHEAPEST = /(?:제일|가장|젤|최고로)\s*(?:싼|싸|저렴)|최저가|최저\s*가격/;
const ASKS_WHEN = /(?:지금|현재|오늘)\s*(?:이\s*)?최저가|최저가\s*(?:야|이야|예요|이에요|인가|인지|일까|맞)|알림|언제|시기|시점|요일|(?:몇|\d+)\s*월|역대|사상|(?:었|였)(?:어|나|던)|적이?\s*있/;
/** 지금 살지 묻는 말. «언제 사는 게 싸?» 처럼 때만 묻는 말은 아니다. */
const ASKS_NOW = /(?:지금|오늘|당장|이번\s*(?:주|달)에?)\s*(?:바로\s*)?(?:사|구매|구입|살|질러)|사도\s*(?:돼|되|될|괜찮)|살까|얼마|최저가/;
/** «그럼 애니웨어 3S는?» — 이름만 바꿔 물은 말. */
const SHORT_ASK = /^\s*(?:(?:그럼|그러면|그렇다면|그렇담|아니면|혹시|음+|아|오)[\s,]+)*[^?？!.\n]{1,40}?(?:은|는)\s*요?\s*[?？~]*\s*$/;
/**
 * 짧게 물은 말이 다른 상품의 이름인가 («에어팟 4는?» · «아이폰 17 프로는?» · «헤드폰은?»).
 * «무게는?» · «에어팟 4 무게는?» 은 성질을 묻는 말이라, 앞에서 살 때를 물었어도 살 때로 답하면 안 된다. 모르는 낱말로 끝나면 잇지 않는다.
 */
const SPEC_NAME = /(?:블루투스|usb|hdmi|wi-?fi|와이파이|타입|type|(?<![가-힣])램|ram|ssd|ddr|버전|ipx?|bt)\s*[a-z]?\d/i;
function otherName(question, queries) {
  const own = C.coreQuery(question.replace(/(?:은|는)\s*요?\s*[?？~]*\s*$/, '')), body = own.replace(/(?:\s*(?:프로|맥스|플러스|울트라|미니|에어|라이트|pro|max|plus|ultra|mini|air|lite|fe|se))+$/i, '').trim(), tail = body.split(/\s+/).pop() || '';
  if (!own || !body) return !!own;
  // «갤럭시 S25 카메라는?» 은 그 전화기의 카메라 이야기다.
  if (/^(?:카메라|스피커|키보드|마이크|이어폰|충전기|펜|화면)$/.test(tail) && (C.wanted(body.split(/\s+/).slice(0, -1).join(' '), []) || {}).model) return false;
  // 번호로 끝나면 («애니웨어 3S») 모델이 고른 검색어에서 그 회사를 확인한다. «블루투스 5.3은?» 은 규격이다.
  if (/\d/.test(tail)) return /[가-힣a-z]{2,}\s*[a-z]{0,3}\d/i.test(body) && !SPEC_NAME.test(body) && (!!C.wanted(body, []) || queries.some(q => !C.missing(body, q) && !!C.wanted(q, [])));
  return !!C.wanted(tail, []) || (!!(C.wanted(body, []) || {}).line && !!C.knownLine(tail)) || require('./_convstate').categoryNounsOf(tail).length > 0;
}
/** 값을 넘기지 말라는 말. «10만원 정도» 와 달리 훨씬 싼 것도 맞다. */
const AT_MOST = /이하|이내|미만|까지|안(?:으로|에서|쪽)|넘지|최대/;
/**
 * 받을 사람과 값만 말한 선물 질문에서 한 번 더 찾을 말 («부모님 선물 10만원 정도로 추천해줘» → «부모님 선물 10만원대»).
 * 모델이 고른 «홍삼 선물세트» 에는 아기 병풍과 입장권이 나왔고, 이 말에는 8만~9만원짜리 선물이 나왔다 (실측 2026-12-28).
 */
function giftQuery(question, c) {
  const words = C.coreQuery(question).split(/\s+/), at = words.findIndex(w => /^선물|선물$/.test(w)), value = (c && (c.budgetMin || c.budgetSaid)) || 0;
  if (at < 0 || value < 10000 || AT_MOST.test(question)) return '';
  const { OCCASION, GIVEN_TO } = require('./_ai-traits'), who = words.slice(0, at).concat(words[at].replace(/선물.*$/, '') || []);
  if (!who.every(w => OCCASION.test(w) || GIVEN_TO.test(w)) || !words.slice(at + 1).every(w => /^(?:생각|드리|드릴|줄|주려|주고|보내|하려|알맞|센스|실용|특별|의미|감동|고급|부담)/.test(w))) return '';
  return `${words.slice(0, at).concat(words[at].replace(/선물.*$/, '선물')).join(' ')} ${Math.floor(value / 10000)}만원대`;
}
const COMPARE_ASK = /비교|차이|\bvs\b|둘\s*중|셋\s*중|중에\s*(?:뭐|어떤|어느)|뭐가\s*(?:더\s*)?나/i;
/** «에어팟 프로 3 가격 비교해줘» — 상품 하나의 값을 견주는 말이라, 상품 둘을 적었을 때만 비교 질문이다. */
const PRICE_COMPARE = /(?:가격|최저가|값|시세)\s*(?:을|를|도|좀|이)?\s*(?:비교|차이)/g;
/** «소니랑 에어팟 중 뭘 고를까» 처럼 둘을 이어 적고 고르라는 말. */
const JOINED = /[가-힣A-Za-z0-9](?:이?랑|하고|와|과|이나|\s+vs\.?)\s+\S.*중(?:에서?|에는)?\s*(?:뭐|뭘|무엇|어떤|어느|더|하나|골라|고르|추천)/i;
/** 잇는 말 없이 둘을 견주는 말 («삼성이 나아 LG가 나아?» · «A 살까 B 살까?» · «A 아니면 B?» · «삼성이야 엘지야?»). */
const CHOOSE = '(?:나아|나을까|나은가|낫나|좋아|좋을까|좋은가|좋나|살까|살지|고를까|할까|싸|저렴)';
const EITHER = new RegExp(`${CHOOSE}\\S*\\s+\\S.*${CHOOSE}|아니면|(?<![a-z])or(?![a-z])|또는|혹은|(?:이?야|이에요|예요|인가|인지|이?냐)\\s+\\S+(?:야|이에요|예요|인가|인지|냐)\\s*[?？]*\\s*$`, 'i');
const WHICH = /둘\s*(?:중|다)|(?:뭐|뭘|무엇|어느|어떤|어디|누가)\S*\s*(?:(?:걸|거|게|쪽|것|제품|상품|회사|브랜드)\S{0,2}\s*)?(?:(?:더|제일|가장|젤|좀)\s*)?(?:사|살|고르|고를|골라|추천|나을|나아|낫|좋|싸|싼|저렴)/;
/** 둘 가운데 어느 쪽이 싼지 묻는 말. */
const CHEAPER_SIDE = /(?:가격|최저가|값|시세)\s*(?:을|를|도|좀|이)?\s*(?:비교|차이)|(?:뭐|뭘|무엇|어느|어떤|어디|누가|둘\s*중)[^?？]*(?:싸|싼|저렴)|(?:싸|저렴)\S*\s+\S.*(?:싸|저렴)|더\s*(?:싸|저렴해|저렴하)|보다[^?？]*(?:싸|쌀까|저렴해|저렴하|저렴할)/;
/**
 * 검색어마다 그 검색어에만 있는 말이 질문에도 적혀 있는가 («삼성 세탁기» · «LG 세탁기»). «LG 말고 삼성» 의 LG 는 세지 않는다.
 * nested — «아이폰 17 살까 아이폰 17 프로 살까?» 처럼 한쪽 이름이 다른 쪽에 들어 있어도 되는가.
 */
const CALLED = C.MAKERS.concat(require('./_ai-v32-brands').BRANDS.map(b => b[1])).map(all => all.map(n => n.toLowerCase().replace(/\s+/g, '')));
const namedSides = (q, queries) => {
  const tight = String(C.positiveOf(q)).toLowerCase().replace(/\s+/g, ''), words = queries.map(x => String(x).toLowerCase().split(/\s+/).filter(w => w.length > 1));
  const names = w => { const x = w.replace(/(?<=.)전자$/, ''); return CALLED.find(all => all.includes(x)) || [x]; }, says = w => names(w).some(n => tight.includes(n));
  const mine = words.map((ws, i) => ws.filter(w => !words.some((o, j) => j !== i && o.includes(w))));
  return mine.map((ws, i) => (ws.some(says) ? 'own' : !ws.length && words[i].every(says) ? 'part' : ''));
};
const eachNamed = (q, queries, nested) => { const at = namedSides(q, queries); return at.includes('own') && at.every(x => x === 'own' || (nested && x === 'part')); };
/** «… LG가 나아?» · «… 더 싸지 않아?» 로 끝나는 말. «더 좋아 보이는데 얼마야?» · «더 저렴한 거 없어?» 는 아니다. */
const BETTER = /(?:나아|나을|나은가|나은지|낫|좋아|좋을|좋은가|좋은지|좋나|싸|쌀까|저렴해|저렴하|저렴할)[가-힣]*(?:\s*않[가-힣]*)?[\s?？.!~]*$/;
/** 견주는 상대 («LG 거랑 비교하면» 의 LG 거 · «이거보다» 의 이거). */
const VERSUS = /((?:\S+\s+){0,2}\S+?)(?:(보다)(?=\s)|(?:이?랑|하고|와|과)\s*(?:비교|견주|견줘|차이))/;
/**
 * 새로 찾을 상품 하나를 방금 본 상품과 견주는 말인가 («LG 거랑 비교하면 어때?» · «이거보다 LG가 나아?» · «LG가 더 싸지 않아?»).
 * «아이폰보다 갤럭시가 나아?» 는 둘 다 새 상품이다 — 앞에서 보던 세탁기를 끌어오면 안 된다.
 */
function againstShown(q, queries, titles, chat) {
  const own = w => namedSides(w, queries)[0] === 'own';
  if (queries.length !== 1 || !own(q)) return false;
  if (V.points(q) && (EITHER.test(q) || JOINED.test(q))) return true;
  const m = chat ? VERSUS.exec(q) : null;
  if (m) {
    const here = V.points(m[1]) || m[1].split(/\s+/).some(w => w.length > 1 && titles.some(t => String(t).toLowerCase().includes(w.toLowerCase())));
    return m[2] ? BETTER.test(q) && (here || (own(m[1]) && V.points(q))) : here || own(m[1]);
  }
  const more = chat && BETTER.test(q) ? /((?:\S+\s+)?\S+?)(?:이|가|은|는|게|거)\s*더\s/.exec(q) : null;
  return !!more && own(more[1]);
}
/** 견주는 상품마다 나눈다 («그램15랑 그램16 비교해줘» → 그램15 · 그램16 비교해줘). */
const sidesOf = q => String(q || '').split(/(?:이?랑|하고|와|과|이나|\bvs\b\.?|,)\s+/i).map(x => x.trim()).filter(Boolean);
/** 견주는 상품들의 이름. «쿠팡이랑 네이버 가격 비교해줘» 의 쿠팡처럼 검색어에 없는 쪽은 상품이 아니다. */
const sideNames = (q, queries) => {
  const all = sidesOf(q).map(x => ({ core: C.coreQuery(x), name: C.aim(x, queries, true) })).filter(x => x.core);
  const told = all.some(x => x.name !== null);
  return all.filter(x => !told || x.name !== null || C.namesModel(x.core)).map(x => x.name || x.core);
};

/**
 * @param {{question:string, history?:Array<{role,content}>, contextProducts?:Array, view?:{source?:string},
 *   memory?:object, lastProduct?:string}} input
 *   history       호출부가 서명 검증을 마친 모델 메시지 (api/ai.js historyMessage)
 *   memory        api/_convstate.js resolve 결과 — 앞 대화의 예산·제외 조건
 *   lastProduct   앞 대화에서 마지막으로 찾던 상품
 * @returns {Promise<{text:string, items:Array, followups:Array, engine:'lite', lite:Object, remember:Object}>}
 *   remember = 다음 질문에 이어 갈 것 {product?, avoid, about?} — 호출부가 서명 상태에 넣고 응답에서는 뺀다
 */
async function answer(input, depsIn) {
  const deps = { ...defaultDeps(), ...(depsIn || {}) };
  const L = depsIn && depsIn.legacy ? depsIn.legacy : legacy();
  const startedAt = Date.now();
  const left = cap => Math.max(0, Math.min(cap, TOTAL_MS - (Date.now() - startedAt)));
  // 쿠팡 링크를 붙여 넣었으면 이번 질문은 그 상품 이야기다. 링크만 있으면 «이거 지금 사도 돼?» 로 읽는다.
  const link = K.read(input && input.question);
  let question = link ? link.question || '이거 지금 사도 돼?' : clean(input && input.question, 800);
  const history = (Array.isArray(input && input.history) ? input.history : []).slice(-MAX_HISTORY_TURNS);
  const today = deps.today();
  const trace = { planned: false, searched: false, products: 0, llm: 'skip', gate: [] };

  // 조건 — 앞 대화에서 이어받은 것에 이번 질문을 겹친 값. 상태가 없으면 이번 질문만 읽는다.
  const SI = require('./_shopintent');
  const conv = (input && input.memory) || null;
  const now = SI.parseConstraints(question);
  const constraints = (conv && conv.next && conv.next.constraints) || now;
  const before = {
    avoid: C.avoidList(constraints.avoid),
    conditions: (conv && conv.next && conv.next.excludedConditions) || []
  };
  const lastProduct = clean(input && input.lastProduct, 60);
  /*
   * 앞에서 말한 예산은 그때 찾던 상품의 예산이다 — «3만원 이하 노트북» 뒤에 «G304 마우스 최저가» 를 물으면
   * 39,900원짜리 G304 를 보여 줘야 한다. 다른 종류로 넘어갔거나, 이름을 적어 값만 묻거나, 모델 하나를 콕 집으면 걸지 않는다.
   */
  const CS = require('./_convstate');
  const budgetNow = !!(now.budgetMax || now.budgetMin);
  const named = !conv || budgetNow || conv.next.budgetScope === 'global' || C.asksCheaper(question) ? '' : C.coreQuery(question);
  const moved = !!named && (CS.productKindChanged(conv.next.budgetProduct || lastProduct, named)
    || (!V.asksRecommend(question) && (PRICE_ASK.test(question) || C.namesModel(named))));
  const memoryLine = conv && conv.carried
    ? clean(CS.summaryLine({ ...conv.next, product: lastProduct || conv.next.product }, !moved), 300) : '';

  // 화면 상품 — 브라우저 값은 선택자만 쓰고 서버 카탈로그로 다시 확인한 것만 (api/ai.js resolveContext).
  let source = clean(input && input.view && input.view.source, 10);
  let ctx = {};
  let selectors = link ? [] : deps.selectorsFrom(input && input.contextProducts) || [];
  let note = '';
  if (link) {
    source = 'link';
    const opened = link.productId ? await openLink(link, deps, left) : null;
    if (opened && (opened.item || opened.sel.title === '' || !link.name)) {
      ctx = opened.item ? { verified: [opened.item] } : opened.ctx;
      selectors = [opened.item ? { ...opened.sel, vendorItemId: opened.item.vendorItemId || '' } : opened.sel];
      note = opened.note;
    } else if (link.name) {
      // 상품 번호를 모르거나 그 상품을 못 찾았다 — 함께 붙여 온 이름으로 찾는다.
      question = `${link.name} ${link.question || '지금 사도 돼?'}`;
      if (link.productId) note = '링크와 똑같은 상품은 찾지 못해서, 같은 이름으로 찾은 상품이에요.';
    }
  } else if (selectors.length) {
    try { ctx = (await deps.resolveContext(selectors)) || {}; } catch (_) { ctx = {}; }
  }
  const contextItems = ctx.verified || [];
  // «두 번째 거» 는 화면 순서다 — 서버가 확인하지 못한 자리도 비워 두지 않는다.
  const shown = selectors.map(sel => contextItems.find(it => sameOffer(it, sel)) || { missing: sel, title: sel.title });
  // 상품 창의 「AI에게 묻기」는 상품 이름을 통째로 적어 보낸다 — 화면 상품의 이름은 «이거» 와 같은 말이다.
  const flat = v => clean(v, 800).replace(/\s+/g, ' ');
  let asked = flat(question);
  const nameAt = shown.findIndex(it => flat(it.title).length > 3 && asked.includes(flat(it.title)));
  if (nameAt >= 0) asked = asked.replace(flat(shown[nameAt].title), '이거');
  // «필립스 거 지금 사도 돼?» — 앞에서 보여 준 것을 이름으로 불러도 «이거» 와 같다.
  const calledAt = nameAt < 0 && !link && !V.asksRecommend(question) ? C.namedAmong(question, shown) : -1;
  if (calledAt >= 0) asked = C.withoutName(question);
  const at = nameAt >= 0 ? nameAt : calledAt >= 0 ? calledAt : V.focusOf(question, shown, { point: source !== 'search' && source !== 'wish' });

  // «화이트는 얼마야?» — 옵션만 바꿔 물었으면 앞에서 이야기한 상품의 그 옵션이 물어본 상품이다.
  let option = link || nameAt >= 0 || calledAt >= 0 ? ''
    : C.withOption(question, C.namesModel(lastProduct) || !contextItems[0] ? lastProduct : cutName(contextItems[0].title));

  const lineOf = (it, ref) => productLine(ref, L.normItem(L.fromSearchResult(it)), today, deps);
  const cardOf = it => L.toCard(it, L.normItem(L.fromSearchResult(it)).hist);
  /** 응답 모양 하나. chosen = 카드 순서대로의 상품 줄. */
  const reply = (body, cards, chosen, o) => {
    const top = cards[0];
    const text = [body, top && note, top && V.sellerOnly(question, body)].filter(Boolean).join('\n');
    const out = { text, items: cards, followups: [], engine: 'lite', lite: trace };
    let about = null;
    // 결론을 말한 답에만 — «이거 방수 돼?» 에 «○○원 되면 알려줘» 를 붙이지 않는다.
    if (top && top.productId && o && o.lead) {
      const t = chosen[0].timing;
      out.topProductId = top.productId;
      about = { productId: top.productId, vendorItemId: top.vendorItemId || '', mall: top.mall, index: 0 };
      // «추천 상품» 표시는 정말 권한 상품에만 — «이거 지금 사도 돼?» 의 답이 «기다리세요» 인데 추천이라고 붙이지 않는다.
      if (!o.asked) out.topRecommendation = about;
      out.followups = o.browse ? ['지금 살 만한 거 더 보여줘'] : V.followups({ picks: chosen, lines: o.lines || chosen, searched: trace.searched, compared: !!o.compared,
        timing: !!o.timing, cheaper: C.asksCheaper(question) });
      // «○○원 되면 알려줘» — 더 쌌던 값이 있을 때만. 화면이 카드 0번으로 알림 창을 채운다.
      if (t && t.target > 0 && t.target < chosen[0].price) out.alert = { index: 0, target: t.target };
    }
    out.remember = { avoid: before.avoid, ...(o && o.remember), ...(about && { about }) };
    return out;
  };

  // «너한테 물어보면 뭐가 좋아?» — 서사가 하는 일은 코드가 답한다 (_ai-about).
  const self = link ? null : ABOUT.asked(question, !selectors.length);
  if (self) {
    trace.fast = 'about';
    const said = ABOUT.reply(self);
    return { ...reply(said.text, [], []), followups: said.followups };
  }

  // 상품을 알 수 없는 링크 — 짧은 링크는 열어 보지 않는다 (_coupanglink). 이름을 묻는다.
  if (link && !contextItems.length && !link.name && !(selectors[0] && selectors[0].title)) {
    trace.fast = 'link';
    return reply(link.productId
      ? '**아직 기록이 없는 상품이에요.**\n상품 이름을 함께 붙여 주시면 지금 가격을 찾아볼게요.'
      : '**어떤 상품인지 알 수 없는 링크예요.**\n상품 이름도 함께 붙여 주세요.', [], []);
  }

  /*
   * «이거 지금 사도 돼?» — 상품 하나의 살 때만 물었으면 답은 이미 기록에 있다. 모델을 부르지 않는다.
   * 물을 때마다 같은 답이 나오고, 1초 안에 끝난다.
   */
  const doubt = V.asksDiscount(asked);
  if (at >= 0 && !option && (doubt || V.onlyTiming(asked))) {
    const missing = shown[at].missing;
    const it = missing ? (link ? null : await relocate(missing, deps, left(SEARCH_MS))) : shown[at];
    const line = it && lineOf(it, 'P1');
    if (line && line.timing) {
      trace.fast = 'timing';
      // 찾던 것과 다른 종류의 상품이면 이제부터 이야기하는 것은 이 상품이다 («더 싼 건 없어?»).
      const kind = lastProduct.split(/\s+/).pop();
      const moved = !kind || !String(it.title || '').includes(kind);
      const hist = doubt ? L.normItem(L.fromSearchResult(it)).hist : null;
      return reply(doubt ? discountText(line, hist, today, asked) : V.lead(line, { timing: true }), [cardOf(it)], [line], { timing: true, lead: true, asked: true, remember: moved ? { product: cutName(it.title) } : {} });
    }
    if (missing && !it) {
      trace.fast = 'unseen';
      const old = (ctx.historyOnly || []).find(h => sameOffer(h, missing));
      return reply(V.unseen(missing.title ? shortName(missing.title) : '', old && old.hist, today), [], []);
    }
  }

  /*
   * «지금 살 만한 거 추천해줘» · «오늘 싸게 나온 노트북» — 오늘 실제로 값이 내린 상품에서 먼저 고른다.
   * 상품 이름이 없으면(browse) 검색도 계획도 필요 없다. 화면의 상품들을 두고 물었으면 그 안에서 고른다.
   */
  const buyable = !link && C.wantsBuyable(question);
  const noun = buyable ? C.coreQuery(question) : '';
  /** 앞에서 보던 상품의 종류 («무선 이어폰»). */
  const kindNow = C.kindOf((contextItems[0] || {}).title || lastProduct);
  /** «지금 사도 되는 비슷한 거 화이트로» 처럼 새 조건을 붙였나. «비슷한 이어폰» 의 이어폰은 새 조건이 아니다. */
  const narrowed = !!option || noun.split(' ').some(w => w && !/^(?:다른|유사한|대신|가격대)$/.test(w) && !kindNow.split(' ').includes(w));
  const browse = buyable && !noun && !C.asksSimilar(question) && !(contextItems.length && (source === 'search' || V.points(question)));
  const dropsJob = browse || noun ? loadDrops(deps, left(SEARCH_MS)) : null;

  const p = browse ? { search: false, queries: [], maxPrice: null, minPrice: null, planned: false }
    : await plan(question, history, contextItems.length > 0, deps, {
      screen: contextItems.slice(0, MAX_PRODUCTS).map(it => shortName(it.title)), memory: memoryLine, ms: left(PLAN_MS), last: lastProduct, thread: conv ? conv.next.product : ''
    });
  trace.planned = p.planned;
  // 계획을 못 세웠으면 말만 보고 정한다 — 화면 상품을 가리키지 않는 질문은 새로 찾는 질문이다.
  if (!browse && !p.planned && contextItems.length && source !== 'modal' && !link && !V.points(question) && !V.asksTiming(question)) p.search = true;
  if (option && !(p.planned && p.search)) { p.search = true; p.queries = [option]; }
  /*
   * «비스포크 냉장고 지금 사는 게 나아 설날에 사는 게 나아?» — 이름 있는 상품을 지금 살지 물었는데, 계획이 일반 질문으로 보고 찾지 않았다 (실제 GPT 시험 17번).
   * 그 상품의 가격 기록은 우리에게 있다. «에어컨 여름에 사야 해?» 처럼 종류와 때만 묻는 말은 그대로 둔다.
   */
  if (!browse && !link && p.planned && !p.search && at < 0 && ASKS_NOW.test(question)) {
    // «그럼 소니로 할게. 지금 사면 돼?» 의 소니는 회사일 뿐 상품이 아니다 — 화면에 있는 그 상품으로 답한다.
    const name = plainQuery(question, '', ''), want = C.wanted(name, []);
    if (want && (want.model || want.solo || CS.categoryNounsOf(name).length) && !contextItems.some(it => !C.missing(name, it.title))) {
      p.search = true;
      p.queries = [name];
      trace.forced = true;
    }
  }
  // «더 싼 거 없어?» · «다른 거 보여줘» 는 화면 상품으로 답할 수 없다.
  if (!browse && !p.search && contextItems.length && C.wantsMore(question)) {
    p.search = true;
    p.queries = [lastProduct || C.kindOf(contextItems[0].title) || cutName(contextItems[0].title)];
  }

  // «샤오미 보조배터리» 를 찾다가 «20000mAh로 보여줘» — 화면에 있던 다른 용량의 상품 이름보다 찾던 이름이 먼저다.
  if (option && p.search && p.planned && C.wanted(lastProduct, contextItems.map(it => it.title))) option = C.carry(question, lastProduct, p.queries) || option;
  /*
   * «MX 마스터 3S 얼마야?» 다음의 «그럼 애니웨어 3S는?» 은 값을 묻는 말이고, «지금 사도 돼?» 다음이면 살 때를 묻는 말이다.
   * 그것을 잇지 않아서 «추천해요» 로 답했다 (실제 GPT 시험 4번).
   */
  const asksSelf = q => PRICE_ASK.test(q) || V.asksTiming(q) || V.asksRecommend(q) || V.asksStock(q);
  const echo = p.search && SHORT_ASK.test(question) && !asksSelf(question) && otherName(question, p.queries)
    ? history.slice().reverse().filter(h => h.role === 'user').map(h => String(h.content || '')).find(t => !/^\[검증되지 않은/.test(t) && (!SHORT_ASK.test(t) || asksSelf(t))) || '' : '';
  const echoed = !!echo && !V.asksRecommend(echo);
  const timingAsked = V.asksTiming(question) || (echoed && V.asksTiming(echo));
  const priceAsked = PRICE_ASK.test(question) || (echoed && !V.asksTiming(echo) && PRICE_ASK.test(echo));
  // 새 상품을 물었으면 <조건> 에 앞 상품의 이름을 남기지 않는다 — «찾으신 MX 마스터 3S 와는 다른 모델이에요» 라고 했다. 더 싼 것·비슷한 것을 찾을 때는 앞 상품이 기준이다.
  const nowLine = !memoryLine || !p.search || !p.planned || C.wantsMore(question) || C.wantsOther(question) ? memoryLine
    : clean(CS.summaryLine({ ...conv.next, product: p.queries.length === 1 ? p.queries[0] : '' }, !moved), 300);

  // 무엇을 찾는 말인지 — «배터리 오래가는 이어폰» · «아이폰 17 배터리 얼마나 가?» 는 배터리를 찾는 말이 아니다.
  const said = p.search && p.planned ? C.readBy(question, p.queries) : question;
  const target = option || said;
  // 말이 길면 검색어에 있는 낱말만 상품 이름이다 («부모님 선물로 그램 17 사드리려는데»).
  // «24캔은?» 처럼 이어서 묻는 말이면 앞 상품의 이름을 잇는다.
  const aimed = p.search && p.planned && !option && !link ? C.carry(said, lastProduct, p.queries) || C.aim(said, p.queries) || '' : p.search && !p.planned && !option && !link ? C.spot(question) : '';

  /** 한 번 더 찾는 데 쓸 수 있는 시간. */
  const room = () => Math.max(0, Math.min(SEARCH_MS, left(TOTAL_MS) - ANSWER_ROOM_MS));
  const sameWords = (a, b) => flat(a).replace(/\s/g, '').toLowerCase() === flat(b).replace(/\s/g, '').toLowerCase();
  let lists = [];
  let askedFor = [];
  let searchFailed = false;
  const gift = p.search && !browse && !option && !link ? giftQuery(question, constraints) : '';
  if (p.search) {
    trace.searched = true;
    const giftJob = gift ? searchAll([gift], deps, left(SEARCH_MS)) : null;
    let got = await searchAll(p.queries, deps, left(SEARCH_MS));
    // 검색어가 너무 좁아 0건이면 질문에 적힌 상품 이름으로 한 번 더 (eval 2026-12-13 Q15 «3만원대 기계식 키보드» 0건).
    const retryQuery = C.coreQuery(target) || clean(question, 60);
    if (got.ok && !got.items.length && !p.queries.includes(retryQuery) && left(SEARCH_MS) > 2000) {
      trace.retried = true;
      got = await searchAll([retryQuery], deps, left(SEARCH_MS));
    }
    // 2차 재시도: 수식어(추천·가성비·인기 등)를 빼고 핵심 키워드만 (eval Q21 안마기·Q37 캠핑의자·Q38 러닝화).
    if (got.ok && !got.items.length) {
      const core = stripModifiers(retryQuery);
      if (core && core !== retryQuery && !p.queries.includes(core) && left(SEARCH_MS) > 2000) {
        trace.retried2 = true;
        got = await searchAll([core], deps, left(SEARCH_MS));
      }
    }
    if (got.ok) { lists = got.lists; askedFor = got.queries; } else searchFailed = true;
    const gifts = await giftJob;
    if (gifts && gifts.ok && gifts.items.length) { lists = gifts.lists.concat(lists); askedFor = gifts.queries.concat(askedFor); searchFailed = false; }
    /*
     * 색·용량까지 적어 찾으면 그 상품이 안 나올 때가 있다 — «갤럭시 버즈3 프로 블랙» 에는 케이스만 나왔고, «갤럭시 버즈3 프로» 에는 본품이 나왔다 (실제 GPT 시험 14·17번).
     * 콕 집은 상품이 하나도 없으면 이름만으로 한 번 더 찾는다. 색이 안 적힌 상품이면 안 적혔다고 밝히고 보여 준다.
     */
    const many = lists.length > 1;
    // «비슷한 거 삼성으로» — 회사나 색만 말했으면 앞에서 보던 종류를 붙인다. 보던 상품의 이름으로 다시 찾으면 그 상품만 나온다.
    const other = C.wantsOther(question) && kindNow ? C.coreQuery(question) : '';
    const sought = !other ? aimed || C.coreQuery(target) : C.kindsOf(other).length ? other : `${other} ${kindNow}`;
    const wider = !lists.length || room() < 2000 ? [] : (many ? askedFor : [sought]).map((name, i) => {
      const bare = C.bareName(name), titles = (many ? lists[i] : lists[0]).map(it => it && it.title);
      if (!bare || askedFor.some(q => sameWords(q, bare))) return '';
      const M = CK.matcher(name, titles, { used: CK.asksUsed(question) });
      return M.named && !titles.some(t => M.of(t).rank < 2) ? bare : '';
    });
    if (wider.some(Boolean)) {
      trace.wider = true;
      const more = await searchAll([...new Set(wider.filter(Boolean))], deps, room());
      if (more.ok) lists = lists.map((l, i) => { const k = more.queries.indexOf(wider[i]); return k < 0 ? l : l.concat(more.lists[k]); });
    }
  }
  if (dropsJob) {
    const drops = await dropsJob;
    const own = noun ? dropsOf(aimed || noun, drops) : drops;
    trace.drops = own.length;
    if (own.length) { lists = [own, ...lists]; askedFor = [aimed || noun, ...askedFor]; }
    if (browse && !own.length) {
      trace.fast = 'no-drops';
      return reply('**지금은 보여 드릴 할인 상품이 없어요.**\n찾는 상품을 말해 주시면 지금 사도 되는지 봐 드릴게요.', [], []);
    }
  }

  /*
   * 조건은 코드가 먼저 거른다 — 모델에게 예산 밖·빼 달라고 한 상품을 보여 주지 않는다.
   * 화면 상품은 사용자가 가리킬 때만 함께 본다. 예전에는 화면의 노트북 8개가 자리를 다 차지해,
   * «이어폰 추천해줘» 에도 노트북으로 답했다.
   */
  const found = [].concat(...lists);
  // 콕 집어 물은 상품을 앞에 둔다 — 뒤쪽에 찾아져 상품 8개 안에 못 드는 일이 없게.
  const want = p.search && !browse && found.length ? C.wanted(target, found.map(it => it && it.title), aimed || noun) : null;
  const isWanted = it => !!(want && it && want.is(it.title) && want.gap(it.title) < 2);
  if (want) {
    const name = aimed || C.coreQuery(target);
    const far = it => (!isWanted(it) ? 2 : want.model && C.extraGrade(name, it.title) ? 1 : 0);
    lists = lists.map(l => l.map((it, i) => ({ it, i, far: far(it) })).sort((a, b) => a.far - b.far || a.i - b.i).map(x => x.it));
  }
  // «이거랑 LG 거 중에 뭐가 나아?» 를 «LG 세탁기» 하나로만 찾았으면 다른 한쪽은 방금 본 상품이다.
  const withShown = p.search && contextItems.length > 0 && !browse && !buyable && !link && !C.skipsShown(question) && againstShown(question, p.queries, contextItems.map(it => it.title), source === 'chat');
  const useContext = contextItems.length > 0 && !C.skipsShown(question) && (!p.search || !!link || calledAt >= 0 || withShown || V.points(question));
  const ex = C.exclusion(question, before, found.concat(useContext ? contextItems : []).map(it => it && it.title));
  // «더 싼 거 없어?» — 앞 답의 카드를 다 보았으니 그중 가장 싼 것보다 싸야 한다. 첫째보다만 싸면 되게 했더니 방금 보여 준 셋째를 다시 권했다 (2026-12-28).
  const first0 = contextItems.length ? C.priceOf(contextItems[0]) : 0;
  // 견주는 말의 «더 싸?» 는 예산이 아니다 — 비싼 쪽도 보여 주어야 견준다.
  const sideAsk = withShown || (p.search && !browse && !buyable && !link && p.queries.length > 1 && CHEAPER_SIDE.test(question) && eachNamed(question, p.queries, true));
  const than = sideAsk ? 0 : source === 'chat' ? Math.min(...contextItems.filter(it => !CK.isRental(it.title)).map(C.priceOf).filter(n => n * 5 >= first0 && n > 1).concat(first0)) : first0;
  const budget = moved ? C.budgetOf(null, null, {}) : C.budgetOf(constraints, p, { question, known: !!(conv && conv.carried), than });
  const again = C.skipsShown(question) || (browse && /더|또/.test(question));
  const skipped = again ? new Set(selectors.map(sel => String(sel.productId))) : new Set();
  // «더 보여줘» 를 거듭 눌러도 앞에서 권한 것이 돌아오지 않게 — 앞선 답에 적힌 이름은 뺀다.
  const told = again && browse ? history.filter(h => h.role === 'assistant').map(h => String(h.content || '')).join('\n') : '';
  // 18,000원짜리와 비슷한 것을 찾는데 129,000원짜리는 비슷한 것이 아니다. 예산을 말했으면 예산이 먼저다.
  const like = buyable && !budgetNow && C.asksSimilar(question) && contextItems[0] ? C.priceOf(contextItems[0]) : 0;
  const allowed = it => !(like && C.priceOf(it) > like * 2.5) && !(ex.any && ex.hits(it)) && !skipped.has(String(it.productId || '')) && !(told && told.includes(shortName(it.title)))
    && !(constraints.avoidGaming && C.GAMING.test(it.title || '')) && !C.opposite(p.queries.join(' '), it.title);
  const inBudget = it => C.inBudget(it, budget);
  /** 말한 금액 안인가 — inBudget 은 «예산 31만원» 에 341,000원까지 넣는다. */
  const within = it => C.inBudget(it, budget.cap ? { ...budget, max: budget.cap } : budget);
  // «세탁기 중에 뭐가 제일 싸?» 는 둘을 견주는 말이 아니다.
  const cheapestAsked = p.search && !browse && !buyable && !link && at < 0 && ASKS_CHEAPEST.test(question) && !ASKS_WHEN.test(question);
  const compared = withShown || !(cheapestAsked && p.queries.length < 2) && (COMPARE_ASK.test(question.replace(PRICE_COMPARE, ' ')) || (COMPARE_ASK.test(question) && (!p.search || sideNames(said, p.queries).length > 1)) || JOINED.test(question) || (p.search && p.queries.length > 1 && /랑|이랑|하고|와|과|vs/i.test(question))
    || (p.search && !browse && !buyable && !link && p.queries.length > 1 && (((EITHER.test(question) || (VERSUS.test(question) && BETTER.test(question))) && eachNamed(question, p.queries, true)) || (WHICH.test(question) && eachNamed(question, p.queries, false)))));
  const groups = browse || !found.length ? [] : fitGroups({ question: said, target, name: aimed, option, noun, buyable, compared, want, lists, askedFor, queries: p.queries, planned: p.planned && p.search, thread: conv ? conv.next.product : '' });
  // 말한 금액 안에 있으면 그것만 본다. 없을 때만 조금 넘는 것까지 보고, 넘는다고 먼저 말한다.
  groups.forEach(g => {
    const own = siftGroup(g, allowed, within);
    const more = budget.cap && own.state !== 'found' ? siftGroup(g, allowed, inBudget) : own;
    g.above = more !== own && more.state === 'found';
    Object.assign(g, g.above ? more : own);
  });
  const hit = groups.some(g => g.state === 'found');
  const fits = browse ? lists.map(l => l.filter(it => allowed(it) && within(it))) : groups.map(g => (hit && g.state !== 'found' && !g.near ? [] : g.items));
  // 화면에 있던 상품도 물어본 것과 맞춰 본다 — «블루는?» 에 색을 모르는 화면 상품을 블루처럼 답하지 않는다.
  let only = null;
  const matcherOf = it => { const g = groups.find(x => x.items.includes(it)); return g ? g.M : only && context.includes(it) ? only.M : null; };
  // 앞에서 정한 예산은 새 후보에만 건다 — 지금 보고 있는 상품을 두고 묻는데 «예산 밖» 이라며 답을 피하지 않는다.
  let context = useContext && !browse ? contextItems.filter(it => (budgetNow ? inBudget(it) : true)) : [];
  /*
   * «선물 10만원 정도로» — 말한 값의 절반도 안 되는 것은 그만한 선물이 아니다. 26,900원짜리를 첫째로 권했다 (실제 GPT 시험 18번). «이하 · 까지» 라고 했으면 싼 것도 맞다.
   * 검색어가 여럿이면(선물) 자기 검색어와 아무 상관이 없는 상품은 뒤로 보낸다 — «홍삼 선물세트» 에 입장권과 아기 병풍이 나왔다.
   */
  const around = !browse && budget.max && !budget.min && !budget.cap && constraints.budgetSaid > 0 && budget.max > constraints.budgetSaid && !AT_MOST.test(question) ? constraints.budgetSaid : 0;
  const close = it => !around || C.priceOf(it) >= around / 2;
  const several = groups.length > 1 && !compared;
  const kin = it => !several || groups.some(g => g.items.includes(it) && g.queries.some(q => q === gift || CK.touches(q, it.title)));
  // «삼성이랑 LG 중에 뭐가 더 싸?» — 양쪽 다 가장 싼 것부터 본다. 다른 것의 5분의 1도 안 되는 것은 뒤로 보낸다.
  const sideCheap = compared && (withShown || groups.length > 1) && !around && !browse && CHEAPER_SIDE.test(question) && !ASKS_WHEN.test(question);
  if (sideCheap) groups.forEach((g, i) => {
    const mid = CK.median(fits[i].map(C.priceOf).filter(Boolean)), far = it => g.M.of(it.title).rank * 2 + (C.priceOf(it) * 5 < mid ? 1 : 0);
    fits[i] = fits[i].filter(it => C.priceOf(it)).sort((a, b) => far(a) - far(b) || C.priceOf(a) - C.priceOf(b));
  });
  let picked = [];
  const limit = buyable ? DROPS_LOOK : MAX_PRODUCTS;
  for (const [ok, few] of [[it => kin(it) && close(it), limit], [close, 1], [kin, 1], [() => true, 1]]) {
    const had = new Set(picked.map(keyOf));
    if (picked.length < few) picked = picked.concat(pickAcross(fits, it => ok(it) && !had.has(keyOf(it)), limit - picked.length));
  }
  /*
   * 가장 싼 것을 물었으면 맞는 것 전부에서 싼 것부터 고른다.
   * 이름에 그 물건이 적혀 있지 않은 것(«LG 그램15» · «소백산수 2리터 12병»)은 값이 다른 것의 절반은 넘어야 같은 물건으로 본다 («제습기» 에 3,000원짜리 습기 제거제).
   */
  const cheapest = cheapestAsked && !compared && groups.length === 1 && groups[0].state === 'found' && !around;
  // «무선청소기» 는 «무선 진공 청소기» 로도 적는다 — 앞말과 물건 이름이 따로 적혀 있어도 그 물건이다.
  const thing = !cheapest ? '' : C.sameName(C.coreQuery(aimed || target)).split(/\s+/).filter(w => !C.sizesIn(w).length && !C.countsIn(w).length && !C.coloursOf(w).size).map(w => { const n = CK.bodyNoun(w); return n && w.length > n.length && w.endsWith(n) ? `${w.slice(0, -n.length)} ${n}` : w; }).join(' ');
  const solid = it => !!thing && !C.missing(thing, C.sameName(it.title));
  const usually = cheapest ? CK.median([].concat(...fits).filter(solid).map(C.priceOf).filter(Boolean)) : 0;
  const plausible = it => solid(it) || C.priceOf(it) * 2 >= usually;
  // 말한 낱말이 이름에 적힌 것이 먼저다 — «V15 Detect 최저가» 에 더 싼 V15 를 답하지 않는다. 용량 · 개수 · 색은 위에서 이미 맞춰 보았다.
  const untold = it => C.untold(question, it.title).filter(w => !C.sizesIn(w).length && !C.countsIn(w).length && !C.coloursOf(w).size).length;
  if (cheapest) {
    const seen = new Set(), far = it => (matcherOf(it) ? matcherOf(it).of(it.title).rank : 0) * 100 + untold(it) * 2 + (plausible(it) ? 0 : 1);
    picked = [].concat(...fits).filter(it => C.priceOf(it) && !seen.has(keyOf(it)) && seen.add(keyOf(it))).sort((a, b) => far(a) - far(b) || C.priceOf(a) - C.priceOf(b)).slice(0, MAX_PRODUCTS);
  }
  try { if (picked.length) await deps.attachHistory(picked); } catch (_) { /* 기록 없이 */ }
  const statOf = it => L.normItem(L.fromSearchResult(it)).hist;
  if (buyable) {
    let good = buyableOf(context.concat(picked), today, statOf, browse);
    /*
     * «지금 사도 되는 비슷한 거» 가 하나도 없으면 종류만으로 한 번 더 찾는다 —
     * «필립스 무선 ENC …» 로 찾은 넷은 모두 권할 것이 없었는데, «무선 이어폰» 에는 지금 사도 되는 것이 있었다 (실제 GPT 시험 8번).
     */
    // «삼성으로» · «화이트로» 처럼 새 조건을 붙였으면 넓히지 않는다 — 넓히면 그 조건이 빠진다.
    const kind = good || browse || compared || narrowed || !C.wantsOther(question) ? '' : kindNow;
    if (kind && !askedFor.some(q => sameWords(q, kind)) && room() > 2000) {
      trace.wider = true;
      const more = await searchAll([kind], deps, room());
      const g = more.ok ? fitGroups({ question: said, target: kind, want: null, lists: more.lists, askedFor: more.queries, queries: more.queries, planned: true })[0] : null;
      if (g) {
        Object.assign(g, siftGroup(g, allowed, within));
        try { await deps.attachHistory(g.items); } catch (_) { /* 기록 없이 */ }
        good = buyableOf(g.items, today, statOf, false);
        if (good) groups.splice(0, groups.length, g);
      }
    }
    // 훨씬 싼 것은 값이 가까운 것이 없을 때만.
    const near = good && like ? good.filter(it => C.priceOf(it) >= like / 2.5) : [];
    if (near.length) good = near;
    trace.buyable = good ? good.length : 0;
    if (good) { picked = good; context = []; }
  }
  /*
   * 종류와 예산만 말하고 추천해 달라면, 똑같이 맞는 것 가운데 지금 사도 되는 것이 먼저다.
   * 모델에게 부탁만 해 두었더니, 두 달째 값이 그대로인 것을 두고 기록이 3일뿐인 것을 첫째로 권했다 (실제 GPT 시험 1번).
   */
  const recommend = V.asksRecommend(question);
  const callOf = it => (CK.isRental(it.title) ? V.RENTED : V.callFor(statOf(it), C.priceOf(it), today, deps.dealOf) || {}).call;
  // «LG 올레드 TV 65인치 지금 사도 돼?» — 똑같이 맞는 것이 여럿이면 판정할 수 있는 것부터 본다. 기록이 하루뿐인 것을 골라 «모른다» 고 했다 (실제 GPT 시험 6번).
  if (timingAsked && p.search && !recommend && !buyable && !compared && !cheapest) {
    const level = it => (matcherOf(it) ? matcherOf(it).of(it.title).rank : 0), blind = it => (callOf(it) === 'unknown' ? 1 : 0);
    picked = picked.map((it, i) => ({ it, i, far: level(it) * 2 + blind(it) })).sort((a, b) => a.far - b.far || a.i - b.i).map(x => x.it);
  }
  const plainWords = CK.asksPopular(question) ? CK.withoutPopular(question) : question;
  // «무선 청소기 괜찮은 거 있어?» 도 골라 달라는 말이다. 상품 하나의 값이나 살 때를 묻는 말은 아니다.
  const open = recommend || (groups.length === 1 && !groups[0].M.model && !option && !link && !timingAsked && !priceAsked);
  // 다른 것보다 두 배 넘게 비싼 것은 «똑같이 맞는» 상품이 아니다.
  const usual = CK.median(picked.map(it => C.priceOf(it)).filter(n => n > 0));
  const ready = !open || buyable || compared || cheapest || !p.search || C.ownOrder(question) ? []
    : picked.filter(it => V.good({ call: callOf(it) }) && (close(it) || !picked.some(close)) && C.priceOf(it) <= usual * 2 && !(matcherOf(it) && matcherOf(it).of(it.title).rank) && !C.untold(plainWords, it.title).length);
  const seen = new Set();
  const pool = context.slice(0, p.search ? 3 : MAX_PRODUCTS).concat(picked)
    .filter(it => !seen.has(keyOf(it)) && seen.add(keyOf(it))).slice(0, MAX_PRODUCTS);

  /*
   * 예산 안이 비었으면 예산에서 가장 가까운 상품 하나를 말로만 알려 준다 — 카드로는 안 나간다.
   * 예전에는 가장 싼 것을 골라, «30만원대 로봇청소기» 에 289,820원을 두고 28,900원을 말했다 (실측 2026-12-26).
   */
  const away = it => { const v = C.priceOf(it); return budget.min && v < budget.min ? budget.min - v : budget.max && v > budget.max ? v - budget.max : 0; };
  const closest = list => list.filter(it => C.priceOf(it)).sort((x, y) => away(x) - away(y) || C.priceOf(x) - C.priceOf(y))[0] || null;
  const all = key => [].concat(...groups.map(g => g[key] || []));
  let outside = null;
  if (!pool.length && budget.any) {
    const near = closest(all('beyond')) || closest(all('far')) || closest(found.concat(useContext ? contextItems : []).filter(it => allowed(it) && !within(it)));
    if (near) outside = { name: shortName(near.title), price: C.priceOf(near), priceText: won(C.priceOf(near)) };
  }
  trace.outsideBudget = !!outside;
  // «더 싼 거 없어?» 는 예산을 말한 것이 아니다 — 지금 본 것보다 싼 것이 없다고 답한다.
  const cheaper = !budgetNow && !sideAsk && C.asksCheaper(question);
  /*
   * 물어본 상품이 결과에 없으면 첫 줄에 그렇게 말한다. 비슷한 상품의 값을 그 상품의 값처럼 답하지 않는다.
   * 예산 때문에 빠진 것이면 «없다» 가 아니라 «예산 밖» 이고, 얼마인지도 안다.
   */
  let absent = '';
  let gone = '';
  only = groups.length === 1 && !compared && !(link && contextItems.length) ? groups[0] : null;
  if (only) trace.fit = only.state;
  // 검색 계획을 못 받으면 «고마워» 로도 상품을 찾는다. 그때 «「고마워」 상품은 찾지 못했어요» 라고 하지 않고 모델에게 답을 맡긴다.
  const chatting = !!only && !p.planned && !only.M.named && !budgetNow && !shops(question);
  if (only && !chatting && only.state !== 'found' && (only.M.named || only.near || only.lost) && !context.some(it => only.M.of(it.title).rank < 2)) {
    // 찾은 것이 통째로 엉뚱하면 «조건에 맞는 상품» 이 아니라 무엇을 못 찾았는지 말한다.
    gone = only.lost && !only.M.named ? `「${only.queries[0]}」 상품` : CK.lacking(only.M, only.near ? only.items : []);
    const own = budget.any && closest(only.beyond);
    const like = budget.any && !own && !only.items.length && closest(only.far);
    if (own && cheaper) absent = `**더 싼 ${gone}은 찾지 못했어요.**\n찾은 것 중에는 「${shortName(own.title)}」 ${won(C.priceOf(own))}이 가장 싸요.`;
    else if (own) {
      const least = Math.min(...only.beyond.map(C.priceOf).filter(Boolean));
      absent = `**예산 안에는 ${gone}이 없어요.**\n${C.priceOf(own) === least ? '지금 가장 싼 건' : '예산에 가장 가까운 건'} 「${shortName(own.title)}」 ${won(C.priceOf(own))}이에요.`;
    } else absent = `**${cheaper ? '더 싼 ' : ''}${gone}은 찾지 못했어요.**${like ? `\n가장 비슷한 건 「${shortName(like.title)}」 ${won(C.priceOf(like))}인데 예산 밖이에요.` : ''}`;
    trace.absent = own ? 'over-budget' : 'none';
    outside = null;
  }
  // «그램15랑 그램99 비교해줘» — 한쪽이 없으면 남은 하나를 권하는 대신 비교할 수 없다고 말한다.
  const isSide = w => it => !!it && w.is(it.title) && w.gap(it.title) < 2;
  const sides = compared && p.search && pool.length && !absent
    ? sideNames(said, p.queries).map(x => C.wanted(x, found.map(it => it && it.title))).filter(w => w && w.model) : [];
  if (sides.length > 1) {
    const lost = sides.filter(w => !found.concat(context).some(isSide(w))).map(w => `「${w.label}」`);
    if (lost.length) { gone = lost.join('·'); absent = `**${gone} 상품은 찾지 못해서 비교할 수 없어요.**`; trace.absent = 'side'; }
  }
  const lines = pool.map((it, i) => {
    const o = lineOf(it, 'P' + (i + 1));
    const M = matcherOf(it);
    const rank = M ? M.of(it.title).rank : 0;
    if (rank === 2) o.differs = CK.differs(M, it.title);
    if (rank === 1) o.unclear = CK.unclear(M, it.title);
    return o;
  });
  trace.products = lines.length;

  const byRef = new Map(lines.map((o, i) => [o.ref, i]));
  const reason = searchFailed ? 'search-failed' : 'empty';
  const focus = at >= 0 && useContext && !shown[at].missing ? pool.indexOf(shown[at]) : -1;

  // ── 핫딜 블록 ──────────────────────────────────────────────────
  // 핫딜을 묻는 질문이면 검증된 핫딜 목록을 읽어 프롬프트에 싣는다.
  // _hotdealtool.searchHotdeals → hotdealBlock 으로 조립.
  let hotdealBlock = '';
  let deals = null;
  if (asksHotdeal(question) && !trace.drops && !V.points(question)) {
    try {
      const HT = require('./_hotdealtool');
      deals = await HT.searchHotdeals({
        product: (p.queries && p.queries[0]) || '',
        userText: question,
        budgetMax: budget.max || 0,
        budgetMin: budget.min || 0,
        excludedConditions: before.conditions
      });
      // 핫딜 목록에도 물어본 상품만 남긴다.
      if (only && only.M.named) for (const k of ['verified', 'potential', 'community']) deals[k] = (deals[k] || []).filter(d => only.M.of(d.title).rank < 2);
      const block = HT.hotdealBlock(deals);
      if (block) hotdealBlock = `\n<핫딜>\n${block}\n</핫딜>\n`;
      trace.hotdeal = { state: deals.state, verified: deals.verified.length, community: deals.community.length };
    } catch (e) {
      console.warn(`[ai-lite] 핫딜 블록 조립 실패(없이 진행): ${e.message}`);
    }
  }

  /*
   * 더 할 말이 없는 답은 코드가 쓴다 — 물어본 상품이 없거나 예산 밖에만 있을 때, 같은 상품의 다른 색·용량이나 중고만 있을 때.
   * 모델에게 맡기면 없는 상품 대신 상관없는 상품을 권했다 («아이폰 20 프로» 에 카메라 필름, 실측 2026-12-26).
   */
  const dealsSeen = !!deals && ['verified', 'potential', 'community'].some(k => (deals[k] || []).length > 0);
  const settled = dealsSeen ? '' : !pool.length ? (absent || outside || (only && only.lost && !chatting) ? 'empty' : '')
    : absent && only && only.near && only.M.named && !(want && want.rest) && pool.every(it => only.items.includes(it)) ? 'near' : '';
  if (settled) trace.fast = settled;

  const readyRefs = absent ? [] : lines.filter(o => ready.includes(pool[byRef.get(o.ref)])).map(o => o.ref);
  const answerMs = left(ANSWER_MS);
  const r = settled || answerMs < 3000 ? null : await deps.chat({
    role: 'answer',
    messages: [
      { role: 'system', content: ANSWER_SYSTEM },
      ...history,
      { role: 'user', content: `<상품>\n${lines.map(o => JSON.stringify(o)).join('\n') || '(없음)'}\n</상품>\n`
        + (nowLine ? `<조건>${nowLine}</조건>\n` : '')
        + (focus >= 0 ? `<가리킨 상품>P${focus + 1}</가리킨 상품>\n` : '')
        + (readyRefs.length && readyRefs.length < lines.length ? `<먼저 권할 상품>${readyRefs.join(', ')}</먼저 권할 상품>\n` : '')
        + (browse && trace.buyable ? `<안내>${BROWSE_HINT}</안내>\n` : '')
        + (absent ? `<없는 상품>${gone.replace(/[「」]/g, '').replace(/ 상품$/, '')}</없는 상품>\n` : '')
        + hotdealBlock + `\n${question}` }
    ],
    maxTokens: ANSWER_TOKENS, temperature: 0.3, perCallMs: answerMs, budgetMs: answerMs,
    jsonSchema: ANSWER_SCHEMA
  });

  let text = '';
  let picks = [];
  if (r && r.ok && r.finish !== 'length') {
    const j = parseJson(r.text);
    if (j && typeof j.text === 'string') {
      // Structured Output 성공 — text 와 picks 가 깔끔하게 분리됨. 줄바꿈은 목록이 되므로 살린다.
      text = cleanText(j.text, 4000);
      picks = Array.isArray(j.picks) ? j.picks.map(x => clean(x, 4)) : [];
    } else {
      // 스키마 파싱 실패 fallback — 자유 텍스트에서 추출
      text = cleanText(r.text, 4000);
      picks = refsIn(text);
    }
    trace.llm = 'ok';
  } else if (!settled) trace.llm = r && r.finish === 'length' ? 'truncated' : 'failed';

  // ── 사실 확인 (코드) ──
  // 지시문이나 열쇠처럼 보이는 글은 통째로 버린다. 상품명에 숨은 지시를 모델이 따랐을 때의 마지막 문이다.
  if (text && L.looksLikeSensitiveDisclosure && L.looksLikeSensitiveDisclosure(text)) { text = ''; picks = []; trace.gate.push('SENSITIVE'); }
  picks = picks.filter((x, i, a) => byRef.has(x) && a.indexOf(x) === i).slice(0, MAX_CARDS);
  // 비슷한 것을 찾아 두었는데 «비슷한 상품은 없어요» 라고 한 글은 틀렸다. «같은 상품은 없다» 는 맞는 말이다.
  const similar = !!trace.buyable && !narrowed && !compared && C.asksSimilar(question);
  if (similar && /(?:^|[.!?\n]\s*)(?:비슷한|유사한)\s*(?:조건의\s*)?(?:상품|제품|것|거|게)(?:이|가|은|는|을|를|도)?\s*(?:없(?:어|습|네)|찾지\s*못|못\s*찾)/.test(text)) {
    text = '';
    trace.gate.push('FALSE_EMPTY');
  }
  // 글로는 권해 놓고 카드 번호를 빠뜨렸으면, 글에 적힌 순서대로 카드를 붙인다.
  if (!picks.length && RECOMMENDS.test(text) && !REFUSES.test(text)) picks = toldRefs(text, lines, L);
  // 없는 상품이라고는 첫 줄에서 이미 말했다 — 같은 말만 되풀이한 글이면 비슷한 상품 목록으로 바꾼다.
  if (absent && !picks.length && text.length < 120 && REFUSES.test(text) && !/\d\s*원/.test(text)) text = '';
  // 값을 묻는 말에 금액으로 답했으면, 그 금액인 상품이 하나뿐일 때 그 카드를 붙인다.
  if (!picks.length && priceAsked) {
    const said = wonAmounts(text);
    const told = lines.filter(o => said.includes(o.price));
    if (told.length === 1) picks = [told[0].ref];
  }
  const itemOf = o => pool[byRef.get(o.ref)];
  // 찾던 바로 그 상품이 있다. spelled = 물어본 것이 이름에 다 적힌 상품, demanding = 이름만으로는 모르는 조건을 달았다 («방수 되는 ○○»), plainAsk = 그런 조건이 없다.
  const known = !!only && only.state === 'found' && only.M.named;
  const spelled = known ? lines.filter(o => !o.unclear && !o.differs && only.items.includes(itemOf(o))) : [];
  const demanding = known && lines.length > 0 && CK.demands(only.M, itemOf(spelled[0] || lines[0]).title, question);
  const plainAsk = spelled.length > 0 && !demanding;
  // 물어본 그 상품이 목록에 있는데 «없다» 고 답했으면 그 상품을 보여 준다. «방수 되는 ○○» 처럼 조건이 더 있으면 없다는 말이 맞을 수 있다.
  // 상품을 찾아 달라는데 상품도 값도 되묻는 말도 없는 짧은 글(«후보를 정리했어요»)은 답이 아니다.
  // 콕 집어 물은 상품이 있는데도 고르지 않고 «없다 · 어렵다» 고 한 글은 길어도 답이 아니다.
  const hollow = !picks.length && p.search && (text.length < 80 || (plainAsk && NEGATIVE.test(text))) && !/[?？]/.test(text) && !wonAmounts(text).some(n => lines.some(o => o.price === n))
    && !lines.some(o => text.includes(o.name) || (L.namesProduct && L.namesProduct(text.replace(/상품|제품|모델|본품|본체|좋은|강력한?|가벼운|조용한|편한|편리한|작은|넓은|빠른|최신형?|인기|정품/g, ' '), o, lines)));
  // 보여 줄 상품이 하나도 없는데 찾은 것처럼 말한 짧은 글(«조건에 맞는 상품이에요»)도 답이 아니다.
  if (!lines.length && hollow && !dealsSeen && !REFUSES.test(text) && FOUND_ONE.test(text)) text = '';
  /** 맞는 상품을 두고 «찾지 못했다» · «그 상품이 아니다» 라고 쓴 글인가 (_ai-check.denied). */
  const denial = o => (o && text ? CK.denied(text, { M: matcherOf(itemOf(o)), title: itemOf(o).title, name: o.name, question, price: o.price, recorded: !!(o.timing && o.timing.call !== 'unknown'), fits: !groups.some(g => g.above), compared }) : '');
  // 상품을 고르지도 않고 «지금 가격은 확인하지 못했어요» 라고만 한 짧은 글도 같다.
  const disowns = o => { const what = denial(o); return what === 'thing' || (!!what && hollow); };
  const denies = !picks.length && (!text || REFUSES.test(text) || disowns(lines[0]) || (hollow && (V.asksRecommend(question) || priceAsked || budgetNow || (timingAsked && known))));
  // 비교할 상품마다 하나씩 — 모델이 고르지 못했을 때만 쓴다.
  const pair = sides.length > 1 ? sides.map(w => ofKind(lines.filter(isSide(w)), w.label)[0]).filter((o, i, a) => o && a.indexOf(o) === i) : [];
  let listed = settled === 'near' ? lines : null;
  // 견줄 상품이 다 있는데 «한쪽을 찾지 못했다» 고 했으면 비교한 글이 아니다 — 한쪽을 권하지 않고 나란히 보여 준다.
  const shownSide = withShown ? lines.find((o, i) => (focus >= 0 ? i === focus : context.includes(itemOf(o)))) : null, sideCount = groups.length + (shownSide ? 1 : 0);
  const both = compared && !absent && sideCount > 1 ? [shownSide].concat(groups.map(g => lines.find(o => o !== shownSide && g.items.includes(itemOf(o))))).filter(Boolean) : [];
  if (both.length > 1 && both.length === sideCount && both.some(disowns)) { listed = both; picks = []; text = ''; trace.gate.push('FALSE_EMPTY'); }
  else if (denies && !absent && pair.length > 1) picks = pair.map(o => o.ref);
  else if (denies && !absent && !compared && p.search && (timingAsked || priceAsked || V.asksRecommend(question) || (text && (budget.any || WANTS.test(question))))) {
    const name = (plainAsk && aimed) || C.coreQuery(target);
    const namesOne = !!(want && want.model);
    // 본품을 찾는데 부속만 있으면 없다는 말이 맞다. 프로를 찾는데 프로 맥스만 있어도 그렇다.
    const whole = lines.filter(o => (!PART.test(o.title) || PART.test(question)) && !(namesOne && C.extraGrade(name, o.title)));
    const bare = !!want && !want.rest && !demanding;
    const clear = want && (want.model ? !text || bare || !V.asksRecommend(question) : text && bare);
    const right = clear ? exactRefs(target, whole, null, true) : [];
    let own = right.length ? right.map(ref => lines[byRef.get(ref)]) : clear ? ofKind(whole.filter(o => isWanted(o) && (want.model || !C.missing(name, o.title))), name, true) : [];
    // 이름을 다 말한 상품 («에어팟 맥스 실버 얼마야?») — 말한 낱말이 모두 상품명에 있다.
    if (!own.length && name.length > 1 && (text || name.includes(' '))) own = ofKind(whole.filter(o => !C.missing(name, o.title) && C.optionGap(name, o.title) < 2), name, true);
    // 물어본 것이 이름에 다 적힌 상품이 있으면 그것부터 («코카콜라 제로 350ml 24캔» 에 용량을 모르는 레몬라임을 골랐다).
    if (own.length && spelled.length) own = own.some(o => spelled.includes(o)) ? own.filter(o => spelled.includes(o)) : spelled;
    const least = Math.min(...own.map(o => C.missing(name, o.title)));
    own = own.filter(o => C.missing(name, o.title) === least);
    // «노트북 추천해줘» 에 노트북을 두고도 까닭 없이 없다고만 했다 — 권하지는 않고 찾은 것을 보여 준다.
    if (own.length && text && !want && (!name.includes(' ') || !(timingAsked || priceAsked))) {
      // «45만원 정도» 는 45만원에 가까운 것부터.
      const near = /정도|쯤|안팎|내외|전후/.test(question) && budget.max && (constraints.budgetSaid || budget.max);
      listed = near ? own.slice().sort((a, b) => Math.abs(a.price - near) - Math.abs(b.price - near)) : own;
      text = '';
      trace.gate.push('FALSE_EMPTY');
    } else picks = own.slice(0, 3).map(o => o.ref);
  }
  // 하나를 고를 수 없어도, 맞는 상품이 있으면 «없다» 는 글 대신 보여 준다. 이름이 다 맞는 것이 없으면 무엇이 안 적혔는지 밝힌다 («맥세이프 케이스» 에 투명 케이스).
  const likely = known && !demanding && !compared ? lines.filter(o => only.items.includes(itemOf(o)) && CK.likely(only.M, itemOf(o).title)) : [];
  if (denies && !picks.length && !listed && text && likely.length) { listed = plainAsk ? spelled : likely; text = ''; trace.gate.push('FALSE_EMPTY'); }
  // 골라 달라거나 견줘 달라거나 값·살 때를 물었는데 상품도 값도 없는 말(«무난하게 쓰기 좋은 제품이에요»)만 했으면, 찾은 것을 보여 준다. 무엇인지 알려 달라는 말은 그대로 둔다.
  if (hollow && !picks.length && !listed && text && !absent && !browse && lines.length && (compared || recommend || priceAsked || timingAsked || budgetNow) && !REFUSES.test(text) && !NEGATIVE.test(text) && !/알려\s*(?:주|줘)|말(?:씀)?해\s*(?:주|줘)|어떤|어느|무슨|몇/.test(text)) {
    listed = pair.length > 1 ? pair : both.length > 1 ? both : spelled.length ? spelled : lines.some(o => !o.differs) ? lines.filter(o => !o.differs) : lines;
    text = '';
    trace.gate.push('HOLLOW');
  }
  if (denies && picks.length && text) { text = ''; trace.gate.push('FALSE_EMPTY'); }
  // 콕 집은 상품을 추천해 달라는데 그 상품 이야기만 하고 번호를 빠뜨렸다 — 카드를 붙인다.
  if (!picks.length && !listed && text && plainAsk && !absent && !compared && !browse && V.asksRecommend(question) && !lines.some(o => !spelled.includes(o) && text.includes(o.name))) picks = spelled.slice(0, 3).map(o => o.ref);
  /*
   * 상품을 고르고도 «일치하는 상품을 찾지 못했어요» 라고 쓴 글은 틀린 전제 위에 서 있다 — 통째로 버리고 코드가 쓴 결론만 남긴다.
   * 고르지 않았으면 찾은 상품을 목록으로 보여 준다.
   */
  if (!absent && !browse && !compared && disowns(picks.length ? lines[byRef.get(picks[0])] : lines[0])) { text = ''; trace.gate.push('FALSE_EMPTY'); }
  /*
   * 모델 이름을 콕 집어 물었는데 형제 모델을 골랐으면(«에어팟 프로 3» 에 프로 2) 물어본 그 모델로 바로잡는다.
   * 글은 다른 상품을 권하는 말이라 함께 버린다. 비교·대신할 것을 찾는 말에는 끼어들지 않는다.
   */
  if (picks.length && !compared && !browse && !absent && !C.wantsMore(question)) {
    // 부속은 검사가 이미 맞춰 보았다 — 고른 것보다 더 잘 맞는 것이 있을 때만 바꾼다.
    const seenAs = ref => only.M.of(itemOf(lines[byRef.get(ref)]).title), fit = ref => seenAs(ref).rank;
    // «맥세이프 케이스» 에 그 말이 안 적힌 것을 골랐으면 적힌 것으로 바꾼다.
    const worded = only && only.M.spare && seenAs(picks[0]).has('trait?') ? lines.filter(o => only.items.includes(itemOf(o)) && !fit(o.ref)).map(o => o.ref) : [];
    const exacts = exactRefs(target, lines, picks[0], timingAsked || priceAsked, aimed).filter(ref => !(only && only.M.spare) || fit(ref) < fit(picks[0]));
    const right = exacts.length ? exacts : worded;
    if (right.length) { picks = right.slice(0, 3); text = ''; trace.gate.push('WRONG_MODEL'); }
  }
  // 물어본 옵션이 없어서 아예 다른 모델을 골랐으면, 같은 모델의 다른 옵션을 보여 준다.
  if (absent && picks.length && !compared) {
    const near = sameModel(target, lines, picks[0], aimed);
    if (near.length) { listed = near; picks = []; text = ''; trace.gate.push('WRONG_MODEL'); }
  }
  // 살 때나 값을 물었는데 모델이 고르지 않았으면, 물어본 그 상품으로 답한다. 상품 하나를 콕 집은 질문이면 목록에는 그 상품만 있다.
  const exact = !!only && only.state === 'found' && only.M.model;
  if (!picks.length && trace.llm === 'ok' && !absent && (timingAsked ? focus >= 0 || lines.length === 1 || exact || (known && !/[?？]/.test(text)) : (priceAsked && (focus >= 0 || exact)) || (!!option && exact))) {
    picks = [(focus >= 0 ? lines[focus] : spelled[0] || lines[0]).ref];
    if (REFUSES.test(text)) { text = ''; trace.gate.push('FALSE_EMPTY'); }
  }
  // «다이슨 에어랩 품절이야?» 에 이름만 늘어놓고 카드를 붙이지 않았다 — 눌러서 확인할 수 있게 보여 준다 (실제 GPT 시험 9번).
  const stockOnly = (V.asksStock(question) || (echoed && V.asksStock(echo))) && !priceAsked && !timingAsked && !recommend && !compared && !absent;
  if (stockOnly && !picks.length && !listed && (focus >= 0 || known)) {
    picks = focus >= 0 ? [lines[focus].ref] : (spelled.length ? spelled : lines.filter(o => only.items.includes(itemOf(o)))).slice(0, 3).map(o => o.ref);
  }
  // 값을 물었는데 이름만 늘어놓고 값은 말하지 않았다 — 찾은 그 상품들의 값을 보여 준다. 어느 것인지 되묻는 글은 그대로 둔다.
  if (!picks.length && priceAsked && !timingAsked && !absent && !compared && !listed && text && !/[?？]/.test(text) && !wonAmounts(text).length) picks = spelled.slice(0, 3).map(o => o.ref);
  // 살 때를 물었는데 기록이 모자란 것을 골랐고, 똑같이 맞으면서 판정할 수 있는 것이 있으면 그것으로 답한다. 앞의 것이 더 싸면 함께 알린다.
  let judged = null;
  if (timingAsked && p.search && focus < 0 && picks.length && !recommend && !compared && !cheapest && !browse && !absent && !C.wantsMore(question)) {
    const first = lines[byRef.get(picks[0])], blind = o => !o.timing || o.timing.call === 'unknown';
    judged = blind(first) ? spelled.find(o => !blind(o) && o.price <= first.price * 2) : null;
    if (judged) { picks = [judged.ref].concat(picks).slice(0, 3); text = ''; trace.gate.push('NO_RECORD'); }
  }
  /*
   * 가장 싼 것을 물었는데 더 비싼 것을 골랐으면 정말 가장 싼 것으로 답한다.
   * 값이 다른 것의 5분의 1도 안 되는 것(odd)은 약정폰(«갤럭시 A17 14,960원»)이나 장난감 같은 것일 수 있다 — 모델이 골랐으면 두고, 아니면 그런 것도 있다고 덧붙인다.
   * 물티슈처럼 개수가 저마다 다른 것은 적힌 값이 가장 싼 것이 정말 싼 것은 아니다.
   */
  const able = cheapest && !absent ? lines.filter(o => !o.differs && !o.unclear && o.price && plausible(itemOf(o))) : [], fewest = Math.min(...able.map(o => untold(itemOf(o))));
  const rivals = able.filter(o => untold(itemOf(o)) === fewest).sort((a, b) => a.price - b.price);
  const many = t => C.countsIn(t).some(x => x.n > 1 && (/\D/.test(x.text) || /\d\s*(?:ml|l|g|kg|매|정|포|개)\s*$/i.test(t.slice(0, x.at)))), mid = CK.median(rivals.map(o => o.price));
  const least = !(only && only.M.count) && rivals.some(o => many(o.title)) ? null : rivals.find(o => o.price * 5 >= mid) || null;
  const odd = least && rivals[0] !== least ? rivals[0] : null;
  // 그 물건인지 모르는 것을 골랐을 때도 같다 («제일 싼 제습기» 에 이름에 제습기가 없는 3,000원짜리).
  const chose = picks.length ? lines[byRef.get(picks[0])] : null;
  if (least && (chose ? chose !== least && (chose.price > least.price || !plausible(itemOf(chose))) : !!listed || !text || (denies && !/[?？]/.test(text)))) {
    if (!(chose && text.includes(least.name))) text = '';
    picks = [least.ref].concat(odd ? odd.ref : [], picks.filter(x => x !== least.ref && !(odd && x === odd.ref))).slice(0, 3);
    listed = null;
    trace.gate.push('NOT_CHEAPEST');
  }
  // 가리킨 상품의 값이나 살 때를 물었는데 다른 상품을 앞세웠으면 가리킨 상품으로 되돌린다.
  if (picks.length && focus >= 0 && picks[0] !== lines[focus].ref && (timingAsked || priceAsked) && !recommend && !compared && !C.wantsMore(question)) {
    picks = [lines[focus].ref]; text = ''; trace.gate.push('WRONG_FOCUS');
  }
  // 둘 가운데 고르는 질문에 한쪽만 골랐으면 다른 쪽도 값을 함께 보여 준다 — 한쪽 값만 있으면 견줄 수 없다.
  if (compared && !absent && !browse && picks.length && both.length > 1) {
    const sideOf = o => (o === shownSide ? -1 : groups.findIndex(g => g.items.includes(itemOf(o)))), have = new Set(picks.map(ref => sideOf(lines[byRef.get(ref)])));
    picks = picks.concat(both.filter(o => !have.has(sideOf(o))).map(o => o.ref)).slice(0, MAX_CARDS);
  }
  // 어느 쪽이 싼지 물었으면 양쪽에서 가장 싼 것끼리 견준다.
  const cheapSide = sideCheap && !absent && both.length > 1 && both.length === sideCount && !both.some(o => many(o.title)) ? both.slice().sort((a, b) => a.price - b.price) : [];
  if (cheapSide.length) {
    if (!text || picks[0] !== cheapSide[0].ref) { if (!text.includes(cheapSide[0].name)) text = ''; trace.gate.push('NOT_CHEAPEST'); }
    picks = cheapSide.map(o => o.ref); listed = null;
  }
  // 지금 사도 되는 것이 있는데 하나도 고르지 않았으면 값이 가장 가까운 것을 더한다 — 결론 아래에 «바로 사실 거면 ○○도 있어요» 가 붙는다 (V.instead).
  if (readyRefs.length && picks.length && !picks.some(ref => V.good(lines[byRef.get(ref)].timing))) {
    const gapTo = ref => Math.abs(lines[byRef.get(ref)].price - lines[byRef.get(picks[0])].price);
    picks = picks.slice(0, MAX_CARDS - 1).concat(readyRefs.slice().sort((a, b) => gapTo(a) - gapTo(b))[0]);
  }
  // «지금 사도 되는 거 찾아줘» 에 찾아 놓고도 고르지 않았으면 그것을 보여 준다. 목록에는 지금 사도 되는 것만 있다. 조건에 맞는 것이 없다는 말이면 그대로 둔다.
  if (!browse && trace.buyable && !picks.length && !listed && !absent && !demanding && !REFUSES.test(text)) picks = lines.slice(0, 2).map(o => o.ref);
  if (browse && trace.buyable && picks.length < 2) picks = picks.concat(lines.map(o => o.ref).filter(x => !picks.includes(x))).slice(0, 3);
  if (text) {
    text = L.stripUrls(text);
    const known = allowedWon(lines, question);
    if (budget.max) known.add(budget.max);
    if (constraints.budgetSaid) known.add(constraints.budgetSaid);
    // 핫딜 블록의 금액도 허용 — 핫딜 답변에서 가격이 사실 확인에 걸리지 않게
    wonAmounts(hotdealBlock).forEach(n => known.add(n));
    const checked = dropUnknownPrices(formatBareWon(text, known), known, L);
    if (checked.dropped) trace.gate.push('UNVERIFIED_PRICE');
    text = checked.text;
  }
  text = text ? fixQuotes(L.stripRefs(nameRefs(cleanLlmArtifacts(text), lines))) : '';

  /*
   * 결론은 코드가 쓴다 (_ai-verdict). 상품을 찾거나·고르거나·가격이나 살 때를 물은 답에만 붙인다 —
   * «이거 방수 돼?» 에 «추천해요» 로 시작하면 묻지 않은 말이다.
   */
  const first = picks.length ? lines[byRef.get(picks[0])] : null;
  // «화이트는?» 은 그 옵션의 값을 묻는 말이다. «스위치 2 재고 있어?» 처럼 상품 하나를 콕 집은 말에도 «추천해요» 대신 값부터 말한다.
  const priced = priceAsked || stockOnly || !!option || (!!only && only.M.model);
  // «○○ 핫딜 떴어?» 는 추천해 달라는 말이 아니라 지금 싼지 묻는 말이다.
  const dealAsked = buyable && !recommend && !!only && only.M.model;
  // «지금 사도 되는 거 찾아줘» 인데 그런 것이 없었다.
  const none = buyable && !browse && !trace.buyable && !dealAsked && !dealsSeen && !(only && only.M.model);
  // 이름에 그 물건이 적히지 않은 것이 더 싸면 «가장 싸요» 라고 하지 않는다. 훨씬 싼 것은 다른 물건으로 본다.
  const lowest = !!least && !!first && (first === least || first === odd) && !lines.some(o => o !== odd && o.price < first.price && o.price * 5 >= mid && !o.differs);
  const lead = browse || absent ? '' : first && first.timing && (p.search || recommend || timingAsked || compared || priced)
    ? V.lead(first, { timing: (timingAsked || dealAsked) && !recommend && !compared, price: priced && !recommend && !compared, stock: stockOnly, none,
      cheapest: lowest || (cheapSide.length > 0 && first === cheapSide[0]), odd: !odd ? null : first === odd ? odd : { name: odd.name, priceText: odd.priceText } })
    : '';
  // 상품 이름에 적혀 있지 않은 것은 결론 바로 뒤에 말한다 — 색을 모르는 상품의 값을 «화이트» 의 값처럼 답하지 않는다.
  const unsaid = first && !absent && !browse && !compared && matcherOf(itemOf(first)) ? CK.notice(matcherOf(itemOf(first)), itemOf(first).title) : '';
  // 다른 것의 5분의 1도 안 되는 값은 약정폰(«갤럭시 A17 14,960원»)이나 장난감 같은 것일 수 있다 — 골라 주더라도 확인하라고 한다. 제일 싼 것을 물은 답에는 위에서 이미 적었다.
  const usualPrice = CK.median(lines.filter(o => !o.differs && o.price).map(o => o.price));
  const tooCheap = lead && !compared && !(lowest && first === odd) && usualPrice >= 50000 && first.price * 5 < usualPrice ? V.TOO_CHEAP : '';
  // 견줄 한쪽을 찾지 못했으면 그렇다고 말한다 — 말없이 남은 한쪽만 권하면 둘을 견준 것처럼 들린다.
  const sidesAsked = compared && p.search && !absent && !browse && lines.length ? (withShown ? ['own', 'shown'] : p.queries.length > 1 ? namedSides(question, p.queries) : []) : [];
  const lostSides = p.queries.filter((q, i) => sidesAsked[i] === 'own' && !groups.some(g => g.queries.includes(q) && lines.some(o => g.items.includes(itemOf(o)))));
  // 찾았는데 예산 밖이라 뺐으면 «못 찾았다» 가 아니다.
  const beyondOf = q => { const g = budget.any && groups.find(x => x.queries.includes(q)); return g && (closest(g.beyond || []) || closest(g.far || [])); };
  const oneSided = !lostSides.length || lostSides.length >= sidesAsked.length || REFUSES.test(text) ? ''
    : lostSides.map(q => { const near = beyondOf(q); return near ? `예산 안에 「${q}」 상품은 없어요. 가장 가까운 건 ${won(C.priceOf(near))}이에요.` : `「${q}」 상품은 찾지 못했어요.`; }).join('\n');
  const caution = [unsaid, tooCheap, oneSided].filter(Boolean).join('\n');
  const ranked = CK.asksPopular(question);
  const checked = V.check(text, lines, lead ? first : null, question, {
    specs: L.unverifiedSpecs, stock: stockOnly && !!lead,
    told: history.map(h => String(h.content || '')).concat(contextItems.map(it => String((it && it.title) || '')), outside ? outside.name : '', absent).join(' '),
    unfounded: (s, about) => {
      if (ranked && CK.repeatsUnranked(s)) return 'REPEAT';
      const why = CK.unfounded(s, about && { ...about, title: itemOf(about).title }, about && matcherOf(itemOf(about)));
      // 확인된 핫딜을 두고 «할인 중» 이라고 한 말은 근거가 있다.
      return why === 'UNVERIFIED_SALE' && dealsSeen ? '' : why;
    }
  });
  trace.gate.push(...checked.dropped);
  // 목록에 없는 상품을 권한 문장을 덜어 냈으면, 남은 설명도 그 상품 이야기다.
  text = !picks.length && checked.dropped.includes('UNLISTED_PRODUCT') ? '' : checked.text;
  // 대신 보여 주는 상품이 어떻게 다른지(중고 · 색 · 용량) 글에 없으면, 그 말이 붙은 목록으로 바꾼다.
  if (absent && text && picks.some(ref => !CK.tells(text, lines[byRef.get(ref)].differs))) { text = ''; trace.gate.push('HIDDEN_DIFFERENCE'); }

  let chosen = picks.map(ref => lines[byRef.get(ref)]);
  // 상품 이름 없이 물었을 때의 첫 줄 — 무엇으로 고른 목록인지. 값과 판정은 카드에 있다.
  let head = browse && trace.buyable && chosen.length ? '**오늘 값이 내린 것 중에서 지금 사기 좋은 것만 골랐어요.**' : absent || lead;
  if (!text && (!head || absent)) {
    // 모델이 실패했거나 근거 없는 금액만 말했다 — 데이터만으로 답한다.
    const asked = C.coreQuery(said);
    // 물어본 것이 이름에 다 적힌 상품부터, 안 적힌 것이 적은 순서로 놓는다 («크리넥스 30롤» 에 개수를 모르는 것이 먼저 나왔다).
    const mine = o => known && !o.differs && only.items.includes(itemOf(o)), blanks = o => (mine(o) ? only.M.of(itemOf(o).title).why.length : 99);
    const kin = sameKind(lines, !p.search ? '' : C.namesModel(asked) ? asked : p.queries.join(' '));
    const sure = listed || (absent && pair.length ? pair : null) || (both.length > 1 ? both : null) || [...new Set(readyRefs.map(ref => lines[byRef.get(ref)]).concat(spelled.concat(kin, lines.filter(mine)).sort((a, b) => blanks(a) - blanks(b))))];
    const why = cheaper && (outside || trace.absent === 'over-budget') ? 'cheaper' : absent ? (trace.absent === 'over-budget' ? 'over' : only && only.lost ? 'lost' : 'absent') : reason;
    text = fixQuotes(L.stripRefs(nameRefs(cleanLlmArtifacts(fallbackText(sure, why, outside)), lines)));
    chosen = sure.slice(0, Math.min(3, MAX_CARDS));
    head = absent;
  }

  const topped = chosen.length > 0 && budget.cap && chosen[0].price > budget.cap && groups.some(g => g.above && g.items.includes(itemOf(chosen[0])));
  if (topped && !absent) head = `예산 안에는 없어서, ${won(chosen[0].price - budget.cap)} 더 비싼 상품을 보여 드려요.${head ? `\n\n${head}` : ''}`;
  // 말한 값에 가까운 것이 하나도 없었으면 그렇다고 먼저 말한다.
  if (around && !topped && head && !absent && !picked.some(close)) head = `${around % 10000 ? won(around) : around / 10000 + '만원'} 안팎의 상품은 찾지 못해서, 더 싼 상품을 보여 드려요.\n\n${head}`;
  if (ranked && head && !absent && !browse) head = `판매 순위는 알 수 없어서, 가격 기록을 보고 골랐어요.\n\n${head}`;

  const cards = chosen.map(o => cardOf(itemOf(o))).filter(Boolean);
  const FACT = require('./_ai-fact-gate');
  const gated = FACT.applyFactGate({ text, items: cards }, {
    trustedCards: cards,
    eligibleItems: pool,
    enforceBudget: budget.any && pool.every(inBudget),
    maxPrice: budget.max || undefined,
    minPrice: budget.min || undefined
  });
  trace.gate.push(...gated.failures);
  const remember = { avoid: ex.avoid };
  if (link && contextItems.length) remember.product = cutName(contextItems[0].title);
  else if (p.search && (p.planned || C.coreQuery(question))) remember.product = p.queries[0];
  if (gated.failures.length) return { ...gated.payload, followups: [], engine: 'lite', lite: trace, remember };

  const aside = !head || absent || browse ? '' : compared ? V.beside(chosen.slice(1)) : stockOnly ? '' : V.instead(chosen[0], chosen.slice(1)) || (judged ? V.cheaperUnknown(chosen[0], chosen.slice(1)) : '');
  return reply([[head, caution].filter(Boolean).join('\n'), aside, gated.payload.text].filter(Boolean).join('\n\n'), gated.payload.items, chosen,
    { lines, compared, timing: timingAsked, lead: !!head && !absent, browse, asked: none || (!recommend && !compared && !browse && (!p.search || timingAsked || dealAsked || priced)), remember });
}

module.exports = {
  enabled, shouldUse, answer,
  _internal: { parseJson, refsIn, wonAmounts, plan, productLine, allowedWon, fallbackText, cleanLlmArtifacts,
    shortName, cutName, conditionTags, fixQuotes, pickAcross, dropUnknownPrices, formatBareWon, bareUnknownWon, nameRefs, mainOnly, searchAll, stripModifiers,
    giftQuery, otherName, asksHotdeal, PLAN_SYSTEM, ANSWER_SYSTEM, PLAN_SCHEMA, ANSWER_SCHEMA }
};
