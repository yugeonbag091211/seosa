'use strict';
/*
 * AI 답의 «결론» — 코드가 쓰는 부분 (2026-12-26).
 *
 * 지금 살지 기다릴지는 모델이 아니라 api/_buytiming.js 가 정한다. 모델에게 맡기면 같은 상품을 두고
 * 카드·상품 창과 다른 말을 할 수 있고, 물을 때마다 답이 바뀐다. 그래서
 *
 *   1) 답의 첫 줄(무엇을 · 지금 사도 되는지)은 여기서 쓴다.
 *   2) 모델 문장에서 «지금 사세요» · «기다리세요» · «역대 최저가» 같은 말은 기록과 맞을 때만 남긴다.
 *   3) 상품 하나를 두고 «지금 사도 돼?» 만 물었으면 모델을 부르지 않고 바로 답한다.
 *
 * 순수 함수만 있다. DB·네트워크를 부르지 않는다.
 */

const NO_RECORD = { call: 'unknown', head: '아직 판단하기 어려워요', why: '아직 모은 가격이 없어요.', note: '', target: 0, days: 0 };

/**
 * 상품 하나의 살 때 판정.
 * @returns {object|null} _buytiming.publicTiming 모양. 날짜별 기록이 없는 옛 통계면 null (그때는 예전 판정을 쓴다)
 */
/** 렌탈은 적힌 값이 한 달 요금이라, 사는 값으로 만든 판정을 붙이지 않는다. */
const RENTED = Object.freeze({ call: 'unknown', head: NO_RECORD.head, why: '빌려 쓰는 상품이라 적힌 값이 한 달 요금일 수 있어요. 모두 얼마인지는 판매처에서 확인해 주세요.', note: '', target: 0, days: 0 });
function callFor(stat, price, today, dealOf) {
  if (!stat) return NO_RECORD;
  try {
    const d = dealOf(stat, price, today);
    return (d && d.timing) || null;
  } catch (_) { return null; }
}

/* ── 질문 읽기 ─────────────────────────────────────────────────── */

const TIMING_RE = /(?:지금|오늘|당장|바로|이번\s*(?:주|달))\s*(?:사|구매|구입|살|질러)|사도\s*(?:돼|되|될|괜찮|좋|돨)|살까|살\s*(?:때|만)|사야\s*(?:해|돼|되|하|할|될)|기다(?:릴|려|리)|언제\s*(?:사|구매|구입|쯤)|(?:더|곧)\s*(?:떨어|내려|싸[지질]|저렴해)|(?:구매|구입)\s*(?:시점|타이밍|적기)|(?:가격|값)\s*(?:이|은|는|가)?\s*(?:어때|어떰|어떤가|어떄|괜찮|적당|비싼|싼|좋)|비싼\s*(?:거|편|가격)|싼\s*(?:거\s*(?:야|맞)|편|가격)|존버|지금\s*(?:이\s*)?(?:타이밍|적기|이니|이냐|이야|인가)|(?:살|사는|구매|매수)\s*타이밍/;
const RECOMMEND_RE = /추천|ㅊㅊ|골라|찾아|(?:뭐|뭘|무엇을)\s*(?:사|살)|뭐가\s*(?:좋|나)|어떤\s*(?:게|거|걸|것|제품)|비교|차이/;
/** «노트북 알려줘» 는 골라 달라는 말이지만 «가격 알려줘» · «배터리 용량 알려줘» 는 그것만 묻는 말이다. */
const TELL_RE = /(?:보여|알려)\s*(?:줘|주)/;
const FACT_RE = /가격|얼마|최저가|시세|판매가|현재가|결제|실구매가|용량|무게|크기|사이즈|배터리|스펙|사양|화소|소음|성능|후기|리뷰|재고|배송|언제|방법|이유|뜻|(?:인지|는지|은지|한지|될지|할지)\s*(?:좀\s*)?알려/;

/**
 * «제습기 몇 리터짜리 사야 돼?» · «어떤 거 사야 해?» — 무엇을 살지 묻는 말이다. «사야 돼» 만 보고 살 때를 묻는 말로 읽어 «아직 판단하기 어려워요» 라고 답했다 (실제 GPT 시험 2026-12-29).
 * «몇 월에 사야 해?» · «어느 계절에 사야 돼?» 는 살 때를 묻는 말이다.
 */
const WHICH_TO_BUY = /(?:몇(?!\s*(?:월|달|주|일|시|년))|어떤|어느|무슨|뭐|뭘|무엇|얼마나|얼마짜리)(?!\s*(?:때|요일|계절|시기|시점|시즌|달|날|명절))[^?.!]{0,16}?(?:사야\s*(?:해|돼|되|하|할|될)|살까|사면\s*(?:돼|되|될))[가-힣]*/g;
/** «칫솔모도 같이 사야 돼?» · «필터는 따로 사야 해?» — 딸린 물건이 있어야 하는지 묻는 말이다. 살 때로 읽어 «필요하면 지금 사세요» 부터 답했다 (실제 GPT 시험 2026-12-29). */
const ADD_ON = /(?:같이|함께|따로|별도로?|추가로)\s*(?:더\s*)?(?:사|구매해|구입해)야[가-힣]*(?:\s*(?:해|돼|되|하|할|될)[가-힣]*)?|(?<![가-힣])(?!(?:이|그|저|요)(?:것|거)|지금|오늘|당장|이번)[가-힣]{2,}도\s*(?:꼭\s*)?(?:사|구매해|구입해)야\s*(?:해|돼|되|하|할|될)[가-힣]*/g;
const asksTiming = q => TIMING_RE.test(String(q || '').replace(WHICH_TO_BUY, ' ').replace(ADD_ON, ' '));
/** «언제 사는 게 좋아?» — 지금 살지가 아니라 살 때를 묻는 말. */
const asksWhen = q => /언제|시기|시점|타이밍|적기|몇\s*월|무슨\s*달/.test(String(q || '')) && !/언제\s*(?:와|오|배송|도착|출시|나와|나오|입고)/.test(String(q || ''));
const asksWhich = q => String(q || '').search(WHICH_TO_BUY) >= 0;
/** «몇 리터짜리 사야 돼?» · «크기는 어느 정도가 좋아?» — 알맞은 크기나 용량을 묻는 말. 상품보다 그 답이 먼저다. */
const SIZE_UNIT = '(?:리터|l(?![a-z])|인치|평|kg|키로|킬로|단계|인용|호|ml|와트|w(?![a-z])|도어|채널|hz|헤르츠|mah|기가|gb|테라|tb|단|미터|센치|센티|cm|mm|사이즈|벌|개|구|매|장|롤|포)';
const ASKS_SIZE = new RegExp(`몇\\s*${SIZE_UNIT}[^?.!]{0,14}(?:사|필요|좋|적당|알맞|맞|추천|골라|해야|하면|돼|되|써|쓰|정도|짜리)|(?:크기|사이즈|용량|평수|인치|화면|단수|두께|무게)(?:는|은|를|을|가|이)?\\s*(?:몇|어느\\s*정도|얼마나|어떤\\s*(?:게|걸|거)|뭐가|뭘로|어떻게)|얼마나\\s*(?:큰|커야|작은|무거운|두꺼운)\\s*(?:거|걸|게|것)?\\s*(?:사|필요|좋|해야|돼|되|골라)?`, 'i');
const asksSize = q => ASKS_SIZE.test(String(q || ''));
/** «왜 그걸 추천했어?» — 까닭만 묻는 말. 같은 상품을 한 번 더 추천하지 않는다. */
const asksWhy = q => /(?:왜|어째서|무슨\s*(?:이유|근거)|이유(?:가|는|도|를)?|근거(?:가|는|를)?|까닭)[^?.!]{0,24}(?:추천|골랐|고른|골라|권|보여|이거|그거|이걸|그걸|저걸|뭐|뭔|알려|말해|궁금|있)|추천(?:한|해\s*준|하는)?\s*(?:이유|까닭|근거)/.test(String(q || '')) && !/말고|다른\s*(?:거|것|걸|상품|제품)/.test(String(q || ''));
/** «억지로 추천하지 마» · «추천은 하지 마세요». «추천 마우스» 의 마는 아니다. */
const NOT_ASKED = /추천\s*(?:은|는)?\s*(?:하지\s*)?(?:마|말아)(?:라|요|세요|셔|시오|십시오|\s*(?:줘|주)[가-힣]*)?(?![가-힣])/g;
function asksRecommend(q) {
  // «가격만 찾아줘» 는 가격 조회다. «저렴한 상품을 찾아줘» 는 추천이다.
  const s = String(q || '').replace(/(가격|최저가|판매가|현재가|결제가|결제액|실구매가)(?:만|을|를)?\s*(?:좀\s*)?찾아/g, '$1').replace(NOT_ASKED, ' ');
  return RECOMMEND_RE.test(s) || asksWhich(s) || (TELL_RE.test(s) && !FACT_RE.test(s));
}

/** 가리키는 말 — «이거», «두 번째 거», «방금 추천한 거». */
const ORDINALS = [[/첫\s*번?\s*째|1\s*번|맨\s*(?:위|앞|처음)/, 0], [/두\s*번?\s*째|둘\s*째|2\s*번/, 1], [/세\s*번?\s*째|셋\s*째|3\s*번/, 2], [/네\s*번?\s*째|넷\s*째|4\s*번/, 3]];
/** 몇 번째 상품을 불렀나 — «1번이랑 2번» 이면 [0, 1]. */
const ordinals = q => ORDINALS.filter(([re]) => re.test(String(q || ''))).map(([, i]) => i);
const POINT_RE = /(?:이|그|저|요|고)(?:거|것|걸|게|건)(?=\s|$|[은는이가을를도만,?!.])|(?:이|그|저|해당)\s*(?:상품|제품|물건|모델)|(?:방금|아까|위에?|추천(?:한|해\s*준)?)\s*(?:거|것|걸|상품|제품)/;

/**
 * «젠하이저 제품» · «아이소이 거» 의 «저 제품» · «이 거» 는 가리키는 말이 아니라 회사 이름의 끝이다.
 * 젠하이저 이어폰의 값을 물었는데 앞에서 보던 상품의 값을 답했다 (회사를 바꿔 묻는 시험 2026-12-30).
 */
const NOT_NAME = /^(?:둘|셋|넷|그럼|그러면|근데|그런데|그래서|혹시|아니|일단|지금|오늘|왜|아까|그냥|바로|방금)[이그저]$/;
const namesOff = q => String(q || '').replace(/([가-힣]+[이그저요고])(?=\s+(?:거|것|걸|게|건|상품|제품|물건|모델|중))/g, w => (NOT_NAME.test(w) ? w : '○'))
  .replace(/([가-힣]+[이그저요고])(?=거|것|걸|게|건|상품|제품|물건|모델|중에|에서)/g, w => (w.length > 2 && require('./_ai-conditions').isMaker(w) ? '○' : w));

/**
 * 질문이 화면 상품 중 무엇을 가리키나.
 * @param {string} q
 * @param {Array} items  순서대로 보여 준 상품
 * @param {{point?:boolean}} o  point=false 면 «이거» 를 첫 상품으로 읽지 않는다 (검색 목록·찜 목록처럼 하나를 보고 있지 않을 때)
 * @returns {number} 자리. 가리키는 것이 분명하지 않으면 -1
 */
function focusOf(q, items, o) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return -1;
  const text = namesOff(q);
  for (const [re, i] of ORDINALS) if (re.test(text)) return i < list.length ? i : -1;
  if (/마지막\s*(?:거|것|걸|상품|제품)/.test(text)) return list.length - 1;
  if (list.length === 1) return 0;
  if (/(?:제일|가장)\s*(?:싼|저렴한)\s*(?:거|것|걸|상품|제품)/.test(text)) {
    let best = -1;
    list.forEach((it, i) => { const p = Number(it && (it.lprice || it.price)) || 0; if (p > 0 && (best < 0 || p < (Number(list[best].lprice || list[best].price) || 0))) best = i; });
    return best;
  }
  return POINT_RE.test(text) && !(o && o.point === false) ? 0 : -1;
}

/** 화면 상품을 가리키는 말이 있나. */
const points = q => POINT_RE.test(namesOff(q)) || ORDINALS.some(([re]) => re.test(String(q || ''))) || /둘\s*중|이\s*중|그\s*중|(?<!나)중에(?:서)?/.test(String(q || ''));

/*
 * «지금 사도 돼?» 말고 다른 것을 함께 묻지 않았나.
 * 가리키는 말과 살 때를 묻는 말을 다 지우고 남는 낱말이 없으면 그것만 물은 것이다.
 */
const TIMING_WORDS = /살\s*만\s*(?:해요?|한가요?|할까요?|한)|방금|아까|위에|상품|제품|물건|지금|오늘|당장|바로|이번|이\s*가격(?:에|이면|이라면)?|가격|값|주말|주에|주|달에|달|혹시|그럼|그러면|근데|그래서|진짜|정말|좀|더|곧|다시|이대로|사도|사면|사는|살까요?|살지|살|사야|사기|산다면|사|구매해도|구매하기|구매할까요?|구매|구입해도|구입할까요?|구입|해도|할까요?|하면|하나요?|해야|기다릴까요?|기다려야|기다리는|기다릴|기다려|기다리면|말까요?|아니면|언제쯤|언제|떨어질까요?|떨어지나요?|떨어질|내려갈까요?|내려가나요?|내려갈|싸질까요?|싸지나요?|싸질|어때요?|어떤가요?|괜찮을까요?|괜찮아요?|괜찮나요?|괜찮|좋을까요?|좋아요?|좋은|좋|나을까요?|나아요?|적당한|적당해|비싼|싼|편|때|게|거|것|걸|건|타이밍|시점|적기|될까요?|될|되나요?|돼요?|되|돼|맞아요?|맞|인가요?|인가|이야|이에요|예요|일까요?|일까|야|요|만|한|데|은|는|이|가|을|를|도|에|로|지|음|흠|ㅠ+|ㅎ+|ㅋ+/g;

function onlyTiming(q) {
  let s = String(q || '').normalize('NFC').trim();
  if (!s || s.length > 60 || !asksTiming(s)) return false;
  ORDINALS.forEach(([re]) => { s = s.replace(re, ' '); });
  s = s.replace(/마지막|(?:제일|가장)/g, ' ').replace(new RegExp(POINT_RE.source, 'g'), ' ')
    .replace(TIMING_WORDS, ' ').replace(/[^0-9A-Za-z가-힣]/g, '');
  return s === '';
}

/* ── 결론 문장 ─────────────────────────────────────────────────── */

const quoted = name => `「${name}」`;
/** 받침이 있나 — «그래픽카드가» · «노트북이». 영문 약자는 읽는 소리로 본다 (RAM 이 · SSD 가). */
const closed = w => { const c = String(w).trim().slice(-1), n = c.charCodeAt(0); return n >= 0xac00 && n <= 0xd7a3 ? (n - 0xac00) % 28 > 0 : /[lmnr013678]/i.test(c); };
const SEE_STOCK = '재고는 판매처에서 확인해 주세요.';
/** 값이 다른 것의 5분의 1도 안 되는 상품에 붙인다 — 약정폰 · 장난감 같은 것이 섞인다. */
const TOO_CHEAP = '다른 상품보다 훨씬 싸서 구성과 조건을 꼭 확인해 주세요.';
const good = t => !!t && (t.call === 'low' || t.call === 'flat');

/** «그럼 언제 사는 게 좋아?» — 판정만 되풀이하지 않고 얼마쯤이면 사도 되는지로 답한다. 언제 그 값이 될지는 우리도 모른다. */
function whenToBuy(line) {
  const t = line.timing, goal = Number(t.target) > 0 && t.target < line.price ? `${Number(t.target).toLocaleString('ko-KR')}원` : '';
  const head = t.call === 'unknown' ? '언제가 좋은지는 아직 말하기 어려워요' : t.call === 'flat' ? '언제 사도 비슷해요. 필요할 때 사세요' : goal && !good(t) ? `${goal}쯤 되면 사세요` : t.head;
  return `**${head}.**\n${quoted(line.name)} 지금 ${line.priceText}이에요. ${t.why}`;
}

/**
 * 답의 첫머리.
 * @param {{name:string, priceText:string, timing:object}} line  추천 1위(또는 물어본 상품)
 * @param {{timing?:boolean, price?:boolean, none?:boolean, stock?:boolean}} o  timing = «지금 사도 돼?» 에 대한 답, price = «얼마야?» 에 대한 답, 없으면 추천.
 *   later = 앞날의 값을 물었으면 그 때의 이름 («다음 주»), when = «언제 사는 게 좋아?», shown = 보여 준 것 몇 개 가운데 가장 싼 것을 물었다(그 개수),
 *   none = «지금 사도 되는 거 찾아줘» 인데 그런 것이 없었다, stock = «품절이야?» — 재고는 우리가 모른다고 먼저 말한다, 
 *   kind = «지금 그래픽카드 사도 돼?» 처럼 종류를 두고 물었다 {name 그 종류, seen 값을 지켜본 상품 수, good 그중 지금 사도 되는 수, wait 그중 기다릴 수}, loose = 묶음 개수를 몰라 적힌 값으로만 견줬다,
 *   cheapest = «제일 싼 거» 에 정말 가장 싼 것을 골랐다, each = 묶음을 한 개 값으로 견줬다 {word, text, pack, all, least}, odd = 유난히 싼 상품 (이 상품이거나, 따로 알려 줄 다른 상품)
 */
function lead(line, o) {
  const text = leadOf(line, o), later = o && o.later, m = later && (o.timing || o.kind) ? /^\*\*([^*]+?)\.?\*\*\n?([^]*)$/.exec(text) : null;
  if (!m) return text;
  // «다음주에 더 싸질까?» — 앞날의 값은 아무도 모른다. 그 말을 먼저 하고, 지금이 어떤지는 기록으로 답한다.
  const blank = o.kind ? !o.kind.seen : line.timing.call === 'unknown';
  return blank ? `**${later} 값은 알 수 없어요.**\n${o.kind ? m[1] + '. ' : ''}${m[2]}` : `**${later} 값은 알 수 없지만, ${m[1]}.**\n${m[2]}`;
}
function leadOf(line, o) {
  const t = line && line.timing;
  if (!t || !line.name) return '';
  const price = `지금 ${line.priceText}이에요.`;
  if (o && o.stock) return `**${SEE_STOCK}**\n${quoted(line.name)} ${price} ${t.call === 'unknown' ? '' : t.head + '. '}${t.why}`;
  if (o && o.timing) return o.when ? whenToBuy(line) : `**${t.head}.**\n${quoted(line.name)} ${price} ${t.why}`;
  // 우리가 본 것은 검색 결과 몇 개라서 «제일 싸요» 라고만 하지 않는다.
  if (o && o.cheapest) {
    const own = `${t.call === 'unknown' ? '' : t.head + '. '}${t.why}`;
    // 묶음은 한 개 값으로 견준 것이다.
    if (o.each) return `**${o.each.all ? '' : '개수가 적힌 것 중에는 '}한 ${o.each.word} 값으로 견주면 ${quoted(line.name)} 쪽이 가장 싸요. ${o.each.text}이에요.**\n${o.each.pack}에 ${line.priceText}이에요.${o.each.least ? ` 내는 돈이 가장 적은 건 ${quoted(o.each.least.name)} ${o.each.least.priceText}이에요.` : ''}\n${own}`;
    if (o.loose) return `**적힌 값은 ${quoted(line.name)} ${line.priceText}이 가장 낮아요.**\n묶음 개수가 저마다 달라서 한 개 값은 다를 수 있어요. ${own}`;
    if (o.shown > 1) return `**${o.shown === 2 ? '둘 중에는' : '보여 드린 것 중에는'} ${quoted(line.name)} ${line.priceText}이 ${o.shown === 2 ? '더' : '가장'} 싸요.**\n${own}`;
    if (o.odd && o.odd !== line) return `**${quoted(line.name)} ${price}**\n${own}\n더 싼 ${quoted(o.odd.name)} ${o.odd.priceText}도 있는데, ${TOO_CHEAP}`;
    return `**찾은 것 중에는 ${quoted(line.name)} ${line.priceText}이 가장 싸요.**\n${o.odd ? TOO_CHEAP + '\n' : ''}${own}`;
  }
  if (o && o.price) return `**${quoted(line.name)} ${price}**\n${t.call === 'unknown' ? '' : t.head + '. '}${t.why}`;
  // 없으면 없다고 먼저 말한다 — «추천해요» 로 시작하면 지금 사도 되는 것으로 읽힌다.
  if (o && o.kind) return ofKind(line, price, o.kind);
  if (o && o.none) return `**지금 사기 좋은 상품은 찾지 못했어요.**\n그래도 보신다면 ${quoted(line.name)} ${line.priceText}이에요. ${t.head}. ${t.why}`;
  // 기록이 모자라도 첫 줄에서 말한다. 빼놓았더니 여섯 답에 판정이 없었다 (실제 GPT 시험 1·2·8·20·21·22번).
  if (t.call === 'unknown') return `**${quoted(line.name)} 추천해요. 다만 살 때인지는 아직 판단하기 어려워요.**\n${price} ${t.why}`;
  const link = good(t) ? '' : '다만 ';
  return `**${quoted(line.name)} 추천해요. ${link}${t.head}.**\n${price} ${t.why}`;
}

/**
 * «지금 에어컨 사도 돼?» — 상품 하나가 아니라 종류를 물었으면, 우리가 값을 지켜본 상품들이 지금 어떤지로 답한다.
 * 절반이 넘게 지금 사도 되면 «많아요», 아니면 가장 흔한 판정을 먼저 말한다. 판정은 상품마다 _buytiming 이 정한 그대로다.
 */
function ofKind(line, price, k) {
  const t = line.timing, tell = said => `${quoted(line.name)} ${price} ${t.call === 'unknown' || t.head === said ? '' : t.head + '. '}${t.why}`, own = tell(''), is = closed(k.name) ? ['이', '은'] : ['가', '는'];
  // 값을 지켜본 것이 하나도 없으면 «좋은 것이 없다» 가 아니라 아직 모르는 것이다.
  if (!k.seen) return `**${k.name}${is[1]} 지금이 살 때인지 아직 판단하기 어려워요.**\n${own}`;
  if (k.good * 2 >= k.seen) return `**지금 사도 괜찮은 ${k.name}${is[0]} ${k.good > 2 ? '많아요' : '있어요'}.**\n${k.seen < 2 ? '' : `값을 지켜본 ${k.seen}개 ${k.good < k.seen ? `중 ${k.good}개가` : '모두'} 그래요. `}${own}`;
  const head = k.wait * 2 > k.seen ? '지금은 기다리세요' : '급하지 않으면 지켜보세요';
  return `**${head}.**\n${k.good ? `값을 지켜본 ${k.name} ${k.seen}개 중 ${k.good}개만 지금 사도 괜찮아요. ` : k.seen > 1 ? `값을 지켜본 ${k.name} ${k.seen}개 가운데 지금이 싼 때인 것은 없었어요. 그래도 보신다면 ` : ''}${tell(head)}`;
}

/* ── «이 할인 진짜야?» ────────────────────────────────────────────
 * 판매 페이지의 «정가 60,000원 → 50% 할인» 은 판매자가 정한 말이다. 우리는 실제로 팔린 값을 봐 왔다.
 * 그래서 할인율을 믿지도 부정하지도 않고, 평소 값과 견준다. */

const DISCOUNT_WORD = /할인|세일|정가|원가|특가|행사|쿠폰가|원래\s*\d/;
const DOUBT_WORD = /진짜|정말|맞(?:아|나|는|을|니|죠|지)|가짜|뻥|거짓|믿|사실|실제|속(?:는|이|임|았)|(?:이|한|된|인|하)?(?:다는데|라는데|라던데|다던데|래요?)(?=[\s?.,!]|$)|(?:인데|한데|이라고|라고)/;
/** «원래 얼마였어?» · «평소엔 얼마야?» */
const USUAL_RE = /(?:평소|원래|보통|전에|예전)(?:에|엔|에는|는)?\s*(?:가격|값|얼마|이\s*(?:가격|값))/;
const asksDiscount = q => { const s = String(q || ''); return s.length <= 120 && !asksRecommend(s) && !/그리고|\?.*[가-힣].*\?/.test(s) && (USUAL_RE.test(s) || (DISCOUNT_WORD.test(s) && DOUBT_WORD.test(s))); };

/**
 * @param {{name:string, price:number, priceText:string, timing:object}} line
 * @param {object} t      _buytiming.timingOf 결과 (평소 값·본 날 수)
 * @param {number} high   그 기간에 본 가장 비싼 값
 * @param {{list?:number, pct?:number}} said  사용자가 들은 정가·할인율
 */
function discount(line, t, high, said) {
  if (!t || !(t.typical > 0) || t.call === 'unknown') return lead(line, { timing: true });
  const won = n => Number(n).toLocaleString('ko-KR') + '원';
  const p = line.price, diff = Math.round((1 - p / t.typical) * 100);
  const head = diff >= 3 ? `평소보다 ${diff}% 싸요` : diff <= -3 ? `오히려 평소보다 ${-diff}% 비싸요` : '평소에도 이 값이에요';
  const top = Math.max(high || 0, t.typical, p);
  const usual = `최근 ${t.span + 1}일 동안 평소 값은 ${won(t.typical)}${top > t.typical * 1.01 ? `, 가장 비쌌던 날은 ${won(top)}이었어요` : '이었고 더 비싼 날은 없었어요'}.`;
  const pct = said && said.pct > 0 && said.pct < 100 ? said.pct : 0;
  const list = (said && said.list > p * 1.01 && said.list) || (pct ? Math.round(p / (1 - pct / 100) / 100) * 100 : 0);
  const claim = !list ? '' : list > top * 1.03
    ? (said.list ? `${won(list)}이던 날은 보지 못했어요.` : `${pct}% 할인이면 원래 ${won(list)}쯤이라는 뜻인데, 그런 날은 보지 못했어요.`)
    : `${won(list)}쯤에 팔린 날도 있었어요.`;
  return `**${head}.**\n${quoted(line.name)} 지금 ${line.priceText}이에요. ${usual}${claim ? ' ' + claim : ''}\n${line.timing.head}.${line.timing.call === 'wait' ? ' ' + sentences(line.timing.why)[0].filter(s => s.trim())[0].trim() : ''}`;
}

/** 물어본 상품의 지금 가격을 우리가 확인하지 못했을 때 — 마지막으로 본 값만 사실대로 말한다. */
function unseen(name, hist, today) {
  const price = Number(hist && hist.lastPrice) || 0;
  const ago = Math.round((Date.parse(today) - Date.parse(String((hist && hist.lastDate) || '').slice(0, 10))) / 86400000);
  const last = price > 0 && Number.isFinite(ago) && ago >= 0
    ? ` ${ago === 0 ? '오늘' : ago === 1 ? '어제' : ago + '일 전에'} 본 값은 ${price.toLocaleString('ko-KR')}원이에요.` : '';
  return `**아직 판단하기 어려워요.**\n${name ? quoted(name) + '의' : '이 상품의'} 지금 가격을 확인하지 못했어요.${last}`;
}

/** 재고와 실제 결제 금액은 판매처 화면에만 있다 — 그것을 물었을 때만 한 줄로 알린다. 우리 값은 판매 페이지에 적힌 값이다. */
const ASKS_STOCK = /재고|품절|매진|재입고|입고\s*(?:예정|언제|됐|되|돼)|솔드\s*아웃/;
const ASKS_PAYMENT = /결제(?:가|액|\s*(?:가격|금액))|실구매가|최종\s*(?:가격|금액)|쿠폰|배송비/;
const UNSURE_TALK = /확인|알\s*수\s*없|모르|몰라/;
/** «이거 품절이야?» 처럼 재고만 물었나. */
const asksStock = q => ASKS_STOCK.test(String(q || ''));
function sellerOnly(question, text) {
  const told = re => sentences(text).flat().some(s => re.test(s) && UNSURE_TALK.test(s));
  const stock = ASKS_STOCK.test(question) && !told(ASKS_STOCK), pay = ASKS_PAYMENT.test(question) && !told(/결제|쿠폰|배송비/);
  // A direct price lookup reports an observed listing, not a guaranteed checkout price.
  const listing = !ASKS_PAYMENT.test(question) && !asksRecommend(question)
    && /현재가(?:격)?|판매가|가격(?:을|은|이|만)?\s*(?:알려|조회|확인|찾아)|얼마(?:야|예요|인가|인지)/.test(question)
    && !told(/결제|쿠폰|배송비/) && !/표시된 판매가|검색 결과의 판매가/.test(text);
  if (listing) return [stock ? SEE_STOCK : '', '위 금액은 검색 결과에 표시된 판매가예요. 실제 결제 금액은 달라질 수 있어요.'].filter(Boolean).join('\n');
  return stock && pay ? '재고와 실제 결제 금액은 판매처에서 확인해 주세요.' : stock ? SEE_STOCK : pay ? '쿠폰과 배송비까지 더한 금액은 판매처에서 확인해 주세요.' : '';
}

/** 기다리라고 했거나 애매하거나 아직 모르는 상품 옆에, 지금 사도 되는 다른 추천이 있으면 한 줄. */
function instead(first, others) {
  const call = first && first.timing ? first.timing.call : '';
  if (!/^(?:wait|unsure|unknown)$/.test(call)) return '';
  const alt = (others || []).find(o => o && good(o.timing));
  return alt ? `${call === 'wait' ? '기다리기 어려우면' : '바로 사실 거면'} ${quoted(alt.name)} ${alt.priceText}도 있어요. ${alt.timing.head}.` : '';
}

/** 살 때를 물어 기록이 있는 상품으로 답했는데, 기록이 모자란 더 싼 것도 있으면 한 줄. */
function cheaperUnknown(first, others) {
  const o = first && (others || []).find(x => x && x.timing && x.timing.call === 'unknown' && x.price < first.price * 0.97);
  return o ? `${quoted(o.name)} ${o.priceText}이 더 싸지만, 가격 기록이 아직 적어요.` : '';
}

/** 비교 질문 — 함께 고른 상품마다 한 줄. */
function beside(others) {
  return (others || []).filter(o => o && o.timing).slice(0, 2)
    .map(o => `- ${quoted(o.name)} ${o.priceText} · ${o.timing.call === 'unknown' ? '가격 기록이 아직 적어요' : o.timing.head}`).join('\n');
}

/* ── 모델 문장 검사 ────────────────────────────────────────────── */

const BUY_TALK = /(?:지금|오늘|바로|당장|이\s*가격(?:이면|에|이라면)?)[^.!?\n]{0,14}(?:사(?:도|세요|셔도|시면|면|는\s*(?:게|것)|시는|두)|구매|구입|살\s*만|사기)|사도\s*(?:좋|괜찮|돼|되|될|무방)|(?:구매|구입)(?:하셔도|해도|하기에?)\s*(?:좋|괜찮|적절|무난|적기)|(?:구매|구입)\s*(?:적기|타이밍)|지금이\s*(?:기회|적기|딱)|살\s*때(?:예요|입니다|이에요|네요)|서두르|놓치지/;
const WAIT_TALK = /기다(?:리|려|렸|릴)|지켜보|지켜봐|미루|사지\s*(?:마|않|말)|(?:더|곧)\s*(?:내려|떨어|싸|저렴해)[가-힣]{0,4}\s*(?:수|때|면|지|질|갈|올|것|거|가능)|급하지\s*않/;
/** «다음 달에 더 내려갈 거예요» — 앞일을 아는 것처럼 하는 말. 우리 판정도 열 번 중 여섯 번 맞는 예상이다. */
const FORETELL = /(?:더|곧|조만간|다음\s*(?:달|주)에?|며칠\s*(?:안에|뒤에?))[^.!?\n]{0,14}(?:내려|떨어|내릴|싸|저렴해)[가-힣]{0,4}\s*(?:거예요|거에요|겁니다|것입니다|예정|게\s*(?:분명|확실))/;
const RECORD_LOW = /(?:역대|사상|기록상|관측)\s*(?:중\s*)?(?:가장\s*(?:싼|낮은|저렴)|최저)|최저가\s*(?:수준|근처|에\s*가까|예요|입니다|이에요|네요|를\s*기록)/;
const CHEAPEST = /(?:가장|제일)\s*(?:싸|싼|저렴)/;
const PRICE_WORD = /저렴|싸|싼|비싸|비싼|할인|하락|상승|내렸|내린|올랐|오른|낮|높|평균|정가|최저/;
/** 재고와 결제 금액은 확인한 적이 없다. 금액이 카드의 값과 같아도 그렇다. */
const STOCK_CLAIM = /재고(?:가|는|를|도)?\s*(?:현재|아직|지금|충분히|넉넉히)?\s*(?:[있없](?:어요|습니다|음|고|다|네요)|확보|충분|넉넉|남아|\d+\s*개)|(?:품절|매진)\s*(?:이에요|입니다|됐|이\s*아니|이\s*아닙)|구매\s*가능(?:해요|합니다)/;
const CHECKOUT_CLAIM = /(?:결제\s*(?:가|액|가격|금액)|실구매가|최종\s*금액)(?:은|는|이|가|:)?\s*(?:약\s*)?\d[\d,.]*\s*만?\s*원|\d\s*만?\s*원(?:에|으로)\s*결제\s*(?:가능|할\s*수\s*있)/;

/**
 * «가격 기록이 3일뿐이라 구매 시점은 판단하기 어려워요» 만 있는 문장 — 첫 줄에서 이미 한 말이다.
 * 다른 이야기가 섞여 있으면(«…어렵고, 방수 등급은 확인해 보세요») 남는 낱말이 있어 건드리지 않는다.
 */
const THIN = /(?:기록|이력|데이터|시점|시기|타이밍|흐름|추이|추세|사도|살\s*때|적기)/;
const THIN_WORDS = /최근|두\s*달|저렴[가-힣]*|적정[가-힣]*|유리[가-힣]*|다만|하지만|그리고|그래서|또한|또|아직은?|현재|지금|당장|오늘|정확히|확실히|충분히?|가격|시세|값|기록|이력|데이터|정보|흐름|추이|추세|변동|구매|구입|살지|살|사기|사도|사면|시점|시기|타이밍|적기|때|좋은|싼|비싼|되는|하루|이틀|사흘|\d+\s*일|뿐|밖에|정도|적어서?|적고|적은|적습니다|부족[가-힣]*|짧[가-힣]*|모자라[가-힣]*|없[가-힣]*|쌓[가-힣]*|모[인이아][가-힣]*|판단[가-힣]*|말씀드리[가-힣]*|말하[가-힣]*|알[기수려][가-힣]*|파악[가-힣]*|단정[가-힣]*|어[렵려][가-힣]*|힘들[가-힣]*|이르[가-힣]*|이릅[가-힣]*|일러[가-힣]*|상품|제품|이라서?|라서|인지는?|인[데가]|입니다|이에요|예요|있[가-힣]*|[은는이가을를의에도만고지며서요한]/g;
/** «가격 기록이 적어 흐름은 판단하기 어렵고, 방수 등급은 확인해 보세요» — 앞 마디만 되풀이면 뒤의 말만 남긴다. */
const withoutThin = s => { const m = /^\s*(?:다만|하지만)?[^,.!?\n]*(?:고|며|는데|지만|니)\s*,\s*/.exec(s); return m && onlyThin(m[0].replace(/,\s*$/, '')) ? s.slice(m[0].length) : s; };
const onlyThin = s => THIN.test(s) && !s.replace(THIN_WORDS, ' ').replace(/[^가-힣A-Za-z0-9]/g, '');

/*
 * «「…」는 93,590원이에요» · «최근 두 달 사이 5번 내렸으며 7일 전에는 60,790원이었어요» — 첫 줄의 값과 기록을 다시 적기만 한 문장 (실제 GPT 시험 3·4·6번).
 * 숫자가 모두 첫 줄에 있고, 값과 기록을 말하는 낱말을 지우면 남는 것이 없을 때만이다.
 */
const RECORD_WORDS = /다만|하지만|그리고|또한|현재가?|지금|오늘|어제|가격상?|판매가|시세|값|기록상?|이력|흐름|추이|최근|두\s*달|사이|동안|평소|거의|그대로|약간|조금|정도|내[렸려린][가-힣]*|떨어[가-힣]*|[올오][랐라른르][가-힣]*|하락[가-힣]*|상승[가-힣]*|변동[가-힣]*|판매[가-힣]*|나와|나온|이었[가-힣]*|였[가-힣]*|이에요|예요|입니다|이며|이고|있[가-힣]*|원|번|일간?|전|뒤|총|약|에는|에서|까지|부터|[은는이가을를에의로도만과와]/g;
function repeats(s, first) {
  const said = s.split(first.name).join(' '), told = `${first.priceText || ''} ${(first.timing && first.timing.why) || ''}`;
  const nums = t => (String(t).match(/\d[\d,]*/g) || []).map(n => n.replace(/\D/g, ''));
  const own = new Set(nums(told)), mine = nums(said);
  return mine.length > 0 && mine.every(n => own.has(n)) && !said.replace(/\d[\d,]*/g, ' ').replace(RECORD_WORDS, ' ').replace(/[^가-힣A-Za-z0-9]/g, '');
}

/** 문장으로 자른다. 줄바꿈은 살린다. */
function sentences(text) {
  return String(text || '').split('\n').map(l => l.split(/(?<=[.!?。])\s+(?=\S)/));
}

function percentsOf(o, all) {
  const out = [];
  const add = v => { if (Number.isFinite(v)) out.push(Math.abs(v)); };
  const p = Number(o.price) || 0;
  add(Number(o.discountPct));
  const h = o.history;
  if (h && p > 0) {
    add(Number(h.trendPct));
    [h.avg30, h.low, h.high].forEach(v => { if (v > 0) { add((1 - p / v) * 100); add((v / p - 1) * 100); } });
  }
  all.forEach(x => { const q = Number(x.price) || 0; if (x !== o && q > 0 && p > 0) { add((1 - p / q) * 100); add((q / p - 1) * 100); } });
  return out;
}

/* ── 다른 상품의 값·사양을 붙인 문장 ───────────────────────────── */

const flat = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\-_]+/g, '');
const amounts = s => (String(s || '').match(/\d{1,3}(?:,\d{3})+(?=\s*원)|\d{4,}(?=\s*원)/g) || []).map(n => Number(n.replace(/,/g, '')));

/** 이름을 적은 그 상품의 값이 아니라, 목록의 다른 상품 값을 말했나. 두 상품을 견주는 문장은 보지 않는다. */
const worthOf = o => { const h = o.history || {}; return new Set([o.price, o.listPrice, h.low, h.high, h.avg30, o.timing && o.timing.target, ...amounts(o.timing && o.timing.why)].map(Number)); };
function wrongOwner(text, o, all, before) {
  // «89,890원이고, 더 저렴한 「B」는 25,800원이에요» 의 앞 값은 바로 앞 문장에서 말한 상품의 것이다.
  const lead = before && before !== o ? /^[^「]*?원(?:이고|이며|인데|이지만)[\s,]+/.exec(text) : null;
  const s = lead && amounts(lead[0]).every(n => worthOf(before).has(n)) ? text.slice(lead[0].length) : text;
  const own = worthOf(o), others = new Set(all.filter(x => x !== o).flatMap(x => [...worthOf(x)]));
  return !/보다|차이|비교|대신|반면/.test(s) && amounts(s).some(n => !own.has(n) && others.has(n));
}

/** «RTX 4060 과 32GB 메모리를 탑재했어요» — 그 상품의 제목에 없는 용량·그래픽. «32GB 면 넉넉해요» 같은 조언은 두고 본다. */
const GENERAL = /(?:이면|라면|정도면|이상|필요|권장|넉넉|충분|없|아니|않|일반적|보통|대체로|흔히|알려져|하루|매일)/;
/** «화이트는 139,000원» — 색으로만 부른 상품에 다른 색의 값을 붙였다. */
function wrongColour(s, all) {
  const { coloursOf } = require('./_ai-conditions');
  const said = [...coloursOf(s)];
  if (said.length !== 1 || /보다|차이|비교|대신|반면/.test(s)) return false;
  const is = o => coloursOf(o.title || '').has(said[0]);
  return amounts(s).some(n => !all.some(o => is(o) && worthOf(o).has(n)) && all.some(o => !is(o) && coloursOf(o.title || '').size && worthOf(o).has(n)));
}
/** Explicit single-price claims must match the indicated price field, not merely a known amount.
 * Avoid comparative, hypothetical, negative, and multi-price statements; those have separate checks. */
function wrongPriceField(s, list, named, first) {
  const values = amounts(s);
  if (values.length !== 1 || /보다|차이|비교|대신|반면|예산|차액|쿠폰|배송비|아니|않|못|확인해|가정|목표|이하|이상|라면|이면/.test(s)) return false;
  const { coloursOf } = require('./_ai-conditions');
  const colours = [...coloursOf(s)];
  const candidates = named.length ? named : colours.length === 1
    ? list.filter(o => coloursOf(o.title || '').has(colours[0])) : first ? [first] : list;
  if (!candidates.length) return false;
  let field;
  if (/(?:30일|최근\s*한\s*달)\s*(?:평균|평균가)/.test(s)) field = o => o.history && o.history.avg30;
  else if (/(?:기록(?:상|의)?|관측(?:된)?|확인된)\s*(?:중\s*)?최저(?:가|\s*가격)/.test(s)) field = o => o.history && o.history.low;
  else if (/(?:현재가|현재\s*가격|지금\s*가격|판매가)[은는이가의:\s]*\d/.test(s) && !/최저|평균|과거|어제|이전|정가/.test(s)) field = o => o.price;
  if (!field) return false;
  return !candidates.every(o => Number(field(o)) === values[0]);
}
function wrongSpec(s, title) {
  if (GENERAL.test(s)) return false;
  // 붙여 쓰면 «i5 16GB» 가 «i516gb» 가 된다 — 용량은 띄어쓰기를 살린 제목에서 찾는다.
  const gb = (s.match(/\d+(?=\s*(?:gb|tb|기가|테라))/gi) || []).some(n => !new RegExp('(?:^|[^0-9])' + n + '\\s*(?:g|t|기가|테라)', 'i').test(String(title)));
  const gpu = (s.match(/(?:rtx|gtx|rx)\s*-?\s*\d{3,4}/gi) || []).some(g => !flat(title).includes(flat(g)));
  return gb || gpu;
}

/** 목록에 없는 모델을 권하는 문장. */
const MODEL_NAME = /(?:갤럭시\s*(?:북|탭|워치|버즈|폴드|플립|[sza])|아이폰|아이패드|에어팟(?:\s*(?:프로|맥스))?|맥북(?:\s*(?:에어|프로))?|버즈|그램)\s*[a-z]?\d+|[a-z]{1,8}-?\d{2,5}[a-z]{0,4}\d*/gi;
function unlisted(s, known) {
  return /추천|권(?:해|합|할)/.test(s) && !/말고|대신|않|못|없/.test(s) && (s.match(MODEL_NAME) || []).some(m => !known.includes(flat(m)));
}

/** 「」 로 적은 상품 이름이 목록에도, 질문에도, 앞선 대화에도 없다 — 모델이 지어낸 상품이다. 상품 이름의 낱말이 반 넘게 맞으면 줄여 적은 것으로 본다. */
function madeUp(s, list, known, told) {
  const titles = list.map(o => flat(`${o.title || ''} ${o.name || ''}`));
  return [...s.matchAll(/「([^」]{6,})」/g)].some(([, name]) => {
    const words = name.split(/\s+/).map(flat).filter(Boolean), whole = flat(name);
    if (words.length < 2 || known.includes(whole) || (told && flat(told).includes(whole))) return false;
    return !titles.some(t => words.filter(w => t.includes(w)).length * 2 > words.length);
  });
}

/** 앞 문장에 기대는 말 — 앞 문장을 뺐으면 혼자 서지 못한다. */
const LEANS = /^\s*(?:다만|하지만|그러나|그렇지만|그런데|그래서|따라서|그러므로|게다가|또(?:한|는)?(?=[\s,])|(?:이|그|해당)\s*(?:제품|상품|모델)|이는|이것은|이건|그건)/;

/**
 * 기록과 어긋나거나 결론을 되풀이하는 문장을 뺀다.
 *
 * @param {string} text   모델이 쓴 글 (번호는 이미 이름으로 바뀐 뒤)
 * @param {Array} lines   모델에게 준 상품들 (name · price · history · timing)
 * @param {object|null} first  결론에 쓴 상품. 없으면 살 때 이야기는 건드리지 않는다
 * @param {string} question
 * @param {{specs?:(sentence:string, items:Array)=>string[], unfounded?:(sentence:string, about:object|null)=>string, stock?:boolean, told?:string}} o
 *   stock = 첫 줄에서 재고를 모른다고 말했다, told = 앞선 대화에 나온 글, specs = 상품명에서 되짚어지지 않는 수치를 돌려주는 함수 (api/ai.js unverifiedSpecs), unfounded = 근거 없는 말이면 그 까닭 (_ai-check)
 * @returns {{text:string, dropped:string[]}}
 */
function check(text, lines, first, question, o) {
  const list = (lines || []).filter(Boolean);
  const prices = list.map(o => Number(o.price) || 0).filter(v => v > 0);
  const min = prices.length ? Math.min(...prices) : 0;
  const free = (`${question || ''} ${list.map(o => o.title || '').join(' ')}`.match(/\d+(?:\.\d+)?\s*%/g) || []).map(parseFloat);
  const dropped = [];
  const known = flat(`${question || ''} ${list.map(o => o.title || o.name || '').join(' ')}`);
  /** 바로 앞 문장이 이름을 부른 상품. */
  let last = null;
  const keep = s => {
    if (!s.trim()) return true;
    const named = list.filter(o => o.name && s.includes(o.name)), before = last;
    if (named.length) last = named.length === 1 ? named[0] : null;
    const scope = named.length ? named : (first ? [first] : list);
    const fail = why => { dropped.push(why); return false; };

    if (STOCK_CLAIM.test(s) && !UNSURE_TALK.test(s)) return fail('UNVERIFIED_STOCK');
    if (CHECKOUT_CLAIM.test(s)) return fail('UNVERIFIED_CHECKOUT');
    if (o && o.stock && ASKS_STOCK.test(s) && UNSURE_TALK.test(s)) return fail('REPEAT');
    if (FORETELL.test(s)) return fail('FORETELL');
    if (named.length === 1 && wrongOwner(s, named[0], list, before)) return fail('PRICE_OWNER');
    if (!named.length && wrongColour(s, list)) return fail('PRICE_OWNER');
    if (wrongPriceField(s, list, named, first)) return fail('PRICE_FIELD');
    const about = named.length === 1 ? named[0] : !named.length ? first || (list.length === 1 ? list[0] : null) : null;
    if (about && about.title && wrongSpec(s, about.title)) return fail('UNVERIFIED_SPEC');
    // 같은 이름으로 여러 곳에서 팔면, 그 어느 것에도 맞지 않는 말만 뺀다.
    const guesses = o && o.unfounded ? (named.length > 1 ? named : [about]).map(x => o.unfounded(s, x)) : [];
    const guess = guesses.every(Boolean) ? guesses[0] || '' : '';
    if (guess) return fail(guess);
    // «배터리는 최대 72시간» · «무게 0.83kg» — 상품명에 없는 수치. 널리 알려진 사실은 «일반적으로» 라고 밝히게 했다.
    if (o && o.specs && list.length && !GENERAL.test(s)) {
      const asked = flat(question);
      if (o.specs(s, (named.length ? named : list).map(x => ({ title: `${x.title || x.name} ${x.specs || ''}` }))).some(c => !asked.includes(flat(c)))) return fail('UNVERIFIED_SPEC');
    }
    if (/(?:^|[^\d,.])0\s*원/.test(s)) return fail('ZERO_PRICE');
    if (list.length && (unlisted(s, known) || madeUp(s, list, known, o && o.told))) return fail('UNLISTED_PRODUCT');
    // 1) 살 때 이야기 — 결론에 쓴 상품이면 이미 말했다. 다른 상품이면 그 상품의 판정과 맞아야 한다.
    const buy = BUY_TALK.test(s), wait = WAIT_TALK.test(s);
    if (buy || wait) {
      if (first && (!named.length || named.includes(first))) return fail('TIMING_REPEAT');
      const judged = named.filter(o => o.timing);
      if (judged.length && buy && wait) return fail('TIMING_MIXED');
      // 어느 상품인지, 근거가 무엇인지 없는 «지금 사세요». 상품 없이 «지금 사도 되는지 말해 드려요» 라고 하는 것은 서사가 하는 일을 말한 것이다.
      if (buy && !judged.length && (list.length || !/는지|할지|살지|말지/.test(s))) return fail('TIMING_UNSUPPORTED');
      if (!judged.every(o => (buy ? good(o.timing) : o.timing.call === 'wait' || o.timing.call === 'unsure'))) return fail('TIMING_CONFLICT');
    }
    if (first && first.timing && first.timing.call === 'unknown' && (!named.length || named.includes(first)) && onlyThin(s.replace(first.name, ' '))) return fail('TIMING_REPEAT');
    if (first && first.name && named.every(x => x === first) && repeats(s, first)) return fail('REPEAT');
    // 결론에서 이미 추천한 상품을 까닭 없이 한 번 더 추천하는 문장.
    if (first && named.length === 1 && named[0] === first && /추천/.test(s)
      && s.replace(first.name, '').replace(/[^가-힣A-Za-z0-9]/g, '').length <= 14) return fail('REPEAT');
    // 2) «역대 최저가» — 기록에서 정말 그럴 때만. 확인된 상품이 없으면 언제나 지어낸 말이다.
    if (RECORD_LOW.test(s) && !/(?:아니|않|없|못)/.test(s)) {
      const near = /수준|근처|가까/.test(s) ? 1.03 : 1;
      // A statement of the observed historical low is not a claim that today's price is at that low.
      const values = amounts(s);
      const observedLow = !/현재|지금|오늘|역대|사상|수준|근처|가까/.test(s)
        && /(?:기록(?:상|의)?|관측(?:된)?|확인된)\s*(?:중\s*)?최저(?:가|\s*가격)/.test(s)
        && values.length === 1 && scope.length && scope.every(o => o.history && Number(o.history.low) === values[0]);
      if (!observedLow && (!scope.length || !scope.every(o => o.history && o.history.low > 0 && o.price <= o.history.low * near))) return fail('FALSE_LOW');
    }
    // 3) «가장 저렴한» — 이름을 붙여 말한 상품이 정말 목록에서 가장 쌀 때만.
    if (named.length === 1 && list.length > 1 && CHEAPEST.test(s) && !/중\s*(?:하나|에서도)/.test(s) && Number(named[0].price) > min) return fail('FALSE_CHEAPEST');
    // 4) 가격 비율 — 데이터에서 나오는 값만 (반올림 1%까지).
    if (list.length && PRICE_WORD.test(s)) {
      const nums = (s.match(/\d+(?:\.\d+)?(?=\s*(?:%|퍼센트|프로(?![가-힣A-Za-z0-9])))/g) || []).map(Number);
      if (nums.length) {
        const ok = scope.concat(named.length ? [] : list).flatMap(o => percentsOf(o, list)).concat(free);
        if (!nums.every(n => ok.some(v => Math.abs(v - n) <= 1))) return fail('UNVERIFIED_PERCENT');
      }
    }
    return true;
  };
  /*
   * 다른 상품을 말한 문장을 뺐으면 그 말을 잇는 문장도 뺀다 — 남기면 결론의 상품을 두고 한 말로 읽힌다.
   * («「아크로 프로버즈」는 화이트예요. 다만 버즈3 프로는 아니에요.» 에서 앞 문장만 빠져, 버즈3 프로를 두고 «버즈3 프로는 아니에요» 라고 했다. 실측 2026-12-28)
   */
  let astray = false;
  const stays = (s, i) => {
    if (!s.trim()) return true;
    const names = list.some(o => o.name && s.includes(o.name)), quoted = /「[^」]+」/.test(s);
    // 같은 줄이면 다른 이름이 나올 때까지, 다음 줄이면 앞 문장에 기대는 말일 때만.
    if (astray && !names && !quoted && (i > 0 || LEANS.test(s))) { dropped.push('DANGLING'); return false; }
    const ok = keep(s);
    astray = !ok && (first ? (names || quoted) && !s.includes(first.name) : quoted && !names);
    return ok;
  };
  // «한국인의 라면! 맛있게 매운» 처럼 이름 속에 든 느낌표에서는 문장을 끊지 않는다.
  const whole = list.map(o => String(o.name || '')).filter(n => /[.!?。]\s/.test(n)).reduce((t, n) => t.split(n).join(n.replace(/([.!?。])\s+/g, '$1\u0001')), String(text || ''));
  const thin = !!(first && first.timing && first.timing.call === 'unknown');
  const out = sentences(whole).map(l => l.map(s => s.replace(/\u0001/g, ' ')).filter(stays).map(s => (thin && !list.some(o => o !== first && o.name && s.includes(o.name)) ? withoutThin(s) : s)).join(' ')).join('\n')
    // 우리가 아는 것은 SEOSA 가 모은 기록뿐이다. «역대» 는 그보다 넓은 말이다.
    .replace(/(?:역대|사상)\s*최저가?/g, '기록 중 최저가')
    .replace(/^\s*[-*•]\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  // 앞 문장을 뺐으면, 남은 글이 «다만» 으로 시작할 까닭이 없다.
  return { text: dropped.length ? out.replace(/^(?:다만|하지만|그러나|그렇지만|그런데|그래도|그래서|따라서|그러므로|그리고|게다가|또한|또)[\s,]+/, '') : out, dropped };
}

/** 사람이 다음에 물을 만한 말 — 지금 답할 수 있는 것만, 많아야 둘. */
function followups(o) {
  const out = [];
  const picks = o.picks || [], lines = o.lines || [];
  if (!picks.length) return out;
  const call = picks[0].timing ? picks[0].timing.call : '';
  if ((call === 'wait' || call === 'unsure') && !picks.slice(1).some(x => good(x.timing))) out.push('지금 사도 되는 비슷한 거 찾아줘');
  else if (call === 'unknown' && o.timing) out.push('비슷한 거랑 가격 비교해줘');
  if (picks.length > 1 && !o.compared) out.push('둘 중에는 뭐가 나아?');
  if (o.searched && !o.cheaper && picks[0].price > Math.min(...lines.map(l => Number(l.price) || Infinity))) out.push('더 싼 건 없어?');
  return out.slice(0, 2);
}

module.exports = {
  callFor, RENTED, TOO_CHEAP, asksSize, asksWhy, asksWhen, asksTiming, asksRecommend, asksDiscount, asksStock, focusOf, ordinals, points, namesOff, onlyTiming, lead, discount, unseen, sellerOnly, instead, cheaperUnknown, beside, check, followups, good,
  _internal: { BUY_TALK, WAIT_TALK, sentences, percentsOf, NO_RECORD }
};
