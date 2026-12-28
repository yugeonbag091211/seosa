'use strict';
/*
 * 답을 내보내기 전 검사 — 물어본 것과 상품을 코드가 한 번 더 맞춰 본다 (2026-12-27).
 *
 * 진짜 GPT 로 20문항을 시험했을 때, 틀린 답은 대부분 여기서 나왔다. 화이트를 물었는데 색을 모르는 상품,
 * 새 제품을 물었는데 중고로 보이는 상품, 30만원대를 물었는데 28,900원, 없는 모델을 물었는데 카메라 필름.
 * 모델에게 조심하라고 이르는 대신, 상품 이름과 가격만 보고 가린다. 같은 질문이면 늘 같은 결과가 나온다.
 *
 *   same   물어본 것이 상품 이름에 다 있다
 *   maybe  틀린 것은 없지만 적혀 있지 않은 것이 있다 — 보여 주되 무엇을 확인할지 함께 말한다
 *   near   같은 상품인데 색·용량·상태가 다르다 — 찾지 못했다고 먼저 말하고 대신 보여 준다
 *   other  다른 모델·부속·한쪽 유닛·약정 상품 — 물어본 상품의 자리에 놓지 않는다
 *
 * 쿠팡 상품 이름에는 색과 용량이 빠져 있는 일이 많다. 그래서 «안 적혔다» 를 «없다» 로 답하지 않는다.
 * 상품을 식별하는 규칙은 새로 만들지 않는다 (_ai-conditions.wanted · _aiidentity). 순수 함수만 있다.
 */

const C = require('./_ai-conditions');

const nfkc = s => String(s == null ? '' : s).normalize('NFKC');
const flat = s => nfkc(s).toLowerCase().replace(/\s+/g, '');

/* ── 상품 이름에서 읽는 것 ─────────────────────────────────────── */

/** 중고가 흔한 물건. 여기 없는 것의 «A급»(한우) · «자체검수»(옷)는 중고라는 뜻이 아니다. */
const GADGET = /아이폰|iphone|p\s*hone|갤럭시|galaxy|z\s*(?:플립|폴드)|플립\s*\d|폴드\s*\d|아이패드|ipad|에어팟|airpods|버즈|buds|워치|watch|맥북|macbook|아이맥|imac|맥미니|(?<!\d\s*)그램|노트북|laptop|태블릿|닌텐도|스위치|플레이스테이션|ps\s?[45]|엑스박스|xbox|스마트폰|휴대폰|폰(?=\s|$|\])|카메라|렌즈|sm-[a-z]\d/i;
/** 기기에 씌우거나 끼우는 물건 — 이런 글의 «A급 소가죽» 은 상태가 아니라 재질이다. */
const WRAP = /케이스|커버|스트랩|필름|파우치|가죽|거치대/;
/** «새 제품» 이라고 밝힌 말. 이것이 있으면 아래의 «중고로 보이는 말» 은 보지 않는다. */
const SAYS_NEW = /새\s*(?:상품|제품|것(?!\s*(?:같|처럼|수준)))(?!\s*급)|신품(?!급)|미\s*개봉|미\s*개통|미사용(?!급)|중고\s*(?:가\s*)?(?:아님|아닌|아니|x(?![a-z]))/i;
/** 중고라고 적지는 않았지만, 새 제품에는 붙이지 않는 말. */
const LOOKS_USED = /개인\s*정보\s*(?:완전\s*)?(?:삭제|초기화)|(?:신품|새\s*상품|새\s*제품|미사용|민트|최상|새것|리퍼)\s*급|모든\s*등급|새것\s*(?:같은|처럼|수준)|신동품|자체\s*검수|완벽한\s*상태|상태\s*(?:최상|좋은|좋음|양호)|배터리\s*(?:효율|성능)\s*:?\s*\d{2,3}/i;
const GRADED = /(?:^|[^가-힣a-z0-9])(?:특\s*)?[sa]\s*\+?\s*급(?![가-힣])/i;
/** 새 제품인지 중고인지 이름만으로는 모르는 말. */
const UNCLEAR_USED = /공기계|가\s*개통/;
/** 상태를 스스로 밝힌 말. «중고등학생» · «반품율 제로» · «전시몰닷컴» 은 상태가 아니다. */
const STATE_WORDS = [
  ['중고', /중고(?!\s*등\s*학생|등|생|딩)|\bused\b|pre[ -]?owned|second[ -]?hand/i, '중고예요'],
  ['리퍼', /(?<![슬클그트드])리퍼(?!블|급)|refurb|renewed/i, '리퍼 제품이에요'],
  ['반품', /반품(?!\s*(?:율|률|불가|가능|보장|무료|시|비|배송|및|교환|없))/, '반품된 제품이에요'],
  ['전시품', /전시\s*(?:상품|품|폰|제품)|진열\s*(?:상품|품)/, '전시 제품이에요']
];
const NOT_USED = /중고\s*(?:가\s*)?(?:아님|아닌|아니|x(?![a-z]))/i;
const ASKS_USED = /중고|리퍼|전시|진열|반품|공기계|가개통|빈티지|(?:^|\s)[sa]\s*급|\bused\b|refurb/i;
const NOT_WANTED = /(?:중고|리퍼|전시|반품|공기계)\S{0,3}\s*(?:말고|빼고|빼|제외|싫|아닌|아니|없이|안\s*(?:돼|되|사|살))/;
/** 중고도 괜찮다는 말인가. «중고 말고» · «리퍼 제품 빼고» 는 아니다. */
const asksUsed = q => ASKS_USED.test(C.positiveOf(nfkc(q))) && !NOT_WANTED.test(nfkc(q));

/**
 * 새 제품이 아니라는 표시.
 * @returns {{tag:string, say:string, unclear?:boolean}|null}
 *   tag = 상품 이름 뒤에 붙일 말, say = 까닭을 말할 때, unclear = 새것인지 중고인지 모른다
 */
function usedMark(title) {
  const t = nfkc(title);
  const own = STATE_WORDS.find(([tag, re]) => re.test(t) && !(tag === '중고' && NOT_USED.test(t)));
  if (own) return { tag: own[0], say: own[2] };
  if (!GADGET.test(t) || SAYS_NEW.test(t)) return null;
  if (LOOKS_USED.test(t) || (GRADED.test(t) && !WRAP.test(t))) return { tag: '중고로 보임', say: '중고로 보여요' };
  if (UNCLEAR_USED.test(t)) return { tag: '새 제품인지 확인', say: '새 제품인지 적혀 있지 않아요', unclear: true };
  return null;
}

/** 통신사 약정이 붙은 판매 글 — 적힌 값이 기기 값이 아니다 («LG 기기변경/아이폰/S25» 10,000원). */
const CONTRACT = /기기\s*변경|번호\s*이동|신규\s*(?:가입|개통)|공시\s*지원|선택\s*약정|\d+\s*개월\s*약정|완납폰|요금제\s*(?:필수|가입|유지|조건)|(?:skt?|kt|lg\s*u\+?|유플러스)\s*(?:기변|번이|완납)/i;
const isContract = title => CONTRACT.test(title) && !/자급제|공기계/.test(title);
const ASKS_CONTRACT = /기기\s*변경|번호\s*이동|통신사|약정|요금제|기변|번이/;

/** 이어폰 한쪽만 파는 글. «한쪽만 써도 되는» 이어폰이나 «10mm 유닛» 은 아니다. */
const EARBUD = /에어팟|airpods|버즈|buds|이어폰|이어버드|earbuds?/i;
const ONE_EAR = /(?:left|right)\s*(?:ear|side|bud)|낱개|한\s*(?:쪽|짝)(?!\s*(?:만|씩|귀|사용|착용|모드))|(?:왼|오른)\s*쪽(?!\s*(?:개별|모두|동시|귀))|[좌우]\s*측|이어버드\s*단품|유닛\s*(?:단품|본체|낱개|한쪽)|(?:본체|한쪽|왼쪽|오른쪽)\s*유닛/i;
const isPart = title => EARBUD.test(nfkc(title)) && ONE_EAR.test(nfkc(title));
const asksPart = q => /한\s*(?:쪽|짝)|낱개|(?:왼|오른)\s*쪽|유닛|부품/.test(nfkc(q));

/** 본품에 끼우거나 갈아 끼우는 물건. «호환» 과 함께 적혀 있을 때만 본다 («다이슨 V15 호환 물걸레 헤드»). */
const SPARE = /헤드(?!\s*[폰셋]|라이트|레스)|필터|먼지\s*봉투|더스트백|브러[시쉬]|면도날|날망|칫솔모|소모품|부품|키트|스틱\s*캡|커버|케이스|스킨|필름|스트랩|밴드|거치대|리모컨|걸레|이어\s*(?:패드|쿠션|팁)|빨대|뚜껑|리필|충전기|케이블|어댑터|악세(?:서|사)리|액세서리|하우징|삼각대|셀카봉/;
/** «3사 호환» 은 어느 통신사 유심이든 된다는 말이다. */
const madeToFit = title => /호환/.test(nfkc(title).replace(/(?:3\s*사|통신사|sk[tb]?|kt|lg\s*u?\+?|유플러스|유심)[\s·,/]*(?:모두\s*)?호환\S*/gi, ' '));
/** 본품 이름을 달고 파는 부품 («M4 맥 미니 스토리지 업그레이드»). */
const UPGRADE = /스토리지\s*업그레이드|교체용|(?:시계|워치)\s*줄|(?:펜촉|(?:sd|tf|메모리)\s*카드)(?!\s*(?:\d+\s*(?:개|gb|기가)\s*)?(?:포함|증정|동봉|내장|슬롯|리더))/i;
/** «Watch Band for Apple Watch» */
const MADE_FOR = /(?<![a-z])(?:bands?|straps?|cases?|covers?|protectors?|chargers?|cables?|(?:ear\s*)?tips?|filters?|replacements?|stands?|holders?)(?![a-z])[^,]{0,30}(?<![a-z])(?:for|compatible)(?![a-z])/i;
const isSpare = (title, name) => MADE_FOR.test(title) || (UPGRADE.test(title) && !UPGRADE.test(name || '')) || madeToFit(title) && (SPARE.test(title) || /호환\s*용?\s*(?:$|[,\])])/.test(nfkc(title).trim()));

/* 액세서리를 찾는 질문 («아이폰 17 케이스» · «다이슨 필터») — 그때는 그것이 본품이고, 어느 기기 것인지를 본다. */
/** 서로 바꿔 부르는 액세서리끼리. «풀커버 필름» 은 커버가 아니다. */
const SPARE_KINDS = [/충전기|어댑터|아답터|충전독/, /필름|강화\s*유리|글[라래]스|보호\s*유리/, /케이스|(?<!풀\s?)커버|범퍼|파우치/, /스트랩|밴드|루프/, /이어\s*(?:팁|캡|패드|쿠션)/, /거치대|스탠드|받침|홀더|마운트|모니터\s*암/, /케이블|연결선/, /가방|백팩|슬리브|파우치/];
const DEVICES = [['애플워치', '애플\\s*워치|apple\\s*watch'], ['갤럭시워치', '갤럭시\\s*워치|galaxy\\s*watch'], ['버즈', '버즈|buds'], ['에어팟', '에어팟|airpods'], ['아이폰', '아이폰|iphone'], ['아이패드', '아이패드|ipad'],
  ['갤럭시탭', '갤럭시\\s*탭|galaxy\\s*tab'], ['맥북', '맥북|macbook'], ['스위치', '닌텐도|nintendo'], ['플레이스테이션', 'ps\\s?[45]|플스|플레이스테이션|playstation'], ['갤럭시', '갤럭시(?!\\s*(?:워치|버즈|탭|북))|galaxy(?!\\s*(?:watch|buds|tab|book))']]
  .map(([name, re]) => ({ name, is: new RegExp(re, 'i'), exact: new RegExp(`(?:${re})[^,]{0,16}?(?:\\d|프로|맥스|울트라|플러스|미니)`, 'i') }));
const devicesIn = text => DEVICES.filter(d => d.is.test(text));
/** «아이폰 17 프로 맥세이프 케이스» → «아이폰 17 프로». */
const DEVICE_NAME = /(?:애플\s*워치|갤럭시\s*(?:워치|버즈|탭|북)|아이폰|아이패드|에어팟|버즈|갤럭시|맥북|닌텐도\s*스위치|스위치|ps\s?[45]|플스)(?:\s*(?:[a-z]{0,2}\d+[a-z+]*(?:\s*세대|\s*인치)?|z?\s*(?:플립|폴드)|프로|맥스|울트라|플러스|미니|에어|라이트|엣지|fe|se)(?![가-힣]))*/i;
/** 여러 기종에 함께 쓰는 물건인가 («케이스 14 15 16 17 프로»). */
const manyModels = title => new Set(title.match(/(?<![\d.])\d{2}(?![\d.]|\s*(?:w|mm|cm|인치|종|개|매|p))/gi) || []).size > 1;

/** 찾는 물건이 «○○용 소금» · «○○ 파우치» 처럼 쓰는 곳으로만 적혀 있나. */
function onlyFor(noun, title) {
  if (!noun || noun.length < 2) return false;
  const hits = flat(title).split(flat(noun)).slice(1);
  return hits.length > 0 && hits.every(rest => /^(?:프로|맥스|미니|에어|울트라|플러스|\d세대)*(?:용(?!량|기|품)|전용|호환|(?:파우치|케이스|커버|거치대|보관함|수납함|받침대|리모컨|브라[켓킷]|거실장|다이(?![가-힣]))(?!포함|증정|세트|일체))/.test(rest));
}

/** 사전에 없는 물건 — 줄이 다르면 다른 물건이다 («로션» 을 찾는데 크림). */
const SORTS = [/[선썬]\s*(?:크림|스틱|블[록럭]|세럼|앰플|로션|쿠션)|자외선\s*차단|spf/i, /로션/, /크림/, /샴푸/, /린스|컨디셔너|트리트먼트/, /바디\s*워시|바디\s*클렌저/, /세럼|에센스|앰플/, /토너/, /클렌징/, /치약/, /치실/, /세탁\s*세제/, /섬유\s*유연제/, /주방\s*세제/, /텀블러/, /보온병/, /접시|플레이트/, /(?:다용도|국|면|시리얼|샐러드)\s*볼|공기(?!청정|압)|대접|홈\s*세트/];
/** 이름은 다르지만 찾던 물건일 수 있는 것 — 앞의 것을 찾는데 뒤의 말만 적혀 있을 때. 딱 맞는 것이 모자랄 때만 보여 준다. */
const ALSO = { 가방: /백팩|캐리어/, 백팩: /가방/, 캐리어: /여행(?:용)?\s*가방/, 신발: /운동화/, 운동화: /신발/, 스피커: /사운드바/, 카메라: /액션캠/ };
function otherSort(name, title) {
  const last = String(name).split(/\s+/).filter(w => !/\d/.test(w)).pop() || '';
  const own = SORTS.find(re => re.test(last));
  return !!own && !own.test(title) && SORTS.some(re => re !== own && re.test(title));
}

/** 여러 상품을 섞어 묶은 것 («신라면5+안성탕면5+너구리5» · «각 12캔»). */
const MIXED = /혼합(?!\s*(?:색|곡|잡곡|견과|수지))|골고루|각\s*\d+\s*(?:캔|개|봉|입|병|팩)|멀티\s*라면|(?:[가-힣][가-힣 ]{1,14}\d{1,2}\s*(?:입|봉|개)?\s*\+\s*){2}/;
const ASKS_MIXED = /혼합|골고루|모음|세트|종류|멀티/;
/** «2L 12병 + 500ml 20병» — 물어본 것 말고 다른 것이 더 들어 있어 값이 다르다. */
const WITH_MORE = /\d\s*(?:개|병|캔|입|봉|팩|롤)\s*\+\s*[^+,]{0,14}?\d+\s*(?:ml|l|g|kg|개|병|캔|입|봉|팩|롤)(?![a-z])/i;
const TRADE = /사업자\s*(?:대상|전용|회원|만|인증)/;

/** 애플 칩 — 상품 이름에 빼고 «Apple 2024 맥미니» 처럼 해만 적기도 한다. */
const CHIP = /(?<![a-z0-9])(?:m[1-9]|a[12]\d)(?![a-z0-9])/i;

/* ── 말끝 ──────────────────────────────────────────────────────── */

const closed = w => { const c = String(w).slice(-1).charCodeAt(0); return c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 > 0 : /\dk?g$/i.test(w); };
/** «실버예요» · «블랙이에요» · «128GB예요» · «24cm예요» · «3kg이에요». */
const be = word => String(word || '').trim() + (closed(String(word || '').trim()) ? '이에요' : '예요');
const subject = word => word + (closed(word) ? '이' : '가');

const SIZE_NAME = { 저장: '용량', 램: '메모리', 부피: '용량', 배터리: '용량', 무게: '무게', 인치: '크기', 인용: '크기', 길이: '크기', 단계: '단계' };

/* ── 물어본 것과 맞춰 보기 ─────────────────────────────────────── */

/** «16GB 이상» · «27인치 이하» 처럼 크기를 하나로 정하지 않은 말. */
const RANGE = /(?:gb|tb|mah|kg|g|ml|l|mm|cm|기가|테라|리터|인용|인치)\s*(?:급|대)?\s*(?:이상|이하|미만|초과|넘는|넘게|부터|까지|이내|안팎|내외|정도|쯤|보다|~|-\s*\d)/i;

/** «갤럭시 S25 시리즈 추천해줘» 는 울트라·플러스까지 묻는 말이다. «브라운 시리즈 9» 는 아니다. */
const WHOLE_LINE = /시리즈(?!\s*\d)|라인업|기종/;

const LEVELS = ['same', 'maybe', 'near', 'other'];

/**
 * 물어본 것 하나를 읽어, 상품마다 맞는지 보는 함수를 돌려준다.
 * @param {string} target  물어본 상품 (옵션만 바꿔 물었으면 앞에서 이야기한 이름까지 이은 것)
 * @param {string[]} titles  이번에 찾은 상품 이름들
 * @param {{want?:object|null, used?:boolean, name?:string, other?:boolean}} o  want = C.wanted 결과(이미 읽었으면), used = 중고도 괜찮은가, name = 말이 길 때 상품 이름만 (C.aim),
 *   other = 앞 상품과 다른 것을 찾는 말이라 물건의 종류만 본다 («비슷한 거»)
 * @returns {{named:boolean, model:boolean, label:string, of:(title:string)=>{level:string, rank:number, why:Array<{kind:string, level:number, say?:string}>, has:(kind:string)=>boolean}}}
 *   named = 브랜드나 모델을 말했다, model = 상품 하나를 콕 집었다 («갤럭시 S25» · «에어팟 프로»)
 */
function matcher(target, titles, o) {
  const AIID = require('./_aiidentity');
  const { colorLabel } = require('./_identitycore');
  const list = (titles || []).map(t => String(t || ''));
  const text = nfkc(target);
  const name = C.coreQuery(C.plain((o && o.name) || text)), read = C.reader(name);
  // 물건 이름은 한 이름으로 읽는다 («티비» · «텔레비전» · «TV»).
  const asked = C.sameName(name), same = title => C.sameName(read(title));
  const other = !!(o && o.other);
  const want = other ? null : o && 'want' in o ? o.want : C.wanted(text, list, o && o.name);
  const okUsed = !!(o && o.used) || asksUsed(text);
  let contract = null;
  try { if (name) contract = AIID.buildContract({ query: asked, userText: asked, titles: list.map(same) }); } catch (_) { /* 식별 없이 */ }
  const device = GADGET.test(name);
  // «에어팟 프로» · «맥북 에어» 는 숫자가 없어도 상품 하나다.
  const whole = WHOLE_LINE.test(text);
  const graded = device && !whole && !other && !C.aside(text) && !!(contract && contract.variants && contract.variants.size);
  const model = !!(want && want.model) || graded;
  const colours = other ? [] : [...C.coloursOf(name)];
  const sizes = other || RANGE.test(text) ? [] : C.sizesIn(name);
  const kinds = C.kindsOf(name);
  // «아이폰 17 케이스» · «공기청정기 필터» 를 찾는 말이면 그것이 본품이다.
  const wantsSpare = !!(contract && contract.wantsAccessory) || SPARE.test(asked) || /호환|부품/.test(text);
  const okPart = asksPart(text) || wantsSpare;
  const spareKinds = SPARE_KINDS.filter(re => re.test(asked));
  const devices = wantsSpare ? devicesIn(name) : [];
  // «브라운 시리즈 9» 를 찾으면 «시리즈 9 PRO+» 도 그 상품이다. 전자기기의 프로·울트라는 다른 모델이다.
  const loose = whole || (!device && /시리즈\s*\d/.test(name));
  const okContract = ASKS_CONTRACT.test(text);
  // 그 이름이 다른 상품에는 적혀 있으면, 안 적힌 것은 다른 제품이다. 아무 데도 없으면 모른다고만 한다.
  const line = (want && want.line) || '';
  const lineSeen = !!line && list.some(t => C.lineIn(line, t));
  const gradeSeen = !!want && list.some(t => want.is(t) && !C.lacksGrade(name, t));
  // «R50» 을 찾는데 «R50V», «G304» 를 찾는데 «G304 X» 는 다른 모델이다. «A17LTE» 는 A17 이다.
  const code = ((want && want.model && /(?<![a-z0-9-])[a-z]{1,2}\d{1,3}(?![a-z0-9])/i.exec(name)) || [''])[0];
  const [codeIs, codeMore] = ['(?![a-z0-9])', '(?!lte)[a-z]{1,3}(?![a-z0-9])'].map(end => new RegExp('(?<![a-z0-9])' + code.replace(/(\d)/, '[\\s-]?$1') + end, 'i'));
  const longer = t => !!code && !codeIs.test(t) && codeMore.test(t);
  const chip = (want && want.model && CHIP.exec(name) || [''])[0];
  const family = chip && flat(name.replace(CHIP, ' ').split(/\s+/).filter(w => !C.sizesIn(w).length && !C.coloursOf(w).size).join(''));
  const makerSeen = !!(want && want.maker) && list.some(t => want.is(t) && want.maker(t));
  const last = kinds.find(k => asked.endsWith(k)) || '';
  const noun = last || (C.PRODUCTS.find(([ko]) => flat(name).includes(ko)) || [''])[0];
  const count = device || other ? null : C.countsIn(name).filter(x => x.n > 2).pop() || null;
  const named = !!want || graded;
  // 대신 보여 줄 만한가 — 물어본 말이 하나도 없고 종류도 다르면(커피믹스에 종이컵) 보여 주지 않는다.
  const words = name.split(/\s+/).map(flat).filter(w => w.length > 1 && !/^\d/.test(w) && !C.sizesIn(w).length && !C.coloursOf(w).size);
  const akin = title => {
    const x = flat(C.plain(title)), own = C.kindsOf(C.plain(title));
    return words.reduce((n, w) => n + (x.includes(w) ? 2 : /^[가-힣]{3,}$/.test(w) && [w.slice(0, 2), w.slice(-2)].some(p => x.includes(p)) ? 1 : 0), kinds.some(k => own.includes(k)) ? 1 : 0);
  };
  const memo = new Map();

  const look = title => {
    const t = nfkc(title), p = same(title);
    const why = [];
    const add = (kind, level, say) => why.push({ kind, level, say });

    if (!okContract && isContract(t)) add('contract', 3, '통신사 약정이 붙은 상품이에요');
    const part = !okPart && isPart(t);
    if (part) add('part', 3, '한쪽만 파는 상품이에요');

    // 사은품이 붙은 세트면 앞에 적힌 본품만 보고 무엇인지 정한다.
    const front = C.headOf(t);
    const kindOf = x => { try { return contract ? AIID.verdict(contract, { title: x }).reasons.map(r => (r.kind === 'product-type' && /모델$/.test(r.label) ? 'model-line' : String(r.kind || ''))) : []; } catch (_) { return []; } };
    const strange = list2 => list2.includes('type') || list2.includes('product-type');
    // «버즈3» 에 «버즈3 FE» 처럼 같은 물건의 다른 모델도 product-type 으로 적힌다.
    let reasons = kindOf(p);
    const gift = front !== t && strange(reasons) && (!want || want.is(front)) && !strange(kindOf(same(front)));
    if (gift) reasons = reasons.filter(k => k !== 'type' && k !== 'product-type');
    const mine = !want || want.is(title);
    // «농심 신라면» 을 «신라면 120g» 으로만 적은 글. 앞에 다른 말이 있으면 다른 회사 것이다 («아이프리 미니 모자 스타일러»).
    const byLine = !mine && !want.model && !!line && flat(t.replace(/^\s*(?:[[(][^\])]*[\])]\s*)+/, '')).startsWith(flat(line)) && !C.madeFor([line], t);
    const body = front !== t && (!want || want.is(front)) ? front : t;
    const own = C.kindsOf(gift ? C.plain(front) : p);
    const apart = kinds.length > 0 && own.length > 0 && !kinds.some(k => own.includes(k) || p.includes(k));
    const also = apart && kinds.some(k => ALSO[k] && ALSO[k].test(p));
    const thing = wantsSpare && spareKinds.length ? !spareKinds.some(re => re.test(t)) : (!also && (reasons.includes('type') || reasons.includes('product-type') || apart))
      || (wantsSpare && last && onlyFor(last, p)) || (!wantsSpare && (isSpare(body, name) || onlyFor(noun, p) || otherSort(name, t)))
      // 이름도 종류도 겹치지 않으면(아이폰을 찾는데 면봉) 대신 보여 줄 만한 것도 아니다.
      || (!mine && model && !wantsSpare && (kinds.length > 0 || device) && reasons.includes('family'));
    if (thing && !part) add('thing', 3, '다른 물건이에요');
    else if (also) add('kind?', 1);
    const upgrade = !loose && model && C.extraGrade(name, p);
    if (mine && line && !lineSeen) add('line?', 1);
    if (byLine) add('maker?', 1, `「${want.by}」${closed(want.by) ? '이' : '가'} 적혀 있지 않아요`);
    if (named && !device && !ASKS_MIXED.test(text) && (MIXED.test(t) || (count && WITH_MORE.test(t)))) add('mixed', 2, '여러 상품이 섞인 세트예요');
    if (TRADE.test(t)) add('trade', 1);
    if (devices.length) {
      // 케이스·필름은 기종을 고르는 화면에서 고르게 하고 상품 이름에는 적지 않는 일이 많다 — 다른 기종이 적혀 있을 때만 아니라고 한다.
      const theirs = devicesIn(t);
      const right = mine && !(graded && reasons.includes('variant')) && (!upgrade || manyModels(t));
      if (theirs.length && !theirs.some(d => devices.includes(d))) add('model', 3, '다른 기기용이에요');
      else if (model && !right && devices.some(d => d.exact.test(t))) add('model', 3, '다른 기종용이에요');
      else if (!theirs.length || (model && !right)) add('model?', 1);
    } else if (!mine && chip && !CHIP.test(t) && flat(t).includes(family)) add('chip?', 1);
    else if (!mine && !byLine) add('model', 3, want.model ? '다른 모델이에요' : '다른 회사 제품이에요');
    else if (longer(p)) add('model', 3, '다른 모델이에요');
    else if (makerSeen && !want.maker(t)) add('model', 3, '다른 회사 제품이에요');
    else if (lineSeen && !C.lineIn(line, t)) add('model', 3, '다른 제품이에요');
    else if (gradeSeen && C.lacksGrade(name, t)) add('model', 3, '다른 모델이에요');
    else if (upgrade || (graded && reasons.includes('variant')) || (model && !whole && reasons.includes('model-compatibility'))) add('model', 3, '다른 모델이에요');

    if (sizes.length) {
      const gap = C.optionGap(name, p);
      const has = C.sizesIn(p);
      if (gap === 2) {
        const kind = (sizes.find(([k]) => has.some(x => x[0] === k)) || sizes[0])[0];
        add('size', 2, `${subject(SIZE_NAME[kind] || '크기')} ${be(C.sizeText(p, kind))}`);
      } else if (gap === 1) add('size?', 1);
    }
    if (count) {
      const gap = C.countGap(name, p);
      if (gap) add(gap === 2 ? 'count' : 'count?', gap, gap === 2 ? be(C.countText(p).text) : undefined);
    }
    if (colours.length) {
      const has = [...C.coloursOf(p)];
      if (has.length && !has.some(x => colours.includes(x))) add('colour', 2, `색이 ${be(colorLabel(has[0]))}`);
      else if (!has.length) add('colour?', 1);
    }
    const used = okUsed ? null : usedMark(t);
    if (used) add(used.unclear ? 'used?' : 'used', used.unclear ? 1 : 2, used.say);

    const rank = why.reduce((m, w) => Math.max(m, w.level), 0);
    return { rank, level: LEVELS[rank], why, has: k => why.some(w => w.kind === k) };
  };

  return {
    named, model, akin, line: (want && want.line) || '', label: want ? want.label : name, want, spare: wantsSpare,
    chip: chip.toUpperCase(),
    device: devices.length ? ((DEVICE_NAME.exec(name) || [''])[0] || devices[0].name).trim() : '',
    size: sizes.length ? { name: SIZE_NAME[sizes[0][0]] || '크기', label: C.sizeText(name, sizes[0][0]) } : null,
    count: count ? count.text : '',
    colour: colours.length ? colorLabel(colours[0]) : '',
    of: title => { const k = String(title || ''); if (!memo.has(k)) memo.set(k, look(k)); return memo.get(k); }
  };
}

/**
 * 찾은 것이 통째로 엉뚱한가 («체중계» 를 찾았는데 강아지 간식·세탁세제). 검색어의 어떤 조각도 어느 상품 이름에 없을 때만.
 * 상품 하나씩은 보지 않는다 — «운동화» 를 찾으면 «런닝화» 가, «향수» 를 찾으면 «오 드 퍼퓸» 이 나온다.
 */
function unrelated(query, titles) {
  const asked = C.sameName(C.coreQuery(C.plain(query))), list = (titles || []).map(t => C.sameName(C.plain(t)));
  const words = asked.split(/\s+/).map(flat).filter(w => w.length > 1 && !/^\d/.test(w));
  if (list.length < 3 || !words.some(w => w.length > 2) || words.some(w => /[^가-힣]/.test(w))) return false;
  // 영어로만 적힌 이름은 한글 조각으로 견줄 수 없고(«에어팟» 과 «AirPods»), «갤럭시 A17» 은 «핸드폰» 이라고 적지 않아도 핸드폰이다.
  const kinds = C.kindsOf(asked), count = (t, re) => (t.match(re) || []).length;
  if (list.some(t => count(t, /[a-z]/gi) > count(t, /[가-힣]/g) || C.kindsOf(t).some(k => kinds.includes(k)))) return false;
  const pieces = words.flatMap(w => (w.length > 2 ? [w.slice(0, 2), w.slice(-2)] : [w]));
  return !list.some(t => { const x = flat(t); return pieces.some(p => x.includes(p)); });
}

/* ── 보여 줄 상품 고르기 ───────────────────────────────────────── */

const median = list => { const s = list.slice().sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };

/**
 * 찾은 상품에서 답에 쓸 것만 남긴다. 물어본 그대로인 것 → 안 적힌 것이 있는 것 → 가까운 것 순서로, 앞의 것이 있으면 뒤의 것은 보이지 않는다.
 * 모델이 볼 수 없는 상품은 고를 수도 없다.
 *
 * @param {Array} items
 * @param {object} M  matcher
 * @param {{fits?:(it)=>boolean, price?:(it)=>number}} o  fits = 예산에 맞나
 * @returns {{state:'found'|'near'|'other'|'over'|'none', items:Array, beyond:Array, far:Array, near:boolean}}
 *   found 물어본 것이 있다 · near 색·용량·상태가 다른 것뿐 · other 다른 모델이나 다른 회사 것뿐 · none 보여 줄 것이 없다
 *   over  물어본 것이 있지만 예산 밖이다 (items = 예산 안의 다른 것)
 *   beyond 예산 밖에 있는, 물어본 것과 맞는 상품 · far 예산 밖에 있는, 색·용량·상태가 다른 상품 · near items 가 색·용량·상태만 다른 것인가
 */
function sift(items, M, o) {
  const fits = (o && o.fits) || (() => true);
  const price = (o && o.price) || (() => 0);
  let rows = (items || []).filter(Boolean).map(it => ({ it, m: M.of(it.title), p: price(it) }));
  // 같은 모델인데 값이 다른 것들의 3분의 1도 안 되면 이름에 안 적힌 부속이거나 약정이다 («Mac mini M4 SSD 512GB» 는 갈아 끼우는 SSD 다).
  if (M.model && !M.spare) {
    const worth = rows.filter(r => r.m.rank < 2 && r.p > 0).map(r => r.p);
    const mid = worth.length > 2 ? median(worth) : 0;
    // 둘뿐이면 어느 쪽이 이상한지 알기 어려워, 네 배 넘게 차이 날 때만 싼 쪽을 뺀다.
    const floor = mid ? mid / 3 : worth.length === 2 ? Math.max(...worth) / 4 : 0;
    if (floor) rows = rows.filter(r => !(r.m.rank < 2 && r.p > 0 && r.p < floor));
  }
  const junk = r => r.m.has('thing') || r.m.has('part') || r.m.has('contract');
  const at = (rank, ok) => rows.filter(r => !junk(r) && r.m.rank === rank && fits(r.it) === ok).map(r => r.it);
  const same = at(0, true), maybe = at(1, true);
  // 상품 하나를 콕 집었으면 그 상품만, 종류로 물었으면 고를 수 있게 셋은 있어야 한다.
  const found = same.length >= (M.spare ? 3 : M.model ? 1 : M.line ? 2 : 3) ? same : same.concat(maybe);
  const beyond = at(0, false).concat(at(1, false)), far = at(2, false);
  if (found.length) return { state: 'found', items: found, beyond, far, near: false };
  const near = at(2, true), other = at(3, true).map(it => [M.akin(it.title), it]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).map(x => x[1]);
  const state = beyond.length && M.named ? 'over' : near.length ? 'near' : other.length ? 'other' : 'none';
  return { state, items: near.length ? near : other, beyond, far, near: near.length > 0 };
}

/* ── 먼저 밝힐 말 ──────────────────────────────────────────────── */

/** 물어봤는데 상품 이름에 없는 것 — [이름, 물어본 값]. */
const unwritten = (M, r) => [r.has('maker?') && ['회사 이름', M.want.by], r.has('chip?') && ['칩', M.chip], r.has('size?') && M.size && [M.size.name, M.size.label], r.has('count?') && ['개수', M.count], r.has('colour?') && ['색', M.colour]].filter(Boolean);

/** 상품 이름에 적혀 있지 않은 것 — 결론 바로 뒤에 붙인다. 없으면 ''. */
function notice(M, title) {
  const r = M.of(title);
  if (r.rank > 1) return '';
  const out = [], gone = unwritten(M, r).filter(x => x[1]);
  if (gone.length) out.push(`상품 이름에 ${subject(gone.map(x => x[0]).join(', '))} 적혀 있지 않아요. ${gone.map(x => x[1]).join('·')}인지 확인하고 사세요.`);
  if (r.has('trade')) out.push('사업자만 살 수 있는 상품이에요.');
  if (r.has('line?')) out.push(`상품 이름에 「${M.line}」${closed(M.line) ? '이' : '가'} 적혀 있지 않아요. 맞는 상품인지 확인하고 사세요.`);
  if (r.has('model?')) out.push(`상품 이름에 기종이 적혀 있지 않아요. ${M.device}용이 있는지 확인하고 사세요.`);
  if (r.has('used?')) out.push('새 제품인지 적혀 있지 않아요. 중고일 수 있으니 확인하고 사세요.');
  return out.join('\n');
}

/** 안 적힌 것을 목록 한 줄에 붙이는 말 («색이 적혀 있지 않아요»). 없으면 ''. */
function unclear(M, title) {
  const r = M.of(title);
  const what = unwritten(M, r).map(x => x[0]);
  if (what.length) return `${subject(what.join(', '))} 적혀 있지 않아요`;
  if (r.has('trade')) return '사업자만 살 수 있어요';
  return r.has('line?') ? `「${M.line}」${closed(M.line) ? '이' : '가'} 적혀 있지 않아요` : r.has('model?') ? '기종이 적혀 있지 않아요' : r.has('used?') ? '새 제품인지 적혀 있지 않아요' : '';
}

/** 이 상품이 물어본 것과 어떻게 다른지 («색이 실버예요 · 중고로 보여요»). 같으면 ''. */
function differs(M, title) {
  const r = M.of(title);
  return r.why.filter(w => w.say && r.rank > 0 && (w.level === r.rank || w.kind === 'maker?')).map(w => w.say).filter((s, i, a) => a.indexOf(s) === i).slice(0, 2).join(' · ');
}

/** 글에 그 다른 점(«중고예요 · 색이 실버예요»)이 적혀 있나. */
const tells = (text, what) => String(what || '').split(' · ').every(w => flat(text).includes(flat(w).replace(/^(?:색|용량|메모리|무게|크기|단계)[이가]/, '').replace(/(?:로보여요|된제품이에요|제품이에요|이에요|예요)$/, '')));

/** 무엇이 없는지 — «「갤럭시 S25」 새 제품» · «화이트 상품». items = 대신 보여 줄 상품들 (색만 다르면 색만 말한다). */
function lacking(M, items) {
  const rows = (items || []).map(it => M.of(it.title));
  const only = kind => rows.length > 0 && rows.every(r => r.rank === 2 && r.why.filter(w => w.level === 2).every(w => w.kind === kind));
  if (only('used')) return M.named ? `「${M.label}」 새 제품` : '새 제품';
  if (M.named || !(M.size || M.count || M.colour)) return `「${M.label}」 상품`;
  return `${[only('colour') ? '' : M.size && M.size.label, only('colour') ? '' : M.count, only('size') || only('count') ? '' : M.colour].filter(Boolean).join(' ')} 상품`;
}

/* ── 모델 문장에서 근거 없는 말 ────────────────────────────────── */

/** 확인하라거나, 모른다거나, 고르는 법을 말하는 문장. */
const HEDGED = /확인|아니|않|없|못|다르|다른|다를|일\s*수\s*(?:도\s*)?있|수도\s*있|인지|는지|(?:이|라|다|하|시)면|보다|대신|일반적|보통|대체로|흔히/;
const FITS_ASK = /(?:찾으시는|찾으신|찾던|원하시는|원하신|말씀하신|요청하신|물어보신|질문하신)[^.!?\n]{0,24}(?:맞|같|입니다|이에요|예요|제품이)|(?:조건|요청|질문)[에과][^.!?\n]{0,8}(?:맞|일치|부합)|정확히\s*(?:맞|일치)/;
const STEADY = /(?:가격|값|시세|기록|흐름|추이|추세)[^.!?\n]{0,16}(?:안정|꾸준|일정)|(?:안정적인|꾸준한)\s*(?:가격|값|시세|흐름)/;
const POPULAR = /(?:많이|잘|제일|가장)\s*(?:팔리|팔린|찾는|나가)|인기\s*(?:가|도|를|있|많|상품|제품|모델|순위|1위)|베스트\s*셀러|판매(?:량|\s*순위|\s*1위)|입소문|(?:후기|리뷰|평점|평가|평이|만족도)[^.!?\n]{0,12}(?:좋|높|많|우수|훌륭|만점)|검증된/;
/** «지금 할인 중이에요» · «특가예요» — 평소보다 싸다는 기록이 있을 때만. 남의 말을 옮긴 «할인이라고 하지만» 이나 «할인 행사가 있을 때 사세요» 는 아니다. */
const ON_SALE = /(?:할인|세일|특가|핫\s*딜|행사)\s*(?:중(?!이?면|일\s*때)|하는(?!\s*(?:때|날|시기|기간|곳|데))|하고\s*있|된(?!다면)|가\s*(?:이에요|예요|입니다|로|에)|상품|제품|이(?:에요|며|고)|예요|입니다|로\s*나)|(?:싸게|저렴하게)\s*(?:나온|나왔|풀린|풀렸)/;
const GENUINE = /정품(?:이라|이에요|입니다|이며|이고|으로)|공식\s*(?:판매|인증|스토어)|무상\s*(?:수리|보증)/;
const SAYS_NEW_TALK = /새\s*(?:제품|상품|것)|신품|미개봉/;
const HEALS = /(?:아토피|여드름|비염|천식|탈모|알레르기|습진|불면|통증|디스크|관절)[^.!?\n]{0,12}(?:좋|완화|개선|치료|예방|효과|도움|안전|안심)/;
const NEGATES = /아니|않|없|못|모르|어렵|어려/;
/** 그 말을 정말 했나 — 곧바로 «않아요 · 없어요 · 모르겠어요» 로 이어지면 주장이 아니다. */
const claims = (re, s) => { const m = re.exec(s); return !!m && !NEGATES.test(s.slice(m.index, m.index + m[0].length + 16)); };

/**
 * 모델이 쓴 문장 하나에 근거 없는 말이 있나. 있으면 까닭(기록용), 없으면 ''.
 * @param {string} s
 * @param {object|null} about  그 문장이 말하는 상품 줄 (name · title · timing). 모르면 null
 * @param {object|null} M
 */
function unfounded(s, about, M) {
  const AIID = require('./_aiidentity');
  // 상품 이름 속의 낱말은 주장이 아니다.
  let said = nfkc(s).replace(/「[^」]*」/g, ' ');
  if (about && about.name) said = said.split(nfkc(about.name)).join(' ');
  const title = nfkc(about && about.title);
  const softened = HEDGED.test(said);
  if (claims(POPULAR, said)) return 'UNVERIFIED_POPULAR';
  if (HEALS.test(said) && !softened) return 'UNVERIFIED_EFFECT';
  if (!about) return '';
  if (claims(STEADY, said) && !(about.timing && about.timing.call === 'flat')) return 'UNVERIFIED_STEADY';
  if (softened) return '';
  if (claims(ON_SALE, said) && !/라고|라지만|라는|다는/.test(said) && !(about.timing && about.timing.call === 'low')) return 'UNVERIFIED_SALE';
  if (GENUINE.test(said) && !/정품|공식/.test(title)) return 'UNVERIFIED_GENUINE';
  if (SAYS_NEW_TALK.test(said) && usedMark(title)) return 'UNVERIFIED_NEW';
  if (M && M.of(title).rank > 0 && FITS_ASK.test(said)) return 'UNVERIFIED_FIT';
  const claimed = [...C.coloursOf(C.plain(said))];
  if (claimed.length) {
    const has = C.coloursOf(C.plain(title));
    if (!claimed.some(x => has.has(x))) return 'UNVERIFIED_COLOUR';
  }
  return '';
}

/** «요즘 제일 잘 팔리는 거» — 우리는 판매 순위를 모른다. */
const asksPopular = q => /(?:많이|잘|제일)\s*(?:팔리|팔린|나가)|판매\s*(?:순위|량|1\s*위)|베스트\s*셀러|인기\s*(?:순위|1\s*위)|(?:제일|가장)\s*인기/.test(nfkc(q));
/** 순위를 모른다고 되풀이하는 문장 — 첫 줄에서 이미 말했다. */
const repeatsUnranked = s => /판매(?:량|\s*순위)|인기|많이\s*팔|잘\s*팔/.test(s) && NEGATES.test(s);

module.exports = {
  matcher, unrelated, sift, asksUsed, usedMark, isPart, notice, unclear, differs, tells, lacking, unfounded, asksPopular, repeatsUnranked, be,
  _internal: { isContract, isSpare, onlyFor, RANGE }
};
