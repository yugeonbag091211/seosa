'use strict';
/**
 * 이름난 회사 — [한글, 상품 이름에 적히는 다른 이름…, 이 말을 함께 적었을 때만(정규식)].
 *
 * «몽블랑 지갑» 을 찾았는데 다른 회사 지갑뿐이면 그 값을 말하지 않고 «찾지 못했다» 고 한다. 이름이 영문으로만 적힌 그 회사 것도 알아본다.
 * 한글 이름이 적힌 상품이 하나라도 있으면 상품 이름을 보고 회사를 알아내므로(_aiidentity), 여기에 없는 회사도 대개는 바르게 읽는다.
 * 흔한 말과 같은 이름(«코치» · «체리» · «세안 후 크림» 의 후 · «케이블 3m»)은 어울리는 상품을 함께 적었을 때만 회사로 읽는다.
 */
module.exports = [
  // 명품 · 가방 · 지갑 · 시계
  ['몽블랑', 'montblanc'], ['구찌', 'gucci'], ['루이비통', 'louis vuitton'], ['프라다', 'prada'], ['미우미우', 'miu miu'], ['에르메스', 'hermes'], ['버버리', 'burberry'], ['생로랑', 'saint laurent', 'ysl'], ['입생로랑', 'ysl', 'yves saint laurent'],
  ['발렌시아가', 'balenciaga'], ['보테가베네타', 'bottega veneta', '보테가 베네타'], ['셀린느', 'celine', '셀린'], ['셀린', 'celine'], ['펜디', 'fendi'], ['지방시', 'givenchy'], ['페라가모', 'ferragamo'], ['발렌티노', 'valentino'], ['로에베', 'loewe'], ['골든구스', 'golden goose'],
  ['마이클코어스', 'michael kors', '마이클 코어스'], ['토리버치', 'tory burch'], ['롱샴', 'longchamp'], ['투미', 'tumi'], ['리모와', 'rimowa'], ['쌤소나이트', 'samsonite', '샘소나이트'], ['아메리칸투어리스터', 'american tourister'], ['MCM', '엠씨엠'],
  ['메종키츠네', 'maison kitsune'], ['톰브라운', 'thom browne'], ['메종마르지엘라', 'maison margiela', '마르지엘라'], ['스톤아일랜드', 'stone island'], ['몽클레르', 'moncler', '몽클레어'], ['몽클레어', 'moncler', '몽클레르'], ['캐나다구스', 'canada goose'], ['무스너클', 'moose knuckles'],
  ['닥스', 'daks'], ['빈폴', 'beanpole'], ['헤지스', 'hazzys'], ['라코스테', 'lacoste'], ['폴로랄프로렌', 'polo ralph lauren', '랄프로렌', '폴로 랄프로렌'], ['랄프로렌', 'ralph lauren'], ['타미힐피거', 'tommy hilfiger', '타미 힐피거'], ['캘빈클라인', 'calvin klein'], ['폴스미스', 'paul smith'],
  ['비비안웨스트우드', 'vivienne westwood'], ['마크제이콥스', 'marc jacobs'], ['루이까또즈', 'louis quatorze'], ['만다리나덕', 'mandarina duck'], ['제이에스티나', 'j.estina', 'jestina'], ['스와로브스키', '스와롭스키', 'swarovski'], ['티파니', 'tiffany'], ['까르띠에', 'cartier'], ['불가리', 'bvlgari'],
  ['로렉스', 'rolex'], ['태그호이어', 'tag heuer'], ['티쏘', 'tissot'], ['해밀턴', 'hamilton'], ['론진', 'longines'], ['파슬', 'fossil'], ['다니엘웰링턴', 'daniel wellington'], ['젠틀몬스터', 'gentle monster'], ['레이밴', 'ray-ban', 'rayban'], ['오클리', 'oakley'],
  ['코치', 'coach', /가방|지갑|백팩|숄더백|크로스백|토트백|벨트/], ['판도라', 'pandora', /팔찌|목걸이|반지|귀걸이|참/], ['오메가', 'omega', /시계|워치/], ['아미', 'ami', /티셔츠|맨투맨|가디건|니트|셔츠|후드/],
  // 옷 · 신발 · 운동
  ['유니클로', 'uniqlo'], ['자라', 'zara'], ['무신사', 'musinsa'], ['탑텐', 'topten'], ['스파오', 'spao'], ['지오다노', 'giordano'], ['리바이스', 'levis', "levi's"], ['커버낫', 'covernat'], ['디스커버리', 'discovery'], ['파타고니아', 'patagonia'], ['코오롱스포츠', 'kolon sport', '코오롱'],
  ['K2', '케이투'], ['네파', 'nepa'], ['아이더', 'eider'], ['컬럼비아', 'columbia'], ['밀레', 'millet', 'miele'], ['머렐', 'merrell'], ['캠프라인', 'campline'], ['트렉스타', 'treksta'], ['프로스펙스', 'prospecs'], ['르무통', 'lemouton', 'le mouton'], ['온러닝', 'on running', '온 클라우드', 'on cloud'],
  ['살로몬', 'salomon'], ['버켄스탁', '버킨스탁', 'birkenstock'], ['닥터마틴', 'dr. martens', 'dr.martens', 'dr martens'], ['스케쳐스', '스케처스', 'skechers'], ['미즈노', 'mizuno'], ['캠퍼', 'camper', /신발|스니커즈|운동화|로퍼|부츠|샌들|구두|슬립온|플랫/], ['락포트', 'rockport'], ['금강제화'], ['탠디', 'tandy'], ['비비안', 'vivien'], ['BYC', '비와이씨'], ['좋은사람들'],
  ['캘러웨이', 'callaway'], ['브리지스톤', 'bridgestone'], ['스릭슨', 'srixon'], ['PXG', '피엑스지'], ['말본', 'malbon'], ['요넥스', 'yonex'], ['윌슨', 'wilson'], ['바볼랏', 'babolat'], ['스노우피크', '스노피크', 'snow peak'], ['헬리녹스', 'helinox'], ['노스피크'], ['네이처하이크', 'naturehike'], ['카파', 'kappa'], ['엄브로', 'umbro'],
  ['게스', 'guess', /청바지|티셔츠|시계|가방|지갑|후드|맨투맨|패딩|자켓|셔츠/], ['챔피온', 'champion', /티셔츠|맨투맨|후드|반팔|바지|셔츠/], ['비너스', 'venus', /속옷|브라|팬티|런닝/], ['트라이', 'try', /속옷|런닝|팬티|내의|브라/], ['핑', 'ping', /드라이버|아이언|퍼터|골프|클럽|우드/],
  ['지프', 'jeep', /텐트|캠핑|유모차|백팩|자켓/], ['버팔로', 'buffalo', /텐트|캠핑|의자|매트/],
  // 화장품 · 향수 · 욕실
  ['헤라', 'hera'], ['에뛰드', 'etude'], ['미샤', 'missha'], ['더페이스샵', 'the face shop'], ['숨37', 'su:m37', 'sum37'], ['오휘', 'ohui'], ['닥터자르트', 'dr.jart', 'dr. jart', 'dr jart'], ['라로슈포제', 'la roche-posay', 'la roche posay'], ['아벤느', 'avene'], ['바이오더마', 'bioderma'], ['유세린', 'eucerin'], ['비쉬', 'vichy'],
  ['아토팜', 'atopalm'], ['제로이드', 'zeroid'], ['아이오페', 'iope'], ['마몽드', 'mamonde'], ['한율', 'hanyul'], ['코스알엑스', 'cosrx'], ['메디힐', 'mediheal'], ['메디큐브', 'medicube'], ['AHC', '에이에이치씨'], ['SK2', 'sk-ii', 'skii', 'sk-2'], ['클리니크', 'clinique'], ['시세이도', 'shiseido'], ['비오템', 'biotherm'], ['겔랑', 'guerlain'],
  ['조말론', 'jo malone'], ['딥티크', 'diptyque'], ['바이레도', 'byredo'], ['르라보', 'le labo'], ['존바바토스', 'john varvatos'], ['톰포드', 'tom ford'], ['아르마니', 'armani'], ['록시땅', '록시탕', 'loccitane', "l'occitane"], ['니베아', 'nivea'], ['도브', 'dove'], ['뉴트로지나', 'neutrogena'], ['케라스타즈', 'kerastase'], ['로레알', 'loreal', "l'oreal"],
  ['엘라스틴', 'elastine', /샴푸|린스|컨디셔너|트리트먼트|헤어/], ['닥터포헤어', 'dr.forhair', 'dr. forhair', 'dr forhair'], ['닥터그루트', 'dr.groot', 'dr. groot'], ['다슈', 'dashu'], ['우르오스', 'ulos', 'ul.os'], ['쉬크', 'schick'], ['조선미녀', 'beauty of joseon'], ['달바', "d'alba", 'dalba'], ['구달', 'goodal'], ['스킨푸드', 'skinfood'], ['아이소이', 'isoi'], ['비오레', 'biore'],
  ['아넷사', 'anessa'], ['아로마티카', 'aromatica'], ['라보에이치', 'labo-h', 'labo h', 'laboh'], ['쿤달', 'kundal'], ['모로칸오일', 'moroccanoil'], ['마녀공장', 'manyo'], ['넘버즈인', 'numbuzin'], ['페리페라', 'peripera'], ['힌스', 'hince'], ['데이지크', 'dasique'],
  ['맥', 'mac', /^(?:맥|mac)\s.*(?:립스틱|쿠션|파운데이션|섀도|블러셔|화장품)/i], ['나스', 'nars', /립스틱|쿠션|파운데이션|섀도|블러셔|컨실러/], ['더후', 'whoo'], ['후', 'whoo', '더후', /^후\s.*(?:크림|에센스|스킨|로션|화장품|세트|쿠션|공진향|천기단|비첩)/], ['크리드', 'creed', /향수|어벤투스/],
  // 주방 · 생활 · 가구
  ['휘슬러', 'fissler'], ['실리트', 'silit'], ['WMF', '베엠에프'], ['르크루제', 'le creuset'], ['스타우브', 'staub'], ['헹켈', 'henckels', '쌍둥이칼'], ['빅토리녹스', 'victorinox'], ['글라스락', 'glasslock'], ['타파웨어', 'tupperware'], ['포트메리온', 'portmeirion'], ['덴비', 'denby'], ['로얄코펜하겐', 'royal copenhagen'],
  ['웨지우드', 'wedgwood'], ['로얄알버트', 'royal albert'], ['이딸라', '이탈라', 'iittala'], ['오덴세', 'odense'], ['키친에이드', 'kitchenaid'], ['네오플램', 'neoflam'], ['까사미아', 'casamia'], ['일룸', 'iloom'], ['허먼밀러', 'herman miller'], ['에이스침대', 'ace bed'], ['지누스', 'zinus'], ['알레르망', 'allerman'], ['이브자리'], ['세사', 'sesa'],
  ['하리오', 'hario'], ['칼리타', 'kalita'], ['보덤', 'bodum'], ['브레빌', 'breville'], ['일리', 'illy'], ['돌체구스토', 'dolce gusto', '돌체 구스토'], ['스타벅스', 'starbucks'], ['무인양품', 'muji'], ['콕시클', 'corkcicle'], ['하이드로플라스크', 'hydro flask'],
  ['좋은느낌'], ['홈스타'], ['유한락스'], ['페브리즈', 'febreze'], ['스카치브라이트', 'scotch-brite', 'scotch brite'], ['3M', '쓰리엠', /테이프|마스크|귀마개|수세미|포스트잇|보안경|장갑|후크|걸이|청소포|사포|방진/], ['페리오', 'perioe'], ['메디안', 'median'], ['센소다인', 'sensodyne'],
  // 가전 · 디지털
  ['SK매직', 'sk magic', '에스케이매직'], ['청호나이스', '청호'], ['교원웰스', '웰스', 'wells'], ['루헨스', 'ruhens'], ['나르왈', 'narwal'], ['보쉬', 'bosch'], ['지멘스', 'siemens'], ['플러스마이너스제로', '±0', '플마제로'], ['기가바이트', 'gigabyte'], ['엑스박스', 'xbox'], ['순토', 'suunto'], ['엡손', 'epson'], ['알파스캔', 'alphascan'], ['뷰소닉', 'viewsonic'],
  ['디베아', 'dibea'], ['카도', 'cado'], ['대웅'], ['리빙웰', 'livingwell'], ['보국'], ['코소리', 'cosori'], ['제닉스', 'xenics'], ['레오폴드', 'leopold'], ['마이크로닉스', 'micronics'], ['바밀로', 'varmilo'], ['키크론', 'keychron'], ['제이씨현'], ['와사비망고', 'wasabi mango'], ['주연테크', 'jooyon'], ['인터픽셀', 'interpixel'],
  ['자브라', 'jabra'], ['에티모틱', 'etymotic'], ['메디니스'], ['워터픽', 'waterpik', 'waterpic'], ['코지마', 'cozyma'], ['휴테크', 'hutech'], ['브람스', 'brams'], ['웰모아'], ['클라윈드', 'klarwind'], ['스메그', 'smeg'], ['루컴즈', 'lucoms'], ['창홍', 'changhong'], ['하이얼', 'haier'], ['라이카', 'leica'], ['탐론', 'tamron'], ['비쎌', 'bissell'], ['카처', 'karcher'],
  ['캐리어', 'carrier', /에어컨|냉장고|냉동고|제습기|공기청정기|냉난방/], ['한일', 'hanil', /선풍기|믹서|전기|장판|매트|히터|가습기|서큘레이터/], ['대우', 'daewoo', /전자레인지|냉장고|세탁기|선풍기|히터|에어컨|밥솥|TV|티비|건조기/i], ['레이저', 'razer', /키보드|마우스|헤드셋|마우스패드/], ['브라더', 'brother', /프린터|복합기|재봉틀|미싱|라벨/],
  ['체리', 'cherry', /키보드/], ['덱', 'deck', /키보드/], ['콕스', 'cox', /키보드|마우스|헤드셋|스피커/], ['녹스', 'knox', /키보드|마우스|케이스/], ['크로스오버', 'crossover', /모니터/], ['켄트', 'kent', /칫솔/], ['라이온', 'lion', /칫솔|치약/], ['샤크', 'shark', /청소기|드라이|고데기/],
  // 아기 · 반려동물
  ['마미포코', 'mamypoko'], ['보솜이', 'bosomi'], ['나비잠'], ['킨도', 'kindoh'], ['밤보네이처', 'bambo nature'], ['페넬로페', 'penelope'], ['앱솔루트', 'absolute'], ['노발락', 'novalac'], ['압타밀', 'aptamil'], ['닥터브라운', "dr.brown", "dr. brown", 'dr brown'], ['더블하트', 'pigeon'], ['스토케', 'stokke'], ['부가부', 'bugaboo'], ['싸이벡스', '사이벡스', 'cybex'],
  ['브라이택스', '브라이텍스', 'britax'], ['다이치', 'daiichi'], ['잉글레시나', 'inglesina'], ['뉴나', 'nuna'], ['줄즈', 'joolz'], ['실바니안', 'sylvanian'], ['콩순이'], ['뽀로로', 'pororo'], ['로얄캐닌', 'royal canin'], ['힐스', 'hills', "hill's"], ['오리젠', 'orijen'], ['아카나', 'acana'], ['퓨리나', 'purina'], ['ANF', '에이엔에프'], ['위스카스', 'whiskas'],
  ['내추럴발란스', 'natural balance', '네츄럴발란스', '내추럴 발란스'], ['네츄럴코어', 'natural core', '내추럴코어'], ['지위픽', '지위피크', 'ziwi peak', 'ziwipeak'], ['카길', 'cargill'], ['하림펫푸드', '하림 펫푸드'],
  ['조이', 'joie', /유모차|카시트/], ['페도라', 'fedora', /유모차|카시트/], ['리안', 'ryan', /유모차|카시트/], ['에그', 'egg', /유모차/], ['오르빗', 'orbit', /유모차|카시트/], ['타보', 'tavo', /유모차|카시트/], ['와이업', 'yup', /유모차|카시트/], ['콤비', 'combi', /유모차|카시트/], ['임페리얼', 'imperial', /분유/], ['힙', 'hipp', /분유|이유식/],
  ['리베로', 'libero', /기저귀/], ['군', 'goon', /기저귀/], ['나우', 'now', /사료/], ['뉴트로', 'nutro', /사료/], ['시저', 'cesar', /사료|간식|캔/],
  // 먹을거리 · 건강식품
  ['동원', 'dongwon'], ['사조'], ['종가집', '종가', 'jongga'], ['샘표'], ['해찬들'], ['카누', 'kanu'], ['이디야', 'ediya'], ['폴바셋', 'paul bassett'], ['칠성'], ['아이시스', 'icis'], ['백산수'], ['아임닭'], ['정관장', 'cheongkwanjang'], ['종근당', 'chong kun dang'], ['고려은단'], ['뉴트리원', 'nutrione'], ['센트룸', 'centrum'], ['솔가', 'solgar'],
  ['나우푸드', 'now foods', '나우푸즈'], ['닥터베스트', "doctor's best", 'doctors best'], ['락토핏', 'lactofit', 'lacto-fit'], ['천지양'], ['한삼인'], ['여에스더', 'esther formula'], ['듀오락', 'duolac'], ['세노비스', 'cenovis'], ['암웨이', 'amway'], ['얼라이브', 'alive']
];
