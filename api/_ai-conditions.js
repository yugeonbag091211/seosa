'use strict';
/*
 * AI 답의 «조건» — 예산과 빼 달라고 한 것 (2026-12-26).
 *
 * 예전에는 모델이 읽어 낸 예산만 썼고, «삼성 말고» 는 다음 질문에서 잊었다.
 * 사용자 말에서 조건을 읽는 규칙은 새로 만들지 않는다 — 기존 엔진과 같은 것
 * (_shopintent.parseConstraints · _aiidentity.buildContract · _convstate)을 쓰고, 여기서는
 * «이 상품을 보여 줘도 되는가» 로 바꾸기만 한다. 순수 함수만 있다.
 */

const flat = s => String(s == null ? '' : s).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const priceOf = it => { const n = Math.round(Number(it && (it.lprice != null ? it.lprice : it.price))); return Number.isFinite(n) && n > 0 ? n : 0; };

/* 브랜드를 빼 달라고 하면 그 브랜드의 제품 이름만 적힌 판매 글도 빠져야 한다 («애플 말고» → «에어팟 프로 2 리퍼»). */
const FAMILY = [
  [/^(?:애플|apple)$/, /애플|apple|에어팟|airpods|아이폰|iphone|아이패드|ipad|맥북|macbook/],
  [/^(?:삼성|삼성전자|samsung)$/, /삼성|samsung|갤럭시|galaxy|비스포크/],
  [/^(?:lg|엘지|lg전자)$/, /(?:^|[^a-z])lg|엘지|코드제로|트롬|디오스|스탠바이미/]
];
/* 그 브랜드 «용» 으로 다른 곳이 만든 물건 — 제품 이름만으로 빼지 않는다. */
const FOR_OTHERS = /호환|케이스|커버|필름|스트랩|거치|충전기|케이블|이어팁|(?:아이폰|갤럭시|아이패드|맥북|에어팟)용/;

const NOT_USED = /중고\s*(?:가\s*)?(?:아님|아닌|아니|아녜|x(?![a-z]))/i;

const MAX_AVOID = 4;
const AVOID_LEN = 14;

/** 상태에 실린 «삼성,애플» → 낱말들. */
function avoidList(text) {
  return String(text || '').split(',').map(w => w.trim()).filter(Boolean).slice(0, MAX_AVOID);
}

function literal(word, title) { return flat(title).includes(flat(word)); }

/** 빼 달라고 한 낱말이 이 상품을 가리키나. */
function named(word, title) {
  const w = flat(word);
  if (!w) return false;
  if (literal(w, title)) return true;
  const fam = FAMILY.find(([brand]) => brand.test(w));
  return !!fam && fam[1].test(String(title || '').toLowerCase()) && !FOR_OTHERS.test(String(title || ''));
}

/**
 * 빼 달라고 한 것.
 * @param {string} question  이번 질문
 * @param {{avoid?:string[], conditions?:string[]}} before  앞 대화에서 빼 달라고 한 브랜드·상태
 * @param {string[]} titles  이번 후보 이름들
 * @returns {{hits:(it)=>boolean, avoid:string[], any:boolean}}
 *   avoid = 다음 질문에도 이어 갈 낱말 (브랜드이거나, 실제로 후보에서 걸러 낸 말만)
 */
function exclusion(question, before, titles) {
  const AIID = require('./_aiidentity');
  const CS = require('./_convstate');
  const list = (titles || []).map(t => String(t || ''));
  const positive = flat(AIID.splitNegations(question).positive);
  // «삼성도 괜찮아» — 다시 원한다고 말한 브랜드는 푼다.
  const carried = ((before && before.avoid) || []).filter(w => !positive.includes(flat(w)));
  const c = AIID.buildContract({ query: '', userText: String(question || ''), titles: list });
  CS.applyConditions(c, (before && before.conditions) || []);
  const said = (c.excluded || []).map(sub => ({
    sub, text: String(sub.text || '').replace(/,/g, ' ').trim(), words: [...(sub.anchors || []), ...(sub.words || [])]
  }));

  const hits = it => {
    const title = String((it && it.title) || '');
    if (carried.some(w => named(w, title))) return true;
    const excluded = AIID.verdict(c, it).reasons.filter(r => /excluded$/.test(String(r.kind || '')));
    // «S26+ 말고» 의 S26, «맥북 에어 말고» 의 맥북처럼 이름의 일부만 같은 것은 빼지 않는다.
    if (!excluded.length) return said.some(s => s.words.length === 1 && flat(s.text) === flat(s.words[0]) && named(s.words[0], title));
    // «중고 아님 신품 노트북» 은 중고가 아니라고 적은 것이다 — «중고 빼고» 에 걸리지 않는다.
    const denied = NOT_USED.test(title) && !/리퍼|전시|반품/.test(title);
    if (denied && excluded.every(r => r.kind === 'condition-excluded' || r.kind === 'excluded') && !said.some(s => s.words.some(w => !/중고|리퍼/.test(w) && named(w, title)))) return false;
    // 상태·색은 식별 계약의 판정을 그대로 쓴다.
    if (excluded.some(r => r.kind !== 'excluded')) return true;
    /*
     * 낱말은 상품명에 실제로 있을 때만 뺀다. 계약은 비슷한말까지 보므로 «갤럭시 버즈 말고» 의 «버즈» 가
     * «무선 이어폰» 전부를 뺐다. 영문 브랜드 표기(소니 ↔ SONY)만 계약의 판정을 믿는다.
     */
    return said.some(s => s.words.some(w => named(w, title) || (AIID.namesBrand(w) && !AIID.categoryNounOf(w) && !/버즈|buds/i.test(w))));
  };

  const fresh = said.map(s => s.text).filter(t => t && t.length <= AVOID_LEN
    && (AIID.namesBrand(t) || list.some(title => literal(t, title))));
  const avoid = [...new Set(carried.concat(fresh))].slice(-MAX_AVOID);
  const conditional = !!(c.condition && c.condition.excluded && c.condition.excluded.size) || !!(c.excludedColors && c.excludedColors.size);
  return { hits, avoid, any: carried.length > 0 || said.length > 0 || conditional };
}

/* ── 예산 ──────────────────────────────────────────────────────── */

const MONEY_TALK = /\d|만|천\s*원|예산|이하|이상|미만|까지|안쪽|초과/;
/** «더 싼 건 없어?» — 새 금액 없이 지금 본 것보다 싼 것을 찾는 말. */
const CHEAPER_RE = /(?:더|좀|조금|이거?\s*보다|그거?\s*보다)\s*(?:더\s*)?(?:싼|저렴한|싸게|저렴하게|싸|저렴)|가격\s*(?:을|를)?\s*(?:낮|내려)/;
const asksCheaper = q => CHEAPER_RE.test(String(q || '')) && !/싸[지질]|기다/.test(String(q || ''));

/**
 * 이번 답에 적용할 예산. 사용자가 말한 금액은 코드가 먼저 읽고, 못 읽었을 때만 모델이 읽은 값을 쓴다.
 * @param {object|null} constraints  앞 대화 + 이번 질문의 조건 (_shopintent)
 * @param {{maxPrice?:number,minPrice?:number}} plan  모델이 읽은 예산
 * @param {{question:string, known:boolean, than?:number}} o
 *   known = 앞 대화의 조건을 알고 있나(그때 모델이 옛 예산을 되살리지 못하게), than = «더 싼 거» 의 기준 가격
 */
function budgetOf(constraints, plan, o) {
  const c = constraints || {};
  const p = plan || {};
  let max = 0, min = 0;
  if (!c.conflict && (c.budgetMax || c.budgetMin)) { max = c.budgetMax || 0; min = c.budgetMin || 0; }
  else if ((p.maxPrice || p.minPrice) && (!o.known || MONEY_TALK.test(o.question || ''))) { max = p.maxPrice || 0; min = p.minPrice || 0; }
  if (o.than > 1 && asksCheaper(o.question)) {
    max = max ? Math.min(max, o.than - 1) : o.than - 1;
    if (min >= max) min = 0;
  }
  return { max, min, any: !!(max || min) };
}

function inBudget(it, b) {
  const p = priceOf(it);
  return !b || ((!b.max || (p > 0 && p <= b.max)) && (!b.min || p >= b.min));
}

const GAMING = /게이밍|게임\s*전용|gaming|e-?sports/i;

/** 상품 하나를 콕 집은 이름 («Buds3 Pro», «G304», «갤럭시 S26 울트라»). «16GB 노트북» · «27인치 모니터» 는 아니다. */
const SPEC = /\d+(?:\.\d+)?\s*(?:gb|tb|기가|테라|인치|형|kg|g|그램|ml|l|리터|w|와트|hz|헤르츠|mah|cm|mm|세대|매|개입?|팩|롤|구|인용|평|단계)(?![a-z가-힣]*\d)/gi;
const MODEL = /[a-z]{1,8}[-\s]?\d{1,5}[a-z]{0,3}\d*|(?:버즈|아이폰|에어팟\s*(?:프로|맥스)?|아이패드(?:\s*(?:프로|에어|미니))?|그램|워치(?:\s*울트라)?|플립|폴드|갤럭시\s*[북탭]|픽셀|스위치|플레이스테이션|플스|모멘텀|리전|퀘스트)\s*\d+/i;
/** «에어팟 프로 3세대» 의 세대는 모델이고, «13세대 i5» 의 세대는 부품이다. */
const GENERATION = /(?:에어팟|아이패드|펜슬|키보드\s*폴리오|에코|킨들)[^\d]{0,6}\d+\s*세대/;
const namesModel = text => {
  const s = String(text || '').normalize('NFKC');
  return GENERATION.test(s) || MODEL.test(s.replace(SPEC, ' '));
};

/* ── 이미 보여 준 상품 ─────────────────────────────────────────── */

const NOT_THIS = /(?:이거|이것|그거|그것|저거|(?:이|그|저)\s*(?:제품|상품|모델)|방금\s*(?:거|것)|추천(?:한|해\s*준)\s*(?:거|것))\s*(?:은|는)?\s*말고/;
const ANOTHER = /다른\s*(?:거|것|걸|건|상품|제품|모델|후보|브랜드)|또\s*(?:없|다른)|말고\s*(?:또|더)/;
/** 새 후보를 찾는 말 — 화면에 상품이 있어도 다시 찾아야 한다. */
const FIND_MORE = /비슷한\s*(?:거|것|걸|건|상품|제품|모델)|더\s*(?:보여|추천|찾)/;

const SIMILAR = /비슷한\s*(?:거|것|걸|건|상품|제품|모델)/;

const asksSimilar = q => SIMILAR.test(String(q || ''));

/** 상품 제목 → 그 종류를 찾는 검색어. «필립스 무선 … 블루투스 이어폰» → «무선 이어폰». 종류를 모르면 ''. */
const KIND_WITH = /무선|유선|로봇|기계식|게이밍|캡슐|초음파|가열식|휴대용|접이식|전동|미니|대용량/;
function kindOf(title) {
  let nouns = [];
  try { nouns = require('./_convstate').categoryNounsOf(String(title || '')) || []; } catch (_) { return ''; }
  if (!nouns.length) return '';
  const with_ = (String(title).match(new RegExp(KIND_WITH.source, 'g')) || []).filter(w => !nouns[0].includes(w))[0];
  return `${with_ ? with_ + ' ' : ''}${nouns[0]}`;
}

/** «무선 이어폰» 을 찾는데 제목에 «유선» 만 적힌 상품 (또는 그 반대). */
function opposite(query, title) {
  const q = String(query || ''), t = String(title || '');
  const cord = /유선/.test(t) && !/무선/.test(t), free = /무선/.test(t) && !/유선/.test(t);
  return /무선/.test(q) && !/유선/.test(q) ? cord : /유선/.test(q) && !/무선/.test(q) ? free : false;
}

/** 방금 본 상품은 빼고 찾는 말. «비슷한 거랑 비교해줘» 는 그 상품도 함께 봐야 한다. */
const skipsShown = q => { const s = String(q || ''); return NOT_THIS.test(s) || ANOTHER.test(s) || (SIMILAR.test(s) && !/비교/.test(s)); };
const wantsMore = q => skipsShown(q) || FIND_MORE.test(String(q || '')) || asksCheaper(q);

/* ── 지금 사기 좋은 것 찾기 ────────────────────────────────────── */

/** «지금 살 만한 거 추천해줘» · «오늘 싸게 나온 노트북 있어?» · «핫딜». 상품 하나를 두고 «지금 사도 되는 거야?» 라고 묻는 말은 아니다. */
const BUYABLE_RE = /살\s*만한|뭐\s*(?:사면|살까|사지|사는\s*게)|(?:지금|오늘|요즘|요새|당장|이번\s*주)\s*(?:에|은|엔)?\s*(?:바로\s*)?(?:사(?:도|면|기)\s*(?:되는|돼는|좋은|괜찮은|딱\s*좋은)|살\s*만한|싸게\s*(?:나온|파는|살|팔)|싼|저렴한|저렴하게|할인|세일|내려간|내린|떨어진)|핫\s*딜|특가|떨이|세일\s*(?:중|하는)|할인\s*(?:중|하는)|(?:가격|값)(?:이|도)?\s*(?:많이\s*)?(?:내려간|내린|떨어진)\s*[가-힣A-Za-z]/;
const wantsBuyable = q => { const s = String(q || ''); return BUYABLE_RE.test(s) && !/(?:되는|좋은|괜찮은|만한)\s*(?:거|건|것|가격|값)?\s*(?:이?야|가|지|죠|예요|이에요|인가|맞)/.test(s) && !/(?:이거|그거|저거|이\s*(?:상품|제품))(?!\s*(?:말고|랑|하고))/.test(s); };

/*
 * 질문에서 찾는 상품 이름만 남긴다. 남는 게 없으면 ''.
 * 모델이 검색 계획을 세우지 못했을 때의 검색어, 그리고 «핫딜 노트북» 처럼 상품이 적혀 있는지 보는 데 쓴다.
 */
const MONEY_PHRASE = /\d[\d,.]*\s*(?:만\s*\d*\s*천?|천|백)?\s*원?\s*(?:대|이하|이내|이상|미만|안쪽|안에서?|안으로|까지|정도|쯤|초반|중반|후반|선)+(?:의|로|에서|에|은|는)?|\d[\d,.]*\s*(?:만\s*\d*\s*천?|천)?\s*원(?:짜리|으로|에|이면)?|\d+\s*만(?=\s|$)/g;
const ASK_WORD = /^(?:추천\S*|한번만?|이번엔|이번에는?|아까|방금|저번에?|지난번에?|말한|말했던|(?:골라|찾아|보여|알려|비교해|사려|살려|구매하|구입하|고르)\S*|(?:거|건|것|가격|값|얼마|뭐|어떤|비슷|비교)(?:이|인|한)?(?:야|가|지|죠|예요|에요|이에요|거|것|건)?|그중에?|이중에?|지금|오늘|요즘|요새|당장|바로|이번|이번주|주말|올해|혹시|그럼|그러면|그냥|좀|제발|나|내|나한테|제|저|저는|나는|이|그|저|이거|그거|저거|이것|그것|이중|그중|중|중에|둘|것들?|거|것|걸|건|게|제일|가장|젤|더|덜|싼|싸게|싸고|싼거|저렴한|저렴하게|저렴하고|비싼|좋은|좋고|괜찮은|무난한|쓸|쓸만한|살|살만한|만한|사도|사면|사기|되는|돼는|나온|나왔어|파는|가성비|인기|있는|있어|있나|있을까|있을까요|있어요|있나요|없어|없나|없을까|없나요|뭐|뭐가|뭐야|뭘|뭔가|무엇|어떤|어떤게|어떤거|어느|해|해줘|해주세요|해봐|줘|주세요|줄래|부탁|부탁해|얼마|얼마야|얼마예요|얼마에요|얼마나|얼마임|가격|값|최저가|시세|핫딜|특가|떨이|세일|세일중인|세일하는|할인|할인중인|할인하는|할인중|중인|하는|내려간|내린|떨어진|상품|제품|물건|아이템|사고|싶어|싶은데|싶어요|필요해|필요한데|구매|구입|구매하고|살까|살까요|사야|할까|할까요|돼|되나|되나요|될까|될까요|어때|어때요|좋을까|좋을까요|좋아|좋아요|나아|나을까|찾고|찾는|찾는데|찾아요|원해|원하는데|비교|비교해|비교해줘|예산|예산은|하나|몇|개|개만|들|수|곳|데|재고|건데|말까|얼마\S*|언제\S*|사는|사려는데|스펙|사양|후기|고민\S*|때|할|궁금\S*|어디\S*|싸|싸요|싸지|싼지|싼가요|판매가|확인\S*|링크|주소|처음|오래|최대|최소|있는데|좋겠\S*|면|정도\S*|이내\S*|필요\S*|새|새거|새것|새제품|본품|파나요|파는지|팔아\S*|안녕\S*|서사야?)$/;

function coreQuery(question) {
  let s = String(question || '').normalize('NFC');
  try { s = require('./_aiidentity').splitNegations(s).positive || s; } catch (_) { /* 원문 그대로 */ }
  s = s.replace(/핫\s*딜/g, '핫딜').replace(MONEY_PHRASE, ' ').replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/[?!~,"'“”‘’…()[\]]|\.(?!\d)|(?<!\d)\./g, ' ')
    // «실버로» · «256GB로» 의 «로» — «프로» 와 헷갈리지 않게 색과 용량 뒤에서만 뗀다.
    .replace(/(그레이|블랙|화이트|실버|골드|블루|핑크|레드|그린|퍼플|네이비|베이지|브라운|색|gb|tb|kg|기가|테라|인치)으?로(?=\s|$)/gi, '$1');
  const words = s.split(/\s+/).filter(Boolean)
    .map(w => (ASK_WORD.test(w) ? '' : w === '선물로' ? '선물' : w.replace(/(?:으로|에서|한테|에게|이나|이랑|랑|은|는|을|를|도|만|요)$/, m => (w.length - m.length >= 2 ? '' : m))))
    .filter(w => w && !ASK_WORD.test(w));
  return words.join(' ').slice(0, 60).trim();
}

/* ── 이름을 적어 물은 상품 ─────────────────────────────────────── */

const NOT_IT = /대신|대체|비슷|처럼|같은|급\b|보다|말고|빼고|제외|호환/;
const DEVICE = /에어팟|아이폰|갤럭시|버즈|아이패드|맥북|워치|그램|스위치/;

/** 앞에서 보여 준 상품을 이름으로 부른 자리 («필립스 거 지금 사도 돼?»). 하나로 좁혀지지 않으면 -1. */
function namedAmong(question, items) {
  if (NOT_IT.test(String(question || '')) || wantsMore(question)) return -1;
  const words = coreQuery(question).split(' ').map(flat).filter(w => w.length > 1);
  const hit = words.length ? (items || []).map((it, i) => ({ i, t: flat(it && it.title) })).filter(x => words.every(w => x.t.includes(w))) : [];
  return hit.length === 1 ? hit[0].i : -1;
}

/** 부른 이름을 지우고 «이거» 로 바꾼 질문 — 살 때만 물었는지 볼 때 쓴다. */
function withoutName(question) {
  let s = String(question || '');
  coreQuery(question).split(' ').filter(Boolean).forEach(w => {
    const at = s.indexOf(w);
    if (at >= 0) s = s.slice(0, at) + ' ' + s.slice(at + w.length).replace(/^(?:은|는|이|가|을|를|도|의|거|건|껀)(?=\s|$)/, '');
  });
  return ('이거 ' + s.replace(/(^|\s)(?:거|건|껀|것)(?:은|는|를|도)?(?=\s|$)/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** 이름에 이어 붙는 말 — 숫자·영문이 든 낱말, 등급과 종류. 여기서 끊기면 이름도 끝난다. */
const NAME_PART = /\d|^[a-z][a-z+\-]*$|^(?:프로|에어|맥스|울트라|플러스|미니|라이트|슬림|엣지|폴드|플립|워치|버즈|탭|북|무선|유선|블루투스|로봇|게이밍|기계식|자급제|세대)/i;

/** 글에 적힌 용량·크기 — [종류, 값]. 개수(30팩)는 묶음 표기가 제각각이라 보지 않는다. */
const UNIT = /(\d+(?:\.\d+)?)\s*(?:(gb|tb|kg|g|ml|l)(?![a-z0-9])|(기가|테라|리터|인용|인치))/gi;
function sizesIn(text) {
  return [...String(text || '').normalize('NFKC').toLowerCase().matchAll(UNIT)].map(([, n, a, b]) => {
    const v = Number(n), u = a || b;
    if (u === 'tb' || u === '테라') return ['저장', v * 1024];
    if (u === 'gb' || u === '기가') return [v >= 64 ? '저장' : '램', v];
    if (u === 'kg' || u === 'g') return ['무게', u === 'kg' ? v * 1000 : v];
    if (u === 'ml' || u === 'l' || u === '리터') return ['부피', u === 'ml' ? v : v * 1000];
    return [u, v];
  });
}

/** 물어본 용량·크기와 상품명을 견준다 — 0 같다(또는 묻지 않았다), 1 상품명에 안 적혔다, 2 다른 값만 적혔다 («2TB» 에 128GB). */
function optionGap(asked, title) {
  const has = sizesIn(title);
  const packs = [...String(title || '').matchAll(/(\d+)\s*(?:개입?|팩|병|포|봉|입|캔|세트|p(?![a-z]))/gi)].map(m => Number(m[1])).filter(n => n > 1);
  const same = (n, v) => Math.abs(n - v) <= v * 0.03;
  return sizesIn(asked).reduce((worst, [kind, v]) => {
    const own = has.filter(x => x[0] === kind).map(x => x[1]);
    // «100g 30팩» 은 3kg 이다.
    const hit = own.some(n => same(n, v) || packs.some((k, i) => same(n * k, v) || packs.some((j, x) => x > i && same(n * k * j, v))));
    return Math.max(worst, hit ? 0 : own.length ? 2 : 1);
  }, 0);
}

/** 말한 낱말 가운데 상품명에 없는 것의 수 — 같은 모델 여럿 중 «노이즈 캔슬링» 이 적힌 것을 앞에 두는 데 쓴다. */
const missing = (asked, title) => {
  const t = flat(title);
  return String(asked || '').split(/\s+/).filter(w => w && !t.includes(flat(w))).length;
};

/**
 * «화이트는 얼마야?» — 옵션만 바꿔 물은 말을 앞에서 이야기한 상품에 잇는다 («갤럭시 버즈3 프로 블랙» → «갤럭시 버즈3 프로 화이트»).
 * 색·용량·크기 말고 다른 말이 있으면 새 상품을 찾는 말이라 ''.
 */
function withOption(question, last) {
  const own = coreQuery(question);
  const base = String(last || '').trim();
  if (!own || !base) return '';
  const { colorsOf } = require('./_aiidentity');
  const kinds = w => [...(colorsOf(w).size ? ['색'] : []), ...sizesIn(w).map(x => x[0])];
  const words = own.split(' ');
  if (!words.every(w => kinds(w).length)) return '';
  const changed = new Set(words.flatMap(kinds));
  return base.split(/\s+/).filter(w => !kinds(w).some(k => changed.has(k))).concat(words).join(' ').slice(0, 60);
}

/** 묻지 않은 등급이 상품명에 붙었나 — «갤럭시 S25» 에 S25 울트라, «아이폰16 프로» 에 프로 맥스는 값이 다른 상품이다. */
const GRADES = ['울트라|ultra', '플러스|plus', '맥스|max', '프로|pro', '미니|mini', '엣지|edge', '라이트|lite', '에어|air', 'fe'];
function extraGrade(asked, title) {
  // «인텔 울트라7» 은 등급이 아니라 부품이다.
  const plain = s => String(s || '').normalize('NFKC').replace(/(?:인텔|코어|intel|core)\s*(?:울트라|ultra)/gi, ' ').replace(/(\d)\+/g, '$1 플러스 ');
  const has = (re, s) => new RegExp('(?:^|[\\s\\d(])(?:' + re + ')(?=[\\s)]|$)', 'i').test(plain(s));
  // 묻는 말은 붙여 쓴다 («에어팟프로3», «맥북에어», «iPhone17ProMax») — 낱말 경계를 따지지 않는다.
  return GRADES.some(g => has(g, title) && !new RegExp(g, 'i').test(plain(asked)));
}

/** 질문 속 군말을 뺀 상품 이름 («엄마가 쓰실 건데 다이슨 청소기» → «다이슨 청소기»). at = 브랜드나 모델이 적힌 자리. */
function nameIn(words, at, AIID) {
  const part = w => NAME_PART.test(w) || AIID.categoryNounOf(w);
  let from = at, to = at + 1;
  while (from > 0 && (AIID.namesBrand(words[from - 1]) || /^(?:프로|에어|맥스|워치|버즈|탭)$|^[a-z]+$/i.test(words[from - 1]))) from--;
  // 브랜드 바로 뒤의 낱말은 모르는 말이라도 제품 이름이다 («다이슨 에어랩»).
  if (to < words.length && !/\d/.test(words[at]) && !part(words[to])) to++;
  while (to < words.length && part(words[to])) to++;
  return words.slice(from, to).join(' ').replace(/[^가-힣A-Za-z0-9 .+\-/&]/g, '').trim();
}

/**
 * 브랜드나 모델을 콕 집어 물었을 때 — 그 상품인지 가리는 함수. 집어 말한 것이 없으면 null.
 *
 * «갤럭시 S30 플러스 얼마야?» 에 S25 플러스 값으로 답하면, 사람은 그것을 S30 의 값으로 읽는다.
 * 식별 계약이 «다르다» 고 하고, 그 이름이 제목 어디에도 없을 때만 아니라고 한다 — 있는 상품을
 * 없다고 말하는 쪽이 더 나쁘다 (실제 제목 1,795개로 잰 값: 브랜드 0/523, 모델 2/261 — 그 2개는 태블릿 케이스라 맞는 말이다).
 * @returns {{label:string, model:boolean, rest:string, is:(title:string)=>boolean, gap:(title:string)=>number}|null}
 *   model = 브랜드가 아니라 모델까지 말했나, rest = 이름 말고 더 말한 것 («방수 되는»), gap = 용량·크기가 다른가 (optionGap)
 */
function wanted(question, titles) {
  const asked = coreQuery(question);
  if (!asked || asked.length > 40 || NOT_IT.test(String(question || ''))) return null;
  try {
    const AIID = require('./_aiidentity');
    const c = AIID.buildContract({ query: asked, userText: asked, titles: titles || [] });
    // 부품 이름(i7 · RTX4060)은 상품 하나를 가리키지 않는다. 글자와 숫자가 섞인 것(M3 · S30)이 있으면 그것으로만 본다.
    const model = (namesModel(asked) ? c.anchors || [] : []).filter(k => !/^(?:i\d|r\d|(?:rtx|gtx|rx)\d+|ddr\d)$/i.test(k));
    const strong = model.filter(k => /[a-z]/i.test(k) && /\d/.test(k));
    // 브랜드는 회사 이름으로 적었을 때만 («아이폰 충전기» 는 애플 충전기를 달라는 말이 아니다). 별칭과 제품 계열은 사전을 쓴다.
    const B = require('./_ai-v32-brands');
    const maker = asked.split(' ').map(w => flat(w).replace(/(.)전자$/, '$1'));
    const entry = B.BRANDS.find(([, company]) => company.some(a => maker.includes(flat(a))));
    const keys = strong.length ? strong : model.length ? model : entry ? [entry[0]] : c.brand ? [c.brand] : [];
    if (!keys.length) return null;
    const words = asked.split(' ');
    const bareWord = w => flat(w).replace(/-/g, '');
    const label = nameIn(words, Math.max(0, model.length ? words.findIndex(w => keys.some(k => bareWord(w).includes(bareWord(k))))
      : entry ? maker.findIndex(w => entry[1].some(a => flat(a) === w)) : words.findIndex(w => bareWord(w).includes(bareWord(keys[0])))), AIID);
    if (!label) return null;
    const CS = require('./_convstate');
    const kinds = CS.categoryNounsOf(asked);
    const others = title => { const own = CS.categoryNounsOf(title); return own.length > 0 && !kinds.some(k => own.includes(k) || String(title).includes(k)); };
    const size = (asked.match(UNIT) || []).filter(x => !flat(label).includes(flat(x)));
    const colour = words.filter(w => AIID.colorsOf(w).size && !label.includes(w));
    const seen = new Map();
    const whyNot = title => {
      const t = String(title || '');
      if (!seen.has(t)) seen.set(t, AIID.verdict(c, { title: t }).reasons.map(r => String(r.kind || '')));
      return seen.get(t);
    };
    // 질문에 적은 그대로 부른다 («2TB» 를 «2tb» 로 바꿔 적지 않는다).
    const typed = w => (new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').exec(String(question).normalize('NFC')) || [w])[0];
    const of = { label: [label, ...size, ...colour].join(' ').split(' ').map(typed).join(' '), model: model.length > 0, gap: title => {
      const gap = optionGap(asked, title);
      // 색을 말했는데 상품명에 다른 색만 적혀 있다.
      if (colour.length && whyNot(title).includes('color')) return 2;
      // 크기를 물었는데 상품명에 크기도 없고 종류마저 다르다 («쿠쿠 100인용 밥솥» 에 쿠쿠 에어프라이어).
      return gap === 1 && kinds.length && others(title) ? 2 : gap;
    },
      rest: words.filter(w => !label.includes(w.replace(/[^가-힣A-Za-z0-9.+\-/&]/g, '')) && !size.includes(w) && !AIID.colorsOf(w).size).join(' ') };
    if (!model.length && entry) {
      const names = [...entry[1], ...Object.keys(entry[2] || {})].map(B.aliasRegex);
      return { ...of, is: title => names.some(re => re.test(String(title || '').normalize('NFKC'))) || named(entry[0], title) };
    }
    const bare = s => flat(s).replace(/-/g, '').replace(/플레이스테이션|플스/g, 'ps');
    const has = (k, title) => (/^\d+$/.test(k) ? new RegExp('(?:^|\\D)' + k + '(?:\\D|$)').test(title) : bare(title).includes(bare(k)) || (!model.length && named(k, title)));
    const device = model.length > 0 && DEVICE.test(asked) && !FOR_OTHERS.test(asked);
    return { ...of, is: title => {
      const why = whyNot(title);
      // «에어팟 프로 3 케이스» 는 에어팟 프로 3 이 아니다.
      if (device && why.includes('type') && FOR_OTHERS.test(String(title || ''))) return false;
      return !why.some(k => /^(?:brand|model|family)$/.test(k)) || keys.some(k => has(k, String(title || '')));
    } };
  } catch (_) { return null; }
}

module.exports = { namedAmong, withoutName, wanted, optionGap, missing, extraGrade, withOption, avoidList, exclusion, budgetOf, inBudget, asksCheaper, asksSimilar, skipsShown, wantsMore, wantsBuyable, coreQuery, kindOf, opposite, namesModel, GAMING, priceOf, _internal: { named, literal } };
