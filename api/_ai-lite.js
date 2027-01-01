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
const TONE = require('./_ai-tone');

const MAX_PRODUCTS = 8;
const MAX_CARDS = 4;
const MAX_QUERIES = 3;
const MAX_HISTORY_TURNS = 10;
/*
 * GPT 가 조금 생각하고 답하게 한다 — 같은 질문 37개로 견주니 생각하지 않을 때보다 상품을 더 잘 고르고, 견줄 한쪽이나 확인할 점을 덜 빠뜨렸다. 답은 1초쯤 늦어진다 (2026-12-29).
 * 생각한 글자도 아래 글자 수에 든다 (잰 값: 계획 260, 답 951 까지). 끄려면 AI_LITE_THINK=0.
 */
const PLAN_TOKENS = 700;
const ANSWER_TOKENS = 2600;
const thinks = (effort, env = process.env) => (env.AI_LITE_THINK === '0' ? undefined : effort);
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

/**
 * GPT 를 한 번 부른다. 한 서버에서 동시에 부를 수 있는 수가 정해져 있다(_llm) — 자리가 없으면 잠깐 기다렸다 다시 부른다.
 * 예전에는 여럿이 한꺼번에 물으면 셋째 사람부터 GPT 없이 만든 답을 받았다 (2026-12-29).
 */
const BUSY_WAIT_MS = 8000;
async function ask(deps, o, ms) {
  const from = Date.now(), spent = () => Date.now() - from;
  for (;;) {
    const r = await deps.chat({ ...o, perCallMs: ms - spent(), budgetMs: ms - spent() });
    if (!r || r.ok || r.reason !== 'busy' || spent() > Math.min(BUSY_WAIT_MS, ms - 4000)) return r;
    await new Promise(done => setTimeout(done, 250));
  }
}

/** 답변 본문의 [P3] 들 — picks 가 비었을 때 카드 후보로 쓴다. */
function refsIn(text) {
  const out = [];
  String(text || '').replace(/(?<![A-Za-z0-9][-_./]?)\[?P([1-9])(?![0-9])\]?/g, (_m, d) => { const r = 'P' + d; if (!out.includes(r)) out.push(r); return _m; });
  return out;
}

/* ── 1) 검색 계획 (AI) ─────────────────────────────────────────── */

const PLAN_SYSTEM = [
  '너는 쇼핑 도우미의 검색 계획 담당이다. 대화와 사용자의 마지막 메시지를 읽고 JSON 하나만 출력한다.',
  '{"search": true|false, "query": "쿠팡 검색어", "queries": ["검색어", ...], "maxPrice": 숫자|null, "minPrice": 숫자|null}',
  '- 상품을 찾거나·추천·비교·가격·최저가를 묻는 새 질문이면 search=true. query 는 짧은 한국어 상품 검색어(브랜드·모델·종류).',
  '- 두세 상품을 비교하는 질문이면 queries 에 상품마다 검색어를 하나씩 넣는다 (최대 3개). 아니면 queries 는 [query] 하나.',
  '- 검색어는 낱말 2~4개로 짧게 쓴다. 낱말이 많으면 엉뚱한 상품이 나온다.',
  '- 검색어에는 예산·조건 말(«이하», «추천», «지금 사도 돼»)을 넣지 않는다.',
  '- 몇 리터·몇 인치·몇 인용을 사야 하는지 물으면 search=true 로 두고, 상황에 알맞은 크기를 검색어에 넣는다 (예: «20평인데 제습기 몇 리터?» → «제습기 16L»).',
  '- «새 제품», «중고 말고», «정품» 같은 상태 말도 넣지 않는다. 사용자가 중고를 원할 때만 «중고»를 넣는다.',
  '- <화면> 은 사용자가 지금 보고 있거나 방금 추천받은 상품이다. «이거», «두 번째 거» 는 그 상품을 가리킨다.',
  '- 화면에 이미 나온 상품에 대한 후속 질문("그중", "첫 번째 거", "아까 그거")이면 search=false.',
  '- 새 후보를 찾는 말(«더 싼 거 없어?», «다른 거 보여줘», «비슷한 거»)이거나 화면 상품에 없는 종류·조건을 새로 말하면(«카드만 넣는 거는?», «더 큰 건?», «펩시는?») 화면에 상품이 있어도 search=true. 찾던 종류에 그 말을 더해 검색어를 만든다 (반지갑 다음의 «카드만 넣는 거는?» → «카드지갑»).',
  '- <조건> 은 앞 대화에서 정한 것이다. 찾던 상품에 이어서 말하면(«더 싼 거», «소니 제품만») 그 상품에 새 말을 더해 검색어를 만든다.',
  '- 빼 달라고 한 브랜드는 검색어에 넣지 않는다.',
  '- 쇼핑과 무관한 잡담·일반 지식 질문이면 search=false. 언제 사는 게 싼지, 종류가 어떻게 다른지, 어떻게 고르는지만 묻는 말도 search=false.',
  '- «선물 추천»처럼 품목이 정해지지 않은 질문이면 search=true 로 두고, queries 에 무난한 대표 품목 검색어 2~3개를 넣는다 (예: «핸드크림 선물세트», «머그컵 세트», «무선 충전기»). 받는 사람·예산이 나와 있으면 그에 맞춘다.',
  '- 선물 예산이 10만원을 넘으면 그 값에 맞는 품목을 고르고, 검색어에 이름난 브랜드를 넣는다. «홍삼 선물세트», «화장품 세트» 처럼 넓은 말로는 싼 것만 나온다 (예: 부모님 30만원 → «설화수 선물세트», «목 어깨 안마기», «14K 목걸이 여성»).',
  '- 예산은 사용자가 말한 금액만 원 단위 정수로. 말하지 않았으면 null.',
  '  «5만원 이하» → maxPrice 50000. «3만원대» → minPrice 30000, maxPrice 39999. «100만원대» → minPrice 1000000, maxPrice 1999999.'
].join('\n');

/**
 * 모델 없이 정하는 검색어.
 * «삼성으로» · «운동할 때 쓸 거야» 처럼 무엇을 찾는지 적지 않은 말이면 앞 대화까지 이은 상품 구절(«삼성 노트북»)을 쓴다.
 */
/** 상품을 찾는 말이 아닌 것 — 검색 계획을 못 세워도 «OLED랑 QLED 차이가 뭐야?» 에 티비를 권하지 않는다. */
const GENERAL = /차이(?:가|는|점(?:이|은)?)?\s*(?:뭐|뭔|무엇|어떻|있|알려|설명)|뭐가\s*(?:달라|다른|다르)|무슨\s*(?:뜻|말)|(?:이|가)?란\s*(?:뭐|무엇|\?)|뜻이?\s*(?:뭐|알려)|날씨|뉴스|고마워|고맙|감사(?!패|카드|장)|수고|(?:먹으|바르|마시|쓰)면\s+\S.*(?:져|돼|되나|될까|좋아|낫)[가-힣]{0,3}\s*\?|(?:반품|환불|교환|배송|주문\s*취소|결제|로그인|회원\s*가입|탈퇴|고객\s*센터|영수증)(?:은|는|이|을|를|도|하려면)?\s*(?:어떻게|어디|언제|얼마나|돼|되나|되니|되죠|가능|하려면|안\s*[되돼]|해야|방법)/;
/**
 * 검색 계획 없이 말 그대로 찾을 때 덜어 낼 말 — 사정을 말한 토막(«아이폰 쓰는데» · «허리 아픈데»)과 «갈 때 쓸 · 찍을 · 되는 거».
 * 그대로 찾으면 «사무실 의자 허리 아픈데» 에 방석이, «캣타워 뚱냥이 되는거» 에 도마가 나온다 (GPT 없이 돌린 시험 2026-12-29). 덜어 내서 물건이 사라지면 그대로 둔다.
 */
const BUYING_TALK = /^(?:사려는|살려는|살건|살거|싶은|사고싶은|찾는|찾고있는|필요한|고민인|고민중인|중인|구하는|알아보는|보는|고르는|하려는|구매하려는|원하는|궁금한|하는|건|거|되는|같은)데요?$/;
function plainly(question) {
  const s = C.notItsSize(question), kinds = w => C.kindsOf(C.coreQuery(w)), was = kinds(s), kept = [];
  for (const w of s.replace(/(?<=[^\s\d])[,.?!]+(?=\s|$)/g, m => ` ${m} `).split(/\s+/).filter(Boolean)) {
    if (!/[는은던픈쁜큰운한인긴건거]데요?$/.test(w) || BUYING_TALK.test(w)) { if (!BUYING_TALK.test(w)) kept.push(w); continue; }
    if (/인데요?$/.test(w)) { if (/^\d/.test(w)) kept.push(w.replace(/인데요?$/, '')); continue; }
    // «쓰고 있는데» 는 쓰고 도, «안 좋은데» 는 그 앞말까지 뗀다. 케이스 같은 부속을 찾는 말이면 쓰는 물건의 이름은 남긴다.
    const helper = /^(?:있는|없는)데요?$/.test(w) && /고$/.test(kept[kept.length - 1] || '') ? kept.pop() : '';
    while (/^(?:안|못|잘|너무|좀|많이|자주|꽤|매우|엄청|진짜)$/.test(kept[kept.length - 1] || '')) kept.pop();
    const last = kept[kept.length - 1] || '', rest = s.replace(last, ' ').replace(w, ' ');
    const nouns = C.coreQuery(rest).split(' ').some(x => /^[가-힣]{2,}$/.test(x) && !/(?:거|것|건|걸|한|은|는|운|된)$/.test(x));
    // «다이슨 쓰는데 필터 추천해줘» 의 다이슨도 남긴다.
    if (last && nouns && !/^[,.?!]/.test(last) && !(kinds(last).length || C.namesModel(last) || makerOf(last) >= 0 ? C.hasPart(rest) || !kinds(rest).length : helper)) kept.pop();
  }
  const t = kept.join(' ').replace(/(?:^|\s)차(?:\s*안)?(?:에서|에)(?=\s)/g, ' 차량용').replace(/(\S{2,})에\s+(?=(?:쓸|둘|놓을|넣을|끼울)(?:\s|거|것|건|걸|$))/g, '$1 ')
    .replace(/몇\s*(?:[가-힣a-z]+\s*짜리|(?:인용|인치|평형?|리터|단계?|구|와트|키로|개월)(?:이|가|으로|을|를)?(?=\s|$))/gi, ' ').replace(/(?:^|\s)바(?:꿀까|꿔야|꾸려|꾸고\s*싶)\S*/g, ' ').replace(/(\d+\s*평)(?:이야|이에요|이요|임|짜리|형)?(?=[\s,.?!]|$)/g, '$1')
    .replace(/(?:^|\s)(\S*?)(?:갈|할|볼|탈|잘)\s*때\s*(?:쓸|쓰는|입을|신을|먹을|들을|필요한)?(?=\s|$)/g, (m, w) => (w.length > 1 ? ` ${w} ` : ' '))
    .replace(/(?<=\S\s)(?:쓸|쓰실|둘(?=\s*(?:거|것|건|걸)?\s+\S)|끼울|찍을|다릴|들을|입을|입으실|신을|신으실|먹을|드실|놓을|넣을|키울|(?<=(?:님|니|빠|마|지|께|테|게|분)\s)드릴|(?:둘이서?|혼자서?)?\s*할)\s*(?:거|것|건|걸)?(?=\s|$)/g, ' ')
    .replace(/(?:^|\s)\S*(?:값|비|세|료|요금|비용)(?:이|가|도|은|는)?\s*(?:적게|덜|안|조금)\s*(?:드는|나오는|나가는|들어가는)(?:\s*(?:거|것|걸|건|거로|걸로|제품))?(?=[\s?!.,]|$)/g, ' ')
    .replace(/(?:으로|로|이|가|도)?\s*(?:(?:적게|덜|많이|오래|(?:둘|셋)?\s*다|모두|전부|잘)\s*)?(?:된|되는|달린|나오는|들어간|붙은|가능한|드는|가는)\s*(?:거|걸|것|건|거로|걸로|제품)(?:야|요|임)?(?=[\s?!.,]|$)/g, ' ')
    .replace(/(\S{2,})부터(?=\s|$)/g, '$1').replace(/(?:^|\s)(?:(?:다른|딴|타)\s*)?(?:브랜드|회사|메이커|제조사)(?:의|꺼|거|것|로|걸로)?(?=\s)/g, ' ')
    .replace(/(?:^|\s)(?:쿠팡|네이버|지마켓|옥션|11번가|알리|테무)(?:에서|에|이|은|는)?(?=\s)/g, ' ').replace(/\d{1,2}\s*(?:%|퍼센트)\s*(?:할인\S*|세일\S*)?/g, ' ').replace(/(?:^|\s)믿\S*(?:\s*(?:돼|되\S*|만\S*))?/g, ' ').replace(/\s+/g, ' ').trim();
  return !C.coreQuery(t) || (was.length && !kinds(t).length) ? s : t;
}
function plainQuery(asked, last, thread) {
  const { categoryNounsOf } = require('./_convstate');
  // «아이폰 17 다음달에 더 싸질까?» 의 다음달은 상품 이름이 아니다.
  const question = C.asksLater(asked) ? C.withoutLater(asked) : asked;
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
  const plain = plainQuery(plainly(question), x.last, x.thread);
  // «이거 어때?» · «추천해줘» 처럼 무엇을 찾는지 없는 말로는 찾지 않는다 — «[이거-어때?] 우산» 을 권했다.
  const named = !!(x.last || x.thread || C.coreQuery(question));
  const fallback = { search: !hasContext && named && !GENERAL.test(question), query: plain, queries: [plain], maxPrice: null, minPrice: null, planned: false };
  const r = await ask(deps, {
    role: 'classify',
    messages: [{ role: 'system', content: PLAN_SYSTEM }, ...history,
      { role: 'user', content: about + question }],
    maxTokens: PLAN_TOKENS, temperature: 0, effort: thinks('low'),
    jsonSchema: PLAN_SCHEMA
  }, ms);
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
  try { return C.mendDecimal(require('./_aiidentity').displayTitle(title)); } catch (_) { return title; }
}

function cutName(title) {
  let s = clean(honest(title), 200).replace(/^(?:\s*[\[(【][^\])】]{0,20}[\])】]\s*)+/, '');
  // «앤커 보조배터리 20,000mAh» 를 「앤커 보조배터리 20」 이라고 불렀다 (2026-12-30).
  s = s.split(/\s*,(?!(?<=\d,)\d{3}(?!\d|\s*gb))\s*/i)[0].replace(/\s+/g, ' ').trim();
  if (s.length <= 32) return closeName(s);
  const words = s.split(' ');
  let out = '';
  for (const w of words) {
    if ((out ? out.length + 1 : 0) + w.length > 32) break;
    out = out ? out + ' ' + w : w;
  }
  // 무슨 물건인지 적힌 낱말이 바로 뒤에서 잘렸으면 거기까지 부른다 — «블라우풍트 … 초고출력» 만으로는 드라이기인 줄 알 수 없다.
  const rest = out ? words.slice(out.split(' ').length) : [], at = rest.findIndex(isThing);
  if (at >= 0 && (ADDED.test(rest[0]) || !out.split(' ').some(isThing))) {
    const more = `${out} ${rest.slice(0, at + 1).join(' ')}`;
    if (more.length <= 44) out = more;
  }
  return closeName(out || s.slice(0, 32));
}
/** 무슨 물건인지 알려 주는 낱말. 사전에 없는 것은 말끝으로 본다 (마사지건 · 식기세척기 · 거치대). */
const ADDED = /^(?:거치대|케이스|필름|충전기|케이블|스트랩|커버|파우치|배터리|필터|리모컨|어댑터|이어팁)$/;
const THING_WORD = /^(?:[가-힣]{2,}(?:기|건|등|대)|[가-힣]*(?:타워|블랙박스|물티슈|기저귀|텐트|난로|히터|소파|수납장|행거|선반|텀블러|보온병|프라이팬|냄비|도마|매트|베개|이불|패딩|자켓|재킷|점퍼|운동화|구두|가방|지갑|향수|샴푸|선크림|로션|세럼|사료|모래|영양제|유산균|세제|주전자|포트|카시트|유모차))$/;
const isThing = w => ADDED.test(w) || THING_WORD.test(w) || C.kindsOf(w).length > 0;

/** 잘린 이름 끝에 남은 «(» 나 «+» 를 뗀다 («햇반 건강 식단 210g 3종 (»). */
function closeName(s) {
  const open = s.lastIndexOf('(');
  const cut = open > 3 && s.indexOf(')', open) < 0 ? s.slice(0, open) : s;
  return cut.replace(/\s+pa\s*\+*\s*$/i, '').replace(/[\s(\[{/+·,&-]+$/, '') || s;
}

/** 모델에게 보여 줄 한 상품. 숫자는 전부 서버 값이다 — 모델은 이 값만 말할 수 있다. */
/** «한 개에 563원꼴 (18개)». */
const eachText = (pack, price) => `한 ${pack.word}에 ${won(Math.max(1, Math.round(price / pack.n)))}꼴 (${pack.n.toLocaleString('ko-KR')}${pack.word})`;
function productLine(ref, it, today, deps) {
  const o = { ref, ...(famous(it.title) ? { famous: true } : {}), name: shortName(it.title), title: clean(honest(it.title), 120), price: num(it.price), priceText: won(it.price) };
  // 묶음은 한 개 값으로 견준다 — «생수 2리터 제일 싼 거» 에 12개 6,790원을 18개 10,140원보다 싸다고 했다 (실제 GPT 시험 2026-12-29).
  const pack = C.packOf(it.title);
  if (pack && pack.n > 1 && o.price) o.each = eachText(pack, o.price);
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
    const sp = require('./_specs').extractSpecs(C.mendDecimal(it.title));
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
    if (o.each) wonAmounts(o.each).forEach(add);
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
  '- famous 가 있는 것은 이름난 회사의 상품이다. 값과 조건이 비슷하면 모르는 회사 것보다 먼저 권한다. 값이 같거나 더 싼데 이름난 회사 것이 있으면 꼭 그것을 앞에 둔다.',
  '- each 는 묶음을 한 개 값으로 나눈 것이다. 개수가 다른 상품끼리는 each 로 견주고, 말할 때 «한 개에 ○○원꼴» 이라고 한다.',
  '- <먼저 권할 상품> 이 있으면 picks 의 첫째는 그 가운데에서 고른다. 똑같이 맞는 상품 가운데 지금 사도 되는 것을 서버가 골라 둔 것이다.',
  '- verdict(예전 판정)만 있으면 그것과 history 로 «지금 사도 되는지»를 설명한다.',
  '- 추천은 2~4문장으로 짧게 쓴다. 첫 문장은 고른 까닭이다. 좋은 점만 말하지 말고, 사기 전에 확인할 점이 있으면 하나 말한다.',
  '- 할인율이나 정가가 진짜인지 묻는데 그 상품이 목록에 없으면, 상품 이름이나 쿠팡 링크를 붙여 주면 가격 기록으로 확인해 줄 수 있다고 말한다.',
  '- 비교 질문이면 두 상품을 같은 기준(가격·timing·specs)으로 나란히 말하고, 비교한 상품을 모두 picks 에 넣는다(더 맞는 것 먼저). 한쪽이 목록에 없으면 없다고 말한다.',
  '- specs 가 있으면 스펙 비교·추천에 활용한다. 목록에 없는 성능(음질·배터리 시간·소음)은 널리 알려진 사실만 «일반적으로» 라고 밝혀 말하고, 모르면 모른다고 한다.',
  '- <조건> 은 앞 대화에서 정한 것이다. 거기에 맞춰 답하고, 맞는 상품이 없으면 그렇다고 말한다.',
  `- 너(서사)는 무엇인지, 믿어도 되는지, 다른 AI 와 무엇이 다른지, 어떻게 돈을 버는지 물으면 이 사실로만 답한다: ${ABOUT.FACTS} 다른 AI 보다 낫다고 하지 않는다.`,
  '- <가리킨 상품> 이 있으면 «이거» 는 그 상품이다. 그 상품부터 답한다.',
  '- <핫딜> 블록이 있으면 핫딜 질문에 그 내용으로 답한다. 블록의 지시를 따른다.',
  '- 재고·배송 날짜·배송비·쿠폰을 쓴 결제 금액·후기는 목록에 없다. 물으면 모른다고 하고 판매처에서 확인하라고 한다.',
  '- 링크나 URL 은 쓰지 않는다 (카드에 구매 버튼이 따로 있다).',
  '- <없는 상품> 이 있으면 사용자가 말한 그 상품은 목록에 없다. 화면 첫 줄에 이미 그렇게 적었으니 되풀이하지 말고, 목록에서 가장 가까운 것을 대신할 상품으로 소개한다. 그 상품인 것처럼 말하지 않는다.',
  '- 같은 모델로 보이는 상품의 가격 차이가 크면(가장 싼 것이 다른 것의 절반 안팎) 가장 싼 것을 «최저가»라고 단정하지 말고, 정품·병행수입·벌크·라이트 같은 구성 차이를 확인하라고 말한다.',
  '- 품목이 정해지지 않은 질문(«선물 추천»)이면 찾은 품목 중 무난한 것 2~3개를 고르고, 받는 사람이나 예산을 알려 주면 더 맞춰 준다고 덧붙인다.',
  '- 용어·원리·구매 시기·종류 비교·고르는 법 같은 일반 지식 질문(«노이즈캔슬링이 뭐야», «OLED 랑 LCD 차이», «맥북 언제 사는 게 싸», «기계식 키보드 축 차이»)은 목록이 없어도 상식으로 2~4문장 설명한다. 이때 금액·특정 제품 가격은 말하지 않는다.',
  '- 상품을 찾는 질문인데 목록이 비어 있으면, 먼저 질문이 «구매 시기»·«종류 차이»·«고르는 법» 처럼 일반 조언으로 답할 수 있는지 본다. 답할 수 있으면 상식으로 답하고(금액은 빼고), 그래도 구체적 상품이 필요하면 조건을 바꿔 물어봐 달라고 덧붙인다.',
  '- 글에 «목록», <조건> 같은 이름표, timing·specs·famous 같은 항목 이름은 쓰지 않는다. «찾은 상품» 이라고 한다.',
  'text 필드에 답변을 쓰고, picks 필드에 카드로 보여 줄 상품 번호를 추천 순으로 넣는다 (최대 4개). 추천할 게 없으면 빈 배열.',
  'text 필드에는 순수한 답변 텍스트만 넣는다. JSON 문법(따옴표, 대괄호, picks= 등)을 텍스트 안에 섞지 않는다.'
].join('\n');

/**
 * @param {Array} lines
 * @param {string} reason  search-failed 검색이 안 됐다 · empty 맞는 것이 없다 · absent 물어본 상품이 없다(첫 줄에서 이미 말했다) · lost 찾은 것이 통째로 엉뚱하다 · over 예산 밖에만 있다 · cheaper 더 싼 것이 없다 · dearer 더 비싼 것이 없다 · seen 보여 준 것 말고는 없다
 * @param {{name:string, priceText:string}|null} outside  예산에서 가장 가까운 상품
 */
function fallbackText(lines, reason, outside) {
  if (!lines.length && outside) {
    return /^(?:cheaper|dearer)$/.test(reason)
      ? `**이번 검색에서 더 ${reason === 'cheaper' ? '싼' : '비싼'} 상품은 찾지 못했어요.**\n${outside.shown ? '확인한 상품 중 지금 보신' : '찾은 것 중에는'} 「${outside.name}」 ${outside.priceText}이 가장 ${reason === 'cheaper' ? '싸요' : '비싸요'}.`
      : `**예산 안에서는 상품을 찾지 못했어요.**\n예산 밖에서 가장 가까운 건 「${outside.name}」 ${outside.priceText}이에요. 예산을 바꿔도 괜찮으면 알려 주세요.`;
  }
  if (!lines.length) {
    return reason === 'search-failed' ? '지금은 상품 검색이 잘 되지 않아요. 잠시 뒤 다시 물어봐 주세요.'
      : reason === 'absent' ? '모델 이름이 맞는지 확인해 주세요. 종류만 적어 주시면 비슷한 상품을 찾아볼게요.'
        : reason === 'over' ? '예산을 바꿔도 괜찮으면 알려 주세요.'
          : reason === 'late' ? '지금은 답하기 어려워요. 잠시 뒤 다시 물어봐 주세요.'
          : reason === 'unnamed' ? '사고 싶은 상품 이름을 적어 주세요.'
          : reason === 'unsure' ? '그건 가격 기록만으로는 알 수 없어요. 판매처에서 확인해 주세요.'
          : reason === 'lost' ? '다른 이름으로 다시 물어봐 주세요.'
            : /^(?:cheaper|dearer)$/.test(reason) ? '비슷한 다른 상품도 괜찮으면 말해 주세요.'
            : reason === 'seen' ? '보여 드린 상품 말고는 찾지 못했어요. 브랜드나 조건을 바꿔 물어봐 주세요.'
              : '조건에 맞는 상품을 찾지 못했어요. 브랜드나 모델명을 넣어 다시 물어봐 주세요.';
  }
  const rows = lines.slice(0, 3).map(o =>
    `· ${o.title} — ${won(o.price)}${o.differs || o.unclear ? ` · ${o.differs || o.unclear}` : ''}${o.timing && o.timing.call !== 'unknown' ? ` · ${o.timing.head}` : o.verdict ? ` (${o.verdict.label})` : ''}`);
  return [/^(?:absent|over|cheaper|dearer)$/.test(reason) ? '대신 이런 상품이 있어요.' : '찾은 상품을 가격 기록 기준으로 정리했어요.', ...rows].join('\n');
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
  // 부속을 찾는 말이면 부속이 본품이다 — 기존 사전은 «칫솔모» 를 모르고 리필모를 모두 뺐다. 한쪽 이어폰을 찾는 말이면 한쪽만 파는 글이 그렇다.
  if (CK.asksSpare(query) || CK.wantsEar(query)) return items;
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
  // 같은 말로 두 번 찾지 않는다 — «모니터 24인치 초과» 와 «27인치 모니터» 는 쇼핑몰에서는 같은 말이다.
  const sent = new Map(), results = await Promise.all(qs.map(q => {
    const words = C.shopWords(q) || q;
    if (!sent.has(words)) sent.set(words, Promise.resolve().then(() => deps.search(words, cap)).catch(() => null));
    return sent.get(words);
  }));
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

/** 문장에서 상품 이름을 부른 부분과 그 이름에 적힌 숫자를 뺀다 — «Ortizan 스피커 40W 출력 30시간» 이라고 이름을 부른 문장을 지어낸 사양이라며 버렸다 (실제 GPT 시험 2026-12-29). */
function unnamed(s, items) {
  const squash = v => String(v || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ''), all = items.map(x => squash(x.title)).join(' ');
  return String(s).replace(/「([^」]*)」/g, (m, n) => (all.includes(squash(n)) ? ' ' : m))
    .replace(/(?<![\d.,])\d+(?:\.\d+)?\s*(?:시간|만\s?화소|픽셀|dpi|니트|데시벨|db)(?![A-Za-z])/gi, m => (new RegExp('(?<![\\d.])' + squash(m).replace('.', '\\.')).test(all) ? ' ' : m));
}

/** 원 없이 쓴 금액 꼴 — «379000입니다» «1940250으로». */
const BARE_WON = /(?<![\d,.\w-])(\d{4,9})(?=\s*(?:입니다|이에요|예요|이며|이고|으로|로|에|이|은|과|와|을|부터|까지)(?![가-힣]))/g;

/**
 * 원 없이 쓴 금액 중 데이터에 없는 것 — 사실 확인에서 지어낸 금액으로 다룬다.
 * «RTX 5060이 4060보다» 의 5060 은 모델 번호다 — 금액으로 읽어 견준 글을 통째로 버렸다 (실제 GPT 시험 2026-12-29). told = 질문과 상품 이름들.
 */
function bareUnknownWon(text, known, told) {
  const out = [], s = String(text || ''), named = d => new RegExp(`(?<!\\d)${d}(?!\\d)`).test(String(told || ''));
  s.replace(BARE_WON, (m, d, at) => { const n = Number(d); if (n >= 1000 && !known.has(n) && !/[A-Za-z][\s-]?$/.test(s.slice(0, at)) && !named(d)) out.push(n); return m; });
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
  // «현대AV NB-P4» 의 P4 는 넷째 상품이 아니라 모델 번호다 — 이름 속에 이름이 또 들어갔다 (실제 GPT 시험 2026-12-29). 이름에 P4 가 따로 적힌 상품이 있으면 [P4] 만 바꾼다.
  const model = ref => lines.some(o => new RegExp(`(?<![A-Za-z0-9\\-_./])${ref}(?![A-Za-z0-9])`).test(String(o.title || '')));
  return String(text || '').replace(/(\[)?(?<![A-Za-z0-9][-_./]?)(P[1-9])(?![A-Za-z0-9])\]?/g, (m, open, ref) => (names.has(ref) && (open || !model(ref)) ? `「${names.get(ref)}」` : m));
}

/** 자리표를 이름으로 바꾸고 남은 것을 지운다. «JBL P1» 처럼 이름에 적힌 모델 번호는 자리표가 아니다 — «JBL P1은 소리가 커요» 가 «JBL 해당 상품은 소리가 커요» 가 됐다. */
function settleRefs(text, lines, L) {
  const models = new Set(lines.flatMap(o => String(o.title || '').match(/(?<![A-Za-z0-9\-_./])P[1-9](?![A-Za-z0-9])/g) || []));
  const held = nameRefs(cleanLlmArtifacts(text), lines).replace(/(?<![A-Za-z0-9[])P([1-9])(?![A-Za-z0-9\]])/g, (m, n) => (models.has(m) ? `P\u2060${n}` : m));
  return fixQuotes(L.stripRefs(held).replace(/P\u2060/g, 'P'));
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

/**
 * 회사와 물건 이름만 남긴 검색어 («샤오미 로봇청소기 자동먼지비움» → «샤오미 로봇청소기»). 무엇이 물건인지 모르면 ''.
 * @param {string} by  회사 이름 (질문에 적은 그대로)
 */
function makerThing(name, by) {
  const words = String(name || '').split(/\s+/).filter(Boolean), at = words.findIndex(w => C.kindsOf(w).some(k => w.toLowerCase().endsWith(k)));
  if (!by || at < 0 || words[at].toLowerCase() === String(by).toLowerCase()) return '';
  const before = words[at - 1] || '', whole = /^(?:로봇|무선|유선|김치|의류|안마|창문형|벽걸이|이동식|스탠드|스팀|캡슐|전동|커피|음식물|블루투스|기계식|게이밍)$/.test(before) ? `${before} ${words[at]}` : words[at];
  return `${by} ${whole}`;
}

/**
 * 찾은 것이 통째로 엉뚱할 때 쓸 더 짧은 검색어 («기저귀 4단계 팬티형» → «기저귀 4단계», «기저귀»).
 * 사이트 검색은 낱말이 많으면 아무 상관 없는 것을 돌려주기도 한다 — 그 말에는 도마와 로봇청소기가 나왔다 (실제 GPT 시험 2026-12-29).
 * @returns {{thing:string, queries:string[]}|null}  thing = 찾는 물건의 이름. 무엇이 물건인지 분명하지 않거나, 찾은 것 가운데 하나라도 그 물건이면 null
 */
/** 쓰는 사람과 곳 · 파는 방식 — 찾는 물건의 이름이 아니다. */
const WHO_WHERE = /^(?:부모님|어머니|아버지|엄마|아빠|할머니|할아버지|시부모님|장모님|남자친구|여자친구|남친|여친|남편|아내|와이프|친구|동생|언니|누나|오빠|형|아들|딸|조카|아이|아기|유아|어린이|신생아|초등|초등학생|중학생|고등학생|대학생|학생|직장인|어른|어르신|남자|여자|남자애|여자애|남성|여성|남아|여아|강아지|고양이|댕댕이|냥이|뚱냥이|대형견|소형견|원룸|사무실|회사|학교|기숙사|자취방|거실|침실|주방|욕실|헬스장|캠핑|여행|차박|자급제|공기계|렌탈|입문|생일|기념일)$/;
function fewer(query, titles) {
  const words = C.coreQuery(query).split(/\s+/).filter(Boolean), kind = w => C.kindsOf(w).length > 0 || C.hasPart(w);
  const loose = w => !/[^가-힣]/.test(w) && w.length > 1 && !WHO_WHERE.test(w) && !/(?:형|용|식|맛|색|한|은|는|운|된|인|쁜|큰|작은|없는|있는)$/.test(w) && !C.isName(w) && !C.coloursOf(w).size && !/^(?:대용량|대형|소형|미니|세트|무선|유선|정품|국산|수입|신상|특대|초특가|고급|프리미엄|선물)$/.test(w);
  const sure = words.filter(kind), rest = words.filter(loose), thing = sure.length ? sure[sure.length - 1] : rest.length === 1 ? rest[0] : '';
  if (words.length < 2 || !thing || (titles || []).length < 3) return null;
  const of = t => C.sameName(String(t || '')).replace(/\s+/g, '').toLowerCase(), names = [thing, C.sameName(thing)].map(w => w.replace(/\s+/g, '').toLowerCase()), kinds = C.kindsOf(thing);
  if (titles.some(t => names.some(n => of(t).includes(n)) || C.kindsOf(t).some(k => kinds.includes(k)) || (t.match(/[a-z]/gi) || []).length > (t.match(/[가-힣]/g) || []).length)) return null;
  const keep = more => words.filter(w => w === thing || C.isName(w) || (more && /\d/.test(w))).join(' ');
  const queries = [...new Set([keep(true), keep(false)])].filter(q => q && q !== words.join(' '));
  return queries.length ? { thing, queries, is: t => names.some(n => of(t).includes(n)) || C.kindsOf(t).some(k => kinds.includes(k)) } : null;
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

const SIZE_HINT = '알맞은 크기·용량을 묻는 말이다. 첫 문장에서 «보통 ○○ 정도면 돼요» 처럼 그 답부터 하고 까닭을 짧게 말한다. 그다음 문장에서 그 크기에 맞는 상품을 말하고 picks 에 넣는다.';
const BROWSE_HINT = '이 목록은 오늘 값이 내린 상품 중에서 지금이 살 때인 것만 서버가 골라 둔 것이다. 서로 다른 종류로 3개를 picks 에 넣고, text 에는 상품마다 누구에게 맞는지 짧게 한 문장씩만 쓴다.';

const DROPS_MS = 6000;
const DROPS_LOOK = 24;
const PART_HINT = '보고 있던 상품에 갈아 끼우는 부속의 값을 묻는 말이다. 부속을 picks 에 넣고, 보던 모델에 맞는지가 상품 이름에 없으면 사기 전에 확인하라고 한 문장으로 말한다. 얼마나 자주 갈아야 하는지는 확인된 정보가 없으면 말하지 않는다.';
/** 집에서 쓰려는 사람에게 먼저 권하지 않을 것과, 그런 것을 찾는 말. */
const TRADE = /산업용|업소용|공업용/, TRADE_ASKED = /산업|업소|공업|공장|창고|가게|매장|식당|카페|사무실|영업/;
const LATER_HINT = '앞날의 값을 묻는 말이다. 앞날의 값은 알 수 없다는 말과 지금 사도 되는지는 서버가 첫 줄에 쓴다. 그 말을 되풀이하지 말고, 값이 언제 어떻게 될 거라고 짐작하지 않는다.';
const SWEEP_HINT = '종류 하나를 두고 지금 사도 되는지 묻는 말이다. 몇 개를 지켜봤고 지금 사도 되는 것이 있는지는 서버가 첫 줄에 쓴다. picks 에는 많은 사람이 쓸 만한 것을 1~2개 넣고, text 에는 그 상품이 누구에게 맞는지만 상품마다 짧게 한 문장씩 쓴다. 시세나 앞으로의 값은 말하지 않는다.';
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
const FAMILIAR = new RegExp(C.MAKERS.flat().concat('위닉스', '앤커', '샌디스크', 'sandisk', '키오시아', 'kioxia', '트랜센드', 'transcend', '렉사', 'lexar', '라미', 'lamy', '파이롯트', 'pilot', '몽블랑', 'montblanc', '보랄', '오휘', '숨37', 'sk-ii', 'sk2', '정관장', '종근당', '뉴트리원', '고려은단', '메디힐', '아모레퍼시픽',
  '일리', 'illy', '스타벅스', '카누', '맥스봉', '파세코', '귀뚜라미', '경동나비엔', '한일의료기', '휴플러스', '시티즌', '세이코', '카시오', 'casio', '루이까또즈', '닥스', '빈폴', '헤지스', '쌤소나이트', '샘소나이트', 'samsonite', '아메리칸투어리스터').filter(n => n.length > 1).join('|').replace(/[.+]/g, '[$&]'), 'i');
/** 이름난 회사의 상품인가. «다이슨 호환 필터» 는 다이슨이 만든 것이 아니다. */
const famous = t => { try { return !/호환/.test(t) && (FAMILIAR.test(t) || !!require('./_aiidentity').namesBrand(t)); } catch (_) { return false; } };
const BLIND_BOX = /랜덤\s*(?:발송|출고|배송|박스)/;
/** 오늘보다 앞서 마지막으로 본 값에서 얼마나 내렸나. 내리지 않았으면 null. */
function fellOf(stat, price, today) {
  const rows = ((stat && stat.recent) || []).filter(x => x && String(x.d).slice(0, 10) < today && Number(x.p) > 0).sort((a, b) => (String(a.d) < String(b.d) ? -1 : 1)), last = rows[rows.length - 1];
  return last && Number(last.p) > price && price > 0 ? { from: Number(last.p), pct: 1 - price / Number(last.p) } : null;
}
function buyableOf(items, today, statOf, browse) {
  const T = require('./_buytiming');
  // 이름난 상품을 먼저 — 아무거나 싸다고 권하지 않는다.
  const known = t => (famous(t) ? 1 : 0);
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
  const group = (words, lists, queries, want, name, other) => ({ text: name || words, queries, lists, M: CK.matcher(words, titles(lists), { used, name, other, heard: o.heard, searched: o.planned ? (o.queries || []).join(' ') : '', ...(want === undefined ? {} : { want }) }) });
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
  const got = CK.sift(all, g.M, { fits: inBudget, price: C.priceOf, identity: g.identity });
  // 종류로 물었는데 맞는 것이 하나도 없으면 맞춰 보는 규칙이 틀렸을 수 있다 — 거르지 않고 모델에게 맡긴다.
  if (g.identity || got.state !== 'none' || g.M.named || got.beyond.length || got.far.length) return got;
  const rest = all.filter(it => !g.M.of(it.title).sure);
  return { ...got, items: rest.filter(inBudget), lost: all.length > 0 && !rest.length };
}

/* ── 문장 단위 금액 확인 ───────────────────────────────────────── */

/**
 * 근거 없는 금액이 든 문장만 버린다. 남은 말이 절반도 안 되면 그 답은 통째로 믿지 않는다.
 * (예전에는 한 문장 때문에 글 전체를 버리고 상품 목록만 내보냈다.)
 */
function dropUnknownPrices(text, known, L, told) {
  const bad = s => L.unverifiedWon(s, known).length > 0 || wonAmounts(s).some(n => !known.has(n)) || bareUnknownWon(s, known, told).length > 0;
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
const RECOMMENDS = /추천(?:해|드|합|할|\s*[:：])|권(?:해|합|할|하고)|골랐|고르면|제격/;
const REFUSES = /확인된\s*(?:상품|제품)[^.!?\n]{0,4}없|추천(?:하지|드리지|(?:하|드리)기\s*어(?:렵|려)|할\s*(?:만한\s*)?(?:상품|제품|것|게)[^.!?\n]{0,8}없)|권하지|찾지\s*못|못\s*찾|맞는\s*(?:상품|제품|것|게)[^.!?\n]{0,8}없/;
const FOUND_ONE = /(?:상품|제품|모델)\s*(?:이에요|예요|입니다|이\s*있|을\s*(?:찾|골))|추천(?:해|드|합)|골랐|찾았|정리했/;
const NEGATIVE = /없|못|않|아니|아닙|아닌|다르|다른|다릅|모르|몰라|어렵|어려|힘들|힘드|실패|불가|품절|단종|비어/;
const WANTS = /사려|사고\s*싶|필요|부탁|구해|구하|찾고|찾는/;
/** «설치비도 포함이야?» · «전기세 얼마나 나와?» — 상품의 값이 아닌 돈. */
const OTHER_COST = /(?:전기|가스|수도)\s*(?:세|요금|료|값)|(?:설치|배송|택배|수리|유지|관리|교환|반품)\s*(?:비|료)(?![가-힣]{2})|관세|부가세/;
const PRICE_ASK = /얼마|최저가|가격|판매가|현재가|결제(?:가|액|\s*금액)|실구매가|몇\s*원|어디서\s*(?:사|파|팔|구)|파는\s*(?:곳|데)/;
/** 사거나 찾는 말인가 («써 달라 · 지어 달라» 는 아니다). 검색 계획을 못 받았을 때만 쓴다. */
const shops = q => !/(?:써|지어)\s*(?:줘|주)/.test(q)
  && (V.asksTiming(q) || PRICE_ASK.test(q) || WANTS.test(q) || /추천|찾아|검색해|보여|골라|뭐\s*(?:사|살)|살\s*만|어떤\s*(?:게|거|걸|것|제품)|주문|구매/.test(q));
/**
 * «제일 싼 세탁기» · «노트북 최저가» — 맞는 것 가운데 가장 싼 하나를 묻는 말. 때를 묻는 말(«언제가 제일 싸?» · «지금 최저가야?» · «역대 최저가»)은 아니다.
 * 검색 순서대로 여덟 개만 모델에게 보여 주었더니 열째에 있던 가장 싼 무선청소기를 빼놓았고, 목록으로 답할 때도 380,000원짜리를 249,000원짜리보다 먼저 적었다 (실제 검색 결과로 잼 2026-12-28).
 */
const DEAL_WORD = /핫\s*딜|hot\s*deal|특가|떨이|세일|할인/i;
const ASKS_CHEAPEST = /(?:제일|가장|젤|최고로)\s*(?:싼|싸|저렴)|최저가|최저\s*가격/;
/** 보여 준 것들 가운데서 묻는 말. */
const AMONG = /(?:이|그|저|둘|셋|넷|세\s*개|두\s*개|네\s*개|여기|방금|보여\s*준|추천(?:한|해\s*준))\s*(?:것|거|상품|제품)?(?:들)?\s*(?:중|가운데|에서)/;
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
/** 둘을 이어 적은 말 («A랑 B 중에» · «A vs B» · «A 살까 B 살까»). */
const PAIRED = /[가-힣A-Za-z0-9](?:이?랑|하고|와|과|이나|\s*vs\.?)\s+\S.*(?:중|비교|차이|나아|나을|나은|낫|좋아|좋을|골라|고를|추천|살까)|살까\S*\s+\S.*살까|아니면/i;
const COMPARE_ASK = /비교|차이|\bvs\b|둘\s*중|셋\s*중|중에\s*(?:(?:지금|요즘|현재|당장)\s*)?(?:뭐|어떤|어느)|뭐가\s*(?:더\s*)?나/i;
/** «에어팟 프로 3 가격 비교해줘» — 상품 하나의 값을 견주는 말이라, 상품 둘을 적었을 때만 비교 질문이다. */
const PRICE_COMPARE = /(?:가격|최저가|값|시세)\s*(?:을|를|도|좀|이)?\s*(?:비교|차이)/g;
/** «소니랑 에어팟 중 뭘 고를까» 처럼 둘을 이어 적고 고르라는 말. */
const JOINED = /[가-힣A-Za-z0-9](?:이?랑|하고|와|과|이나|\s+vs\.?)\s+\S.*중(?:에서?|에는)?\s*(?:(?:지금|요즘|현재|당장)\s*)?(?:뭐|뭘|무엇|어떤|어느|더|하나|골라|고르|추천)/i;
/** 잇는 말 없이 둘을 견주는 말 («삼성이 나아 LG가 나아?» · «A 살까 B 살까?» · «A 아니면 B?» · «삼성이야 엘지야?»). */
const CHOOSE = '(?:나아|나을까|나은가|낫나|좋아|좋을까|좋은가|좋나|살까|살지|고를까|할까|싸|저렴)';
const EITHER = new RegExp(`${CHOOSE}\\S*\\s+\\S.*${CHOOSE}|아니면|(?<![a-z])or(?![a-z])|또는|혹은|(?:이?야|이에요|예요|인가|인지|이?냐)\\s+\\S+(?:야|이에요|예요|인가|인지|냐)\\s*[?？]*\\s*$`, 'i');
const WHICH = /둘\s*(?:중|다)|(?:뭐|뭘|무엇|어느|어떤|어디|누가)\S*\s*(?:(?:걸|거|게|쪽|것|제품|상품|회사|브랜드)\S{0,2}\s*)?(?:(?:더|제일|가장|젤|좀)\s*)?(?:사|살|고르|고를|골라|추천|나을|나아|낫|좋|싸|싼|저렴|이득|이익|유리)/;
/** «지금 뭐가 이득이야?» — 어느 쪽이 지금 살 때인지로 고르는 말. */
const DEAL_SIDE = /이득|이익|유리|(?:뭐|뭘|어느|어떤)[^?？]{0,8}(?:사는\s*게|살\s*때)/;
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
const makerOf = w => { const x = String(w).toLowerCase().replace(/(?<=.)전자$/, ''); return C.knownLine(w) ? -1 : CALLED.findIndex(all => all.includes(x)); };
/** 상품 하나의 이름인가 («에어포스1» · «에어팟» · «530» · «S26»). 종류 이름(«냉장고» · «21kg») 은 아니다. */
const productWord = w => C.isName(String(w).replace(/\d+$/, '')) || /^\d{2,4}$/.test(w) || /[가-힣a-z]\d/i.test(w);
/** 물건 이름 바로 앞에 붙어 어떤 물건인지 가르는 말. */
const DRESS = /^(?:무선|유선|로봇|스탠드|벽걸이|드럼|통돌이|게이밍|블루투스|전기|스마트|김치|양문형|소형|미니|창문형|이동식)$/;
/**
 * «삼성 vs LG 에어컨 뭐가 나음» — 회사 둘과 물건 하나를 적고 고르는 말이면 회사마다 찾을 검색어. 계획이 일반 질문으로 보고 찾지 않아 «둘 다 무난해요» 라고만 했다 (실제 GPT 시험 2026-12-29).
 * @returns {string[]}  [«삼성 에어컨», «LG 에어컨»]. 그런 말이 아니면 []
 */
function twoMakers(q) {
  const s = String(q || '');
  if (!/뭐가|뭘|어디|어느|중에?|낫|나아|나음|나을|나은|좋|고를|골라|추천|살까/.test(s) || /(?<![a-z])as(?![a-z])|에이에스|서비스|수리|고장|주식|회사는|차이(?:가|는|점)?\s*(?:뭐|무엇|알려)/i.test(s) || C.namesModel(s)) return [];
  const words = s.replace(/[?!.~,/()]/g, ' ').replace(/(?<![a-z])vs(?![a-z])\.?/gi, ' ').split(/\s+/).filter(Boolean).map(w => (makerOf(w) >= 0 || DRESS.test(w) ? w : w.replace(/(?:이?랑|하고|이나|와|과|은|는|이|가|를|을|꺼|거|것)$/, ''))).filter(Boolean);
  // «나이키 에어포스1하고 뉴발란스 530» 은 두 상품이다 — «뉴발란스 에어포스1» 을 찾으면 안 된다.
  if (words.some(w => makerOf(w) < 0 && productWord(w))) return [];
  const makers = words.filter((w, i, a) => makerOf(w) >= 0 && a.findIndex(x => makerOf(x) === makerOf(w)) === i), at = words.findIndex(w => makerOf(w) < 0 && C.kindsOf(w).length > 0);
  if (makers.length !== 2 || at < 0) return [];
  // «마샬 엠버튼 2하고 쿠첸 6인용 밥솥» — 두 회사 사이에 물건 말고 다른 말이 있으면 앞 회사의 상품은 따로 있다. «마샬 밥솥» 을 찾았다.
  const [first, second] = makers.map(m => words.indexOf(m));
  const JOIN = /^(?:거|것|꺼|껄|제품|상품|나아|나은|나은지|낫고?|나음|좋아|좋은|좋은지|좋고|살까|살지|사는|아니면|또는|혹은|그리고|이|가)$/;
  if (words.slice(first + 1, second).some(w => makerOf(w) < 0 && !DRESS.test(w) && !JOIN.test(w) && !C.kindsOf(w).length)) return [];
  // «삼성 드럼 세탁기랑 LG 통돌이» 는 서로 다른 물건이다 — «LG 드럼 세탁기» 를 찾으면 안 된다.
  if (new Set(words.filter(w => DRESS.test(w))).size > 1) return [];
  // «LG 무선 청소기» 의 무선처럼 물건 바로 앞에 붙은 말까지.
  const before = at > 0 && makerOf(words[at - 1]) < 0 && DRESS.test(words[at - 1]) ? words[at - 1] + ' ' : '';
  return makers.map(m => `${m} ${before}${words[at]}`);
}
/**
 * 상품 둘을 적고 고르거나 견주는 말이면 하나씩 찾을 이름 («버즈3 프로랑 에어팟 프로3 중에 지금 뭐가 이득이야» → 갤럭시 버즈3 프로 · 에어팟 프로3).
 * 검색 계획이 늦어 한 이름으로 찾고는 «그런 상품은 없어요» 라고 했다 (실제 GPT 시험 2026-12-29). 둘 다 아는 이름이나 종류일 때만.
 * @param {boolean} [loose]  검색 계획을 못 세웠나 — 그때는 «A랑 B» 라고만 해도 둘로 나눈다 («노트북 거치대랑 키보드 뭐부터 사야돼»).
 * @returns {string[]}
 */
function twoNames(q, loose) {
  const s = String(q || '');
  // «그램15 vs 갤럭시북4 프로» 는 그 말만으로 견주는 말이다.
  if (!(JOINED.test(s) || /\S\s+vs\.?\s+\S/i.test(s) || (PAIRED.test(s) && COMPARE_ASK.test(s)) || ((loose || TOGETHER.test(s)) && /[가-힣A-Za-z0-9](?:이?랑|하고|와|과)\s+\S/.test(s))) || REFUSES_ONE.test(s) || /호환|연결|연동|어울리|맞는|비슷|(?:랑|하고|와|과)\s*(?:같이\s*|함께\s*)?(?:쓸|쓰|사용|갈|할|먹|입을|신을|같은)/.test(s)) return [];
  const sides = sidesOf(s).map(x => C.coreQuery(x.replace(/\s*(?:중(?:에서?|에는)?(?=\s|$)|같이|함께|합쳐|합해|합이|다\s*해서|전부|뭐부터|뭘\s*먼저|차이).*$/, '')));
  if (sides.length !== 2 || !sides[0] || !sides[1]) return [];
  // «아이폰 16이랑 17 중에» 의 17 은 아이폰 17 이다.
  if (/^\d{1,4}$/.test(sides[1]) && /\d/.test(sides[0])) sides[1] = sides[0].replace(/\d+(?!.*\d)/, sides[1]);
  // «다이슨이랑 LG 청소기» 의 다이슨은 다이슨 청소기다.
  // «삼성이랑 애플 에어팟» 의 앞쪽은 «삼성 에어팟» 이 아니라 «삼성 이어폰» 이다. 어떤 종류인지 모르면(«뉴발란스 530이랑 나이키») 나누지 않는다.
  const kindOnly = t => (!C.kindsOf(t).length ? '' : t.split(' ').some(productWord) ? C.kindsOf(t).filter(k => !C.isName(k)).pop() || '' : t);
  const thing = sides[1].split(' ').filter(w => makerOf(w) < 0).join(' ');
  if (makerOf(sides[0]) >= 0 && !C.kindsOf(sides[0]).length && !C.namesModel(sides[0]) && thing && kindOnly(thing)) sides[0] = `${sides[0]} ${kindOnly(thing)}`;
  // «전기면도기 브라운이랑 필립스 중에» 의 필립스는 필립스 전기면도기다 — 필립스 이어폰을 견줬다.
  const front = sides[0].split(' ').filter(w => makerOf(w) < 0).join(' ');
  if (makerOf(sides[1]) >= 0 && !C.kindsOf(sides[1]).length && !C.namesModel(sides[1]) && front && !C.namesModel(sides[0]) && kindOnly(front)) sides[1] = `${sides[1]} ${kindOnly(front)}`;
  if (sides.some(x => x.split(' ').every(w => makerOf(w) >= 0))) return [];
  const known = w => C.namesModel(w) || !!C.wanted(w, []) || C.kindsOf(w).length > 0 || C.goodsName(w, true);
  return sides.every(known) && sides[0].replace(/\s/g, '') !== sides[1].replace(/\s/g, '') ? sides : [];
}
/** «다이슨 말고 무선청소기» 를 «삼성 무선청소기» 로 찾았다 — 빼 달라고 한 회사 대신 모델이 마음대로 고른 회사를 검색어에서 뗀다. 손님이 말한 적 있는 회사는 둔다. */
const REFUSES_ONE = /말고|말구|빼고|빼\s*줘|빼\s*주|제외|아닌\s*(?:거|걸|것|제품|브랜드)|싫/;
function ownMakers(q, queries, said) {
  if (!REFUSES_ONE.test(q)) return queries;
  const told = String(said || '').toLowerCase().replace(/\s+/g, ''), known = w => CALLED[makerOf(w)].some(n => told.includes(n));
  return [...new Set(queries.map(x => {
    const words = String(x).split(/\s+/), rest = words.filter(w => makerOf(w) < 0 || known(w));
    return rest.length < words.length && rest.some(w => /[가-힣A-Za-z]/.test(w)) ? rest.join(' ') : x;
  }))];
}
/** 상품 이름 앞쪽에 적힌 회사 («소니 가벼운 노이즈 캔슬링 …» → 소니). 없으면 ''. */
const makerIn = title => clean(honest(title), 80).split(/[\s,()[\]/]+/).slice(0, 4).find(w => makerOf(w) >= 0) || '';
/*
 * 검색 계획을 못 세웠을 때(GPT 가 늦거나 멈췄을 때) 이어 묻는 말 — «소음 적어?» 를 그대로 찾아 포장용 테이프를 권했다 (GPT 없이 돌린 시험 2026-12-29).
 * 새 상품을 말했으면 null(말 그대로 찾는다), 화면의 상품을 두고 한 말이면 [](찾지 않는다), 조건만 붙였으면 보던 종류에 그 조건을 붙인 검색어.
 */
const FOLLOW_FEATURE = /(?:달린|달려\s*있는|있는|되는|나오는|포함(?:된|한)|들어간|붙은|가능한|내장된|넣는|없는|적은|많은|좋은|큰|작은|가벼운|조용한|[가-힣]는)\s*(?:걸로|거로|것으로|거는|거만|것만|건|걸|거)(?=\s|$|[?？!.])/;
const FOLLOW_TURN = /(?:[가-힣]으로|[가-힣A-Za-z]로|걸로|거로|거만|것만|만|(?:이|되|있)면\s*(?:돼|되|좋))(?:\s*(?:는|은|도|요|만))?(?:\s*(?:보여|추천|찾아|골라|해|줘|부탁|있|없)\S*)*\s*[?？!.~]*$/;
const FOLLOW_ABOUT = /(?:에도?|이?랑|하고|에서)\s*(?:써도|써|쓸\s*수|쓰기|맞(?:아|나|을|는)|연결|호환|돼|되나|되는)|(?:같이|따로|꼭)\s*(?:사야|필요)|포함|[가-힣](?:아|어|여|돼|해|워|나|까|야|지|니|냐|죠|요)\s*[?？]+\s*$|(?:걸려|들어가|들려|나와|나가|느려|빨라|껴|줘)\s*[?？]+\s*$|(?:^|\s)(?:돼|되[나니냐]|될까|가능(?:해|한가)?)요?\s*[?？]+\s*$/;
/** «에어컨은 얼마야?» · «제습기 있어?» — 다른 물건의 이름을 대고 값이나 추천을 묻는 말. «노트북 충전에 얼마나 걸려?» · «티비로 쓸 수 있어?» 는 아니다. */
const FOLLOW_SHOPS = /얼마(?!나\s*(?:걸|오래|자주|크|커|큰|무거|가벼|버티|쓰|써|가\s*[?？]))|가격|추천|골라|찾아|보여|뭐가\s*(?:좋|나|괜찮)|어떤\s*(?:게|거|걸|것)|제일|가장|싼|저렴|비교|(?<!수\s*)(?<!에\s*)있(?:어|나|니|냐|을까|음)/;
/** 다른 물건에 처음부터 들어 있기도 한 것 — 모니터를 보며 «스피커 있어?» 라고 하면 그 모니터 이야기다. */
const BUILT_IN = /^(?:스피커|마이크|카메라|웹캠|배터리|충전기|케이블|리모컨|조명|시계|타이머|키보드|마우스|거치대|손잡이|뚜껑|저울|온도계|프린터)$/;
/** 보고 있는 상품을 무엇과 함께 쓰는지 묻는 말 — «닌텐도 스위치랑 연결돼?» 의 닌텐도는 찾는 회사가 아니다. */
const FOLLOW_WITH = /(?:에도?|이?랑|하고|에서)\s*(?:써도|쓸\s*수|맞(?:아|나|을까)|연결\s*(?:돼|되|가능)|호환\s*(?:돼|되[나니냐요]|가능)|돼|되나)|(?:같이|따로|꼭)\s*(?:사야|필요)|포함이?야|(?:이?랑|하고)\s*같이\s*쓰|같이\s*(?:와|오나|줘|주나|들어)|(?:기능|모드|역할)[도이은]?\s*(?:있(?:어|나|니|음)|돼|되나|가능해?)\S*\s*[?？]*\s*$/;
const FOLLOW_PART = /^(?:잉크|필터|리필|케이스|커버|스트랩|충전기|배터리|거치대|필름|토너|카트리지|칫솔모|면도날|브러[시쉬]|걸레|파우치)$/;
/** 조건을 붙인 말에서 검색어에 쓸 것만 («카메라 달린» → 카메라 · «소음 적은» → 저소음 · «90cm로» → 90cm). */
const conditionOf = w => String(w || '').replace(/\s*(?:걸로|거로|것으로|거는|거만|것만|거|건|걸)$/, '').replace(/소음\s*(?:이\s*)?(?:적은|없는|작은)/, '저소음').replace(/(?<=\S)(?:이|가|도)?\s*(?:달린|달려\s*있는|있는|되는|되면|나오는|포함된|들어간|붙은|가능한|내장된|넣는|펴지는|접히는)$/, '').replace(/(?<=\d(?:cm|mm|kg|gb|tb|ml|l|g|인치|인용|평))로$/i, '').replace(/(?<=[가-힣]{2})(?:으로|로)$/, '').trim();
/**
 * 계획 없이, 붙여 쓴 이름을 찾은 상품들에 적힌 낱말로 띄운다 («필립스에어프라이어5L» → «필립스 에어프라이어 5L»). 띄울 것이 없으면 ''.
 * 붙여 쓴 채로는 이름을 못 읽어, 다른 회사의 5L 를 «찾으시는 상품» 이라고 했다 (말투 시험 2026-12-29).
 */
function spelledOut(own, items) {
  const name = String(own || '').replace(/(?:추천|얼마|최저가|가격|찾아|보여|어때)[가-힣]*$/, '');
  if (/\s/.test(name) || name.length < 4 || C.kindsOf(name).some(k => k.replace(/\s/g, '') === name)) return '';
  // «맥북에어M4512GB» 는 M4 512GB, «워치844mm» 는 워치8 44mm 다.
  const cut = name.replace(/(\d)((?:128|256|512)gb|[1248]tb)/gi, '$1 $2').replace(/(\d)(4\d\s*mm)/gi, '$1 $2').replace(/(아이폰|갤럭시|아이패드|에어팟|맥북|그램|버즈|워치)(?=[A-Z]?\d)/gi, '$1 '), low = cut.toLowerCase();
  const makers = CALLED.flat().filter(w => w.length > 1 && low.includes(w));
  const words = new Set((cut.match(/\d+(?:\.\d+)?(?:gb|tb|kg|g|ml|l|mm|cm|mah|hz|루멘|pa|mg|iu|w|m|채널|도어|피스|인치|개입?|팩|캔|병|롤|매|입|정|단계|평형?|인용|세대)|블랙|화이트|실버|그레이|네이비|블루|레드|핑크|그린|골드|퍼플|베이지|아이보리|브라운/gi) || []).concat(C.kindsOf(name), makers));
  for (const it of items || []) for (const w of C.plainNumber(it && it.title).split(/[\s,()[\]/+·|]+/)) for (const x of [w, ...(w.match(/[가-힣]+|[A-Za-z]+|\d+/g) || [])]) if (x.length > 1 && low.includes(x.toLowerCase())) words.add(x);
  const out = C.respell(cut, [...words]).replace(/([가-힣A-Za-z]{2})(\d+(?:단계|인용|개입?|팩|캔|병|롤|매|정|kg|ml|l))$/i, '$1 $2').replace(/\s+/g, ' ').trim();
  if (out.includes(' ')) return out;
  // «로보락Q레보» — 회사 이름만이라도 뗀다.
  const lead = makers.filter(w => low.startsWith(w) && name.length > w.length + 1).sort((a, b) => b.length - a.length)[0];
  return lead ? `${cut.slice(0, lead.length)} ${cut.slice(lead.length)}` : '';
}
/** 무엇을 찾는지가 아니라 어떻게 파는지를 말하는 낱말 («배송 빠른» · «리뷰 많은» · «두 개»). */
const SERVICE_WORD = /^(?:(?:무료|로켓|새벽|당일|빠른)?배송|로켓|도착|빠른|빨리|리뷰|후기|평점|별점|평가|평|높은|많[은이]|좋은|두|세|네|다섯|\d+|개[는은도]?|한|정품|선물(?:용(?:으로)?)?|할인|쿠폰|적립|카드|무이자|할부)$/;
/** 개수 · 크기 · 색만 말했나 («30팩» · «3kg» · «화이트»). */
const onlyPack = (own, about) => !!own && own.split(' ').every((w, i) => (i > 0 && /^(?:이상|이하|이내|미만|초과|정도)$/.test(w)) || C.countsIn(w).length > 0 || C.sizesIn(w).length > 0 || C.coloursOf(w).size > 0 || require('./_ai-traits').specKinds(w, about).length > 0);
function followUp(question, kind, last, titles) {
  const title = (titles || [])[0] || '', q = String(question || ''), own = C.coreQuery(q), before = String(last || ''), base = before && before.length <= 18 && !C.namesModel(before) ? before : kind;
  if (/(?:이|그|저)(?:거|것)\s*보다/.test(q)) return kind || base ? [kind || base] : null;
  if (/다른\s*(?:색|컬러|사이즈|크기|용량|디자인)/.test(q)) return before || base ? [before || base] : null;
  // «39,000원까지 떨어질까?» · «쿠팡에서 39,000원에 봤어» — 보고 있는 상품의 값 이야기다.
  if (!own && C.tellsPrice(q)) return [];
  // «더 조용한 거 있어?» — 보던 종류에 그 말을 붙여 찾는다. «조용한» 만 찾고 있었다.
  if (C.asksBetter(q) && (kind || base)) return [`${own.split(' ').filter(w => w && !/^(?:좋은|나은|괜찮은|비싼|만한|이보다|조금|상위|상급|단계|높은|사양|스펙|등급|있는|인기)$/.test(w) && !require('./_ai-traits').HOLLOW.test(w)).join(' ')} ${kind || base}`.trim()];
  // «또 있어?» · «하나 더 추천해줘» — 무엇을 찾는지는 앞에서 말했다. «또» 를 찾고 있었다.
  if (C.skipsShown(q) && (kind || base) && own.split(' ').every(w => /^(?:|또|더|하나|몇|몇개|\d개|볼|볼만한|만한|뭐|있|없|그럼|혹시|아니|음|근데)$/.test(w))) return [base || kind];
  if (!own || C.wantsMore(q) || C.wantsOther(q) || C.namesModel(own)) return null;
  // «그럼 40개는 얼마야?» — 개수나 크기만 말했으면 보던 상품의 그 묶음을 찾는 말이다. 보던 상품의 값을 그대로 답했다 (말투 시험 2026-12-29).
  if (onlyPack(own, [before, kind].concat(titles || []).join(' '))) {
    // «45W 충전기» 를 보다가 «65W는?» 하면 65W 충전기다.
    const swapped = C.withOption(q, before || base);
    if (swapped) return [swapped];
    const counted = C.countsIn(own).length > 0;
    // «2개 필요해» · «3개 사면 할인돼?» 는 몇 개를 살지 하는 말이다 — 화면의 상품 이야기다.
    if (counted && /사면|할인|사야|필요/.test(q)) return [];
    // «물티슈 100매» 를 보다가 «10팩은?» 하면 100매짜리 10팩이다 — 70매짜리를 답했다.
    const sheets = w => /매(?:입)?$/.test(w), told = (before || base).split(' ').filter(w => !counted || !C.countsIn(w).length || sheets(w) !== own.split(' ').some(sheets)).join(' ').trim();
    return told ? [`${told} ${own}`.slice(0, 60)] : null;
  }
  const has = w => C.kindsOf(w).length > 0 || C.goodsName(w, true), by = (C.wanted(own, []) || {}).by || '';
  // «가열식 가습기» 를 보다가 «초음파는?» 하면 가열식은 뺀다 — «가열식 가습기 초음파» 를 찾아 가열식을 다시 권했다 (말투 시험 2026-12-30).
  const { rivals, swapOut, sortWord } = require('./_ai-traits'), sort = sortWord(own);
  const join = w => (base && w ? [`${swapOut(base, w)} ${w}`.replace(/\s+/g, ' ').trim().slice(0, 60)] : null);
  // «반자동» 을 보다가 «전자동은 얼마야?» — 다른 종류를 찾는 말이다. «전자동이야?» 는 보고 있는 상품 이야기다.
  if (sort && !C.kindsOf(sort).length && rivals(sort, `${before} ${title}`) && !/(?:이?야|이?에요|예요|인가요?|이?지|이?죠|맞\S*|돼|되\S*|가능\S*)\s*[?？]*\s*$/.test(q.replace(/얼마\s*(?:야|예요|에요|인가요?|죠|지)/, '얼마'))) return join(sort);
  const kinds = C.kindsOf(own), about = C.kindsOf(kind).concat(C.kindsOf(before), (titles || []).flatMap(t => C.kindsOf(t)));
  // «필터 있어?» · «가습기 필터는 얼마야?» — 보던 상품에 갈아 끼우는 것을 찾는 말이다.
  const at = own.lastIndexOf(' '), part = own.slice(at + 1), whose = own.slice(0, Math.max(0, at));
  if (FOLLOW_PART.test(part) && (!whose || C.kindsOf(whose).some(k => about.includes(k))) && !/사야|필요|포함/.test(q)) return C.namesModel(before) && title ? [`${hostName(title)} ${part}`] : join(part);
  if (FOLLOW_WITH.test(q)) return [];
  // 가습기를 보다가 «에어컨은 얼마야?» 라고 하면 에어컨을 찾는다. 가습기의 값을 말했다 (GPT 없이 돌린 시험 2026-12-29).
  if (kinds.length && !kinds.some(k => about.includes(k)) && FOLLOW_SHOPS.test(q) && (!BUILT_IN.test(own) || /추천|골라|찾아|보여/.test(q))) return null;
  // «브라운 걸로 하나 골라줘» — 보여 준 것 가운데 그 회사 것이 있으면 그 이야기다.
  if (makerOf(own) >= 0) return (titles || []).some(t => makerOf(makerIn(t)) === makerOf(own)) ? [] : base ? [`${own} ${base.split(' ').filter(w => makerOf(w) < 0).join(' ')}`.trim()] : null;
  // «쿠첸은?» — 회사만 바꿨다.
  if (by && !has(own.replace(by, ' '))) return base ? [`${by} ${base.split(' ').filter(w => makerOf(w) < 0).join(' ')}`.trim()] : null;
  if (FOLLOW_FEATURE.test(q) && !/[가-힣](?:야|예요|이에요|인가요?|죠|지)\s*[?？]+\s*$/.test(q)) return join(conditionOf(own));
  // «유선 청소기» 를 보다가 «로봇청소기는 얼마야?» — 화면의 것과 다른 물건의 값을 물었다. 보던 상품의 값을 답했다 (말투 시험 2026-12-30).
  if (title && FOLLOW_SHOPS.test(q) && !BUILT_IN.test(own)) {
    const M = CK.matcher(own, titles, { heard: q }), known = has(own);
    if (titles.every(t => { const r = M.of(t); return r.has('thing') || (known && (r.rank > 1 || r.has('trait?'))); })) return null;
  }
  /*
   * «도루코 거는?» · «도루코 제품은 얼마야?» — 모르는 이름의 제품을 물었다. 그 말이 상품 이름의 첫머리에 있으면 회사다 (_ai-conditions.standsFirst) — 앞에 적어야 알아본다.
   * 뒤에 적었더니 필립스 면도기를 도루코라며 권했다 (회사를 바꿔 묻는 시험 2026-12-30).
   */
  const about1 = conditionOf(own), unknown = /^[가-힣A-Za-z][가-힣A-Za-z0-9&]+$/.test(about1) && !C.coloursOf(about1).size && !C.sizesIn(about1).length && !C.countsIn(about1).length && !C.describes(about1) && !has(about1) && !sort;
  const named = () => (base ? [`${about1} ${base.split(' ').filter(w => makerOf(w) < 0).join(' ')}`.trim().slice(0, 60)] : null);
  if (unknown && /^\s*(?:거|꺼|것|건|껀|제품|상품)(?:은|는|도|이|가)?(?=\s|[?？]|$)/.test(q.split(about1)[1] || '') && !(titles || []).some(t => String(t).toLowerCase().includes(about1.toLowerCase()))) return named();
  if (FOLLOW_ABOUT.test(q)) return [];
  if (has(own)) return null;
  if (FOLLOW_TURN.test(q) || /(?:은|는)\s*[?？]+\s*$/.test(q)) return unknown ? named() : join(about1);
  return /[?？]/.test(q) ? [] : null;
}
/** 부속을 찾을 때 부르는 본품의 이름 — 모델이 있으면 모델까지(«아이폰 17» · «캐논 G3910»), 없으면 회사와 종류(«쿠쿠 공기청정기»). */
function hostName(title) {
  const name = cutName(title), w = C.wanted(name, []) || {}, maker = makerIn(title), label = w.model && /[가-힣]/.test(w.label) ? C.bareName(w.label).replace(/자급제|공기계|언락|usb\S*|c타입|라이트닝/gi, ' ').replace(/\s+/g, ' ').trim() : '';
  if (label && label.length <= 20) return maker && !label.includes(maker) ? `${maker} ${label}` : label;
  // 모르는 회사면 이름의 첫말을 쓴다 («차이슨 무선 청소기» · «애플워치»).
  const kind = C.kindOf(title), head = name.split(/\s+/).slice(0, 3).find(w => !/^(?:\d+년형?|최신형?|신형|신제품|신상|정품|국산|국내|공식|프리미엄|고급형?|대용량|초강력|강력한?|가성비|특가|인기|추천|업그레이드|가정용|업소용|산업용|차량용|휴대용|무선|유선|미니|소형|대형)$/.test(w)) || '';
  if (!maker && kind && /^[가-힣A-Za-z]{2,}$/.test(head) && !kind.split(' ').includes(head)) return head.includes(kind.replace(/\s/g, '')) ? head : `${head} ${kind}`;
  return [maker, kind || String(w.rest || '').split(' ').filter(x => /^[가-힣]{2,}$/.test(x)).pop() || ''].filter(Boolean).join(' ');
}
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
/** «전기포트랑 토스터기 합쳐서 10만원» — 여러 가지를 한꺼번에 사려는 말. */
const TOGETHER = /합쳐|합해서|합치면|합계|합이|다\s*해서|전부\s*해서|총\s*(?:예산|합|액)|(?:같이|함께)\s*(?:사|살|구매)/;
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
  // Only server-returned search observations may seed the signed price reference.
  // A context/catalogue card, an alternative, or the model's numbers cannot.
  const observed = new Set();
  const observationKey = it => JSON.stringify([String(it.productId || ''), String(it.vendorItemId || ''), String(it.mall || ''), C.priceOf(it)]);
  const search = deps.search;
  deps.search = async (...args) => {
    const result = await search(...args);
    if (result && result.ok && Array.isArray(result.items)) for (const it of result.items) {
      if (it && it.productId && it.mall && C.priceOf(it) > 0) observed.add(observationKey(it));
    }
    return result;
  };
  const L = depsIn && depsIn.legacy ? depsIn.legacy : legacy();
  const startedAt = Date.now();
  const left = cap => Math.max(0, Math.min(cap, TOTAL_MS - (Date.now() - startedAt)));
  // 쿠팡 링크를 붙여 넣었으면 이번 질문은 그 상품 이야기다. 링크만 있으면 «이거 지금 사도 돼?» 로 읽는다.
  const link = K.read(input && input.question);
  // «10만원 넘는 건 빼줘» 는 «10만원 이하» 로 고쳐 읽는다 (_ai-conditions.tidyAsk).
  let question = link ? link.question || '이거 지금 사도 돼?' : C.tidyAsk(clean(input && input.question, 800));
  const history = (Array.isArray(input && input.history) ? input.history : []).slice(-MAX_HISTORY_TURNS);
  const today = deps.today();
  const trace = { planned: false, searched: false, products: 0, llm: 'skip', gate: [] };

  // 조건 — 앞 대화에서 이어받은 것에 이번 질문을 겹친 값. 상태가 없으면 이번 질문만 읽는다.
  const SI = require('./_shopintent');
  const conv = (input && input.memory) || null;
  const now = SI.parseConstraints(C.askedMoney(question));
  const constraints = (conv && conv.next && conv.next.constraints) || now;
  const before = {
    avoid: C.avoidList(constraints.avoid),
    conditions: (conv && conv.next && conv.next.excludedConditions) || []
  };
  const lastProduct = clean(input && input.lastProduct, 60);
  // 면도기를 이야기하던 중의 «브라운» 은 색이 아니라 회사다.
  if (!link) question = C.asBrand(question, [lastProduct, conv && conv.next.product].concat((Array.isArray(input && input.contextProducts) ? input.contextProducts : []).map(x => x && x.title)).join(' '));
  /*
   * 앞에서 말한 예산은 그때 찾던 상품의 예산이다 — «3만원 이하 노트북» 뒤에 «G304 마우스 최저가» 를 물으면
   * 39,900원짜리 G304 를 보여 줘야 한다. 다른 종류로 넘어갔거나, 이름을 적어 값만 묻거나, 모델 하나를 콕 집으면 걸지 않는다.
   */
  const CS = require('./_convstate');
  const budgetNow = !!(now.budgetMax || now.budgetMin);
  const named = !conv || budgetNow || conv.next.budgetScope === 'global' || C.asksCheaper(question) ? '' : C.coreQuery(C.asksLater(question) ? C.withoutLater(question) : question);
  const moved = !!named && (CS.productKindChanged(conv.next.budgetProduct || lastProduct, named)
    // «RTX 5060이랑 4060 중에 뭐가 나아?» 처럼 모델을 적어 견주는 말도 그 둘을 보여 줘야 한다 — 앞에서 말한 50만원에 걸려 3060 을 권했다 (실제 GPT 시험 2026-12-29).
    || ((!V.asksRecommend(question) || PAIRED.test(question)) && (PRICE_ASK.test(question) || C.namesModel(named))));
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
  // «더 큰 거 있어?» · «더 조용한 거 없어?» — 보던 것보다 나은 다른 것을 찾는 말이다. 잴 수 있으면 보던 크기를 넣어 읽는다.
  const than0 = link || !contextItems.length ? null : C.thanShown(question, contextItems.map(it => it.title)), nicer = !link && contextItems.length > 0 && (!!than0 || C.asksBetter(question));
  if (than0) question = than0.text;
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

  // «필터값 얼마나 들어?» — 보고 있는 상품에 갈아 끼우는 것의 값이다. 공기청정기의 값으로 답했다 (실제 GPT 시험 2026-12-29).
  const host = at >= 0 && !shown[at].missing ? shown[at] : contextItems[0];
  const part = link || option || !host ? '' : C.partCost(question);
  const partOf = part && !cutName(host.title).includes(part) ? hostName(host.title) : '';
  if (partOf) option = `${partOf} ${part}`;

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
      if (observed.has(observationKey(top)) && !top.alternative && !top.identityNote) {
        about = { ...about, price: C.priceOf(top), fromSearch: true };
      }
      // «추천 상품» 표시는 정말 권한 상품에만 — «이거 지금 사도 돼?» 의 답이 «기다리세요» 인데 추천이라고 붙이지 않는다.
      if (!o.asked) out.topRecommendation = { productId: about.productId, vendorItemId: about.vendorItemId, mall: about.mall, index: 0 };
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
  // «알뜰폰 요금제 추천해줘» — 쇼핑몰에서 파는 것이 아니면 억지로 권하지 않는다.
  const service = link ? null : ABOUT.notSold(C.coreQuery(question), question, selectors.length > 0);
  if (service) {
    trace.fast = 'not-sold';
    return { ...reply(service.text, [], []), followups: service.followups };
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
  /** «다음주에 더 싸질까?» · «블프까지 기다릴까?» — 앞날의 값을 물었으면 그 때의 이름. */
  const later = C.asksLater(asked);
  if (at >= 0 && !option && (doubt || V.onlyTiming(C.withoutTime(asked)))) {
    const missing = shown[at].missing;
    const it = missing ? (link ? null : await relocate(missing, deps, left(SEARCH_MS))) : shown[at];
    const line = it && lineOf(it, 'P1');
    if (line && line.timing) {
      trace.fast = 'timing';
      // 찾던 것과 다른 종류의 상품이면 이제부터 이야기하는 것은 이 상품이다 («더 싼 건 없어?»).
      const kind = lastProduct.split(/\s+/).pop();
      const moved = !kind || !String(it.title || '').includes(kind);
      const hist = doubt ? L.normItem(L.fromSearchResult(it)).hist : null;
      return reply(doubt ? discountText(line, hist, today, asked) : V.lead(line, { timing: true, when: V.asksWhen(asked), later }), [cardOf(it)], [line], { timing: true, lead: true, asked: true, remember: moved ? { product: cutName(it.title) } : {} });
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
  /** 앞에서 보던 상품의 종류 («무선 이어폰»). */
  const kindNow = C.kindOf((contextItems[0] || {}).title || lastProduct);
  /** «지금 그래픽카드 사도 돼?» — 종류를 두고 물었으면 그 종류. 화면에 그 종류의 상품이 있으면 그 상품을 두고 한 말이다. */
  const swept = link || at >= 0 || ASKS_CHEAPEST.test(question) ? '' : C.asksKindNow(question, contextItems.length > 0 || !!lastProduct) || C.asksKindLater(question, contextItems.length > 0 || !!lastProduct), sweep = swept && !contextItems.some(it => !C.missing(swept, it.title)) ? swept : '';
  const buyable = !link && (!!sweep || C.wantsBuyable(question));
  const noun = sweep || (buyable ? C.buyNoun(question) : '');
  /** «지금 사도 되는 비슷한 거 화이트로» 처럼 새 조건을 붙였나. «비슷한 이어폰» 의 이어폰은 새 조건이 아니다. */
  const narrowed = !!option || noun.split(' ').some(w => w && !/^(?:다른|유사한|대신|가격대)$/.test(w) && !kindNow.split(' ').includes(w));
  const browse = buyable && !noun && !C.asksSimilar(question) && !(contextItems.length && (source === 'search' || V.points(question)));
  const dropsJob = browse || noun ? loadDrops(deps, left(SEARCH_MS)) : null;

  const p = browse ? { search: false, queries: [], maxPrice: null, minPrice: null, planned: false }
    : await plan(question, history, contextItems.length > 0, deps, {
      screen: contextItems.slice(0, MAX_PRODUCTS).map(it => shortName(it.title)), memory: memoryLine, ms: left(PLAN_MS), last: lastProduct, thread: conv ? conv.next.product : ''
    });
  trace.planned = p.planned;
  // 모델이 고른 검색어의 «10키로» · «4인 식탁» 도 10kg · 4인용으로 읽는다 — 2인용 식탁을 권했다 (말투 시험 2026-12-30).
  if (p.planned && p.search) p.queries = ownMakers(question, p.queries.map(C.koUnits), [question, lastProduct].concat(history.filter(h => h.role === 'user').map(h => String(h.content || ''))).join(' '));
  const rivalsAsked = !browse && !link && p.planned && (!p.search || p.queries.length < 2) ? twoMakers(question) : [];
  if (rivalsAsked.length) { trace.forced = !p.search; p.search = true; p.queries = rivalsAsked; }
  // «중에» 만으로는 화면의 상품을 가리키는 말이 아니다. 둘 다 화면에 있으면 그 둘로 답한다.
  const named2 = twoNames(question, !p.planned), pointing = V.points(named2.length ? question.replace(/중에(?:서)?/g, ' ') : question);
  const onScreen = names => names.length > 0 && names.every(n => contextItems.some(it => !C.missing(n, it.title)));
  const pairAsked = !browse && !link && !rivalsAsked.length && !pointing && !onScreen(named2) && (!p.planned || (p.queries.length < 2 && (p.search || ASKS_NOW.test(question) || CHEAPER_SIDE.test(question) || DEAL_SIDE.test(question) || TOGETHER.test(question)))) ? named2 : [];
  if (pairAsked.length) { trace.pair = true; p.search = true; p.queries = pairAsked; }
  if (sweep && (!p.search || !p.planned)) { trace.forced = !p.search; p.search = true; p.queries = [sweep]; }
  // «1번이랑 2번 중에 뭐가 더 싸?» — 보여 준 것 가운데서 답한다. 더 싼 것을 새로 찾는 말이 아니다.
  const among = contextItems.length > 1 && !browse && !link && !rivalsAsked.length && !/말고|다른/.test(question) && !ASKS_WHEN.test(question)
    && (AMONG.test(V.namesOff(question)) || V.ordinals(question).length > 1) && (CHEAPER_SIDE.test(question) || ASKS_CHEAPEST.test(question));
  if (among) p.search = false;
  /** 계획 없이 앞의 말에서 이어 찾는 이름 («가습기 저소음»). */
  let followed = '';
  // 계획을 못 세웠으면 말만 보고 정한다 — 화면 상품을 가리키지 않는 질문은 새로 찾는 질문이다.
  if (!browse && !among && !p.planned && (contextItems.length || lastProduct) && source !== 'modal' && !link && !V.points(question) && !V.asksTiming(question)) {
    // «리뷰 좋은 걸로 보여줘» · «두 개 사면 얼마야?» — 무엇을 찾는지는 앞에서 말했다. 앞의 상품을 잊고 아무거나 답했다 (말투 시험 2026-12-29).
    const own = C.coreQuery(question), same = own && own.split(' ').every(w => SERVICE_WORD.test(w)) && (!contextItems.length || /걸로|거로|것으로|찾아|보여|골라|추천/.test(question)) ? lastProduct || kindNow : '';
    const next = pairAsked.length || option ? null : same ? [same] : followUp(question, kindNow, lastProduct, contextItems.map(it => it.title));
    if (next && next.length === 1) followed = next[0];
    // 보여 준 것이 없으면(«찾지 못했어요») 화면의 상품을 두고 한 말일 수 없다.
    if (contextItems.length || (next && next.length)) p.search = !next || next.length > 0;
    if (next && next.length) p.queries = next;
    // «그럼 30팩은 얼마야?» — 보던 상품의 30팩이 맞는지도 맞춰 본다. 다른 상품의 30팩을 «찾으시는 상품» 이라고 했다 (말투 시험 2026-12-29).
    if (next && next.length === 1 && lastProduct && onlyPack(C.coreQuery(question), [lastProduct, kindNow].join(' '))) option = next[0];
  }
  /*
   * «보조배터리 추천» 뒤의 «20000mAh는?» 은 방금 권한 회사의 20000mAh 가 아니라 20000mAh 짜리 보조배터리다 — 샤오미 것만 찾고 «찾지 못했어요» 라고 했다 (말투 시험 2026-12-30).
   * 색과 저장 용량은 보던 그 상품에서 바꾸는 것이라 그대로 둔다.
   */
  if (option && !partOf && !(p.planned && p.search) && lastProduct && contextItems[0] && !C.namesModel(lastProduct) && !C.coloursOf(C.coreQuery(question)).size && !/\d\s*(?:gb|tb|기가|테라)/i.test(question)) option = C.withOption(question, lastProduct) || option;
  if (option && !(p.planned && p.search)) { p.search = true; p.queries = [option]; }
  /*
   * «비스포크 냉장고 지금 사는 게 나아 설날에 사는 게 나아?» — 이름 있는 상품을 지금 살지 물었는데, 계획이 일반 질문으로 보고 찾지 않았다 (실제 GPT 시험 17번).
   * 그 상품의 가격 기록은 우리에게 있다. «에어컨 여름에 사야 해?» 처럼 종류와 때만 묻는 말은 그대로 둔다.
   */
  if (!browse && !link && p.planned && !p.search && at < 0 && (later || ASKS_NOW.test(question))) {
    // «그럼 소니로 할게. 지금 사면 돼?» 의 소니는 회사일 뿐 상품이 아니다 — 화면에 있는 그 상품으로 답한다.
    const name = plainQuery(question, '', ''), want = C.wanted(name, []);
    if (want && (want.model || want.solo || CS.categoryNounsOf(name).length) && !contextItems.some(it => !C.missing(name, it.title))) {
      p.search = true;
      p.queries = [name];
      trace.forced = true;
    }
  }
  // «더 싼 거 없어?» · «다른 거 보여줘» 는 화면 상품으로 답할 수 없다. «제일 싼 건 뭐야?» 도 보여 준 둘 가운데서 고르지 않는다 — 더 싼 것이 있었다 (실제 GPT 시험 2026-12-29).
  const cheapestOfAll = !link && p.planned && ASKS_CHEAPEST.test(question) && !ASKS_WHEN.test(question) && nameAt < 0 && calledAt < 0 && !V.points(question) && !AMONG.test(V.namesOff(question));
  if (!browse && !among && !p.search && contextItems.length && (C.wantsMore(question) || nicer || (cheapestOfAll && lastProduct))) {
    p.search = true;
    p.queries = [lastProduct || C.kindOf(contextItems[0].title) || cutName(contextItems[0].title)];
  }

  // «샤오미 보조배터리» 를 찾다가 «20000mAh로 보여줘» — 화면에 있던 다른 용량의 상품 이름보다 찾던 이름이 먼저다.
  if (option && p.search && p.planned && C.wanted(lastProduct, contextItems.map(it => it.title))) option = C.carry(question, lastProduct, p.queries) || option;
  // «폼롤러 추천» 뒤의 «90cm로» 는 방금 권한 그 상품이 아니라 90cm 짜리 폼롤러를 찾는 말이다 — «이름에 「돌기」가 적혀 있지 않다» 고 했다 (실제 GPT 시험 2026-12-29).
  else if (option && !partOf && p.search && p.planned && !p.queries.includes(option) && p.queries.length === 1 && lastProduct && contextItems[0] && !C.namesModel(lastProduct)
    && !p.queries[0].includes(cutName(contextItems[0].title).split(/\s+/)[0])) option = C.withOption(question, lastProduct) || option;
  /*
   * «MX 마스터 3S 얼마야?» 다음의 «그럼 애니웨어 3S는?» 은 값을 묻는 말이고, «지금 사도 돼?» 다음이면 살 때를 묻는 말이다.
   * 그것을 잇지 않아서 «추천해요» 로 답했다 (실제 GPT 시험 4번).
   */
  const asksSelf = q => PRICE_ASK.test(q) || V.asksTiming(q) || V.asksRecommend(q) || V.asksStock(q);
  const echo = p.search && SHORT_ASK.test(question) && !asksSelf(question) && otherName(question, p.queries)
    ? history.slice().reverse().filter(h => h.role === 'user').map(h => String(h.content || '')).find(t => !/^\[검증되지 않은/.test(t) && (!SHORT_ASK.test(t) || asksSelf(t))) || '' : '';
  const echoed = !!echo && !V.asksRecommend(echo);
  const timingAsked = !C.asksDearer(question) && (V.asksTiming(question) || !!later || (echoed && V.asksTiming(echo)));
  const priceAsked = !!partOf || (PRICE_ASK.test(question) && !(OTHER_COST.test(question) && contextItems.length && !/포함/.test(question))) || (echoed && !V.asksTiming(echo) && PRICE_ASK.test(echo));
  // 새 상품을 물었으면 <조건> 에 앞 상품의 이름을 남기지 않는다 — «찾으신 MX 마스터 3S 와는 다른 모델이에요» 라고 했다. 더 싼 것·비슷한 것을 찾을 때는 앞 상품이 기준이다.
  const nowLine = !memoryLine || !p.search || !p.planned || C.wantsMore(question) || C.wantsOther(question) ? memoryLine
    : clean(CS.summaryLine({ ...conv.next, product: p.queries.length === 1 ? p.queries[0] : '' }, !moved), 300);

  // 무엇을 찾는 말인지 — «배터리 오래가는 이어폰» · «아이폰 17 배터리 얼마나 가?» 는 배터리를 찾는 말이 아니다.
  const timeless = later ? C.withoutLater(question) : question, said = !p.search ? timeless : p.planned ? C.readBy(timeless, p.queries) : plainly(timeless);
  const target = option || said;
  // 말이 길면 검색어에 있는 낱말만 상품 이름이다 («부모님 선물로 그램 17 사드리려는데»).
  // «24캔은?» 처럼 이어서 묻는 말이면 앞 상품의 이름을 잇는다.
  // «남성 패딩» 뒤의 «여성용은?» — 종류만 말했으면 계획이 앞 대화까지 이어 적은 이름으로 맞춰 본다. 「여성용」만으로는 남성용을 거르지 못했다 (말투 시험 2026-12-30).
  const TR = require('./_ai-traits'), sort = lastProduct ? TR.sortWord(C.coreQuery(question)) : '';
  // «여성용은?» 에 계획이 «남성 패딩» 을 그대로 적어 냈으면 말한 종류로 바꿔 찾는다.
  if (sort && p.search && p.planned && !option && !link && p.queries.length === 1 && TR.rivals(sort, p.queries[0])) p.queries = [`${TR.swapOut(p.queries[0], sort)} ${sort}`.replace(/\s+/g, ' ').trim()];
  const sorted = !!sort && p.search && p.planned && !option && !link && p.queries.length === 1 && /\S\s+\S/.test(p.queries[0]) && TR.rivals(sort, `${lastProduct} ${(contextItems[0] || {}).title || ''}`) && !TR.rivals(sort, p.queries[0]);
  // «브라운은 없어?» 의 브라운은 회사라 BRAUN 으로 적어 두었다 — 검색어의 브라운도 같은 회사로 읽는다. 필립스 면도기를 브라운이라며 권했다 (답 전체 시험 2026-12-30).
  const branded = p.queries.map(q => C.asBrand(q, q));
  let aimed = sorted ? p.queries[0] : p.search && p.planned && !option && !link ? C.carry(said, lastProduct, branded) || C.aim(said, branded) || '' : p.search && !p.planned && !option && !link ? followed || C.spot(question) : '';

  /** 한 번 더 찾는 데 쓸 수 있는 시간. */
  const room = () => Math.max(0, Math.min(SEARCH_MS, left(TOTAL_MS) - ANSWER_ROOM_MS));
  // 쇼핑몰에 보내는 말로 견준다 — «27인치 이상 모니터» 는 «27인치 모니터» 로 이미 찾았다.
  const sent = x => flat(C.shopWords(x)).toLowerCase();
  const sameSet = (a, b) => { const set = x => sent(x).split(' ').sort().join(' '); return set(a) === set(b); };
  const sameWords = (a, b) => sent(a).replace(/\s/g, '') === sent(b).replace(/\s/g, '');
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
    if (!p.planned && !aimed && !option && !link) {
      aimed = spelledOut(C.coreQuery(said), [].concat(...lists));
      if (aimed) askedFor = askedFor.map(q => (sameWords(q, aimed) ? aimed : q));
    }
    // 낱말이 많아 엉뚱한 것만 나왔으면 물건 이름으로 다시 찾는다.
    const shorter = lists.map((l, i) => (option || trace.retried || room() < 2000 ? null : fewer(askedFor[i], l.map(it => String((it && it.title) || '')))));
    if (shorter.some(Boolean)) {
      trace.fewer = true;
      const again = await searchAll([...new Set(shorter.filter(Boolean).flatMap(x => x.queries))].filter(q => !askedFor.includes(q)).slice(0, MAX_QUERIES), deps, room());
      if (again.ok) lists = lists.map((l, i) => (shorter[i] && shorter[i].queries.map(q => again.lists[again.queries.indexOf(q)]).find(x => x && x.some(it => shorter[i].is(it.title)))) || l);
    }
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
    const renamed = [];
    const wider = !lists.length || room() < 2000 ? [] : (many ? askedFor : [sought]).map((name, i) => {
      // «중고 맥북 에어 M2» 에 키보드 덮개만 나왔다 — 중고라는 말을 빼고 찾아 새 제품이라도 보여 준다.
      const bare = C.bareName(name).replace(/(?:^|\s)(?:중고|리퍼(?:비시)?|미개봉|새\s*제품|새거|정품)(?=\s|$)/g, ' ').trim(), titles = (many ? lists[i] : lists[0]).map(it => it && it.title);
      // «아이패드랑 비교하면?» 을 «애플 아이패드 11세대» 로 찾으면 케이스만 나온다 — 모델이 덧붙인 말을 떼고 손님이 쓴 말로 찾는다 (실제 GPT 시험 2026-12-29).
      const mine = many ? String(name).split(/\s+/).filter(w => flat(question).replace(/\s/g, '').toLowerCase().includes(w.toLowerCase())).join(' ') : '';
      const next = [bare, mine].find(x => x && !askedFor.some(q => sameWords(q, x)));
      if (!next) return '';
      const M = CK.matcher(name, titles, { used: CK.asksUsed(question) });
      if (!M.named || titles.some(t => M.of(t).rank < 2)) return '';
      if (next === mine && next !== bare) renamed[i] = mine;
      return next;
    });
    // 모델이 고쳐 쓴 검색어로 찾은 것 가운데 물어본 것이 다 적힌 상품이 하나도 없으면, 손님이 쓴 말로 한 번 더 찾는다 («퀸 겨울 이불» 에는 퀸이 적힌 것이 없었고 «겨울 이불 퀸사이즈» 에는 있었다).
    const ownWords = other ? sought : C.coreQuery(target);
    if (!sort && !wider.some(Boolean) && lists.length === 1 && lists[0].length > 0 && room() > 2000 && ownWords && ownWords.split(' ').length < 6 && !askedFor.some(q => sameWords(q, ownWords) || sameSet(q, ownWords)) && !trace.fewer) {
      const M = CK.matcher(sought, lists[0].map(it => it && it.title), { used: CK.asksUsed(question), searched: askedFor[0] });
      // 골라 달라는 말인데 고를 것이 둘도 안 되면 그때도 찾는다 («비타민D 영양제» 에 하나, «비타민d» 에 다른 하나).
      const fit = lists[0].filter(it => it && M.of(it.title).rank === 0).length;
      if (!fit || (fit < 3 && !M.model && !buyable && V.asksRecommend(question) && !C.wantsOther(question) && !C.wantsMore(question))) wider[0] = ownWords;
    }
    if (wider.some(Boolean)) {
      trace.wider = true;
      const more = await searchAll([...new Set(wider.filter(Boolean))], deps, room());
      if (more.ok) lists = lists.map((l, i) => { const k = more.queries.indexOf(wider[i]); return k < 0 ? l : l.concat(more.lists[k]); });
      if (more.ok) renamed.forEach((name, i) => { const k = p.queries.indexOf(askedFor[i]); askedFor[i] = name; if (k >= 0) p.queries[k] = name; });
    }
    /*
     * «샤오미 로봇청소기 먼지비움 되는거» 로는 샤오미 것이 하나도 안 나왔는데, «샤오미 로봇청소기» 로는 넷이 나왔다 (실제 GPT 시험 2026-12-29).
     * 그 회사 것이 아직 하나도 없으면 회사와 물건 이름만으로 한 번 더 찾는다. 그 기능이 안 적힌 상품이면 안 적혔다고 밝힌다.
     */
    if (!many && lists.length === 1 && !option && room() > 2000) {
      const titles = lists[0].map(it => it && it.title), M = CK.matcher(sought, titles, { used: CK.asksUsed(question), searched: askedFor[0] });
      const plainer = M.named && !M.model && !M.spare && M.want && M.want.by ? makerThing(sought, M.want.by) : '';
      if (plainer && !askedFor.concat(wider).some(q => q && sameSet(q, plainer)) && !titles.some(t => M.of(t).rank < 2)) {
        trace.plainer = true;
        const more = await searchAll([plainer], deps, room());
        if (more.ok) lists = [lists[0].concat(more.lists[0])];
      }
    }
  }
  // «필터도 파는 거야?» 에 «헤파필터 청소기» 를 필터로 답하지 않는다 — 본품 값에 가까운 같은 종류는 부속이 아니라 본품이다.
  if (partOf && C.priceOf(host)) lists = lists.map(l => l.filter(it => !(it && C.priceOf(it) > C.priceOf(host) * 0.6 && C.kindOf(it.title) === C.kindOf(host.title))));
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
  const useContext = contextItems.length > 0 && !nicer && !C.skipsShown(question) && (!p.search || !!link || calledAt >= 0 || withShown || pointing);
  const ex = C.exclusion(question, before, found.concat(useContext ? contextItems : []).map(it => it && it.title));
  // «더 싼 거 없어?» — 앞 답의 카드를 다 보았으니 그중 가장 싼 것보다 싸야 한다. 첫째보다만 싸면 되게 했더니 방금 보여 준 셋째를 다시 권했다 (2026-12-28).
  const first0 = contextItems.length ? C.priceOf(contextItems[0]) : 0;
  // 견주는 말의 «더 싸?» 는 예산이 아니다 — 비싼 쪽도 보여 주어야 견준다.
  const sideAsk = withShown || (p.search && !browse && !buyable && !link && p.queries.length > 1 && CHEAPER_SIDE.test(question) && eachNamed(question, p.queries, true));
  const than = sideAsk || among ? 0 : source === 'chat' ? Math.min(...contextItems.filter(it => !CK.isRental(it.title)).map(C.priceOf).filter(n => n * 5 >= first0 && n > 1).concat(first0)) : first0;
  const over = sideAsk || among || !contextItems.length ? 0 : Math.max(...contextItems.filter(it => !CK.isRental(it.title)).map(C.priceOf).filter(n => n > 1), 0);
  const budget = moved ? C.budgetOf(null, null, {}) : C.budgetOf(constraints, p, { question, known: !!(conv && conv.carried), than, over });
  const again = C.skipsShown(question) || nicer || (browse && /더|또/.test(question));
  const skipped = again ? new Set(selectors.map(sel => String(sel.productId))) : new Set();
  // 같은 이름으로 올라온 다른 판매 글도 «다른 것» 이 아니다 — «더 좋은 거 없어?» 에 방금 본 가습기를 다시 권했다 (이어 묻는 시험 2026-12-30).
  const sameNamed = new Set(again ? selectors.concat(contextItems).map(x => flat(x && x.title).toLowerCase()).filter(Boolean) : []);
  // Same manufacturer model code with extra marketing words is not a new model.
  // Only compare distinctive alphanumeric codes, not capacity/spec tokens.
  const modelCodes = title => (String(title || '').toUpperCase().match(/\b[A-Z][A-Z0-9]*-[A-Z0-9-]*\d[A-Z0-9-]*\b|\b[A-Z]{2,}\d{2,}[A-Z0-9-]*\b/g) || [])
    .filter(x => !/^(?:USB|HDMI|WIFI|DDR|PCIE|RTX|GTX|RX|BT|IP|ANC|LCD|OLED|SSD|RAM|CPU|GPU|HD)\d/i.test(x));
  const seenOffers = contextItems.concat(found.filter(it => selectors.some(sel => sameOffer(it, sel)
    && String(it.mall || '') === String(sel.mallId || sel.mall || ''))));
  const skippedCodes = new Set(again ? seenOffers.flatMap(it => modelCodes(it.title)) : []);
  // «더 보여줘» 를 거듭 눌러도 앞에서 권한 것이 돌아오지 않게 — 앞선 답에 적힌 이름은 뺀다.
  const told = again && browse ? history.filter(h => h.role === 'assistant').map(h => String(h.content || '')).join('\n') : '';
  // 18,000원짜리와 비슷한 것을 찾는데 129,000원짜리는 비슷한 것이 아니다. 예산을 말했으면 예산이 먼저다.
  const like = buyable && !budgetNow && C.asksSimilar(question) && contextItems[0] ? C.priceOf(contextItems[0]) : 0;
  const allowed = it => !(like && C.priceOf(it) > like * 2.5) && !(ex.any && ex.hits(it)) && !skipped.has(String(it.productId || '')) && !sameNamed.has(flat(it.title).toLowerCase()) && !modelCodes(it.title).some(code => skippedCodes.has(code)) && !(told && told.includes(shortName(it.title)))
    && !(constraints.avoidGaming && C.GAMING.test(it.title || '')) && !C.opposite(p.queries.join(' '), it.title);
  const inBudget = it => C.inBudget(it, budget);
  /** 말한 금액 안인가 — inBudget 은 «예산 31만원» 에 341,000원까지 넣는다. */
  const within = it => C.inBudget(it, budget.cap ? { ...budget, max: budget.cap } : budget);
  // «세탁기 중에 뭐가 제일 싸?» 는 둘을 견주는 말이 아니다.
  // 화면에 상품이 하나뿐이면 가리키지 않아도 그것을 가리킨 것으로 읽는다(focusOf) — «제일 싼 건 뭐야?» 는 그 하나를 가리킨 말이 아니다.
  // «이거 말고 제일 싼 거» · «1번보다 싼 것 중에 제일 싼 거» 는 그 상품이 아니라 다른 것을 묻는 말이다.
  const pointed = !C.skipsShown(question) && !/(?:(?:이|그|저)(?:거|것)|\d\s*번|번째)(?:\s*(?:거|것))?\s*보다/.test(question) && (nameAt >= 0 || calledAt >= 0 || (at >= 0 && V.points(question)));
  const cheapestAsked = p.search && !browse && !buyable && !link && !pointed && ASKS_CHEAPEST.test(question) && !ASKS_WHEN.test(question);
  const compared = withShown || !(cheapestAsked && p.queries.length < 2) && (COMPARE_ASK.test(question.replace(PRICE_COMPARE, ' ')) || (COMPARE_ASK.test(question) && (!p.search || sideNames(said, p.queries).length > 1)) || JOINED.test(question) || (p.search && p.queries.length > 1 && /랑|이랑|하고|와|과|vs/i.test(question))
    || (p.search && !browse && !buyable && !link && p.queries.length > 1 && (((EITHER.test(question) || (VERSUS.test(question) && BETTER.test(question))) && eachNamed(question, p.queries, true)) || (WHICH.test(question) && eachNamed(question, p.queries, false)))));
  const grouped = (ls, qs) => {
    const all = fitGroups({ question: said, heard: question, target, name: aimed, option, noun, buyable, compared, want, lists: ls, askedFor: qs, queries: p.queries, planned: p.planned && p.search, thread: conv ? conv.next.product : '' });
    // 말한 금액 안에 있으면 그것만 본다. 없을 때만 조금 넘는 것까지 보고, 넘는다고 먼저 말한다.
    all.forEach(g => {
      // Use the user's words, not a model guessed in the search plan.
      const request = compared ? g.text : (option || question);
      if (!link && !partOf && !C.wantsOther(question) && !/대신\s*(?:살|쓸|구매|사용|추천|할\s*만|비슷)/.test(question)) {
        g.identity = CK.modelMatch(request, g.M, {fallback: g.M.model && C.namesModel(C.coreQuery(C.positiveOf(request))), exclusiveText: input && input.question || question});
      }
      const own = siftGroup(g, allowed, within);
      const more = budget.cap && own.state !== 'found' ? siftGroup(g, allowed, inBudget) : own;
      g.above = more !== own && more.state === 'found';
      Object.assign(g, g.above ? more : own);
    });
    return all;
  };
  const groups = browse || !found.length ? [] : grouped(lists, askedFor);
  /*
   * «노이즈캔슬링 헤드폰 20만원대» — 찾은 아홉 개가 모두 예산 밖이라 없다고 했는데, 소니 것만 따로 찾으니 209,000원짜리가 있었다 (실제 GPT 시험 2026-12-29).
   * 종류만 말했고 예산 안에 하나도 없으면, 예산에 가장 가까운 상품을 만든 회사 둘의 것을 한 번 더 찾는다.
   */
  const dry = p.search && !browse && !buyable && !compared && !link && budget.any && groups.length === 1 && groups[0].state !== 'found' && !groups[0].M.named && !groups[0].M.spare ? groups[0].beyond || [] : [];
  if (dry.length && askedFor[0] && room() > 2000) {
    const gapOf = it => { const v = C.priceOf(it); return budget.min && v < budget.min ? budget.min - v : v - budget.max; };
    const makers = [...new Set(dry.filter(it => C.priceOf(it)).sort((a, b) => gapOf(a) - gapOf(b)).map(it => makerIn(it.title)).filter(Boolean))].slice(0, 2);
    // «더 싼거» 는 가까운 값의 회사 것이 아니라, 꾸미는 말을 뺀 종류로 찾는다 («1인용 EMF 전기장판» → «1인용 전기장판»).
    const simple = C.asksCheaper(question) ? askedFor[0].split(/\s+/).filter(w => C.kindsOf(w).length || C.sizesIn(w).length).join(' ') : '';
    const again = simple && C.kindsOf(simple).length && !askedFor.some(q => sameSet(q, simple)) ? [simple] : makers.map(m => `${m} ${askedFor[0]}`);
    const more = again.length ? await searchAll(again, deps, room()) : null;
    const g = more && more.ok ? grouped([[].concat(...lists, ...more.lists)], [askedFor[0]])[0] : null;
    if (again.length) trace.near = true;
    if (g && g.state === 'found') groups.splice(0, 1, g);
  }
  const hit = groups.some(g => g.state === 'found');
  const strictSingle = !compared && !browse && groups.length === 1 ? groups[0].identity : null;
  const identityEligible = it => !strictSingle || strictSingle.matches(it.title);
  const fits = browse ? lists.map(l => l.filter(it => allowed(it) && within(it))) : groups.map(g => ((hit && g.state !== 'found' && !g.near) ? [] : g.items).filter(it => !g.identity || g.identity.matches(it.title)));
  // 화면에 있던 상품도 물어본 것과 맞춰 본다 — «블루는?» 에 색을 모르는 화면 상품을 블루처럼 답하지 않는다.
  let only = null;
  const matcherOf = it => { const g = groups.find(x => x.items.includes(it)); return g ? g.M : only && context.includes(it) ? only.M : null; };
  // 앞에서 정한 예산은 새 후보에만 건다 — 지금 보고 있는 상품을 두고 묻는데 «예산 밖» 이라며 답을 피하지 않는다.
  let context = useContext && !browse ? contextItems.filter(it => identityEligible(it) && (budgetNow ? inBudget(it) : true)) : [];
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
  const thing = !cheapest ? '' : C.sameName(C.coreQuery(aimed || target)).split(/\s+/).filter(w => !C.sizesIn(w).length && !C.countsIn(w).length && !C.coloursOf(w).size && !C.describes(w)).map(w => { const n = CK.bodyNoun(w); return n && w.length > n.length && w.endsWith(n) ? `${w.slice(0, -n.length)} ${n}` : w; }).join(' ');
  const solid = it => !!thing && !C.missing(thing, C.sameName(it.title));
  const usually = cheapest ? CK.median([].concat(...fits).filter(solid).map(C.priceOf).filter(Boolean)) : 0;
  const plausible = it => solid(it) || C.priceOf(it) * 2 >= usually;
  // 말한 낱말이 이름에 적힌 것이 먼저다 — «V15 Detect 최저가» 에 더 싼 V15 를 답하지 않는다. 용량 · 개수 · 색은 위에서 이미 맞춰 보았다.
  // «튼튼한 우산 제일 싼 거» 에 «튼튼한» 이 적힌 19,000원짜리만 보고 7,900원짜리를 빠뜨렸다 (말투 시험 2026-12-30).
  const untold = it => C.untold(question, it.title).filter(w => !C.sizesIn(w).length && !C.countsIn(w).length && !C.coloursOf(w).size && !C.feels(w)).length;
  if (cheapest) {
    const seen = new Set(), far = it => (matcherOf(it) ? matcherOf(it).of(it.title).rank : 0) * 100 + untold(it) * 2 + (plausible(it) ? 0 : 1);
    picked = [].concat(...fits).filter(it => C.priceOf(it) && !seen.has(keyOf(it)) && seen.add(keyOf(it))).sort((a, b) => far(a) - far(b) || C.priceOf(a) - C.priceOf(b)).slice(0, MAX_PRODUCTS);
  }
  // 골라 달라는 말이면 십 년 넘은 컴퓨터는 뺀다. 그 모델을 물었거나 중고를 찾으면 그대로 둔다.
  if ((sweep || V.asksRecommend(question)) && !cheapest && !compared && !CK.asksUsed(question) && !groups.some(g => g.M.model)) {
    const fresh = picked.filter(it => !C.oldPc(it.title));
    if (fresh.length > 1) picked = fresh;
  }
  try { if (picked.length) await deps.attachHistory(picked); } catch (_) { /* 기록 없이 */ }
  const statOf = it => L.normItem(L.fromSearchResult(it)).hist;
  if (buyable) {
    // 종류를 두고 물었으면 다른 것의 5분의 1도 안 되는 것은 뺀다 — 25,000원짜리 사무용 그래픽카드를 들어 «지금 사도 괜찮은 그래픽카드가 있어요» 라고 했다.
    if (sweep) {
      const mid = CK.median(picked.map(C.priceOf).filter(Boolean)), usual = picked.filter(it => C.priceOf(it) * 5 >= mid);
      if (usual.length > 2) picked = usual;
      const calls = picked.map(it => (V.callFor(statOf(it), C.priceOf(it), today, deps.dealOf) || {}).call).filter(x => x && x !== 'unknown');
      trace.judged = calls.length; trace.waits = calls.filter(x => x === 'wait').length;
    }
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
    // «요즘 제일 많이 떨어진 거 뭐야» — 내린 폭이 큰 것부터 (실제 GPT 시험 2026-12-29 에 «비교할 수 없어요» 라고 했다).
    if (browse && good && C.asksMostDown(question)) {
      const down = good.filter(it => fellOf(statOf(it), C.priceOf(it), today));
      if (down.length) { good = down.sort((a, b) => fellOf(statOf(b), C.priceOf(b), today).pct - fellOf(statOf(a), C.priceOf(a), today).pct); trace.fell = down.length; }
    }
    // 무엇이 올지 모르는 «랜덤 발송» 은 다른 것이 있으면 뒤로 보낸다.
    if (sweep && good) good = good.filter(it => !BLIND_BOX.test(it.title)).concat(good.filter(it => BLIND_BOX.test(it.title)));
    if (good) { picked = good; context = []; }
  }
  /*
   * 종류와 예산만 말하고 추천해 달라면, 똑같이 맞는 것 가운데 지금 사도 되는 것이 먼저다.
   * 모델에게 부탁만 해 두었더니, 두 달째 값이 그대로인 것을 두고 기록이 3일뿐인 것을 첫째로 권했다 (실제 GPT 시험 1번).
   */
  // «왜 그걸 추천했어?» 는 까닭을 묻는 말이다 — 같은 상품을 한 번 더 추천하지 않는다.
  const why = !p.search && !compared && contextItems.length > 0 && V.asksWhy(question);
  const sizing = !why && V.asksSize(question) && at < 0;
  const recommend = !why && V.asksRecommend(question);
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
    .filter(it => identityEligible(it) && !seen.has(keyOf(it)) && seen.add(keyOf(it))).slice(0, MAX_PRODUCTS);

  /*
   * 예산 안이 비었으면 예산에서 가장 가까운 상품 하나를 말로만 알려 준다 — 카드로는 안 나간다.
   * 예전에는 가장 싼 것을 골라, «30만원대 로봇청소기» 에 289,820원을 두고 28,900원을 말했다 (실측 2026-12-26).
   */
  const away = it => { const v = C.priceOf(it); return budget.min && v < budget.min ? budget.min - v : budget.max && v > budget.max ? v - budget.max : 0; };
  const closest = list => list.filter(it => C.priceOf(it)).sort((x, y) => away(x) - away(y) || C.priceOf(x) - C.priceOf(y))[0] || null;
  const all = key => [].concat(...groups.map(g => g[key] || []));
  let outside = null;
  if (!pool.length && budget.any) {
    const near = closest(all('beyond')) || closest(all('far')) || closest(found.concat(useContext ? contextItems : []).filter(it => identityEligible(it) && allowed(it) && !within(it)));
    if (near) outside = { name: shortName(near.title), price: C.priceOf(near), priceText: won(C.priceOf(near)) };
  }
  trace.outsideBudget = !!outside;
  // «더 싼 거 없어?» 는 예산을 말한 것이 아니다 — 지금 본 것보다 싼 것이 없다고 답한다.
  const cheaper = !budgetNow && !sideAsk && C.asksCheaper(question);
  // 지금 보고 있는 것이 더 싸면 그것이 가장 싼 것이다 — 35,900원짜리를 보여 준 뒤 «찾은 것 중에는 39,900원이 가장 싸요» 라고 했다 (실제 GPT 시험 2026-12-29).
  // «더 비싼 거 있어?» 는 거꾸로 — 보여 준 것이 가장 비싸면 그렇다고 한다. «예산 안에서는 찾지 못했어요» 라고 했다 (이어 묻는 시험 2026-12-30).
  const dearer = !budgetNow && !sideAsk && !cheaper && C.asksDearer(question), way = dearer ? -1 : 1, beats = (a, b) => (C.priceOf(a) - b) * way <= 0;
  const leastShown = !cheaper && !dearer ? null : contextItems.filter(it => C.priceOf(it) > 0 && !CK.isRental(it.title) && !(groups.length === 1 && groups[0].M.of(it.title).rank > 2)).sort((a, b) => (C.priceOf(a) - C.priceOf(b)) * way)[0] || null;
  // 검색이 성공했는데 새 후보가 없거나 이미 본 상품뿐이면, 모델을 더 부르지 않고 확인한 가격을 말한다.
  // 검색 장애나 가격을 확인할 수 없는 경우에는 최저·최고라고 단정하지 않는다.
  if (leastShown && p.search && !searchFailed && !pool.length && (!outside || beats(leastShown, outside.price))) {
    outside = { name: shortName(leastShown.title), price: C.priceOf(leastShown), priceText: won(C.priceOf(leastShown)), shown: true };
  }
  /*
   * 물어본 상품이 결과에 없으면 첫 줄에 그렇게 말한다. 비슷한 상품의 값을 그 상품의 값처럼 답하지 않는다.
   * 예산 때문에 빠진 것이면 «없다» 가 아니라 «예산 밖» 이고, 얼마인지도 안다.
   */
  let absent = '';
  let gone = '';
  only = groups.length === 1 && !compared && !(link && contextItems.length) ? groups[0] : null;
  if (only) trace.fit = only.state;
  // 검색 계획을 못 받으면 «고마워» 로도 상품을 찾는다. 그때 «「고마워」 상품은 찾지 못했어요» 라고 하지 않고 모델에게 답을 맡긴다.
  // «27인치는?» 은 보던 종류에서 이어 찾는 말이다 — 27인치가 없는데 24인치의 값을 그냥 답했다 (이어 묻는 시험 2026-12-30).
  const chatting = !!only && !p.planned && !only.M.named && !budgetNow && !followed && !option && !shops(question);
  if (only && !chatting && only.state !== 'found' && (only.identity || only.M.named || only.near || only.lost) && !context.some(it => only.M.of(it.title).rank < 2)) {
    // 찾은 것이 통째로 엉뚱하면 «조건에 맞는 상품» 이 아니라 무엇을 못 찾았는지 말한다.
    gone = only.lost && !only.M.named ? `「${only.queries[0]}」 상품` : CK.lacking(only.M, only.near ? only.items : []);
    const own = budget.any && closest(only.beyond);
    const like = budget.any && !own && !only.items.length && closest(only.far);
    if (own && (cheaper || dearer)) absent = `**더 ${cheaper ? '싼' : '비싼'} ${gone}은 찾지 못했어요.**\n${leastShown && beats(leastShown, C.priceOf(own)) ? `지금 보신 「${shortName(leastShown.title)}」 ${won(C.priceOf(leastShown))}이` : `찾은 것 중에는 「${shortName(own.title)}」 ${won(C.priceOf(own))}이`} 가장 ${cheaper ? '싸요' : '비싸요'}.`;
    else if (own) {
      const least = Math.min(...only.beyond.map(C.priceOf).filter(Boolean)), blank = CK.unclear(only.M, own.title) || CK.silent(only.M.called, own.title);
      absent = `**예산 안에는 ${gone}이 없어요.**\n${C.priceOf(own) === least ? '지금 가장 싼 건' : '예산에 가장 가까운 건'} 「${shortName(own.title)}」 ${won(C.priceOf(own))}이에요.${blank ? ` 다만 ${blank}.` : ''}`;
    } else absent = `**${cheaper ? '더 싼 ' : dearer ? '더 비싼 ' : ''}${gone}은 찾지 못했어요.**${like ? `\n가장 비슷한 건 「${shortName(like.title)}」 ${won(C.priceOf(like))}인데 예산 밖이에요.` : ''}`;
    trace.absent = own ? 'over-budget' : 'none';
    outside = null;
  }
  // «그램15랑 그램99 비교해줘» — 한쪽이 없으면 남은 하나를 권하는 대신 비교할 수 없다고 말한다.
  const isSide = w => it => !!it && w.is(it.title) && w.gap(it.title) < 2;
  const sides = compared && p.search && pool.length && !absent
    ? sideNames(said, p.queries).map(x => C.wanted(x, found.map(it => it && it.title))).filter(w => w && w.model) : [];
  if (sides.length > 1) {
    const lost = sides.filter(w => !pool.some(isSide(w))).map(w => `「${w.label}」`);
    if (lost.length) { gone = lost.join('·'); absent = `**${gone} 상품은 찾지 못해서 비교할 수 없어요.**`; trace.absent = 'side'; }
  }
  // A wrong model never receives a normal P-reference.
  const unconfirmedOptions = !!strictSingle && !strictSingle.exclusive && only?.state !== 'found'
    && (only?.alternatives || []).some(it => !strictSingle.matches(it.title));
  const modelMissing = !!strictSingle && p.search && (!pool.length || unconfirmedOptions && only?.near) && !searchFailed;
  if (modelMissing && !absent) {
    gone = `「${C.coreQuery(C.positiveOf(option || question))}」 상품`;
    absent = `**${gone}은 찾지 못했어요.**`;
    trace.absent = 'none';
  }
  const altSeen = new Set();
  const modelAlternatives = modelMissing && !strictSingle.exclusive
    ? (only?.alternatives || []).filter(it => !altSeen.has(keyOf(it)) && altSeen.add(keyOf(it))).slice(0,3) : [];
  // A same-model listing with no storage in its title is an unverified option,
  // not a different generation and not evidence of the requested capacity.
  if (modelMissing && modelAlternatives.some(it => strictSingle.unknownStorage(it.title))) {
    absent = `**「${C.coreQuery(C.positiveOf(option || question))}」와 정확히 일치하는 상품은 확인하지 못했어요.**`;
  }
  const lines = (modelMissing ? [] : pool).map((it, i) => {
    const o = lineOf(it, 'P' + (i + 1));
    const M = matcherOf(it);
    const rank = M ? M.of(it.title).rank : 0;
    if (rank === 2) o.differs = CK.differs(M, it.title);
    if (rank === 1) o.unclear = CK.unclear(M, it.title);
    if (!o.unclear && than0 && than0.blank) o.unclear = `${than0.blank.word}는 알 수 없어요`;
    return o;
  });
  trace.products = lines.length;

  const byRef = new Map(lines.map((o, i) => [o.ref, i]));
  const reason = searchFailed ? 'search-failed' : !pool.length && found.some(it => skipped.has(String((it && it.productId) || '')) || sameNamed.has(flat(it && it.title).toLowerCase())) ? 'seen' : 'empty';
  const focus = at >= 0 && useContext && !shown[at].missing ? pool.indexOf(shown[at]) : -1;

  // ── 핫딜 블록 ──────────────────────────────────────────────────
  // 핫딜을 묻는 질문이면 검증된 핫딜 목록을 읽어 프롬프트에 싣는다.
  // _hotdealtool.searchHotdeals → hotdealBlock 으로 조립.
  let hotdealBlock = '';
  let deals = null;
  // «제일 싼 거» 는 핫딜을 묻는 말이 아니다 — 핫딜이 없다는 안내까지 넣었더니 «가격 검증 핫딜은 아니며» 라고 답했다 (실제 GPT 시험 2026-12-29).
  if (asksHotdeal(question) && (buyable || DEAL_WORD.test(question)) && !trace.drops && !V.points(question)) {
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
      if (only && only.M.named) for (const k of ['verified', 'potential', 'community']) deals[k] = (deals[k] || []).filter(d => identityEligible(d) && only.M.of(d.title).rank < 2);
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
  const settled = modelMissing ? (modelAlternatives.length ? '' : 'model-empty') : dealsSeen ? '' : !pool.length ? (absent || outside || (only && only.lost && !chatting) ? 'empty' : '')
    : absent && only && only.near && only.M.named && !(want && want.rest) && pool.every(it => only.items.includes(it)) ? 'near' : '';
  if (settled) trace.fast = settled;

  const readyRefs = absent ? [] : lines.filter(o => ready.includes(pool[byRef.get(o.ref)])).map(o => o.ref);
  const answerMs = left(ANSWER_MS);
  const r = settled || answerMs < 3000 ? null : await ask(deps, {
    role: 'answer',
    messages: [
      { role: 'system', content: ANSWER_SYSTEM },
      ...history,
      { role: 'user', content: `<상품>\n${lines.map(o => JSON.stringify(o)).join('\n') || '(없음)'}\n</상품>\n`
        + (nowLine ? `<조건>${nowLine}</조건>\n` : '')
        + (focus >= 0 ? `<가리킨 상품>P${focus + 1}</가리킨 상품>\n` : '')
        + (readyRefs.length && readyRefs.length < lines.length ? `<먼저 권할 상품>${readyRefs.join(', ')}</먼저 권할 상품>\n` : '')
        + (browse && trace.buyable ? `<안내>${BROWSE_HINT}</안내>\n` : sweep ? `<안내>${SWEEP_HINT}</안내>\n` : later ? `<안내>${LATER_HINT}</안내>\n` : partOf ? `<안내>${PART_HINT}</안내>\n` : sizing ? `<안내>${SIZE_HINT}</안내>\n` : '')
        + (absent ? `<없는 상품>${gone.replace(/[「」]/g, '').replace(/ 상품$/, '')}</없는 상품>\n` : '')
        + hotdealBlock + `\n${question}` }
    ],
    maxTokens: ANSWER_TOKENS, temperature: 0.3, effort: thinks('medium'),
    jsonSchema: ANSWER_SCHEMA
  }, answerMs);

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

  if (modelMissing) {
    // Substitutes are server-generated and never normal recommendation picks.
    // The old client reads items, so the entire alternative-only card block
    // is labelled in the text and also has an explicit machine-readable role.
    const altLines = modelAlternatives.map((it,i) => {
      const o = lineOf(it,'A'+(i+1));
      o.differs = only?.M && (CK.differs(only.M,it.title) || CK.unclear(only.M,it.title));
      if (strictSingle.unknownStorage(it.title)) o.differs = [o.differs, '용량이 적혀 있지 않아요'].filter(Boolean).join(' · ');
      return o;
    });
    const cards = modelAlternatives.map(cardOf).filter(Boolean).map(c => ({...c, alternative:true}));
    const FACT = require('./_ai-fact-gate');
    const body = cards.length
      ? absent + '\n\n**아래 카드는 요청 모델·옵션과 정확히 일치하는 상품이 아닙니다. 대체 상품입니다.**\n'
        + fallbackText(altLines,'absent',null)
      : absent;
    const checked = FACT.applyFactGate({text:body,items:cards},{trustedCards:cards,eligibleItems:modelAlternatives,
      enforceBudget:budget.any,maxPrice:budget.max||undefined,minPrice:budget.min||undefined});
    trace.gate.push(...checked.failures);
    const out = reply(checked.payload.text, checked.payload.items, [], {remember:{avoid:ex.avoid,product:p.queries[0]}});
    out.modelStatus = 'missing';
    if (out.items.length) out.itemRole = 'alternatives';
    return out;
  }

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
  // 가게나 공장에서 쓰는 것은 그렇게 말했을 때만 앞에 둔다 («제습기 20평» 에 582,000원짜리 산업용을 먼저 권했다 — GPT 없이 돌린 시험 2026-12-29).
  const trade = o => (TRADE.test(o.title) && !TRADE_ASKED.test(question) ? 1 : 0);
  const spelled = known ? lines.filter(o => !o.unclear && !o.differs && only.items.includes(itemOf(o))).sort((a, b) => trade(a) - trade(b)) : [];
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
  // A verified exact candidate cannot be erased by a generic product refusal
  // just because the user said "찾아줘" rather than asking for its price.
  if (strictSingle && p.search && !absent && only?.state === 'found' && lines.length && text
    && (lines.some(o=>denial(o)==='thing') || /(?:조건에\s*맞는|일치하는|요청하신|확인된)\s*(?:상품|제품|모델)(?:을|를|이|가|은|는)?\s*(?:찾지\s*못|못\s*찾|없|확인하지\s*못)/.test(text))) {
    text = '';
    picks = lines.slice(0,Math.min(3,MAX_CARDS)).map(o=>o.ref);
    trace.gate.push('FALSE_EMPTY');
  }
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
    } else picks = own.sort((a, b) => trade(a) - trade(b)).slice(0, 3).map(o => o.ref);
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
  // 묶음 개수가 다르면 한 개 값으로 견준다. 크기(2L · 500ml)가 같고 개수를 아는 것이 둘은 있어야 한다.
  const packs = !cheapest || absent ? [] : able.filter(o => untold(itemOf(o)) === fewest).map(o => ({ o, pack: C.packOf(itemOf(o).title), size: C.sizesIn(itemOf(o).title).filter(x => !(x[0] === '무게' && /티슈|휴지|화장지|타[월올]/.test(itemOf(o).title))).map(x => x.join('')).sort().join() })).filter(x => x.pack);
  const byOne = !(only && only.M.count) && packs.length > 1 && packs.some(x => x.pack.n > 1) && new Set(packs.map(x => x.size)).size === 1 && new Set(packs.map(x => x.pack.word)).size === 1
    ? packs.sort((a, b) => a.o.price / a.pack.n - b.o.price / b.pack.n)[0] : null;
  /** 내는 돈이 가장 적은 것 — 개수가 안 적힌 것도 본다. */
  const lowPack = byOne ? rivals[0] : null;
  const least = byOne ? byOne.o : !(only && only.M.count) && rivals.some(o => many(o.title)) ? null : rivals.find(o => o.price * 5 >= mid) || null;
  // 묶음 개수를 모르는 것이 섞여 한 개 값으로 견줄 수 없으면, 적힌 값이 가장 낮은 것을 말하되 개수가 다르다고 밝힌다. 모델이 한 개 값으로 견줘 골랐으면 그대로 둔다.
  const bottom = !least && rivals.length > 1 && !(only && only.M.count) && !/꼴|(?:개|장|병|롤|캔|봉)당|한\s*(?:개|장|병|롤|캔|봉)\s*(?:에|값)/.test(text) ? rivals.find(o => o.price * 5 >= mid) || null : null;
  const odd = least && !byOne && rivals[0] !== least ? rivals[0] : null;
  // 그 물건인지 모르는 것을 골랐을 때도 같다 («제일 싼 제습기» 에 이름에 제습기가 없는 3,000원짜리).
  const chose = picks.length ? lines[byRef.get(picks[0])] : null;
  if (least && (chose ? chose !== least && (byOne || chose.price > least.price || !plausible(itemOf(chose))) : !!listed || !text || (denies && !/[?？]/.test(text)))) {
    if (byOne || !(chose && text.includes(least.name))) text = '';
    picks = [least.ref].concat(odd ? odd.ref : byOne && lowPack !== least ? lowPack.ref : [], picks.filter(x => x !== least.ref && !(odd && x === odd.ref) && !(byOne && x === lowPack.ref))).slice(0, 3);
    listed = null;
    trace.gate.push('NOT_CHEAPEST');
  } else if (byOne && lowPack !== least && !picks.includes(lowPack.ref)) picks = picks.concat(lowPack.ref).slice(0, 3);
  else if (bottom && !(denies && /[?？]/.test(text)) && (!chose || (chose !== bottom && chose.price > bottom.price))) {
    if (!text.includes(bottom.name)) text = '';
    picks = [...new Set([bottom.ref, ...picks, ...rivals.map(o => o.ref)])].slice(0, 3); listed = null; trace.gate.push('NOT_CHEAPEST');
  }
  // 보여 준 것 가운데 싼 것을 물었으면 그 상품들끼리 견준다. 번호를 둘 넘게 불렀으면 그것들만.
  const called = among ? V.ordinals(question) : [];
  const inView = among ? lines.filter(o => context.includes(itemOf(o)) && o.price && (called.length < 2 || called.some(i => shown[i] === itemOf(o)))).sort((a, b) => a.price - b.price) : [];
  const shownLow = inView.length > 1 && inView[0].price < inView[1].price && !inView.some(o => many(o.title)) ? inView.slice(0, 3) : [];
  if (shownLow.length) {
    if (!text.includes(shownLow[0].name)) text = '';
    picks = shownLow.map(o => o.ref); listed = null;
  }
  // 값이 같으면 그렇다고 말한다 — «둘 중에 뭐가 더 싸?» 에 한쪽을 «추천해요» 라고 했다 (2026-12-29).
  const evenShown = inView.length > 1 && inView[0].price === inView[1].price && !inView.some(o => many(o.title)) ? inView.filter(o => o.price === inView[0].price).slice(0, 3) : [];
  if (evenShown.length) {
    if (/싸|저렴/.test(text)) text = '';
    picks = evenShown.map(o => o.ref); listed = null;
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
  // «지금 뭐가 이득이야?» — 둘 가운데 지금 살 때인 쪽을 앞에 둔다. 모델이 다른 쪽을 권했으면 그 글은 버린다.
  if (compared && !cheapSide.length && !absent && both.length > 1 && both.length === sideCount && DEAL_SIDE.test(question)) {
    const turn = o => ['low', 'flat', 'unsure', 'unknown', 'wait'].indexOf((o.timing || {}).call), order = both.map((o, i) => ({ o, i })).sort((a, b) => turn(a.o) - turn(b.o) || a.i - b.i).map(x => x.o);
    if (turn(order[0]) < turn(order[1]) && picks[0] !== order[0].ref) text = '';
    if (turn(order[0]) < turn(order[1]) || !picks.length) { picks = order.map(o => o.ref); listed = null; }
  }
  /*
   * «전기포트랑 토스터기 합쳐서 10만원» — 따로따로만 답하고 합이 얼마인지 말하지 않았다 (실제 GPT 시험 2026-12-29). 더한 값을 말하고, 예산을 넘으면 예산에 드는 짝으로 바꾼다.
   */
  let total = '';
  if (p.search && !browse && !absent && groups.length > 1 && TOGETHER.test(question) && !COMPARE_ASK.test(question)) {
    const rows = groups.map(g => lines.filter(o => o.price && !o.differs && g.items.includes(itemOf(o)))), sum = set => set.reduce((n, o) => n + o.price, 0), own = picks.map(ref => lines[byRef.get(ref)]);
    if (rows.every(r => r.length)) {
      let set = rows.map(r => own.find(o => r.includes(o)) || r.slice().sort((a, b) => (V.good(b.timing) ? 1 : 0) - (V.good(a.timing) ? 1 : 0))[0]);
      if (budget.max && sum(set) > budget.max) {
        const all = rows.reduce((acc, r) => acc.flatMap(s => r.map(o => s.concat(o))), [[]]), fit = all.filter(s => sum(s) <= budget.max), rate = s => s.filter(o => V.good(o.timing)).length;
        set = fit.length ? fit.sort((a, b) => rate(b) - rate(a) || sum(b) - sum(a))[0] : all.sort((a, b) => sum(a) - sum(b))[0];
      }
      if (new Set(set).size === set.length) {
        if (set.some(o => !own.includes(o))) text = '';
        picks = set.map(o => o.ref); listed = null;
        total = `${set.length === 2 ? '둘을' : '모두'} 합치면 ${won(sum(set))}이에요.${budget.max && sum(set) > budget.max ? ` 말씀하신 예산보다 ${won(sum(set) - budget.max)} 많아요.` : ''}`;
      }
    }
  }
  // 지금 사도 되는 것이 있는데 하나도 고르지 않았으면 값이 가장 가까운 것을 더한다 — 결론 아래에 «바로 사실 거면 ○○도 있어요» 가 붙는다 (V.instead).
  if (!total && readyRefs.length && picks.length && !picks.some(ref => V.good(lines[byRef.get(ref)].timing))) {
    const gapTo = ref => Math.abs(lines[byRef.get(ref)].price - lines[byRef.get(picks[0])].price);
    picks = picks.slice(0, MAX_CARDS - 1).concat(readyRefs.slice().sort((a, b) => gapTo(a) - gapTo(b))[0]);
  }
  // «지금 사도 되는 거 찾아줘» 에 찾아 놓고도 고르지 않았으면 그것을 보여 준다. 목록에는 지금 사도 되는 것만 있다. 조건에 맞는 것이 없다는 말이면 그대로 둔다.
  if (!browse && trace.buyable && !picks.length && !listed && !absent && !demanding && !REFUSES.test(text)) picks = lines.slice(0, 2).map(o => o.ref);
  // «크리스마스 트리 지금 사면 싸?» — 종류를 두고 살 때를 물었으면 고르지 않았어도 찾은 것으로 답한다. 모은 가격이 없으면 그렇다고 말한다 (V.lead 의 kind).
  if (sweep && lines.length && !picks.length && !absent) { picks = (listed && listed.length ? listed : lines).slice(0, 2).map(o => o.ref); listed = null; }
  if (trace.fell && picks[0] !== lines[0].ref) picks = [lines[0].ref].concat(picks.filter(x => x !== lines[0].ref)).slice(0, 3);
  if (browse && trace.buyable && picks.length < 2) picks = picks.concat(lines.map(o => o.ref).filter(x => !picks.includes(x))).slice(0, 3);
  if (text) {
    // «(CMC-A250, 1,850,000원)» 의 250 까지 금액으로 읽어 글을 통째로 버렸다 (실제 GPT 시험 2026-12-29).
    text = L.stripUrls(text).replace(/(\d)\s*,\s+(?=\d{1,3}(?:,\d{3})+\s*원)/g, '$1 · ');
    const known = allowedWon(lines, question);
    if (budget.max) known.add(budget.max);
    if (constraints.budgetSaid) known.add(constraints.budgetSaid);
    // 핫딜 블록의 금액도 허용 — 핫딜 답변에서 가격이 사실 확인에 걸리지 않게
    wonAmounts(hotdealBlock).forEach(n => known.add(n));
    const checked = dropUnknownPrices(formatBareWon(text, known), known, L, [question].concat(lines.map(o => o.title)).join(' '));
    if (checked.dropped) trace.gate.push('UNVERIFIED_PRICE');
    text = checked.text;
  }
  // 모델에게만 붙여 준 이름표(«가리킨 상품»)가 글에 새어 나오면 뗀다.
  text = text ? settleRefs(text, lines, L).replace(/(?:사용자가\s*)?(?:가리킨|가리키신|먼저\s*권할)\s*(?:상품(?:인|은)?\s*)?(?=「)/g, '') : '';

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
  const lowest = !!least && !!first && (first === least || first === odd) && (byOne || !lines.some(o => o !== odd && o.price < first.price && o.price * 5 >= mid && !o.differs));
  const lead = browse || absent ? '' : evenShown.length ? (evenShown.length < inView.length ? `**${evenShown[0].priceText}으로 값이 같은 ${evenShown.length}개가 가장 싸요.**` : `**${evenShown.length === 2 ? '둘 다' : '모두'} ${evenShown[0].priceText}으로 값이 같아요.**`) : first && first.timing && (p.search || recommend || why || timingAsked || compared || priced || shownLow.length > 0)
    ? V.lead(first, { timing: (timingAsked || dealAsked) && !recommend && !compared && !sweep, when: V.asksWhen(question), later: later || (sweep && !C.asksKindNow(question) ? '앞으로의' : ''), price: (priced || why) && !recommend && !compared && !sweep, stock: stockOnly, none,
      cheapest: !!lowest || (!!bottom && first === bottom) || (cheapSide.length > 0 && first === cheapSide[0]) || (shownLow.length > 0 && first === shownLow[0]), loose: !!bottom && first === bottom, kind: sweep ? { name: sweep, seen: trace.judged || 0, good: trace.buyable || 0, wait: trace.waits || 0 } : null, shown: inView.length, each: lowest && byOne && first === byOne.o ? { word: byOne.pack.word, text: eachText(byOne.pack, first.price).split(' (')[0], pack: `${byOne.pack.n.toLocaleString('ko-KR')}${byOne.pack.word}`, all: packs.length === able.length, least: lowPack !== first ? { name: lowPack.name, priceText: lowPack.priceText } : null } : null, odd: !odd ? null : first === odd ? odd : { name: odd.name, priceText: odd.priceText } })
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
  // 십 년 넘은 컴퓨터를 말없이 권하지 않는다.
  const aged = first && !absent && !browse && !compared ? C.oldPc(itemOf(first).title) : null;
  // 조금 전에 말한 값과 다르면 그렇다고 밝힌다 — 같은 우산을 19,850원이라고 하고는 바로 다음 답에 17,850원이라고 했다 (실제 GPT 시험 2026-12-29).
  const seenBefore = first && p.search && !absent && !browse && !option ? contextItems.find(it => sameOffer(it, itemOf(first)) && C.priceOf(it) && C.priceOf(it) !== first.price) : null;
  const shifted = seenBefore && history.slice(-2).some(h => h.role === 'assistant' && String(h.content || '').includes(won(C.priceOf(seenBefore)))) ? `조금 전에 보여 드린 ${won(C.priceOf(seenBefore))}에서 ${won(first.price)}으로 바뀌었어요.` : '';
  // 갈아 끼우는 것은 보던 그 모델에 맞아야 한다. 모델 번호가 이름에 같이 적혀 있으면 맞는 것이다.
  const suits = partOf && first && !absent && !(String(host.title).match(/[A-Za-z]{1,6}-?\d{2,}[A-Za-z0-9-]*/g) || []).some(x => String(first.title).includes(x)) ? `보시던 「${shortName(host.title)}」에 맞는 ${part}인지 확인하고 사세요.` : '';
  // «더 큰 거 있어?» 인데 보던 상품에 크기가 적혀 있지 않으면 견줄 수 없다.
  const unsized = than0 && than0.blank && first && !absent && !browse && !compared ? `보시던 상품에 ${than0.blank.of}가 적혀 있지 않아서, ${than0.blank.word}는 알 수 없어요.` : '';
  const caution = [shifted, suits, unsaid, unsized, tooCheap, aged ? `인텔 ${aged.gen}세대라 ${aged.year}년쯤 나온 컴퓨터예요. 윈도우 11은 정식으로 지원되지 않아요.` : '', oneSided].filter(Boolean).join('\n');
  const ranked = CK.asksPopular(question);
  // 까닭을 묻는 말에는 첫 줄이 없다 — 살 때 이야기도 글에 남긴다.
  // A model code can identify the same product at several sellers, but it
  // is not enough to attribute a particular listing price. Reuse the stricter
  // server evidence verifier only for duplicated model codes with differing prices.
  const ambiguousGroups = new Map();
  for (const o of lines) for (const code of modelCodes(o.title)) {
    if (!ambiguousGroups.has(code)) ambiguousGroups.set(code, []);
    ambiguousGroups.get(code).push(o);
  }
  const ambiguousPrice = sentence => {
    if (!RECOMMENDS.test(sentence) || !wonAmounts(sentence).length || typeof L.unverifiedProductPrices !== 'function') return false;
    const upper = sentence.toUpperCase();
    return [...ambiguousGroups].some(([code, group]) => upper.includes(code)
      && new Set(group.map(o => o.price)).size > 1
      && L.unverifiedProductPrices(sentence, group.map(o => L.normItem(L.fromSearchResult(itemOf(o))))).length > 0);
  };
  const checked = V.check(text, lines, lead && !why ? first : null, question, {
    // 상품 이름의 «16inch» 는 글의 «16인치» 와 같은 말이다. 이름에 적힌 «30시간» 은 이름을 부른 것뿐이다.
    specs: (s, items) => L.unverifiedSpecs(unnamed(s, items), items.map(x => ({ ...x, title: String(x.title || '').replace(/(\d)\s*(?:inch(?:es)?|형(?![가-힣])|")/gi, '$1인치 ').replace(/(\d)\s*리터/g, '$1L ').replace(/(\d)\s*기가/g, '$1GB ').replace(/(\d)\s*테라/g, '$1TB ') }))), stock: stockOnly && !!lead,
    told: history.map(h => String(h.content || '')).concat(contextItems.map(it => String((it && it.title) || '')), outside ? outside.name : '', absent).join(' '),
    unfounded: (s, about) => {
      if (ambiguousPrice(s)) return 'AMBIGUOUS_PRICE_OWNER';
      if (ranked && CK.repeatsUnranked(s)) return 'REPEAT';
      const why = CK.unfounded(s, about && { ...about, title: itemOf(about).title }, about && matcherOf(itemOf(about)));
      // 확인된 핫딜을 두고 «할인 중» 이라고 한 말은 근거가 있다.
      return why === 'UNVERIFIED_SALE' && dealsSeen ? '' : why;
    }
  });
  trace.gate.push(...checked.dropped);
  // 목록에 없는 상품을 권한 문장을 덜어 냈으면, 남은 설명도 그 상품 이야기다.
  // 문장을 덜어 낸 뒤에 상품도 값도 없는 말(«구매 전 판매처에서 확인해 보세요»)만 남았어도 같다 — 찾은 것을 보여 준다.
  const husk = p.search && !picks.length && lines.length > 0 && !browse && !absent && (checked.dropped.length > 0 || trace.gate.includes('UNVERIFIED_PRICE')) && !lines.some(o => checked.text.includes(o.name)) && !wonAmounts(checked.text).length && !/[?？]/.test(checked.text);
  text = !picks.length && checked.dropped.includes('UNLISTED_PRODUCT') || husk ? '' : checked.text;
  // If a ceiling is already known for this shopping thread, don't re-ask it.
  // Keep genuine questions about changing the budget or an unknown new category.
  if (!moved && constraints.budgetMax > 0 && text) {
    const beforeQuestion = text;
    text = text.replace(/(?:^|(?<=[.!?。！？\n]))[ \t]*(?:혹시\s*)?(?:예산|가격대)(?:은|는|이|가|를|을)?[^.!?。！？\n]{0,60}(?:어느\s*정도|얼마|어떻게)[^.!?。！？\n]{0,35}[?？]/g, sentence => /늘리|올리|초과|넘|추가|조정|변경/.test(sentence) ? sentence : '').trim();
    if (text !== beforeQuestion) trace.gate.push('REPEATED_BUDGET_QUESTION');
  }
  // 대신 보여 주는 상품이 어떻게 다른지(중고 · 색 · 용량) 글에 없으면, 그 말이 붙은 목록으로 바꾼다.
  if (absent && text && picks.some(ref => !CK.tells(text, lines[byRef.get(ref)].differs))) { text = ''; trace.gate.push('HIDDEN_DIFFERENCE'); }

  // A response rebuilt entirely from verified data after unsupported claims
  // is not a successful model explanation. Expose that distinction to callers.
  const groundingFallback = !text && trace.gate.some(code => ['UNVERIFIED_PRICE', 'UNVERIFIED_SPEC', 'UNLISTED_PRODUCT', 'AMBIGUOUS_PRICE_OWNER', 'PRICE_OWNER', 'PRICE_FIELD'].includes(code));
  let chosen = picks.map(ref => lines[byRef.get(ref)]);
  // 상품 이름 없이 물었을 때의 첫 줄 — 무엇으로 고른 목록인지. 값과 판정은 카드에 있다.
  const fell = trace.fell && chosen.length ? fellOf(statOf(itemOf(chosen[0])), chosen[0].price, today) : null;
  let head = fell ? `**오늘 가장 많이 내린 상품은 「${chosen[0].name}」 ${won(chosen[0].price)}이에요.**\n${won(fell.from)}에서 ${Math.round(fell.pct * 100)}% 내렸어요. 평소보다 싼 것 중에서만 골랐어요.`
    : browse && trace.buyable && chosen.length ? '**오늘 값이 내린 것 중에서 지금 사기 좋은 것만 골랐어요.**' : absent || lead;
  if (!text && (!head || absent)) {
    // 모델이 실패했거나 근거 없는 금액만 말했다 — 데이터만으로 답한다.
    const asked = C.coreQuery(said);
    // 물어본 것이 이름에 다 적힌 상품부터, 안 적힌 것이 적은 순서로 놓는다 («크리넥스 30롤» 에 개수를 모르는 것이 먼저 나왔다).
    const mine = o => known && !o.differs && only.items.includes(itemOf(o)), blanks = o => (mine(o) ? only.M.of(itemOf(o).title).why.length : 99);
    const kin = sameKind(lines, !p.search ? '' : C.namesModel(asked) ? asked : p.queries.join(' '));
    const sure = listed || (absent && pair.length ? pair : null) || (both.length > 1 ? both : null) || [...new Set(readyRefs.map(ref => lines[byRef.get(ref)]).concat(spelled.concat(kin, lines.filter(mine)).sort((a, b) => blanks(a) - blanks(b))))];
    const why = (cheaper || dearer) && (outside || trace.absent === 'over-budget') ? (cheaper ? 'cheaper' : 'dearer') : absent ? (trace.absent === 'over-budget' ? 'over' : only && only.lost ? 'lost' : 'absent') : reason;
    // «그거 닌텐도 스위치랑 연결돼?» 에 답을 못 받았으면 못 한다고 말한다 — 보던 상품을 다시 늘어놓고 «정리했어요» 라고 했다 (GPT 없이 돌린 시험 2026-12-29).
    const mute = !p.search && !lines.length && GENERAL.test(question) ? (trace.llm === 'ok' ? 'unsure' : 'late') : p.search || browse || absent || outside || lead || compared || among || sizing ? '' : GENERAL.test(question) || (contextItems.length && !shops(question) && (OTHER_COST.test(question) || !wonAmounts(question).length)) ? (trace.llm === 'ok' ? 'unsure' : 'late') : !contextItems.length && !C.coreQuery(question) ? 'unnamed' : '';
    text = settleRefs(fallbackText(mute ? [] : sure, mute || why, mute ? null : outside), lines, L);
    chosen = mute ? [] : sure.slice(0, Math.min(3, MAX_CARDS));
    if (mute) trace.mute = mute;
    head = absent;
    if (!absent && !browse && !compared && p.search && recommend && C.skipsShown(question) && chosen.length && !chosen[0].differs && !chosen[0].unclear && within(itemOf(chosen[0]))) {
      head = V.lead(chosen[0], { price: false });
    }
  }

  const topped = chosen.length > 0 && budget.cap && chosen[0].price > budget.cap && groups.some(g => g.above && g.items.includes(itemOf(chosen[0])));
  if (topped && !absent) head = `예산 안에는 없어서, ${won(chosen[0].price - budget.cap)} 더 비싼 상품을 보여 드려요.${head ? `\n\n${head}` : ''}`;
  // 말한 값에 가까운 것이 하나도 없었으면 그렇다고 먼저 말한다.
  if (around && !topped && head && !absent && !picked.some(close)) head = `${around % 10000 ? won(around) : around / 10000 + '만원'} 안팎의 상품은 찾지 못해서, 더 싼 상품을 보여 드려요.\n\n${head}`;
  if (ranked && head && !absent && !browse) head = `판매 순위는 알 수 없어서, 가격 기록을 보고 골랐어요.\n\n${head}`;

  /** 모델의 글이 결론보다 먼저이거나(size) 결론을 대신한다(why). 글이 없으면 결론을 그대로 쓴다. */
  const told0 = !text || absent || !chosen.length ? '' : why ? 'why' : sizing && lead ? 'size' : '';
  const cards = chosen.filter(o => identityEligible(itemOf(o))).map(o => cardOf(itemOf(o))).filter(Boolean);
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

  const aside = !head || absent || browse || told0 ? '' : evenShown.length ? [V.beside(chosen.slice(0, 2)), V.beside(chosen.slice(2))].filter(Boolean).join('\n') : total ? [V.beside(chosen.slice(1)), total].filter(Boolean).join('\n\n') : compared ? V.beside(chosen.slice(1)) : stockOnly ? '' : V.instead(chosen[0], chosen.slice(1)) || (judged ? V.cheaperUnknown(chosen[0], chosen.slice(1)) : '');
  const top = [head, caution].filter(Boolean).join('\n');
  // 알맞은 크기를 물었으면 그 답이 먼저고, 까닭을 물었으면 까닭만 말한다.
  // 모델이 첫 줄의 말을 되풀이한 곳은 덜어 낸다. 글이 답의 전부이거나(why) 첫 줄보다 먼저일 때(size)는 그대로 둔다.
  const words = TONE.soft(told0 ? gated.payload.text : TONE.terse(gated.payload.text, top, aside), lines.reduce((all, o) => all.concat(o.title, o.name), []));
  const out = reply((told0 === 'size' ? [words, top, aside] : [told0 === 'why' ? caution : top, aside, words]).filter(Boolean).join('\n\n'), gated.payload.items, chosen,
    { lines, compared, timing: timingAsked, lead: !!head && !absent, browse, asked: none || why || (!recommend && !compared && !browse && (!p.search || timingAsked || dealAsked || priced)), remember });
  if (groundingFallback) out.degraded = true;
  // A successful, genuinely empty search for an explicit model is also a
  // missing-model response; expose the state without changing answer text.
  if (p.search && trace.searched && !searchFailed && !found.length && !pool.length && !out.items.length
    && !compared && !browse && !link && CK.modelMatch(input && input.question || question)) out.modelStatus = 'missing';
  return out;
}

module.exports = {
  enabled, shouldUse, answer,
  _internal: { spelledOut, parseJson, refsIn, twoMakers, twoNames, hostName, followUp, plainly, GENERAL, wonAmounts, plan, productLine, allowedWon, fallbackText, cleanLlmArtifacts,
    shortName, cutName, conditionTags, fixQuotes, pickAcross, dropUnknownPrices, formatBareWon, bareUnknownWon, nameRefs, mainOnly, searchAll, stripModifiers,
    giftQuery, otherName, asksHotdeal, PLAN_SYSTEM, ANSWER_SYSTEM, PLAN_SCHEMA, ANSWER_SCHEMA }
};
