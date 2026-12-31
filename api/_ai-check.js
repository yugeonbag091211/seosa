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
const { modelMatch } = require('./_ai-model-match');
const { otherGoods } = require('./_ai-goods');
const { traitsOf, wearOf, isWear } = require('./_ai-traits');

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
/** 이어폰 한쪽을 찾는 말 («에어팟 프로3 한쪽만 살 수 있어?»). 한쪽만 끼워도 되는 이어폰을 찾는 말(«한쪽만 써도 되는» · «한쪽 귀에»)은 아니다. */
const WANTS_EAR = /(?:한\s*(?:쪽|짝)|(?:왼|오른)\s*쪽)(?!\s*(?:만|씩|은|이|에|에만|으로|으로만)?\s*(?:귀|끼|껴|꽂|써|쓰|쓸|사용|착용|들리|들려|안\s*들|안\s*나|소리|모드|번갈))|낱개|(?<![가-힣])유닛/;
const EAR_SIDE = /(?:한\s*(?:쪽|짝)|(?:왼|오른)\s*쪽|낱개|(?<![가-힣])유닛)(?:만|씩|으로|로)?|(?:본체\s*)?충전\s*케이스|본체\s*(?:충전기|케이스)?|단품|철가루\s*스티커\s*(?:포함|증정)?/g;

/** 본품에 끼우거나 갈아 끼우는 물건. «호환» 과 함께 적혀 있을 때만 본다 («다이슨 V15 호환 물걸레 헤드»). */
const SPARE = /헤드(?!\s*[폰셋]|라이트|레스)|필터|먼지\s*봉투|더스트백|브러[시쉬]|면도날|날망|칫솔모|소모품|부품|키트|스틱\s*캡|커버|케이스|스킨|필름|스트랩|(?<!(?:미|스마트|고무)\s?)밴드(?!\s*(?:형|기저귀))|거치대|리모컨|걸레|이어\s*(?:패드|쿠션|팁)|빨대|뚜껑|리필|충전기|케이블|어댑터|악세(?:서|사)리|액세서리|하우징|삼각대|셀카봉/;
/** «3사 호환» 은 어느 통신사 유심이든 된다는 말이다. */
const madeToFit = title => /호환/.test(nfkc(title).replace(/(?:3\s*사|통신사|sk[tb]?|kt|lg\s*u?\+?|유플러스|유심)[\s·,/]*(?:모두\s*)?호환\S*/gi, ' '));
/** 본품 이름을 달고 파는 부품 («M4 맥 미니 스토리지 업그레이드»). */
const UPGRADE = /스토리지\s*업그레이드|교체용|(?:시계|워치)\s*줄|(?:펜촉|(?:sd|tf|메모리)\s*카드)(?!\s*(?:(?:\d+\s*(?:개|gb|기가)|[a-z]{2,4})\s*)?(?:포함|증정|동봉|내장|슬롯|리더))/i;
/** «Watch Band for Apple Watch» */
const MADE_FOR = /(?<![a-z])(?:bands?|straps?|cases?|covers?|protectors?|chargers?|cables?|(?:ear\s*)?tips?|filters?|replacements?|stands?|holders?)(?![a-z])[^,]{0,30}(?<![a-z])(?:for|compatible)(?![a-z])/i;
/** 우리말은 맨 뒤에 적은 것이 파는 물건이다 («ZenBook VivoBook 전용 충전기» · «코드제로 A9 슬림 헤드»). 본품에 얹어 파는 글(+)은 아니다. */
const ENDS_SPARE = /(?:충전기|어댑터|아답터|키\s*스킨|(?:렌즈|액정|화면)\s*프로텍터|(?:슬림|모터|바닥|침구|틈새|카펫|소프트|롤러)\s*헤드)(?:\s*\d+\s*(?:개|세트))?$|^\S*키\s?스킨\s/;
const endsSpare = (title, name) => { const front = nfkc(title).split(',')[0].trim(); return !/[+&]|포함|증정/.test(front) && ENDS_SPARE.test(front) && !ENDS_SPARE.test(nfkc(name || '').trim()); };
/**
 * 그 기기와 함께 쓰는 물건 — [찾는 기기, 맨 뒤에 적힌 물건]. 기기 이름이 들어 있어도 파는 것은 맨 뒤에 적은 것이다
 * («LG 노트북 그램 호환 무소음 블루투스 마우스» · «노트북 공책» · «삼성 냉장고 RM80 물통 파이프»). 가장 싼 것을 물으면 이런 것이 먼저 나왔다.
 */
const BESIDE = [
  [/노트북|태블릿|아이패드|갤럭시\s*탭|휴대폰|스마트폰|아이폰/, /(?:마우스|허브|(?:도킹|도크)\s*스테이션|도크|리더기|젠더|컨버터|동글|리시버|이어폰|이어셋|헤드셋|(?<!쿼드\s?|듀얼\s?|스테레오\s?|내장\s?)스피커|장갑|터치\s*펜|스타일러스(?:\s*펜)?|방수팩|삼각대|공책|플래시\s*드라이브|충전\s*패드|모니터|범퍼|메신저\s*백|\d+\s*매(?:입)?)$/],
  [/^(?:tv|모니터)$/m, /(?:리모컨|tv\s*독|스피커|사운드바|셋톱\s*박스|허브|안테나|거실장)$/i],
  [/카메라/, /(?:삼각대|모터|스트랩|메모리\s*카드|가방)$/],
  [/냉장고|세탁기|건조기|정수기|청정기|청소기|에어컨|제습기|가습기|세척기|밥솥|커피\s*머신|프라이어|전자레인지|인덕션|비데/, /(?:호스|파이프|스쿱|세제|시트|망|먼지통|물통|정리함|정리대|(?:정리|수납)\s*용기|수납(?:함|통|박스)?|트레이|양념통|받침대|선반|종이\s*호일|노즐|바퀴|손잡이|패킹|자석|청소기\s*배터리)$/]
];
/** 집에 놓는 큰 기기는 «호환» 이라고 적지 않는다 — 적혀 있으면 거기에 맞는 물건이다. 앱이나 스피커와 이어진다는 말은 뺀다. */
const FITS_HOME = title => madeToFit(nfkc(title).replace(/(?:앱|어플|구글\s*(?:홈|어시스턴트)?|알렉사|시리|스마트\s*싱스|홈\s*킷|와이파이|wi-?fi|블루투스)[\s·,/]*호환\S*/gi, ' '));
const TAIL_NOISE = /^(?:세트|단품|\S*정품|신상|모음|방수|(?:프리미엄|일반|기본|표준|고급)형|\d+(?:종|개)|(?:울트라|프로|플러스|맥스|미니|에어|\d+세대|[^가-힣])*)$/;
/** 이름 맨 뒤에 적힌 딸린 물건. 시계의 «알루미늄 케이스» 와 이어폰의 «충전 케이스» 는 본품의 일부다. */
const ENDS_PART = /(?:(?<!(?:알루미늄|티타늄|스테인리스|충전)\s?)케이스|커버|필름|파우치|슬리브|거치대|받침대|스트랩|충전기|케이블|어댑터|아답[터타]|필터|봉투|걸레|칫솔모|리필모|면도날|날망|리모컨|브러[시쉬]|스킨|이어\s?패드|이어\s?팁|스티커|홀더|부품|소모품|강화\s?유리|방수팩)(?:\s*(?:\d+\s*)?(?:p|매|매입|개|개입|종|세트))?$/i;
const tailOf = title => {
  const words = nfkc(title).split(',')[0].replace(/(?:\s*[[(][^\])]*[\])])+\s*$/, '').trim().split(/\s+/);
  while (words.length > 1 && !/\d매/.test(words[words.length - 1]) && (TAIL_NOISE.test(words[words.length - 1]) || C.coloursOf(words[words.length - 1]).size || C.sizesIn(words[words.length - 1]).length)) words.pop();
  return words.join(' ');
};
const endsPart = title => !/[+&]|포함|증정|사은품/.test(nfkc(title).split(',')[0].replace(/[[(][^\])]*[\])]/g, ' ')) && ENDS_PART.test(tailOf(title));
/** 휴대폰 뒷면 카메라에 붙이는 것 («갤럭시 S26 울트라 카메라 창문 보호 자석»). */
const CAMERA_SIDE = /카메라\s*(?:보호|창문|필름|(?:렌즈\s*)?(?:보호|커버|필름|강화|글[라래]스))/;
/** 앞에 먼저 적힌 것이 파는 물건이다 («도킹 스테이션 … 노트북맥북» · «메신저백 크로스백 에코 캔버스 노트북»). */
const BEFORE_HOST = /^(?:(?!노트북|맥북|그램|태블릿|아이패드|갤럭시|휴대폰|핸드폰|스마트폰|아이폰).)*?(?:허브|도킹\s*스테이션|플래시\s*드라이브|(?:메신저|크로스)\s*백|공책|바인더|마우스|보조\s*배터리|충전기|모니터|장갑|방수팩|범퍼|리모컨|이어폰|헤드셋)/;
/** 기기 이름 바로 뒤에 붙은 것이 파는 물건이다 («스마트폰 방수팩 힙색 휴대폰»). */
const HOST_SIDE = /(?:노트북|태블릿|휴대폰|핸드폰|스마트폰|아이폰)\s*(?:용\s*)?(?:마우스|허브|공책|메모리|장갑|방수팩|거치대|받침대|파우치|가방|백팩|삼각대|터치\s*펜)/;
/** 그런 물건을 찾는 말인가 («노트북 가방» · «스마트폰 장갑»). 그때는 이 규칙을 쓰지 않는다. */
const ASKS_BESIDE = new RegExp(BESIDE.map(([, side]) => side.source.replace(/\$$/, '')).concat('가방', '백팩', '파우치', '메모리', '바인더', '크로스\\s*백', '보조\\s*배터리', '충전기').join('|'), 'i');
/** 화면에 붙이는 필름을 필름이라고 적지 않은 글 («맥북에어13 ARAG 고화질 저반사 1매 외부3종»). */
const SHEETS = /(?=.*\d\s*매(?:입)?(?![가-힣]))(?=.*(?:저반사|고화질|지문|강화|보호|투명|외부))/;
/** 물건이 아니라 상담이나 수리를 파는 글. */
const SERVICE = /구매\s*상담|견적(?:을|\s*문의|\s*상담)|출장\s*수리|수리\s*(?:서비스|접수|문의)|데이터\s*복구/;
function besideOf(title, kinds, name) {
  const at = (kinds.length ? kinds : [String(name || '')]).join('\n'), row = BESIDE.findIndex(([host]) => host.test(at));
  if (row < 0 || ASKS_BESIDE.test(nfkc(name))) return false;
  const front = nfkc(title).split(',')[0].replace(/(?:\s*[[(][^\])]*[\])])+\s*$/, '').trim();
  if (SERVICE.test(front)) return true;
  const alone = front.split('+')[0].replace(/^\s*(?:[[(][^\])]*[\])]\s*)+/, '');
  if (row === 0 && !/증정|포함|사은품/.test(front) && ([BEFORE_HOST, HOST_SIDE, SHEETS].some(re => re.test(alone)) || ENDS_PART.test(tailOf(alone)))) return true;
  if (/[+&]|포함|증정|사은품/.test(front) || (row === 1 && /\d\s*인치|uhd|fhd|[oq]led/i.test(front))) return false;
  if (row === 3 && (FITS_HOME(front) || /교체\s*키트/.test(front))) return true;
  if (row === 2 && CAMERA_SIDE.test(front)) return true;
  const m = BESIDE[row][1].exec(tailOf(front));
  return !!m && !C.kindsOf(m[0]).some(k => kinds.includes(k));
}
/** 옵션 자리에 적힌 부속 («코드제로 A9S, 배터리 단품» · «비스포크 제트, 먼지봉투 10매»). «배터리 2개» 는 본품에 딸려 오는 것일 수 있다. */
const OPTION_SPARE = /^[^,+]*,\s*(?:(?!포함|증정)[^\s,]+\s+){0,2}(?:배터리|먼지\s*(?:봉투|주머니)|더스트\s*백|필터|리모컨|충전기|어댑터|아답터|(?:물\s*)?걸레|브러[시쉬]|칫솔모|면도날)\s*(?:단품|리필|(?:\d+\s*(?:매입?|장|p|개입)))(?=\s*(?:,|$))/i;
const isSpare = (title, name) => MADE_FOR.test(title) || OPTION_SPARE.test(title) || (UPGRADE.test(title.replace(/[([]\s*\+[^)\]]*[)\]]/g, ' ')) && !UPGRADE.test(name || '')) || madeToFit(title) && (SPARE.test(title) || /호환\s*용?\s*(?:$|[,\])])/.test(nfkc(title).trim()));

/* 액세서리를 찾는 질문 («아이폰 17 케이스» · «다이슨 필터») — 그때는 그것이 본품이고, 어느 기기 것인지를 본다. */
/**
 * 서로 바꿔 부르는 액세서리끼리 — asks 찾는 말, has 상품 이름에 적힌 말(없으면 같다), turn 바로 뒤에 오면 다른 물건이 되는 말.
 * «풀커버 필름» 은 커버가 아니고, «배터리 충전기» 는 배터리가 아니라 충전기다. 파우치를 찾는데 딱딱한 케이스는 아니다.
 */
const BAND = '(?<!(?:미|스마트|고무)\\s?)밴드(?!\\s*(?:형|기저귀))';
const SPARE_KINDS = [
  { asks: /충전\s*(?:거치대|스탠드|도크|독|크래들)/, has: /충전|차저|차징|charg/i },
  { asks: /충전기|어댑터|아답터/, has: /충전기|어댑터|아답터|충전\s*(?:독|도크|스탠드|거치대|패드)|차저|charger/i, turn: /커버|케이스|파우치|스티커|스킨|보호|정리/ },
  { asks: /필름|강화\s*유리|글[라래]스|보호\s*유리/ },
  { asks: /케이스|(?<!풀\s?)커버|범퍼/, has: /케이스|(?<!풀\s?)커버|범퍼|파우치/, bag: true },
  { asks: new RegExp('스트랩|' + BAND + '|루프(?!탑)'), has: new RegExp('스트랩|' + BAND + '|루프|(?:시[계곗]|워치)\\s*줄|브레이슬[릿렛]'), turn: /연결\s*(?:핀|고리|잭|대|부품)|핀(?![가-힣])|공구|커넥터|키퍼/ },
  { asks: /이어\s*(?:팁|캡|패드|쿠션)/, turn: /케이스|홀더|청소|클리너|파우치/ },
  { asks: /거치대|스탠드|받침|홀더|마운트|모니터\s*암/ },
  { asks: /케이블|연결선/, turn: /정리|보호|홀더|클립|커버|타이|파우치|케이스/ },
  { asks: /가방|백팩|슬리브/, has: /가방|백팩|슬리브|파우치/, bag: true },
  { asks: /파우치/, has: /파우치|슬리브|가방|(?:여행|휴대|수납|캐리|운반)\S*\s*케이스/, bag: true },
  { asks: /칫솔모|리필모/, has: /칫솔모|리필모|(?:칫솔|브러[시쉬])\s*(?:헤드|리필)/, turn: /케이스|커버|캡|거치대|홀더|살균|건조/ },
  { asks: /면도날|날망|면도망/, has: /면도(?:기\s*)?날|날망|면도망|쉐이버\s*헤드/, turn: /세정|세척|커버|캡|클리너|윤활|오일/ },
  { asks: /필터/, turn: /청소(?!\s*기)|세척|커버|하우징|홀더|뚜껑|캡|렌치|클리너/ },
  { asks: /먼지\s*(?:봉투|주머니)|더스트\s*백/, turn: /홀더|브라[켓킷]|거치대|커버|프레임|플랩|커넥터/ },
  // «배터리 커버 · 충전캡 · 뚜껑» 은 배터리가 아니다. «로봇청소기 물걸레» 는 갈아 끼우는 걸레다.
  { asks: /(?<!보조\s?)배터리(?!식|형)/, has: /^(?!.*(?:뚜껑|충전\s*캡|배터리\s*(?:커버|캡|도어|덮개|케이스))).*(?:배터리|battery)/i, turn: /충전(?!식|형|지)|차저|케이스|홀더|그립|테스터|어댑터|아답터/ },
  { asks: /걸레(?:\s*(?:패드|포|천|리필|세트))?$/, has: /걸레|모프|패드/ },
  { asks: /(?<!샤워\s?)헤드(?!\s*(?:폰|셋|라이트|레스|램프|랜턴|스파|앤|밴드))/, has: /헤드|롤러|브러[시쉬]/, turn: /커버|거치대|홀더|보관/ }
].map(x => ({ asks: x.asks, has: x.has || x.asks, turn: new RegExp('^\\s*(?:(?:전용|휴대용|보호|교체용|듀얼|트리플|급속|고속|멀티|여행용|호환)\\s*)*(?:(?:보관|정리|수납)\\s*(?:' + (x.bag ? '함|박스' : '함|통|케이스|가방|박스|파우치') + ')' + (x.turn ? '|' + x.turn.source : '') + ')') }));
/** 함께 넣어 파는 글 («배터리 2개 + 충전기 세트»). */
const TOGETHER = /[+&]|세트|포함|증정|일체형|패키지|동봉|(?<![가-힣])및(?![가-힣])/;
/** 찾는 부속 이름 바로 뒤에 다른 물건이 적혀 있나 — 우리말은 맨 뒤에 적은 것이 파는 물건이다 («듀얼 배터리 충전기» · «칫솔모 보관 케이스»). */
function turnsInto(kind, title) {
  const front = title.split(',')[0], hit = [...front.matchAll(new RegExp(kind.asks.source, 'g'))].pop();
  return !!hit && !TOGETHER.test(front) && kind.turn.test(front.slice(hit.index + hit[0].length));
}
/** 화면이 아닌 곳에 붙이는 필름 («카메라 렌즈 필름» · «매직키보드 외부 보호필름» · «힌지 필름»). 화면 필름을 찾는 말에는 맞지 않는다. */
const ELSEWHERE = /(?:카메라|렌즈)\s*(?:렌즈|전용|용|보호|강화|필름|커버|글[라래]스|풀\s?커버)|후면|뒷면|측면|힌지|키보드|키스킨|트랙패드|터치패드|외부\s*(?:보호|필름)|카본\s*스킨|스킨\s*필름/;
const ON_SCREEN = /액정|전면|앞면|화면|디스플레이|스크린/;
const filmElsewhere = title => {
  const front = title.split(',')[0], film = /필름|강화\s*유리|글[라래]스|보호\s*유리/, text = film.test(front) ? front : title;
  return ELSEWHERE.test(text) && !ON_SCREEN.test(text) && !text.split(/[+&]|(?<![가-힣])및(?![가-힣])/).some(x => film.test(x) && !ELSEWHERE.test(x));
};
const DEVICES = [['애플워치', '애플\\s*워치|apple\\s*watch'], ['갤럭시워치', '갤럭시\\s*워치|galaxy\\s*watch'], ['버즈', '버즈|buds'], ['에어팟', '에어팟|airpods'], ['아이폰', '아이폰|iphone'], ['아이패드', '아이패드|ipad'],
  ['갤럭시탭', '갤럭시\\s*탭|galaxy\\s*tab'], ['맥북', '맥북|macbook'], ['스위치', '닌텐도|nintendo'], ['플레이스테이션', 'ps\\s?[45]|플스|플레이스테이션|playstation'], ['미밴드', '미\\s*밴드|샤오미[^,]{0,6}스마트\\s*밴드|mi\\s*band'], ['갤럭시핏', '갤럭시\\s*핏|galaxy\\s*fit'],
  ['갤럭시', '갤럭시(?!\\s*(?:워치|버즈|탭|북|핏|링))|galaxy(?!\\s*(?:watch|buds|tab|book|fit|ring))']]
  .map(([name, re]) => ({ name, is: new RegExp(re, 'i'), exact: new RegExp(`(?:${re})[^,]{0,16}?(?:(?<![\\d.+]|in)\\d{1,4}(?![\\d.+]|\\s*(?:in|h(?![a-z])|mm|cm|w(?![a-z])|d(?![a-z])|매|종|개|장|p(?![a-z])|도|단|중|color|컬러))|프로|맥스|울트라|플러스|미니)`, 'i') }));
const devicesIn = text => DEVICES.filter(d => d.is.test(text));
/** 찾는 부속 하나 — 우리말은 뒤에 적은 것이 찾는 물건이다 («케이블 충전기» 는 충전기). «케이스랑 필름» 처럼 둘을 함께 찾으면 둘 다 본다. */
const BOTH = /(?:케이스|커버|필름|스트랩|충전기|케이블|거치대|파우치|이어팁|필터|배터리|먼지봉투|걸레)(?:이?랑|하고|와|과|\s*(?:및|[+,&/]))\s*\S/;
function spareKindsOf(asked, says) {
  const hits = SPARE_KINDS.map(kind => ({ kind, at: [...asked.matchAll(new RegExp(kind.asks.source, 'g'))].pop() })).filter(x => x.at).map(x => ({ kind: x.kind, end: x.at.index + x.at[0].length, long: x.at[0].length }));
  if (hits.length < 2 || BOTH.test(says)) return hits.map(x => x.kind);
  return [hits.sort((a, b) => b.end - a.end || b.long - a.long)[0].kind];
}
/** «아이폰 17 프로 맥세이프 케이스» → «아이폰 17 프로». */
const DEVICE_NAME = /(?:애플\s*워치|미\s*밴드|갤럭시\s*(?:워치|버즈|탭|북|핏)|아이폰|아이패드|에어팟|버즈|갤럭시|맥북|닌텐도\s*스위치|스위치|ps\s?[45]|플스)(?:\s*(?:[a-z]{0,2}\d+[a-z+]*(?:\s*세대|\s*인치)?|z?\s*(?:플립|폴드)|프로|맥스|울트라|플러스|미니|에어|라이트|엣지|fe|se)(?![가-힣]))*/i;
/** 여러 기종에 함께 쓰는 물건인가 («케이스 14 15 16 17 프로»). */
const manyModels = title => new Set(title.match(/(?<![\d.])\d{2}(?![\d.]|\s*(?:w|mm|cm|인치|종|개|매|p))/gi) || []).size > 1;

/** 번호와 바로 뒤의 등급을 한 이름으로 («25» + «+» → «25+»). */
const spell = (num, grade) => { const g = String(grade || '').trim(); return num + (g.startsWith('+') ? '' : ' ') + g; };
/**
 * 물어본 번호마다 다른 등급이 붙어 있나.
 * @returns {''|'other'|string}  «S11 울트라 S10 FE 플러스» 에 S11 은 없다(other). «14 15 16 17 프로» 의 17 은 묶음의 끝이라 모른다 — 붙은 말(«프로»)을 돌려준다.
 */
function gradedAs(name, title) {
  const key = (/\d+/.exec(name) || [''])[0], run = new RegExp('^' + GRADE_RUN, 'i');
  const at = key ? [...title.matchAll(new RegExp(`(?<![\\d.])${key}(?![\\d.])`, 'g'))].map(m => ({ grade: run.exec(title.slice(m.index + key.length))[0], end: /\d\s*[\s/,·]\s*$/.test(title.slice(0, m.index)) })) : [];
  if (!at.length || !at.every(x => C.extraGrade(name, spell(key, x.grade)))) return '';
  const last = at.find(x => x.end);
  return last ? last.grade.trim() : 'other';
}
/** «아이패드 케이스 에어 프로 미니» — 번호 없이 계열만 나란히 적은 글. 물어본 계열이 그 안에 있으면 기종을 고르는 화면이 따로 있다. */
const FAMILIES = [['에어', 'air'], ['프로', 'pro'], ['미니', 'mini'], ['네오', 'neo']];
const FAMILY_RUN = /(?:에어|프로|미니|네오|air|pro|mini|neo)(?:\s*[\s/,·]\s*(?:에어|프로|미니|네오|air|pro|mini|neo))+(?![a-z가-힣\d])/i;
function listsFamily(name, title) {
  const own = FAMILIES.find(names => names.some(n => flat(name).includes(n))), run = /아이패드|맥북/.test(name) && !/\d\s*(?:세대|인치)|m\d/i.test(title) ? FAMILY_RUN.exec(title) : null;
  return !!own && !!run && own.some(n => flat(run[0]).includes(n));
}
/** 쉼표 뒤는 실제로 사는 옵션이다 — «V7 V8 V15 호환 헤드, V7·V8 용» 은 V15 용이 아니다. */
function optionElse(name, title) {
  const [, head, num] = /(?<![a-z0-9가-힣])([a-z]{1,3}|[가-힣]{2,6}?)\s?(\d{1,4})(?![\d.]|\s*(?:인치|형|mm|cm|gb|tb|mah|w|세대|개|매|p(?![a-z])|인용|단|종|년))/i.exec(name) || [];
  const option = title.split(',').slice(1).join(',');
  if (!num || !option) return false;
  const first = new RegExp('(?:프로|에어|맥스|미니|pro|air|max|mini)\\s*' + num, 'i').test(name), run = new RegExp('^' + GRADE_RUN, 'i');
  const hits = [...option.matchAll(new RegExp(`(?<![a-z0-9가-힣])${head}\\s?((?:\\d{1,4}\\s?[/·~&]\\s?(?:${head}\\s?)?)*\\d{1,4})(?![\\d.]|\\s*(?:인치|mm|cm|gb|tb|mah|w(?![a-z])|개|매|p(?![a-z])))`, 'gi'))]
    .flatMap(m => { const list = m[1].match(/\d+/g), grade = run.exec(option.slice(m.index + m[0].length))[0]; return /~/.test(m[1]) && Number(list[0]) <= num && num <= Number(list[list.length - 1]) ? [[num, '']] : list.map((n, i) => [n, i === list.length - 1 ? grade : '']); });
  return hits.length > 0 && !hits.some(([n, grade]) => n === num && !C.extraGrade(name, spell(n, grade)) && (first || !C.lacksGrade(name, spell(n, grade))));
}
/** 번호 뒤에 이어 적은 등급들 («프로 맥스» · «+»). */
const GRADE_RUN = '(?:\\s*(?:프로|플러스|울트라|맥스|미니|에어|엣지|라이트|클래식|fe|pro|plus|ultra|max|mini|air|edge|lite|classic|\\+))*';
/** 케이스 하나에 여러 기종을 적은 글 — 기종마다 잘라, 물어본 기종이 그 안에 있는지 본다 («S25 / S25+ / S25 울트라 케이스» · «17/에어/프로 케이스»). */
function listsModel(name, title) {
  const key = (/\d+/.exec(name) || [''])[0], first = /(?:프로|에어|맥스|pro|air|max)\s*\d/i.test(name);
  if (!key) return false;
  // «버즈 프로2» 의 2 는 프로의 번호다 — 버즈2 가 아니다. «16 프로 17» 의 17 은 따로 적은 기종이다.
  const at = [...title.matchAll(new RegExp(`(?<![\\d.])${key}(?![\\d.])`, 'g'))].map(m => m.index).filter(i => first || key > 9 || !/(?:프로|플러스|울트라|맥스|미니|에어|엣지|pro|plus|ultra|max|mini|air|edge)\s*$/i.test(title.slice(0, i)));
  if (!at.length) return false;
  // 번호가 한 번뿐이면 «9 8» · «8/플러스» 처럼 이어 적었을 때만 묶음으로 본다.
  if (at.length < 2 && !new RegExp(`\\d(?:\\s*세대)?(?:\\s*\\([^)]*\\))?\\s*[\\s/,·]\\s*(?:[가-힣]{2,4}\\s?|[a-z]{1,3})?${key}(?!\\d)|(?<!\\d)${key}\\s*(?:[/·|]|\\s\\d{1,2}(?!\\d|\\s*(?:mm|cm|인치|w|세대|개|매)))`, 'i').test(title)) return false;
  const run = new RegExp('^' + GRADE_RUN, 'i');
  return at.some((from, i) => title.slice(from + key.length, at[i + 1]).split(/\s*[/,·|]\s*/).some((part, j) => {
    const grade = run.exec(part)[0];
    return (!j || !!grade) && !C.extraGrade(name, spell(key, grade)) && !C.lacksGrade(name, first ? title : spell(key, grade));
  }));
}
/** 기기 이름 없이 «태블릿 파우치» 라고만 적은 글 — 맥북 파우치를 찾는 말에는 맞지 않는다. */
const FORMS = { 폰: /(?:휴대|핸드|스마트)\s*폰|폰\s*케이스/, 태블릿: /태블릿/, 노트북: /노트북|랩[탑톱]/, 이어폰: /이어폰|이어버드/, 시계: /스마트\s*워치|시계/, 게임기: /게임기|게임패드|컨트롤러/ };
const FORM_OF = { 아이폰: '폰', 갤럭시: '폰', 아이패드: '태블릿', 갤럭시탭: '태블릿', 맥북: '노트북', 스위치: '게임기', 플레이스테이션: '게임기', 버즈: '이어폰', 에어팟: '이어폰', 애플워치: '시계', 갤럭시워치: '시계', 갤럭시핏: '시계', 미밴드: '시계' };
/** 기종을 묶어 적은 글 («S26 시리즈 케이스») — 물어본 기종이 있는지 확인하고 사야 한다. */
const ANY_MODEL = /시리즈|전\s*(?:기종|모델)|기종\s*(?:선택|모음)/;

/** 찾는 물건이 «○○용 소금» · «○○ 파우치» 처럼 쓰는 곳으로만 적혀 있나. */
function onlyFor(noun, title) {
  if (!noun || noun.length < 2) return false;
  // «모니터암 거치대» 는 모니터암이다.
  const hits = flat(title).replace(/모니터암거치대/g, '모니터암').split(flat(noun)).slice(1);
  // «네스프레소 캡슐 커피 호환» 은 네스프레소에 맞는 캡슐 커피다 — 커피가 아닌 것이 아니다.
  const supply = /^(?:커피|캡슐|잉크|토너)$/.test(noun);
  return hits.length > 0 && hits.every(rest => !(supply && /^호환/.test(rest)) && /^(?:프로|맥스|미니|에어|울트라|플러스|\d세대)*(?:용(?!량|기|품)|전용|호환|(?:사용|세탁)가능|(?:시트(?!러스)|자석(?!축|스위치|식|내장)|필터(?!교체|내장|알림|청소|수명|관리|프리)|세탁망|망(?:미니|소형|대형|세트|\d|$)|호스|세제|세척(?:제|솔|액|티슈|포)|세정(?:제|액)|클리너(?!기)|공책|메모리|장갑|방수팩|먼지통|파우치|케이스|커버|거치대|보관함|수납함|받침대|리모컨|브라[켓킷]|거실장|다이(?![가-힣]))(?!포함|증정|세트|일체|형(?![광상태])))/.test(rest));
}

/** 사전에 없는 물건 — 줄이 다르면 다른 물건이다 («로션» 을 찾는데 크림). */
const SORTS = [/(?:커피|에스프레소)\s*(?:머신|메이커)|(?:전|반)자동/, /캡슐(?!\s*(?:커피\s*)?(?:머신|메이커|증정|포함|세트|세제|세탁))|원두(?!\s*(?:증정|포함))|드립\s*백|커피\s*믹스/, /[선썬]\s*(?:크림|스틱|블[록럭]|세럼|앰플|로션|쿠션)|자외선\s*차단|spf/i, /로션/, /크림/, /샴푸/, /린스|컨디셔너|트리트먼트/, /바디\s*워시|바디\s*클렌저/, /세럼|에센스|앰플/, /토너/, /클렌징/, /치약/, /치실/, /세탁\s*세제/, /섬유\s*유연제/, /주방\s*세제/, /텀블러/, /보온병/, /접시|플레이트/, /(?:다용도|국|면|시리얼|샐러드)\s*볼|공기(?!청정|압)|대접|홈\s*세트/];
/** 이름은 다르지만 찾던 물건일 수 있는 것 — 앞의 것을 찾는데 뒤의 말만 적혀 있을 때. 딱 맞는 것이 모자랄 때만 보여 준다. */
const ALSO = { 가방: /백팩|캐리어/, 백팩: /가방/, 캐리어: /여행(?:용)?\s*가방/, 신발: /운동화/, 운동화: /신발/, 스피커: /사운드바/, 카메라: /액션캠/ };
function otherSort(name, title) {
  // «커피머신 추천 캡슐로» 는 기계를, «커피머신 캡슐» 은 캡슐을 찾는 말이라 둘 다 둔다.
  if (SORTS[0].test(name) && SORTS[1].test(name)) return false;
  const last = String(name).split(/\s+/).filter(w => !/\d/.test(w)).pop() || '';
  const own = SORTS.find(re => re.test(last));
  return !!own && !own.test(title) && SORTS.some(re => re !== own && re.test(title));
}

/** «무풍 갤러리 스탠드 에어컨» · «에어브러시 드라이기» — 부속 이름이 앞에 붙어도 맨 뒤에 적힌 것이 그 물건이다. */
function endsWithBody(noun, title) {
  const s = String(title || '').split(',')[0], at = noun ? s.lastIndexOf(noun) : -1;
  return at > 0 && noun.length > 1 && C.hasPart(s.slice(0, at)) && s.slice(at + noun.length).split(/[\s()[\]/]+/).every(w => !/[가-힣]/.test(w) || C.sizesIn(w).length > 0 || C.coloursOf(w).size > 0 || /(?:형|용|식|신형|정품|세트|\d+[가-힣]{1,2})$/.test(w) && !SPARE.test(w));
}
/** 본품 이름 뒤에 덧붙는 말 («김치냉장고 221L 방문설치» · «식기세척기 14인용»). */
const AFTER_BODY = /^(?:(?:방문|고객직접|기본|무료|전국\S*|자가|셀프)\s*설치\S*|무료배송|국내배송|신형|신상|신제품|최신\S*|정품|국내정품|단품|\d+(?:등급|도어|인용|구|세대|단|종|년형?|개|p|w|인치|대)|\S*(?:형|(?<!전)용)|(?:화이트|블랙|그레이|실버)\S*)$/i;
/** 이 말이 있으면 본품 이름으로 끝나도 부속이나 다른 물건이다. */
const NOT_BODY = /호환|교체|부품|부속|리필|스티커|(?<![가-힣])용(?![가-힣])|헤드(?!\s*(?:폰|셋|라이트|레스))|(?:국내|국외|해외|외국)?도서|중고\s*도서|\bbook\b/i;
/** 두 글자 이름은 다른 물건의 끝과 겹친다 («발받침대» 는 침대가 아니다). */
const TAIL_OTHER = [[/침대$/, /받침대$/], [/의자$/, /받침의자$|접이식의자다리/], [/건조기$/, /(?:젖병|식기|음식물?|신발|손|핸드|머리|우산|과일|식품)\S*\s*건조기$/]];
/**
 * 부속 이름이 섞여 있어도 맨 뒤(또는 + 앞)에 적힌 것이 찾는 물건 그 자체인가
 * («삼성전자 김치플러스 뚜껑형 김치냉장고 221L 방문설치» · «필터내장형 식기세척기 14인용» · «인스탁스 미니12 즉석카메라+필름»).
 * 기존 사전은 이름에 부속 낱말이 있으면 본품도 부속으로 보고 뺐다.
 */
function isBody(noun, title) {
  // 덤으로 붙은 것은 떼고 본다. «BLDC+25W 듀얼모터» 의 + 는 덤이 아니다.
  const t = nfkc(title).replace(/[([]\s*\+[^)\]]*[)\]]/g, ' ').replace(/(?<=[가-힣)\]\s])\+(?=\s*[가-힣])[^,]*/g, ' ');
  if (!noun || noun.length < 2 || NOT_BODY.test(t) || FITS_HOME(t)) return false;
  const names = { tv: ['tv', '티비', '텔레비전'], 스마트폰: ['스마트폰', '휴대폰', '핸드폰'], 이어폰: ['이어폰', '이어버드'] }[noun.toLowerCase()] || [noun.toLowerCase()];
  const front = t.split(',')[0].replace(/[([{][^)\]}]*[)\]}]/g, ' ').trim(), parts = front.split('/').map(x => x.trim().split(/\s+/)).filter(x => x.length > 2);
  // «트라이스/대웅모닝컴 … 공기청정기/생활가전 공기청정기» — 빗금 뒤의 짧은 말은 진열 분류다.
  return [front.split(/\s+/), ...(parts.length > 1 || /\//.test(front) ? parts : [])].some(words => bodyWords(noun, names, words));
}
function bodyWords(noun, names, words) {
  let codes = 0;
  for (; words.length; words.pop()) {
    const w = words[words.length - 1].toLowerCase();
    if (names.some(n => w.endsWith(n))) break;
    if (/[가-힣]/.test(w) || C.sizesIn(w).length) { if (!AFTER_BODY.test(w) && !C.sizesIn(w).length && !C.coloursOf(w).size && !C.countsIn(w).length) return false; }
    else if (/[a-z]/i.test(w) && /\d/.test(w)) codes++;
  }
  if (!words.length || codes > 2) return false;
  const head = words.join(' ');
  if (TAIL_OTHER.some(([re, other]) => re.test(noun) && other.test(head))) return false;
  // 다른 기기 이름이 함께 있으면 그 기기의 부속이다 («삼성 정품 냉장고 정수 필터 정수기»).
  return C.kindsOf(head).every(k => names.some(n => k.includes(n) || n.includes(k)) || head.toLowerCase().endsWith(k));
}
const WHOSE = /^(?:강아지|고양이|반려\S*|애견|애묘|아기|아이|유아|어린이|신생아|초등\S*|중학생|고등학생|대학생|학생|남자|여자|남성|여성|엄마|아빠|부모님|할머니|할아버지|친구|선물|제품|상품|물건|용품|것|거|추천)(?:이야|야|이에요|예요|이고|입니다|인데|용|이|가|한테|에게)?$/;
/** 찾는 말의 물건 이름 («로봇청소기» → 청소기 · «메모리폼 베개» → 베개). */
const bodyNoun = query => {
  const name = C.sameName(C.coreQuery(C.plain(query))), last = C.kindsOf(name).find(k => name.toLowerCase().endsWith(k));
  if (last) return last;
  const w = name.split(/\s+/).pop() || '';
  return !GADGET.test(name) && /^[가-힣]{2,}$/.test(w) && !/^(?:프로|에어|맥스|미니|플러스|울트라|라이트|엣지|세트|정품|추천|신형)$/.test(w) && !SPARE.test(w) ? w : '';
};

/** 갈아 끼우거나 씌우는 물건을 찾는 말인가 («오랄비 칫솔모» · «아이폰 17 케이스»). */
const asksSpare = q => spareKindsOf(C.compound(C.sameName(C.coreQuery(C.plain(q)))), String(q || '')).length > 0;

/** 물어본 기능이 없다고 적은 글 («노이즈캔슬링 미지원 헤드셋» · «방수 불가»). */
const feature = s => nfkc(s).toLowerCase().replace(/노이즈\s*캔슬링?|노캔|(?<![a-z])anc(?![a-z])|noise[\s-]*cancel[a-z]*/g, '노이즈캔슬링');
const without = w => new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(?:기능\\s*)?(?:은|는|이|가)?\\s*(미\\s*지원|비\\s*지원|지원\\s*(?:안|불가|x)|안\\s*(?:됨|되는)|불가|없음|없는|미\\s*포함|미\\s*탑재)');
/**
 * 없을수록 좋은 것 — «전기장판 전자파 적은거» 에 «전자파 없는 전기장판» 을 «전자파 없는 상품이에요» 라며 뒤로 보냈다 (실제 GPT 시험 2026-12-29).
 * 사전에 없는 것도 «냄새 덜 나는» · «소음 걱정 없는» 처럼 물었으면 그렇게 읽는다.
 */
const UNWANTED = /^(?:전자파|소음|잡음|진동|(?:미세)?먼지|냄새|잡내|누린내|비린내|악취|기름|설탕|당|당분|당류|보풀|자극|통증|곰팡이|세균|벌레|모기|진드기|땀|연기|그을음|유해\S*|환경호르몬|형광\S*|방부제|첨가물|나트륨|중금속|농약|정전기|끈적임|번짐|얼룩|물때|누수|발열|이물감|부작용|알레르기|알러지|눌어붙\S*|털빠짐|주름|층간소음|스트레스|부담|걱정)$/;
const lessOf = (w, text) => UNWANTED.test(w) || new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(?:이|가|은|는|을|를|도|나는|나)?\\s*(?:적|낮|덜|안\\s|없|걱정|차단|방지|제거|안심|줄여|줄이|예방|최소|빠지지)').test(text);
/** 에어팟 4 는 노이즈캔슬링이 되는 것과 안 되는 것(일반형)을 따로 팔고, 값도 다르다. */
const PODS4 = /(?:에어팟|airpods)\s*4/i;
const BASIC = /일반\s*(?:형|버전|모델)|기본\s*(?:형|버전|모델)/;
const ASKS_BASIC = /일반|기본|노이즈\s*캔슬링?\S*\s*(?:없|안|말고|빼|제외)|노캔\S*\s*(?:없|안|말고|빼|제외)/;

/** 사는 값이 아니라 한 달 요금이 적힌 글 («공기청정기 렌탈 45,900원»). 빌려 쓰려는 것이 아니면 값도 최저가도 아니다. */
const RENTAL = /렌탈|렌털|구독(?!자)|(?<![가-힣])(?:대여|렌트(?!겐|카))|월\s*[\d,]+\s*원|의무\s*사용/;
const isRental = title => RENTAL.test(nfkc(title));
const ASKS_RENTAL = /렌탈|렌털|렌트|대여|구독|빌리|빌려|월\s*(?:요금|납)/;
/** 여러 상품을 섞어 묶은 것 («신라면5+안성탕면5+너구리5» · «각 12캔»). */
const MIXED = /혼합(?!\s*(?:색|곡|잡곡|견과|수지))|골고루|각\s*\d+\s*(?:캔|개|봉|입|병|팩)|멀티\s*라면|(?:[가-힣][가-힣 ]{1,14}\d{1,2}\s*(?:입|봉|개)?\s*\+\s*){2}/;
const ASKS_MIXED = /혼합|골고루|모음|세트|종류|멀티/;
/** «2L 12병 + 500ml 20병» — 물어본 것 말고 다른 것이 더 들어 있어 값이 다르다. */
const WITH_MORE = /\d\s*(?:개|병|캔|입|봉|팩|롤)\s*\+\s*[^+,]{0,14}?\d+\s*(?:ml|l|g|kg|개|병|캔|입|봉|팩|롤)(?![a-z])/i;
/** 종류로만 물었을 때는 크기가 다른 것이 더 든 묶음만 본다 («휴지 30롤 + 10롤» 은 같은 휴지다). */
const WITH_OTHER_SIZE = /\d\s*(?:개|병|캔|입|봉|팩|롤)\s*\+\s*[^+,]{0,14}?\d+\s*(?:ml|l|g|kg)(?![a-z])/i;
/** 김치냉장고와 냉장고는 다른 물건이다. */
const KIMCHI = /김치\s*(?:냉장고|플러스|톡톡|간(?![가-힣]))|딤채/;
const TRADE = /사업자\s*(?:대상|전용|회원|만|인증)/;

/** 애플 칩 — 상품 이름에 빼고 «Apple 2024 맥미니» 처럼 해만 적기도 한다. */
const CHIP = /(?<![a-z0-9])(?:m[1-9]|a[12]\d)(?![a-z0-9])/i;

/* ── 말끝 ──────────────────────────────────────────────────────── */

const closed = w => { const c = String(w).slice(-1).charCodeAt(0); return c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 > 0 : /\d(?:[km]?g|pa)$|0$/i.test(w); };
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
 * 답에서 부르는 이름 — 질문에 적은 그대로 («아이패드 미니 7세대» 를 «7세대» 라고 부르지 않는다).
 * 모델이 고른 검색어에 없는 말(«손해야»)은 떼고, 그래도 길면 모델 이름만 부른다.
 */
function calledBy(text, label, searched) {
  const words = C.coreQuery(text).split(/\s+/).filter(Boolean), q = flat(searched), own = flat(label);
  const kept = q ? words.filter(w => q.includes(flat(w)) || own.includes(flat(w))) : words, s = kept.join(' ');
  return (kept.length <= (q ? 7 : 4) && s.length <= 36 && flat(s).length > own.length ? s : label).replace(/(\d)\s?(gb|tb)(?![a-z])/gi, (m, n, unit) => n + unit.toUpperCase());
}

/*
 * «네스프레소 호환 캡슐 커피머신» — «호환» 이 적혀 있어도 찾는 것은 머신이다. 호환 부품으로 읽어 캡슐만 권했다 (실제 GPT 시험 2026-12-29).
 * 어느 캡슐에 맞는지는 떼어 놓고 «캡슐 커피머신» 으로 견준 다음, 맞는 캡슐인지 따로 본다.
 */
const POD_SYSTEMS = [['네스프레소', /네스프레소|nespresso/i], ['돌체구스토', /돌체\s*구스토|dolce\s*gusto/i], ['일리', /(?<![가-힣])일리(?![가-힣])|(?<![a-z])illy(?![a-z])/i]];
const podSystem = (...said) => { const t = nfkc(said.filter(Boolean).join(' ')); return /호환.{0,12}머신/.test(t) && (POD_SYSTEMS.find(([, re]) => re.test(t)) || null); };
function podMatcher([system, is], target, titles, o) {
  const bare = t => nfkc(t).replace(/(?:(?:네스프레소|돌체\s*구스토|일리)\s*)?(?:캡슐\s*)?호환\s*용?(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  const says = C.coreQuery(C.plain((o && o.name) || target)), M = matcher(bare(target), (titles || []).map(bare), Object.assign({}, o, { want: null, name: bare((o && o.name) || target), searched: '' }));
  const memo = new Map(), look = title => {
    const r = M.of(bare(title)), theirs = POD_SYSTEMS.filter(([, re]) => re.test(nfkc(title))).map(x => x[0]);
    // 캡슐만 적고 머신이라고 적지 않은 것은 캡슐이다 (색까지 말하면 물건 이름이 끝에 오지 않아 놓쳤다).
    const only = /캡슐/.test(title) && !/머신|메이커|브루어|machine/i.test(title);
    const more = only ? { kind: 'thing', level: 3, say: '다른 물건이에요' } : !is.test(nfkc(title)) && (theirs.length ? { kind: 'kind', level: 2, say: `${theirs[0]} 캡슐용이에요` } : { kind: 'trait?', level: 1, say: `${system} 호환` });
    if (!more) return r;
    const why = r.why.concat(more), rank = Math.max(r.rank, more.level);
    return { rank, level: LEVELS[rank], why, sure: r.sure, has: k => why.some(w => w.kind === k) };
  };
  return Object.assign({}, M, {
    label: says, called: says, akin: title => M.akin(bare(title)), read: w => is.test(w) || /^(?:캡슐|호환)/.test(w) || M.read(w),
    of: title => { const k = String(title || ''); if (!memo.has(k)) memo.set(k, look(k)); return memo.get(k); }
  });
}

/*
 * «에어팟 프로3 한쪽만 살수있어?» — 한쪽만 파는 115,000원짜리가 있었는데 «다른 물건» 으로 보고 못 찾았다고 했다 (실제 GPT 시험 2026-12-29).
 * 한쪽이라는 말을 떼어 놓고 어느 이어폰인지 견준 다음, 한쪽만 파는 글인지 따로 본다. 양쪽이 든 상품은 가까운 것으로만 남긴다.
 */
const wantsEar = (...said) => { const t = C.positiveOf(nfkc(said.filter(Boolean).join(' '))); return EARBUD.test(t) && WANTS_EAR.test(t); };
function earMatcher(target, titles, o) {
  const bare = t => nfkc(t).replace(EAR_SIDE, ' ').replace(/\s+/g, ' ').trim(), said = nfkc(`${(o && o.name) || ''} ${target}`);
  const side = /왼\s*쪽/.test(said) === /오른\s*쪽/.test(said) ? '' : /왼\s*쪽/.test(said) ? '왼쪽' : '오른쪽', word = side || '한쪽';
  const rest = Object.assign({}, o, { name: bare((o && o.name) || target), searched: bare((o && o.searched) || '') });
  delete rest.want;
  const M = matcher(bare(target), (titles || []).map(bare), rest);
  const memo = new Map(), look = title => {
    const r = M.of(bare(title)), t = nfkc(title), left = /왼\s*쪽|좌\s*측|left/i.test(t), right = /오른\s*쪽|우\s*측|right/i.test(t);
    const more = !isPart(t) ? { kind: 'count', level: 2, say: '양쪽이 함께 든 상품이에요' }
      : side && left !== right && (side === '왼쪽') !== left ? { kind: 'count', level: 2, say: `${left ? '왼쪽' : '오른쪽'}이에요` } : side && !left && !right ? { kind: 'count?', level: 1 } : null;
    if (!more) return r;
    const why = r.why.concat(more), rank = Math.max(r.rank, more.level);
    return { rank, level: LEVELS[rank], why, sure: r.sure, has: k => why.some(w => w.kind === k) };
  };
  return Object.assign({}, M, {
    label: `${M.label} ${word}`, called: `${M.called} ${word}`, count: word, akin: title => M.akin(bare(title)), read: w => /^(?:한쪽|한짝|왼쪽|오른쪽|낱개|유닛|단품)/.test(w) || M.read(w),
    of: title => { const k = String(title || ''); if (!memo.has(k)) memo.set(k, look(k)); return memo.get(k); }
  });
}

/**
 * 물어본 것 하나를 읽어, 상품마다 맞는지 보는 함수를 돌려준다.
 * @param {string} target  물어본 상품 (옵션만 바꿔 물었으면 앞에서 이야기한 이름까지 이은 것)
 * @param {string[]} titles  이번에 찾은 상품 이름들
 * @param {{want?:object|null, used?:boolean, name?:string, other?:boolean, searched?:string, heard?:string}} o  searched = 모델이 고른 검색어(계획을 받았을 때만), heard = 손님이 한 말 그대로 («100kg까지 견디는» 은 target 에서 빠질 수 있다), want = C.wanted 결과(이미 읽었으면), used = 중고도 괜찮은가, name = 말이 길 때 상품 이름만 (C.aim),
 *   other = 앞 상품과 다른 것을 찾는 말이라 물건의 종류만 본다 («비슷한 거»)
 * @returns {{named:boolean, model:boolean, label:string, of:(title:string)=>{level:string, rank:number, why:Array<{kind:string, level:number, say?:string}>, has:(kind:string)=>boolean}}}
 *   named = 브랜드나 모델을 말했다, model = 상품 하나를 콕 집었다 («갤럭시 S25» · «에어팟 프로»)
 */
function matcher(target, titles, o) {
  const system = podSystem(target, o && o.name);
  if (system) return podMatcher(system, target, titles, o);
  if (!(o && o.other) && wantsEar(target, o && o.name)) return earMatcher(target, titles, o);
  const AIID = require('./_aiidentity');
  const { colorLabel } = require('./_identitycore');
  const list = (titles || []).map(t => String(t || ''));
  // 빼 달라는 말은 찾는 말이 아니다 («통신사 약정 말고 자급제» · «한쪽만 파는 거 말고»).
  const text = nfkc(target), says = C.positiveOf(text);
  const name = C.coreQuery(C.plain((o && o.name) || text)), read = C.reader(name);
  // 물건 이름은 한 이름으로 읽는다 («티비» · «텔레비전» · «TV»).
  const asked = C.sameName(name), core = C.compound(asked);
  // «스탠드 에어컨» 을 찾으면 상품 이름의 «스탠드» 는 부속이 아니다.
  const mark = asked.split(/\s+/).filter(w => core !== asked && !core.split(/\s+/).includes(w)), marks = mark.length ? new RegExp(mark.join('|'), 'g') : null;
  const same = title => { const s = C.sameName(read(title)); return marks ? s.replace(marks, ' ') : s; };
  const other = !!(o && o.other);
  const want = other ? null : o && 'want' in o ? o.want : C.wanted(text, list, o && o.name);
  const okUsed = !!(o && o.used) || asksUsed(text);
  let contract = null;
  try { if (name) contract = AIID.buildContract({ query: core, userText: core, titles: list.map(same) }); } catch (_) { /* 식별 없이 */ }
  const device = GADGET.test(name);
  // «에어팟 프로» · «맥북 에어» 는 숫자가 없어도 상품 하나다.
  const whole = WHOLE_LINE.test(text);
  const graded = device && !whole && !other && !C.aside(text) && !!(contract && contract.variants && contract.variants.size);
  const model = !!(want && want.model) || graded;
  const colours = other ? [] : [...C.coloursOf(name)];
  const region = other || REGIONS_COMPARED.test(says) ? '' : regionOf(says);
  // «27인치 이상» 은 아래만, «1kg 이하» 는 위만 정한 말이다. 글자로는 하나로 정한 크기 같아도 뜻을 못 읽은 말(«보다» · «~»)이면 맞춰 보지 않는다.
  const limits = other ? [] : C.limitsIn(text);
  // 옷과 신발의 치수 («운동화 260» · «XL 패딩»). «260mm» 는 신발의 길이가 아니라 치수다.
  const wear = other ? null : wearOf(asked, list), worn = w => !!wear && isWear(w, `${wear.kind} ${asked}`);
  const sizes = (other || (!limits.length && RANGE.test(text)) ? [] : limits.map(l => [l.kind, l.v]).concat(C.sizesIn(name).filter(([k]) => !limits.some(l => l.kind === k)))).filter(([k]) => !wear || k !== '길이');
  const kinds = C.kindsOf(name);
  // «아이폰 17 케이스» · «공기청정기 필터» 를 찾는 말이면 그것이 본품이다.
  const wantsSpare = !!(contract && contract.wantsAccessory) || SPARE.test(core) || /호환|부품/.test(says);
  const okPart = asksPart(says) || wantsSpare;
  const spareKinds = spareKindsOf(core, says);
  const devices = wantsSpare ? devicesIn(name) : [];
  // «맥세이프 케이스» · «기계식 키보드» — 상품 이름에 없으면 적혀 있지 않다고 밝히고, 다른 종류가 적혀 있으면(두부 모래에 벤토나이트) 다른 것으로 본다.
  const traits = other ? [] : traitsOf(wantsSpare ? SPARE_KINDS.reduce((s, k) => s.replace(new RegExp(k.asks.source, 'g'), ' '), core) : asked, list, {
    spare: wantsSpare, small: !device && !(want && want.model),
    skip: w => worn(w) || devicesIn(w).length > 0 || C.isName(w) || (!!want && [want.by, want.line].some(x => x && flat(x).includes(flat(w)))) || C.coloursOf(w).size > 0 || (region && regionOf(w) === region), kind: w => C.kindsOf(w).length > 0,
    searched: (o && o.searched) || '', whole: core, said: text, heard: o && o.heard
  });
  // «브라운 시리즈 9» 를 찾으면 «시리즈 9 PRO+» 도 그 상품이다. 전자기기의 프로·울트라는 다른 모델이다.
  const loose = whole || (!device && /시리즈\s*\d/.test(name));
  const okContract = ASKS_CONTRACT.test(says), okRental = ASKS_RENTAL.test(says);
  const features = [...new Set(feature(`${name} ${C.coreQuery(C.plain(says))}`).split(/\s+/))].filter(w => w.length > 1 && !/^\d/.test(w) && !without(w).test(feature(text)) && !lessOf(w, feature(text)));
  const pods = PODS4.test(name) ? (ASKS_BASIC.test(text) ? 'basic' : /노이즈캔슬링/.test(feature(says)) ? 'anc' : '') : '';
  // 그 이름이 다른 상품에는 적혀 있으면, 안 적힌 것은 다른 제품이다. 아무 데도 없으면 모른다고만 한다.
  const line = (want && want.line) || '';
  const lineSeen = !!line && list.some(t => C.lineIn(line, t));
  const gradeSeen = !!want && list.some(t => want.is(t) && !C.lacksGrade(name, t));
  // «R50» 을 찾는데 «R50V», «G304» 를 찾는데 «G304 X» 는 다른 모델이다. «A17LTE» 는 A17 이다.
  const code = ((want && want.model && /(?<![a-z0-9-])[a-z]{1,2}\d{1,3}(?![a-z0-9])/i.exec(name)) || [''])[0];
  const [codeIs, codeMore] = ['(?![a-z0-9])', '(?!lte)[a-z]{1,3}(?![a-z0-9])'].map(end => new RegExp('(?<![a-z0-9])' + code.replace(/(\d)/, '[\\s-]?$1') + end, 'i'));
  const robots = asked.split(/\s+/).filter(w => /^[가-힣]{2,}$/.test(w) && !w.endsWith('봇')).map(w => new RegExp(w + '(\\s*봇)?', 'g'));
  // «로보락 S9» 처럼 뒤에 붙는 말까지가 한 이름이면(«S9 MaxV Ultra») 등급 없이 적은 상품이 하나도 없다 — 다른 모델이라고 하지 않고 확인하라고 한다.
  const plainSeen = !want || !want.model || device || (!wantsSpare && list.some(t => want.is(t) && !C.extraGrade(name, same(t))));
  const longer = t => (!!code && !codeIs.test(t) && codeMore.test(t)) || robots.some(re => { const hits = [...t.matchAll(re)]; return hits.length > 0 && hits.every(m => m[1]); });
  const chip = (want && want.model && CHIP.exec(name) || [''])[0];
  const family = chip && flat(name.replace(CHIP, ' ').split(/\s+/).filter(w => !C.sizesIn(w).length && !C.coloursOf(w).size).join(''));
  const makerSeen = !!(want && want.maker) && list.some(t => want.is(t) && want.maker(t));
  const last = kinds.find(k => asked.endsWith(k)) || '';
  const body2 = bodyNoun(core);
  // 사전에 없는 물건(식기세척기 · 유모차)도 이름으로 읽는다. «선물 아기» 처럼 쓸 사람이나 동물이면 그것은 물건이 아니다.
  const noun = last || (C.PRODUCTS.find(([ko]) => flat(name).includes(ko)) || [''])[0] || (!WHOSE.test(body2) ? body2 : kinds.length === 1 ? kinds[0] : '');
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
    // «1,180ml» 의 쉼표에서 이름을 자르지 않는다.
    const t = C.plainNumber(nfkc(title)), p = same(t);
    const why = [];
    const add = (kind, level, say) => why.push({ kind, level, say });

    if (!okContract && isContract(t)) add('contract', 3, '통신사 약정이 붙은 상품이에요');
    const part = !okPart && isPart(t);
    if (part) add('part', 3, '한쪽만 파는 상품이에요');

    // 사은품이 붙은 세트면 앞에 적힌 본품만 보고 무엇인지 정한다.
    const front = C.headOf(t);
    const kindOf = x => { try { return contract ? AIID.verdict(contract, { title: String(x).replace(/빈\s*크루즈/g, '빈크') }).reasons.map(r => (r.kind === 'product-type' && /모델$/.test(r.label) ? 'model-line' : String(r.kind || ''))) : []; } catch (_) { return []; } };
    const strange = list2 => list2.includes('type') || list2.includes('product-type');
    // «버즈3» 에 «버즈3 FE» 처럼 같은 물건의 다른 모델도 product-type 으로 적힌다.
    let reasons = kindOf(p);
    const gift = front !== t && strange(reasons) && (!want || want.is(front)) && !strange(kindOf(same(front)));
    // 기존 사전은 «컨투어 베개» 를 «투어» 로, 뒤에 «헤드폰» 도 적은 이어폰을 헤드폰으로 본다 — 이름 끝이 찾는 물건이면 그 물건이다.
    if (gift || (!wantsSpare && ((reasons.includes('type') && endsWithBody(last || core.split(/\s+/).pop(), p)) || (strange(reasons) && isBody(last || body2, t))))) reasons = reasons.filter(k => k !== 'type' && k !== 'product-type');
    // 쉼표로 길게 이어 적은 설명과 «LED 조명» 은 파는 물건의 이름이 아니다 — 유리 전기 주전자 셋을 조명과 부속으로 보고 뺐다 (실제 GPT 시험 2026-12-29).
    if (!wantsSpare && kinds.length && strange(reasons)) {
      const bits = t.split(/\s*,\s+/), long = bits.length > 3 && !bits.slice(1).some(b => /이어\s*(?:팁|캡|패드)|케이스|커버|필름|스트랩|충전기|거치대|배터리|칫솔모|면도날|봉투|필터(?!링)/.test(b)), bare = same((long ? bits[0] : t).replace(/(?:led|rgb)\s*(?:백\s*라이트\s*)?조명/gi, ' '));
      if (C.kindsOf(bare).some(k => kinds.includes(k)) && !strange(kindOf(bare))) reasons = reasons.filter(k => k !== 'type' && k !== 'product-type');
    }
    const mine = !want || want.is(title);
    // «농심 신라면» 을 «신라면 120g» 으로만 적은 글. 앞에 다른 말이 있으면 다른 회사 것이다 («아이프리 미니 모자 스타일러»).
    const byLine = !mine && !want.model && !!line && flat(t.replace(/^\s*(?:[[(][^\])]*[\])]\s*)+/, '')).startsWith(flat(line)) && !C.madeFor([line], t);
    const byName = !mine && wantsSpare && !want.model && !!line && C.lineIn(line, t);
    const body = front !== t && (!want || want.is(front)) ? front : t;
    const own = C.kindsOf(gift ? C.plain(front) : p);
    const apart = kinds.length > 0 && own.length > 0 && !kinds.some(k => own.includes(k) || p.includes(k));
    const also = apart && kinds.some(k => ALSO[k] && ALSO[k].test(p));
    const spoken = C.sameName(t);
    // «강화유리 필름 2P + 카메라 필름 세트» — 찾는 물건 이름이 덤으로 붙은 것에만 적혀 있다.
    const early = t.split('+')[0], lateNoun = !wantsSpare && !!noun && early !== t && !flat(early).includes(flat(noun)) && flat(t).includes(flat(noun)) && ENDS_PART.test(tailOf(early));
    const aside = !wantsSpare && besideOf(body, kinds, name), rent = RENTAL.test(t);
    // «제일 싼 자전거» 에 자전거 헬멧, «킥보드» 에 아이 옷 (진짜 검색 결과로 돌린 시험 2026-12-30).
    const goods = wantsSpare ? '' : otherGoods(asked, t, `${text} ${(o && o.heard) || ''}`);
    const thing = wantsSpare && spareKinds.length ? !spareKinds.some(k => k.has.test(spoken) && !turnsInto(k, spoken)) || (spareKinds.length === 1 && /필름/.test(core) && !ELSEWHERE.test(text) && !/카메라|렌즈|스킨|외부/.test(text) && filmElsewhere(spoken)) : (!also && (reasons.includes('type') || reasons.includes('product-type') || apart))
      || (wantsSpare && last && onlyFor(last, p)) || (!wantsSpare && (isSpare(body, name) || ((kinds.length > 0 || (want && want.solo)) && endsSpare(body, name)) || aside || onlyFor(noun, p) || otherSort(name, t) || lateNoun || !!goods))
      // 이름도 종류도 겹치지 않으면(아이폰을 찾는데 면봉) 대신 보여 줄 만한 것도 아니다.
      || (!mine && model && !wantsSpare && (kinds.length > 0 || device) && reasons.includes('family'));
    // 이름에 적힌 대로 딸린 물건이면 짐작이 아니다. 사전만 아니라고 한 것은 본품일 수 있다.
    // «가습기 필터» 를 찾는데 필터라는 말도 없는 가습기는 본품이다 — 필터가 하나도 안 나오자 가습기를 권했다 (GPT 없이 돌린 시험 2026-12-29).
    const told = !!thing && (wantsSpare ? spareKinds.length > 0 && kinds.some(k => own.includes(k)) && !C.hasPart(spoken) && !SPARE_KINDS.some(k => k.has.test(spoken))
      : aside || isSpare(body, name) || endsSpare(body, name) || onlyFor(noun, p) || lateNoun || !!goods || endsPart(t));
    if (thing && !part) add('thing', 3, goods === 'pet' ? '반려동물용이에요' : '다른 물건이에요');
    else if (also) add('kind?', 1);
    if (mine && want && want.fitted && want.fitted(title)) add('fits', 1);
    const upgrade = !loose && model && C.extraGrade(name, p);
    if (mine && line && !lineSeen) add('line?', 1);
    // «에어랩» 은 이름만으로 다이슨 것이지만, «캡슐 보관함» 은 네스프레소에 맞는지 모른다.
    // 처음 보는 회사(«오로라 땅콩»)는 상품 이름을 보고 짐작한 것이라 by 가 없다 — 「undefined」가 적혀 있지 않다고 했다 (고장 시험 2026-12-30).
    const company = want ? want.by || want.who || want.label : '';
    if (byLine || (byName && !C.knownLine(line))) add('maker?', 1, `「${company}」${closed(company) ? '이' : '가'} 적혀 있지 않아요`);
    // «김치냉장고» 를 찾다가 «49만원 이하로는?» 이라고만 하면 앞에서 이은 이름(name)에 김치가 있다.
    if (last === '냉장고' && !wantsSpare && KIMCHI.test(t) !== KIMCHI.test(`${says} ${name}`)) add('kind', 2, KIMCHI.test(t) ? '김치냉장고예요' : '일반 냉장고예요');
    if (!device && !ASKS_MIXED.test(text) && (named ? MIXED.test(t) || (count && WITH_MORE.test(t)) : count && WITH_OTHER_SIZE.test(t))) add('mixed', 2, '여러 상품이 섞인 세트예요');
    if (TRADE.test(t)) add('trade', 1);
    if (rent) add(okRental ? 'rent?' : 'rent', okRental ? 1 : 2, okRental ? undefined : '빌려 쓰는 상품이에요');
    const soldElse = wantsSpare && !!want && want.model && optionElse(name, t);
    if (devices.length) {
      // 케이스·필름은 기종을 고르는 화면에서 고르게 하고 상품 이름에는 적지 않는 일이 많다 — 다른 기종이 적혀 있을 때만 아니라고 한다.
      const theirs = devicesIn(t);
      const as = upgrade && manyModels(t) ? gradedAs(name, t) : '', lists = listsModel(name, t);
      const right = mine && ((!(graded && reasons.includes('variant')) && !reasons.includes('model-compatibility') && (!upgrade || (manyModels(t) && as !== 'other'))) || lists);
      const forms = theirs.length ? [] : Object.keys(FORMS).filter(k => FORMS[k].test(t)), own = devices.map(d => FORM_OF[d.name]);
      if ((theirs.length && !theirs.some(d => devices.includes(d))) || (forms.length && own.every(Boolean) && !forms.some(k => own.includes(k)))) add('model', 3, '다른 기기용이에요');
      else if (soldElse) add('model', 3, '다른 기종용이에요');
      else if (model && !right && devices.some(d => d.exact.test(t)) && !(mine && ANY_MODEL.test(t)) && !listsFamily(name, t)) add('model', 3, '다른 기종용이에요');
      else if (!theirs.length || (model && !right)) add('model?', 1);
      else if (as && !lists) add('grade?', 1, as);
    } else if (!mine && chip && !CHIP.test(t) && flat(t).includes(family)) add('chip?', 1);
    else if (!mine && !byLine && !byName) add('model', 3, want.model ? '다른 모델이에요' : want.solo ? '다른 제품이에요' : '다른 회사 제품이에요');
    else if (soldElse) add('model', 3, '다른 기종용이에요');
    else if (longer(p)) add('model', 3, '다른 모델이에요');
    else if (makerSeen && !byName && !want.maker(t)) add('model', 3, '다른 회사 제품이에요');
    else if (lineSeen && !C.lineIn(line, t)) add('model', 3, '다른 제품이에요');
    else if (gradeSeen && C.lacksGrade(name, t)) add('model', 3, '다른 모델이에요');
    else if (upgrade && !plainSeen) add('grade?', 1, C.addedGrade(name, p));
    else if ((upgrade || (graded && reasons.includes('variant')) || (model && !whole && reasons.includes('model-compatibility'))) && !(wantsSpare && listsModel(name, t))) add('model', 3, '다른 모델이에요');

    if (sizes.length) {
      const gap = C.optionGap(name, p, limits);
      const has = C.sizesIn(p);
      if (gap === 2) {
        const kind = (sizes.find(([k]) => has.some(x => x[0] === k)) || sizes[0])[0];
        add('size', 2, `${subject(SIZE_NAME[kind] || '크기')} ${be(C.sizeText(p, kind))}`);
      } else if (gap === 1) add('size?', 1);
    }
    if (wear) {
      const told = wear.of(p);
      // 66 은 육, M 은 엠으로 읽는다.
      if (told) add('size', 2, `사이즈가 ${told}${/[013678lm]$/i.test(told) ? '이에요' : '예요'}`);
      else if (told === null) add('wear?', 0);
    }
    if (count) {
      const gap = C.countGap(name, p);
      if (gap) add(gap === 2 ? 'count' : 'count?', gap, gap === 2 ? be(C.countText(p, count).text) : undefined);
    }
    if (colours.length) {
      const has = [...C.coloursOf(p)];
      if (has.length && !has.some(x => colours.includes(x))) add('colour', 2, `색이 ${be(colorLabel(has[0]))}`);
      else if (!has.length) add('colour?', 1);
    }
    // 국내판·해외판을 직접 지정하면 순서만 바꿔서는 모델이 반대쪽 가격을 고를 수 있다.
    if (region) {
      const actual = regionOf(t);
      if (!actual) add('region?', 1);
      else if (actual !== region) add('region', 2, `${actual}으로 표시돼 있어요`);
    }
    const rival = traits.map(x => x.rival(t)).find(Boolean), bare = traits.find(x => !x.in(t));
    if (rival) add('kind', 2, be(rival));
    else if (bare) add('trait?', 1, bare.word);
    const off = features.map(w => [w, (without(w).exec(feature(t)) || [])[1]]).find(x => x[1]);
    if (off) add('lacks', 2, `${off[0]} ${/없/.test(off[1]) ? '없는 상품이에요' : /불가/.test(off[1]) ? '불가예요' : /포함|탑재/.test(off[1]) ? off[1].replace(/\s/g, '') + (/포함/.test(off[1]) ? '이에요' : '예요') : '미지원이에요'}`);
    else if (pods === 'basic' && /노이즈캔슬링/.test(feature(t)) && !BASIC.test(t)) add('lacks', 2, '노이즈캔슬링 모델이에요');
    else if (pods === 'anc' && BASIC.test(t)) add('lacks', 2, '노이즈캔슬링이 없는 일반형이에요');
    const used = okUsed ? null : usedMark(t);
    if (used) add(used.unclear ? 'used?' : 'used', used.unclear ? 1 : 2, used.say);

    const rank = why.reduce((m, w) => Math.max(m, w.level), 0);
    // sure = 짐작이 아니라 상품 이름에 적힌 대로 아닌 것 (방수팩 · 공책). 종류로 물었을 때도 되돌리지 않는다.
    return { rank, level: LEVELS[rank], why, sure: told, has: k => why.some(w => w.kind === k) };
  };

  return {
    named, model, akin, region, line: (want && want.line) || '', label: want ? want.label : name, called: want ? calledBy((o && o.name) || says, want.label, o && o.searched) : name, want, spare: wantsSpare,
    // 이 검사가 이미 맞춰 본 말인가 — 꾸미는 말(«맥세이프»), 개수, 부속을 부르는 말(«PS5 컨트롤러 충전기»). 상품 이름에 없으면 «적혀 있지 않다» 고 따로 밝힌다.
    read: w => w.length > 1 && (worn(w) || traits.some(x => flat(x.word).includes(w) || w.includes(flat(x.word))) || (!!count && flat(count.text).includes(w)) || (wantsSpare && (spareKinds.some(k => k.asks.test(w)) || flat(core).includes(w)))),
    chip: chip.toUpperCase(),
    device: devices.length ? ((DEVICE_NAME.exec(name) || [''])[0] || devices[0].name).trim() : '',
    size: sizes.length ? { name: SIZE_NAME[sizes[0][0]] || '크기', label: [C.sizeText(limits.length ? text : name, sizes[0][0]), (limits.find(l => l.kind === sizes[0][0]) || {}).say].filter(Boolean).join(' ') } : null,
    count: count ? count.text : '', wear: wear ? wear.say : '',
    colour: colours.length ? colorLabel(colours[0]) : '',
    // 물어본 종류와 함께일 수 없는 종류가 적혀 있으면, 물어본 그 말.
    lacks: title => { const x = traits.find(y => y.rival(String(title || ''))); return x ? x.label || x.word : ''; },
    of: title => { const k = String(title || ''); if (!memo.has(k)) memo.set(k, look(k)); return memo.get(k); }
  };
}

/**
 * 찾은 것이 통째로 엉뚱한가 («체중계» 를 찾았는데 강아지 간식·세탁세제). 검색어의 어떤 조각도 어느 상품 이름에 없을 때만.
 * 상품 하나씩은 보지 않는다 — «운동화» 를 찾으면 «런닝화» 가, «향수» 를 찾으면 «오 드 퍼퓸» 이 나온다.
 */
/** 검색어 하나를 견줄 조각으로. «선물세트» 는 통째로만 본다 — «홍삼 선물세트» 에 «토끼 거울 세트» 가 상관있는 상품으로 남았다 (실제 GPT 시험 18번). */
const COMMON_PIECE = /^(?:선물|세트|상품|제품|용품)$/;
const piecesOf = w => (w.length < 3 ? [w] : [w.slice(0, 2), w.slice(-2)].filter(p => !COMMON_PIECE.test(p)).concat(w));
const wordsIn = query => C.sameName(C.coreQuery(C.plain(query))).split(/\s+/).map(flat).filter(w => w.length > 1 && !/^\d/.test(w));
/** 이 상품 이름에 검색어의 조각이 하나라도 있나. 이름을 견줄 수 없으면(영어로만 적은 이름) 있다고 본다. */
function touches(query, title) {
  const words = wordsIn(query), t = C.sameName(C.plain(title)), kinds = C.kindsOf(words.join(' '));
  if (!words.length || words.some(w => /[^가-힣]/.test(w)) || (t.match(/[a-z]/gi) || []).length > (t.match(/[가-힣]/g) || []).length || C.kindsOf(t).some(k => kinds.includes(k))) return true;
  const x = flat(t);
  return words.some(w => piecesOf(w).some(p => x.includes(p)));
}
function unrelated(query, titles) {
  const asked = C.sameName(C.coreQuery(C.plain(query))), list = (titles || []).map(t => C.sameName(C.plain(t)));
  const words = wordsIn(query);
  if (list.length < 3 || !words.some(w => w.length > 2) || words.some(w => /[^가-힣]/.test(w))) return false;
  // 영어로만 적힌 이름은 한글 조각으로 견줄 수 없고(«에어팟» 과 «AirPods»), «갤럭시 A17» 은 «핸드폰» 이라고 적지 않아도 핸드폰이다.
  const kinds = C.kindsOf(asked), count = (t, re) => (t.match(re) || []).length;
  if (list.some(t => count(t, /[a-z]/gi) > count(t, /[가-힣]/g) || C.kindsOf(t).some(k => kinds.includes(k)))) return false;
  const pieces = words.flatMap(piecesOf);
  return !list.some(t => { const x = flat(t); return pieces.some(p => x.includes(p)); });
}

/* ── 보여 줄 상품 고르기 ───────────────────────────────────────── */

/** 우리나라에 팔려고 만든 것이 아닌 상품 («아랍어 버전» · «CN 버전» · «병행수입»), 해외에서 부쳐 오는 상품(«[해외] …»). */
const FROM_ABROAD = /해외\s*(?:직구|구매|배송)|[[(【]\s*해외\s*[\])】]|(?<![가-힣])직구/;
const ABROAD = new RegExp(FROM_ABROAD.source + '|해외\\s*(?:판|버전|모델|정품)|병행|직구|(?:아랍어|영문|영어|중국어?|일본어?|미국|유럽|글로벌|국제|말레이시아|베트남|홍콩|인도|라틴\\s*아메리[카칸]|(?<![A-Za-z])(?:CN|EU|US|JP|HK))\\s*버전|(?:중국|일본|미국|홍콩)\\s*(?:내수|판(?![가-힣]))');
const isAbroad = title => ABROAD.test(nfkc(title));
/** 이름 뒤에 붙일 말. 없으면 ''. */
const abroadTag = title => (FROM_ABROAD.test(nfkc(title)) ? '해외직구' : isAbroad(title) ? '해외판' : '');
// 국내 배송만으로는 국내판인지 알 수 없다. 두 표기가 함께 있어도 확인이 필요하다.
const DOMESTIC = /국내\s*(?:판|정품|모델|버전|정발)|정식\s*발매|정발(?:판|(?![가-힣]))/;
/** «국내랑 해외직구 가격 차이» · «직구로 살까 국내에서 살까?» — 어느 한쪽을 찾는 말이 아니다. */
const REGIONS_COMPARED = /^(?=[^]*(?:국내|정발))(?=[^]*(?:해외|직구|병행))|(?:국내|해외|직구|병행|정발)[^.!?\n]{0,10}(?:보다|차이|비교|아니면|\bvs\b|(?:랑|하고|와|과)\s)/i;
function regionOf(text) {
  const overseas = ABROAD.test(text), domestic = DOMESTIC.test(text);
  return overseas === domestic ? '' : overseas ? '해외판' : '국내판';
}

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
  const identity = o && o.identity;
  const unsuitable = r => r.m.has('thing') || r.m.has('part') || r.m.has('contract');
  // Hard model constraints are independent of relevance scores. Keep rejected
  // listings separately, never as ordinary candidates or a fallback pool.
  let alternatives = identity && !identity.exclusive ? rows.filter(r => !unsuitable(r) && fits(r.it) && r.p > 0
    && identity.sameFamily(r.it.title) && (!identity.matches(r.it.title) || r.m.rank >= 2))
    .sort((a,b) => Number(!identity.sameModel(a.it.title))-Number(!identity.sameModel(b.it.title)) || a.m.rank-b.m.rank)
    .map(r=>r.it) : [];
  if (identity && alternatives.some(it => identity.sameModel(it.title))) alternatives = alternatives.filter(it => identity.sameModel(it.title));
  if (identity) rows = rows.filter(r => identity.matches(r.it.title));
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
  // 안 적힌 것이 있는 상품끼리는, 꾸미는 말(«맥세이프»)이라도 적힌 것을 먼저 본다.
  const plain = it => !M.of(it.title).has('trait?');
  // 본품은 이름에 안 적었을 뿐인 것이 많아(«사무용 의자» 에 시디즈 T50) 빼지 않고 뒤에 둔다.
  const only = it => M.of(it.title).why.every(w => w.kind === 'trait?');
  // 안 적힌 것이 적은 상품부터 («30롤» 에 30개입, 그다음 개수를 모르는 것). 똑같으면 해외판은 뒤에 둔다 — 값을 물었을 때 아랍어 버전의 값부터 말했다. 해외판을 찾으면 그것이 먼저다.
  const blanks = it => M.of(it.title).why.length + (isAbroad(it.title) ? 0.5 : 0), byBlanks = (a, b) => blanks(a) - blanks(b);
  const rest = at(1, true).sort(byBlanks), same = at(0, true).sort(byBlanks).concat(M.spare ? [] : rest.filter(only));
  const told = rest.filter(plain), bare = rest.filter(it => !plain(it) && (M.spare || !only(it))), maybe = M.spare && same.length + told.length >= 3 ? told : told.concat(bare);
  // 상품 하나를 콕 집었으면 그 상품만, 종류로 물었으면 고를 수 있게 셋은 있어야 한다.
  const found = same.length >= (M.spare ? 3 : M.model ? 1 : M.line ? 2 : 3) ? same : same.concat(maybe);
  const beyond = at(0, false).concat(at(1, false)), far = at(2, false);
  if (found.length) return { state: 'found', items: found, beyond, far, near: false, alternatives };
  const near = at(2, true), other = at(3, true).map(it => [M.akin(it.title), it]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).map(x => x[1]);
  const state = beyond.length && M.named ? 'over' : near.length ? 'near' : other.length ? 'other' : 'none';
  return { state, items: near.length ? near : identity ? [] : other, beyond, far, near: near.length > 0, alternatives };
}

/* ── 먼저 밝힐 말 ──────────────────────────────────────────────── */

/** 물어봤는데 상품 이름에 없는 것 — [이름, 물어본 값]. */
const unwritten = (M, r) => [r.has('maker?') && ['회사 이름', M.want.by], r.has('chip?') && ['칩', M.chip], r.has('size?') && M.size && [M.size.name, M.size.label], r.has('count?') && ['개수', M.count], r.has('colour?') && ['색', M.colour], r.has('region?') && ['출시 지역', M.region]].filter(Boolean);

/** 상품 이름에 적혀 있지 않은 것 — 결론 바로 뒤에 붙인다. 없으면 ''. */
function notice(M, title) {
  const r = M.of(title);
  if (r.rank > 1) return '';
  const out = [], gone = unwritten(M, r).filter(x => x[1]);
  if (gone.length) out.push(`상품 이름에 ${subject(gone.map(x => x[0]).join(', '))} 적혀 있지 않아요. ${gone.map(x => x[1]).join('·')}인지 확인하고 사세요.`);
  if (r.has('trade')) out.push('사업자만 살 수 있는 상품이에요.');
  if (r.has('line?')) out.push(`상품 이름에 「${M.line}」${closed(M.line) ? '이' : '가'} 적혀 있지 않아요. 맞는 상품인지 확인하고 사세요.`);
  if (r.has('trait?')) { const word = r.why.find(w => w.kind === 'trait?').say; out.push(`상품 이름에 「${word}」${closed(word) ? '이' : '가'} 적혀 있지 않아요. 맞는 상품인지 확인하고 사세요.`); }
  if (r.has('grade?')) { const more = r.why.find(w => w.kind === 'grade?').say; out.push(`상품 이름에 「${more}」${closed(more) ? '이' : '가'} 더 붙어 있어요. 찾으시는 모델인지 확인하고 사세요.`); }
  if (r.has('model?')) out.push(`상품 이름에 기종이 적혀 있지 않아요. ${M.device}용이 있는지 확인하고 사세요.`);
  if (r.has('used?')) out.push('새 제품인지 적혀 있지 않아요. 중고일 수 있으니 확인하고 사세요.');
  // 치수는 상품 이름에 거의 적지 않는다. 없다고 하지 않고, 남은 것이 있는지 보라고만 한다.
  if (r.has('wear?')) out.push(`${M.wear} 사이즈가 있는지 확인하고 사세요.`);
  return out.join('\n');
}

/** 안 적힌 것을 목록 한 줄에 붙이는 말 («색이 적혀 있지 않아요»). 없으면 ''. */
function unclear(M, title) {
  const r = M.of(title);
  const what = unwritten(M, r).map(x => x[0]);
  if (what.length) return `${subject(what.join(', '))} 적혀 있지 않아요`;
  if (r.has('trade')) return '사업자만 살 수 있어요';
  if (r.has('rent?')) return '한 달 요금일 수 있어요';
  const trait = r.has('trait?') && r.why.find(w => w.kind === 'trait?').say;
  if (trait) return `「${trait}」${closed(trait) ? '이' : '가'} 적혀 있지 않아요`;
  return r.has('line?') ? `「${M.line}」${closed(M.line) ? '이' : '가'} 적혀 있지 않아요` : r.has('grade?') ? `「${r.why.find(w => w.kind === 'grade?').say}」 모델이에요` : r.has('model?') ? '기종이 적혀 있지 않아요' : r.has('used?') ? '새 제품인지 적혀 있지 않아요' : '';
}

/** 이름을 부른 말 가운데 상품 이름에 없는 것 («「먼지비움」이 적혀 있지 않아요»). 색과 용량은 unclear 가 말한다. 없으면 ''. */
function silent(called, title) {
  const gone = C.untold(String(called || ''), title).filter(w => !C.sizesIn(w).length && !C.countsIn(w).length && !C.coloursOf(w).size).slice(0, 2);
  return gone.length ? `「${gone.join(' ')}」${closed(gone[gone.length - 1]) ? '이' : '가'} 적혀 있지 않아요` : '';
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
  if (only('rent')) return M.named ? `사서 쓰는 「${M.called}」` : '사서 쓰는 상품';
  if (only('used')) return M.named ? `「${M.called}」 새 제품` : '새 제품';
  // «기저귀 4단계 팬티형» 에 밴드형뿐이면 없는 것은 팬티형이다. «4단계 상품은 찾지 못했어요» 라고 했다.
  const kinds = [...new Set((items || []).map(it => (M.lacks ? M.lacks(it.title) : '')))];
  if (!M.named && kinds.length === 1 && kinds[0]) return `「${kinds[0]}」 상품`;
  if (M.named || !(M.size || M.count || M.colour)) return `「${M.called}」 상품`;
  return `${[only('colour') ? '' : M.size && M.size.label, only('colour') ? '' : M.count, only('size') || only('count') ? '' : M.colour].filter(Boolean).join(' ')} 상품`;
}

/* ── «없다» 는 거짓말 ──────────────────────────────────────────── */

/*
 * 움직임은 줄기만 적고, 부정하는 꼴은 한곳에서 붙인다 —
 * «찾지 못했어요 · 못 찾겠어요 · 찾을 수 없어요 · 찾기 어려워요 · 찾는 데 실패했어요» 가 모두 같은 말이다.
 */
const DENIES = (() => {
  const noun = '(?:검색|조회|확인|파악|특정|안내|답변)', soft = '(?:는|도|를|가|조차)?\\s*', hard = '(?:쉽지\\s*않|어렵|어려|힘들|힘드|불가|곤란)';
  // 찾다 · 보이다 · 팔다 — 무엇을 두고 한 말인지 적지 않아도 상품 이야기다.
  const find = '찾|구하|얻|건지|보이|보여지|나오|나와\\s*있|잡히|뜨|걸리|올라오|들어오|(?:올라와|들어와|들어|담겨|남아|실려)\\s*있|팔|팔리|존재하|특정하|취급하|불러오|가져오|(?:검색|조회|발견|등록|판매|제공|입고|수록)(?:되|하|돼\\s*있|되어\\s*있)';
  // 알다 · 말하다 — 무엇을 모른다는 말인지 앞을 보아야 안다.
  const know = '알|보|(?:확인|파악|안내|답)(?:하|되)|(?:표시|노출|공개)되|(?:말씀|알려|안내|답변?)\\s*드리';
  const kinds = {
    find: [`(?:${find}|보여\\s*드리)지${soft}(?:못|않|안)`, `(?:찾을|구할|얻을|건질|살|나올|불러올|가져올|보여\\s*(?:드릴|줄)|(?:검색|조회|발견|특정|취급|구매|구입|주문|판매)할)\\s*수\\s*${soft}없`,
      '못\\s*(?:찾|구하|구했|구해|얻|건지|건졌)', '안\\s*(?:보이|보여|보였|보입|나오|나와|나왔|나옵|잡히|잡혀|잡혔|뜨|떠|떴|뜹|걸리|걸려|걸렸|팔|올라)', `(?:찾|구하|보여\\s*드리|(?:검색|특정)하)기${soft}${hard}`,
      `(?:찾|구하|불러오|가져오)는\\s*데(?:는|에)?\\s*실패|(?:검색|조회)(?:에|을|를)?\\s*실패`, '목록\\s*밖|빠져\\s*있|비어\\s*있|비었|누락|미등록'],
    know: [`(?:${know})지${soft}(?:못|않|안)`, `(?:알|볼|(?:확인|파악|안내|답|제공)할|(?:말씀|알려|안내|답변?)\\s*드릴)\\s*수\\s*${soft}없`, '못\\s*(?:보|봤|본)', `${noun}(?:이|가|은|는|도)?\\s*(?:잘\\s*)?안\\s*(?:돼|되|됐|됩|된)`,
      `(?:알|보|(?:확인|파악|안내|답)하|(?:말씀|알려|안내|답변?)\\s*드리)기(?:에는|엔|란)?${soft}${hard}`, `${noun}(?:이|가|은|는|도)?\\s*${hard}`, '모르|몰라|모릅|미확인'],
    // 재고는 알 수 없다 — 파는 곳이 있어서 찾은 상품이다.
    gone: ['(?:품절|단종|매진|절판|판매\\s*(?:가|이|를)?\\s*(?:종료|중단|중지))(?:이(?:에요|라|네|고|며|었|지만|어서)|입니다|예요|되었|됐|되어|돼|라서|(?:된|인|\\s)\\s*(?:상태|것|거|걸|듯|모양|(?:상품|제품|모델)(?:이|입|예)))|재고(?:가|는|도)?\\s*(?:없|떨어|소진)'],
    short: ['부족|모자라|모자란|불충분|미흡|충분(?:하지|치)(?:는|도)?\\s*(?:못|않)'],
    other: ['아니(?:에요|예요|네요|고|며|라(?!면|도)|지만|므로|어서|었)|아닙니다|아닌\\s*(?:것|거|듯|걸)', '다른\\s*(?:상품|제품|모델|물건|기종)(?:이|입|예|(?:으로|로)\\s*(?:보|추정|판단)|같|인\\s*(?:것|거|듯))', '다르(?:네|고|며|지만|므로)|다릅니다|달라(?:요|서)|달랐',
      '(?:일치하|동일하|해당하|같|맞)지(?:는|도)?\\s*않'],
    none: ['없(?!이|애)']
  };
  return new RegExp(Object.entries(kinds).map(([k, list]) => `(?<${k}>${list.join('|')})`).join('|'), 'g');
})();
/** «찾지 못하면 · 못 찾을 수도 있어요 · 확인되지 않은 상품은» — 없다고 한 말이 아니다. «없는 것 같아요 · 목록에 없는 상품이에요» 는 없다는 말이다. */
const NOT_SAID = /^[가-힣]{0,3}(?:면|때|경우|더라도|도록)|^[가-힣]{0,2}\s*수\s*(?:도\s*)?있|^(?:은|는|던|한|했던|을)\s+(?!(?:상품|제품|모델|것|거)(?:이|입|예|에|같|\s*같|으로)|걸로|듯|모양|상태|셈)/;
/** 상품 · 판매처를 가리킬 뿐, 어떤 상품인지는 말하지 않는 낱말. */
const THING_WORD = /^(?:(?:상품|제품|모델|물건|매물|기종|품목|아이템|기기|결과|정보|내용|판매처|판매자|구매처|후보|본품|본체|단품)들?|자체|곳)$/;
/** «상품 목록이 없어요 · 목록이 비어 있어요» 는 상품이 없다는 말이고, «목록에서» 는 찾아본 자리다. */
const LIST_WORD = /^(?:목록|리스트|후보군)$/;
const IT_WORD = /^(?:것|건|게|걸|거)$/;
const PRICE_WORD = /^(?:가격|값|판매가|금액|얼마(?:인지)?|시세)$/;
const RECORD_WORD = /^(?:기록|이력|데이터|자료|추이|흐름|판정)$/;
/** 가격 기록을 꾸미는 말. «작년 기록» · «한 달 기록» 은 정말 없을 수 있다. */
const RECORD_KIND = /^(?:과거|지난|이전|최근|모인|모은|모아|쌓인|쌓아|둔|충분한|충분히|변동)$/;
/** 물어본 것을 가리키는 말 — «요청하신 상품이 아니에요». «완벽한 상품은 아니에요» 와 다르다. */
const ASKED_WORD = /^(?:(?:요청|말씀|질문|문의|언급|부탁|지정|입력|제시|희망)(?:하|한|된|되|해|주)[가-힣]{0,4}|찾(?:으|는|던)[가-힣]{0,4}|원(?:하|한|했)[가-힣]{0,3}|물(?:어보|으)신|물어본|(?:똑)?같은|동일한|그|해당|이)$/;
/** 뜻을 좁히지 않는 말. 줄기가 같으면 어미는 가리지 않는다. */
const PLAIN_WORD = new RegExp('^(?:(?:검색|확인|조회|제공|등록|보유|준비|수집|추천|안내|소개|판매|구매|구입|기록|저장|해당|일치|부합|만족|충족|비교)(?:하|한|할|해|했|되|된|될|돼|됐|드|주|중)?[가-힣]{0,4}|(?:죄송|미안|아쉽|안타깝|유감|정확|똑같|마땅|알맞|적당|적절|들어맞|맞)[가-힣]{0,5}'
  + '|(?:찾아|찾을|보시|보신|보이|보여|보니|봐도|봤|볼|살펴|둘러|뒤져|훑어|적어|적으|적힌|나온|나와|올라|들어온|가지고|가진|갖고|주신|계신|드릴|드리|파는|팔고|파시|권할|권해|만한|쓸만|볼만)[가-힣]{0,4}|완전히|완벽(?:히|하게)|다루는|팔리[가-힣]{0,3}|있는|있던|하는|되는|된|될|대신|대상(?:이|으로)?|살|사(?:도|면|기(?:에|엔)?)|사는|수|저|제|저희|우리|이것|이거|이건|그것|그건|이런|그런|어떤|아무리?'
  + '|지금|현재|오늘|이번|실시간|전체|최신|자체|내부|외부|서사|seosa|고객님?|손님|사용자|아직|당장|여기|(?:지금|현재|여태)까지|목록상|시중|특정|가능한|구체적(?:인|으로)|일반적(?:인|으로)|온라인|쿠팡|중|중인|가운데|안|안에|속|내|쪽|하나|전혀|도저히|거의|잘|별로|따로|별도로|도무지|아예|딱히|실제로|직접|제대로|바로|딱|꼭|여전히|이미|방금|다시|모두|모든|전부|관련(?:된|한)?|대한|대해|관한|관해|음|아|네|글쎄요?|일단|우선|먼저|사실|다만|하지만|그런데|그리고|그래서|또|또한|혹시|아무래도|참고로)$');
/** 비추어 보는 자리 — «조건에 맞는» · «그 이름으로 나온». «사양을 확인할 수 없어요» 는 사양을 모른다는 말이라 다르다. */
const FRAME_WORD = /^(?:사양|스펙|규격|조건들?|기준|이름|모델명|상품명|제품명|카탈로그|화면|시점|상황|상태)$/;
/** 앞 절을 닫는 말 («다른 상품만 있고 ○○는 없어요» · «열심히 뒤져 봤더니 없어요»). 앞 절의 낱말은 이 말을 좁히지 않는다. */
const JOINS = /^(?:있|없|나오|보이|되|하|이)고$|(?:지만|는데|은데|으나|으며|하며|면서|보니|봐도|해도|더니|다가|려고|아서|어서|해서|필요해)$/;
/** «모델이 맞는지» · «방수가 되는지» — 무엇을 모르는지 말한 것이라, 바로 뒤에 모른다고 해도 상품이 없다는 말은 아니다. */
const WHETHER = /[는은인을울될할일]지(?:는|도|를|가)?$/;
const OPTION_WORD = /^(?:색상?|컬러|용량|개수|옵션|사이즈|크기|버전)$/;
const BUDGET_WORD = /^(?:예산|가격대|금액대|이하|이내|미만|안쪽|정도|사이|원|원대|만원대?)$|^\d[\d,.]*(?:만|천)?원?(?:대|이하|이내|미만|안|선|쯤|정도)?$/;
/** 상품의 조건이 아니라 사는 일에 대한 말. */
const BUYING_WORD = /^(?:결제|구매|구입|주문|판매|재고|옵션|단일|조회|실시간|현재|정확|확인|비교|링크|사이트|쇼핑몰|쿠팡|네이버|온라인|시세|할인|세일|특가|핫딜|최저가)/;
/** «방수 되는» · «가벼운» · «아이용» — 상품 이름만으로는 맞는지 모르는 조건. */
const CONDITION = /(?:되는|있는|없는|가능한|달린|들어간|포함된?|지원(?:하|되)는|(?<![0-9가-힣])[가-힣]{1,6}용)(?=\s|$)|(?<![가-힣])(?!(?:괜찮|좋|싼|저렴|착|적당|무난|쓸만|만|비슷|다른|같|이런|그런|어떤|새로|필요|급|간단|정확|확실|유명))[가-힣]{1,4}(?:운|한|은|큰|쁜|작은|얇은)(?=\s+\S)/;
/** 그 낱말이 있는 자리를 가리키는 토씨 — «이 상품에는 없어요» 는 상품이 없다는 말이 아니다. */
const PLACE = '에서는 에서도 에서만 에서 에선 에는 에도 에만 에 엔'.split(' ');
const TAILS = PLACE.concat('에게 으로는 으로도 으로 으론 로는 로도 로서는 로선 로 이라는 이라고 라는 라고 은 는 이 가 을 를 도 만 의 과는 와는 과 와 하고는 하고 이랑은 이랑 랑은 랑 이나'.split(' '));
/** 낱말과, 거기서 토씨를 뗀 꼴들. «프로는» 은 «프로» 일 수도 «프» 일 수도 있어 다 본다. */
const stems = word => { const w = flat(word); return [w, ...TAILS.filter(t => w.length > t.length && w.endsWith(t)).map(t => w.slice(0, -t.length))]; };

/** «없다 · 아니다» 라고 말한 자리마다 {before 그 앞의 말, how 어떻게 부정했나, names 그 문장에 나온 상품}. */
function denials(text) {
  const out = [];
  for (const sentence of nfkc(text).split(/(?<=[.!?。])\s+|\n+/)) {
    if (/[?？]\s*$/.test(sentence)) continue;
    const names = (sentence.match(/「[^」]*」/g) || []).map(x => flat(x).replace(/[「」]/g, ''));
    // 상품 이름은 덜어 낸다 — 이름 속의 «없는» · «아닌» 은 하는 말이 아니다. «없는 건 아니에요» 는 있다는 말이다.
    const clauses = sentence.replace(/「[^」]*」/g, ' ').replace(/(?:없|않|못하?)(?:는|은|한)\s*(?:건|것은|것이|게)\s*아니[가-힣]*/g, ' ')
      .split(/(?<=[요다고며만데서면니까])\s*,\s*|(?<=지만|는데|으나|니까|므로|어서|아서|해서|하고|이고|면)\s+/);
    clauses.forEach((clause, i) => {
      if (i > 0 && /면$/.test(clauses[i - 1])) return;
      // «맞는 상품이 없어 추천할 제품을 찾지 못했어요» 처럼 한 마디에 두 번 말하기도 한다.
      let from = 0;
      for (const hit of clause.matchAll(DENIES)) {
        const end = hit.index + hit[0].length;
        const before = clause.slice(from, hit.index);
        if (!NOT_SAID.test(clause.slice(end))) out.push({ before: from ? before.replace(/^[가-힣]+/, '') : before, how: Object.keys(hit.groups).find(k => hit.groups[k]), verb: hit[0], names, follows: from > 0 });
        from = end;
      }
    });
  }
  return out;
}

const isBrand = w => { try { return !!require('./_aiidentity').namesBrand(w); } catch (_) { return false; } };
const restOf = M => String((M && M.want && M.want.rest) || '').split(/\s+/).filter(Boolean);
/** 그 낱말이 상품이나 회사의 이름인가. title = 띄어쓰기를 뺀 상품 이름 */
function namer(M, title) {
  const label = M ? [M.label, M.size && M.size.label, M.count, M.colour, ...restOf(M).filter(isBrand)].filter(Boolean).flatMap(x => [x, C.plain(x)]).join(' ').split(/\s+/).map(flat) : [];
  return w => (w.length > 1 && title.includes(w)) || label.includes(w);
}
/**
 * 질문에 상품 이름만으로는 맞는지 모르는 조건이 있나 («방수 되는 ○○»). 있으면 «조건에 맞는 상품이 없다» 는 말이 맞을 수 있다.
 * «브라운» 의 «운» 은 꾸미는 말이 아니라서, 상품과 회사 이름은 빼고 본다.
 */
function demands(M, itemTitle, question) {
  const title = flat(C.plain(itemTitle)) + flat(itemTitle), mine = namer(M, title);
  // 부속은 기종과 종류를 이미 맞춰 보았다 («PS5 컨트롤러 충전기» 에 «PS5 충전 거치대»).
  return (M && !M.want && !M.model ? M.label.split(/\s+/) : M && M.spare ? [] : restOf(M)).some(word => word && !stems(word).some(w => title.includes(w) || BUYING_WORD.test(w) || isBrand(w)))
    || CONDITION.test(nfkc(question).split(/\s+/).map(w => (isBrand(w) || mine(flat(w)) ? '·' : w)).join(' '));
}

/**
 * 안 적힌 것이 있어도 찾던 상품이라고 보고 보여 줄 만한가. 회사나 제품 이름이 없으면 정말 다른 상품일 수 있다 («다이슨 에어랩» 에 다이슨 청소기).
 * 기종이 안 적힌 케이스는 안 적혔다고 밝히고 보여 준다 — 케이스가 없다는 말은 맞지 않다.
 */
const likely = (M, title) => { const r = M.of(title); return r.rank < 2 && !['line?', M.spare ? '' : 'model?', 'maker?', 'kind?', 'chip?'].some(k => r.has(k)); };

/**
 * 맞는 상품을 두고 «찾지 못했다 · 그 상품이 아니다» 라고 하거나, 아는 가격과 기록을 모른다고 한 글인가.
 * 상품 이름과 흔한 말을 덜어 내고 남는 낱말이 있으면(«방수 되는 상품은 못 찾았어요» · «다른 색은 없어요») 참말일 수 있어 건드리지 않는다.
 *
 * @param {string} text
 * @param {{M?:object|null, title:string, name?:string, question?:string, price?:number, recorded?:boolean, fits?:boolean, compared?:boolean}} o
 *   M = 물어본 것(matcher), title = 답으로 보여 줄 상품, name = 답에서 부르는 이름, recorded = 판정할 만큼 기록이 있나, fits = 말한 예산 안인가
 * @returns {'thing'|'price'|'record'|''}
 */
/** «전자파가 적은지는 확인된 정보가 없어요» — 상품이 없다는 말이 아니라 그 성질을 모른다는 말이다. 이 말이 든 글을 통째로 지웠다 (실제 GPT 시험 2026-12-29). */
const UNSURE = /(?:[가-힣A-Za-z0-9]+(?:이|가|은|는|도)?\s+)?(?!(?:얼마|있|맞|같|파|판매|구매)[가-힣]*지)[가-힣]+[는은인을울될할일]지(?:는|도|를|가|에\s*대한|에\s*대해[가-힣]*)?\s+(?:[가-힣]{2,6}\s+){0,2}(?:정보|내용|표기|표시|설명|언급|자료)[가-힣]{0,2}\s*$/;
function denied(text, o) {
  const said = denials(text);
  if (!said.length) return '';
  const M = o.M || null, r = M ? M.of(o.title) : null;
  if (r && !likely(M, o.title)) return '';

  const blank = M ? unwritten(M, r).map(x => flat(x[1])).filter(Boolean) : [];
  const title = flat(C.plain(o.title)) + flat(o.title);
  const mine = namer(M, title);
  const asked = M ? flat(M.label) : '';
  const conditioned = demands(M, o.title, o.question);
  /*
   * «비슷한 거 찾아줘» 에 «찾던 필립스 제품과 같은 상품은 없지만, 비슷한 …» 은 참말이다 — 그래서 비슷한 것을 보여 준다.
   * 이 문장을 거짓말로 보고 글을 통째로 버려, «기록이 3일뿐이라 판단하기 어렵다» 는 말까지 사라졌다 (실제 GPT 시험 8번).
   */
  const elsewhere = C.wantsOther(o.question), earlier = M ? M.label.split(/\s+/).map(flat).filter(w => w.length > 1 && !title.includes(w)) : [];
  const former = said => elsewhere && (/같은|동일|똑같|일치/.test(said) || said.split(/\s+/).some(w => stems(w).some(x => earlier.includes(x))));

  /** 그 말의 낱말들이 무엇을 가리키나. 뜻을 모르는 낱말이 하나라도 있으면 null. */
  const read = before => {
    const kinds = [];
    let prev = [];
    const words = C.plain(before).replace(/[^가-힣A-Za-z0-9.,+/-]+|[.,]+(?=\s|$)/g, ' ').trim().split(/\s+/).filter(Boolean);
    const from = words.reduce((at, w, i) => (JOINS.test(w) ? i + 1 : at), 0);
    for (const [i, word] of words.entries()) {
      if (i < from || TAILS.includes(word)) continue;
      const forms = stems(word), is = re => forms.some(w => re.test(w)), at = kinds[kinds.length - 1], place = PLACE.some(t => word.length > t.length && word.endsWith(t));
      if (is(PRICE_WORD)) { if (place && !is(/^얼마$/)) return null; kinds.push('price'); }
      else if (WHETHER.test(word)) { if (i === words.length - 1 && !words.some(w => /^얼마/.test(w))) return null; }
      else if (is(RECORD_WORD)) { if (!place) kinds.push('record'); }
      else if (is(THING_WORD) || is(LIST_WORD)) { if (!place) kinds.push('thing'); }
      else if (is(IT_WORD)) kinds.push('it');
      else if (is(ASKED_WORD)) kinds.push('asks');
      else if ((o.compared && is(/^(?:두|둘|양쪽|한쪽|다|비교|비교할|견줄)$/)) || (o.fits && is(BUDGET_WORD))) continue;
      else if (forms.some(w => (w.length > 1 || /\d/.test(w)) && blank.some(b => b.includes(w)))) kinds.push('blank');
      // «블랙 색상» · «256GB 옵션» 은 그 값이 상품 이름에 있을 때만 그 상품을 가리킨다.
      else if (is(OPTION_WORD) && at === 'blank') kinds.push('option');
      else if (is(OPTION_WORD) && at === 'name' && prev.some(w => C.coloursOf(w).size || /\d/.test(w))) kinds.push('thing');
      else if (is(FRAME_WORD)) { if (/(?:은|는|이|가|을|를|도)$/.test(word) && !/(?:에는|에도|으로는|로는|과는|와는)$/.test(word)) return null; }
      else if (is(RECORD_KIND)) kinds.push('kind');
      else if (is(PLAIN_WORD)) continue;
      else if (forms.some(mine)) { if (!place) kinds.push('name'); }
      // «맥세이프는 없어요» 는 맞는 말이고, «맥세이프 케이스를 찾지 못했어요» 는 안 적혔을 뿐이다.
      else if (M && M.read && forms.some(M.read)) { if (!place) kinds.push('told'); }
      else return null;
      prev = forms;
    }
    return kinds;
  };

  let vague = false;
  for (const { before, how, verb, names, follows } of said) {
    // 그 문장이 다른 상품을 두고 한 말이면 맞는 말일 수 있다.
    const ours = names.filter(n => n === flat(o.name) || !!asked && [n, flat(C.plain(n))].some(x => asked.includes(x) || x.includes(asked)) || (!o.name && title.includes(n)));
    if (names.length > ours.length) continue;
    // 상품 이름에 없는 성질을 모른다고 한 말은 맞는 말이다. «지금 얼마에 팔리는지 정보가 없어요» 는 값을 모른다는 말이라 아니다.
    const unsure = how === 'other' || /얼마(?!나)/.test(before) ? null : UNSURE.exec(before);
    if (unsure && !C.plain(unsure[0]).split(/\s+/).flatMap(stems).some(w => w.length > 1 && title.includes(w))) continue;
    const kinds = read(before);
    // «연결 단자는 목록에 없어 확인된다고 말하기 어려워요» — 한 마디에서 이어 말한 둘째 부정은 첫째와 같은 것(단자)을 두고 한 말이다. 이 글을 통째로 버렸다 (실제 GPT 시험 2026-12-29).
    if (follows && vague && !(kinds && kinds.length)) continue;
    vague = !kinds;
    if (!kinds || former(before)) continue;
    const has = k => kinds.includes(k), named = ours.length > 0 || has('name') || has('blank'), thing = has('thing') || has('it');
    if (how === 'other') {
      if (M && !o.compared && names.length < 2 && !has('price') && !has('record') && !has('kind') && !(conditioned && /조건|사양|스펙|기준/.test(before))
        && (has('name') || has('blank') || (thing && has('asks')) || (/^다른/.test(verb) && named))) return 'thing';
    } else if (has('record') || (how === 'short' && has('price'))) {
      if (o.recorded) return 'record';
    } else if (has('price')) {
      // «가격 정보가 없어요» 도 가격 이야기다. «이 가격에 이런 상품은 없어요» 는 아니다.
      const after = kinds.slice(kinds.indexOf('price') + 1).filter(k => k !== 'price');
      if (Number(o.price) > 0 && after.length < 2 && after.every(k => k === 'thing')) return 'price';
    } else if (how !== 'short' && !/^(?:모르|몰라|모릅)/.test(verb) && !has('kind') && (named || thing || how === 'find' || how === 'gone')
      // «화이트 색상은 확인하지 못했어요» 는 맞는 말이다 — 상품 이름에 색이 없다. «화이트 제품은 없어요» 는 아니다: 적혀 있지 않을 뿐이다.
      && !has('option') && !(has('blank') && how === 'know') && (named || !conditioned)) return 'thing';
  }
  return '';
}

/* ── 모델 문장에서 근거 없는 말 ────────────────────────────────── */

/** 확인하라거나, 모른다거나, 고르는 법을 말하는 문장. */
const HEDGED = /확인|아니|않|없|못|다르|다른|다를|일\s*수\s*(?:도\s*)?있|수도\s*있|인지|는지|(?:이|라|다|하|시)면|보다|대신|일반적|보통|대체로|흔히/;
const FITS_ASK = /(?:찾으시는|찾으신|찾던|원하시는|원하신|말씀하신|요청하신|물어보신|질문하신)[^.!?\n]{0,24}(?:맞|같|입니다|이에요|예요|제품이)|(?:조건|요청|질문)[에과][^.!?\n]{0,8}(?:맞|일치|부합)|정확히\s*(?:맞|일치)/;
const STEADY = /(?:가격|값|시세|기록|흐름|추이|추세)[^.!?\n]{0,16}(?:안정|꾸준|일정)|(?:안정적인|꾸준한)\s*(?:가격|값|시세|흐름)/;
/** «가격 흐름도 거의 그대로예요» · «값에 변동이 없어요» — 값이 정말 그대로일 때만 (부정하는 말이 들어 있어 claims 로는 보지 않는다). */
const STILL = /(?:가격|값|시세|흐름|추이|추세)[^.!?\n]{0,16}(?:그대로|변함\s*없|제자리)|(?:가격|값|시세|흐름|추이|추세)?[^.!?\n]{0,10}(?:변동|변화|움직임)\s*(?:폭)?\s*(?:이|은|도|가|는)?\s*(?:거의|별로|크게|많이)?\s*(?:없(?!는\s*지)|적(?:어|고|은|습)|작(?:아|고|은|습)|크지\s*않)/;
const POPULAR = /(?:많이|잘|제일|가장)\s*(?:팔리|팔린|찾는|나가)|인기\s*(?:가|도|를|있|많|상품|제품|모델|순위|1위)|베스트\s*셀러|판매(?:량|\s*순위|\s*1위)|입소문|(?:후기|리뷰|평점|평가|평이|만족도)[^.!?\n]{0,12}(?:좋|높|많|우수|훌륭|만점)|검증된/;
/** «지금 할인 중이에요» · «특가예요» — 평소보다 싸다는 기록이 있을 때만. 남의 말을 옮긴 «할인이라고 하지만» 이나 «할인 행사가 있을 때 사세요» 는 아니다. */
const ON_SALE = /(?:할인|세일|특가|핫\s*딜|행사)\s*(?:중(?!이?면|일\s*때)|하는(?!\s*(?:때|날|시기|기간|곳|데))|하고\s*있|된(?!다면)|가\s*(?:이에요|예요|입니다|로|에)|상품|제품|이(?:에요|며|고)|예요|입니다|로\s*나)|(?:싸게|저렴하게)\s*(?:나온|나왔|풀린|풀렸)/;
const GENUINE = /정품(?:이라|이에요|입니다|이며|이고|으로)|공식\s*(?:판매|인증|스토어)|무상\s*(?:수리|보증)/;
const SAYS_NEW_TALK = /새\s*(?:제품|상품|것)|신품|미개봉/;
const HEALS = /(?:아토피|여드름|비염|천식|탈모|알레르기|알러지|습진|불면|통증|디스크|관절|눈물(?:\s*자국)?|혈당|혈압|변비|피부염)[^.!?\n]{0,12}(?:좋|완화|개선|치료|예방|효과|도움|안전|안심)/;
const NEGATES = /아니|않|없|못|모르|어렵|어려/;
/*
 * «눈물·알러지 관련 사료로 표시되고 말티즈도 명시된 「…」» — 그 이름에는 눈물도 알러지도 없었다 (실제 GPT 시험 14번).
 * 적혀 있다고 말한 성질이 정말 상품 이름에 있는지 본다. 뜻이 같은 말은 한 줄에 묶는다.
 */
const LABELLED = /(?:표시|표기|명시|기재)(?:된|되|돼|됐|하고|했|한(?=\s))|적혀\s*(?:있|져)|적힌|쓰여\s*(?:있|져)|써\s*있/g;
const QUALITIES = [/눈물/, /알러지|알레르기|알러제닉|allerg/i, /아토피|atop/i, /여드름|아크네|acne/i, /민감|센시티브|저자극|순한|마일드|약산성|sensitive|mild/i, /무향|향료?\s*(?:없|무첨가|프리)|fragrance\s*free/i, /방수|워터\s*프루프|ipx?\d|waterproof/i, /방진|ip[56]\d/i, /항균|안티\s*박테리아|살균/, /친환경|에코|eco/i, /유기농|오가닉|organic/i, /국산|국내산|한국산|국내\s*(?:생산|제조|제작)|made\s*in\s*korea|메이드\s*인\s*코리아/i,
  /저소음|무소음|정숙|조용|사일런트|silent|quiet/i, /노이즈|노캔|소음\s*(?:차단|제거|억제)|(?<![a-z])anc(?![a-z])|noise/i, /급속|고속|퀵\s*차지|(?<![a-z])pd|fast/i, /무선|블루투스|코드리스|wireless|cordless|bluetooth/i, /접이식|폴딩|폴더블|접는|fold/i, /휴대|포터블|미니|여행|portable/i, /경량|가벼|가볍|라이트|light/i, /절전|에너지|고효율|인버터|1등급/, /다이어트|체중|칼로리|라이트/, /관절|조인트|글루코사민/, /피부|스킨|더마|skin|derma/i, /소화|유산균|장\s*건강/, /면역|이뮨|immun/i, /무설탕|제로|저당|슈[가거]\s*프리|sugar|zero/i, /무첨가/,
  /유아|아기|베이비|신생아|키즈|어린이|아동|주니어|baby|kids/i, /시니어|노령|노견|노묘|senior/i, /퍼피|자견|키튼|자묘|puppy|kitten/i, /강아지|견|도그|펫|말티[즈푸]|푸들|비숑|포메|치와와|시츄|리트리버|웰시|dog|pet/i, /고양이|묘|캣|키튼|cat/i, /여성|여자|우먼|레이디|wom[ae]n/i, /남성|남자|맨즈|옴므|(?<!wo)m[ae]n/i, /대용량|대형|벌크|업소/, /맥세이프|마그|자석|mag/i, /디카페인|카페인\s*(?:프리|제거)|decaf/i, /비건|식물성|vegan/i, /글루텐|gluten/i];
function mislabelled(s, title) {
  let from = 0;
  for (const m of s.matchAll(LABELLED)) {
    // 앞 마디까지만 본다 — «말티즈 전용이고 눈물용으로 표시된» 에서 표시된 것은 눈물용이다.
    const said = s.slice(from, m.index).trimEnd().split(/[,;]|(?<=[가-힣]{2}(?:고|며|지만|는데|라|서))\s/).pop();
    from = m.index + m[0].length;
    if (/^[가-힣\s]{0,6}(?:않|없|못|안\s)|^\s*지\s*않/.test(s.slice(from))) continue;
    if (QUALITIES.some(re => re.test(said) && !re.test(title))) return true;
  }
  return false;
}
/** «찾으신 MX 마스터 3S 와는 다른 모델이고» — 지금 물어본 것은 이 상품이다. 앞 질문의 상품을 두고 한 말이다. */
const NOT_ASKED = /(?:찾으신|찾으시는|찾던|찾으시던|원하신|원하시는|물어보신|말씀하신|요청하신|질문하신)[^.!?\n]{0,40}(?:와|과|하고|이?랑)(?:는|은)?\s*(?:조금\s*|전혀\s*)?다른/;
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
  // «지금 가격은 확인하지 못했어요» · «가격 기록이 없어요» — 바로 위에서 그 값과 판정을 말했다.
  if (/^(?:price|record)$/.test(denied(s, { M, title: about.title, name: about.name, price: about.price, recorded: !!(about.timing && about.timing.call !== 'unknown') }))) return 'FALSE_UNKNOWN';
  if ((claims(STEADY, said) || (STILL.test(said) && /가격|값|시세|흐름|추이|추세/.test(said))) && !(about.timing && about.timing.call === 'flat')) return 'UNVERIFIED_STEADY';
  if (M && M.named && !M.of(title).rank && NOT_ASKED.test(said)) return 'FALSE_OTHER';
  // 짧게 묶은 말(«「눈물」용으로 표시된»)은 상품 이름이 아니라 성질이다.
  if (mislabelled(nfkc(s).replace(/「([^」\s]{1,6})」/g, '$1').replace(/「[^」]*」/g, ' ').split(nfkc(about.name || '\n')).join(' '), nfkc(`${title} ${about.specs || ''}`))) return 'UNVERIFIED_LABEL';
  if (softened) return '';
  if (claims(ON_SALE, said) && !/라고|라지만|라는|다는/.test(said) && !(about.timing && about.timing.call === 'low')) return 'UNVERIFIED_SALE';
  if (GENUINE.test(said) && !/정품|공식/.test(title)) return 'UNVERIFIED_GENUINE';
  const region = regionOf(said);
  if (region && region !== regionOf(title)) return 'UNVERIFIED_REGION';
  if (SAYS_NEW_TALK.test(said) && usedMark(title)) return 'UNVERIFIED_NEW';
  if (M && M.of(title).rank > 0 && FITS_ASK.test(said)) return 'UNVERIFIED_FIT';
  // «브라운 제품을 원하셔서 BRAUN 면도기를 골랐어요» 의 브라운은 회사다.
  const claimed = [...C.coloursOf(C.plain(C.asBrand(said, title)))];
  if (claimed.length) {
    const has = C.coloursOf(C.plain(title));
    if (!claimed.some(x => has.has(x))) return 'UNVERIFIED_COLOUR';
  }
  return '';
}

/** «요즘 제일 잘 팔리는 거» — 우리는 판매 순위를 모른다. */
const asksPopular = q => /(?:많이|잘|제일)\s*(?:팔리|팔린|나가)|판매\s*(?:순위|량|1\s*위)|베스트\s*셀러|(?:순위|랭킹)(?![가-힣]*권)|(?<!\d)1\s*위|(?:제일|가장)\s*인기/.test(nfkc(q)) || nfkc(q) !== nfkc(q).replace(C.RANKED, '');
/** 순위를 묻는 말을 뗀 질문 («요즘 제일 잘 팔리는 무선 청소기 뭐야?» → «요즘 무선 청소기 뭐야?»). */
const withoutPopular = q => nfkc(q).replace(/(?:(?:제일|가장|많이|잘)\s*)*(?:(?:팔리|팔린|나가)\S*|인기\s*(?:순위|1\s*위|많은|있는)?\S*)|판매\s*(?:순위|량|1\s*위)\S*|베스트\s*셀러\S*|(?:순위|랭킹|(?<!\d)1\s*위)\S*/g, ' ').replace(C.RANKED, ' ');
/** 순위를 모른다고 되풀이하는 문장 — 첫 줄에서 이미 말했다. */
const repeatsUnranked = s => /판매(?:량|\s*순위)|인기|많이\s*팔|잘\s*팔/.test(s) && NEGATES.test(s);

module.exports = {
  modelMatch, asksSpare, wantsEar, silent, isBody, bodyNoun, isRental, isAbroad, abroadTag, median, matcher, unrelated, touches, sift, asksUsed, usedMark, isPart, notice, unclear, differs, tells, lacking, likely, denied, demands, unfounded, asksPopular, withoutPopular, repeatsUnranked, be,
  _internal: { isContract, isSpare, onlyFor, RANGE }
};
