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
 *  32  처음 보는 질문 40개를 진짜 GPT 에 물어 찾은 것 (첫 번째)
 *  33  처음 보는 질문 40개를 진짜 GPT 에 물어 찾은 것 (두 번째)
 *  34  처음 보는 질문 40개를 진짜 GPT 에 물어 찾은 것 (세 번째)
 *  35  처음 보는 질문 40개를 진짜 GPT 에 물어 찾은 것 (네 번째)
 *  36  처음 보는 질문 40개를 진짜 GPT 에 물어 찾은 것 (다섯 번째)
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
  const searched = [], efforts = [];
  const r = await Lite.answer({ question, ...(opt.input || {}) }, {
    chat: async req => {
      calls++; efforts.push(req.effort);
      if (opt.down) return { ok: false, reason: 'timeout' };
      if (req.role === 'classify') return opt.noplan ? { ok: false, reason: 'timeout' } : { ok: true, text: JSON.stringify({ search: true, query: opt.query, queries: [opt.query], maxPrice: null, minPrice: null, ...opt.plan }) };
      shown = linesOf(req); prompt = req.messages[req.messages.length - 1].content; system = req.messages[0].content;
      return { ok: true, finish: 'stop', text: JSON.stringify(opt.say ? opt.say(shown) : { text: '조건에 맞는 상품이에요.', picks: ['P1'] }) };
    },
    search: async q => { searched.push(q); return opt.searchFailed ? { ok: false, items: [] } : { ok: true, items: (opt.find ? opt.find(q) : rows).map(x => ({ ...x })) }; },
    attachHistory: async list => { list.forEach(it => { it.hist = opt.hist ? opt.hist(it) : steady(it.lprice); }); },
    resolveContext: async () => ({ verified: opt.context || [] }),
    selectorsFrom: cp => (Array.isArray(cp) ? cp : []),
    drops: async () => opt.drops || [], catalog: async () => [], today: () => TODAY
  });
  return { r, shown, prompt, system, calls, searched, efforts, first: String(r.text).split('\n')[0], card: (r.items || [])[0] || null };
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
    const odd = (await Promise.all(TALK.map(async q => [q, (await get(q)).r.text]))).filter(([q, t]) => t !== (/^(?:너|안녕|고마워)/.test(q) ? ABOUT.reply(ABOUT.asked(q, true)).text : '모델이 쓴 답이에요.'));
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
    const off = SPOT.filter(([q, want]) => (want ? C.spot(q) || C.coreQuery(q) : C.spot(q)) !== want).map(([q, want]) => [q, want, C.spot(q), C.coreQuery(q)]);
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
      check(x.r.text.includes(require('../api/_ai-tone').soft(t).split('. ')[0]) && x.card, `«${t.split('. ')[0]}» 도 참말이다`, x.r.text);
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
    const run = (q, o) => ask(q, [KON, URB, BRI], { query: '무선 이어폰', hist, say: seen => ({ text: '방수 표기가 있어요.', picks: seen.slice(0, 2).map(l => l.ref) }), ...o });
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
      '여기 있는 것 중에 뭐가 좋아?', '여기서 제일 싼 게 뭐야?', '다른 거 보여줘', '네이버랑 쿠팡 중에 어디가 싸?', '클로드 모네 액자 추천해줘', '너 이거 최저가 맞아?', '너 왜 틀려?', '안녕 겨울 책', '하이라이터 추천', '너는 둘 중에 뭐가 나아?', '네이버랑 지피티 뭐가 달라?', '네 추천 이유가 뭐야?', '이 모델 특징이 뭐야?', '너는 뭐 쓰는 게 좋아?'];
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

    // 개수가 저마다 다르면 적힌 값이 아니라 한 개 값으로 견준다. 물어본 개수가 같으면 적힌 값으로 견준다.
    const WIPE = [item(1, '베베숲 물티슈 80매 10팩', 15900), item(2, '페넬로페 물티슈 70매 20팩', 21900), item(3, '브라운 물티슈 100매 4팩', 7900)];
    const wipe = await ask('제일 싼 물티슈 얼마야?', WIPE, { query: '물티슈', say: () => ({ text: '', picks: [] }) });
    check(wipe.card.productId === '2' && /한 장 값으로 견주면 「페넬로페[^」]*」 쪽이 가장 싸요\. 한 장에 16원꼴/.test(wipe.first) && /1,400장에 21,900원/.test(wipe.r.text) && /내는 돈이 가장 적은 건 「브라운[^」]*」 7,900원/.test(wipe.r.text), '개수가 다르면 한 장 값으로 견주고, 내는 돈이 가장 적은 것도 알린다', wipe.r.text);
    const blank = await ask('제일 싼 물티슈 얼마야?', [item(1, '베베숲 물티슈 80매 10팩', 15900), item(2, '페넬로페 물티슈 대용량', 21900), item(3, '브라운 물티슈 100매 4팩', 7900)], { query: '물티슈', say: () => ({ text: '', picks: [] }) });
    check(/^\*\*개수가 적힌 것 중에는 한 장 값으로/.test(blank.first), '개수를 모르는 것이 섞여 있으면 개수가 적힌 것 가운데서라고 밝힌다', blank.r.text);
    const murky = await ask('제일 싼 물티슈 얼마야?', [item(1, '베베숲 물티슈 10매입 10팩, 10개', 15900), item(2, '페넬로페 물티슈 1+1 70매 20팩', 21900), item(3, '브라운 물티슈 100매 4팩', 7900)], { query: '물티슈', say: () => ({ text: '', picks: [] }) });
    check(!/가장 싸요/.test(murky.r.text) && murky.r.items.length > 1, '몇 개인지 갈리면 가장 싸다고 하지 않는다', murky.r.text);
    const mixed = await ask('제일 싼 생수 얼마야?', [item(1, '석수 생수 500ml, 20개', 5900), item(2, '석수 생수 2L, 12개', 6900)], { query: '생수', say: () => ({ text: '', picks: [] }) });
    check(!/가장 싸요/.test(mixed.r.text), '크기가 다르면 한 개 값으로 견주지 않는다', mixed.r.text);
    const water = await ask('생수 2L 12병 최저가 얼마야?', [item(1, '농심 백산수 생수 2L 12병', 19400), item(2, '디포레 생수 2리터 12병', 8200), item(3, '풀무원샘물 생수 2L 12병', 13300)], { query: '생수 2L 12병', say: () => ({ text: '', picks: [] }) });
    check(water.card && water.card.productId === '2' && /가장 싸요/.test(water.first), '물어본 개수가 같으면 가장 싼 것을 말한다', water.r.text);
    const tab = await ask('제일 싼 갤럭시탭 얼마야?', [item(1, '삼성전자 갤럭시탭 A8 SM-X200 WiFi', 197000), item(2, '삼성전자 갤럭시탭 S10 Lite SM-X400', 549000)], { query: '갤럭시탭', say: () => ({ text: '', picks: [] }) });
    check(tab.card && tab.card.productId === '1' && /가장 싸요/.test(tab.first), '«SM-X200» 을 200개로 읽지 않는다', tab.r.text);

    const odd = await ask('제일 싼 제습기 얼마야?', [item(1, '롯데알미늄 제습기 12L', 179000), item(2, '옷장 뽀송 상자 리필', 3900), item(3, '위닉스 제습기 16L', 389000)], { query: '제습기', say: seen => ({ text: '저렴해요.', picks: [seen.find(o => /뽀송/.test(o.title)).ref] }) });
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

  section('32. 진짜 GPT 시험 2026-12-29 — 처음 보는 질문 40개에서 찾은 것');
  {
    const C2 = require('../api/_ai-conditions'), SI = require('../api/_shopintent'), I = Lite._internal, CS = require('../api/_convstate');
    // «10만원 넘는 건 빼줘» 는 10만원까지, «5만원 이하는 빼줘» 는 5만원부터다.
    const money = (q, max, min) => { const p = SI.parseConstraints(C2.budgetSense(q)); return (p.budgetMax || 0) === max && (p.budgetMin || 0) === min; };
    const PRICED = [['10만원 넘는 건 빼줘', 100000, 0], ['10만원 이상은 빼줘', 99999, 0], ['10만원 넘는 거 말고', 100000, 0], ['100만원 넘는 노트북은 부담스러워', 1000000, 0], ['20만원보다 비싼 건 싫어', 200000, 0], ['10만원 초과는 제외해줘', 100000, 0], ['50만원 넘는 건 못 사', 500000, 0],
      ['200만원 넘는 건 너무 비싸', 2000000, 0], ['5만원 이하는 빼줘', 0, 50000], ['3만원 안 되는 건 빼줘', 0, 30000], ['1만원 이하는 싫어', 0, 10000],
      // 이런 말은 그대로 읽는다.
      ['10만원 넘는 이어폰 추천해줘', 0, 100000], ['노트북 100만원 이하로 삼성은 빼줘', 1000000, 0], ['3만원 이하 삼성 빼고', 30000, 0], ['5만원 이하 중고 말고 새 제품', 50000, 0], ['20만원 이상 소니 말고 보스', 0, 200000], ['10만원 이하로 찾아줘', 100000, 0], ['20만원대 이어폰', 299999, 200000]];
    for (const [q, max, min] of PRICED) check(money(q, max, min), `예산 — «${q}»`, C2.budgetSense(q));
    check(C2.budgetSense('이어폰 추천해줘 5만원 넘는 거 빼고') === '이어폰 추천해줘 5만원 이하', '빼 달라는 말만 고쳐 읽고 나머지는 둔다', C2.budgetSense('이어폰 추천해줘 5만원 넘는 거 빼고'));

    // 무엇을 살지 정하지 않은 말 · 그 물건을 골라 달라는 말.
    for (const q of ['이번 주에 뭐 사면 좋아?', '오늘 뭐 사지', '뭐 살지 모르겠어', '월급 들어왔는데 뭐 살까', '심심한데 뭐 살까', '이번 달에 사면 좋은 거']) check(C2.wantsBuyable(q) && !C2.buyNoun(q), `무엇을 찾는지 없는 말 — «${q}»`, C2.buyNoun(q));
    for (const q of ['노트북 뭐 사야 돼?', '집들이 선물 뭐 사지', '엄마 생신인데 뭐 살까', '자취하는데 뭐 사야 돼?', '뭐 사면 후회 안 해?']) check(!C2.wantsBuyable(q), `오늘 내린 것을 찾는 말이 아니다 — «${q}»`);
    const DROP = [item(1, '삼성전자 25W 충전기', 14590), item(2, 'FURYCUBE G3 무선 마우스', 26900)], low = it => { const o = []; for (let i = 59; i >= 0; i--) o.push({ date: day(i), price: i ? it.lprice * 1.6 : it.lprice }); return PS.statsFrom(o); };
    const week = await ask('이번 주에 뭐 사면 좋아?', [item(9, '손편지 세트', 5000)], { query: '선물', drops: DROP, hist: low });
    check(!week.searched.length && week.r.items.length === 2 && /오늘 값이 내린 것 중에서/.test(week.first), '«이번 주에 뭐 사면 좋아?» 에 아무 선물이나 찾지 않는다', [week.searched, week.first]);

    // 알맞은 크기를 묻는 말은 살 때를 묻는 말이 아니다.
    for (const q of ['제습기 몇 리터짜리 사야 돼?', '모니터 몇 인치가 좋아?', '4인 가족 밥솥 몇 인용 사야 해?', '캐리어 크기는 어느 정도가 좋아?', '노트북 램 몇 기가 필요해?', '얼마나 큰 거 사야 돼?']) check(V.asksSize(q) && !V.asksTiming(q), `크기를 묻는 말 — «${q}»`);
    for (const q of ['몇 월에 사야 해?', '어느 계절에 사야 돼?', '지금 사야 돼 말아야 돼?', '이거 사야 할까?', '에어컨 지금 사야 해 여름에 사야 해?']) check(V.asksTiming(q) && !V.asksSize(q), `살 때를 묻는 말 — «${q}»`);
    check(['어떤 거 사야 해?', '뭘 사야 할지 모르겠어', '뭐 사면 돼?', '어떤 걸 살까'].every(V.asksRecommend) && !V.asksTiming('어떤 거 사야 해?'), '«어떤 거 사야 해?» 는 골라 달라는 말이다');
    const DRYERS = [item(1, '쿠쿠 제습기 16L', 216810), item(2, '위닉스 제습기 18L', 389000)];
    const size = await ask('제습기 몇 리터짜리 사야 돼? 20평이야', DRYERS, { query: '제습기 16L', say: s => ({ text: '보통 20평이면 16L 안팎이면 돼요.', picks: [s[0].ref] }) });
    check(/^보통 20평이면 16L/.test(size.first) && /크기·용량을 묻는 말이다/.test(size.prompt) && /「쿠쿠 제습기 16L」/.test(size.r.text), '크기를 물으면 그 답이 먼저다', size.r.text);

    // 까닭을 묻는 말에 같은 상품을 한 번 더 추천하지 않는다.
    check(['왜 그걸 추천한 거야?', '왜 이거 추천해?', '추천 이유가 뭐야?'].every(V.asksWhy) && !['왜 비싸?', '다른 거 추천해줘 이유도 알려줘', '이유 말고 다른 거 추천해줘'].some(V.asksWhy), '까닭을 묻는 말을 알아본다');
    const why = await ask('왜 그걸 추천한 거야?', [], { query: '', plan: { search: false, queries: [] }, context: [{ ...item(1, '로지텍 G304 무선 마우스', 39900), hist: steady(39900) }], input: { contextProducts: [{ productId: '1', vendorItemId: '91', title: '로지텍 G304 무선 마우스' }], view: { source: 'chat' } }, say: () => ({ text: '선이 없고 값이 두 달째 그대로라서 골랐어요.', picks: ['P1'] }) });
    check(/^선이 없고/.test(why.first) && !/추천해요/.test(why.r.text) && !why.r.topRecommendation, '까닭만 말한다', why.r.text);

    // 두 모델을 적어 견주면 앞에서 말한 예산에 걸지 않는다.
    const CARD = [item(1, 'MSI 지포스 RTX 5060 벤투스 그래픽카드', 700000), item(2, 'MSI 지포스 RTX 4060 벤투스 그래픽카드', 760000), item(3, 'MSI 지포스 RTX 3060 벤투스 그래픽카드', 539000)];
    const memory = CS.resolve(CS.resolve(null, [], '그래픽카드 50만원대로 뭐가 좋아?', {}).next, [{ role: 'user', content: '그래픽카드 50만원대로 뭐가 좋아?' }], 'RTX 5060이랑 4060 중에 뭐가 나아?', {});
    const gpu = await ask('RTX 5060이랑 4060 중에 뭐가 나아?', null, { find: q => CARD.filter(x => x.title.includes(q.match(/\d{4}/)[0])), query: 'RTX 5060', plan: { queries: ['RTX 5060 그래픽카드', 'RTX 4060 그래픽카드'], minPrice: 500000, maxPrice: 599999 }, input: { memory, lastProduct: '그래픽카드' }, say: s => ({ text: 'RTX 5060이 4060보다 새 모델이라 더 빨라요.', picks: [s.find(o => /5060/.test(o.title)).ref] }) });
    check(gpu.r.items.length === 2 && /5060/.test(gpu.r.items[0].title) && !/예산/.test(gpu.r.text) && /5060이 4060보다 새 모델/.test(gpu.r.text), '모델을 적어 견주면 앞의 예산을 풀고, 모델 번호를 금액으로 읽지 않는다', gpu.r.text);
    check(I.bareUnknownWon('가격은 39900이에요', new Set([29900]), 'RTX 5060').length === 1 && !I.bareUnknownWon('5060이 4060보다 빨라요', new Set([700000]), 'RTX 5060이랑 4060').length, '모르는 금액은 그대로 잡는다');

    // 화면에 상품이 하나뿐이어도 «제일 싼 건» 은 그 하나를 가리킨 말이 아니다.
    const LAP = [item(1, 'LG전자 그램15 노트북', 669000), item(2, 'neobook 노트북 14.1 셀러론', 339000), item(3, '삼성전자 갤럭시북 노트북', 561230)], seen1 = { contextProducts: [{ productId: '1', vendorItemId: '91', title: LAP[0].title }], view: { source: 'chat' }, lastProduct: '노트북' };
    for (const plan of [{}, { search: false, queries: [], query: '' }]) {
      const cheapest = await ask('제일 싼 건 뭐야?', LAP, { query: '노트북', plan, context: [LAP[0]], input: seen1, say: s => ({ text: '', picks: s[0] ? [s[0].ref] : [] }) });
      check(cheapest.card && cheapest.card.productId === '2' && /가장 싸요/.test(cheapest.first) && !/핫딜/.test(cheapest.r.text), `«제일 싼 건 뭐야?» 는 새로 찾아 답한다 (${plan.search === false ? '계획이 찾지 않겠다고 해도' : '계획대로'})`, cheapest.r.text);
    }
    const among = await ask('이 중에 제일 싼 건 뭐야?', LAP, { query: '', plan: { search: false, queries: [] }, context: [LAP[0], LAP[2]], input: { ...seen1, contextProducts: [LAP[0], LAP[2]].map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title })) }, say: s => ({ text: '갤럭시북이 더 싸요.', picks: [s[1].ref] }) });
    check(!among.searched.length, '«이 중에» 라고 하면 보여 준 것 가운데서 고른다', among.searched);

    // 낱말이 많아 엉뚱한 것만 나오면 줄여서, 손님이 쓴 말로 다시 찾는다.
    const JUNK = ['도블레 항균 도마', '틴도우 물걸레 로봇청소기', '듀이트리 스네일 크림', '칫솔 거치대 헤어라인'].map((t, i) => item(50 + i, t, 20000)), BABY = [item(1, '하기스 네이처메이드 밴드형 기저귀 대형', 19400), item(2, '킨도 밴드형 기저귀', 54640), item(3, '리베로 터치 밴드형 기저귀 36p', 62770)];
    const baby = await ask('기저귀 4단계 팬티형 추천해줘', null, { query: '기저귀 4단계 팬티형', find: q => (/팬티형/.test(q) ? JUNK : BABY) });
    check(baby.searched.includes('기저귀 4단계') && baby.r.items.length > 0 && baby.r.items.every(c => /기저귀/.test(c.title)), '엉뚱한 것만 나오면 낱말을 줄여 다시 찾는다', [baby.searched, baby.r.items.map(c => c.title)]);
    check(/팬티/.test(baby.first) && /찾지 못했어요/.test(baby.first), '팬티형을 찾는데 밴드형뿐이면 그렇다고 먼저 말한다', baby.r.text);
    const lotion = await ask('무선 이어폰 추천해줘', [item(1, '소니 무선 이어폰', 90000), item(2, 'QCY 이어폰', 20000), item(3, '삼성 버즈', 100000)], { query: '무선 이어폰' });
    check(lotion.searched.length === 1, '맞는 것이 나오면 다시 찾지 않는다', lotion.searched);
    const QUEEN = [item(1, '겨울 극세사 이불 슈퍼싱글/퀸 보온', 33900)], PLAINQ = [item(2, '룸엑스 극세사 겨울 이불', 23800), item(3, 'LINSHU 겨울 차렵이불', 26600)];
    const quilt = await ask('겨울 이불 추천해줘 퀸사이즈', null, { query: '퀸 겨울 이불', find: q => (q === '퀸 겨울 이불' ? PLAINQ : QUEEN) });
    check(quilt.searched.includes('겨울 이불 퀸사이즈') && quilt.shown[0].title.includes('퀸'), '검색어를 바꿔 찾은 것에 물어본 크기가 없으면 손님이 쓴 말로 다시 찾는다', [quilt.searched, quilt.shown.map(x => x.title)]);

    // 이불의 크기.
    const bed = CK.matcher('겨울 이불 퀸사이즈', ['겨울 극세사 이불 슈퍼싱글/퀸', '겨울 차렵이불 슈퍼싱글', '겨울 이불 킹 220x240', '차렵이불 겨울용, Q', '겨울 차렵이불'], {});
    check(['겨울 극세사 이불 슈퍼싱글/퀸', '겨울 차렵이불 슈퍼싱글', '겨울 이불 킹 220x240', '차렵이불 겨울용, Q', '겨울 차렵이불'].map(t => bed.of(t).rank).join('') === '02201', '퀸 이불을 찾는데 슈퍼싱글과 킹은 다른 크기다');
    check(!CK.matcher('퀸 앨범', ['퀸 그레이티스트 히츠 앨범', '아이유 앨범'], {}).of('아이유 앨범').has('kind'), '밴드 이름 퀸은 이불 크기가 아니다');
    check(CK.matcher('단백질 보충제 초코맛', ['얼티브 비건 프로틴 초코, 250ml'], {}).of('얼티브 비건 프로틴 초코, 250ml').rank === 0, '프로틴은 단백질이다');

    // 캡슐의 규격은 만든 회사가 아니다.
    check(C2.capsuleFor('커피머신 네스프레소 캡슐 되는 거 20만원 이하') === '네스프레소 호환 캡슐 커피머신 20만원 이하' && C2.capsuleFor('네스프레소 호환 캡슐 추천') === '네스프레소 호환 캡슐 추천' && C2.capsuleFor('네스프레소 커피머신 추천') === '네스프레소 커피머신 추천', '«네스프레소 캡슐 되는 거» 는 규격을 말한 것이다', C2.capsuleFor('커피머신 네스프레소 캡슐 되는 거 20만원 이하'));
    const POD = [item(1, 'SCISHARE 네스프레소 호환 캡슐 커피 머신', 99000), item(2, '네스프레소 시티즈 캡슐커피머신', 258070)], pod = await ask('커피머신 네스프레소 캡슐 되는 거 20만원 이하', POD, { query: '네스프레소 호환 커피머신', plan: { maxPrice: 200000 } });
    check(pod.card && pod.card.productId === '1' && !/없어요/.test(pod.first), '호환 머신이 있는데 예산 안에 없다고 하지 않는다', pod.r.text);

    // 면도기를 이야기하던 중의 브라운은 회사다.
    check(C2.asBrand('브라운 걸로 하나 골라줘', '필립스 3000X 전기면도기').startsWith('BRAUN') && C2.asBrand('브라운 색 있어?', '필립스 전기면도기') === '브라운 색 있어?' && C2.asBrand('브라운으로 보여줘', '스탠리 텀블러') === '브라운으로 보여줘', '브라운 — 면도기면 회사, 텀블러면 색');

    // 용량을 숫자만 말하기도 한다.
    check(C2.withOption('512는?', '아이폰 17 프로') === '아이폰 17 프로 512GB' && C2.withOption('512는?', '생수') === '', '«512는?» 은 휴대폰의 용량이다', C2.withOption('512는?', '아이폰 17 프로'));
    check(!C2.untold('가벼운 무선 마우스', '초경량 무선 마우스').length && !C2.untold('조용한 선풍기', '신일 저소음 선풍기').length && C2.untold('가벼운 무선 마우스', '로지텍 무선 마우스').length === 1, '같은 뜻으로 적힌 말은 적힌 것이다');
    check(C2.coreQuery('airpods pro 3 price') === 'airpods pro 3' && C2.coreQuery('에어팟 프로 3 price') === '에어팟 프로 3 price', '영어로만 물었으면 묻는 말을 뗀다', C2.coreQuery('airpods pro 3 price'));

    // 묶음에 든 수.
    const PACK = [['석수 먹는샘물 무라벨, 2L, 18개', 18], ['크레쏘 네스프레소 캡슐 커피 호환, 5개, 10개입, 5.5g', 50], ['베베숲 물티슈 80매 10팩', 800], ['리베로 터치 밴드형 기저귀 36p', 36], ['스파클 무라벨 천연암반수', 0], ['물티슈 10매입 10팩, 10개', 0], ['물티슈 1+1 70매 20팩', 0], ['브리츠 무선 이어폰 6개 고감도 마이크', 0], ['SCISHARE 캡슐 커피머신 3세대', 0]];
    for (const [t, n] of PACK) check(((C2.packOf(t) || {}).n || 0) === n, `묶음 ${n || '모름'} ← ${t}`, C2.packOf(t));
    check(/^한 개에 563원꼴 \(18개\)$/.test(I.productLine('P1', { title: '석수 먹는샘물 무라벨, 2L, 18개', price: 10140 }, TODAY, { dealOf: () => null }).each), '상품 줄에 한 개 값을 적는다');

    // 이어 말한 부정은 같은 것을 두고 한 말이다.
    const MON = '에비크 FHD 포터블 모니터 16inch 휴대용', no = s => CK.denied(s, { M: null, title: MON, name: MON, question: '그거 닌텐도 스위치랑 연결돼?', price: 99000, recorded: true, fits: true });
    check(!no(`「${MON}」의 닌텐도 스위치 연결 지원 여부와 입력 단자는 목록에 없어 확인된다고 말씀드리기 어려워요.`) && no(`「${MON}」는 찾지 못했어요.`) === 'thing', '단자를 모른다는 말을 상품이 없다는 말로 듣지 않는다');

    // 이름난 회사.
    const mark = t => !!I.productLine('P1', { title: t, price: 1000 }, TODAY, { dealOf: () => null }).famous;
    check(mark('LG전자 그램15 노트북') && mark('로지텍 G304') && !mark('AUUSDA 15.6인치 노트북') && !mark('다이슨 V12 호환 필터'), '이름난 회사의 상품에 표시한다');

    // 자리가 없으면 기다렸다 다시 부르고, 조금 생각하게 한다.
    const ran = async env => {
      const was = process.env.AI_LITE_THINK; if (env) process.env.AI_LITE_THINK = env; else delete process.env.AI_LITE_THINK;
      const sent = []; let busy = 2;
      const r = await Lite.answer({ question: '무선 이어폰 추천해줘' }, { chat: async o => { sent.push(o.effort); if (busy-- > 0) return { ok: false, reason: 'busy' }; return { ok: true, finish: 'stop', text: o.role === 'classify' ? '{"search":true,"query":"무선 이어폰","queries":["무선 이어폰"],"maxPrice":null,"minPrice":null}' : '{"text":"가볍고 오래 가요.","picks":["P1"]}' }; },
        search: async () => ({ ok: true, items: [item(1, '소니 무선 이어폰', 90000)] }), attachHistory: async l => { l.forEach(it => { it.hist = steady(it.lprice); }); }, today: () => TODAY });
      if (was === undefined) delete process.env.AI_LITE_THINK; else process.env.AI_LITE_THINK = was;
      return { r, sent };
    };
    const [wait, plain] = [await ran(''), await ran('0')];
    check(wait.r.lite.planned && wait.r.lite.llm === 'ok' && wait.sent.join() === 'low,low,low,medium', '여럿이 한꺼번에 물어도 순서를 기다렸다 답한다', wait.sent);
    check(plain.sent.every(x => x === undefined), 'AI_LITE_THINK=0 이면 예전처럼 부른다', plain.sent);
  }

  section('33. 진짜 GPT 두 번째 시험 2026-12-29 — 처음 보는 질문 40개에서 찾은 것');
  {
    const C2 = require('../api/_ai-conditions'), I = Lite._internal;
    const seen = (...rows) => ({ contextProducts: rows.map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title })), view: { source: 'chat' } });

    // 줄여 쓰고 붙여 쓴 말에서도 상품 이름만 남는다.
    const CASUAL = [['닌텐도 스위치2 지금 사도돼?', '닌텐도 스위치2', 1], ['아이폰17 지금 사도됨?', '아이폰17', 1], ['에어팟 프로3 사도되나요', '에어팟 프로3', 1], ['다이슨 에어랩 살만함?', '다이슨 에어랩', 1], ['로지텍 g304 얼마임', '로지텍 g304'], ['로지텍 g304 얼마정도해?', '로지텍 g304'],
      ['에어프라이어 추천좀', '에어프라이어', 0, 1], ['에어프라이어 추천부탁드려요', '에어프라이어', 0, 1], ['에어프라이어 뭐사야돼', '에어프라이어'], ['에어프라이어 살려고하는데', '에어프라이어'], ['에어프라이어좀 찾아줘', '에어프라이어'], ['에어프라이어 ㅊㅊ', '에어프라이어', 0, 1]];
    for (const [q, core, timing, pick] of CASUAL) check(C2.coreQuery(q) === core && (timing === undefined || !timing === !V.asksTiming(q)) && (!pick || V.asksRecommend(q)), `줄여 쓴 말 — «${q}»`, [C2.coreQuery(q), V.asksTiming(q), V.asksRecommend(q)]);

    // 딸린 것을 함께 사야 하는지 묻는 말은 살 때를 묻는 말이 아니다.
    for (const q of ['칫솔모도 같이 사야돼?', '필터도 따로 사야 해?', '케이스도 같이 사야 하나?']) check(!V.asksTiming(q), `딸린 것을 묻는 말 — «${q}»`);
    for (const q of ['이거 지금 사야 돼?', '그냥 사도 돼?', '이거 존버할까?', '지금 사기 어떰?', '살 타이밍이야?']) check(V.asksTiming(q), `살 때를 묻는 말 — «${q}»`);

    // «언제 사는 게 좋아?» 에는 얼마가 되면 사라고 답한다.
    const dip = p => { const o = []; for (let i = 59; i >= 0; i--) o.push({ date: day(i), price: i >= 8 && i <= 10 ? 749800 : p }); return PS.statsFrom(o); };
    const SW = item(1, '닌텐도 스위치2 본체 BEE-001', 775790);
    const DIPPED = { ...SW, hist: dip(SW.lprice) }, when = await ask('그럼 언제 사는게 좋아?', [SW], { query: '닌텐도 스위치2', context: [DIPPED], input: { ...seen(SW), lastProduct: '닌텐도 스위치2' } });
    const now = await ask('지금 사도 돼?', [SW], { query: '닌텐도 스위치2', context: [DIPPED], input: { ...seen(SW), lastProduct: '닌텐도 스위치2' } });
    check(/749,800원쯤 되면 사세요/.test(when.first) && /지켜보세요/.test(now.first) && !/749,800원쯤/.test(now.first), '«언제» 를 물으면 얼마일 때 살지, «지금» 을 물으면 지금 살지 답한다', [when.first, now.first]);
    const flatWhen = await ask('그럼 언제 사는게 좋아?', [SW], { query: '닌텐도 스위치2', context: [{ ...SW, hist: steady(SW.lprice) }], input: { ...seen(SW), lastProduct: '닌텐도 스위치2' } });
    check(!/쯤 되면 사세요/.test(flatWhen.r.text), '더 쌌던 적이 없으면 얼마를 기다리라고 하지 않는다', flatWhen.r.text);

    // 회사 둘과 물건 하나를 적고 고르는 말이면 회사마다 찾는다.
    const AC = { 삼성: item(1, '삼성전자 스탠드 에어컨 AF17', 1500000), LG: item(2, 'LG전자 휘센 스탠드 에어컨 FQ18', 1700000) };
    const rivals = await ask('삼성 vs LG 에어컨 뭐가 나음', null, { query: '에어컨', plan: { search: false, queries: ['에어컨'] }, find: q => (/삼성/.test(q) ? [AC.삼성] : /LG/i.test(q) ? [AC.LG] : [item(9, '캐리어 에어컨', 900000)]), say: s => ({ text: '같은 평형이면 값과 기록을 견주세요.', picks: s.map(x => x.ref) }) });
    check(rivals.searched.length === 2 && /삼성/.test(rivals.searched[0]) && /LG/i.test(rivals.searched[1]) && rivals.r.items.length === 2, '«삼성 vs LG 에어컨» 은 회사마다 하나씩 찾는다', [rivals.searched, rivals.r.items.map(x => x.title)]);
    for (const q of ['삼성이랑 LG 중에 AS 어디가 좋아?', '삼성 에어컨 추천해줘', '삼성 LG 주식 뭐가 좋아?']) { const r = await ask(q, [AC.삼성], { query: '', plan: { search: false, queries: [] }, say: () => ({ text: '잘 모르겠어요.', picks: [] }) }); check(!r.searched.some(x => /LG/i.test(x)), `회사 둘을 견줘 물건을 고르는 말이 아니다 — «${q}»`, r.searched); }

    // «다이슨 말고» 라고 했을 뿐인데 모델이 마음대로 회사를 고르지 않는다.
    const VAC = [item(1, '신일 무선 청소기 BLDC', 120000), item(2, '한경희 에어핏 무선청소기', 170050), item(3, '삼성전자 비스포크 제트 무선청소기', 420000)];
    const refuse = await ask('무선청소기 다이슨 말고 50만원 밑으로', VAC, { query: '삼성 무선청소기', plan: { maxPrice: 500000 } });
    check(refuse.searched[0] === '무선청소기' && refuse.r.items.length > 0, '빼 달라고 한 회사 대신 고른 회사를 검색어에서 뗀다', refuse.searched);
    const mine = await ask('삼성 무선청소기 다이슨 말고', VAC, { query: '삼성 무선청소기' });
    check(/삼성/.test(mine.searched[0]), '손님이 말한 회사는 그대로 찾는다', mine.searched);

    // 보여 준 것 가운데 더 싼 것을 물으면 새로 찾지 않고 그 상품들끼리 견준다.
    const SPK = [item(1, '앤커 사운드코어 셀렉트4 Go 블루투스 스피커', 25900), item(2, '우리투비 방수 흡착 블루투스 스피커 SM S1', 6410), item(3, '브리츠 블루투스 스피커 BZ-10', 19900)], input = { ...seen(...SPK), lastProduct: '블루투스 스피커' };
    for (const [q, n] of [['1번이랑 2번 중에 뭐가 더 싸', 2], ['이 중에 제일 싼 건 뭐야?', 3]]) {
      const r = await ask(q, [item(8, '이름 모를 스피커', 3000)], { query: '블루투스 스피커', context: SPK, input, say: s => ({ text: `「${s[0].name}」이 음질이 좋아요.`, picks: [s[0].ref] }) });
      check(!r.searched.length && r.card && r.card.productId === '2' && r.r.items.length === n && /우리투비/.test(r.first) && /싸요/.test(r.first) && /6,410원/.test(r.first), `보여 준 것끼리 견준다 — «${q}»`, [r.searched, r.first, r.r.items.length]);
    }
    const other = await ask('이거 말고 더 싼 거 없어?', [item(8, '필립스 블루투스 스피커', 5000)], { query: '블루투스 스피커', plan: { search: false, queries: [] }, context: SPK, input });
    check(other.searched.length > 0, '«이거 말고 더 싼 거» 는 새로 찾는다', other.searched);

    // 견줄 한쪽에 케이스만 나오면 손님이 쓴 말로 다시 찾는다.
    const TAB = item(1, '삼성전자 갤럭시 탭 S10 FE 10.9인치', 656090), PAD = item(2, 'Apple 2025 아이패드 (A16 모델)', 681990), CASES = [item(3, '애플 아이패드 11세대 케이스 북커버', 15000), item(4, '아이패드 11세대 강화유리 필름', 9000)];
    const versus = await ask('아이패드랑 비교하면 뭐가 나아', null, { query: '갤럭시 탭 S10 FE', plan: { queries: ['갤럭시 탭 S10 FE', '애플 아이패드 11세대'] }, context: [TAB], input: { ...seen(TAB), lastProduct: '갤럭시 탭 S10 FE' }, find: q => (/갤럭시/.test(q) ? [TAB] : q === '아이패드' ? [PAD] : CASES), say: s => ({ text: '화면이 비슷해요.', picks: s.map(x => x.ref) }) });
    check(versus.searched.includes('아이패드') && versus.r.items.some(x => x.productId === '2') && !versus.r.items.some(x => /케이스|필름/.test(x.title)), '«아이패드랑 비교하면» 에 케이스만 나오면 «아이패드» 로 다시 찾는다', [versus.searched, versus.r.items.map(x => x.title)]);

    // 피부 이름 — «지성피부» 와 «지성» 은 같은 말이다.
    const skin = CK.matcher('선크림 추천 지성피부', ['노모어오일리 무기자차 선크림 지성 노세범', '라운드랩 건성용 선크림', '셀리맥스 선크림 SPF50'], {});
    check(skin.of('노모어오일리 무기자차 선크림 지성 노세범').rank === 0 && skin.of('셀리맥스 선크림 SPF50').rank === 1, '«지성피부» 는 «지성» 이라고 적힌 것을 찾는 말이다');

    // 멀쩡한 문장을 지우지 않는다.
    const CHAIR = [item(1, '코지마 본사 설치 안마의자 아르코, CMC-A250', 1850000), item(2, '코지마 안마의자 엘리오, CMC-A312', 1730000)];
    const model = await ask('할머니 드릴 안마의자 추천해줘', CHAIR, { query: '안마의자', say: s => ({ text: `「${s[0].name}」(CMC-A250, 1,850,000원)를 먼저 추천해요. 1,730,000원짜리도 있어요.`, picks: [s[0].ref, s[1].ref] }) });
    check(/CMC-A250/.test(model.r.text) && /먼저 추천해요/.test(model.r.text), '모델 이름의 숫자와 값을 이어 읽지 않는다', model.r.text);
    const BT = [item(1, 'Ortizan 휴대용 블루투스 스피커 40W 출력 30시간', 52570)];
    const hours = await ask('블루투스 스피커 추천해줘', BT, { query: '블루투스 스피커', say: s => ({ text: `「${s[0].name}」이 30시간 재생이라고 적혀 있어 오래 들어요.`, picks: [s[0].ref] }) });
    const invented = await ask('블루투스 스피커 추천해줘', BT, { query: '블루투스 스피커', say: s => ({ text: `「${s[0].name}」은 50시간까지 들을 수 있어요. 들고 다니기 좋아요.`, picks: [s[0].ref] }) });
    check(/오래 들어요/.test(hours.r.text) && !/50시간/.test(invented.r.text) && /들고 다니기/.test(invented.r.text), '상품 이름에 적힌 숫자는 지어낸 사양이 아니다', [hours.r.text, invented.r.text]);

    // 문장을 덜어 낸 뒤에 상품 이야기가 하나도 안 남으면 찾은 것을 보여 준다.
    const husk = await ask('무선청소기 추천해줘', VAC, { query: '무선청소기', say: () => ({ text: '이 제품은 99,000원이에요. 구매 전 구성품과 모델명을 판매처에서 확인해 보세요.', picks: [] }) });
    check(husk.r.items.length > 0 && /청소기/.test(husk.r.text) && !/^구매 전/.test(husk.r.text), '알맹이 없는 말만 남으면 찾은 상품을 보여 준다', husk.r.text);

    // «네스프레소 호환 캡슐 커피머신» 이 찾는 것은 머신이다.
    const PODS = ['크레쏘 네스프레소 캡슐 커피 호환 버라이어티팩, 5개, 10개입', 'SCISHARE 네스프레소 호환 캡슐 커피 머신', '네스프레소 시티즈 캡슐커피머신', '돌체구스토 지니오 S 캡슐 커피머신', '캡슐커피머신 정리함 네스프레소 호환 캡슐 홀더'];
    const pods = q => { const M = CK.matcher(q, PODS, {}); return PODS.map(t => M.of(t).rank).join(''); };
    check(pods('네스프레소 호환 캡슐 커피머신') === '30023' && pods('네스프레소 호환 캡슐 커피머신 화이트')[0] === '3' && pods('네스프레소 머신 호환 캡슐')[0] < '2', '머신을 찾으면 캡슐이 아니고, 캡슐을 찾으면 캡슐이다', [pods('네스프레소 호환 캡슐 커피머신'), pods('네스프레소 머신 호환 캡슐')]);
  }

  section('34. 진짜 GPT 세 번째 시험 2026-12-29 — 처음 보는 질문 40개에서 찾은 것');
  {
    const C2 = require('../api/_ai-conditions'), I = Lite._internal;
    const run = days => { const o = []; for (let i = 59; i >= 0; i--) o.push({ date: day(i), price: days(i) }); return PS.statsFrom(o); };
    /** 한 달 전에는 더 쌌다 → «급하지 않으면 지켜보세요». 어제는 더 쌌다 → «지금은 기다리세요». 하루만 봤다 → 아직 모른다. */
    const was = p => run(i => (i >= 28 && i <= 32 ? Math.round(p * 0.85) : p)), just = p => run(i => (i >= 1 && i <= 3 ? Math.round(p * 0.85) : p)), once = p => PS.statsFrom([{ date: day(0), price: p }]);

    // ── «24기가짜리» · 이름표가 붙은 옵션
    for (const [q, out] of [['맥북 에어 M4 24gb짜리 얼마야', '맥북 에어 M4 24gb 얼마야'], ['생수 2리터짜리 묶음', '생수 2리터 묶음'], ['55인치짜리 TV 추천', '55인치 TV 추천'], ['3만원짜리 이어폰', '3만원짜리 이어폰'], ['짜리몽땅 인형', '짜리몽땅 인형']]) check(C2.tidyAsk(q) === out, `«짜리» 를 떼고 읽는다 — «${q}»`, C2.tidyAsk(q));
    for (const [q, last, out] of [['램 24기가짜리는?', '맥북 에어 m4', '맥북 에어 m4 램 24gb'], ['용량 512기가는?', '아이폰 17', '아이폰 17 512gb'], ['색상 블랙은?', '아이폰 17', '아이폰 17 블랙'], ['저장공간 1테라로는?', '아이폰 17', '아이폰 17 1tb'], ['화면 15인치는?', '맥북 에어 13인치', '맥북 에어 15인치'], ['램 16기가는?', 'LG 그램 노트북 512GB', 'LG 그램 노트북 512GB 램 16gb'], ['케이스는?', '아이폰 17', '']]) {
      check(C2.withOption(C2.tidyAsk(q), last) === out, `이름표가 붙은 옵션 — «${last}» 다음의 «${q}»`, C2.withOption(C2.tidyAsk(q), last));
    }

    // ── 종류를 두고 «지금 사도 돼?»
    const KIND = [['지금 그래픽카드 사면 호구임?', '그래픽카드'], ['에어컨 지금 사도 될까?', '에어컨'], ['요즘 램 사도 되나?', '램'], ['지금 냉장고 사면 손해야?', '냉장고'], ['건조기 살까 말까', '건조기'], ['게이밍 노트북 지금 사도 돼?', '게이밍 노트북'], ['다이슨 청소기 지금 사도 돼?', '다이슨 청소기'], ['SSD 지금 사도 돼?', 'SSD']];
    for (const [q, noun] of KIND) check(C2.asksKindNow(q) === noun, `종류를 두고 지금 사도 되는지 묻는 말 — «${q}»`, C2.asksKindNow(q));
    for (const q of ['지금 사도 돼?', '이거 지금 사도 돼?', '아이폰 17 지금 사도 돼?', '요즘 아이폰 사도 돼?', '에어컨은 언제 사는 게 싸?', '에어컨 여름에 사야 해 지금 사야 해?', '노트북 블프까지 기다려야 돼?', '선풍기 겨울에 사도 돼?', '공기청정기 사면 좋아?', '식기세척기 사면 손해야?', '노트북 케이스 지금 사도 돼?', '비트코인 지금 사도 돼?', '집 지금 사도 돼?', '노트북 추천해줘']) {
      check(C2.asksKindNow(q) === '', `종류를 두고 묻는 말이 아니다 — «${q}»`, C2.asksKindNow(q));
    }
    check(C2.buyNoun('오늘 게이밍 노트북 싸게 나온 거 있어?') === '게이밍 노트북', '«게이밍» 을 «게 없나» 의 게로 보고 떼지 않는다', C2.buyNoun('오늘 게이밍 노트북 싸게 나온 거 있어?'));

    const VGA = [item(1, 'GT710 사무용 그래픽카드 제조사 랜덤 발송', 25000), item(2, 'MSI 지포스 RTX 3060 그래픽카드', 539000), item(3, 'MSI 지포스 RTX 5060 그래픽카드', 579000), item(4, '갤럭시 지포스 RTX 5070 그래픽카드', 879000), item(5, '이엠텍 지포스 RTX 4060 그래픽카드', 449000), item(6, '지포스 GTX750 ~ RTX3090 그래픽카드 브랜드 랜덤 발송', 303000)];
    const NOPE = { search: false, queries: [] }, vga = (hist, o) => ask('지금 그래픽카드 사면 호구임?', VGA, { plan: NOPE, query: '', hist, say: s => ({ text: '게임용으로 무난해요.', picks: [s[0].ref] }), ...o });
    const one = await vga(it => (it.productId === '3' ? steady(it.lprice) : it.productId === '1' ? steady(it.lprice) : was(it.lprice)));
    check(one.searched.length === 1 && one.searched[0] === '그래픽카드', '계획이 일반 질문으로 보아도 그 종류를 찾아 답한다', one.searched);
    check(/^\*\*급하지 않으면 지켜보세요\.\*\*$/.test(one.first) && /값을 지켜본 그래픽카드 5개 중 1개만 지금 사도 괜찮아요\. 「MSI 지포스 RTX 5060[^」]*」 지금 579,000원이에요/.test(one.r.text) && one.card.productId === '3', '몇 개를 지켜봤고 몇 개가 지금 살 때인지로 답한다. 유난히 싼 것은 세지 않는다', one.r.text);
    const none = await vga(it => was(it.lprice));
    check(/^\*\*급하지 않으면 지켜보세요\.\*\*$/.test(none.first) && /5개 가운데 지금이 싼 때인 것은 없었어요\. 그래도 보신다면 「/.test(none.r.text) && (none.r.text.match(/급하지 않으면 지켜보세요/g) || []).length === 1, '지금이 싼 것이 없으면 없다고 하고, 같은 말을 되풀이하지 않는다', none.r.text);
    const wait = await vga(it => (it.productId === '3' ? was(it.lprice) : just(it.lprice)));
    check(/^\*\*지금은 기다리세요\.\*\*$/.test(wait.first), '절반이 넘게 기다릴 때면 기다리라고 한다', wait.r.text);
    const most = await vga(it => (['2', '3', '4', '6'].includes(it.productId) ? steady(it.lprice) : was(it.lprice)));
    check(/^\*\*지금 사도 괜찮은 그래픽카드가 많아요\.\*\*$/.test(most.first) && /값을 지켜본 5개 중 4개가 그래요/.test(most.r.text) && most.shown.length === 4 && /랜덤/.test(most.shown[3].title), '절반이 넘게 지금 사도 되면 그렇게 말하고, 무엇이 올지 모르는 것은 뒤에 둔다', [most.r.text, most.shown.map(x => x.title)]);
    const blank = await vga(it => once(it.lprice));
    check(/^\*\*그래픽카드는 지금이 살 때인지 아직 판단하기 어려워요\.\*\*$/.test(blank.first) && !/찾지 못했어요|없었어요/.test(blank.r.text), '지켜본 값이 없으면 «없다» 가 아니라 아직 모른다고 한다', blank.r.text);
    const lost = await vga(it => steady(it.lprice), { noplan: true });
    check(lost.searched[0] === '그래픽카드' && /지금 사도 괜찮은 그래픽카드가 많아요/.test(lost.first), '계획을 못 받아도 «호구임» 을 상품 이름으로 읽지 않는다', [lost.searched, lost.first]);
    for (const [name, josa] of [['그래픽카드', '는'], ['노트북', '은'], ['램', '은'], ['SSD', '는'], ['RAM', '은'], ['TV', '는']]) {
      const said = V.lead({ name: 'A', price: 1000, priceText: '1,000원', timing: { call: 'unknown', head: '아직 판단하기 어려워요', why: '아직 모은 가격이 없어요.' } }, { kind: { name, seen: 0, good: 0, wait: 0 }, none: true });
      check(said.startsWith(`**${name}${josa} 지금이 살 때인지`), `이름 뒤에 붙는 말 — «${name}${josa}»`, said.split('\n')[0]);
    }
    const PAGE = [item(2, 'MSI 지포스 RTX 3060 그래픽카드', 539000)], onPage = await ask('지금 그래픽카드 사도 돼?', VGA, { plan: NOPE, query: '', context: PAGE.map(x => ({ ...x, hist: steady(x.lprice) })), input: { contextProducts: PAGE.map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title })), view: { source: 'chat' } } });
    check(!onPage.searched.length && onPage.card && onPage.card.productId === '2', '보고 있는 그래픽카드가 있으면 그것을 두고 한 말이다', [onPage.searched, onPage.r.text]);
    const FRIDGE = CK.matcher('냉장고', ['[주니리빙] 회전 트레이 화장품 정리 양념통 냉장고 수납', '캐리어 클라윈드 슬림 168L 2도어 냉장고 방문설치'], {});
    check(FRIDGE.of('[주니리빙] 회전 트레이 화장품 정리 양념통 냉장고 수납').rank === 3 && FRIDGE.of('캐리어 클라윈드 슬림 168L 2도어 냉장고 방문설치').rank === 0, '냉장고에 넣는 수납함은 냉장고가 아니다');

    // ── 예산 안에 하나도 없으면 가까운 상품을 만든 회사의 것을 한 번 더 찾는다
    const HP = { base: [item(1, '소니 가벼운 노이즈 캔슬링 헤드폰 WH-CH730N', 148420), item(2, '보스 QC 울트라 노이즈캔슬링 헤드폰', 519000)], sony: [item(3, '소니 ULT WEAR 노이즈캔슬링 블루투스헤드폰', 209000)] };
    const near = await ask('노이즈캔슬링 헤드폰 20만원대로', null, { query: '노이즈캔슬링 헤드폰', plan: { minPrice: 200000, maxPrice: 299999 }, find: q => (/소니/.test(q) ? HP.sony : /보스/.test(q) ? [] : HP.base) });
    check(near.searched.includes('소니 노이즈캔슬링 헤드폰') && near.searched.length === 3 && near.card && near.card.productId === '3' && !/찾지 못했어요|없어요/.test(near.first), '예산 안에 없으면 가까운 회사 둘의 것을 더 찾는다', [near.searched, near.r.text]);
    const still = await ask('노이즈캔슬링 헤드폰 20만원대로', null, { query: '노이즈캔슬링 헤드폰', plan: { minPrice: 200000, maxPrice: 299999 }, find: q => (q === '노이즈캔슬링 헤드폰' ? HP.base : []) });
    check(/예산/.test(still.r.text) && /148,420원/.test(still.r.text) && !still.card, '그래도 없으면 예산 밖이라고 말한다', still.r.text);
    const exact = await ask('보스 QC 울트라 20만원대로', HP.base, { query: '보스 QC 울트라', plan: { minPrice: 200000, maxPrice: 299999 } });
    check(!exact.searched.some(q => /소니/.test(q)), '상품을 콕 집어 물었으면 다른 회사 것을 찾지 않는다', exact.searched);

    // ── 고를 것이 하나뿐이면 손님이 쓴 말로도 찾는다
    const VD = q => (q === '비타민d' ? [item(2, '닥터스베스트 비타민 D3 5000 IU 소프트젤', 12910)] : [item(1, '닥터브라이언 써니업 비타민 D 파인애플맛', 12250)]);
    const vd = await ask('비타민d 추천좀', null, { query: '비타민D 영양제', find: VD }), vd1 = await ask('비타민d 얼마야', null, { query: '비타민D 영양제', find: VD });
    check(vd.searched.length === 2 && vd.shown.length === 2 && vd1.searched.length === 1, '골라 달라는 말에 하나만 나오면 한 번 더 찾는다', [vd.searched, vd1.searched]);

    // ── 이름을 자를 때 무슨 물건인지 남긴다
    for (const [title, name] of [['블라우풍트 전문가용 6step 풍속조절 초고출력 헤어드라이기 2400W', '블라우풍트 전문가용 6step 풍속조절 초고출력 헤어드라이기'], ['신지모루 차량용 고속 무선충전 강력고정 오그랩엑스 핸드폰 거치대 15W 송풍구형', '신지모루 차량용 고속 무선충전 강력고정 오그랩엑스 핸드폰 거치대'],
      ['삼성전자 갤럭시 버즈3 프로', '삼성전자 갤럭시 버즈3 프로'], ['벨라 1 7리터 유리 전기 주전자, 물 7컵을 빠르게', '벨라 1.7리터 유리 전기 주전자']]) check(I.cutName(title) === name, `줄인 이름 — ${name}`, I.cutName(title));
    const LONG = '아주 긴 이름을 가진 상품이라서 물건 이름이 아주 뒤쪽 끄트머리에 가서야 겨우 적혀 있는 가습기';
    check(I.cutName(LONG).length <= 32, '물건 이름이 너무 뒤에 있으면 길게 부르지 않는다', I.cutName(LONG));

    // ── 묶음 개수를 모르는 것이 섞인 «제일 싼 거»
    const CAP = [item(1, '블루나 본 퓨어 저자극 물티슈 캡형', 7080), item(2, '깨끗한나라 물티슈 퓨어 캡형 100매 6팩', 9900), item(3, '시치미 쓱 데일리 물티슈 캡형 1+1 100매 10팩', 14900)];
    const cap = await ask('물티슈 제일 싼거 캡형으로', CAP, { query: '물티슈 캡형', say: s => ({ text: '', picks: [s[1].ref] }) });
    check((/^\*\*적힌 값은 「블루나[^」]*」 7,080원이 가장 낮아요\.\*\*$/.test(cap.first) && /개수가 저마다 달라서/.test(cap.r.text)) || /한 장 값으로 견주면/.test(cap.first) && /내는 돈이 가장 적은 건 「블루나[^」]*」 7,080원/.test(cap.r.text), '적힌 값이 가장 낮은 것을 말하고 한 개 값은 다를 수 있다고 밝힌다', cap.r.text);

    // ── 소수점이 빠진 용량 · 설명에 적힌 조명 · 옵션 자리의 부속
    for (const [t, out] of [['벨라 1 7리터 유리 전기 주전자', '벨라 1.7리터 유리 전기 주전자'], ['주전자 1 7L', '주전자 1.7L'], ['아이폰 17 2L', '아이폰 17 2L'], ['생수 2L 6개', '생수 2L 6개'], ['A 3 5리터들이', 'A 3 5리터들이']]) check(C2.mendDecimal(t) === out, `소수점 — ${t}`, C2.mendDecimal(t));
    const KETTLE = ['벨라 1 7리터 유리 전기 주전자, 물 7컵을 6 7분 만에 빠르게 끓이고, 끓이는 동안 부드러운 파란색 LED 조명, 무선 휴대용 온수기, 자동 차단, 검은색', '커피와 차를 위한 스피드 보일 전기 주전자 1 7리터 물 보일러 1500W 붕규산염 유리 자동 차단 LED 조명 360 회전',
      '그린라이프 1 7리터 유리 전기 주전자, 간편한 원터치 사용, 빠른 난방, 필터링된 주둥이, LED 베이스, 자동 차단, 핑크', '구르미아 전기 프로그래머블 유리 주전자 1 7L 온도 조절'], pot = CK.matcher('전기포트 1.7리터 유리로 된거', KETTLE, {});
    for (const t of KETTLE) check(pot.of(t).rank === 0, `유리 전기포트 1.7L — ${t.slice(0, 34)}`, pot.of(t).why);
    for (const [q, t, rank] of [['키보드', '앱코 K660 기계식 키보드 RGB 조명 갈축', 0], ['조명', 'LED 조명 거실등 50W', 0], ['갤럭시 버즈3 프로', '삼성 정품 디오핏 갤럭시 버즈3프로, 버즈4프로 이어팁, 다중플랜지, S, 화이트', 3], ['청소기', 'LG 코드제로 A9S, 배터리 단품', 3], ['청소기', '삼성 비스포크 제트 청소기, 먼지봉투 10매, 5개', 3], ['청소기', 'LG 코드제로 A9S 청소기, 배터리 2개', 0], ['전기포트', '전기포트 세척제 구연산 1kg', 3]]) {
      check(CK.matcher(q, [t], {}).of(t).rank === rank, `«${q}» ${rank ? '가 아니다' : '맞다'} — ${t.slice(0, 40)}`, CK.matcher(q, [t], {}).of(t).why);
    }
    const PERF = ['베르사체 에로스 맨 오 드 뚜왈렛 100ml', '샤넬 넘버5 오 드 퍼퓸 100ml', '디올 옴므 오 드 뚜왈렛 100ml'], men = CK.matcher('남자 향수', PERF, {});
    check(men.of(PERF[0]).rank === 0 && men.of(PERF[2]).rank === 0 && men.of(PERF[1]).rank === 1, '«맨» 이라고 적힌 향수는 남자 향수다', PERF.map(t => men.of(t).why));
  }

  section('35. 진짜 GPT 네 번째 시험 2026-12-29 — 처음 보는 질문 40개에서 찾은 것');
  {
    const C2 = require('../api/_ai-conditions'), I = Lite._internal, NOPE = { search: false, queries: [] };
    const run = days => { const o = []; for (let i = 59; i >= 0; i--) o.push({ date: day(i), price: days(i) }); return PS.statsFrom(o); };
    const was = p => run(i => (i >= 28 && i <= 32 ? Math.round(p * 0.85) : p)), just = p => run(i => (i >= 1 && i <= 3 ? Math.round(p * 0.85) : p)), once = p => PS.statsFrom([{ date: day(0), price: p }]);

    // ── 앞날의 값 — 모른다고 먼저 말하고, 지금이 어떤지는 기록으로 답한다
    for (const [q, when, kind] of [['노트북 다음주에 더 싸질까', '다음 주', '노트북'], ['다음주에 노트북 더 싸질까?', '다음 주', '노트북'], ['아이폰 17 다음달에 더 싸질까?', '다음 달', ''], ['에어컨 내일 더 싸지나', '내일', '에어컨'], ['그래픽카드 오를까', '', '그래픽카드'], ['램값 더 오르려나', '', '램'], ['노트북 설날에 싸질까', '설날', '노트북'],
      ['이거 블프때 더 싸질까?', '블랙프라이데이', ''], ['티비 블프까지 기다릴까?', '블랙프라이데이', '티비'], ['건조기 다음 달에 사는게 나을까', '다음 달', '건조기'], ['이거 다음주에 사도 돼?', '다음 주', ''], ['내일 사도 돼?', '내일', ''], ['무선청소기 며칠 뒤에 더 떨어질까', '며칠 뒤', '무선청소기'], ['3일 후에 더 떨어질까?', '3일 뒤', ''], ['신형 나오면 더 싸질까?', '새 모델이 나온 뒤', ''], ['제습기 세일할때 살까', '세일 때', '제습기'], ['에어팟 프로3 곧 싸질까', '', '']]) {
      check(C2.asksLater(q) === when && C2.asksKindLater(q) === kind, `앞날의 값을 묻는 말 — «${q}»`, [C2.asksLater(q), C2.asksKindLater(q)]);
    }
    for (const q of ['다음 주에 여행 가는데 캐리어 살까?', '설날 선물 살까?', '주말에 살 만한 거 추천해줘', '크리스마스에 살 선물 추천', '에어컨 여름에 사야 해?', '노트북 언제 사는 게 좋아?', '싸지면 알려줘', '설거지 세제 사도 돼?', '노트북 배터리 성능 떨어질까?', '작년 블프때 얼마였어?', '다음 주에 캠핑 가는데 텐트 추천', '내일까지 배송돼?', '이거 내일 와?', '지금 그래픽카드 사도 돼?', '에어컨 몇 월에 제일 싸져?', '보통 언제 싸질까?', '이번 주말에 이사하는데 세탁기 살까']) {
      check(!C2.asksLater(q) && !C2.asksKindLater(q), `앞날의 값을 묻는 말이 아니다 — «${q}»`, [C2.asksLater(q), C2.asksKindLater(q)]);
    }
    for (const [q, out] of [['아이폰 17 다음달에 더 싸질까?', '아이폰 17'], ['맥북 에어 M4 추석때 할인할까', '맥북 에어 M4'], ['비스포크 냉장고 지금 사는 게 나아 설날에 사는 게 나아?', '비스포크 냉장고'], ['노트북 추천해줘', '노트북']]) check(C2.coreQuery(C2.withoutLater(q)) === out, `때를 뺀 상품 이름 — «${q}»`, C2.coreQuery(C2.withoutLater(q)));
    const LAP = [item(1, 'LG 그램 16 노트북', 1500000), item(2, '삼성 갤럭시북5 노트북', 1200000), item(3, '레노버 아이디어패드 노트북', 700000)];
    const week = await ask('노트북 다음주에 더 싸질까', LAP, { plan: NOPE, query: '', hist: it => was(it.lprice), say: s => ({ text: '문서 작업에 무난해요.', picks: [s[0].ref] }) });
    check(week.searched[0] === '노트북' && /^\*\*다음 주 값은 알 수 없지만, .+\*\*$/.test(week.first) && /값을 지켜본 노트북 3개/.test(week.r.text) && week.card, '종류의 앞날을 물으면 모른다고 하고 지금을 기록으로 답한다', week.r.text);
    const rise = await ask('노트북 가격 오를까', LAP, { plan: NOPE, query: '', hist: it => steady(it.lprice), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(/^\*\*앞으로의 값은 알 수 없지만, 지금 사도 괜찮은 노트북이 많아요\.\*\*$/.test(rise.first), '때를 말하지 않고 앞날을 물어도 그렇게 답한다', rise.first);
    const dark = await ask('노트북 다음주에 더 싸질까', LAP, { plan: NOPE, query: '', hist: it => once(it.lprice), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(dark.first === '**다음 주 값은 알 수 없어요.**' && !/값은 알 수 없지만/.test(dark.r.text), '지켜본 값도 없으면 모른다고만 한다', dark.r.text);
    const G = [{ ...item(1, 'LG 그램 16 노트북', 1500000), hist: was(1500000) }], tomorrow = await ask('내일 사도 돼?', G, { context: G, input: { contextProducts: G.map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title })), view: { source: 'modal' } } });
    check(/^\*\*내일 값은 알 수 없지만, .+\*\*$/.test(tomorrow.first) && !tomorrow.calls && !tomorrow.searched.length, '보고 있는 상품이면 기록으로 바로 답한다', [tomorrow.r.text, tomorrow.calls]);
    const now1 = await ask('이거 지금 사도 돼?', G, { context: G, input: { contextProducts: G.map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title })), view: { source: 'modal' } } });
    check(!/알 수 없/.test(now1.first), '지금을 물은 답은 그대로다', now1.first);

    // ── 한쪽만 파는 이어폰
    const EAR = ['에어팟 프로 3세대 단품 한쪽 왼쪽 오른쪽 본체충전기', '애플 (새제품) 에어팟 프로 3세대 왼쪽 오른쪽 본체 충전케이스 한쪽 유닛 단품 프로3 +철가루 스티커 포함', 'Apple 에어팟 프로 3 블루투스 이어폰', '에어팟 프로 2세대 한쪽 왼쪽 오른쪽 유닛', '갤럭시 버즈3 프로 왼쪽 유닛 단품', '에어팟 프로3 케이스 투명', '에어팟 프로 3세대 오른쪽 단품 유닛'];
    for (const [q, ranks] of [['에어팟 프로3 한쪽만 살수있어?', [0, 0, 2, 3, 3, 3, 0]], ['에어팟 프로3 왼쪽 유닛', [0, 0, 2, 3, 3, 3, 2]], ['에어팟 프로3', [2, 2, 0, 3, 3, 3, 2]]]) {
      const M = CK.matcher(q, EAR, {}), got = EAR.map(t => M.of(t).rank);
      check(got.every((r, i) => (ranks[i] === 3 ? r >= 2 : ranks[i] === 2 ? r >= 2 : r === 0)), `한쪽만 파는 글 — «${q}»`, got);
    }
    check(CK.differs(CK.matcher('에어팟 프로3 한쪽만 살수있어?', EAR, {}), EAR[2]) === '양쪽이 함께 든 상품이에요', '양쪽이 든 상품이면 그렇다고 밝힌다');
    check(I.mainOnly('에어팟 프로3 한쪽', EAR.map((t, i) => item(i + 1, t, 100000))).length === EAR.length && I.mainOnly('에어팟 프로3', EAR.map((t, i) => item(i + 1, t, 100000))).length < EAR.length, '한쪽을 찾는 말이면 한쪽만 파는 글을 부속으로 보고 빼지 않는다');
    const oneEar = await ask('에어팟 프로3 한쪽만 살수있어?', EAR.map((t, i) => item(i + 1, t, 110000 + i * 1000)), { query: '에어팟 프로3 한쪽', say: s => ({ text: '한쪽만 파는 상품이에요.', picks: [s[0].ref] }) });
    check(oneEar.card && /^[127]$/.test(oneEar.card.productId) && !/찾지 못했/.test(oneEar.r.text), '한쪽만 파는 것이 있으면 그것을 보여 준다', oneEar.r.text);
    const none1 = await ask('에어팟 프로3 한쪽만 살수있어?', [item(3, EAR[2], 304000)], { query: '에어팟 프로3 한쪽' });
    check(/한쪽.*찾지 못했어요/.test(none1.first) && /양쪽이 함께 든 상품/.test(none1.r.text), '한쪽만 파는 것이 없으면 없다고 말한다', none1.r.text);

    // ── 다른 회사의 같은 등급 · 번호
    const POD = ['Apple 에어팟 프로 3', '삼성전자 갤럭시 버즈3 프로 SM-R630', '삼성 갤럭시 버즈 3 프로 블루투스 이어폰'];
    for (const L of [POD, POD.slice(1)]) { const M = CK.matcher('에어팟 프로3', L, {}); check(L.every(t => (/에어팟/.test(t) ? M.of(t).rank === 0 : M.of(t).rank > 2)), '«에어팟 프로 3» 은 «버즈3 프로» 가 아니다', L.map(t => M.of(t).rank)); }
    check(CK.matcher('갤럭시 버즈3 프로', POD, {}).of(POD[1]).rank === 0 && CK.matcher('버즈3 프로', POD, {}).of(POD[2]).rank === 0, '버즈를 찾는 말은 그대로 맞는다');

    // ── 흔한 낱말은 회사 이름이 아니다
    for (const [q, titles, by] of [['고양이 두부모래', ['고양이 두부모래 7L 4개', '펫모어 두부모래 고양이 화장실', '캣츠랑 두부모래'], ''], ['저소음 키보드', ['저소음 적축 키보드', '로지텍 K380 무선 키보드', '앱코 기계식 키보드'], ''], ['요가 매트', ['요가 매트 10mm', '나이키 매트', 'TPE 매트 요가 필라테스'], ''],
      ['유리아쥬 립밤', ['유리아쥬 스틱 레브르 립밤', '니베아 립밤'], '유리아쥬'], ['필립스 전기면도기', ['필립스 전기면도기 5000', '브라운 전기면도기'], '필립스'], ['요가 노트북', ['레노버 요가 슬림 7 노트북', 'LG 그램 노트북 16', '레노버 요가 프로 7i 노트북 14인치', '삼성 갤럭시북5 노트북'], '요가']]) {
      const w = C2.wanted(q, titles), is = !!(w && (w.by || w.label));
      const M = CK.matcher(q, titles, {});
      check(by ? is && M.named : !M.named, `${by ? '회사 이름이다' : '회사 이름이 아니다'} — «${q}»`, [w && w.label, M.named]);
    }

    // ── 노트북을 찾을 때만 제품 이름인 말
    const LAPS = ['레노버 요가 슬림 7 노트북', 'LG 그램 노트북 16', '레노버 Legion 5 노트북', 'ASUS ROG 스트릭스 G16 게이밍 노트북', 'ASUS TUF 게이밍 A15 노트북', '에이서 니트로 V15 게이밍 노트북'];
    for (const [q, n] of [['요가 노트북', 0], ['리전 노트북', 2], ['ROG 노트북 추천', 3], ['로그 노트북', 3], ['TUF 노트북', 4], ['니트로 노트북', 5]]) { const M = CK.matcher(q, LAPS, {}), got = LAPS.map((t, i) => (M.of(t).rank < 2 ? i : -1)).filter(i => i >= 0); check(got.length === 1 && got[0] === n, `노트북 이름 — «${q}»`, got); }
    check(!CK.matcher('게이밍 노트북', LAPS, {}).named && !CK.matcher('요가 매트', ['요가 매트 10mm', '나이키 매트', 'TPE 매트'], {}).named, '«게이밍 노트북» · «요가 매트» 는 이름이 아니다');

    // ── «전자파 없는» 은 없는 기능이 아니다
    const EMF = ['한일의료기 EMF 전자파 안심 전기장판 1인용', '보이로 전기요 1인용'], emf = CK.matcher('전자파 없는 전기장판', EMF, {});
    check(emf.of(EMF[0]).rank < 2, '«전자파 안심» 은 «전자파 없는» 에 맞는다', emf.of(EMF[0]).why);

    // ── 돈을 어떻게 버는지 · 무료인지 · 서사가 팔지 않는 것
    for (const q of ['너네는 뭐로 돈벌어?', '수수료 받아?', '이거 광고야?', '쿠팡한테 돈 받아?', '돈받고 추천해주는거아니야?', '제휴 링크야?']) check((ABOUT.asked(q, true) || {}).kind === 'money', `돈을 어떻게 버는지 — «${q}»`, ABOUT.asked(q, true));
    for (const q of ['무료야?', '돈 내야 돼?', '이 사이트 무료예요?']) check((ABOUT.asked(q, true) || {}).kind === 'free' && (/사이트/.test(q) || !(ABOUT.asked(q, false) || {}).kind), `무료인지 — «${q}»`, [ABOUT.asked(q, true), ABOUT.asked(q, false)]);
    for (const q of ['돈 버는 책 추천해줘', '광고 없는 티비 추천', '배송비 무료야?', '돈값 해?', '유료 게임 추천', '돈까스 추천해줘', '챗지피티 무료야?', '이거 사면 돼?']) check(!/money|free/.test((ABOUT.asked(q, true) || {}).kind || '') && !/money|free/.test((ABOUT.asked(q, false) || {}).kind || ''), `돈을 버는지 묻는 말이 아니다 — «${q}»`, ABOUT.asked(q, true));
    const pay = await ask('너네는 뭐로 돈벌어?', [], { plan: NOPE, query: '' });
    check(/수수료를 받아요/.test(pay.first) && /값은 그대로예요/.test(pay.first) && !pay.calls, '수수료를 받는다고 숨기지 않고 바로 말한다', pay.r.text);
    for (const [q, name] of [['알뜰폰 요금제 추천', '요금제'], ['자동차 보험 어디가 싸?', '보험'], ['신용카드 추천해줘', '신용카드'], ['인터넷 가입 어디가 싸?', '인터넷 가입']]) {
      const got = await ask(q, [item(1, '알뜰폰 유심칩', 5000)], { query: q });
      check(new RegExp(`${name}.*서사가 견줘 드리지 못해요`).test(got.first) && !got.searched.length && !got.card, `쇼핑몰에서 팔지 않는 것 — «${q}»`, got.r.text);
    }
    for (const q of ['신용카드 지갑 추천', '자동차 방향제 추천', '보험 서류 파일', '인터넷 공유기 추천']) { const got = await ask(q, [item(1, `${q.replace(/ 추천/, '')} 상품`, 15000)], { query: q.replace(/ 추천/, '') }); check(got.searched.length > 0 && !/견줘 드리지 못해요/.test(got.r.text), `상품을 찾는 말이다 — «${q}»`, got.r.text); }

    // ── 그 회사 것이 하나도 안 나오면 회사와 물건 이름만으로 다시 찾고, 없는 기능은 안 적혀 있다고 말한다
    const ROBOT = q => (q === '샤오미 로봇청소기' ? [item(1, '샤오미 H50 로봇청소기', 398800), item(2, '샤오미 로봇청소기 S20', 219000)] : [item(3, 'JONR 로봇청소기 T5 PRO GEN 2 자동먼지비움', 449000)]);
    const xi = await ask('샤오미 로봇청소기 먼지비움 되는거 40만원대', null, { query: '샤오미 로봇청소기 자동먼지비움', plan: { minPrice: 400000, maxPrice: 499999 }, find: ROBOT });
    check(xi.searched.includes('샤오미 로봇청소기') && /샤오미 H50 로봇청소기」 398,800원이에요\. 다만 「먼지비움」이 적혀 있지 않아요\./.test(xi.r.text), '샤오미 것이 있다고 말하고, 먼지비움은 안 적혀 있다고 말한다', [xi.searched, xi.r.text]);
    check(CK.silent('샤오미 로봇청소기 먼지비움', '샤오미 H50 로봇청소기') === '「먼지비움」이 적혀 있지 않아요' && CK.silent('샤오미 로봇청소기', '샤오미 H50 로봇청소기') === '', '이름에 없는 말만 짚는다', CK.silent('샤오미 로봇청소기 먼지비움', '샤오미 H50 로봇청소기'));

    // ── «더 싼거» 인데 지금 보는 것이 가장 싸면 그것이라고 말한다
    const MAT = [item(1, '한일의료기 EMF 전자파 안심 전기장판 1인용', 35900), item(2, '보국 전기장판 1인용', 39900), item(3, '일월 전기장판 1인용', 45900)];
    const less = await ask('더 싼거', MAT.slice(1), { query: '1인용 전기장판', context: MAT.slice(0, 1).map(x => ({ ...x, hist: steady(x.lprice) })), input: { contextProducts: MAT.slice(0, 1).map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title })), view: { source: 'chat' }, lastProduct: '전기장판 1인용' } });
    check(/더 싼/.test(less.first) && /찾지 못했어요/.test(less.first) && /지금 보신 「한일의료기[^」]*」 35,900원이 가장 싸요/.test(less.r.text), '보고 있는 것이 가장 싸면 그것이라고 말한다', less.r.text);
    // ── 침구의 크기 — 싱글은 1인용이고, 싱글과 퀸은 함께일 수 없다
    for (const [q, rows] of [['전기장판 1인용', [['보이로 전기요 1인용', 0], ['일월 전기매트 싱글', 0], ['카본매트 미니싱글(68 x 180 cm)', 0], ['한일 전기요 더블', 2], ['온수매트 퀸', 3]]], ['전기장판 2인용', [['일월 전기매트 퀸 150x200', 0], ['한일 전기요 싱글', 2]]], ['싱글 매트리스', [['에이스 매트리스 싱글 SS', 0], ['시몬스 매트리스 퀸', 2], ['템퍼 매트리스 더블', 2]]],
      ['퀸 이불', [['겨울 이불 퀸 200x230', 0], ['구스 이불 Q', 0], ['극세사 이불 싱글', 2]]], ['싱글 모니터암', [['카멜 모니터암 싱글 CA2', 0], ['카멜 모니터암 듀얼 CA2D', 2], ['루나랩 모니터암', 1]]], ['1인용 소파', [['리클라이너 1인용 소파', 0], ['2인용 소파', 2]]]]) {
      const M = CK.matcher(q, rows.map(r => r[0]), {}); check(rows.every(([t, n]) => M.of(t).rank === n), `침구의 크기 — «${q}»`, rows.map(([t]) => `${M.of(t).rank} ${t}`));
    }
    check(C2.sizeText('한일 전기요 더블', '인용') === '더블', '«2인용» 이라고 적지 않은 것은 적힌 대로 부른다', C2.sizeText('한일 전기요 더블', '인용'));
    const EMF9 = ['[ 2026년 국내생산 ] 한일의료기 원적외선 프리미엄 탄소열선 전기요,그레이트리, (소형 ,1인용 , 67.5*180 CM)', 'HanilMedical 카본 탄소 전기요 HL-203S, 단일색상, 싱글(중) (100 x 180 cm)', '(탄소열선) 한일의료기 병원침대 미니싱글침대 원룸 고시원 전자파없는 전기매트 전기장판, 80x180cm(+5)', '한일의료기 wifi 탄소매트 전자파없는 전기매트 iot 워셔블 전기요, 싱글(110x195cm), 그레이', '27년형 온가족 카본 탄소매트 전기요, 온열 미니싱글(700*1800), 그레이', '[27년형 신상품] 한일의료기 탄소열선 프리미엄 전기요 그레이 민들레 더블 2인용,싱글 1인용, 싱글 1인용(100 x 180cm), 그레이'], e9 = CK.matcher('전기장판 1인용 전자파 적은거', EMF9, { searched: '1인용 저전자파 전기장판' });
    check(EMF9.map(t => e9.of(t).rank).join('') === '110011', '전자파 없는 싱글 전기매트가 물어본 것이다', EMF9.map(t => e9.of(t).rank));

    // ── 성질을 모른다는 솔직한 말은 «상품이 없다» 는 말이 아니다
    const sayOf = (text, t) => CK.denied(text, { M: CK.matcher('전기장판 1인용 전자파 적은거', [t], {}), title: t, name: '한일의료기 전기요', question: '전기장판 1인용 전자파 적은거', price: 37900, recorded: false, fits: true, compared: false });
    for (const s of ['다만 폭이 67.5cm로 좁고, 전자파가 적은지는 확인된 정보가 없어요.', '세탁이 되는지는 상품 이름에 표기가 없어요.', '소음이 작은지에 대한 정보는 없어요.']) check(!sayOf(s, EMF9[0]), `모른다는 말 — «${s}»`, sayOf(s, EMF9[0]));
    for (const s of ['한일의료기 전기요 상품은 없어요.', '한일의료기 전기요는 찾지 못했어요.']) check(!!sayOf(s, EMF9[0]), `없다는 말 — «${s}»`, sayOf(s, EMF9[0]));

    // ── 나온 지 오래된 컴퓨터
    for (const [t, year] of [['삼성 노트북/NT200B5C /I5 3320M 4G SSD128G', 2012], ['삼성전자 노트북 9 metal NT901X5L i5-6200U', 2015], ['인텔 4세대 미니PC', 2013], ['HP 노트북 i5-1135G7', 0], ['LG 그램 i7-1360P', 0], ['레노버 i5-8250U', 0], ['i7-10750H 게이밍 노트북', 0], ['에이서 i5 11세대 노트북', 0], ['맥북 에어 M2', 0], ['갤럭시 S24 256GB', 0], ['라이젠5 3500U 노트북', 0]]) check(((C2.oldPc(t) || {}).year || 0) === year, `나온 해 — ${t}`, C2.oldPc(t));
    const PCS = [item(1, '삼성 노트북/NT200B5C /I5 3320M 4G SSD128G', 180000), item(2, 'LG 그램 16 노트북 i5-1340P', 1500000), item(3, '삼성 갤럭시북5 노트북 울트라5', 1200000), item(4, '레노버 아이디어패드 노트북 라이젠5', 700000)];
    const aged = await ask('노트북 추천해줘', PCS, { query: '노트북', say: s => ({ text: '', picks: [s[0].ref] }) });
    check(!aged.shown.some(o => /3320M/.test(o.title)), '골라 달라는 말에는 십 년 넘은 노트북을 넣지 않는다', aged.shown.map(o => o.title));
    const old1 = await ask('노트북 추천해줘', PCS.slice(0, 2), { query: '노트북', say: s => ({ text: '문서 작업에 무난해요.', picks: [s.find(o => /3320M/.test(o.title)).ref] }) });
    check(/인텔 3세대라 2012년쯤 나온 컴퓨터예요\. 윈도우 11은 정식으로 지원되지 않아요\./.test(old1.r.text), '그래도 권하게 되면 오래된 것이라고 밝힌다', old1.r.text);
  }

  section('36. 진짜 GPT 다섯 번째 시험 2026-12-29 — 처음 보는 질문 40개에서 찾은 것');
  {
    const C2 = require('../api/_ai-conditions'), I = Lite._internal, NOPE = { search: false, queries: [] }, T = require('../api/_ai-traits');
    const run = days => { const o = []; for (let i = 59; i >= 0; i--) o.push({ date: day(i), price: days(i) }); return PS.statsFrom(o); };
    const once = p => PS.statsFrom([{ date: day(0), price: p }]), dear = p => run(i => (i >= 1 && i <= 3 ? Math.round(p * 0.85) : p)), fell = (p, pct) => run(i => (i ? Math.round(p / (1 - pct / 100)) : p));
    const seen = (rows, last, extra) => ({ context: rows, input: { contextProducts: rows.map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title })), view: { source: 'chat' }, lastProduct: last || '', history: [{ role: 'user', content: `${last} 추천해줘` }, { role: 'assistant', content: '추천해요.' }], ...extra } });

    // ── 사전에 없는 물건도 지금 사도 되는지 묻는 말로 알아듣는다
    for (const q of ['젖병소독기 지금 사도 돼?', '고데기 지금 사도 될까요', '식탁 지금 사도 괜찮아?', '겨울 이불 지금 사면 싸?', '크리스마스 트리 지금 사면 싸?', '쌀 지금 사도 돼?', '요즘 김치 사도 돼?', '전기방석 지금 살까?', '등산화 지금 사는게 나아?', '학생 책가방 지금 사면 이득이야?', '제빙기 지금 살까 말까']) {
      for (const talking of [false, true]) check(!!C2.asksKindNow(q, talking), `종류를 두고 지금 사도 되는지 — «${q}»${talking ? ' (이야기하던 중)' : ''}`);
    }
    for (const q of ['그냥 지금 사도 돼?', '화이트 지금 사도 돼?', '두 번째 거 지금 사도 돼?', '새거 지금 사도 돼?', '급한데 지금 사도 돼?', '월급 들어왔는데 지금 사도 돼?', '선물로 지금 사도 돼?', '소니 지금 사도 돼?', '아니면 지금 사도 돼?', '배송 빠르면 지금 사도 돼?', '할인 안 해도 지금 사도 돼?', '이 가격이면 지금 사도 돼?', '정품이면 지금 사도 돼?', '256기가 지금 사도 돼?',
      '어제 봤던 거 지금 사도 돼?', '에어랩 지금 사도 돼?', '비트코인 지금 사도 돼?', '삼성전자 주식 지금 사도 돼?', '아파트 지금 사도 돼?', '항공권 지금 사도 돼?', '집 지금 사도 돼?', '금 지금 사도 돼?', '버즈랑 에어팟 중에 지금 뭐 살까?']) {
      for (const talking of [false, true]) check(!C2.asksKindNow(q, talking), `종류를 말한 것이 아니다 — «${q}»${talking ? ' (이야기하던 중)' : ''}`, C2.asksKindNow(q, talking));
    }
    check(!C2.asksKindNow('뽀로로 지금 사도 돼?', true) && C2.asksKindNow('운동화 지금 사기 좋은 때야?', false) === '운동화', '이야기하던 중에는 물건 이름처럼 생긴 말만 읽고, «때야» 는 이름에 넣지 않는다', C2.asksKindNow('운동화 지금 사기 좋은 때야?', false));
    const TREE = [item(1, '크리스마스 트리 풀세트 150cm', 39900), item(2, '크리스마스 미니 트리 탁상용', 15200), item(3, '크리스마스 트리 전구 포함 120cm', 24900)];
    const tree = await ask('크리스마스 트리 지금 사면 싸?', TREE, { plan: NOPE, query: '', hist: it => once(it.lprice), say: () => ({ text: '크리스마스가 지나면 할인하는 곳이 많아요.', picks: [] }) });
    check(tree.searched[0] === '크리스마스 트리' && tree.first === '**크리스마스 트리는 지금이 살 때인지 아직 판단하기 어려워요.**' && !!tree.card, '모은 가격이 없으면 그렇다고 말하고 지금 파는 것을 보여 준다', [tree.searched, tree.r.text]);
    const bottle = await ask('젖병소독기 지금 사도 돼?', [item(1, '유팡 젖병소독기 UP801', 230000), item(2, '스펙트라 젖병소독기', 180000), item(3, '레이퀸 젖병소독기', 150000)], { plan: NOPE, query: '', hist: it => steady(it.lprice), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(bottle.searched[0] === '젖병소독기' && bottle.first === '**지금 사도 괜찮은 젖병소독기가 많아요.**', '모은 가격이 있으면 기록으로 답한다', bottle.r.text);

    // ── «제일 많이 떨어진 거» 는 내린 폭으로 고른다
    for (const q of ['요즘 제일 많이 떨어진 거 뭐야', '오늘 제일 많이 내린 상품 뭐야?', '가장 크게 할인하는 거 보여줘', '제일 많이 할인하는 거 뭐야']) check(C2.asksMostDown(q) && C2.wantsBuyable(q) && !C2.buyNoun(q), `내린 폭이 가장 큰 것 — «${q}»`, C2.buyNoun(q));
    for (const q of ['가격 많이 떨어진 거 보여줘', '요즘 가격 떨어진 노트북 있어?', '제일 많이 팔린 거 뭐야', '제일 싼 거 뭐야']) check(!C2.asksMostDown(q), `가장 많이 내린 것을 묻는 말이 아니다 — «${q}»`);
    check(C2.buyNoun('요즘 제일 많이 떨어진 노트북 뭐야') === '노트북', '종류를 말했으면 그 종류에서 고른다', C2.buyNoun('요즘 제일 많이 떨어진 노트북 뭐야'));
    const DOWN = [item(1, '삼성전자 25W 충전기', 14590), item(2, 'FURYCUBE G3 무선 마우스', 26900), item(3, '리치매직 제습기 1.6L', 49800)], cut = { 1: 20, 2: 43, 3: 30 };
    const most = await ask('요즘 제일 많이 떨어진 거 뭐야', [], { query: '', drops: DOWN, hist: it => fell(it.lprice, cut[it.productId]), say: s => ({ text: '', picks: [s[s.length - 1].ref] }) });
    check(most.first === '**오늘 가장 많이 내린 상품은 「FURYCUBE G3 무선 마우스」 26,900원이에요.**' && /43% 내렸어요/.test(most.r.text) && most.card.productId === '2' && !most.searched.length, '가장 많이 내린 것을 먼저 말하고 얼마나 내렸는지 밝힌다', most.r.text);
    const plain = await ask('오늘 값 내린 거 보여줘', [], { query: '', drops: DOWN, hist: it => fell(it.lprice, cut[it.productId]), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(!/가장 많이 내린/.test(plain.r.text), '그냥 내린 것을 물으면 «가장 많이» 라고 하지 않는다', plain.first);

    // ── 둘을 적고 고르는 말은 하나씩 찾는다
    for (const [q, two] of [['갤럭시 버즈3 프로랑 에어팟 프로3 중에 지금 뭐가 이득이야', ['갤럭시 버즈3 프로', '에어팟 프로3']], ['아이폰 16이랑 17 중에 뭐가 나아?', ['아이폰 16', '아이폰 17']], ['에어프라이어랑 전자레인지 중에 뭐가 나아', ['에어프라이어', '전자레인지']], ['닌텐도 스위치2랑 플스5 중에 뭐가 이득', ['닌텐도 스위치2', '플스5']]]) {
      check(I.twoNames(q).join() === two.join(), `둘로 나눠 찾는다 — «${q}»`, I.twoNames(q));
    }
    for (const q of ['쿠팡이랑 네이버 중에 뭐가 싸', '빨간색이랑 파란색 중에 뭐가 나아', '이거랑 저거 중에 뭐가 나아', '엄마랑 아빠 선물 중에 뭐가 나아', '아이폰이랑 호환되는 이어폰 중에 뭐가 나아', '에어팟 프로3 지금 사도 돼?']) check(!I.twoNames(q).length, `나눌 것이 없다 — «${q}»`, I.twoNames(q));
    const BUDS = q => (/버즈/.test(q) && !/에어팟/.test(q) ? [item(1, '삼성전자 갤럭시 버즈3 프로 SM-R630', 183950)] : /에어팟/.test(q) && !/버즈/.test(q) ? [item(2, 'Apple 에어팟 프로 3 USB-C', 304000)] : [item(3, '버즈3 프로 에어팟 프로3 겸용 실리콘 케이스', 9900)]);
    const deal = await ask('갤럭시 버즈3 프로랑 에어팟 프로3 중에 지금 뭐가 이득이야', null, { noplan: true, query: '', find: BUDS, hist: it => (it.productId === '1' ? dear(it.lprice) : steady(it.lprice)), say: s => ({ text: '버즈가 더 나아요.', picks: [s.find(o => /버즈/.test(o.title)).ref] }) });
    check(deal.searched.join() === '갤럭시 버즈3 프로,에어팟 프로3' && /에어팟 프로 3/.test(deal.first) && deal.r.items.length === 2 && !/버즈가 더 나아요/.test(deal.r.text) && !/찾지 못했/.test(deal.r.text), '검색 계획이 늦어도 하나씩 찾아, 지금 살 때인 쪽을 앞에 둔다', [deal.searched, deal.r.text]);
    const both = [{ ...item(1, '삼성전자 갤럭시 버즈3 프로 SM-R630', 183950), hist: steady(183950) }, { ...item(2, 'Apple 에어팟 프로 3 USB-C', 304000), hist: steady(304000) }];
    const near = await ask('버즈3 프로랑 에어팟 프로3 중에 뭐가 나아?', [], { plan: NOPE, query: '', ...seen(both, '에어팟 프로3'), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(!near.searched.length && near.r.items.length > 0, '둘 다 화면에 있으면 다시 찾지 않는다', near.searched);

    // ── 여러 가지를 함께 사려는 말에는 더한 값을 말한다
    const KIT = q => (/포트/.test(q) ? [item(1, '더블레이어 전기포트 1.7L', 46900), item(2, '보온 전기포트 1L', 29900)] : [item(3, '필립스 토스터기 블랙', 27100), item(4, '2구 토스터기 화이트', 19900)]);
    const pick2 = s => ({ text: '둘 다 무난해요.', picks: [s.find(o => /더블/.test(o.title)).ref, s.find(o => /필립스/.test(o.title)).ref] });
    const kit = await ask('전기포트랑 토스터기 같이 사려는데 합쳐서 10만원', null, { plan: { queries: ['전기포트', '토스터기'], maxPrice: 100000 }, query: '전기포트', find: KIT, say: pick2 });
    check(/둘을 합치면 74,000원이에요\./.test(kit.r.text) && !/많아요/.test(kit.r.text), '더한 값을 말한다', kit.r.text);
    const tight = await ask('전기포트랑 토스터기 합쳐서 6만원', null, { plan: { queries: ['전기포트', '토스터기'], maxPrice: 60000 }, query: '전기포트', find: KIT, say: pick2 }), sum = tight.r.items.slice(0, 2).reduce((n, x) => n + x.lprice, 0);
    check(sum <= 60000 && new RegExp(`둘을 합치면 ${sum.toLocaleString('en-US')}원이에요`).test(tight.r.text), '더한 값이 예산을 넘으면 예산에 드는 짝으로 바꾼다', tight.r.text);
    const over = await ask('전기포트랑 토스터기 합쳐서 4만원', null, { plan: { queries: ['전기포트', '토스터기'], maxPrice: 40000 }, query: '전기포트', find: KIT, say: s => ({ text: '', picks: [s[0].ref] }) });
    check(!/둘을 합치면/.test(over.r.text) || /예산보다 [\d,]+원 많아요/.test(over.r.text), '예산에 드는 짝이 없으면 넘는다고 밝힌다', over.r.text);
    const versus = await ask('전기포트랑 토스터기 비교해줘', null, { plan: { queries: ['전기포트', '토스터기'] }, query: '전기포트', find: KIT, say: pick2 });
    check(!/합치면/.test(versus.r.text), '견줘 달라는 말에는 더하지 않는다', versus.r.text);

    // ── 갈아 끼우는 것의 값은 그것의 값으로 답한다
    for (const [q, part] of [['필터값 얼마나 들어?', '필터'], ['필터 가격 얼마야?', '필터'], ['잉크 얼마야?', '잉크'], ['필터 교체 비용 얼마?', '필터'], ['배터리 얼마나 가?', ''], ['배터리 얼마나 오래가?', ''], ['필터 얼마나 자주 갈아?', ''], ['다이슨 필터 얼마야?', ''], ['이거 얼마야?', ''], ['필터도 파는 거야?', '필터'], ['케이스도 팔아?', '케이스'], ['잉크는 어디서 사?', '잉크'], ['필터 포함이야?', ''], ['칫솔모도 같이 사야돼?', ''], ['배터리 교체 돼?', ''], ['필터 청소 어떻게 해?', ''], ['다이슨 필터도 팔아?', '']]) check(C2.partCost(q) === part, `갈아 끼우는 것의 값 — «${q}»`, C2.partCost(q));
    const AIR = [{ ...item(1, '쿠쿠 공기청정기 울트라12000 30평형, AC-UC100', 194500), hist: steady(194500) }];
    const filter = await ask('필터값 얼마나 들어?', [item(5, '쿠쿠 공기청정기 필터 AC-25W20FHI', 26770), item(6, '쿠쿠 공기청정기 필터 정품', 31000)], { plan: NOPE, query: '', ...seen(AIR, '공기청정기'), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(filter.searched[0] === '쿠쿠 공기청정기 필터' && /필터[^」]*」 지금 (?:26,770|31,000)원/.test(filter.first) && /보시던 「쿠쿠 공기청정기[^」]*」에 맞는 필터인지 확인하고 사세요/.test(filter.r.text) && !/194,500원/.test(filter.first), '공기청정기 값이 아니라 필터 값을 말하고, 맞는지 확인하라고 한다', [filter.searched, filter.r.text]);
    for (const [title, name] of [['쿠쿠 공기청정기 울트라12000 30평형, AC-UC100', '쿠쿠 공기청정기'], ['Apple 아이폰 17 자급제 256GB 블랙', 'Apple 아이폰 17'], ['다이슨 V15 디텍트 무선청소기', '다이슨 V15'], ['캐논 G3910 무한잉크 프린터', '캐논 G3910'], ['차이슨 AI 타워 무선 청소기', '차이슨 무선 청소기'], ['애플워치 SE 3세대 44mm', '애플워치'], ['무선 청소기 가정용 초강력', '무선 청소기']]) check(I.hostName(title) === name, `부속을 찾을 때 부르는 이름 — «${title}»`, I.hostName(title));
    const VAC = [{ ...item(1, '신일 무선 청소기 500W BLDC 모터', 174240), hist: steady(174240) }], other = [item(7, '핸디형 무선청소기 MV-W100 전용 헤파필터', 9900), item(8, '차이슨 무선청소기 필터', 8900)];
    const sells = await ask('필터도 파는 거야?', [item(6, '신일 무선 청소기 헤파필터 2개', 12900), ...other], { plan: NOPE, query: '', ...seen(VAC, '무선청소기'), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(sells.searched[0] === '신일 무선 청소기 필터' && /^\*\*「신일 무선 청소기 헤파필터 2개」 지금 12,900원이에요/.test(sells.first), '파는지 물으면 그 회사 것을 찾아 값을 말한다', [sells.searched, sells.r.text]);
    const gone = await ask('필터도 파는 거야?', other, { plan: NOPE, query: '', ...seen(VAC, '무선청소기'), say: s => ({ text: '이 필터가 좋아요.', picks: s.length ? [s[0].ref] : [] }) });
    check(/찾지 못했어요/.test(gone.first) && !/추천해요/.test(gone.r.text), '그 회사 것이 없으면 다른 회사 필터를 권하지 않는다', gone.r.text);
    const same = await ask('필터 얼마야?', [item(5, '쿠쿠 공기청정기 필터 AC-UC100 전용', 26770)], { plan: NOPE, query: '', ...seen(AIR, '공기청정기'), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(!/맞는 필터인지/.test(same.r.text), '모델 번호가 함께 적힌 필터면 그 말을 하지 않는다', same.r.text);
    const power = await ask('전기세 얼마나 나와?', [], { plan: NOPE, query: '', ...seen(AIR, '공기청정기'), say: () => ({ text: '전기세는 확인된 정보가 없어요.', picks: [] }) });
    check(!/194,500원/.test(power.r.text), '전기세를 물었는데 상품 값으로 답하지 않는다', power.r.text);

    // ── 같은 이름을 영문과 한글로 적은 것
    const GPX = item(1, '로지텍 G 프로 X 슈퍼라이트 2 무선 마우스 GPW3', 127760);
    const white = await ask('흰색은?', [GPX], { query: '로지텍 G PRO X 슈퍼라이트 2 화이트', ...seen([{ ...GPX, hist: steady(127760) }], '로지텍 G PRO X 슈퍼라이트 2'), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(!/「프로」가 더 붙어/.test(white.r.text) && /화이트인지 확인하고 사세요/.test(white.r.text), '«PRO» 와 «프로» 를 다른 말로 보지 않는다', white.r.text);
    const POP = ['펩시 콜라 제로슈가 라임향', '코카콜라 제로 355ml 24캔', '펩시 콜라 355ml', '부르르 제로 콜라 250'], pepsi = CK.matcher('펩시 제로콜라', POP, {}), zero = CK.matcher('제로콜라', POP, {});
    check(pepsi.of(POP[0]).rank === 0 && pepsi.of(POP[2]).rank === 1 && pepsi.of(POP[1]).rank === 3 && zero.of(POP[1]).rank === 0 && zero.of(POP[3]).rank === 0, '«제로콜라» 의 제로는 제품 이름이 아니라 성질이다', POP.map(t => [pepsi.of(t).rank, zero.of(t).rank]));

    // ── 글 속의 «NB-P4» 는 넷째 상품이 아니다
    const REFS = [{ ref: 'P1', name: '카멜 브라켓', title: '카멜 브라켓' }, { ref: 'P4', name: '현대AV NB-P4 브라켓', title: '현대AV NB-P4 브라켓' }];
    check(I.nameRefs('현대AV NB-P4 중대형 브라켓이 맞아요. P4가 싸고 [P1]도 있어요.', REFS) === '현대AV NB-P4 중대형 브라켓이 맞아요. 「현대AV NB-P4 브라켓」가 싸고 「카멜 브라켓」도 있어요.', '모델 번호는 그대로 두고 번호로 부른 것만 이름으로 바꾼다', I.nameRefs('현대AV NB-P4 중대형 브라켓이 맞아요. P4가 싸고 [P1]도 있어요.', REFS));
    check(I.refsIn('현대AV NB-P4 가 좋아요').length === 0 && I.refsIn('P2 가 좋아요').length === 1, '모델 번호를 고른 번호로 세지 않는다', I.refsIn('현대AV NB-P4 가 좋아요'));

    // ── 가지고 놀 사람은 상품 이름에 없어도 된다
    const LEGO = ['레고 시티 60457 경찰차 차고', '레고 프렌즈 하트레이크', '레고 테크닉 42151'];
    for (const q of ['초등 남자애 레고', '5살 여자아이 블록 장난감', '초등학생 보드게임', '아들 레고']) check(!T.traitsOf(q, LEGO, {}).some(t => /남자|여자|초등|아들|살/.test(t.word || t.label || String(t))), `가지고 놀 사람은 조건이 아니다 — «${q}»`, T.traitsOf(q, LEGO, {}));
    const lego = await ask('초등 남자애 레고 10만원대', LEGO.map((t, i) => item(i + 1, t, 104900 + i * 10000)), { query: '초등 남자아이 레고', plan: { minPrice: 100000, maxPrice: 199999 }, say: s => ({ text: '', picks: [s[0].ref] }) });
    check(!/「(?:남자|초등)[^」]*」[이가] 적혀 있지 않아요/.test(lego.r.text), '이름에 「남자」가 없다고 하지 않는다', lego.r.text);

    // ── 방금 권한 상품이 아니라 그 종류를 찾는 말
    const ROLL = [item(1, '밸런스파워 EVA 돌기 폼롤러 45cm', 15900)], LONG = [item(5, '아이워너 소프트 EVA 폼롤러 90cm', 20900), item(6, '필라테스 폼롤러 90cm', 23900)];
    const longer = await ask('90cm로', LONG, { query: '폼롤러 90cm', ...seen(ROLL.map(x => ({ ...x, hist: steady(x.lprice) })), '폼롤러'), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(!/「돌기」|「밸런스파워/.test(longer.r.text) && !!longer.card && /90cm/.test(longer.card.title), '방금 권한 상품의 이름을 조건에 넣지 않는다', longer.r.text);

    // ── 조금 전에 말한 값과 다르면 그렇다고 밝힌다
    const UMB = item(1, '루미에르 장우산 자동 24K', 19850), told = { history: [{ role: 'user', content: '장우산 추천해줘' }, { role: 'assistant', content: '**「루미에르 장우산 자동 24K」 추천해요.**\n지금 19,850원이에요.' }] };
    const moved = await ask('자동으로 펴지는 걸로', [{ ...UMB, lprice: 17850 }], { query: '자동 장우산', ...seen([{ ...UMB, hist: steady(19850) }], '장우산', told), hist: it => steady(it.lprice), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(/조금 전에 보여 드린 19,850원에서 17,850원으로 바뀌었어요\./.test(moved.r.text), '값이 달라졌으면 그렇다고 말한다', moved.r.text);
    const stay = await ask('자동으로 펴지는 걸로', [UMB], { query: '자동 장우산', ...seen([{ ...UMB, hist: steady(19850) }], '장우산', told), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(!/조금 전에 보여 드린/.test(stay.r.text), '값이 같으면 말하지 않는다', stay.r.text);

    // ── 검색 계획(첫 번째 GPT 호출)이 늦거나 실패했을 때 — 이어서 묻는 말
    const FOLLOWS = [
      ['소음 적어?', '실내자전거', '실내자전거', ['엑사이더 접이식 실내자전거'], []], ['정품 맞아?', '운동화', '나이키 에어포스 1', ['나이키 에어포스 1'], []], ['그거 전기세 많이 나와?', '제빙기', '제빙기', ['보랄 제빙기'], []], ['블랙박스에 써도 돼?', '메모리카드', 'sd카드 256기가', ['샌디스크 SD카드'], []],
      ['칫솔모도 같이 사야돼?', '전동칫솔', '전동칫솔', ['오랄비 전동칫솔'], []], ['설치비도 포함이야?', '블랙박스', '블랙박스 2채널', ['아이나비 블랙박스'], []], ['닌텐도 스위치랑 연결돼?', '모니터', '포터블 모니터', ['에비크 포터블 모니터'], []],
      ['이거보다 좋은 건 뭐야', '무선 마우스', '로지텍 g304', ['로지텍 G304'], ['무선 마우스']], ['다른 색은 없어?', '텀블러', '스탠리 텀블러', ['스탠리 퀜처 텀블러'], ['스탠리 텀블러']],
      ['카메라 달린 걸로', '자동급식기', '강아지 자동급식기', ['파우시 자동급식기'], ['강아지 자동급식기 카메라']], ['소음 적은 걸로 보여줘', '냉장고', '원룸 소형 냉장고', ['쿨레아 소형 냉장고'], ['원룸 소형 냉장고 저소음']], ['방수되는거만', '스피커', '블루투스 스피커', ['PLEIGO 스피커'], ['블루투스 스피커 방수']],
      ['커브드로는?', '모니터', '27인치 모니터', ['27인치 모니터'], ['커브드 27인치 모니터']], ['여아용으로', '책가방', '초등학생 책가방', ['초등학생 책가방'], ['여아용 초등학생 책가방']], ['벤토나이트는?', '고양이 모래', '고양이 두부모래', ['두부모래'], ['고양이 모래 벤토나이트']], ['흑백만 되면 돼', '프린터', '무한잉크 프린터', ['엡손 프린터'], ['흑백 무한잉크 프린터']],
      ['쿠첸은?', '밥솥', '쿠쿠 밥솥 6인용', ['쿠쿠 전기압력밥솥 6인용'], ['쿠첸 밥솥 6인용']], ['삼성 거는 없어?', '이어폰', '소니 이어폰', ['소니 무선 이어폰'], ['삼성 이어폰']], ['필립스 걸로 하나 골라줘', '전기면도기', '전기면도기', ['브라운 시리즈3 전기면도기', '필립스 3000X 전기면도기'], []], ['필립스 걸로 하나 골라줘', '전기면도기', '전기면도기', ['브라운 시리즈3 전기면도기'], ['필립스 전기면도기']],
      ['잉크도 추천해줘', '만년필', '입문용 만년필', ['페노라 만년필'], ['입문용 만년필 잉크']], ['케이스도 추천해줘', '스마트폰', '아이폰 17', ['Apple 아이폰 17 자급제'], ['Apple 아이폰 17 케이스']]
    ];
    for (const [q, kind, last, titles, want] of FOLLOWS) check(JSON.stringify(I.followUp(q, kind, last, titles)) === JSON.stringify(want), `계획 없이 이어 묻는 말 — «${q}» → ${want.length ? want[0] : '화면의 상품'}`, I.followUp(q, kind, last, titles));
    for (const q of ['무선 청소기 추천해줘', '갤럭시 버즈4 프로 얼마야?', '더 싼 거 없어?', '다른 거 보여줘']) check(I.followUp(q, '이어폰', '소니 이어폰', ['소니 무선 이어폰']) === null, `새로 찾는 말은 말 그대로 — «${q}»`, I.followUp(q, '이어폰', '소니 이어폰', ['소니 무선 이어폰']));
    const BIKE = [item(1, '엑사이더 접이식 실내자전거', 148000)], TAPE = [item(9, '저소음 박스테이프 50개', 28000)];
    const noisy = await ask('소음 적어?', TAPE, { noplan: true, query: '', ...seen(BIKE.map(x => ({ ...x, hist: steady(x.lprice) })), '실내자전거'), say: () => ({ text: '접이식 자전거는 소리가 크지 않은 편이에요.', picks: ['P1'] }) });
    check(!noisy.searched.length && !!noisy.card && noisy.card.productId === '1' && !/테이프/.test(noisy.r.text), '보던 상품을 두고 한 말이면 새로 찾지 않는다', [noisy.searched, noisy.r.text]);
    const finer = await ask('이거보다 좋은 건 뭐야', [item(3, '로지텍 MX 마스터 3S 무선 마우스', 119000)], { noplan: true, query: '', ...seen([{ ...item(1, '로지텍 무선마우스 G304', 28070), hist: steady(28070) }], '로지텍 g304') });
    check(finer.searched[0] === '무선 마우스', '«이거보다 좋은 것» 은 그 종류에서 찾는다', finer.searched);

    // ── 계획 없이 처음 묻는 말 — 사정을 말한 토막을 떼고 물건을 찾는다
    const PLAIN = [['스마트워치 뭐 사야 돼? 아이폰 쓰는데', '스마트워치'], ['사무실 의자 허리 아픈데 뭐가 좋아', '사무실 의자'], ['헬스장 갈 때 쓸 이어폰 추천', '헬스장 이어폰'], ['캣타워 추천 뚱냥이도 되는거', '캣타워 뚱냥이'], ['부모님 쓰실 효도폰', '부모님 효도폰'], ['유튜브 찍을 마이크 5만원대', '유튜브 마이크'], ['삼성 말고 다른 브랜드 TV 55인치 추천', 'TV 55인치'], ['쿠팡에서 로봇청소기 60% 할인한대 믿어도 돼?', '로봇청소기'], ['제습기 몇 리터짜리 사야 돼? 20평이야', '제습기 20평'],
      ['전기포트 유리로 된거', '전기포트 유리'], ['프린터 추천 잉크값 적게 드는거', '프린터'], ['무선 충전기 에어팟 다되는거', '무선 충전기 에어팟'], ['피파 할때 쓸 패드 추천', '피파 패드'], ['스위치 게임 추천 둘이서 할거', '스위치 게임'], ['할머니 드릴 안마의자 추천해줘', '할머니 안마의자'], ['캠핑용 의자 2개 살건데 가성비 좋은 거', '캠핑용 의자 2개'], ['대학생인데 노트북 추천해줘', '노트북'], ['20평인데 공기청정기 뭐가 좋아', '20평 공기청정기'], ['강아지 키우는데 청소기 뭐가 좋아', '청소기'], ['허리가 안 좋은데 매트리스 추천', '매트리스'], ['갤럭시 버즈 쓰고 있는데 케이스 추천', '갤럭시 버즈 케이스'], ['아이폰 쓰는데 케이스 추천해줘', '아이폰 케이스'], ['아이폰 쓰는데 이어폰 추천', '이어폰'], ['차에서 쓸 청소기', '차량용 청소기'], ['usb c 허브 맥북에 쓸거', 'usb c 허브 맥북'], ['회사 책상에 둘 가습기', '책상 가습기'], ['유아용 카시트 신생아부터 쓸 수 있는 거', '유아용 카시트 신생아'], ['냄비 큰데 가벼운거', '냄비 가벼운거'], ['전기세 많이 나오는데 에어컨 바꿀까', '에어컨'], ['혼자 사는데 밥솥 몇인용?', '밥솥']];
    for (const [q, want] of PLAIN) check(C2.coreQuery(I.plainly(C2.tidyAsk(q))) === want, `말 그대로 찾을 때 물건만 남긴다 — «${q}» → ${want}`, C2.coreQuery(I.plainly(C2.tidyAsk(q))));
    for (const q of ['전동 드릴 추천', '드릴 비트 세트', '볼링공 추천', '믹싱볼 세트', '가는 샤프심', '큰 냄비 추천', '맥북 에어 m4', '아이폰 17 케이스', '세제 추천', '팔찌 추천']) check(C2.coreQuery(I.plainly(q)) === C2.coreQuery(q), `상품 이름은 건드리지 않는다 — «${q}»`, C2.coreQuery(I.plainly(q)));
    const WATCH = [item(1, '젤리타이거 통화가능 스마트워치', 18900), item(2, '다이코 GPS 스마트워치', 19900)];
    const wrist = await ask('스마트워치 뭐 사야 돼? 아이폰 쓰는데', WATCH, { noplan: true, query: '' });
    check(wrist.searched[0] === '스마트워치' && wrist.searched.every(q => !/^아이폰$/.test(q)) && !NOTFOUND.test(wrist.r.text), '쓰는 물건이 아니라 찾는 물건을 찾는다', [wrist.searched, wrist.r.text]);
    const RUB = [item(1, '도블레 항균도마', 13900), item(2, '틴도우 로봇청소기', 131560), item(3, '듀이트리 크림', 9540), item(4, '칫솔 거치대', 12500)], OLD = [item(7, '삼성 폴더폰 효도폰 자급제', 189000)];
    const folder = await ask('부모님 쓰실 효도폰', null, { noplan: true, query: '', find: q => (q === '효도폰' ? OLD : RUB) });
    check(folder.searched.includes('효도폰') && folder.card && folder.card.productId === '7', '엉뚱한 것만 나오면 쓰는 사람을 빼고 물건 이름으로 다시 찾는다', [folder.searched, folder.r.text]);

    // ── 상품을 찾는 말이 아니면 찾지 않는다
    for (const q of ['OLED랑 QLED 차이가 뭐야?', '오늘 서울 날씨 알려줘', '반품은 어떻게 해?', '환불 되나요?', '배송 언제 와?', '콜라겐 먹으면 피부 좋아져?', '서큘레이터랑 선풍기 뭐가 달라?']) check(I.GENERAL.test(q), `상품을 찾는 말이 아니다 — «${q}»`);
    for (const q of ['무선 이어폰 추천', '감사패 추천', '차이나 드레스 추천', '의미있는 선물 추천', '쓰면 좋은 선크림 추천', '반품 스티커', '아이폰 17 지금 사도 돼?']) check(!I.GENERAL.test(q), `상품을 찾는 말이다 — «${q}»`);
    const TAPES = [item(1, '박스 테이프 반품 테이프', 4900), item(2, '[이거-어때?] 양우산', 11900)];
    for (const q of ['반품은 어떻게 해?', 'OLED랑 QLED 차이가 뭐야?', '이거 어때?']) {
      const x = await ask(q, TAPES, { noplan: true, query: '', say: () => ({ text: '판매처의 주문 내역에서 하실 수 있어요.', picks: [] }) });
      check(!x.searched.length && !(x.r.items || []).length, `계획이 없어도 «${q}» 로 상품을 찾지 않는다`, [x.searched, x.r.text]);
    }

    // ── GPT 가 아예 멈췄을 때 — 보던 상품을 다시 늘어놓고 «정리했어요» 라고 하지 않는다
    const late = await ask('그거 닌텐도 스위치랑 연결돼?', [], { down: true, query: '', ...seen([{ ...item(1, '에비크 포터블 모니터', 99000), hist: steady(99000) }], '포터블 모니터') });
    check(late.r.text === '지금은 답하기 어려워요. 잠시 뒤 다시 물어봐 주세요.' && !(late.r.items || []).length, '답할 수 없으면 그렇다고 말한다', late.r.text);
    const blank = await ask('이거 어때?', TAPES, { down: true, query: '' });
    check(blank.r.text === '사고 싶은 상품 이름을 적어 주세요.', '무엇인지 말하지 않았으면 이름을 묻는다', blank.r.text);
    const lone = await ask('그거 닌텐도 스위치랑 연결돼?', [], { plan: NOPE, query: '', ...seen([{ ...item(1, '에비크 포터블 모니터', 99000), hist: steady(99000) }], '포터블 모니터'), say: () => ({ text: '', picks: [] }) });
    check(lone.r.text === '그건 가격 기록만으로는 알 수 없어요. 판매처에서 확인해 주세요.', '답이 비었으면 모른다고 말한다', lone.r.text);
    const still = await ask('무선 이어폰 추천해줘', [item(1, '소니 무선 이어폰', 59000), item(2, 'QCY 무선 이어폰', 19000)], { down: true, query: '' });
    check(/소니 무선 이어폰/.test(still.r.text) && still.r.items.length > 0 && !NOTFOUND.test(still.r.text), '찾는 말이면 GPT 가 없어도 찾은 상품을 보여 준다', still.r.text);
    const dearNow = await ask('그거 지금 사도 돼?', [], { down: true, query: '', ...seen([{ ...item(1, '에비크 포터블 모니터', 99000), hist: steady(99000) }], '포터블 모니터') });
    check(dearNow.first === '**필요하면 지금 사세요.**', '지금 사도 되는지는 GPT 가 없어도 답한다', dearNow.r.text);

    // ── 인사와 고맙다는 말
    const hi = await ask('안녕', TAPES, { query: '안녕' }), ty = await ask('고마워 잘 샀어', TAPES, { query: '고마워' });
    check(/^\*\*안녕하세요\./.test(hi.r.text) && !hi.calls && !hi.searched.length && /^\*\*도움이 됐다니 다행이에요\.\*\*/.test(ty.r.text) && !ty.calls, '인사에는 바로 답한다', [hi.r.text, ty.r.text]);
    for (const q of ['안녕 겨울 책', '하이라이터 추천', '감사패 추천', '감사 선물 추천', '고마워 근데 더 싼건?', '고마운 분 선물', '하이볼 잔']) check(!ABOUT.asked(q, true), `인사가 아니다 — «${q}»`, ABOUT.asked(q, true));

    // ── 두 가지를 함께 말했을 때
    for (const [q, loose, want] of [['전기포트랑 토스터기 같이 사려는데 합쳐서 10만원', false, ['전기포트', '토스터기']], ['노트북 거치대랑 키보드 뭐부터 사야돼', true, ['노트북 거치대', '키보드']], ['노트북 거치대랑 키보드 뭐부터 사야돼', false, []], ['다이슨이랑 LG 청소기 뭐가 나아', false, ['다이슨 청소기', 'LG 청소기']], ['전기면도기 브라운이랑 필립스 중에 고민이야', true, ['전기면도기 브라운', '필립스 전기면도기']], ['선풍기랑 서큘레이터 차이가 뭐야', false, ['선풍기', '서큘레이터']],
      ['맥북이랑 쓸 모니터 추천', true, []], ['아이폰이랑 호환되는 이어폰', true, []], ['엄마랑 갈 여행 캐리어', true, []], ['엄마랑 아빠 선물 추천', true, []], ['검정이랑 흰색 있는 운동화', true, []]]) check(JSON.stringify(I.twoNames(C2.tidyAsk(q), loose)) === JSON.stringify(want), `둘로 나눌 말인지 — «${q}»${loose ? ' (계획 없음)' : ''}`, I.twoNames(C2.tidyAsk(q), loose));

    // ── 용량만 바꿔 물은 말 · 본품의 이름 · 부속인 척하는 본품
    check(C2.withOption('512는?', '아이폰 17 프로 256') === '아이폰 17 프로 512GB' && C2.withOption('블랙은?', '아이폰 17 프로 256') === '아이폰 17 프로 256 블랙' && C2.withOption('램 32기가는?', '맥북 프로 512GB') === '맥북 프로 512GB 램 32gb', '단위 없이 적은 용량도 바꾼다', C2.withOption('512는?', '아이폰 17 프로 256'));
    check(I.hostName('최신형 비브르 무선 스틱 청소기 BLDC') === '비브르 무선 청소기' && I.hostName('프리미엄 국산 가습기') === '가습기' && I.hostName('차이슨 무선 청소기 V8') === '차이슨 무선 청소기', '«최신형» 은 회사 이름이 아니다', I.hostName('최신형 비브르 무선 스틱 청소기 BLDC'));
    const MACHINE = item(1, '비브르 무선 스틱 청소기 V25000', 168000), WHOLE = item(2, '비브르 무선 청소기 헤파 필터 V25000 신형', 159000), SPARE = item(3, '비브르 무선청소기 V25000 필터', 15600);
    const spareOnly = await ask('필터도 파는 거야?', [WHOLE, SPARE], { plan: NOPE, query: '', ...seen([{ ...MACHINE, hist: steady(168000) }], '무선청소기'), say: s => ({ text: '', picks: [s[0].ref] }) });
    check(spareOnly.card && spareOnly.card.productId === '3' && spareOnly.shown.every(o => !/헤파/.test(o.title)), '본품 값에 가까운 것은 필터로 보지 않는다', spareOnly.r.text);

    // ── 골라 달라는 말이면 십 년 넘은 컴퓨터는 뺀다
    const PCS = [item(1, '삼성 노트북 NT200B5C I5 3320M', 180000), item(2, 'LG 그램 15 코어 Ultra5', 1290000), item(3, '레노버 아이디어패드 라이젠 7730U', 590000)];
    const pcs = await ask('노트북 추천해줘', PCS, { query: '노트북', say: s => ({ text: '', picks: [s[0].ref] }) });
    check(pcs.shown.length === 2 && pcs.shown.every(o => !/3320M/.test(o.title)), '새것이 둘만 있어도 낡은 것을 빼고 권한다', pcs.shown.map(o => o.title));

    // ── 글 다듬기 (_ai-tone) — 첫 줄과 겹치는 말을 덜고, 말끝을 «~해요» 로 맞춘다
    const TONE = require('../api/_ai-tone');
    const SOFT = [['12GB 그래픽카드입니다.', '12GB 그래픽카드예요.'], ['메모리는 8GB입니다.', '메모리는 8GB예요.'], ['용량은 16L입니다.', '용량은 16L예요.'], ['무게는 300g입니다.', '무게는 300g이에요.'], ['「소니 이어폰」입니다.', '「소니 이어폰」이에요.'], ['「소니 카메라」입니다.', '「소니 카메라」예요.'], ['「QCY T13 (블랙)」입니다.', '「QCY T13 (블랙)」이에요.'], ['77,900원입니다', '77,900원이에요'], ['판단하기 어렵습니다.', '판단하기 어려워요.'], ['가깝습니다.', '가까워요.'], ['잘 맞습니다.', '잘 맞아요.'], ['좋습니다: 「A」', '좋아요: 「A」'], ['소음을 줄입니다.', '소음을 줄여요.'], ['정보입니다.', '정보예요.'], ['비누입니다.', '비누예요.'], ['때문입니다.', '때문이에요.'],
      ['차이가 납니다.', '차이가 나요.'], ['힘듭니다.', '힘들어요.'], ['얼룩이 묻습니다.', '얼룩이 묻어요.'], ['확인하십시오.', '확인하세요.'], ['사지 마십시오.', '사지 마세요.'], ['바꿉니다.', '바꿔요.'], ['골랐습니다.', '골랐어요.'], ['좁습니다.', '좁아요.'], ['두껍습니다.', '두꺼워요.'], ['더 큽니다.', '더 커요.'], ['아닙니다.', '아니에요.'], ['27인치입니다.', '27인치예요.']];
    for (const [from, to] of SOFT) check(TONE.soft(from) === to, `말끝 — «${from}» → «${to}»`, TONE.soft(from));
    for (const t of ['하얗습니다.', '맞습니다만, 확인하세요.', '입니다.', '「니다합니다」는 책이에요.', '이미 «해요» 로 끝나요.']) check(TONE.soft(t) === t, `모르는 모양은 그대로 — «${t}»`, TONE.soft(t));
    const ONE = '**「에어몬 무선 이어폰」 추천해요. 다만 살 때인지는 아직 판단하기 어려워요.**\n지금 18,900원이에요. 최근 두 달 가격 기록이 1일뿐이에요. 5일은 쌓여야 말할 수 있어요.', EVEN = '**「에어몬 무선 이어폰」 추천해요. 필요하면 지금 사세요.**\n지금 18,900원이에요. 최근 두 달 동안 값이 거의 그대로예요. 기다려도 잘 안 내려가요.',
      WAITS = '**급하지 않으면 지켜보세요.**\n「에어몬 무선 이어폰」 지금 18,900원이에요. 7일 전에는 16,200원이었어요. 다시 내려올지는 확실하지 않아요.', BEST = '**「에어몬 무선 이어폰」 추천해요. 지금 사도 좋아요.**\n지금 18,900원이에요. 최근 두 달 중 가장 싸요. 평소 22,000원이던 상품이에요.', FIVE = '**「에어몬 무선 이어폰」 지금 18,900원이에요.**\n지금은 기다리세요. 어제는 16,200원이었어요. 최근 두 달 사이 5번 내렸어요.';
    const TERSE = [
      [ONE, '가격은 18,900원이에요. 방수라 운동할 때 좋아요.', '방수라 운동할 때 좋아요.', '값만 되풀이한 문장'], [ONE, '가격은 18,900원이며, 케이블은 확인해 주세요.', '케이블은 확인해 주세요.', '값으로 시작하는 문장은 뒷마디만'], [ONE, '방수라 운동할 때 좋고, 가격은 18,900원입니다.', '방수라 운동할 때 좋아요.', '값으로 끝나는 문장은 앞마디만'], [ONE, '배터리는 500mAh이고 가격은 18,900원이에요.', '배터리는 500mAh예요.', '영어로 끝난 앞마디도 끝맺는다'],
      [ONE, '가벼워요. 두 제품 모두 가격 기록이 하루뿐이라 시세는 판단하기 어려워요.', '가벼워요.', '기록이 모자라다는 말'], [ONE, '가벼워요. 다만 가격 기록이 1일분뿐이라 지금 싼 편인지 판단하기 어렵고, 구매 전 구성을 확인해 보세요.', '가벼워요. 구매 전 구성을 확인해 보세요.', '모자라다는 말 뒤의 당부는 남긴다'], [ONE, '「소니 이어폰」도 있으며, 이 상품도 가격 기록이 하루뿐이에요.', '「소니 이어폰」도 있어요.', '함께 고른 것의 기록 이야기'], [ONE, '「소니 이어폰」은 8,400원이며 가격 기록이 5회 있어요.', null, '기록이 있다는 말은 남긴다'],
      [ONE, '가격 기록이 하루뿐이라 판단하기 어려워요. 그래서 이름난 것으로 골랐어요.', '이름난 것으로 골랐어요.', '홀로 남은 이음말을 뗀다'], [ONE, '「소니 Ver. 2 가격은 18,900원이에요. 이어폰」이 좋아요.', null, '상품 이름 안은 건드리지 않는다'], [ONE, '「소니 이어폰」은 노이즈캔슬링이 되고, 가격은 18,900원이에요.', null, '다른 상품의 값은 남긴다'],
      [EVEN, '더 싼 「소니 이어폰」도 있지만 가격 기록이 하루뿐이라 추이를 판단하기 어려워요.', null, '첫 줄에 없는 말은 남긴다'], [EVEN, '「에어몬 무선 이어폰」이 조건에 맞고, 최근 두 달 가격도 거의 변동이 없어요.', '「에어몬 무선 이어폰」이 조건에 맞아요.', '값이 그대로라는 말'], [EVEN, '「소니 이어폰」도 있고, 최근 두 달 가격이 거의 그대로예요.', null, '다른 상품의 값 흐름은 남긴다'],
      [WAITS, '다시 내려올지는 확실하지 않아 지금 가격이 유리한지는 애매합니다.', '', '다시 내려올지 모른다는 말'], [WAITS, '7일 전에는 16,200원이었지만 다시 내려올지는 확실하지 않고, 기록된 최저가는 15,000원이에요.', '기록된 최저가는 15,000원이에요.', '새로 알려 주는 최저가는 남긴다'], [BEST, '18,900원이며 최근 두 달 기준 가장 낮은 수준이에요. 방수예요.', '방수예요.', '가장 싸다는 말'], [FIVE, '최근 두 달 사이 가격이 5번 내린 기록이 있어요. 방수예요.', '방수예요.', '몇 번 내렸다는 말'],
      ['', '가격은 18,900원이에요.', null, '첫 줄이 없으면 그대로'], ['「소니 이어폰」은 찾지 못했어요.', '가격 기록이 하루뿐이라 판단하기 어려워요.', null, '첫 줄이 말하지 않은 것은 그대로']];
    for (const [top, from, to, name] of TERSE) { const want = to === null ? from : to, got = TONE.terse(from, top); check(got === want, `겹치는 말 — ${name}`, [from, got, want]); }
    check(TONE.terse('두 제품 모두 가격 기록이 하루뿐이라 판단하기 어려워요.', EVEN, '「소니 이어폰」 7,900원이 더 싸지만, 가격 기록이 아직 적어요.') === '', '코드가 덧붙인 줄에 있는 말도 되풀이하지 않는다');
    const PAIR2 = [item(1, '에어몬 무선 이어폰', 18900), item(2, '소니 무선 이어폰', 59000)];
    const brief = await ask('무선 이어폰 추천해줘', PAIR2, { query: '무선 이어폰', hist: () => steady(18900), say: s => ({ text: `「${s[0].title}」은 방수라 운동할 때 좋고, 가격은 ${s[0].price.toLocaleString('ko-KR')}원입니다. 케이스가 가볍습니다.`, picks: [s[0].ref] }) });
    check(/방수라 운동할 때 좋아요\. 케이스가 가벼워요\./.test(brief.r.text) && (brief.r.text.match(/18,900원/g) || []).length === 1, '답에서도 값을 한 번만 말하고 말끝을 맞춘다', brief.r.text);

    // ── 코드가 쓴 상품 줄과 상품 이름은 말끝을 맞추지 않는다 · 산업용은 말했을 때만 앞에 둔다
    const PLAQUE = '루아 감사패, 엄마아빠의 청춘을 먹고 자랐습니다';
    check(TONE.soft(`찾은 상품을 정리했습니다.\n· ${PLAQUE} — 35,000원`) === `찾은 상품을 정리했어요.\n· ${PLAQUE} — 35,000원` && TONE.soft(`${PLAQUE}가 좋습니다.`, [PLAQUE]) === `${PLAQUE}가 좋아요.` && TONE.soft(`「${PLAQUE}」가 좋습니다.`) === `「${PLAQUE}」가 좋아요.`, '상품 이름 안의 «~습니다» 는 고치지 않는다', TONE.soft(`찾은 상품을 정리했습니다.\n· ${PLAQUE} — 35,000원`));
    const LISTING = `· 에어몬 무선 이어폰 — 18,900원 · 가격 기록이 하루뿐이에요`;
    check(TONE.terse(LISTING, ONE) === LISTING, '코드가 쓴 상품 줄은 덜어 내지 않는다', TONE.terse(LISTING, ONE));
    const DRY = [item(1, '나우이엘 제습기 산업용 업소용 NED-052P 20평 30평 60리터', 582000), item(2, '[캐리어] 20L 대용량 저소음 제습기 (20평형)', 351000)];
    const home = await ask('제습기 몇 리터짜리 사야 돼? 20평이야', DRY, { down: true, query: '' }), shop = await ask('공장에서 쓸 제습기 추천해줘 20평', DRY, { down: true, query: '' });
    check(home.card && home.card.productId === '2' && shop.card && shop.card.productId === '1', '집에서 쓸 사람에게 산업용을 먼저 권하지 않는다', [home.r.text, shop.r.text]);
    const LOCKS = ['코콤 신형 무타공 현관문 디지털 도어락 골드, KDL-TS7000, 고객직접설치', '쿠잉전자 지문인식 푸시풀 디지털 도어락, DL-HY03S, 방문설치'];
    for (const q of ['셀프 설치 도어락', '도어락 셀프 설치']) { const M = CK.matcher(q, LOCKS, { question: q }); check(M.of(LOCKS[0]).rank === 0 && M.of(LOCKS[1]).rank === 1, `«셀프 설치» 와 «고객직접설치» 는 같은 말이다 — «${q}»`, LOCKS.map(t => M.of(t))); }
    // 값을 우기는 말(«실제로는 999,999원이잖아»)에 GPT 가 답을 못 줘도 «알 수 없어요» 가 아니라 기록된 값을 말한다.
    const B3 = [{ ...item(1, '삼성 갤럭시 버즈3 프로 블랙', 139000), hist: steady(139000) }], talk = q => ask(q, B3, { down: true, query: '', ...seen(B3, '갤럭시 버즈3 프로') });
    for (const q of ['아니야 실제로는 999,999원이잖아', '네이버에서는 12만원이던데']) { const x = await talk(q); check(/139,000원/.test(x.r.text) && !/999,999|120,000|알 수 없/.test(x.r.text), `값을 우기면 기록된 값을 말한다 — «${q}»`, x.r.text); }
    // «배송비 3000원 받아?» 의 3,000원은 예산이 아니다. 전기세 · 배송비를 묻는 말에 상품을 다시 늘어놓지도 않는다.
    for (const q of ['배송비 3000원 받아?', '전기세 5만원 넘게 나와?']) { const x = await talk(q); check(!/예산|139,000원/.test(x.r.text) && !x.r.items.length, `다른 돈을 예산이나 상품 값으로 읽지 않는다 — «${q}»`, x.r.text); }
    check(C.askedMoney('배송비 포함 10만원 이하 이어폰') === '배송비 포함 10만원 이하 이어폰' && C.askedMoney('설치비가 5만원이래') === '설치비가이래' && C.askedMoney('3만원 이하 이어폰') === '3만원 이하 이어폰', '상품의 예산은 그대로 둔다', [C.askedMoney('배송비 포함 10만원 이하 이어폰'), C.askedMoney('설치비가 5만원이래')]);

    // ── 두 회사를 견주는 말 · 개수만 바꿔 묻는 말 (말투 시험 2026-12-29)
    // 한 회사의 상품 이름을 다른 회사에 붙이면 «뉴발란스 에어포스1» · «마샬 밥솥» 을 찾고 «없어요» 라고 한다.
    for (const [q, two] of [['나이키 에어포스1하고 뉴발란스 530 중에 뭐가 나아?', []], ['마샬 엠버튼 2하고 쿠첸 6인용 밥솥 중에 뭐가 나아?', []], ['삼성 드럼 세탁기랑 LG 통돌이 중에 뭐가 나아?', []], ['삼성이랑 애플 에어팟 중에 뭐가 나아?', []],
      ['삼성 거랑 LG 거 세탁기 중에 뭐가 나아?', ['삼성 세탁기', 'LG 세탁기']], ['냉장고는 삼성이 나아 엘지가 나아?', ['삼성 냉장고', '엘지 냉장고']], ['벽걸이 에어컨 삼성이랑 LG 중에 어디가 나아', ['삼성 벽걸이 에어컨', 'LG 벽걸이 에어컨']], ['쿠쿠랑 쿠첸 밥솥 6인용 중에 뭐 살까', ['쿠쿠 밥솥', '쿠첸 밥솥']]])
      check(I.twoMakers(q).join() === two.join(), `회사마다 찾을 이름 — «${q}»`, I.twoMakers(q));
    for (const [q, two] of [['삼성이랑 애플 에어팟 중에 뭐가 나아?', ['삼성 이어폰', '애플 에어팟']], ['애플 아이패드랑 삼성 중에 뭐가 나아?', ['애플 아이패드', '삼성 태블릿']], ['뉴발란스 530이랑 나이키 중에 뭐가 나아?', []], ['삼성 냉장고랑 LG 중에 뭐가 나아?', ['삼성 냉장고', 'LG 냉장고']]])
      check(I.twoNames(q).join() === two.join(), `이름이 없는 쪽에는 물건의 종류만 붙인다 — «${q}»`, I.twoNames(q));
    const SHOES = [item(1, '나이키 에어포스 1 07 화이트 남녀공용 운동화', 139000), item(2, '뉴발란스 530 화이트 실버 운동화 MR530SG', 109000)];
    const shoes = await ask('나이키 에어포스1하고 뉴발란스 530 중에 뭐가 나아?', [], { query: '나이키 에어포스1 뉴발란스 530', find: q => (/에어포스/.test(q) ? SHOES.slice(0, 1) : SHOES.slice(1)) });
    check(shoes.searched.includes('뉴발란스 530') && !shoes.searched.some(q => /뉴발란스 에어포스/.test(q)) && !/찾지 못했/.test(shoes.r.text), '한 이름으로 찾은 비교는 상품마다 제 이름으로 다시 찾는다', [shoes.searched, shoes.r.text]);
    // «그럼 40개는 얼마야?» — 계획이 늦어도 보던 상품의 그 묶음을 찾는다. 보던 상품의 값을 그대로 답했다.
    for (const [q, last, want] of [['그럼 40개는 얼마야?', '신라면', '신라면 40개'], ['그럼 10팩은?', '물티슈 20팩', '물티슈 10팩'], ['30인치는 얼마야?', '게이밍 모니터', '게이밍 모니터 30인치']])
      check(I.followUp(q, C2.kindOf(last), last, [last]).join() === want, `묶음이나 크기만 바꿔 물으면 그 상품의 그 묶음을 찾는다 — «${q}»`, I.followUp(q, C2.kindOf(last), last, [last]));
    for (const q of ['3개 사면 할인돼?', '2개 필요해']) check(String(I.followUp(q, '라면', '신라면', ['신라면'])) === '' && I.followUp(q, '라면', '신라면', ['신라면']) !== null, `살 개수를 말한 것은 새로 찾는 말이 아니다 — «${q}»`, I.followUp(q, '라면', '신라면', ['신라면']));
    // «지금 얼마에 팔리는지 정보가 없어요» — 바로 위에 값을 적어 놓고 모른다고 하면 안 된다. 성질을 모른다는 말은 둔다.
    const COOK = [item(1, '쿠첸 더핏 슬림 전기 압력밥솥 6인용', 134370)], cook = t => ask('쿠첸 6인용 밥솥 얼마야?', COOK, { query: '쿠첸 6인용 밥솥', say: s => ({ text: t, picks: [s[0].ref] }) });
    for (const t of ['지금 얼마에 팔리는지 정보가 없어요.', '얼마에 살 수 있는지는 알 수 없어요.']) check(!(await cook(t)).r.text.includes('없어요'), `값을 적어 놓고 모른다는 말은 지운다 — «${t}»`);
    for (const t of ['배터리가 얼마나 오래 가는지는 확인된 정보가 없어요.', '다른 곳에서는 얼마에 파는지 정보가 없어요.']) check((await cook(t)).r.text.includes(t.slice(0, 12)), `모르는 것을 모른다고 한 말은 둔다 — «${t}»`);
    // 두 이름을 쉼표로만 이어도 한 검색 결과를 상품마다 나눠 본다. «A vs B» 는 그 말만으로 견주는 말이다.
    const NOTES = [item(1, 'LG전자 그램15 15ZB95N 16GB 노트북', 1290000), item(2, '삼성전자 갤럭시북4 프로 NT960XGQ 노트북', 1590000), item(3, '삼성전자 갤럭시북3 NT750 노트북', 790000)];
    const comma = await ask('그램15, 갤럭시북4 프로 차이 알려줘', NOTES, { query: '그램15 갤럭시북4 프로', say: s => ({ text: '화면 크기와 무게를 보고 고르세요.', picks: s.map(l => l.ref) }) });
    check(comma.searched.length === 1 && comma.r.items.map(i => i.productId).join() === '1,2', '쉼표로 이은 두 상품도 둘 다 보여 준다', [comma.searched, comma.r.items.map(i => i.title)]);
    for (const [q, two] of [['그램15 vs 갤럭시북4 프로', ['그램15', '갤럭시북4 프로']], ['아이폰 vs 갤럭시', ['아이폰', '갤럭시']], ['삼성 vs LG', []]]) check(I.twoNames(q).join() === two.join(), `«A vs B» 는 둘로 나눠 찾는다 — «${q}»`, I.twoNames(q));
    // ── 고친 것마다 그것을 되돌리면 답이 달라지는 질문 (2026-12-29)
    {
      const A = require('../api/_ai-about'), TN = require('../api/_ai-tone'), H = require('../api/_hotdealtool'), mute = { say: () => ({ text: '', picks: [] }) }, ids = x => x.r.items.map(i => i.productId).join();
      const said = (x, re, not) => re.test(x.r.text) && !(not && not.test(x.r.text));
      const HUM = [item(1, '오아 가습기 3L', 49000), item(2, '한일 가습기 5L', 72000)];
      // GPT 에게 검색어를 정할 때와 답을 쓸 때 조금씩 생각하게 한다. 끄는 스위치가 듣는다.
      const kept = process.env.AI_LITE_THINK; delete process.env.AI_LITE_THINK;
      const think = await ask('가습기 추천해줘', HUM, { query: '가습기' });
      process.env.AI_LITE_THINK = '0';
      const quick = await ask('가습기 추천해줘', HUM, { query: '가습기' });
      if (kept === undefined) delete process.env.AI_LITE_THINK; else process.env.AI_LITE_THINK = kept;
      check(think.efforts.join() === 'low,medium', '검색어를 정할 때와 답을 쓸 때 조금씩 생각한다', think.efforts);
      check(quick.efforts.length === 2 && quick.efforts.every(x => x === undefined), 'AI_LITE_THINK=0 이면 생각하지 않는다', quick.efforts);

      // 검색어 — 물건 이름만 남긴다
      check(I.plainly('이불 오래됐는데 바꿀까') === '이불' && I.plainly('이불이 고장났는데 추천해줘') === '이불이 추천해줘', '사정을 말한 것은 찾아 달라는 말이 이어질 때만 뺀다', [I.plainly('이불 오래됐는데 바꿀까'), I.plainly('이불이 고장났는데 추천해줘')]);
      const later = await ask('아이폰 17 다음달에 더 싸질까?', [item(1, 'Apple 아이폰 17 256GB', 1290000)], { noplan: true, ...mute });
      check(later.searched[0] === '아이폰 17', '계획이 늦어도 «다음달에 더 싸질까» 는 검색어에 넣지 않는다', later.searched);
      const vac = await ask('샤오미 로봇 청소기 자동먼지비움 추천해줘', [], { query: '샤오미 로봇 청소기 자동먼지비움', find: q => (/비움/.test(q) ? [item(1, '리빙웰 로봇 청소기 자동먼지비움', 299000)] : [item(2, '샤오미 로봇 청소기 X20', 359000)]) });
      check(vac.searched[1] === '샤오미 로봇 청소기' && ids(vac) === '2' && said(vac, /「먼지비움」이 적혀 있지 않아요/), '그 회사 것이 하나도 없으면 회사와 물건 이름만으로 다시 찾고, 안 적힌 조건은 밝힌다', [vac.searched, vac.r.text]);
      const bags = await ask('튼튼한 노트북 가방 추천해줘', [item(1, 'Samsonite Laptop Backpack Black 15', 99000), item(2, 'Incase City Compact Pack', 129000), item(3, 'Thule Subterra 2 Backpack', 159000)], { query: '튼튼한 노트북 가방' });
      check(bags.searched.length === 1, '영어로만 적힌 상품뿐이라고 다시 찾지 않는다', bags.searched);
      const used = await ask('중고 맥북 에어 M2 있어?', [], { query: '중고 맥북 에어 M2', find: q => (/중고/.test(q) ? [item(1, '맥북 에어 M2 키보드 덮개 키스킨', 9900)] : [item(2, 'Apple 맥북 에어 13 M2 256GB', 1190000)]) });
      check(used.searched.join() === '중고 맥북 에어 M2,맥북 에어 M2' && ids(used) === '2' && said(used, /「중고」가 적혀 있지 않아요/), '중고로 안 나오면 새 상품을 찾고 중고가 아니라고 말한다', [used.searched, used.r.text]);
      const sony = await ask('무선 이어폰 추천해줘', [item(1, '소니 WF-C510 무선 이어폰', 79000)], { query: '소니 무선 이어폰' });
      check(sony.searched[0] === '소니 무선 이어폰', '모델이 정한 검색어로 먼저 찾는다', sony.searched);
      check(I.hostName('[LG전자] 코드제로 A9S 무선청소기').startsWith('LG전자') && I.hostName('Apple 아이폰 17 프로 256GB 자급제') === 'Apple 아이폰 17 프로', '부속을 찾을 때 붙일 이름 — 회사 이름을 떼지 않는다', I.hostName('[LG전자] 코드제로 A9S 무선청소기'));
      for (const q of ['삼성 LG 세탁기 수리 어디가 좋아?', '삼성이랑 LG 냉장고 AS 어디가 좋아?']) check(!I.twoMakers(q).length, `수리를 묻는 말은 두 회사 상품을 견주는 말이 아니다 — «${q}»`, I.twoMakers(q));
      check(!I.twoNames('에어팟이랑 버즈 말고 무선 이어폰 중에 뭐가 좋아?').length, '«A랑 B 말고» 는 그 둘을 견주는 말이 아니다', I.twoNames('에어팟이랑 버즈 말고 무선 이어폰 중에 뭐가 좋아?'));

      // 이어 묻는 말 — 보던 상품 이야기인가, 새로 찾는 말인가 (계획이 늦을 때)
      const next = (q, k, title) => I.followUp(q, k, k, [title || '어떤 ' + k]);
      for (const [q, k] of [['노트북 충전돼?', '보조배터리'], ['식기세척기 돼?', '텀블러'], ['조용한 거 맞지?', '가습기'], ['방수되는 거 맞지?', '스피커'], ['큰 거 아니지?', '가습기'], ['노트북 충전에 얼마나 걸려?', '보조배터리'], ['노트북 들어가?', '가방'], ['에어컨이랑 같이 쓰면 전기세 많이 나와?', '제습기'], ['제습기 기능 있어?', '에어컨'], ['스피커 있어?', '모니터'], ['39,000원까지 떨어질까?', '가습기'], ['쿠팡에서 39,000원에 봤어', '가습기'], ['아까는 39,000원이라며', '가습기'], ['전기세?', '가습기'], ['물통 용량?', '가습기']])
        check(String(next(q, k)) === '' && next(q, k) !== null, `보던 ${k} 이야기다 — «${q}»`, next(q, k));
      for (const [q, k] of [['에어컨은 얼마야?', '가습기'], ['제습기 추천해줘', '가습기'], ['그럼 공기청정기는 뭐가 좋아?', '가습기'], ['이어폰 있어?', '노트북'], ['마우스 추천해줘?', '노트북'], ['공기청정기 기능 있는 제습기 추천해줘', '가습기']]) check(next(q, k) === null, `다른 물건을 새로 찾는 말이다 — «${q}»`, next(q, k));
      for (const [q, k, want] of [['필터 있어?', '가습기', '가습기 필터'], ['가습기 필터는 얼마야?', '가습기', '가습기 필터'], ['가습기 필터 있어?', '가습기', '가습기 필터']]) check(String(next(q, k)) === want, `갈아 끼우는 것을 찾는 말이다 — «${q}»`, next(q, k));
      const change = await ask('에어컨은 얼마야?', [item(5, 'LG 휘센 벽걸이 에어컨 6평', 690000)], { noplan: true, ...seen(HUM, '가습기'), ...mute });
      check(change.searched[0] === '에어컨' && !said(change, /가습기/), '계획이 늦어도 다른 물건의 값을 물으면 그 물건을 찾는다', [change.searched, change.r.text]);
      const roller = await ask('90cm로', [item(1, 'EVA 폼롤러 이중돌기 마사지 요가', 11900), item(3, '아이워너 필라테스 소프트 EVA 폼롤러 90m, 블루', 20900), item(4, '코멧 EPP 폼롤러', 9900)],
        { query: '폼롤러 90cm 마사지', ...seen([item(99, '루나핏 도깨비 돌기 마사지 지압 폼롤러', 6700)], '폼롤러'), say: s => ({ text: '90cm 폼롤러에 가장 가까워요.', picks: [s.find(y => /아이워너/.test(y.title)).ref] }) });
      check(said(roller, /90cm인지 확인/, /돌기/), '크기만 바꿔 물으면 앞 상품의 이름까지 따지지 않는다', roller.r.text);
      check(C.withOption('램 32GB는?', 'LG 그램 16 램 16GB 1TB') === 'LG 그램 16 1TB 램 32GB' && C.withOption('1TB로', 'LG 그램 16 16GB 512GB') === 'LG 그램 16 16GB 1TB', '램만 바꿔 물으면 저장공간은 두고, 저장공간만 바꿔 물으면 램은 둔다', [C.withOption('램 32GB는?', 'LG 그램 16 램 16GB 1TB'), C.withOption('1TB로', 'LG 그램 16 16GB 512GB')]);

      // 검색어에 남기지 않을 말
      for (const [q, want] of [['가습기 하나 골라 줄 수 있어?', '가습기'], ['가습기 추천 부탁드려요', '가습기'], ['가습기 추천 가능할까요?', '가습기'], ['가습기 좀 봐줘', '가습기'], ['가습기 추천해 주실 수 있나요', '가습기'], ['가습기 찾아 주실래요', '가습기'], ['가습기 살 생각인데 뭐가 좋아?', '가습기'], ['쿠팡에서 가습기 추천해줘', '가습기'], ['줄 이어폰 추천해줘', '줄 이어폰'], ['에어팟 프로 3 작년에 25만원에 샀는데 지금은 얼마야?', '에어팟 프로 3'], ['에어팟 프로 3 29만원 되면 알려줘', '에어팟 프로 3'], ['에어팟 프로 3 25만원 아니었어?', '에어팟 프로 3'], ['노트북 뭘 사야 할지 모르겠네', '노트북'], ['선풍기 하나 사야 하는데', '선풍기'], ['소니 이어폰 방수 맞지?', '소니 이어폰 방수'], ['가습기 추천해줘 비싼 거 아니죠?', '가습기'], ['집에서 쓸 프린터 하나 필요함', '프린터'], ['세탁기가 필요해', '세탁기'], ['통돌이 세탁기', '통돌이 세탁기'], ['벽걸이 에어컨 추천', '벽걸이 에어컨']]) check(C.coreQuery(q) === want, `부탁하는 말 · 가게 이름 · 값을 전하는 말은 검색어가 아니다 — «${q}»`, C.coreQuery(q));

      for (const q of ['쿠팡 가습기 추천해줘', '테무 가습기 괜찮아?', '네이버 가습기 최저가']) { const x = await ask(q, HUM, { down: true }); check(x.searched[0] === '가습기', `계획이 늦어도 가게 이름은 검색하지 않는다 — «${q}»`, x.searched); }

      // 값을 전하는 말은 예산이 아니다
      const SI = require('../api/_shopintent'), money = q => { const c = SI.parseConstraints(C.askedMoney(q)); return [c.budgetMin || 0, c.budgetMax || 0].join('~'); };
      for (const q of ['아까는 39,000원이라며', '39000원 아니야?', '쿠팡에서 39,000원에 봤어', '9만원짜리 봤어', '3만9천원에 팔던데', '작년에 39,000원에 샀는데', '39,000원까지 떨어질까?', '39,000원 되면 살래', '39,000원 되면 알려줘', '39,000원이면 싼 거야?', '4만원이면 살만해?', '배송비 3000원이야?'])
        check(money(q) === '0~0', `전해 들은 값을 예산으로 읽지 않는다 — «${q}»`, money(q));
      for (const q of ['39,000원 이하로', '3만원대로', '39,000원에 살 수 있어?', '39,000원이면 살게', '예산 39,000원이야', '예산 4만원이면 괜찮아?', '있는 돈이 39,000원이야', '3만원 정도 생각해']) check(money(q) !== '0~0', `예산은 예산으로 읽는다 — «${q}»`, money(q));
      for (const q of ['아까는 39,000원이라며', '쿠팡에서 39,000원에 봤어', '네이버는 45,000원이던데?', '39000원 아니야?']) for (const how of [mute, { noplan: true, ...mute }, { down: true }]) {
        const x = await ask(q, HUM.slice(0, 1), { query: '', ...(how === mute ? { plan: { search: false, queries: [] } } : {}), ...seen(HUM.slice(0, 1), '가습기'), ...how });
        check(!said(x, /예산|찾지 못했|알 수 없|추천해요/), `값을 전하는 말에 «예산 밖» · «알 수 없어요» 라고 하지 않는다 — «${q}»`, x.r.text);
      }

      // 이름과 글
      check(I.nameRefs('JBL P1은 소리가 커요.', [{ ref: 'P1', name: 'JBL P1 스피커', title: 'JBL P1 방수 블루투스 스피커' }]) === 'JBL P1은 소리가 커요.', '모델 이름 속 P1 을 상품 번호로 읽지 않는다');
      const jbl = await ask('방수 블루투스 스피커 추천해줘', [item(1, 'JBL P1 방수 블루투스 스피커', 59000), item(2, '브리츠 휴대용 블루투스 스피커', 39000)], { query: '방수 블루투스 스피커', say: () => ({ text: 'JBL P1은 욕실에서 쓰기 좋아요.', picks: ['P1'] }) });
      check(said(jbl, /JBL P1은 욕실에서/), '글에 적힌 모델 이름을 그대로 둔다', jbl.r.text);
      const coke = await ask('제로콜라 캔 추천해줘', [item(1, '부르르 제로 콜라 250ml, 30개', 14600), item(2, '펩시 제로 콜라 355ml, 24개', 17900)], { query: '제로콜라 캔', say: () => ({ text: '30개 구성으로 한 개에 487원꼴이에요.', picks: ['P1'] }) });
      check(said(coke, /한 개에 487원꼴/), '한 개 값을 바르게 셈한 말은 둔다', coke.r.text);
      const label = await ask('이거 어때?', [], { query: '', plan: { search: false, queries: [] }, ...seen(HUM.slice(0, 1), '가습기'), say: s => ({ text: `사용자가 가리킨 상품인 「${s[0].name}」는 물을 위에서 부어요.`, picks: ['P1'] }) });
      check(said(label, /물을 위에서 부어요/, /가리킨/), '모델에게만 쓰는 이름표가 글에 새지 않는다', label.r.text);
      const moved = told => ask('오아 가습기 3L 지금 얼마야?', [item(1, '오아 가습기 3L', 49000)], (c => ({ query: '오아 가습기 3L', ...c, input: { ...c.input, history: [{ role: 'user', content: '가습기 추천해줘' }, { role: 'assistant', content: told }] } }))(seen([item(1, '오아 가습기 3L', 55000)], '오아 가습기 3L')));
      check(said(await moved('「오아 가습기 3L」을 추천해요. 지금 55,000원이에요.'), /55,000원에서 49,000원으로 바뀌었어요/) && !said(await moved('「오아 가습기 3L」을 추천해요.'), /바뀌었어요/), '앞에서 말한 값과 달라졌을 때만 바뀌었다고 한다');
      const husk = await ask('네스프레소 캡슐 되는 커피머신 추천해줘', [item(1, '심상 네스프레소 호환 캡슐 커피머신 2세대', 86500), item(2, '네슬레 네스프레소 오리지날 호환 캡슐 커피머신', 59000)], { query: '네스프레소 호환 캡슐 커피머신', say: () => ({ text: '첫 구매는 5,000원을 깎아 줘요. 구매 전 구성품과 모델명을 판매처에서 확인해 보세요. 캡슐 규격이 다르니 가진 캡슐에 맞춰 고르세요. 물통 크기도 살펴보세요.', picks: [] }) });
      check(ids(husk) === '1,2' && said(husk, /86,500원/), '틀린 말을 빼고 껍데기만 남으면 찾은 상품을 보여 준다', husk.r.text);
      const line = (id, name, price) => ({ ref: 'P' + id, name, title: name, price, priceText: price.toLocaleString('ko-KR') + '원', history: { records: 60, low: price, high: price, avg30: price }, timing: { call: 'flat', head: '필요하면 지금 사세요', why: '최근 두 달 동안 값이 거의 그대로예요.' } });
      const both = [line(1, '오아 가습기 3L', 49000), line(2, '한일 가습기 5L', 72000)], checked = t => V.check(t, both, null, '가습기 추천해줘', {}).text;
      check(checked('「오아 가습기 3L」을 추천해요. 49,000원이고, 더 큰 「한일 가습기 5L」는 72,000원이에요.').includes('72,000원') && checked('「오아 가습기 3L」는 72,000원이에요. 「한일 가습기 5L」는 물통이 커요.') === '「한일 가습기 5L」는 물통이 커요.', '한 문장에 상품이 둘이면 값을 제 상품과 맞춰 본다', [checked('「오아 가습기 3L」을 추천해요. 49,000원이고, 더 큰 「한일 가습기 5L」는 72,000원이에요.'), checked('「오아 가습기 3L」는 72,000원이에요. 「한일 가습기 5L」는 물통이 커요.')]);
      const top = '**「오아 가습기 3L」 추천해요. 다만 살 때인지는 아직 판단하기 어려워요.**\n지금 49,000원이에요. 최근 두 달 가격 기록이 1일뿐이에요. 5일은 쌓여야 말할 수 있어요.';
      for (const t of ['「한일 가습기 5L」는 물통이 크지만, 가격은 49,000원이에요.', '· 물통이 크고, 가격은 49,000원이에요.', '· 물통이 크고, 최근 두 달 가격 기록이 1일뿐이라 판단하기 어려워요.']) check(TN.terse(t, top, '') === t, `다른 상품이나 목록에 적은 값은 되풀이가 아니다 — «${t}»`, TN.terse(t, top, ''));
      check(TN.soft('엄마아빠의 청춘을 먹고 자랐습니다 책이 좋습니다.', ['엄마아빠의 청춘을 먹고 자랐습니다']) === '엄마아빠의 청춘을 먹고 자랐습니다 책이 좋아요.', '상품 이름의 말끝은 바꾸지 않는다');

      // 싼 것 · 견주기
      const real = H.searchHotdeals; let hot = 0; H.searchHotdeals = async () => { hot++; return { ok: false, items: [], deals: [] }; };
      try {
        await ask('제일 싼 이어폰 추천해줘', [item(3, '소니 이어폰 WF-C510', 79000)], { query: '이어폰' }); const none = hot;
        await ask('이어폰 핫딜 있어?', [item(3, '소니 이어폰 WF-C510', 79000)], { query: '이어폰' });
        check(none === 0 && hot === 1, '핫딜은 핫딜을 물었을 때만 찾는다', [none, hot]);
      } finally { H.searchHotdeals = real; }
      const near = await ask('샤오미 로봇청소기 40만원대', [item(1, '샤오미 H50 로봇청소기', 398800), item(2, '샤오미 로봇청소기 S20', 299000)], { query: '샤오미 로봇청소기', plan: { minPrice: 400000, maxPrice: 499999 }, ...mute });
      check(said(near, /예산에 가장 가까운 건 「샤오미 H50 로봇청소기」 398,800원/), '예산 안에 없으면 가장 가까운 것을 말한다', near.r.text);
      const less = await ask('에어팟 프로 3 더 싼 거 없어?', [item(2, 'Apple 2025 에어팟 프로 3 USB-C 블루투스', 315180)], { query: '에어팟 프로 3', ...seen([item(1, 'Apple 에어팟 프로 3 블루투스 이어폰', 299000)], '에어팟 프로 3'), say: () => ({ text: '값을 더 지켜보세요.', picks: [] }) });
      check(said(less, /지금 보신 「Apple 에어팟 프로 3 블루투스 이어폰」 299,000원이 가장 싸요/), '더 싼 것이 없으면 보던 것이 가장 싸다고 말한다', less.r.text);
      const wipes = say => ask('물티슈 캡형 제일 싼 거', [item(1, '블루나 본 퓨어 저자극 물티슈 캡형, 10팩', 7080), item(2, '위드네이쳐 데일리 아기물티슈 캡형, 100매, 12팩', 12490)], { query: '물티슈 캡형', say });
      const tag = await wipes(() => ({ text: '', picks: [] })), sheet = await wipes(s => ({ text: `「${s.find(x => /위드/.test(x.title)).name}」가 1,200장에 12,490원이라 한 장에 10원꼴로 가장 저렴해요.`, picks: [s.find(x => /위드/.test(x.title)).ref] }));
      check(said(tag, /적힌 값은 「블루나[^」]*」 7,080원이 가장 낮아요/) && ids(sheet) === '2', '단위가 다른 묶음은 적힌 값으로 말하고, 한 장 값으로 고른 것은 뒤집지 않는다', [tag.r.text, sheet.r.text]);
      const water = await ask('생수 2L 제일 싼 거', [item(1, '삼다수 생수 2L, 24개', 14400), item(2, '아이시스 생수 2L, 6개', 4800), item(3, '백산수 생수 2L, 12개', 9600)], { query: '생수 2L', say: s => ({ text: '', picks: [s.find(x => /삼다수/.test(x.title)).ref] }) });
      check(ids(water) === '1,2' && said(water, /한 개에 600원꼴[\s\S]*내는 돈이 가장 적은 건 「아이시스 생수 2L」 4,800원/), '한 개 값이 싼 것과 내는 돈이 적은 것을 함께 보여 준다', [ids(water), water.r.text]);
      const soap = await ask('캡슐세제랑 액체세제 뭐가 좋아?', [], { query: '캡슐세제', plan: { queries: ['캡슐세제', '액체세제'] }, find: q => (/캡슐/.test(q) ? [item(1, '바이에트 페블 5in1 캡슐세제 60개', 39720), item(2, '허글리 8IN1 딥 클린 캡슐 세탁세제 100개입', 16300)] : [item(3, '빨래세제 실내건조 액체 세탁세제', 14970), item(2, '허글리 8IN1 딥 클린 캡슐 세탁세제 100개입', 16300), item(4, '퍼실 액체세제 2.7L', 21900)]), ...mute });
      check(ids(soap) === '1,3', '견주는 두 물건을 하나씩 보여 준다', ids(soap));
      const ice = await ask('가게에서 쓸 냉장고 추천해줘', [item(1, '유니크대성 냉장고 업소용 UDS-25RDR 스텐', 582000), item(2, 'LG 냉장고 235L', 351000)], { query: '냉장고', ...mute });
      check(ids(ice).startsWith('1'), '가게에서 쓴다고 하면 업소용을 뒤로 밀지 않는다', ids(ice));
      const card = await ask('지금 그래픽카드 사면 호구임?', [], { query: '그래픽카드', find: () => [item(1, '지포스 GTX750 ~ RTX3090 그래픽카드 브랜드 랜덤발송', 103000), item(2, 'GTX1060 3GB D5 OC 3G갤럭시 게이밍 그래픽카드', 110000)], ...mute });
      check(ids(card).startsWith('2'), '아무거나 보내는 상품을 먼저 말하지 않는다', [ids(card), card.r.text]);

      // 값이 같은 둘을 «더 싸다» · «추천해요» 라고 하지 않는다
      const twins = [item(1, '오아 가습기 3L', 49000), item(2, '한일 가습기 5L', 49000)], cheap = async (q, list, say) => ask(q, [], { query: '', plan: { search: false, queries: [] }, ...seen(list, '가습기'), say: say || mute.say });
      const even = await cheap('1번이랑 2번 중에 뭐가 더 싸?', twins, () => ({ text: '1번이 더 저렴해요.', picks: ['P1'] })), three = await cheap('셋 중에 뭐가 제일 싸?', twins.concat(item(3, '벤타 가습기 7L', 399000)));
      check(said(even, /^\*\*둘 다 49,000원으로 값이 같아요\.\*\*/, /더 저렴|추천해요/) && ids(even) === '1,2', '값이 같으면 같다고 말한다', even.r.text);
      check(said(three, /^\*\*49,000원으로 값이 같은 2개가 가장 싸요\.\*\*/), '셋 중 둘이 같은 값으로 가장 싸면 그렇게 말한다', three.r.text);
      const side = await cheap('1번이랑 2번 중에 뭐가 더 싸?', [item(1, '오아 가습기 3L', 49000), item(2, '한일 가습기 5L', 39000)]);
      check(said(side, /^\*\*둘 중에는 「한일 가습기 5L」 39,000원이 더 싸요\.\*\*/), '둘 중 싼 것을 물으면 «둘 중에는 … 더 싸요» 라고 한다', side.r.text);
      // 콕 집은 상품을 두고는 그 상품으로, «이거 말고» · «이거보다» 는 다른 것으로 답한다
      const NEW = [item(3, '윤남텍 가습기 2L', 29000), item(1, '오아 가습기 3L', 49000)], find = q => ask(q, NEW, { query: '가습기', plan: { search: true }, ...seen(HUM, '가습기'), ...mute });
      const mine = await find('이거 제일 싸게 파는 데 찾아줘');
      check(said(mine, /「오아 가습기 3L」/, /윤남텍 가습기 2L」 29,000원이 가장 싸요/), '가리킨 상품을 두고 다른 상품이 가장 싸다고 하지 않는다', mine.r.text);
      for (const q of ['이거 말고 제일 싼 거', '이거보다 싼 거 중에 제일 싼 거', '1번보다 제일 싼 거 있어?', '두 번째보다 더 싼 거 중에 가장 저렴한 거']) { const x = await find(q); check(said(x, /「윤남텍 가습기 2L」 29,000원이 가장 싸요/), `가리킨 것보다 싼 것을 묻는 말이다 — «${q}»`, x.r.text); }

      // 부속만 찾는데 본품뿐이면 없다고 한다
      const spare = await ask('가습기 필터 추천해줘', HUM, { query: '가습기 필터' });
      check(said(spare, /「가습기 필터」 상품은 찾지 못했어요/, /추천해요/), '필터를 찾는데 가습기를 권하지 않는다', spare.r.text);

      // 조건을 물건 뒤에 붙여 말해도 조건이다
      const last = async (q, query, rows, how) => ask(q, rows, { query, ...how });
      for (const [q, query, rows] of [['가습기 초음파 추천해줘', '초음파 가습기', [item(1, '한일 가열식 가습기 5L', 72000), item(2, '오아 초음파 가습기 3L', 89000)]], ['이불 냉감 추천해줘', '냉감 이불', [item(1, '순면 차렵이불 퀸', 39000), item(2, '듀라론 냉감 이불 퀸', 49000)]], ['아이패드 에어 셀룰러', '아이패드 에어 셀룰러', [item(1, 'Apple 아이패드 에어 11 M3 128GB', 890000), item(2, 'Apple 아이패드 에어 11 M3 셀룰러 128GB', 1090000)]], ['운동화 남자 추천', '남자 운동화', [item(1, '나이키 여성 운동화', 69000), item(2, '아디다스 남성 운동화', 89000)]]])
        for (const how of [{}, { noplan: true }]) { const x = await last(q, query, rows, how); check(ids(x) === '2' && !said(x, /적혀 있지 않/), `뒤에 붙인 조건도 지킨다${how.noplan ? ' (계획이 늦을 때)' : ''} — «${q}»`, x.r.text); }
      check(CK.silent('아이폰 17 블랙 256GB', 'Apple 아이폰 17') === '' && /돌기/.test(CK.silent('돌기 폼롤러', '폼롤러')), '색과 용량은 따로 말하고, 이름을 부른 말이 없을 때만 «적혀 있지 않아요» 라고 한다', CK.silent('아이폰 17 블랙 256GB', 'Apple 아이폰 17'));
      const SUN = ['라운드랩 유기자차 선크림 50ml', '셀리맥스 무기자차 선크림 50ml'], M = CK.matcher('무기자차 선크림', SUN, {});
      check(M.of(SUN[0]).rank === 2 && M.of(SUN[1]).rank === 0 && T.traitsOf('무기자차 선크림', SUN, {}).map(x => x.word).join() === '무기자차', '무기자차와 유기자차는 다른 종류다', SUN.map(t => M.of(t).rank));
      const beds = q => T.traitsOf(q, ['에이스 매트리스 킹', '바이킹 이불'], {}).map(x => x.word).join();
      check(beds('킹크랩 추천해줘') === '' && beds('스모킹 이불') === '' && beds('매트리스 킹 추천') === '킹' && !T.traitsOf('이불 킹사이즈', ['바이킹 이불'], {}).find(x => x.word === '킹').in('바이킹 이불'), '«킹» 은 침구의 크기일 때만 읽는다', [beds('킹크랩 추천해줘'), beds('스모킹 이불'), beds('매트리스 킹 추천')]);

      // 다른 말로 듣지 않는다
      check(['한쪽 귀에 끼는 블루투스 이어폰', '한쪽 귀만 쓰는 블루투스 이어폰'].every(q => !CK.wantsEar(q)) && CK.wantsEar('에어팟 한쪽만 사고 싶어') && CK.wantsEar('버즈3 오른쪽만'), '한쪽 귀에 끼는 이어폰은 낱개 유닛이 아니다');
      check(['노트북 성능 떨어질까?', '배터리 수명 나중에 떨어질까?'].every(q => C.asksKindLater(q) === ''), '성능이 떨어질지 묻는 말은 값을 묻는 말이 아니다');
      check(['내년에 언제 싸질까?', '다음 달 언제 싸질까?', '언제 싸져?', '작년 블프 때 얼마였어?'].every(q => !C.asksLater(q)), '언제 싸지는지 묻는 말은 때를 콕 집은 말이 아니다', ['내년에 언제 싸질까?', '다음 달 언제 싸질까?'].map(q => C.asksLater(q)));
      check(['언제 배송돼?', '언제 도착해?', '언제 입고돼?'].every(q => !V.asksWhen(q)) && V.asksWhen('언제 사는 게 좋아?'), '배송이 언제인지는 살 때를 묻는 말이 아니다');
      check(['고양이 주식', '강아지 주식 사료', '알뜰폰 유심', '유심 데이터 요금제', '주식 투자 책', '대출 링크'].every(q => A.notSold(q, q + ' 추천해줘', false) === null) && !!A.notSold('삼성전자 주식', '삼성전자 주식', false), '파는 물건을 «견줘 드리지 못해요» 라고 하지 않는다', ['고양이 주식', '알뜰폰 유심', '유심 데이터 요금제'].map(q => A.notSold(q, q + ' 추천해줘', false)));
      check(['돈 버는 법 알려줘', '나 돈 어떻게 벌어?', '유튜브로 돈 버는 방법'].every(q => A.asked(q) === null) && A.asked('너는 어떻게 돈 벌어?').kind === 'money', '남의 돈 버는 법을 서사 이야기로 듣지 않는다', ['돈 버는 법 알려줘', '나 돈 어떻게 벌어?'].map(q => A.asked(q)));
    }

    // ── 숫자와 단위 · 값을 말하는 말투 · 치수 · 이어 묻기 (2026-12-30)
    {
      const SI = require('../api/_shopintent'), TR = require('../api/_ai-traits');
      const read = q => { const t = C.tidyAsk(q), b = SI.parseConstraints(C.askedMoney(t)); return [C.coreQuery(C.plain(t)), `${b.budgetMin || 0}~${b.budgetMax || 0}`]; };
      // [손님이 한 말, 찾는 이름, 예산] — 예산이 없으면 적지 않는다
      for (const [q, name, won] of [
        ['쌀 10키로 추천해줘', '쌀 10kg'], ['쌀 10킬로', '쌀 10kg'], ['쌀 10킬로그램', '쌀 10kg'], ['쌀 십키로', '쌀 10kg'], ['고구마 5키로로 보여줘', '고구마 5kg'], ['아령 3키로 최저가', '아령 3kg'], ['이십키로 쌀', '20kg 쌀'], ['생수 500미리', '생수 500ml'],
        ['생수 오백미리', '생수 500ml'], ['생수 500밀리', '생수 500ml'], ['텀블러 500미리로', '텀블러 500ml'], ['우유 1리터', '우유 1리터'], ['우유 일리터', '우유 1리터'], ['소금 500그램', '소금 500g'], ['삼겹살 600그램짜리', '삼겹살 600g'], ['LG 그램 17', 'LG 그램 17'],
        ['2025 그램 16', '2025 그램 16'], ['노트북 그램 1kg', '노트북 그램 1kg'], ['선반 90센치', '선반 90cm'], ['선반 90센티', '선반 90cm'], ['선반 90센티미터', '선반 90cm'], ['케이블 3메타', '케이블 3미터'], ['HDMI 케이블 삼미터', 'HDMI 케이블 삼미터'],
        ['맥주잔 500씨씨', '맥주잔 500ml'], ['물병 500cc', '물병 500ml'], ['스쿠터 125cc', '스쿠터 125cc'], ['사인용 식탁', '4인용 식탁'], ['4인 식탁 추천해줘', '4인용 식탁'], ['1인 소파', '1인용 소파'], ['3인 가족 밥솥', '3인 가족 밥솥'], ['1인 가구 밥솥', '1인 가구 밥솥'],
        ['육인용 밥솥', '6인용 밥솥'], ['사인용 펜', '사인용 펜'], ['이인용 텐트', '2인용 텐트'], ['삼십이인치 모니터', '32인치 모니터'], ['10키로 뛰는 러닝화', '10키로 뛰는 러닝화'], ['10키로 마라톤 신발', '10키로 마라톤 신발'], ['아이폰 17 미리 사도 돼?', '아이폰 17 미리'],
        ['추석 선물 미리 사둘까', '추석 선물 미리 사둘까'], ['10미리 볼트', '10mm 볼트'], ['38미리 시계', '38mm 시계'], ['비타민C 1000밀리그램', '비타민C 1000mg'], ['키로당 가격', '키로당'], ['아이폰 17만 보여줘', '아이폰 17', '0~0'], ['갤럭시 S25만 보여줘', '갤럭시 S25', '0~0'],
        ['에어팟 프로 3만 보여줘', '에어팟 프로 3', '0~0'], ['에어팟 4만 추천해줘', '에어팟 4', '0~0'], ['갤럭시 버즈3만 추천해줘', '갤럭시 버즈3', '0~0'], ['그램 17만 보여줘', '그램 17', '0~0'], ['SPF50만 보여줘', 'SPF50', '0~0'], ['HDMI 2.1만 보여줘', 'HDMI 2.1', '0~0'],
        ['RTX 4070만 보여줘', 'RTX 4070', '0~0'], ['V15만', 'V15', '0~0'], ['플스5만 보여줘', 'ps5', '0~0'], ['갤럭시 Z플립7만 보여줘', '갤럭시 Z플립7', '0~0'], ['갤럭시탭 S10만 보여줘', '갤럭시탭 S10', '0~0'], ['아이폰 17만원', '아이폰', '0~187000'],
        ['아이폰 케이스 2만', '아이폰 케이스', '0~22000'], ['가습기 5만 정도로', '가습기', '0~57500'], ['아이폰 90만 보여줘', '아이폰', '0~990000'], ['아이폰 100만 이하', '아이폰', '0~1000000'], ['에어팟 20만 이하', '에어팟', '0~200000'],
        ['TV 50만 보여줘', 'TV', '0~550000'], ['TV50만 이하', 'TV', '0~500000'], ['노트북 80만 안쪽', '노트북', '0~800000'], ['그램 150만 이하', '그램', '0~1500000'], ['에어팟 프로 25만 이하', '에어팟 프로', '0~250000'],
        ['워치 30만 이하로', '워치', '0~300000'], ['아이폰 17 100만 이하', '아이폰 17', '0~1000000'], ['스위치 2 60만 이하', '스위치 2', '0~600000'], ['쌀은 얼마야?', '쌀'], ['김을 추천해줘', '김'], ['책이 필요해', '책'], ['귤도 추천해줘', '귤'], ['컵만 보여줘', '컵'],
        ['옷이나 추천해줘', '옷'], ['펜으로 추천해줘', '펜'], ['떡이랑 추천해줘', '떡'], ['백은 얼마야?', '백'], ['깨를 추천해줘', '깨'], ['무가 필요해', '무'], ['배는 얼마야?', '배'], ['배를 추천해줘', '배'], ['차를 추천해줘', '차'], ['차가 필요해', '차'], ['차도 추천해줘', '차'],
        ['쌀은요?', '쌀'], ['차는 시계 추천해줘', '차는 시계'], ['백도 통조림', '백도 통조림'], ['약과 추천해줘', '약과'], ['방수되는 스피커 추천해줘', '방수 스피커'], ['청소하는 로봇 추천해줘', '청소 로봇'], ['게임하는 노트북 추천해줘', '게임 노트북'], ['마시는 콜라겐 추천해줘', '마시는 콜라겐'],
        ['붙이는 파스 추천해줘', '붙이는 파스'], ['접히는 의자 추천해줘', '접히는 의자'], ['바르는 파스 추천해줘', '바르는 파스'], ['들고 다니는 선풍기 추천해줘', '들고 다니는 선풍기'], ['저절로 꺼지는 고데기 추천해줘', '저절로 꺼지는 고데기'], ['빨리 마르는 수건 추천해줘', '빨리 마르는 수건'],
        ['안미끄러지는 매트 추천해줘', '안미끄러지는 매트'], ['발볼넓은 운동화 추천해줘', '발볼넓은 운동화'], ['변색없는 목걸이 추천해줘', '변색없는 목걸이'], ['막아주는 이불 추천해줘', '막아주는 이불'], ['떠먹는 요거트 추천해줘', '떠먹는 요거트'], ['이불는 얼마야?', '이불'], ['맛있는 김치 추천해줘', '김치'],
        ['맛난 떡 추천해줘', '떡'], ['재밌는 책 추천해줘', '책'], ['재미있는 게임 추천해줘', '게임'], ['멋있는 가방 추천해줘', '가방'], ['인기있는 이어폰 추천해줘', '이어폰'], ['인기많은 이어폰 추천해줘', '이어폰'], ['잘나가는 이어폰 추천해줘', '이어폰'], ['잘팔리는 이어폰 추천해줘', '이어폰'],
        ['조그만 가습기 추천해줘', '조그만 가습기'], ['자그만 가습기 추천해줘', '자그만 가습기'], ['가습기는 뭐가 좋아?', '가습기'], ['커피는 뭐가 좋아?', '커피'], ['입생로랑 립스틱 추천해줘', '입생로랑 립스틱'], ['시세이도 선크림 추천해줘', '시세이도 선크림'], ['바이레도 향수 추천해줘', '바이레도 향수'],
        ['생로랑 지갑 추천해줘', '생로랑 지갑'], ['프랑프랑 접시 추천해줘', '프랑프랑 접시'], ['짐머만 전기난로 추천해줘', '짐머만 전기난로'], ['고강도 볼트 추천해줘', '고강도 볼트'], ['만원 지하철에서 쓸 이어폰 추천해줘', '만원 지하철 이어폰'], ['만원 버스에서 들을 이어폰', '만원 버스 들을 이어폰'],
        ['10만 유튜버 마이크 추천해줘', '유튜버 마이크'], ['1만 걸음 걷는 운동화', '걸음 걷는 운동화'], ['10만 구독자 마이크', '구독자 마이크'], ['5천 걸음 만보기', '5천 걸음 만보기'], ['3만원 사이즈 조절 반지', '사이즈 조절 반지', '0~33000'], ['2만원 사이즈 260 운동화', '사이즈 260 운동화', '0~22000'],
        ['5만원 사이즈별 정리함', '사이즈별 정리함', '0~55000'], ['3만원에서 5만원 사이 이어폰', '이어폰', '30000~50000'], ['800만 화소인 거 블랙박스', '800만화소 블랙박스'], ['800만 화소짜리 블랙박스 추천해줘', '800만화소 블랙박스'], ['16 기가 바이트 노트북 추천해줘', '16gb 노트북'],
        ['2테라바이트 외장하드', '2tb 외장하드'], ['500미리보다 큰 텀블러 추천해줘', '500ml 초과 텀블러'], ['500미리면 돼 텀블러', '500ml 텀블러'], ['3XL 사이즈 패딩 추천해줘', '3XL 패딩'], ['패딩 2XL사이즈로', '패딩 2XL'], ['SPF50+ 선크림 추천해줘', 'SPF50 선크림'],
        ['충전기 65W인 거', '충전기 65W'], ['모니터 144Hz짜리로 보여줘', '모니터 144Hz'], ['선크림 SPF50으로 추천해줘', '선크림 SPF50'], ['아이폰 17이 좋아', '아이폰 17'], ['65 W 충전기', '65W 충전기'], ['쌀 10kg짜리 있어?', '쌀 10kg'], ['냉장고 4도어로 보여줘', '냉장고 4도어'],
        ['건전지 AAA로', '건전지 AAA'], ['이어폰 블루투스 5.3인 거', '이어폰 블루투스 5.3'], ['보조배터리 20000mAh이면 좋겠어', '보조배터리 20000mAh'], ['텐트 4인용인 거', '텐트 4인용'], ['충전기 65W 정도', '충전기 65W'], ['SPF50 정도 선크림', 'SPF50 선크림'],
        ['HDMI 2.1 이상 케이블', 'HDMI 2.1 이상 케이블'], ['램 24기가짜리는?', '램 24gb'], ['27" 모니터', '27인치 모니터'], ['"아이폰 17" 케이스', '아이폰 17 케이스'], ['4 인용 식탁', '4인용 식탁'], ['아니 65W', '65W'], ['아 맞다 65W로', '65W'],
        ['그럼 갤럭시 버즈', '갤럭시 버즈'], ['XL로 보여줘', 'XL'], ['L사이즈 티셔츠 추천', 'L 티셔츠'], ['260 사이즈 운동화', '260 운동화'], ['운동화 260사이즈', '운동화 260'], ['발 260인데 운동화 추천해줘', '260 운동화'], ['패딩 100사이즈 추천해줘', '패딩 100'],
        ['66 사이즈 원피스', '66 원피스'], ['아이패드 에어 M2 S급', '아이패드 에어 M2 S급'], ['빅사이즈 티셔츠', '빅사이즈 티셔츠'], ['킹사이즈 이불', '킹사이즈 이불'], ['몸무게 80kg인데 튼튼한 의자 추천해줘', '튼튼한 의자'], ['키 180cm인데 이불 추천해줘', '이불'], ['키 180cm 책장', '키 180cm 책장'],
        ['강아지가 5kg인데 이동장 추천', '강아지 이동장'], ['고양이 7kg 이동장', '고양이 이동장'], ['100kg까지 견디는 사다리', '사다리'], ['175cm 70kg 남자 패딩', '175cm 70kg 남자 패딩'], ['책상 폭 120cm인데 모니터암 추천', '모니터암'],
        ['책상 폭 120cm인데 높이 조절되는 거', '책상 폭 120cm 높이 조절'], ['허리 34인치 청바지', '34인치 청바지'], ['허리 34인치 훌라후프', '허리 34인치 훌라후프'], ['발 270mm 운동화', '270mm 운동화'], ['10km 뛰는 러닝화 추천해줘', '10km 뛰는 러닝화'], ['신라면 40개로 보여줘', '신라면 40개'],
        ['에어팟 프로로 추천해줘', '에어팟 프로'], ['세탁기 고장나서 새로 사야 해', '세탁기'], ['이사가서 냉장고 필요해', '냉장고'], ['캠핑 갈 때 쓸 랜턴 추천해줘', '캠핑 랜턴'], ['부모님 드릴 안마의자 추천해줘', '부모님 안마의자'], ['전동 드릴 추천해줘', '전동 드릴'], ['새로 소주', '새로 소주'],
        ['새로 살 냉장고 추천해줘', '냉장고'], ['아이가 쓸 태블릿 추천해줘', '아이 태블릿'], ['노트북 시세', '노트북'], ['저도 가습기 추천해줘', '가습기'], ['시세이도는 얼마야', '시세이도'], ['입생로랑이랑 샤넬', '입생로랑 샤넬'], ['선반도 추천해줘', '선반'], ['쟁반도 추천해줘', '쟁반'], ['휴지도 추천해줘', '휴지'],
        ['벽지도 추천해줘', '벽지'], ['360도 회전 거치대', '360도 회전 거치대'], ['아이폰 17도 보여줘', '아이폰 17'], ['핫딜템 이어폰', '이어폰'], ['노트북 최저가 알려줘요', '노트북'], ['갤럭시 S25 얼마예요', '갤럭시 S25'], ['이어폰 뭐가 나아요', '이어폰'], ['냉장고 보여주시겠어요', '냉장고'],
        ['가습기 골라주세요', '가습기'], ['의자 추천 부탁드려요', '의자'], ['노트북 하나 사려구요', '노트북'], ['에어컨 살까 말까', '에어컨'], ['1200 원목 책상', '1200 원목 책상'], ['66 원피스', '66 원피스'], ['90 원형 러그', '90 원형 러그'], ['1만원권 봉투', '1만원권 봉투'],
        ['리뷰 1만개 넘는 가습기', '가습기'], ['후기 1만 개 이상인 이어폰', '이어폰'], ['2백만원 노트북', '노트북', '0~2200000'], ['한 5만원 가습기', '가습기', '0~57500'], ['딱 5만원 가습기', '가습기', '0~55000'], ['약 5만원 가습기', '가습기', '0~57500'],
        ['2만 이하 보조배터리', '보조배터리', '0~20000'], ['보조배터리 2만 이하', '보조배터리', '0~20000'], ['보조배터리 2만원', '보조배터리', '0~22000'], ['보조배터리 2만대', '보조배터리', '20000~29999'], ['3만 5천원 보조배터리', '보조배터리', '0~38500'],
        ['3만 장갑', '장갑', '0~33000'], ['3만 니트', '니트', '0~33000'], ['3만원 이하 2만 보조배터리', '20000mAh 보조배터리', '0~30000'], ['500만 화소 웹캠 5만원 이하', '500만화소 웹캠', '0~50000'], ['천 조각 이불', '천 조각 이불'], ['보조배터리 30000 이하', '보조배터리'],
        ['십만원대 가습기', '가습기', '100000~199999'], ['이삼만원대 가습기', '가습기', '20000~39999'], ['2,3만원 가습기', '가습기', '20000~30000'], ['7만원 넘게 주고 샀어', ''], ['30, 40대 남자 선물', '남자 선물'], ['2, 3인용 텐트', '2·3인용 텐트'],
        ['2만mAh 보조배터리', '20000mAh 보조배터리'], ['2만 보조배터리', '20000mAh 보조배터리'], ['2만암페어 보조배터리', '20000mAh 보조배터리'], ['이만 mAh 보조배터리', '20000mAh 보조배터리'], ['만mAh 보조배터리', '10000mAh 보조배터리'], ['1만5천 보조배터리', '15000mAh 보조배터리'],
        ['보조배터리 2만짜리', '보조배터리 20000mAh'], ['2.5만 보조배터리', '25000mAh 보조배터리'], ['4만 5천 mAh', '45000mAh'], ['2~3만mAh 보조배터리', '20000~30000mAh 보조배터리'], ['5천 루멘 랜턴', '5000루멘 랜턴'], ['3만 rpm 청소기', '30000RPM 청소기'],
        ['2만 파스칼 로봇청소기', '20000Pa 로봇청소기'], ['800만 화소 블랙박스', '800만화소 블랙박스'], ['4천만 화소 카메라', '4000만화소 카메라'], ['천 피스 퍼즐', '1000피스 퍼즐'], ['비타민C 1천mg', '비타민C 1000mg'], ['5만 시간 LED 전구', '50000시간 LED 전구'],
        ['백만 화소', '100만화소'], ['껌은 얼마야?', '껌'], ['껌을 추천해줘', '껌'], ['35만원대 가습기 추천해줘', '가습기', '350000~359999'], ['15만원대 공기청정기', '공기청정기', '150000~159999'], ['25만원대는 뭐가 좋아', '', '250000~259999'],
        ['5만원 이상 최대 10만원 가습기', '가습기', '50000~100000'], ['최소 5만원 이상 많아야 10만원 의자', '의자', '50000~100000'], ['2만~오만 사이 가습기', '가습기', '20000~50000'], ['3만오천원짜리 가습기', '가습기', '0~40250'], ['3만천원 가습기', '가습기', '0~34100'],
        ['만 보조배터리 추천해줘', '10000mAh 보조배터리'], ['만짜리 보조배터리 추천해줘', '10000mAh 보조배터리'], ['보조배터리 10000짜리', '보조배터리 10000mAh'], ['10000 파워뱅크', '10000mAh 파워뱅크'], ['노트북는 얼마야?', '노트북'], ['커봐야 27인치 모니터 추천해줘', '27인치 모니터'],
        ['아무리 커도 27인치 모니터 추천해줘', '27인치 모니터'], ['많아야 3개 컵 추천해줘', '3개 컵'], ['작아도 500ml 텀블러', '500ml 텀블러'], ['길어야 3m 케이블', '3m 케이블'], ['무거워도 1kg 노트북', '1kg 노트북'], ['비싸 봐야 5만원 가방', '가방', '0~55000'],
        ['최소한 27인치 모니터', '27인치 모니터'], ['최대한 싼 이어폰', '이어폰'], ['되도록 27인치 모니터', '27인치 모니터'], ['웬만하면 5만원 이하 가방', '가방', '0~50000'], ['기왕이면 삼성 이어폰', '삼성 이어폰'], ['딱 27인치 모니터', '27인치 모니터'], ['정확히 27인치 모니터', '27인치 모니터'],
        ['약 27인치 모니터', '27인치 모니터'], ['한 27인치 모니터', '27인치 모니터'], ['약 보관함 추천해줘', '약 보관함'], ['한 손 소화기', '한 손 소화기'], ['거의 새 노트북', '노트북'], ['넉넉하게 500ml 텀블러', '500ml 텀블러'], ['5~10kg 아령 추천해줘', '5~10kg 아령'],
        ['2~3인용 밥솥 추천해줘', '2~3인용 밥솥'], ['5cm ~ 10cm 매트', '5cm~10cm 매트'], ['6~12개월 장난감', '6~12개월 장난감'], ['가격 3~5만 사이 이어폰', '이어폰', '30000~50000'], ['5만원 이상 비싸도 8만원 키보드', '키보드', '50000~80000'],
        ['5만원 이상 비싸봐야 8만원 키보드', '키보드', '50000~80000'], ['5만원 이상 아무리 비싸도 8만원 키보드', '키보드', '50000~80000'], ['비싸도 8만원 키보드', '키보드', '0~80000'], ['5만원 이상은 비싸 키보드 추천', '키보드', '0~49999'],
        ['10만원 이상이면 비싸 가방', '가방', '0~99999'], ['10만원 이상이면 부담돼 가방 추천해줘', '가방', '0~99999'], ['10만원 이상이면 좋겠어 가방 추천해줘', '가방', '100000~0'], ['USB 4포트 허브 추천해줘', 'USB 4포트 허브'], ['LED 3단 스탠드 추천해줘', 'LED 3단 스탠드'],
        ['로지텍 G502 LIGHTSPEED 얼마야?', '로지텍 G502 LIGHTSPEED'], ['27인치 이상이면 좋겠어 모니터', '27인치 이상 모니터'], ['500ml 이하면 돼 텀블러', '500ml 이하 텀블러'], ['5만원 이내라면 다 좋아 이어폰', '이어폰', '0~50000'], ['5만원 이하라면 이어폰', '이어폰', '0~50000'],
        ['10만원까지라면 가방', '가방', '0~100000'], ['5만원이라면 이어폰', '이어폰', '0~55000'], ['신라면 추천해줘', '신라면'], ['만원 라면', '라면', '0~11000'], ['원면 이불', '원면 이불'], ['진라면 40개', '진라면 40개']
      ]) { const [a, b] = read(q); check(a === name && b === (won || '0~0'), `«${q}» 는 «${name}»${won ? ' · ' + won : ''} 이다`, [a, b]); }
      // 값을 말하는 말투 — 숫자로 적어도 한글로 적어도 같다
      const HAN = { 5: '오', 6: '육', 7: '칠' };
      for (const [say, won] of [
        ['7만원 넘게는 못 써', '0~70000'], ['7만원 넘기면 안 돼', '0~70000'], ['7만원 넘기지 말고', '0~70000'], ['7만원 안 넘기게', '0~70000'], ['7만원 넘지 않게', '0~70000'], ['7만원 안 넘는 걸로', '0~70000'], ['7만원 넘으면 안 돼', '0~70000'],
        ['7만원 넘는 건 싫어', '0~70000'], ['7만원 넘으면 부담돼', '0~70000'], ['7만원 넘어가면 못 사', '0~70000'], ['7만원까지밖에 못 써', '0~70000'], ['7만원밖에 없어', '0~77000'], ['7만원 이상은 못 내', '0~69999'], ['7만원 이상은 무리야', '0~69999'],
        ['7만원 이상은 안 돼', '0~69999'], ['7만원 이상은 부담스러워', '0~69999'], ['7만원 밑으로', '0~70000'], ['7만원 아래로만', '0~70000'], ['7만원 언더로', '0~70000'], ['7만원 안으로', '0~70000'], ['7만원 이내로', '0~70000'], ['7만원까지만', '0~70000'],
        ['7만원까지 가능', '0~70000'], ['7만원까지는 괜찮아', '0~70000'], ['최대 7만원', '0~70000'], ['많아도 7만원', '0~77000'], ['비싸도 7만원', '0~70000'], ['아무리 비싸도 7만원', '0~70000'], ['7만원보다 싼 거', '0~77000'], ['7만원보다 싸게', '0~77000'],
        ['7만원보다 비싸면 안 돼', '0~70000'], ['7만원보다 비싼 건 빼줘', '0~70000'], ['7만원 초과는 안 돼', '0~70000'], ['7만원 초과하면 안 돼', '0~70000'], ['7만원 이상으로', '70000~0'], ['7만원 넘는 걸로', '70000~0'], ['7만원은 넘는 걸로', '70000~0'],
        ['7만원 이상인 거', '70000~0'], ['최소 7만원', '70000~0'], ['적어도 7만원은 하는 거', '70000~0'], ['7만원보다 비싼 거', '70000~0'], ['7만원 이하는 싫어', '70000~0'], ['7만원 밑으로는 싫어', '70000~0'], ['7만원 이하는 빼줘', '70000~0'],
        ['7만원대로', '70000~79999'], ['7만원대', '70000~79999'], ['5만원에서 7만원 사이', '50000~70000'], ['5만원부터 7만원까지', '50000~70000'], ['5~7만원', '50000~70000'], ['5-7만원', '50000~70000'], ['5만원~7만원', '50000~70000'],
        ['5만~7만원', '50000~70000'], ['5에서 7만원', '50000~70000'], ['5만원 이상 7만원 이하', '50000~70000'], ['5만원에서 7만원대', '50000~79999'], ['6, 7만원 정도', '60000~70000'], ['6~7만원대', '60000~79999']
      ]) for (const s of [say, say.replace(/([567])(?=\s*(?:만|[~,\-에]))/g, (m, d) => HAN[d])]) { const got = read('가습기 ' + s); check(got[1] === won, `«가습기 ${s}» 의 예산은 ${won}`, got); }
      // [질문, 같은 것, 다른 것, 안 적힌 것] — 같은 것은 0, 다른 것은 2 이상, 안 적힌 것은 1 이하
      for (const [q, same, diff, none] of [
        ['65W 충전기', ['앤커 PD 고속 충전기 65W', '충전기 65와트'], ['앤커 PD 고속 충전기 45W', '충전기 20W'], ['앤커 고속 충전기']], ['144Hz 모니터', ['LG 27인치 모니터 144Hz', '삼성 모니터 144헤르츠'], ['LG 27인치 모니터 60Hz', '모니터 75Hz'], ['LG 27인치 모니터']],
        ['4구 멀티탭', ['현대 멀티탭 4구 1.5m', '멀티탭 4구'], ['현대 멀티탭 6구 1.5m', '멀티탭 2구'], ['현대 멀티탭']],
        ['20000mAh 보조배터리', ['앤커 보조배터리 20,000mAh', '삼성 보조배터리 20000 mAh', '유그린 보조배터리 2만mAh'], ['샤오미 보조배터리 10000mAh', '보조배터리 10,000mAh', '보조배터리 1만mAh'], ['아이리버 보조배터리 대용량']],
        ['2만 보조배터리', ['앤커 보조배터리 20,000mAh', '삼성 보조배터리 20000 mAh'], [], ['아이리버 보조배터리 대용량']], ['5000루멘 랜턴', ['LED 랜턴 5000루멘', 'LED 랜턴 5,000 루멘', 'LED 랜턴 5000lm'], ['LED 랜턴 1000루멘', '랜턴 1,000lm'], ['캠핑 랜턴']],
        ['1000피스 퍼즐', ['직소퍼즐 1000피스 명화', '직소퍼즐 1,000피스', '직소퍼즐 1000pcs'], ['직소퍼즐 500피스', '퍼즐 2000피스'], ['직소퍼즐 명화']],
        ['비타민D 5000IU', ['비타민D3 5000IU 120정', '비타민D 5,000IU'], ['비타민D3 1000IU 120정', '비타민D 2,000IU'], ['비타민D3 120정']], ['비타민C 1000mg', ['비타민C 1000mg 200정', '비타민C 1,000mg'], ['비타민C 500mg 200정'], ['비타민C 200정']],
        ['20000Pa 로봇청소기', ['드리미 로봇청소기 20,000Pa', '로보락 로봇청소기 20000Pa'], ['로봇청소기 8000Pa', '로봇청소기 6,000Pa'], ['로봇청소기 물걸레']], ['3m 케이블', ['HDMI 케이블 3m', 'C타입 케이블 3미터'], ['HDMI 케이블 1m', 'C타입 케이블 5m'], ['HDMI 케이블']],
        ['20평 공기청정기', ['위닉스 공기청정기 20평형', '공기청정기 20평'], ['위닉스 공기청정기 10평형'], ['위닉스 공기청정기']], ['8볼 아이언 풀세트', ['풀세트 8볼'], [], ['풀세트']], ['12볼트 배터리', ['자동차 배터리 12V', '배터리 12볼트'], ['배터리 24V'], ['자동차 배터리']],
        ['4K 모니터', ['LG 모니터 4K UHD', '모니터 UHD 4K'], [], ['LG 모니터']], ['2채널 블랙박스', ['파인뷰 블랙박스 2채널', '블랙박스 2ch'], ['파인뷰 블랙박스 1채널', '블랙박스 4채널'], ['파인뷰 블랙박스']], ['5단 우산', ['5단 우산 초경량'], ['3단 자동우산'], ['자동우산']],
        ['3단 책장', ['3단 책장 화이트'], ['5단 책장', '책장 2단'], ['책장 화이트']], ['7부 바지', ['남성 7부 바지'], ['남성 9부 바지', '5부 바지'], ['남성 바지']], ['260mm 운동화', ['나이키 운동화 260mm', '나이키 운동화 260'], ['나이키 운동화 270mm'], ['나이키 운동화']],
        ['100사이즈 패딩', ['남성 패딩 100', '남성 패딩 100사이즈'], ['남성 패딩 95'], ['남성 패딩']], ['3겹 휴지', ['두루마리 휴지 3겹 30롤'], ['두루마리 휴지 2겹 30롤'], ['두루마리 휴지 30롤']],
        ['12kg 세탁기', ['LG 통돌이 세탁기 12kg'], ['LG 통돌이 세탁기 18kg'], ['LG 통돌이 세탁기']], ['800만화소 웹캠', ['로지텍 웹캠 800만화소', '웹캠 800만 화소'], ['웹캠 200만화소'], ['로지텍 웹캠']],
        ['3000안시 빔프로젝터', ['빔프로젝터 3000안시', '빔프로젝터 3,000 ANSI'], ['빔프로젝터 500안시'], ['빔프로젝터']], ['SPF50 선크림', ['선크림 SPF50+ PA++++', '선크림 SPF 50'], ['선크림 SPF30'], ['선크림 50ml']],
        ['7세대 아이패드', ['애플 아이패드 7세대'], ['애플 아이패드 9세대'], ['애플 아이패드']], ['도수 5도 소주', ['소주 5도'], [], ['소주']], ['4단계 기저귀', ['하기스 기저귀 4단계', '하기스 기저귀 대형'], ['하기스 기저귀 3단계', '하기스 기저귀 특대형'], ['하기스 기저귀']],
        ['600L 냉장고', ['삼성 냉장고 600L', '냉장고 600리터'], ['삼성 냉장고 300L', '냉장고 870L'], ['삼성 냉장고']], ['1TB SSD', ['삼성 SSD 1TB', '삼성 SSD 1테라'], ['삼성 SSD 512GB', '삼성 SSD 2TB'], ['삼성 SSD']],
        ['SPF50 선크림', ['라운드랩 자작나무 수분 선크림 SPF50+ PA++++ 50ml', '닥터지 그린 마일드 업 선 플러스 SPF50+ PA++++', '선크림 SPF 50 60ml'], ['아이소이 선크림 SPF30 PA+++'], ['이니스프리 톤업 선크림 50ml']],
        ['spf50+ 선크림 추천해줘', ['라운드랩 자작나무 수분 선크림 SPF50+ PA++++ 50ml', '선크림 SPF 50 60ml'], ['아이소이 선크림 SPF30 PA+++'], ['이니스프리 톤업 선크림 50ml']],
        ['KF94 마스크', ['웰킵스 KF94 마스크 대형 50매', '에어퀸 KF-94 새부리형 마스크 100매'], ['블루나 KF80 마스크 50매'], []], ['비타민D3', ['나우푸드 비타민D3 5000IU 240정', '비타민 D-3 2000IU'], [], []],
        ['비타민B12', ['솔가 비타민B12 1000mcg', '비타민 B-12'], [], []], ['DDR5 램 16GB', ['삼성전자 DDR5 PC5-44800 16GB', 'SK하이닉스 DDR5 5600 16GB 메모리'], ['삼성전자 DDR4 PC4-25600 16GB'], []],
        ['HDMI 2.1 케이블', ['HDMI 2.1 케이블 8K 2m', '벨킨 HDMI2.1 케이블'], ['HDMI 2.0 케이블 2m'], ['HDMI 케이블 2m']], ['USB 3.0 허브', ['USB3.0 4포트 허브', 'USB 3.0 허브 4포트'], ['USB 2.0 허브 4포트'], ['C타입 멀티 허브']],
        ['IPX7 블루투스 스피커', ['JBL 플립6 IPX7 방수 블루투스 스피커', '방수 스피커 IPX7'], [], []], ['와이파이6 공유기', ['아이피타임 AX3000 와이파이6 공유기', 'TP-Link WiFi 6 공유기 AX55'], [], ['아이피타임 유무선 공유기 A2004']],
        ['wifi6 공유기', ['아이피타임 AX3000 와이파이6 공유기', 'TP-Link WiFi 6 공유기 AX55'], [], ['아이피타임 유무선 공유기 A2004']], ['C타입 충전기', ['앤커 C타입 충전기 65W', 'USB-C 고속 충전기'], [], []],
        ['PD 충전기', ['앤커 PD 충전기 65W', '초고속 PD3.0 충전기'], [], []], ['M.2 SSD 1TB', ['삼성 990 PRO M.2 NVMe SSD 1TB', 'WD M2 SSD 1TB'], [], ['삼성 870 EVO SATA SSD 1TB']],
        ['NVMe SSD 1TB', ['삼성 990 PRO M.2 NVMe SSD 1TB'], [], ['삼성 870 EVO SATA SSD 1TB']], ['AA 건전지', ['듀라셀 AA 건전지 40알', '에너자이저 AA 40개'], ['듀라셀 AAA 건전지 40알'], []],
        ['AAA 건전지', ['듀라셀 AAA 건전지 40알'], ['듀라셀 AA 건전지 40알'], []], ['A4 용지', ['더블에이 A4용지 80g 2500매', '밀크 A4 복사용지 500매'], ['더블에이 A3 용지 500매'], []],
        ['A4 복사용지 2500매', ['더블에이 A4용지 80g 2500매', '밀크 A4 복사용지 2500매'], ['더블에이 A3 용지 2500매'], []], ['H13 필터', ['샤오미 공기청정기 필터 H13 헤파', '위닉스 필터 H13'], [], []], ['LS 엘보 보호대', ['엘보 보호대'], [], []],
        ['E26 전구', ['LED 전구 E26 10W', '필립스 E26 LED 전구'], ['LED 전구 E14 5W'], []], ['CR2032 건전지', ['파나소닉 CR2032 5개', '맥셀 CR2032 리튬 건전지'], ['파나소닉 CR2025 5개'], []], ['18650 배터리', ['삼성 18650 배터리 35E'], [], []],
        ['1kg 덤벨', ['덤벨 1kg 2개'], ['덤벨 3kg'], []], ['3M 마스크', ['3M KF94 마스크 50매'], [], []], ['3M 귀마개', ['3M 귀마개 1100'], [], []], ['Q10 코엔자임', ['코엔자임Q10 100mg 60캡슐', '코큐텐 코엔자임 Q10'], [], []],
        ['오메가3', ['나우푸드 오메가3 1000mg 200정', '오메가 3 rTG'], [], []], ['F1 헬멧', ['F1 레이싱 헬멧'], [], []], ['4도어 냉장고', ['삼성 비스포크 냉장고 4도어 870L', 'LG 디오스 4도어'], ['LG 냉장고 2도어 300L'], ['삼성 냉장고 870L']],
        ['8핀 케이블', ['아이폰 8핀 케이블 1m', '라이트닝 8핀 충전 케이블'], ['24핀 C타입 케이블', '5핀 케이블'], ['충전 케이블']], ['87키 키보드', ['기계식 키보드 87키 텐키리스'], ['기계식 키보드 104키', '키보드 68키'], ['기계식 키보드']],
        ['14K 목걸이', ['14K 목걸이 여성', '14k골드 목걸이'], ['18K 목걸이 여성', '24K 순금 목걸이'], ['실버 목걸이']], ['5Ah 배터리', ['디월트 배터리 5Ah 18V', '배터리 5.0Ah'], ['디월트 배터리 2Ah'], ['디월트 배터리']],
        ['12V 100Ah 배터리', ['인산철 배터리 12V 100Ah'], ['인산철 배터리 12V 50Ah', '인산철 배터리 24V 100Ah'], ['인산철 배터리']]
      ]) {
        const M = CK.matcher(q, same.concat(diff, none), {}), r = t => M.of(t).rank, off = [...same.filter(t => r(t) !== 0), ...diff.filter(t => r(t) < 2), ...none.filter(t => r(t) > 1)];
        check(!off.length, `«${q}» 와 같은 것 · 다른 것 · 안 적힌 것을 가린다`, off);
      }
      // [질문, 등급들, 상품 이름 …] — 0 맞음 · 1 안 적힘 · 2 다름 · 3 다른 모델이나 물건
      for (const [q, want, ...titles] of [
        ['27인치 이상 모니터', '200', '모니터 24인치', '모니터 27인치', '모니터 32인치'], ['27인치 이하 모니터', '002', '모니터 24인치', '모니터 27인치', '모니터 32인치'], ['500ml 이상 텀블러', '200', '텀블러 350ml', '텀블러 500ml', '텀블러 900ml'],
        ['10kg 이상 덤벨', '200', '덤벨 5kg', '덤벨 10kg', '덤벨 20kg'], ['65W 이상 충전기', '200', '충전기 45W', '충전기 65W', '충전기 100W'], ['144Hz 이상 모니터', '200', '모니터 60Hz', '모니터 144Hz', '모니터 165Hz'],
        ['20000mAh 이상 보조배터리', '200', '보조배터리 10000mAh', '보조배터리 20000mAh', '보조배터리 30000mAh'], ['30팩 이상 물티슈', '20', '물티슈 100매 10팩', '물티슈 100매 30팩'], ['4인용 이상 텐트', '200', '텐트 2인용', '텐트 4인용', '텐트 6인용'],
        ['1TB 이상 외장하드', '200', '외장하드 500GB', '외장하드 1TB', '외장하드 2TB'], ['16GB 이상 노트북', '200', '노트북 8GB 256GB', '노트북 16GB 512GB', '노트북 32GB 1TB'], ['SPF50 이상 선크림', '20', '선크림 SPF30', '선크림 SPF50+'],
        ['300L 넘는 냉장고', '200', '냉장고 200L', '냉장고 330L', '냉장고 870L'], ['15인치 넘는 노트북', '20', '노트북 14인치', '노트북 16인치'], ['1kg 이하 노트북', '20', '노트북 1.3kg', '노트북 990g'], ['1kg 안 넘는 노트북', '20', '노트북 1.3kg', '노트북 990g'],
        ['최소 500ml 텀블러', '200', '텀블러 350ml', '텀블러 500ml', '텀블러 900ml'], ['20평 이상 공기청정기', '200', '공기청정기 10평', '공기청정기 20평', '공기청정기 34평'], ['5만 루멘 이상 랜턴', '20', '랜턴 1000루멘', '랜턴 60000루멘'],
        ['100W까지 되는 충전기', '20', '충전기 45W', '충전기 100W'], ['27인치 정도 모니터', '000', '모니터 24인치', '모니터 27인치', '모니터 32인치'], ['몸무게 80kg인데 튼튼한 의자 추천해줘', '000', '시디즈 의자 T50', '듀오백 의자 내하중 120kg', '의자 15kg'],
        ['80kg 버티는 캠핑의자 추천해줘', '011', '캠핑의자 내하중 120kg', '캠핑의자 2.5kg', '캠핑의자 접이식'], ['100kg까지 견디는 사다리', '011', '사다리 하중 150kg', '접이식 사다리 3단', '사다리 5kg'],
        ['키 180cm인데 이불 추천해줘', '000', '차렵이불 200x230cm', '이불 싱글 150x200', '극세사 이불'], ['키 160cm인데 자전거 추천해줘', '000', '자전거 26인치', '하이브리드 자전거 700C', '미니벨로 20인치'],
        ['몸무게 100키로 나가는데 안마의자 괜찮은 거', '00', '코지마 안마의자', '바디프랜드 안마의자 120kg'], ['허리 34인치 청바지 추천해줘', '021', '남성 청바지 34인치', '청바지 32인치', '일자 청바지'], ['발 270mm 운동화', '020', '나이키 운동화 270mm', '아디다스 운동화 260mm', '운동화 남성'],
        ['5kg 강아지 하네스', '000', '강아지 하네스 S 3~5kg', '하네스 M 5~10kg', '강아지 하네스'], ['강아지가 5키로인데 이동장 추천', '011', '강아지 이동장 7kg까지', '이동장 소형견', '애견 이동가방 1kg'],
        ['아기 10kg인데 기저귀 추천', '000', '하기스 기저귀 4단계 100매', '팸퍼스 기저귀 5단계', '기저귀 대형'], ['고양이 7kg 이동장 추천해줘', '000', '고양이 이동장 8kg까지', '이동장', '고양이 이동가방 1.2kg'], ['30kg 들어가는 쌀통', '021', '쌀통 30kg', '쌀통 10kg', '진공 쌀통'],
        ['세탁물 많아서 20kg 세탁기', '002', 'LG 세탁기 21kg', '삼성 세탁기 20kg', '세탁기 10kg'], ['10km 뛰는 러닝화 추천해줘', '00', '나이키 러닝화', '아식스 러닝화 10km'], ['10키로 마라톤 신발', '00', '마라톤화 나이키', '러닝화 아식스'],
        ['책상 폭 120cm인데 모니터암 추천', '000', '모니터암 싱글', '듀얼 모니터암 100cm', '모니터암 32인치'], ['차가 3m인데 세차 호스 추천', '00', '세차 호스 15m', '세차 호스 10m'], ['방이 10평인데 에어컨 추천해줘', '200', '벽걸이 에어컨 6평형', '에어컨 10평형', '스탠드 에어컨 17평'],
        ['나이키 운동화 260 추천해줘', '00320', '나이키 에어포스 1 07 화이트 CW2288-111', '나이키 코트 비전 로우 운동화', '아디다스 그랜드코트 운동화', '나이키 운동화 270mm', '나이키 에어맥스 270 블랙'],
        ['뉴발란스 530 250 있어?', '0302', '뉴발란스 530 스틸그레이 MR530SG', '뉴발란스 574 레거시', '뉴발란스 530 화이트 250mm', '뉴발란스 530 화이트 260mm'], ['뉴발란스 530 250 사이즈', '03', '뉴발란스 530 스틸그레이 MR530SG', '뉴발란스 574 레거시'],
        ['나이키 에어맥스 270 260', '03', '나이키 에어맥스 270 블랙', '나이키 에어맥스 90'], ['크록스 230 추천', '00', '크록스 바야밴드 클로그', '크록스 클래식 클로그 블랙'],
        ['노스페이스 눕시 패딩 100', '002', '노스페이스 1996 눕시 다운 자켓 블랙', '노스페이스 화이트라벨 눕시 온볼 자켓', '노스페이스 눕시 패딩 95'], ['노스페이스 패딩 XL', '020', '노스페이스 1996 눕시 다운 자켓 블랙', '노스페이스 화이트라벨 패딩 L', '노스페이스 패딩 M-3XL'],
        ['리바이스 501 청바지 32', '032', '리바이스 501 오리지널 청바지', '리바이스 511 슬림 청바지', '리바이스 501 청바지 34'], ['유니클로 히트텍 L', '03', '유니클로 히트텍 크루넥 T', '유니클로 에어리즘'],
        ['라지 사이즈 후드티', '002', '챔피온 리버스위브 후드티', '무신사 스탠다드 후드티 L', '커버낫 후드티 M'], ['XL 패딩 추천해줘', '002', '남성 롱패딩', '남성 패딩 XL', '남성 패딩 M'], ['66 원피스', '002', '여성 롱 원피스', '여성 원피스 66', '여성 원피스 55'],
        ['21호 쿠션 추천해줘', '0212', '클리오 킬커버 쿠션 21호', '헤라 블랙쿠션 23N1', '정샘물 스킨 누더 쿠션', '라네즈 네오쿠션 23호'], ['반지 12호', '2100', '실버 반지 10호', '14K 반지', '실버 반지 12호', '실버 반지 5-20호'],
        ['아기 내복 90', '020', '유아 순면 내복', '유아 내복 100', '유아 내복 80~120'], ['2025년형 에어컨 추천해줘', '201', '삼성 비스포크 무풍 에어컨 2023년형', 'LG 휘센 2025년형 에어컨', '캐리어 벽걸이 에어컨'],
        ['25년형 LG 그램', '201', 'LG그램 2024년형 16인치', 'LG전자 그램 2025 16인치', 'LG 그램 16인치 노트북'], ['1등급 냉장고 추천해줘', '021', '삼성 냉장고 1등급 300L', 'LG 냉장고 3등급 400L', '캐리어 냉장고 200L'],
        ['에너지효율 1등급 에어컨', '02', '삼성 에어컨 에너지효율 1등급', 'LG 에어컨 5등급'], ['4구 멀티탭', '200', '위너스 멀티탭 6구 3m', '대림 멀티탭 4구', '현대 4구 개별 멀티탭 1.5m'], ['3구 인덕션 추천해줘', '201', 'SK매직 1구 인덕션', '쿠쿠 3구 인덕션', '삼성 인덕션 빌트인'],
        ['36색 색연필', '201', '파버카스텔 색연필 24색', '문교 색연필 36색', '프리즈마 색연필'], ['8절 스케치북', '201', '스케치북 4절', '스케치북 8절 5권', '스케치북 A4'], ['6년근 홍삼 추천해줘', '021', '정관장 홍삼정 6년근', '4년근 홍삼 스틱', '홍삼 진액'],
        ['5m 줄자', '022', '코메론 줄자 5m', '타지마 줄자 3m', '줄자 7.5M'], ['3단 접이식 매트', '201', '접이식 매트 4단', '3단 접이식 매트리스', '접이식 매트'], ['5단 서랍장', '201', '서랍장 3단', '서랍장 5단', '수납 서랍장'],
        ['2층 침대', '001', '2층 침대 원목', '이층침대 철제', '싱글 침대'], ['100매 마스크', '201', 'KF94 마스크 50매', 'KF94 마스크 100매', 'KF94 마스크 대형'], ['KF80 마스크', '303', 'KF94 마스크 50매', 'KF80 마스크 100매', '덴탈 마스크'],
        ['1000W 믹서기', '021', '믹서기 1000W', '믹서기 600W', '믹서기 1.5L'], ['높이 100cm 책상', '022', '높이조절 책상 70~120cm', '책상 높이 72cm', '책상 60-80cm'], ['8kg 강아지 하네스 5kg 이상', '0', '하네스 M 5~10kg'],
        ['100cm 이상 선반', '02', '조절 선반 80~120cm', '선반 60~90cm'], ['8GB 램', '20', '노트북 i5-16GB 램', '램 8GB'], ['4인용 텐트', '020', '텐트 3~4인용', '텐트 1~2인용', '텐트 4-5인용'],
        ['75인치 TV 벽걸이 브라켓', '02', '벽걸이 브라켓 55~85인치', '벽걸이 브라켓 32~55인치'], ['따뜻한 이불', '00', '따뜻한 이불 1개', '코멧 이불'], ['편한 컵', '00', '편한 컵 1개', '코멧 컵'], ['안순한 의자', '00', '안순한 의자 1개', '코멧 의자'],
        ['실용적인 가방', '00', '실용적인 가방 1개', '코멧 가방'], ['가벼운 베개', '00', '가벼운 베개 1개', '코멧 베개'], ['귀여운 슬리퍼', '00', '귀여운 슬리퍼 1개', '코멧 슬리퍼'], ['부드러운 이불', '00', '부드러운 이불 1개', '코멧 이불'], ['고급스러운 컵', '00', '고급스러운 컵 1개', '코멧 컵'],
        ['새로운 의자', '00', '새로운 의자 1개', '코멧 의자'], ['매운 가방', '00', '매운 가방 1개', '코멧 가방'], ['발볼넓은 베개', '00', '발볼넓은 베개 1개', '코멧 베개'], ['얇은 슬리퍼', '00', '얇은 슬리퍼 1개', '코멧 슬리퍼'], ['구운 이불', '00', '구운 이불 1개', '코멧 이불'],
        ['예쁜 컵', '00', '예쁜 컵 1개', '코멧 컵'], ['값싼 의자', '00', '값싼 의자 1개', '코멧 의자'], ['큰 가방', '00', '큰 가방 1개', '코멧 가방'], ['커다란 베개', '00', '커다란 베개 1개', '코멧 베개'], ['조그만 슬리퍼', '00', '조그만 슬리퍼 1개', '코멧 슬리퍼'],
        ['노란 이불', '01', '노란 이불 1개', '코멧 이불'], ['파란 컵', '01', '파란 컵 1개', '코멧 컵'], ['하얀 의자', '01', '하얀 의자 1개', '코멧 의자'], ['까만 가방', '00', '까만 가방 1개', '코멧 가방'], ['네모난 베개', '00', '네모난 베개 1개', '코멧 베개'],
        ['둥근 슬리퍼', '00', '둥근 슬리퍼 1개', '코멧 슬리퍼'], ['빠른 이불', '00', '빠른 이불 1개', '코멧 이불'], ['빨간 컵', '01', '빨간 컵 1개', '코멧 컵'], ['멋진 의자', '00', '멋진 의자 1개', '코멧 의자'], ['자연스런 가방', '00', '자연스런 가방 1개', '코멧 가방'],
        ['세련된 베개', '00', '세련된 베개 1개', '코멧 베개'], ['만든 슬리퍼', '00', '만든 슬리퍼 1개', '코멧 슬리퍼'], ['말린 이불', '00', '말린 이불 1개', '코멧 이불'], ['예쁘고 싼 컵', '00', '예쁘고 싼 컵 1개', '코멧 컵'], ['가볍고 튼튼한 의자', '00', '가볍고 튼튼한 의자 1개', '코멧 의자'],
        ['튼튼하고 가벼운 가방', '00', '튼튼하고 가벼운 가방 1개', '코멧 가방'], ['선물하기 좋은 베개', '00', '선물하기 좋은 베개 1개', '코멧 베개'], ['왼손으로 쓰는 슬리퍼', '00', '왼손으로 쓰는 슬리퍼 1개', '코멧 슬리퍼'], ['집에서 쓰는 이불', '00', '집에서 쓰는 이불 1개', '코멧 이불'],
        ['허리에 좋은 컵', '00', '허리에 좋은 컵 1개', '코멧 컵'], ['키가 커지는 의자', '00', '키가 커지는 의자 1개', '코멧 의자'], ['미끄러지지 않는 가방', '00', '미끄러지지 않는 가방 1개', '코멧 가방'], ['친환경 베개', '00', '친환경 베개 1개', '코멧 베개'],
        ['브랜드 슬리퍼', '00', '브랜드 슬리퍼 1개', '코멧 슬리퍼'], ['무지 이불', '00', '무지 이불 1개', '코멧 이불'], ['빈티지 컵', '00', '빈티지 컵 1개', '코멧 컵'], ['북유럽 의자', '00', '북유럽 의자 1개', '코멧 의자'], ['명품 가방', '00', '명품 가방 1개', '코멧 가방'],
        ['핸드메이드 베개', '00', '핸드메이드 베개 1개', '코멧 베개'], ['감성 슬리퍼', '00', '감성 슬리퍼 1개', '코멧 슬리퍼'], ['독일 이불', '00', '독일 이불 1개', '코멧 이불'], ['일본 컵', '00', '일본 컵 1개', '코멧 컵'], ['미국 의자', '00', '미국 의자 1개', '코멧 의자'],
        ['혼자 쓰는 가방', '00', '혼자 쓰는 가방 1개', '코멧 가방'], ['매일 쓰는 베개', '00', '매일 쓰는 베개 1개', '코멧 베개'], ['왼손 슬리퍼', '00', '왼손 슬리퍼 1개', '코멧 슬리퍼'], ['공부할 때 쓰는 이불', '00', '공부할 때 쓰는 이불 1개', '코멧 이불'],
        ['조절되는 컵', '00', '조절되는 컵 1개', '코멧 컵'], ['가게에서 쓰는 의자', '00', '가게에서 쓰는 의자 1개', '코멧 의자'], ['이름 있는 가방', '00', '이름 있는 가방 1개', '코멧 가방'], ['촉촉한 베개', '00', '촉촉한 베개 1개', '코멧 베개'],
        ['대리석 슬리퍼', '00', '대리석 슬리퍼 1개', '코멧 슬리퍼'], ['투명 이불', '00', '투명 이불 1개', '코멧 이불'], ['강력 컵', '00', '강력 컵 1개', '코멧 컵'], ['맥세이프 의자', '00', '맥세이프 의자 1개', '코멧 의자'], ['동물복지 가방', '00', '동물복지 가방 1개', '코멧 가방'],
        ['티타늄 베개', '00', '티타늄 베개 1개', '코멧 베개'], ['숙면 슬리퍼', '00', '숙면 슬리퍼 1개', '코멧 슬리퍼'], ['남편 이불', '00', '남편 이불 1개', '코멧 이불'], ['타원형 컵', '00', '타원형 컵 1개', '코멧 컵'], ['음성인식 의자', '00', '음성인식 의자 1개', '코멧 의자'],
        ['고정식 가방', '00', '고정식 가방 1개', '코멧 가방'], ['수험생용 베개', '00', '수험생용 베개 1개', '코멧 베개'], ['평생 슬리퍼', '00', '평생 슬리퍼 1개', '코멧 슬리퍼'], ['유기자차 이불', '01', '유기자차 이불 1개', '코멧 이불'], ['휴다온 폼롤러', '03', '휴다온 폼롤러 90cm', '코멧 폼롤러'],
        ['탐사 물티슈', '03', '탐사 물티슈 100매', '코멧 물티슈 100매'], ['버티컬 마우스', '01', '버티컬 무선 마우스 인체공학', '로지텍 무선 마우스 M331'], ['요가 노트북', '03', '레노버 요가 슬림 7 노트북', 'LG 그램 노트북'], ['청소하기 쉬운 가습기', '00', '청소가 쉬운 가습기', '오아 가습기'],
        ['C타입 케이블', '2021', '라이트닝 케이블 1m', 'USB-C 케이블 1m', '마이크로 5핀 케이블', '고속 충전 케이블'], ['라이트닝 케이블', '020', '아이폰 8핀 케이블', 'C타입 케이블', '라이트닝 케이블'], ['5핀 케이블', '02', '마이크로 USB 케이블', 'C타입 케이블'],
        ['M.2 SSD', '010', '삼성 990 PRO NVMe SSD', '삼성 870 EVO SATA SSD', 'WD M.2 SSD'], ['HDMI 2m 케이블', '020', 'HDMI 케이블 2m', 'HDMI 케이블 5m', 'HDMI 2.1 케이블 2m'], ['HDMI 4K 케이블', '01', 'HDMI 케이블 4K 2m', 'HDMI 케이블 2m'],
        ['USB 4포트 허브', '020', 'USB 허브 4포트', 'USB 허브 7포트', 'USB 3.0 허브 4포트'], ['HDMI 2.1 케이블', '021', 'HDMI2.1 케이블 8K', 'HDMI 2.0 케이블', 'HDMI 케이블 2m'], ['30팩 이상 물티슈', '200', '물티슈 100매 10팩', '물티슈 100매 40팩', '물티슈 100매'],
        ['10개 이하 물티슈', '20', '물티슈 100매 20개', '물티슈 100매 6개'], ['60cm 이하 선반', '0202', '선반 50~90cm', '선반 80cm', '선반 60~90cm', '선반 70~120cm'], ['생수 500ml 이상', '200', '생수 300ml 20병', '생수 500ml 20병', '생수 2L 6병'],
        ['생수 2L 이상', '20', '생수 500ml 20병', '생수 2L 6병'], ['쌀 10kg 이상', '020', '쌀 5kg 2포', '쌀 4kg', '쌀 10kg'], ['2테라바이트 외장하드', '200', '외장하드 1TB', '외장하드 2TB', '외장하드 2테라'],
        ['쌀 10kg', '022', '이천쌀 10키로', '이천쌀 4키로', '이천쌀 20kg'], ['화장지 27m', '00', '화장지 27미터 30롤', '화장지 25미터 30롤'], ['27인치보다 큰 모니터', '20', '모니터 24인치', '모니터 32인치'], ['5인보다 큰 텐트', '20', '텐트 4인용', '텐트 6인용'],
        ['텀블러 1180ml', '02', '스탠리 텀블러 1,180ml, 크림', '스탠리 텀블러 887ml, 크림'], ['SPF50 선크림', '002', '닥터지 선크림 SPF50+ PA++++', '닥터지 선 플러스 SPF50+', '아이소이 선크림 SPF30 PA+++'], ['3~4kg 덤벨', '002', '덤벨 3kg', '덤벨 4kg', '덤벨 10kg'],
        ['27~32인치 모니터', '2002', '모니터 24인치', '모니터 27인치', '모니터 32인치', '모니터 49인치'], ['3XL 티셔츠', '020', '티셔츠 3XL', '티셔츠 XL', '티셔츠 남성'], ['66 원피스', '220', '여성 원피스 55', '여성 원피스 77', '여성 원피스 M'],
        ['패딩 M', '220', '남성 패딩 L', '남성 패딩 XL', '남성 패딩 100'], ['패딩 95', '222', '남성 패딩 100', '남성 패딩 105', '남성 패딩 90'], ['운동화 250', '22', '나이키 운동화 260mm', '나이키 운동화 275mm'],
        ['5단계 기저귀', '20', '하기스 기저귀 4단계', '하기스 기저귀 5단계'], ['800만화소 블랙박스', '02', '블랙박스 800만 화소', '블랙박스 200만 화소'], ['10000Pa 로봇청소기', '20', '로봇청소기 6000Pa', '로봇청소기 10,000Pa'],
        ['로봇청소기 10000Pa 이상', '20', '로봇청소기 6000Pa', '로봇청소기 20,000Pa'], ['HDMI 2포트 분배기', '021', 'HDMI 분배기 2포트', 'HDMI 2.0 분배기 4포트', 'HDMI 분배기'], ['HDMI 3m 케이블', '021', 'HDMI 2.1 케이블 3m', 'HDMI 2.0 케이블 2m', 'HDMI 케이블'],
        ['USB 3m 연장선', '021', 'USB 연장선 3m', 'USB 2.0 연장선 5m', 'USB 3.0 연장선'], ['LED 3단 스탠드', '01', '필립스 LED 스탠드 3단', '필립스 LED 스탠드'], ['LED 300루멘 랜턴', '021', 'LED 랜턴 300루멘', 'LED 랜턴 1000루멘', 'LED 랜턴'],
        ['CCTV 2채널', '021', '이지비즈 CCTV 2채널', '이지비즈 CCTV 4채널', '이지비즈 CCTV'], ['PVC 4단 선반', '01', 'PVC 선반 4단', 'PVC 선반'], ['LED 3색 조명', '01', 'LED 조명 3색', 'LED 조명'], ['USB 3in1 케이블', '01', 'USB 케이블 3in1', 'USB 케이블'],
        ['로지텍 G502 LIGHTSPEED', '03', '로지텍 G502 LIGHTSPEED 무선 마우스', '로지텍 G304 LIGHTSPEED 무선 마우스'], ['갤럭시 S25 Grey', '03', '삼성 갤럭시 S25 그레이', '삼성 갤럭시 S24 그레이'],
        ['RTX 4070도 있어?', '03', '갤럭시 RTX 4070 그래픽카드', 'RTX 4060 그래픽카드'], ['3포트 충전기', '02100', '65W 3포트 충전기', '65W 1포트 충전기', '65W 충전기', '65W 3포트 GaN 충전기 (C 2포트 + A 1포트)', '충전기 3구 65W'],
        ['5중날 면도기', '0221', '질레트 면도기 5중날', '질레트 면도기 3중날', '도루코 면도기 6중날', '질레트 면도기'], ['3날 면도기', '02', '도루코 3중날 면도기', '도루코 6중날 면도기'], ['통5중 냄비', '0211', '통5중 냄비', '통3중 냄비', '냄비', '냄비 5중 코팅'],
        ['통3중 프라이팬', '021', '스텐 통 3중 프라이팬', '통5중 프라이팬', '5중 코팅 프라이팬'], ['10칸 정리함', '021', '정리함 10칸', '정리함 6칸', '정리함'], ['4칸 도시락', '02', '도시락 4칸', '도시락 3칸'],
        ['냄비 3종 세트', '0210', '냄비 3종 세트', '냄비 5종 세트', '냄비 세트', '냄비세트 3종'], ['3축 짐벌', '02', '짐벌 3축', '짐벌 2축'], ['20배 줌 카메라', '02', '카메라 20배 줌', '카메라 40배 줌'], ['10배 확대 거울', '02', '확대거울 10배', '확대거울 5배'],
        ['8배 쌍안경', '020', '니콘 쌍안경 8x42', '니콘 쌍안경 10x25', '니콘 쌍안경 8배율'], ['3종류 사료', '0', '사료 3종'], ['전기 포트 1.7L', '02', '전기포트 1.7L', '전기포트 1.0L'], ['트랙볼 마우스', '01', '로지텍 트랙볼 마우스', '로지텍 무선 마우스'],
        ['버티컬 블라인드', '01', '한샘 버티컬 블라인드', '한샘 콤비 블라인드'], ['말하는 인형', '00', '말하는 인형', '코멧 인형'], ['땀나는 신발', '00', '땀나는 신발', '코멧 신발'], ['1.5kg 안 넘는 노트북', '021', 'LG 그램 980g', '삼성 노트북 1.8kg', '노트북'],
        ['1.5kg을 넘지 않는 노트북', '02', 'LG 그램 980g', '삼성 노트북 1.8kg'], ['27인치 정도 모니터', '0002', '모니터 32인치', '모니터 27인치', '모니터 24인치', '모니터 43인치'], ['27인치쯤 되는 모니터', '02', '모니터 32인치', '모니터 43인치'],
        ['500ml 내외 텀블러', '002', '텀블러 473ml', '텀블러 590ml', '텀블러 900ml'], ['20W 정도 충전기', '000', '충전기 15W', '충전기 25W', '충전기 45W'], ['100~200W 충전기', '00', '충전기 140W', '충전기 45W'],
        ['10~5kg 아령', '0002', '아령 7kg', '아령 10kg', '아령 5kg', '아령 15kg'], ['3cm~5kg 매트', '00', '매트 3cm', '매트 5kg'], ['작아도 500ml 텀블러', '20', '텀블러 300ml', '텀블러 590ml'],
        ['무거워도 1kg 노트북', '20', '삼성 노트북 1.8kg', 'LG 그램 노트북 980g'], ['길어도 3m 케이블', '20', 'HDMI 케이블 5m', 'HDMI 케이블 2m'], ['가벼워도 5kg 아령', '20', '아령 3kg', '아령 7kg'], ['비싸도 27인치 모니터', '02', '모니터 27인치', '모니터 32인치'],
        ['애플워치', '0033', 'Apple 애플워치 시리즈 12', '애플워치 SE3 40mm', '샤오미 스마트 워치', '갤럭시 워치8'], ['스텐드 에어컨', '021', '삼성 스탠드 에어컨', 'LG 벽걸이 에어컨', '에어컨'], ['원터치 텐트', '000', '원터치 텐트', '코베아 텐트 4인용', '캠핑 텐트'],
        ['빼빼로데이 초콜릿', '03', '빼빼로데이 초콜릿 선물', '길리안 초콜릿'], ['많은 땅콩', '00', '많은 땅콩 1개', '코멧 땅콩'], ['볶은 땅콩', '00', '볶은 땅콩 1kg', '코멧 땅콩'], ['안짠 과자', '00', '안짠 과자 1개', '오리온 과자'], ['밖에서 의자', '00', '밖에서 의자 1개', '코멧 의자'],
        ['몸을 의자', '00', '몸을 의자 1개', '코멧 의자'], ['오로라 땅콩', '013', '오로라 땅콩 1kg', '땅콩 세트', '코멧 땅콩'], ['3in1 충전기', '021', '3in1 무선 충전기', '2in1 충전기', '무선 충전기'], ['냄새를 잡는 방향제', '00', '냄새를 잡는 방향제', '코멧 방향제'],
        ['책상 의자 세트', '00', '한샘 책상 의자 세트', '시디즈 의자'], ['의자', '0300', '책상 의자 세트', '캠핑의자 야전침대 실리콘 발캡 세트', '의자 쿠션 포함 세트', '코멧 의자'], ['샴푸', '30', '강아지 샴푸 500ml', '려 샴푸 500ml'],
        ['강아지 샴푸', '010', '강아지 샴푸 500ml', '려 샴푸 500ml', '오션 펫 샴푸'], ['고양이 간식', '01', '챠오 츄르 고양이 간식', '오리온 초코파이'], ['우리 강아지 쓸 샴푸', '0', '강아지 샴푸 500ml'], ['린스', '30', '식기세척기 린스 750ml', '려 린스 500ml'],
        ['식기세척기 린스', '0', '식기세척기 린스 750ml'], ['자전거', '003', '삼천리 자전거 헬멧 증정', '자전거 헬멧 포함 세트', '자전거 헬멧'], ['제습기', '03', '신일 저소음 습기 제거 기계', '옷장 습기 제거 염화칼슘'], ['마사지건', '03', '코멧 마사지건', '코멧 안마의자'],
        ['라면', '033', '농심 신라면 40봉', '농심 포테이토칩 과자', '라면 냄비'], ['운동화', '00', '나이키 운동화 끈 증정', '나이키 에어맥스 270'], ['킥보드', '30', '아동용 덕 상하의 세트', '룰루온 미니 킥보드'],
        ['5핀 케이블', '22001', 'C타입 케이블', '라이트닝 케이블', '마이크로 5핀 케이블', '마이크로 USB 케이블', '고속 충전 케이블'], ['8핀 충전기', '02', '아이폰 라이트닝 충전기', 'C타입 충전기'], ['24핀 메인보드 케이블', '02', 'ATX 24핀 케이블', '8핀 케이블'],
        ['4핀 쿨러', '20', '쿨러 3핀', '쿨러 4핀'], ['8핀 카드리더기', '201', 'C타입 카드리더기', '아이폰 라이트닝 카드리더기', '카드리더기'], ['8핀 이어폰', '201', 'C타입 이어폰', '애플 이어팟 라이트닝', '이어폰'], ['5핀 선풍기', '201', 'C타입 선풍기', '휴대용 선풍기 마이크로 5핀', '휴대용 선풍기'],
        ['갤럭시 S25', '00', '5,000mAh 배터리 갤럭시 S25', '갤럭시 S25 256GB'], ['통돌이 세탁기', '021', 'LG 통돌이 세탁기 15kg', '마이디어 드럼 세탁기 12kg', 'LG 트롬 세탁기 24kg'], ['드럼 세탁기', '20', 'LG 통돌이 세탁기 15kg', '마이디어 드럼 세탁기 12kg'],
        ['세탁기 통돌이', '02', 'LG 통돌이 세탁기 15kg', '마이디어 드럼 세탁기 12kg'], ['창문형 에어컨', '02221', '파세코 창문형 에어컨', '삼성 벽걸이 에어컨', 'LG 스탠드 에어컨', '캐리어 이동식 에어컨', 'LG 휘센 2in1 에어컨'],
        ['스탠드 에어컨', '002', 'LG 휘센 스텐드형 에어컨', 'LG 스탠드 에어컨', '삼성 벽걸이 에어컨'], ['이동식 에어컨', '02', '캐리어 이동식 에어컨', '파세코 창문형 에어컨'], ['레이저 프린터', '021', '브라더 흑백 레이저 프린터', '캐논 잉크젯 복합기', 'HP 프린터'],
        ['잉크젯 프린터', '02', '캐논 무한잉크 복합기', '삼성 흑백 레이저 프린터'], ['긴팔 티셔츠', '021', '남자 긴팔 티셔츠', '남자 반팔 티셔츠', '남자 티셔츠'], ['반팔 티셔츠', '20', '남자 긴소매 티셔츠', '남자 반소매 티셔츠'], ['좌식 책상', '02', '좌식 책상', '입식 책상 1200'],
        ['입식 책상', '02', '스탠딩 입식 책상', '좌식 책상'], ['겨울 이불', '0211', '극세사 이불 퀸', '여름 냉감 이불 퀸', '사계절 차렵이불', '이불 퀸'], ['여름 이불', '2001', '극세사 겨울 이불', '냉감 이불', '인견 이불', '차렵이불'], ['겨울 패딩', '03', '노스페이스 롱패딩', '여름 패딩 조끼'],
        ['여름 샌들', '0', '크록스 샌들'], ['기모 바지', '021', '남자 기모 바지', '남자 여름 바지', '남자 바지'], ['무선 마우스', '0201', '로지텍 무선 마우스', '로지텍 유선 마우스', '로지텍 블루투스 마우스', '로지텍 마우스 G402'],
        ['유선 마우스', '03001', '로지텍 유선 마우스', '로지텍 무선 마우스 USB 수신기', '로지텍 USB 마우스', '로지텍 유무선 마우스', '로지텍 마우스'], ['유선 이어폰', '20', '소니 블루투스 이어폰', '소니 유선 이어폰 3.5mm'],
        ['유기자차 선크림', '0221', '유기자차 선크림 50ml', '무기자차 선크림 50ml', '혼합자차 선크림', '선크림 50ml'], ['선크림 유기자차', '02', '유기자차 선크림 50ml', '무기자차 선크림 50ml'], ['혼합자차 선크림', '02', '혼합자차 선크림', '무기자차 선크림']
      ]) { const M = CK.matcher(C.tidyAsk(q), titles, {}), got = titles.map(t => M.of(t).rank).join(''); check(got === want, `«${q}» 에 맞는 것을 가린다 (${want})`, got); }
      // 물건의 갈래 — 이름에 그 물건이 적힌 것은 두고, 다른 물건이나 딸린 물건은 거른다 [찾는 말, 다른 물건]
      for (const [q, other] of [
        ['신발', '청바지'], ['축구화', '등산화'], ['등산화', '골프화'], ['골프화', '운동화'], ['운동화', '슬리퍼'], ['슬리퍼', '샌들'], ['샌들', '구두'], ['구두', '부츠'], ['부츠', '청바지'], ['청바지', '슬랙스'], ['슬랙스', '티셔츠'], ['티셔츠', '블라우스'], ['맨투맨', '후드티'],
        ['후드티', '블라우스'], ['블라우스', '원피스'], ['원피스', '스커트'], ['스커트', '패딩'], ['패딩', '코트'], ['코트', '바람막이'], ['바람막이', '조끼'], ['자켓', '조끼'], ['조끼', '니트'], ['니트', '상하의'], ['상하의', '수영복'], ['수영복', '양말'], ['양말', '장갑'],
        ['장갑', '목도리'], ['목도리', '벨트'], ['벨트', '지갑'], ['지갑', '백팩'], ['백팩', '크로스 백'], ['크로스 백', '토트 백'], ['토트 백', '캐리어'], ['캐리어', '가방'], ['가방', '압력솥'], ['압력솥', '밥솥'], ['밥솥', '냄비'], ['냄비', '프라이 팬'], ['프라이 팬', '뒤집개'],
        ['뒤집개', '전기 포트'], ['전기 포트', '에어 프라이어'], ['에어 프라이어', '전자 레인지'], ['전자 레인지', '오븐'], ['오븐', '그릴'], ['그릴', '커피 머신'], ['커피 머신', '그라인더'], ['그라인더', '텀블러'], ['텀블러', '도시락'], ['보온병', '도시락'], ['도시락', '로봇 청소기'],
        ['로봇 청소기', '무선 청소기'], ['무선 청소기', '서큘레이터'], ['서큘레이터', '온풍기'], ['선풍기', '온풍기'], ['온풍기', '냉풍기'], ['냉풍기', '방향제'], ['방향제', '에어컨'], ['에어컨', '제습제'], ['제습제', '제습기'], ['제습기', '공기 청정기'], ['공기 청정기', '식기 세척기'],
        ['식기 세척기', '식품 건조기'], ['식품 건조기', '온수 매트'], ['건조대', '건조기'], ['건조기', '온수 매트'], ['온수 매트', '전기 장판'], ['전기 장판', '전기 방석'], ['전기 방석', '안마 의자'], ['안마 의자', '마사지 건'], ['마사지 볼', '마사지기'], ['마사지기', '폼 롤러'],
        ['폼 롤러', '요가 매트'], ['요가 매트', '담요'], ['담요', '이불'], ['이불', '베개'], ['베개', '쿠션'], ['쿠션', '토퍼'], ['토퍼', '매트리스'], ['매트리스', '협탁'], ['협탁', '침대'], ['침대', '소파'], ['소파', '의자'], ['의자', '책상'], ['책상', '식탁'], ['식탁', '블라인드'],
        ['블라인드', '커튼'], ['커튼', '러그'], ['러그', '행주'], ['행주', '수건'], ['수건', '우비'], ['우비', '양산'], ['양산', '우산'], ['우산', '물 티슈'], ['물 티슈', '키친 타월'], ['키친 타월', '휴지통'], ['휴지통', '휴지'], ['휴지', '기저귀'], ['기저귀', '분유'],
        ['분유', '섬유 유연제'], ['섬유 유연제', '세정제'], ['세정제', '세제'], ['세제', '칫솔'], ['칫솔', '치약'], ['치약', '샴푸'], ['샴푸', '린스'], ['린스', '토너 패드'], ['토너 패드', '립 밤'], ['토너', '립 밤'], ['립 밤', '틴트'], ['틴트', '아이 섀도'], ['아이 섀도', '립스틱'],
        ['립스틱', '디퓨저'], ['디퓨저', '캔들'], ['캔들', '향수'], ['향수', '오메가'], ['오메가', '유산균'], ['유산균', '마그네슘'], ['마그네슘', '루테인'], ['루테인', '콜라겐'], ['콜라겐', '비타민'], ['비타민', '초콜릿'], ['초콜릿', '과자'], ['과자', '녹차'], ['녹차', '커피'],
        ['커피', '탄산수'], ['탄산수', '이온 음료'], ['이온 음료', '생수'], ['생수', '두유'], ['두유', '치즈'], ['치즈', '우유'], ['우유', '카시트'], ['카시트', '유모차'], ['유모차', '킥보드'], ['킥보드', '헬멧'], ['헬멧', '자전거'], ['자전거', '인형'], ['인형', '타프'],
        ['타프', '침낭'], ['침낭', '텐트'], ['텐트', '케틀벨'], ['케틀벨', '바벨'], ['바벨', '덤벨'], ['덤벨', '계산기'], ['계산기', '시계'], ['시계', '신발'], ['자전거', '자전거 헬멧'], ['침대', '침대 협탁'], ['이불', '이불 압축 팩'], ['베개', '베개 커버'], ['매트리스', '매트리스 커버'],
        ['소파', '소파 커버'], ['의자', '의자 쿠션'], ['책상', '책상 매트'], ['모니터', '모니터 암'], ['마우스', '마우스 패드'], ['키보드', '키보드 덮개'], ['우유', '우유 거품'], ['쌀', '쌀 통'], ['휴지', '휴지 통'], ['물 티슈', '물 티슈 캡'], ['생수', '생수 디스펜서'], ['라면', '라면 냄비'],
        ['분유', '분유 포트'], ['기저귀', '기저귀 가방'], ['치약', '치약 짜개'], ['칫솔', '칫솔 꽂이'], ['수건', '수건 걸이'], ['우산', '우산 꽂이'], ['커튼', '커튼 봉'], ['텐트', '텐트 팩'], ['카시트', '카시트 보호'], ['유모차', '유모차 커버'], ['냄비', '냄비 받침'],
        ['프라이팬', '프라이팬 정리'], ['텀블러', '텀블러 뚜껑'], ['운동화', '운동화 끈'], ['가방', '가방 끈'], ['지갑', '지갑 체인'], ['덤벨', '덤벨 거치'], ['원피스', '원피스 수영복'], ['패딩', '패딩 바지'], ['샴푸', '샴푸 브러'], ['식기 세척기', '식기 세척기 바구니'], ['시계', '시계 보관'],
        ['향수', '향수 공병']
      ]) { const M = CK.matcher(q, [`코멧 ${q} 1개`, `코멧 ${other} 1개`], { heard: q }), got = [`코멧 ${q} 1개`, `코멧 ${other} 1개`].map(t => M.of(t).rank); check(got[0] < 2 && got[1] === 3, `«${q}» 를 찾는데 «${other}» 는 다른 물건이다`, got); }
      // 까닭을 말하는 글
      for (const [q, title, say] of [
        ['30팩 이상 물티슈', '물티슈 100매 10팩', '10팩이에요'], ['10개 이하 물티슈', '물티슈 100매 20개', '20개예요'], ['66 원피스', '여성 원피스 55', '사이즈가 55예요'], ['66 원피스', '여성 원피스 77', '사이즈가 77이에요'], ['패딩 95', '남성 패딩 100', '사이즈가 100이에요'],
        ['패딩 95', '남성 패딩 105', '사이즈가 105예요'], ['패딩 95', '남성 패딩 90', '사이즈가 90이에요'], ['패딩 95', '남성 패딩 XL', ''], ['패딩 M', '남성 패딩 L', '사이즈가 L이에요'], ['운동화 250', '운동화 260mm', '사이즈가 260이에요'],
        ['운동화 250', '운동화 275mm', '사이즈가 275예요'], ['10000Pa 로봇청소기', '로봇청소기 6000Pa', '6000Pa이에요'], ['65W 충전기', '충전기 45W', '45W예요'], ['144Hz 모니터', '모니터 60Hz', '60Hz예요'], ['비타민C 1000mg', '비타민C 500mg', '500mg이에요'],
        ['5000루멘 랜턴', '랜턴 1000루멘', '1000루멘이에요'], ['쌀 10kg', '이천쌀 4키로', '무게가 4kg이에요'], ['C타입 케이블', '마이크로 5핀 케이블', '5핀이에요'], ['100cm 이상 선반', '선반 60~90cm', '크기가 90cm예요'], ['80kg 버티는 캠핑의자', '캠핑의자 접이식', '80kg 하중'],
        ['사다리 100kg까지 견디는', '사다리 하중 90kg', '하중 90kg이에요'], ['통돌이 세탁기', 'LG 드럼세탁기 21kg', '드럼이에요'], ['여름 이불', '극세사 겨울 이불', '겨울용이에요'], ['겨울 이불', '여름 냉감 이불', '여름용이에요'], ['무선 마우스', '로지텍 유선 마우스', '유선이에요'],
        ['유선 키보드', '로지텍 무선 키보드', '무선이에요'], ['창문형 에어컨', '삼성 벽걸이 에어컨', '벽걸이예요'], ['레이저 프린터', '캐논 잉크젯 복합기', '잉크젯이에요'], ['긴팔 티셔츠', '반팔 티셔츠', '반팔이에요'], ['8핀 카드리더기', 'C타입 카드리더기', 'C타입이에요'],
        ['유기자차 선크림', '무기자차 선크림', '무기자차예요']
      ]) { const why = CK.matcher(C.tidyAsk(q), [title], {}).of(title).why.map(w => w.say).filter(Boolean).join(' / '); check(why === say, `«${q}» 에 «${title}» 가 다른 까닭을 바로 말한다`, why); }

      // 화면의 상품을 가리키는 말인가 — 회사 이름의 끝 글자(젠하이저 · 와이파이)는 아니다
      for (const [q, want] of [
        ['젠하이저 제품은 얼마야?', false], ['레이저 제품 있어?', false], ['순둥이 제품은 얼마야?', false], ['갤럭시탭 S9 FE 와이파이 모델 얼마야?', false], ['젠하이저거 얼마야?', false], ['레이저에서 제일 싼 거', false], ['이 제품은 얼마야?', true], ['그 모델 지금 사도 돼?', true],
        ['이거 얼마야?', true], ['그럼 저 제품은?', true], ['근데이 제품 살까', true], ['그럼이거 얼마야', true], ['둘이 중에 뭐가 나아?', true]
      ]) check(V.points(q) === want, want ? `«${q}» 는 보고 있는 상품을 가리킨다` : `«${q}» 는 보고 있는 상품을 가리키지 않는다`);
      // 모델 이름인가 — 영어 낱말 뒤의 개수나 규격은 모델 이름이 아니다 · 계획이 늦을 때 읽는 이름
      for (const [q, want] of [
        ['로지텍 G502 LIGHTSPEED', true], ['갤럭시 S25 Grey', true], ['RTX 4070도 있어?', true], ['PD 65W 충전기', false], ['TV 55인치', false], ['USB 4포트 허브', false], ['LED 3단 스탠드', false], ['HDMI 4K 케이블', false],
        ['LED 300루멘 랜턴', false], ['CCTV 2채널', false], ['USB 3in1 케이블', false], ['PVC 4단 선반', false], ['WH-1000XM5', true]
      ]) check(C.namesModel(q) === want, want ? `«${q}» 에는 모델 이름이 있다` : `«${q}» 의 숫자는 모델 이름이 아니다`);
      for (const [q, want] of [
        ['학교 필기용으로 갤럭시탭 S9 FE 와이파이 쓰려는데 얼마야?', '갤럭시탭 S9 FE 와이파이'], ['아이패드 에어 셀룰러 버전 학생 할인 돼?', '아이패드 에어 셀룰러'], ['갤럭시 버즈3 프로 운동할 때 땀 괜찮아?', '갤럭시 버즈3 프로'], ['갤럭시탭 S9 FE 와이파이 모델 얼마야?', '']
      ]) check(C.spot(q) === want, `«${q}» 에서 읽는 이름은 «${want}»`, C.spot(q));
      // 색 이름 — 색 표에 없는 색도 읽고, 색이 아닌 것은 읽지 않는다
      for (const [text, want] of [
        ['카키 패딩', '카키'], ['버건디 코트', '버건디'], ['갤럭시 버즈2 프로 그라파이트', '그라파이트'], ['차콜 티셔츠', '차콜'], ['코랄 립스틱', '코랄'], ['그레이지 소파', '그레이지'], ['인디고 청바지', '인디고'], ['마젠타 토너', '마젠타'], ['갤럭시 S25 울트라마린', 'blue'], ['하늘색 셔츠', 'blue'],
        ['남색 양말', 'navy'], ['곤색 양말', 'navy'], ['연두색 컵', 'green'], ['아이폰 17 프로 내추럴 티타늄', '내추럴 티타늄'], ['아이폰 16 프로 데저트 티타늄', '데저트 티타늄'], ['카키로', '카키'], ['버건디색', '버건디'], ['샘표 연두', ''], ['차콜 필터', ''], ['차콜 탈취제', ''],
        ['코랄 극세사 담요', ''], ['그라파이트 샤프트', ''], ['티타늄 프라이팬', '']
      ]) { const got = [...C.coloursOf(text)].join(); check(got === want, want ? `«${text}» 의 색은 ${want}` : `«${text}» 는 색을 말한 것이 아니다`, got); }
      // 조건 하나만 바꿔 이어 묻기 — [손님이 한 말, 보던 것, 새로 찾을 이름]
      for (const [q, last, want] of [
        ['화이트는?', '아이폰 17 프로 티타늄', '아이폰 17 프로 화이트'], ['블랙으로', '갤럭시 버즈2 프로 그라파이트', '갤럭시 버즈2 프로 블랙'], ['버건디로 보여줘', '노스페이스 눕시 패딩 블랙', '노스페이스 눕시 패딩 버건디'], ['144Hz는?', '모니터 60Hz', '모니터 144Hz'],
        ['65W는?', '45W 충전기', '충전기 65W'], ['HDMI 2.1은?', 'HDMI 2.0 케이블', '케이블 HDMI2.1'], ['HDMI 2.1은?', 'HDMI 케이블', '케이블 HDMI2.1'], ['HDMI 2.1은?', '벨킨 HDMI 2.0 케이블 2m', '벨킨 케이블 2m HDMI2.1'],
        ['SPF50은?', '라운드랩 선크림 SPF30', '라운드랩 선크림 SPF50'], ['20000mAh는?', '샤오미 보조배터리 10000mAh', '샤오미 보조배터리 20000mAh'], ['2채널은?', '아이나비 블랙박스 1채널', '아이나비 블랙박스 2채널'], ['4도어는?', '삼성 냉장고 2도어', '삼성 냉장고 4도어'],
        ['XL은?', '패딩 L', '패딩 XL'], ['270은?', '나이키 운동화 260', '나이키 운동화 270'], ['3kg은?', '로얄캐닌 미니 인도어 1kg', '로얄캐닌 미니 인도어 3kg'], ['5m는?', 'HDMI 케이블 3m', 'HDMI 케이블 5m'], ['256GB는?', '아이폰 17 128GB', '아이폰 17 256GB'],
        ['차콜로', '이불 블랙', '이불 차콜']
      ]) { const got = C.withOption(q, last); check(got === want, `«${last}» 를 보다가 «${q}» → «${want}»`, got); }
      // 계획이 늦을 때 이어 묻기 — [손님이 한 말, 물건, 찾던 말, 새로 찾을 이름 (없으면 화면의 상품 이야기)]
      for (const [q, kind, last, want] of [
        ['10팩은?', '물티슈', '물티슈 100매', '물티슈 100매 10팩'], ['100매는?', '물티슈', '물티슈 70매 10팩', '물티슈 10팩 100매'], ['65W는?', '충전기', '45W 충전기', '충전기 65W'], ['65W는?', '충전기', '', '충전기 65W'],
        ['그럼 30팩은 얼마야?', '닭가슴살', '하림 닭가슴살 100g 10팩', '하림 닭가슴살 100g 30팩'], ['20개로 보여줘', '화장지', '크리넥스 화장지 30m 30롤', '크리넥스 화장지 30m 20개'], ['2개 필요해', '물티슈', '물티슈 100매', ''], ['3개 사면 할인돼?', '물티슈', '물티슈 100매', ''],
        ['화이트는?', '패딩', '노스페이스 눕시 패딩 카키', '노스페이스 눕시 패딩 화이트'], ['XL은?', '패딩', '패딩 L', '패딩 XL'], ['30팩은?', '물티슈', '', '물티슈 30팩'], ['도루코 거는?', '전기면도기', '필립스 전기면도기', '도루코 전기면도기'],
        ['도루코 제품은 얼마야?', '전기면도기', '필립스 전기면도기', '도루코 전기면도기'], ['필립스 제품은 얼마야?', '전기면도기', '필립스 전기면도기', ''], ['도루코로 보여줘', '전기면도기', '전기면도기', '도루코 전기면도기'], ['배송비는 얼마야?', '전기면도기', '전기면도기', ''],
        ['화이트 제품은 얼마야?', '전기면도기', '전기면도기', '전기면도기 화이트'], ['초음파는?', '가습기', '가열식 가습기', '가습기 초음파'], ['초음파로', '가습기', '가열식 가습기', '가습기 초음파'], ['초음파도 있어?', '가습기', '가열식 가습기', '가습기 초음파'],
        ['초음파 거로 보여줘', '가습기', '가열식 가습기', '가습기 초음파'], ['초음파야?', '가습기', '가열식 가습기', ''], ['초음파 맞아?', '가습기', '가열식 가습기', ''], ['전자동은 얼마야?', '커피머신', '반자동 커피머신', '커피머신 전자동'], ['전자동이야?', '커피머신', '반자동 커피머신', ''],
        ['킹은?', '이불', '퀸 이불', '이불 킹'], ['퀸은?', '매트리스', '싱글 매트리스', '매트리스 퀸'], ['통돌이는?', '세탁기', '드럼세탁기', '세탁기 통돌이'], ['유선은 없어?', '청소기', '무선청소기', '청소기 유선'], ['창문형은 전기세 많이 나와?', '에어컨', '벽걸이 에어컨', ''],
        ['밴드형으로', '기저귀', '하기스 팬티형 기저귀', '하기스 기저귀 밴드형'], ['겨울용은?', '이불', '여름 이불', '이불 겨울용'], ['8핀은?', '케이블', '케이블', '케이블 8핀']
      ]) { const got = I.followUp(q, kind, last, [last || kind]); check(String(got) === want && got !== null, `계획이 늦어도 «${last || kind}» 뒤의 «${q}» → «${want || '화면의 상품'}»`, got); }
      for (const [q, want] of [
        ['다이슨 쓰는데 필터 추천해줘', '다이슨 필터 추천해줘'], ['아이폰 쓰는데 케이스 추천해줘', '아이폰 케이스 추천해줘'], ['책상 폭 120cm인데 모니터암 추천', '모니터암 추천'], ['차가 3m인데 세차 호스 추천', '세차 호스 추천'], ['강아지가 5kg인데 이동장 추천', '강아지 이동장 추천'],
        ['몸무게 80kg인데 튼튼한 의자 추천해줘', '튼튼한 의자 추천해줘']
      ]) check(I.plainly(q) === want, `계획이 늦을 때 «${q}» 는 «${want}» 로 읽는다`, I.plainly(q));
      // 종류를 바꿔 이어 물으면 옛 종류만 뺀다 · 계획이 앞의 조건을 빠뜨리면 채운다
      for (const [last, w, want] of [
        ['고양이 두부모래', '벤토나이트', '고양이 모래'], ['드럼세탁기', '통돌이', '세탁기'], ['슈퍼 싱글 매트리스', '퀸', '매트리스'], ['남성용 패딩', '여성용', '패딩'], ['유무선 키보드', '유선', '유무선 키보드'], ['무선청소기', '유선', '청소기'], ['USB-C 충전 케이블', '라이트닝', '충전 케이블'],
        ['여름 이불', '겨울용', '이불'], ['퀸사이즈 이불', '킹', '이불'], ['가습기', '초음파', '가습기'], ['하기스 팬티형 기저귀', '밴드형', '하기스 기저귀'], ['아이패드 에어 셀룰러', '와이파이', '아이패드 에어'], ['대형견 사료', '소형견', '대형견 사료'], ['소형 냉장고', '대형', '냉장고'],
        ['유아용 킥보드', '성인용', '킥보드'], ['블루투스 스피커', '유선', '스피커']
      ]) check(TR.swapOut(last, w) === want, `«${last}» 를 보다가 «${w}» 를 찾으면 «${want}» 에 붙인다`, TR.swapOut(last, w));
      for (const [q, last, query, want] of [
        ['65W로 보여줘', '앤커 충전기 45W', '앤커 충전기', '앤커 충전기 65W'], ['화이트로', '앤커 충전기 45W', '앤커 충전기', '앤커 충전기 화이트 45W'], ['144Hz로', 'LG 모니터 27인치 60Hz', 'LG 모니터 27인치', 'LG 모니터 27인치 144Hz'],
        ['블랙으로', 'LG 모니터 27인치 144Hz', 'LG 모니터 27인치', 'LG 모니터 27인치 블랙 144Hz'], ['2채널로', '아이나비 블랙박스 1채널', '아이나비 블랙박스', '아이나비 블랙박스 2채널'], ['XL로', '노스페이스 패딩 L', '노스페이스 패딩', '노스페이스 패딩 XL'],
        ['블랙은?', '노스페이스 패딩 L', '노스페이스 패딩 블랙', '노스페이스 패딩 블랙 L'], ['10팩은?', '닭가슴살 100g', '닭가슴살', '닭가슴살 10팩 100g']
      ]) check(C.carry(q, last, [query]) === want, `«${last}» 뒤의 «${q}» 는 «${want}»`, C.carry(q, last, [query]));
      // «더 큰 거 있어?» 는 보던 상품의 크기로 읽는다 — [손님이 한 말, 보던 상품들, 고쳐 읽은 말 (견줄 수 없으면 «?크기 …», 그런 말이 아니면 '')]
      for (const [q, shown, want] of [
        ['더 큰 거 있어?', 'LG 모니터 24인치', '24인치 초과 거 있어?'], ['더큰거 있어?', 'LG 모니터 24인치', '24인치 초과 거 있어?'], ['좀 큰 걸로', 'LG 모니터 24인치', '24인치 초과 걸로'], ['큰 건 얼마야?', 'LG 모니터 24인치', '24인치 초과 건 얼마야?'],
        ['더 작은 거는?', 'LG 모니터 24인치', '24인치 미만 거는?'], ['더 큰 모니터로 보여줘', 'LG 모니터 24인치', '24인치 초과 모니터로 보여줘'], ['이거보다 큰 거 삼성으로 보여줘', 'LG 모니터 24인치', '24인치 초과 거 삼성으로 보여줘'], ['이 모니터보다 큰 거 있어?', 'LG 모니터 24인치', '24인치 초과 거 있어?'],
        ['방금 본 거보다 큰 거', 'LG 모니터 24인치', '24인치 초과 거'], ['이거보단 큰 거', 'LG 모니터 24인치', '24인치 초과 거'], ['화면 더 큰 거', '삼성 노트북 15.6인치 16GB 512GB', '15.6인치 초과 거'], ['용량 더 큰 거', '삼성 노트북 15.6인치 16GB 512GB', '512GB 초과 거'],
        ['용량 큰 거는?', '샤오미 보조배터리 10000mAh', '10000mAh 초과 거는?'], ['더 가벼운 거 없어?', 'LG 그램 17 1.35kg', '1.35kg 미만 거 없어?'], ['더 무거운 거', '코멧 덤벨 5kg', '5kg 초과 거'], ['더 큰 거', '코멧 덤벨 5kg', '5kg 초과 거'],
        ['더 큰 거', 'LG 통돌이 세탁기 21kg', '21kg 초과 거'], ['더 큰 거', '쿠쿠 6인용 밥솥', '6인용 초과 거'], ['작은 걸로 추천해줘', '쿠쿠 6인용 밥솥', '6인용 미만 걸로 추천해줘'], ['작은 거 말고 큰 거', '쿠쿠 6인용 밥솥', '6인용 초과 거'], ['더 넉넉한 거', '오아 가습기 3L', '3L 초과 거'],
        ['더 긴 거', 'HDMI 케이블 2m', '2m 초과 거'], ['길이 짧은 거', 'HDMI 케이블 2m', '2m 미만 거'], ['긴 케이블로 줘', 'HDMI 케이블 2m', '2m 초과 케이블로 줘'], ['더 넓은 거', '삼성 공기청정기 20평형', '20평 초과 거'], ['더 큰 거', 'SSD 1TB', '1TB 초과 거'],
        ['더 큰 사이즈 있어?', '나이키 운동화 270mm', '270mm 초과 사이즈 있어?'], ['더 큰 용량은 얼마야?', '아이폰 17 256GB', '256GB 초과 용량은 얼마야?'], ['1번보다 큰 거', 'LG 모니터 24인치/삼성 모니터 32인치', '24인치 초과 거'],
        ['더 큰 거', 'LG 모니터 24인치/삼성 모니터 32인치', '32인치 초과 거'], ['더 작은 거', 'LG 모니터 24인치/삼성 모니터 32인치', '24인치 미만 거'], ['더 큰 거', '수납장 180x60cm', '?크기 더 큰지'], ['더 큰 거', '브리츠 스피커', '?크기 더 큰지'],
        ['더 가벼운 거', '브리츠 스피커', '?무게 더 가벼운지'], ['더 긴 거', '브리츠 스피커', '?길이 더 긴지'], ['이거 큰 거야?', 'LG 모니터 24인치', ''], ['큰 거 맞아?', 'LG 모니터 24인치', ''], ['너무 큰 거 같아', 'LG 모니터 24인치', ''], ['소리 더 큰 거 있어?', '삼성 스피커 5L', ''],
        ['손잡이 큰 거 있어?', '스탠리 텀블러 500ml', ''], ['27인치보다 큰 거', 'LG 모니터 24인치', ''], ['더 긴팔 있어?', '유니클로 티셔츠', ''], ['작은방에 둘 거', 'LG 모니터 24인치', ''], ['큰 도움이 됐어', 'LG 모니터 24인치', ''], ['큰 차이 있어?', 'LG 모니터 24인치', ''],
        ['더 큰 냉장고 추천해줘', 'LG 모니터 24인치', ''], ['부모님이 큰 글씨 좋아하셔', 'LG 모니터 24인치', ''], ['더 싼 거 있어?', 'LG 모니터 24인치', '']
      ]) { const x = C.thanShown(q, shown.split('/')), got = !x ? '' : x.blank ? `?${x.blank.of} ${x.blank.word}` : x.text; check(got === want, want ? `[${shown}] 뒤의 «${q}» 는 «${want}»` : `«${q}» 는 더 큰 것을 찾는 말이 아니다`, got); }
      // «24인치보다 훨씬 큰» 은 24인치 초과다 · 넘어야 하는 말이면 그 크기는 들지 않는다 [질문, 맞는 상품들, 아닌 상품들]
      for (const [q, want] of [
        ['24인치보단 큰 모니터', '24인치 초과 모니터'], ['24인치보다는 큰 모니터', '24인치 초과 모니터'], ['24인치보다 커야 하는 모니터', '24인치 초과 모니터'], ['24인치보다 크고 싼 모니터', '24인치 초과 싼 모니터'], ['24인치보다 작은 건 싫고 모니터', '24인치 이상 모니터'],
        ['24인치 말고 더 큰 모니터', '24인치 초과 모니터'], ['24인치보다 훨씬 큰 모니터', '24인치 초과 모니터'], ['24인치보다 조금 더 큰 모니터', '24인치 초과 모니터'], ['24인치보다 작지 않은 모니터', '24인치 이상 모니터'], ['24인치보다 크지 않은 모니터', '24인치 이하 모니터'],
        ['24인치보다 컸으면 좋겠어 모니터', '24인치 초과 모니터'], ['2kg보다 가볍고 싼 노트북', '2kg 미만 싼 노트북'], ['500ml보다 작은 텀블러', '500ml 미만 텀블러'], ['65W보다 센 충전기', '65W 초과 충전기'], ['10평보다 넓은 방에 쓸 에어컨', '10평 초과 방에 쓸 에어컨'],
        ['2미터보다 긴 HDMI 케이블', '2미터 초과 HDMI 케이블'], ['24인치보다 비싼 모니터', '24인치보다 비싼 모니터'], ['24인치 말고 27인치', '24인치 말고 27인치'], ['생각보다 큰 모니터', '생각보다 큰 모니터']
      ]) check(C.tidyAsk(q) === want, `«${q}» 는 «${want}»`, C.tidyAsk(q));
      for (const [q, yes, no] of [
        ['24인치 초과 모니터', '한빛 모니터 27인치/한빛 모니터 32인치', '한빛 모니터 22인치/한빛 모니터 24인치/한빛 모니터 24.5인치'], ['24인치 미만 모니터', '한빛 모니터 22인치', '한빛 모니터 23.8인치/한빛 모니터 24인치/한빛 모니터 27인치'],
        ['24인치 이상 모니터', '한빛 모니터 23.8인치/한빛 모니터 24인치/한빛 모니터 27인치', '한빛 모니터 22인치'], ['24인치 이하 모니터', '한빛 모니터 22인치/한빛 모니터 24인치/한빛 모니터 24.5인치', '한빛 모니터 27인치'], ['24인치 넘는 모니터', '한빛 모니터 24인치/한빛 모니터 27인치', '한빛 모니터 22인치'],
        ['24인치 안 넘는 모니터', '한빛 모니터 22인치/한빛 모니터 24인치', '한빛 모니터 27인치'], ['27인치 이상 32인치 미만 모니터', '한빛 모니터 27인치', '한빛 모니터 24인치/한빛 모니터 32인치'], ['24인치 초과 32인치 미만 모니터', '한빛 모니터 27인치', '한빛 모니터 24인치/한빛 모니터 32인치'],
        ['24인치보다 큰 모니터', '한빛 모니터 27인치', '한빛 모니터 22인치/한빛 모니터 24인치'], ['24인치보다 작은 건 싫고 모니터', '한빛 모니터 24인치/한빛 모니터 27인치', '한빛 모니터 22인치'], ['6인용 초과 밥솥', '한빛 밥솥 10인용', '한빛 밥솥 3인용/한빛 밥솥 6인용'],
        ['6인용보다 작은 밥솥', '한빛 밥솥 3인용', '한빛 밥솥 6인용/한빛 밥솥 10인용'], ['10000mAh보다 큰 보조배터리', '한빛 보조배터리 20000mAh', '한빛 보조배터리 5000mAh/한빛 보조배터리 10000mAh'], ['5L 미만 가습기', '한빛 가습기 300ml/한빛 가습기 3L', '한빛 가습기 5L/한빛 가습기 10L'],
        ['512GB 초과 SSD', '한빛 SSD 1TB/한빛 SSD 2TB', '한빛 SSD 256GB/한빛 SSD 512GB'], ['3kg보다 가벼운 덤벨', '한빛 덤벨 1kg', '한빛 덤벨 3kg/한빛 덤벨 5kg'], ['10평 초과 에어컨', '한빛 에어컨 18평형', '한빛 에어컨 6평형/한빛 에어컨 10평형'],
        ['10평 이상 에어컨', '한빛 에어컨 10평형/한빛 에어컨 18평형', '한빛 에어컨 6평형'], ['65W 초과 충전기', '한빛 충전기 100W', '한빛 충전기 45W/한빛 충전기 65W'], ['65W 미만 충전기', '한빛 충전기 45W', '한빛 충전기 65W/한빛 충전기 100W'],
        ['144Hz보다 높은 모니터', '한빛 모니터 240Hz', '한빛 모니터 60Hz/한빛 모니터 144Hz'], ['2m 초과 HDMI 케이블', '한빛 HDMI 케이블 3m', '한빛 HDMI 케이블 1m/한빛 HDMI 케이블 2m'], ['2m보다 짧은 HDMI 케이블', '한빛 HDMI 케이블 1m', '한빛 HDMI 케이블 2m/한빛 HDMI 케이블 3m'],
        ['150cm보다 큰 러그', '한빛 러그 200cm', '한빛 러그 100cm/한빛 러그 150cm']
      ]) { const a = C.tidyAsk(q), all = `${yes}/${no}`.split('/').filter(Boolean), M = CK.matcher(C.coreQuery(a), all, { said: a, heard: a }), got = all.filter(t => M.of(t).rank < 1).join('/'); check(got === yes, `«${q}» 에 맞는 것만 남긴다`, got); }
      // 이름만 부른 상품 — 규격은 모델 이름이 아니다 · 치수로 알아들은 낱말
      for (const [q, want] of [
        ['유그린 USB3.1 Gen1 케이블', '유그린 케이블'], ['벨킨 HDMI 2.1 케이블', '벨킨 케이블'], ['삼성 T7 USB 3.2 1TB', '삼성 T7 1TB'], ['라운드랩 선크림 SPF50+', '라운드랩 선크림'], ['소니 WF-1000XM5 블루투스 5.3', '소니 WF-1000XM5'], ['SPF50 선크림', ''],
        ['앤커 PD 3.0 충전기', '앤커 충전기']
      ]) { const w = C.wanted(q, []); check((w ? w.label : '') === want, `«${q}» 가 부른 이름은 «${want}»`, w); }
      for (const [q, w, ...titles] of [
        ['노스페이스 눕시 XL', 'xl', '노스페이스 눕시 패딩 XL', '노스페이스 눕시 패딩 M', '노스페이스 눕시 패딩 L', '노스페이스 눕시 패딩'], ['무신사 스탠다드 라지', '라지', '무신사 스탠다드 티셔츠 L', '무신사 스탠다드 후드 M', '무신사 스탠다드 티셔츠'],
        ['리바이스 501 32', '32', '리바이스 501 청바지 32', '리바이스 501 청바지 34', '리바이스 501 청바지']
      ]) check(CK.matcher(q, titles, {}).read(w) === true, `«${q}» 의 «${w}» 는 치수로 알아듣는다`);
      // 붙여 쓴 이름을 찾은 상품에 적힌 낱말로 띄운다
      for (const [name, title, want] of [
        ['필립스에어프라이어5L', '필립스 에어프라이어 5L HD9252', '필립스 에어프라이어 5L'], ['맥북에어M4512GB실버', 'Apple 맥북 에어 13 M4 512GB 실버', '맥북 에어 M4 512GB 실버'], ['갤럭시워치844mm실버', '삼성 갤럭시 워치8 44mm 실버', '갤럭시 워치 8 44mm 실버'],
        ['아이폰16e', 'Apple 아이폰 16e 128GB', '아이폰 16e'], ['삼성T72TB', '삼성전자 T7 외장SSD 2TB', '삼성 T7 2TB'], ['로보락Q레보', '로보락 Q Revo 로봇청소기', '로보락 Q레보'], ['엘지그램', 'LG 그램 16인치', '엘지 그램'], ['충전기65W', '앤커 PD 충전기 65W', '충전기 65W'],
        ['모니터144Hz', '삼성 모니터 144Hz', '모니터 144Hz'], ['보조배터리20000mAh', '앤커 보조배터리 20,000mAh', '보조배터리 20000mAh'], ['랜턴1000루멘', '캠핑 랜턴 1,000루멘', '랜턴 1000루멘'], ['블랙박스2채널', '아이나비 블랙박스 2채널', '블랙박스 2채널'],
        ['냉장고4도어', '삼성 냉장고 4도어', '냉장고 4도어'], ['퍼즐1000피스', '직소 퍼즐 1000피스', '퍼즐 1000피스'], ['비타민1000mg', '비타민 1000mg 200정', '비타민 1000mg'], ['케이블3m', 'HDMI 케이블 3m', '케이블 3m'], ['이어폰', '소니 이어폰', ''],
        ['물티슈', '물티슈 100매', ''], ['퍼즐1000pcs', '퍼즐 1,000pcs', '퍼즐 1000pcs'], ['27인치커브드144hz모니터', '삼성 커브드 모니터 27인치 144Hz', '27인치 커브드 144hz 모니터'], ['샤오미보조배터리20000mah', '샤오미 20,000mAh 보조배터리', '샤오미 보조배터리 20000mah']
      ]) check(I.spelledOut(name, [{ title }]) === want, want ? `«${name}» → «${want}»` : `«${name}» 은 띄울 것이 없다`, I.spelledOut(name, [{ title }]));
      // 묶음에 든 개수 · 짧게 부르는 이름
      for (const [title, n, word] of [
        ['듀라셀 AA 건전지 40알', 40, '알'], ['에너자이저 AAA 건전지 20알 x 2개', 40, '알'], ['계란 30구', 30, '개'], ['크리넥스 휴지 30롤', 30, '롤'], ['도어락 건전지 AA 4개', 4, '개'], ['위너스 멀티탭 4구', 0, ''], ['코카콜라 190ml x 30 x 2', 0, ''],
        ['생수 2L x 6, 12개', 0, '']
      ]) { const got = C.packOf(title); check(n ? got && got.n === n && got.word === word : got === null, n ? `«${title}» 에는 ${n}${word}` : `«${title}» 에 든 개수는 말하지 않는다`, got); }
      for (const [title, want] of [
        ['앤커 보조배터리 20,000mAh', '앤커 보조배터리 20,000mAh'], ['앤커 보조배터리 20,000mAh, 블랙', '앤커 보조배터리 20,000mAh'], ['라운드랩 자작나무 수분 선크림 SPF50+ PA++++ 50ml', '라운드랩 자작나무 수분 선크림 SPF50'], ['삼성 T7 외장SSD, 1TB, 블루', '삼성 T7 외장SSD'],
        ['스탠리 텀블러 1,180ml, 크림', '스탠리 텀블러 1,180ml'], ['가습기, 화이트, 3L', '가습기']
      ]) check(I.cutName(title) === want, `«${title}» 는 «${want}» 라고 부른다`, I.cutName(title));

      // 답 전체 — [질문, 검색어, 상품들, 앞에서 보던 것, 고르는 자리, [계획이 있을 때 · 늦을 때 · 모델이 쉴 때]]
      //   «찾은 말|맨 앞에 보여 준 상품|머리말의 종류». 셋이 같으면 하나만 적는다
      const sum = (x, said) => { const t = x.r.text, none = /^\**(.*?) 상품은 찾지 못했어요/m.exec(t), wear = /(\S+) 사이즈가 있는지 확인하고 사세요/.exec(t), unsure = /상품 이름에 「?([^」\n]+?)」?[이가] (?:적혀 있지 않아요|더 붙어 있어요)|(더 [가-힣]+지)는 알 수 없어요/.exec(t), head = /^찾은 상품을/.test(t) ? '목록' : /^\**「[^」]+」 추천해요/.test(t) ? '추천' : /^\**「[^」]+」 지금 [\d,]+원이에요/.test(t) ? '값' : /^\**지금은 기다/.test(t) ? '기다림' : /가장 싸요|더 싸요/.test(t.split('\n')[0]) ? '최저' : ''; return [x.searched.join('/'), x.r.items.length ? String(x.r.items[0].productId) : '-', none ? '없음 ' + none[1].replace(/[「」]/g, '') : wear ? wear[1] + '?' : head, unsure ? '모름 ' + (unsure[1] || unsure[2]) : ''].filter((v, i) => i < 2 || v).join('|') + (said && t.includes(said) ? '|모델 글' : ''); };
      for (const [q, query, rows, before, pick, want] of [
        ['65W 충전기 추천해줘', '65W 충전기', [['삼성 정품 고속 충전기 25W', 12900], ['유그린 GaN 충전기 45W', 25900]], 0, 0, ['65W 충전기|1|없음 65W']],
        ['65W 충전기 추천해줘', '65W 충전기', [['삼성 정품 고속 충전기', 12900], ['유그린 GaN 충전기 45W', 25900], ['앤커 PD 고속 충전기 65W', 39900]], 0, 1, ['65W 충전기|3|추천']],
        ['144Hz 모니터 추천해줘', '144Hz 모니터', [['LG 27인치 모니터 60Hz', 159000], ['삼성 27인치 모니터 75Hz', 189000]], 0, 0, ['144Hz 모니터|1|없음 144Hz']],
        ['20평 공기청정기 추천해줘', '20평 공기청정기', [['위닉스 공기청정기 10평형', 159000], ['삼성 공기청정기 34평형', 389000], ['LG 퓨리케어 공기청정기', 299000]], 0, 0, ['20평 공기청정기|2|추천', '20평 공기청정기|2|추천', '20평 공기청정기|2|목록']],
        ['20000mAh 보조배터리 추천해줘', '20000mAh 보조배터리', [['샤오미 보조배터리 10000mAh', 19900], ['앤커 보조배터리 20,000mAh, 블랙', 45900]], 0, 0, ['20000mAh 보조배터리|2|추천', '20000mAh 보조배터리|2|추천', '20000mAh 보조배터리|2|목록']],
        ['SPF50 선크림 추천해줘', 'SPF50 선크림', [['아이소이 선크림 SPF30 PA+++', 12000], ['라운드랩 자작나무 수분 선크림 SPF50+ PA++++', 15900]], 0, 0, ['SPF50 선크림|2|추천', 'SPF50 선크림|2|추천', 'SPF50 선크림|2|목록']],
        ['AAA 건전지 제일 싼 거', 'AAA 건전지', [['듀라셀 AAA 건전지 40알', 15900], ['에너자이저 AAA 건전지 20알', 9900]], 0, 0, ['AAA 건전지|1|최저']], ['휴지 제일 싼 거', '휴지', [['크리넥스 휴지 30롤', 15900], ['깨끗한나라 휴지 24롤', 9900]], 0, 0, ['휴지|2|최저']],
        ['100kg까지 견디는 사다리 추천해줘', '사다리', [['접이식 사다리 5kg', 39000], ['사다리 하중 150kg', 59000]], 0, 0, ['사다리|2|추천', '사다리|2|추천', '사다리|2|목록']],
        ['책상 폭 120cm인데 모니터암 추천', '모니터암', [['카멜 모니터암 싱글', 39000], ['듀얼 모니터암 100cm', 59000]], 0, 0, ['모니터암|1|추천', '모니터암|1|추천', '모니터암|1|목록']],
        ['아기 10kg인데 기저귀 추천', '기저귀', [['하기스 기저귀 4단계 100매', 39000], ['팸퍼스 기저귀 5단계 80매', 35000]], 0, 0, ['기저귀/아기 기저귀|1|추천', '아기 기저귀|1|추천', '아기 기저귀|1|목록']],
        ['쌀 10키로 추천해줘', '쌀 10키로', [['이천쌀 4kg', 15900], ['이천쌀 20kg', 59000], ['이천쌀 10키로', 32900]], 0, 0, ['쌀 10kg|3|추천', '쌀 10kg|3|추천', '쌀 10kg|3|목록']],
        ['4인 식탁 추천해줘', '4인 식탁', [['원목 식탁 2인용', 89000], ['세라믹 식탁 4인 세트', 259000]], 0, 0, ['4인용 식탁|2|추천', '4인용 식탁|2|추천', '4인용 식탁|2|목록']],
        ['27인치 이상 모니터 추천해줘', '27인치 모니터', [['LG 모니터 24인치', 129000], ['삼성 모니터 32인치', 289000]], 0, 0, ['27인치 모니터|2|추천', '27인치 모니터|2|추천', '27인치 모니터|2|목록']],
        ['27인치 이상 모니터 추천해줘', '27인치 모니터', [['LG 모니터 24인치', 129000], ['삼성 모니터 22인치', 109000]], 0, 0, ['27인치 모니터|1|없음 27인치 이상']],
        ['1kg 이하 노트북 추천해줘', '1kg 노트북', [['레노버 노트북 1.6kg', 459000], ['LG 그램 노트북 990g', 1590000]], 0, 0, ['1kg 노트북|2|추천', '1kg 노트북|2|추천', '1kg 노트북|2|목록']],
        ['65W 이상 충전기 추천해줘', '65W 충전기', [['충전기 45W', 25000], ['충전기 100W', 45000]], 0, 0, ['65W 충전기|2|추천', '65W 충전기|2|추천', '65W 충전기|2|목록']],
        ['아이폰 17만 보여줘', '아이폰 17', [['Apple 아이폰 16 128GB', 990000], ['Apple 아이폰 17 256GB 블랙', 1290000]], 0, 0, ['아이폰 17|2|추천']],
        ['나이키 운동화 260 추천해줘', '나이키 운동화 260', [['나이키 운동화 270mm', 69000], ['나이키 코트 비전 로우 운동화', 79000]], 0, 0, ['나이키 운동화 260|2|260?', '나이키 운동화 260|2|260?', '나이키 운동화 260|2|목록']],
        ['XL 패딩 추천해줘', '패딩 XL', [['남성 패딩 M', 79000], ['남성 롱패딩 블랙', 99000]], 0, 0, ['패딩 XL|2|XL?', 'XL 패딩|2|XL?', 'XL 패딩|2|목록']],
        ['21호 쿠션 추천해줘', '쿠션 21호', [['라네즈 네오쿠션 23호', 29000]], 0, 0, ['쿠션 21호|1|없음 21호', '21호 쿠션|1|없음 21호', '21호 쿠션|1|없음 21호']],
        ['반지 12호 추천', '반지 12호', [['실버 반지 10호', 19000], ['실버 반지 12호', 22000]], 0, 0, ['반지 12호|2|추천']],
        ['2025년형 에어컨 추천해줘', '2025년형 에어컨', [['삼성 무풍 에어컨 2023년형', 890000], ['LG 휘센 에어컨 2025년형', 1290000]], 0, 0, ['2025년형 에어컨|2|추천']],
        ['5핀 케이블 추천해줘', '5핀 케이블', [['C타입 케이블 1m', 4900], ['마이크로 USB 케이블 1m', 3900]], 0, 0, ['5핀 케이블|2|추천', '5핀 케이블|2|추천', '5핀 케이블|2|목록']],
        ['샤오미보조배터리20000mAh추천해줘', '샤오미 보조배터리 20000mAh', [['UGREEN 유그린 Nexode 45W 일체형 보조배터리 대용량 20000mAh', 45900], ['유그린 보조배터리 10000mAh', 25900]], 0, 0, ['샤오미 보조배터리 20000mAh/샤오미 보조배터리|1|없음 샤오미 보조배터리 20000mAh', '샤오미보조배터리20000mAh추천해줘/샤오미 보조배터리|1|없음 샤오미 보조배터리 20000mAh', '샤오미보조배터리20000mAh추천해줘/샤오미 보조배터리|1|없음 샤오미 보조배터리 20000mAh']],
        ['로보락Q레보추천해줘', '로보락 Q레보', [['로보락 S8 Pro Plus 로봇청소기', 579000], ['로보락 Q Revo 로봇청소기', 690000]], 0, 0, ['로보락 Q레보/로보락Q레보추천해줘|2|추천', '로보락Q레보추천해줘|2|추천', '로보락Q레보추천해줘|2|목록']],
        ['시세이도는 얼마야?', '시세이도 선크림', [['라운드랩 자작나무 수분 선크림 50ml', 18900], ['시세이도 퍼펙트 UV 프로텍터 선크림 50ml', 45900]], 0, 0, ['시세이도 선크림|2|값', '시세이도|2|값', '시세이도|2|목록']],
        ['65W는?', '65W 충전기', [['유그린 GaN 충전기 45W', 25900], ['앤커 PD 고속 충전기 65W', 39900]], ['유그린 GaN 충전기 45W', '45W 충전기'], 0, ['65W 충전기|2|값', '충전기 65W|2|값', '충전기 65W|2|목록']],
        ['아니 65W', '65W 충전기', [['유그린 GaN 충전기 45W', 25900], ['앤커 PD 고속 충전기 65W', 39900]], ['유그린 GaN 충전기 45W', '충전기'], 0, ['65W 충전기|2|값', '충전기 65W|2|값', '충전기 65W|2|목록']],
        ['20000mAh는?', '보조배터리 20000mAh', [['샤오미 보조배터리 10000mAh', 19900], ['앤커 보조배터리 20,000mAh', 45900]], ['샤오미 보조배터리 10000mAh', '보조배터리'], 0, ['보조배터리 20000mAh|2|값', '보조배터리 20000mAh|2|값', '보조배터리 20000mAh|2|목록']],
        ['HDMI 2.1은?', 'HDMI 2.1 케이블', [['HDMI 2.0 케이블 2m', 5900], ['벨킨 HDMI2.1 케이블', 25900]], ['HDMI 2.0 케이블 2m', 'HDMI 케이블'], 0, ['HDMI 2.1 케이블/케이블 2m HDMI2.1|2|값|모름 2m', '케이블 HDMI2.1|2|값', '케이블 HDMI2.1|2|목록']],
        ['270은?', '나이키 운동화 270', [['나이키 코트 비전 로우 운동화', 79000], ['나이키 운동화 270mm', 69000]], ['나이키 코트 비전 로우 운동화', '나이키 운동화 260'], 1, ['나이키 운동화 270|1|270?', '나이키 운동화 270|1|270?', '나이키 운동화 270|2|목록']],
        ['XL로 보여줘', '패딩 XL', [['남성 패딩 M', 79000], ['남성 패딩 XL', 89000]], ['남성 패딩 L', '패딩 L'], 0, ['패딩 XL|2|추천']],
        ['라지는?', '후드티 라지', [['커버낫 후드티 M', 49000], ['무신사 후드티 L', 39000]], ['챔피온 후드티', '후드티'], 0, ['후드티 라지|2|값', '후드티 라지|2|값', '후드티 라지|2|목록']],
        ['30팩은?', '하림 닭가슴살 30팩', [['맛있닭 닭가슴살 소시지 30팩', 29000], ['하림 닭가슴살 스테이크 100g 30팩', 45000]], ['하림 닭가슴살 100g 10팩', '하림 닭가슴살 100g 10팩'], 0, ['하림 닭가슴살 30팩|2|추천', '하림 닭가슴살 100g 30팩|2|값', '하림 닭가슴살 100g 30팩|2|목록']],
        ['10팩은?', '물티슈 100매 10팩', [['숨 시그니처 물티슈 70매 10팩', 12080], ['랄랄라 아보카도 물티슈 100매 10팩', 12900]], '물티슈 100매', 0, ['물티슈 100매 10팩|2|추천', '물티슈 100매 10팩|2|값', '물티슈 100매 10팩|2|목록']],
        ['버건디로 보여줘', '룰루레몬 얼라인 레깅스 버건디', [['룰루레몬 얼라인 레깅스 블랙', 128000], ['룰루레몬 얼라인 레깅스 버건디', 129000]], ['룰루레몬 얼라인 레깅스 블랙', '룰루레몬 얼라인 레깅스 블랙'], 0, ['룰루레몬 얼라인 레깅스 버건디|2|추천']],
        ['리뷰 좋은 걸로 보여줘', '아이폰 17 프로', [['아이폰 17 프로 맥세이프 케이스', 14500], ['Apple 아이폰 17 프로 자급제 256GB', 1790000]], '아이폰 17 프로', 0, ['아이폰 17 프로|2|값', '아이폰 17 프로|2|값', '아이폰 17 프로|2|목록']],
        ['두 개 사면 얼마야?', '아이폰 17 프로', [['아이폰 17 프로 맥세이프 케이스', 14500], ['Apple 아이폰 17 프로 자급제 256GB', 1790000]], '아이폰 17 프로', 0, ['아이폰 17 프로|2|값']],
        ['세 개는 얼마야?', '아이폰 17 프로', [['아이폰 17 프로 맥세이프 케이스', 14500], ['Apple 아이폰 17 프로 자급제 256GB', 1790000]], '아이폰 17 프로', 0, ['아이폰 17 프로|2|값']],
        ['할인 많이 하는 데', '아이폰 17 프로', [['아이폰 17 프로 맥세이프 케이스', 14500], ['Apple 아이폰 17 프로 자급제 256GB', 1790000]], '아이폰 17 프로', 0, ['아이폰 17 프로|2|값', '아이폰 17 프로|2|값', '아이폰 17 프로|2|목록']],
        ['초음파는?', '초음파 가습기', [['한일 가열식 가습기 5L', 72000], ['오아 초음파 가습기 3L', 39000]], ['한일 가열식 가습기 5L', '가열식 가습기'], 0, ['초음파 가습기|2|추천', '가습기 초음파|2|추천', '가습기 초음파|2|목록']],
        ['초음파로 보여줘', '초음파 가습기', [['한일 가열식 가습기 5L', 72000], ['오아 초음파 가습기 3L', 39000]], ['한일 가열식 가습기 5L', '가습기'], 0, ['초음파 가습기|2|추천', '가습기 초음파|2|추천', '가습기 초음파|2|목록']],
        ['초음파야?', '초음파 가습기', [['한일 가열식 가습기 5L', 72000], ['오아 초음파 가습기 3L', 39000]], ['한일 가열식 가습기 5L', '가열식 가습기'], 0, ['초음파 가습기|2|추천', '|-', '|-']],
        ['라이트닝은?', '라이트닝 케이블', [['C타입 케이블', 4900], ['아이폰 라이트닝 케이블', 9900]], ['C타입 케이블', 'C타입 케이블'], 0, ['라이트닝 케이블|2|추천', '케이블 라이트닝|2|추천', '케이블 라이트닝|2|목록']],
        ['8핀은?', '8핀 케이블', [['C타입 케이블', 4900], ['아이폰 라이트닝 케이블', 9900]], ['C타입 케이블', '케이블'], 0, ['8핀 케이블|2|추천', '케이블 8핀|2|추천', '케이블 8핀|2|목록']],
        ['킹은?', '킹 이불', [['호텔 이불 퀸', 59000], ['호텔 이불 킹', 69000]], ['호텔 이불 퀸', '퀸 이불'], 0, ['킹 이불|2|추천', '이불 킹|2|추천', '이불 킹|2|목록']],
        ['퀸 사이즈는?', '퀸 매트리스', [['지누스 매트리스 싱글', 159000], ['지누스 매트리스 퀸', 259000]], ['지누스 매트리스 싱글', '싱글 매트리스'], 0, ['퀸 매트리스|2|추천', '매트리스 퀸|2|추천', '매트리스 퀸|2|목록']],
        ['전자동은 얼마야?', '전자동 커피머신', [['가찌아 반자동 커피머신', 259000], ['드롱기 전자동 커피머신', 890000]], ['가찌아 반자동 커피머신', '반자동 커피머신'], 0, ['전자동 커피머신|2|값', '커피머신 전자동|2|값', '커피머신 전자동|2|목록']],
        ['스탠드로 보여줘', '스탠드 에어컨', [['삼성 벽걸이 에어컨', 690000], ['LG 스탠드 에어컨', 1590000]], ['삼성 벽걸이 에어컨', '벽걸이 에어컨'], 0, ['스탠드 에어컨|2|추천', '에어컨 스탠드|2|추천', '에어컨 스탠드|2|목록']],
        ['여성용은?', '여성 패딩', [['남성 패딩 블랙', 89000], ['여성 패딩 블랙', 99000]], ['남성 패딩 블랙', '남성 패딩'], 0, ['여성 패딩|2|추천', '패딩 여성용|2|추천', '패딩 여성용|2|목록']],
        ['유기자차는?', '유기자차 선크림', [['무기자차 선크림 50ml', 15900], ['유기자차 선크림 50ml', 13900]], ['무기자차 선크림 50ml', '무기자차 선크림'], 0, ['유기자차 선크림|2|추천', '선크림 유기자차|2|추천', '선크림 유기자차|2|목록']],
        ['무선은?', '무선 마우스', [['로지텍 유선 마우스 G102 USB', 9900], ['로지텍 무선 마우스 M331', 19900]], ['로지텍 유선 마우스 G102 USB', '유선 마우스'], 0, ['무선 마우스|2|추천', '마우스 무선|2|추천', '마우스 무선|2|목록']],
        ['유선은?', '유선 키보드', [['로지텍 무선 키보드', 39000], ['로지텍 유선 키보드', 19900]], ['로지텍 무선 키보드', '무선 키보드'], 0, ['유선 키보드|2|추천', '키보드 유선|2|추천', '키보드 유선|2|목록']],
        ['겨울 거로 보여줘', '겨울 이불', [['여름 이불 퀸', 39000], ['극세사 겨울 이불 퀸', 49000]], ['여름 이불 퀸', '여름 이불'], 0, ['겨울 이불|2|추천', '이불 겨울|2|추천', '이불 겨울|2|목록']],
        ['통돌이는 얼마야?', '통돌이 세탁기', [['LG 드럼세탁기 21kg', 990000], ['LG 통돌이 세탁기 18kg', 590000]], ['LG 드럼세탁기 21kg', '드럼 세탁기'], 0, ['통돌이 세탁기|2|값', '세탁기 통돌이|2|값', '세탁기 통돌이|2|목록']],
        ['대형은?', '대형 냉장고', [['소형 냉장고 90L', 159000], ['대형 냉장고 800L', 1590000]], ['소형 냉장고 90L', '소형 냉장고'], 0, ['대형 냉장고|2|추천', '냉장고 대형|2|추천', '냉장고 대형|2|목록']],
        ['창문형은?', '창문형 에어컨', [['삼성 벽걸이 에어컨', 690000], ['파세코 창문형 에어컨', 690000]], ['삼성 벽걸이 에어컨', '벽걸이 에어컨'], 0, ['창문형 에어컨|2|추천', '에어컨 창문형|2|추천', '에어컨 창문형|2|목록']],
        ['긴팔은?', '긴팔 티셔츠', [['남자 반팔 티셔츠', 9900], ['남자 긴팔 티셔츠', 12900]], ['남자 반팔 티셔츠', '반팔 티셔츠'], 0, ['긴팔 티셔츠|2|추천', '티셔츠 긴팔|2|추천', '티셔츠 긴팔|2|목록']],
        ['샤오미보조배터리20000mAh', '샤오미 보조배터리 20000mAh', [['샤오미 보조배터리 10000mAh 3세대', 19900], ['앤커 보조배터리 20000mAh', 45900]], 0, 0, ['샤오미 보조배터리 20000mAh/샤오미 보조배터리|1|없음 샤오미 보조배터리 20000mAh', '샤오미보조배터리20000mAh/샤오미 보조배터리|1|없음 샤오미 보조배터리 20000mAh', '샤오미보조배터리20000mAh/샤오미 보조배터리|1|없음 샤오미 보조배터리 20000mAh']],
        ['100kg까지견디는의자추천해줘', '100kg까지 견디는 의자', [['사무용 의자', 59000], ['의자 내하중 80kg', 49000]], 0, 0, ['100kg 견디는 의자/100kg까지견디는의자추천해줘|1|추천|모름 무게', '100kg까지견디는의자추천해줘|1|추천|모름 무게', '100kg까지견디는의자추천해줘|1|목록']],
        ['65W 이하 충전기 추천해줘', '65W 충전기', [['충전기 100W', 45000], ['충전기 140W', 65000]], 0, 0, ['65W 충전기|1|없음 65W 이하']], ['튼튼한 우산 제일 싼 거', '튼튼한 우산', [['튼튼한 장우산', 19000], ['코멧 우산', 7900]], 0, 0, ['튼튼한 우산|2|최저']],
        ['따뜻한 이불 제일 싼 거', '따뜻한 이불', [['따뜻한 극세사 이불 퀸', 59000], ['코멧 극세사 이불', 19900], ['올리비아데코 차렵이불', 35000]], 0, 0, ['따뜻한 이불|2|최저']],
        ['투명 케이스 제일 싼 거', '투명 케이스', [['투명 케이스 아이폰 17', 15900], ['신지모루 투명 케이스', 9900], ['슈피겐 케이스', 5900]], 0, 0, ['투명 케이스|2|추천']],
        ['접히는 의자 제일 싼 거', '접이식 의자', [['접히는 의자 캠핑', 39000], ['코멧 접이식 의자', 12900]], 0, 0, ['접이식 의자|2|최저', '접히는 의자|2|최저', '접히는 의자|2|최저']],
        ['따뜻한 이불 추천해줘', '따뜻한 이불', [['따뜻한 극세사 이불 퀸', 59000], ['코멧 극세사 이불', 19900]], 0, 0, ['따뜻한 이불|1|추천']], ['쌀은 얼마야?', '쌀', [['이천쌀 10kg', 32900], ['고시히카리 쌀 4kg', 19900]], 0, 0, ['쌀|1|값', '쌀|1|값', '쌀|2|목록']],
        ['김을 추천해줘', '김', [['광천김 도시락김 72봉', 15900], ['성경 재래김 20봉', 9900]], 0, 0, ['김|1|추천', '김|1|추천', '김|1|목록']],
        ['킹으로 보여줘', '킹 이불', [['호텔 이불 퀸', 59000], ['호텔 이불 킹', 69000]], ['호텔 이불 퀸', '퀸 이불'], 0, ['킹 이불|2|추천', '이불 킹|2|추천', '이불 킹|2|목록']],
        ['여성용은?', '남성 패딩', [['남성 패딩 블랙', 89000], ['여성 패딩 블랙', 99000]], ['남성 패딩 블랙', '패딩'], 0, ['패딩 여성용|2|추천', '패딩 여성용|2|추천', '패딩 여성용|2|목록']],
        ['장지갑은 얼마야?', '장지갑', [['닥스 반지갑', 59000], ['닥스 장지갑', 89000]], ['닥스 반지갑', '반지갑'], 0, ['장지갑|2|값', '장지갑|2|값', '장지갑|2|목록']],
        ['카드지갑은 얼마야?', '카드지갑', [['닥스 반지갑', 59000], ['닥스 카드지갑', 39000]], ['닥스 반지갑', '반지갑'], 0, ['카드지갑|2|값', '카드지갑|2|값', '카드지갑|2|목록']],
        ['무선청소기는 얼마야?', '무선청소기', [['LG 유선 청소기', 159000], ['샤오미 무선청소기', 129000]], ['LG 유선 청소기', '유선 청소기'], 0, ['무선청소기|2|값', '무선청소기|2|값', '무선청소기|2|목록']],
        ['로봇청소기는 얼마야?', '로봇청소기', [['LG 유선 청소기', 159000], ['샤오미 로봇청소기', 229000]], ['LG 유선 청소기', '유선 청소기'], 0, ['로봇청소기|2|값', '로봇청소기|2|값', '로봇청소기|2|목록']],
        ['토너패드는 얼마야?', '토너패드', [['라운드랩 토너', 15000], ['라운드랩 토너패드', 19000]], ['라운드랩 토너', '토너'], 0, ['토너패드|2|값', '토너패드|2|값', '토너패드|2|목록']],
        ['게이밍 의자는 얼마야?', '게이밍 의자', [['시디즈 사무용 의자', 199000], ['제닉스 게이밍 의자', 159000]], ['시디즈 사무용 의자', '사무용 의자'], 0, ['게이밍 의자|2|값']],
        ['극세사 이불은 얼마야?', '극세사 이불', [['코멧 차렵이불', 29000], ['코멧 극세사 이불', 19900]], ['코멧 차렵이불', '차렵이불'], 0, ['극세사 이불|2|값']],
        ['이어폰은?', '이어폰', [['소니 이어폰', 59000]], ['소니 헤드폰', '헤드폰'], 0, ['이어폰|1|추천', '이어폰|1|추천', '이어폰|1|목록']], ['이어폰은 뭐가 좋아?', '이어폰', [['소니 이어폰', 59000]], ['소니 헤드폰', '헤드폰'], 0, ['이어폰|1|추천', '이어폰|1|추천', '이어폰|1|목록']],
        ['이 의자는 얼마야?', '의자', [['코멧 의자', 33000]], ['시디즈 사무용 의자', '사무용 의자'], 0, ['의자|9|값', '|9|값', '|9|목록']], ['우산은 얼마예요', '우산', [['코멧 장우산', 9900]], ['코멧 3단 자동 우산', '3단 우산'], 0, ['우산|9|값', '우산|9|값', '우산|9|목록']],
        ['브라운은 없어?', '브라운 전기면도기', [['필립스 S5000 전기면도기', 99000], ['브라운 시리즈 9 전기면도기', 259000]], ['필립스 전기면도기 S5000', '전기면도기'], 0, ['브라운 전기면도기|2|추천', 'BRAUN 전기면도기|2|추천', 'BRAUN 전기면도기|2|목록']],
        ['제일 싼 자전거 알려줘', '자전거', [['자전거 헬멧 성인용', 15900], ['삼천리 자전거 26인치', 159000], ['알톤 자전거 하이브리드', 229000]], 0, 0, ['자전거|2|최저']],
        ['제일 싼 휴지 알려줘', '휴지', [['휴지통 5L', 3900], ['크리넥스 휴지 30롤', 21900]], 0, 0, ['휴지|2|추천', '휴지|2|추천', '휴지|2|목록']],
        ['제일 싼 라면 알려줘', '라면', [['농심 포테이토칩 과자', 1500], ['농심 신라면 40봉', 29900]], 0, 0, ['라면|2|추천', '라면|2|추천', '라면|2|목록']], ['제일 싼 샴푸 알려줘', '샴푸', [['강아지 샴푸 500ml', 7900], ['려 샴푸 500ml', 12900]], 0, 0, ['샴푸|2|최저']],
        ['강아지 샴푸 제일 싼 거', '강아지 샴푸', [['강아지 샴푸 500ml', 7900], ['려 샴푸 500ml', 5900]], 0, 0, ['강아지 샴푸|1|추천']],
        ['로봇청소기 추천해줘', '로봇청소기', [['LG 유선 청소기', 129000], ['로보락 로봇청소기', 590000]], 0, 0, ['로봇청소기|2|추천', '로봇청소기|2|추천', '로봇청소기|2|목록']],
        ['5살 킥보드 제일 싼 거', '5살 킥보드', [['아동용 덕 상하의 세트', 9010], ['룰루온 미니 킥보드 유아 3세 4세 5세', 38890]], 0, 0, ['5살 킥보드|2|최저']],
        ['책상 의자 세트 추천해줘', '책상 의자 세트', [['한샘 책상 의자 세트', 159000], ['시디즈 의자', 99000]], 0, 0, ['책상 의자 세트|1|추천']],
        ['USB 4포트 허브 추천해줘', 'USB 4포트 허브', [['USB 허브 7포트', 25900], ['USB 3.0 허브 4포트', 15900]], 0, 0, ['USB 4포트 허브|2|추천']],
        ['LED 3단 스탠드 추천해줘', 'LED 3단 스탠드', [['필립스 LED 스탠드', 39000]], 0, 0, ['LED 3단 스탠드|1|추천|모름 3단', 'LED 3단 스탠드|1|추천|모름 3단', 'LED 3단 스탠드|1|목록']],
        ['3포트 충전기 추천해줘', '3포트 충전기', [['65W 1포트 충전기', 19900], ['65W 3포트 충전기', 39900]], 0, 0, ['3포트 충전기|2|추천']],
        ['3in1 무선 충전기 추천해줘', '3in1 무선 충전기', [['2in1 무선 충전기', 29900], ['폴리폴 맥세이프 충전기 3in1 무선충전기', 39900]], 0, 0, ['3in1 무선 충전기|2|추천']],
        ['냄비 3종 세트 얼마야?', '냄비 3종 세트', [['테팔 냄비 5종 세트', 30000], ['테팔 냄비 3종 세트', 37000]], 0, 0, ['냄비 3종 세트|2|값', '냄비 3종 세트|2|값', '냄비 3종 세트|2|목록']],
        ['G502 LIGHTSPEED 얼마야?', '로지텍 G502 LIGHTSPEED', [['로지텍 G304 LIGHTSPEED 무선 마우스', 45000], ['로지텍 G502 LIGHTSPEED 무선 마우스', 99000]], 0, 0, ['로지텍 G502 LIGHTSPEED|2|값', 'G502 LIGHTSPEED|2|값', 'G502 LIGHTSPEED|2|값']],
        ['커봐야 27인치 모니터 추천해줘', '27인치 모니터', [['LG 모니터 32인치', 259000], ['LG 모니터 27인치', 199000]], 0, 0, ['27인치 모니터|2|추천']],
        ['작아도 500ml 텀블러 추천해줘', '500ml 텀블러', [['스탠리 텀블러 300ml', 30000], ['스탠리 텀블러 590ml', 37000]], 0, 0, ['500ml 텀블러|2|추천', '500ml 텀블러|2|추천', '500ml 텀블러|2|목록']],
        ['무거워도 1kg 노트북 추천해줘', '1kg 노트북', [['삼성 노트북 1.8kg', 990000], ['LG 그램 노트북 980g', 1590000]], 0, 0, ['1kg 노트북|2|추천', '1kg 노트북|2|추천', '1kg 노트북|2|목록']],
        ['길어도 3m 케이블 추천해줘', '3m 케이블', [['HDMI 케이블 5m', 12900], ['HDMI 케이블 2m', 7900]], 0, 0, ['3m 케이블|2|추천', '3m 케이블|2|추천', '3m 케이블|2|목록']],
        ['5~10kg 아령 추천해줘', '아령 5~10kg', [['아령 15kg', 39000], ['아령 7kg', 19000]], 0, 0, ['아령 5~10kg|2|추천', '5~10kg 아령|2|추천', '5~10kg 아령|2|목록']],
        ['4~6인용 텐트 추천해줘', '4~6인용 텐트', [['텐트 2인용', 59000], ['텐트 5인용', 99000]], 0, 0, ['4~6인용 텐트|2|추천', '4~6인용 텐트|2|추천', '4~6인용 텐트|2|목록']],
        ['65~75인치 티비 추천해줘', '티비 65~75인치', [['LG TV 55인치', 690000], ['LG TV 65인치', 990000]], 0, 0, ['티비 65~75인치|2|추천', '65~75인치 티비|2|추천', '65~75인치 티비|2|목록']],
        ['5만원 이내라면 다 좋아 이어폰 추천해줘', '이어폰', [['소니 이어폰', 79000], ['QCY 이어폰', 29000]], 0, 0, ['이어폰|2|추천', '이어폰|2|추천', '이어폰|2|목록']],
        ['오로라 땅콩 추천해줘', '오로라 땅콩', [['땅콩 세트', 12900], ['오로라 땅콩 1kg', 15900]], 0, 0, ['오로라 땅콩|2|추천']], ['버티컬 마우스 추천해줘', '버티컬 마우스', [['로지텍 무선 마우스', 19900], ['로지텍 버티컬 마우스', 59000]], 0, 0, ['버티컬 마우스|2|추천']],
        ['떠먹는 요거트 제일 싼 거', '떠먹는 요거트', [['떠먹는 요거트 딸기', 9900], ['요플레 떠먹는 요거트', 5900], ['매일 요거트', 3900]], 0, 0, ['떠먹는 요거트|2|추천']],
        ['짜먹는 홍삼 제일 싼 거', '짜먹는 홍삼', [['정관장 짜먹는 홍삼', 59000], ['홍삼 스틱', 29000]], 0, 0, ['짜먹는 홍삼|1|추천']], ['변색없는 목걸이 제일 싼 거', '변색없는 목걸이', [['변색없는 목걸이 써지컬', 19900], ['은 목걸이', 15900]], 0, 0, ['변색없는 목걸이|1|추천']],
        ['걸어놓는 방향제 제일 싼 거', '걸어놓는 방향제', [['걸어놓는 방향제', 9900], ['코멧 방향제', 3900]], 0, 0, ['걸어놓는 방향제|1|추천']], ['로보락 Q레보 추천해줘', '로보락 Q레보', [['샤오미 로봇청소기', 290000], ['로보락 Q 레보 S 로봇청소기', 790000]], 0, 0, ['로보락 Q레보|2|추천']],
        ['필립스에어프라이어5L 추천해줘', '필립스 에어프라이어 5L', [['쿠쿠 에어프라이어 5L', 99000], ['필립스 에어프라이어 5L', 159000]], 0, 0, ['필립스 에어프라이어 5L|2|추천', '필립스에어프라이어5L|2|추천', '필립스에어프라이어5L|2|추천']],
        ['샤오미 보조배터리20000mAh 추천해줘', '샤오미 보조배터리 20000mAh', [['앤커 보조배터리 20000mAh', 45900], ['샤오미 보조배터리 20000mAh', 25900]], 0, 0, ['샤오미 보조배터리 20000mAh|2|추천', '샤오미 보조배터리20000mAh|2|추천', '샤오미 보조배터리20000mAh|2|추천']],
        ['샤오미 플럭스캐패시터 추천해줘', '샤오미 플럭스캐패시터', [['다이소 수세미', 3000], ['코멧 컵', 5000]], 0, 0, ['샤오미 플럭스캐패시터|-|없음 샤오미 플럭스캐패시터']],
        ['제일 싼 가습기 추천해줘', '가습기', [['한일 가습기', 39000], ['코멧 가습기', 29000]], 0, [0, '한일 가습기가 가장 저렴해서 부담이 없어요.'], ['가습기|2|최저']],
        ['제일 싼 물티슈 알려줘', '물티슈', [['코멧 물티슈 100매 10팩', 12900], ['베베숲 물티슈', 9900], ['물티슈 70매 20팩', 19900]], 0, [2, '물티슈가 가장 저렴해요.'], ['물티슈|1|최저']],
        ['제일 싼 물티슈 골라줘', '물티슈', [['코멧 물티슈', 12900], ['베베숲 물티슈', 9900], ['물티슈 70매 20팩', 19900]], 0, [0, '코멧 물티슈가 가장 저렴해요.'], ['물티슈|2']],
        ['둘 중에 뭐가 더 싸?', '', [], [['한일 가습기', 39000], ['코멧 가습기', 29000]], [0, '한일 가습기가 더 저렴해요.'], ['|21|최저']],
        ['보여준 것 중에 제일 싼 거 뭐야?', '', [], [['한일 가습기', 39000], ['코멧 가습기', 29000], ['샤오미 가습기', 49000]], [0, '한일 가습기가 제일 저렴해요.'], ['|21|최저']],
        ['젠하이저 제품은 얼마야?', '젠하이저 이어폰', [['삼성 이어폰', 99000], ['젠하이저 이어폰', 159000]], ['소니 이어폰', '이어폰'], 0, ['젠하이저 이어폰|2|값', '젠하이저 이어폰|2|값', '젠하이저 이어폰|2|목록']],
        ['아이소이 제품은 얼마야?', '아이소이 선크림', [['라운드랩 선크림', 15900], ['아이소이 선크림', 19900]], ['닥터지 선크림', '선크림'], 0, ['아이소이 선크림|2|값', '아이소이 선크림|2|값', '아이소이 선크림|2|목록']],
        ['도루코 거는?', '도루코 전기면도기', [['필립스 전기면도기 A1', 99000], ['도루코 전기면도기 B2', 59000]], ['필립스 전기면도기 S5000', '전기면도기'], 0, ['도루코 전기면도기|2|추천', '도루코 전기면도기|2|추천', '도루코 전기면도기|2|목록']],
        ['도루코 제품은 얼마야?', '도루코 전기면도기', [['필립스 전기면도기 A1', 99000], ['도루코 전기면도기 B2', 59000]], ['필립스 전기면도기 S5000', '전기면도기'], 0, ['도루코 전기면도기|2|값', '도루코 전기면도기|2|값', '도루코 전기면도기|2|목록']],
        ['델은 없어?', '델 노트북', [['삼성 노트북', 990000], ['델 노트북', 890000]], ['LG 노트북', '노트북'], 0, ['델 노트북|2|추천', '델 노트북|2|추천', '델 노트북|2|목록']],
        ['려로 보여줘', '려 샴푸', [['도브 샴푸', 9900], ['려 샴푸', 12900]], ['케라시스 샴푸', '샴푸'], 0, ['려 샴푸/려|2|추천']],
        ['갤럭시탭 S9 FE 와이파이 모델 얼마야?', '갤럭시탭 S9 FE 와이파이', [['삼성 갤럭시탭 S9 FE 5G', 690000], ['삼성 갤럭시탭 S9 FE 와이파이', 590000]], ['애플 아이패드 11세대', '아이패드'], 0, ['갤럭시탭 S9 FE 와이파이|2|값', '갤럭시탭 S9 FE 와이파이 모델|2|값', '갤럭시탭 S9 FE 와이파이 모델|2|값']],
        ['27인치 이상 모니터 추천해줘', '27인치 이상 모니터', [['LG 모니터 24인치', 129000], ['삼성 모니터 32인치', 289000]], null, 0, ['27인치 모니터|2|추천', '27인치 모니터|2|추천', '27인치 모니터|2|목록']],
        ['27인치 이상 있어?', '27인치 모니터', [['LG 모니터 24인치', 129000], ['LG 모니터 27인치', 189000]], ['LG 모니터 24인치', '모니터'], 0, ['27인치 모니터|2|추천', '모니터 27인치|2|값', '모니터 27인치|2|목록']],
        ['27인치 이상짜리', '27인치 모니터', [['LG 모니터 24인치', 129000], ['LG 모니터 27인치', 189000]], ['LG 모니터 24인치', '모니터'], 0, ['27인치 모니터|2|추천', '모니터 27인치|2|값', '모니터 27인치|2|목록']],
        ['27인치 이하는?', '27인치 모니터', [['삼성 모니터 32인치', 289000], ['LG 모니터 27인치', 189000]], ['삼성 모니터 32인치', '모니터'], 0, ['27인치 모니터|2|추천', '모니터 27인치|2|값', '모니터 27인치|2|목록']],
        ['27인치 이상으로만 보여줘', '27인치 모니터', [['LG 모니터 24인치', 129000], ['LG 모니터 27인치', 189000]], ['LG 모니터 24인치', '모니터'], 0, ['27인치 모니터/27인치|2|추천', '모니터 27인치|2|추천', '모니터 27인치|2|목록']],
        ['270로 보여줘', '나이키 운동화 270', [['나이키 운동화 260mm', 89000], ['나이키 운동화 270mm', 89000]], ['나이키 운동화 260mm', '나이키 운동화'], 0, ['나이키 운동화 270|2|추천', '나이키 운동화 270|2|추천', '나이키 운동화 270|2|목록']],
        ['27인치는?', '27인치 모니터', [['LG 모니터 24인치', 129000], ['LG 모니터 22인치', 99000]], ['LG 모니터 24인치', '모니터'], 0, ['27인치 모니터|1|없음 27인치', '모니터 27인치|1|없음 27인치', '모니터 27인치|1|없음 27인치']],
        ['더 큰 거 있어?', '모니터', [['LG 모니터 24인치', 129000], ['LG 모니터 27인치', 189000], ['삼성 모니터 32인치', 289000]], ['LG 모니터 24인치', '모니터'], 0, ['모니터|2|추천', '모니터 27인치|2|값', '모니터 27인치|2|목록']],
        ['더 큰 거 있어?', '모니터', [['삼성 모니터 32인치', 289000], ['LG 모니터 24인치', 129000]], ['삼성 모니터 32인치', '모니터'], 0, ['모니터|2|없음 32인치 초과', '모니터 34인치|2|없음 32인치 초과', '모니터 34인치|2|없음 32인치 초과']],
        ['더 작은 거는?', '모니터', [['LG 모니터 24인치', 129000], ['삼성 모니터 22인치', 99000]], ['LG 모니터 24인치', '모니터'], 0, ['모니터|2|추천', '모니터 22인치|2|추천', '모니터 22인치|2|목록']],
        ['더 큰 걸로 보여줘', '큰 가습기', [['오아 가습기 3L', 49000], ['한일 가습기 5L', 72000]], ['오아 가습기 3L', '가습기'], 0, ['큰 가습기/대용량|2|추천', '가습기 대용량|2|추천', '가습기 대용량|2|목록']],
        ['더 가벼운 거 있어?', '가벼운 노트북', [['삼성 노트북 1.2kg', 890000], ['LG 그램 노트북 980g', 1290000]], ['삼성 노트북 1.2kg', '노트북'], 0, ['가벼운 노트북|2|추천', '노트북 가벼운|2|값', '노트북 가벼운|2|목록']],
        ['더 긴 거 있어?', '긴 HDMI 케이블', [['HDMI 케이블 2m', 6900], ['HDMI 케이블 5m', 12900]], ['HDMI 케이블 2m', 'HDMI 케이블'], 0, ['긴 HDMI 케이블|2|추천', 'HDMI 케이블 3m|2|값', 'HDMI 케이블 3m|2|목록']],
        ['더 큰 용량은 얼마야?', '아이폰 17 512GB', [['아이폰 17 256GB', 1290000], ['아이폰 17 512GB', 1590000]], ['아이폰 17 256GB', '아이폰 17'], 0, ['아이폰 17 512GB|2|값', '아이폰 17|2|값', '아이폰 17|2|목록']],
        ['더 큰 거 있어?', '스피커', [['브리츠 스피커', 49000], ['JBL 스피커', 99000]], ['브리츠 스피커', '스피커'], 0, ['스피커|2|추천|모름 더 큰지', '큰 스피커|2|추천|모름 더 큰지', '큰 스피커|2|목록|모름 더 큰지']],
        ['더 큰 거 있어?', '모니터', [['LG 24인치 모니터', 129000], ['LG 27인치 모니터', 189000], ['삼성 32인치 모니터', 289000]], [['LG 24인치 모니터', 129000], ['LG 27인치 모니터', 189000]], 0, ['모니터|3|추천', '모니터 32인치|3|값', '모니터 32인치|3|목록']],
        ['더 조용한 거 있어?', '조용한 가습기', [['오아 가습기 3L', 49000], ['한일 저소음 가습기 5L', 72000]], ['오아 가습기 3L', '가습기'], 0, ['조용한 가습기|2|추천', '조용한 가습기|2|추천', '조용한 가습기|2|목록']],
        ['더 좋은 거 없어?', '가습기', [['오아 가습기 3L', 49000], ['한일 가습기 5L', 72000]], ['오아 가습기 3L', '가습기'], 0, ['가습기|2|추천', '가습기|2|추천', '가습기|2|목록']],
        ['24인치보다 훨씬 큰 모니터 추천해줘', '24인치 초과 모니터', [['LG 모니터 24인치', 129000], ['LG 모니터 27인치', 189000]], null, 0, ['27인치 모니터|2|추천', '27인치 모니터|2|추천', '27인치 모니터|2|목록']],
        ['10kg 넘는 세탁기 추천해줘', '10kg 이상 세탁기', [['LG 세탁기 9kg', 390000], ['LG 세탁기 21kg', 890000]], null, 0, ['10kg 세탁기|2|추천', '10kg 세탁기|2|추천', '10kg 세탁기|2|목록']]
      ]) {
        const list = rows.map(([t, w], i) => item(i + 1, t, w)), [at, text] = Array.isArray(pick) ? pick : [pick, ''], many = Array.isArray(before) && Array.isArray(before[0]);
        const ctx = many ? seen(before.map(([t, w], i) => item(20 + i, t, w)), before[0][0].split(' ').pop()) : Array.isArray(before) ? seen([item(9, before[0], 59000)], before[1]) : before ? { context: [], input: { lastProduct: before, view: { source: 'chat' }, contextProducts: [], history: [{ role: 'user', content: before + ' 추천해줘' }, { role: 'assistant', content: `「${before}」 상품은 찾지 못했어요.` }] } } : {}, got = [];
        for (const mode of ['plan', 'noplan', 'down']) got.push(sum(await ask(q, list, { ...ctx, query, noplan: mode === 'noplan', down: mode === 'down', say: s => ({ text, picks: s.length ? [s[Math.min(at, s.length - 1)].ref] : [] }) }), text));
        check(got.every((g, i) => g === (want[i] || want[0])), `답 전체 — ${before ? `[${many ? before.length + '개' : Array.isArray(before) ? before[1] : before}] ` : ''}«${q}» (${rows.length}개)`, got);
      }
    }
  }

  section('후속 가격 비교 — 새 후보가 없거나 모델이 늦어도 실제 확인한 값으로 답한다');
  {
    const ctx = (rows, last = '스피커') => ({ context: rows, input: {
      contextProducts: rows.map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title })),
      view: { source: 'chat' }, lastProduct: last,
      history: [{ role: 'user', content: last + ' 추천해줘' }, { role: 'assistant', content: '추천해요.' }]
    } });
    const a = item(1, '브리츠 스피커', 49000), b = item(2, 'JBL 스피커', 99000),
      c = item(3, '보스 스피커', 159000), d = item(4, '소니 스피커', 39000), duplicate = item(5, 'JBL 스피커', 99000);
    const cases = [
      ['더 비싼 거 있어?', [b], [b], null, /더 비싼.*찾지 못했어요[\s\S]*JBL 스피커.*99,000원.*가장 비싸요/],
      ['더 비싼 거 있어?', [a,b], [a,b], null, /더 비싼.*찾지 못했어요[\s\S]*JBL 스피커.*99,000원.*가장 비싸요/],
      ['더 비싼 거 있어?', [b], [duplicate], null, /더 비싼.*찾지 못했어요[\s\S]*JBL 스피커.*99,000원.*가장 비싸요/],
      ['더 비싼 거 있어?', [b], [], null, /더 비싼.*찾지 못했어요[\s\S]*JBL 스피커.*99,000원.*가장 비싸요/],
      ['더 비싼 거 있어?', [b], [a,b,c], '3', /159,000원/],
      ['더 싼 거 있어?', [a], [a,b,d], '4', /39,000원/],
      ['또 있어?', [b], [b,duplicate], null, /보여 드린 상품 말고는 찾지 못했어요/],
      ['더 좋은 거 있어?', [b], [b,duplicate], null, /보여 드린 상품 말고는 찾지 못했어요/]
    ];
    for (const [q, context, rows, id, want] of cases) {
      for (const mode of ['plan', 'noplan', 'down']) {
        const x = await ask(q, rows, { ...ctx(context), query: '스피커', noplan: mode === 'noplan', down: mode === 'down',
          say: s => ({text: '', picks: s.length ? ['P1'] : []}) });
        check((id ? x.card && x.card.productId === id : !x.r.items.length) && want.test(x.r.text),
          '후속 비교 ' + mode + ' — ' + q + ' (' + rows.map(r => r.productId).join(',') + ')', x.r.text);
      }
    }
    for (const mode of ['plan', 'noplan', 'down']) {
      const x = await ask('더 비싼 거 있어?', [], { ...ctx([b]), query: '스피커', noplan: mode === 'noplan', down: mode === 'down',
        searchFailed: true, say: () => ({text: '', picks: []}) });
      check(!x.r.items.length && /상품 검색이 잘 되지 않아요/.test(x.r.text) && !/가장 비싸요/.test(x.r.text),
        '검색 자체에 실패했을 때 현재 상품이 가장 비싸다고 단정하지 않는다 — ' + mode, x.r.text);
    }
    for (const q of ['코덱 차이가 뭐야?', 'OLED랑 QLED 차이가 뭐야?', '반품은 어떻게 해?']) {
      const x = await ask(q, [], { down: true });
      check(!x.searched.length && !x.r.items.length && /지금은 답하기 어려워요/.test(x.r.text),
        '일반 질문에서 모델 장애는 상품 부재가 아니다 — ' + q, x.r.text);
    }
    const relative = { question: '더 비싼 거 있어?', over: 99000 };
    const min = C.budgetOf({budgetMin: 40000}, null, relative);
    const max = C.budgetOf({budgetMax: 90000}, null, relative);
    check(min.min === 99001 && !C.inBudget(a, min) && C.inBudget(c, min), '기존 최저 예산보다 현재 상품 가격이 높으면 현재 가격을 기준으로 한다', min);
    check(max.min === 99001 && !C.inBudget(a, max) && !C.inBudget(c, max), '기존 최대 예산과 가격 조건이 겹치지 않으면 더 싼 상품을 권하지 않는다', max);
  }
  console.log(`\n결과: ${pass} PASS / ${fail} FAIL\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
