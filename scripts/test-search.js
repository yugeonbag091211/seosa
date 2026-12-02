#!/usr/bin/env node
process.env.NODE_ENV = 'test';
process.env.SEOSA_TEST_MALL = 'TEST_MALL';
/*
 * 검색 품질 회귀 테스트 — 쿠팡 호출 0회 / Supabase 접근 0회.
 *
 *   node scripts/test-search.js
 *
 * 여기 나오는 상품명은 지어낸 것이 아니다. 2026-08-09~10 에 실제로
 * coupang_search_cache 에 들어 있던 응답 466건에서 그대로 가져온 것이고,
 * 각 검사는 그때 실측으로 확인된 문제 하나에 대응한다.
 *
 * 무엇을 지키는가
 *   ① 한 토큰만 걸려서 엉뚱한 상품이 통과하는 일 (실측 104건)
 *   ② 표기가 달라서 정답을 통째로 버리는 일       (실측 104건)
 *   ③ 숫자가 용량 표기에 걸리는 일                (16인치 ↔ 16GB)
 *   ④ 가격이 싸다는 이유로 관련도 낮은 상품이 위로 올라오는 일
 *   ⑤ title 로 서로 다른 상품을 합치는 일
 *   ⑥ 오타 보정이 검색 의도를 바꾸는 일
 */
'use strict';

const S = require('../api/_search');

let pass = 0, fail = 0;

function check(ok, label, detail) {
  if (ok) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail === undefined ? '' : '  — ' + JSON.stringify(detail)}`); }
}
function section(name) { console.log(`\n${name}`); }

/** 점수 한 건. titles 를 주면 브랜드 판정에 쓴다(실제 검색과 같은 조건). */
function score(keyword, title, titles) {
  const a = S.analyzeQuery(keyword, { titles: titles || [title] });
  return S.scoreTitle(a, title).score;
}

/* ================================================================ *
 *  1. 검색어 정규화
 * ================================================================ */
section('1. 검색어 정규화');

check(S.normalizeText('  LG   그램  ') === 'lg 그램', '앞뒤·연속 공백 정리');
check(S.normalizeText('ＬＧ 그램') === 'lg 그램', '전각 영문 → 반각 소문자');
check(S.normalizeText('LG전자 14ZD95U-GX56K') === 'lg전자 14zd95u gx56k', '특수문자는 토큰 경계로');
check(S.normalizeText('아이패드/11프로(검정)') === '아이패드 11프로 검정',
      '괄호·슬래시 제거', S.normalizeText('아이패드/11프로(검정)'));
check(S.canonicalKey('무선 이어폰') === S.canonicalKey('무선이어폰'), '띄어쓰기 차이는 같은 키');
check(S.canonicalKey('무선 이어폰') !== S.canonicalKey('유선 이어폰'), '다른 말은 다른 키');

check(JSON.stringify(S.splitTokens('코어ultra5')) === '["코어","ultra5"]',
      '한글/영문 경계에서 끊는다', S.splitTokens('코어ultra5'));
check(JSON.stringify(S.splitTokens('11프로')) === '["11","프로"]',
      '숫자/한글 경계에서 끊는다', S.splitTokens('11프로'));
check(JSON.stringify(S.splitTokens('14zd95u')) === '["14zd95u"]',
      '모델명은 쪼개지 않는다', S.splitTokens('14zd95u'));

/*
 * 회귀. 인코딩이 깨진 검색어("������Ʈ")가 그대로 들어와 쿠팡 호출 1회를
 * 쓰고, 무관한 인기상품 9행이 products 에 저장된 적이 있다.
 * api/search.js 는 토큰이 0개면 쿠팡을 부르기 전에 400 으로 끊는다.
 */
check(S.splitTokens(S.normalizeText('���Ʈ')).length === 0,
      '깨진 문자만 있는 검색어는 토큰이 0개',
      S.splitTokens(S.normalizeText('���Ʈ')));
check(S.splitTokens(S.normalizeText('!!! ??? ...')).length === 0,
      '특수문자만 있는 검색어도 토큰이 0개');
check(S.splitTokens(S.normalizeText('노트북')).length === 1, '멀쩡한 검색어는 통과');

/* ================================================================ *
 *  2. 정확한 상품명 / 브랜드+제품 / 모델번호
 * ================================================================ */
section('2. 정확한 상품명 · 브랜드 + 제품 · 모델번호');

const GRAM_TITLES = [
  'LG전자 2025 그램 프로 AI 16 코어 Ultra5',
  'LG전자 2026 그램 AI 16 라이젠 AI 400 시리즈, 에어로미늄 화이트, 256GB, 16GB, WIN11 Home, 16Z95U-GR5EK',
  'LG전자 2024 그램 15 코어 Ultra5, 에센스 화이트, 256GB, 16GB, WIN11 Home, 15Z90S-GA5VK',
  'LG전자 2025 그램 프로 17 코어 Ultra5 지포스 RTX 5050'
];

const exactPro16 = score('LG 그램 프로 16', GRAM_TITLES[0], GRAM_TITLES);
const nonPro16   = score('LG 그램 프로 16', GRAM_TITLES[1], GRAM_TITLES);
const gram15     = score('LG 그램 프로 16', GRAM_TITLES[2], GRAM_TITLES);

check(exactPro16 === 1, '정확히 맞는 상품은 1.0', exactPro16);
check(exactPro16 > nonPro16, '"프로" 가 빠진 상품은 아래', { exactPro16, nonPro16 });
check(nonPro16 > gram15, '16인치가 아닌 15인치는 더 아래', { nonPro16, gram15 });

// ③ 숫자가 용량에 걸리는 문제 — 15인치 제품은 "16GB" 때문에 16 이 맞은 것으로 세면 안 된다
const a15 = S.analyzeQuery('LG 그램 프로 16', { titles: GRAM_TITLES });
check(S.scoreTitle(a15, GRAM_TITLES[2]).misses.indexOf('16') > -1,
      '숫자 16 이 램 용량 16GB 에 걸리지 않는다', S.scoreTitle(a15, GRAM_TITLES[2]).misses);

const LAPTOP_TITLES = [
  '(LG전자) LG 그램 AI AMD 14ZD95U-GX56K (Ryzen AI 5 435/16GB/256GB/FD)',
  'LG그램2026 14ZD95U-GX56K AMD 라이젠 AI 5 16GB 256GB 프리도스, 실버',
  'LG전자 2026 그램 AI 16 코어 Ultra5, 스노우 화이트, 16ZB90S-GA5PK, 512GB, 16GB, WIN11 Home',
  'LG전자 2026 그램14 14ZD95U-GX5WK 키보드키커버 키스킨 실리스킨 키덮개 액체유입방지'
];
const modelExact  = score('LG전자 LG그램 14ZD95U', LAPTOP_TITLES[0], LAPTOP_TITLES);
const modelWrong  = score('LG전자 LG그램 14ZD95U', LAPTOP_TITLES[2], LAPTOP_TITLES);
const modelAccess = score('LG전자 LG그램 14ZD95U', LAPTOP_TITLES[3], LAPTOP_TITLES);

check(modelExact >= S.MIN_SCORE, '모델번호가 맞는 상품은 통과', modelExact);
check(modelWrong < S.MIN_SCORE, '모델번호가 다른 노트북은 제외 (예전에는 "LG전자" 하나로 통과했다)', modelWrong);
check(modelAccess < modelExact, '같은 모델번호를 단 키스킨은 본품보다 아래', { modelExact, modelAccess });

/* ================================================================ *
 *  3. 띄어쓰기 / 영문·한글 변형
 * ================================================================ */
section('3. 띄어쓰기 · 영문/한글 변형');

check(score('무선이어폰', '필립스 무선 ENC노이즈캔슬링 블루투스 이어폰') >= S.MIN_SCORE,
      '"무선이어폰"(붙여씀) 으로 "무선 … 이어폰" 을 찾는다',
      score('무선이어폰', '필립스 무선 ENC노이즈캔슬링 블루투스 이어폰'));
check(score('무선 이어폰', 'QCY 블루투스 이어폰') >= S.MIN_SCORE,
      '"무선 이어폰" 으로 "블루투스 이어폰" 을 찾는다 (동의어)');
check(score('빨대텀블러', '디유 더블벤티 대용량 텀블러 빨대 스텐 보온보냉') >= S.MIN_SCORE,
      '"빨대텀블러" → "텀블러 … 빨대" (합성어 분해)');
check(score('전기포트', '키친아트 솔리드 전기주전자, KAEK-B1500FT') >= S.MIN_SCORE,
      '"전기포트" → "전기주전자" (동의어)');
check(score('서큘레이터', '홈플래닛 에어 써큘레이터') >= S.MIN_SCORE,
      '"서큘레이터" → "써큘레이터" (표기 차이)');
check(score('여행용 캐리어', '트립앤라인 브릭 캐리어') >= S.MIN_SCORE,
      '"여행용" 접미사가 달라도 찾는다');
check(score('차량용 햇빛 가리개', '솔라보 티타늄 코팅 자동차 앞유리 햇빛가리개 원터치') >= S.MIN_SCORE,
      '"차량용 햇빛 가리개" → "자동차 … 햇빛가리개"');
check(score('LG 그램 프로 16', 'LG전자 2025 그램 Pro AI 16 WQXGA 코어Ultra7') >= 0.9,
      '한글 "프로" ↔ 영문 "Pro"');

/* ================================================================ *
 *  4. 너무 일반적인 검색어 / 관련 없는 유사 상품명
 * ================================================================ */
section('4. 일반적인 검색어 · 무관한 상품');

// 실측: keyword='수영복' 으로 저장된 쿠팡 상품이 화장지·건전지·쌀이었다
['쿠팡베이직 네추럴 3겹 천연펄프 롤화장지 30m, 30개입, 1개',
 '듀라셀 알카라인 AA 건전지, 20개입, 1개',
 '안성마춤농협 경기미 안성골 호랭이쌀 추청 특등급, 10kg, 1개'].forEach(t => {
  check(score('수영복', t) < S.MIN_SCORE, `"수영복" 에 무관 상품 제외 — ${t.slice(0, 18)}…`, score('수영복', t));
});

// 브랜드가 다른 상품 — 실측에서 "11프로" 부분 일치로 통과했다
const IPAD_TITLES = [
  '아이패드 프로11 M4 케이스 포함 10세대 4세대 에어5 호환 키보드 9세대 에어11 프로11 마우스패드',
  '레노버 탭 P11 프로 M10 플러스 리전Y700 심플 캐릭터 거치대 펜홀더 플립 가죽 태블릿 케이스',
  '아이패드 키보드 케이스 터치패드 11프로 에어5/4/3/2 9/8/7/6/5세대 (키스킨증정)',
  '월드온 태블릿 케이스 핸드 스트랩 회전케이스 범퍼케이스 실리콘케이스 A9플러스 에어11 프로13 에어13'
];
const ipadOk    = score('아이패드 11프로 케이스 검정', IPAD_TITLES[0], IPAD_TITLES);
const lenovoBad = score('아이패드 11프로 케이스 검정', IPAD_TITLES[1], IPAD_TITLES);
check(ipadOk >= S.MIN_SCORE, '아이패드 케이스는 통과', ipadOk);
check(lenovoBad < S.MIN_SCORE, '레노버 탭 케이스는 제외 (브랜드 불일치)', lenovoBad);
check(ipadOk > lenovoBad, '아이패드가 레노버보다 위', { ipadOk, lenovoBad });

// 한 글자 토큰은 아무 데나 걸린다 — 판단 근거로 쓰지 않는다
check(S.analyzeQuery('가').tokens.length === 1, '한 글자도 토큰으로는 만든다');
check(score('노트북', 'HP 2025 VICTUS 15 GAMING LAPTOP 15.6 라이젠9') >= S.MIN_SCORE,
      '일반 검색어 "노트북" 은 LAPTOP 표기도 찾는다');

/* ================================================================ *
 *  5. 중복 제거 — product_id + mall 만 본다
 * ================================================================ */
section('5. 중복 제거');

const dup = S.dedupeItems([
  { productId: '100', mall: '쿠팡', title: '암막커튼', lprice: 109000 },
  { productId: '100', mall: '쿠팡', title: '암막커튼', lprice: 39900 },
  { productId: '100', mall: '쿠팡', title: '암막커튼', lprice: 75000 }
]);
check(dup.items.length === 1, '같은 product_id + mall 은 한 건으로');
check(dup.items[0].lprice === 39900, '겹치면 싼 쪽을 남긴다 (순서에 기대지 않는다)', dup.items[0].lprice);
check(dup.removed === 2, '접은 건수를 알려준다', dup.removed);

const sameTitle = S.dedupeItems([
  { productId: '53530143052', mall: '네이버', title: '로랜텍 커널형 버즈 RSM-R510 블랙', lprice: 20000 },
  { productId: '53530143052', mall: '네이버쇼핑', title: '로랜텍 커널형 버즈 RSM-R510 블랙', lprice: 21000 }
]);
check(sameTitle.items.length === 2,
      '상품명이 같아도 mall 이 다르면 합치지 않는다 (실측 64그룹)', sameTitle.items.length);

const optionDiff = S.dedupeItems([
  { productId: '900', mall: '쿠팡', title: '텀블러 500ml', lprice: 10000 },
  { productId: '901', mall: '쿠팡', title: '텀블러 900ml', lprice: 14000 }
]);
check(optionDiff.items.length === 2, '판매 단위가 다르면 다른 상품이다');

const noId = S.dedupeItems([
  { productId: '', mall: '쿠팡', title: 'A', lprice: 1000 },
  { productId: '', mall: '쿠팡', title: 'B', lprice: 2000 }
]);
check(noId.items.length === 2, '식별자가 없으면 합치지 않는다 (title 로 합치지 않는다)');

/* ================================================================ *
 *  6. 정렬 — 싸다고 위로 올라오면 안 된다
 * ================================================================ */
section('6. 정렬 (관련도 → 신뢰도 → 가격)');

const sorted = S.sortByRelevance([
  { title: '싼데 관련 없음', relevance: 0.35, lprice: 1000,  trust: { score: 90 } },
  { title: '딱 맞는 상품',   relevance: 0.95, lprice: 90000, trust: { score: 80 } },
  { title: '맞는데 비쌈',    relevance: 0.95, lprice: 99000, trust: { score: 80 } },
  { title: '맞는데 신뢰↓',   relevance: 0.95, lprice: 50000, trust: { score: 10 } }
]);
check(sorted[0].title === '딱 맞는 상품', '관련도가 가장 높고 신뢰도 높은 것이 1위', sorted[0].title);
check(sorted[3].title === '싼데 관련 없음',
      '가격이 1/90 이어도 관련도가 낮으면 맨 아래', sorted.map(x => x.title));
check(sorted[1].title === '맞는데 비쌈' && sorted[2].title === '맞는데 신뢰↓',
      '같은 관련도 계단에서는 신뢰도가 가격보다 먼저', sorted.map(x => x.title));

const tie = S.sortByRelevance([
  { title: '비쌈', relevance: 0.9, lprice: 20000, trust: { score: 80 } },
  { title: '쌈',   relevance: 0.9, lprice: 10000, trust: { score: 80 } }
]);
check(tie[0].title === '쌈', '관련도·신뢰도가 같으면 싼 쪽이 위');

/*
 * 회귀. 관련도를 0.1 계단으로 묶었더니 0.88 과 0.80 이 한 칸에 들어가서
 * 7,980원짜리 키스킨이 1,799,000원짜리 노트북 본품 위에 섰다
 * (브라우저 검증에서 "LG전자 LG그램 14ZD95U" 로 실제 재현됐다).
 */
const accessoryOrder = S.sortByRelevance([
  { title: '키스킨(액세서리)', relevance: 0.80, lprice: 7980,    trust: { score: 90 } },
  { title: '노트북 본품',      relevance: 0.88, lprice: 1799000, trust: { score: 90 } }
]);
check(accessoryOrder[0].title === '노트북 본품',
      '0.88 이 0.80 보다 확실히 위 — 계단 경계로 순서가 뒤집히지 않는다',
      accessoryOrder.map(x => x.title));

/* ================================================================ *
 *  7. rankItems — 걸러내기 + 중복 제거 + relevance 부여
 * ================================================================ */
section('7. rankItems');

const ranked = S.rankItems('수영복', [
  { productId: '1', mall: '쿠팡', title: '나이키 여성 원피스 수영복', lprice: 30000 },
  { productId: '2', mall: '쿠팡', title: '풀무원샘물 생수 무라벨, 1L, 24개', lprice: 9000 },
  { productId: '1', mall: '쿠팡', title: '나이키 여성 원피스 수영복', lprice: 28000 }
]);
check(ranked.items.length === 1, '무관 1건 제외 + 중복 1건 통합', ranked.items.length);
check(ranked.items[0].lprice === 28000, '중복은 싼 쪽', ranked.items[0].lprice);
check(ranked.dropped === 1 && ranked.removed === 1, '제외/통합 건수를 각각 보고', ranked);
check(ranked.items[0].relevance > 0, 'relevance 가 붙는다', ranked.items[0].relevance);

const allBad = S.rankItems('수영복', [
  { productId: '9', mall: '쿠팡', title: '펩시 제로슈거 라임', lprice: 1000 }
]);
check(allBad.allBelow === true && allBad.items.length === 0,
      '전부 무관하면 응답을 통째로 버린다 (예전에 홈에 펩시가 떴다)');

const noKeyword = S.rankItems('', [{ productId: '1', mall: '쿠팡', title: '아무거나', lprice: 1 }]);
check(noKeyword.items.length === 1, '검색어가 없으면 거르지 않는다 (판단 근거가 없다)');

/* ================================================================ *
 *  8. 오타 / 자판 / 띄어쓰기 보정
 * ================================================================ */
section('8. 검색어 보정');

const DICT = ['무선 이어폰', '노트북', '스마트워치', '텀블러', '아이폰', '수영복', '제트스트림 리필심'];

check(S.toJamo('텀블러') === 'ㅌㅓㅁㅂㅡㄹㄹㅓ', '한글 자모 분해', S.toJamo('텀블러'));
check(S.editDistance('abc', 'acb') === 1, '인접 전치는 거리 1');

const typo = S.suggestKeywords('텀블르', DICT);
check(typo.corrected === '텀블러' && typo.reason === 'typo', '한 글자 오타 보정', typo);

const spacing = S.suggestKeywords('무선이어폰', DICT);
check(spacing.corrected === '무선 이어폰' && spacing.reason === 'spacing',
      '띄어쓰기 차이는 오타가 아니라 표기 차이로 구분', spacing);

const layout = S.fromKeyboardLayout('dkdlvhs');
check(layout === '아이폰', '영문 자판으로 친 한글 되돌리기', layout);
const layoutSug = S.suggestKeywords('dkdlvhs', DICT);
check(layoutSug.corrected === '아이폰' && layoutSug.reason === 'layout', '자판 오타 제안', layoutSug);

// ⑥ 보정이 의도를 바꾸면 안 된다
check(S.suggestKeywords('노트북', DICT).corrected === null,
      '사전에 있는 말은 보정하지 않는다');
check(S.suggestKeywords('수영복', DICT).corrected === null,
      '멀쩡한 검색어를 다른 말로 바꾸지 않는다');
check(S.suggestKeywords('선풍기', DICT).corrected === null,
      '사전에 없어도 닮은 말이 없으면 억지로 제안하지 않는다', S.suggestKeywords('선풍기', DICT));
check(S.suggestKeywords('노트북', DICT).corrected !== '스마트워치',
      '거리가 먼 말을 제안하지 않는다');
check(S.fromKeyboardLayout('노트북') === '', '이미 한글이면 자판 변환하지 않는다');
check(S.fromKeyboardLayout('gram16') === '', '숫자가 섞이면 자판 변환하지 않는다');

const alts = S.suggestKeywords('무선 이어폰 케이스', DICT);
check(alts.alternatives.indexOf('무선 이어폰') > -1,
      '0건일 때 겹치는 검색어를 대체안으로 제시', alts.alternatives);

const noAlt = S.suggestKeywords('zzz없는말zzz', DICT);
check(noAlt.alternatives.length === 0,
      '겹치는 게 없으면 아무 말이나 들이밀지 않는다', noAlt.alternatives);

/*
 * 회귀. 프론트는 검색할 때마다 /api/stats 로 검색어를 집계한다.
 * 그래서 오타를 한 번 검색하면 그 오타가 search_stats 에 들어가고,
 * 다음 검색부터 "사전에 있는 말" 이 되어 보정이 멈췄다.
 * (브라우저 검증에서 실제로 재현됐다 — "텀블르" 를 검색해도 제안이 안 떴다)
 */
const polluted = DICT.concat(['텀블르']);
check(S.suggestKeywords('텀블르', polluted).corrected === null,
      '기본값은 그대로 — 사전에 있으면 보정하지 않는다');
check(S.suggestKeywords('텀블르', polluted).alternatives.indexOf('텀블러') > -1,
      '사전에 있어도 대체 검색어는 계속 준다',
      S.suggestKeywords('텀블르', polluted).alternatives);
check(S.suggestKeywords('텀블르', polluted, { excludeSelf: true }).corrected === '텀블러',
      'excludeSelf: 내가 방금 남긴 검색 기록은 "맞는 말" 의 근거가 아니다',
      S.suggestKeywords('텀블르', polluted, { excludeSelf: true }));

/* ================================================================ *
 *  8-b. 추천 후보 품질  (isValidSuggestion)
 *
 *  "이런 검색어는 어떠세요" 에 올라가는 말은 사용자가 친 말이 아니라
 *  우리가 고른 말이다. 상품과 무관한 소음이 그 자리에 올라가면 안 된다.
 *
 *  실제 사고: 사용자가 'dkdlvhs' 를 검색 → 자판 보정으로 '아이폰' 을
 *  찾은 뒤 주변어를 고르는 과정에서 '앙 기모찌' 가 대체 검색어로 나갔다.
 *  사전은 search_stats 를 그대로 받아 오는데, 그 표에는 사람이 친 말이
 *  전부 들어 있기 때문이다 (운영 48종 중 11종은 대응 상품이 0개다).
 * ================================================================ */
section('8-b. 추천 후보 품질');

/* ── 형태만 보고 거를 수 있는 것 ── */
const NOISE = ['', '   ', 'ㅋㅋㅋㅋ', 'ㅎㅎㅎㅎ', 'ㅇㅇ', 'ㄱㄱ', 'zzz없는말zzz',
               'asdfgh', 'qwer', '123456', '!!!!!!!!', 'https://example.com',
               'someone@example.com', '010-1234-5678', 'testtesttest', 'test',
               '테스트', '__schema_check__', 'dkdlvhs', 'dldjvhs', '안녕하세요',
               '앙 기모찌'];
NOISE.forEach(function(n) {
  check(S.isValidSuggestion(n) === false, 'isValidSuggestion 차단: ' + JSON.stringify(n));
});

/* ── 진짜 상품 검색어는 통과해야 한다 (운영 키워드에서 뽑은 표본) ── */
const REAL = ['노트북', '무선 이어폰', '아이폰 17 프로', '텀블러', '수영복', '얼후', '만두',
              'LG전자 LG그램 14ZD95U', '에이수스 2025 비보북 16 코어Ultra5',
              '온더바디 코튼풋 발을씻자', '아픔이 길이 되려면', '안녕', '신라면',
              'HOMEY NEST 사무용의자', '고스트 불빛 반지', '보스대디 씻발 발등까지',
              '유한락스1리터 x12개', '912 니치향수 승무원', 'lg 16'];
REAL.forEach(function(k) {
  check(S.isValidSuggestion(k) === true, 'isValidSuggestion 통과: ' + JSON.stringify(k));
});

/* ================================================================ *
 *  Test 1 — 이상한 추천어 차단
 * ================================================================ */
section('8-b Test 1. 오염된 사전에서 이상한 추천어를 걸러낸다');

const pollutedDict = [
  '아이폰',
  '아이폰 17',
  '아이폰 17 프로',
  '앙 기모찌',
  'ㅋㅋㅋㅋ',
  'zzz없는말zzz',
  '안녕하세요'
];

const result = S.suggestKeywords('dkdlvhs', pollutedDict);

check(
  result.alternatives.indexOf('앙 기모찌') === -1,
  '비상품/밈 검색어는 추천하지 않는다',
  result.alternatives
);

check(
  result.alternatives.indexOf('ㅋㅋㅋㅋ') === -1,
  '반복 문자는 추천하지 않는다',
  result.alternatives
);

check(
  result.alternatives.indexOf('zzz없는말zzz') === -1,
  '의미 없는 문자열은 추천하지 않는다',
  result.alternatives
);

check(
  result.alternatives.indexOf('안녕하세요') === -1,
  '대화체 문장은 추천하지 않는다',
  result.alternatives
);

/* ================================================================ *
 *  Test 2 — 정상 상품 검색어는 유지
 * ================================================================ */
section('8-b Test 2. 관련 상품 검색어 추천은 그대로 유지');

check(
  result.alternatives.indexOf('아이폰 17 프로') > -1 ||
  result.corrected === '아이폰',
  '관련 상품 검색어 추천은 유지한다',
  result
);

check(
  result.corrected === '아이폰' && result.reason === 'layout',
  '자판 보정 자체는 그대로 동작한다',
  result
);

check(
  result.alternatives.indexOf('아이폰 17') > -1 && result.alternatives.indexOf('아이폰 17 프로') > -1,
  '같은 계열 상품 검색어는 두 개 다 남는다',
  result.alternatives
);

/* ================================================================ *
 *  Test 3 — search_stats 오염 회귀
 *
 *  프론트는 검색할 때마다 /api/stats 로 그 말을 집계한다. 그래서 오타도
 *  밈도 전부 search_stats 에 남고, 그대로 사전이 된다. "표에 있다" 는
 *  "쓸 만한 검색어다" 와 다르다.
 * ================================================================ */
section('8-b Test 3. 오염된 search_stats 를 사전으로 써도 안전하다');

const pollutedStats = [
  '텀블러',
  '텀블르',
  '앙 기모찌',
  'ㅋㅋㅋㅋ',
  '노트북'
];

const typoResult = S.suggestKeywords(
  '텀블르',
  pollutedStats,
  { excludeSelf: true }
);

check(
  typoResult.corrected === '텀블러',
  '오염된 search_stats 가 오타 보정을 막지 않는다',
  typoResult
);

check(
  typoResult.alternatives.indexOf('앙 기모찌') === -1,
  '오염된 search_stats 의 비정상 검색어를 추천하지 않는다',
  typoResult.alternatives
);

check(
  typoResult.alternatives.indexOf('ㅋㅋㅋㅋ') === -1,
  '오염된 search_stats 의 반복 문자를 추천하지 않는다',
  typoResult.alternatives
);

check(
  typoResult.alternatives.indexOf('텀블르') === -1,
  'excludeSelf 로 뺀 자기 자신은 대체안에도 올라오지 않는다',
  typoResult.alternatives
);

/* ================================================================ *
 *  Test 4 — 관련 없는 정상 단어도 차단
 *
 *  멀쩡한 상품 검색어라도 지금 찾는 것과 관계없으면 소음이다.
 * ================================================================ */
section('8-b Test 4. 관련 없는 정상 상품어도 추천하지 않는다');

const unrelated = S.suggestKeywords(
  '아이폰',
  [
    '아이폰',
    '아이폰 17',
    '아이폰 17 프로',
    '수영복',
    '선풍기',
    '노트북'
  ]
);

check(
  unrelated.alternatives.indexOf('수영복') === -1,
  '관련 없는 상품은 추천하지 않는다 (수영복)',
  unrelated.alternatives
);

check(
  unrelated.alternatives.indexOf('선풍기') === -1,
  '관련 없는 상품은 추천하지 않는다 (선풍기)',
  unrelated.alternatives
);

check(
  unrelated.alternatives.indexOf('노트북') === -1,
  '관련 없는 상품은 추천하지 않는다 (노트북)',
  unrelated.alternatives
);

check(
  unrelated.alternatives.indexOf('아이폰 17') > -1,
  '같은 계열은 남긴다 (거르기만 하는 게 목적이 아니다)',
  unrelated.alternatives
);

/* ── 관련성 하한 — 사고의 직접 원인 ── */
section('8-b. 관련성 하한 (MIN_SUGGEST_SIMILARITY)');

/*
 * '앙 기모찌' 는 '아이폰' 과 자모 유사도 0.556 이었다. 옛 문턱 0.5 를
 * 아슬아슬하게 넘어서 대체 검색어로 나갔다. 진짜 오타는 훨씬 더 닮았다
 * ('텀블르' vs '텀블러' = 0.875).
 */
const jsim = function(a, b) {
  const A = S.toJamo(S.canonicalKey(a)), B = S.toJamo(S.canonicalKey(b));
  return 1 - S.editDistance(A, B) / (Math.max(A.length, B.length) || 1);
};
check(S.MIN_SUGGEST_SIMILARITY >= 0.7,
      '관련성 하한이 0.7 이상이다', S.MIN_SUGGEST_SIMILARITY);
check(jsim('텀블르', '텀블러') >= S.MIN_SUGGEST_SIMILARITY,
      '진짜 오타는 하한을 넘는다', jsim('텀블르', '텀블러').toFixed(3));
check(jsim('아이폰', '앙 기모찌') < S.MIN_SUGGEST_SIMILARITY,
      '남남인 말은 하한을 넘지 못한다', jsim('아이폰', '앙 기모찌').toFixed(3));

/* ── 사용자가 친 말 자체는 막지 않는다 ── */
section('8-b. 차단 대상은 추천 후보뿐 — 사용자 입력은 그대로 검색한다');

/*
 * isValidSuggestion 은 "우리가 권하는 말" 에만 쓴다. 사용자가 무엇을 치든
 * 검색은 그대로 하고 결과도 그대로 보여준다. 검색어 정규화·토큰화 경로가
 * 이 필터를 타지 않는다는 사실을 고정해 둔다.
 */
check(S.normalizeText('앙 기모찌') === '앙 기모찌',
      '사용자가 친 말은 정규화 단계에서 지워지지 않는다', S.normalizeText('앙 기모찌'));
check(S.splitTokens(S.normalizeText('앙 기모찌')).length > 0,
      '사용자가 친 말은 토큰화도 정상 동작한다');

/* ================================================================ *
 *  9. 가격 시스템을 건드리지 않았는지
 * ================================================================ */
section('9. 가격 시스템 불변 조건');

const shop = require('../api/_shop');
check(typeof shop.relevantItems === 'function' && typeof shop.recordPrices === 'function',
      '_shop 공개 함수는 그대로');

/*
 * 75,000원 커튼 사고 재발 방지 — 어느 함수가 막고 있는지 정확히 겨눈다.
 *
 * 이 단언은 원래 shop.relevantItems 가 옵션 중복을 접는다고 봤는데, 그 함수는
 * 검색어 관련도만 거른다. 접는 일은 처음부터 두 곳이 나눠 맡고 있었다
 * (origin/main 의 relevantItems 도 같은 모양이라 회귀가 아니라 오단언이었다).
 *
 *   _coupang.collapseOptions  같은 productId 를 최저가 한 건으로 접는다.
 *                             searchCoupang 의 API 경로·캐시 경로 양쪽에서
 *                             무조건 돈다.
 *   _shop.recordPrices        저장 직전 (pid, mall, vid) 로 한 번 더 접고,
 *                             겹치면 싼 쪽을 남긴다 (순서에 기대지 않는다).
 *                             → scripts/test-price.js 'Test 5' 가 덮는다.
 *
 * 그래서 여기서는 실제로 접는 함수를 부른다.
 */
const { collapseOptions } = require('../api/_coupang');
const folded = collapseOptions([
  { productId: '8729454920', mall: '쿠팡', title: '암막커튼 방한 차광', lprice: 109000 },
  { productId: '8729454920', mall: '쿠팡', title: '암막커튼 방한 차광', lprice: 39900 }
]);
check(folded.length === 1 && folded[0].lprice === 39900,
      '옵션 중복은 최저가 한 건으로 (75,000원 커튼 사고 재발 방지)', folded);

// relevantItems 는 관련도만 본다 — 접지 않는다는 사실 자체를 고정해 둔다.
const rel = shop.relevantItems('암막커튼', [
  { productId: '8729454920', mall: '쿠팡', title: '암막커튼 방한 차광', lprice: 109000 },
  { productId: '8729454920', mall: '쿠팡', title: '무선 이어폰', lprice: 39900 }
]);
check(rel.kept.length === 1 && rel.kept[0].lprice === 109000,
      'relevantItems 는 검색어와 무관한 행만 거른다 (가격 접기는 하지 않는다)', rel.kept);

check(S.rankItems('텀블러', [
  { productId: 'x', mall: '쿠팡', title: '스탠리 텀블러', lprice: 30000, itemId: 'i1', vendorItemId: 'v1' }
]).items[0].vendorItemId === 'v1', 'itemId / vendorItemId 는 손대지 않는다');

/* ================================================================ *
 *  8. 쇼핑몰 우선순위
 *
 *  "쇼핑몰 우선순위" 와 "상품 추천 순위" 는 다른 것이다. 몰 순서가
 *  가격을 이기기 시작하면 최저가 서비스가 아니게 된다. 그래서 우선순위를
 *  가격 3% 어치로 환산해서, 값이 조금이라도 벌어지면 언제나 싼 쪽이
 *  이기도록 만들었다. 아래 검사가 그 경계를 잠근다.
 * ================================================================ */
section('8. 쇼핑몰 우선순위');

const mk = (id, mall, label, price, rel, trust) => ({
  productId: id, title: id, mall, mallLabel: label,
  lprice: price, relevance: rel == null ? 0.9 : rel,
  trust: { score: trust == null ? 80 : trust }
});
const names = list => list.map(x => x.mallLabel || x.mall);

const same = S.sortByRelevance([
  mk('a', 'TEST_MALL', 'SSG', 100000),
  mk('b', '쿠팡', '', 100000),
  mk('c', 'TEST_MALL', '알리', 100000)
]);
check(names(same)[0] === '쿠팡', '값이 같으면 쿠팡이 먼저', names(same));
check(names(same)[1] === '알리', '그 다음이 알리', names(same));
check(names(same)[2] === 'SSG', '표에 없는 몰은 보너스 없이 뒤', names(same));

const cheaper = S.sortByRelevance([
  mk('a', '쿠팡', '', 129000),
  mk('b', 'TEST_MALL', 'G마켓', 89000)
]);
check(names(cheaper)[0] === 'G마켓',
  '★★ 쿠팡 129,000 vs G마켓 89,000 → 싼 쪽이 1위. 몰 순서가 가격을 이기지 않는다',
  names(cheaper).map((n, i) => n + ' ' + cheaper[i].lprice));

// 경계: 우선순위로 깎아 줄 수 있는 최대치는 가격 3% 다.
const within = S.sortByRelevance([mk('a', '쿠팡', '', 102000), mk('b', 'TEST_MALL', 'SSG', 100000)]);
check(names(within)[0] === '쿠팡', '2% 비싸도 1순위 몰이 위 (3% 안)', names(within));
const beyond = S.sortByRelevance([mk('a', '쿠팡', '', 106000), mk('b', 'TEST_MALL', 'SSG', 100000)]);
check(names(beyond)[0] === 'SSG', '★ 6% 비싸면 몰 순서로도 못 뒤집는다', names(beyond));

const relWins = S.sortByRelevance([
  mk('a', '쿠팡', '', 100000, 0.5),
  mk('b', 'TEST_MALL', 'SSG', 100000, 0.9)
]);
check(names(relWins)[0] === 'SSG',
  '★ 관련도가 다르면 몰 순서는 보지도 않는다', names(relWins));

const trustWins = S.sortByRelevance([
  mk('a', '쿠팡', '', 100000, 0.9, 10),
  mk('b', 'TEST_MALL', 'SSG', 100000, 0.9, 80)
]);
check(names(trustWins)[0] === 'SSG',
  '★ 신뢰도가 다르면 몰 순서보다 신뢰도가 먼저', names(trustWins));

// 결정론 — 같은 입력이면 언제나 같은 순서. 입력 순서가 달라져도 결과는 같다.
const base = [mk('a', '쿠팡', '', 50000), mk('b', 'TEST_MALL', '알리', 50000), mk('c', 'TEST_MALL', 'SSG', 50000)];
const s1 = names(S.sortByRelevance(base));
const s2 = names(S.sortByRelevance(base.slice().reverse()));
check(JSON.stringify(s1) === JSON.stringify(s2),
  '★ 입력 순서가 달라도 결과가 같다 (결정론)', [s1, s2]);

// 완전히 같은 값이면 상품 식별자로 갈라서 흔들리지 않게 한다.
const twin = [mk('z', '쿠팡', '', 50000), mk('a', '쿠팡', '', 50000)];
check(S.sortByRelevance(twin)[0].productId === 'a', '모든 값이 같으면 식별자 순 (안정 정렬)');

check(S.mallRank({ mall: '쿠팡' }) === 0, 'mallRank: 쿠팡이 0');
check(S.mallRank({ mall: 'TEST_MALL', mallLabel: '알리' }) === 1, 'mallRank: 알리는 mallLabel 로 본다');
check(S.mallRank({ mall: 'TEST_MALL', mallLabel: 'SSG' }) === null, 'mallRank: 표에 없으면 null');
check(S.mallRank(null) === null, 'mallRank: null 안전');
check(S.mallNameOf({ mall: 'TEST_MALL', mallLabel: '알리' }) === '알리',
  '★ 사용자에게 보이는 이름(mallLabel)으로 판단한다 — raw mall 이 아니다');

// 가격을 못 읽는 상품이 몰 보너스로 앞에 오면 안 된다.
const noPrice = S.sortByRelevance([mk('a', '쿠팡', '', 0), mk('b', 'TEST_MALL', 'SSG', 90000)]);
check(names(noPrice)[0] === 'SSG', '★ 가격을 못 읽는 상품은 1순위 몰이어도 뒤로', names(noPrice));

/* ================================================================ *
 *  N. 핵심 명사 정렬 — 단일 토큰 검색에서 본품이 부속을 이긴다
 *
 *  왜 필요했나: scoreTitle 은 «질의 커버리지» 만 잰다. 검색어가 한 단어면
 *  그 말을 품은 제목이 전부 1.0 으로 포화돼 정렬의 첫 비교가 무력해진다.
 *  그래서 "검색어가 닿은 자리 «뒤» 에 부속 낱말이 오면 그 상품은 부속이다"
 *  라는 어순 규칙을 relevance 에만 곱한다. scoreTitle 은 건드리지 않는다.
 * ================================================================ */
section('N. 핵심 명사 정렬 (단일 토큰 부속 밀어내기)');

/** 실제 정렬에 쓰이는 값 = 커버리지 × 핵심명사 계수 */
function focusRel(keyword, title, titles) {
  const a = S.analyzeQuery(keyword, { titles: titles || [title] });
  return Math.round(S.scoreTitle(a, title).score * S.productFocus(a, title).factor * 1000) / 1000;
}

/* ── ① 단일 토큰: 본품 > 부속 ── */
const SINGLE_CASES = [
  ['향수', '조말론 런던 우드세이지 앤 씨솔트 코롱 100ml', '향수 공병 리필 용기 10ml 5개입'],
  ['텀블러', '스탠리 진공 텀블러 590ml', '텀블러 세척솔 롱 브러시'],
  ['텀블러', '스탠리 진공 텀블러 590ml', '텀블러 뚜껑 실리콘 패킹 교체용'],
  ['에어팟', 'Apple 에어팟 프로 2세대 USB-C', '에어팟 프로 실리콘 이어팁 교체용 3쌍'],
  ['아이폰', 'Apple 아이폰 17 Pro 자급제 256GB', '아이폰 17 프로 투명 젤리 케이스'],
  ['아이폰', 'Apple 아이폰 17 Pro 자급제 256GB', '아이폰 강화유리 액정보호필름 2매'],
  ['아이스크림', '롯데 월드콘 아이스크림 160ml', '아이스크림 스쿱 국자 스테인리스'],
  ['아이스크림', '롯데 월드콘 아이스크림 160ml', '아이스크림 포장용기 100개'],
  ['노트북', 'LG전자 2026 그램 프로 17 노트북', '노트북 충전기 아답터 19V 65W']
];
SINGLE_CASES.forEach(([q, core, acc]) => {
  const titles = [core, acc];
  const c = focusRel(q, core, titles), a = focusRel(q, acc, titles);
  check(c > a, `★ [${q}] 본품 > 부속`, { 본품: c, 부속: a, core, acc });
});

/* 이 규칙이 실제로 문제를 풀었는지 — 감점이 없으면 둘 다 1.0 으로 «동점» 이었다. */
const beforeTie = S.scoreTitle(S.analyzeQuery('텀블러', { titles: ['스탠리 진공 텀블러 590ml', '텀블러 세척솔 롱 브러시'] }), '텀블러 세척솔 롱 브러시').score;
check(beforeTie === 1 && focusRel('텀블러', '텀블러 세척솔 롱 브러시', ['스탠리 진공 텀블러 590ml', '텀블러 세척솔 롱 브러시']) < 1,
  '★ 커버리지로는 1.0(동점)이던 부속이 정렬에서는 내려간다', beforeTie);

/* ── ② 부작용: 검색어가 부속을 찾을 때는 감점하지 않는다 ── */
const ACC_QUERIES = [
  ['에어팟 이어팁', '에어팟 프로 실리콘 이어팁 교체용 3쌍', 'Apple 에어팟 프로 2세대 USB-C'],
  ['아이폰 케이스', '아이폰 17 프로 투명 젤리 케이스', 'Apple 아이폰 17 Pro 자급제 256GB'],
  ['노트북 충전기', '노트북 충전기 아답터 19V 65W', 'LG전자 2026 그램 프로 17 노트북'],
  ['향수 공병', '향수 공병 리필 용기 10ml 5개입', '조말론 런던 우드세이지 앤 씨솔트 코롱 100ml'],
  ['텀블러 뚜껑', '텀블러 뚜껑 실리콘 패킹 교체용', '스탠리 진공 텀블러 590ml']
];
ACC_QUERIES.forEach(([q, want, other]) => {
  const titles = [want, other];
  check(focusRel(q, want, titles) > focusRel(q, other, titles),
    `★ [${q}] 부속을 찾으면 부속이 1위 (감점 안 걸림)`, { want: focusRel(q, want, titles), other: focusRel(q, other, titles) });
});
check(S.productFocus(S.analyzeQuery('아이폰 케이스'), '아이폰 17 프로 투명 젤리 케이스').factor === 1,
  '검색어에 부속 낱말이 있으면 계수는 1 (판정 자체를 건너뛴다)');

/* ── ③ 부작용: 부속 낱말이 검색어보다 «앞» 에 오면 본품이다 ── */
check(S.productFocus(S.analyzeQuery('에어팟'), '케이스 포함 Apple 에어팟 프로 2세대').factor === 1,
  '★ "케이스 포함 에어팟" 은 핵심이 에어팟이므로 감점 없음');
check(S.productFocus(S.analyzeQuery('노트북'), '충전기 증정 LG 그램 노트북').factor === 1,
  '★ 사은품이 앞에 붙은 본품은 감점 없음');

/* ── ④ 한국어 제목 끝의 «일반 종류명» 은 부속이 아니다 ──
   꼬리 토큰 «개수» 로 깎으면 이런 정상 상품이 밀린다. 실제로 그렇게 했다가
   갤럭시 검색에서 가죽케이스가 1위가 되는 회귀가 났고, 그래서 규칙을 바꿨다. */
const CATEGORY_TAILS = [
  ['에어팟 프로', 'Apple 2025 에어팟 프로 3 USB-C 블루투스 이어폰'],
  ['갤럭시 S26 울트라', '[결제가 160만] 삼성 갤럭시 S26울트라 256GB 자급제'],
  ['아이폰 17 프로', 'Apple 아이폰 17 Pro Max 자급제 256GB'],
  ['LG 그램 14ZD95U', 'LG전자 2026 그램 14ZD95U-GX56K 노트북']
];
CATEGORY_TAILS.forEach(([q, t]) => {
  check(S.productFocus(S.analyzeQuery(q, { titles: [t] }), t).factor === 1,
    `★ [${q}] 뒤에 종류명이 붙은 본품은 감점 없음`, t);
});

/* ── ⑤ 다중 토큰 회귀 검사: 본품이 부속을 계속 이긴다 ── */
const MULTI_CASES = [
  ['아이폰 17 프로', 'Apple 아이폰 17 Pro Max 자급제 256GB', '아이폰 17 프로 케이스 맥세이프'],
  ['에어팟 프로', 'Apple 2025 에어팟 프로 3 USB-C 블루투스 이어폰', '[해외] 에어팟 프로 2 케이스 자동 팝업'],
  ['LG 그램 14ZD95U', 'LG전자 2026 그램 14ZD95U-GX56K 노트북', 'LG 그램 14ZD95U 키보드 키스킨 커버'],
  // 쉼표로 자르면 "갤럭시S26" 까지만 보게 돼 가죽케이스가 1.0 이 된다 (실제로 났던 회귀)
  ['갤럭시 S26 울트라', '[결제가 160만] 삼성 갤럭시 S26울트라 256GB 자급제', '[MOTIMO] 갤럭시S26,S26플러스,S26울트라 가죽케이스']
];
MULTI_CASES.forEach(([q, core, acc]) => {
  const titles = [core, acc];
  check(focusRel(q, core, titles) > focusRel(q, acc, titles),
    `★ [${q}] 다중 토큰에서도 본품 > 부속 (회귀 없음)`, { 본품: focusRel(q, core, titles), 부속: focusRel(q, acc, titles) });
});
check(S.coreTokens('[MOTIMO] 갤럭시S26,S26플러스,S26울트라 가죽케이스').indexOf('가죽케이스') > -1,
  '★ 쉼표로 잘라내지 않는다 — 쉼표 뒤에 핵심 명사가 오는 제목이 있다');

/* ── ⑤-b 부속 이름 안에 검색어가 또 들어 있어도 감점이 걸린다 ──
   "에어팟 프로 이어팁 에어팟폼팁" 처럼 부속 이름(에어팟폼팁)이 검색어를 품으면,
   기준점을 «마지막 일치» 로 잡던 때는 그 자리가 이어팁보다 뒤로 밀려 감점이
   통째로 빠졌다. 실사용 검색에서 이 한 건만 1.0 으로 살아남아 1위였다. */
const foamTip = "에어팟 프로 이어팁 에어팟폼팁 데코니 APP 3쌍, 블랙, 2개";
check(S.productFocus(S.analyzeQuery("에어팟", { titles: [foamTip] }), foamTip).factor < 1,
  "★ 부속 이름이 검색어를 품고 있어도 부속으로 본다 (기준점은 첫 일치)",
  S.productFocus(S.analyzeQuery("에어팟", { titles: [foamTip] }), foamTip));
check(focusRel("에어팟", "Apple 2025 에어팟 프로 3 USB-C 블루투스 이어폰", [foamTip]) >
      focusRel("에어팟", foamTip, [foamTip]),
  "★ [에어팟] 본품 > 에어팟폼팁");

/* ── ⑥ 계약: scoreTitle 은 손대지 않았다 ── */
check(score('LG 그램 프로 16', GRAM_TITLES[0], GRAM_TITLES) === 1,
  '★ scoreTitle 계약 유지 — 정확히 맞는 상품은 여전히 1.0');
check(S.productFocus(S.analyzeQuery('LG 그램 프로 16', { titles: GRAM_TITLES }), GRAM_TITLES[0]).factor === 1,
  '정확히 맞는 상품은 핵심명사 계수도 1');

/* ── ⑦ 판단 근거가 없으면 건드리지 않는다 ── */
check(S.productFocus(S.analyzeQuery('수영복'), '전혀 상관없는 상품명').factor === 1,
  '검색어가 제목에 없으면 계수 1 (근거 없이 깎지 않는다)');
check(S.productFocus(S.analyzeQuery(''), '아무거나').factor === 1, '빈 검색어는 계수 1');
check(S.productFocus(S.analyzeQuery('텀블러'), '').factor === 1, '빈 제목은 계수 1');
check(S.productFocus(null, '텀블러 뚜껑').factor === 1, 'analysis 가 null 이어도 안전');

/* ── ⑧ coreTokens: 꼬리 규격·색상만 떼고 종류명은 남긴다 ── */
const ct = S.coreTokens('스탠리 진공 텀블러 590ml 블랙');
check(ct[ct.length - 1] === '텀블러', 'coreTokens: 용량·색상을 떼면 텀블러가 남는다', ct);
const ct2 = S.coreTokens('Apple 2025 에어팟 프로 3 USB-C 블루투스 이어폰');
check(ct2[ct2.length - 1] === '이어폰', 'coreTokens: 종류명은 떼지 않는다', ct2);

/* ── ⑨ rankItems 배선: relevance 에는 반영, 걸러내기에는 원점수 ── */
const focusRanked = [
  { productId: 'a', mall: '쿠팡', title: '텀블러 세척솔 롱 브러시', lprice: 3000 },
  { productId: 'b', mall: '쿠팡', title: '스탠리 진공 텀블러 590ml', lprice: 40000 }
];
S.rankItems('텀블러', focusRanked, { minScore: 0 });
check(focusRanked[1].relevance > focusRanked[0].relevance,
  '★ rankItems 가 계수를 relevance 에 반영한다',
  focusRanked.map(x => [x.title, x.relevance]));
const kept = S.rankItems('텀블러', [
  { productId: 'a', mall: '쿠팡', title: '텀블러 세척솔 롱 브러시', lprice: 3000 }
], { minScore: 0.9 });
check(kept.items.length === 1 && kept.dropped === 0,
  '★ 걸러내기는 원점수로 한다 — 감점 때문에 상품이 사라지면 안 된다', kept);


/* ================================================================ *
 *  P. 옵션 칸의 호환 모델 · «포함» 묶음 (2026-10-04 운영 실측)
 *
 *  운영 "에어팟 프로 2" 검색·AI 응답에서 그대로 가져온 상품명이다.
 *    검색  3위   3,000원 실리콘 케이스      0.8
 *          4위 209,000원 에어팟 프로 2 본품  0.8  ← «케이스 포함» 때문에 부속 감점
 *    AI    «추천: 5세컨즈 실리콘 … 케이스 — 3,000원 · 이번 후보 중 최저가»
 *  쿠팡 상품명은 «판매 상품명, 색상, 수량, 호환 모델» 순이라 검색어가 맨 뒤
 *  옵션 칸에만 닿는다. 부속 낱말이 검색어 «앞» 에 있으니 본품으로 읽혔다.
 * ================================================================ */
section('P. 옵션 칸의 호환 모델 · «포함» 묶음');

const AP_MAIN = 'Apple 에어팟 프로 2 Magsafe 충전 케이스 포함, 인이어 액티브 노이즈 캔슬링, 블루투스 이어폰, USB-C';
const AP_CASE = '5세컨즈 실리콘 지문방지 슬림 이어폰 케이스 + 카라비너 세트, 다크그린, 1개, 에어팟 프로2';
const AP_RING = '아이몰 분실방지 핸드폰 거치 맥세이프 도어락 케이스, 핑크, 1개, 에어팟 Pro / Pro2';
const AP_RESELL = '[셀러허브] Apple 에어팟 프로 2세대 USB-C 타입 (MTJV3KH/A) Fs (S16732076)[이마트몰] [16732076]';
const AP_TITLES = [AP_RESELL, AP_CASE, AP_MAIN, AP_RING];

check(focusRel('에어팟 프로 2', AP_MAIN, AP_TITLES) > focusRel('에어팟 프로 2', AP_CASE, AP_TITLES),
  '★ [에어팟 프로 2] 본품 > 옵션 칸에 모델이 적힌 실리콘 케이스',
  { 본품: focusRel('에어팟 프로 2', AP_MAIN, AP_TITLES), 케이스: focusRel('에어팟 프로 2', AP_CASE, AP_TITLES) });
check(focusRel('에어팟 프로 2', AP_MAIN, AP_TITLES) > focusRel('에어팟 프로 2', AP_RING, AP_TITLES),
  '★ [에어팟 프로 2] 본품 > 옵션 칸에 모델이 적힌 도어락 케이스');
check(score('에어팟 프로 2', AP_MAIN, AP_TITLES) === 1,
  '★ «충전 케이스 포함» 은 본품의 구성이다 — 커버리지 감점 없음', score('에어팟 프로 2', AP_MAIN, AP_TITLES));
check(score('에어팟 프로 2', '에어팟 프로 2 실리콘 케이스 (키링 포함)', AP_TITLES) < 1,
  '«포함» 이 다른 낱말에 붙은 진짜 케이스는 그대로 감점');
check(score('아이폰 16', '아이폰 16 강화유리 필름 (케이스 포함)') < 1,
  '묶음 표시는 바로 앞 낱말만 풀어 준다 — 강화유리·필름은 그대로 감점');

{
  const items = [
    { productId: 'resell', mall: 'TEST_MALL', title: AP_RESELL, lprice: 440000 },
    { productId: 'case', mall: '쿠팡', title: AP_CASE, lprice: 3000 },
    { productId: 'main', mall: '쿠팡', title: AP_MAIN, lprice: 209000 },
    { productId: 'ring', mall: '쿠팡', title: AP_RING, lprice: 12900 }
  ];
  const sorted = S.sortByRelevance(S.rankItems('에어팟 프로 2', items, { minScore: 0 }).items);
  check(sorted[0].productId === 'main',
    '★ 검색 정렬: 본품 최저가(209,000원)가 1위 — 3,000원 케이스가 앞서지 않는다',
    sorted.map(x => [x.productId, x.relevance, x.lprice]));
  const idx = id => sorted.findIndex(x => x.productId === id);
  check(idx('case') > idx('resell') && idx('ring') > idx('resell'),
    '★ 검색 정렬: 부속은 모든 본품 뒤', sorted.map(x => x.productId));
}

{
  const f = S.filterMainProductCandidates('에어팟 프로 2', [
    { title: AP_CASE, lprice: 3000 }, { title: AP_RING, lprice: 12900 }, { title: AP_MAIN, lprice: 209000 }
  ]);
  check(f.items.length === 1 && f.items[0].title === AP_MAIN,
    '★ AI 후보: 옵션 칸 호환 케이스 2건을 걸러내고 본품만 남긴다', f.items.map(x => x.title));
}

/* ── 부작용 가드 ── */
check(S.productFocus(S.analyzeQuery('에어팟 프로 2 케이스'), AP_CASE).factor === 1,
  '케이스를 찾는 검색어면 옵션 칸 규칙도 감점하지 않는다');
check(S.productFocus(S.analyzeQuery('에어팟 프로 2'), 'Apple 정품 무선 이어폰, 화이트, 에어팟 프로 2').factor === 1,
  '첫 칸에 부속 낱말이 없으면 옵션 칸에 모델이 있어도 본품');
check(S.productFocus(S.analyzeQuery('에어팟 프로 2'), 'Apple 무선 충전 케이스 포함 이어폰, 화이트, 에어팟 프로 2').factor === 1,
  '첫 칸의 부속 낱말이 «포함» 묶음이면 본품');
check(S.productFocus(S.analyzeQuery('갤럭시 S25'), '삼성 정품 25W 고속 충전기, 화이트, 1개, 갤럭시 S25').factor < 1,
  '옵션 칸에 모델이 적힌 충전기는 부속');
check(S.productFocus(S.analyzeQuery('노트북'), '노트북 거치대 1,000개 판매 돌파 알루미늄').factor < 1,
  '숫자 안의 쉼표(1,000)는 칸 구분이 아니다 — 기존 꼬리 규칙 그대로');


/* ================================================================ *
 *  Q. 판매 대상(sold object) — 2026-10-04 독립 리뷰(Codex) 반례
 *
 *  P 의 첫 구현은 두 방향으로 틀렸다.
 *    A  «케이스 포함» 이면 무조건 본품 구성으로 봐서, 케이스+카라비너 세트가
 *       본품과 동점이 되고 가격순으로 위에 섰다.
 *    B  첫 칸에 부속 낱말만 있으면 부속으로 봐서, «충전 케이스 탑재 … 이어폰»
 *       같은 본품이 AI 후보에서 지워졌다.
 *  판단은 낱말의 «자리» 가 아니라 «무엇을 파는가(head noun)» 로 한다.
 * ================================================================ */
section('Q. 판매 대상(sold object) — 독립 리뷰 반례');

{
  const MAIN = 'Apple 에어팟 프로 2세대 USB-C 블루투스 이어폰';
  const BUNDLE = '에어팟 프로 2 실리콘 케이스 포함 카라비너 세트';
  const titles = [MAIN, BUNDLE];
  check(focusRel('에어팟 프로 2', MAIN, titles) > focusRel('에어팟 프로 2', BUNDLE, titles),
    '★ A: 본품 > «실리콘 케이스 포함 카라비너 세트»',
    { 본품: focusRel('에어팟 프로 2', MAIN, titles), 세트: focusRel('에어팟 프로 2', BUNDLE, titles) });
  const sorted = S.sortByRelevance(S.rankItems('에어팟 프로 2', [
    { productId: 'bundle', mall: '쿠팡', title: BUNDLE, lprice: 9900 },
    { productId: 'main', mall: '쿠팡', title: MAIN, lprice: 289000 }
  ], { minScore: 0 }).items);
  check(sorted[0].productId === 'main', '★ A: 검색 정렬에서 본품이 저가 부속 세트보다 위',
    sorted.map(x => [x.productId, x.relevance, x.relevanceWhy]));
  const f = S.filterMainProductCandidates('에어팟 프로 2', [{ title: BUNDLE }, { title: MAIN }]);
  check(f.items.length === 1 && f.items[0].title === MAIN, '★ A: AI 본품 후보에서 부속 세트를 뺀다', f.items.map(x => x.title));
}

const B_CASES = [
  ['에어팟 프로 2', '충전 케이스 탑재 블루투스 무선 이어폰, 화이트, 에어팟 프로 2'],
  ['다이슨 V15', '고성능 필터 탑재 무선 청소기, 옐로우, Dyson V15'],
  ['WH-1000XM5', '보관 케이스와 함께 제공되는 블루투스 헤드폰, 블랙, Sony WH-1000XM5']
];
B_CASES.forEach(([q, t]) => {
  const a = S.analyzeQuery(q, { titles: [t] });
  check(S.productFocus(a, t).factor === 1, `★ B: 본품 유지 — ${t.slice(0, 24)}…`, S.productFocus(a, t));
  check(S.scoreTitle(a, t).reason.indexOf('accessory') < 0, `★ B: 커버리지 부속 감점 없음 — ${t.slice(0, 24)}…`, S.scoreTitle(a, t));
  check(S.filterMainProductCandidates(q, [{ title: t }]).items.length === 1, `★ B: AI 본품 후보에 남는다 — ${t.slice(0, 24)}…`);
});

const REAL_ACCESSORIES = [
  ['에어팟 프로 2', '에어팟 프로 2 실리콘 케이스'],
  ['에어팟 프로 2', '실리콘 케이스, 핑크, 1개, 에어팟 프로 2'],
  ['LG 그램 14ZD95U', 'LG 그램 14ZD95U 키스킨'],
  ['WH-1000XM5', '소니 WH-1000XM5 교체용 이어패드'],
  ['다이슨 V15', '다이슨 V15 호환 필터']
];
REAL_ACCESSORIES.forEach(([q, t]) => {
  const a = S.analyzeQuery(q, { titles: [t] });
  check(S.productFocus(a, t).factor < 1, `★ 실제 부속 유지 — ${t}`, S.productFocus(a, t));
  check(S.filterMainProductCandidates(q, [{ title: t }]).items.length === 0, `★ AI 본품 후보에서 제외 — ${t}`);
});

/* 부속을 찾는 검색어면 그대로 부속이 답이다 (판매 대상 판정이 끼어들지 않는다). */
check(S.productFocus(S.analyzeQuery('에어팟 프로 2 케이스'), '에어팟 프로 2 실리콘 케이스 포함 카라비너 세트').factor === 1,
  '부속을 찾는 검색어에는 감점하지 않는다');
check(S.productFocus(S.analyzeQuery('에어팟'), '[케이스증정] Apple 에어팟 프로 2세대').factor === 1,
  '앞에 붙은 증정 표기는 판매 대상이 아니다');
check(S.productFocus(S.analyzeQuery('에어팟'), '에어팟 프로 2 케이스 블루투스 이어폰용').factor < 1,
  '«…이어폰용» 은 부속의 대상이지 판매 대상이 아니다');

/* ================================================================ *
 *  R. Adversarial regressions: variants, fused catalog titles, and conditions
 * ================================================================ */
section('R. variant specificity, fused titles, and conditions');
function rankedIdentity(query, products) {
  return S.sortByRelevance(S.rankItems(query, products.map((p, i) => ({
    productId: `variant-${i}`, title: p.title, lprice: p.price, mall: '쿠팡',
    trust: { score: 100 }, testIdentity: p.identity
  })), { minScore: 0 }).items);
}
const variantChecks = [
  ['iPhone 17 Pro', 'iphone17pro', [
    { identity: 'iphone17promax', title: 'Apple iPhone 17 Pro Max 256GB 스마트폰', price: 1 },
    { identity: 'iphone17pro', title: 'Apple iPhone 17 Pro 256GB 스마트폰', price: 900000 }
  ]],
  ['Galaxy S26', 's26', [
    { identity: 's26ultra', title: '삼성 갤럭시 S26 Ultra 자급제 스마트폰', price: 1 },
    { identity: 's26plus', title: '삼성 갤럭시 S26+ 자급제 스마트폰', price: 2 },
    { identity: 's26', title: '삼성 갤럭시 S26 자급제 스마트폰', price: 900000 }
  ]],
  ['Dyson V15 Detect', 'dysonv15detect', [
    { identity: 'dysonv15absolute', title: 'Dyson V15 Detect Absolute 무선 청소기 Silver', price: 1 },
    { identity: 'dysonv15detect', title: 'DysonV15Detect 무선 청소기 Silver', price: 900000 }
  ]],
  ['AirPods 3', 'airpods3', [
    { identity: 'airpodspro3', title: 'Apple AirPods Pro 3세대 블루투스 이어폰', price: 1 },
    { identity: 'airpods3', title: 'Apple AirPods 3세대 블루투스 이어폰', price: 900000 }
  ]]
];
variantChecks.forEach(([query, expected, items]) => {
  const result = rankedIdentity(query, items);
  check(result[0] && result[0].testIdentity === expected,
    `[${query}] explicit sibling variant wins over cheaper suffix`, result.slice(0, 3).map(x => [x.testIdentity, x.relevance]));
});

const plusVariant = rankedIdentity('Galaxy S26+', [
  { identity: 's26plus', title: '삼성 갤럭시 S26+ 자급제 스마트폰', price: 900000 },
  { identity: 's26', title: '삼성 갤럭시 S26 자급제 스마트폰', price: 1 }
]);
check(plusVariant[0] && plusVariant[0].testIdentity === 's26plus',
  'condition cleanup preserves the explicit “+” model suffix', plusVariant.map(x => [x.testIdentity, x.relevance, x.relevanceWhy]));

const fusedQuery = 'GalaxyS26Ultra';
const fusedResult = rankedIdentity(fusedQuery, [
  { identity: 's26ultra', title: '삼성전자 갤럭시 S26 Ultra 자급제 스마트폰', price: 900000 }
]);
check(fusedResult[0] && fusedResult[0].testIdentity === 's26ultra',
  'fused English model query matches Korean title', fusedResult.map(x => [x.title, x.relevance]));

const mxResults = rankedIdentity('MX Master 3S', [
  { identity: 'mouse', title: 'Logitech MX Master 3S 무선 마우스', price: 900000 },
  { identity: 'pad', title: 'MX Master 3S 마우스패드 300x250', price: 1 }
]);
check(mxResults[0] && mxResults[0].testIdentity === 'mouse',
  'main mouse outranks a model-compatible mousepad', mxResults.map(x => [x.testIdentity, x.relevance]));
const requestedPad = rankedIdentity('MX Master 3S mousepad', [
  { identity: 'mouse', title: 'Logitech MX Master 3S wireless mouse', price: 900000 },
  { identity: 'pad', title: 'MX Master 3S mousepad', price: 1 }
]);
check(requestedPad[0] && requestedPad[0].testIdentity === 'pad',
  'explicit mousepad intent keeps the accessory answer', requestedPad.map(x => [x.testIdentity, x.relevance]));

const conditionResults = rankedIdentity('Dyson V15', [
  { identity: 'used', title: '중고 Dyson V15 무선 청소기', price: 1 },
  { identity: 'new', title: 'Dyson V15 무선 청소기 미개봉', price: 900000 }
]);
check(conditionResults[0] && conditionResults[0].testIdentity === 'new',
  'unrequested used condition stays below new stock', conditionResults.map(x => [x.testIdentity, x.relevance]));

const studentCondition = rankedIdentity('학생 노트북', [
  { identity: 'student-title', title: '삼성 노트북 학생용 중고등학생 추천 14인치', price: 1 },
  { identity: 'plain-title', title: '삼성 노트북 학생용 14인치', price: 900000 }
]);
check(studentCondition[0].relevance === studentCondition[1].relevance
  && studentCondition.every(x => !String(x.relevanceWhy || '').includes('condition')),
  '“중고등학생” is an audience phrase, not used condition', studentCondition.map(x => [x.testIdentity, x.relevance, x.relevanceWhy]));

const negativeCondition = rankedIdentity('중고 말고 새 제품만 Dyson V15', [
  { identity: 'used', title: '중고 Dyson V15 무선 청소기', price: 1, condition: 'used' },
  { identity: 'new', title: '새 제품 미개봉 Dyson V15 무선 청소기', price: 900000, condition: 'new' }
]);
check(negativeCondition[0] && negativeCondition[0].testIdentity === 'new',
  '“중고 말고 새 제품만” excludes used listings', negativeCondition.map(x => [x.testIdentity, x.relevance, x.relevanceWhy]));

const negativeRefurb = rankedIdentity('리퍼 말고 신품 Dyson V15', [
  { identity: 'refurbished', title: '리퍼비시 Dyson V15 무선 청소기', price: 1, condition: 'refurbished' },
  { identity: 'new', title: '새 제품 Dyson V15 무선 청소기', price: 900000, condition: 'new' }
]);
check(negativeRefurb[0] && negativeRefurb[0].testIdentity === 'new',
  '“리퍼 말고 신품” excludes refurbished listings', negativeRefurb.map(x => [x.testIdentity, x.relevance, x.relevanceWhy]));

const newBalance = rankedIdentity('New Balance 574', [
  { identity: 'brand', title: 'New Balance 574 running shoes', price: 900000, condition: 'new' },
  { identity: 'not-brand', title: 'Balance 574 running shoes', price: 1, condition: 'new' }
]);
check(newBalance[0] && newBalance[0].testIdentity === 'brand',
  'brand name “New Balance” is not stripped as a condition', newBalance.map(x => [x.testIdentity, x.relevance, x.relevanceWhy]));

const usedForGaming = rankedIdentity('laptop used for gaming', [
  { identity: 'gaming-laptop', title: 'Gaming laptop used for gaming', price: 900000, condition: 'new' }
]);
check(usedForGaming[0] && !String(usedForGaming[0].relevanceWhy || '').includes('condition'),
  'English “used for” describes use, not item condition', usedForGaming.map(x => [x.testIdentity, x.relevance, x.relevanceWhy]));

const longConditionQuery = `${'중고 '.repeat(2048)}Dyson V15`;
const longConditionResult = S.rankItems(longConditionQuery, [
  { productId: 'long-query', title: 'Dyson V15 무선 청소기', lprice: 900000, condition: 'used' }
]);
check(Array.isArray(longConditionResult.items) && Number.isFinite(longConditionResult.items[0].relevance),
  'long repeated condition query stays bounded and returns a ranked result', longConditionResult.items[0] && longConditionResult.items[0].relevance);

const deviceFeatureScore = S.scoreTitle(S.analyzeQuery('Galaxy S26 Ultra'),
  '삼성 갤럭시 S26 Ultra 눈 보호 기능 스마트폰');
check(deviceFeatureScore.score > 0.9 && !deviceFeatureScore.reason.includes('accessory'),
  'broad “protection” wording in a device feature is not an accessory', deviceFeatureScore);

const variantNegatives = rankedIdentity('GoPro HERO10', [
  { identity: 'camera', title: 'GoPro HERO10 Black action camera', price: 900000 },
  { identity: 'case', title: 'GoPro HERO10 protective case', price: 1 }
]);
check(variantNegatives[0] && variantNegatives[0].testIdentity === 'camera',
  'variant token matching does not split GoPro into “Go” + “Pro”', variantNegatives.map(x => [x.testIdentity, x.relevance]));

const incidentalAir = rankedIdentity('Dyson V15', [
  { identity: 'v15', title: 'Dyson V15 cordless vacuum with advanced air filtration', price: 900000 },
  { identity: 'detect', title: 'Dyson V15 Detect cordless vacuum', price: 1 }
]);
check(incidentalAir[0] && incidentalAir[0].testIdentity === 'v15',
  'ordinary “air” feature text does not become the Dyson Air variant', incidentalAir.map(x => [x.testIdentity, x.relevance, x.relevanceWhy]));

const detectTypo = rankedIdentity('다이슨 V15 디텍', [
  { identity: 'detect', title: 'Dyson V15 Detect 무선 청소기', price: 900000 },
  { identity: 'v15', title: 'Dyson V15 무선 청소기', price: 1 }
]);
check(detectTypo[0] && detectTypo[0].testIdentity === 'detect',
  'Korean shortened typo “디텍” keeps the Detect model identity', detectTypo.map(x => [x.testIdentity, x.relevance, x.relevanceWhy]));

const FB = require('../api/_feedback');
const excludes = FB.collectExcludes('무조건 아이폰17프로맥스 제외하고 아이폰17프로만', []);
const filtered = FB.applyExcludes([
  { title: 'Apple iPhone 17 Pro Max 256GB 스마트폰' },
  { title: 'Apple iPhone 17 Pro 256GB 스마트폰' }
], excludes);
check(filtered.length === 1 && /Pro 256GB/.test(filtered[0].title),
  'hard exclusion matches fused Korean identity in English title without excluding sibling', filtered.map(x => x.title));


/*
 * 2026-11-26 — "그래픽카드" 실사용 반례. tokenQuality() 의 합성어 분해가
 * 조각("그래픽"·"카드")이 제목 어디에든(붙어 있든 떨어져 있든) 있기만 하면
 * 거의 완전 일치로 쳐줬다. "카드" 는 흔한 글자라 "트럼프카드"(플레이 카드),
 * "자카드"(직물 짜임), "슈퍼카드"(여행 혜택 카드) 안에도 들어있어서,
 * 그래픽 카드(GPU)와 전혀 상관없는 옷·여행 상품이 진짜 GPU 와 거의
 * 같은 점수로 통과했다. 조각이 전부 있어도 실제로 붙어 있지 않으면
 * (다른 낱말이 끼어 있으면) 완전 일치로 치지 않도록 고쳤다.
 */
section('⑦ "그래픽카드" 처럼 흔한 조각이 엉뚱한 낱말 속에 숨어 있는 경우');
const gpuScore = score('그래픽카드', 'RTX 4070 그래픽카드 지포스 게이밍 PC용');
const sweatshirtScore = score('그래픽카드', '오픈런 아토가토 그래픽 맨투맨뒤면 게임 트럼프카드 니트패턴');
const hoodieScore = score('그래픽카드', '루이비통 1AHCN1 블랙 모노그램 그래픽 자카드 익스플로러 남성 후드티셔츠aa67070');
check(gpuScore === 1, '★ 진짜 그래픽카드(GPU)는 여전히 만점', gpuScore);
check(sweatshirtScore < gpuScore - 0.3,
  '그래픽 맨투맨 + 트럼프카드 티셔츠는 GPU보다 훨씬 낮게 — "카드" 조각만 우연히 겹친 것', { gpuScore, sweatshirtScore });
check(hoodieScore < gpuScore - 0.3,
  'LV 자카드 후드티도 GPU보다 훨씬 낮게 — "자카드" 안의 "카드" 조각만 우연히 겹친 것', { gpuScore, hoodieScore });

/*
 * 위 수정(이어 붙여서 실제로 붙어 있나만 확인)으로는 부족했다 — 조각이
 * 떨어져 있을 때 0.6 을 곱하는 것만으로는 "스마트워치" 같은 2음절 합성어에서
 * 여전히 MIN_SCORE(0.3)를 넉넉히 넘는 점수가 나왔다("워치독" 같은 완전
 * 무관한 상품도 0.51). 떨어져 있으면 "조각 하나는 아예 없는 것"과 똑같이
 * 쳐서(기존에 이미 있던 부분 일치 등급과 맞춰서) 더 낮춘다.
 */
const watchScore = score('스마트워치', '리눅스 서버 워치독 타이머 스마트 모니터링 센서 모듈');
const bagScore = score('노트북가방', '커버낫 여행 캠핑 보스턴 여행가방 대형 러기지');
check(watchScore <= 0.85 * (1 / 2) + 1e-9,
  '"워치독" 은 "스마트"+"워치" 조각이 떨어져 있으니 부분 일치(조각 하나 수준)보다 높지 않다', watchScore);
check(bagScore <= 0.85 * (1 / 2) + 1e-9,
  '"여행가방" 은 "노트북"+"가방" 조각이 떨어져 있으니 부분 일치(조각 하나 수준)보다 높지 않다', bagScore);

/*
 * 같은 유형의 버그가 합성어 분해가 아니라 «동의어» 경로에도 있었다.
 * "케이스" 의 동의어 "커버" 는 2글자라서, T.flat(띄어쓰기 지운 제목)
 * 안에서 부분 문자열로 찾으면 "커버낫"(의류 브랜드명) 속 글자에도 걸려
 * 전혀 무관한 옷이 "케이스"와 거의 일치(0.75)로 나왔다. 제목에 «낱말
 * 그대로»(토큰 경계 있음) 들어있을 때만 인정하거나, 부분 문자열로 찾을
 * 땐 3글자 이상일 때만 인정하도록 좁혔다.
 */
const caseOnBrand = score('케이스', '커버낫 여행 캠핑 보스턴 여행가방 대형 러기지');
const caseOnCover = score('케이스', '삼성 갤럭시 S24 실리콘 커버');
check(caseOnBrand === 0,
  '"커버낫" 브랜드명 속 "커버" 글자에 "케이스" 동의어가 우연히 걸리지 않는다', caseOnBrand);
check(caseOnCover === 0.75,
  '진짜 "실리콘 커버"(케이스의 동의어)는 그대로 동의어로 인정된다 — 낱말 그대로 있을 땐 길이 상관없음', caseOnCover);

/*
 * 2026-11-28 감사 — 같은 «글자 경계» 버그가 부속 감점(ACCESSORY_WORDS)과
 * 상태 판정(CONDITION_PATTERNS)에도 따로 숨어 있었다. 아래 제목은 운영 products
 * (2026-11-26~27 수집)에서 그대로 가져왔다.
 */
section('⑧ 부속 감점·상태 판정의 글자 경계 (2026-11-28 감사)');
check(score('마우스', 'AMSKY 무선 버티컬 마우스 인체공학 블루투스 무소음 손목보호 사무용 VertiLift Wireless') === 1,
  '«손목보호» 기능 설명 때문에 본품 마우스가 부속 감점(0.8)을 받지 않는다');
check(score('선크림', '라운드랩 자작나무 수분 선크림 피부보호 50ml') === 1,
  '«피부보호» 가 든 선크림 본품은 감점 없음');
check(score('토너', '아이소이 불가리안 로즈 스킨 토너 130ml') === 1,
  '«스킨» 이 든 화장품 토너 본품은 감점 없음');
{
  const keySkin = S.scoreTitle(S.analyzeQuery('LG전자 LG그램 14ZD95U'), 'LG전자 2026 그램14 14ZD95U-GX5WK 키보드키커버 키스킨');
  check(/accessory/.test(keySkin.reason), '진짜 부속 «키스킨» 은 여전히 부속 감점을 받는다', keySkin);
}
[
  ['스마일 실내슬리퍼 푹신한 거실화 쿠션 실내화', ''],
  ['HICKIES 여름 클로그 스포티 방수 샌들 키높이 밴드 슬리퍼 LS910', ''],
  ['[HEIM] 로렌조 스텐 필터 겸 드리퍼 (골드)', ''],
  ['칼리타 커피드리퍼 102', ''],
  ['잔스포츠 중고생 백팩 학생가방 블랙', ''],
  ['쎈 중고등 수학 문제집 2026', ''],
  ['초중고 학습 플래너 스터디 다이어리', ''],
  ['[리퍼] LG전자 그램14 14Z90Q 12세대 i5', 'refurbished'],
  ['애플 맥북 에어 M4 RAM 16GB 13.6인치 리퍼 노트북', 'refurbished'],
  ['공식리퍼 아이폰 15 128GB', 'refurbished'],
  ['애플 아이패드리퍼 9세대 64GB', 'refurbished'],
  ['리퍼비시 새상품급 삼성 갤럭시북 플렉스', 'refurbished'],
  ['[중고]NVIDIA 지포스 GTX1080Ti 11G 그래픽카드', 'used'],
  ['중고 맥북Pro A2338 2020 M1 16GB', 'used']
].forEach(([title, want]) => {
  const got = S.conditionState(title);
  check(got === want, `상태 판정: «${title.slice(0, 26)}» → ${want || '표기 없음'}`, got);
});
check(S.conditionIntent('중고생 백팩').wanted === '', '«중고생 백팩» 은 중고를 원하는 검색이 아니다', S.conditionIntent('중고생 백팩'));
{
  const i = S.conditionIntent('리퍼나 중고 말고 아이폰');
  check(i.excluded.has('refurbished') && i.excluded.has('used'), '«리퍼나 중고 말고» 는 여전히 둘 다 제외로 읽는다', [...i.excluded]);
}
{
  const r = S.rankItems('중고생 백팩', [
    { productId: '1', title: '잔스포츠 중고생 백팩 학생가방 블랙', lprice: 30000 },
    { productId: '2', title: '[중고] 노스페이스 백팩 빅샷', lprice: 20000 }
  ], { minScore: 0 });
  const rel = Object.fromEntries(r.items.map(x => [x.productId, x.relevance]));
  check(rel['1'] === 1 && rel['2'] < rel['1'], '«중고생 백팩» 검색에서 진짜 중고 상품이 목표 상품과 동점이 되지 않는다', rel);
}
console.log(`\n결과: ${pass} PASS / ${fail} FAIL\n`);
process.exit(fail ? 1 : 0);
