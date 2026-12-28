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
/* 갈아 끼우는 물건 — «다이슨 필터» 를 찾으면 다이슨이 만든 것이 아니라 다이슨에 맞는 것이면 된다. */
const SPARE = /필터|먼지\s*봉투|더스트백|브러[시쉬]|면도날|날망|칫솔모|소모품|부품|헤드(?!\s*[폰셋]|라이트|레스)|리모컨|걸레|빨대|뚜껑|리필|배터리|어댑터/;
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
const FREE = /(?<![\d,.])0\s*원\s*(?:으로|에(?![가-힣])|짜리|이하|이내|까지)|공짜로/;
function budgetOf(constraints, plan, o) {
  const c = constraints || {};
  const p = plan || {};
  let max = 0, min = 0;
  if (!c.conflict && (c.budgetMax || c.budgetMin)) { max = c.budgetMax || 0; min = c.budgetMin || 0; }
  else if ((p.maxPrice || p.minPrice) && (!o.known || MONEY_TALK.test(o.question || ''))) { max = p.maxPrice || 0; min = p.minPrice || 0; }
  // «0원으로» · «공짜로» 도 예산이다.
  if (!max && FREE.test(o.question || '')) max = 1;
  if (o.than > 1 && asksCheaper(o.question)) {
    max = max ? Math.min(max, o.than - 1) : o.than - 1;
    if (min >= max) min = 0;
  }
  // 단서 없는 금액(«예산 31만원»)에는 읽는 쪽이 10% 여유를 붙여 둔다. cap = 정말 말한 금액 — 그 안에 있는 것이 먼저다.
  const said = c.budgetSaid || 0;
  return { max, min, any: !!(max || min), cap: !min && said && said < max && max <= said * 1.1 + 1 ? said : 0 };
}

function inBudget(it, b) {
  const p = priceOf(it);
  return !b || ((!b.max || (p > 0 && p <= b.max)) && (!b.min || p >= b.min));
}

const GAMING = /게이밍|게임\s*전용|gaming|e-?sports/i;

/** 상품 하나를 콕 집은 이름 («Buds3 Pro», «G304», «갤럭시 S26 울트라»). «16GB 노트북» · «27인치 모니터» 는 아니다. */
const SPEC = /\d+(?:\.\d+)?\s*(?:gb|tb|기가|테라|인치|형|kg|g|그램|ml|l|리터|w|와트|hz|헤르츠|mah|cm|mm|세대|매|개입?|팩|롤|구|인용|평|단계)(?![a-z가-힣]*\d)/gi;
const MODEL = /[a-z]{1,8}[-\s]?\d{1,5}[a-z]{0,3}\d*|(?:버즈|아이폰|에어팟\s*(?:프로|맥스)?|아이패드(?:\s*(?:프로|에어|미니))?|그램|워치(?:\s*울트라)?|플립|폴드|갤럭시\s*[북탭]|픽셀|스위치|플레이스테이션|플스|모멘텀|리전|퀘스트|시리즈)\s*\d+/i;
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
const BETTER = /(?:더|좀)\s*(?:좋|나은|괜찮|가벼|가볍|조용|예쁜|이쁜|고급|최신|센|강한|편한)[가-힣]{0,3}\s*(?:거|것|건|걸|상품|제품|모델)/;
/** 앞에서 본 것이 아닌 상품을 찾는 말 («비슷한 거» · «다른 브랜드는?» · «더 좋은 거 없어?») — 검색어에 앞 상품의 이름이 남아 있어도 그 이름만 찾는 말이 아니다. */
const wantsOther = q => { const s = String(q || ''); return (skipsShown(s) || SIMILAR.test(s) || BETTER.test(s)) && !/같은\s*(?:회사|브랜드|메이커)/.test(s); };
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
const ASK_WORD = /^(?:추천\S*|한번만?|이번엔|이번에는?|아까|방금|저번에?|지난번에?|말한|말했던|(?:골라|찾아|보여|알려|비교해|사려|살려|구매하|구입하|고르)\S*|(?:거|건|것|가격|값|얼마|뭐|어떤|비슷|비교)(?:이|인|한)?(?:야|가|지|죠|예요|에요|이에요|거|것|건)?|그중에?|이중에?|지금|오늘|요즘|요새|당장|바로|이번|이번주|주말|올해|혹시|그럼|그러면|그냥|좀|제발|나|내|나한테|제|저|저는|나는|이|그|저|이거|그거|저거|이것|그것|이중|그중|중|중에|둘|것들?|거|것|걸|건|게|제일|가장|젤|더|덜|싼|싸게|싸고|싼거|저렴한|저렴하게|저렴하고|비싼|좋은|좋고|괜찮은|무난한|쓸|쓸만한|살|살만한|만한|사도|사면|사기|되는|돼는|나온|나왔어|파는|가성비|인기|있는|있어|있나|있을까|있을까요|있어요|있나요|없어|없나|없을까|없나요|뭐|뭐가|뭐야|뭘|뭔가|무엇|어떤|어떤게|어떤거|어느|해|해줘|해주세요|해봐|줘|주세요|줄래|부탁|부탁해|얼마|얼마야|얼마예요|얼마에요|얼마나|얼마임|가격|값|최저가|시세|핫딜|특가|떨이|세일|세일중인|세일하는|할인|할인중인|할인하는|할인중|중인|하는|내려간|내린|떨어진|상품|제품|물건|아이템|사고|싶어|싶은데|싶어요|필요해|필요한데|구매|구입|구매하고|살까|살까요|사야|할까|할까요|돼|되나|되나요|될까|될까요|어때|어때요|좋을까|좋을까요|좋아|좋아요|나아|나을까|찾고|찾는|찾는데|찾아요|원해|원하는데|비교|비교해|비교해줘|예산|예산은|하나|몇|개|개만|들|수|곳|데|재고|건데|말까|얼마\S*|언제\S*|사는|사려는데|스펙|사양|후기|고민\S*|때|할|궁금\S*|어디\S*|싸|싸요|싸지|싼지|싼가요|판매가|확인\S*|링크|주소|처음|오래|최대|최소|있는데|있으면|있음|있니|있냐|좋겠\S*|면|정도\S*|떴\S*|뜬|뜨면|나왔\S*|중이(?:야|에요|예요|냐|니|지|죠|던데|라던데|라는데)|중인(?:가|지|가요|거|건|게|데)|할인\S*|세일(?:중\S*|하\S*|해\S*|이\S*|가|로)|특가\S*|핫딜\S*|떨이\S*|최저가\S*|쿠폰\S*|먹이면|편|편이\S*|편인\S*|정보|소식|싸[질졌지]\S*|(?:내려갈|내렸|떨어질|떨어졌)\S*|블랙프라이데이\S*|블프\S*|이내\S*|필요\S*|새|새거|새것|새제품|본품|파나요|파는지|팔아\S*|안녕\S*|서사야?)$/;

/**
 * 빼 달라는 말을 뗀 질문 («중고 말고 아이폰 17» → «아이폰 17»). 뗄 것이 없거나 남는 것이 없으면 그대로.
 * 식별 규칙은 소문자로 바꾸고 «Q레보» 를 «q 레보» 로 떼어 적으므로, 같은 말이면 사용자가 적은 대로 돌려준다.
 */
function positiveOf(question) {
  const s = String(question || '');
  let p = '';
  try { p = require('./_aiidentity').splitNegations(s).positive || ''; } catch (_) { /* 원문 그대로 */ }
  if (!p || p === s) return s;
  const bare = x => flat(x).replace(/[^가-힣a-z0-9+]/g, ''), all = bare(p), alone = new Set(p.split(/\s+/).map(bare));
  const kept = s.split(/\s+/).filter(w => { const x = bare(w); return x.length > 1 ? all.includes(x) : alone.has(x) && !!x; }).filter((w, i, a) => bare(w) !== bare(a[i - 1]));
  return bare(kept.join('')) === all ? kept.join(' ') : p;
}

/** 토씨처럼 끝나는 이름 — «닌텐도 스위치 3» 을 «닌텐 스위치 3» 으로 자르지 않는다. */
const ENDS_LIKE_TAIL = /^(?:(?:닌텐|아보카|콜로라|엘도라|토르나|코만|제주|울릉|강화|거제|해상|선명|난이|신선|정확|만족|(?:초|저)?고?농)도|(?:오토|헤르)만)$/;
function coreWords(question) {
  let s = positiveOf(String(question || '').normalize('NFC'));
  s = s.replace(/핫\s*딜/g, '핫딜').replace(MONEY_PHRASE, ' ').replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/[?!~,"'“”‘’…()[\]]|\.(?!\d)|(?<!\d)\./g, ' ')
    // «실버로» · «256GB로» 의 «로» — «프로» 와 헷갈리지 않게 색과 용량 뒤에서만 뗀다.
    .replace(/(그레이|블랙|화이트|실버|골드|블루|핑크|레드|그린|퍼플|네이비|베이지|브라운|색|gb|tb|kg|기가|테라|인치)으?로(?=\s|$)/gi, '$1');
  const words = s.split(/\s+/).filter(Boolean)
    .map(w => (ASK_WORD.test(w) ? '' : w === '선물로' ? '선물' : ENDS_LIKE_TAIL.test(w) ? w : w.replace(/(?:으로|에서|한테|에게|이나|이랑|랑|은|는|을|를|도|만|요)$/, m => (w.length - m.length >= 2 ? '' : m))))
    .filter(w => w && !ASK_WORD.test(w));
  return words;
}
const coreQuery = question => coreWords(question).join(' ').slice(0, 60).trim();

/** 이름 뒤에 붙는 말 («그램이» · «버즈3라는»). */
const TAIL = /^(?:이|가|의|이나|나|인데|이랑|랑|하고|이?라고?|이?라는|으로|로|은|는|을|를|도|만|까지|부터)$/;
const GRADE_WORD = /^(?:프로|맥스|울트라|플러스|미니|에어|라이트|엣지|클래식|pro|max|ultra|plus|mini|air|lite|edge|fe|se)$|^\d+\s*세대$/i;
/** 날짜와 횟수 («최근 30일») — 상품 이름이 아니다. */
const WHEN = /^\d+\s*(?:일|주일?|개월|년|달|번|명|시간|살|학년|월)/;
/**
 * 붙여 쓴 말을 검색어의 낱말대로 띄어 쓴다 («필립스에어프라이어5L추천해줘» + «필립스 에어프라이어 5L» → «필립스 에어프라이어 5L 추천해줘»).
 * 검색어의 낱말이 둘 이상 이어 붙은 말만 띄운다.
 */
function respell(question, queries) {
  const all = (queries || []).join(' ').split(/\s+/).filter(t => flat(t).length > 0).sort((x, y) => y.length - x.length);
  return String(question || '').normalize('NFC').split(/(\s+)/).map(word => {
    // «33만원밖에» 의 3 은 «오즈모 포켓 3» 의 3 이 아니다.
    if (word.length < 4 || /\d\s*(?:만|천|백|원)/.test(word) || all.some(t => flat(t) === flat(word))) return word;
    const left = all.slice(), starts = at => left.find(x => word.slice(at, at + x.length).toLowerCase() === x.toLowerCase());
    const parts = [];
    let rest = '', hits = 0;
    for (let i = 0; i < word.length;) {
      const t = starts(i);
      if (t) left.splice(left.indexOf(t), 1);
      // 숫자 가운데를 끊지 않는다 («1000mg» 의 «100»). «워치844mm» 는 «워치8 44mm» 다.
      const cuts = t && ((/\d$/.test(t) && /\d/.test(word[i + t.length] || '') && !starts(i + t.length)) || (/^\d/.test(t) && /\d$/.test(rest)));
      if (t && !cuts && (t.length > 1 || /\d/.test(t) || hits)) {
        if (rest) parts.push(rest);
        rest = '';
        parts.push(t);
        hits++;
        i += t.length;
      } else {
        if (t) left.push(t);
        rest += word[i++];
      }
    }
    if (rest) parts.push(rest);
    return hits > 1 ? parts.join(' ') : word;
  }).join('');
}

/**
 * 길게 쓴 말에서 찾는 상품의 이름만 남긴다 — 모델이 뽑은 검색어에 있는 낱말만 («부모님 선물로 그램 17 1TB 사드리려는데» → «그램 17 1TB»).
 * 검색어가 빠뜨린 회사·종류·색·용량·개수는 남긴다. 검색어가 모델 번호를 빠뜨렸거나 다르게 적었으면(«갤버즈3프로») 건드리지 않는다.
 * @param {boolean} [part]  question 이 비교 질문의 한쪽인가 — 검색어의 절반만 겹쳐도 된다
 * @returns {string|null} 덜어 낼 말이 없으면 '', 검색어와 겹치는 말이 없으면 null
 */
function aim(question, queries, part) {
  const spaced = respell(question, queries), words = coreWords(spaced);
  const lines = (queries || []).map(q => String(q || '')).filter(q => q.trim()), all = lines.join(' ');
  if (!words.length || !lines.length) return null;
  const AIID = require('./_aiidentity'), B = require('./_ai-v32-brands'), { categoryNounsOf } = require('./_convstate');
  const tokens = all.split(/\s+/).map(flat).filter(Boolean), joined = flat(all);
  const maker = w => { const x = flat(w).replace(/(.)전자$/, '$1'); return !!x && (AIID.namesBrand(w) || knownLine(w) || MAKERS.some(names => names.some(a => flat(a) === x)) || B.BRANDS.some(([, company]) => company.some(a => flat(a) === x))); };
  const told = w => { const x = flat(w); return /^\d+$/.test(x) ? new RegExp('(?<!\\d)' + x + '(?!\\d)').test(all) : x.length > 1 ? joined.includes(x) : tokens.includes(x); };
  const kept = words.map(w => {
    if (told(w)) return w;
    const stem = tokens.filter(t => t.length > 1 && flat(w).startsWith(t) && TAIL.test(flat(w).slice(t.length))).sort((a, b) => b.length - a.length)[0];
    return stem ? w.slice(0, stem.length) : '';
  });
  const share = q => kept.filter(w => w && flat(q).includes(flat(w))).reduce((n, w) => n + flat(w).length, 0) / flat(q).length;
  if (!lines.some(q => share(q) >= (part ? 0.01 : 0.5))) return kept.some(Boolean) ? '' : null;
  const sized = new Set(sizesIn(all).map(x => x[0])), coloured = coloursOf(all).size > 0, counted = countsIn(all).length > 0, branded = all.split(/\s+/).some(maker), sorted = categoryNounsOf(all).length > 0;
  for (let i = words.length - 1; i >= 0; i--) if (!kept[i] && maker(words[i]) && (kept[i + 1] || !branded)) kept[i] = words[i];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (kept[i]) continue;
    if (sizesIn(w).length) { if (sizesIn(w).some(x => !sized.has(x[0]))) kept[i] = w; }
    else if (coloursOf(w).size) { if (!coloured) kept[i] = w; }
    else if (GRADE_WORD.test(w)) { if (kept[i - 1]) kept[i] = w; }
    else if (countsIn(w).length) { if (!counted) kept[i] = w; }
    else if (SPARE.test(w) || FOR_OTHERS.test(w)) { if (!SPARE.test(all) && !FOR_OTHERS.test(all)) kept[i] = w; }
    else if (categoryNounsOf(w).length) { if (!sorted) kept[i] = w; }
    else if (/\d/.test(w) && !WHEN.test(w) && (!namesModel(all) || w.match(/\d+/g).some(n => new RegExp('(?<!\\d)' + n + '(?!\\d)').test(all)))) return '';
  }
  if (spaced === String(question || '').normalize('NFC') && kept.every((w, i) => w === words[i])) return '';
  return kept.filter((w, i, a) => w && !a.slice(0, i).some(x => flat(x) === flat(w))).join(' ').slice(0, 60).trim();
}

/**
 * 이어서 묻는 말에 앞 상품의 이름을 잇는다 («코카콜라 제로 350ml» 뒤의 «24캔은?» → «코카콜라 제로 350ml 24캔», «아이폰 17» 뒤의 «케이스는?» → «아이폰 17 케이스»).
 * 모델의 검색어가 앞 상품의 낱말을 이어받았을 때만 — «그럼 노트북은?» 은 새 이야기다. 이어받지 않았으면 ''.
 */
function carry(question, last, queries) {
  const list = (queries || []).map(q => String(q || '').trim()).filter(Boolean);
  if (list.length !== 1 || !String(last || '').trim()) return '';
  const own = coreWords(respell(question, list)), before = coreWords(respell(last, list)), tokens = coreWords(list[0]);
  const holds = (words, w) => words.some(x => flat(x) === flat(w));
  if (!own.length || !tokens.some(t => holds(before, t) && !holds(own, t))) return '';
  // «다른 거 보여줘» 는 앞 상품을 찾는 말이 아니다. «그거 말고 삼성 거는?» 은 «삼성 이어폰» 을 찾는 말이다.
  if (wantsOther(question) && !own.some(w => holds(tokens, w))) return '';
  const kept = tokens.filter(t => holds(own, t) || holds(before, t));
  // 검색어가 빠뜨린 색·용량·개수. 앞에서 말한 것은 이번에 옵션만 말했을 때 이어 간다.
  const slots = w => [...(coloursOf(w).size ? ['색'] : []), ...(sizesIn(w).length ? sizesIn(w).map(x => x[0]) : countsIn(w).length ? ['개수'] : [])];
  const full = new Set(kept.flatMap(slots));
  for (const w of own.concat(own.every(x => slots(x).length) ? before : [])) {
    if (!slots(w).length || slots(w).some(k => full.has(k))) continue;
    kept.push(w);
    slots(w).forEach(k => full.add(k));
  }
  return kept.join(' ').slice(0, 60).trim();
}

/* ── 이름을 적어 물은 상품 ─────────────────────────────────────── */

/** «생각보다 비싸» · «비싼 것 같은데» · «저 같은 학생» 은 다른 상품을 찾는 말이 아니다. */
const NOT_IT = new RegExp('대신|(?<!도)대체(?!로|\\s*(?:왜|뭐|무슨|얼마|어))|(?<!(?:가격|값)[이은도]?\\s*)비슷|(?<!(?:저|나|우리|저희|평소|예전|이|그)\\s*)처럼|(?<!(?:것|거|게|듯|저|나|우리|저희)\\s*)같은|급\\b'
  + '|(?<!생각|예상|기대|무엇|평소|정가|시세|최저가|평균|원래|예전|이전|전|작년|달|주|번|해|어제|인터넷|매장|마트|쿠팡|네이버|데|곳|때|값|가격|원|\\d만)보다|말고|빼고|제외|호환');
/**
 * 이름을 적었지만 그 상품을 찾는 말은 아닌가 («에어팟 대신» · «다이슨보다 싼»).
 * «중고 말고 아이폰 17» · «에어팟 프로 3 케이스 말고 본체» 는 아이폰 17 과 에어팟 프로 3 을 찾는 말이다 — 빼 달라고 한 것은 떼고 본다.
 */
function aside(question) {
  const s = String(question || '').replace(/호환\s*(?:용\s*)?(?=\S+\s*(?:말고|빼고|제외))/g, '');
  const rest = positiveOf(s);
  return NOT_IT.test(rest) || (rest !== s && ANOTHER.test(rest));
}

/** 같은 물건을 부르는 다른 이름 — 맞춰 볼 때만 한 이름으로 읽고, 화면에는 적힌 그대로 보인다. */
const SAME_NAME = [
  [/헤드\s*셋|(?<![a-z])head(?:set|phone)s?(?![a-z])/gi, '헤드폰'],
  [/이어\s*(?:버드|셋)|(?<![a-z])ear(?:bud|phone)s?(?![a-z])/gi, '이어폰'],
  [/텔레비[전젼]|티브이|티비/g, 'tv'],
  [/랩\s*탑|(?<![a-z])(?:laptop|notebook)(?![a-z])/gi, '노트북'],
  [/(?:휴대|핸드)\s*폰|휴대\s*전화|(?<![a-z])smartphones?(?![a-z])/gi, '스마트폰'],
  [/커피\s*포트|(?:전기|무선)\s*주전자/g, '전기포트'],
  [/파워\s*뱅크|휴대용\s*충전기(?=.*\d{4,5}\s*mah)/gi, '보조배터리'],
  [/액션\s*카메라/g, '액션캠'],
  [/썬(?=\s*(?:크림|스틱|블[록럭]|세럼|앰플|로션|쿠션))/g, '선'],
  // «아메리칸투어리스터» 캐리어와 «투어» 골프공은 여행 상품이 아니다.
  [/투어(?=리스터|링(?!크))|(?<=(?:골프|타이틀리스트|스릭슨|브리지스톤|캘러웨이|테일러메이드|볼빅)[^,]{0,40})투어|투어(?=[^,]{0,30}골프)/g, ' '],
  [/(?<![a-z])monitors?(?![a-z])/gi, '모니터'], [/(?<![a-z])keyboards?(?![a-z])/gi, '키보드'], [/(?<![a-z])speakers?(?![a-z])/gi, '스피커'], [/(?<![a-z])tablet(?![a-z])/gi, '태블릿']
];
const sameName = text => SAME_NAME.reduce((s, [re, to]) => s.replace(re, to), String(text || ''));
const kindsOf = text => require('./_convstate').categoryNounsOf(sameName(text));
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

/** 색 이름이 들어 있지만 색이 아닌 말 («모카골드» · «골드키위»). */
const NOT_COLOUR = /블랙\s*(?:박스|프라이\S*)|화이트\s*(?:보드|라벨)|모카\s*골드|골드\s*(?:키위|바(?![가-힣]))|실버\s*바(?![가-힣])|(?:레드|화이트)\s*와인|화이트\s*(?:닝|데이|초코|초콜릿|머스크)|그린\s*(?:티|빈|커피|주스)|핑크\s*(?:솔트|퐁)|오렌지\s*(?:주스|쥬스|즙)|블랙\s*(?:커피|라벨|핑크|헤드|베리)|레드\s*(?:불(?![가-힣])|향)|브라운관/gi;
const coloursOf = text => require('./_aiidentity').colorsOf(String(text || '').normalize('NFKC').replace(NOT_COLOUR, ' '));

/** 묶음 개수 — «24캔» · «350ml×24» · «5입 8봉». 세는 말은 가게마다 달라 숫자만 견준다. */
const COUNT = /(\d+)\s*(?:개입|개들이|매입|켤레|묶음|봉지|입(?![가-힣])|개(?![월년국인발사])|캔|봉(?![가-힣])|병(?![가-힣])|팩|롤(?!링|러|업)|매(?![가-힣])|정(?![가-힣])|알(?![가-힣])|포(?![가-힣])|권(?![가-힣])|구(?![가-힣])|ea(?![a-z])|p(?:cs)?(?![a-z0-9]))|[x×*]\s*(\d{1,3})(?![\d.]|\s*(?:cm|mm|m(?![a-z])|인치))/gi;
const countsIn = text => [...String(text || '').normalize('NFKC').matchAll(COUNT)].map(m => ({ n: Number(m[1] || m[2]), text: m[0].replace(/^[x×*]\s*/i, '').replace(/\s+/g, ''), at: m.index, end: m.index + m[0].length })).filter(x => x.n > 1);
/** 물어본 개수와 상품명을 견준다 — 0 같다(또는 묻지 않았다), 1 안 적혔다, 2 다른 개수만 적혔다. «5입 8봉» 은 40개다. */
function countGap(asked, title) {
  const want = countsIn(asked).map(x => x.n).filter(n => n > 2);
  if (!want.length) return 0;
  const found = countsIn(title);
  if (!found.length) return 1;
  // «70매 x 10팩, 70매, 10개» 처럼 같은 말을 되풀이한 것은 한 번만 센다. «10개입 x 10팩» 은 되풀이가 아니다.
  const has = found.filter((x, i) => { const twin = found.slice(0, i).reverse().find(y => y.n === x.n); return !twin || /^[\s,x×*]*$/i.test(String(title).normalize('NFKC').slice(twin.end, x.at)); }).map(x => x.n);
  const all = new Set(has);
  has.forEach((a, i) => has.slice(i + 1).forEach((b, k) => { all.add(a * b); has.slice(i + k + 2).forEach(c => all.add(a * b * c)); }));
  return want.every(n => all.has(n)) || all.has(want.reduce((a, b) => a * b, 1)) ? 0 : 2;
}
const countText = text => countsIn(text).reduce((m, x) => (!m || x.n > m.n ? x : m), null);

/** 이름에 이어 붙는 말 — 숫자·영문이 든 낱말, 등급과 종류. 여기서 끊기면 이름도 끝난다. */
const NAME_PART = /\d|^[a-z][a-z+\-]*$|^(?:프로|에어|맥스|울트라|플러스|미니|라이트|슬림|엣지|폴드|플립|워치|버즈|탭|북|무선|유선|블루투스|로봇|게이밍|기계식|자급제|세대)/i;

/** 글에 적힌 용량·크기 — [종류, 값]. 개수(30팩)는 묶음 표기가 제각각이라 보지 않는다. */
const UNIT = /(\d+(?:\.\d+)?)\s*(?:(gb|tb|mah|kg|g|ml|l|mm|cm)(?![a-z0-9])|(기가|테라|리터|인용|인치|단계))/gi;
/** 기저귀는 단계를 «대형» 처럼 적기도 한다. */
const DIAPER = /기저귀|하기스|팸퍼스|마미포코|보솜이|밴드형|팬티형/;
const STAGE = { 신생아: 1, 소형: 2, 중형: 3, 대형: 4, 특대형: 5, 점보형: 6 };
/** «3~4인용» 은 3인용이면서 4인용이고, «15.6형» 은 15.6인치다. */
const spread = text => String(text || '').normalize('NFKC').toLowerCase()
  .replace(/신생아|소형|중형|특대형|대형|점보형/g, (m, at, all) => (DIAPER.test(all) ? `${m} ${STAGE[m]}단계` : m))
  .replace(/(\d{1,2})\s*[~\-]\s*(\d{1,2})\s*인용?(?![가-힣])/g, (m, a, b) => (Number(b) > Number(a) && b - a < 9 ? Array.from({ length: b - a + 1 }, (_, i) => `${Number(a) + i}인용 `).join('') : m))
  .replace(/(\d{2}(?:\.\d)?)\s*형(?![가-힣])/g, '$1인치');
function sizesIn(text) {
  return [...spread(text).matchAll(UNIT)].map(([, n, a, b]) => {
    const v = Number(n), u = a || b;
    if (u === 'tb' || u === '테라') return ['저장', v * 1024];
    if (u === 'gb' || u === '기가') return [v >= 64 ? '저장' : '램', v];
    if (u === 'mah') return ['배터리', v];
    if (u === 'mm' || u === 'cm') return ['길이', u === 'cm' ? v * 10 : v];
    if (u === 'kg' || u === 'g') return ['무게', u === 'kg' ? v * 1000 : v];
    if (u === 'ml' || u === 'l' || u === '리터') return ['부피', u === 'ml' ? v : v * 1000];
    return [u, v];
  });
}

/** 상품명에 적힌 그 종류의 크기를 적힌 그대로 («256기가» · «10인용»). */
function sizeText(text, kind) {
  const src = String(text || '').normalize('NFKC');
  const hit = (src.match(UNIT) || []).find(x => { const own = sizesIn(x)[0]; return own && own[0] === kind; });
  const step = !hit && kind === '단계' && sizesIn(src).find(x => x[0] === kind);
  return hit ? hit.replace(/\s+/g, '').replace(/gb|tb/i, m => m.toUpperCase()) : step ? step[1] + '단계' : '';
}

/** 물어본 용량·크기와 상품명을 견준다 — 0 같다(또는 묻지 않았다), 1 상품명에 안 적혔다, 2 다른 값만 적혔다 («2TB» 에 128GB). */
function optionGap(asked, title) {
  const has = sizesIn(title);
  const packs = [...String(title || '').matchAll(/(\d+)\s*(?:개입?|팩|병|포|봉|입|캔|세트|p(?![a-z]))/gi)].map(m => Number(m[1])).filter(n => n > 1);
  // «그램 AI 16» 처럼 화면 크기는 숫자만 적기도 한다. «16GB» · «16세대» · «16.2» 의 16 은 아니다.
  const alone = v => new RegExp('(?:^|[\\s([/])' + v + '(?![\\d.,]|\\s*(?:' + COUNTED + '|gb|tb|mm|cm|mah|hz|세대|코어|구(?![가-힣])|병|캔|롤|봉|권|단(?![가-힣])|x\\s*\\d|원|만|%))', 'i').test(String(title || '').normalize('NFKC'));
  return sizesIn(asked).reduce((worst, [kind, v]) => {
    // 화면 크기는 반올림해 부른다 — «15인치 노트북» 은 15.6인치다.
    const near = kind === '무게' || kind === '부피' ? 0.1 : 0.03;
    const same = (n, x) => Math.abs(n - x) <= x * near || (kind === '인치' && Number.isInteger(x) && Math.floor(n) === x);
    const own = has.filter(x => x[0] === kind).map(x => x[1]);
    // «100g 30팩» 은 3kg 이다.
    const hit = own.some(n => same(n, v) || packs.some((k, i) => same(n * k, v) || packs.some((j, x) => x > i && same(n * k * j, v))));
    return Math.max(worst, hit || (kind === '인치' && !own.length && alone(v)) ? 0 : own.length ? 2 : 1);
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
  const kinds = w => [...(coloursOf(w).size ? ['색'] : []), ...sizesIn(w).map(x => x[0])];
  const words = own.split(' ');
  if (!words.every(w => kinds(w).length)) return '';
  const changed = new Set(words.flatMap(kinds));
  return base.split(/\s+/).filter(w => !kinds(w).some(k => changed.has(k))).concat(words).join(' ').slice(0, 60);
}

/** 묻지 않은 등급이 상품명에 붙었나 — «갤럭시 S25» 에 S25 울트라, «아이폰16 프로» 에 프로 맥스는 값이 다른 상품이다. */
const GRADES = ['울트라|ultra', '플러스|plus', '맥스|max', '프로|pro', '미니|mini', '엣지|edge', '라이트|lite', '에어|air', 'fe', '클래식|classic', '실드|shield',
  '(?<=\\d\\s?)(?:플레이|play)', '(?<=\\d\\s?)(?:ti|super)', '(?<=\\d\\s?)(?:액티브|active)(?!\\s*(?:노이즈|noise|anc))'];
function extraGrade(asked, title) {
  // «인텔 울트라7» · «A17 Pro» 는 등급이 아니라 부품이다.
  const plain = s => String(s || '').normalize('NFKC').replace(/(?:인텔|코어|intel|core)\s*(?:울트라|ultra)|(?<![a-z0-9])a\d{2}\s*(?:pro|프로)/gi, ' ').replace(/(\d)\+/g, '$1 플러스 ');
  const has = (re, s) => new RegExp('(?:^|[\\s\\d(])(?:' + re + ')(?=[\\s)+]|$)', 'i').test(plain(s));
  // «아이폰 17e» 는 17 이 아니다.
  const small = s => /(?:아이폰|iphone)\s*\d+\s?e(?![a-z0-9])/i.test(String(s || '').normalize('NFKC'));
  if (small(title) && !small(asked) && /아이폰|iphone/i.test(String(asked || ''))) return true;
  // 묻는 말은 붙여 쓴다 («에어팟프로3», «맥북에어», «iPhone17ProMax») — 낱말 경계를 따지지 않는다.
  return GRADES.some(g => has(g, title) && !new RegExp(g, 'i').test(plain(asked)));
}

/** 물어본 등급이 상품명에 없나 — «보스 QC 울트라» 에 QC 헤드폰. 색 이름(«라이트 그레이»)은 등급이 아니다. */
function lacksGrade(asked, title) {
  const a = String(asked || '').normalize('NFKC').replace(/라이트\s*(?:그레이|블루|핑크|퍼플|그린|브라운|베이지)/g, ' ').replace(/(\d)\+/g, '$1 플러스 ');
  const t = String(title || '').normalize('NFKC').replace(/(\d)\+/g, '$1 플러스 ');
  return GRADES.some(g => new RegExp('(?:^|[\\s\\d(])(?:' + g + ')(?=[\\s)+]|$)', 'i').test(a) && !new RegExp(g, 'i').test(t));
}

/** 사은품을 뺀 앞부분 — «미니12 카메라 + 파우치 + 앨범 세트» 의 본품은 맨 앞에 적힌다. */
const headOf = title => String(title || '').split(/\s\+(?=\s|[가-힣])/)[0];

/** 질문 속 군말을 뺀 상품 이름 («엄마가 쓰실 건데 다이슨 청소기» → «다이슨 청소기»). at = 브랜드나 모델이 적힌 자리. */
function nameIn(words, at, AIID) {
  const part = w => NAME_PART.test(w) || AIID.categoryNounOf(w);
  let from = at, to = at + 1;
  // 숫자만으로는 이름이 아니다 («닌텐도 스위치 3» 을 «「3」 상품은 찾지 못했어요» 라고 했다).
  if (/^\d+$/.test(words[at]) && from > 0) from--;
  const maker = w => AIID.namesBrand(w) || MAKERS.some(names => names.some(a => flat(a) === flat(w)));
  while (from > 0 && (maker(words[from - 1]) || knownLine(words[from - 1]) || /^(?:프로|에어|맥스|워치|버즈|탭)$|^[a-z]+$/i.test(words[from - 1]))) from--;
  // 브랜드 바로 뒤의 낱말은 모르는 말이라도 제품 이름이다 («다이슨 에어랩»).
  if (to < words.length && !/\d/.test(words[at]) && !part(words[to])) to++;
  while (to < words.length && part(words[to])) to++;
  return words.slice(from, to).join(' ').replace(/[^가-힣A-Za-z0-9 .+\-/&]/g, '').trim();
}

/**
 * 식별 규칙이 잘못 읽는 말을 고쳐 준다. 판정에만 쓰고 화면에는 원래 이름을 보인다 (실제 판매 글에서 모은 것).
 *   «LG 그램 프로» 는 붙이면 «그[램프]로» 가 되고, 애플워치의 «알루미늄 케이스» 는 시계 몸통이다.
 *   «알뜰폰 가능» 은 요금제를 판다는 말이 아니고, «수신기 미포함» 은 수신기를 판다는 말이 아니다.
 */
const PLAIN = [
  // «G304 X» 는 G304 가 아니라 G304X 다. «G304 x 2개» 는 아니다.
  [/(?<![a-z0-9])([a-z]{1,2}\d{2,3})\s+([xv])(?![a-z0-9]|\s*\d)/gi, '$1$2'],
  [/그램\s*프로/g, '그램 pro '],
  // «에어 줌 페가수스 41» 의 에어는 맥북 에어 같은 등급이 아니라 밑창 이름이다.
  [/에어\s*줌|줌\s*에어|air\s*zoom|zoom\s*air/gi, ' '],
  [/(?<=(?:애플\s*워치|apple\s*watch)(?:(?!호환|보호|커버|범퍼)[^,]){0,40})(?:알루미늄|티타늄|스테인리스(?:\s*스틸)?)\s*케이스/gi, ' '],
  [/(^|[^a-z])se\s+(\d)(?![\d.])/gi, '$1SE$2'],
  [/알뜰폰\s*(?:가능|호환|사용|겸용)?|(?:\+\s*)?유심\S*/g, ' '],
  [/(?:\[아이\]\s*|(^|[^a-z])[il1]\s+)p\s*hone/gi, '$1 아이폰'],
  [/[가-힣A-Za-z]+\s*(?:미\s*포함|별매|별도\s*구매)/g, ' '],
  // «호텔식 매트리스» · «스포츠 리조트 세트» 는 숙박 상품이 아니다.
  [/(?:호텔(?:식|급|용)?|리조트)(?!\s*(?:숙박|예약|이용권|패키지\s*여행))/g, ' '],
  [/(^|[^\d.])(64|128|256|512)\s*g(?![a-z0-9])/gi, '$1$2GB'],
  [/(^|[^\d.])([1248])\s*t(?![a-z0-9])/gi, '$1$2TB'],
  [/(?:플레이\s*스테이션|플스|play\s*station)\s*(?=\d)/gi, 'ps'],
  // «모니터암 + 클램프» 의 클램프는 램프가 아니다.
  [/클램프/g, 'clamp'],
  // «보조배터리 20000» 의 20000 은 용량이다. «보조배터리 20000 97,000원 이하» 도 그렇다. «20000원 이하» · «20000~30000원» 은 아니다.
  [/(보조\s*배터리[^\d]{0,12}?)(\d{4,5})(?!\d|\s*(?:mah|원|,|~|-\s*\d|에서|부터|이하|이상|미만|안|넘|정도|짜리|언더|까지))/gi, '$1$2mAh'],
  [/(?<![\d,])(\d{4,5})(\s+(?:[가-힣]+\s+)?보조\s*배터리)/g, '$1mAh$2'],
  // «GPS 피트니스 트래커» 는 피트가 아니라 시계 이야기다.
  [/피트니스(?:\s*트래커)?/g, ' '],
  // 색이 아닌 말 — 레드미는 빨간색이 아니고, 브라운은 면도기 회사이기도 하다.
  [/레드\s*미(?![가-힣])/g, 'redmi '],
  [/블루\s*라이트|블랙\s*프라이데이|레드\s*닷/g, ' '],
  [/브라운(?=\s*(?:시리즈|오랄비|실크|(?:전기\s*|남성\s*)?면도|체온계|귀\s*체온계|(?:핸드\s*)?블렌더|제모기|멀티\s*그루머))/g, 'BRAUN']
];
const plain = text => PLAIN.reduce((s, [re, to]) => s.replace(re, to), String(text || '').normalize('NFKC')).replace(LATIN_MAKER, (m, en) => LATIN_NAMES.get(en.toLowerCase()) + ' ');
/**
 * 상품 이름을 질문에 맞춰 읽는 함수.
 *   몇 세대인지 말하지 않은 «애플워치 SE» 에는 «SE 2세대» 도 «SE3» 도 맞다.
 *   «2채널 블랙박스 … WIFI동글» 의 동글은 덤이다 (동글을 물었을 때는 빼고).
 */
function reader(asked) {
  const q = String(asked || ''), anySE = /(?:^|[^a-z])se(?![a-z0-9])/i.test(q), dongle = /동글/.test(q);
  return title => {
    const t = dongle ? plain(title) : plain(title).replace(/(?:wi-?fi|와이파이|gps)\s*동글/gi, ' ');
    return anySE ? t.replace(/SE(?=\d)/gi, 'SE ') : t;
  };
}

/** 숫자 하나로 된 모델(«아이폰 17» · «버즈 6») — 앞에 붙은 이름과 함께 적혀 있어야 그 모델이다. «6개» · «V6.0» · «17e» 는 아니다. */
const SERIES = [['아이폰', 'iphone'], ['버즈', 'buds'], ['에어팟', 'airpods'], ['아이패드', 'ipad'], ['갤럭시', 'galaxy'], ['워치', 'watch'], ['스위치', 'switch'],
  ['플립', 'flip'], ['폴드', 'fold'], ['그램', 'gram'], ['픽셀', 'pixel'], ['맥북', 'macbook'], ['탭', 'tab'], ['에어', 'air'], ['프로', 'pro'], ['맥스', 'max'], ['미니', 'mini'], ['북', 'book'],
  ['히어로', 'hero'], ['스탠바이미', 'stanbyme'], ['퀘스트', 'quest'], ['포켓', 'pocket'], ['조던', 'jordan'], ['포스', 'force'], ['스테이션', 'station'], ['시리즈', 'series'], ['모멘텀', 'momentum'], ['리전', 'legion'], ['젠북', 'zenbook']];
/** 숫자 뒤에 오면 모델이 아니라 세는 말. «스탠바이미2 일렉» · «버즈3 매트블랙» 은 아니다. */
const COUNTED = '(?:개월|개입|매입|종세트|개세트|시간|인용|단계|평형|년형|년식|인치|(?:개|매|입|팩|종|평|년|월|일|세|살)(?![가-힣])|w(?![a-z])|kg|g(?![a-z])|ml|l(?![a-z]))';
const SCREEN = /아이패드|ipad|맥북|macbook|그램|gram|갤럭시\s*북|갤럭시\s*탭/i;
function numbered(key, asked, title) {
  if (SCREEN.test(asked)) title = title.replace(/(\d)\s*(?:인치|형)/g, '$1 ');
  if (!new RegExp('(?:^|[^\\d.])' + key + '(?![\\d]|\\.\\d|[a-z](?![a-z0-9])|\\s*' + COUNTED + ')', 'i').test(title)) return false;
  const before = (new RegExp('([가-힣A-Za-z]+)\\s*' + key + '(?!\\d)').exec(asked) || [])[1];
  if (!before) return true;
  const pair = SERIES.find(([ko, en]) => before.endsWith(ko) || before.toLowerCase().endsWith(en));
  const t = flat(title);
  // «갤럭시북6 프로 … 울트라5» 의 5 는 북5 가 아니다 — 이름 바로 뒤에 다른 숫자가 있으면 그 숫자가 모델이다.
  const beside = (pair || [flat(before)]).flatMap(n => [...title.matchAll(new RegExp([...n].join('\\s*') + '\\s*\\(?(\\d+)', 'gi'))].map(m => m[1])).filter(n => !/^20[12]\d$/.test(n));
  if (beside.length && !beside.includes(key)) return false;
  // «이어버즈 2» 는 «버즈2» 가 아니다.
  return pair ? pair.some(n => (/^(?:버즈|buds)$/.test(n) ? /(?<!이어)버즈|(?<!ear)buds/.test(t) : t.includes(n))) : t.includes(flat(before));
}

/** 식별 사전에 없는 이름난 회사 — [한글, 영문]. 상품 이름에는 영문으로만 적히기도 한다 («Stanley 퀜처»). */
const MAKERS = [['네스프레소', 'nespresso'], ['네스카페', 'nescafe'], ['닌자', 'ninja'], ['테팔', 'tefal'], ['타이거', 'tiger'], ['조지루시', 'zojirushi'], ['락앤락', 'locknlock'], ['스탠리', 'stanley'],
  ['모나리자'], ['크리넥스', 'kleenex'], ['깨끗한나라'], ['테일러메이드', 'taylormade'], ['타이틀리스트', 'titleist'], ['내셔널지오그래픽', 'national geographic'], ['한경희'], ['신일'], ['드롱기', 'delonghi'], ['BRAUN', '브라운'],
  ['오랄비', 'oral-b'], ['소니케어', 'sonicare'], ['소닉케어', 'sonicare'], ['질레트', 'gillette'], ['세타필', 'cetaphil'], ['닥터지', 'dr.g'], ['라네즈', 'laneige'], ['이니스프리', 'innisfree'], ['햇반'], ['비비고', 'bibigo'], ['오뚜기'], ['풀무원'],
  ['코카콜라', 'coca-cola'], ['레고', 'lego'], ['닌텐도', 'nintendo'], ['캐논', 'canon'], ['쿠첸', 'cuchen'], ['휴롬', 'hurom'], ['파나소닉', 'panasonic'], ['일렉트로룩스', 'electrolux'], ['슈피겐', 'spigen'], ['벨킨', 'belkin'],
  ['몽벨', 'montbell'], ['코베아', 'kovea'], ['콜맨', 'coleman'], ['이케아', 'ikea'], ['한샘'], ['발뮤다', 'balmuda'], ['나이키', 'nike'], ['아디다스', 'adidas'], ['뉴발란스', 'new balance'], ['하기스', 'huggies'], ['팸퍼스', 'pampers'],
  ['농심', 'nongshim'], ['맥심', 'maxim'], ['삼양', 'samyang'], ['팔도'], ['오리온'], ['빙그레'], ['청정원'], ['하림'], ['삼다수'], ['에비앙', 'evian'], ['펩시', 'pepsi'], ['다우니', 'downy'], ['피죤'], ['샤프란'], ['퍼실', 'persil'], ['리큐'], ['유한킴벌리'],
  ['미쟝센'], ['케라시스', 'kerasys'], ['팬틴', 'pantene'], ['헤드앤숄더', 'head & shoulders'], ['설화수', 'sulwhasoo'], ['에스티로더', 'estee lauder'], ['랑콤', 'lancome'], ['키엘', "kiehl's"], ['이솝', 'aesop'], ['샤넬', 'chanel'], ['디올', 'dior'], ['클리오', 'clio'],
  ['롬앤', 'rom&nd'], ['토리든', 'torriden'], ['아누아', 'anua'], ['라운드랩', 'round lab'], ['에스트라', 'aestura'], ['피지오겔', 'physiogel'], ['일리윤', 'illiyoon'], ['바세린', 'vaseline'], ['코렐', 'corelle'], ['키친아트'], ['해피콜', 'happycall'], ['써모스', 'thermos'],
  ['시디즈', 'sidiz'], ['듀오백', 'duoback'], ['시몬스', 'simmons'], ['템퍼', 'tempur'], ['바디프랜드', 'bodyfriend'], ['세라젬', 'ceragem'], ['호카', 'hoka'], ['아식스', 'asics'], ['리복', 'reebok'], ['푸마', 'puma'], ['컨버스', 'converse'], ['반스', 'vans'], ['크록스', 'crocs'],
  ['노스페이스', 'the north face'], ['아크테릭스', "arc'teryx"], ['휠라', 'fila'], ['데상트', 'descente'], ['언더아머', 'under armour'], ['룰루레몬', 'lululemon'], ['젝시믹스', 'xexymix'], ['안다르', 'andar'], ['카시오', 'casio'], ['세이코', 'seiko'],
  ['후지필름', 'fujifilm'], ['니콘', 'nikon'], ['고프로', 'gopro'], ['인스타360', 'insta360'], ['DJI'], ['위니아', 'winia'], ['린나이', 'rinnai'], ['신지모루', 'sinjimoru'], ['유그린', 'ugreen'], ['베이스어스', 'baseus']];
/** 회사 이름 바로 뒤에 숫자가 오면(«Samsung 990 PRO» · «New Balance 990v6») 한글 이름으로 읽는다 — 회사와 숫자를 묶은 모델 이름으로 오해하지 않게. */
const LATIN_NAMES = new Map(MAKERS.concat(require('./_ai-v32-brands').BRANDS.map(b => b[1])).flatMap(names => { const ko = names.find(n => /^[가-힣]/.test(n)); return ko ? names.filter(n => /^[a-z]/i.test(n)).map(en => [en.toLowerCase(), ko]) : []; }));
const LATIN_MAKER = new RegExp('(?<![a-z0-9])(' + [...LATIN_NAMES.keys()].map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\s+(?=\\d)', 'gi');
/** 식별 규칙은 후보 이름의 첫 낱말을 보고 회사를 짐작한다 — 쓰는 곳·쓰는 사람은 회사가 아니다 («캠핑 의자»). */
const NOT_MAKER = /^(?:캠핑|여행|등산|낚시|골프|운동|사무|주방|욕실|거실|침실|차량|자동차|가정|업소|아기|유아|아동|신생아|어린이|키즈|남자|남성|여자|여성|학생|강아지|고양이|반려|겨울|여름|봄|가을|실내|실외|야외|국산|수입|신형|최신|대형|소형|중형|미니|대용량|휴대|접이|무선|유선|전기|자동|수동|스마트|원목|가죽|순면|블루투스|와이파이|(?:hdmi|usb|ssd|hdd|led|lcd|oled|qled|ips|uhd|fhd|qhd|\d+k|type|c타입|pd|gan|rgb|dp|lan|wi-?fi|nvme|sata|ddr\d?|ram|anc|tws|aux|bldc|gps|dc|ac|lte|5g|m\.?2)$)/i;

/** 회사 이름 없이도 상품 하나를 가리키는 이름 («갤럭시 링» 은 갤럭시와 링이 아니다). */
const PRODUCTS = [['갤럭시링', 'galaxyring'], ['갤럭시핏', 'galaxyfit'], ['애플펜슬', 'applepencil'], ['에어태그', 'airtag'], ['스마트태그', 'smarttag'], ['매직키보드', 'magickeyboard'], ['매직마우스', 'magicmouse'], ['홈팟', 'homepod'], ['스팀덱', 'steamdeck']];
/** 제품 이름의 한글·영문 짝 — 상품 이름에는 한쪽만 적히기도 한다 («비스포크» ↔ «BESPOKE»). */
const LINE_NAMES = [['큐레보', 'q레보', 'qrevo'], ['에어랩', 'airwrap'], ['슈퍼소닉', 'supersonic'], ['스타일러', 'styler'], ['스탠바이미', 'stanbyme'], ['덩크', 'dunk'], ['에어포스', 'airforce'], ['조던', 'jordan'], ['에어맥스', 'airmax'],
  ['페가수스', 'pegasus'], ['삼바', 'samba'], ['가젤', 'gazelle'], ['슈퍼스타', 'superstar'], ['스탠스미스', 'stansmith'], ['스피드캣', 'speedcat'], ['퀜처', 'quencher'], ['히어로', 'hero'], ['오즈모', '오스모', 'osmo'], ['인스탁스', 'instax'],
  ['qc', 'quietcomfort', '콰이어트컴포트'], ['오멘', 'omen'], ['빅터스', 'victus'], ['매직핸즈', 'magichands'], ['트롬', 'tromm'], ['디오스', 'dios'], ['휘센', 'whisen'], ['코드제로', 'cordzero'], ['시그니처', 'signature'], ['서피스', 'surface'], ['버티컬', 'vertical'],
  ['갤럭시', 'galaxy'], ['아이폰', 'iphone'], ['아이패드', 'ipad'], ['맥북', 'macbook'], ['에어팟', 'airpods'], ['맥미니', 'macmini'], ['아이맥', 'imac'],
  ['포르쉐', 'porsche'], ['페라리', 'ferrari'], ['람보르기니', 'lamborghini'], ['울트라부스트', 'ultraboost'], ['보메로', 'vomero'], ['코르테즈', 'cortez'], ['클리프톤', 'clifton'], ['본디', 'bondi']].concat(PRODUCTS, require('./_ai-v32-brands').LINES);
const knownLine = w => LINE_NAMES.some(names => names.includes(flat(w)));
function lineIn(line, title) {
  // «윤조에센스» 는 «윤조 6세대 에센스» 다.
  const w = flat(line), t = String(title || '').normalize('NFKC').toLowerCase().replace(/(?<=[가-힣]\s*)(?:\d+\s*세대|(?<=\s)뉴(?=\s)|리뉴얼)(?=\s*[가-힣])/g, ' ');
  // «갤럭시 링» 은 붙은 이름으로만 본다 («갤럭시워치 베젤링»).
  return (LINE_NAMES.find(names => names.includes(w)) || [w]).some(n => (/^[a-z]{1,3}$/.test(n) ? new RegExp('(?<![a-z0-9])' + n + '(?![a-z])').test(t) : flat(t).includes(n)));
}

/** «다이슨 에어랩» 의 에어랩처럼 회사 이름 바로 뒤에 온 제품 이름. 물건 종류나 꾸미는 말이면 ''. */
const NOT_LINE = /^(?:시계|화장품|옷|셔츠|티셔츠|바지|모자|양말|벨트|폰|제품|상품|신상|정품|세트|선물\S*|과자|음료|우유|치약|비누|로션|크림|선크림|샴푸|냄비|팬|후라이팬|그릇|물병|보온병|침대|소파|조명|스탠드|오븐|토스터|정수기|믹서기|다리미|고데기|칫솔|체중계|안마기|매트|이불|베개|러닝화|런닝화|구두|슬리퍼|샌들|레깅스|후드티?|바람막이|골프채|라켓|유모차|카시트|기저귀|분유|물티슈|장난감|인형|블록|잉크|토너|외장하드|메모리카드|유산균|비타민|홍삼|영양제|사료|간식|모래|드럼|통돌이|벽걸이|압력|열풍|초음파|스팀|보온|보냉|급속|고속|저소음|노이즈\S*|게이밍|인체공학|저당|유기농|프리미엄|고급|정속|인버터|빌트인|프리스탠딩|타워|일체|분리|양문|클래식|베이직|스탠다드|오리지널|스니커즈|단화|티비|핸드폰|휴대폰|스마트폰|데스크탑|컴퓨터|노트북|키보드|마우스|모니터|라면|생수|커피|원두|만두|피자|치킨|참치|닭가슴살|견과|과일|패딩|자켓|재킷|코트|점퍼|니트|가디건|맨투맨|원피스|치마|속옷|브라|팬티|잠옷|수건|가방|백팩|지갑|반지|목걸이|귀걸이|우산|텀블러|식탁|책상|의자|책장|커튼|쿠션|방석|카펫|텐트|타프|골프공|덤벨|요가매트|폼롤러|자전거|킥보드|마스크|마스크팩|팩|립스틱|쿠션팩트|파운데이션|향수|디퓨저|캔들|칼|도마|수저|접시|볼|제로)$|(?:한|은|는|된|용|형|식)$|..(?:기|화|제|복|솥|컵|등|대|함|통|장|지|채)$/;
/** 회사 이름 뒤에 흔히 오는 물건 이름 — 제품 이름이 아니라서, 상품 이름에 없어도 알리지 않는다 («크리넥스 휴지» 에 «화장지»). */
const GOODS = new RegExp('^(?:휴지|티슈|타월|면봉|가글|립밤|립스틱|마스카라|섀도우?|에센스|세럼|앰플|클렌징\\S*|바디\\S*|핸드크림|수분크림|향초|락스|방향제|건전지|배터리|전구|호일|지퍼백|비닐\\S*|수세미|행주|반찬통|도시락|주전자|프라이팬|뚝배기|가위|집게|쟁반|젓가락|숟가락|포크|머그\\S*|유리잔|와인잔|아이스크림|빵|케이크|떡|쿠키|초콜릿|사탕|젤리|껌|시리얼|통조림|햄|소시지|어묵|김치|반찬|국|찌개|카레|소스|케첩|마요네즈|식용유|참기름|간장|된장|고추장|소금|설탕|밀가루|쌀|즉석밥|잡곡|계란|치즈|버터|요거트|요구르트|두유|주스|탄산수|콜라|사이다|맥주|와인|녹차|홍차|차|꿀|잼|린스|트리트먼트|염색약|왁스|거울|면도날|생리대|연고|파스|찜질기|신발|부츠|장화|실내화|깔창|장갑|목도리|머플러|넥타이|스타킹|내복|조끼|블라우스|청바지|슬랙스|반바지|수영복|정장|운동복|이어폰|헤드폰|헤드셋|스피커|카메라|렌즈|프린터|복합기|공유기|태블릿|워치|충전기|케이블|케이스|필름|로봇|안경|선글라스|모기장|돗자리|아이스박스|랜턴|버너|화로|그릴|침낭|튜브|구명조끼|카약|악기|기타|피아노|우쿨렐레|책|노트|펜|연필|볼펜|지우개|필통|풀|테이프|스티커|파일|봉투|달력|다이어리)$');
function lineAfter(words, at, AIID) {
  if (knownLine(words[at + 1])) return words[at + 1];
  // «로지텍 MX Keys S» 처럼 영문으로 이어진 이름은 끝까지 하나다.
  const latin = [];
  while (/^[a-z][a-z+\-]*$/i.test(words[at + 1 + latin.length] || '') && !NOT_MAKER.test(words[at + 1 + latin.length]) && !AIID.categoryNounOf(words[at + 1 + latin.length].toLowerCase())) latin.push(words[at + 1 + latin.length]);
  if (latin.join('').length > 1 && !/^(?:pro|air|max|ultra|plus|mini|lite|pc)$/i.test(latin.join(''))) return latin.join(' ');
  const w = String(words[at + 1] || '').replace(/[^가-힣A-Za-z]/g, '');
  return w.length > 1 && w === words[at + 1] && !NOT_LINE.test(w) && !GOODS.test(w) && !NOT_MAKER.test(w) && !NAME_PART.test(w) && !AIID.categoryNounOf(w) && !require('./_convstate').categoryNounsOf(w).includes(w) && !AIID.namesBrand(w) && !coloursOf(w).size ? w : '';
}

/**
 * 사전에 없는 제품 이름 — «한글 + 숫자» 로 적은 말이 찾은 상품 이름에도 그대로 있으면 모델로 본다 («에어포스1» · «젤카야노 31»).
 * «캠핑의자 2» 는 «캠핑의자 2개» 와 맞지 않아 모델이 아니다.
 */
const LINE = /(?:^|\s)([가-힣]{2,}\s+(?:프로|에어|맥스|울트라|플러스|미니|라이트)\s?\d{1,4}|[가-힣]{2,}\s?\d{1,4})(?=\s|$)/;
function lineWithNumber(asked, titles) {
  const [, name] = LINE.exec(asked) || [];
  const word = name && name.replace(/\s?\d+$/, '').split(' ')[0];
  if (!name || NOT_MAKER.test(word) || NOT_LINE.test(word) || /^(?:프로|에어|맥스|울트라|플러스|미니|라이트)$/.test(word)) return '';
  return (titles || []).some(t => numbered(/\d+$/.exec(name)[0], asked, plain(t)) && lineIn(word, plain(t))) ? name : '';
}

/** 그 회사 것이 아니라 «그 회사 제품에 맞는» 물건 («삼성 갤럭시 호환 유선 이어폰» · «다이슨 전용 물걸레»). */
function madeFor(names, title) {
  const t = String(title || '').normalize('NFKC').toLowerCase();
  return names.some(n => { const at = t.indexOf(String(n).toLowerCase()); return at >= 0 && /^[^,]{0,24}?(?:호환|전용)/.test(t.slice(at + String(n).length).replace(/3\s*사\s*호환\S*|통신사\s*호환\S*/g, ' ')); });
}

/**
 * 브랜드나 모델을 콕 집어 물었을 때 — 그 상품인지 가리는 함수. 집어 말한 것이 없으면 null.
 *
 * «갤럭시 S30 플러스 얼마야?» 에 S25 플러스 값으로 답하면, 사람은 그것을 S30 의 값으로 읽는다.
 * 식별 계약이 «다르다» 고 하고, 그 이름이 제목 어디에도 없을 때만 아니라고 한다 — 있는 상품을
 * 없다고 말하는 쪽이 더 나쁘다 (실제 제목 1,795개로 잰 값: 브랜드 0/523, 모델 2/261 — 그 2개는 태블릿 케이스라 맞는 말이다).
 * @param {string} [name]  질문이 길 때 상품 이름만 (aim)
 * @returns {{label:string, model:boolean, line:string, rest:string, is:(title:string)=>boolean, gap:(title:string)=>number}|null}
 *   model = 브랜드가 아니라 모델까지 말했나, line = 회사 이름 뒤의 제품 이름 («에어랩»), rest = 이름 말고 더 말한 것 («방수 되는»), gap = 용량·크기가 다른가 (optionGap)
 */
function wanted(question, titles, name) {
  const asked = coreQuery(plain(name || question)), read = reader(asked);
  if (!asked || asked.length > 40 || aside(question)) return null;
  try {
    const AIID = require('./_aiidentity');
    const c = AIID.buildContract({ query: asked, userText: asked, titles: (titles || []).map(read) });
    // 부품 이름(i7 · RTX4060)은 상품 하나를 가리키지 않는다. 글자와 숫자가 섞인 것(M3 · S30)이 있으면 그것으로만 본다.
    const lined = namesModel(asked) ? '' : lineWithNumber(asked, titles);
    const model = (lined ? [/\d+$/.exec(lined)[0]] : namesModel(asked) ? c.anchors || [] : []).filter(k => !/^(?:i\d|r\d|(?:rtx|gtx|rx)\d+|ddr\d)$/i.test(k));
    const strong = model.filter(k => /[a-z]/i.test(k) && /\d/.test(k));
    // 브랜드는 회사 이름으로 적었을 때만 («아이폰 충전기» 는 애플 충전기를 달라는 말이 아니다). 별칭과 제품 계열은 사전을 쓴다.
    const B = require('./_ai-v32-brands');
    const maker = asked.split(' ').map(w => flat(w).replace(/(.)전자$/, '$1'));
    const known = MAKERS.find(names => names.some(a => a !== '브라운' && maker.includes(flat(a))));
    const entry = B.BRANDS.find(([, company]) => company.some(a => maker.includes(flat(a)))) || (known && [known[0], known, {}]);
    const product = !model.length && PRODUCTS.find(names => names.some(n => flat(asked).includes(n)));
    const keys = strong.length ? strong : model.length ? model : product ? [product.find(n => flat(asked).includes(n))] : entry ? [entry[0]] : c.brand && !NOT_MAKER.test(c.brand) ? [c.brand] : [];
    if (!keys.length) return null;
    const words = asked.split(' ');
    const bareWord = w => flat(w).replace(/-/g, '');
    const at = Math.max(0, lined ? words.findIndex(w => flat(lined).startsWith(flat(w))) : model.length ? words.findIndex(w => keys.some(k => bareWord(w).includes(bareWord(k))))
      : product ? words.findIndex(w => keys[0].startsWith(flat(w).slice(0, keys[0].length)) || flat(w).includes(keys[0]))
      : entry ? maker.findIndex(w => entry[1].some(a => flat(a) === w)) : words.findIndex(w => bareWord(w).includes(bareWord(keys[0]))));
    const label = nameIn(words, at, AIID);
    if (!label) return null;
    const kinds = kindsOf(asked);
    const others = title => { const own = kindsOf(title); return own.length > 0 && !kinds.some(k => own.includes(k) || sameName(title).includes(k)); };
    const size = (asked.match(UNIT) || []).filter(x => !flat(label).includes(flat(x)));
    const colour = words.filter(w => coloursOf(w).size && !label.includes(w));
    const seen = new Map();
    const whyNot = title => {
      const t = String(title || '');
      if (!seen.has(t)) seen.set(t, AIID.verdict(c, { title: read(t) }).reasons.map(r => String(r.kind || '')));
      return seen.get(t);
    };
    // 질문에 적은 그대로 부른다 («2TB» 를 «2tb» 로 바꿔 적지 않는다).
    const typed = w => String(question).normalize('NFC').split(/\s+/).find(x => x.toLowerCase() === w.toLowerCase()) || (new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').exec(String(question).normalize('NFC')) || [w])[0];
    const said = String(question).normalize('NFC');
    const back = w => w.replace(/redmi/g, '레드미').replace(/BRAUN/g, '브라운').replace(/그램 pro/g, '그램 프로').replace(/SE(\d)/gi, m => (new RegExp('se\\s*' + m.slice(2), 'i').exec(said) || [m])[0]).replace(/([a-z]\d{2,3})([xv])(?![a-z0-9])/gi, (m, a, b) => (new RegExp(a + '\\s+' + b, 'i').exec(said) || [m])[0]);
    const of = { label: back([label, ...size, ...colour].join(' ')).split(' ').map(typed).join(' '), model: model.length > 0, line: model.length ? '' : lineAfter(words, at, AIID), gap: title => {
      const gap = optionGap(asked, title);
      // 색을 말했는데 상품명에 다른 색만 적혀 있다.
      if (colour.length && whyNot(title).includes('color')) return 2;
      // 크기를 물었는데 상품명에 크기도 없고 종류마저 다르다 («쿠쿠 100인용 밥솥» 에 쿠쿠 에어프라이어).
      return gap === 1 && kinds.length && others(title) ? 2 : gap;
    },
      rest: words.filter(w => !label.includes(w.replace(/[^가-힣A-Za-z0-9.+\-/&]/g, '')) && !size.includes(w) && !coloursOf(w).size).join(' ') };
    const makers = entry ? [...entry[1], ...Object.keys(entry[2] || {})].map(B.aliasRegex) : [];
    const byMaker = title => makers.some(re => re.test(String(title || '').normalize('NFKC'))) || named(entry[0], title);
    if (product) return { ...of, model: true, line: '', is: title => lineIn(product[0], title) };
    if (!model.length && entry) {
      const sold = FOR_OTHERS.test(asked) || SPARE.test(asked) ? () => true : title => !madeFor([...entry[1], ...Object.keys(entry[2] || {})], title);
      return { ...of, by: typed(words[at]), is: title => byMaker(title) && sold(title) };
    }
    const bare = s => flat(s).replace(/-/g, '').replace(/플레이스테이션|playstation|플스/g, 'ps');
    const first = lined.replace(/\s?\d+$/, '').split(' ')[0];
    const has = (k, title) => (/^\d+$/.test(k) ? numbered(k, asked, plain(title)) && (!first || lineIn(first, plain(title))) : bare(plain(title)).includes(bare(k)) || (!model.length && named(k, title)));
    const device = model.length > 0 && DEVICE.test(asked) && !FOR_OTHERS.test(asked);
    // «레고 포르쉐 911» 의 911 은 레고의 번호가 아니라서, 회사 이름까지 있어야 그 상품이다. «버즈3» · «에어포스 1» 은 이름만으로 안다.
    const loose = entry && keys.every(k => /^\d+$/.test(k)) && !SERIES.some(([ko, en]) => new RegExp(`(?:${ko}|${en})\\s*${keys[0]}(?!\\d)`, 'i').test(asked));
    return { ...of, maker: loose ? byMaker : null, is: title => {
      const why = whyNot(title);
      // «에어팟 프로 3 케이스» 는 에어팟 프로 3 이 아니다.
      if (device && why.includes('type') && FOR_OTHERS.test(plain(title))) return false;
      // 숫자뿐인 모델은 «6시간» 의 6 을 보고 맞다고 할 수 있어, 이름 곁의 숫자인지 언제나 본다.
      const bareNumber = keys.every(k => /^\d+$/.test(k));
      return (!bareNumber && !why.some(k => /^(?:brand|model|family|product-family)$/.test(k))) || keys.some(k => has(k, String(title || '')));
    } };
  } catch (_) { return null; }
}

module.exports = { MAKERS, aim, respell, carry, aside, positiveOf, sameName, kindsOf, namedAmong, withoutName, wanted, plain, reader, madeFor, sizesIn, sizeText, optionGap, missing, extraGrade, lacksGrade, headOf, lineIn, coloursOf, countsIn, countGap, countText, PRODUCTS, withOption, avoidList, exclusion, budgetOf, inBudget, asksCheaper, asksSimilar, skipsShown, wantsMore, wantsOther, wantsBuyable, coreQuery, kindOf, opposite, namesModel, GAMING, priceOf, _internal: { named, literal } };
