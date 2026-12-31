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
/* 그 제품에 맞으면 되는 물건을 찾는 말인가 («닌텐도 스위치 2 파우치» · «네스프레소 캡슐» · «HP 프린터 잉크»). «캡슐 커피머신» 은 기계를 찾는 말이다. */
const fitsOther = q => FOR_OTHERS.test(q) || SPARE.test(q) || /파우치|슬리브|보관함|수납함|정리함|이어\s*(?:캡|패드|쿠션)|리필모|시계\s*줄|강화\s*유리|컨트롤러|조이콘|게임\s*패드|게임\s*(?:칩|타이틀)?$|잉크|토너|카트리지|내솥|(?:네스프레소|돌체\s*구스토|버츄오|nespresso)[^?]*(?:캡슐|커피)(?!\s*(?:커피\s*)?(?:머신|기계|메이커))/i.test(q);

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
  return literal(w, title) || related(w, title);
}
/** «애플» 과 에어팟처럼, 상품명에 회사 이름 없이 제품 이름만 적힌 것. */
function related(word, title) {
  const fam = FAMILY.find(([brand]) => brand.test(flat(word)));
  return !!fam && fam[1].test(String(title || '').toLowerCase()) && !FOR_OTHERS.test(String(title || ''));
}

/*
 * «케이스만 파는 상품은 빼줘» · «액세서리 같은 거 말고» · «리퍼는 싫어» — 빼 달라는 것과 «빼 줘» 사이에 다른 말이 낀다.
 * 식별 규칙은 «말고 · 제외» 바로 앞 낱말만 떼어 내서, 이런 말에서는 빼 달라는 케이스를 찾는 말로 읽었다 (에어팟을 두고 «찾지 못했어요»).
 * 낀 말을 걷어 «케이스 제외» 로 바꿔 읽는다.
 */
const [REFUSE, UNWANTED] = (() => {
  const no = '(?:말고|말구|빼(?:고|줘|주[가-힣]*|서|야|자|면)?(?![가-힣])|제외[가-힣]*|걸러[가-힣]*|거르고|싫(?!증|어할)[가-힣]*|필요\\s*없[가-힣]*|관심\\s*없[가-힣]*|(?:보여|추천해|알려)\\s*주지\\s*(?:마|말|않)[가-힣]*|원(?:하지|치)\\s*않[가-힣]*)';
  const that = '(?:같은|파는|판매하는|판매\\s*중인|들어\\s*있는|들어간|올린|적힌|나오는|만든|포함(?:된|한)|딸린)', sort = '(?:단품|상품|제품|물건|거|것|건|게|걸|글|곳|데|매물|종류|애)(?:들)?', tail = '(?:은|는|을|를|이|가|도)?\\s*(?:다|전부|모두|좀|꼭|제발)?\\s*';
  const spare = '(?:케이스|커버|필름|[액악]세[서사]리|부속품?|부품|소모품|충전기|거치대|스트랩|필터|호환[품용]?|중고[품폰]?|리퍼(?:비시)?[품폰]?|전시품?|반품|한\\s*쪽|유닛|낱개|(?:해외\\s*)?직구)';
  return [[new RegExp(`[^\\s,.?!]+\\s+(?:없는|빠진)\\s*${sort}${tail}${no}`, 'g'), new RegExp(`([^\\s,.?!]+?)만?\\s+(?:${that}\\s*)+(?:${sort})?${tail}${no}`, 'g')], new RegExp(`(${spare})만?\\s*(?:${sort})?${tail}(?:${no}|안\\s*(?:돼|되|사|살|볼|봐)[가-힣]*)`, 'g')];
})();
/** 싫다고 한 이름과 지나가며 말한 이름은 따로 읽는다 (_ai-refusal.js). */
const REFUSAL = require('./_ai-refusal')({
  isMaker: w => isMaker(w), isGrade: w => GRADE_WORD.test(w), kindsOf: t => kindsOf(t), coloursOf: t => coloursOf(t), sizesIn: t => sizesIn(t), hasPart: t => hasPart(t), fitsOther: t => fitsOther(t), core: t => coreQuery(t), named, related,
  groups: (() => { let g = null; return () => (g = g || { makers: MAKERS, all: MAKERS.concat(MORE_MAKERS.map(m => m.names), LINE_NAMES, require('./_ai-v32-brands').BRANDS.map(b => b[1])) }); })()
});
/** 본체 · 세트처럼 상품 이름에 흔히 적히는 말은 «○○만 파는 거 말고» 라고 해도 이름으로 빼지 않는다. */
const tidyRest = text => text.replace(REFUSE[0], ' ').replace(REFUSE[1], (_, what) => (/^(?:본체|본품|기기|세트)$/.test(what) ? ' ' : `${what} 제외 `)).replace(UNWANTED, '$1 제외 ');
const tidy = question => tidyRest(REFUSAL.read(question).text);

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
  const refusal = REFUSAL.read(question, list), said0 = tidyRest(refusal.text), positive = flat(AIID.splitNegations(said0).positive);
  // «삼성도 괜찮아» — 다시 원한다고 말한 브랜드는 푼다.
  const carried = ((before && before.avoid) || []).filter(w => !positive.includes(flat(w)));
  const refused = refusal.names.map(REFUSAL.refuses).concat(carried.map(w => REFUSAL.refuses(REFUSAL.partsOf(w))));
  const c = AIID.buildContract({ query: '', userText: said0, titles: list });
  CS.applyConditions(c, (before && before.conditions) || []);
  const said = (c.excluded || []).map(sub => ({
    sub, text: String(sub.text || '').replace(/,/g, ' ').trim(), words: [...(sub.anchors || []), ...(sub.words || [])]
  }));

  const hits = it => {
    const title = String((it && it.title) || '');
    if (refused.some(is => is(title))) return true;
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
  const avoid = [...new Set(carried.concat(refusal.names.map(parts => parts.join(' ')).filter(t => t.length <= AVOID_LEN), fresh))].slice(-MAX_AVOID);
  const conditional = !!(c.condition && c.condition.excluded && c.condition.excluded.size) || !!(c.excludedColors && c.excludedColors.size);
  return { hits, avoid, any: refused.length > 0 || said.length > 0 || conditional };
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
/**
 * «10만원 넘는 건 빼줘» 는 10만원까지 보자는 말이다. 예산을 읽는 규칙(_shopintent)은 «10만원 넘는» 만 보고 10만원부터 찾았고,
 * «5만원 이하는 빼줘» 는 5만원까지 찾았다 (실제 GPT 시험 2026-12-29). 빼 달라는 말까지 읽어 «10만원 이하» · «5만원 이상» 으로 고쳐 적는다.
 */
const BUDGET_REFUSED = (() => {
  const money = '(\\d[\\d,.]*\\s*(?:만\\s*(?:\\d+\\s*천)?|천|백)?\\s*원?)\\s*(?:대\\s*)?(?:을|를|이|은|도)?\\s*', what = '\\s*((?:[^\\s,.?!]+\\s+){0,3}?)';
  const drop = '(?:다\\s*|전부\\s*|모두\\s*|좀\\s*|너무\\s*|(?:쓰|사|내|주|들이)기\\s*)?(?:빼(?:고|줘|주[가-힣]*|서|자|면)?(?![가-힣])|제외[가-힣]*|말고|말구|걸러[가-힣]*|거르고|싫(?!증)[가-힣]*|(?:안|못)\\s*(?:돼|되|사|살|산다|삽|볼|봐|써|쓰|쓸|쓴다|씁|내|낼|냅|줘|주|줄|들이)[가-힣]*|필요\\s*없[가-힣]*|(?:쓸|살|낼|줄|들일)\\s*(?:생각|마음|돈|여유)(?:은|는|이|도)?\\s*없[가-힣]*|(?:쓰|사|내|주|들이)고\\s*싶(?:지|진)[가-힣]*\\s*않[가-힣]*|보여\\s*주지\\s*(?:마|말)[가-힣]*';
  const over = '(?:넘(?:는|어가는|어간|긴|게(?:까지)?|기[는면긴]|으면|어가면|어서)|초과(?:하는|되는|하면|되면|해서|한|인)?|보다\\s*(?:더\\s*)?(?:비싼|비싸면|높은|높으면)', dear = '|부담[가-힣]*|비싸(?!도|더라도|\\s*봐야|\\s*봤자)[가-힣]*|무리[가-힣]*|곤란[가-힣]*|힘들[가-힣]*|어려[가-힣]*|아[까깝][가-힣]*|[에오]바[가-힣]*|오버[가-힣]*)', josa = '(?:은|는|을|를|이|가)?';
  // «7만원 넘게는 못 써» 를 7만원부터로 거꾸로 읽었다 (말투 시험 2026-12-29).
  return [[`${money}${over})${josa}${what}${drop}${dear}`, '이하'], [`${money}(?:안\\s*넘(?:는|게|기는|기게|었으면|어야|으면)|넘(?:지|기지)(?:는|만|도)?\\s*(?:않[가-힣]*|말[가-힣]*|마[가-힣]*))()`, '이하'], [`${money}이상(?:인|의|되는|이면|일\\s*경우)?${josa}${what}${drop}${dear}`, '미만'],
    [`${money}(?:이하(?:인|의|로)?|미만(?:인|의|으로)?|(?:밑|아래|안쪽)(?:으?로)?|안\\s*되는|못\\s*되는|보다\\s*(?:더\\s*)?(?:싼|저렴한|낮은))${josa}${what}${drop})`, '이상']].map(([re, word]) => ({ re: new RegExp(re), word }));
})();
const PRICED_THING = /^(?:(?:거|것|건|걸|게|애|물건|상품|제품|모델|종류|매물|가격|가격대)(?:들)?|짜리)$/;
function budgetSense(question) {
  const s = String(question || '');
  for (const { re, word } of BUDGET_REFUSED) {
    const m = re.exec(s);
    if (!m || !/[만천백원]/.test(m[1])) continue;
    // 빼 달라는 것이 값이 아니라 회사나 색이면(«100만원 이하로 삼성은 빼줘») 그대로 둔다. «100만원 넘는 노트북은 빼줘» 의 노트북은 남긴다.
    const words = m[2].split(/\s+/).filter(Boolean).map(w => (PRICED_THING.test(w) ? w : w.replace(/(?:은|는|을|를|이|가|도)$/, '')));
    if (!words.every(w => PRICED_THING.test(w) || (kindsOf(w).length && !isMaker(w)))) continue;
    return `${s.slice(0, m.index)}${m[1].trim()} ${word} ${words.filter(w => !PRICED_THING.test(w)).join(' ')} ${s.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();
  }
  return s;
}
function budgetOf(constraints, plan, o) {
  const c = constraints || {};
  const p = plan || {};
  let max = 0, min = 0;
  if (!c.conflict && (c.budgetMax || c.budgetMin)) { max = c.budgetMax || 0; min = c.budgetMin || 0; }
  else if ((p.maxPrice || p.minPrice) && (!o.known || MONEY_TALK.test(o.question || ''))) { max = p.maxPrice || 0; min = p.minPrice || 0; }
  // «0원으로» · «공짜로» 도 예산이다.
  if (!max && FREE.test(o.question || '')) max = 1;
  // «더 비싼 거 있어?» 는 보여 준 것 가운데 가장 비싼 것보다 비싸야 한다.
  if (o.over > 1 && asksDearer(o.question)) min = Math.max(min, o.over + 1);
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
// «G502 LIGHTSPEED» 의 «502 L» 은 502리터가 아니다 — 모델 번호를 용량으로 떼어 내어 모델을 말하지 않은 것으로 읽었다.
const SPEC = /\d+(?:\.\d+)?\s*(?:(?:gb|tb|kg|g|ml|l|w|hz|mah|cm|mm)(?![a-wyz])|기가|테라|인치|형|그램|리터|와트|헤르츠|세대|매|개입?|팩|롤|구|인용|평|단계)(?![a-z가-힣]*\d)/gi;
const MODEL = /[a-z]{1,8}[-\s]?\d{1,5}[a-z]{0,3}\d*|(?:버즈|아이폰|에어팟\s*(?:프로|맥스)?|아이패드(?:\s*(?:프로|에어|미니))?|그램|워치(?:\s*울트라)?|플립|폴드|갤럭시\s*[북탭]|픽셀|스위치|플레이스테이션|플스|모멘텀|리전|퀘스트|시리즈)\s*\d+/i;
/** «에어팟 프로 3세대» 의 세대는 모델이고, «13세대 i5» 의 세대는 부품이다. */
const GENERATION = /(?:에어팟|아이패드|펜슬|키보드\s*폴리오|에코|킨들)[^\d]{0,6}\d+\s*세대/;
/**
 * 규격 — 여러 회사 상품에 똑같이 적히는 말이라 상품 하나를 가리키는 모델 번호가 아니다. 맞는지는 _ai-traits 의 SPECS 가 본다.
 * «SPF50 선크림» 을 모델로 읽어 «SPF50+» 선크림에 «플러스가 더 붙어 있어요» 라 하고, «HDMI 2.1 케이블» 은 찾아 놓고 «찾지 못했어요» 라고 했다 (말투 시험 2026-12-30).
 */
const STANDARD = /(?<![a-z])(?:u?spf\s*\d{2}\s*\+?|upf\s*\d{2}\s*\+?|hdmi\s*\d(?:\.\d)?(?![\dkm]|\s*(?:개|포트|구)(?![가-힣]))|usb\s*\d(?:\.\d)?(?![\dm]|\s*(?:in|개|포트|구)(?![가-힣]))|(?:wi-?fi|와이파이)\s*\d\s?e?(?![a-z0-9.])|pcie\s*\d(?:\.\d)?|gen\s*\d(?![\d.])|(?:pd|qc)\s*\d\.\d|m\.2|ddr\s*\d|pm\s*(?:2\.5|10)|(?:블루투스|bluetooth)\s*\d\.\d|cat\.?\s*\d[ae]?(?![a-z0-9])|\d+\s*k(?=\s*(?:순?금|골드|목걸이|반지|귀걸이|팔찌)))|(?<![a-z\d.,])\d[\d,.]*\s*(?:iu|ah|mg|mcg|kwh?|dpi|pa|rpm|cc|w|v)(?![a-z0-9])/gi;
/** 규격을 뺀 이름. 규격밖에 없으면 그대로 («KF94» · «SPF50»). */
const sansStandard = text => { const own = String(text || ''), s = own.replace(STANDARD, ' ').replace(/\s+/g, ' ').trim(); return s !== own && /[가-힣a-z]{2}/i.test(s) ? s : own; };
/**
 * 영어 낱말 뒤의 «4포트» · «3단» · «4K» 는 모델 번호가 아니라 개수나 규격이다 («USB 4포트 허브» · «LED 3단 스탠드» · «HDMI 4K 케이블»).
 * «USB 4» 를 모델로 읽어, 물어본 그대로인 「USB 3.0 허브 4포트」 를 두고 다른 모델이라며 «찾지 못했어요» 라고 했다 (말투 시험 2026-12-30).
 */
const MEASURED = /(?<=[a-z]\s+)(?:\d{1,2}(?:\.\d)?\s*(?:포트|채널|핀|도어|겹|종(?!류)|색|층|축|배속|켤레|온스|장|칸|줄|단(?!독)|입|년|일|시간|분|병|미터|메가|중(?!에)|mp|k(?![a-z0-9])|m(?![a-z0-9]))|[2-6]\s*면|(?:360|270|180|120|90|45)\s*도|\d+\s*(?:루멘|만\s*화소|lm(?![a-z]))|\d{4,5}\s*k(?![a-z0-9]))|(?<![\d.])\d\s*in\s*\d(?!\d)/gi;
const namesModel = text => {
  const s = sansStandard(String(text || '').normalize('NFKC'));
  return GENERATION.test(s) || MODEL.test(s.replace(MEASURED, ' ').replace(SPEC, ' '));
};

/* ── 이미 보여 준 상품 ─────────────────────────────────────────── */

const NOT_THIS = /(?:이거|이것|그거|그것|저거|(?:이|그|저)\s*(?:제품|상품|모델)|방금\s*(?:거|것)|추천(?:한|해\s*준)\s*(?:거|것))\s*(?:은|는)?\s*말고/;
const ANOTHER = /다른\s*(?:거|것|걸|건|상품|제품|모델|후보|브랜드)|또\s*(?:없|다른)|말고\s*(?:또|더)|(?<![가-힣])(?:더|또)\s*(?:추천|보여|찾아|골라)|^\s*(?:(?:그럼|혹시|아니|음|근데)\s+)?(?:더|또)\s*(?:뭐\s*|볼\s*(?:거|만한\s*거)\s*)?(?:있|없)[가-힣]*\s*[?？!.~]*\s*$/;
/** 새 후보를 찾는 말 — 화면에 상품이 있어도 다시 찾아야 한다. */
const FIND_MORE = /비슷한\s*(?:거|것|걸|건|상품|제품|모델)|더\s*(?:보여|추천|찾)/;

/** «비슷한 거» · «비슷한 이어폰» · «비슷한 가격대로». «비슷해?» · «비슷한 거야?» · «비슷한 성능이야?» 는 찾는 말이 아니다. */
const SIMILAR = /(?:비슷|유사)한\s*(?!(?:[거건]\s?(?:야|지|죠|니|가|예요|에요|인가)|[가-힣]{1,8}(?:이?야|이지|이죠|이니|이?예요|이에요|인가|인지))요?\s*[?!.~]*\s*$)[가-힣]/;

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
const skipsShown = q => { const s = String(q || ''); return NOT_THIS.test(s) || ANOTHER.test(s) || anotherKind(s) || (SIMILAR.test(s) && !/비교/.test(s)); };
/** «다른 이어폰 보여줘». «다른 이어폰보다 나아?» · «다른 색은?» 은 지금 보는 상품 이야기다. */
function anotherKind(s) {
  const m = /다른\s+([가-힣A-Za-z]+(?:\s+[가-힣A-Za-z]+)?)([^?.!]*)/.exec(s);
  return !!m && kindsOf(m[1]).length > 0 && !/보다|비교|차이|처럼|만큼|대비|(?:이랑|랑|하고|[과와])(?=\s|$)/.test(m[1] + m[2]);
}
const BETTER = /(?:더|좀)\s*(?:좋|나은|괜찮|가벼|가볍|조용|예쁜|이쁜|고급|최신|센|강한|편한)[가-힣]{0,3}\s*(?:거|것|건|걸|상품|제품|모델)|(?<![가-힣])(?:상위|윗|상급|(?:한|1)\s*(?:단계|급)\s*(?:더\s*)?(?:위|높은))\s*(?:급\s*)?(?:거|것|걸|건|상품|제품|모델|기종|버전|라인)/;
/** «더 시원한 거 있어?» · «이거보다 튼튼한 걸로» · «더 성능 좋은 거» — 말이 무엇이든 보던 것보다 더한 것을 찾는 말. «더 필요한 거» · «더 궁금한 거» 는 아니다. */
const MORE_SO = /(?:(?<![가-힣])더|(?:(?<![가-힣])(?:(?:이|그|저)(?:\s?(?:거|것|제품|상품|모델))?|(?:방금|아까)\s*(?:본\s*)?(?:거|것)|\d\s*번(?:째)?(?:\s*(?:거|것))?)\s*보(?:다|단)(?:\s*더)?))\s*((?:[가-힣A-Za-z]+\s+){0,2}?[가-힣]+)\s*(?:거|것|걸|건|상품|제품|모델|기종|버전|사양|스펙|등급)(?!\s*(?:이?야|이?에요|예요|인가|이?지|이?죠|이?니|입니|같|맞|뭐|뭔|무엇|무슨|어느|어떤))/;
/** 보여 준 것 가운데서 고르는 말 («둘 중에 더 좋은 건 뭐야?»). */
const OF_THESE = /(?:둘|셋|넷|이|그|저|얘네|쟤네|[2-9]개|두\s*개|세\s*개|네\s*개)\s*중(?:에|에서|엔)?(?=\s)/;
const NOT_MORE_SO = /^(?:필요한|궁금한|남은|산|본|아는|있는|없는|한|준|온|된|만한|말한|얘기한|이야기한|추천한|싼|저렴한)$/;
const nieun = w => { const c = String(w || '').charCodeAt(String(w || '').length - 1) - 0xAC00; return c >= 0 && c < 11172 && c % 28 === 4; };
/** «더 비싼 거 있어?» — 보여 준 것보다 비싼 것을 찾는 말. */
const asksDearer = q => !OF_THESE.test(String(q || '')) && /(?:(?<![가-힣])(?:더|좀|조금)|보(?:다|단))\s*(?:더\s*)?(?:비싼|고가|가격(?:대)?(?:이|가)?\s*(?:높은|있는))\s*(?:거|것|걸|건|상품|제품|모델|[가-힣]{2,})?/.test(String(q || '')) && !/비싼\s*(?:거|것|건)?\s*(?:아니|이유|까닭|이야|야|지|편)|왜/.test(String(q || ''));
/** «이거 더 좋은 거야?» 는 다른 것을 찾는 말이 아니다. */
const BETTER_ONE = new RegExp(`(?:${BETTER.source})(?!\\s*(?:이?야|이?에요|예요|인가|이?지|이?죠|이?니|입니|같|맞|뭐|뭔|무엇|어느|어떤))`);
/** 앞에서 본 것이 아닌 상품을 찾는 말 («비슷한 거» · «다른 브랜드는?» · «더 좋은 거 없어?») — 검색어에 앞 상품의 이름이 남아 있어도 그 이름만 찾는 말이 아니다. */
const wantsOther = q => { const s = String(q || ''); return (skipsShown(s) || SIMILAR.test(s) || BETTER.test(s)) && !/같은\s*(?:회사|브랜드|메이커)/.test(s); };
/** «비슷한 거 삼성으로» 의 삼성 — 지켜야 할 새 조건이다. «에어팟이랑 비슷한 거» 의 에어팟은 견주는 말이라 ''. */
function addedMaker(question) {
  const s = String(question || ''), m = /(?:비슷한|유사한|다른)\s*\S+|말고/.exec(s);
  const after = m ? tokens(s.slice(m.index + m[0].length)) : [], by = [...s.matchAll(/(\S+?)으?로(?=[\s?!.~]|$)/g)].map(x => x[1]);
  return after.concat(by).find(w => isMaker(w) && !kindsOf(w).length) || '';
}
const wantsMore = q => skipsShown(q) || FIND_MORE.test(String(q || '')) || asksCheaper(q);

/* ── 지금 사기 좋은 것 찾기 ────────────────────────────────────── */

/** «지금 살 만한 거 추천해줘» · «오늘 싸게 나온 노트북 있어?» · «핫딜». 상품 하나를 두고 «지금 사도 되는 거야?» 라고 묻는 말은 아니다. */
const BUYABLE_RE = /살\s*만한|(?:지금|오늘|요즘|요새|당장|이번\s*(?:주|달))\s*(?:에|은|엔)?\s*(?:바로\s*)?(?:사(?:도|면|기)\s*(?:되는|돼는|좋은|괜찮은|딱\s*좋은)|살\s*만한|싸게\s*(?:나온|파는|살|팔)|싼|저렴한|저렴하게|할인|세일|내려간|내린|떨어진)|핫\s*딜|특가|떨이|세일\s*(?:중|하는)|할인\s*(?:중|하는)|(?:가격|값)(?:이|도)?\s*(?:많이\s*)?(?:내려간|내린|떨어진)\s*[가-힣A-Za-z]|(?:(?:제일|가장|젤)\s*|많이|크게|확|대폭)\s*(?:(?:많이|크게|확)\s*)?(?:내려간|내린|떨어진|싸진|저렴해진|할인(?:된|하는|한|되는)?|세일(?:하는|한|된)?)\s*(?:거|건|것|게|상품|제품|물건|애)/;
/** «요즘 제일 많이 떨어진 거 뭐야» — 내린 폭이 가장 큰 것을 묻는 말. */
const MOST_DOWN = /(?:제일|가장|젤|최고로)\s*(?:많이|크게|확)?\s*(?:내려간|내린|떨어진|싸진|저렴해진|할인(?:된|하는|한|되는|율)?|세일(?:하는|한|된)?)/;
const asksMostDown = q => MOST_DOWN.test(String(q || ''));
/** 때와 묻는 말 — «이번 주에 뭐 사면 좋아?» 에는 찾는 상품이 없다. «주에» 를 상품으로 읽어 아무 선물이나 찾았다 (실제 GPT 시험 2026-12-29). */
const NO_THING = /^(?:많이|제일|가장|젤|크게|확|대폭|최근|할인율|폭|주에?|주말\S*|달에?|하루|아침|점심|저녁|밤|시간|심심\S*|쇼핑\S*|지름\S*|지를\S*|질러\S*|사지\S*|살지\S*|살까\S*|사야\S*|사볼\S*|모르겠\S*|모르\S*|몰라\S*|고민\S*|좋을지\S*|좋은지\S*|돈\S*|월급\S*|보너스\S*|용돈\S*|생겼\S*|남았\S*|남는\S*|들어왔\S*|싶은\S*|사고\S*|필요한\S*|딱히|그런데|근데|마침|막상|사람들\S*|다들|남들\S*|거지|건지|게(?:요|여|야|있\S*|없\S*)?|걸까\S*|것\S*)$/;
const buyNoun = q => coreQuery(q).split(' ').filter(w => w && !NO_THING.test(w)).join(' ');
/** «오늘 뭐 사지?» — 무엇을 살지 정하지 않은 말. «집들이 선물 뭐 사지?» · «노트북 뭐 사야 돼?» 는 그 물건을 골라 달라는 말이다. */
const WHAT_TO_BUY = /(?:뭐|뭘|무엇을)\s*(?:좀\s*)?(?:사면|살까|살지|사지|사야|사는\s*게)/;
/*
 * «지금 그래픽카드 사면 호구야?» · «에어컨 지금 사도 돼?» — 상품 하나가 아니라 종류를 두고 지금 사도 되는지 묻는 말이면 그 종류를, 아니면 '' 를 돌려준다.
 * 종류에는 정해진 값이 없어서 일반 이야기만 하거나 아무 상품 하나의 판정으로 답했다 (실제 GPT 시험 2026-12-29). 지금 사도 되는 것이 있는지 찾아 답한다.
 * 여름 · 블프처럼 때를 견주는 말은 일반 질문이고, «아이폰 지금 사도 돼?» 는 그 상품을 묻는 말이다.
 */
const NOW_ASK = /호구|손해|바가지|이득|사도\s*(?:돼|되|될|됨|괜찮|좋)|사면\s*(?:안\s*)?(?:돼|되|될|됨|좋)|사면\s*(?:좀\s*|더\s*|제일\s*)?(?:싸|싼|쌈|저렴|이익)|사기\s*(?:좋|괜찮|어때|어떰)|사는\s*(?:게|거|것이)\s*(?:맞|좋|괜찮|낫|나아|나을|싸|싼|이익)|살까|살\s*만\s*(?:해|한가|하나|함)|말까/;
const NOW_WORD = /지금|요즘|요새|오늘|당장|바로|이번\s*(?:주|달)/;
const OTHER_TIME = /여름|겨울|봄에|가을|설날?|추석|명절|블프|블랙\s*프라이|연말|연초|내년|다음|나중|언제|까지|\d\s*월|몇\s*월|세일\s*때|기다(?:릴|려|리)/;
const MORE_KINDS = /그래픽\s*카드|(?<![a-z])(?:ssd|hdd|cpu|gpu|ram)(?![a-z])|(?<![가-힣])램(?![가-힣])|메인\s*보드|캣타워|매트리스|유모차|카시트|정수기|비데|식기\s*세척기|안마\s*의자|마사지건|블랙박스|네비게이션|내비게이션|패딩|운동화|자전거/i;
/** «겨울 이불» 의 겨울은 때가 아니라 물건 이름이다. */
const SEASON_GOODS = /(?:여름|겨울|봄|가을)(?:용|철)?\s*(?=이불|옷|패딩|코트|자켓|재킷|점퍼|침구|신발|부츠|장갑|모자|바지|원피스|니트|커튼|양말|잠옷|내복|샌들|슬리퍼|커버|매트)/g;
/** @param {boolean} [talking]  상품을 두고 이야기하던 중인가 — 그때는 사전에 없는 말을 물건 이름으로 읽을 때 더 조심한다. */
function asksKindNow(question, talking) {
  const s = String(question || '');
  if (!NOW_ASK.test(s) || !(NOW_WORD.test(s) || /사도\s*(?:돼|되|될|됨)|호구|말까/.test(s)) || OTHER_TIME.test(s.replace(SEASON_GOODS, ''))) return '';
  return onlyKind(s, s.replace(/호구\S*|손해\S*|바가지\S*|이득\S*|이익\S*|살\s*만\s*(?:해|한가|하나|함)\S*|말까\S*|(?:맞|괜찮|좋)(?:아|나|을까|은가|은|니)\S*|(?<![가-힣])(?:낫|나아|나을)\S*|(?<![가-힣])(?:싸|싼|쌈|저렴)\S{0,4}(?=[\s?!.,]|$)|(?<![가-힣])때(?:야|인가|예요|일까|임|지|냐|니)\S*/g, ' '), !!talking);
}
/*
 * 사전에 없는 물건 이름인가 («젖병소독기» · «크리스마스 트리» · «김장통»). 사전에 있는 종류만 알아들어서, 이런 말에는 찾아보지도 않고 «가격 기록이 없다» 고 했다 (실제 GPT 시험 2026-12-29).
 * 색 · 크기 · 회사 이름이나 말끝이 남은 말은 아니다. 이야기하던 상품이 있으면(talking) 말끝이 물건 이름처럼 생긴 것만 본다.
 */
const TALK_END = /(?:는데|은데|인데|한데|던데|는지|은지|을지|을까|는거|은거|한거|어서|아서|해서|니까|려고|지만|면서|거든|네요|어요|아요|세요|니다|하고|하면|되면|으면|(?:이|니|르|있|없|같|크|싸|오)면|다고|라고|대로|처럼|보다|만큼|짜리|마다|이나|든지|한테|에게|으로|에서|부터|번째|던|해도|아도|어도)$/;
const NOT_GOODS = /^(?:안|못|품질|성능|디자인|배송\S*|리뷰\S*|평점|할인\S*|세일\S*|쿠폰|카드|포인트|적립|무이자|할부|물건|상품|제품|모델|브랜드|종류|세트|용량|크기|사이즈|색상?|컬러|정품|중고|새거|새제품|신형|구형|최신형?|신상|국산|해외|직구|병행|온라인|오프라인|매장|쿠팡|네이버|지마켓|옥션|가격|시세|환율|경기|날씨|진짜|정말|솔직히|그냥|급\S*|선물\S*|생필품|가전|전자제품|아무거나|여기|거기|저기|보기|분위기|이야기|얘기|시기|용기|인기|후기|초기|위기|감기|무게|두께|하나|두개|세개|둘다|전부|모두|이번|다시|또|한번|미리|빨리|일단|우선|벌써|아직|사람|친구|엄마|아빠|부모님|남편|아내|회사|학교|집|차|땅|돈|금|은|달러|(?:비트)?코인|이더리움|가상화폐|암호화폐|주식|펀드|채권|보험|대출|적금|예금|복권|로또|아파트|빌라|오피스텔|주택|부동산|상가|전세|월세|항공권|비행기표?|기차표|호텔|숙소|여행|티켓|입장권|콘서트|요금제|자동차|중고차|전기차|신차|경차)$/;
const THING_END = /(?:옷|[가-힣]기|등|대|함|통|장|솥|컵|복|채|팬|병|칼|건|단|판|틀|망|포|화|복|제|트리|텐트|식탁|의자|책상|침대|소파|쇼파|매트|이불|베개|우산|양산|가방|지갑|신발|부츠|구두|모자|장갑|양말|목도리|캐리어|트롤리|다리미|선반|행거|커튼|카펫|러그|조명|스탠드|램프|냄비|도마|그릇|접시|텀블러|쿠션|방석|담요|요|자켓|재킷|코트|점퍼|니트|바지|치마|셔츠|원피스|잠옷|속옷|시계|반지|목걸이|향수|화장품|크림|로션|샴푸|세제|휴지|티슈|기저귀|분유|이유식|영양제|비타민|유산균|홍삼|쌀|김치|고기|과일|커피|원두|라면|생수|간식|사료|모래|장난감|인형|블[록럭]|보드게임|만화책|문제집|튜브|구명조끼|수영복|스키|보드|헬멧|자전거|킥보드|타이어|와이퍼|카메라|렌즈|프린터|잉크|토너|공유기|스피커|마이크|프로젝터|빔)$/;
const ONE_SYLLABLE = /^(?:쌀|김|꿀|컵|펜|팬|빗|솥|떡|빵|칼|귤|배|감|굴|게|꽃|책|붓)$/;
function goodsName(noun, talking) {
  const words = String(noun || '').split(' ').filter(Boolean), last = words[words.length - 1] || '';
  if (!words.length || words.some(w => !/^[가-힣]+$/.test(w) || TALK_END.test(w) || NOT_GOODS.test(w) || isMaker(w) || coloursOf(w).size || sizesIn(w).length || countsIn(w).length)) return false;
  return talking ? THING_END.test(last) && last.length > 1 : last.length > 1 || ONE_SYLLABLE.test(last);
}
/** 상품 하나가 아니라 종류만 말했으면 그 종류, 아니면 ''. bare = 살 때를 묻는 말을 뺀 질문. talking 이 없으면(undefined) 사전에 있는 종류만 본다. */
function onlyKind(s, bare, talking) {
  if (/이거|그거|저거|추천|골라|비교|중에|(?:이|그|저)\s*(?:상품|제품)/.test(s) || namesModel(s) || PART.test(s)) return '';
  const noun = buyNoun(bare);
  if (!noun || noun.split(' ').length > 3 || !(kindsOf(noun).length || MORE_KINDS.test(noun) || (talking !== undefined && goodsName(noun, talking)))) return '';
  const want = wanted(noun, []);
  return want && (want.line || want.model || want.solo) ? '' : noun;
}
/*
 * «노트북 다음주에 더 싸질까» · «그래픽카드 블프까지 기다릴까?» — 앞날의 값은 아무도 모른다. 모른다는 말만 하고 끝내니 손에 남는 것이 없었다 (실제 GPT 시험 2026-12-29).
 * 모른다고 먼저 말하고, 지금이 어떤지는 가격 기록으로 답한다. [적는 말, 부르는 이름]
 */
const AHEAD = [['다다음\\s*주(?:말)?', '다다음 주'], ['(?:다음|담)\\s*주(?:말)?', '다음 주'], ['다다음\\s*달', '다다음 달'], ['(?:다음|담)\\s*달', '다음 달'], ['내일', '내일'], ['모레', '모레'],
  ['(?:며칠|몇\\s*[일주달]|일주일|보름|한\\s*달|두\\s*달|\\d+\\s*(?:일|주일?|달|개월))\\s*(?:뒤|후|있다가?|있으면|지나면|더)', m => m.replace(/\s*(?:후|있다가?|있으면|지나면|더)$/, ' 뒤').replace(/(\S)뒤$/, '$1 뒤')],
  ['블프(?:데이)?|블랙\\s*프라이(?:데이)?', '블랙프라이데이'], ['광군제', '광군제'], ['크리스마스|성탄절', '크리스마스'], ['설날?|구정', '설날'], ['추석', '추석'], ['명절', '명절'], ['연휴', '연휴'], ['연말', '연말'], ['연초|새해|신년', '연초'], ['월말', '월말'], ['월초', '월초'],
  ['(?:이번\\s*)?주말', '주말'], ['내년', '내년'], ['(?:빅\\s*)?세일(?:\\s*기간|\\s*때|\\s*날|하면|할\\s*때)', '세일 때'], ['(?:신제품|신형|새\\s*(?:모델|제품)|후속(?:작|\\s*모델)?)\\s*(?:이|가)?\\s*(?:나오면|나온\\s*(?:뒤|후|다음)|출시(?:되면|하면|\\s*[후뒤]))', '새 모델이 나온 뒤']];
const AHEAD_TAIL = '(?:에는|에도|에|엔|까지(?:는|만)?|때(?:까지|에는|는|도|에)?|쯤(?:에는?|엔)?|되면|이면|부터|이후에?|지나면|지나고|(?:는|은)요?)?(?=[\\s?!,.~]|$)';
/** 값이 움직일지 묻는 말. «싸지면 알려줘» 는 묻는 말이 아니다. */
const MOVES = /(?:싸|저렴해|비싸)(?:질|지(?:려나|나|겠|냐|니|는\s*(?:거|건|지)))|떨어(?:질|지(?:려나|나|겠|냐|니))|내려(?:갈|가(?:려나|나|겠|냐|니))|(?<![가-힣])(?:내릴|내리(?:려나|나|겠)|오를|오르(?:려나|나|겠|냐|니))|(?:할인|세일)\s*(?:할까|하려나|하겠|할\s*(?:거|것|수)|될까)/;
const WAITS = /기다(?:릴|려|리)|미룰|미루|존버|살까|사는\s*(?:게|거|것)|사도\s*(?:돼|되|될|됨|괜찮|좋)|사면\s*(?:돼|되|될|좋|더)|사야\s*(?:해|하|돼|되|할|될)|구매(?:할까|해도|하는\s*게)/;
/** 언제가 싼지 · 예전에는 어땠는지 묻는 말은 앞날의 값을 묻는 말이 아니다. */
const NOT_AHEAD = /언제|몇\s*월|무슨\s*달|보통|매년|작년|지난|알림/;
function asksLater(question) {
  const s = String(question || '').normalize('NFC');
  const moves = MOVES.test(s);
  if (s.length > 80 || NOT_AHEAD.test(s) || (!moves && !WAITS.test(s))) return '';
  for (const [src, name] of AHEAD) {
    const m = new RegExp(`(?:^|[\\s,])(${src})\\s*${AHEAD_TAIL}([^]*)$`).exec(s);
    if (!m) continue;
    // «다음 주에 여행 가는데 캐리어 살까?» 의 다음 주는 살 때가 아니다.
    const at = m[2].search(moves ? MOVES : WAITS), between = at < 0 ? '' : m[2].slice(0, at);
    if (moves || (at >= 0 && at <= 16 && !/(?:는데|은데|인데|라서|해서|아서|어서|려고|니까|거든|이라|선물|때문)/.test(between))) return typeof name === 'function' ? name(m[1]) : name;
  }
  return '';
}
const MOVE_WORDS = /(?:(?:지금|오늘|현재|여기서|이보다)(?:보다)?|더|좀|또|많이|확|다시|혹시|과연)(?=\s)|(?<![가-힣])(?:싸|저렴해|비싸|떨어|내려|내리|오르|미루|미뤄)[가-힣]*|(?<![가-힣])(?:오를|내릴|미룰|할인|세일|기다|존버|살까|사는|사도|사면|사야|구매)[가-힣]*(?:\s*(?:게|거|것|수|돼|되|될|좋|나|낫|괜찮|해|하|있)[가-힣]*)*|(?:가격|값|시세)(?:이|은|는|도)?(?=\s|[?!.]|$)/g;
/** 앞날을 묻는 말을 뺀 질문 («아이폰 17 다음달에 더 싸질까?» → «아이폰 17»). */
const withoutLater = question => (asksLater(question) || MOVES.test(String(question || '')) ? AHEAD.reduce((s, [src]) => s.replace(new RegExp(`(^|[\\s,])(?:${src})\\s*${AHEAD_TAIL}`, 'g'), '$1 '), String(question).normalize('NFC')).replace(MOVE_WORDS, ' ').replace(/\s+/g, ' ').trim() : String(question || ''));
/** 때만 뺀 질문 («이거 블프때 할인할까?» → «이거 더 싸질까»). */
const withoutTime = question => (asksLater(question) ? AHEAD.reduce((s, [src]) => s.replace(new RegExp(`(^|[\\s,])(?:${src})\\s*${AHEAD_TAIL}`, 'g'), '$1 '), String(question).normalize('NFC')).replace(/(?:더\s*)?(?<![가-힣])(?:오를까|오르려나|내릴까|(?:할인|세일)\s*(?:할까|하려나|될까))/g, '더 싸질까').replace(/\s+/g, ' ').trim() : String(question || ''));
/** 앞날의 값을 종류로 물었으면 그 종류 («노트북 다음주에 더 싸질까» · «그래픽카드 오를까»). */
function asksKindLater(question, talking) {
  const s = String(question || '').normalize('NFC');
  if (!asksLater(s) && (!MOVES.test(s) || NOT_AHEAD.test(s) || s.length > 40)) return '';
  return /성능|배터리|화질|소음|수명|온도|효율|속도|품질|내구/.test(s) ? '' : onlyKind(s, withoutLater(s), talking === undefined ? undefined : !!talking);
}
const wantsBuyable = q => { const s = String(q || ''); return (BUYABLE_RE.test(s) || (WHAT_TO_BUY.test(s) && !buyNoun(s))) && !/(?:되는|좋은|괜찮은|만한)\s*(?:거|건|것|가격|값)?\s*(?:이?야|가|지|죠|예요|이에요|인가|맞)/.test(s) && !/(?:이거|그거|저거|이\s*(?:상품|제품))(?!\s*(?:말고|랑|하고))/.test(s); };

/*
 * 질문에서 찾는 상품 이름만 남긴다. 남는 게 없으면 ''.
 * 모델이 검색 계획을 세우지 못했을 때의 검색어, 그리고 «핫딜 노트북» 처럼 상품이 적혀 있는지 보는 데 쓴다.
 */
// «10만원 선물» 의 선, «10만원 대형 모니터» 의 대는 값을 말하는 말이 아니다 — «선» 을 떼어 «물» 을 찾았다.
/** «66 원피스» · «1200 원목 책상» · «90 원형 러그» 의 원은 돈이 아니다. 1,200원짜리 책상을 찾다가 «예산 안에서는 찾지 못했어요» 라고 했다 (말투 시험 2026-12-29). */
const WON_NOUN = '권|피스|단|목|형|통|두|룸|터치|자재|플러스|스톱|산지|본|숭이|가(?!량)';
const OVER_TAIL = '(?:\\s*(?:이|은|는|을|를)?\\s*넘(?:어|네|는|게|나|을|겠|지|으)[가-힣]*)?';
const MONEY_PHRASE = new RegExp(`(?:(?<![가-힣])(?:한|딱|총|약|대략|얼추|최대|최소|적어도)\\s*(?=\\d))?(?:(?:\\d+\\s*(?:만\\s*원?\\s*대?)?\\s*(?:~|–|-|,)\\s*(?=\\d+\\s*(?:만|천)|\\d0대))?(?:\\d[\\d,.]*\\s*(?:만\\s*\\d*\\s*천?|천|백)?\\s*(?:원(?!${WON_NOUN}))?\\s*(?:대\\s*(?=(?:초|중|후)반)|대(?!형|용량|나무|추|리석|게|하|야|파|걸레|접|패|화|바늘)|이하|이내|이상|미만|초과|안쪽|안에서?|안으로|까지|정도|쯤|초반|중반|후반|가량|근처|언더|사이(?!즈)|밖에|선(?!물|풍기|크림|글라스|반|인장|루프|바|스틱|쿠션|블록|블럭|로션|케어|캡|생)|안팎|내외|전후|언저리|부근|아래|밑)+(?:의|으?로만?|에서|에|은|는|도|만|이나|이고|인데)?${OVER_TAIL}|\\d[\\d,.]*\\s*(?:만\\s*\\d*\\s*천?|천)?\\s*원(?!${WON_NOUN})(?:\\s*짜리(?:로|만|도)?|으로|에서|에|이면|이야|이고|인데|부터|보다|은|도|만(?![가-힣]))?${OVER_TAIL}|\\d+\\s*만(?=\\s|$)))`, 'g');
const ASK_WORD = /^(?:추천\S*|걸로|거로|걸루|것으로|한번만?|이번엔|이번에는?|아까|방금|저번에?|지난번에?|말한|말했던|(?:골라|찾아|보여|알려|비교해|사려|살려|구매하|구입하|고르)\S*|(?:거|건|것|가격|값|얼마|뭐|어떤|비슷|비교)(?:이|인|한)?(?:야|가|지|죠|예요|에요|이에요|거|것|건)?|그중에?|이중에?|지금|오늘|요즘|요새|당장|바로|이번|이번주|주말|올해|혹시|그럼|그러면|그냥|좀|제발|나|내|나한테|제|저|저는|나는|이|그|저|이거|그거|저거|이것|그것|이중|그중|중|중에|둘|것들?|거|것|걸|건|게|제일|가장|젤|더|덜|싼|싸게|싸고|싼거|저렴한|저렴하게|저렴하고|비싼|좋은|좋고|괜찮은|무난한|맛있는|맛난|재밌는|재미있는|멋있는|인기있는|인기많은|잘나가는|잘팔리는|쓸|쓸만한|살|살만한|만한|사도|사면|사기|되는|돼는|나온|나왔어|파는|가성비|인기|있는|있어|있나|있을까|있을까요|있어요|있나요|없어|없나|없을까|없나요|뭐|뭐가|뭐야|뭘|뭔가|무엇|어떤|어떤게|어떤거|어느|해|해줘|해주세요|해봐|줘|주세요|줄래|부탁|부탁해|얼마|얼마야|얼마예요|얼마에요|얼마나|얼마임|가격|값|최저가|시세|핫딜|특가|떨이|세일|세일중인|세일하는|할인|할인중인|할인하는|할인중|중인|하는|내려간|내린|떨어진|상품|제품|물건|아이템|사고|싶어|싶은데|싶어요|필요해|필요한데|구매|구입|구매하고|살까|살까요|사야|할까|할까요|돼|되나|되나요|될까|될까요|어때|어때요|좋을까|좋을까요|좋아|좋아요|나아|나을까|찾고|찾는|찾는데|찾아요|원해|원하는데|비교|비교해|비교해줘|예산|예산은|하나|몇|개|개만|들|수|곳|데|재고|건데|말까|얼마\S*|언제\S*|사는|사려는데|스펙|사양|후기|고민\S*|때|할|궁금\S*|어디\S*|싸|싸요|싸지|싼지|싼가요|판매가|확인\S*|링크|주소|처음|오래|최대|최소|있는데|있으면|있음|있니|있냐|좋겠\S*|면|정도\S*|떴\S*|뜬|뜨면|나왔\S*|중이(?:야|에요|예요|냐|니|지|죠|던데|라던데|라는데)|중인(?:가|지|가요|거|건|게|데)|할인\S*|세일(?:중\S*|하\S*|해\S*|이\S*|가|로)|특가\S*|핫딜\S*|떨이\S*|최저가\S*|쿠폰\S*|먹이면|편|편이\S*|편인\S*|정보|소식|싸[질졌지]\S*|(?:내려갈|내렸|떨어질|떨어졌)\S*|블랙프라이데이\S*|블프\S*|이내\S*|필요\S*|새|새거|새것|새제품|본품|파나요|파는지|팔아\S*|안녕\S*|서사야?|괜찮\S*|손해\S*|후회\S*|이득\S*|(?:정|결정)?할(?:게|래|께)요?|고를(?:게|래|께)요?|갈(?:게|래|께)요?)$/;

/**
 * 빼 달라는 말을 뗀 질문 («중고 말고 아이폰 17» → «아이폰 17»). 뗄 것이 없거나 남는 것이 없으면 그대로.
 * 식별 규칙은 소문자로 바꾸고 «Q레보» 를 «q 레보» 로 떼어 적으므로, 같은 말이면 사용자가 적은 대로 돌려준다.
 */
/**
 * 사람 몸 · 키우는 동물 · 놓을 자리를 말한 숫자 — «몸무게 80kg인데» · «키 180cm인데» · «강아지가 5kg인데» · «책상 폭 120cm인데». 상품의 크기가 아니다.
 * 상품의 무게로 읽어 «80kg인지 확인하고 사세요» 라고 하고, 120kg 까지 버티는 의자를 «무게가 120kg이에요» 라며 뺐다 (말투 시험 2026-12-30). 버티는 무게는 _ai-traits 가 맞춰 본다.
 */
const notItsSize = (() => {
  const num = '(?:약\\s*|한\\s*|거의\\s*)?\\d{1,3}(?:\\.\\d+)?', kg = `${num}\\s*(?:kg|킬로|키로)`, about = '(?:\\s*(?:정도|쯤|가량|초반|중반|후반))?';
  const says = `${about}\\s*(?:인데요?|이고|이라서?|라서|이며|이에요|예요|입니다|이거든요?|거든요?|인\\s*(?:사람|남자|여자|성인|남성|여성|편)(?:인데|이라서?|한테|에게|도|이)?|(?:나가|되|넘)(?:는데|고|서|거든요?|어서|는\\s*사람(?:이|도|한테)?))`;
  const pet = '(?:강아지|고양이|냥이|댕댕이|반려견|반려묘|애견|멍멍이|푸들|말티즈|포메(?:라니안)?|비숑|시츄|치와와|(?:웰시)?코기|리트리버|진돗개|시바견?|토끼|아기|아가|애기|신생아|조카|아들|딸|손주)';
  const wear = '(?:이동\\s*(?:장|가방|캐리어)|하네스|옷|유모차|개모차|캐리어|카시트|기저귀|켄넬|목줄|리드줄|방석|침대|하우스|계단|입마개|넥카라|우비|신발|양말|패딩|조끼|안전문|아기띠|힙시트|보행기|바운서|가방|슬링)';
  const place = '(?:책상|테이블|식탁|침대|소파|거실|안방|방|창문|창|현관|베란다|주방|싱크대|화장실|욕실|차|트렁크|벽|천장|공간|자리|틈새?)', side = '(?:폭|너비|높이|길이|가로|세로|크기|깊이|간격)';
  const drops = [
    `(?<![가-힣])(?:몸무게|체중)(?:가|이|는|은|도)?\\s*${num}\\s*(?:kg|킬로|키로)?(?:${says}|에|이|가)?(?=\\s|$|,)`,
    `(?<![가-힣])키(?:가|는|도)?\\s*(?:약\\s*|한\\s*)?1[4-9]\\d(?:\\.\\d)?\\s*(?:cm|센치|센티)?(?:${says}|에|이)?(?=\\s|$|,)(?!\\s*(?:책장|장식장|수납장|선반|화분|나무|트리|스탠드|조명))`,
    `(?<![\\d.])1[4-9]\\d\\s*(?:cm)?\\s*(?:에|이고|,|/)\\s*\\d{2,3}\\s*kg(?:${says})?(?=\\s|$|,)`, '(?<![\\d.])1[4-9]\\d\\s*cm(?:인|의|\\s*정도)?\\s*(?=(?:남자|여자|남성|여성|성인|학생)(?:\\s|$|인데|이라|용))',
    `(?<=${pet})(?:이|가|는|은|도)?\\s*(?:\\d+\\s*(?:살|개월)(?:이고|인데|이라)?\\s*)?${kg}${says}`, `(?<=${pet})(?:이|가)?\\s*${kg}${about}(?=\\s*(?:[가-힣]+\\s+)?${wear})`, `${kg}${about}\\s*(?:짜리|되는|인|나가는|대)?\\s*(?=${pet}(?:이|가|용)?\\s*(?:[가-힣]+\\s+)?${wear})`,
    `${kg}(?:까지|도|을|를|이|가)?\\s*(?:이상\\s*|정도\\s*|도\\s*)?(?:거뜬히\\s*|충분히\\s*|잘\\s*|나가는\\s*(?:사람|성인|남자)(?:이|도)?\\s*)?(?:버티|버텨|버틸|견디|견뎌|견딜|지탱|올라가|올라타|앉아도|앉을|앉는|실을|싣는|거뜬)[가-힣]*(?:\\s*(?:수\\s*있는|되는|만한))?`
  ].map(p => new RegExp(p, 'gi'));
  const spot = new RegExp(`(?<![가-힣])${place}(?:의)?\\s*(?:${side}(?:이|가|은|는)?|(?:이|가|은|는))\\s*${num}\\s*(?:cm|mm|m|미터|인치)${about}(?:\\s*(?:인데요?|이고|이라서?|라서|이에요|예요|이거든요?|밖에\\s*(?:안\\s*)?[가-힣]+))(?=\\s|$|,)`, 'gi');
  const wears = /바지|데님|슬랙스|팬츠|벨트|치마|스커트|레깅스/;
  return text => {
    let s = String(text || '');
    if (!/\d|[sml]\s*사이즈/i.test(s)) return s;
    s = drops.reduce((x, re) => x.replace(re, ' '), s);
    // 놓을 자리를 빼고도 찾는 물건이 남아야 뺀다 — «책상 폭 120cm인데 높이 조절되는 거» 는 책상을 찾는 말이다.
    const rest = s.replace(spot, ' ');
    if (rest !== s && (kindsOf(rest).length > 0 || hasPart(rest) || /암(?=\s|$)|받침대|선반|커튼|블라인드|러그|호스|거치대/.test(rest))) s = rest;
    // «발 270mm 운동화» · «허리 34인치 청바지» 의 발과 허리는 상품 이름에 적지 않는다.
    return s.replace(/(?<![가-힣])발(?:\s*(?:사이즈|크기|길이))?(?:가|이|은|는)?\s*(2[1-9]\d)(?!\d)(\s*mm)?(?:인데요?|이고|이라서?|라서|이에요|예요)?/g, ' $1$2 ').replace(/(?<=(?<![a-z0-9])(?:\d{2,3}|[2-6]?x{0,3}[sml]))\s*사이즈(?:짜리|으?로|의|가|는|은|인)?(?=\s|$)/gi, ' ').replace(/(?<![가-힣])허리(?:\s*(?:사이즈|둘레))?(?:가|이|은|는)?\s*(?=[2-4]\d(?!\d))/g, m => (wears.test(s) ? ' ' : m)).replace(/\s+/g, ' ').trim() || String(text || '');
  };
})();
function positiveOf(question) {
  const s = undress(tidy(notItsSize(question)));
  let p = '';
  try { p = require('./_aiidentity').splitNegations(s).positive || ''; } catch (_) { /* 원문 그대로 */ }
  if (!p || p === s) return s;
  const bare = x => flat(x).replace(/[^가-힣a-z0-9+]/g, ''), all = bare(p), alone = new Set(p.split(/\s+/).map(bare));
  const kept = s.split(/\s+/).filter(w => { const x = bare(w); return x.length > 1 ? all.includes(x) : alone.has(x) && !!x; }).filter((w, i, a) => bare(w) !== bare(a[i - 1]));
  return bare(kept.join('')) === all ? kept.join(' ') : p;
}

/* ── 꾸미는 말 ─────────────────────────────────────────────────── */

/*
 * «배터리 오래가는 이어폰» · «거치대 포함 청소기» · «노트북 충전기 포함된 거» 의 배터리·거치대·충전기는 찾는 물건이 아니라 찾는 물건을 꾸미는 말이다.
 * 그대로 두면 이어폰을 모두 «다른 물건» 으로 보고 «찾지 못했어요» 라고 한다. 우리말은 찾는 물건이 뒤에 온다 — 꾸미는 말 뒤에 물건이 오면 꾸미는 말을 떼고 읽는다.
 * «아이폰 17 케이스 튼튼한 거» · «케이스 아이폰 17» 은 케이스를 찾는 말이라 그대로 둔다.
 */
const PART = /(?:무선\s*)?충전\s*(?:기|독|케이스|거치대|스탠드|케이블)|(?<!보조\s?)배터리(?!식|형)|어댑터|아답터|거치대|스탠드|먼지\s*(?:봉투|주머니)|더스트백|필터|케이스(?!위스)|커버|(?<!후지\s?)필름|스트랩|(?<!스마트\s?|고무\s?|미\s?)밴드|시계줄|이어\s*(?:팁|패드|캡|쿠션)|칫솔모|면도날|날망|(?:물\s*)?걸레|브러[시쉬]|헤드(?!\s*(?:폰|셋|라이트|레스|램프|랜턴|스파|앤))|리모컨|뚜껑|빨대|키트|케이블|부품|리필|파우치|키스킨/g;
/** «필터값 얼마나 들어?» · «필터도 파는 거야?» — 보고 있는 상품에 갈아 끼우는 것의 값이나 파는지를 묻는 말이면 그 이름(«필터»), 아니면 ''. «배터리 얼마나 가?» 는 값이 아니다. */
const PART_COST = /(필터|리필|잉크|토너|카트리지|칫솔모|면도날|먼지\s*봉투|더스트백|이어\s*팁|배터리|걸레|브러[시쉬]|세정액|스트랩|리모컨|충전기|어댑터|케이스)\s*(?:은|는|이|가|도|만)?\s*(?:따로\s*|교체\s*|교환\s*|사려면\s*|갈려면\s*|바꾸려면\s*)*(?:은|는|이|가)?\s*(?:값|가격|비용|얼마(?!나\s*(?:가|오래|버|지속|걸|자주|써|쓸))|몇\s*원|(?:따로\s*|같이\s*|별도로\s*)*(?:파(?:는|나|냐|니)|팔(?:아|고|지|까)|판매|살\s*수|구(?:할|입할)\s*수|어디서\s*(?:사|구|파|팔)))/;
const partCost = question => { const s = String(question || ''), m = PART_COST.exec(s); return m && !namesModel(s) && !(wanted(coreQuery(s), []) || {}).by ? m[1].replace(/\s+/g, '') : ''; };
/** 부속 이름이 적혀 있나. */
const hasPart = text => String(text || '').search(PART) >= 0;
/** 휴대폰에 씌우는 것은 «있는 · 되는» 만으로는 꾸미는 말인지 알 수 없다 («아이폰 17 케이스 분리되는 거»). */
const WORN = /케이스$|커버|필름|파우치/;
const DEVICE_WORD = /아이폰|갤럭시|에어팟|버즈|아이패드|맥북|애플\s*워치|닌텐도|스위치|플스|ps\s?[45]|로보락|다이슨|그램/i;
/** 본품의 이름 — 사전에 있는 종류, 그리고 «○○기» 와 흔한 살림살이. */
const BODY_WORD = /(?:(?<!충전)기|소파|침대|냄비|칫솔|조명|무드등|이불|장판|매트|매트리스|드릴|유모차|카시트|운동화|신발|시계|밥솥|프라이팬|후라이팬|텐트|자전거|킥보드|쿠션|샴푸|냉장고|에어컨|에어랩)$/;
const isBody = w => DEVICE_WORD.test(w) || BODY_WORD.test(w) || kindsOf(w).length > 0;
const undress = (() => {
  const josa = '(?:질?까지|도|를|을|가|이|은|는|만|값|랑|하고)?\\s*';
  // 본품에 딸려 오거나 달려 있다는 말
  const given = '(?:포함(?:된|한|되어\\s*있는|돼\\s*있는)?|동봉(?:된)?|증정(?:하는)?|(?:같이|함께|껴|끼워|딸려|들어|서비스로)\\s*(?:오는|나오는|주는|있는)|껴주는|끼워주는|주는|없는|딸린|들은)';
  const fixed = '(?:내장(?:된|형)?|일체형|겸용|있는|달린|붙은|필요\\s*없는|안\\s*(?:쓰는|들어가는|필요한)|(?:분리|탈착|교체|교환)(?:형|식|되는|가능한?)|(?:교체|교환|청소|(?:물\\s*)?세척)(?:이|가|도|하기)?\\s*(?:되는|가능한?|쉬운|편한|간편한))';
  const adverb = '(?:(?:같이|함께|따로|다|잘|기본(?:으로)?|무료로?|자동(?:으로)?|물로|안|많이|여러\\s*개|두\\s*개)\\s+)*';
  const lasts = '(?:(?:수명|시간|사용\\s*시간)(?:이|가)?\\s*)?(?:오래\\s*(?:가는|쓰는|버티는)|긴|안\\s*닳는|짱짱한|넉넉한|빵빵한)', mops = '(?:기능\\s*)?(?:되는|돼는|하는|가능한?|있는|겸용)';
  const near = { worn: new RegExp(`^${josa}${adverb}${given}(?=\\s|$)`), any: new RegExp(`^${josa}${adverb}(?:${given}|${fixed})(?=\\s|$)`), power: new RegExp(`^${josa}${lasts}(?=\\s|$)`), mop: new RegExp(`^${josa}${adverb}${mops}(?=\\s|$)`) };
  // «배터리 하루 종일 가는 노트북» — 꾸미는 말은 «-는 · -은 · -한» 으로 끝난다. «찾는 · 파는 · 맞는» 은 꾸미는 말이 아니다.
  const wide = new RegExp(`^${josa}((?:[^\\s?.!,]+\\s+){0,4}?)(${given}|${fixed}|[가-힣]+(?:는|은|운|한|인|된|진|난|린|친|던|른|쁜|픈)|큰|긴|센|쎈|싼|된)(?=\\s)`);
  const notThat = /^(?:(?:질?까지|만|도|에|으?로)?[는은]|찾는|사는|파는|파시는|판매하는|필요한|원하는|맞는|구하는|고르는|추천하는|끼우는|씌우는|호환되는|어울리는|같은|다른|하는|\S*(?:디자인|라인|체인|와인|성인|본인|개인))$/;
  // 물음 — «아이폰 17 배터리 오래가?» · «V15 필터 물세척 돼?» 는 본품에 대해 묻는 말이다.
  const about = '(?:들어\\s*있(?:어|나|는지|음|을까)|포함(?:이|인|임|돼|되|\\s*\\?)|같이\\s*(?:와|오나|줘|주나|주는지|들어)|따로\\s*(?:사야|사나|구매해야)|(?:물\\s*)?세척\\s*(?:돼|되|가능)|씻어|교체\\s*(?:쉬워|쉽|주기|비용|해야|언제)|얼마나\\s*(?:자주|오래)|몇\\s*(?:개월|달)|갈아야|안\\s*(?:줘|주나)|(?:껴|끼워)\\s*(?:줘|주나))';
  const query = { any: new RegExp(`^${josa}${about}[^?.!]*`), power: new RegExp(`^(?:\\s*(?:수명|시간|성능|효율)[^?.!]*|${josa}(?:얼마나|몇\\s*시간|오래\\s*(?:가|쓸|버티)|빨리\\s*(?:닳|달)|하루|광탈|충분|부족)[^?.!]*)`), mop: new RegExp(`^${josa}(?:기능\\s*)?(?:잘|되[나는냐지]|돼|도\\s*(?:돼|되)|가능(?:해|한가))[^?.!]*`) };
  const nouns = s => s.replace(MONEY_PHRASE, ' ').replace(/[?!~,.]/g, ' ').split(/\s+/).filter(w => w.length > 1 && !ASK_WORD.test(w) && !/^\d/.test(w) && !coloursOf(w).size && !/^(?:걸로|거로|것으로|제품으로|상품으로|모델|버전|종류|녀석|애들?|거\S?|것\S?)$/.test(w));
  return question => {
    let s = String(question || '');
    for (let n = 0; n < 3; n++) {
      const cut = [...s.matchAll(PART)].map(m => {
        const at = m.index, rest = s.slice(at + m[0].length), before = nouns(s.slice(0, at)), power = /배터리$/.test(m[0]), mop = /걸레$/.test(m[0]);
        const end = x => (x ? [at, at + m[0].length + x[0].length] : null);
        const w = wide.exec(rest);
        if (w && !notThat.test(w[2]) && !/^\s*(?:거|것|걸|건|게|제품|상품|모델)/.test(rest.slice(w[0].length)) && !w[1].split(/\s+/).some(x => x && (isBody(x) || /^(?:추천|찾|사려|사고|사야|얼마|있어|보여|알려|골라|구매|구입)/.test(x) || /^[a-z]{0,2}\d+[a-z+]*$/i.test(x)))) {
          const after = nouns(rest.slice(w[0].length)), body = after.some(isBody);
          const sure = !WORN.test(m[0]) || near.worn.test(rest) || !DEVICE_WORD.test(after.join(' '));
          if (sure && (before.length ? body : after.length)) return end(w);
        }
        const close = near[WORN.test(m[0]) && DEVICE_WORD.test(before.join(' ')) ? 'worn' : 'any'].exec(rest) || (power && near.power.exec(rest)) || (mop && near.mop.exec(rest));
        if (close && (before.length || nouns(rest.slice(close[0].length)).some(isBody))) return end(close);
        return before.length ? end(query.any.exec(rest) || (power && query.power.exec(rest)) || (mop && query.mop.exec(rest))) : null;
      }).find(Boolean);
      if (!cut) break;
      s = `${s.slice(0, cut[0])} ${s.slice(cut[1])}`;
    }
    return s;
  };
})();
/**
 * 검색 계획까지 보고 읽은 질문. 모델의 검색어에 부속 이름이 없으면, 질문의 부속 이름은 본품을 꾸미거나 본품에 대해 묻는 말이다
 * («아이폰 17 배터리 얼마나 가?» · «버즈4 프로 케이스 무선충전 되는 걸로»). 말투를 모두 적어 둘 수는 없어서 모델이 읽은 것을 함께 본다.
 * 부속 이름 바로 뒤에 사거나 찾는 말이 오면(«아이폰 17 케이스 추천해줘») 검색어가 빠뜨린 것이다 — 그대로 둔다.
 */
const WANTED_NEXT = /^(?:은|는|을|를|이|가|도|만|요|용)?\s*(?:[?.!~]*\s*$|(?:좀|하나|제일|가장)?\s*(?:추천|얼마|가격|최저가|시세|핫\s*딜|특가|할인|세일|사도|사면|살까|사고|사려|사야|살\s*만|찾|보여|골라|구매|구입|주문|파는|어디서|비교))/;
function readBy(question, queries) {
  const plan = (queries || []).join(' ');
  if (!plan.trim()) return String(question || '');
  if (hasPart(plan) || !hasPart(question)) return REFUSAL.passing(REFUSAL.read(question).text, plan);
  // 빼 달라는 말은 먼저 뗀다 — «에어팟 프로 3 케이스 말고» 에서 케이스만 지우면 «에어팟 프로 3 말고» 가 된다.
  const s = positiveOf(question);
  const left = s.replace(PART, (m, at) => (typeof at === 'number' && WANTED_NEXT.test(s.slice(at + m.length)) ? m : ' ')).replace(/\s+(?:이?랑|하고|까지)(?=\s)/g, ' ').replace(/\s{2,}/g, ' ').trim() || s;
  return hasPart(left) ? left : REFUSAL.passing(left, plan);
}
/** «필터 샤워기» · «스탠드 에어컨» · «물걸레 청소기» 도 샤워기와 에어컨과 청소기를 찾는 말이다. */
const compound = name => {
  const words = String(name || '').split(/\s+/), last = words.map(w => !/^\d/.test(w) && !coloursOf(w).size).lastIndexOf(true);
  if (last < 1 || !(BODY_WORD.test(words[last]) || kindsOf(words[last]).length)) return String(name || '');
  return words.filter((w, i) => i >= last || !/^(?:필터|(?:물)?걸레|스탠드|빨대|브러[시쉬]|리모컨|뚜껑|커버|거치대)$/.test(w)).join(' ');
};

/** 토씨처럼 끝나는 이름 — «닌텐도 스위치 3» 을 «닌텐 스위치 3» 으로, «전기요» 를 «전기» 로 자르지 않는다. */
const ENDS_LIKE_TAIL = /^(?:(?:360|270|180|120|90)도|[조자]그만|(?:닌텐|아보카|콜로라|엘도라|토르나|코만|제주|울릉|강화|거제|강원|해상|선명|난이|신선|정확|만족|다용|다각|색온|안면|중식|(?:골|공기|열)전|[가-힣]*(?:세계|한국|서울)지|[가-힣]{2}반|(?:초|저)?고?농|(?:초|저)?고(?:경|감|휘|밀|당|습|해상|강|순|광)|저(?:경|감|휘|밀|당|습|해상|강|순|광))도|(?:오토|헤르|짐머|강진)만|프랑프랑|(?:전기|코쿠|[가-힣]+담)요|[가-힣]*블랑|면사랑)$/;
/** «이어폰 TOP10» · «베스트 5» · «No.1» — 순위를 묻는 말이지 제품 번호가 아니다. «베스트 5만원» 은 조끼 값이다. */
const RANKED = /(?<![a-z0-9가-힣])(?:(?:top|best|베스트)\s*\.?\s*(?:3|5|7|10|20|30|50)|[탑톱](?:3|5|7|10|20)|[탑톱]\s*10|(?:no\s*\.?|넘버)\s*1)(?![\d.,]|\s*(?:만|천|원|cm|mm|kg|인치|사이즈|호)|[a-z])\s*(?:위|개|가지|선|종)?(?![가-힣]{0,2}원)/gi;
const unranked = text => { const s = String(text || '').replace(RANKED, ' ').replace(/\s+/g, ' ').trim(); return s || String(text || ''); };
/**
 * 붙여 쓰거나 줄여 쓴 묻는 말 («지금사도돼?» · «살만함?» · «ㅊㅊ좀» · «쓸만한거»). 상품 이름으로 읽어 «닌텐도 스위치2 사도돼» 를 찾았다 (실제 GPT 시험 2026-12-29).
 * «좋은느낌» · «타이밍벨트» · «낫토» 처럼 상품 이름에 드는 말은 건드리지 않는다.
 */
const CASUAL = new RegExp('^(?:지금|오늘|당장|바로|언제|뭐|뭘|뭐가|뭐를|어떤거|어떤게|하나|그냥|이거|그거|이게|그게)*(?:'
  + '사도(?:돼|되|됨|될|괜찮|좋|무방)\\S*|사면(?:돼|되|됨|될|좋|안)?\\S*|사야(?:돼|되|됨|될|해|하|할|함)\\S*|살까\\S*|살만\\S*|살지\\S*|사는게\\S*|사고싶\\S*|사지(?:마|말)?\\S{0,2}|사나요?|사냐|사려\\S*|살려\\S*'
  + '|좋(?:아|음|을|나|냐)\\S*|좋은(?:거|게|건|걸|가|지)(?:요|야|임)?|나(?:아|음|을)(?:요|까|까요|지)?|나은(?:거|게|건|걸|가|지)(?:요|야|임)?|낫(?:나|냐|지|다|음|겠)\\S*|질러\\S*|지를\\S*|지르\\S*)$'
  + '|^(?:ㅊㅊ\\S*|존버\\S*|쓸만\\S*|어떰\\S*|어떤가\\S*|어떻\\S*|어떨\\S*|장만\\S*|알아보\\S*|알아봐\\S*|찾는중\\S*|찾고있\\S*|찾아보\\S*|써본\\S*|써보신\\S*|됨|되냐|되니|되죠|되여|되나여|되요|돼요|되겠\\S*|될지\\S*|타이밍(?!\\s*벨트)\\S*|맞(?:아|나|지|죠)\\S*|맞음|맞냐|아니(?:지|죠|야|에요|예요|냐|니)\\S{0,2}|아닌가\\S*|모르겠\\S*|할지|하는데\\S*|집에서(?:는|도|만)?|지금이\\S*|해(?:줄|주[실시라]|달라)\\S*|봐(?:줘|주|줄)\\S*|가르쳐\\S*|부탁드\\S*|가능(?:해|할까|한가|하나|함|한지)?요?|여기(?:는|서|선|에서는?|에선)?|(?:재)?작년에?(?:는|도)?|(?:지난|저번)(?:달|주|번|해)\\S*|(?:예전|옛날)에\\S*|어제\\S*|그저께\\S*|(?:가성비|갓성비|꿀|추천|인생|필수)템\\S*|갓성비\\S*)$'
  // «세탁기 고장나서 새로 사야 해» · «이사가서 냉장고 필요해» 의 사연은 찾을 물건이 아니다 (말투 시험 2026-12-29).
  + '|^(?:고장(?:나|났|난)\\S*|이사(?:가|하|해|온)\\S*|시작(?:해서|하는데|했\\S*)|태어(?:나|난)\\S*|결혼(?:해서|하는데|했\\S*|하면서)|키우(?:는데|고)\\S*|바꿀(?:까|지|래)\\S*|바꿔(?:야|도|줘|줄)\\S*|바꾸(?:고|려|면|는)\\S*|갈아[타탈]\\S*|교체(?:하|할|해)\\S*|싸[져질]\\S*|비싸\\S*|너무|돈[이은도]|(?:친구|남편|아내|와이프|엄마|아빠|동생|언니|오빠|누나)[가이]|신을|입을|덮을|핫한|달라요?|나가(?:는지?)?|잘|사|써요?|써야\\S*|쓰는(?:데|데요)?|법|아는|보고|[저나]도|시세(?:가|는)?|적어도|못해도|아무리)$');
/** 글에서 묻는 말과 토씨를 뗀 낱말들. */
/** 영어로만 적은 질문의 묻는 말 («airpods pro 3 price» · «best cheap laptop»). 한글이 섞였으면 상품 이름일 수 있어 그대로 둔다. */
const ENGLISH_ASK = /(?<![a-z0-9-])(?:how\s+much|prices?|costs?|buy(?:ing)?|best|good|cheap(?:est|er)?|recommend(?:ations?|ed)?|suggest(?:ions?)?|reviews?|deals?|sale|discount|now|today|should|can|could|would|please|show|find|want|need|looking|the|a|an|is|are|was|do|does|i|me|my|you|to|it|for|of|in|on|or|and|what|which|where|when|any|some|under|below|over|won|krw|korea)(?![a-z0-9-])/gi;
/**
 * 숫자 조건에 붙은 말끝 — «65W인 거» · «144Hz짜리로» · «SPF50으로» · «아이폰 17이 좋아». 그대로 두면 검색어에도 남고, 이어서 묻는 말에서는 그 숫자를 놓쳤다 (말투 시험 2026-12-30).
 * «4인» 의 인은 말끝이 아니고, «3키로» 의 로는 무게다.
 */
const UNIT_WORD = '(?:[a-zA-Z]{1,3}|만\\s?화소|와트|헤르츠|루멘|안시|파스칼|피스|조각|미터|리터|평형?|채널|겹|도어|핀|키|세대|단계?|부|화소|인치|인용|기가|테라|암페어|시간|개입?|팩|롤|캔|병|봉지?|매입?|세트|박스|묶음|포|입|정|구|알|호|장|권|켤레)';
const NUMBER_TAIL = new RegExp(`(?<=\\d${UNIT_WORD}|(?<![a-z])[a-z]{1,9}[\\s-]?\\d{1,4}(?:\\.\\d)?|(?<![a-z])a{2,4}|(?<![a-z0-9가-힣&/])[2-6]?x{0,3}[sml]|(?:블루투스|와이파이)\\s?\\d(?:\\.\\d)?)(?:(?:짜리|(?<!(?<![a-z0-9])[abs])급)(?:으?로|인|이|은|는|도|만|를|가|면)?|면(?=\\s+(?:좋|돼|되|될|충분|괜찮|적당|딱))|(?<!\\d키)로|으로|이에요|예요|이요|이면|이었으면|였으면|인데요?|인|이|가)(?=\\s|$)`
  + '|(?<=[가-힣]{2}\\s?\\d{1,3})(?:으?로|이에요|예요|이요|이면|이었으면|였으면|이|가)(?=\\s|$)', 'gi');
/** «SPF50 정도로» · «HDMI 2.1 이상» 의 숫자는 값이 아니다. */
const STANDARD_AT = /(?:(?<![a-z])(?:spf|upf|hdmi|usb|cat|ddr|wi-?fi|pcie|gen|rtx|gtx|rx|ps)|블루투스|와이파이)\s?$/i;
/** «65W정도» · «27인치이상» · «65W되는» 처럼 붙여 쓴 말은 띄운다. */
const NUMBER_LIMIT = new RegExp(`(?<=\\d${UNIT_WORD})(정도|이상|이하|이내|미만|초과|쯤|까지|부터|되는|돼는)(?=\\s|$|으?로|의|인)`, 'gi');
/** «27인치 이상으로만» · «10만원 이하는» 의 이상 · 이하에 붙은 토씨, «270로 보여줘» 처럼 숫자에 바로 붙은 로 (답 전체를 견준 시험 2026-12-30). */
const LIMIT_TAIL = /(?<=\d\S{0,6}\s*(?:이상|이하|이내|미만|초과))(?:으?로|짜리|인|의|이|은|는|도|만)+(?=\s|$)|(?<=(?:^|\s)\d{2,5})으?로(?=\s|$)/g;
/** 한 글자 물건에 붙은 토씨 — «쌀은 얼마야?» 를 «쌀은» 으로 찾았다 (말투 시험 2026-12-30). 약과 · 백도 · 차는 · 배가 는 다른 말일 때가 많아 두었다. */
const LONE_GOODS = /^(?:(쌀|책|김|꿀|껌|솥|컵|펜|폰|빵|떡|귤|굴|술|약|옷|팩|끈|칼|톱|붓|공|햄|잼|콩|팥|잣|킹|퀸|델)(?:은|을|이|도|만|이나|으로|이랑)|(백)(?:은|을|이)|(무|깨|게|회)(?:를|가)|(배|려)(?:는|를|도)|(차)(?:를|가|도))요?$/;
/** 움직임을 적은 말의 «는» 은 토씨가 아니다 — «마시는 콜라겐» 을 «마시 콜라겐» 으로 찾았다 (말투 시험 2026-12-30). */
const VERB_TAIL = /(?:접히|펴지|늘어나|줄어드|붙이|뿌리|바르|마시|돌아가|다니|움직이|열리|닫히|꺼지|켜지|커지|작아지|빛나|미끄러지|말리|마르|걸어두|올리|내리|끼우|씌우|오래가|들어가|나오|달리|기대|눕히|세우|채우|비우|키우|재우|태우|데우|만드|그리|자르|가리|[아어]주|흔들리|휘어지|구부러지|뿜어내|빨아들이|떨어지|부서지|풀리|넘어지|쓰러지|뒤집히|깨지|찢어지|벗겨지|안[가-힣]{1,3}|^(?!이하)[가-힣]하|(?:땀|냄새|소리|빛|향|향기|열|윤기?|광|김|연기|거품|불)나)는$|[가-힣](?:넓|좁|얇|밝|높|낮|짧|깊|얕|굵|많|적|좋)은$/;
/** 받침 있는 이름에는 «은» 이 붙는다 — «떠먹는» · «변색없는» 처럼 받침 뒤에 «는» 이 오면 이름이 아니라 움직임을 적은 말이다. «이불는» 은 잘못 적은 이름이다. */
const inMotion = w => VERB_TAIL.test(w) || (/[가-힣]{2}는$/.test(w) && (w.charCodeAt(w.length - 2) - 0xac00) % 28 > 0 && !kindsOf(w.slice(0, -1)).length && !THING_END.test(w.slice(0, -1)));
/** 얼마나인지를 덧붙이는 말 («커봐야» · «되도록» · «기왕이면»). 상품의 이름이 아니다 — «커봐야 27인치 모니터» 를 그대로 찾았다 (말투 시험 2026-12-30). */
const HEDGE = /^(?:(?:커|작아|길어|짧아|무거워|가벼워|많아|적어|비싸|높아|낮아|넓어|좁아|두꺼워|얇아|못해)(?:도|야|봐야|봤자)|봐야|봤자|최소한|최대한|아무리|가능하면|가능한|되도록(?:이면)?|웬만하면|웬만한|(?:기왕|이왕)(?:이면|에)?|정확히|대략|거의|대충|넉넉하게|넉넉히|이면|이라면|이어도|이라도|다|모두|전부)$/;
function tokens(text) {
  const own = String(text || '').normalize('NFC'), bare = /[가-힣]/.test(own) ? own : own.replace(ENGLISH_ASK, ' ').replace(/\s+/g, ' ').trim() || own;
  // «아니 65W» · «아 맞다 65W로» 의 아니는 고쳐 말하는 말이다.
  // «5만원 이내라면 다 좋아 이어폰» 의 «라면» 은 먹는 라면이 아니다 — «라면 이어폰» 을 찾았다 (말투 시험 2026-12-30).
  const s = unranked(bare).replace(/(이하|이내|이상|미만|안쪽|까지|정도)(?:이?라면|이?면)(?=\s|$|[,.?!])|(\d\s*만|원)(?:이면|이?라면)(?=\s|$|[,.?!])/g, '$1$2').replace(/^\s*(?:아니(?:요|야|다)?|아\s*맞다|음+|어+|아+|그럼|그러면|근데|그런데)(?=[\s,.!~]+\S)[\s,.!~]*/, '').replace(/핫\s*딜/g, '핫딜').replace(/(?:리뷰|후기|상품평|구매평|별점|평점|판매량?|좋아요)\s*(?:수|가|이|도)?\s*\d[\d,.]*\s*(?:만|천|백)?\s*(?:개|건|점|명)?\s*(?:넘[는은게]|이상(?:인|의|으로)?|초과(?:인|한)?)?(?!\S)/g, ' ').replace(TOLD_TALK, ' ').replace(MONEY_PHRASE, (m, at, all) => (!/[만천백원]/.test(m) && STANDARD_AT.test(all.slice(0, at)) ? m : ' ')).replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    // «5~10kg 아령» 은 그대로 찾는다 — «5 10kg 아령» 으로 한 번 더 찾고 있었다.
    .replace(/(\d\s*(?:kg|g|cm|mm|ml|l|m|w|gb|tb|mah|인치|인용|단계|평|리터|개월|세|살)?)\s*[~∼〜]\s*(?=\d)/gi, '$1∼')
    .replace(/[?!~,"'“”‘’…()[\]]|\.(?!\d)|(?<!\d|(?<![a-z])m)\./gi, ' ').replace(/∼/g, '~')
    // «캠핑 갈 때 쓸 랜턴» 은 캠핑 랜턴, «부모님 드릴 안마의자» 의 드릴은 공구가 아니다. «새로» 는 소주 이름이기도 하다.
    .replace(/(?<!\S)(?:갈|잘|탈|나갈|다닐)\s*때(?!\S)|(?<=[가-힣]{2})(?<!할인|구매|구입|세일|행사|필요|주문|결제)할\s*때(?!\S)/g, ' ')
    .replace(/(?<=(?:부모님|엄마|아빠|어머니|아버지|선생님|할머니|할아버지|장모님|장인어른|시어머니|시아버지|부모님께|선생님께))\s*드릴(?=\s)/g, ' ')
    .replace(/(?<!\S)새로\s+(?=사|살|산|구매|구입|장만|바꾸|바꿀|바꿔|하나|뽑|들이|마련)/g, ' ')
    .replace(/(?<!\S)(?:우리\s*)?(?:아이|애기?|아기)가\s*(?=쓸|쓰|입|신|탈|가지고|좋아|마실|먹)/g, ' 아이 ')
    // «하나 골라 줄 수 있어?» 의 줄. «줄 이어폰» 의 줄은 그대로 둔다. «쿠팡에서» · «살 생각인데» 도 상품의 이름이 아니다.
    .replace(/(골라|찾아|추천해|알려|보여|비교해|구해|소개해)\s*(?:줄\s*(?:수\s*있[가-힣]*|래[가-힣]*)|주[실시][가-힣]*(?:\s*수\s*있[가-힣]*)?|달라[가-힣]*)/g, '$1')
    .replace(/(?<!\S)(?:쿠팡|네이버(?:\s*쇼핑)?|11\s*번가|[지g]\s?마켓|옥션|다나와)(?:에서는?|에선|에는?|엔|보다)(?!\S)/gi, ' ')
    .replace(/(?<!\S)(?:살\s*|사려는\s*|구매할\s*)?생각(?:\s*중|이(?!란|라)|인데|입니다|임|하고|해\s*보|보다)[가-힣]*/g, ' ')
    // «실버로» · «256GB로» 의 «로» — «프로» 와 헷갈리지 않게 색과 용량 뒤에서만 뗀다.
    // «버건디로» · «40개로» · «프로로» 를 그대로 찾았다 (말투 시험 2026-12-29).
    .replace(/(그레이|블랙|화이트|실버|골드|블루|핑크|레드|그린|퍼플|네이비|베이지|브라운|민트|아이보리|오렌지|옐로우|미드나이트|스타라이트|그라파이트|카키|버건디|차콜|코랄|그레이지|인디고|마젠타|티타늄|색|gb|tb|kg|기가|테라|인치|사이즈|\d(?:개입?|팩|롤|캔|병|봉지?|매입?|세트|박스|묶음|포|입|정|인용|평형?|리터|ml|l|cm|mm|g)|(?<![가-힣])(?:프로|맥스|울트라|플러스|미니))으?로(?=\s|$)/gi, '$1').replace(/(?<!\S)(?:한|딱|약|대략|정확히|거의)\s+(?=\d)/g, '').replace(NUMBER_LIMIT, ' $1').replace(LIMIT_TAIL, '').replace(NUMBER_TAIL, '');
  const words = s.split(/\s+/).filter(Boolean)
    // «소니로» · «골전도로» 의 «로». «고프로» · «코드제로» 는 그대로 둔다.
    .map(w => (/[^프제으]로$/.test(w) && (isMaker(w.slice(0, -1)) || ENDS_LIKE_TAIL.test(w.slice(0, -1))) ? w.slice(0, -1) : w))
    // «방수되는 스피커» · «청소하는 로봇» 은 방수 스피커 · 청소 로봇이다.
    .map(w => w.replace(LONE_GOODS, '$1$2$3$4$5').replace(/^([가-힣a-z]{2,})(?:되|하)는$/i, '$1'))
    .map(w => (ASK_WORD.test(w) || CASUAL.test(w) || HEDGE.test(w) ? '' : w === '선물로' ? '선물' : ENDS_LIKE_TAIL.test(w) || inMotion(w) || MAKER_NAMES.has(flat(w)) ? w : w.replace(/(?:으로|에서|한테|에게|이나|이랑|랑|은|는|을|를|도|만|요|좀)$/, m => (w.length - m.length >= 2 ? '' : m))))
    // «전기장판이 필요해서요» 의 이. «목걸이» · «통돌이» 의 이는 이름이다.
    .map(w => (/[가-힣]{2}[이가]$/.test(w) && !kindsOf(w).some(k => k === w) && (kindsOf(w.slice(0, -1)).length > 0 || MORE_KINDS.test(w.slice(0, -1))) ? w.slice(0, -1) : w))
    .filter(w => w && !ASK_WORD.test(w) && !HEDGE.test(w));
  // «다른 소니 이어폰» 의 다른은 상품의 이름이 아니다.
  return words[0] === '다른' && words.length > 1 ? words.slice(1) : words;
}
const coreWords = question => tokens(positiveOf(withoutSeason(question)));
/** «설날에 사는 게 나아?» · «블프까지 기다릴까» — 언제 살지를 말하는 말. «설날 선물» · «겨울 이불» 의 설날과 겨울은 상품 이름이라 그대로 둔다. */
const SEASON = '(?:설날?|추석|명절|연휴|연말|연초|월말|월초|주말|크리스마스|성탄절|블프|블랙\\s*프라이데이|광군제|(?:빅\\s*)?세일(?:\\s*기간)?|할인\\s*(?:행사|기간)|신학기|새\\s*학기|김장철|이사철|장마철?|환절기|봄|여름|가을|겨울|내년|내일|모레|(?:다다음|다음|이번)\\s*(?:주말?|달|해)|\\d{1,2}\\s*월)';
const SEASON_TALK = new RegExp(`(?<![가-힣])(?:${SEASON}\\s*)+(?:에는|에|엔|까지|때까지|때|쯤|부터|전에|후에|지나고|지나면|되면)(?=\\s*(?:사|살|구매|구입|기다|지나|미루|미뤄|말고|[,?!.]|$))|기다(?:릴|려|리|렸)[가-힣]*|미(?:룰|뤄|루)[가-힣]*`, 'g');
const withoutSeason = text => String(text || '').normalize('NFC').replace(SEASON_TALK, ' ').replace(/\s+/g, ' ').trim();
const coreQuery = question => coreWords(question).join(' ').slice(0, 60).trim();

/**
 * 검색 계획을 못 받았을 때 긴 말에서 찾는 상품의 이름만 남긴다 («아는 언니가 소니 WH-1000XM5 블랙 쓰는 거 보고…» → «소니 WH-1000XM5 블랙»).
 * 회사·제품 이름이나 모델 번호에서 시작해 등급·색·크기·물건 이름이 이어지는 데까지다.
 * 이름이 없거나 둘이면, 또 이름 밖에 다른 물건이 있으면(«애플워치 차고 뛸 때 쓸 이어폰») 덜어 내지 않고 '' 를 돌려준다.
 */
function spot(question) {
  const { categoryNounsOf } = require('./_convstate');
  const thing = w => categoryNounsOf(w).length > 0 || kindsOf(w).length > 0 || hasPart(w);
  const head = w => (isName(w) && !GRADE_WORD.test(w)) || (namesModel(w) && /[a-z]/i.test(w));
  // «갤럭시탭 S9 FE 와이파이 모델» 의 와이파이도 이름이다 — 빼고 읽어 5G 모델의 값을 답했다 (답 전체 시험 2026-12-30).
  const part = w => head(w) || thing(w) || coloursOf(w).size > 0 || (NAME_PART.test(w) && !WHEN.test(w)) || !!require('./_ai-traits').sortWord(w);
  const words = coreWords(question).map(w => { const cut = w.replace(/(?:이|가|의|랑|이랑|인데|이나|라고|이라고)$/, ''); return cut !== w && cut.length > 1 && part(cut) && !part(w) ? cut : w; });
  const runs = [];
  for (let i = 0; i < words.length; i++) {
    if (!head(words[i])) continue;
    let to = i + 1;
    // 모르는 말 하나는 뒤에 이름이 더 있으면 건너뛴다 («코카콜라 제로 350ml 24캔»).
    while (to < words.length && (part(words[to]) || (to + 1 < words.length && part(words[to + 1]) && !head(words[to + 1]) && !GRADE_WORD.test(words[to + 1])))) to++;
    runs.push([i, to]);
    i = to;
  }
  if (runs.length !== 1) return '';
  const [from, to] = runs[0], name = words.slice(from, to), rest = words.slice(0, from).concat(words.slice(to));
  // 회사 이름 하나만 남거나(«갤럭시 링»), 모델 번호 앞에 모르는 말이 붙어 있으면(«맥미니 M4») 이름을 다 읽은 것이 아니다.
  const cut = name.length < 2 || (from > 0 && /\d/.test(name[0]) && !(isName(words[from - 1]) || thing(words[from - 1])));
  return cut || rest.length < 2 || rest.some(thing) ? '' : name.join(' ');
}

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
const BED_SIZE = /^(?:퀸|킹|라지킹|슈퍼싱글|싱글|더블|패밀리)(?:사이즈|침대|형)?$/;
function aim(question, queries, part) {
  const spaced = respell(question, queries), words = coreWords(spaced);
  const lines = (queries || []).map(q => String(q || '')).filter(q => q.trim()), all = lines.join(' ');
  if (!words.length || !lines.length) return null;
  const AIID = require('./_aiidentity'), { categoryNounsOf } = require('./_convstate');
  const tokens = all.split(/\s+/).map(flat).filter(Boolean), joined = flat(all);
  const maker = w => { const x = flat(w).replace(/(.)전자$/, '$1'); return !!x && (AIID.namesBrand(w) || knownLine(w) || MAKER_NAMES.has(x)); };
  const told = w => { const x = flat(w); return /^\d+$/.test(x) ? new RegExp('(?<!\\d)' + x + '(?!\\d)').test(all) : x.length > 1 ? joined.includes(x) : tokens.includes(x); };
  const kept = words.map(w => {
    if (told(w)) return w;
    const stem = tokens.filter(t => (t.length > 1 || /^[가-힣]$/.test(t)) && flat(w).startsWith(t) && TAIL.test(flat(w).slice(t.length))).sort((a, b) => b.length - a.length)[0];
    return stem ? w.slice(0, stem.length) : '';
  });
  // 검색어에서도 꾸미는 말을 떼고 견준다 — 질문의 «배터리 오래가는 무선 이어폰» 은 여기서 «무선 이어폰» 이 되어 있다.
  const share = q => kept.filter(w => w && flat(q).includes(flat(w))).reduce((n, w) => n + flat(w).length, 0) / (flat(coreWords(q).join('')).length || flat(q).length);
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
    // «퀸사이즈» 를 «퀸» 으로 줄여 찾아도 이불의 크기는 물어본 조건이다.
    else if (BED_SIZE.test(flat(w))) kept[i] = w;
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
  // «군은 없어?» 를 «군 기저귀» 로 찾았으면 «군은» 은 군이다.
  const tokens = coreWords(list[0]), stem = w => tokens.find(t => flat(w) !== flat(t) && flat(w).startsWith(flat(t)) && TAIL.test(flat(w).slice(flat(t).length))) || w;
  const own = coreWords(respell(question, list)).map(stem), before = coreWords(respell(last, list));
  // «G PRO X» 와 «G 프로 X» 는 같은 이름이다 — 프로를 빠뜨리고는 «이름에 「프로」가 더 붙어 있다» 고 했다 (실제 GPT 시험 2026-12-29).
  const key = w => flat(w).replace(/^(?:pro|max|ultra|plus|mini|air|lite|edge|classic)$/, m => ({ pro: '프로', max: '맥스', ultra: '울트라', plus: '플러스', mini: '미니', air: '에어', lite: '라이트', edge: '엣지', classic: '클래식' })[m]);
  const holds = (words, w) => words.some(x => key(x) === key(w));
  if (!own.length || !tokens.some(t => holds(before, t) && !holds(own, t))) return '';
  // «다른 거 보여줘» 는 앞 상품을 찾는 말이 아니다. «그거 말고 삼성 거는?» 은 «삼성 이어폰» 을 찾는 말이다.
  if (wantsOther(question) && !own.some(w => holds(tokens, w))) return '';
  const kept = tokens.filter(t => holds(own, t) || holds(before, t));
  // 검색어가 빠뜨린 색·용량·개수. 앞에서 말한 것은 이번에 옵션만 말했을 때 이어 간다.
  const slots = w => { const spec = require('./_ai-traits').specKinds(w, last); return [...(shaded(w, last) ? ['색'] : []), ...(sizesIn(w).length ? sizesIn(w).map(x => x[0]) : spec.length ? spec : countsIn(w).length ? ['개수'] : [])]; };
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
  [/커피\s*포트|(?:전기|무선)\s*(?:(?!레인지|\S*용\s)[가-힣]+\s+){0,2}주전자/g, '전기포트'],
  [/전기\s*(?:요(?![가-힣])|매트(?!리스))|(?:온열|탄소|카본)\s*매트(?!리스)/g, '전기장판'],
  [/제로\s*(?=콜라|사이다|탄산|펩시|스프라이트|환타)|(?<=콜라|펩시|코크|사이다|스프라이트|환타|제로)\s*(?:무설탕|(?:제로\s*)?슈[가거](?![가-힣]))/g, ' 제로 '],
  [/[밧빳]데리/g, '배터리'],
  [/파워\s*뱅크|휴대용\s*충전기(?=.*\d{4,5}\s*mah)/gi, '보조배터리'],
  [/액션\s*카메라/g, '액션캠'],
  [/썬(?=\s*(?:크림|스틱|블[록럭]|세럼|앰플|로션|쿠션))/g, '선'],
  // «아메리칸투어리스터» 캐리어와 «투어» 골프공은 여행 상품이 아니다.
  [/투어(?=리스터|링(?!크))|(?<=(?:골프|타이틀리스트|스릭슨|브리지스톤|캘러웨이|테일러메이드|볼빅)[^,]{0,40})투어|투어(?=[^,]{0,30}골프)/g, ' '],
  [/(?<![a-z])monitors?(?![a-z])/gi, '모니터'], [/(?<![a-z])(?:mouse|mice)(?![a-z])/gi, '마우스'], [/(?<![a-z])vacuum\s*cleaners?(?![a-z])/gi, '청소기'], [/(?<![a-z])keyboards?(?![a-z])/gi, '키보드'], [/(?<![a-z])speakers?(?![a-z])/gi, '스피커'], [/(?<![a-z])tablet(?![a-z])/gi, '태블릿']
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
const NOT_COLOUR = /블랙\s*(?:박스|프라이\S*)|화이트\s*(?:보드|라벨)|모카\s*골드|골드\s*(?:키위|바(?![가-힣]))|실버\s*바(?![가-힣])|(?:레드|화이트)\s*와인|화이트\s*(?:닝|데이|초코|초콜릿|머스크)|그린\s*(?:티|빈|커피|주스)|핑크\s*(?:솔트|퐁)|오렌지\s*(?:주스|쥬스|즙)|블랙\s*(?:커피|라벨|핑크|헤드|베리)|레드\s*(?:불(?![가-힣])|향)|브라운관|검(?:은|정)\s*(?:콩|깨|쌀)|블랙\s*(?:야크|앤\s*데커|모어스|다이아몬드)|블루\s*(?:에어|보틀|투스|레이|라이트)|바비\s*브라운|찰리\s*브라운/gi;
const COLOUR_WORD = /블랙|검정|검은|흑색|화이트|흰색|하얀|백색|실버|은색|그레이|회색|네이비|블루|파란|파랑|청색|레드|빨간|빨강|핑크|분홍|그린|초록|녹색|골드|금색|퍼플|보라|베이지|아이보리|브라운|갈색|오렌지|주황|옐로우|노란|노랑|민트|미드나이트|스타라이트/g;
/** 붙여 쓴 낱말에서 색 이름 뒤에 와도 되는 말 («블랙색상» · «화이트로»). */
const COLOUR_TAIL = /^(?:색상?|컬러|계열|톤|차콜|에디션|버전)?(?:(?:으로|로|은|는|이|가|을|를|도|만|의|랑|이랑|하고|와|과|이나|나|인|이면|면|라|이라|말고|있)(?:는|도|만|나|요|서|고)?|이?요)?$/;
/** 색 이름으로 끝나지만 색이 아닌 이름. */
const COLOUR_ENDING = /(?:유그린|올레드|알프레드|바이레드|프레드|휴보라|올드네이비|바비브라운|찰리브라운|페퍼민트|애플민트|스피아민트)$/;
/**
 * 상품 이름이나 질문에 적힌 색. 낱말 속에 든 색 이름은 뒤에 이어지는 글자로 가린다 —
 * «S25블랙» · «화이트키보드» 는 색이고, «블랙야크» · «레드미» · «업그레이드» 는 아니다.
 */
const coloursOf = text => {
  const s = String(text || '').normalize('NFKC'), out = new Set(require('./_aiidentity').colorsOf(s.replace(NOT_COLOUR, ' ').replace(/[가-힣]+/g, run => {
    const last = [...run.matchAll(COLOUR_WORD)].pop();
    if (!last) return run;
    const end = last.index + last[0].length, tail = run.slice(end);
    return !COLOUR_ENDING.test(run.slice(0, end)) && (COLOUR_TAIL.test(tail) || kindsOf(tail).length) ? run : ' ';
  })));
  for (const m of s.matchAll(RARE_COLOUR)) if (COLOUR_TAIL.test(m[2])) out.add(RARE_COLOURS[m[1]] || (m[1].startsWith('데저트') ? '데저트 티타늄' : '내추럴 티타늄'));
  return out;
};
/** 색 표에 없는 색 이름. 표에 있는 색과 같으면 그 색으로 읽는다 — «카키» 를 색으로 몰라, 검은 패딩을 찾는데 카키색을 권하며 «색이 적혀 있지 않아요» 라고 했다 (말투 시험 2026-12-29). */
const RARE_COLOURS = { 그라파이트: '그라파이트', 카키: '카키', 버건디: '버건디', 차콜: '차콜', 코랄: '코랄', 그레이지: '그레이지', 인디고: '인디고', 마젠타: '마젠타', 울트라마린: 'blue', 하늘색: 'blue', 남색: 'navy', 곤색: 'navy', 연두색: 'green' };
const RARE_COLOUR = new RegExp(`(?<![가-힣])(${Object.keys(RARE_COLOURS).join('|')}|(?:내추럴|네추럴|데저트)\\s*티타늄)(?!\\s*(?:필터|탈취|그릴|비누|샤프트|낚시|낚싯대|라켓|극세사|후리스|플리스|원단))(?:그린|그레이|블루|브라운|핑크|레드|우드)?([가-힣]*)`, 'g');

/** 묶음 개수 — «24캔» · «350ml×24» · «5입 8봉». 세는 말은 가게마다 달라 숫자만 견준다. */
const COUNT = /(\d+)\s*(?:개입|개들이|매입|켤레|묶음|봉지|입(?![가-힣])|개(?![월년국인발사])|캔|봉(?![가-힣])|병(?![가-힣])|팩|롤(?!링|러|업)|매(?![가-힣])|정(?![가-힣])|알(?![가-힣])|포(?![가-힣])|권(?![가-힣])|구(?![가-힣])|ea(?![a-z])|p(?:cs)?(?![a-z0-9]))|[x×*]\s*(\d{1,3})(?![\d.]|\s*(?:cm|mm|m(?![a-z])|인치))/gi;
const countsIn = text => [...String(text || '').normalize('NFKC').matchAll(COUNT)].map(m => ({ n: Number(m[1] || m[2]), text: m[0].replace(/^[x×*]\s*/i, '').replace(/\s+/g, ''), at: m.index, end: m.index + m[0].length })).filter(x => x.n > 1);
/** 물어본 개수와 상품명을 견준다 — 0 같다(또는 묻지 않았다), 1 안 적혔다, 2 다른 개수만 적혔다. «5입 8봉» 은 40개다. */
function countGap(asked, title) {
  const told = countsIn(asked).filter(x => x.n > 2), want = told.map(x => x.n);
  if (!want.length) return 0;
  const found = countsIn(title);
  if (!found.length) return 1;
  // «30팩 이상» · «10개 이하»
  const s = String(asked || '').normalize('NFKC'), unit = x => x.text.replace(/^\d+/, ''), limit = told.map(x => ({ x, ...limitWord(s.slice(0, x.at), s.slice(x.end)) })).find(l => l.lo || l.hi);
  if (limit) { const like = found.filter(y => unit(y) === unit(limit.x)).map(y => y.n), ns = like.length ? like : found.map(y => y.n); return (limit.lo ? Math.max(...ns) >= limit.x.n : Math.min(...ns) <= limit.x.n) ? 0 : 2; }
  // «70매 x 10팩, 70매, 10개» 처럼 같은 말을 되풀이한 것은 한 번만 센다. «10개입 x 10팩» 은 되풀이가 아니다.
  const has = found.filter((x, i) => { const twin = found.slice(0, i).reverse().find(y => y.n === x.n); return !twin || /^[\s,x×*]*$/i.test(String(title).normalize('NFKC').slice(twin.end, x.at)); }).map(x => x.n);
  const all = new Set(has);
  has.forEach((a, i) => has.slice(i + 1).forEach((b, k) => { all.add(a * b); has.slice(i + k + 2).forEach(c => all.add(a * b * c)); }));
  return want.every(n => all.has(n)) || all.has(want.reduce((a, b) => a * b, 1)) ? 0 : 2;
}
/**
 * 묶음에 모두 몇 개가 들었나 — «2L, 18개» 는 18, «10개입, 5개» 는 50, «100매 x 10팩» 은 1000장.
 * 개수가 안 적혔거나 얼마나 든 것인지 갈리면(«4개입 … 4개», «1+1», 서로 다른 수) null 이다 — 개당 값을 잘못 말하느니 말하지 않는다.
 * 쓰면 없어지는 물건만 본다: «6개 고감도 마이크» 는 이어폰 여섯 개가 아니다.
 */
const PACK_IN = /(?<![\d.,A-Za-z+-])(\d{1,4})\s*(매입|개입|개들이|입|매|정|캡슐|포|롤|스틱|티백|알|구|p)(?![가-힣A-Za-z0-9])/gi;
const PACK_OUT = /(?<![\d.,A-Za-z+-])(\d{1,3})\s*(개|팩|병|캔|봉지?|박스|통|묶음|세트|켤레|ea)(?![가-힣A-Za-z0-9])/gi;
const USED_UP = /생수|샘물|무라벨|삼다수|백산수|아이시스|평창수|에비앙|탄산수|음료|콜라|사이다|주스|쥬스|우유|두유|커피|티백|녹차|홍차|라면|햇반|즉석밥|누룽지|과자|쿠키|초콜릿|견과|시리얼|에너지바|휴지|화장지|티슈|타[월올]|기저귀|생리대|마스크|세제|세척|유연제|샴푸|린스|바디워시|비누|치약|칫솔|건전지|양말|스타킹|달걀|계란|닭가슴살|참치|스팸|햄|소주|맥주|비타민|영양제|유산균|오메가|단백질|프로틴|쉐이크|사료|츄르|배변|종이컵|일회용|봉투|지퍼백|호일|랩(?![가-힣])|장갑|면봉|화장솜|핫팩|물감|복사\s*용지|필터|리필/;
function packOf(title) {
  const s = String(title || '').normalize('NFKC');
  if (!USED_UP.test(s) || /머신|기계|거치대|케이스|디스펜서|\d\s*\+\s*\d|랜덤|혼합\s*(?:맛|세트)|종\s*세트|\d\s*종/.test(s)) return null;
  const all = re => [...s.matchAll(re)].map(m => ({ n: Number(m[1]), unit: m[2] })).filter(x => x.n > 0), uniq = l => [...new Set(l.map(x => x.n))];
  const inside = all(PACK_IN), outside = all(PACK_OUT), many = uniq(outside).filter(n => n > 1);
  const times = [...s.matchAll(/[x×*]\s*(\d{1,3})(?![\d.]|\s*(?:개|팩|병|캔|봉|박스|통|묶음|세트|cm|mm|m(?![a-z])|인치|ml|l(?![a-z])|g(?![a-z])|kg))/gi)].map(m => Number(m[1])).filter(n => n > 1);
  if (!inside.length && !outside.length && !times.length) return null;
  if (uniq(inside).length > 1 || many.length > 1 || (inside.length && inside[0].n > 1 && inside[0].n === many[0])) return null;
  if (times.length && (many.length ? times.some(n => n !== many[0]) : times.length > 1)) return null;
  const word = { 매: '장', 매입: '장', 롤: '롤', 정: '정', 알: '알', 캡슐: '캡슐', 포: '포', 스틱: '포', 티백: '개' }[(inside[0] || {}).unit] || { 병: '병', 캔: '캔', 봉: '봉', 봉지: '봉', 켤레: '켤레' }[(inside.length ? {} : outside[0] || {}).unit] || '개';
  return { n: ((inside[0] || {}).n || 1) * (many[0] || times[0] || 1), word };
}
/** 상품 이름에 적힌 개수. like = 물어본 개수 — «30팩 이상» 에 «100매 10팩» 이면 100매가 아니라 10팩이라고 말한다. */
const countText = (text, like) => {
  const all = countsIn(text), unit = x => x.text.replace(/^\d+/, ''), same = like ? all.filter(x => unit(x) === unit(like)) : [];
  return (same.length ? same : all).reduce((m, x) => (!m || x.n > m.n ? x : m), null);
};

/** 이름에 이어 붙는 말 — 숫자·영문이 든 낱말, 등급과 종류. 여기서 끊기면 이름도 끝난다. */
const NAME_PART = /\d|^[a-z][a-z+\-]*$|^(?:프로|에어|맥스|울트라|플러스|미니|라이트|슬림|엣지|폴드|플립|워치|버즈|탭|북|무선|유선|블루투스|로봇|게이밍|기계식|자급제|세대)/i;

/** 글에 적힌 용량·크기 — [종류, 값]. 개수(30팩)는 묶음 표기가 제각각이라 보지 않는다. */
const UNIT = /(\d+(?:\.\d+)?)\s*(?:(gb|tb|mah|kg|g|ml|l|mm|cm)(?![a-z0-9])|(기가|테라|리터|인용|인치|단계))/gi;
/** 기저귀는 단계를 «대형» 처럼 적기도 한다. */
const DIAPER = /기저귀|하기스|팸퍼스|마미포코|보솜이|밴드형|팬티형/;
const STAGE = { 신생아: 1, 소형: 2, 중형: 3, 대형: 4, 특대형: 5, 점보형: 6 };
/** «3~4인용» 은 3인용이면서 4인용이고, «15.6형» 은 15.6인치다. */
/** «20,000mAh» · «1,000ml» 의 쉼표, 그리고 «2만mAh». 쉼표를 두고 읽으면 000mAh 라서 맞는 보조배터리를 «용량이 달라요» 라고 했다 (2026-12-30). «40,42mm» 의 쉼표는 두 크기를 나눈 것이다. */
const plainNumber = text => koUnits(text).replace(/(?<![\d,.])(\d{1,3}(?:,\d{3})+)(?=\s*(?:mah|pa|lm|루멘|iu|mg|rpm|w|와트|피스|pcs|시간|안시|ansi)(?![a-z]))|(?<![\d,.])(\d,\d{3})(?=\s*(?:ml|g|mm|cm|kg|l)(?![a-z]))/gi, m => m.replace(/,/g, ''))
  .replace(/(?<![\d,.])(\d+(?:\.\d+)?)\s*만\s*(?=mah)/gi, (m, n) => String(Math.round(n * 10000)));
const spread = text => mendDecimal(plainNumber(String(text || '').normalize('NFKC').toLowerCase()))
  .replace(/신생아|소형|중형|특대형|대형|점보형/g, (m, at, all) => (DIAPER.test(all) ? `${m} ${STAGE[m]}단계` : m))
  .replace(/(\d{1,2})\s*[~\-]\s*(\d{1,2})\s*인용?(?![가-힣])/g, (m, a, b) => (Number(b) > Number(a) && b - a < 9 ? Array.from({ length: b - a + 1 }, (_, i) => `${Number(a) + i}인용 `).join('') : m))
  .replace(/(\d{2}(?:\.\d)?)\s*형(?![가-힣])/g, '$1인치');
/** 판매 글에서 소수점이 빠진 용량 — «1 7L» · «1 7리터» 는 1.7L 다. 7L 로 읽어 54,040원짜리 유리 주전자를 빼고 112,100원짜리를 권했다 (실제 GPT 시험 2026-12-29). */
function mendDecimal(text) { return String(text || '').replace(/(?<![\d.,A-Za-z가-힣])(\d) (\d)(?=\s?(?:l|ℓ|리터)(?![A-Za-z가-힣]))/gi, '$1.$2'); }
/** «40/44mm» · «40 42 44 46 mm» 라고 적은 상품은 적힌 크기에 다 맞는다. 크기와 동떨어진 수(«워치8 40mm» 의 8)는 모델 번호다. */
const listed = text => text.replace(/(?<![\d.a-z])((?:\d{1,3}(?:\.\d)?(?:\s*[/,·]\s*|\s+)){1,7})(\d{1,3}(?:\.\d)?)\s*(mm|cm|인치)(?![a-z])/g,
  (m, list, end, unit) => list.split(/[\s/,·]+/).filter(n => n && n * 2 >= end && n <= end * 2).concat(end).map(n => n + unit).join(' '));
/** 침구는 몇 사람이 쓰는지를 «싱글 · 퀸» 으로도 적는다 — «미니싱글 80x180» 전기장판을 두고 1인용인지 안 적혀 있다고 했다 (실제 GPT 시험 2026-12-29). */
const BEDDING = /전기\s*(?:장판|요|매트|담요)|(?:온수|탄소|카본|온열)\s*매트|매트리스|매트\s*커버|토퍼|이불|침구|침대/;
const BED_SIZES = [[/(?:미니|슈퍼|수퍼)?\s*싱글/, '1인용'], [/(?<![가-힣])(?:더블|퀸|라지\s*킹|킹)(?:\s*사이즈|(?![가-힣]))/, '2인용']];
const bedded = text => (/인용/.test(text) || !BEDDING.test(text) ? text : BED_SIZES.reduce((s, [re, n]) => (re.test(text) ? `${s} ${n}` : s), text));
function sizesIn(text, many) {
  return [...(many ? listed(bedded(spread(text))) : spread(text)).matchAll(UNIT)].map(([, n, a, b]) => {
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

/**
 * 나온 지 오래된 컴퓨터인가 — 인텔 코어 세대로 본다. «i5 3320M» 은 3세대라 2012년쯤 나왔다. 180,000원짜리 그 노트북을 들어 «지금 사도 괜찮아요» 라고 했다 (실제 GPT 시험 2026-12-29).
 * 윈도우 11 은 8세대부터 정식으로 지원한다. 아니거나 모르면 null.
 */
const INTEL_YEAR = { 2: 2011, 3: 2012, 4: 2013, 5: 2015, 6: 2015 };
function oldPc(title) {
  const t = String(title || '').normalize('NFKC'), m = /(?<![a-z0-9])i[3579][\s-]*(\d{4,5})(?!\d)/i.exec(t), n = m ? m[1] : '';
  const named = n ? null : /(?:(?<![a-z0-9])i[3579]|인텔|코어)[^,/]{0,14}?(?<!\d)(\d{1,2})\s*세대/i.exec(t);
  const gen = n ? Number(n.length > 4 || n[0] === '1' ? n.slice(0, 2) : n[0]) : named ? Number(named[1]) : 0;
  return INTEL_YEAR[gen] ? { gen, year: INTEL_YEAR[gen] } : null;
}

/** 상품명에 적힌 그 종류의 크기를 적힌 그대로 («256기가» · «10인용»). */
function sizeText(text, kind) {
  const src = plainNumber(String(text || '').normalize('NFKC'));
  const hit = (src.match(UNIT) || []).find(x => { const own = sizesIn(x)[0]; return own && own[0] === kind; });
  const step = !hit && kind === '단계' && sizesIn(src).find(x => x[0] === kind);
  // «2인용» 이라고 적지 않은 퀸 전기요는 «퀸» 이라고 부른다.
  const bed = !hit && kind === '인용' && BEDDING.test(src) ? BED_SIZES.map(([re]) => re.exec(src)).find(Boolean) : null;
  if (bed) return bed[0].trim();
  return hit ? hit.replace(/\s+/g, '').replace(/gb|tb/i, m => m.toUpperCase()) : step ? step[1] + '단계' : '';
}

/** 물어본 용량·크기와 상품명을 견준다 — 0 같다(또는 묻지 않았다), 1 상품명에 안 적혔다, 2 다른 값만 적혔다 («2TB» 에 128GB). */
/**
 * 크기 뒤나 앞의 말이 아래·위를 정하나 — «27인치 이상» · «1kg 안 넘는» · «최소 500ml» · «100W까지 되는». «정도» 는 얼추 비슷하면 된다.
 * 그동안은 «이상» 이라고만 하면 크기를 아예 맞춰 보지 않아, 27인치 이상 모니터를 찾는데 24인치를 아무 말 없이 권했다 (말투 시험 2026-12-30).
 */
function limitWord(before, after) {
  if (/^\s*(?:이|가|을|를|은|는)?\s*(?:(?:안|못)\s*넘|넘지\s*(?:않|안|못))/.test(after)) return { hi: true };
  // «24인치 초과» · «24인치보다 큰» 에 24인치는 들지 않는다.
  const past = /^\s*(?:급|대)?\s*(?:초과|미만|보다)/.test(after);
  if (/^\s*(?:급|대)?\s*(?:이상|초과|부터|(?:을|를|이|가|은|는)?\s*넘[는게어으]|보다\s*(?:더\s*)?(?:큰|크|많|무거|긴|넓|높|위))/.test(after)) return { lo: true, past };
  if (/^\s*까지\s*(?:다\s*)?(?:되|돼|가능|지원|버티|견디|들어|넣|담|충전|커버)/.test(after)) return { lo: true };
  if (/^\s*(?:급|대)?\s*(?:이하|미만|이내|안쪽|아래|밑|언더|까지|보다\s*(?:더\s*)?(?:작|적|가벼|짧|좁|얇|낮))/.test(after)) return { hi: true, past };
  if (/^\s*(?:급|대)?\s*(?:정도|쯤|내외|안팎|전후|가량)/.test(after)) return { near: true };
  if (/(?:최소(?:한)?|못해도|(?:적어|작아|짧아|가벼워|낮아|좁아)(?:도|야|\s*봐야))\s*$/.test(before)) return { lo: true };
  return /(?:최대(?:한)?|(?:커|많아|길어|무거워|높아|넓어|두꺼워)(?:도|야|\s*봐야))\s*$/.test(before) ? { hi: true } : {};
}
const SIZE_UNIT = 'gb|tb|mah|kg|g|ml|l|mm|cm|기가|테라|리터|인용|인치|단계';
const SIZE_SPAN = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${SIZE_UNIT})?\\s*(?:~|∼|〜|-|–|에서)\\s*(\\d+(?:\\.\\d+)?)\\s*(${SIZE_UNIT})(?![a-z0-9])`, 'gi');
/** 하나로 정하지 않은 크기 — [{ kind, v, lo, hi, say }]. say = «이상» · «이하», 정도나 사이면 ''. */
function limitsIn(text) {
  const out = [], s = plainNumber(notItsSize(String(text || '').normalize('NFKC').toLowerCase())).replace(SIZE_SPAN, (m, a, ua, b, ub) => {
    const lo = sizesIn(a + (ua || ub))[0], hi = sizesIn(b + ub)[0];
    // «10~5kg 아령» 처럼 큰 쪽을 먼저 적기도 한다.
    if (!lo || !hi || lo[0] !== hi[0] || lo[1] === hi[1]) return m;
    const top = Math.max(lo[1], hi[1]);
    out.push({ kind: hi[0], v: top, lo: Math.min(lo[1], hi[1]), hi: top, say: '' });
    return ' ';
  });
  for (const m of s.matchAll(UNIT)) {
    const size = sizesIn(m[0])[0], w = size ? limitWord(s.slice(0, m.index), s.slice(m.index + m[0].length)) : {};
    if (w.lo || w.hi || w.near) out.push({ kind: size[0], v: size[1], lo: w.lo ? size[1] : w.near ? size[1] * 0.75 : 0, hi: w.hi ? size[1] : w.near ? size[1] * 1.3 : 0, past: !!w.past, say: w.past ? (w.lo ? '초과' : '미만') : w.lo ? '이상' : w.hi ? '이하' : '' });
  }
  return out;
}
/**
 * «더 큰 거 있어?» · «좀 작은 걸로» · «이거보다 가벼운 거» — 보던 상품의 크기를 넣어 읽는다 («24인치 초과 거 있어?»).
 * 잴 것이 없어 방금 본 24인치를 다시 권했다 (이어 묻는 시험 2026-12-30).
 * @returns {null|{text:string, blank:null|{of:string, word:string}}}  text = 고쳐 적은 말. 보던 상품에 크기가 안 적혀 있으면 말 그대로이고, blank 에 무엇을 모르는지 적는다 (of «크기» · word «더 큰지»). 그런 말이 아니면 null.
 */
const MORE_LESS = { 큰: 1, 넓은: 1, 넉넉한: 1, 긴: 1, 무거운: 1, 작은: -1, 좁은: -1, 짧은: -1, 가벼운: -1 };
const THAN_SHOWN = /(?<![가-힣])(?:(?:(?:이|그|저)(?:거|것|\s[가-힣]{2,6})|(?:방금|아까|지금)\s*(?:본\s*)?(?:거|것)|(\d)\s*번(?:째)?(?:\s*(?:거|것))?)\s*보(?:다(?:는)?|단)\s*)?(?:(?:조금|좀|약간|훨씬)\s*)?(?:더\s*)?(?:(용량|크기|사이즈|화면|무게|길이)(?:이|가|은|는)?\s*)?(?:(?:조금|좀|약간|훨씬)\s*)?(?:더\s*)?(큰|넓은|넉넉한|긴|무거운|작은|좁은|짧은|가벼운)\s*(거|것|걸|건|제품|상품|모델|사이즈|용량|크기|화면|(?<=\s)[가-힣]{2,}?)((?:은|는|이|가|을|를|도|만|이?라도|으?로만?)?)(?=\s|$|[?？!.,~])(?!\s*(?:맞|같))/;
const BY_WEIGHT = /세탁기|건조기|쌀|사료|모래|덤벨|아령|케틀벨|세제|김치|고기|고구마|감자|귤|사과/, BY_STORE = /(?<![a-z])(?:ssd|usb|hdd|sd)(?![a-z])|메모리|외장|하드/i;
function thanShown(question, titles) {
  // «작은 거 말고 큰 거» 는 큰 것을 찾는 말이다.
  const q = String(question || '').replace(/(?:큰|작은|긴|짧은|넓은|좁은|가벼운|무거운)\s*(?:거|것|걸|건)\s*(?:말고|빼고)\s*/g, ''), m = THAN_SHOWN.exec(q);
  if (!m || !titles || !titles.length || sizesIn(q).length) return null;
  const noun = m[4], kinds = titles.flatMap(t => kindsOf(t));
  if (!/^(?:거|것|걸|건|제품|상품|모델|사이즈|용량|크기|화면)$/.test(noun) && !kindsOf(noun).some(k => kinds.includes(k)) && !titles.some(t => String(t).includes(noun))) return null;
  // «소리 더 큰 거» · «손잡이 큰 거» 는 상품의 크기가 아니다.
  if (coreWords(q.replace(m[0], ' ')).some(w => !isMaker(w) && !coloursOf(w).size && !kindsOf(w).some(k => kinds.includes(k)))) return null;
  const about = (m[1] ? [titles[m[1] - 1]] : /보다/.test(m[0]) ? [titles[0]] : titles).filter(Boolean), up = MORE_LESS[m[3]] > 0, what = m[2] || (/^(?:용량|화면)$/.test(noun) ? noun : '');
  const metres = t => [...plainNumber(String(t).normalize('NFKC')).matchAll(/(\d+(?:\.\d+)?)\s*(m(?![a-z0-9²㎡])|평)/gi)].map(x => [x[2] === '평' ? '평' : 'm', Number(x[1])]);
  const long = m[2] === '길이' || /긴|짧은/.test(m[3]), heavy = m[2] === '무게' || /무거운|가벼운/.test(m[3]);
  const order = long ? ['길이', 'm'] : heavy ? ['무게'] : what === '화면' ? ['인치'] : what === '용량' ? ['부피', '배터리', '저장', '무게', '인용'] : ['인치', '인용', '부피', '배터리', '평', '길이'].concat(about.some(t => BY_WEIGHT.test(t)) ? '무게' : [], about.some(t => BY_STORE.test(t)) ? '저장' : []);
  for (const kind of order) {
    // «180x60cm» 처럼 둘이 적혀 있으면 어느 것인지 모른다.
    const own = about.map(t => ({ t, v: [...new Set((/^(?:m|평)$/.test(kind) ? metres(t) : sizesIn(t)).filter(x => x[0] === kind).map(x => x[1]))] })).filter(x => x.v.length === 1 && !(kind === '길이' && /\d\s*[x×*]\s*\d/i.test(x.t)));
    if (!own.length) continue;
    const top = own.reduce((a, b) => ((up ? b.v[0] > a.v[0] : b.v[0] < a.v[0]) ? b : a)), text = /^(?:m|평)$/.test(kind) ? `${top.v[0]}${kind}` : sizeText(top.t, kind);
    if (/^\d/.test(text)) return { text: q.replace(m[0], `${text} ${up ? '초과' : '미만'} ${noun}${m[5]}`), blank: null };
  }
  return { text: q, blank: { of: heavy ? '무게' : long ? '길이' : '크기', word: `더 ${m[3]}지` } };
}
/** 자주 파는 크기 — 다음 크기를 고를 때만 본다. */
const NEXT_SIZE = { m: [0.5, 1, 1.5, 2, 3, 5, 10, 15, 20, 30], w: [20, 25, 30, 45, 65, 100, 140], hz: [60, 75, 100, 144, 165, 180, 240, 360], gb: [32, 64, 128, 256, 512, 1000, 2000, 4000] };
const NEXT_INCH = [[/(?<![a-z])tv|티비|텔레비전/i, [32, 43, 50, 55, 65, 75, 85, 98]], [/캐리어/, [16, 20, 24, 28]], [/노트북/, [13, 14, 15, 16, 17]], [/태블릿|패드|탭/, [8, 11, 13]], [/자전거/, [20, 24, 26, 27.5, 29]], [/모니터/, [22, 24, 27, 32, 34, 43, 49]]];
/**
 * 쇼핑몰에서 찾을 말. «24인치 초과 모니터» 로 찾으면 24인치만 나오고 치마와 과자까지 섞인다 (실제 검색 2026-12-30).
 * 넘어야 하는 크기는 다음 크기(«27인치 모니터»)나 «대용량» · «소형» 으로 바꿔 찾는다. «이상» · «이하» 는 그 말만 뺀다.
 */
const SIZE_OVER = new RegExp(`(\\d+(?:\\.\\d+)?)\\s?(${UNIT_WORD})\\s*(초과|미만)`, 'g'), SIZE_LEAST = new RegExp(`(\\d\\s?${UNIT_WORD})\\s*(?:이상|이하|이내|까지|부터|(?:(?:안|못)\\s*)?넘는|넘지\\s*않는|되는)(?=\\s|$)`, 'g');
function shopWords(query) {
  const s = String(query || '');
  return s.replace(SIZE_OVER, (m, n, unit, way) => {
    const up = way === '초과', u = unit.toLowerCase().replace('미터', 'm').replace('와트', 'w').replace('기가', 'gb').replace('테라', 'tb'), kind = (sizesIn(n + unit)[0] || [])[0] || u, tb = u === 'tb', v = tb ? n * 1000 : Number(n);
    const list = u === '인치' ? (NEXT_INCH.find(([re]) => re.test(s)) || [])[1] : NEXT_SIZE[tb ? 'gb' : u], next = list && (up ? list.find(x => x > v * 1.03) : list.slice().reverse().find(x => x < v * 0.97));
    if (next) return list === NEXT_SIZE.gb ? (next >= 1000 ? next / 1000 + 'TB' : next + 'GB') : next + unit;
    return /^(?:부피|배터리|저장|인용)$/.test(kind) ? (up ? '대용량' : '소형') : kind === '무게' ? (up ? '' : '가벼운') : up ? '큰' : '작은';
  }).replace(SIZE_LEAST, '$1').replace(/\s+/g, ' ').trim();
}
/** «더 조용한 거 없어?» · «더 좋은 걸로» — 잴 수는 없지만 보던 것 말고 다른 것을 찾는 말. */
const asksBetter = q => { const s = String(q || ''), m = MORE_SO.exec(s), words = m ? m[1].split(/\s+/) : [], last = words[words.length - 1];
  // «더 인기 있는 거» · «더 쓸 만한 거» 는 두 낱말이 한 말이다.
  return !OF_THESE.test(s) && (BETTER_ONE.test(s) || asksDearer(s) || (!!m && nieun(last) && !(NOT_MORE_SO.test(last) && !(words.length > 1 && /^(?:있는|없는|만한|된)$/.test(last)))));
};

/** 상품 이름에 이어 적은 크기 («하네스 3~5kg» · «높이조절 70~120cm»). 저장 용량은 «i5-16GB» 처럼 줄표로 붙여 적어 보지 않는다. */
const spansIn = title => [...plainNumber(String(title || '').normalize('NFKC').toLowerCase()).matchAll(SIZE_SPAN)].map(([, a, ua, b, ub]) => { const lo = sizesIn(a + (ua || ub))[0], hi = sizesIn(b + ub)[0]; return { kind: hi && lo && lo[0] === hi[0] && lo[1] < hi[1] && !/저장|램/.test(hi[0]) ? hi[0] : '', lo: lo && lo[1], hi: hi && hi[1] }; }).filter(x => x.kind);
function optionGap(asked, title, limits) {
  const spans = spansIn(title), has = sizesIn(title, true), bounds = limits || limitsIn(asked), bound = new Set(bounds.map(b => b.kind));
  const packs = [...String(title || '').matchAll(/(\d+)\s*(?:개입?|팩|병|포|봉|입|캔|세트|p(?![a-z]))/gi)].map(m => Number(m[1])).filter(n => n > 1);
  // «그램 AI 16» 처럼 화면 크기는 숫자만 적기도 한다. «16GB» · «16세대» · «16.2» 의 16 은 아니다.
  const alone = v => new RegExp('(?:^|[\\s([/])' + v + '(?![\\d.,]|\\s*(?:' + COUNTED + '|gb|tb|mm|cm|mah|hz|세대|코어|구(?![가-힣])|병|캔|롤|봉|권|단(?![가-힣])|x\\s*\\d|원|만|%))', 'i').test(String(title || '').normalize('NFKC'));
  // «27인치 이상» 은 그보다 크면 다 맞는다. «100g 30팩» 은 3kg 이다.
  const outside = bounds.reduce((worst, { kind, lo, hi, past }) => {
    const own = has.filter(x => x[0] === kind).map(x => x[1]), all = kind === '무게' ? own.concat(own.flatMap(n => packs.map(k => n * k))) : own;
    return Math.max(worst, !own.length ? 1 : spans.some(x => x.kind === kind && (!lo || x.hi >= lo) && (!hi || x.lo <= hi)) || all.some(n => (past ? (!lo || n > lo * 1.03) && (!hi || n < hi * 0.985) : (!lo || n >= lo * 0.97) && (!hi || n <= hi * 1.03 || (kind === '인치' && Math.floor(n) <= hi)))) ? 0 : 2);
  }, 0);
  return sizesIn(asked).filter(([kind]) => !bound.has(kind)).reduce((worst, [kind, v]) => {
    // 화면 크기는 반올림해 부른다 — «15인치 노트북» 은 15.6인치다.
    const near = kind === '무게' || kind === '부피' ? 0.1 : 0.03;
    const same = (n, x) => Math.abs(n - x) <= x * near || (kind === '인치' && Number.isInteger(x) && Math.floor(n) === x);
    const own = has.filter(x => x[0] === kind).map(x => x[1]);
    // «100g 30팩» 은 3kg 이다.
    const hit = spans.some(x => x.kind === kind && v >= x.lo && v <= x.hi) || own.some(n => same(n, v) || packs.some((k, i) => same(n * k, v) || packs.some((j, x) => x > i && same(n * k * j, v))));
    return Math.max(worst, hit || (kind === '인치' && !own.length && alone(v)) ? 0 : own.length ? 2 : 1);
  }, outside);
}

/** 색 앞에 붙는 말 («스페이스 그레이» · «제트 블랙»). */
const SHADE = /(?:스페이스|제트|미스틱|팬텀|내추럴|네추럴|티타늄|코스믹|오닉스|로즈|딥|라이트|다크|매트|펄)$/;
/** 붙여 쓴 옵션만 떼고 그 앞 모델명은 살린다 («갤럭시 S25블랙» · «아이폰17프로256GB»). */
function bareName(name) {
  const words = String(name || '').normalize('NFKC').replace(UNIT, m => m.replace(/\s/g, '')).split(/\s+/);
  return words.map((word, i) => {
    const size = word.search(UNIT), count = countsIn(word)[0];
    const w = word.slice(0, Math.min(size < 0 ? word.length : size, count ? count.at : word.length));
    if (coloursOf(w).size) {
      // 기존 색 사전으로 색 이름이 시작하는 자리를 찾는다. «블루투스»는 색이 아니다.
      let at = w.length - 1;
      while (at > 0 && !coloursOf(w.slice(at)).size) at--;
      return w.slice(0, at).replace(SHADE, '');
    }
    if (coloursOf(words[i + 1]).size) return w.replace(SHADE, '');
    if (/^(?:색상?|컬러)$/.test(w) && coloursOf(words[i - 1]).size) return '';
    return w;
  }).filter(Boolean).join(' ');
}
/** 조건이 아닌 말 («아무거나» · «하나만» · «집에서 쓸»). */
const NO_CONDITION = /^(?:다시|새로|한번|빨리|얼른|급해|급하게|같이|말고|대신|아무거나|아무|딱|부탁.*|장만.*|가능.*|해요|하는데|하려는데|하려고|인데|이에|이고|으로|베스트|인기.*|많은|적당한|적당히|가격의|가성비.*|\d+개|한|두|세|하나|둘|셋|집|집에서|회사|브랜드|믿을|산다면|살래|이유.*|설명.*)$/;
/** 말하는 말과 상품 이름에 적는 말이 다르다 — «가벼운» 은 «초경량» 으로, «조용한» 은 «저소음» 으로 적는다. */
const SAME_SENSE = [[/^가(?:벼|볍)/, /경량|가벼|라이트\s*웨이트|light\s*weight/i], [/^조용|^소음\s*(?:없|적)|^안\s*시끄/, /저소음|무소음|정숙|조용|사일런트|silent|quiet/i], [/^(?:따뜻|따듯|안\s*추운)/, /보온|방한|기모|따[뜻듯]|극세사|발열|양털|플리스/], [/^시원/, /냉감|쿨|통풍|메[쉬시]|매쉬|아이스|시원/],
  [/^큰|^크고|^커다란/, /대형|특대|빅|대용량|와이드/], [/^작은|^작고|^아담/, /미니|소형|[컴콤]팩트|슬림|작은/], [/^얇은|^얇고/, /슬림|초박형|얇|씬/], [/^넓은|^넓고/, /와이드|넓|넒|광폭|대형/], [/^빠른|^빨리/, /고속|급속|초고속|빠른|퀵/], [/^튼튼|^견고/, /튼튼|견고|내구|강력|헤비/],
  [/^(?:단백질|프로틴|보충제$)/, /단백질|프로틴|protein/i], [/^퀸\s*사이즈|^퀸$/, /퀸|queen/i], [/^킹\s*사이즈|^킹$/, /(?<![가-힣])킹|king/i], [/^선\s*없는/, /무선|코드리스|충전식/], [/^푹신/, /푹신|쿠션|푹신푹신|구름|메모리\s*폼/], [/^편한|^편안/, /편한|편안|컴포트|쿠션|인체\s*공학/], [/^예쁜|^이쁜|^귀여운/, /감성|예쁜|이쁜|디자인|레트로|귀여운/],
  // «접히는 의자» 는 «접이식 의자» 로, «들고 다니는 선풍기» 는 «휴대용 선풍기» 로 적는다. 접이식 12,900원을 두고 39,000원짜리가 가장 싸다고 했다 (말투 시험 2026-12-30).
  [/^접(?:히|는|을|었)|^폴딩/, /접이식|폴딩|접히|접는|폴더블/], [/^들고$|^다니는$|^가지고$/, /휴대|포터블|여행용|미니|핸디|들고/], [/^(?:안)?미끄러/, /논\s*슬립|미끄럼\s*방지|미끄러/], [/^돌아가|^회전하/, /회전|360|돌아가/], [/^붙이는/, /부착|접착|스티커|자석|붙이/], [/^걸어|^걸이/, /걸이|행거|걸어/], [/^충전(?:되|하)/, /충전식|무선|usb/i], [/^빨\s*수|^세탁(?:되|할|하)/, /세탁|워셔블|빨아/]];
const sameSense = (w, title) => SAME_SENSE.some(([asks, has]) => asks.test(w) && has.test(String(title || '')));
/** 느낌을 적은 말 («튼튼한» · «예쁜» · «편한») — 상품 이름에 적혀 있어도 정말 그런지는 모른다. 가장 싼 것을 견줄 때 조건으로 세지 않는다. */
const feels = w => /^(?:튼튼|견고|예쁜|예쁘|이쁜|이쁘|귀여운|편한|편안|푹신|멋진|세련|고급스|부드러|깔끔|심플|실용|유명|안전|깨끗|신선|싱싱|달콤|상큼|향긋|오래가)/.test(w);
/** 꾸미는 말인가 («따뜻한» · «접히는»). 물건의 이름이 아니다. */
const describes = w => DESCRIBING.test(w) || inMotion(w);
/** 질문의 낱말 가운데 상품 이름으로는 확인할 수 없는 것 («운동할 때 쓸» · «배터리 오래가는»). 묻는 말 · 금액 · 물건의 종류는 빼고 본다. */
const untold = (question, title) => { const t = flat(plain(title)); return tokens(question).filter(w => !NO_CONDITION.test(w) && !t.includes(flat(plain(w)).replace(/(.)맛$/, '$1')) && !kindsOf(w).length && !sameSense(w, title)); };
/** 무엇부터 보여 줄지 사용자가 정했나 («제일 싼 거» · «고급으로»). */
const ownOrder = q => /싼|싸고|저렴|최저가|비싸|고급|프리미엄|하이엔드|끝판왕|최상위|(?:제일|가장|젤|최고로)\s*(?:큰|작은|가벼|조용|센|강한|얇은|긴|짧은)/.test(String(q || '').normalize('NFKC'));

/** 말한 낱말 가운데 상품명에 없는 것의 수 — 같은 모델 여럿 중 «노이즈 캔슬링» 이 적힌 것을 앞에 두는 데 쓴다. */
const missing = (asked, title) => {
  const t = flat(title);
  return String(asked || '').split(/\s+/).filter(w => w && !t.includes(flat(w))).length;
};

/**
 * «화이트는 얼마야?» — 옵션만 바꿔 물은 말을 앞에서 이야기한 상품에 잇는다 («갤럭시 버즈3 프로 블랙» → «갤럭시 버즈3 프로 화이트»).
 * 색·용량·크기 말고 다른 말이 있으면 새 상품을 찾는 말이라 ''.
 */
/** 색 낱말인가. «아이폰 17 프로 티타늄» 을 보다가 «화이트는?» 하면 티타늄도 앞의 색이다 — 두 색을 함께 찾았다 (말투 시험 2026-12-29). */
const shaded = (w, base) => coloursOf(w).size > 0 || (/^(?:내추럴|데저트|티타늄|티탄)$/.test(w) && /아이폰|갤럭시|애플\s*워치/.test(base));
/** «HDMI 2.1» · «SPF 50» 처럼 띄어 적은 규격은 한 낱말로 본다. */
const joined = text => String(text || '').replace(/(?<![a-z])(hdmi|usb|spf|cat|ddr|wi-?fi|gen)\s+(?=\d)|(블루투스|와이파이)\s+(?=\d)/gi, '$1$2');
function withOption(question, last) {
  const base = joined(last).trim();
  // «512는?» — 저장 용량은 숫자만 말하기도 한다. 휴대폰 · 노트북 · 태블릿을 이야기하던 중일 때만.
  const own = joined(coreQuery(question)).replace(/^(64|128|256|512)(?:으로)?(?:\s*하면)?$/, (m, n) => (DEVICE_WORD.test(base) || kindsOf(base).some(k => /폰|노트북|태블릿|ssd|저장|메모리|usb/i.test(k)) ? n + 'GB' : m));
  if (!own || !base) return '';
  const kinds = w => [...(shaded(w, base) ? ['색'] : []), ...sizesIn(w).map(x => x[0]), ...require('./_ai-traits').specKinds(w, base)];
  // «램 24기가는?» · «색상 블랙은?» — 앞에 붙은 이름표는 옵션이 아니다. 램은 저장 용량과 따로 센다 («512GB» 를 지우지 않는다).
  const said = own.replace(/(\d(?:gb|tb|인치|l|ml|kg|mm|cm|인용))으?로(?=\s|$)/gi, '$1').split(' '), words = said.length > 1 ? said.filter(w => !OPTION_LABEL.test(w)) : said, ram = words.length < said.length && /^(?:램|메모리)/.test(said[0]) && /노트북|태블릿|폰/.test(kindsOf(base).join());
  if (!words.length || !words.every(w => kinds(w).length)) return '';
  // «아이폰 17 프로 256» 처럼 단위 없이 적은 저장 용량도 옛 옵션이다 — «아이폰 17 프로 256 512GB» 를 찾았다.
  const bare = !ram && words.some(w => /^\d+(?:gb|tb)$/i.test(w)) && (DEVICE_WORD.test(base) || kindsOf(base).some(k => /폰|노트북|태블릿/.test(k)));
  const changed = new Set(words.flatMap(kinds)), old = w => (ram ? /^(?:\d{1,2}gb|램)$/i.test(w) : (bare && /^(?:64|128|256|512|1024)$/.test(w)) || kinds(w).some(k => changed.has(k)));
  // «HDMI 케이블» 을 보다가 «HDMI 2.1은?» 하면 «HDMI 케이블 HDMI2.1» 이 아니라 «케이블 HDMI2.1» 이다.
  const twice = w => /^[a-z]{2,5}$/i.test(w) && words.some(x => x.length > w.length && /^\d/.test(x.slice(w.length)) && x.toLowerCase().startsWith(w.toLowerCase()));
  return base.split(/\s+/).filter(w => !old(w) && !twice(w)).concat(ram ? '램' : [], words.map(w => (shaded(w, base) ? w.replace(/(?<=[가-힣]{2})으?로$/, '') : w))).join(' ').slice(0, 60);
}
const OPTION_LABEL = /^(?:램|메모리|용량|저장(?:공간|용량)?|색상?|컬러|화면|사이즈|크기)$/;

/**
 * 브라운은 색이면서 면도기 회사다. 면도기나 전동칫솔을 이야기하던 중이면 회사다 — «브라운 걸로 하나 골라줘» 에 갈색 면도기를 찾았다 (실제 GPT 시험 2026-12-29).
 * @param {string} about  앞에서 이야기한 상품의 이름들
 */
const BRAUN_GOODS = /면도|전동\s*칫솔|체온계|제모기|블렌더|이발기|트리머|바리깡|braun|브라운\s*(?:시리즈|오랄비)/i;
const asBrand = (question, about) => (BRAUN_GOODS.test(String(about || '')) ? String(question || '').replace(/(?<![가-힣])브라운(?!\s*(?:색|컬러|계열)|관)/g, 'BRAUN') : String(question || ''));

/**
 * «네스프레소 캡슐 되는 커피머신» 의 네스프레소는 만든 회사가 아니라 캡슐의 규격이다 — 네스프레소가 만든 것만 찾아 «예산 안에는 없어요» 라고 했다 (실제 GPT 시험 2026-12-29).
 */
const CAPSULE_FOR = /(네스프레소|돌체\s*구스토|버츄오|일리|큐리그|카누(?:\s*바리스타)?|스타벅스|라바짜)\s*(?:오리지[널날]\s*)?(?:(?:커피\s*)?캡슐(?:커피)?(?:이|을|도|만)?\s*(?:호환(?:되는|용)?|되는|가능한|쓸\s*수\s*있는|쓰는|들어가는|넣는|맞는|사용\s*(?:가능한|하는|할\s*수\s*있는|되는))|(?:이?랑\s*)?호환(?:되는|용)?(?=\s*(?:캡슐\s*)?(?:커피\s*)?머신))\s*(?:(?:캡슐\s*)?(?:커피\s*)?머신|거|것|걸|제품)?/;
function capsuleFor(question) {
  const s = String(question || ''), m = CAPSULE_FOR.exec(s);
  if (!m) return s;
  return `${s.slice(0, m.index).replace(/(?:캡슐\s*)?커피\s*머신\s*(?:은|는|을|를|중에)?\s*$/, '')}${m[1]} 호환 캡슐 커피머신${s.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();
}

/** «24기가짜리» · «2리터짜리로» 의 짜리는 뜻이 없다. 붙은 채로 읽으면 «24gb짜리» 라는 상품을 찾는다. «3만원짜리» 는 예산을 읽는 쪽이 본다. */
const EACH_ONE = /(\d\s*(?:gb|tb|mah|kg|g|ml|l|mm|cm|w|기가|테라|리터|인치|인용|평|단|구|매|장|롤|단계|채널|와트|센치|센티|키로|킬로))\s*짜리/gi;
/** 질문을 읽기 좋게 고친다. 화면과 서버가 같은 말을 보도록 고치는 일은 여기서만 한다. */
/** «배송비 3000원 받아?» · «설치비 5만원이래» 의 금액은 상품의 예산이 아니다. 예산을 읽을 때만 뺀다 — 3,000원짜리를 찾다가 «예산 안에는 없어요» 라고 했다. */
const OTHER_MONEY = /((?:전기|가스|수도)\s*(?:세|요금|료|값)|(?:설치|배송|택배|수리|유지|관리|교환|반품)\s*(?:비용|비|료)|관세|부가세|쿠폰|포인트|적립금|캐시백)(이나|가|이|는|은|도|로|만)?\s*(?:한\s*)?\d[\d,.]*\s*(?:만\s*(?:\d+\s*천)?|천|백)?\s*원/g;
/**
 * 값을 전하거나 묻는 말의 금액 — «아까는 39,000원이라며» · «쿠팡에서 3만9천원에 봤어» · «4만원까지 떨어질까?» · «39,000원이면 싼 거야?».
 * 이것도 예산이 아니다. 예산으로 읽어 «예산 안에서는 상품을 찾지 못했어요» 라고 했다 (2026-12-29). «3만원대로 내려온 거» · «3만원이면 살 만한 거 있어?» 는 예산이다.
 */
const END = '(?=\\s*(?:[?？!.,~ㅋㅎ]|$))';
const TOLD_MONEY = new RegExp('\\d[\\d,.]*\\s*(?:(?:만\\s*(?:\\d+\\s*천?)?|천|백)\\s*원?|원)(?:'
  + '이?라(?:며|면서|더니|던데|는데|길래)|이?라고\\s*(?:했|하던|하더|나오|나왔|들었|떠|뜨|봤|알)|이?던데|이더라|이었|였|이래(?:요)?(?![가-힣])'
  + '|\\s*아니(?:야|었|에요|예요|냐|니|지|죠)|\\s*아님'
  + '|\\s*(?:짜리\\s*)?(?:할인(?!\\s*(?:상품|제품|하는|중인))|쿠폰|적립|캐시백|깎)[가-힣]*'
  + '|(?:짜리)?(?:에|으로|로|를|을|도)?\\s*(?:넘게\\s*)?(?:봤|보았|본\\s*(?:것|거|적)|팔던|팔더|팔았|팔린\\s*적|팔렸|팔고\\s*있(?:던|었|더)|판매\\s*중이(?:던|었|더)|샀|사셨|산\\s*(?:건|거|것|적|사람)|구매했|구입했|떴|떠\\s*있(?:던|었|더)|나왔|올라왔|(?:에)?\\s*주고\\s*(?:샀|산|구매|구입))'
  + '|\\s*(?:대|선|밑|아래|이하|안쪽)?\\s*(?:까지|으로|로)?(?:도|는)?\\s*(?:더\\s*)?(?:내려|떨어|내릴|하락|오를|올라)[가-힣]*(?:까|려나|는지|으면|지면|가면|오면|겠[가-힣]*)' + END
  + '|\\s*(?:되면|이\\s*되면)\\s*(?:살|사|알려|말해)[가-힣]*'
  + '|이?면\\s*(?:(?:지금|좀|꽤|정말|진짜|많이|그래도)\\s*)*(?:(?:싼|비싼|괜찮은|적당한|좋은|잘\\s*산|나쁘지\\s*않은)\\s*(?:거|건|것|편|가격|값)(?:야|예요|이에요|인가[가-힣]*|지|죠|임|네|맞[가-힣]*)?|(?:싸|비싸|괜찮|적당|살\\s*만|바가지|호구|나쁘지)[가-힣]*)' + END + ')', 'g');
/** «작년보다 3만원 비싸?» 의 3만원은 차이다. */
const MONEY_GAP = /(보다\s*(?:한\s*|약\s*)?)\d[\d,.]*\s*(?:만\s*(?:\d+\s*천)?|천)?\s*원?(?:이나|정도|쯤)?(?=\s*(?:더\s*)?(?:비싸|비싼|싸|싼|저렴|높|낮))/g;
const askedMoney = question => { const s = String(question || '').replace(new RegExp(`(\\d)(\\s*(?:천|백)?(?:만|천))(?=\\s*${COUNT_WORD})`, 'gi'), '$1·$2').replace(/(\d)(\s*(?:만|천)?\s*원)(?=권)/g, '$1·$2').replace(OTHER_MONEY, '$1$2').replace(MONEY_GAP, '$1').replace(new RegExp(`(\\d)\\s*원(?=${WON_NOUN})`, 'g'), '$1·원'); return plainBudget(/예산|있는\s*돈|가진\s*돈/.test(s) ? s : s.replace(TOLD_MONEY, ' ')); };
/**
 * 예산을 읽는 쪽(_shopintent)이 잘못 읽는 말을 «이상» · «이하» 로 고쳐 적는다. 예산을 셀 때만 쓰고 글과 검색어에는 쓰지 않는다 (말투 시험 2026-12-29).
 * «2~3만원대» 는 39,999원까지다 — 30,000원까지로 읽어 35,000원짜리를 뺐다. «15만원대» 는 159,999원까지다 — 249,999원까지로 읽었다. «최소 7만원» · «7만원보다 비싼 거» 는 7만원까지로 거꾸로 읽었다.
 */
const WON = '(?:\\d[\\d,]*(?:\\.\\d+)?\\s*만(?:\\s*\\d+\\s*천)?\\s*원?|\\d+\\s*천\\s*원|\\d[\\d,]{3,}\\s*원)';
const THINGS = '(?:거|걸|것|게|제품|상품|모델|애|물건|브랜드)(?:로|를|들|만|으로|들로)?(?=\\s|$|[.,?!])(?!\\s*(?:같|아니|맞))';
const bandEnd = man => { let step = 1; while (man % (step * 10) === 0) step *= 10; return (man + step) * 10000 - 1; };
const BAND_END = '(?=[\\s로에서만는은이의,.!?]|$)';
const plainBudget = text => String(text || '')
  .replace(new RegExp(`(\\d+)\\s*(?:만\\s*원?\\s*대?)?\\s*(?:~|-|–|에서|부터)\\s*(\\d+)\\s*만\\s*원?\\s*대${BAND_END}`, 'g'), (m, a, b) => (+a < +b ? `${a}만원 이상 ${bandEnd(+b)}원 이하` : m))
  .replace(new RegExp(`(?<![\\d,.~\\-–])(\\d+)\\s*만\\s*원?\\s*대${BAND_END}`, 'g'), (m, a) => (+a > 10 && +a % 10 ** (a.length - 1) ? `${a}만원 이상 ${bandEnd(+a)}원 이하` : m))
  .replace(new RegExp(`(?:최소(?:한)?|적어도|못해도|아무리\\s*싸도)\\s*(${WON})(?!\\s*(?:\\d|천|이상|이하|이내|미만|까지|안|대|짜리))(?:\\s*(?:은|는|에서|부터))?`, 'g'), '$1 이상 ')
  .replace(new RegExp(`((?:이상|넘고)[^\\d]{0,8}?)(?:아무리\\s*)?(?:최대(?:한)?|많아야|비싸(?:도|더라도|\\s*봐야|\\s*봤자))\\s*(${WON})(?!\\s*(?:\\d|천|이상|이하|이내|미만|까지|안|대|짜리))`, 'g'), '$1$2 이하 ')
  .replace(new RegExp(`(${WON})\\s*보다(?:는)?\\s*(?:더\\s*)?(?:비싼|높은)\\s+${THINGS}`, 'g'), '$1 이상 ')
  .replace(new RegExp(`(${WON})\\s*은\\s*(?:넘는|되는|하는)\\s+${THINGS}`, 'g'), '$1 이상 ');
/** 그 말을 끝까지 뗀다 («쿠팡에서 39,000원에 봤는데» → «쿠팡에서»). 검색어를 만들 때 쓴다. */
const TOLD_TALK = new RegExp(`${TOLD_MONEY.source}[가-힣]*`, 'g');
const tellsPrice = question => String(question || '').search(TOLD_MONEY) >= 0;
/**
 * 한글로 적은 값을 숫자로 적는다 — «칠만원» → «7만원», «이삼만원대» → «2~3만원대», «2,3만원» → «2~3만원».
 * 예산을 읽는 쪽은 숫자만 알아, 계획이 늦으면 «십만원대 가습기» 에 39,000원짜리를 권했다. «2,3만원» 은 23만원으로 읽었다 (말투 시험 2026-12-29).
 */
const KO_DIGIT = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 륙: 6, 칠: 7, 팔: 8, 구: 9 };
const KO_NUM = '(?:[이삼사오육칠팔구]?천)?(?:[이삼사오육칠팔구]?백)?(?:[이삼사오육칠팔구]?십)?[일이삼사오육칠팔구]?';
const WON_END = '(?=\\s|$|[.,?!~\\-–)]|대|이하|이상|이내|이면|이[라야고네]|미만|초과|까지|안|정도|쯤|선|짜리|으?로|에|은|는|도|만|보다|넘|초반|중반|후반|밑|아래|밖|가량|부터|언|내외|전후|을|를)';
const KO_LIMIT = '(?=\\s*(?:이하|이내|이상|미만|안쪽|안으로|언더|초과|넘[는게]|아래로|밑으로))';
const koValue = text => { let sum = 0, digit = 0; for (const c of text) { const unit = { 십: 10, 백: 100, 천: 1000 }[c]; if (unit) { sum += (digit || 1) * unit; digit = 0; } else digit = KO_DIGIT[c] || 0; } return sum + digit; };
const wonText = v => (v >= 10000 ? `${Math.floor(v / 10000)}만${v % 10000 ? (v % 1000 ? null : ` ${(v % 10000) / 1000}천`) : ''}원` : `${v}원`);
const KO_PAIR = new RegExp(`(?<![가-힣\\d])([일이삼사오육륙칠팔])([이삼사오육륙칠팔구])(십|백)?(만|천)\\s*원${WON_END}`, 'g');
// «만원 지하철» 은 붐비는 지하철이다.
const KO_MONEY = new RegExp(`(?<![가-힣\\d])(?!만\\s*원\\s*(?:지하철|버스|전철|열차|엘리베이터|관중|사례))(${KO_NUM})(?:(만)\\s*(${KO_NUM})\\s*원${WON_END}|(만)${KO_LIMIT}|()()\\s*원${WON_END})`, 'g');
const koMoney = text => String(text || '')
  // «오~칠만원» · «육, 칠만원»
  .replace(/(?<![가-힣\d])([일이삼사오육칠팔])(만\s*원?)?\s*(~|-|–|,|에서)\s*(?=([이삼사오육칠팔구])만)/g, (m, a, man, by, b) => (by === ',' ? KO_DIGIT[b] === KO_DIGIT[a] + 1 : KO_DIGIT[b] > KO_DIGIT[a]) ? `${KO_DIGIT[a]}${man ? '만원' : ''}~` : m)
  .replace(/(?<=\d(?:만\s*원?)?\s*~\s*)([이삼사오육칠팔구])(?=만)/g, (m, d) => KO_DIGIT[d])
  .replace(KO_PAIR, (m, a, b, ten, unit) => (KO_DIGIT[b] === KO_DIGIT[a] + 1 ? `${KO_DIGIT[a] * (ten === '십' ? 10 : ten === '백' ? 100 : 1)}~${KO_DIGIT[b] * (ten === '십' ? 10 : ten === '백' ? 100 : 1)}${unit}원` : m))
  .replace(KO_MONEY, (m, big, man, small, bare) => { const v = man || bare ? (koValue(big) || 1) * 10000 + koValue(small || '') : /[십백천]/.test(big) ? koValue(big) : 0; return v >= 1000 ? (v % 1000 ? `${v}원` : wonText(v)) : m; })
  .replace(/(\d+\s*만)\s*([이삼사오육칠팔구]?)천(?=\s*원)/g, (m, man, d) => `${man} ${KO_DIGIT[d] || 1}천`)
  .replace(/(?<![\d,.])(\d{1,3})\s*,\s*(\d{1,3})(?=\s*만)/g, (m, a, b) => (+b === +a + 1 || (a % 10 === 0 && +b === +a + 10) || (a % 100 === 0 && +b === +a + 100) ? `${a}~${b}` : m));
/**
 * «2만mAh» · «5천 루멘» · «800만 화소» 는 값이 아니다. 판매 글이 적는 대로 «20000mAh» 라고 적고, 세는 말은 숫자에 붙여 둔다.
 * «2만mAh 보조배터리» 를 22,000원까지로 읽어 예산 안의 것만 보여 줬다 (말투 시험 2026-12-30).
 */
const BIG_UNIT = '(mah|밀리\\s*암페어(?:시)?|암페어(?:시)?|rpm|알피엠|pa|파스칼|루멘|lm|안시|ansi|iu|mg|밀리\\s*그램|피스|pcs|와트|w|dpi|시간)(?![a-z])';
const UNIT_SAYS = [[/암페어|mah/i, 'mAh'], [/알피엠|rpm/i, 'RPM'], [/파스칼|^pa$/i, 'Pa'], [/그램|mg/i, 'mg']];
const unitSays = unit => (UNIT_SAYS.find(([re]) => re.test(unit)) || [0, unit])[1];
/** 세는 말 — «1만 개» · «10만 유튜버». «3만 장갑» · «2만 회전» 의 장과 회는 아니다. */
const COUNT_UNIT = '화소|픽셀|칼로리|kcal|(?:개|명|번|회|건|마리|곳|권|장|매)(?=\\s|$|[,.?!]|짜리|이상|이하|넘|정도|쯤|씩)', COUNT_WORD = `(?:${COUNT_UNIT}|유튜버|구독자|팔로워|걸음)`;
const BANK = '(?:보조\\s*배터리|파워\\s*뱅크)', BANK_MONEY = '(?!\\s*(?:원|이하|이내|미만|이상|초과|까지|대|정도|쯤|안|선|언더|아래|밑|으로|에|도|은|는|이|보다|넘|mah|밀리|암페어|\\d))';
const bankSize = (n, big, more) => `${Math.round(n * (big === '만' ? 10000 : 1000) + (more || 0) * 1000)}mAh`;
/**
 * 한글로 말한 단위 — «쌀 10키로» · «생수 500미리» · «선반 90센치» · «사인용 식탁» · «4인 식탁». 판매 글이 적는 대로 10kg · 500ml · 90cm · 4인용으로 읽는다.
 * 몰라서 «쌀 10키로 추천해줘» 에 4kg 짜리를 아무 말 없이 권했다 (말투 시험 2026-12-30). «10키로 뛰는 러닝화» 의 키로는 거리고, «LG 그램» 은 무게가 아니다.
 */
const KO_COUNT = /(?<![가-힣\d])((?:[이삼사오육칠팔구]?백)?(?:[이삼사오육칠팔구]?십)?[일이삼사오육칠팔구]?)(?=인용(?!\s*(?:펜|볼펜|마커|매직))|인치|리터|키로|킬로|미리|밀리|센[치티]|와트)/g;
const FAR = /마라톤|러닝|런닝|달리|뛰|뛸|걷|주행|거리|자전거|킥보드|오토바이|전기차/;
const LIQUID = /생수|물[병통컵]|음료|주스|쥬스|우유|두유|커피|콜라|사이다|탄산|맥주|소주|와인|술잔|텀블러|보틀|컵|[맥소]?주?잔|보온병|머그|샴푸|린스|로션|크림|세럼|토너|스킨|에센스|앰플|향수|퍼퓸|디퓨저|미스트|세제|유연제|오일|식용유|기름|간장|식초|소스|용기|비커|시럽|잉크|젖병|분무기|스프레이|워시|삼다수|백산수|아이시스|공병/;
const THICK = /배관|볼트|너트|나사|합판|유리|파이프|철판|두께|테이프|드릴|비트|호스|렌즈|시계|워치|반지|아크릴|목봉|철사|와이어|체인|매트/;
const FOR_PEOPLE = /식탁|소파|쇼파|텐트|밥솥|테이블|리클라이너|돗자리|침낭|장판|전기요|이불|식기|홈\s*세트|그릇|보트|카약|튜브|책상|유모차/;
const koUnits = text => {
  // «27" 모니터» — 따옴표가 하나뿐이면 인치다. «"아이폰 17"» 은 이름을 묶은 것이다.
  const s = String(text || '').replace(/(\d)\s*(?:["″”]|'')/g, (m, d, at, all) => (/모니터|tv|티비|텔레비전|노트북|태블릿|화면|자전거|캐리어/i.test(all) && (all.match(/["“”″]/g) || ['', '']).length < 2 ? d + '인치' : m));
  if (!/[가-힣]/.test(s) || !/키로|킬로|미리|밀리|센[치티]|그[램람]|메[타터]|씨씨|cc|인용|인치|리터|와트|바이트|\d\s*(?:인|평|단계|피스|루멘|채널|기가|테라)/i.test(s)) return s;
  const far = FAR.test(s), wet = LIQUID.test(s), thick = THICK.test(s), end = '(?=\\s|$|[,.?!()/+]|짜리|으?로|인|이|은|는|도|만|에|씩|급|정도|쯤|넘|들|까지|부터|안|미만|초과|내외|면|보다)';
  return s.replace(KO_COUNT, (m, n) => (n ? String(koValue(n)) : m)).replace(/(\d)\s*(테라|기가)\s*바이트/g, '$1$2')
    .replace(/(\d)\s*(?:킬로|키로)\s*그[램람]/g, '$1kg').replace(/(\d)\s*(?:킬로|키로)(?!\s*(?:미터|메[타터]|와트|바이트|칼로리|헤르츠|수(?![가-힣])|리))/g, far ? '$&' : '$1kg')
    .replace(/(\d)\s*[밀미]리\s*리터/g, '$1ml').replace(/(\d)\s*[밀미]리\s*미터/g, '$1mm').replace(/(\d)\s*[밀미]리\s*그[램람]/g, '$1mg')
    .replace(new RegExp(`(\\d)\\s*[밀미]리(?!\\s*(?:암페어|초(?![가-힣])|사|살|주문|구매|구입|준비|예약|챙|알))${end}`, 'g'), wet ? '$1ml' : thick ? '$1mm' : '$&').replace(/(\d)\s*(?:씨씨|cc(?![a-z]))/gi, wet ? '$1ml' : '$&')
    .replace(/(\d)\s*[센쎈][치티](?:\s*(?:미터|메[타터]))?/g, '$1cm').replace(/(\d)\s*메[타터](?![가-힣])/g, '$1미터')
    .replace(new RegExp(`(\\d)\\s*그[램람](?!\\s*(?:\\d|프로|pro|스타일|북))${end}`, 'gi'), /lg|엘지|노트북/i.test(s) ? '$&' : '$1g')
    .replace(/(?<![\d.])(\d{1,2})\s*인(?=\s|$|짜리|으?로|인|이|은|는|도|면|보다|급|정도)(?!\s*(?:가족|가구|팀|기준|조|실|분))/g, FOR_PEOPLE.test(s) ? '$1인용' : '$&')
    .replace(/(\d)\s+(?=(?:인용|인치|리터|테라|기가|와트|루멘|피스|평형?|단계|채널)(?:\s|$|짜리|으?로|인|이|은|는|도|만|면|보다|급|정도))/g, '$1');
};
/** «아이폰 17만 보여줘» · «갤럭시 S25만» · «SPF50만» 의 만은 값이 아니라 «그것만» 이다. 187,000원까지로 읽고 «아이폰» 을 찾았다 (말투 시험 2026-12-30). */
const ONLY_THIS = /((?:(?<![a-z])(?!(?:tv|pc|ssd|led|lg|usb|hdd|cpu|gpu)\d)[a-z]{1,9}\d{1,4}(?:\.\d)?|(?<![a-z])(?:rtx|gtx|rx|spf|upf|hdmi|usb|cat|ddr|wi-?fi|ps)\s?\d{1,4}(?:\.\d)?|(?:아이폰|(?:애플\s*)?워치)\s*1?\d|에어팟(?:\s*(?:프로|맥스))?\s*[1-5]|버즈\s*[1-5]|그램\s*1[4-8]|아이패드(?:\s*(?:프로|에어|미니))?\s*1?\d|스위치\s*[12]|(?:플스|플레이스테이션)\s*[45]|(?:플립|폴드)\s*\d|(?:블루투스|와이파이)\s*\d(?:\.\d)?))만(?=\s+(?!원|이하|이내|이상|미만|안|대|정도|까지|언더|선|밑|아래|넘|초반|중반|후반|\d)|\s*(?:$|[?!.,]))/gi;
const bigUnits = text => {
  // «65 W 충전기» 의 W 는 낱말로 두면 뒤에서 떨어진다.
  let s = koUnits(text).replace(ONLY_THIS, '$1').replace(/(\d)\s+(w|v|hz|pa|lm|mah|gb|tb|kg|ah|mg|iu|rpm|dpi)(?![a-z0-9])/gi, '$1$2').replace(/(\d)\s+(m|l|g|ml|mm|cm)(?![A-Za-z0-9])/g, '$1$2')
    .replace(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:만|천)?\\s*(~|-|–|에서)\\s*(\\d+(?:\\.\\d+)?)\\s*(만|천)\\s*${BIG_UNIT}`, 'gi'), (m, a, by, b, big, unit) => (+a < +b ? `${a * (big === '만' ? 10000 : 1000)}~${b * (big === '만' ? 10000 : 1000)}${unitSays(unit)}` : m))
    .replace(new RegExp(`(?<![\\d.,])(\\d+(?:\\.\\d+)?)\\s*(만|천)(?:\\s*(\\d)\\s*천)?\\s*${BIG_UNIT}`, 'gi'), (m, a, big, more, unit) => `${Math.round(a * (big === '만' ? 10000 : 1000) + (more || 0) * 1000)}${unitSays(unit)}`)
    .replace(new RegExp(`(?<![가-힣\\d])(${KO_NUM})(만)?(${KO_NUM})\\s*${BIG_UNIT}`, 'gi'), (m, big, man, small, unit) => { const v = man ? (koValue(big) || 1) * 10000 + koValue(small) : koValue(big); return v >= 1000 ? v + unitSays(unit) : m; })
    .replace(/(?<![가-힣\d])([이삼사오육칠팔구]?)(백|천)만\s*(?=화소|픽셀)/g, (m, d, u) => (KO_DIGIT[d] || 1) * (u === '백' ? 100 : 1000) + '만')
    .replace(/(\d+)\s*(십|백|천)\s*만(?=\s*(?:원|대|이하|이내|이상|미만|까지|정도|쯤|안쪽|언더|화소|픽셀))/g, (m, d, u) => d * { 십: 10, 백: 100, 천: 1000 }[u] + '만')
    .replace(new RegExp(`(\\d\\s*(?:만|천))\\s+(?=${COUNT_UNIT})`, 'gi'), '$1');
  // «2만 보조배터리» · «보조배터리 2만짜리» 의 2만은 20000mAh 다.
  if (/보조\s*배터리|파워\s*뱅크/.test(s)) s = s
    .replace(new RegExp(`(?<![\\d.,~])([1-9](?:\\.\\d)?)\\s*(만|천)(?:\\s*(\\d)\\s*천)?${BANK_MONEY}\\s*(?:짜리|용량|급)?\\s*(?=(?:[가-힣A-Za-z]{2,8}\\s+)?${BANK})`, 'g'), (m, d, big, more) => `${bankSize(d, big, more)} `)
    .replace(new RegExp(`(?<![가-힣\\d]\\s?)만\\s*(?:짜리\\s*)?(?=${BANK})`, 'g'), '10000mAh ')
    .replace(new RegExp(`(${BANK}\\s*(?:용량\\s*)?)([1-9](?:\\.\\d)?)\\s*(만|천)(?:\\s*(\\d)\\s*천)?(?=\\s*(?:짜리|용량|급|추천|$|[?!.,]))`, 'g'), (m, at, d, big, more) => at + bankSize(d, big, more))
    .replace(new RegExp(`(?<![\\d.,~])(\\d{4,5})${BANK_MONEY}(?=\\s*${BANK})|(?<=${BANK}\\s*)(\\d{4,5})${BANK_MONEY}(?![\\d.,])`, 'gi'), '$1$2mAh');
  return s;
};
/**
 * «24인치보다 훨씬 큰» · «24인치보단 커야 하는» · «24인치 말고 더 큰» → «24인치 초과», «2kg보다 가볍고» → «2kg 미만».
 * «작지 않은» 과 «작은 건 싫고» 는 이상이다 — 거꾸로 읽어 22인치를 권했다 (이어 묻는 시험 2026-12-30).
 */
const THAN_BIG = '큰|크[고지]|커야|컸으면|무거운|무겁[고지]|무거워야|긴|길[고지]|길어야|(?:넓|높|많)(?:은|고|지|어야|아야)|두꺼운|두껍[고지]|두꺼워야|센|세고|강한|강하고|빠른|빠르고', THAN_SMALL = '가벼운|가볍[고지]|가벼워야|가벼웠으면|(?:작|짧|좁|적|낮|얇)(?:은|고|지|아야|어야|았으면|었으면)';
const THAN_SIZE = new RegExp(`(\\d(?:[\\d.,]*\\d)?\\s?${UNIT_WORD})\\s*(?:보(?:다(?:는|도)?|단)\\s*(?:(?:훨씬|조금|좀|약간|살짝|한참|많이|더)\\s*)*|말고\\s*(?:(?:훨씬|조금|좀|약간|살짝)\\s*)?더\\s*)(?:(${THAN_BIG})|(?:${THAN_SMALL}))(\\s*않(?:은|고|아야|았으면))?((?<=야|으면)\\s*(?:하는|되는|할|될|하고|되고|해요?|돼요?|함|됨|좋겠[가-힣]*)|\\s*(?:거|것|건|걸)(?:은|는)?\\s*(?:싫[가-힣]*|말고|빼고|안\\s*돼[가-힣]*|별로[가-힣]*))?(?=\\s|$|[?？!.,~])`, 'g');
const thanTold = text => String(text || '').replace(THAN_SIZE, (m, size, big, not, tail) => { const flip = !!not || /싫|말고|빼고|안\s*돼|별로/.test(tail || ''); return `${size} ${flip ? (big ? '이하' : '이상') : big ? '초과' : '미만'}`; });
const tidyAsk = question => capsuleFor(budgetSense(thanTold(koMoney(bigUnits(question)).replace(EACH_ONE, '$1'))));

/** 묻지 않은 등급이 상품명에 붙었나 — «갤럭시 S25» 에 S25 울트라, «아이폰16 프로» 에 프로 맥스는 값이 다른 상품이다. */
const GRADES = ['울트라|ultra', '플러스|plus', '맥스|max', '프로|pro', '미니|mini', '엣지|edge', '라이트|lite', '에어|air', 'fe', '클래식|classic', '실드|shield',
  '(?<=\\d\\s?)(?:플레이|play)', '(?<=\\d\\s?)(?:ti|super)', '(?<=\\d\\s?)(?:액티브|active)(?!\\s*(?:노이즈|noise|anc))'];
/** «S25+» · «S10 FE+» 의 더하기는 플러스다. */
const spellPlus = s => String(s || '').normalize('NFKC').replace(/([a-z]\d{1,3}|(?<![\d+])\d{2,3})\+(?!\d)/gi, '$1 플러스 ').replace(/(fe|프로|pro)\+(?![가-힣a-z0-9])/gi, '$1 플러스 ');
const extraGrade = (asked, title) => !!addedGrade(asked, title);
/** 묻지 않았는데 상품명에 붙은 등급 («S9 MaxV Ultra» 의 Ultra). 없으면 ''. */
function addedGrade(asked, title) {
  // «인텔 울트라7» · «A17 Pro» 는 등급이 아니라 부품이다.
  const plain = s => spellPlus(s).replace(/(?:인텔|코어|intel|core)\s*(?:울트라|ultra)|(?<![a-z0-9])a\d{2}\s*(?:pro|프로)|(?:레이저|led|무드|플래시|링|헤드)\s*(?:라이트|light)/gi, ' ')
    // «아이폰 17 울트라 하이브리드 케이스» 의 울트라는 케이스 이름이다. 갤럭시는 울트라가 따로 있어 가리지 못한다.
    .replace(/갤럭시|galaxy/i.test(String(asked || '')) ? /(?!)/ : /(?:울트라|ultra)\s*(?:하이브리드|hybrid|슬림|slim|씬|thin|클리어|clear)/gi, ' ');
  const has = (re, s) => (new RegExp('(?:^|[\\s\\d(])(' + re + ')(?=[\\s)+(,]|$)', 'i').exec(plain(s)) || [])[1] || '';
  // «아이폰 17e» 는 17 이 아니다.
  const small = s => /(?:아이폰|iphone)\s*\d+\s?e(?![a-z0-9])/i.test(String(s || '').normalize('NFKC'));
  if (small(title) && !small(asked) && /아이폰|iphone/i.test(String(asked || ''))) return 'e';
  // 묻는 말은 붙여 쓴다 («에어팟프로3», «맥북에어», «iPhone17ProMax») — 낱말 경계를 따지지 않는다.
  return GRADES.map(g => (new RegExp(g, 'i').test(plain(asked)) ? '' : has(g, title))).find(Boolean) || '';
}

/** 물어본 등급이 상품명에 없나 — «보스 QC 울트라» 에 QC 헤드폰. 색 이름(«라이트 그레이»)은 등급이 아니다. */
function lacksGrade(asked, title) {
  const a = spellPlus(asked).replace(/라이트\s*(?:그레이|블루|핑크|퍼플|그린|브라운|베이지)/g, ' '), t = spellPlus(title);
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
  const maker = w => AIID.namesBrand(w) || MAKER_NAMES.has(flat(w));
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
  // «SPF50+ PA++++» 의 더하기는 플러스 모델이라는 말이 아니다.
  [/((?:spf|upf)\s*\d{2})\s*\+/gi, '$1 '], [/(?<![a-z])pa\s*\+{1,4}/gi, ' '],
  // «Redmi Note 14» · «Xiaomi Pad 7» · «Smart Band 9» 처럼 영문으로 적힌 이름도 한글 이름으로 읽는다.
  [/(?<![a-z])note(?=\s*\d)/gi, '노트'], [/(?<![a-z])pad(?=\s*\d)/gi, '패드'], [/xiaomi(?=\s)/gi, '샤오미'], [/(?<![a-z])smart\s*band(?=\s*\d)/gi, '스마트밴드'], [/(?<![a-z])mi\s*band(?=\s*\d)/gi, '미밴드'],
  // 샤오미는 같은 것을 «미밴드 9» 라고도 «스마트 밴드 9» 라고도 적고, 브라운은 «시리즈 7» 을 «7시리즈» 라고도 적는다.
  [/(샤오미[^,]{0,6}?)스마트\s*밴드/g, '$1미밴드'],
  [/(브라운|braun)([^,]{0,14}?)(?<![\d.])(\d)\s*시리즈/gi, '$1$2시리즈 $3 '],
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
  // «갤럭시워치9/8/8클래식» · «갤럭시워치 8 9 40mm» 는 9 에도 8 에도 맞는다.
  const beside = (pair || [flat(before)]).flatMap(n => [...title.matchAll(new RegExp([...n].join('\\s*') + '\\s*\\(?(\\d+(?:(?:\\s*세대)?(?:\\s*\\([^)]*\\))?(?:\\s*[/,·]\\s*|\\s+)\\d{1,2}(?![\\d.]|\\s*(?:gb|tb|mm|cm|인치|x|' + COUNTED + ')))*)', 'gi'))].flatMap(m => m[1].replace(/\([^)]*\)/g, ' ').match(/\d+/g))).filter(n => !/^20[12]\d$/.test(n));
  if (beside.length && !beside.includes(key)) return false;
  // «에어팟 프로 3» 의 프로는 등급이다 — «갤럭시 버즈3 프로» 에도 3 과 프로가 있어 에어팟 프로 3 으로 보았다. 앞에 말한 제품 이름도 적혀 있어야 한다.
  if (pair && /^(?:에어|프로|맥스|미니)$/.test(pair[0])) {
    const own = SERIES.filter(([ko]) => !/^(?:에어|프로|맥스|미니|북|시리즈)$/.test(ko)).filter(names => names.some(n => flat(asked).includes(n)));
    if (own.length && !own.some(names => names.some(n => t.includes(n)))) return false;
  }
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
  ['후지필름', 'fujifilm'], ['니콘', 'nikon'], ['고프로', 'gopro'], ['인스타360', 'insta360'], ['DJI'], ['위니아', 'winia'], ['린나이', 'rinnai'], ['신지모루', 'sinjimoru'], ['유그린', 'ugreen'], ['베이스어스', 'baseus'],
  // 색 이름이 들어 있어 식별 규칙이 색으로 읽는 회사.
  ['블랙야크', 'blackyak'], ['블랙앤데커', 'black+decker', 'black&decker'], ['블랙모어스', 'blackmores'], ['블랙다이아몬드', 'black diamond'], ['블루에어', 'blueair'], ['블루보틀', 'blue bottle'], ['레드불', 'red bull'], ['핑크퐁', 'pinkfong'],
  ['바비브라운', 'bobbi brown'], ['프레드페리', 'fred perry'], ['올드네이비', 'old navy'], ['려', 'ryo']];
/** 더 긴 회사 목록. 상품 이름만 보고는 회사인지 알 수 없을 때(그 회사 것이 하나도 안 나왔거나 영문으로만 적혔을 때) 쓴다. */
const MORE_MAKERS = require('./_ai-makers').map(row => ({ names: row.filter(a => typeof a === 'string'), only: row.find(a => a instanceof RegExp) || null }));
const MAKER_NAMES = new Set(MAKERS.flat().concat(require('./_ai-v32-brands').BRANDS.flatMap(b => b[1]), MORE_MAKERS.filter(m => !m.only).flatMap(m => m.names)).map(flat));
/** «몽블랑 지갑» 을 찾았는데 몽블랑이라고 적힌 상품이 없다 — 모르는 말로 넘기지 않고 회사로 읽는다. */
const unseenMakers = (asked, words) => MORE_MAKERS.filter(m => m.names.some(a => words.includes(flat(a))) && (!m.only || m.only.test(asked))).map(m => [m.names[0], m.names, {}]);
/** 기계 이름 — «스타벅스 네스프레소 캡슐» 은 네스프레소가 아니라 스타벅스 것을 찾는 말이다. */
const MACHINE = /^(?:네스프레소|네스카페|돌체구스토|닌텐도|엑스박스)$/;
/** 회사 이름 바로 뒤에 숫자가 오면(«Samsung 990 PRO» · «New Balance 990v6») 한글 이름으로 읽는다 — 회사와 숫자를 묶은 모델 이름으로 오해하지 않게. */
const LATIN_NAMES = new Map(MAKERS.concat(require('./_ai-v32-brands').BRANDS.map(b => b[1])).flatMap(names => { const ko = names.find(n => /^[가-힣]/.test(n)); return ko ? names.filter(n => /^[a-z]/i.test(n)).map(en => [en.toLowerCase(), ko]) : []; }));
const LATIN_MAKER = new RegExp('(?<![a-z0-9])(' + [...LATIN_NAMES.keys()].map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\s+(?=\\d)', 'gi');
/** 식별 규칙은 후보 이름의 첫 낱말을 보고 회사를 짐작한다 — 쓰는 곳·쓰는 사람은 회사가 아니다 («캠핑 의자»). */
const NOT_MAKER = /^(?:캠핑|여행|등산|낚시|골프|운동|사무|주방|욕실|거실|침실|차량|자동차|가정|업소|아기|유아|아동|신생아|어린이|키즈|남자|남성|여자|여성|학생|강아지|고양이|반려|겨울|여름|봄|가을|실내|실외|야외|국산|수입|신형|최신|대형|소형|중형|미니|대용량|휴대|접이|무선|유선|전기|자동|수동|스마트|원목|가죽|순면|블루투스|와이파이|(?:hdmi|usb|ssd|hdd|led|lcd|oled|qled|ips|uhd|fhd|qhd|\d+k|type|c타입|pd|gan|rgb|dp|lan|wi-?fi|nvme|sata|ddr\d?|ram|anc|tws|aux|bldc|gps|dc|ac|lte|5g|m\.?2)$)/i;

/** 맨 앞에 적어도 회사 이름이 아닌 흔한 말. 이 낱말 그대로일 때만 본다 — «유리» 는 흔한 말이고 «유리아쥬» 는 회사다. */
const COMMON_FIRST = /^(?:(?:무기|유기|혼합)자차|친환경|브랜드|대기업|중소기업|무지|민무늬|빈티지|레트로|앤틱|북유럽|모던|미니멀|럭셔리|명품|핸드메이드|감성|귀요미|혜자|대박|효도|국민|심플|베이직|클래식|데일리|독일|일본|미국|이태리|이탈리아|영국|프랑스|스위스|덴마크|스웨덴|네덜란드|핀란드|스페인|대만|중국|베트남|태국|호주|뉴질랜드|캐나다|한국|혼자|둘이|매일|자주|오래|빨리|쉽게|조용히|저절로|왼손|오른손|양손|한손|공부|통화|조절|분리|연결|부착|설치|조립|보관|정리|수납|활용|사용|가게|답례품|쓸모|이름|유행|촉촉|폭신|보들|뽀송|말랑|쫀득|바삭|쫄깃|저소음|무소음|초음파|스팀|스위치|무한|잉크|어깨|허리|무릎|손목|손톱|발톱|종아리|두피|얼굴|속눈썹|토끼|햄스터|앵무|식탁|책상|침대|베란다|현관|창문|벽걸이|창문형|이동식|스탠드|탁상|옷장|수건|빨래|세탁|행주|청소|고무|비닐|종이|일회용|유리|스텐|스테인|무쇠|주물|뚝배기|도자기|플라스틱|실리콘|계란|달걀|고구마|감자|사과|딸기|바나나|견과|아몬드|김치|반찬|양념|도시락|아이스|보냉|보온|방수|방한|방풍|방음|방충|방향|발열|온열|수면|레깅스|기모|반팔|긴팔|린넨|경량|초경량|양털|패딩|우산|선물|생일|집들이|졸업|입학|돌잔치|화분|다육|식물|잔디|전정|전동|충전|사다리|좌식|입식|접이식|화장|전신|수분|재생|미백|주름|각질|코털|유모차|카시트|자전거|킥보드|줄넘기|요가|필라테스|헬스|수영|배드민턴|탁구|축구|농구|야구|테니스|와이퍼|세차|블랙박스|네비|모니터|노트북|태블릿|휴대폰|핸드폰|게이밍|기계식|멤브레인|인체공학|버티컬|독서|연필|스케치|복사|라벨|포토|레이저|외장|써큘레이터|서큘레이터|원룸|가열식|기화식|모카|커피|핸드|에그|냉동|냉장|훈제|라면|현미|잡곡|그래놀라|단백질|프로틴|콜라겐|유산균|오메가|루테인|비타민|홍삼|도라지|콜드브루|디카페인|원두|유기농|무농약|무항생제|저칼로리|저당|무설탕|제로|매운|순한|천연|수제|국내산|수입산|규조토|극세사|메모리폼|라텍스|구스|거위털|오리털|벨벳|니트|데님|코듀로이|체크|스트라이프|커플|가족|부부|신혼|자취|기숙사|어르신|노인|임산부|산모|직장인|초등|중등|고등|대학생|성인|여성용|남성용|업무|재택|홈트|욕조|변기|싱크대|주방용|냄비|후라이팬|프라이팬|텀블러|머그|와인|맥주|소주|생수|탄산|두유|우유|요거트|치즈|버터|식빵|만두|닭|소고기|돼지|한우|연어|참치|새우|오징어|김|미역|다시마|멸치|쌀|보리|귀리|콩|두부|순두부|벤토나이트|고양이|강아지|어린이|소음|냄새|전자파|먼지|미세먼지|습기|습도|곰팡이|벌레|모기|땀|기름|설탕|소금|간장|된장|고추장|참기름|꿀|잼|빵|떡|과자|간식|국물|아침|점심|저녁|야식|다이어트|산책|러닝|조깅|출근|출퇴근|등교|학교|회사|사무실|병원|군대|신혼집|새집|이사|결혼|환갑|칠순|백일|명절|추석|설날|새해|신년|연말|크리스마스|발렌타인|할로윈|엄마|아빠|부모님|할머니|할아버지|친구|동생|애기|조카|선생님|손님|의료|치과|미용|네일|왁싱|제모|다리|팔|목|발|손|눈|귀|코|입|배|등|머리|탈모|비듬|여드름|아토피|모공|기미|잡티|선크림|향|꽃|나무|돌|철|금|은|동)(?:용|형|식|제|산|전용|겸용|용품|이|들)?$|^[가-힣]+(?:는|않은|않|되)$|^안[가-힣]{2,}지$/;
/** 소재 · 모양 · 기능 · 때 · 사람처럼 상품 이름 맨 앞에 흔히 오는 말. 회사 이름이 아니다 («대리석 식탁» · «투명 케이스» · «숙면 베개»). */
const COMMON_WORDS = new Set('커브드 라이트닝 마이크로 썬더볼트 옵티컬 가드닝 가루 가스 가열 가죽 간절기 감기 감사 강력 강력흡입 개업 거북목 건성 건식 건조 걸음마 걸이 걸이형 검은색 겉바속촉 게르마늄 게임 격자 결로 경차 계곡 고감도 고농축 고단백 고등학생 고래 고모 고무나무 고성능 고속 고수 고음질 고정식 고출력 고품질 고혈압 고화질 골드 곰돌이 곱슬 공룡 공식인증점 공주 관절염 구급 구부 국내매장판 국내여행 국내정발 군인 군청색 그림 글루텐프리 글씨 급속 기내 기저귀 긴바지 길고양이 김장 까치발 꽃무늬 나시 나일론 낙엽 난방 남색 남아 남편 내열유리 냉각 냉방 냉온 노견 노란색 노묘 노부모 놀이방 놀이터 농사 농축 누수 누전 눈가 다단 다진 다크서클 단면 단열 단체 단추 답례 당뇨 당일 당일제조 당일출고 대나무 대리석 더블 도넛모양 도보 도예 돌잡이 동결건조 동료 동물 동물복지 두통 뒤트임 듀얼 드라마 땡땡이 뜨개 라미네이트 라운드 라이브 라탄 레더 레이스 로드 로봇 로우 로우탑 로즈골드 롱슬리브 루즈핏 리모컨 리본 마그네틱 만들기 만화 매달 맥반석 맥세이프 맥시 메쉬 메쉬스틸 메시 메인 메탈 모달 모유 목걸이 목공 목주름 몸살 무가당 무광 무독성 무색 무설치 무알콜 무염 무음 무지외반증 무채색 무첨가 무취 무향 무형광 물방울 물주전자 물푸레나무 뮤지컬 미디 민감성 민소매 민트 밍크 바다 반바지 반원 반투명 반품 방수팩 방진 배기 배변 백일잔치 밴딩 밸런타인 뱃살 버건디 버스 버클 벌초 베이지색 벨크로 병문안 병행수입 보라색 보습 보조 복합성 본사 본사정품 봉지라면 부종 부츠컷 분말 분무 분유 불면증 불투명 붓기 뷔스티에 브이넥 브이로그 비건 비상 비염 비치 비행기 빅사이즈 빨간색 빼빼로데이 사각 사계절 사과 산모 산악 산후 살균 삼나무 삼단 삼촌 상급 상사 새집증후군 새치 색칠 샌드백 생리통 생활방수 샴페인 서브 서예 세라믹 세컨 센서 소가죽 소독 소풍 소화 손목터널 수면베개 수부지 수유 수채화 수학여행 수험생 숙면 숙취 스냅 스승의날 스웨이드 스쿠터 스키니 스키장 스테인리스 스텐레스 스트리밍 스틱 스틸 스프레이 슬라이딩 슬림 슬림핏 슬립온 습식 승용 승진 시밀러 시아버지 시어머니 신생 신입사원 신학기 신혼부부 신혼여행 실버 실크 십자 싱글 쌍둥이 아기띠 아내 아이보리 아저씨 아줌마 아카시아 아크릴 알루미늄 알약 앙고라 앞트임 애니 액상 야광 약산성 약탕기 양면 양방향 어르신들 어린이집 어버이날 여분 여아 연두색 영화 옅은색 예비 예초 오버핏 오크 오토바이 오픈 온도조절 옹알이 옻칠 와이드 와이드핏 와이프 와인색 완전방수 왕자 요가원 우드 워케이션 워터파크 원액 원예 원터치 원형 월간 월넛 위로 유광 유아기 유치원생 유튜브 유화 육각 은퇴 음성인식 응급 이단 이모 이벤트 이유식 이중턱 이직 이층 인공지능 인조가죽 일급 일본직구 일일 일자 일자목 일자핏 임신 입문 자개 자동차 자매 자석 자수 자작나무 자체제작 자취생 장마대비 장마철 장모님 재난 재봉 재택근무 저염 저자극 저전력 저탄수 전국무료설치 전기차 전문가 전시 절전 점보 정기 정사각 정전 제사 제습 제초 젤리 조각 조거 조문 족저근막염 주간 주근깨 주황색 줄무늬 중급 중학생 지성 지진 지퍼 지하철 직구 직모 직사각 진동흡수 진정 진한색 집게 집밥 집업 찍찍이 차례 차박 참숯 창업 천식 천연가죽 청소년 초강력 초고속 초대형 초등학생 초록색 초보 초소형 최상급 축제 축하 출근룩 출산 출장 층간소음 칠부 카고 카라 카본 카키 캐릭터 캐시미어 캘리 캡슐형 컵라면 코너 콘서트 쿨링 크롬 크롭 크림색 클립 키튼 타원형 타투 탈취 태교 태풍 택시 터치 터틀넥 턱선 텃밭 텐셀 토끼 톤업 통가죽 퇴사 투명 투톤 트럭 트리플 특급 특대 티백 티크 티타늄 틱톡 파란색 파스텔 팔뚝 팔자주름 패브릭 퍼즐 퍼프 퍼피 편백 편백나무 평발 평생 폭설 폭우 폴딩 폴라 폴리 프릴 피로 피지 하객 하늘색 하얀색 하이 하이글로시 하이브리드 하이웨스트 하이탑 하지정맥 하트 한겨울 한여름 할랄 할매 합격 합피 항균 해변 해외여행 해외직구 핸디 핸디형 행사 허리디스크 허벅지 헨리넥 헬스장 형광 형제 호두나무 홈베이킹 홈오피스 홈카페 홈파티 화물 화재 환기 황동 황토 회식 회전 후드 흡착 흰머리 히팅 suv'.split(' '));
/** 꾸미는 말의 꼴 — «따뜻한 이불» 을 찾은 것에 «따뜻한 극세사 이불» 이 하나 섞이면 따뜻한을 회사로 읽어, 나머지를 모두 «다른 회사 제품» 이라고 뺐다 (말투 시험 2026-12-30). */
const DESCRIBING = /^(?:[가-힣]{2,}한|안?[편순진강약착독연묽흔]한|[가-힣]+적인|[가-힣]*(?:가벼|무거|어두|귀여|두꺼|뜨거|차가|러|로|쉬|매|추|더|까|즐거|누)운|[가-힣]*(?:넓|좁|얇|밝|작|높|낮|짧|깊|얕|맑|붉|굵|옅|젊)은|(?:적|많|구|볶|삶|씻|깎|묵)은|(?:예|이|기|나)쁜|[값안]싼|안?[큰긴짠쓴단신]|(?:커다|기다|동그|자그마?|조그마?|노|파|빨가|하|까마?|네모|둥|빠르?|색다)[란난만간얀른근]|빨간|까만|멋진|[가-힣]*(?:만든|말린|절인|다진|얼린|데친|튀긴|구운)|[가-힣]+(?:스런|된|던|달린|붙은)|(?:예쁘|이쁘|가볍|작|크|싸|넓|얇|믿|[가-힣]{2,}하)고|[가-힣]{2,}(?:하기|한테|으로)|[가-힣]+에서|(?:몸|눈|귀|목|손|발|허리|피부|건강|머리|어깨|무릎|관절|배|다리|벽|물|땀|키|집|차|방)[에이가]|[가-힣]+[을를])$/;
/**
 * 짐작한 회사 이름이 정말 회사 같은가. 식별 규칙은 판매 글 하나만 그 낱말로 시작해도 회사로 본다 — «고양이 두부모래» 의 고양이와 «저소음 키보드» 의 저소음까지 회사가 되어,
 * 그 말이 안 적힌 상품을 «다른 제품» 이라며 뺐다 (실제 GPT 시험 2026-12-29). 회사 이름은 글 맨 앞에 온다 — 다른 말 뒤에 적히거나 다음 낱말과 붙여 적은 글이 있으면 흔한 말이다.
 */
const FRONT_NOISE = /^(?:정품|공식|국내|신상|특가|최신|신제품|한정|단독|\d.*|[^가-힣a-z0-9]+)$/i;
function standsFirst(word, titles, asked) {
  // 식별 규칙은 «고양이» 의 «이» 를 조사로 보고 «고양» 만 남긴다 — 손님이 적은 낱말로 본다.
  const w = flat(word), said = String(asked || '').split(' '), at = said.findIndex(x => flat(x).startsWith(w)), pair = at < 0 ? '' : flat((said[at] || '') + (said[at + 1] || ''));
  const whole = at < 0 ? word : said[at], maker = isMaker(word) || isMaker(whole);
  // «요가 매트» 의 요가는 레노버 요가가 아니다.
  if (NOT_MAKER.test(word) || /^(?:원터치|빼빼로데이)$/.test(whole) || (COMMON_FIRST.test(whole) && !(maker && whole !== '버티컬' && /노트북|태블릿|마우스|키보드|헤드셋/.test(asked)))) return false;
  if (maker) return true;
  // «미끄러지지 않는 슬리퍼»
  if (DESCRIBING.test(whole) || (/지$/.test(whole) && /^(?:않|못|안|말)/.test(said[at + 1] || '')) || [whole, whole.replace(/(?<=..)(?:전용|겸용|용품|용|형|식)$/, '')].some(x => COMMON_WORDS.has(x))) return false;
  return !(titles || []).some(t => {
    const words = String(t || '').normalize('NFKC').replace(/[[(<【][^\])>】]*[\])>】]/g, ' ').split(/[\s,/·|]+/).filter(x => x && !FRONT_NOISE.test(x)), i = words.findIndex(x => flat(x).startsWith(w));
    return i > 0 || (i === 0 && flat(words[0]) !== w && !!pair && flat(words[0]).startsWith(pair));
  });
}
/** 회사 이름 없이도 상품 하나를 가리키는 이름 («갤럭시 링» 은 갤럭시와 링이 아니다). */
const PRODUCTS = [['갤럭시링', 'galaxyring'], ['갤럭시핏', 'galaxyfit'], ['애플펜슬', 'applepencil'], ['에어태그', 'airtag'], ['스마트태그', 'smarttag'], ['매직키보드', 'magickeyboard'], ['매직마우스', 'magicmouse'], ['홈팟', 'homepod'], ['스팀덱', 'steamdeck']];
/** 제품 이름의 한글·영문 짝 — 상품 이름에는 한쪽만 적히기도 한다 («비스포크» ↔ «BESPOKE»). */
const LINE_NAMES = [['큐레보', 'q레보', 'qrevo'], ['에어랩', 'airwrap'], ['슈퍼소닉', 'supersonic'], ['스타일러', 'styler'], ['스탠바이미', 'stanbyme'], ['덩크', 'dunk'], ['에어포스', 'airforce'], ['조던', 'jordan'], ['에어맥스', 'airmax'],
  ['페가수스', 'pegasus'], ['삼바', 'samba'], ['가젤', 'gazelle'], ['슈퍼스타', 'superstar'], ['스탠스미스', 'stansmith'], ['스피드캣', 'speedcat'], ['퀜처', 'quencher'], ['히어로', 'hero'], ['오즈모', '오스모', 'osmo'], ['인스탁스', 'instax'],
  ['qc', 'quietcomfort', '콰이어트컴포트'], ['오멘', 'omen'], ['빅터스', 'victus'], ['요가', 'yoga'], ['리전', 'legion'], ['로그', 'rog'], ['터프', 'tuf'], ['니트로', 'nitro'], ['스위프트', 'swift'], ['프레데터', 'predator'], ['아스파이어', 'aspire'], ['스트릭스', 'strix'], ['제피러스', 'zephyrus'], ['인스피론', 'inspiron'], ['래티튜드', 'latitude'], ['엘리트북', 'elitebook'], ['프로북', 'probook'], ['에일리언웨어', 'alienware'], ['카타나', 'katana'], ['사이보그', 'cyborg'], ['매직핸즈', 'magichands'], ['트롬', 'tromm'], ['디오스', 'dios'], ['휘센', 'whisen'], ['코드제로', 'cordzero'], ['시그니처', 'signature'], ['서피스', 'surface'], ['버티컬', 'vertical'],
  ['갤럭시', 'galaxy'], ['아이폰', 'iphone'], ['아이패드', 'ipad'], ['맥북', 'macbook'], ['에어팟', 'airpods'], ['맥미니', 'macmini'], ['아이맥', 'imac'],
  ['포르쉐', 'porsche'], ['페라리', 'ferrari'], ['람보르기니', 'lamborghini'], ['울트라부스트', 'ultraboost'], ['보메로', 'vomero'], ['코르테즈', 'cortez'], ['클리프톤', 'clifton'], ['본디', 'bondi']].concat(PRODUCTS, require('./_ai-v32-brands').LINES);
const knownLine = w => LINE_NAMES.some(names => names.includes(flat(w)));
/** 노트북을 찾을 때만 제품 이름인 말 — «ROG 노트북» 에 다른 회사 것이 똑같이 맞는 것으로 남았다. «요가 매트» · «로그 데이터» 는 그대로다. */
const LAPTOP_LINE = /^(?:요가|yoga|리전|legion|로그|rog|터프|tuf|니트로|nitro|스위프트|swift|빅터스|victus|오멘|omen|프레데터|predator|아스파이어|aspire|스트릭스|strix|제피러스|zephyrus|인스피론|inspiron|래티튜드|latitude|엘리트북|elitebook|프로북|probook|에일리언웨어|alienware|카타나|katana|사이보그|cyborg)$/i;
/** 그것만으로도 어느 제품인지 아는 이름 («비스포크 냉장고» · «맥북»). «요가 매트» · «원터치 텐트» · «버티컬 마우스» 처럼 흔히 쓰는 말은 뺀다. */
const SOLO_LINE = /^(?:비스포크|bespoke|그램|gram|맥북|macbook|에어팟|airpods|아이폰|iphone|아이패드|ipad|맥미니|macmini|아이맥|imac|에어랩|airwrap|슈퍼소닉|supersonic|스탠바이미|stanbyme|코드제로|cordzero|트롬|tromm|디오스|dios|휘센|whisen|퓨리케어|puricare|오디세이|odyssey|울트라기어|ultragear|뷰피니티|viewfinity|갤럭시|galaxy|갤럭시북|galaxybook|비보북|vivobook|젠북|zenbook|씽크패드|thinkpad|아이디어패드|ideapad|인스피론|inspiron|파빌리온|pavilion|서피스|surface|엑스페리아|xperia|오즈모|오스모|osmo|인스탁스|instax|큐레보|q레보|qrevo|퀜처|quencher|에어포스|airforce|에어맥스|airmax|울트라부스트|ultraboost|보메로|vomero|클리프톤|clifton|사운드링크|soundlink)$/;
/** 회사나 제품의 이름인가 («다이슨» · «에어랩» · «울트라»). */
const isMaker = w => knownLine(w) || MAKER_NAMES.has(flat(w)) || require('./_aiidentity').namesBrand(w);
const isName = w => GRADE_WORD.test(w) || (isMaker(w) && w !== '버티컬');
function lineIn(line, title) {
  // «윤조에센스» 는 «윤조 6세대 에센스» 다.
  const w = flat(line), t = String(title || '').normalize('NFKC').toLowerCase().replace(/(?<=[가-힣]\s*)(?:\d+\s*세대|(?<=\s)뉴(?=\s)|리뉴얼)(?=\s*[가-힣])/g, ' ');
  // «갤럭시 링» 은 붙은 이름으로만 본다 («갤럭시워치 베젤링»).
  return (LINE_NAMES.find(names => names.includes(w)) || [w]).some(n => (/^[a-z]{1,3}$/.test(n) ? new RegExp('(?<![a-z0-9])' + n + '(?![a-z])').test(t) : flat(t).includes(n)));
}

/** «다이슨 에어랩» 의 에어랩처럼 회사 이름 바로 뒤에 온 제품 이름. 물건 종류나 꾸미는 말이면 ''. */
const NOT_LINE = /^(?:제로\S*|시계|화장품|옷|셔츠|티셔츠|바지|모자|양말|벨트|폰|제품|상품|신상|정품|세트|선물\S*|과자|음료|우유|치약|비누|로션|크림|선크림|샴푸|냄비|팬|후라이팬|그릇|물병|보온병|침대|소파|조명|스탠드|오븐|토스터|정수기|믹서기|다리미|고데기|칫솔|체중계|안마기|매트|이불|베개|러닝화|런닝화|구두|슬리퍼|샌들|레깅스|후드티?|바람막이|골프채|라켓|유모차|카시트|기저귀|분유|물티슈|장난감|인형|블록|잉크|토너|외장하드|메모리카드|유산균|비타민|홍삼|영양제|사료|간식|모래|드럼|통돌이|벽걸이|압력|열풍|초음파|스팀|보온|보냉|급속|고속|저소음|노이즈\S*|게이밍|인체공학|저당|유기농|프리미엄|고급|정속|인버터|빌트인|프리스탠딩|타워|일체|분리|양문|클래식|베이직|스탠다드|오리지널|스니커즈|단화|티비|핸드폰|휴대폰|스마트폰|데스크탑|컴퓨터|노트북|키보드|마우스|모니터|라면|생수|커피|원두|만두|피자|치킨|참치|닭가슴살|견과|과일|패딩|자켓|재킷|코트|점퍼|니트|가디건|맨투맨|원피스|치마|속옷|브라|팬티|잠옷|수건|가방|백팩|지갑|반지|목걸이|귀걸이|우산|텀블러|식탁|책상|의자|책장|커튼|쿠션|방석|카펫|텐트|타프|골프공|덤벨|요가매트|폼롤러|자전거|킥보드|마스크|마스크팩|팩|립스틱|쿠션팩트|파운데이션|향수|디퓨저|캔들|칼|도마|수저|접시|볼|제로)$|(?:한|은|는|된|용|형|식)$|..(?:기|화|제|복|솥|컵|등|대|함|통|장|지|채)$/;
/** 회사 이름 뒤에 흔히 오는 물건 이름 — 제품 이름이 아니라서, 상품 이름에 없어도 알리지 않는다 («크리넥스 휴지» 에 «화장지»). */
const GOODS = new RegExp('^(?:(?:전동|충전|임팩트?)?\\s?(?:드릴|드라이버)|휴지|티슈|타월|면봉|가글|립밤|립스틱|마스카라|섀도우?|에센스|세럼|앰플|클렌징\\S*|바디\\S*|핸드크림|수분크림|향초|락스|방향제|건전지|배터리|전구|호일|지퍼백|비닐\\S*|수세미|행주|반찬통|도시락|주전자|프라이팬|뚝배기|가위|집게|쟁반|젓가락|숟가락|포크|머그\\S*|유리잔|와인잔|아이스크림|빵|케이크|떡|쿠키|초콜릿|사탕|젤리|껌|시리얼|통조림|햄|소시지|어묵|김치|반찬|국|찌개|카레|소스|케첩|마요네즈|식용유|참기름|간장|된장|고추장|소금|설탕|밀가루|쌀|즉석밥|잡곡|계란|치즈|버터|요거트|요구르트|두유|주스|탄산수|콜라|사이다|맥주|와인|녹차|홍차|차|꿀|잼|린스|트리트먼트|염색약|왁스|거울|면도날|생리대|연고|파스|찜질기|신발|부츠|장화|실내화|깔창|장갑|목도리|머플러|넥타이|스타킹|내복|조끼|블라우스|청바지|슬랙스|반바지|수영복|정장|운동복|이어폰|헤드폰|헤드셋|스피커|카메라|렌즈|프린터|복합기|공유기|태블릿|워치|충전기|케이블|케이스|필름|로봇|안경|선글라스|모기장|돗자리|아이스박스|랜턴|버너|화로|그릴|침낭|튜브|구명조끼|카약|악기|기타|피아노|우쿨렐레|책|노트|펜|연필|볼펜|지우개|필통|풀|테이프|스티커|파일|봉투|달력|다이어리)$');
function lineAfter(words, at, AIID) {
  if (knownLine(words[at + 1])) return words[at + 1];
  // «로지텍 MX Keys S» 처럼 영문으로 이어진 이름은 끝까지 하나다.
  const latin = [];
  while (/^[a-z][a-z+\-]*$/i.test(words[at + 1 + latin.length] || '') && !NOT_MAKER.test(words[at + 1 + latin.length]) && !AIID.categoryNounOf(words[at + 1 + latin.length].toLowerCase())) latin.push(words[at + 1 + latin.length]);
  if (latin.join('').length > 1 && !/^(?:pro|air|max|ultra|plus|mini|lite|pc)$/i.test(latin.join(''))) return latin.join(' ');
  const w = String(words[at + 1] || '').replace(/[^가-힣A-Za-z]/g, '');
  return w.length > 1 && w === words[at + 1] && !SPARE.test(w) && !NOT_LINE.test(w) && !GOODS.test(w) && !NOT_MAKER.test(w) && !NAME_PART.test(w) && !AIID.categoryNounOf(w) && !require('./_convstate').categoryNounsOf(w).includes(w) && !AIID.namesBrand(w) && !coloursOf(w).size ? w : '';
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

/*
 * 그 회사 것이 아니라 «그 회사 제품에 맞는» 물건인가 («삼성 갤럭시 호환 유선 이어폰» · «다이슨 전용 물걸레»).
 *
 * «로얄캐닌 말티즈 전용 사료» · «퍼실 드럼 전용 세제» · «스타벅스 네스프레소 호환 캡슐» 도 그렇게 읽어, 있는 상품을 «찾지 못했다» 고 했다
 * (2026-12-28). 누가·어디에 쓰는지를 적은 말이거나, 이름 맨 앞의 회사가 다른 회사 기기에 맞춰 만든 것이면 그 회사 것이다.
 */
const USED_BY = /^(?:손|발|봄|낮|밤|\+)$|(?:[견묘]|(?<!카)펫|동물|강아지|고양이|말티즈|푸들|비숑|포메라니안|치와와|퍼피|키튼|어덜트|시니어|아기|아이|신생아|유아|아동|어린이|키즈|주니어|학생|남성|여성|남자|여자|임산부|산모|성인|어르신|왼손|오른손|두피|모발|피부|민감성|건성|지성|얼굴|바디|여름|가을|겨울|사계절|실내|실외|야외|실내건조|가정|업소|사무실?|업무|차량|욕실|주방|화장실|거실|침실|캠핑|등산|낚시|여행|골프|러닝|런닝|수영|헬스|요가|축구|농구|야구|배드민턴|테니스|탁구|자전거|운동|게임|게이밍|fps|방송|촬영|브이로그|학습|공부|오토바이|바이크|킥보드|스키|보드|베란다|현관|창문|병원|학교|반신욕|냉동|냉장|김치|와인|정수|냉수|온수|wi-?fi|와이파이|셀룰러|[가-힣]*(?:옷|찌개|볶음|구이|조림|무침|튀김|요리|라떼|커피|밥|라면|국수|빵|고기|생선|과일|채소|야채|주스|현미|잡곡))$/;
const USED_IN = /(?:드럼|통돌이|세탁기|세탁조|건조기|세척기|인덕션|가스레인지|전자레인지)$/;
const PLATFORM = /^(?:맥|ps\d)$|(?:아이폰|아이패드|맥북|갤럭시|안드로이드|윈도우|플레이스테이션|플스|엑스박스|스위치|듀얼센스|네스프레소|돌체구스토|버츄오|iphone|ipad|macbook|galaxy|android|windows|xbox|switch|nespresso)\d*$/;
/** 어디에든 쓸 수 있다는 말 («지싱크 호환 모니터»). */
const WORKS_WITH = /(?:지싱크|프리싱크|g-?sync|free-?sync|블루투스|hdmi|vesa|베사|알렉사|스마트싱스|홈킷|돌비[가-힣]*)$/;
/** 그 회사가 만든 기기 — «닌텐도 스위치 호환» 은 닌텐도 것이 아니고, «닌텐도 스위치 전용 게임» 은 닌텐도 것이다. */
const OWN_PLATFORM = { 닌텐도: /스위치/, 네스프레소: /버츄오/, 네스카페: /돌체구스토/, 소니: /ps\d|플스|플레이스테이션|듀얼센스/, 마이크로소프트: /xbox|엑스박스|윈도우|windows/ };
/** 다른 회사가 그 제품에 맞춘 물건을 흔히 파는 회사. 식별 사전의 회사(전자기기)도 그렇다. */
const HOSTS = new Set('네스프레소 네스카페 닌자 테팔 타이거 조지루시 락앤락 스탠리 한경희 신일 드롱기 BRAUN 오랄비 소니케어 소닉케어 질레트 레고 닌텐도 캐논 쿠첸 휴롬 파나소닉 일렉트로룩스 발뮤다 써모스 바디프랜드 세라젬 카시오 세이코 후지필름 니콘 고프로 인스타360 DJI 위니아 린나이'.split(' '));
/**
 * @param {string[]} names  회사 이름과 그 회사 제품 이름
 * @param {{maker?:string, thing?:string}} o  maker = 회사 (없으면 제품 이름으로 본다), thing = 찾는 물건 («다이슨 청소기» 의 청소기)
 */
function madeFor(names, title, o) {
  const t = String(title || '').normalize('NFKC').toLowerCase(), all = names.map(n => String(n).toLowerCase()), { maker = '', thing = '' } = o || {};
  const front = t.replace(/^(?:\s*(?:[[(【][^\])】]*[\])】]|정품|공식|신상|신형|\d\s*\+\s*\d))+\s*/, ''), first = all.some(n => front.startsWith(n)), gadget = !maker || require('./_ai-v32-brands').BRANDS.some(b => b[0] === maker);
  return all.some(n => {
    const at = t.indexOf(n), m = at >= 0 && /^([^,]{0,24}?)(호환|(?<![안의회운충발실도비])전용)/.exec(t.slice(at + n.length).replace(/3\s*사\s*호환\S*|통신사\s*호환\S*/g, ' '));
    if (!m) return false;
    const before = m[1].trim(), last = before.split(/[\s/[(]+/).pop(), fits = m[2] === '호환';
    if (!last) return true;
    if (fits ? first && WORKS_WITH.test(last) : USED_BY.test(last)) return false;
    if ((thing && last.includes(thing)) || all.some(x => x !== n && before.includes(x))) return true;
    if (!gadget && USED_IN.test(last)) return false;
    if (fits && OWN_PLATFORM[maker] && OWN_PLATFORM[maker].test(last)) return true;
    return PLATFORM.test(last) || !(gadget || HOSTS.has(maker)) ? !first : true;
  });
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
  const asked = sansStandard(coreQuery(plain(name || question))), read = reader(asked);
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
    const makersSaid = [B.BRANDS.find(([, company]) => company.some(a => maker.includes(flat(a)))), known && [known[0], known, {}], ...unseenMakers(asked, maker)].filter(Boolean);
    const entry = makersSaid.find(e => !MACHINE.test(e[0])) || makersSaid[0] || null;
    const product = !model.length && PRODUCTS.find(names => names.some(n => flat(asked).includes(n)));
    // 회사 이름 없이 제품 이름만 말했다 — «비스포크 냉장고» 에 다른 회사 냉장고가 똑같이 맞는 것으로 남았다. 부속을 찾는 말은 어디에 끼우는지를 식별 규칙이 본다.
    const soloAt = model.length || product || entry || hasPart(asked) || fitsOther(asked) ? -1 : maker.findIndex((w, i) => (SOLO_LINE.test(w) || (LAPTOP_LINE.test(w) && /노트북|랩탑|랩톱/.test(asked))) && !/\d$/.test(maker[i - 1] || ''));
    const keys = strong.length ? strong : model.length ? model : product ? [product.find(n => flat(asked).includes(n))] : entry ? [entry[0]] : soloAt >= 0 ? [maker[soloAt]] : c.brand && standsFirst(c.brand, titles, asked) ? [c.brand] : [];
    if (!keys.length) return null;
    const words = asked.split(' ');
    const bareWord = w => flat(w).replace(/-/g, '');
    const at = Math.max(0, lined ? words.findIndex(w => flat(lined).startsWith(flat(w))) : model.length ? words.findIndex(w => keys.some(k => bareWord(w).includes(bareWord(k))))
      : product ? words.findIndex(w => keys[0].startsWith(flat(w).slice(0, keys[0].length)) || flat(w).includes(keys[0]))
      : entry ? maker.findIndex(w => entry[1].some(a => flat(a) === w)) : soloAt >= 0 ? soloAt : words.findIndex(w => bareWord(w).includes(bareWord(keys[0]))));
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
    const back = w => w.replace(/redmi/g, '레드미').replace(/BRAUN/g, '브라운').replace(/그램 pro/g, '그램 프로').replace(/미밴드/g, m => (/미\s*밴드/.test(said) ? m : (/스마트\s*밴드/.exec(said) || [m])[0])).replace(/SE(\d)/gi, m => (new RegExp('se\\s*' + m.slice(2), 'i').exec(said) || [m])[0]).replace(/([a-z]\d{2,3})([xv])(?![a-z0-9])/gi, (m, a, b) => (new RegExp(a + '\\s+' + b, 'i').exec(said) || [m])[0]);
    const of = { label: back([label, ...size, ...colour].join(' ')).split(' ').map(typed).join(' '), model: model.length > 0, line: model.length ? '' : lineAfter(words, at, AIID), gap: title => {
      const gap = optionGap(asked, title);
      // 색을 말했는데 상품명에 다른 색만 적혀 있다.
      if (colour.length && whyNot(title).includes('color')) return 2;
      // 크기를 물었는데 상품명에 크기도 없고 종류마저 다르다 («쿠쿠 100인용 밥솥» 에 쿠쿠 에어프라이어).
      return gap === 1 && kinds.length && others(title) ? 2 : gap;
    },
      rest: words.filter(w => !label.includes(w.replace(/[^가-힣A-Za-z0-9.+\-/&]/g, '')) && !size.includes(w) && !coloursOf(w).size).join(' ') };
    const makers = entry ? [...entry[1], ...Object.keys(entry[2] || {})].map(B.aliasRegex) : [];
    const byMaker = title => makers.some(re => re.test(String(title || '').normalize('NFKC'))) || (entry[0].length > 1 && named(entry[0], title));
    if (product) return { ...of, model: true, line: '', is: title => lineIn(product[0], title) };
    if (soloAt >= 0) return { ...of, line: '', solo: true, is: title => lineIn(maker[soloAt], title) };
    if (!model.length && entry) {
      const fitted = title => madeFor([...entry[1], ...Object.keys(entry[2] || {})], title, { maker: entry[0], thing: flat(words[words.length - 1]) }), any = fitsOther(asked);
      // «네스프레소 캡슐» 에는 «스타벅스 네스프레소 호환 캡슐» 도 맞지만, 네스프레소가 만든 것이 먼저다.
      return { ...of, by: typed(words[at]), is: title => byMaker(title) && (any || !fitted(title)), fitted: any && MACHINE.test(entry[0]) ? fitted : null };
    }
    const bare = s => flat(s).replace(/-/g, '').replace(/플레이스테이션|playstation|플스/g, 'ps');
    const first = lined.replace(/\s?\d+$/, '').split(' ')[0];
    const has = (k, title) => (/^\d+$/.test(k) ? numbered(k, asked, plain(title)) && (!first || lineIn(first, plain(title))) : bare(plain(title)).includes(bare(k)) || (!model.length && named(k, title)));
    const device = model.length > 0 && DEVICE.test(asked) && !fitsOther(asked);
    // «레고 포르쉐 911» 의 911 은 레고의 번호가 아니라서, 회사 이름까지 있어야 그 상품이다. «버즈3» · «에어포스 1» 은 이름만으로 안다.
    const loose = entry && keys.every(k => /^\d+$/.test(k)) && !SERIES.some(([ko, en]) => new RegExp(`(?:${ko}|${en})\\s*${keys[0]}(?!\\d)`, 'i').test(asked));
    return { ...of, who: model.length ? '' : typed(words[at]), maker: loose ? byMaker : null, is: title => {
      const why = whyNot(title);
      // «에어팟 프로 3 케이스» 는 에어팟 프로 3 이 아니다.
      if (device && why.includes('type') && FOR_OTHERS.test(plain(title))) return false;
      // 숫자뿐인 모델은 «6시간» 의 6 을 보고 맞다고 할 수 있어, 이름 곁의 숫자인지 언제나 본다.
      const bareNumber = keys.every(k => /^\d+$/.test(k));
      return (!bareNumber && !why.some(k => /^(?:brand|model|family|product-family)$/.test(k))) || keys.some(k => has(k, String(title || '')));
    } };
  } catch (_) { return null; }
}

module.exports = { thanShown, shopWords, asksBetter, asksDearer, isMaker, feels, describes, koUnits, notItsSize, limitsIn, limitWord, sansStandard, plainNumber, askedMoney, tellsPrice, asksMostDown, goodsName, partCost, tidyAsk, mendDecimal, oldPc, asksKindNow, asksLater, asksKindLater, withoutLater, withoutTime, capsuleFor, budgetSense, buyNoun, asBrand, RANKED, unranked, withoutSeason, spot, undress, compound, readBy, hasPart, knownLine, isName, MAKERS, aim, respell, carry, aside, positiveOf, sameName, kindsOf, namedAmong, withoutName, wanted, plain, reader, madeFor, sizesIn, sizeText, optionGap, missing, addedGrade, extraGrade, lacksGrade, headOf, lineIn, bareName, untold, ownOrder, coloursOf, countsIn, packOf, countGap, countText, PRODUCTS, withOption, avoidList, exclusion, budgetOf, inBudget, asksCheaper, asksSimilar, skipsShown, wantsMore, wantsOther, addedMaker, wantsBuyable, coreQuery, kindOf, opposite, namesModel, GAMING, priceOf, _internal: { named, literal } };
