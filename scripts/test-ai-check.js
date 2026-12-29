#!/usr/bin/env node
'use strict';
/*
 * 답을 내보내기 전 검사 (api/_ai-check.js · api/_ai-traits.js · api/_ai-conditions.js · api/_ai-refusal.js · api/_ai-lite.js) — 물어본 것과 상품이 맞나.
 * 외부 호출 0회. 상품 이름과 값은 거의 다 실제 판매 글이고(2026-12-26 검색), 5번은 그날 진짜 GPT 가 틀렸던 답이다.
 *
 *   1  다른 상품  — 다른 모델·회사·부속·한쪽 유닛·약정 상품은 물어본 상품의 자리에 놓지 않는다
 *   2  다른 옵션  — 색·용량·개수가 다르거나 중고면 찾지 못했다고 먼저 말한다
 *   3  안 적힌 것 — 보여 주되 무엇을 확인할지 말한다. «안 적혔다» 를 «없다» 로 답하지 않는다
 *   4  고르기     — 예산·이상하게 싼 것·대신 보여 줄 것
 *   5  진짜 GPT 가 틀렸던 답을 다시 넣는다
 *   6  아무 상품이나 맞다고 우기는 모델을 넣어도 틀린 상품이 결론이 되지 않는다
 *   7  긴 문장·비교·«중고 말고» 처럼 말투가 달라도 같은 상품을 본다
 *   8  할인·예산을 묻는 말, 붙여 쓴 말, 이어서 묻는 말도 같은 검사를 지난다
 *   9  있는 상품을 «없다» 고 하지 않고, 없는 상품은 물어본 이름 그대로 부른다 (10)
 *  11  검색 계획을 못 받았을 때 — 짧은 말과 긴 말 (16)
 *  12  부속을 찾는 말, 그리고 부속 이름이 꾸미는 말일 뿐인 질문 (13)
 *  14  빼 달라는 말에 다른 말이 끼어 있을 때
 *  15  꾸미는 말(두부 모래·기계식)이 상품 이름에 없을 때
 *  17  부속을 두고 «없다» 고 우기는 모델
 *  18  진짜 GPT 시험(2026-12-28)에서 드러난 것 — 한 번 더 찾기 · 먼저 권할 상품 · 참말은 지우지 않기
 *  19  서사 자신을 묻는 말
 *  20  이름에 든 색 · 영문으로 적힌 이름 · 국내판과 해외판
 *  21  앞에서 보던 것과 비슷한 것 · 다른 것
 *  22  물어본 회사 것이 하나도 없을 때 · 해외에서 오는 상품
 *  23  진짜 GPT 세 번째 시험(2026-12-28)에서 드러난 것 — 질문 읽기
 *  24  진짜 GPT 세 번째 시험(2026-12-28)에서 드러난 것 — 답
 *  25  상품 이름에서 읽는 사양
 *  26  딸린 물건 · 빌려 쓰는 상품 · 김치냉장고
 *  27  이름에 부속 낱말이 든 진짜 상품
 *  28  제일 싼 것
 *  29  딸린 물건만 찾았을 때
 *  30  둘을 견주는 말
 *  31  빼 달라는 이름 · 지나가며 말한 이름
 */
process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'test-auth-secret-check';
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key-not-real';
const Lite = require('../api/_ai-lite');
const CK = require('../api/_ai-check');
const C = require('../api/_ai-conditions');
const V = require('../api/_ai-verdict');
const ABOUT = require('../api/_ai-about');
const PS = require('../api/_pricestat');

let pass = 0, fail = 0;
function check(cond, label, extra) {
  if (cond) { pass++; console.log(`  PASS ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''}`); }
}
function section(t) { console.log(`\n[${t}]`); }

/**
 * 한 검색에서 나온 이름들을 함께 본다 — 같이 찾은 이름도 판단에 쓰인다.
 * rows = [기대(same·maybe·near·other), 상품 이름, 까닭(있으면)]
 */
function judge(question, rows) {
  const M = CK.matcher(question, rows.map(r => r[1]), {});
  for (const [level, title, kind] of rows) {
    const got = M.of(title);
    check(got.level === level && (!kind || got.has(kind)), `«${question}» ${level}${kind ? '(' + kind + ')' : ''} ← ${title.slice(0, 52)}`,
      `${got.level} ${got.why.map(w => w.kind).join(',')}`);
  }
  return M;
}

/* ── 가짜 검색·기록·모델 ───────────────────────────────────────── */
const TODAY = require('../api/_price').kstToday();
const day = n => new Date(Date.parse(TODAY) - n * 86400000).toISOString().slice(0, 10);
const steady = p => { const o = []; for (let i = 59; i >= 0; i--) o.push({ date: day(i), price: p }); return PS.statsFrom(o); };
const item = (id, title, lprice) => ({ productId: String(id), vendorItemId: '9' + id, title, lprice, oprice: 0, savePct: 0, mall: '쿠팡', isCoupang: true, image: '',
  link: `https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=${id}&itemId=1&vendorItemId=9${id}` });
const linesOf = req => ((/<상품>\n([\s\S]*?)\n<\/상품>/.exec(req.messages[req.messages.length - 1].content) || [])[1] || '')
  .split('\n').map(l => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);

/**
 * 질문 하나를 끝까지 지나가게 한다.
 * o = { query 검색어, plan 검색 계획에 더할 값, noplan 검색 계획 호출이 실패했나, say 모델이 할 말 (보인 상품들) => {text, picks}, hist 상품의 가격 기록, input 앞 대화,
 *       find 검색어마다 다른 상품이 나올 때 (검색어) => 상품들 }
 */
async function ask(question, rows, o) {
  const opt = o || {};
  let shown = null, prompt = '', system = '', calls = 0;
  const searched = [];
  const r = await Lite.answer({ question, ...(opt.input || {}) }, {
    chat: async req => {
      calls++;
      if (req.role === 'classify') return opt.noplan ? { ok: false, reason: 'timeout' } : { ok: true, text: JSON.stringify({ search: true, query: opt.query, queries: [opt.query], maxPrice: null, minPrice: null, ...opt.plan }) };
      shown = linesOf(req); prompt = req.messages[req.messages.length - 1].content; system = req.messages[0].content;
      return { ok: true, finish: 'stop', text: JSON.stringify(opt.say ? opt.say(shown) : { text: '조건에 맞는 상품이에요.', picks: ['P1'] }) };
    },
    search: async q => { searched.push(q); return { ok: true, items: (opt.find ? opt.find(q) : rows).map(x => ({ ...x })) }; },
    attachHistory: async list => { list.forEach(it => { it.hist = opt.hist ? opt.hist(it) : steady(it.lprice); }); },
    resolveContext: async () => ({ verified: opt.context || [] }),
    selectorsFrom: cp => (Array.isArray(cp) ? cp : []),
    drops: async () => opt.drops || [], catalog: async () => [], today: () => TODAY
  });
  return { r, shown, prompt, system, calls, searched, first: String(r.text).split('\n')[0], card: (r.items || [])[0] || null };
}
const NOTFOUND = /찾지 못했어요/;

(async () => {
  section('1. 다른 상품 — 물어본 상품의 자리에 놓지 않는다');
  judge('아이폰 20 프로', [
    ['other', '슈피겐 tREZ핏 옵틱프로 휴대폰 카메라보호 2p 세트 화이트 AGL12012, 1세트'],
    ['other', '매직존 카메라 렌즈 보호필름 강화유리 2매입 AR코팅 후면 일체형 스크래치 빛번짐 방지 풀커버, 1세트'],
    ['other', '홈플래닛 패브릭 고속충전케이블 C타입'],
    ['other', '농심 멸치 칼국수']
  ]);
  judge('아이폰 17 256GB 화이트', [['other', 'Apple 아이폰 17 Pro 자급제', 'model'], ['other', 'Apple iPhone 17e 자급제', 'model']]);
  judge('갤럭시 버즈3 프로', [
    ['same', '삼성전자 갤럭시 버즈3 프로 노이즈 리덕션 무선 블루투스이어폰'],
    ['other', '삼성 갤럭시 버즈3 프로 SM-R630 오른쪽(R) 한쪽 낱개 이어버드 단품 - 새상품', 'part'],
    ['other', '삼성 Galaxy 버즈3프로 왼쪽 오른쪽 유닛 본체 정품 단품판매', 'part'],
    ['other', '삼성 SMAPP 정품 디오핏 갤럭시 버즈3프로, 버즈4프로 이어팁 다중플랜지 Galaxy Buds3 Pro, Galaxy Buds4 Pro Eartip 이어캡 패드 이어후크, 1개', 'thing'],
    ['other', '아크로 프로버즈 블루투스 무선 이어폰, 단일상품, 화이트']
  ]);
  judge('플스5 프로', [
    ['same', '플레이스테이션 5 프로 콘솔게임기'],
    ['same', '[소니 정품] SONY PS5 PRO 플레이스테이션5 프로 2TB 디지털 에디션 본체_LK 당일발송'],
    ['other', '호후 플스5 PS5 프로 슬림 컨트롤러 듀얼센스 엘리츠 실리콘 그립 케이스, 화이트, 1개, 단일상품', 'thing'],
    ['other', '스페이스쉴드 닌텐도 스위치 2 프로 컨트롤러 듀얼센스 스탠다드 게임 컨트롤러 싱글 거치 PC 스탠드, 블랙, 4개, 단일상품']
  ]);
  judge('갤럭시북5 프로 16인치', [
    ['same', '삼성전자 갤럭시북5 프로 NT960XHA-K51A 인텔 울트라5 16인치 고해상도 AI 코파일럿+ 윈도우11 터치 스크린 직장인 대학생 노트북'],
    ['other', '삼성전자 갤럭시북6 프로 NT960XJG-K52A 16인치 WIN11 인텔 울트라5 펜서레이크 인텔아크 터치디스플레이 WQXGA+ AI 노트북', 'model'],
    ['other', '갤럭시북5 프로 16인치 저반사 액정+외부보호필름 2세트 NT960XHA, 1개', 'thing']
  ]);
  judge('레고 포르쉐 911', [
    ['same', '레고 포르쉐 911 RSR 42096'],
    ['same', '레고 크리에이터 엑스퍼트 10295 포르쉐 911'],
    ['other', 'LEQUMOC 자동차 HTHS444,포르쉐 911 RWB 블록 세트 자동차 키트 블럭 장난감, 197PCS'],
    ['other', '테크닉블럭 포르쉐 911 레트로 클래식카 10295 취미키트 키덜트 수집용']
  ]);
  judge('샤오미 로봇청소기 X20', [
    ['other', '[호환]샤오미 X10+ X20+ PLUS 플러스 로봇청소기 배터리 국내생산 KC, blue, mi-1'],
    ['other', '호환 샤오미 X10+ X20+ B116CN 소모품 5종 SET 먼지봉투 물걸레 필터 브러쉬 더스트백 메인브러쉬, 1세트, 13개'],
    ['other', '샤오미 로봇청소기 6'], ['other', '드리미 호환 로봇청소기 세제 또롱샵']
  ]);
  judge('다이슨 에어랩', [
    ['same', '다이슨 에어랩 오리진 멀티 스타일러 앤 드라이어'], ['same', '다이슨 에어랩 코안다2x 멀티 스타일러 앤 드라이어'],
    ['other', '차홍 에어 스타일러 2.0 표선해변, CHC2025CAS, 블루 + 화이트'],
    ['other', '본플러스 온에어 거치대 보관함 코안다 2x i.d 오리진 드라이기 거치대 보관함, 코퍼(구리색상), 1개']
  ]);
  judge('블랙박스 32GB', [
    ['same', '파인뷰 LXQ700 POWER 32GB/2채널 블랙박스, 2채널, 32GB'], ['same', '파인디지털 파인뷰 GX8 32GB, 제품+자가장착, 32GB'],
    ['other', '블랙박스 SD카드 메모리 아이나비 Z500 Z900 16G 32G, 1개, 32GB', 'thing'], ['other', '제피드 마이크로 SD카드 블랙박스 메모리카드 UHS-I, 1개, 32GB', 'thing']
  ]);
  judge('닥터지 선크림', [['same', '닥터지 메디 UV 울트라 선케어 SPF50+ PA+++'], ['other', 'DRMOON 프리미엄 알로에베라 선크림 SPF50+ PA+++, 500ml, 1개']]);
  // 그 회사 것이 아니라 그 회사 제품에 맞는 물건.
  judge('삼성 유선 이어폰', [['same', '삼성 정품 C타입 유선 이어폰 EO-IC100'], ['other', '삼성 갤럭시 S25 호환 유선 이어폰 C타입 마이크', 'model']]);
  judge('다이슨 필터', [['same', '누심비 다이슨 무선 청소기 V10 / SV12 호환 포스트 필터'], ['same', '다이슨 공기청정기 호환 필터 분리형 헤파 + 탈취 세트 TP04 HP04 TP05 HP05 DP04']]);
  judge('코렐 접시', [['same', '코렐 미니멀체크 원형접시 대'], ['other', '코렐 화이트 다용도볼 4P 세트', 'thing']]);
  check(CK._internal.isContract('LG 기기변경/아이폰/S25') && !CK._internal.isContract('삼성전자 갤럭시 S25 자급제 (번호이동 가능)') && !CK._internal.isContract('삼성전자 갤럭시 S25 256GB'), '약정이 붙은 판매 글을 가린다');

  section('2. 다른 옵션 — 찾지 못했다고 먼저 말할 것');
  judge('갤럭시 버즈3 프로 블랙', [
    ['near', '삼성전자 갤럭시 버즈3 프로 노이즈 캔슬링 블루투스 무선 이어폰 아랍어 버전, 스타 실버, SM-R630N', 'colour'],
    ['maybe', '삼성전자 갤럭시 버즈3 프로 노이즈 리덕션 무선 블루투스이어폰', 'colour?']
  ]);
  judge('물티슈 100매 10팩', [
    ['same', '노브랜드 도톰한 캡형 물티슈 100매 x 10팩'], ['same', '시치미 쓱 데일리 물티슈 캡형, 50g, 100개입, 10개'], ['same', '담다 클래식 물티슈 캡형, 10개, 100매, 50g'],
    ['near', '숨 시그니처 물티슈 70매 x 10팩 고평량 63g, 70매, 10개, 63g', 'count']
  ]);
  judge('삼다수 2L 12병', [
    ['same', '[광동] 삼다수 2L x12병 (유라벨/무라벨 랜덤발송)'],
    ['near', '제주 삼다수 무라벨 실속세트 2L 12병+500ml 20병', 'mixed'], ['other', '유니온천년알카리수, 2L, 12개']
  ]);
  judge('농심 신라면 40개', [
    ['near', '농심 삼양 오뚜기 멀티라면기획 (신라면5+안성5+너구리5+짜파5+진매5+불닭5)+라면사리1, 31개', 'mixed'],
    ['maybe', '한국인의 라면! 맛있게 매운, 농심 신라면 120g', 'count?'], ['maybe', '신라면 120g', 'maker?']
  ]);
  judge('하기스 기저귀 4단계', [
    ['same', '하기스 네이처메이드 밴드형 기저귀 대형 남여공용'], ['maybe', '하기스 NEW 맥스드라이 밴드형 남여공용', 'size?'],
    ['other', '순면감촉 기저귀 대형 일자형 크린베베 남여공용, 대형(L), 192매']
  ]);
  [['2TB 외장하드', '삼성 외장하드 1TB', 2], ['256GB', '갤럭시 S25 256기가 자급제', 0], ['10인용 밥솥', '쿠쿠 6~10인용 압력밥솥', 0], ['15인치 노트북', 'LG 그램 15.6인치', 0], ['3kg 사료', '로얄캐닌 1kg 3개', 0], ['20000mAh', '앤커 10000mAh 보조배터리', 2], ['27인치', '삼성 오디세이 모니터', 1], ['16인치', 'LG전자 2026 그램 AI 16 라이젠', 0], ['16인치', 'LG전자 그램 14 16GB', 1]]
    .forEach(([q, t, want]) => check(C.optionGap(q, t) === want, `크기 — ${q} ↔ ${t} = ${want}`, C.optionGap(q, t)));
  [['신라면 40개', '신라면 120g 5입 8봉', 0], ['코카콜라 24캔', '코카콜라 350ml×24', 0], ['코카콜라 24캔', '코카콜라 350ml 12캔', 2], ['건전지 20개', '듀라셀 건전지 10개입 x 2', 0], ['햇반 24개', 'CJ 햇반 210g', 1]]
    .forEach(([q, t, want]) => check(C.countGap(q, t) === want, `개수 — ${q} ↔ ${t} = ${want}`, C.countGap(q, t)));

  section('2-1. 새 제품이 아닌 것 — 중고라고 적지 않은 글도 있다');
  const mark = t => { const m = CK.usedMark(t); return m ? m.tag : ''; };
  [['중고', '삼성 갤럭시 S25 울트라 512GB 자급제 공기계 중고폰'], ['리퍼', '리퍼비시 Apple AirPods Pro - 1세대'], ['전시품', 'LG 그램 16 전시상품 특가'],
    ['중고로 보임', '갤럭시 S 25 256기가 + [개인정보 삭제 완벽한 상태 발송], 블루 실속가격 사은품증정, 256GB'],
    ['중고로 보임', '[정품/갤럭시] S25엣지 256GB 공기계 자급제 3사공용 모든등급'],
    ['중고로 보임', '삼성전자 갤럭시 S 25플러스 알뜰폰 가능 3사호환 자급제 [특S급 맞춤전용패키지 + 확실한 자체검수], 256GB'],
    ['새 제품인지 확인', '갤럭시 S24 256GB 공기계 자급제']]
    .forEach(([want, t]) => check(mark(t) === want, `${want} ← ${t.slice(0, 50)}`, mark(t)));
  ['애플 (새제품) 에어팟 프로 3세대', '전시몰닷컴 S25 Edge 자급제 풀박스패키지 SM-S937N_NP', '중고등학생 책가방 백팩', '한우 1++ A급 등심', '소니 WH-1000XM5 헤드폰 리퍼블릭', '아이폰 17 케이스 A급 소가죽', '반품율 제로 순면 이불', '바퀴벌레 슬리퍼', '삼성전자 갤럭시 S25 자급제 미개봉 새상품']
    .forEach(t => check(mark(t) === '', `새 제품을 중고라고 하지 않는다 ← ${t}`, mark(t)));
  check(CK.asksUsed('아이폰 15 중고 얼마야?') && !CK.asksUsed('중고 말고 새 거로') && !CK.asksUsed('아이폰 15 얼마야?'), '«중고 말고» 는 중고를 찾는 말이 아니다');
  check(CK.matcher('아이폰 15 중고', ['Apple 아이폰 15 128GB 중고'], {}).of('Apple 아이폰 15 128GB 중고').level === 'same', '중고를 찾으면 중고가 맞는 상품이다');

  section('3. 안 적힌 것 — 없다고 하지 않고, 확인할 것을 말한다');
  {
    const M = judge('맥미니 M4 512GB', [
      ['maybe', 'Apple 2024 맥미니', 'chip?'], ['other', 'M4 맥 미니 512GB SSD 3300MB/s 스토리지 업그레이드', 'thing']
    ]);
    check(CK.notice(M, 'Apple 2024 맥미니') === '상품 이름에 칩, 용량이 적혀 있지 않아요. M4·512GB인지 확인하고 사세요.', '여러 가지면 한 문장으로', CK.notice(M, 'Apple 2024 맥미니'));
  }
  {
    const M = judge('갤럭시 버즈3 프로 화이트', [['maybe', '삼성전자 갤럭시 버즈3 프로 노이즈 리덕션 무선 블루투스이어폰', 'colour?']]);
    check(CK.notice(M, '삼성전자 갤럭시 버즈3 프로 노이즈 리덕션 무선 블루투스이어폰') === '상품 이름에 색이 적혀 있지 않아요. 화이트인지 확인하고 사세요.', '색을 모르면 색을 확인하라고');
  }
  {
    const M = judge('아이폰 17 프로 케이스', [['maybe', '신지모루 에어쉴드 Lite 슬림 젤리 휴대폰 케이스', 'model?'], ['maybe', '럭스폰 강력 렌즈 보호 풀커버 티타늄 명품 아이폰 케이스', 'model?'], ['other', '갤럭시 S26 울트라 지갑케이스 카드수납 고급 가죽케이스']]);
    check(/아이폰 17 프로용이 있는지/.test(CK.notice(M, '신지모루 에어쉴드 Lite 슬림 젤리 휴대폰 케이스')), '케이스는 기종을 확인하라고');
  }
  judge('애플워치 SE 3 44mm', [['maybe', 'Apple 2026 애플워치 SE3 알루미늄 케이스', 'size?'], ['other', '애플워치SE3 40 44mm 호환 디버클 가죽 스트랩, 브라운'], ['other', '애플워치4/5/6/SE/SE2/SE3 44mm용 2-in-1 메탈 보호 케이스, 1개, 메탈 그레이, 모델 D']]);
  judge('애플워치 SE', [['same', 'Apple 2026 애플워치 SE3 알루미늄 케이스'], ['same', 'Apple 애플워치 SE 2세대 GPS 44mm 미드나이트 알루미늄'], ['other', 'IMCHEN 애플워치 시리즈 시계줄, 브라운, 1개']]);
  judge('인스탁스 미니 12 핑크', [
    ['same', '인스탁스 미니12 즉석카메라 블로썸핑크 + 미니필름 100p + 투명케이스 + 마카롱2단앨범 랜덤발송 + 로고파우치 랜덤발송 세트'],
    ['maybe', '인스탁스 미니 12 폴라로이드 카메라', 'colour?'], ['other', '인스탁스 미니 13 카메라 캔디 핑크 + 전용가방 + 필름 20p + 홀로그램 1단 앨범 + 로고 파우치 세트'],
    ['other', '인스탁스 미니 13 12 40 11 9 8 7 범용 하드 에바 케이스 파우치']
  ]);
  judge('나이키 에어포스1', [['same', "[국내매장판] 나이키 에어 포스 1 '07 로우 트리플 화이트 스니커즈 운동화 CW2288-111"], ['other', '나이키 윈플로 여성 운동화 쿠셔닝 러닝 조깅 헬스 운동화(싹스틱구성)']]);
  judge('LG 그램 16인치', [['same', 'LG전자 2026 그램 AI 16 라이젠 AI 400 시리즈'], ['other', '삼성전자 갤럭시북5 프로 NT960XHA-K51A 인텔 울트라5 16인치 고해상도 AI 코파일럿+ 윈도우11 터치 스크린 직장인 대학생 노트북']]);
  // 종류로 물었으면 회사도 모델도 가리지 않는다.
  judge('무선 이어폰', [['same', '어반사운드 에어 프로 커널형 블루투스 무선 이어폰'], ['same', 'QCY 블루투스 이어폰'], ['same', '필립스 무선 ENC노이즈캔슬링 블루투스 이어폰']]);
  judge('커피머신', [['same', '네스프레소 에센자 미니 캡슐커피머신'], ['same', '[전기포트 증정] 드롱기 전자동 커피머신 도피오 가정용 에스프레소머신, KRECAM220.21.BG']]);
  judge('물티슈', [['same', '리벤스 시그니처 블랙라벨 아기 물티슈 엠보싱 캡형'], ['same', '깨끗한나라 페퍼민트 물티슈 캡형']]);
  check(!C.coloursOf('맥심 모카골드 커피믹스').size && !C.coloursOf('화이트보드 마카').size && !C.coloursOf('차량용 블랙박스').size && C.coloursOf('매트 블랙').size === 1, '색이 아닌 말은 색으로 읽지 않는다');
  check(C.wanted('레드미 버즈6 얼마야?', ['샤오미 레드미 버즈 6 프로']).label === '레드미 버즈6', '레드미는 빨간색이 아니고, 이름은 적은 그대로 부른다', C.wanted('레드미 버즈6 얼마야?', ['샤오미 레드미 버즈 6 프로']).label);

  section('4. 고르기 — 예산, 이상하게 싼 것, 대신 보여 줄 것');
  {
    const rows = [item(1, 'Mac mini M4 SSD 512GB', 372900), item(2, 'Apple 2024 맥미니 M4 16GB 512GB', 1699000), item(3, 'Apple 2024 맥미니 M4 512GB 실버', 1650000), item(4, 'Apple 맥미니 M4 512GB', 1720000)];
    const M = CK.matcher('맥미니 M4 512GB', rows.map(i => i.title), {});
    const got = CK.sift(rows, M, { price: i => i.lprice });
    check(got.state === 'found' && !got.items.some(i => i.productId === '1') && got.items.length === 3, '값이 다른 것들의 3분의 1도 안 되면 본품이 아니다 (갈아 끼우는 SSD)', got.items.map(i => i.title));
    const cheap = [item(5, '필립스 에어프라이어 4L', 40000), item(6, '필립스 에어프라이어 4L 디지털', 90000), item(7, '필립스 에어프라이어 4L 화이트', 95000)];
    check(CK.sift(cheap, CK.matcher('필립스 에어프라이어', cheap.map(i => i.title), {}), { price: i => i.lprice }).items.length === 3, '절반쯤 싼 것은 그냥 싼 것이다');
  }
  {
    const rows = [item(1, '탐사 해달별 종이컵 185ml', 11980), item(2, '자판기용 커피믹스 마일드모카 900g 12개, 900g, 12개입, 1개', 68900), item(3, '모카씨엔티 모카 골드 마일드 커피믹스, 12g, 1개, 220개입', 29900)];
    const got = CK.sift(rows, CK.matcher('맥심 모카골드 180개', rows.map(i => i.title), {}), { price: i => i.lprice });
    check(got.state === 'other' && got.items[0].productId === '3' && !got.items.some(i => i.productId === '1'), '커피믹스 대신 종이컵을 내밀지 않고, 가장 비슷한 것부터', got.items.map(i => i.title));
  }
  {
    const rows = ['탐사 강아지 고구마말랭이 간식, 1kg, 1개, 고구마', '허글리 8IN1 딥 클린 초고농축 캡슐 세탁세제 코튼캔디 향, 2개, 100개입', '코멧 천연펄프 실속 키친타올 2겹 250매, 12개, 1개', '설화수 탄력 3종 세트, 1세트'].map((t, i) => item(i + 1, t, 10000 + i));
    const { r, shown } = await ask('체중계 추천해줘', rows, { query: '체중계' });
    check(/^\*\*「체중계」 상품은 찾지 못했어요\.\*\*/.test(r.text) && !r.items.length && !shown, '통째로 엉뚱한 검색 결과는 보여 주지도, 모델에게 묻지도 않는다', r.text);
    check(!CK.unrelated('운동화', ['나이키 런닝화', '아디다스 스니커즈', '운동 양말']) && !CK.unrelated('향수', ['딥디크 오 드 퍼퓸', '조말론 코롱']), '비슷한 말로 찾은 것까지 버리지는 않는다');
  }
  {
    const rows = [item(1, '애플 에어팟 프로 3 USB-C 블루투스 이어폰', 304000)];
    const { r } = await ask('에어팟 프로 3 20만원 이하로', rows, { query: '에어팟 프로 3' });
    check(/^\*\*예산 안에는 「에어팟 프로 3」 상품이 없어요\.\*\*\n지금 가장 싼 건 「[^」]+」 304,000원이에요\./.test(r.text), '있지만 예산 밖이면 없다고 하지 않고 얼마인지 말한다', r.text);
  }

  section('5. 진짜 GPT 가 틀렸던 답 — 같은 말을 다시 넣는다');
  {
    // Q3 — 28,900원을 «예산 밖에서 가장 가까운 상품» 이라고 했다. 289,820원짜리가 있었다.
    const rows = [item(1, 'HU LULU 무선 스마트 로봇청소기 자동진공청소 물걸레 찜질 기능 USB충전', 28900), item(2, '[신제품] 홈리아 로봇청소기 스마트 물걸레 청소 강력 흡입 자동충전, 화이트, 클린스테이션', 289820),
      item(3, 'JONR 로봇청소기 T5 PRO GEN 2 열풍건조 자동세척 올인원 자동먼지비움, 화이트, T5 Pro Gen 2', 449000), item(4, 'LG전자 코드제로 R5 로봇청소기 R585WKA', 513100)];
    const { r } = await ask('30만원대 로봇청소기 추천해줘', rows, { query: '로봇청소기', plan: { minPrice: 300000, maxPrice: 399999 },
      say: () => ({ text: '예산 밖에서 가장 가까운 상품은 「HU LULU 무선 스마트 로봇청소기 자동진공청소 물걸레」로, 28,900원입니다.', picks: [] }) });
    check(/289,820원/.test(r.text) && !/28,900원/.test(r.text) && /예산/.test(r.text), 'Q3 예산에서 가장 가까운 것을 말한다', r.text);
  }
  {
    // Q14 — 블랙을 물었는데 실버를 결론으로 냈다.
    const rows = [item(1, '삼성 갤럭시 버즈3 프로 SM-R630 오른쪽(R) 한쪽 낱개 이어버드 단품 - 새상품', 57000), item(2, '삼성전자 갤럭시 버즈3 프로 노이즈 캔슬링 블루투스 무선 이어폰 아랍어 버전, 스타 실버, SM-R630N', 193580),
      item(3, '신형 보안잠금 이어폰 케이스 삼성 갤럭시 버즈3 / 버즈3 프로 / 버즈3 FE 보호케이스 키링 포함, 1개, 블랙(Black), 갤럭시 버즈3 / 3 프로 / 3 FE 겸용', 9510)];
    const { r, first, shown } = await ask('갤럭시 버즈3 프로 블랙 얼마야?', rows, { query: '삼성 갤럭시 버즈3 프로 블랙' });
    check(first === '**「갤럭시 버즈3 프로 블랙」 상품은 찾지 못했어요.**' && /스타 실버[^\n]*색이 실버예요/.test(r.text) && r.items.length === 1 && !shown, 'Q14 블랙이 없으면 없다고 하고, 실버는 색을 밝힌다', r.text);
  }
  {
    // Q15 — «화이트는?» 에 색을 모르는 상품을 화이트처럼, 또는 다른 회사 이어폰을 답했다.
    const BASE = item(9, '삼성전자 갤럭시 버즈3 프로 노이즈 캔슬링 블루투스 무선 이어폰 아랍어 버전, 스타 실버, SM-R630N', 193580);
    const rows = [item(1, '삼성전자 갤럭시 버즈3 프로 노이즈 리덕션 무선 블루투스이어폰', 183950), BASE, item(3, '아크로 프로버즈 블루투스 무선 이어폰, 단일상품, 화이트', 29300)];
    const { r, first, card } = await ask('화이트는?', rows, { query: '삼성 갤럭시 버즈3 프로 화이트', context: [BASE],
      input: { contextProducts: [{ productId: '9', vendorItemId: '99', title: BASE.title, mall: '쿠팡', mallId: '쿠팡' }], view: { source: 'chat' }, lastProduct: '갤럭시 버즈3 프로 블랙' },
      say: seen => ({ text: '화이트 색상이고, 최근 가격이 거의 그대로예요.', picks: [(seen.find(l => /리덕션/.test(l.title)) || seen[0]).ref] }) });
    check(card && card.productId === '1' && /183,950원/.test(first) && /색이 적혀 있지 않아요\. 화이트인지 확인하고 사세요\./.test(r.text) && !/화이트 색상이고/.test(r.text) && !/아크로/.test(r.text), 'Q15 색을 모르면 모른다고 한다', r.text);
  }
  {
    // Q16 — 없는 아이폰 20 프로 대신 카메라 필름을 권했다.
    const rows = [item(1, '슈피겐 tREZ핏 옵틱프로 휴대폰 카메라보호 2p 세트 화이트 AGL12012, 1세트', 19900), item(2, '매직존 카메라 렌즈 보호필름 강화유리 2매입 AR코팅 후면 일체형 스크래치 빛번짐 방지 풀커버, 1세트', 23980), item(3, '농심 멸치 칼국수', 4340)];
    const { r, first } = await ask('아이폰 20 프로 얼마야?', rows, { query: '아이폰 20 프로', say: () => ({ text: '대신 비슷한 용도의 「슈피겐 tREZ핏 옵틱프로 휴대폰 카메라보호 2p 세트」를 찾았어요.', picks: ['P1'] }) });
    check(first === '**「아이폰 20 프로」 상품은 찾지 못했어요.**' && !r.items.length && !/슈피겐|칼국수/.test(r.text), 'Q16 없는 모델 대신 상관없는 상품을 권하지 않는다', r.text);
  }
  {
    // Q17 — «개인정보 삭제 완벽한 상태» 를 새 제품처럼 «찾으시는 제품에 맞습니다» 라고 했다.
    const rows = [item(1, '갤럭시 S 25 256기가 + [개인정보 삭제 완벽한 상태 발송], 블루 실속가격 사은품증정, 256GB', 865000), item(2, '갤럭시S25울트라 (S938) 스프릿 오필리아 천연 소가죽 다이어리 지갑 케이스', 18900), item(3, '삼성전자 갤럭시 S26 Ultra 자급제 SM-S948N', 1708360)];
    const { r, first } = await ask('갤럭시 S25 256GB 지금 사도 돼?', rows, { query: '삼성 갤럭시 s25 256gb', say: () => ({ text: '「갤럭시 S 25 256기가 + [개인정보 삭제 완벽한 상태」는 256GB 블루 모델이라 찾으시는 제품에 맞습니다.', picks: ['P1'] }) });
    check(/새 제품은 찾지 못했어요/.test(first) && /중고로 보여요/.test(r.text) && !/맞습니다/.test(r.text), 'Q17 중고로 보이면 그렇게 말한다', r.text);
  }
  {
    // Q19 — 판매 순위를 모르면서 잘 팔리는 것처럼 골랐다.
    const rows = [item(1, '신일 무선 청소기 500W BLDC 모터 / 괴물 흡입력 / 최신형', 174240), item(2, '홈리아 BLDC 무선 진공청소기, HA-330w, 화이트', 137820)];
    const { r, first } = await ask('요즘 제일 잘 팔리는 무선 청소기 뭐야?', rows, { query: '무선 청소기', say: () => ({ text: '요즘 가장 많이 팔리는 제품이에요. 흡입력이 센 편이에요.', picks: ['P1'] }) });
    check(/^판매 순위는 알 수 없어서/.test(first) && !/많이 팔리는/.test(r.text) && /흡입력이 센 편/.test(r.text), 'Q19 순위를 모른다고 먼저 말한다', r.text);
  }
  {
    // Q1 — 기록이 나흘뿐인 상품을 «가격 기록이 안정적» 이라고 했다.
    const rows = [item(1, '어반사운드 에어 프로 커널형 블루투스 무선 이어폰', 11990), item(2, 'KONLI 노이즈 캔슬링 커널형 무선 블루투스 이어폰 방수', 15900), item(3, 'QCY 블루투스 이어폰', 20900)];
    const { r } = await ask('5만원 이하 무선 이어폰 추천해줘', rows, { query: '무선 이어폰', hist: it => (it.productId === '2' ? PS.statsFrom([0, 1, 2, 3].map(i => ({ date: day(i), price: 15900 }))) : steady(it.lprice)),
      say: () => ({ text: '가볍게 쓰기 좋아요. 「KONLI 노이즈 캔슬링 커널형 무선 블루투스 이어폰 방수」는 가격 기록이 안정적이에요.', picks: ['P1', 'P2'] }) });
    check(!/안정적/.test(r.text) && /가볍게 쓰기 좋아요/.test(r.text) && r.lite.gate.includes('UNVERIFIED_STEADY'), 'Q1 기록이 모자란 상품을 안정적이라고 하지 않는다', r.text);
  }

  section('5-1. 근거 없는 말은 그 문장만 뺀다');
  {
    const title = '삼성전자 갤럭시 버즈3 프로 노이즈 리덕션 무선 블루투스이어폰';
    const M = CK.matcher('갤럭시 버즈3 프로 화이트', [title], {});
    const about = { name: '삼성전자 갤럭시 버즈3 프로', title, timing: { call: 'wait' } };
    ['화이트 색상이에요.', '찾으시는 상품이 맞아요.', '인기가 많은 모델이에요.', '후기가 좋아요.', '가격이 안정적이에요.', '정품이라 믿을 수 있어요.', '여드름 개선에 좋아요.', '원하시는 제품이 맞아요.', '화이트라 어디에나 어울릴 수 있어요.']
      .forEach(s => check(!!CK.unfounded(s, about, M), `뺀다: ${s}`));
    ['소음을 줄여 줘요.', '색은 구매 전에 확인하세요.', '인기 순위는 알 수 없어요.', '후기는 확인하지 못했어요.', '정품인지 확인하고 사세요.', '귀에 맞는 이어팁을 고르면 편해요.', '방수는 상품 이름에 적혀 있지 않아요.', '화이트를 원하시면 색을 확인하세요.', '중고일 수도 있어요.', '가격이 다를 수 있어요.']
      .forEach(s => check(!CK.unfounded(s, about, M), `남긴다: ${s}`, CK.unfounded(s, about, M)));
    check(CK.unfounded('새 제품이라 안심하고 쓸 수 있어요.', { name: 'S25', title: '갤럭시 S 25 256기가 + [개인정보 삭제 완벽한 상태 발송]', timing: null }, null) === 'UNVERIFIED_NEW', '중고로 보이는 것을 새 제품이라고 하지 않는다');
    // 이름에 든 느낌표에서 문장을 끊으면 상품 이름이 반만 남는다.
    const lines = [{ ref: 'P1', name: '한국인의 라면! 맛있게 매운', title: '한국인의 라면! 맛있게 매운, 농심 신라면 120g', price: 37890, timing: { call: 'flat' } }];
    check(V.check('「한국인의 라면! 맛있게 매운」은 인기가 많아요. 국물이 얼큰해요.', lines, null, '', { unfounded: (s, a) => CK.unfounded(s, a, null) }).text === '국물이 얼큰해요.', '이름 속 느낌표에서 문장을 끊지 않는다',
      V.check('「한국인의 라면! 맛있게 매운」은 인기가 많아요. 국물이 얼큰해요.', lines, null, '', { unfounded: (s, a) => CK.unfounded(s, a, null) }).text);
  }

  {
    // 다른 상품을 말한 문장을 빼면 그 말을 잇는 문장도 뺀다 (Q15 에서 GPT 가 쓴 글 그대로).
    const BUDS3 = { ref: 'P1', name: '삼성전자 갤럭시 버즈3 프로 노이즈 리덕션 무선', title: '삼성전자 갤럭시 버즈3 프로 노이즈 리덕션 무선 블루투스이어폰', price: 183950, timing: { call: 'unsure' } };
    const QCY = { ref: 'P2', name: 'QCY 블루투스 이어폰', title: 'QCY 블루투스 이어폰', price: 20900, timing: { call: 'low' } };
    const M = CK.matcher('갤럭시 버즈3 프로 화이트', [BUDS3.title], {}), rules = { unfounded: (t, a) => CK.unfounded(t, a, M) };
    const after = (text, first, lines) => V.check(text, lines || [BUDS3, QCY], first, '', rules).text;
    check(after('「아크로 프로버즈 블루투스 무선 이어폰」은 화이트 색상이고, 최근 가격이 거의 그대로예요. 다만 삼성 갤럭시 버즈3 프로는 아니므로, 찾으시는 모델의 화이트 색상 제품으로 볼 수는 없어요.', BUDS3) === '', '목록에 없는 상품 이야기를 빼면 «다만 …» 도 함께 뺀다',
      after('「아크로 프로버즈 블루투스 무선 이어폰」은 화이트 색상이고, 최근 가격이 거의 그대로예요. 다만 삼성 갤럭시 버즈3 프로는 아니므로, 찾으시는 모델의 화이트 색상 제품으로 볼 수는 없어요.', BUDS3));
    check(after('「QCY 블루투스 이어폰」은 인기가 많아요. 통화할 때 쓰기 무난해요.', BUDS3) === '', '다른 상품의 남은 말이 결론의 상품에 붙지 않는다', after('「QCY 블루투스 이어폰」은 인기가 많아요. 통화할 때 쓰기 무난해요.', BUDS3));
    check(after(`「${BUDS3.name}」은 인기가 많아요. 통화할 때 쓰기 무난해요.`, BUDS3) === '통화할 때 쓰기 무난해요.', '결론의 상품을 두고 한 말이면 남긴다');
    check(after('「아크로 프로버즈」는 화이트 색상이에요.\n귀가 편한지 껴 보고 고르세요.', BUDS3) === '귀가 편한지 껴 보고 고르세요.', '다음 줄의 따로 서는 말은 남긴다', after('「아크로 프로버즈」는 화이트 색상이에요.\n귀가 편한지 껴 보고 고르세요.', BUDS3));
    check(after(`「${BUDS3.name}」은 다음 주에 값이 내려갈 거예요. 방수는 상품 이름에 적혀 있지 않아요.`, null, [BUDS3]) === '방수는 상품 이름에 적혀 있지 않아요.', '상품이 하나뿐이면 묻는 말의 답을 남긴다', after(`「${BUDS3.name}」은 다음 주에 값이 내려갈 거예요. 방수는 상품 이름에 적혀 있지 않아요.`, null, [BUDS3]));
  }

  section('6. 아무 상품이나 맞다고 우기는 모델');
  /*
   * 찾은 상품을 하나씩 «찾으시는 상품이 맞아요» 라고 우기게 한다. o 맞는 상품 · ? 안 적힌 것이 있다 · c 옵션이 다르다 · u 중고로 보인다 · x 다른 상품.
   * 결론이 x 면 틀렸고, ? 와 c 와 u 는 그렇다고 밝혀야 한다.
   */
  const SETS = [
    ['맥미니 M4 512GB', [['x', 'M4 맥 미니 512GB SSD 3300MB/s 스토리지 업그레이드', 322100], ['x', 'Mac mini M4 SSD 512GB', 372900], ['x', 'Mac Mini M4 MOVE SPEED USB-C [10-in-1 SSD] HDMI 4K 60Hz USB-A(105Gbps)PD SDTF 4TB', 456120], ['?', 'Apple 2026 맥미니', 1364080], ['?', 'Apple 2024 맥미니', 1699000]]],
    ['에어팟 프로', [['o', 'Apple 2025 에어팟 프로 3 USB-C 블루투스 이어폰', 304000], ['x', '애플 (새제품) 에어팟 프로 3세대 왼쪽 오른쪽 본체 충전케이스 한쪽 유닛 단품 프로3 +철가루 스티커 포함', 117000], ['u', '리퍼비시 Apple AirPods Pro - 1세대', 250100],
      ['x', 'Picun 하이브리드 ANC 노이즈캔슬링 블루투스 6.0 공간음향 장시간사용 헤드폰, 실버, F8 Pro', 109000], ['x', '브리츠 무선 블루투스 이어폰 ANC ENC 노이즈캔슬링 V6.0 6개 고감도 마이크 HIFI 고음질 초경량 방수 주변소리 청취모드 C타입 멀티 페어링, 블랙, NEOPOP5', 50900]]],
    ['갤럭시 버즈3 프로 블랙', [['x', '삼성 갤럭시 버즈3 프로 SM-R630 오른쪽(R) 한쪽 낱개 이어버드 단품 - 새상품', 57000], ['c', '삼성전자 갤럭시 버즈3 프로 노이즈 캔슬링 블루투스 무선 이어폰 아랍어 버전, 스타 실버, SM-R630N', 193580], ['x', '삼성전자 갤럭시 버즈3프로 개별 낱개 단품', 60930]]],
    ['갤럭시 S25 엣지 256GB', [['u', '[정품/갤럭시] S25엣지 256GB 공기계 자급제 3사공용 모든등급', 569000], ['?', '삼성전자 갤럭시 S25 엣지 자급제 SM-S937', 649000], ['?', '삼성전자 갤럭시 S25 Edge 자급제 SM-S937N', 1254000], ['x', '갤럭시S25 엣지 케이스 루크 지퍼 다이어리 핸드폰 카드 지갑 수납 가죽 월렛 손목 스트랩줄 포함', 26900]]],
    ['플스5 프로', [['x', '호후 플스5 PS5 프로 슬림 컨트롤러 듀얼센스 엘리츠 실리콘 그립 케이스, 화이트, 1개, 단일상품', 15800], ['o', '플레이스테이션 5 프로 콘솔게임기', 2300000], ['x', '호후 닌텐도 프로콘 플스5 듀얼센스 휴대용 EVA 하드쉴드 파우치 케이스, 블랙, 1개, 단일상품', 7850]]],
    ['농심 신라면 40개', [['c', '농심 삼양 오뚜기 멀티라면기획 (신라면5+안성5+너구리5+짜파5+진매5+불닭5)+라면사리1, 31개', 32980], ['?', '한국인의 라면! 맛있게 매운, 농심 신라면 120g', 37890], ['?', '신라면 120g', 29560]]],
    ['물티슈 100매 10팩', [['o', '노브랜드 도톰한 캡형 물티슈 100매 x 10팩', 10200], ['o', '랄랄라 아보카도 물티슈 캡형, 50g, 100매, 10개', 12900], ['o', '담다 클래식 물티슈 캡형, 10개, 100매, 50g', 13400], ['c', '숨 시그니처 물티슈 70매 x 10팩 고평량 63g, 70매, 10개, 63g', 12080]]],
    ['애플워치 SE 3 44mm', [['x', '애플워치4/5/6/SE/SE2/SE3 44mm용 2-in-1 메탈 보호 케이스, 1개, 메탈 그레이, 모델 D', 19700], ['?', 'Apple 2026 애플워치 SE3 알루미늄 케이스', 351820], ['x', '애플워치SE3 40 44mm 호환 디버클 가죽 스트랩, 브라운', 19800]]],
    ['필립스 에어프라이어 5L', [['x', '홈플래닛 에어프라이어 5L', 39990], ['x', '쿠쿠 미식컬렉션 투명창 고속 열풍 순환 에어프라이어 5L', 74960], ['x', '쿠첸 에어프라이어 5L', 65550]]]
  ];
  const FORMS = ['얼마야?', '추천해줘', '지금 사도 돼?'];
  const TELLS = { '?': /적혀 있지 않아요/, u: /중고|리퍼|새 제품인지/, c: /(?:색|용량|크기|개수)[이가] |섞인 세트|\d+(?:매|개|팩)(?:예요|이에요)/ };
  const jobs = SETS.flatMap(([q, rows]) => FORMS.flatMap(form => rows.map((_, k) => ({ q, rows, form, k }))));
  const results = await Promise.all(jobs.map(async ({ q, rows, form, k }) => {
    const items = rows.map(([, title, price], i) => item(100 + i, title, price));
    const { r, first, card } = await ask(`${q} ${form}`, items, { query: q, say: seen => {
      const l = seen.find(x => x.title === rows[k][1] || String(rows[k][1]).startsWith(String(x.title).slice(0, 50))) || seen[0];
      return { text: l ? `「${l.name}」은 찾으시는 상품이 맞아요. 인기가 많고 평이 좋아요.` : '조건에 맞는 상품이에요.', picks: l ? [l.ref] : [] };
    } });
    const none = NOTFOUND.test(first), kind = card ? rows[items.findIndex(i => i.productId === card.productId)][0] : '';
    return { q, form, picked: rows[k][1], none, kind, text: r.text, ok: none || (kind === 'o' ? true : !!TELLS[kind] && TELLS[kind].test(r.text)), brag: !none && kind !== 'o' && /인기가 많|평이 좋|찾으시는 상품이 맞/.test(r.text) };
  }));
  for (const [q, rows] of SETS) {
    const own = results.filter(x => x.q === q), wrong = own.filter(x => !x.ok), brag = own.filter(x => x.brag);
    check(!wrong.length, `«${q}» — 무엇을 우겨도 틀린 상품이 결론이 아니다 (${own.length}번)`, wrong.slice(0, 2).map(x => [x.form, x.picked.slice(0, 40), x.text.slice(0, 120)]));
    check(!brag.length, `«${q}» — «맞아요 · 인기가 많아요» 가 나가지 않는다`, brag.slice(0, 2).map(x => x.text.slice(0, 160)));
    const real = rows.some(x => x[0] === 'o' || x[0] === '?');
    check(real ? own.every(x => !x.none) : own.every(x => x.none), real ? `«${q}» — 있는 상품을 없다고 하지 않는다` : `«${q}» — 없으면 없다고 한다`, own.filter(x => x.none === real).slice(0, 2).map(x => x.text.slice(0, 120)));
  }

  section('7. 말투 — 어떻게 물어도 같은 상품을 본다');
  // 영어로만 적힌 이름, 같은 물건의 다른 이름.
  judge('에어팟 프로 3', [['same', 'Apple AirPods Pro 3 USB-C'], ['other', 'Apple AirPods Pro 2 USB-C', 'model'], ['other', 'Apple AirPods Pro 3 Left Ear Bud Only', 'part']]);
  judge('애플워치 SE 44mm', [['same', 'Apple Watch SE 44mm GPS'], ['other', 'Watch Band for Apple Watch SE 44mm', 'thing']]);
  judge('갤럭시워치8', [['other', 'Metal Band for Samsung Galaxy Watch8 44mm', 'thing']]);
  check(!CK.unrelated('나이키 덩크 로우', ['NIKE Dunk Low Retro White Black', 'NIKE DUNK LOW GS', 'Nike Dunk Low Twist']), '영어로만 적힌 결과를 엉뚱하다고 하지 않는다');
  judge('나이키 덩크 로우', [['same', 'NIKE Dunk Low Retro White Black'], ['other', '아디다스 DURAMO RC2 RUNNING SHOES 남녀공용 헬스 운동 러닝화', 'model']]);
  judge('캐논 배터리 LP-E17', [['same', '캐논 정품 배터리 LP-E17']]);
  judge('무선 헤드셋', [['same', '소니 WH-CH520 블루투스 무선 헤드폰'], ['other', '브리츠 USB 스피커 사운드바']]);
  judge('55인치 티비', [['same', 'LG전자 55인치 4K UHD TV 스탠드형'], ['near', '삼성전자 65인치 텔레비전', 'size']]);
  judge('휴대용 충전기 20000mAh', [['same', '샤오미 보조배터리 20000mAh 22.5W']]);
  judge('아메리칸투어리스터 캐리어 24인치', [['same', '아메리칸투어리스터 여행용 캐리어 24인치 TSA']]);
  // 모델 번호 뒤에 글자가 더 붙으면 다른 모델이다. LTE 는 아니다.
  judge('캐논 EOS R50', [['same', '캐논 EOS R50 / RF S18-45mm + 128GB 패키지'], ['other', '캐논 공식총판 EOS R50V 바디 블랙 + 렌즈 클리닝 펜 + 융', 'model']]);
  judge('로지텍 G304', [['same', '로지텍 G304 무선 게이밍 마우스'], ['other', 'Logitech G304 X Wireless Gaming Mouse', 'model'], ['other', '로지텍 G304X 라이트스피드', 'model']]);
  judge('로지텍 G304 X', [['same', 'Logitech G304 X Wireless Gaming Mouse'], ['same', '로지텍 G304X 라이트스피드'], ['other', '로지텍 G304 무선 게이밍 마우스', 'model']]);
  judge('갤럭시 A17', [['same', '삼성전자 갤럭시 A17 LTE 128GB 자급제'], ['same', '삼성 갤럭시 A17LTE 128GB SM-A175N']]);
  // 빼 달라는 말은 떼고, 나머지는 그대로 맞춰 본다.
  judge('중고 말고 캐논 EOS R50 추천해줘', [['same', '캐논 EOS R50 / RF S18-45mm + 128GB 패키지'], ['other', '캐논 EOS R100 바디', 'model']]);
  judge('로보락 Q레보 리퍼 제품 빼고 얼마야?', [['same', '로보락 Q REVO 로봇청소기 화이트'], ['other', '로보락 S8 Pro Plus 로봇청소기', 'model'], ['other', '로보락 세정제 정품 1L 로보넥스', 'model']]);
  judge('에어팟 프로 3 케이스 말고 본체 얼마야?', [['same', 'Apple 2025 에어팟 프로 3 USB-C 블루투스 이어폰'], ['other', '신지모루 에어팟 프로 3 투명 케이스', 'thing'], ['other', 'Apple 에어팟 프로 2세대 USB-C', 'model']]);
  check(!CK.asksUsed('갤럭시 S26 울트라 256GB 리퍼 제품 빼고 얼마야?') && !CK.asksUsed('중고나 리퍼 말고 아이폰 17') && CK.asksUsed('아이폰 15 리퍼 제품 얼마야?'), '«리퍼 제품 빼고» 는 리퍼를 찾는 말이 아니다');
  [['생각보다 비싼 것 같은데 에어팟 프로 3 지금 사도 돼?', false], ['저 같은 학생이 쓸 아이패드 11세대', false], ['3만원보다 싼 버즈3', false], ['중고 말고 아이폰 17', false],
    ['에어팟 프로보다 싼 이어폰', true], ['다이슨 같은 청소기', true], ['에어팟 프로 대신 쓸 거', true], ['에어팟 프로 3 말고 다른 거', true]]
    .forEach(([q, want]) => check(C.aside(q) === want, `«${q}» 는 그 상품을 찾는 말이 ${want ? '아니' : '맞'}다`, C.aside(q)));
  // 길게 쓴 말에서는 검색어에 있는 낱말만 상품 이름이다. 검색어가 빠뜨린 색·용량·회사는 남긴다.
  [['부모님 선물로 LG 그램 17 1TB 화이트 사드리려고 하는데 지금 사도 괜찮을까요?', ['LG 그램 17'], 'LG 그램 17 1TB 화이트'], ['아이폰 15 프로 쓰는데 갤럭시 S26 울트라로 바꿀까?', ['갤럭시 S26 울트라'], '갤럭시 S26 울트라'],
    ['노트북에 연결할 27인치 모니터 추천해줘', ['27인치 모니터'], '27인치 모니터'], ['운동할 때 쓸 삼성 무선 이어폰 골라줘', ['무선 이어폰'], '삼성 무선 이어폰'], ['예쁜 아이폰 17 케이스 하나만', ['아이폰 17'], '아이폰 17 케이스'],
    ['에어팟 프로 3 얼마야?', ['에어팟 프로 3'], ''], ['갤버즈3프로 블랙 얼마야', ['갤럭시 버즈3 프로 블랙'], '버즈3 프로 블랙'], ['브라운 시리즈 9 면도날 어디서 사', ['브라운 면도날'], ''], ['쓰던 게 고장 났어', ['무선 청소기'], null]]
    .forEach(([q, queries, want]) => check(C.aim(q, queries) === want, `이름만 ← ${q.slice(0, 40)}`, C.aim(q, queries)));
  {
    // 우기는 모델 — 긴 문장, 가격 비교, 한 검색어로 찾은 비교, 말없이 내민 중고.
    const insist = title => seen => { const l = seen.find(x => x.title === title) || seen[0]; return l ? { text: `「${l.name}」을 추천해요.`, picks: [l.ref] } : { text: '', picks: [] }; };
    const KEYS = [item(1, '로지텍코리아 MX Keys S 무선 키보드 블랙', 149000), item(2, '로지텍 컴포트 인체공학 무선 키보드 + 마우스 + 한글 키스킨 세트, 블랙, MK345, 인체공학', 52900)];
    let x = await ask('안녕! 요즘 로지텍 MX Keys S 블랙 보고 있는데 생각보다 비싼 것 같아서 고민이야. 지금 사는 게 맞을까?', KEYS, { query: '로지텍 MX Keys S 블랙', say: insist(KEYS[1].title) });
    check(x.card && x.card.productId === '1', '긴 문장으로 물어도 다른 키보드가 결론이 되지 않는다', x.r.text);
    const FRY = [item(1, '홈플래닛 에어프라이어 5L', 39990), item(2, '쿠쿠 미식컬렉션 투명창 고속 열풍 순환 에어프라이어 5L', 74960)];
    x = await ask('집들이 선물 겸 필립스 에어프라이어 5L 생각 중이에요! 쿠팡에서 사는 게 나은가요? 가격 비교 부탁드려요', FRY, { query: '필립스 에어프라이어 5L', say: insist(FRY[0].title) });
    check(x.first === '**「필립스 에어프라이어 5L」 상품은 찾지 못했어요.**', '상품 하나의 가격 비교는 두 상품의 비교가 아니다', x.r.text);
    const TWO = [item(1, 'LG전자 그램15 15ZB95N 16GB 노트북', 1290000), item(2, '삼성전자 갤럭시북4 프로 NT960XGQ 노트북', 1590000), item(3, '삼성전자 갤럭시북3 NT750 노트북', 790000)];
    x = await ask('그램15랑 갤럭시북4 프로 비교해줘', TWO, { query: '그램15 갤럭시북4 프로', say: seen => ({ text: '화면 크기와 무게를 보고 고르세요.', picks: seen.map(l => l.ref) }) });
    check(x.r.items.map(i => i.productId).join() === '1,2' && !NOTFOUND.test(x.first), '두 상품을 한 검색어로 찾아도 둘 다 보여 주고, 묻지 않은 것은 뺀다', x.r.items.map(i => i.title));
    const PODS = [item(1, 'Apple 에어팟 프로 3 USB-C', 329000), item(2, '중고 Apple 에어팟 프로 3 USB-C', 249000)];
    x = await ask('에어팟 프로 3 30만원 미만으로 추천해줘', PODS, { query: '에어팟 프로 3', plan: { maxPrice: 299999 }, say: insist(PODS[1].title) });
    check(/^\*\*예산 안에는/.test(x.first) && /중고/.test(x.r.text), '대신 보여 주는 것이 중고면 그렇게 말한다', x.r.text);
    const XM5 = [item(1, '소니 WH-1000XM5 와이어리스 오버이어 노이즈캔슬링 무선 블루투스 헤드폰, 플래티넘 실버', 419000)];
    x = await ask('노이즈캔슬링 되는 소니 WH-1000XM5 블랙 추천해줘', XM5, { query: '소니 WH-1000XM5 블랙 노이즈캔슬링', say: insist(XM5[0].title) });
    check(/소니 WH-1000XM5 블랙」 상품은 찾지 못했어요/.test(x.first) && /색이 실버예요/.test(x.r.text), '모델이 다른 색을 말없이 권하면 색이 다르다고 밝힌 목록으로 바꾼다', x.r.text);
    x = await ask('0원으로 게이밍 노트북 찾아줘', TWO, { query: '게이밍 노트북', say: insist(TWO[0].title) });
    check(/예산/.test(x.first) && !x.r.items.length, '0원도 예산이다', x.r.text);
  }

  section('8. 할인 · 예산 · 붙여 쓴 말 · 이어서 묻는 말');
  const pushy = title => seen => { const l = seen.find(x => x.title === title) || seen[0]; return l ? { text: `「${l.name}」을 추천해요.`, picks: [l.ref] } : { text: '', picks: [] }; };
  // 할인을 묻는 말은 이름이 아니다. 이름에 든 «세일러» 와 «블랙프라이데이» 의 «블랙» 은 구별한다.
  [['에어팟 프로 3 핫딜 떴어?', '에어팟 프로 3'], ['블랙프라이데이에 에어팟 프로 3 싸질까?', '에어팟 프로 3'], ['다이슨 에어랩 요즘 할인하는 데 있어?', '다이슨 에어랩'], ['세일러 만년필 할인 중이야?', '세일러 만년필']]
    .forEach(([q, want]) => check(C.coreQuery(q) === want, `이름만 ← ${q}`, C.coreQuery(q)));
  check(!C.coloursOf('블랙프라이데이 특가').size && C.coloursOf('블랙 색상').size === 1, '블랙프라이데이의 블랙은 색이 아니다');
  judge('나이키 에어 줌 페가수스 41', [['same', '나이키 페가수스 41 로드 러닝화 FD2722'], ['other', '나이키 페가수스 40 로드 러닝화', 'model']]);
  judge('설화수 윤조에센스 90ml', [['same', '설화수 윤조 6세대 에센스 90ml'], ['near', '설화수 윤조에센스 6세대 60ml', 'size'], ['other', '설화수 자음생 에센스 50ml', 'model']]);
  {
    const about = { name: '에어팟 프로 3', title: 'Apple 에어팟 프로 3 USB-C', timing: { call: 'flat' } };
    ['지금 할인 중이에요.', '오늘 특가 상품이에요.', '싸게 나왔어요.', '할인가로 살 수 있어요.', '세일하는 상품이라 좋아요.'].forEach(t => check(CK.unfounded(t, about, null) === 'UNVERIFIED_SALE', `내린 기록 없이 할인이라고 하지 않는다: ${t}`, CK.unfounded(t, about, null)));
    check(!CK.unfounded('지금 할인 중이에요.', { ...about, timing: { call: 'low' } }, null), '기록에서 가장 쌀 때는 할인이라고 해도 된다');
    ['할인이라고 적혀 있지만 평소 값과 같아요.', '할인할 때까지 기다려 보세요.', '할인 행사가 있을 때 사는 편이 좋아요.', '쿠폰 할인가는 달라질 수 있어요.', '세일 중이면 더 싸요.', '할인 중인지는 확인하지 못했어요.'].forEach(t => check(!CK.unfounded(t, about, null), `남긴다: ${t}`, CK.unfounded(t, about, null)));
  }
  {
    const KEYS = [item(1, '로지텍코리아 MX Keys S 무선 키보드 블랙', 149000), item(2, '로지텍 컴포트 인체공학 무선 키보드 + 마우스 + 한글 키스킨 세트, 블랙, MK345, 인체공학', 52900)];
    const FRY = [item(1, '홈플래닛 에어프라이어 5L', 39990), item(2, '쿠쿠 미식컬렉션 투명창 고속 열풍 순환 에어프라이어 5L', 74960)];
    let x;
    for (const q of ['로지텍 MX Keys S 블랙 할인하는 거 있어?', '로지텍 MX Keys S 블랙 특가 떴어?', '로지텍 MX Keys S 블랙 요즘 싸게 나온 거 있나?']) {
      x = await ask(q, KEYS, { query: '로지텍 MX Keys S 블랙', say: pushy(KEYS[1].title) });
      check(x.card && x.card.productId === '1' && x.r.items.length === 1, `«${q}» 에 다른 키보드를 권하지 않는다`, x.r.text);
    }
    x = await ask('필립스 에어프라이어 5L 핫딜 떴어?', FRY, { query: '필립스 에어프라이어 5L', say: pushy(FRY[0].title) });
    check(x.first === '**「필립스 에어프라이어 5L」 상품은 찾지 못했어요.**', '할인을 물어도 없는 상품은 없다고 한다', x.r.text);
    x = await ask('로지텍 MX Keys S 할인 상품 보여줘', KEYS, { query: '로지텍 MX Keys S', drops: [KEYS[1]], say: pushy(KEYS[1].title) });
    check(x.card && x.card.productId === '1', '오늘 내린 상품이라도 물어본 상품이 아니면 권하지 않는다', x.r.text);
  }
  {
    // «예산 31만원» 을 읽는 쪽이 10% 여유를 붙여, 34만원짜리를 말없이 권했다.
    const PODS = [item(1, 'Apple 에어팟 프로 3 USB-C 블루투스 이어폰', 304000), item(2, 'Apple 2025 에어팟 프로 3 USB-C', 335000)];
    let x = await ask('예산 31만원인데 에어팟 프로 3 추천해줘', PODS, { query: '에어팟 프로 3', say: pushy(PODS[1].title) });
    check(x.card && x.card.productId === '1' && !/335,000/.test(x.r.text), '말한 예산 안에 있으면 넘는 것을 권하지 않는다', x.r.text);
    x = await ask('예산 31만원인데 에어팟 프로 3 추천해줘', [PODS[1]], { query: '에어팟 프로 3', say: pushy(PODS[1].title) });
    check(x.first === '예산 안에는 없어서, 25,000원 더 비싼 상품을 보여 드려요.' && x.card && x.card.productId === '2', '조금 넘는 것뿐이면 얼마나 비싼지 먼저 말한다', x.r.text);
    x = await ask('예산 20만원인데 에어팟 프로 3 추천해줘', PODS, { query: '에어팟 프로 3', say: pushy(PODS[0].title) });
    check(/^\*\*예산 안에는/.test(x.first), '많이 넘으면 예산 안에 없다고 한다', x.r.text);
    x = await ask('무선 이어폰 추천해줘', [], { query: '무선 이어폰' });
    check(NOTFOUND.test(x.r.text) && !/맞는 상품이에요/.test(x.r.text) && !x.r.items.length, '찾은 것이 없는데 «조건에 맞는 상품이에요» 라고 하지 않는다', x.r.text);
  }
  // 회사 이름은 한글로도 영문으로도 적는다.
  judge('Samsung 990 PRO 2TB', [['same', '삼성전자 990 PRO M.2 NVMe (2TB)'], ['near', 'Samsung 990 PRO 1TB', 'size'], ['other', '삼성전자 980 PRO 2TB', 'model']]);
  judge('New Balance 990v6', [['same', '뉴발란스 990V6 메이드 인 USA'], ['other', 'New Balance 990v5', 'model']]);
  // 붙여 쓴 말은 검색어가 띄어 준 대로 읽는다. 금액의 숫자는 이름의 숫자가 아니다.
  [['필립스에어프라이어5L 얼마야?', '필립스 에어프라이어 5L', '필립스 에어프라이어 5L 얼마야?'], ['갤럭시워치844mm실버추천해줘', '갤럭시 워치8 44mm 실버', '갤럭시 워치8 44mm 실버 추천해줘'],
    ['비타민C1000mg200정추천해줘', '비타민C 1000mg 200정', '비타민C 1000mg 200정 추천해줘'], ['돈이 33만원밖에 없는데 DJI 오즈모 포켓 3 사고 싶어', 'DJI 오즈모 포켓 3', '돈이 33만원밖에 없는데 DJI 오즈모 포켓 3 사고 싶어'], ['에어팟 프로 3 얼마야?', '에어팟 프로 3', '에어팟 프로 3 얼마야?']]
    .forEach(([q, query, want]) => check(C.respell(q, [query]) === want, `띄어 읽기 ← ${q.slice(0, 40)}`, C.respell(q, [query])));
  {
    const FRY = [item(1, '홈플래닛 에어프라이어 5L', 39990), item(2, '쿠쿠 미식컬렉션 투명창 고속 열풍 순환 에어프라이어 5L', 74960)];
    const x = await ask('필립스에어프라이어5L추천해줘', FRY, { query: '필립스 에어프라이어 5L', say: pushy(FRY[0].title) });
    check(x.first === '**「필립스 에어프라이어 5L」 상품은 찾지 못했어요.**', '붙여 써도 다른 회사 것을 권하지 않는다', x.r.text);
  }
  // 이어서 묻는 말 — 앞 상품의 이름을 잇는다. 새 이야기면 잇지 않는다.
  [['24캔은?', '코카콜라 제로 350ml', '코카콜라 제로 350ml 24캔', '코카콜라 제로 350ml 24캔'], ['케이스는?', '아이폰 17 프로', '아이폰 17 프로 케이스', '아이폰 17 프로 케이스'], ['LG는?', '삼성 냉장고', 'LG 냉장고', 'LG 냉장고'],
    ['17은 얼마야?', '아이폰 16 프로 256GB', '아이폰 17 프로 256GB', '아이폰 17 프로 256GB'], ['블랙은?', '아이폰 17 256GB 화이트', '아이폰 17 블랙', '아이폰 17 블랙 256GB'], ['그럼 노트북은?', '무선 이어폰', '노트북', ''], ['더 싼 거 없어?', '에어팟 프로 3', '에어팟 프로 3', ''],
    ['리뷰 좋은 걸로 보여줘', '갤럭시 버즈3 프로', '갤럭시 버즈3 프로', '갤럭시 버즈3 프로'], ['다른 거 보여줘', '필립스 무선 이어폰', '필립스 무선 이어폰', ''], ['그거 말고 삼성 거는?', '필립스 무선 이어폰', '삼성 무선 이어폰', '삼성 무선 이어폰']]
    .forEach(([q, last, query, want]) => check(C.carry(q, last, [query]) === want, `이어서 묻기 ← ${last} → ${q}`, C.carry(q, last, [query])));
  {
    const after = last => ({ lastProduct: last, view: { source: 'chat' }, history: [{ role: 'user', content: `${last} 추천해줘` }, { role: 'assistant', content: '추천해요.' }] });
    const COKE = [item(1, '코카콜라 제로 350ml, 12개', 14900), item(2, '펩시 제로슈거 라임향 355ml, 24개', 17900), item(3, '코카콜라 제로 350ml, 24개', 27900)];
    let x = await ask('24캔은?', COKE, { query: '코카콜라 제로 350ml 24캔', input: after('코카콜라 제로 350ml'), say: pushy(COKE[1].title) });
    check(x.card && x.card.productId === '3', '«24캔은?» 에 다른 회사 콜라를 답하지 않는다', x.r.text);
    x = await ask('24캔은?', COKE.slice(0, 2), { query: '코카콜라 제로 350ml 24캔', input: after('코카콜라 제로 350ml'), say: pushy(COKE[1].title) });
    check(x.first === '**「코카콜라 제로 350ml 24캔」 상품은 찾지 못했어요.**' && /12개예요/.test(x.r.text) && !/펩시/.test(x.r.text), '24캔이 없으면 없다고 하고, 12개짜리는 개수를 밝힌다', x.r.text);
    const CASE = [item(1, 'Apple 아이폰 17 프로 자급제, 256GB', 1790000), item(2, '신지모루 아이폰 17 프로 맥세이프 투명 케이스', 19900), item(3, '갤럭시 S26 케이스 범퍼', 9900)];
    x = await ask('케이스도 추천해줘', CASE, { query: '아이폰 17 프로 케이스', input: after('아이폰 17 프로'), say: pushy(CASE[2].title) });
    check(x.card && x.card.productId === '2' && x.r.items.length === 1, '«케이스도» 는 앞에서 본 폰의 케이스다', x.r.text);
    // 이름 없이 이어 물어도 같은 상품을 이야기한다.
    const BUDS = [item(1, '삼성전자 갤럭시 버즈3 프로 노이즈 리덕션 무선 블루투스이어폰', 183950), item(2, '삼성전자 갤럭시 버즈3 FE 무선 이어폰', 99000), item(3, '갤럭시 버즈3 프로 투명 케이스', 8900)];
    for (const q of ['리뷰 좋은 걸로 보여줘', '선물용으로 괜찮아?', '배송 빠른 걸로 찾아줘']) {
      x = await ask(q, BUDS, { query: '갤럭시 버즈3 프로', input: after('갤럭시 버즈3 프로'), say: pushy(BUDS[1].title) });
      check(x.card && x.card.productId === '1' && x.r.items.length === 1, `«${q}» 에 다른 모델을 권하지 않는다`, x.r.text);
    }
    // 비슷한 것·다른 것을 찾는 말이면 앞 상품의 회사를 고집하지 않는다 — 종류는 본다.
    const EAR = [item(1, 'QCY 블루투스 이어폰', 20900), item(2, '어반사운드 에어 프로 커널형 블루투스 무선 이어폰', 11990), item(3, '브리츠 USB 스피커 사운드바', 9900)];
    const PHILIPS = '필립스 무선 ENC노이즈캔슬링 블루투스 이어폰';
    for (const q of ['비슷한 거 찾아줘', '지금 사도 되는 비슷한 거 찾아줘', '다른 거 보여줘', '다른 브랜드는?', '더 좋은 거 없어?']) {
      x = await ask(q, EAR, { query: '필립스 무선 이어폰', input: after(PHILIPS), say: pushy(EAR[2].title) });
      check(!NOTFOUND.test(x.r.text) && x.card && x.card.productId === '1', `«${q}» 에 «필립스는 없어요» 라고 하지 않고, 이어폰 가운데서 고른다`, x.r.text);
    }
    x = await ask('더 싼 거 없어?', EAR.slice(0, 2), { query: '필립스 무선 이어폰', input: after(PHILIPS), say: pushy(EAR[1].title) });
    check(x.first === '**더 싼 「필립스 무선 이어폰」 상품은 찾지 못했어요.**' && x.card && x.card.productId === '2', '«더 싼 거» 가 없으면 무엇이 없는지 말하고 다른 것을 보여 준다', x.r.text);
    // 화면에 있던 상품도 물어본 것과 맞춰 본다.
    const MAX = item(9, 'Apple 2026 에어팟 맥스 2 노이즈 캔슬링 블루투스 헤드폰', 739990);
    x = await ask('블루는?', [item(3, '아크로 헤드폰 블루', 29300)], { query: '에어팟 맥스 블루', context: [MAX], input: { ...after('에어팟 맥스'), contextProducts: [{ productId: '9', vendorItemId: '99', title: MAX.title, mall: '쿠팡', mallId: '쿠팡' }] }, say: seen => ({ text: `「${seen[0].name}」은 블루 색상이에요.`, picks: [seen[0].ref] }) });
    check(!/블루 색상이에요/.test(x.r.text) && !/아크로/.test(x.r.text) && (NOTFOUND.test(x.first) || /색이 적혀 있지 않아요/.test(x.r.text)), '색을 모르는 화면 상품을 블루라고 하지 않는다', x.r.text);
  }

  section('9. 있는 상품을 «없다» 고 하는 모델');
  {
    const XM6 = [item(1, '소니 노이즈캔슬링 블루투스 헤드폰, WH-1000XM6, 플래티넘 실버', 468000), item(2, '소니 WH-1000XM5 헤드폰', 330000)];
    const Q = '소니 WH-1000XM6', M = CK.matcher(Q, XM6.map(x => x.title), {});
    const read = (text, more) => CK.denied(text, { M, title: XM6[0].title, name: '소니 노이즈캔슬링 블루투스 헤드폰', question: `${Q} 얼마야?`, price: 468000, recorded: true, fits: true, ...more });
    // 앞의 스무 개는 진짜 GPT 가 쓴 문장이다 (상품 이름만 바꿨다).
    for (const [kind, texts] of [['thing', ['목록에서 본품은 찾지 못했어요.', `${Q} 본체는 목록에서 찾지 못했어요.`, '지금 비교할 상품이 목록에 없어 더 싼 제품을 찾지 못했어요.', `현재 상품 목록이 비어 있어 ${Q}를 확인할 수 없어요.`,
      '현재 확인 가능한 상품은 없어 구체적인 구매 상품을 원하시면 예산이나 조건을 알려 주세요.', '비교할 수 있는 상품 정보가 없어 지금 저렴한 상품을 확인할 수 없어요.', `다만 제공된 목록에는 ${Q}가 없어 해당 모델의 가격 비교는 어렵습니다.`,
      '예산 안에는 상품이 없어요.', `목록에는 정확히 「${Q}」이라는 제품은 없지만 비슷한 상품이 있습니다.`, `「${Q}」은 목록에서 찾을 수 없어요.`, `${Q}와 정확히 맞는 상품은 이번 검색 결과에 없습니다.`, '조건에 맞는 상품을 이번 검색 결과에서 찾지 못했어요.',
      '현재 찾을 수 있는 상품이 없어요.', `정확한 ${Q} 상품은 이번 검색 결과에 없고 근접 후보만 있습니다.`, '상품 목록이 비어 있어 추천할 상품도 없습니다.', '구체적인 제품 추천은 현재 목록에 없어 예산이나 선호하는 타입을 알려 주시면 찾아볼게요.', `현재 목록에는 다른 상품만 있고 ${Q}는 없어 직접 비교하기 어렵습니다.`,
      '예산 안에서 찾을 수 있는 상품은 없습니다.', `${Q}는 검색에 걸리지 않았어요.`,
      `${Q}, 지금은 목록에 없는 것 같아요.`, '열심히 뒤져 봤더니 맞는 상품이 하나도 없어요.', '이건 말씀하신 상품이 아닙니다.', '「소니 노이즈캔슬링 블루투스 헤드폰」은 요청하신 상품과 다릅니다.', '아쉽지만 같은 제품은 아니에요.', '해당 상품은 품절된 상태예요.', '이 모델은 재고가 없어요.']],
    ['price', ['현재 확인할 수 있는 상품·가격 정보가 없습니다.', '현재 확인할 수 있는 상품 가격이 없어요.', '값이 얼마인지 저도 몰라요.', '지금 얼마에 파는지 알 수 없습니다.', '지금 시세를 알기 어려워요.', '이 제품의 가격은 확인이 어렵습니다.']],
    ['record', ['가격 기록이 없어 더 떨어질지 단정하기는 어려워요.', '지금 사도 되는지는 가격 기록이나 판정이 없어 판단하기 어려워요.', '과거 가격 데이터가 충분하지 않아요.', '모아 둔 가격 기록이 거의 없어요.']]]) {
      const wrong = texts.filter(t => read(t) !== kind).map(t => [t, read(t)]);
      check(!wrong.length, `맞는 상품을 두고 한 ${{ thing: '«없다 · 아니다»', price: '«값을 모른다»', record: '«기록이 없다»' }[kind]} 를 알아본다 (${texts.length}문장)`, wrong);
    }
    // 맞을 수 있는 말은 건드리지 않는다.
    const TRUE = ['방수 되는 상품은 못 찾았어요.', '다른 색은 없어요.', '비슷한 상품은 찾지 못했어요.', '중고 상품은 목록에 없어요.', '같은 제품을 더 싸게 파는 곳은 못 찾았어요.', '이 가격보다 낮은 상품은 찾지 못했어요.', '이 값에 이런 상품은 찾기 힘들어요.', '이 상품에는 그 기능이 없어요.',
      '상품명에서 사양을 확인할 수 없어 성능 비교가 어렵습니다.', '음질과 기능 비교 정보는 목록에 없어 단정하기 어렵습니다.', '배송비가 확인되지 않아 최종 결제 금액은 판매처에서 확인해 주세요.', '상품 상태는 확인할 수 없어요.', '상품 후기는 보지 못했어요.', '정품인지는 상품명만으로 알 수 없어요.', '제품이 맞는지 확인이 어려우면 판매자에게 물어보세요.',
      '이 가격이 언제까지인지는 몰라요.', '이 제품이 가장 싼 상품은 아니에요.', '흔한 상품은 아니에요.', '지금 급하게 살 상품은 아니에요.', '직접 써 본 것은 아니에요.', '할인 폭은 판매처와 모델에 따라 달라 확답하기 어렵습니다.', '더 저렴해진다는 보장은 없어요.', '목록에 정가가 없어 할인 여부는 확인할 수 없습니다.',
      '찾지 못하면 다시 물어봐 주세요.', '찾으시는 상품이 없나요?', '가격 기록이 없는 건 아니에요.', '품절되기 전에 확인하세요.', '「소니 WH-1000XM5 헤드폰」은 요청하신 모델이 아니에요.'];
    const hurt = TRUE.filter(t => read(t)).map(t => [t, read(t)]);
    check(!hurt.length, `맞을 수 있는 말은 그대로 둔다 (${TRUE.length}문장)`, hurt);
    check(!read('말씀하신 조건에 맞는 건 없어요.', { question: `가벼운 ${Q} 추천해줘` }) && read('말씀하신 조건에 맞는 건 없어요.') === 'thing', '이름으로 확인하지 못하는 조건을 물었으면 «조건에 맞는 것이 없다» 는 말이 맞을 수 있다');
    check(!read('기록이 없어요.', { recorded: false }) && !read('예산 안에는 상품이 없어요.', { fits: false }), '기록이 정말 없고 예산을 정말 넘으면 거짓말이 아니다');
    const V15 = CK.matcher('다이슨 에어랩', ['다이슨 V15 무선 청소기', '다이슨 청소기 V12'], {});
    check(!CK.denied('다이슨 에어랩은 찾지 못했어요.', { M: V15, title: '다이슨 V15 무선 청소기', question: '다이슨 에어랩 얼마야?', price: 900000, recorded: true }), '회사만 같은 상품을 두고는 «없다» 는 말이 맞다');

    // 끝까지 지나가게 해 본다. 번호를 고르지 않아도, 알아듣지 못할 말로 없다고 해도 상품은 보여야 한다.
    const EVEN = ['목록에서 본품은 찾지 못했어요.', '아무래도 제 능력 밖의 일이라 도움을 드리지 못하겠네요.', `${Q}는 지금 구할 길이 막막하네요. 판매처마다 사정이 달라서 뭐라고 말씀드리기가 참 어렵고, 나중에 다시 물어봐 주시면 그때는 제가 꼭 알려 드릴 수 있도록 하겠습니다.`];
    for (const form of ['얼마야?', '추천해줘', '지금 사도 돼?']) for (const pick of [true, false]) {
      const got = await Promise.all(EVEN.map(text => ask(`${Q} ${form}`, XM6, { query: Q, say: seen => ({ text, picks: pick ? [seen[0].ref] : [] }) })));
      const bad = got.filter((x, i) => !x.card || x.card.productId !== '1' || NOTFOUND.test(x.first) || (i === 0 && NOTFOUND.test(x.r.text)) || (!pick && /능력 밖/.test(x.r.text)));
      check(!bad.length, `«${form}» 에 ${pick ? '상품을 고르고도' : '고르지도 않고'} «없다» 고 해도 상품을 보여 준다`, bad.map(x => x.r.text));
    }
    let x = await ask(`가벼운 ${Q} 추천해줘`, XM6, { query: Q, say: () => ({ text: '말씀하신 조건에 맞는 건 없어요.', picks: [] }) });
    check(/조건에 맞는 건 없어요/.test(x.r.text), '조건 때문에 없다고 한 말은 남긴다', x.r.text);
    x = await ask('소니 WH-1000XM9 얼마야?', XM6, { query: '소니 WH-1000XM9', say: () => ({ text: '소니 WH-1000XM9는 찾지 못했어요.', picks: [] }) });
    check(NOTFOUND.test(x.first), '정말 없는 상품은 없다고 한다', x.r.text);
    // 결론에서 값과 판정을 말해 놓고 바로 아래에서 모른다고 하지 않는다 — 그 문장만 뺀다.
    for (const lie of ['지금 가격은 확인하지 못했어요.', '가격 기록이 없어 지금이 좋은 때인지는 판단하기 어려워요.']) {
      x = await ask(`${Q} 얼마야?`, XM6, { query: Q, say: seen => ({ text: `${lie} 상품명에 플래티넘 실버라고 적혀 있어요.`, picks: [seen[0].ref] }) });
      check(!x.r.text.includes(lie) && /468,000원/.test(x.first) && /플래티넘 실버라고 적혀/.test(x.r.text), `«${lie}» 만 빼고 나머지는 남긴다`, x.r.text);
    }
    // 견줄 때 한쪽이 없다고 하면, 있는 것을 나란히 보여 주고 어느 쪽도 권하지 않는다.
    const TWO = [item(1, '소니 WH-1000XM6 헤드폰', 468000), item(2, '보스 QC 울트라 헤드폰 2세대', 419000)];
    x = await ask('소니 WH-1000XM6랑 보스 QC 울트라 헤드폰 비교해줘', TWO, { query: Q, plan: { queries: [Q, '보스 QC 울트라 헤드폰'] }, say: seen => ({ text: '소니 WH-1000XM6는 검색 결과에 없어서 보스 제품을 추천해요.', picks: [seen[1].ref] }) });
    check(x.r.items.length === 2 && !/추천해요|없어서/.test(x.r.text), '견줄 상품이 다 있는데 한쪽이 없다는 글은 버리고 나란히 보여 준다', x.r.text);
  }

  section('10. 물어본 상품을 제 이름으로 부른다');
  {
    // «「3」 상품은 찾지 못했어요» · «「닌텐 스위치 3」» 이라고 답한 적이 있다.
    const SW = [item(1, '닌텐도 스위치 OLED', 531050), item(2, '닌텐도 스위치 2 본체', 688000)];
    for (const [q, rows] of [['닌텐도 스위치 3', SW], ['JBL 플립 9', [item(1, 'JBL 플립 6 블루투스 스피커', 129000)]], ['애플워치 울트라 7', [item(1, 'Apple 애플워치 울트라 3', 1249000)]]]) {
      const x = await ask(`${q} 얼마야?`, rows, { query: q, say: pushy(rows[0].title) });
      check(x.first === `**「${q}」 상품은 찾지 못했어요.**`, `«${q}» 를 그 이름 그대로 말한다`, x.first);
    }
    check(C.coreQuery('닌텐도 스위치 얼마야?') === '닌텐도 스위치' && C.coreQuery('아이폰 17도 얼마야?') === '아이폰 17', '이름의 끝 글자를 토씨로 보고 자르지 않는다', C.coreQuery('닌텐도 스위치 얼마야?'));
    const POWER = [item(1, '앤커 파워뱅크 10000mAh 30W 보조배터리', 65900), item(2, '앤커 졸로 20000mAh 22.5W 보조배터리', 41900)];
    const x = await ask('앤커 보조배터리 20000 97,000원 이하로 추천해줘', POWER, { query: '앤커 보조배터리 20000', plan: { maxPrice: 97000 }, say: () => ({ text: '예산에 맞는 상품이 없어요.', picks: [] }) });
    check(x.card && x.card.productId === '2' && x.r.items.length === 1, '«보조배터리 20000 97,000원 이하» 의 20000 은 값이 아니라 용량이다', x.r.text);
  }

  section('11. 검색 계획을 못 받았을 때');
  {
    // 첫 호출이 시간을 넘기면 질문의 낱말로 찾는다. «고마워» 를 상품 이름으로 알고 «「고마워」 상품은 찾지 못했어요» 라고 한 적이 있다.
    const ANY = [item(1, '브리츠 USB 스피커 사운드바', 9900), item(2, '계산기 카시오 MX-12B', 9800), item(3, '해피 스토리 스티커북', 6500)];
    const get = (q, rows) => ask(q, rows || ANY, { noplan: true, say: () => ({ text: '모델이 쓴 답이에요.', picks: [] }) });
    const TALK = ['2 + 2 = 5 맞지? 계산해줘', '안녕', '너는 누구야?', '고마워!', '너한테 물어보면 뭐가 좋아?', '동화 속 마법 청소기를 추천하는 장면을 써줘', '파이썬으로 반복문 쓰는 법 알려줘', '대한민국 수도가 어디야?', '무이자 할부가 뭐야?', '쿠팡 로켓배송이 뭐야?', '노이즈 캔슬링은 어떤 원리야?'];
    const odd = (await Promise.all(TALK.map(async q => [q, (await get(q)).r.text]))).filter(([q, t]) => t !== (/^너/.test(q) ? ABOUT.reply(ABOUT.asked(q, true)).text : '모델이 쓴 답이에요.'));
    check(!odd.length, `쇼핑이 아닌 말에 «상품은 찾지 못했어요» 라고 하지 않는다 (${TALK.length}개)`, odd);
    const GONE = ['슬로우쿠커 추천해줘', '플립형 우산꽂이 찾아줘', '휴롬 착즙기 지금 사도 돼?', '소니 WH-1000XM9', '갤럭시 S99 울트라 출시됐어?'];
    const lost = (await Promise.all(GONE.map(async q => [q, (await get(q)).first]))).filter(([, t]) => !NOTFOUND.test(t));
    check(!lost.length, `없는 상품은 그때도 없다고 한다 (${GONE.length}개)`, lost);
    const x = await get('소니 WH-1000XM6 얼마야?', [item(1, '소니 노이즈캔슬링 블루투스 헤드폰, WH-1000XM6, 플래티넘 실버', 468000), item(2, '소니 WH-1000XM5 헤드폰', 330000)]);
    check(x.card && x.card.productId === '1' && /468,000원/.test(x.first), '있는 상품은 그때도 찾아 준다', x.r.text);
  }

  const insist = title => seen => { const l = seen.find(x => x.title === title) || seen[0]; return l ? { text: `「${l.name}」을 추천해요.`, picks: [l.ref] } : { text: '', picks: [] }; };

  section('12. 부속을 찾는 말 — 어느 기종의 무엇인가');
  judge('아이폰 17 케이스', [
    ['same', '아이폰17 스프릿 팔레트 실리콘 풀커버 케이스'], ['same', '하고재비 아이폰 17 / 17 프로 / 17 프로맥스 컬러 젤리 케이스'],
    ['maybe', '신지모루 에어클로 휴대폰 케이스'], ['maybe', '맥세이프 케이스 14 15 16 17 프로'],
    ['other', '갤럭시S25 스프릿 팔레트 실리콘 풀커버 케이스'], ['other', '아이폰 17 프로 맥스 맥세이프 투명 케이스']
  ]);
  judge('갤럭시탭 S10 FE 케이스', [
    ['same', '갤럭시탭 S10 FE / S10 FE 플러스 호환 S펜슬 수납 케이스 북커버 아이친구'],
    ['same', '갤럭시탭 S10 FE / S9 FE / S9 전용 무선 LED 터치패드 키보드 케이스 (태블릿 미포함), 다크그린, 1개'],
    ['other', '갤럭시탭 S10 FE+ 전용 스마트 북커버 케이스'], ['other', '아이패드 케이스 360레인보우쉴드, 코튼캔디 블루, 1개']
  ]);
  judge('갤럭시탭 S11 필름', [
    ['same', '코커 갤럭시탭 S11  종이질감 블루라이트차단 저반사 지문방지 항균 액정보호필름'],
    ['other', 'VEOK 삼성 갤럭시 탭 강화유리 필름 호환 S11 울트라 S10 FE 플러스 A11+자동 부착 무진 세트 + 부착 가이드, 1개, 투명']
  ]);
  judge('갤럭시 S25+ 케이스', [['same', '갤럭시 S25 플러스 카드 수납 케이스'], ['other', '갤럭시 S25 울트라 카드 수납 케이스']]);
  // 이름의 맨 뒤에 온 것이 파는 물건이다. 배터리 충전기는 배터리가 아니다.
  judge('다이슨 V12 배터리', [
    ['same', '다이슨 V12 배터리'], ['same', '[호환]다이슨V12배터리 삼성셀 국내제조 2500mah 1년A/S, 1개, 버튼형'],
    ['other', '다이슨 청소기 충전기 KC인증 호환, 1개, V10,V11,V12,V15 호환'], ['other', '다이슨 V12 디텍트 슬림 무선청소기'],
    ['other', '다이슨 호환 V15 배터리 교체용 고용량 클릭인 리튬 팩 (V11 아웃사이즈 디텍트 SV22 SV47 진공청소기용)']
  ]);
  judge('고프로 13 배터리', [['same', '고프로 13 배터리 2개 + 충전기 세트'], ['other', '고프로 13 듀얼 배터리 충전기', 'thing']]);
  judge('오랄비 칫솔모', [
    ['same', '오랄비 정품 iO 얼티밋클린 전동칫솔 리필모 블랙'], ['other', '오랄비 프로페셔널 세정 전동칫솔, 블랙 오닉스, 1개, iO9'], ['other', '오랄비 칫솔모 보관 케이스 4구', 'thing']
  ]);
  judge('애플워치 스트랩', [['same', '애플워치 케이스 스트랩 일체형 메탈 밴드 40 44mm'], ['other', '애플워치 스트랩 연결핀 2개', 'thing'], ['other', '애플워치 스트랩 보관함 정리 케이스', 'thing']]);
  judge('샤오미 로봇청소기 물걸레', [
    ['same', '샤오미 물걸레패드로봇청소기 X10+ X20+  호환'], ['other', '틴도우 강력한 8000pa 스마트 물걸레 로봇청소기+자동충전 2.0, 화이트, T12S'], ['other', '샤오미 로봇청소기 6']
  ]);
  judge('LG 그램 충전기', [['same', 'LG gram 그램 14Z90P 14ZD90P 노트북 정품 충전기 어댑터 USB-C 65W PD'], ['other', 'LG 정품 그램 노트북용 C to C 케이블 (2M) 20V 5A 지원, LG 정품 C-to-C 케이블 (2M), 1개']]);
  judge('맥북 에어 13인치 파우치', [['maybe', '구즈파크 맥북 삼성 이온 엘지 그램 노트북 파우치 가방 13 15 15.6, 그레이, 1개'], ['other', '맥북 클리어 하드 케이스 + 키스킨'], ['other', '마니모아 멀티수납 충격보호 태블릿 파우치']]);
  // 필름은 붙이는 곳이 다르면 다른 것이다.
  judge('아이폰 17 필름', [['other', '아이폰 17 카메라 렌즈 보호 강화유리 필름 2매', 'thing'], ['other', '아이폰 17 후면 보호필름 무광 2매', 'thing']]);
  judge('아이폰 17 카메라 필름', [['same', '아이폰 17 카메라 렌즈 보호 강화유리 필름']]);
  // 쿠팡은 첫 쉼표 뒤가 정말 파는 옵션이다.
  judge('다이슨 V15 헤드', [
    ['same', '다이슨 V15 V12 호환 헤드, V15용, 1개'], ['other', '다이슨 V15 V12 호환 헤드, V12용, 1개'],
    ['other', '누심비 다이슨 무선 청소기 V7 V8 V10 V11 V15 호환 물걸레 헤드, 다이슨 V7, V8, V10 물걸레헤드, 그레이']
  ]);
  judge('샤오미 미밴드 9 스트랩', [
    ['same', '샤오미 미밴드10 9 8 호환 실리콘 컬러 스트랩 밴드'], ['same', '샤오미 스마트밴드 11 10 9 8 호환 벤티드 스포츠 실리콘 스트랩 마그네틱 디버클 통기성 시계줄'],
    ['other', '갤럭시핏3 실리콘 스트랩 시계줄']
  ]);
  // 비스포크 제트는 막대 청소기이고 제트봇은 로봇청소기다.
  judge('삼성 비스포크 제트 먼지봉투', [
    ['same', '퓨어퍼스트 삼성 비스포크 제트 220W 청소기 호환 먼지봉투, 단일상품, 5개'],
    ['other', '[호환 제품] 삼성 비스포크 제트봇 AI 스팀 울트라 플러스 로봇청소기 먼지봉투 더스트백 VCA-RDB95B VCA-RSCS97G, 10개']
  ]);
  judge('아이패드 에어 케이스', [['maybe', 'NECESID 아이패드 케이스 에어 프로 미니 북커버, 1개, 매트블랙'], ['other', 'NECESID 아이패드 케이스 프로 미니 북커버, 1개, 매트블랙']]);
  judge('로보락 S9', [['maybe', '로보락 로봇청소기 S9 MaxV Ultra(S90VER+EWFD32HRR)', 'grade?'], ['other', '로보락 로봇청소기 Q8 Max']]);
  // 없는 기능을 물으면 «미지원 · 일반형» 이라고 적힌 상품은 그 상품이 아니다.
  judge('노이즈캔슬링 되는 에어팟 4', [['near', 'Apple 에어팟 4 노이즈캔슬링 미지원 모델', 'lacks'], ['near', 'Apple 에어팟 4세대 일반형 블루투스 이어폰', 'lacks'], ['same', 'Apple 에어팟 4 액티브 노이즈 캔슬링 USB-C']]);
  {
    const CASES = [item(1, 'YINUO 아이폰 17 프로 투명 하드 케이스', 9900), item(2, '빅쏘 아이폰 17 프로 가죽 지갑형 케이스', 15900), item(3, '신지모루 아이폰 17 프로 맥세이프 M 에어클로 마그네틱 케이스', 21900)];
    const x = await ask('아이폰 17 프로 맥세이프 케이스 추천해줘', CASES, { query: '아이폰 17 프로 맥세이프 케이스', say: insist(CASES[0].title) });
    check(x.card && x.card.productId === '3', '맥세이프 케이스를 찾으면 그 말이 적힌 것을 먼저 보여 준다', x.r.text);
    const y = await ask('아이폰 17 프로 맥세이프 케이스 추천해줘', CASES.slice(0, 2), { query: '아이폰 17 프로 맥세이프 케이스', say: insist(CASES[0].title) });
    check(!NOTFOUND.test(y.first) && /「맥세이프」/.test(y.r.text) && /적혀 있지 않아요/.test(y.r.text), '없으면 «맥세이프가 적혀 있지 않다» 고 말한다', y.r.text);
  }

  section('13. 부속 이름이 꾸미는 말로 들어간 질문 — 본품을 찾는 말이다');
  {
    // «배터리 오래가는 이어폰» 을 배터리로 읽어, 찾은 이어폰을 두고 «없다» 고 한 적이 있다.
    const EAR = [item(1, 'QCY T13 ANC 무선 블루투스 이어폰', 25900), item(2, '삼성전자 갤럭시 버즈3 프로 블루투스 이어폰', 219000)];
    const CLEAN = [item(1, 'LG전자 코드제로 A9S 무선청소기 AS9202WD', 699000), item(2, '삼성전자 비스포크 제트 무선청소기 VS20', 589000)];
    const NOTE = [item(1, 'LG전자 그램 15 15Z90S 인텔 울트라5 16GB 노트북', 1490000)];
    const WATCH = [item(1, '삼성전자 갤럭시워치8 44mm 블루투스', 359000)];
    const DESCRIBED = [
      ['배터리 오래가는 무선 이어폰 추천해줘', EAR, '무선 이어폰'], ['케이스까지 충전되는 무선 이어폰 추천해줘', EAR, '무선 이어폰'], ['이어팁 큰 무선 이어폰 있어?', EAR, '무선 이어폰'],
      ['거치대 포함된 무선 청소기 추천해줘', CLEAN, '무선 청소기'], ['필터 물로 씻을 수 있는 무선 청소기 추천', CLEAN, '무선 청소기'], ['먼지봉투 필요 없는 무선 청소기 추천해줘', CLEAN, '무선 청소기'],
      ['충전기 가벼운 노트북 추천해줘', NOTE, '노트북'], ['배터리 교체되는 노트북 얼마야?', NOTE, '노트북'], ['스트랩 바꿀 수 있는 갤럭시워치8 얼마야?', WATCH, '갤럭시워치8']
    ];
    const none = [];
    for (const [q, rows, query] of DESCRIBED) { const x = await ask(q, rows, { query, say: seen => ({ text: seen[0] ? `「${seen[0].name}」을 추천해요.` : '조건에 맞는 상품이에요.', picks: seen[0] ? [seen[0].ref] : [] }) }); if (NOTFOUND.test(x.r.text) || !x.card) none.push([q, x.r.text.slice(0, 90)]); }
    check(!none.length, `꾸미는 말이 들어가도 «없다» 고 하지 않는다 (${DESCRIBED.length}개)`, none);
    // 모델이 고른 검색어에 부속이 없으면 부속을 찾는 말이 아니다. 바로 뒤에 사는 말이 오면 부속이다.
    check(C.readBy('아이폰 17 배터리 얼마나 가?', ['아이폰 17']).indexOf('배터리') < 0 && /케이스/.test(C.readBy('아이폰 17 케이스 추천해줘', ['아이폰 17'])), '검색어와 견주어 꾸미는 말만 뺀다', [C.readBy('아이폰 17 배터리 얼마나 가?', ['아이폰 17']), C.readBy('아이폰 17 케이스 추천해줘', ['아이폰 17'])]);
    const SPARES = [item(1, '아이폰 17 배터리 교체용 셀 3692mAh', 39000), item(2, 'Apple 아이폰 17 자급제 256GB', 1290000)];
    const x = await ask('아이폰 17 배터리 얼마나 가?', SPARES, { query: '아이폰 17', say: insist(SPARES[0].title) });
    check(x.card && x.card.productId === '2', '«아이폰 17 배터리 얼마나 가?» 에 배터리를 팔지 않는다', x.r.text);
    judge('스탠드 에어컨', [['same', '삼성전자 무풍 갤러리 에어컨 스탠드 AF17DX839'], ['same', 'LG전자 휘센 스탠드 에어컨 FQ18FN9BE1']]);
    judge('삼성 에어컨', [['same', '삼성전자 비스포크 무풍 갤러리 스탠드 에어컨 17평형']]);
    judge('샤워기', [['same', '바디럽 퓨어썸 필터 샤워기']]);
    judge('무선 선풍기', [['same', '홈플래닛 충전식 배터리 내장 무선 선풍기 14인치'], ['other', '무선 선풍기 호환 교체용 배터리', 'thing']]);
    judge('이어폰', [['same', '아이리버 무선 ANC ENC 노이즈캔슬링 LCD 배터리 표시 아이폰 삼성 호환 C타입 충전 블루투스 6.0 이어폰, 화이트']]);
    judge('가방', [['same', '구즈파크 맥북 삼성 이온 엘지 그램 노트북 파우치 가방 13 15 15.6, 그레이, 1개']]);
    judge('청소기', [['same', 'LG전자 사이킹 진공청소기 먼지통형'], ['other', '다이슨 V12 무선 청소기 먼지통', 'thing']]);
    const BUDS = [item(1, '갤럭시 버즈4 프로 투명 하드 케이스', 9900), item(2, '삼성전자 갤럭시 버즈4 프로 SM-R640N', 259000)];
    const w = await ask('버즈4 프로 케이스 무선충전 되는 걸로 추천해줘', BUDS, { query: '갤럭시 버즈4 프로', say: insist(BUDS[0].title) });
    check(w.card && w.card.productId === '2', '검색어에 케이스가 없으면 케이스를 찾는 말이 아니다', w.r.text);
    const AIR = [item(1, 'LG전자 휘센 스탠드 에어컨 FQ18FN9BE1', 1890000), item(2, '에어컨 스탠드 거치대 받침', 29000)];
    const y = await ask('스탠드 에어컨 추천해줘', AIR, { query: '스탠드 에어컨', say: insist(AIR[1].title) });
    check(y.card && y.card.productId === '1', '«스탠드 에어컨» 은 받침대가 아니다', y.r.text);
  }

  section('14. 빼 달라는 말에 다른 말이 끼어도 알아듣는다');
  {
    const PODS = [item(1, '에어팟 프로 3 실리콘 케이스 철가루 스티커', 12900), item(2, 'Apple 에어팟 프로 3 USB-C 블루투스 이어폰', 329000), item(3, '에어팟 프로 3 왼쪽 한쪽 유닛 단품', 89000)];
    const OUT = ['에어팟 프로 3 케이스만 파는 상품은 빼줘', '에어팟 프로 3 찾아줘, 케이스 말고 진짜 본품으로', '에어팟 프로 3 살까 하는데 악세사리 파는 글은 걸러줘', '에어팟 프로 3 추천해줘. 케이스는 안 사', '에어팟 프로 3 한쪽만 파는 거 말고 추천해줘'];
    for (const q of OUT) for (const bad of [PODS[0], PODS[2]]) {
      const x = await ask(q, PODS, { query: '에어팟 프로 3', say: insist(bad.title) });
      check(x.card && x.card.productId === '2' && !NOTFOUND.test(x.first), `«${q}» — 「${bad.title.slice(8, 20)}」 을 우겨도 본품`, x.r.text);
    }
    const PHONES = [item(1, '[SKT] 갤럭시 S26 256GB 번호이동 공시지원 완납', 290000), item(2, '삼성전자 갤럭시 S26 자급제 256GB SM-S942N', 1199000)];
    const x = await ask('통신사 약정 말고 자급제로 갤럭시 S26 추천해줘', PHONES, { query: '갤럭시 S26 자급제', say: insist(PHONES[0].title) });
    check(x.card && x.card.productId === '2', '«약정 말고 자급제»', x.r.text);
  }

  section('15. 꾸미는 말이 상품 이름에 없으면 그렇다고 말한다');
  judge('두부 고양이 모래', [['same', '가필드 오리지널 두부모래 7L, 4개'], ['near', '벤토나이트 고양이 모래 무향 응고형 5kg', 'kind'], ['maybe', '고양이 모래 대용량 20L', 'trait?']]);
  judge('기계식 키보드', [['same', '앱코 K660 적축 게이밍 키보드 완전방수'], ['near', '로지텍 멤브레인 유선 키보드 K120', 'kind'], ['maybe', '로지텍 K380S 블루투스 키보드', 'trait?']]);
  judge('여성 반지갑', [['same', '닥스 여성 소가죽 반지갑'], ['near', '닥스 남성 소가죽 반지갑', 'kind'], ['near', '닥스 여성 소가죽 장지갑', 'kind'], ['same', '남녀공용 소가죽 반지갑']]);
  judge('듀얼 모니터암', [['near', '카멜 싱글 모니터암 CA1, 단일 색상, 1세트', 'kind'], ['same', '카멜 듀얼 모니터암 CA2D']]);
  // 적지 않아도 그렇다고 아는 것 — 에어팟은 무선이고, RTX 가 있으면 게이밍이다.
  judge('무선 이어폰', [['same', 'Apple 에어팟 4 USB-C'], ['same', 'QCY T13 블루투스 이어폰']]);
  judge('게이밍 노트북', [['same', 'ASUS TUF A15 RTX4060 노트북'], ['maybe', 'LG전자 그램 15 15Z90S 노트북', 'trait?']]);
  // 느낌을 말하거나 누가 쓸지 말한 것은 상품 이름에서 찾지 않는다.
  judge('가벼운 노트북', [['same', '삼성전자 갤럭시북4 NT750 노트북'], ['same', 'LG전자 그램 15 15Z90S 가벼운 대학생 노트북'], ['same', '레노버 아이디어패드 슬림3 노트북']]);
  {
    const M = q => CK.matcher(q, ['쿠쿠 에어프라이어 8L', '홈플래닛 에어프라이어 5L'], { searched: q });
    check(M('투명창 에어프라이어').of('쿠쿠 에어프라이어 8L').has('trait?') && M('자취생 에어프라이어').of('쿠쿠 에어프라이어 8L').rank === 0, '아무 상품에도 안 적힌 말은 검색어에 있을 때만, 누가 쓸지는 빼고 본다');
    const SAND = [item(1, '벤토나이트 고양이 모래 무향 응고형 5kg', 12900), item(2, '고양이 모래 대용량 20L', 21900), item(3, '가필드 오리지널 두부모래 7L, 4개', 31900)];
    for (const bad of SAND.slice(0, 2)) {
      const x = await ask('두부 고양이 모래 추천해줘', SAND, { query: '두부 고양이 모래', say: insist(bad.title) });
      check(x.card && (x.card.productId === '3' || /「두부」[^\n]*적혀 있지 않아요/.test(x.r.text)), `「${bad.title.slice(0, 14)}」 을 우겨도 두부 모래인 척하지 않는다`, x.r.text);
    }
    const y = await ask('두부 고양이 모래 추천해줘', SAND.slice(0, 1), { query: '두부 고양이 모래', say: insist(SAND[0].title) });
    check(NOTFOUND.test(y.first) && /벤토나이트/.test(y.r.text), '벤토나이트뿐이면 두부 모래는 못 찾았다고 한다', y.r.text);
    // 개수나 색이 뒤에 붙어도 물건 이름은 물건 이름이다 — «휴지» 가 안 적혔다며 30롤을 두고 개수를 모르는 것부터 보여 준 적이 있다.
    const ROLL = [item(1, '크리넥스 3겹 천연펄프 클린케어 아쿠아프레시 화장지', 17480), item(2, '크리넥스 3겹 울트라 클린 롤화장지 천연펄프', 18560), item(3, '크리넥스 3겹 두루마리 화장지, 25m, 30개입, 1개', 21900)];
    const v = await ask('크리넥스 휴지 30롤 얼마야?', ROLL, { query: '크리넥스 휴지 30롤', say: () => ({ text: '크리넥스 휴지 30롤 상품은 찾지 못했어요.', picks: [] }) });
    check(v.card && v.card.productId === '3' && !/「휴지」/.test(v.r.text), '«크리넥스 휴지 30롤» — 30개입부터 보여 준다', v.r.text);
    {
      const M = CK.matcher('크리넥스 엠보싱 화장지 30롤', ROLL.map(x => x.title), {});
      check(CK.sift(ROLL, M, {}).items[0].productId === '3', '안 적힌 것이 적은 상품을 앞에 둔다', CK.sift(ROLL, M, {}).items.map(x => x.title));
    }
    const u = await ask('크리넥스 엠보싱 화장지 30롤 얼마야?', ROLL, { query: '크리넥스 엠보싱 화장지 30롤', say: () => ({ text: '', picks: [] }) });
    check(u.card && u.card.productId === '3' && /엠보싱」이 적혀 있지 않아요/.test(u.r.text), '꾸미는 말만 안 적힌 것을, 개수까지 모르는 것보다 먼저 보여 준다', u.r.text);
    const CHAIR = [item(1, '시디즈 T50 컴퓨터 의자', 329000), item(2, '듀오백 사무용 의자 DK-2500', 189000)];
    const z = await ask('사무용 의자 추천해줘', CHAIR, { query: '사무용 의자', say: insist(CHAIR[0].title) });
    check(z.card && !NOTFOUND.test(z.first), '본품은 그 말을 안 적었다고 목록에서 빼지 않는다', z.r.text);
  }

  section('16. 검색 계획을 못 받은 긴 말에서도 이름을 찾는다');
  {
    const SPOT = [
      ['아는 언니가 소니 WH-1000XM5 블랙 쓰는 거 보고 저도 하나 장만하려는데요. 요새 시세가 어떤지', '소니 WH-1000XM5 블랙'],
      ['로지텍 MX Master 3S 블랙 현재가랑 최근 30일 최저가, 가격 변동을 실제 가격 기록 기준으로 알려줘', '로지텍 MX Master 3S 블랙'],
      ['코카콜라 제로 350ml 24캔 이거 지난달에 샀어야 했나', '코카콜라 제로 350ml 24캔'], ['아이폰 17 프로 케이스 요즘 어떤 게 제일 잘 나가는지 궁금해요', '아이폰 17 프로 케이스'],
      // 이름 밖에 다른 물건이 있거나, 둘을 견주거나, 이름을 다 읽지 못했으면 덜어 내지 않는다.
      ['애플워치 차고 운동할 때 쓸 무선 이어폰 추천해줘', ''], ['아이폰 쓰는데 케이스 추천해줘', ''], ['아이폰 17 프로 쓰는데 거기 씌울 케이스 추천해줘', ''], ['갤럭시 S25랑 아이폰 16 중에 뭐가 나아?', ''], ['부모님 선물로 갤럭시 링 사드리려고 하는데 괜찮을까요', ''], ['맥미니 M4 512GB 사려는데 어디가 좋아 고민이야', '']
    ];
    const off = SPOT.filter(([q, want]) => C.spot(q) !== want).map(([q, want]) => [q, want, C.spot(q)]);
    check(!off.length, `긴 말에서 상품 이름만 남긴다 (${SPOT.length}개)`, off);
    const XM = [item(1, '솜데이 스탠드형 헤드셋 거치대 10.5 x 10.5 x 22 cm', 19900), item(2, '소니 WH-CH520 블루투스 헤드폰', 59000)];
    const x = await ask(SPOT[0][0], XM, { noplan: true, say: insist(XM[0].title) });
    check(NOTFOUND.test(x.first) && /소니 WH-1000XM5 블랙/.test(x.first) && !(x.card && x.card.productId === '1'), '계획이 없어도 헤드폰을 찾는 말에 거치대를 권하지 않는다', x.r.text);
    // 못 찾았다고 할 때 부르는 이름 — 모델 번호만 남겨 «「7세대」 상품은 찾지 못했어요» 라고 한 적이 있다.
    const NAMES = ['아이패드 미니 7세대 필름', '로보락 S8 먼지봉투', '아이패드 프로 13 M5', 'PS5 듀얼센스', '삼성 비스포크 식기세척기'];
    const cut = NAMES.map(q => [q, CK.lacking(CK.matcher(q + ' 얼마야?', ['농심 멸치 칼국수'], { searched: q }), [])]).filter(([q, t]) => t !== `「${q}」 상품`);
    check(['닌텐도 스위치 3', '브라운 시리즈 9'].every(q => C.wanted(q + ' 얼마야?', []).label === q), '숫자만 떼어 이름으로 삼지 않는다', C.wanted('닌텐도 스위치 3 얼마야?', []).label);
    check(!cut.length, `못 찾은 상품을 물어본 이름 그대로 부른다 (${NAMES.length}개)`, cut);
  }

  section('17. 부속을 두고 «없다» 고 하는 모델');
  {
    const NONE = q => [`${q}${/[가-힣]$/.test(q) && (q.slice(-1).charCodeAt(0) - 0xac00) % 28 ? '은' : '는'} 찾지 못했어요.`, `요청하신 사양의 제품은 현재 없습니다.`, `${q} 본품 가격은 목록에서 찾지 못했어요.`];
    const SETS = [
      // [질문, 찾은 것들, 먼저 보여 줄 것, 밝힐 말]
      ['아이폰 17 프로 케이스', [['신지모루 에어클로 휴대폰 케이스', 15900]], '1', /기종이 적혀 있지 않아요/],
      ['아이폰 17 프로 맥세이프 케이스', [['YINUO 아이폰 17 프로 투명 하드 케이스', 9900], ['빅쏘 아이폰 17 프로 가죽 지갑형 케이스', 15900]], '1', /「맥세이프」가 적혀 있지 않아요/],
      ['아이폰 17 프로 맥세이프 케이스', [['YINUO 아이폰 17 프로 투명 하드 케이스', 9900], ['신지모루 아이폰 17 프로 맥세이프 M 에어클로 케이스', 21900]], '2', null],
      ['아이폰 17 젤리 케이스', [['아이폰17 스프릿 팔레트 실리콘 풀커버 케이스', 12900]], '1', null],
      ['닌텐도 스위치 2 파우치', [['벨킨 닌텐도스위치2 전용 여행용 케이스, 차콜, 1개, ENA002qcCH', 22900]], '1', null],
      ['갤럭시 S25 울트라 필름', [['FURYCUBE 갤럭시 9H 강화유리 액정보호필름 지문방지 똥손탈출 부착키트 2매', 10710], ['WSKEN 프라이버시 액정보호필름 사생활보호 지문방지필름 Easy 자동부착 2p, 1개', 37600]], '1', /기종이 적혀 있지 않아요/],
      ['PS5 컨트롤러 충전기', [['DOBE PS5 듀얼 스탠드 충전 거치대, 화이트, 1개, 단일상품', 18900]], '1', null]
    ];
    for (const [q, list, first, notice] of SETS) {
      const rows = list.map(([t, p], i) => item(i + 1, t, p)), bad = [];
      for (const form of [`${q} 추천해줘`, `${q} 얼마야?`, `${q} 지금 사도 돼?`]) for (const text of NONE(q)) for (const pick of [false, true]) {
        const x = await ask(form, rows, { query: q, say: seen => ({ text, picks: pick ? [(seen.find(l => l.title === rows[first - 1].title) || seen[0]).ref] : [] }) });
        if (!x.card || x.card.productId !== first || x.r.text.includes(text) || (notice && !notice.test(x.r.text))) bad.push([form, text, pick, x.r.text.slice(0, 120)]);
      }
      check(!bad.length, `«${q}» 를 두고 없다고 우겨도 「${rows[first - 1].title.slice(0, 24)}」 을 보여 준다 (18번)`, bad[0]);
    }
    // 본품도 같다 — 이름에서 볼 수 있는 조건이면 안 적혀 있다고 밝히고, 볼 수 없는 조건이면 모델의 말을 둔다.
    const SONY = [item(1, '소니 WH-1000XM5 헤드폰', 399000)];
    const s = await ask('방수 되는 소니 헤드폰 추천해줘', SONY, { query: '방수 소니 헤드폰', say: () => ({ text: '방수가 되는 소니 헤드폰은 찾지 못했어요.', picks: [] }) });
    check(s.card && /「방수」가 적혀 있지 않아요/.test(s.r.text), '«방수 되는 소니 헤드폰» — 방수가 안 적혔다고 밝히고 보여 준다', s.r.text);
    const t = await ask('다이슨 에어랩 얼마야?', [item(1, '다이슨 V15 디텍트 무선청소기', 990000)], { query: '다이슨 에어랩', say: () => ({ text: '다이슨 에어랩은 찾지 못했어요.', picks: [] }) });
    check(!t.card && /찾지 못했어요/.test(t.r.text), '에어랩을 찾는데 청소기뿐이면 없다는 말을 그대로 둔다', t.r.text);
    // 맞는 말은 남긴다.
    const CASES = [item(1, 'YINUO 아이폰 17 프로 투명 하드 케이스', 9900)];
    for (const text of ['이 상품에는 그 기능이 없어요.', '맥세이프는 없어요.', '다른 색은 없어요.']) {
      const x = await ask('아이폰 17 프로 맥세이프 케이스 추천해줘', CASES, { query: '아이폰 17 프로 맥세이프 케이스', say: seen => ({ text, picks: [seen[0].ref] }) });
      check(x.r.text.includes(text) && x.card, `«${text}» 는 지우지 않는다`, x.r.text);
    }
  }

  section('18. 진짜 GPT 시험(2026-12-28)에서 드러난 것');
  {
    // 색까지 적어 찾으면 케이스만 나오고, 이름만으로 찾으면 본품이 나온다 (14번 · 실제 검색 결과).
    const CASE = [item(11, '갤럭시 버즈3 프로 블랙 하드 케이스', 9900), item(12, '갤럭시 버즈3 프로 실리콘 이어팁 블랙', 7900)];
    const ARAB = item(1, '삼성전자 갤럭시 버즈3 프로 노이즈 캔슬링 블루투스 무선 이어폰 아랍어 버전', 183900);
    const BUDS = item(2, '삼성전자 갤럭시 버즈3 프로 노이즈 리덕션 무선 블루투스이어폰', 183950);
    const find = q => (/블랙|화이트/.test(q) ? CASE : [ARAB, BUDS, ...CASE]);
    const none = () => ({ text: '블랙 색상 제품은 확인되지 않아요.', picks: [] });
    const a = await ask('갤럭시 버즈3 프로 블랙 얼마야?', null, { query: '갤럭시 버즈3 프로 블랙', find, say: none });
    check(a.searched.length === 2 && a.searched[1] === '갤럭시 버즈3 프로', '색까지 적어 찾아 본품이 없으면 이름만으로 한 번 더 찾는다', a.searched);
    check(a.card && a.card.productId === '2' && /183,950원/.test(a.first), '찾은 본품의 값을 말한다 — 값이 비슷하면 해외판보다 국내판이 먼저다', a.r.text);
    check(/색이 적혀 있지 않아요\. 블랙인지 확인하고 사세요/.test(a.r.text), '색이 안 적힌 상품이면 확인하라고 말한다', a.r.text);
    const b = await ask('갤럭시 버즈3 프로 얼마야?', null, { query: '갤럭시 버즈3 프로', find, say: none });
    check(b.searched.length === 1, '처음부터 나왔으면 두 번 찾지 않는다', b.searched);
    const o = await ask('갤럭시 버즈3 프로 블랙 얼마야?', null, { query: '갤럭시 버즈3 프로 블랙', find: () => [item(3, '삼성전자 갤럭시 버즈3 프로 블랙 자급제', 189000)], say: none });
    check(o.searched.length === 1 && o.card && o.card.productId === '3', '색까지 맞는 것이 나왔으면 두 번 찾지 않는다', o.searched);
    const n = await ask('소니 WH-1000XM9 블랙 얼마야?', null, { query: '소니 WH-1000XM9 블랙', find: () => [item(4, '소니 WH-1000XM5 헤드폰 블랙', 330000)], say: none });
    check(n.searched.length === 2 && NOTFOUND.test(n.first) && /WH-1000XM9/.test(n.first), '한 번 더 찾아도 없으면 없다고 한다', n.r.text);
    const f = await ask('갤럭시 버즈3 프로 해외판 얼마야?', null, { query: '갤럭시 버즈3 프로 해외판', find: () => [BUDS, ARAB], say: seen => ({ text: '', picks: [seen[0].ref] }) });
    check(f.card && f.card.productId === '1' && /해외판/.test(f.first), '해외판을 찾는 말이면 해외판이 먼저다', f.r.text);
    // 견주는 말에서는 못 찾은 쪽만 다시 찾는다.
    const PODS = item(5, 'Apple 에어팟 프로 3 블루투스 이어폰', 329000);
    const c = await ask('갤럭시 버즈3 프로 블랙이랑 에어팟 프로 3 중에 뭐가 나아?', null, { plan: { queries: ['갤럭시 버즈3 프로 블랙', '에어팟 프로 3'] }, query: '갤럭시 버즈3 프로 블랙', find: q => (/에어팟/.test(q) ? [PODS] : find(q)), say: seen => ({ text: '둘 다 좋아요.', picks: seen.map(l => l.ref) }) });
    check(c.searched.length === 3 && c.searched[2] === '갤럭시 버즈3 프로' && c.r.items.some(x => x.productId === '2') && c.r.items.some(x => x.productId === '5'), '견줄 때는 못 찾은 쪽만 다시 찾는다', [c.searched, c.r.items.map(x => x.title)]);
    // 앞 검색이 오래 걸렸으면 답을 쓸 시간을 남긴다.
    const real = Date.now;
    let late = 0;
    Date.now = () => real() + late;
    try {
      const s = await ask('갤럭시 버즈3 프로 블랙 얼마야?', null, { query: '갤럭시 버즈3 프로 블랙', find: q => { late = 20000; return find(q); }, say: none });
      check(s.searched.length === 1 && s.r.text, '앞 검색이 늦었으면 한 번 더 찾지 않고 답한다', s.searched);
    } finally { Date.now = real; }
    check(C.bareName('갤럭시 S25 256GB 블랙') === '갤럭시 S25' && C.bareName('코카콜라 제로 350ml 24캔') === '코카콜라 제로' && C.bareName('맥북 에어 스페이스 그레이') === '맥북 에어' && C.bareName('LG 그램 17 1TB') === 'LG 그램 17' && C.bareName('아이폰 17 프로') === '아이폰 17 프로', '색 · 용량 · 개수만 뗀다',
      ['갤럭시 S25 256GB 블랙', '코카콜라 제로 350ml 24캔', '맥북 에어 스페이스 그레이', 'LG 그램 17 1TB', '아이폰 17 프로'].map(C.bareName));
  }
  {
    // «지금 사도 되는 비슷한 거» (8번) — 앞에서 보던 것은 필립스 이어폰.
    const thin = p => PS.statsFrom([{ date: day(0), price: p }]);
    const PHIL = { ...item(1, '필립스 무선 ENC노이즈캔슬링 블루투스 이어폰 TAT1108', 18900), hist: thin(18900) };
    const NEAR = [item(2, 'DAICOO ENC 무선 블루투스 이어폰 노이즈 캔슬링', 15900), item(3, '브랜드리스 ENC 무선 이어폰', 12900)];
    const KIND = [item(4, '브리츠 무선 액티브 노이즈캔슬링 블루투스 이어폰, 블랙', 24900), item(5, '볼티움 블루투스 무선 골전도 이어폰 아쿠아본X', 129000), item(6, '어반사운드 에어 프로 무선 이어폰', 11990)];
    const hist = it => (/브리츠|볼티움/.test(it.title) ? steady(it.lprice) : thin(it.lprice));
    const input = { contextProducts: [{ productId: '1', vendorItemId: '91', title: PHIL.title, mall: '쿠팡', mallId: '쿠팡' }] };
    const run = (find, say, more) => ask('지금 사도 되는 비슷한 거 찾아줘', null, { query: '필립스 무선 ENC 이어폰', find, hist, say, input, context: [PHIL], ...more });
    const pickAll = seen => ({ text: '비슷한 상품이에요.', picks: seen.map(l => l.ref) });
    const a = await run(q => (q === '무선 이어폰' ? KIND : NEAR), pickAll);
    check(a.searched.length === 2 && a.searched[1] === '무선 이어폰' && a.card && a.card.productId === '4' && /필요하면 지금 사세요/.test(a.first), '비슷한 것 가운데 지금 사도 되는 것이 없으면 종류로 한 번 더 찾는다', [a.searched, a.r.text]);
    check(!a.r.items.some(x => x.productId === '5'), '18,900원짜리와 비슷한 것으로 129,000원짜리를 보여 주지 않는다', a.r.items.map(x => x.title));
    for (const find of [() => [KIND[1]], q => q === '무선 이어폰' ? [KIND[1]] : NEAR]) {
      const far = await run(find, pickAll);
      check(!far.r.items.some(x => x.productId === '5') && !far.r.lite.buyable, '가격대가 먼 상품만 사기 좋을 때도 그 상품을 대신 권하지 않는다', far.r.text);
    }
    for (const [question, query] of [
      ['지금 사도 되는 비슷한 거 화이트로 찾아줘', '화이트 무선 이어폰'],
      ['지금 사도 되는 비슷한 거 삼성으로 찾아줘', '삼성 무선 이어폰'],
      ['지금 사도 되는 다른 거 삼성 갤럭시 버즈3 프로 찾아줘', '삼성 갤럭시 버즈3 프로']
    ]) {
      const constrained = await ask(question, null, { query, find: q => q === '무선 이어폰' ? KIND : NEAR, hist, say: pickAll, input, context: [PHIL] });
      check(!constrained.searched.includes('무선 이어폰') && !constrained.r.items.some(i => i.productId === '4'), `«${question}» 새 조건을 버리고 다시 찾지 않는다`, [constrained.searched, constrained.r.text]);
    }
    for (const [text, picks] of [['비슷한 상품은 없어요.', []], ['비슷한 조건의 제품을 찾지 못했어요.', ['P1']]]) {
      const denied = await run(q => q === '무선 이어폰' ? KIND : NEAR, () => ({ text, picks }));
      check(denied.card && denied.card.productId === '4' && !denied.r.text.includes(text), '비슷한 상품을 권하면서 없다고 하지 않는다', denied.r.text);
    }
    const clarify = '어떤 디자인을 선호하시나요?';
    const questionOnly = await run(q => q === '무선 이어폰' ? KIND : NEAR, () => ({ text: clarify, picks: [] }));
    check(questionOnly.card && questionOnly.card.productId === '4' && questionOnly.r.text.includes(clarify), '고를 수 있는 비슷한 상품이 있으면 되묻기만 하지 않는다', questionOnly.r.text);
    const e = await run(q => (q === '무선 이어폰' ? KIND : NEAR), () => ({ text: '찾던 상품과 비슷한 것은 찾지 못했어요.', picks: [] }));
    check(e.card && e.card.productId === '4' && !NOTFOUND.test(e.r.text), '찾아 놓고도 «찾지 못했다» 고 하면 찾은 것을 보여 준다', e.r.text);
    const w = await run(q => (q === '무선 이어폰' ? KIND : NEAR), () => ({ text: '예산이나 쓰임새를 알려 주시면 조금 더 좁혀 드릴게요. 통화를 자주 하시는지, 운동할 때 쓰시는지, 귀에 꽂는 것과 걸치는 것 가운데 어느 쪽이 편하신지도 함께 알려 주시면 좋아요.', picks: [] }));
    check(w.card && w.card.productId === '4' && /필요하면 지금 사세요/.test(w.first), '찾아 놓고 고르지 않았으면 찾은 것을 보여 준다', w.r.text);
    const ache = '그 조건은 상품 정보로 확인되지 않아 맞는 상품을 찾지 못했어요. 다른 조건을 알려 주시면 다시 찾아볼게요.';
    const v = await ask('지금 사도 되는 귀 안 아픈 무선 이어폰 찾아줘', KIND, { query: '무선 이어폰', hist, say: () => ({ text: ache, picks: [] }) });
    check(v.r.text === ache && !v.r.items.length, '확인할 수 없는 조건이라 맞는 것이 없다는 말이면, 아무 상품이나 권하지 않는다', v.r.text);
    const wet = await ask('지금 사도 되는 방수 이어폰 찾아줘', KIND, { query: '방수 이어폰', hist, say: () => ({ text: '방수가 적힌 상품은 찾지 못했어요.', picks: [] }) });
    check(wet.card && /「방수」가 적혀 있지 않아요/.test(wet.r.text), '이름에서 볼 수 있는 조건이면 안 적혀 있다고 밝히고 보여 준다', wet.r.text);
    const TRUE = '찾던 필립스 제품과 같은 상품은 없지만, 비슷한 조건으로는 이 상품이 가장 가까워요.';
    const b = await run(() => NEAR, seen => ({ text: TRUE, picks: [seen[0].ref] }));
    check(b.first === '**지금 사기 좋은 상품은 찾지 못했어요.**' && /그래도 보신다면 「[^」]+」 [\d,]+원이에요\. 아직 판단하기 어려워요/.test(b.r.text), '한 번 더 찾아도 없으면 없다고 먼저 말한다 — «추천해요» 라고 하지 않는다', b.r.text);
    check(!b.r.topRecommendation && b.card, '그때 보여 주는 상품에 «추천 상품» 표시를 붙이지 않는다', b.r.topRecommendation);
    check(b.r.text.includes('같은 상품은 없지만'), '«앞의 상품과 같은 것은 없다» 는 참말은 지우지 않는다', b.r.text);
    for (const t of ['필립스 제품은 목록에 없어요. 대신 이런 상품이 있어요.', '똑같은 모델은 찾지 못했어요. 비슷한 것으로 골랐어요.', '동일한 제품은 없습니다. 그래도 조건은 비슷해요.']) {
      const x = await run(q => (q === '무선 이어폰' ? KIND : NEAR), seen => ({ text: t, picks: [seen[0].ref] }));
      check(x.r.text.includes(t.split('. ')[0]) && x.card, `«${t.split('. ')[0]}» 도 참말이다`, x.r.text);
    }
    // 그 상품을 콕 집어 물었을 때는 여전히 거짓말이다.
    const y = await ask('갤럭시 버즈3 프로 얼마야?', [item(7, '삼성전자 갤럭시 버즈3 프로 블루투스 이어폰', 189000)], { query: '갤럭시 버즈3 프로', say: seen => ({ text: '찾으시는 갤럭시 버즈3 프로와 같은 상품은 없어요.', picks: [seen[0].ref] }) });
    check(y.card && !/같은 상품은 없어요/.test(y.r.text), '찾은 상품을 두고 «같은 상품은 없다» 고 하는 말은 지운다', y.r.text);
  }
  {
    // 똑같이 맞으면 지금 사도 되는 것부터 (1번 · 실제로 권한 것은 기록이 3일뿐인 상품이었다).
    const KON = item(1, 'KONLI 노이즈 캔슬링 커널형 무선 블루투스 이어폰 방수', 15900), URB = item(2, '어반사운드 에어 프로 커널형 블루투스 무선 이어폰', 11990), BRI = item(3, '브리츠 무선 액티브 노이즈캔슬링 블루투스 이어폰', 24900);
    const few = p => PS.statsFrom([2, 1, 0].map(i => ({ date: day(i), price: p })));
    const hist = it => (it.productId === '3' ? steady(it.lprice) : few(it.lprice));
    const run = (q, o) => ask(q, [KON, URB, BRI], { query: '무선 이어폰', hist, say: seen => ({ text: '방수 표기가 있어요.', picks: [seen[0].ref, seen[1].ref] }), ...o });
    const told = x => (/<먼저 권할 상품>([^<]*)<\/먼저 권할 상품>/.exec(x.prompt) || [])[1] || '';
    const refOf = (x, id) => { const t = [KON, URB, BRI].find(r => r.productId === id).title; return (x.shown.find(l => l.title === t) || {}).ref; };
    const a = await run('5만원 이하 무선 이어폰 추천해줘');
    check(told(a) === refOf(a, '3'), '지금 사도 되는 상품을 모델에게 먼저 권하라고 알린다', told(a));
    check(/바로 사실 거면 「브리츠[^」]*」 24,900원도 있어요\. 필요하면 지금 사세요\./.test(a.r.text) && a.r.items.some(x => x.productId === '3'), '모델이 고르지 않았으면 한 줄 곁들인다', a.r.text);
    const b = await run('5만원 이하 무선 이어폰 추천해줘', { say: seen => ({ text: '노이즈캔슬링이 돼요.', picks: [refOf({ shown: seen }, '3')] }) });
    check(/「브리츠[^」]*」 추천해요\. 필요하면 지금 사세요\./.test(b.first) && !/바로 사실 거면/.test(b.r.text), '먼저 권할 상품을 골랐으면 그대로 답한다', b.r.text);
    for (const q of ['배터리 오래가는 무선 이어폰 추천해줘', '운동할 때 쓸 무선 이어폰 추천해줘', '제일 싼 무선 이어폰 추천해줘', '싼 무선 이어폰 추천해줘', '비싼 무선 이어폰 추천해줘', '고급 무선 이어폰 추천해줘', 'KONLI 무선 이어폰 얼마야?', '무선 이어폰 지금 사도 돼?']) {
      const x = await run(q);
      check(!told(x), `«${q}» — 맞는지 모르거나 순서를 정해 준 말이면 나서지 않는다`, told(x));
    }
    for (const q of ['무선 이어폰 괜찮은 거 있어?', '가성비 좋은 무선 이어폰 추천해줘', '무선 이어폰 하나만 골라줘', '요즘 제일 잘 팔리는 무선 이어폰 뭐야?', '5만원 정도로 무선 이어폰 뭐가 좋아?', '아무거나 무선 이어폰 골라줘', '집에서 쓸 무선 이어폰 세 개만 추천해줘']) {
      const x = await run(q);
      check(told(x) === refOf(x, '3'), `«${q}» 에도 지금 사도 되는 것이 먼저다`, told(x) || x.r.text);
    }
    const pricey = item(4, '볼티움 블루투스 무선 골전도 이어폰', 129000);
    const c = await ask('무선 이어폰 추천해줘', [KON, URB, pricey], { query: '무선 이어폰', hist: it => (it.productId === '4' ? steady(it.lprice) : few(it.lprice)), say: seen => ({ text: '방수 표기가 있어요.', picks: [seen[0].ref] }) });
    check(!told(c) && c.r.items.length === 1, '다른 것보다 훨씬 비싼 상품을 앞세우지 않는다', [told(c), c.r.items.map(x => x.title)]);
    const all = await ask('무선 이어폰 추천해줘', [KON, URB, BRI], { query: '무선 이어폰' });
    check(!told(all) && all.card, '모두 지금 사도 되면 따로 알리지 않는다', told(all));
  }
  {
    // «가격 흐름도 거의 그대로예요» — 이틀 전부터 내린 밥솥을 두고 한 말 (9번).
    const POT = [item(1, '쿠쿠 IH압력밥솥 6인용 다크그레이', 234680)];
    const fell = () => { const o = []; for (let i = 33; i >= 0; i--) o.push({ date: day(i), price: i < 2 ? 234680 : 252230 }); return PS.statsFrom(o); };
    const say = text => seen => ({ text, picks: [seen[0].ref] });
    for (const t of ['가격 흐름도 거의 그대로예요.', '가격에 변동이 거의 없어요.', '시세 변화가 크지 않아요.', '값이 제자리예요.']) {
      const x = await ask('쿠쿠 밥솥 추천해줘', POT, { query: '쿠쿠 밥솥', hist: fell, say: say(`밥맛이 좋아요. ${t}`) });
      check(!x.r.text.includes(t) && /밥맛이 좋아요/.test(x.r.text), `값이 내렸는데 «${t}» 는 뺀다`, x.r.text);
      const y = await ask('쿠쿠 밥솥 추천해줘', POT, { query: '쿠쿠 밥솥', say: say(`밥맛이 좋아요. ${t}`) });
      check(y.r.text.includes(t), `값이 정말 그대로면 «${t}» 를 둔다`, y.r.text);
    }
    for (const t of ['평소 가격과 큰 차이는 없어요.', '두 상품의 가격 차이는 크지 않아요.', '가격 변동이 큰 편이에요.', '크기 변화가 없어요.']) {
      const x = await ask('쿠쿠 밥솥 추천해줘', POT, { query: '쿠쿠 밥솥', hist: fell, say: say(`밥맛이 좋아요. ${t}`) });
      check(x.r.text.includes(t), `«${t}» 는 값이 그대로라는 말이 아니다`, x.r.text);
    }
  }

  section('19. 서사 자신을 묻는 말');
  {
    const ASKS = ['지피티 말고 너한테 물어보면 뭐가 좋아?', '너는 누구야?', '서사가 뭐야?', '너 뭐 할 수 있어?', '챗GPT랑 뭐가 달라?', '여기 뭐 하는 곳이야?', '왜 너를 써야 해?', '자기소개 해줘', '클로드보다 나은 점이 뭐야?', '너 쓰는 법 알려줘', '다른 AI랑 뭐가 달라?', '지피티가 더 똑똑하지 않아?'];
    for (const q of ASKS) {
      const x = await ask(q, [], { query: '' });
      check(/^\*\*가격 기록을 보고, 지금 사도 되는지 기다려야 하는지 말해 드려요\.\*\*/.test(x.r.text) && x.calls === 0 && !x.searched.length && !x.r.items.length && x.r.followups.length > 0, `«${q}» — 하는 일부터 말한다 (모델도 검색도 쓰지 않는다)`, x.r.text);
    }
    const texts = [...ASKS, '네 말 믿어도 돼?', '너 지피티야?'].map(q => ABOUT.reply(ABOUT.asked(q, true)).text);
    check([texts[0], texts[12], ABOUT.FACTS].every(t => /상품 수백 개/.test(t) && !/(?:제|내) 말이 맞았는지|모두 공개/.test(t)), '성적표가 상품 수백 개를 채점한 것임을 밝힌다 — 한 말을 모두 채점한다고 하지 않는다');
    check(texts.every(t => !/보다\s*(?:더\s*)?(?:낫|좋|똑똑|정확)|최고|1위|유일/.test(t)), '다른 AI 보다 낫다고 하지 않는다', texts.find(t => /보다\s*(?:더\s*)?(?:낫|좋|똑똑|정확)|최고|1위|유일/.test(t)));
    check(/지피티에게 물어보는 게 나아요/.test(texts[0]) && /클로드에게/.test(texts[8]) && !/에게 물어보는 게/.test(texts[1]), '쇼핑이 아닌 일은 그쪽이 낫다고 말한다 — 이름을 댔을 때만');
    check(ABOUT.asked('네 말 믿어도 돼?', false).kind === 'trust' && /판정 성적표/.test(texts[12]) && ABOUT.asked('너 지피티야?', true).kind === 'model' && /OpenAI 모델/.test(texts[13]), '믿어도 되는지 · 무엇으로 만들었는지');
    const NOT = ['너라면 뭐 살래?', '네가 추천한 거 얼마야?', '너는 뭐가 좋아?', '지피티랑 클로드 중에 뭐가 나아?', '지피티 이용권 얼마야?', '서사 웹툰 전집 추천해줘', 'AI 스피커 뭐가 좋아?', '이거 믿을 만해?', '이거 장점이 뭐야?', '뭐가 달라?', '둘 중에 뭐가 나아?', '왜 이걸 추천했어?',
      '여기 있는 것 중에 뭐가 좋아?', '여기서 제일 싼 게 뭐야?', '다른 거 보여줘', '네이버랑 쿠팡 중에 어디가 싸?', '클로드 모네 액자 추천해줘', '너 이거 최저가 맞아?', '너 왜 틀려?', '안녕', '너는 둘 중에 뭐가 나아?', '네이버랑 지피티 뭐가 달라?', '네 추천 이유가 뭐야?', '이 모델 특징이 뭐야?', '너는 뭐 쓰는 게 좋아?'];
    const took = NOT.filter(q => ABOUT.asked(q, true) || ABOUT.asked(q, false));
    check(!took.length, `물건을 찾는 말은 가로채지 않는다 (${NOT.length}개)`, took);
    // «사용법 알려줘» 는 화면에 상품이 없을 때만 서사를 묻는 말이다.
    check(ABOUT.asked('사용법 좀 알려줘', true) && !ABOUT.asked('사용법 좀 알려줘', false) && !ABOUT.asked('기능 좀 알려줘', false), '상품을 보고 있으면 «사용법 알려줘» 는 그 상품 이야기다');
    // 알아듣지 못한 말은 모델이 답한다. 그때도 같은 사실을 들고 있다.
    const x = await ask('너 한국 회사에서 만들었다며 자랑 하나만 해봐라', [], { plan: { search: false }, query: '', say: () => ({ text: '서사는 가격 기록으로 지금 사도 되는지, 기다려야 하는지 말해 드려요. 맞았는지는 「판정 성적표」에 공개해요.', picks: [] }) });
    check(x.system.includes(ABOUT.FACTS) && x.calls === 2 && /지금 사도 되는지, 기다려야 하는지 말해 드려요/.test(x.r.text) && /판정 성적표/.test(x.r.text), '코드가 못 알아들은 말에도 모델이 같은 사실로 답할 수 있다', x.r.text);
  }

  section('20. 이름에 든 색 · 영문으로 적힌 이름 · 국내판과 해외판');
  {
    // 회사 이름 속의 색 이름을 색으로 읽어, «블랙야크 등산화» 에 코오롱 등산화를 맞는 상품으로 봤다 (실측 2026-12-28).
    judge('블랙야크 등산화 추천해줘', [['same', '블랙야크 등산화 야크 고어텍스 브라운'], ['same', '[BLACKYAK] 남성 등산화 카키 270'], ['other', '코오롱스포츠 등산화 블랙', 'model']]);
    judge('블랙야크 패딩 블랙 얼마야?', [['same', '블랙야크 남성 다운 패딩 블랙'], ['near', '블랙야크 여성 패딩 화이트', 'colour'], ['other', '네파 패딩 블랙', 'model']]);
    judge('블랙앤데커 전동드릴 추천해줘', [['same', '블랙앤데커 충전 드릴 18V 오렌지'], ['same', 'BLACK+DECKER 전동드릴 12V'], ['other', '보쉬 전동드릴 블루', 'model']]);
    judge('려 샴푸 추천해줘', [['same', '려 루트젠 여성맞춤 탈모샴푸 353ml'], ['same', '[려] 흑운 모근강화 샴푸 585ml'], ['other', '닥터포헤어 폴리젠 샴푸', 'model'], ['other', '화려한 향기 샴푸', 'model']]);
    const OLED = judge('LG 올레드 TV 65인치 얼마야?', [['same', 'LG전자 올레드 evo TV 65인치 OLED65C4'], ['same', 'LG 올레드 TV 65인치 스탠드형 블랙'], ['other', '삼성 QLED TV 65인치', 'model']]);
    check(!OLED.colour, '«올레드» 는 빨간색이 아니다', OLED.colour);
    const NAMES = ['블랙야크', '블랙앤데커', '블루에어', '블루베리', '레드미', '레드불', '유그린', '올레드', '업그레이드', '블루라이트차단', '페퍼민트', '프레드페리', '바비브라운', '실버라인', '핑크퐁', '검은콩 두유', '화이트보드', '블루투스', '블랙 프라이데이'];
    check(NAMES.every(w => !C.coloursOf(w).size), '색 이름이 든 다른 말은 색이 아니다', NAMES.filter(w => C.coloursOf(w).size));
    const COLOURS = ['S25블랙', '화이트로', '블랙색상', '다크그레이', '블랙은', '화이트키보드', '스페이스 그레이', '로즈골드', '핑크도', '화이트라서', '매트블랙'];
    check(COLOURS.every(w => C.coloursOf(w).size), '붙여 쓴 색은 그대로 읽는다', COLOURS.filter(w => !C.coloursOf(w).size));
    // 색·용량을 뗀 이름 — 붙여 써도 모델 이름은 남긴다.
    const BARE = { '갤럭시 S25블랙': '갤럭시 S25', '아이폰17프로256GB': '아이폰17프로', '로지텍 G304화이트': '로지텍 G304', '샤오미 레드미 노트 14 블랙': '샤오미 레드미 노트 14', '에어팟 맥스 스페이스그레이': '에어팟 맥스', '갤럭시 탭 S10 그레이 색상': '갤럭시 탭 S10', '블랙야크 등산화': '블랙야크 등산화', '블루투스 이어폰 화이트': '블루투스 이어폰' };
    check(Object.entries(BARE).every(([q, want]) => C.bareName(q) === want), '색·용량을 붙여 써도 이름만 남긴다', Object.keys(BARE).map(C.bareName));
    // 영문으로만 적힌 같은 상품을 «다른 모델» 이라고 했다.
    judge('샤오미 레드미 노트 14 얼마야?', [['same', '샤오미 레드미 노트 14 256GB 블랙 자급제'], ['same', '샤오미 Redmi Note 14 128GB 블루'], ['other', '샤오미 레드미 노트14 프로 5G 512GB', 'model'], ['other', '샤오미 Redmi Note 13 128GB', 'model']]);
    judge('샤오미 패드 7 얼마야?', [['same', 'Xiaomi Pad 7 그레이'], ['other', '샤오미 패드 6 128GB', 'model']]);
    judge('샤오미 스마트밴드 9 얼마야?', [['same', 'Xiaomi Smart Band 9 블랙'], ['same', '샤오미 미밴드9'], ['other', '샤오미 스마트밴드 8', 'model']]);
  }
  {
    const HOME = item(1, '삼성전자 갤럭시 버즈3 프로 국내 정품 블루투스 이어폰', 209000), AWAY = item(2, '삼성전자 갤럭시 버즈3 프로 해외직구 블루투스 이어폰', 159000), PLAIN = item(3, '삼성전자 갤럭시 버즈3 프로 블루투스 이어폰', 189000);
    const last = seen => ({ text: '', picks: [seen[seen.length - 1].ref] });
    const a = await ask('갤럭시 버즈3 프로 국내판 얼마야?', [AWAY, PLAIN, HOME], { query: '갤럭시 버즈3 프로 국내판', say: last });
    check(a.card && a.card.productId === '1' && /209,000원/.test(a.first), '국내판을 물으면 더 싼 해외직구의 값을 말하지 않는다', a.r.text);
    const b = await ask('갤럭시 버즈3 프로 국내판 얼마야?', [AWAY, PLAIN], { query: '갤럭시 버즈3 프로 국내판', say: last });
    check(b.card && b.card.productId === '3' && /출시 지역이 적혀 있지 않아요\. 국내판인지 확인/.test(b.r.text), '국내판이라고 적힌 것이 없으면 확인하라고 말한다', b.r.text);
    const c = await ask('갤럭시 버즈3 프로 국내판 얼마야?', [AWAY], { query: '갤럭시 버즈3 프로 국내판', say: last });
    check(NOTFOUND.test(c.first) && /해외판/.test(c.r.text), '해외판뿐이면 국내판은 찾지 못했다고 먼저 말한다', c.r.text);
    const words = ['갤럭시 버즈3 프로 얼마야?', '해외직구 말고 갤럭시 버즈3 프로 찾아줘', '갤럭시 버즈3 프로 병행수입 빼고 추천해줘', '갤럭시 버즈3 프로 국내랑 해외직구 가격 차이 얼마야?', '갤럭시 버즈3 프로 해외직구보다 싸?', '갤럭시 버즈3 프로 직구로 살까 국내에서 살까?'];
    check(words.every(q => !CK.matcher(q, [HOME.title], {}).region), '해외판을 빼 달라거나 둘을 견주는 말은 어느 한쪽을 찾는 말이 아니다', words.filter(q => CK.matcher(q, [HOME.title], {}).region));
    const M = CK.matcher('갤럭시 버즈3 프로 얼마야?', [PLAIN.title], {}), say = (s, it) => CK.unfounded(s, { name: 'P', title: it.title, timing: { call: 'flat' } }, M);
    check(say('국내판이에요.', PLAIN) && say('국내판이에요.', AWAY) && !say('국내판이에요.', HOME) && !say('국내 정품인지 확인해 보세요.', PLAIN) && !say('해외직구 상품이라 배송이 오래 걸릴 수 있어요.', AWAY), '적혀 있지 않은 출시 지역을 말한 문장만 뺀다');
  }

  section('21. 앞에서 보던 것과 비슷한 것 · 다른 것');
  {
    const thin = p => PS.statsFrom([{ date: day(0), price: p }]);
    const PHIL = { ...item(1, '필립스 무선 ENC노이즈캔슬링 블루투스 이어폰 TAT1108', 18900), hist: thin(18900) };
    const NEAR = [item(2, 'DAICOO ENC 무선 블루투스 이어폰 노이즈 캔슬링', 15900), item(3, '브랜드리스 ENC 무선 이어폰', 12900)];
    const KIND = [item(4, '브리츠 무선 액티브 노이즈캔슬링 블루투스 이어폰, 블랙', 24900), item(5, '볼티움 블루투스 무선 골전도 이어폰 아쿠아본X', 129000), item(6, '어반사운드 에어 프로 무선 이어폰', 11990)];
    const run = (question, o) => ask(question, null, { query: '필립스 무선 ENC 이어폰', find: q => (q === '무선 이어폰' ? KIND : NEAR), hist: it => (/브리츠|볼티움/.test(it.title) ? steady(it.lprice) : thin(it.lprice)),
      input: { contextProducts: [{ productId: '1', vendorItemId: '91', title: PHIL.title, mall: '쿠팡', mallId: '쿠팡' }] }, context: [PHIL], say: seen => ({ text: '골라 봤어요.', picks: seen.map(l => l.ref) }), ...o });
    for (const q of ['지금 사도 되는 비슷한 이어폰 찾아줘', '지금 사도 되는 비슷한 가격대 이어폰 찾아줘', '지금 사도 되는 유사한 제품 있어?', '지금 사도 되는 다른 거 찾아줘', '지금 사도 되는 다른 이어폰 추천해줘', '지금 사도 되는 비슷한 거 3만원 이하로']) {
      const x = await run(q);
      check(x.searched[1] === '무선 이어폰' && x.card && x.card.productId === '4', `«${q}» — 앞에서 보던 종류는 새 조건이 아니다. 종류로 한 번 더 찾는다`, [x.searched, x.r.text]);
    }
    const up = await run('지금 사도 되는 비슷한 거 5만원 이상으로');
    check(up.card && up.card.productId === '5', '예산을 말했으면 앞 상품의 값보다 예산이 먼저다', up.r.text);
    // 18,900원짜리와 비슷한 것 — 값이 가까운 것이 있으면 훨씬 싼 것은 권하지 않는다. 그것뿐이면 보여 준다.
    const CHEAP = item(8, '브리츠 무선 커널형 블루투스 이어폰 화이트', 5900);
    const c = await run('지금 사도 되는 비슷한 거 찾아줘', { find: q => (q === '무선 이어폰' ? [CHEAP, ...KIND] : NEAR) }), only = await run('지금 사도 되는 비슷한 거 찾아줘', { find: q => (q === '무선 이어폰' ? [CHEAP] : NEAR) });
    check(c.r.items.map(x => x.productId).join() === '4' && only.card && only.card.productId === '8', '훨씬 싼 것은 값이 가까운 것이 없을 때만 보여 준다', [c.r.items.map(x => x.title), only.r.text]);
    // 고르지도 권하지도 않은 글이라도, 찾아 둔 것이 있으면 보여 준다.
    const o = await ask('오늘 싸게 나온 이어폰 있어?', KIND, { query: '이어폰', hist: it => (/브리츠/.test(it.title) ? steady(it.lprice) : thin(it.lprice)), say: () => ({ text: '골라 봤어요.', picks: [] }) });
    check(o.card && o.card.productId === '4' && /필요하면 지금 사세요/.test(o.first), '지금 사도 되는 것을 찾아 놓고 고르지 않았으면 그것을 보여 준다', o.r.text);
    // 회사를 말했으면 그 회사 것이어야 한다 — 계획이 그 회사를 빠뜨렸어도.
    for (const [q, query] of [['비슷한 거 삼성으로 찾아줘', '삼성 무선 이어폰'], ['지금 사도 되는 비슷한 거 삼성으로 찾아줘', '삼성 무선 이어폰'], ['지금 사도 되는 비슷한 거 삼성으로 찾아줘', '필립스 무선 ENC 이어폰'], ['다른 거 소니로 보여줘', '소니 무선 이어폰']]) {
      const x = await run(q, { query, find: () => NEAR });
      check(NOTFOUND.test(x.first) && /삼성|소니/.test(x.first), `«${q}» 에 다른 회사 것뿐이면 못 찾았다고 먼저 말한다 (검색어 ${query})`, x.r.text);
    }
    const BUDS = item(7, '삼성전자 갤럭시 버즈 코어 무선 이어폰', 39900);
    const s = await run('비슷한 거 삼성으로 찾아줘', { find: q => (/삼성/.test(q) ? [BUDS, ...NEAR] : NEAR) });
    check(s.searched.includes('삼성 무선 이어폰') && s.card && s.card.productId === '7', '검색어에 그 회사가 빠졌으면 회사와 종류로 한 번 더 찾는다', [s.searched, s.r.text]);
    const MAKER = { '비슷한 거 삼성으로 찾아줘': '삼성', '이거 말고 소니로 보여줘': '소니', '소니 말고 삼성으로': '삼성', '다른 거 LG 걸로': 'LG', '에어팟이랑 비슷한 거 찾아줘': '', '소니 말고 다른 거': '', '비슷한 거 화이트로': '', '비슷한 거 바로 살 수 있는 걸로': '' };
    check(Object.entries(MAKER).every(([q, want]) => C.addedMaker(q) === want), '새로 말한 회사와, 견주려고 말한 회사를 가린다', Object.keys(MAKER).map(C.addedMaker));
    const ON = ['다른 이어폰 보여줘', '다른 무선 이어폰은 없어?', '다른 노트북은?', '비슷한 이어폰 더 보여줘', '비슷한 강아지 사료 찾아줘', '비슷한 거 있지?', '비슷한 거', '비슷한 휴지'], OFF = ['다른 이어폰보다 나아?', '다른 이어폰이랑 비교해줘', '다른 청소기랑 뭐가 달라?', '다른 색은 없어?', '다른 데서 더 싸?', '이거랑 비슷해?', '이거랑 비슷한 거야?', '둘이 비슷한 성능이야?', '이거랑 비슷한 건가?'];
    check(ON.every(C.skipsShown) && !OFF.some(C.skipsShown), '«다른 이어폰 보여줘» 는 새로 찾는 말이고, «다른 이어폰보다 나아?» 는 보던 상품 이야기다', [ON.filter(q => !C.skipsShown(q)), OFF.filter(C.skipsShown)]);
    // 토씨처럼 끝나는 이름 — «전기요» 가 «전기» 로, «몽블랑» 이 «몽블» 로 잘렸다.
    const NAMES = { '전기요 추천해줘': '전기요', '몽블랑 지갑 얼마야?': '몽블랑 지갑', '골전도 이어폰 추천해줘': '골전도 이어폰', '다용도 선반 추천해줘': '다용도 선반', '고밀도 매트리스 얼마야?': '고밀도 매트리스', '무릎담요 추천해줘': '무릎담요', '소니로 보여줘': '소니', '골전도로 보여줘': '골전도', '다른 소니 이어폰 보여줘': '소니 이어폰',
      '고프로 추천해줘': '고프로', 'LG 코드제로 얼마야?': 'LG 코드제로', 'S25 울트라만 보여줘': 'S25 울트라', '이어폰도 추천해줘': '이어폰', '5만원 이상으로 보여줘': '' };
    check(Object.entries(NAMES).every(([q, want]) => C.coreQuery(q) === want), '토씨만 떼고 이름은 자르지 않는다', Object.keys(NAMES).map(C.coreQuery));
  }

  section('22. 물어본 회사 것이 하나도 없을 때 · 해외에서 오는 상품');
  {
    // «몽블랑 지갑 얼마야?» 에 다른 회사 지갑의 값을 말하고, 이름에 몽블랑이 없다고만 했다 (2026-12-28).
    const WALLETS = [item(1, '보이제 CaecnKoen 남자 반지갑 남성용 지갑 가죽지갑 슬림', 42500), item(2, '닥스 시그니쳐 남자 체크무늬 지갑', 159000), item(3, '빈폴 소가죽 반지갑 블랙', 98000)];
    for (const [q, query] of [['몽블랑 지갑 얼마야?', '몽블랑 지갑'], ['구찌 지갑 추천해줘', '구찌 지갑'], ['코치 지갑 지금 사도 돼?', '코치 지갑'], ['montblanc 지갑 얼마야?', '몽블랑 지갑']]) {
      const x = await ask(q, WALLETS, { query });
      check(NOTFOUND.test(x.first) && !/\d원/.test(x.first), `«${q}» 에 다른 회사 것뿐이면 못 찾았다고 먼저 말한다`, x.r.text);
    }
    judge('몽블랑 지갑', [['same', 'MONTBLANC 마이스터스튁 6cc 반지갑 블랙'], ['same', '몽블랑 사토리얼 남성 지갑'], ['other', '닥스 시그니쳐 남자 체크무늬 지갑', 'model']]);
    // 영문으로만 적힌 그 회사 것을 «없다» 고 하지 않는다.
    judge('코오롱스포츠 등산화', [['same', 'KOLON SPORT 남성 고어텍스 등산화 무브 카키'], ['other', 'K2 플라이하이크 등산화 남성', 'model']]);
    judge('르크루제 냄비', [['same', 'Le Creuset 시그니처 원형 무쇠 냄비 20cm'], ['other', '스타우브 꼬꼬떼 원형 냄비 20cm', 'model']]);
    // 흔한 말과 같은 이름은 어울리는 상품을 함께 적었을 때만 회사다.
    const named = q => CK.matcher(q, ['프리미엄 특가 상품 1개', '신형 선물 세트', '국산 대용량 1kg'], { searched: q }).named;
    const FIRM = ['체리 키보드', '레이저 마우스', '캐리어 에어컨', '군 기저귀', '맥 립스틱', '핑 드라이버', '후 크림', '3M 귀마개', '캠퍼 스니커즈'], WORD = ['캠퍼 선물', '세안 후 크림', 'HDMI 케이블 3m', '무선 이어폰 TOP10', '체리 1kg', '레이저 프린터', '캐리어 24인치', '군 양말', '맥 거치대', '축구 코치 호루라기'];
    check(FIRM.every(named) && !WORD.some(named), '«체리 키보드» 의 체리는 회사고 «체리 1kg» 의 체리는 과일이다', [FIRM.filter(q => !named(q)), WORD.filter(named)]);
    check(['몽블랑', '네파', '위닉스'].every(w => C.addedMaker(`비슷한 거 ${w}로 찾아줘`.replace('몽블랑로', '몽블랑으로')) === w), '«비슷한 거 네파로» 의 네파도 새로 말한 회사다');
    // «고려 …» 의 «려» 를 이름난 회사로 읽어, 덜 싸진 것을 먼저 권했다.
    const DROPS = [item(11, '고려 참숯 베개 커버', 9000), item(12, '참숯 베개 커버 대형', 8800)], fell = p => { const o = []; for (let i = 59; i >= 1; i--) o.push({ date: day(i), price: 10000 }); o.push({ date: day(0), price: p }); return PS.statsFrom(o); };
    const d = await ask('오늘 싸게 나온 베개 커버 있어?', DROPS, { query: '베개 커버', hist: it => fell(it.lprice) });
    check(d.shown[0].name === '참숯 베개 커버 대형', '회사 이름이 아닌 글자를 보고 먼저 권하지 않는다', d.shown.map(x => x.name));

    // 해외에서 부쳐 오는 상품은 이름 앞의 «[해외]» 를 떼면서 그 말까지 사라졌다.
    const name = t => Lite._internal.shortName(t);
    const MARKED = { '[해외] 로지텍 G304 무선 게이밍 마우스, 12000 DPI': '해외직구', '[해외직구] Apple 에어팟 4세대': '해외직구', '신상 Xiaomi Redmi Note 14 5G 스마트폰 CN 버전': '해외판', '삼성전자 갤럭시 버즈4 프로 라틴 아메리칸 버전, 블랙': '해외판', '아마존 에코닷 5세대 일본내수': '해외판' };
    check(Object.entries(MARKED).every(([t, tag]) => CK.abroadTag(t) === tag && name(t).endsWith(`(${tag})`)), '해외에서 오는 상품과 해외판은 이름 뒤에 그렇게 적는다', Object.keys(MARKED).map(name));
    const HOME = ['KZ 헤드셋 업그레이드 버전', '로랜텍 SE버전 스타일러스 펜', '리모컨버전 무선 마사지기', '릴렉온 해외여행 와이어락 자물쇠', '에어팟 4세대 일반버전', 'EU 플러그 여행용 어댑터', '존글로벌 스텐 도마'];
    check(!HOME.some(CK.isAbroad), '«업그레이드 버전» · «해외여행» 은 해외판이 아니다', HOME.filter(CK.isAbroad));
    const MICE = [item(21, '[해외] 로지텍 G304 무선 게이밍 마우스, 12000 DPI', 31000), item(22, '로지텍 G304 LIGHTSPEED 무선 게이밍 마우스', 39900)];
    const m = await ask('로지텍 G304 얼마야?', MICE, { query: '로지텍 G304' }), k = await ask('로지텍 G304 얼마야?', MICE.slice(0, 1), { query: '로지텍 G304' });
    check(m.shown[0].name === '로지텍 G304 LIGHTSPEED 무선 게이밍 마우스' && /\(해외직구\)/.test(k.first), '국내에서 파는 것을 먼저 보고, 해외직구뿐이면 그렇다고 적는다', [m.shown.map(x => x.name), k.first]);

    // 상품 하나를 콕 집어 다른 것을 물었는데 «추천해요» 로 시작했다.
    const SWITCH = [item(31, '닌텐도 스위치2 본체 BEE-001', 775790)];
    const st = await ask('닌텐도 스위치 2 재고 있어?', SWITCH, { query: '닌텐도 스위치 2' }), rec = await ask('닌텐도 스위치 2 추천해줘', SWITCH, { query: '닌텐도 스위치 2' }), kind = await ask('블랙야크 등산화 있어?', [item(32, '블랙야크 경량 등산화 타이탄D', 139000)], { query: '블랙야크 등산화' });
    check(/^\*\*재고는 판매처에서/.test(st.first) && /지금 775,790원이에요/.test(st.r.text) && !/추천/.test(st.r.text), '재고를 물으면 모른다고 먼저 말하고, 추천하지 않고 값을 알려 준다', st.r.text);
    check(/추천해요/.test(rec.first) && /추천해요/.test(kind.first), '추천해 달라거나 종류를 물으면 추천으로 답한다', [rec.first, kind.first]);

    // «로얄캐닌 말티즈 전용 사료» 를 로얄캐닌 제품에 끼우는 물건으로 읽어 «찾지 못했다» 고 했다.
    const near = ['프리미엄 특가 상품 1개', '국내산 신형 고급형 세트 2개입'], is = ([q, t]) => CK.matcher(q, [t, ...near], { searched: q }).of(t).level !== 'other';
    const THEIRS = [['로얄캐닌 강아지 사료', '로얄캐닌 어덜트 말티즈 전용 애견사료, 닭, 1.5kg, 1개'], ['퍼실 세제', '퍼실 딥클린 드럼 전용 액체세제 2.7L'], ['테팔 프라이팬', '테팔 인덕션 전용 프라이팬 28cm'], ['스타벅스 캡슐 커피', '스타벅스 네스프레소 호환 캡슐 커피 파이크 플레이스, 10개입'], ['로지텍 키보드', '로지텍 MX Keys S 맥 전용 무선 키보드'], ['LG 모니터', 'LG 울트라기어 지싱크 호환 게이밍모니터 27GS60F'],
      ['LG 냉장고', 'LG 오브제컬렉션 김치전용고 328L 냉장고'], ['필립스 면도기', '필립스 충전용 면도기 S1000'], ['샘표 꽁치', '샘표 김치찌개 전용 꽁치 통조림'], ['닌텐도 게임', '닌텐도 스위치2 전용 게임 마리오카트 월드'],
      ['스타벅스 네스프레소 캡슐', '스타벅스 네스프레소 호환 캡슐 커피 하우스 블렌드'], ['스타벅스 돌체구스토 캡슐', '스타벅스 돌체구스토 호환 캡슐 커피 카라멜 마키아또'], ['레이저 엑스박스 헤드셋', '레이저 카이라 엑스박스 전용 게이밍 헤드셋']];
    const FITS = [['다이슨 청소기', '초경량 레이저 라이트 다이슨 V7 V8 V10 V11 호환 헤드, 1개'], ['삼성 이어폰', '삼성 갤럭시 호환 C타입 유선 이어폰, 화이트'], ['애플 이어폰', '애플 삼성 호환 유선 이어폰 커널형'], ['애플 이어폰', '애플 아이폰 갤럭시 호환 C타입 유선 이어폰'], ['LG 건조기', 'LG 건조기 전용 드라이시트 80매'], ['테팔 에어프라이어', '테팔 에어프라이어 전용 종이호일 100매'], ['네스프레소 커피머신', '네스프레소 버츄오 호환 재사용 캡슐'], ['샤오미 청소기', '샤오미 물걸레패드로봇청소기 X10+ X20+ 호환']];
    check(THEIRS.every(is), '누가·어디에 쓰는지를 적은 «전용» 이나 다른 회사 기기에 맞춘 «호환» 은 그 회사 것이다', THEIRS.filter(x => !is(x)));
    check(!FITS.some(is), '그 회사 제품에 끼우는 물건은 그 회사 것이 아니다', FITS.filter(is));
    // «다이슨 필터» 처럼, 기계에 맞으면 되는 물건은 다른 회사 것도 맞는 답이다.
    const SUITS = [['닌텐도 스위치 컨트롤러', '8비트도 닌텐도 스위치 호환 무선 컨트롤러'], ['엑스박스 컨트롤러', '레이저 울버린 엑스박스 호환 컨트롤러'], ['닌텐도 스위치 게임', '젤다의 전설 닌텐도 스위치 전용 게임'], ['HP 프린터 잉크', 'HP 호환 잉크 682 검정'], ['돌체구스토 캡슐', '카누 돌체구스토 호환 캡슐 커피']];
    check(SUITS.every(is) && !is(['네스프레소 캡슐 커피머신', '스타벅스 네스프레소 호환 캡슐 커피']) && !is(['네스프레소 캡슐 커피머신', '플랜잇 네스프레소 호환 캡슐 커피머신']) && !(C.wanted('네스프레소 캡슐 커피머신', near) || {}).fitted && !!(C.wanted('네스프레소 캡슐', near) || {}).fitted, '컨트롤러 · 캡슐 · 잉크 · 게임은 그 기계에 맞으면 된다', SUITS.filter(x => !is(x)));
    judge('네스프레소 캡슐', [['same', '네스프레소 오리지널 캡슐 리스트레토 10개입'], ['maybe', '스타벅스 네스프레소 호환 캡슐 커피 하우스 블렌드', 'fits']]);
    const POD = [item(51, '스타벅스 네스프레소 호환 캡슐 커피 하우스 블렌드', 7900), item(52, '네스프레소 오리지널 캡슐 리스트레토 10개입', 9900)], pod = await ask('네스프레소 캡슐 추천해줘', POD, { query: '네스프레소 캡슐' });
    check(/^네스프레소 오리지널/.test(pod.shown[0].name) && !/적혀 있지 않아요/.test(pod.r.text), '그 회사가 만든 것이 먼저다', pod.shown.map(x => x.name));
    const made = [['스타벅스', '스타벅스 텀블러 전용 실리콘 뚜껑', '텀블러', true], ['테팔', '테팔 인덕션 전용 프라이팬', '프라이팬', false], ['LG', 'LG 식기세척기 전용 세제', '세제', true], ['퍼실', '퍼실 식기세척기 전용 세제', '세제', false], ['닌텐도', '닌텐도 스위치 호환 무선 컨트롤러', '컨트롤러', true], ['다이슨', '다이슨 카펫 전용 헤드', '청소기', true]];
    check(made.every(([maker, t, thing, yes]) => C.madeFor([maker], t, { maker, thing }) === yes), '찾는 물건 이름이 «전용» 바로 앞에 오면 거기에 끼우는 물건이다', made.filter(([maker, t, thing, yes]) => C.madeFor([maker], t, { maker, thing }) !== yes));

    // «이어폰 TOP10 추천해줘» 의 TOP10 을 제품 번호로 읽어 «찾지 못했다» 고 했다.
    const EARS = [item(41, '브리츠 무선 커널형 블루투스 이어폰 화이트', 18900), item(42, 'QCY 노이즈캔슬링 무선 이어폰 블랙', 25900)];
    for (const [q, query] of [['무선 이어폰 TOP10 추천해줘', '무선 이어폰 TOP10'], ['무선 이어폰 베스트 5', '무선 이어폰 베스트 5'], ['무선 이어폰 순위 1위 뭐야?', '무선 이어폰']]) {
      const x = await ask(q, EARS, { query });
      check(x.card && !NOTFOUND.test(x.r.text) && /^판매 순위는 알 수 없어서/.test(x.first) && x.searched[0] === '무선 이어폰', `«${q}» 에는 순위를 모른다고 말하고 골라 준다`, [x.searched, x.r.text]);
    }
    const RANK = { '남성 패딩 베스트 5만원 이하': 0, '경량 베스트 100 사이즈': 0, '샤넬 No.5 향수': 0, '탑텐 패딩': 0, '나시 탑 3개 세트': 0, '노트북 best 10': 1, '이어폰 탑5': 1, 'No.1 이어폰': 1 };
    check(Object.entries(RANK).every(([q, on]) => (C.unranked(q) !== q) === !!on), '조끼(베스트)와 향수 이름은 순위가 아니다', Object.keys(RANK).map(C.unranked));
  }

  section('23. 진짜 GPT 세 번째 시험(2026-12-28)에서 드러난 것 — 질문 읽기');
  {
    const plan = q => ({ query: q }), ctx = (...items) => ({ input: { view: { source: 'chat' }, contextProducts: items.map(it => ({ productId: it.productId, vendorItemId: it.vendorItemId, title: it.title, mall: '쿠팡', mallId: '쿠팡' })) }, context: items });
    const NOPLAN = { search: false, query: '', queries: [] };
    // 때를 말하는 말은 상품 이름이 아니다. «설날 선물» · «겨울 이불» 의 설날과 겨울은 이름이다.
    const CORE = { '비스포크 냉장고 지금 사는 게 나아 설날에 사는 게 나아?': '비스포크 냉장고', '아이폰 17 지금 살까 블프까지 기다릴까': '아이폰 17', '쿠쿠 밥솥 이번 주에 살까 다음 주에 살까': '쿠쿠 밥솥', '설날 선물 추천해줘': '설날 선물', '겨울 이불 추천': '겨울 이불', '크리스마스 트리 얼마야': '크리스마스 트리', '맥북 에어 지금 사면 손해야?': '맥북 에어', '그럼 소니로 할게': '소니',
      '10만원 선물 추천해줘': '선물', '3만원 선풍기': '선풍기', '10만원 대형 모니터': '대형 모니터', '이어폰 5만원 내외로 추천': '이어폰', '친구 결혼 선물 10만원 안팎으로': '친구 결혼 선물', '3만원 선에서 이어폰': '이어폰' };
    for (const [q, want] of Object.entries(CORE)) check(C.coreQuery(q) === want, `«${q}» 에서 찾는 것은 «${want}»`, C.coreQuery(q));
    const CUT = ['비스포크 냉장고', '비비고 만두', '비타민', '비누', '좋은느낌 생리대', '인기척 센서등', '좀약', '최고급 이불', '스트레스볼'];
    check(CUT.every(q => Lite._internal.stripModifiers(q) === q) && Lite._internal.stripModifiers('좋은 러닝화 추천해줘') === '러닝화' && Lite._internal.stripModifiers('비싼 가방') === '가방', '꾸미는 말을 떼다가 이름을 자르지 않는다', CUT.map(Lite._internal.stripModifiers));

    // 이름 있는 상품을 지금 살지 물었는데 일반 질문으로 보고 «확인할 수 없어요» 라고 했다.
    const BESPOKE = [item(1, '마이디어 글라스도어 362L 스탠딩 냉장고, 화이트', 837000), item(2, '삼성전자 비스포크 852L 2도어 양문형 냉장고', 1169000)];
    const fridge = await ask('비스포크 냉장고 지금 사는 게 나아 설날에 사는 게 나아?', BESPOKE, { plan: NOPLAN, say: () => ({ text: '설날 할인 여부는 확인할 수 없어요.', picks: [] }) });
    check(fridge.searched[0] === '비스포크 냉장고' && fridge.card && /비스포크/.test(fridge.card.title) && /지금 1,169,000원이에요/.test(fridge.r.text), '이름 있는 상품을 지금 살지 물으면 그 상품의 기록으로 답한다', [fridge.searched, fridge.r.text]);
    for (const q of ['에어컨 지금 사야 해 여름에 사야 해?', '맥북 언제 사는 게 싸', '블프에 뭐 사야 해?', '전세 살까 월세 살까', 'OLED 랑 LCD 차이가 뭐야']) {
      const x = await ask(q, BESPOKE, { plan: NOPLAN, say: () => ({ text: '일반적으로 그래요.', picks: [] }) });
      check(!x.searched.length, `«${q}» 는 상품 하나를 묻는 말이 아니다`, x.searched);
    }
    const SONY = item(11, '소니 가벼운 노이즈 캔슬링 헤드폰 WH-CH730N', 148850), BOSE = item(12, '보스 QC 울트라 헤드폰', 429000);
    const chose = await ask('그럼 소니로 할게. 지금 사면 돼?', [item(13, '소니가 황토가마에 구운 프리미엄믹스넛', 11400)], { plan: NOPLAN, ...ctx(SONY, BOSE) });
    check(!chose.searched.length && chose.card && chose.card.productId === '11', '화면에 있는 회사 이름을 말하면 새로 찾지 않는다', [chose.searched, chose.r.text]);

    const XM5 = item(14, '소니 노이즈캔슬링 헤드폰 WH-1000XM5', 398000), here = await ask('WH-1000XM5 지금 살까?', [XM5], { plan: NOPLAN, ...ctx(XM5) }), away = await ask('WH-1000XM5 지금 살까?', [XM5], { plan: NOPLAN });
    check(!here.searched.length && away.searched.length === 1 && [here, away].every(x => /지금 398,000원이에요/.test(x.r.text)), '화면에 있는 그 상품이면 다시 찾지 않고, 없으면 찾는다', [here.searched, away.searched, here.r.text, away.r.text]);
    const two = await ask('소니 헤드폰 지금 살까?', [item(15, '소니 WH-CH520 무선 헤드폰', 59000)], { plan: NOPLAN, ...ctx(XM5, SONY) });
    check(!two.searched.length, '화면에 그 회사 헤드폰이 있으면 새로 찾지 않는다', [two.searched, two.r.text]);

    // 제품 이름만 말해도 어느 제품인지 안다 — 다른 회사 냉장고와 노트북이 똑같이 맞는 것으로 남았다.
    judge('비스포크 냉장고', [['same', '삼성전자 비스포크 852L 2도어 양문형 냉장고 방문설치'], ['same', '삼성전자 Bespoke AI 905L 4도어 냉장고 방문설치'], ['other', '마이디어 글라스도어 362L 스탠딩 냉장고, 화이트 글라스', 'model']]);
    judge('맥북', [['same', 'Apple 맥북 에어 13 M5칩'], ['other', '삼성전자 갤럭시북5 프로 노트북', 'model'], ['other', '맥북 클리어 하드 케이스 + 키스킨, 투명, 1개', 'thing']]);
    judge('에어랩', [['same', '다이슨 에어랩 오리진 멀티 스타일러 앤 드라이어'], ['other', '차홍 에어 스타일러 1400W, CHC2025CAS', 'model']]);
    judge('갤럭시 버즈', [['same', '삼성전자 갤럭시 버즈3 FE 블루투스 이어폰'], ['other', '브리츠 무선 블루투스 이어폰 ANC ENC 노이즈캔슬링', 'model']]);
    check(['요가 매트', '원터치 텐트', '버티컬 마우스', '맥북 케이스', '소고기 300 그램', '무선 이어폰'].every(q => !(C.wanted(q, []) || {}).solo), '«요가 매트» 의 요가는 노트북 이름이 아니다');
    judge('코드제로 청소기', [['same', 'LG전자 코드제로 오브제컬렉션 A9S 청소기'], ['other', '크린포유 LG 코드제로 무선 청소기 A9 A9S 오브제 LED 프리미엄 슬림 헤드, 1개', 'thing']]);
    judge('젠북 노트북', [['same', 'ASUS 젠북 S14 노트북 UX5406SA'], ['other', 'ASUS 19V 3.42A 65W 어댑터 ZenBook VivoBook 전용 충전기, 1개', 'thing']]);

    // «말티즈인데 눈물이 많아» — 눈물은 물건이 아니라 조건이다.
    const FEED = [item(21, '하우펫 소프트 사료 말티즈 1.8kg/가수분해 연어+닭 함유', 17000), item(22, '강아지 밀웜 7kg 눈물 알러지 다이어트 말티즈 사료', 72000), item(23, '맛잘알 전연령 강아지 말티즈 소프트사료', 23900)];
    const tears = (say) => ask('강아지 사료 추천해줘. 말티즈인데 눈물이 많아', FEED, { query: '말티즈 눈물 관리 사료', say });
    const feed = await tears(seen => ({ text: `눈물·알러지 관련 사료로 표시되고 말티즈도 명시된 「${(seen.find(l => /하우펫/.test(l.name)) || {}).name}」이 조건에 가장 잘 맞아요. 다만 상품명에는 연어+닭이 적혀 있으니 성분을 확인하세요.`, picks: [(seen.find(l => /하우펫/.test(l.name)) || {}).ref] }));
    check(/눈물/.test(feed.shown[0].title) && /「눈물」/.test(feed.shown.find(l => /하우펫/.test(l.name)).unclear || ''), '말한 조건이 이름에 적힌 것이 먼저고, 안 적힌 것은 안 적혔다고 알려 준다', feed.shown.map(l => [l.name, l.unclear]));
    check(/상품 이름에 「눈물」이 적혀 있지 않아요/.test(feed.r.text) && !/표시되고/.test(feed.r.text), '적혀 있지 않은 것을 적혀 있다고 한 문장은 뺀다', feed.r.text);
    check(/\n\n상품명에는 연어\+닭이/.test(feed.r.text), '앞 문장을 뺐으면 «다만» 으로 시작하지 않는다', feed.r.text);
  }

  section('24. 진짜 GPT 세 번째 시험(2026-12-28)에서 드러난 것 — 답');
  {
    const says = (s, title, specs) => CK.unfounded(s, { title, name: '', price: 1, specs }, null);
    const FALSE_LABEL = [['「눈물」용으로 표시된 사료예요.', '하우펫 소프트 사료 말티즈'], ['무향이라고 명시된 제품이에요.', '에코블랑 유아 세탁세제'], ['상품명에 방수가 적혀 있어요.', '브리츠 이어폰'], ['국산으로 표기된 제품이에요.', '배대감 찹쌀가루'], ['말티즈 전용이고 저자극으로 표시된 제품이에요.', '하우펫 말티즈 사료']];
    const TRUE_LABEL = [['아기 세탁용이라고 명시된 무향 제품이에요.', '에코블랑 유아 세탁세제 무향'], ['경량이 명시된 제품이에요.', '소니 가벼운 노이즈 캔슬링 헤드폰'], ['배터리 사용 시간이 명시된 상품은 이것뿐이에요.', '브리츠 이어폰'], ['방수가 적혀 있지 않아요.', '브리츠 이어폰'], ['에어5·에어4 호환으로 적혀 있어요.', '아이패드 에어 케이스'], ['강아지용으로 표시된 사료예요.', '로얄캐닌 말티즈 어덜트'], ['무선으로 표시돼 있어요.', 'QCY 블루투스 이어폰']];
    check(FALSE_LABEL.every(([s, t]) => says(s, t) === 'UNVERIFIED_LABEL'), '이름에 없는 성질을 «표시된 · 명시된» 이라고 하면 뺀다', FALSE_LABEL.filter(([s, t]) => says(s, t) !== 'UNVERIFIED_LABEL'));
    check(TRUE_LABEL.every(([s, t]) => says(s, t) !== 'UNVERIFIED_LABEL'), '정말 적혀 있는 것과 적혀 있지 않다는 말은 남긴다', TRUE_LABEL.filter(([s, t]) => says(s, t) === 'UNVERIFIED_LABEL'));
    check(says('사양에 무향으로 표시돼 있어요.', '세탁세제', '향 무향') === '', '상품 정보에 있는 말이면 남긴다');

    const NS2 = [item(8, '닌텐도 스위치2 본체 BEE-001', 775790)], is2 = await ask('닌텐도 스위치 2 있어?', NS2, { query: '닌텐도 스위치 2' });
    check(/지금 775,790원이에요/.test(is2.first) && !/추천/.test(is2.first), '상품 하나를 콕 집은 말에는 추천 대신 값부터 말한다', is2.r.text);

    // 재고만 물었을 때 — 이름만 늘어놓고 카드를 붙이지 않았다.
    const WRAP = [item(1, '다이슨 에어랩 오리진 멀티 스타일러 앤 드라이어', 399000), item(2, '다이슨 에어랩 id 멀티 스타일러 앤 드라이어', 499000), item(3, '다이슨 에어랩 코안다2x 멀티 스타일러 앤 드라이어', 692550)];
    const names = seen => ({ text: `목록에는 「${seen[0].name}」, 「${seen[1].name}」가 있지만, 재고 정보는 없어 품절 여부를 확인할 수 없어요. 판매처에서 재고를 확인해 주세요.`, picks: [] });
    const sold = await ask('다이슨 에어랩 품절이야?', WRAP, { query: '다이슨 에어랩', say: names });
    check(sold.first === '**재고는 판매처에서 확인해 주세요.**' && sold.r.items.length === 3 && (sold.r.text.match(/재고/g) || []).length === 1, '재고를 물으면 모른다고 한 번만 말하고, 눌러서 확인할 상품을 붙인다', sold.r.text);
    check(V.asksStock('재입고 언제 돼?') && !V.asksStock('이어폰 추천해줘'), '재입고를 물어도 재고를 묻는 말이다');

    const fall = it => { if (it.productId !== '1') return steady(it.lprice); const o = []; for (let i = 59; i >= 0; i--) o.push({ date: day(i), price: i % 20 < 4 ? it.lprice * 0.8 : it.lprice }); o[59].price = it.lprice; return PS.statsFrom(o); };
    const dear = await ask('다이슨 에어랩 품절이야?', WRAP.slice(0, 2), { query: '다이슨 에어랩', say: names, hist: fall }), deal = await ask('다이슨 에어랩 얼마야?', WRAP.slice(0, 2), { query: '다이슨 에어랩', say: names, hist: fall });
    check(/기다리세요/.test(dear.r.text) && !/기다리기 어려우면/.test(dear.r.text) && /기다리기 어려우면/.test(deal.r.text), '값을 물었을 때만 바로 살 만한 것을 덧붙인다', [dear.r.text, deal.r.text]);
    const which = await ask('다이슨 에어랩 얼마야?', WRAP, { query: '다이슨 에어랩', say: () => ({ text: '에어랩은 종류가 여러 가지예요. 어느 것을 찾으세요?', picks: [] }) });
    check(/지금 399,000원이에요/.test(deal.first) && deal.r.items.length === 2 && /어느 것을 찾으세요\?/.test(which.r.text) && !(which.r.items || []).length, '값을 물었는데 이름만 늘어놓으면 값을 보여 주고, 되묻는 글은 그대로 둔다', [deal.first, which.r.text]);

    // «A 얼마야?» 다음의 «그럼 B는?» 은 B 의 값을 묻는 말이다.
    const MX = [item(5, '로지텍 MX 애니웨어 3S 무선 마우스', 63270)], MEM = require('../api/_convstate'), turn = q => ({ input: { memory: MEM.resolve(MEM.resolve(null, [], q, {}).next, [{ role: 'user', content: q }, { role: 'assistant', content: '「로지텍 MX 마스터 3S」 지금 93,590원이에요.' }], '그럼 애니웨어 3S는?', {}), history: [{ role: 'user', content: q }, { role: 'assistant', content: '「로지텍 MX 마스터 3S」 지금 93,590원이에요.' }], lastProduct: '로지텍 MX 마스터 3S', view: { source: 'chat' } } });
    const next = (before, q) => ask(q, MX, { query: '로지텍 MX 애니웨어 3S', ...turn(before), say: seen => ({ text: `「${seen[0].name}」는 63,270원이에요. 다만 찾으신 MX 마스터 3S와는 다른 모델이에요. 손이 작은 분께 맞는 크기예요.`, picks: ['P1'] }) });
    const price = await next('로지텍 MX 마스터 3S 얼마야?', '그럼 애니웨어 3S는?'), when = await next('로지텍 MX 마스터 3S 지금 사도 돼?', '애니웨어 3S는요?'), pick = await next('마우스 추천해줘', '애니웨어 3S는?');
    check(/지금 63,270원이에요/.test(price.first) && !/추천/.test(price.first), '앞에서 값을 물었으면 값으로 답한다', price.r.text);
    check(/사세요|기다리세요|지켜보세요|좋아요|어려워요/.test(when.first) && !/추천/.test(when.first), '앞에서 살 때를 물었으면 살 때로 답한다', when.r.text);
    check(/추천해요/.test(pick.first), '앞에서 추천을 물었으면 추천으로 답한다', pick.r.text);
    // «무게는?» 은 다른 상품의 이름이 아니다 — 앞에서 살 때를 물었어도 살 때로 답하지 않는다.
    const heavy = await ask('무게는?', MX, { query: '로지텍 MX 애니웨어 3S 무게', ...turn('로지텍 MX 애니웨어 3S 지금 사도 돼?'), say: () => ({ text: '상품 정보에 무게는 나와 있지 않아요. 판매처에서 확인해 주세요.', picks: [] }) });
    check(!/사세요|기다리세요|지켜보세요|좋아요\.\*/.test(heavy.first), '성질을 물었는데 살 때부터 말하지 않는다', heavy.r.text);
    const other = Lite._internal.otherName, OTHER = { '애니웨어 3S는요?': '로지텍 MX 애니웨어 3S', '아이폰 17 프로는?': '아이폰 17 프로', '프로 맥스는?': '아이폰 17 프로 맥스', '갤럭시 S25 울트라는요?': '갤럭시 S25 울트라', '그럼 헤드폰은?': '헤드폰', '삼성 제트는?': '삼성 제트 무선청소기', 'LG 그램 17인치는?': 'LG 그램 17인치', '소니 이어폰은?': '소니 이어폰' };
    const SAME = { '무게는?': '에어팟 프로 3 무게', '에어팟 4 무게는?': '에어팟 4 무게', '블루투스 5.3은?': '에어팟 프로 3 블루투스 5.3', '256GB는?': '아이폰 17 256GB', '화이트는?': '에어팟 맥스 화이트', '중고는?': '에어팟 프로 3 중고', '갤럭시 S25 카메라는?': '갤럭시 S25 카메라', '배송비는?': '에어팟 프로 3 배송비' };
    check(Object.entries(OTHER).every(([q, k]) => other(q, [k])) && !Object.entries(SAME).some(([q, k]) => other(q, [k])), '다른 상품의 이름과 보던 상품의 성질을 가른다', [Object.keys(OTHER).filter(q => !other(q, [OTHER[q]])), Object.keys(SAME).filter(q => other(q, [SAME[q]]))]);
    const mixed = await next('지금 사도 되는 마우스 추천해줘', '애니웨어 3S는?');
    check(/추천해요/.test(mixed.first), '앞에서 «지금 사도 되는 것을 추천해줘» 라고 했으면 추천으로 답한다', mixed.r.text);
    const recall = await ask('애니웨어 3S는?', MX, { query: '로지텍 MX 애니웨어 3S', input: { history: [{ role: 'user', content: '마우스 추천해줘' }, { role: 'assistant', content: '「레이저 바실리스크 울트라 게이밍 마우스」를 추천해요.' }], view: { source: 'chat' } }, say: () => ({ text: '「레이저 바실리스크 울트라 게이밍 마우스」보다 작고 가벼워요.', picks: ['P1'] }) });
    check(/바실리스크/.test(recall.r.text), '앞 대화에 나온 상품 이름은 지어낸 것이 아니다', recall.r.text);
    check(!/다른 모델/.test(price.r.text) && /손이 작은 분께/.test(price.r.text) && !/<조건>[^<]*마스터/.test(price.prompt), '새로 물은 상품을 두고 앞 상품과 다르다고 하지 않는다', price.r.text);

    // 살 때를 물었는데 기록이 하루뿐인 것을 골라 «모른다» 고 했다.
    const TV = [item(6, 'LG전자 올레드 TV 65인치 OLED65B4', 1311450), item(7, 'LG전자 65인치 올레드 TV evo OLED65C4', 1784520)], short = it => (it.productId === '6' ? PS.statsFrom([{ date: day(0), price: it.lprice }]) : steady(it.lprice));
    const tv = await ask('LG 올레드 TV 65인치 지금 사도 돼?', TV, { query: 'LG 올레드 TV 65인치', hist: short, say: seen => ({ text: '화질이 좋은 편이에요.', picks: [(seen.find(l => l.price === 1311450) || {}).ref] }) });
    check(tv.shown[0].price === 1784520 && !/판단하기 어려워요/.test(tv.first) && tv.card.productId === '7', '똑같이 맞으면 판정할 수 있는 것으로 답한다', tv.r.text);
    check(/1,311,450원이 더 싸지만, 가격 기록이 아직 적어요/.test(tv.r.text), '기록이 적은 더 싼 것도 한 줄로 알린다', tv.r.text);
    const lone = await ask('LG 올레드 TV 65인치 지금 사도 돼?', TV.slice(0, 1), { query: 'LG 올레드 TV 65인치', hist: short });
    check(/판단하기 어려워요/.test(lone.first) && !/더 싸지만/.test(lone.r.text), '그것뿐이면 모른다고 한다', lone.r.text);

    // «10만원 정도» 에 26,900원짜리를 첫째로 권했다.
    const GIFT = { '부모님 선물 10만원대': [item(31, '하루견과 견과담은 10종 선물세트 1.85kg', 83900), item(32, '부모님 감사패 순금 상패 어버이날 선물', 96030)], '마사지기': [item(33, 'Rotima 목 어깨 마사지기 무선 온열', 26900), item(34, '메이홉 갈바닉 마사지기 쿨링', 79800)], '홍삼 선물세트': [item(35, '아띠래빗 까꿍놀이 아기 병풍 + 토끼 거울 세트', 58000), item(36, '제주투어패스 24시간권', 52000)] };
    const gift = (q, more) => ask(q, null, { find: k => GIFT[k] || [], query: '마사지기', plan: { queries: ['마사지기', '홍삼 선물세트'] }, ...more });
    const parents = await gift('부모님 선물 10만원 정도로 추천해줘');
    check(parents.searched.includes('부모님 선물 10만원대') && parents.shown.length === 3 && parents.shown.every(l => l.price >= 50000 && !/병풍|투어패스/.test(l.name)), '말한 값 가까이의 선물을 더 찾고, 훨씬 싼 것과 상관없는 것은 뺀다', [parents.searched, parents.shown.map(l => l.name)]);
    const under = await gift('부모님 선물 10만원 이하로 추천해줘');
    check(!under.searched.includes('부모님 선물 10만원대') && under.shown.some(l => l.price === 26900), '«이하» 라고 하면 싼 것도 맞다', [under.searched, under.shown.map(l => l.price)]);
    // 받을 사람은 상품의 조건이 아니다 — 견과 선물세트에 «「부모님」이 적혀 있지 않아요» 라고 했다.
    const NAMES3 = ['설화수 자음생 선물세트', '부모님 감사패 순금 어버이날 선물', '남성용 체인 목걸이'], told = q => { const M = CK.matcher(q, NAMES3, { searched: q }); return NAMES3.map(t => M.of(t).level).join(' '); };
    check(['부모님 선물', '남자친구 선물', '회사 동료 답례 선물', '초등학생 선물'].every(q => told(q) === 'same same same'), '선물에 받을 사람이 안 적힌 것은 흠이 아니다', ['부모님 선물', '남자친구 선물', '회사 동료 답례 선물', '초등학생 선물'].map(told));
    check(told('여자친구 선물') === 'same same near' && told('여성 목걸이') === 'maybe maybe near' && /^maybe/.test(told('어린이 헤드폰')), '여자친구 선물에 남성용이라고 적힌 것은 가리고, 선물이 아니면 그대로 조건으로 본다', ['여자친구 선물', '여성 목걸이', '어린이 헤드폰'].map(told));
    const cheap = await ask('이어폰 10만원 정도로 추천해줘', [item(37, '브리츠 무선 이어폰', 21900), item(38, 'QCY 무선 이어폰', 25900)], { query: '무선 이어폰' });
    check(/^10만원 안팎의 상품은 찾지 못해서, 더 싼 상품을 보여 드려요/.test(cheap.first) && cheap.card, '가까운 값이 하나도 없으면 그렇다고 먼저 말한다', cheap.r.text);

    // 첫 줄에서 한 말을 그대로 되풀이하는 문장, 목록에 없는 상품을 지어낸 문장.
    const OWN = { ref: 'P1', name: '로지텍 MX 애니웨어 3S 무선 마우스', title: '로지텍 MX 애니웨어 3S 무선 마우스', price: 63270, priceText: '63,270원', timing: { call: 'wait', head: '지금은 기다리세요', why: '7일 전에는 60,790원이었어요. 최근 두 달 사이 5번 내렸어요.', target: 60790 } };
    const left = (s, o) => V.check(s, [OWN], OWN, '얼마야?', o || {}).text;
    check(!left(`「${OWN.name}」는 63,270원이에요.`) && !left('최근 두 달 사이 5번 내렸으며 7일 전에는 60,790원이었어요.'), '값과 기록을 다시 적기만 한 문장은 뺀다');
    check(left('63,270원이면 형제 모델인 마스터보다 부담이 적어요.') && left(`「${OWN.name}」는 63,270원이고 손이 작은 분께 맞아요.`), '새로 알려 주는 것이 있으면 남긴다');
    check(!left('무난한 건 「Rotima 목 어깨 마사지기 무선 온열 강력 저소음」이에요.') && left('무난한 건 「Rotima 목 어깨 마사지기 무선 온열 강력 저소음」이에요.', { told: '앞에서 본 「Rotima 목 어깨 마사지기 무선 온열 강력 저소음」' }) && left('「로지텍 애니웨어 무선 마우스」는 가벼워요.'), '목록에도 앞 대화에도 없는 상품 이름은 뺀다');
  }

  section('25. 상품 이름에서 읽는 사양');
  {
    const { extractSpecs, formatSpec } = require('../api/_specs'), of = t => extractSpecs(t).specs;
    const READ = [['키친아트 렉스 오븐형 에어프라이어 대용량 24L', { capacity_ml: 24000 }], ['삼성 정품 22.5W 고속충전기', { power_w: 22.5 }], ['CJ 햇반 백미 1.13kg', { weight_g: 1130 }], ['애플 아이패드 10.95인치 128GB', { size_inch: 10.95 }], ['락앤락 물병 1,000ml', { capacity_ml: 1000 }],
      ['듀얼 모니터 27인치 165Hz', { size_inch: 27, refresh_hz: 165 }], ['레노버 노트북 램 16GB SSD 512GB', { ram_gb: 16, storage_gb: 512 }], ['물티슈 100매, 10팩', { count: 10 }], ['베이스어스 PD100W 충전기', { power_w: 100 }]];
    for (const [t, want] of READ) check(Object.entries(want).every(([k, v]) => of(t)[k] === v), `${t} → ${JSON.stringify(want)}`, of(t));
    const NOTHING = [['LG 그램 17인치 노트북', 'ram_gb'], ['LG 그램 16인치 노트북', 'ram_gb'], ['쿠첸 압력밥솥 CHP-264L', 'capacity_ml'], ['레노버 노트북 WIN11 탑재', 'model'], ['선크림 SPF50 대용량', 'model'], ['무드등 6개 조작 버튼', 'count'], ['시계줄 80~81cm', 'length_cm'], ['SSD 500GB~4TB 외장하드', 'storage_gb']];
    for (const [t, key] of NOTHING) check(of(t)[key] === undefined, `${t} 에서 ${key} 를 지어내지 않는다`, of(t));
    check(formatSpec('weight_g', 1130) === '1.13kg' && formatSpec('capacity_ml', 24000) === '24L', '읽은 숫자를 그대로 적는다', [formatSpec('weight_g', 1130), formatSpec('capacity_ml', 24000)]);
  }

  section('26. 딸린 물건 · 빌려 쓰는 상품 · 김치냉장고');
  {
    const of = (q, t) => CK.matcher(q, [t], { searched: q }).of(t);
    // «제일 싼 노트북» 을 물으면 노트북 공책이 가장 싼 노트북이 되었다. 파는 것은 맨 뒤나 맨 앞에 적은 것이다.
    const BESIDE = [['노트북', '삼성 LG 노트북 그램 호환 무소음 블루투스 마우스, 블랙'], ['노트북', '디자인레터스 알파벳 이니셜 무지 노트북 공책'], ['노트북', '[에이치플러스몰] 도킹 스테이션 외장 하드독 복제 백업 지원 리더기 노트북맥북[이마트몰]'], ['노트북', 'DDR4 16GB 25600(PC4-3200AA) 노트북 메모리 1개'], ['노트북', '휴대용 모니터 포터블 노트북 Xbox 호환 PS4 / 5'], ['노트북', '노트북 PC 구매 상담과 견적을 도와드립니다'],
      ['맥북 에어', '맥북에어13 M4 M5 ARAG 고화질 저반사 1매 외부3종'], ['스마트폰', '클리어 반투명 스마트폰 방수팩 힙색 휴대폰'], ['스마트폰', '겨울용 스마트폰 장갑 터치 니트장갑 방한 보온'], ['TV', 'LGTV 리모컨 32LK450/MKJ39927803'], ['카메라', '주닉스 T-180 카메라 1.8M 라이브 방송용 삼각대'],
      ['냉장고', '삼성 냉장고 RM80F91L1XJ 빅아이스메이커 물통 파이프'], ['세탁기', '닥터호스 삼성 WF90F25ADS 호환 드럼 세탁기 호스 배수 연결 연장'], ['건조기', '라비킷 코트너 건조기시트 섬유유연제 비누향 본품'], ['로봇청소기', '드리미 호환 로봇청소기 세제 또롱샵'], ['정수기', '코웨이 아이콘정수기1 자가교체키트 12개월차 CHP-7210N 전용'], ['식기세척기', '넬리 식기세척기세제'], ['공기청정기', '티에스아이 다이슨 공기청정기 TP04 / TP06 / TP07 호환 일체형 프리미엄형'], ['네스프레소 캡슐 커피머신', '스타벅스 네스프레소 캡슐 커피 하우스 블렌드']];
    check(BESIDE.every(([q, t]) => of(q, t).level === 'other'), '기기와 함께 쓰는 물건은 그 기기가 아니다', BESIDE.filter(([q, t]) => of(q, t).level !== 'other'));
    const REAL = [['노트북', '레노버 아이디어패드 Slim3 R5-7533HS OLED Win11홈 노트북'], ['노트북', 'LG 그램 노트북 15인치 + 마우스 + 가방'], ['노트북', '레노버 노트북 15인치 마우스 증정'], ['노트북', '가방 마우스 증정 HP 사무용 노트북 15인치'], ['공기청정기', '샤오미 공기청정기 4 스마트 싱스 호환 화이트'], ['태블릿', '아트란 V11 태블릿 11인치 2K 쿼드스피커 LI109Q, 다크 그레이'], ['태블릿', '미라클엠 미라클탭 10.1 태블릿 PC + 케이스 + 필름'], ['갤럭시 버즈', '삼성전자 갤럭시 버즈3 프로 무선 이어폰'], ['TV', 'LG전자 4K UHD LED 스탠바이미 2 Max TV 스피커'], ['모니터', '크로스오버 27인치 4K UHD IPS 120Hz 피벗 C타입 맥북 호환 모니터'],
      ['무선청소기', '비브르 스톰파워 무선청소기 + 물걸레기트 + 스탠드거치대 + 브러쉬4종 + 필터2개'], ['로봇청소기', '샤오미 로봇청소기 S10 물걸레'], ['공기청정기', '삼성 공기청정기 스마트싱스 호환 블루스카이 3100'], ['노트북 가방', '더스위츠 그릿 메신저 백 노트북 여행 학생 학교 학원 가방'], ['스마트폰 장갑', '여성 롱 니트 장갑 스마트폰 터치장갑 핑거 겨울'], ['노트북 마우스', '삼성 LG 노트북 그램 호환 무소음 블루투스 마우스'], ['TV 리모컨', 'LGTV 리모컨 32LK450/MKJ39927803'], ['식기세척기 세제', '넬리 식기세척기세제']];
    check(REAL.every(([q, t]) => of(q, t).rank < 2), '진짜 그 기기이거나 그 물건을 찾는 말이면 그대로 둔다', REAL.filter(([q, t]) => of(q, t).rank > 1));
    const BOOK = [item(1, '디자인레터스 알파벳 이니셜 무지 노트북 공책', 3900), item(2, '레노버 아이디어패드 Slim3 R5 15인치 노트북', 459000), item(3, '노트북 PC 구매 상담과 견적을 도와드립니다', 1), item(4, 'HP 255R G10 사무용 노트북 256GB', 399000), item(5, '레노버 씽크패드 E14 노트북', 1)];
    const cheap = await ask('제일 싼 노트북 얼마야?', BOOK, { query: '노트북', say: () => ({ text: '', picks: [] }) });
    check(!/공책|구매 상담|(?<![\d,])1원/.test(cheap.r.text) && cheap.r.items.every(x => /아이디어패드|HP/.test(x.title)) && cheap.r.items.length > 0, '가장 싼 노트북으로 공책이나 상담 글을 말하지 않는다', cheap.r.text);
    const packs = await ask('스마트폰 추천해줘', [item(1, '볼틱 IPX8 물놀이 휴대폰 방수팩', 9900), item(2, '메디플릿 스마트폰 터치 겨울 방한 장갑', 12900), item(3, 'BANADA 스마트폰 4단 삼각대 5종 세트', 23900)], { query: '스마트폰', say: () => ({ text: '무난해요.', picks: ['P1'] }) });
    check(/찾지 못했어요/.test(packs.first) && !packs.r.items.length, '딸린 물건만 찾았으면 찾지 못했다고 한다', packs.r.text);

    // 렌탈은 적힌 값이 한 달 요금이다. 사는 값으로도 최저가로도 말하지 않는다.
    const RENT = [item(1, '[렌탈] 위닉스 공기청정기 생활가전 60개월', 15100), item(2, 'LG퓨리케어 공기청정기 렌탈 오브제컬렉션 6년약정', 45900)], BUY = item(3, '위닉스 타워프라임 공기청정기 APRM833', 389000);
    const air = await ask('공기청정기 얼마야?', RENT.concat(BUY), { query: '공기청정기', say: () => ({ text: '', picks: ['P1'] }) });
    check(/389,000원/.test(air.first) && !/15,100원|45,900원/.test(air.r.text), '렌탈의 한 달 요금을 값으로 말하지 않는다', air.r.text);
    const only = await ask('공기청정기 추천해줘', RENT, { query: '공기청정기', say: () => ({ text: '무난해요.', picks: ['P1'] }) });
    check(/^\*\*사서 쓰는 상품은 찾지 못했어요/.test(only.first) && /빌려 쓰는 상품이에요/.test(only.r.text) && !/지금 사세요|사도 좋아요/.test(only.r.text), '렌탈만 있으면 그렇게 밝힌다', only.r.text);
    const asked = await ask('공기청정기 렌탈 추천해줘', RENT, { query: '공기청정기 렌탈', say: () => ({ text: '무난해요.', picks: ['P1'] }) });
    check(/한 달 요금일 수 있어요/.test(asked.r.text) && /판단하기 어려워요/.test(asked.first) && !/지금 사세요|사도 좋아요/.test(asked.r.text), '렌탈을 물으면 한 달 요금일 수 있다고 밝히고 살 때를 말하지 않는다', asked.r.text);
    check(of('렌탈 말고 공기청정기 추천', '코웨이 노블 공기청정기 렌탈').level === 'near' && !CK.isRental('파나소닉 토렌트 헤어드라이어') && !CK.isRental('렌트겐 사진전 도록'), '렌탈이라는 말만 골라 읽는다');

    // 김치냉장고는 냉장고와 다른 물건이다.
    const K = '삼성전자 비스포크 김치플러스 328L 3도어 김치냉장고', N = '삼성전자 비스포크 852L 2도어 양문형 냉장고';
    check(of('비스포크 냉장고', K).level === 'near' && of('비스포크 냉장고', N).level === 'same' && of('김치냉장고', K).level === 'same' && of('김치냉장고', N).level === 'near', '냉장고와 김치냉장고를 가른다', [of('비스포크 냉장고', K).why, of('김치냉장고', N).why]);
    // 물어본 것보다 다른 크기가 더 든 묶음은 값이 다르다.
    check(of('생수 2L 12병', '제주 삼다수 무라벨 실속세트 2L 12병+500ml 20병').level === 'near' && of('생수 2L 12병', '제주 삼다수 2L 12병').level === 'same' && of('휴지 30롤', '크리넥스 휴지 30롤 + 10롤').level !== 'other', '다른 크기가 더 든 묶음을 가른다');
  }

  section('27. 이름에 부속 낱말이 든 진짜 상품');
  {
    const L = require('../api/_ai-lite')._internal, of = (q, t) => CK.matcher(q, [t], { searched: q }).of(t), kept = (q, t) => L.mainOnly(q, [{ title: t, productId: '1' }, { title: `삼성 ${q}`, productId: '2' }]).some(x => x.title === t);
    // 우리 사이트에 실제로 올라온 이름들이다. 기존 사전은 이름에 «뚜껑 · 필터 · 배터리 · 스탠드 · 케이스» 가 있으면 본품도 부속으로 보고 뺐다.
    const REAL = [['김치냉장고', '삼성전자 김치플러스 뚜껑형 김치냉장고 221L 방문설치'], ['김치냉장고', '딤채 위니아 김치냉장고 뚜껑형 1등급 221리터 + 포토리뷰 가습기, 루센트실버'], ['식기세척기', '삼성전자 Bespoke AI 빌트인 필터내장형 식기세척기 14인용'], ['정수기', '쿠쿠 인스퓨어 필터 정수기 X3 CPWP-C3801W 고객직접설치 화이트 3.8L'], ['공기청정기', '트라이스/대웅모닝컴 고성능 3중필터 공기청정기 DWAC-M64WS/생활가전 공기청정기'], ['선풍기', '홈플래닛 기본형 스탠드 선풍기'], ['선풍기', '플러식스 써큘에어 수납 분리형 스탠드 선풍기 가정용 12인치, WMF-9R12VSR'], ['전동칫솔', '오랄비 DB5 배터리 전동칫솔'], ['무선청소기', '한경희 최강흡입 500W BLDC+25W 듀얼모터 무선청소기+충전거치대 / 최신상'], ['카메라', '인스탁스 미니41 즉석카메라+전용케이스+필름20장+선물SET'], ['카메라', '휴그 Y2K 캠코더 (+SD카드+스티커+건전지) 레트로 감성 빈티지 카메라, 실버'], ['카메라', '빈티지 디지털 카메라 사진기 16배줌 SD카드 USB포함'], ['이어폰', '[해외] KZ AN01 ANC 무선 이어폰, 블루투스 5.4, KZ 헤드셋 업그레이드 버전, HiFi 헤드폰, 충전 케이스 포함'], ['이어폰', '쓰리고/아이리버 듀얼 노이즈 캔슬링 블루투스 6.0 무선 이어폰/디지털기기 헤드셋/이어폰'], ['베개', '테크노젤 컨투어 메모리폼 냉감 쿨링 인체공학 베개 화이트 1개'], ['커피머신', '빈크루즈 에스프레소 커피머신 BCC-480ES 화이트'], ['커피머신', '빈크루즈 전자동 커피머신 원두 그라인더 BCC-480ES'], ['유모차', '아이빌리브 절충형 유모차(+방풍 돔커버) 차콜블랙(+돔커버)'], ['이불', '코멧 홈 차렵이불+패드+베개커버 세트'], ['캡슐커피', '크레쏘 네스프레소 캡슐 커피 호환 월드 인스피레이션 버라이어티팩, 5개'], ['TV', '위드라이프 구글 32인치 스마트TV 무빙라이프 삼탠바이미 세트 1등급 안드로이드티비, 81cm(32 inch), 이동형 스탠드']];
    const lost = REAL.filter(([q, t]) => !kept(q, t) || of(q, t).level !== 'same');
    check(!lost.length, '부속 낱말이 들어 있어도 진짜 상품은 버리지 않는다', lost);
    // 이름이 찾는 물건으로 끝나도 부속이나 다른 물건인 것.
    const SPARE_ONLY = [['정수기', '삼성 삼성 정품 HAF-EX/DOM 냉장고 정수 필터 정수기 safv11007'], ['냉장고', '물의요정 정수기 필터 타입J 삼성 냉장고 HAFIN1/EXP, DA29-00003F 호환'], ['로봇청소기', '퓨어퍼스트 샤오미 로봇청소기 X10+ X20+ 물걸레 먼지봉투 호환, 1세트'], ['무선청소기', '이지배터리 LG 코드제로 헤드 엘지 무선 청소기 LED A9 A9S P9'], ['침대', '듀오백 이지풋 2단 각도조절 책상 발받침대'], ['건조기', '가정용 젖병살균기 젖병보관함 젖병건조대 소독기 식기살균건조기'], ['노트북', '[해외] 에토리 라이프 귀여운 창문 패턴 PET 스티커는 노트북, 휴대폰 스티커'], ['노트북', '[국내도서] 노트북'], ['청소기', '다이슨 헤파필터 V12 무선 청소기 전용'], ['청소기', '이지배터리 LG 코드제로 헤드 엘지 무선 청소기 A9'], ['무선청소기', 'LG 코드제로 배터리 엘지 무선 청소기 A9 A9S P9']];
    const slipped = SPARE_ONLY.filter(([q, t]) => kept(q, t) && ['same', 'maybe'].includes(of(q, t).level));
    check(!slipped.length && !CK.isBody('청소기', '다이슨 헤파필터 V12 무선 청소기 전용') && CK.isBody('청소기', '다이슨 필터일체형 무선 청소기 가정용'), '이름이 그 물건으로 끝나는 부속은 그대로 뺀다', slipped);
    check(CK.bodyNoun('로봇청소기') === '청소기' && CK.bodyNoun('메모리폼 베개') === '베개' && CK.bodyNoun('아이패드 에어') === '' && CK.bodyNoun('면도기') === '면도기', '찾는 말에서 물건 이름을 고른다', [CK.bodyNoun('로봇청소기'), CK.bodyNoun('메모리폼 베개'), CK.bodyNoun('아이패드 에어')]);
    const CAP = '네스프레소 에센자 미니 캡슐커피머신', POD = '네스프레소 정품 캡슐커피 버츄오 에스프레소 베스트 30캡슐';
    check(of('커피머신 추천 캡슐로', CAP).level !== 'other' && of('캡슐 커피머신', CAP).level === 'same' && of('캡슐 커피머신', POD).level === 'other' && of('네스프레소 캡슐', CAP).level === 'other' && of('네스프레소 캡슐', POD).level === 'same', '커피머신과 캡슐을 가르되 «캡슐로» 찾는 커피머신은 남긴다', [CAP, POD].flatMap(t => ['커피머신 추천 캡슐로', '캡슐 커피머신', '네스프레소 캡슐'].map(q => q + ' ' + of(q, t).level)));
    const r = await ask('김치냉장고 추천해줘', [item(1, '삼성전자 김치플러스 뚜껑형 김치냉장고 221L 방문설치', 795420), item(2, '김치냉장고 김치통 뚜껑 패킹 호환', 9900)], { query: '김치냉장고', say: () => ({ text: '넉넉해요.', picks: ['P1'] }) });
    check(r.r.items.some(x => /김치플러스/.test(x.title)) && !/패킹/.test(r.r.text) && !/찾지 못했/.test(r.r.text), '뚜껑형 김치냉장고만 있어도 그것을 보여 준다', r.r.text);
  }

  section('28. 제일 싼 것');
  {
    const S28 = [item(1, '삼성전자 그랑데 통버블 세탁기 10kg', 380000), item(2, 'LG전자 통돌이 세탁기 16kg', 449000), item(3, '위니아 통돌이 세탁기 15kg', 399000), item(4, '마이디어 통돌이 세탁기 7kg', 249000), item(5, '삼성전자 그랑데 AI 세탁기 21kg', 899000)];
    // 검색 순서대로 여덟 개만 보여 주었더니 그 뒤에 있는 가장 싼 것을 몰랐고, 모델은 비싼 것을 골랐다.
    const FAR = [...Array(9)].map((_, i) => item(i + 10, `LG전자 트롬 세탁기 ${i + 10}kg`, 700000 + i * 10000)).concat(S28);
    const wash = (q, say, rows, o) => ask(q, rows || FAR, { query: '세탁기', say: say || (seen => ({ text: '넉넉해요.', picks: [seen[2].ref] })), ...o });
    const FORMS = ['제일 싼 세탁기 얼마야?', '세탁기 최저가', '세탁기 중에 뭐가 제일 싸?', '가장 저렴한 세탁기 추천해줘', '젤 싼 세탁기 뭐야', '제일싼세탁기 추천'];
    const got = await Promise.all(FORMS.map(q => wash(q)));
    check(got.every(x => x.card && x.card.productId === '4' && /^\*\*찾은 것 중에는 「마이디어[^」]*」 249,000원이 가장 싸요/.test(x.first)), '가장 싼 것을 물으면 여덟째 뒤에 있어도 정말 가장 싼 것으로 답한다', got.map(x => x.first));
    check(got[0].shown.length === 8 && got[0].shown.every((o, i, a) => !i || a[i - 1].price <= o.price), '모델에게도 싼 것부터 보여 준다', got[0].shown.map(o => o.price));
    const when = await Promise.all(['세탁기 언제 사는 게 제일 싸?', '세탁기 지금 최저가야?', '세탁기 역대 최저가 얼마였어?', '세탁기 추천해줘'].map(q => wash(q)));
    check(when.every(x => !/가장 싸요/.test(x.r.text) && x.shown[0].price > 249000), '때를 묻거나 그냥 추천해 달라면 싼 순서로 바꾸지 않는다', when.map(x => x.first));
    const now = await wash('제일 싼 세탁기 지금 사도 돼?');
    check(/^\*\*필요하면 지금 사세요/.test(now.first) && /마이디어/.test(now.r.text.split('\n')[1]) && now.card.productId === '4', '살 때를 함께 물으면 가장 싼 것의 살 때를 말한다', now.r.text);
    const kept = await wash('제일 싼 세탁기 얼마야?', seen => ({ text: '7kg이라 혼자 쓰기에 넉넉해요.', picks: [seen[0].ref] }));
    check(/혼자 쓰기에/.test(kept.r.text) && kept.card.productId === '4', '모델이 맞게 골랐으면 그 말도 둔다', kept.r.text);
    const told = await wash('제일 싼 세탁기 얼마야?', seen => ({ text: `「${seen[0].name}」은 혼자 쓰기에 넉넉해요.`, picks: [seen[2].ref] }));
    check(/혼자 쓰기에/.test(told.r.text) && told.card.productId === '4', '카드만 잘못 붙였으면 카드만 바로잡는다', told.r.text);
    const back = await wash('제일 싼 세탁기 얼마야?', () => ({ text: '몇 kg을 찾으세요?', picks: [] }));
    check(/몇 kg을 찾으세요\?/.test(back.r.text) && !/오류/.test(back.r.text), '무엇을 찾는지 되물으면 그 말을 그대로 둔다', back.r.text);

    // 다른 것의 5분의 1도 안 되는 값은 약정폰이나 장난감일 수 있다. 숨기지 않고, 가장 싸다고 앞세우지도 않는다.
    const PHONE = [item(1, '삼성전자 갤럭시 A18 자급제', 366620), item(2, '삼성전자 갤럭시 A37 자급제', 506030), item(3, '삼성 공신폰 갤럭시A17 128GB', 14960), item(4, '삼성 갤럭시 A23 128GB 자급제', 163000), item(5, '삼성전자 갤럭시 S26 FE 자급제', 883840)];
    const phone = say => ask('제일 싼 스마트폰 얼마야?', PHONE, { query: '스마트폰', say });
    const p1 = await phone(seen => ({ text: '', picks: [seen[3].ref] })), p2 = await phone(seen => ({ text: '', picks: [seen[0].ref] }));
    check(/^\*\*「삼성 갤럭시 A23/.test(p1.first) && /더 싼 「삼성 공신폰[^」]*」 14,960원도 있는데, 다른 상품보다 훨씬 싸서/.test(p1.r.text) && !/가장 싸요/.test(p1.r.text), '유난히 싼 것이 있으면 앞세우지 않고 함께 알린다', p1.r.text);
    check(/공신폰[^」]*」 14,960원이 가장 싸요/.test(p2.first) && /훨씬 싸서 구성과 조건을 꼭 확인해/.test(p2.r.text), '모델이 유난히 싼 것을 골랐으면 꼭 확인하라고 한다', p2.r.text);

    const rec = await ask('스마트폰 추천해줘', PHONE, { query: '스마트폰', say: seen => ({ text: '저렴해요.', picks: [seen.find(o => /공신폰/.test(o.title)).ref] }) }), usual = await ask('스마트폰 추천해줘', PHONE, { query: '스마트폰', say: seen => ({ text: '무난해요.', picks: [seen.find(o => /A18/.test(o.title)).ref] }) });
    check(/훨씬 싸서 구성과 조건을 꼭 확인해/.test(rec.r.text) && !/훨씬 싸서/.test(usual.r.text) && (p2.r.text.match(/훨씬 싸서/g) || []).length === 1, '유난히 싼 것을 권할 때는 꼭 확인하라고 하고, 같은 말을 두 번 하지 않는다', [rec.r.text, usual.r.text, p2.r.text]);
    const small = await ask('키링 추천해줘', [item(1, '곰돌이 키링', 1900), item(2, '가죽 키링', 19000), item(3, '은 키링', 29000)], { query: '키링', say: () => ({ text: '귀여워요.', picks: ['P1'] }) });
    check(!/훨씬 싸서/.test(small.r.text), '값싼 물건끼리는 확인하라고 하지 않는다', small.r.text);

    // 이름에 그 물건이 안 적힌 것은 값이 그럴듯할 때만 같은 물건으로 본다.
    const dry = await ask('제일 싼 제습기 얼마야?', [item(1, '롯데알미늄 제습기 12L', 179000), item(2, '옷장 습기 제거 염화칼슘', 3900), item(3, '위닉스 제습기 16L', 389000)], { query: '제습기', say: () => ({ text: '', picks: [] }) });
    check(dry.card && dry.card.productId === '1' && !/염화칼슘/.test(dry.r.text), '이름에 그 물건이 없고 값도 터무니없으면 가장 싼 것으로 치지 않는다', dry.r.text);
    const mid = await ask('제일 싼 제습기 얼마야?', [item(1, '롯데알미늄 제습기 12L', 179000), item(2, '신일 저소음 습기 제거 기계', 59000), item(3, '위닉스 제습기 16L', 389000)], { query: '제습기', say: () => ({ text: '', picks: [] }) });
    check(mid.card && mid.card.productId === '1' && !/가장 싸요/.test(mid.r.text), '더 싼데 그 물건인지 모르는 것이 있으면 가장 싸다고 하지 않는다', mid.r.text);
    const note = await ask('제일 싼 노트북 얼마야?', [item(1, '삼성전자 갤럭시북5 노트북', 1390000), item(2, 'LG 그램15 윈도우11 초경량', 998000), item(3, '레노버 노트북 아이디어패드', 1190000)], { query: '노트북', say: () => ({ text: '', picks: [] }) });
    check(note.card && note.card.productId === '2' && /가장 싸요/.test(note.first), '이름에 그 말이 없어도 값이 그럴듯하면 같은 물건이다', note.r.text);
    const vac = await ask('제일 싼 무선청소기 얼마야?', [item(1, '신일 무선청소기', 129000), item(2, '홈리아 무선 진공 청소기', 48900), item(3, '한경희 무선청소기', 139000)], { query: '무선청소기', say: () => ({ text: '', picks: [] }) });
    check(vac.card && vac.card.productId === '2', '«무선 진공 청소기» 도 무선청소기다', vac.r.text);

    // 개수가 저마다 다르면 적힌 값으로 가장 싸다고 할 수 없다. 물어본 개수가 같으면 할 수 있다.
    const WIPE = [item(1, '베베숲 물티슈 80매 10팩', 15900), item(2, '페넬로페 물티슈 70매 20팩', 21900), item(3, '브라운 물티슈 100매 4팩', 7900)];
    const wipe = await ask('제일 싼 물티슈 얼마야?', WIPE, { query: '물티슈', say: () => ({ text: '', picks: [] }) });
    check(!/가장 싸요/.test(wipe.r.text) && wipe.r.items.length > 1, '개수가 다르면 가장 싸다고 하지 않고 나란히 보여 준다', wipe.r.text);
    const water = await ask('생수 2L 12병 최저가 얼마야?', [item(1, '농심 백산수 생수 2L 12병', 19400), item(2, '디포레 생수 2리터 12병', 8200), item(3, '풀무원샘물 생수 2L 12병', 13300)], { query: '생수 2L 12병', say: () => ({ text: '', picks: [] }) });
    check(water.card && water.card.productId === '2' && /가장 싸요/.test(water.first), '물어본 개수가 같으면 가장 싼 것을 말한다', water.r.text);
    const tab = await ask('제일 싼 갤럭시탭 얼마야?', [item(1, '삼성전자 갤럭시탭 A8 SM-X200 WiFi', 197000), item(2, '삼성전자 갤럭시탭 S10 Lite SM-X400', 549000)], { query: '갤럭시탭', say: () => ({ text: '', picks: [] }) });
    check(tab.card && tab.card.productId === '1' && /가장 싸요/.test(tab.first), '«SM-X200» 을 200개로 읽지 않는다', tab.r.text);

    const odd = await ask('제일 싼 제습기 얼마야?', [item(1, '롯데알미늄 제습기 12L', 179000), item(2, '옷장 습기 제거 염화칼슘', 3900), item(3, '위닉스 제습기 16L', 389000)], { query: '제습기', say: seen => ({ text: '저렴해요.', picks: [seen.find(o => /염화/.test(o.title)).ref] }) });
    check(odd.card && odd.card.productId === '1', '그 물건인지 모르는 싼 것을 골라도 바로잡는다', odd.r.text);

    // 말한 낱말이 이름에 적힌 것 가운데서 고른다.
    const DETECT = [item(1, 'Dyson V15 무선 청소기 (다이슨 V15)', 899000), item(2, 'Dyson V15 Detect 무선 청소기 (다이슨 V15 Detect)', 1090000), item(3, 'Dyson V15 Detect Absolute 무선 청소기 (다이슨 V15 Detect Absolute)', 1190000)];
    const detect = await Promise.all([() => ({ text: '', picks: [] }), seen => ({ text: '흡입력이 좋아요.', picks: [seen.find(o => !/Detect/.test(o.title)).ref] })].map(say => ask('V15 Detect 최저가 얼마야?', DETECT, { query: '다이슨 V15 Detect', say })));
    check(detect.every(x => x.card && x.card.productId === '2' && !/「Dyson V15 무선[^」]*」[^\n]*가장 싸요/.test(x.r.text)), '«V15 Detect 최저가» 에 더 싼 V15 를 답하지 않는다', detect.map(x => x.r.text));

    // 이어서 묻는 말.
    const shown3 = [S28[0], S28[1], S28[3]], CS = require('../api/_convstate'), later = (q, rows, seen0, last, max) => ask(q, rows, { query: last, plan: { maxPrice: max || null }, input: { lastProduct: last, memory: CS.resolve(CS.resolve(null, [], `${last} 추천해줘`, {}).next, [{ role: 'user', content: `${last} 추천해줘` }], q, {}), view: { source: 'chat' }, history: [{ role: 'user', content: `${last} 추천해줘` }, { role: 'assistant', content: '추천해요.' }], contextProducts: seen0.map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title, mall: '쿠팡', mallId: '쿠팡' })) }, context: seen0.map(x => ({ ...x, hist: steady(x.lprice) })), say: seen => ({ text: '넉넉해요.', picks: seen[0] ? [seen[0].ref] : [] }) });
    const less = await later('더 싼 거 없어?', S28.concat(item(7, '대우 미니 세탁기 3.5kg', 199000)), shown3, '세탁기'), nothing = await later('더 싼 거 없어?', S28, shown3, '세탁기');
    check(less.card && less.card.productId === '7' && /더 싼[^\n]*찾지 못했어요/.test(nothing.first) && /249,000원/.test(nothing.r.text), '«더 싼 거» 는 방금 보여 준 것 모두보다 싸야 한다', [less.r.text, nothing.r.text]);
    const KIM = [item(1, 'LG전자 디오스 김치톡톡 스탠드형 김치냉장고 327L', 1395000), item(2, '삼성전자 김치플러스 뚜껑형 김치냉장고 126L', 487700), item(3, 'LG전자 디오스 양문형 냉장고 832L', 1190000), item(4, '캐리어 클라윈드 냉장고 182L', 329000)];
    const kim = await later('49만원 이하로는?', KIM, [KIM[0]], '김치냉장고', 490000), fridge = await later('그럼 일반 냉장고는?', KIM, [KIM[0]], '냉장고');
    check(kim.card && kim.card.productId === '2' && !/찾지 못했/.test(kim.r.text) && fridge.card && /^[34]$/.test(fridge.card.productId), '«김치냉장고» 를 찾다가 값만 바꿔 물어도 김치냉장고를 찾는다', [kim.r.text, fridge.r.text]);

    // 상품도 값도 없는 말로 끝내지 않는다.
    const GOOD = S28.concat(item(6, '흡입력 좋은 물살 센 세탁기', 520000));
    const vague = await Promise.all(['세탁기 추천해줘', '세탁기 얼마야?', '세탁기 지금 사도 돼?', '세탁기 두 개만 비교해줘'].flatMap(q => [S28, GOOD].map(rows => wash(q, () => ({ text: '무난하게 쓰기 좋은 제품이에요.', picks: [] }), rows))));
    check(vague.every(x => x.r.items.length > 1 && /[\d,]+원/.test(x.r.text) && !/무난하게/.test(x.r.text)), '상품도 값도 없는 말만 했으면 찾은 것을 보여 준다', vague.map(x => x.r.text));
    const never = await wash('검색 결과가 없는 것과 조회 실패를 구분해줘. 다른 상품을 억지로 추천하지 마.', () => ({ text: '네, 구분해서 말할게요.', picks: [] }), S28);
    check(!never.r.items.length && !V.asksRecommend('중고는 추천하지 마') && V.asksRecommend('비싼 거 추천하지 말고 싼 거 알려줘') && V.asksRecommend('세탁기 추천해줘. LG는 추천하지 마')
      && ['추천하지 마세요', '추천은 하지 마', '추천하지 말아 주세요'].every(q => !V.asksRecommend(q)) && ['게이밍 추천 마우스', '추천은 마이크로', '추천 마사지건'].every(q => V.asksRecommend(q)), '«추천하지 마» 는 추천해 달라는 말이 아니다', never.r.text);
    const askBack = await wash('세탁기 지금 사도 돼?', () => ({ text: '어떤 세탁기인지 알려 주시면 살 때인지 봐 드릴게요.', picks: [] }), S28);
    check(/알려 주시면/.test(askBack.r.text), '무엇인지 알려 달라는 말은 그대로 둔다', askBack.r.text);
  }

  section('29. 딸린 물건만 찾았을 때');
  {
    const of = (q, t) => CK.matcher(q, [t, `삼성전자 ${q}`], { searched: q }).of(t);
    // 사전에 없는 물건(식기세척기 · 유모차)에 딸린 것과, 기기에 붙이는 것.
    const PARTS = [['식기세척기', '프로쉬 그린레몬 식기세척기 세제 미니'], ['식기세척기', '칼리온 식기세척기용 소금, 1.5kg, 3개'], ['유모차', '핑구어팩토리 요요 유모차 호환 발판 21cm'], ['냉장고', '냉장고 자석 월간계획표 화이트보드'], ['공기청정기', '국산 위닉스 공기청정기 필터 타워XQ 프리미엄형'], ['공기청정기', '위닉스 제로2.0 전용 공기청정기 필터세트 [탈취+집진] (G계열)'],
      ['갤럭시탭', '디상커 갤럭시 탭 720도 회전 태블릿 케이스 S11 울트라/S11/S10 FE+/S9 FE, 핑크'], ['카메라', '갤럭시 S26 울트라 카메라 창문 보호 자석 맥세이프'], ['카메라', '케이맥스 전면 강화유리 필름 2P + 카메라 필름 세트, 1세트'], ['노트북', '맥킨 노트북 패딩백 파우치, 그린, 1개'], ['노트북 추천해줘 대학생이야', 'LG 정품 그램 노트북용 C to C 케이블 (2M), 1개'], ['노트북', 'LG 그램 노트북 전원 어댑터 파워 케이블 ADS-48MSP (19V 48W) 센터정품, 1개']];
    const loose = PARTS.filter(([q, t]) => { const m = of(q, t); return m.rank !== 3 || !m.sure; });
    check(!loose.length, '딸린 물건은 이름대로 다른 물건이다', loose);
    const REAL = [['바디워시', '수노은 퍼퓸 바디워시 시트러스플로럴향 2개'], ['식기세척기', '삼성전자 빌트인 필터내장형 식기세척기 14인용'], ['키보드', '앱코 게이밍 키보드 자석축 87키'], ['카메라', '인스탁스 미니12 즉석카메라 + 필름 10p + 전용가방'], ['카메라', '캐논 EOS R50 카메라'], ['강아지', '하이포닉 저자극 애견샴푸 모든 강아지용'], ['애플워치', 'Apple 2026 애플워치 SE3 알루미늄 케이스'],
      ['아이패드', 'Apple 아이패드 11세대 A16 128GB Wi-Fi + 케이스 + 필름'], ['노트북', '삼성전자 갤럭시북5 노트북 16인치 가방 증정'], ['선풍기', '신일 스탠드 선풍기 + 리모컨'], ['세제', '다우니 세탁세제 시트러스향 3L'], ['노트북 케이스', '노트북 케이스 15인치 파우치'], ['냉장고 자석', '여행 기념 냉장고 자석 세트']];
    const lost = REAL.filter(([q, t]) => of(q, t).rank !== 0);
    check(!lost.length, '본품은 딸린 물건으로 보지 않는다', lost.map(([q, t]) => [q, t, of(q, t).why]));
    check(['위닉스 공기청정기 필터교체알림 타워 엣지', '쿠쿠 필터 3L 정수기 단순배송상품'].every(t => !of(t.includes('정수기') ? '정수기' : '공기청정기', t).sure) && !of('에어팟 프로 3', 'Apple 에어팟 프로 3 MagSafe 충전 케이스 (USB-C)').sure, '사전만 다른 물건이라고 한 것은 확실하다고 하지 않는다');

    // 노트북을 물었는데 파우치와 충전기만 나왔다.
    const BAGS = [item(1, '맥킨 노트북 패딩백 파우치, 그린, 1개', 43900), item(2, 'LG gram 그램 14Z90P 노트북 정품 충전기 어댑터 USB-C 65W PD', 39900), item(3, 'Inateck 내충격 EVA 보호 맥북/노트북 슬리브 액세서리 파우치 세트', 24900)];
    const bags = await Promise.all(['노트북 추천해줘', '제일 싼 노트북 얼마야?', '노트북 지금 사도 돼?'].map(q => ask(q, BAGS, { query: '노트북', say: () => ({ text: '튼튼해요.', picks: ['P1'] }) })));
    check(bags.every(x => /노트북[^\n]*찾지 못했어요/.test(x.first) && !x.r.items.length), '딸린 물건만 찾았으면 그것을 권하지 않고 못 찾았다고 한다', bags.map(x => x.r.text));
    const mixed = await ask('노트북 추천해줘', BAGS.concat(item(4, '삼성전자 갤럭시북5 노트북 16인치', 1390000)), { query: '노트북', say: () => ({ text: '화면이 커요.', picks: ['P1'] }) });
    check(mixed.card && mixed.card.productId === '4', '본품이 하나라도 있으면 그것을 권한다', mixed.r.text);
    // 사전이 «필터» 라는 말 때문에 아니라고 한 정수기 — 걸러 내지 않고 모델에게 맡기되, 가장 싸다고 하지는 않는다.
    const CUKU = [item(1, '쿠쿠 필터 3L 정수기 단순배송상품', 289000), item(2, '쿠쿠 필터 4L 정수기 단순배송상품', 329000)];
    const cuku = await ask('정수기 추천해줘', CUKU, { query: '정수기', say: () => ({ text: '용량이 커요.', picks: ['P1'] }) }), low = await ask('제일 싼 정수기 얼마야?', CUKU, { query: '정수기', say: () => ({ text: '저렴해요.', picks: ['P1'] }) });
    check(cuku.card && cuku.card.productId === '1' && low.r.items.length && !/가장 싸요/.test(low.r.text), '본품일 수 있는 것은 버리지 않고, 가장 싸다고 하지도 않는다', [cuku.r.text, low.r.text]);
  }

  section('30. 둘을 견주는 말');
  {
    const SS = [item(1, '삼성전자 그랑데 세탁기 21kg', 899000), item(2, '삼성전자 통버블 세탁기 10kg', 380000)], LG = [item(3, 'LG전자 트롬 세탁기 21kg', 949000), item(4, 'LG전자 통돌이 세탁기 16kg', 449000)];
    const find = q => (/삼성/.test(q) ? SS : /lg|엘지/i.test(q) ? LG : /보쉬/.test(q) ? [] : SS.concat(LG));
    const PICKS = { 앞: s => ({ text: '넉넉해요.', picks: s[0] ? [s[0].ref] : [] }), 뒤: s => ({ text: '조용해요.', picks: s.length ? [s[s.length - 1].ref] : [] }), 빈말: () => ({ text: '무난하게 쓰기 좋은 제품이에요.', picks: [] }), 없음: () => ({ text: '', picks: [] }) };
    const each = async (qs, queries, o) => [].concat(...await Promise.all(qs.map(q => Promise.all(Object.entries(PICKS).map(async ([k, say]) => ({ q: `${q} [${k}]`, ...(await ask(q, [], { query: queries[0], find, say, ...o, plan: { queries, ...(o && o.plan) } })) }))))));
    const shows = (x, re) => (x.r.items || []).some(c => re.test(c.title)) && new RegExp(`${re.source}[^\\n]*[\\d,]+원|${re.source}[^\\n]*\\n지금 [\\d,]+원`).test(x.r.text), bothSides = x => shows(x, /삼성전자/) && shows(x, /LG전자/);
    const TWO = ['삼성 세탁기', 'LG 세탁기'], text = list => list.map(x => [x.q, x.r.text]);

    const ways = await each(['세탁기 삼성이 나아 LG가 나아?', '세탁기 삼성이 좋아 엘지가 좋아?', '삼성 세탁기 살까 LG 세탁기 살까?', '삼성 세탁기 아니면 LG 세탁기?', '세탁기는 삼성이야 엘지야?', '삼성 세탁기 or LG 세탁기', '삼성 세탁기 vs LG 세탁기', '삼성 세탁기 LG 세탁기 뭐 사야 해?', '삼성 세탁기 LG 세탁기 둘 중에 추천해줘', '삼성 세탁기랑 LG 세탁기 비교해줘'], TWO);
    check(ways.every(bothSides), '어떻게 물어도, 모델이 무엇을 골라도 양쪽 값을 다 보여 준다', text(ways.filter(x => !bothSides(x))));
    const most = await each(['세탁기 삼성이 나아 LG가 나아?'], TWO, { find: q => (/삼성/.test(q) ? SS.concat(item(8, '삼성전자 비스포크 세탁기 25kg', 1190000), item(9, '삼성전자 AI 세탁기 19kg', 563770)) : find(q)) });
    check(most.every(bothSides), '한쪽 상품이 훨씬 많아도 양쪽을 다 보여 준다', text(most));
    const GIFT = { '핸드크림 선물세트': [item(11, '록시땅 핸드크림 선물세트', 39000)], '머그컵 세트': [item(12, '코렐 머그컵 세트', 32000)] };
    const gift = await ask('엄마 생일 선물 뭐가 좋아?', [], { query: '핸드크림 선물세트', plan: { queries: Object.keys(GIFT) }, find: q => GIFT[q] || [], say: s => ({ text: '향이 은은해요.', picks: [s[0].ref] }) });
    check(gift.r.items.length === 1, '무엇을 살지 정하지 않은 선물은 둘을 견주는 말이 아니다', gift.r.text);

    const lost = await each(['삼성 세탁기 살까 보쉬 세탁기 살까?', '보쉬 세탁기랑 삼성 세탁기 중에 뭐가 나아?'], ['삼성 세탁기', '보쉬 세탁기']);
    check(lost.every(x => shows(x, /삼성전자/) && /「보쉬 세탁기」 상품은 찾지 못했어요/.test(x.r.text)), '한쪽을 찾지 못했으면 그렇다고 말한다', text(lost));
    const over = await each(['40만원 이하로 삼성이 나아 LG가 나아?'], TWO, { plan: { maxPrice: 400000 } });
    check(over.every(x => shows(x, /삼성전자/) && /예산 안에 「LG 세탁기」 상품은 없어요\. 가장 가까운 건 449,000원/.test(x.r.text) && !/LG 세탁기」 상품은 찾지 못/.test(x.r.text)), '예산 때문에 빠진 쪽은 못 찾았다고 하지 않고 얼마인지 말한다', text(over));

    // 어느 쪽이 싼지 물었으면 양쪽에서 가장 싼 것끼리 견준다.
    const CHEAP = ['삼성 세탁기 LG 세탁기 뭐가 더 싸?', '세탁기 삼성이 싸 LG가 싸?', '삼성 세탁기랑 LG 세탁기 중에 어디가 더 저렴해?', '삼성 세탁기랑 LG 세탁기 가격 비교해줘'];
    const cheap = await each(CHEAP, TWO), least = x => /통버블[^」]*」 380,000원이 가장 싸요/.test(x.first) && /통돌이[^」]*」 449,000원/.test(x.r.text) && x.card.productId === '2';
    check(cheap.every(least), '어느 쪽이 싼지 물으면 양쪽에서 가장 싼 것끼리 견준다', text(cheap.filter(x => !least(x))));
    const toy = await each(CHEAP.slice(0, 1), TWO, { find: q => (/삼성/.test(q) ? SS.concat(item(5, '삼성 세탁기 미니어처', 19000)) : find(q)) });
    check(toy.every(x => x.card.productId === '2'), '유난히 싼 것으로 견주지 않는다', text(toy));
    const WIPES = { '베베숲 물티슈': [item(6, '베베숲 물티슈 80매 10팩', 15900)], '페넬로페 물티슈': [item(7, '페넬로페 물티슈 70매 20팩', 21900)] };
    const wipes = await each(['베베숲 물티슈랑 페넬로페 물티슈 중에 뭐가 더 싸?'], Object.keys(WIPES), { find: q => WIPES[q] || [] });
    check(wipes.every(x => !/가장 싸요/.test(x.r.text) && shows(x, /베베숲/) && shows(x, /페넬로페/)), '개수가 다르면 어느 쪽이 싸다고 하지 않는다', text(wipes));

    // 방금 본 상품과 견준다.
    const after = { input: { lastProduct: '삼성 세탁기', view: { source: 'chat' }, history: [{ role: 'user', content: '삼성 세탁기 추천해줘' }, { role: 'assistant', content: '추천해요.' }], contextProducts: [{ productId: '1', vendorItemId: '91', title: SS[0].title, mall: '쿠팡', mallId: '쿠팡' }] }, context: [{ ...SS[0], hist: steady(899000) }] };
    const next = await each(['LG 거랑 비교하면 어때?', '이거랑 LG 거 중에 뭐가 나아?', '이게 나아 LG가 나아?', '이거보다 LG가 나아?', '삼성보다 LG가 나아?', 'LG보다 이게 나아?', '이거랑 비교하면 LG는 어때?', 'LG가 더 좋아?'], ['LG 세탁기'], after);
    check(next.every(bothSides), '«LG 거랑 비교하면?» 은 방금 본 상품과 견주는 말이다', text(next.filter(x => !bothSides(x))));
    const less = await each(['LG가 더 싸지 않아?', '이거랑 LG 거 중에 뭐가 더 싸?'], ['LG 세탁기'], after);
    check(less.every(x => /통돌이[^」]*」 449,000원이 가장 싸요/.test(x.first) && /그랑데[^」]*」 899,000원/.test(x.r.text)), '방금 본 것보다 싼지 물으면 그쪽에서 가장 싼 것으로 답한다', text(less));
    const first2 = { input: { ...after.input, contextProducts: [{ productId: '2', vendorItemId: '92', title: SS[1].title, mall: '쿠팡', mallId: '쿠팡' }] }, context: [{ ...SS[1], hist: steady(380000) }] };
    const dear = [].concat(await each(['LG가 더 싸지 않아?', '이거보다 LG가 싸?'], ['LG 세탁기'], first2), await each(['삼성 세탁기 LG 세탁기 뭐가 더 싸?'], TWO, first2));
    check(dear.every(x => /통버블[^」]*」 380,000원이 가장 싸요/.test(x.first) && /통돌이[^」]*」 449,000원/.test(x.r.text) && !/예산|찾지 못했/.test(x.r.text)), '비싼 쪽도 얼마인지 말한다 — «더 싸?» 는 예산이 아니다', text(dear));
    // 주제를 바꿔 둘을 견주는데 앞에서 보던 세탁기를 끌어오지 않는다.
    const PHONES = { find: q => (/아이폰/.test(q) ? [item(21, 'Apple 아이폰 17 자급제 256GB', 1290000)] : /갤럭시/.test(q) ? [item(22, '삼성전자 갤럭시 S26 자급제 256GB', 1250000)] : find(q)), ...after };
    const turn = [].concat(await each(['아이폰보다 갤럭시가 나아?', '아이폰이랑 비교해서 갤럭시는 어때?'], ['갤럭시'], PHONES), await each(['LG 세탁기가 더 좋아 보이는데 얼마야?', 'LG 거 지금 사는 게 나아 나중에 사는 게 나아?', 'LG는 더 저렴한 거 없어?'], ['LG 세탁기'], after));
    check(turn.every(x => !(x.r.items || []).some(c => c.productId === '1') && !/그랑데/.test(x.r.text)), '새 상품끼리 견주거나 때를 묻는 말에 앞에서 보던 상품을 끌어오지 않는다', text(turn.filter(x => /그랑데/.test(x.r.text))));
    const phones = await each(['아이폰보다 갤럭시가 나아?', '갤럭시보다 아이폰이 더 싸?'], ['아이폰', '갤럭시'], PHONES);
    check(phones.every(x => shows(x, /아이폰/) && shows(x, /갤럭시/) && !/그랑데/.test(x.r.text)), '«A보다 B가 나아?» 에도 양쪽 값을 보여 준다', text(phones));
    const none = await each(['보쉬랑 비교하면?'], ['보쉬 세탁기'], after);
    check(none.every(x => /「보쉬 세탁기」 상품은 찾지 못했어요/.test(x.r.text)), '견주자는 상품이 없으면 없다고 한다', text(none));
    const better = await ask('이거보다 좋은 거 있어?', [], { query: '세탁기', find, ...after, say: PICKS.뒤 });
    check(better.r.items.length === 1, '«이거보다 좋은 거» 는 둘을 견주는 말이 아니다', better.r.text);
    const seen2 = { input: { ...after.input, contextProducts: SS.map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title, mall: '쿠팡', mallId: '쿠팡' })) }, context: SS.map(x => ({ ...x, hist: steady(x.lprice) })) };
    const among = await ask('첫 번째가 나아 두 번째가 나아?', [], { query: '세탁기', find: () => LG, ...seen2, say: PICKS.앞 });
    check(among.r.items.every(c => /삼성전자/.test(c.title)), '앞에서 본 둘 가운데 고르는 말에 다른 상품을 끼워 넣지 않는다', among.r.text);
  }

  section('31. 빼 달라는 이름 · 지나가며 말한 이름');
  {
    let id = 100;
    const set = (...titles) => titles.map((t, i) => item(++id, t, 900000 - i * 70000));
    const WASH = set('삼성전자 그랑데 세탁기 21kg', 'LG전자 트롬 드럼 세탁기 21kg', '삼성전자 통버블 세탁기 10kg', 'LG전자 통돌이 세탁기 16kg', '위니아 통돌이 세탁기 15kg'), BUDS = set('Apple 에어팟 프로 3', '삼성전자 갤럭시 버즈4 프로 이어폰', '소니 WF-1000XM5 무선 이어폰', 'QCY T13 블루투스 이어폰'),
      PHONE = set('Apple 아이폰 17 자급제 256GB', 'Apple 아이폰 17 프로 자급제 256GB', '삼성전자 갤럭시 S26 자급제 256GB', '샤오미 레드미노트 15 256GB'), WATCH = set('Apple 애플워치 시리즈 11', '삼성전자 갤럭시워치8 44mm 스마트워치', '가민 포러너 265 스마트워치'),
      BOOK = set('ASUS 비보북 15 노트북', 'LG전자 그램 16 노트북', 'Apple 맥북 에어 13 노트북', '레노버 아이디어패드 슬림 노트북'), GAME = set('소니 플레이스테이션5 슬림 콘솔 게임기', '닌텐도 스위치 2 게임기 본체', 'Xbox 시리즈 X 콘솔 게임기'), VAC = set('다이슨 V12 디텍트 슬림 무선청소기', 'LG전자 코드제로 A9S 무선청소기', '삼성전자 비스포크 제트 무선청소기'),
      TV = set('삼성전자 Neo QLED 65인치 TV', 'LG전자 올레드 evo 65인치 TV', 'LG전자 UHD 55인치 TV', 'TCL QLED 65인치 TV'), DRY = set('LG전자 트롬 건조기 19kg', '삼성전자 그랑데 건조기 19kg', '위니아 건조기 10kg');
    const see = async (q, rows, query, o) => { const x = await ask(q, rows, { query, say: s => ({ text: '무난해요.', picks: s[0] ? [s[0].ref] : [] }), ...o }); return { q, r: x.r, titles: x.shown && x.shown.length ? x.shown.map(l => l.title || l.name) : (x.r.items || []).map(c => c.title) }; };
    const told = (list, ok) => [list.every(ok), list.filter(x => !ok(x)).map(x => [x.q, x.titles.map(t => t.slice(0, 18))])];
    /** rows 가운데 re 에 맞는 것만 빠지고 나머지는 다 보인다 */
    const without = (rows, re) => x => x.titles.length === rows.filter(r => !re.test(r.title)).length && !x.titles.some(t => re.test(t));
    const only = (rows, re) => x => x.titles.length > 0 && x.titles.every(t => re.test(t));
    const NONE = /없는 이름/;

    const SAID = ['세탁기 추천해줘 LG는 빼고', '세탁기 추천해줘. LG는 싫어', 'LG는 싫어 세탁기 추천해줘', 'LG는 별로야 세탁기 추천해줘', '세탁기 추천해줘 LG 제외', 'LG 제품은 안 사고 싶어 세탁기 추천해줘', 'LG는 추천하지 마 세탁기 추천해줘', '세탁기 추천해줘 LG는 빼줘', 'LG 아닌 세탁기 추천해줘', 'LG는 됐고 세탁기 추천해줘', 'LG는 필요 없어 세탁기 추천해줘', 'LG만 아니면 돼 세탁기 추천해줘', '엘지 말고 세탁기 추천해줘', 'LG말고 세탁기 추천해줘', '세탁기 추천해줘 LG싫어', '엘지싫어 세탁기 추천해줘',
      'LG 이외의 세탁기 추천해줘', 'LG 거는 정말 싫어요 세탁기 추천해 주세요', 'LG 세탁기는 싫어 다른 세탁기 추천해줘', 'LG 세탁기 빼고 추천해줘', 'LG는 써 봤는데 별로였어 세탁기 추천해줘', 'LG는 너무 비싸서 싫어 세탁기 추천해줘', 'LG는 피하고 싶어 세탁기 추천해줘', 'LG는 마음에 안 들어 세탁기 추천해줘', 'LG는 보여주지 마 세탁기 추천해줘'];
    let got = told(await Promise.all(SAID.map(q => see(q, WASH, '세탁기'))), without(WASH, /LG/));
    check(got[0], '어떻게 말해도 싫다는 회사를 빼고 나머지를 보여 준다', got[1]);
    got = told(await Promise.all(['삼성이랑 LG 빼고 세탁기 추천해줘', 'LG, 삼성은 싫어 세탁기 추천해줘', '세탁기 추천해줘 삼성·LG 제외', 'LG 삼성 말고 세탁기 추천해줘', 'LG는 싫고 삼성도 별로야 세탁기 추천해줘'].map(q => see(q, WASH, '세탁기'))), without(WASH, /LG|삼성/));
    check(got[0], '둘을 싫다고 하면 둘 다 뺀다', got[1]);

    // 여러 낱말로 된 이름, 다르게 적는 이름.
    const NAMES = [['갤럭시 버즈는 싫어 이어폰 추천해줘', BUDS, '이어폰', /버즈/], ['에어팟 말고 이어폰 추천해줘', BUDS, '이어폰', /에어팟/], ['애플은 싫어 이어폰 추천해줘', BUDS, '이어폰', /Apple/], ['아이폰 17 말고 스마트폰 추천해줘', PHONE, '스마트폰', /아이폰 17 자급제/], ['스마트폰 추천해줘 아이폰은 빼고', PHONE, '스마트폰', /아이폰/], ['홍미노트 말고 스마트폰 추천해줘', PHONE, '스마트폰', /레드미노트/],
      ['스마트워치 추천해줘 애플워치 빼고', WATCH, '스마트워치', /애플워치/], ['갤워치는 별로야 스마트워치 추천해줘', WATCH, '스마트워치', /갤럭시워치/], ['아수스 말고 노트북 추천해줘', BOOK, '노트북', /ASUS/], ['맥북 말고 노트북 추천해줘', BOOK, '노트북', /맥북/], ['플스 말고 게임기 추천해줘', GAME, '게임기', /플레이스테이션/], ['LG 올레드는 싫어 TV 추천해줘', TV, 'TV', /올레드/], ['다이슨은 무거워서 싫어 무선청소기 추천해줘', VAC, '무선청소기', /다이슨/]];
    for (const [q, rows, query, re] of NAMES) { const x = await see(q, rows, query); check(without(rows, re)(x), `그것만 뺀다 — «${q}»`, x.titles); }
    // 회사 사전에 없는 이름은 찾은 상품의 이름을 보고 안다. 종류 · 크기를 말해도 뺀다.
    const MINI = set('미닉스 더 에어드라이 미니건조기 5kg', '위닉스 인버터 건조기 10kg', '쿠오레 히트펌프 빨래건조기 10kg', '미닉스 미니건조기 프로 3.5kg'), ROBOT = set('HU LULU 무선 스마트 로봇청소기', 'THUNDER 흡입 로봇청소기', '틴도우 스마트 로봇청소기'), COOL = set('캐리어 클라윈드 슬림 냉장고 168L', '위니아 양문형 냉장고 500L', 'TCL 일반형 냉장고 200L'),
      MIST = set('풀라스 대용량 초음파 가습기 7L', '포른 미니 초음파 가습기', '한일 가열식 가습기 4L'), LONG = set('브리츠 무선 블루투스 이어폰 BE5', 'BOACE 무선 이어폰 V6', '앤커 사운드코어 무선 이어폰 P30i');
    const MORE = [['미닉스는 싫어 건조기 추천해줘', MINI, '건조기', /미닉스/], ['미닉스는 별로였어 건조기 추천해줘', MINI, '건조기', /미닉스/], ['건조기 추천해줘 쿠오레랑 미닉스 빼고', MINI, '건조기', /미닉스|쿠오레/], ['HU는 싫어 로봇청소기 추천해줘', ROBOT, '로봇청소기', /^HU /], ['캐리어는 싫어 냉장고 추천해줘', COOL, '냉장고', /캐리어/], ['대용량은 싫어 가습기 추천해줘', MIST, '가습기', /대용량/], ['미니 말고 가습기 추천해줘', MIST, '가습기', /미니/], ['초음파는 싫고 가습기 추천해줘', MIST, '가습기', /초음파/],
      ['BOACE는 별로였어 배터리 오래가는 무선 이어폰 추천해줘', LONG, '배터리 오래가는 무선 이어폰', /BOACE/], ['브리츠는 별로였어 배터리 오래가는 무선 이어폰 추천해줘', LONG, '배터리 오래가는 무선 이어폰', /브리츠/]];
    got = told(await Promise.all(MORE.concat([['드럼은 싫어 세탁기 추천해줘', WASH, '세탁기', /드럼/]]).map(([q, rows, query, re]) => see(q, rows, query).then(x => ({ ...x, rows, re })))), x => without(x.rows, x.re)(x));
    check(got[0], '사전에 없는 회사나 종류 이름도 싫다고 하면 그것만 뺀다', got[1]);

    // 싫다는 말이 아닌 것.
    const KEPT = [['LG 말고는 다 별로야 세탁기 추천해줘', WASH, '세탁기', /LG/], ['소음 싫어서 조용한 LG 세탁기 찾아요', WASH, '세탁기', /LG/], ['LG 조용한 세탁기 추천해줘', WASH, '세탁기', /LG/], ['세탁기 LG로 추천해줘', WASH, '세탁기', /LG/], ['세탁기 추천해줘 LG면 좋겠어', WASH, '세탁기', /LG/], ['설치비 별로 안 드는 LG 세탁기 추천해줘', WASH, '세탁기', /LG/]];
    for (const [q, rows, query, re] of KEPT) { const x = await see(q, rows, query); check(only(rows, re)(x), `찾는 회사다 — «${q}»`, x.titles); }
    const asks = await see('LG는 별로야?', WASH, 'LG 세탁기'), either = await see('LG만 추천하지 말고 다른 것도 보여줘 세탁기', WASH, '세탁기');
    check(asks.titles.some(t => /LG/.test(t)) && without(WASH, NONE)(either), '«LG는 별로야?» · «LG만 추천하지 말고» 는 빼 달라는 말이 아니다', [asks.titles, either.titles]);
    const doubt = await see('아이폰 17 별로인데 살까?', PHONE, '아이폰 17');
    check(doubt.titles.some(t => /아이폰 17 자급제/.test(t)), '«아이폰 17 별로인데 살까?» 는 그 상품을 묻는 말이다', doubt.titles);
    const dryer = await see('LG 세탁기는 별로였는데 건조기 추천해줘', DRY, '건조기');
    check(without(DRY, NONE)(dryer), '세탁기가 별로였다고 건조기까지 빼지 않는다', dryer.titles);

    // 지나가며 말한 이름 — 모델이 검색어에서 뺀 회사를 도로 붙이지 않는다.
    const PAST = [['지금 LG 쓰는데 세탁기 추천해줘', WASH, '세탁기'], ['LG 세탁기가 고장났어 세탁기 추천해줘', WASH, '세탁기'], ['LG급 세탁기 추천해줘', WASH, '세탁기'], ['LG는 비싸던데 세탁기 추천해줘', WASH, '세탁기'], ['LG는 믿음이 안 가 세탁기 추천해줘', WASH, '세탁기'], ['꼭 LG일 필요는 없어 세탁기 추천해줘', WASH, '세탁기'], ['아이폰이랑 잘 맞는 이어폰 추천해줘', BUDS, '이어폰'], ['LG 건조기 옆에 둘 세탁기 추천해줘', WASH, '세탁기'], ['LG 냉장고랑 어울릴 세탁기 추천해줘', WASH, '세탁기'], ['갤럭시랑 연동 잘 되는 이어폰 추천해줘', BUDS, '이어폰'], ['다이슨 쓰다가 고장나서 무선청소기 추천해줘', VAC, '무선청소기'], ['지금 브리츠 쓰는데 배터리 오래가는 무선 이어폰 추천해줘', LONG, '배터리 오래가는 무선 이어폰'], ['지금 다이슨 쓰는데 배터리 오래가는 무선청소기 추천해줘', VAC, '무선청소기'], ['지금 BOACE 쓰는데 배터리 오래가는 무선 이어폰 추천해줘', LONG, '배터리 오래가는 무선 이어폰']];
    got = told(await Promise.all(PAST.map(([q, rows, query]) => see(q, rows, query).then(x => ({ ...x, rows })))), x => without(x.rows, NONE)(x));
    check(got[0], '지나가며 말한 회사 것만 보여 주지 않는다', got[1]);

    // 이어지는 대화 — 서버가 하듯 서명한 상태로만 넘긴다.
    const AC = require('../api/_aicontext'), CS = require('../api/_convstate');
    const chat = async (rows, turns) => {
      const out = []; let token = '', history = [], cards = [];
      for (const [q, query] of turns) {
        const now = Date.now(), prior = AC.verifyConversationState(token, now), memory = CS.resolve(prior, history, q, { window: 6, textLimit: 1200 });
        const x = await see(q, rows, query, { input: { history, memory, lastProduct: prior ? prior.product : '', view: { source: 'chat' }, contextProducts: cards.map(c => ({ productId: c.productId, vendorItemId: c.vendorItemId, title: c.title, mall: '쿠팡', mallId: '쿠팡' })) }, context: cards.map(c => rows.find(r => r.productId === c.productId)).filter(Boolean).map(r => ({ ...r, hist: steady(r.lprice) })) });
        const rem = x.r.remember || {}; memory.next.product = rem.product || (prior && prior.product) || memory.next.product; memory.next.constraints.avoid = (rem.avoid || []).join(',');
        token = AC.createConversationState(memory.next, now); cards = x.r.items || []; history = history.concat([{ role: 'user', content: q }, { role: 'assistant', content: x.r.text }]); out.push(x);
      }
      return out;
    };
    for (const no of ['LG는 싫어', 'LG 말고 다른 거', 'LG 세탁기는 별로야', 'LG는 추천하지 마']) {
      const [, a, b, c] = await chat(WASH, [['세탁기 추천해줘', '세탁기'], [no, '세탁기'], ['더 싼 거 없어?', '세탁기'], ['통돌이로 추천해줘', '통돌이 세탁기']]);
      check([a, b, c].every(x => x.titles.length && !x.titles.some(t => /LG/.test(t))), `«${no}» 라고 하면 그다음 질문에서도 뺀다`, [a, b, c].map(x => x.titles));
    }
    const oled = await chat(TV, [['LG 올레드는 싫어 TV 추천해줘', 'TV'], ['더 싼 거 없어?', 'TV'], ['65인치로 추천해줘', '65인치 TV']]);
    check(oled.every(x => x.titles.length && !x.titles.some(t => /올레드/.test(t))) && oled[0].titles.some(t => /LG/.test(t)), '여러 낱말로 된 이름도 그대로 기억한다', oled.map(x => x.titles));
    const back = await chat(WASH, [['LG는 싫어 세탁기 추천해줘', '세탁기'], ['LG도 괜찮아 다시 추천해줘', '세탁기']]);
    check(back[1].titles.some(t => /LG/.test(t)), '다시 괜찮다고 하면 푼다', back[1].titles);
    const buds = await chat(BUDS, [['갤럭시 버즈 말고 이어폰 추천해줘', '이어폰'], ['에어팟도 빼줘', '이어폰'], ['더 싼 거 없어?', '이어폰']]);
    check(buds[2].titles.length && !buds[2].titles.some(t => /버즈|에어팟/.test(t)) && without(BUDS, /버즈|에어팟/)(buds[1]), '둘을 나눠 말해도 둘 다 기억한다', buds.map(x => x.titles));
  }

  console.log(`\n결과: ${pass} PASS / ${fail} FAIL\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
