#!/usr/bin/env node
'use strict';
/*
 * AI lite 엔진 오프라인 테스트 (api/_ai-lite.js). 외부 호출 0회 — LLM·검색·DB 는 전부 가짜.
 *
 * 지키는 것: 코드가 맡은 것(가격·상품·링크·결론·조건)과 실패 시 동작, 그리고 «기본은 lite, 0 이면 기존 엔진».
 */
process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'test-auth-secret-lite';
const Lite = require('../api/_ai-lite');

let pass = 0, fail = 0;
function check(cond, label, extra) {
  if (cond) { pass++; console.log(`  PASS ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${extra !== undefined ? ' — ' + extra : ''}`); }
}
function section(t) { console.log(`\n[${t}]`); }

const ROWS = [
  { productId: '101', vendorItemId: '9001', title: '소니 WF-1000XM5 무선 이어폰', lprice: 289000, oprice: 359000, savePct: 19,
    mall: '쿠팡', isCoupang: true, link: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=101&itemId=1&vendorItemId=9001', image: '' },
  { productId: '102', vendorItemId: '9002', title: '애플 에어팟 프로 2', lprice: 319000, oprice: 359000, savePct: 11,
    mall: '쿠팡', isCoupang: true, link: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=102&itemId=2&vendorItemId=9002', image: '' },
  { productId: '103', vendorItemId: '9003', title: 'QCY T13 무선 이어폰', lprice: 19900, oprice: 0, savePct: 0,
    mall: '쿠팡', isCoupang: true, link: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=103&itemId=3&vendorItemId=9003', image: '' }
];
const HIST = { '101': { count: 40, low: 279000, lowDate: '2026-11-20', high: 359000, avg30: 299000, trendPct: -3.2,
  lastPrice: 289000, lastDate: '2026-12-06', historyDays: 60, points: [] } };

function makeDeps(o = {}) {
  const calls = { chat: [], search: [] };
  const deps = {
    calls,
    chat: async req => {
      calls.chat.push(req);
      if (req.role === 'classify') return o.plan !== undefined ? o.plan : { ok: true, text: '{"search":true,"query":"무선 이어폰","maxPrice":null,"minPrice":null}' };
      return o.answer !== undefined ? o.answer : { ok: true, finish: 'stop', text: '{"text":"[P1] 이 289,000원으로 30일 평균보다 싸요.","picks":["P1","P3"]}' };
    },
    search: async (q, ms) => { calls.search.push(q); return o.search !== undefined ? o.search : { ok: true, items: ROWS.map(r => ({ ...r })) }; },
    attachHistory: async items => { items.forEach(it => { if (HIST[it.productId]) it.hist = HIST[it.productId]; }); },
    resolveContext: async () => ({ verified: o.context || [] }),
    selectorsFrom: cp => (Array.isArray(cp) ? cp : []).map(x => ({ productId: x.productId })),
    today: () => '2026-12-06'
  };
  return deps;
}

(async () => {
  section('1. shouldUse — 2단계: 기본 lite');
  check(Lite.shouldUse({ engine: 'lite' }, {}), 'AI_LITE_ENABLED 가 없어도 기본은 lite');
  check(!Lite.shouldUse({ engine: 'lite' }, { AI_LITE_ENABLED: '0' }), 'AI_LITE_ENABLED=0 이면 기존 엔진');
  check(Lite.shouldUse({}, { AI_LITE_ENABLED: '1' }), '켜져 있으면 engine 미지정도 lite');
  check(Lite.shouldUse({ engine: 'lite' }, { AI_LITE_ENABLED: '1' }), 'engine:lite 명시도 탄다');
  check(!Lite.shouldUse({ engine: 'legacy' }, { AI_LITE_ENABLED: '1' }), 'engine:legacy 면 기존 엔진');
  check(!Lite.shouldUse(null, { AI_LITE_ENABLED: '1' }), 'body 없으면 안 탄다');

  section('2. 정상 흐름 — 검색 → AI → 카드');
  {
    const d = makeDeps();
    const r = await Lite.answer({ question: '무선 이어폰 추천' }, d);
    check(d.calls.search[0] === '무선 이어폰', 'AI 가 정한 검색어로 검색', d.calls.search[0]);
    check(r.engine === 'lite' && r.items.length === 2, '고른 상품 2개가 카드로', r.items.length);
    check(r.items[0].productId === '101' && r.items[1].productId === '103', '카드 순서 = AI 추천 순');
    check(/소니 WF-1000XM5/.test(r.text) && !/\[?P1\]?/.test(r.text), '답변의 [P1] 은 상품명으로 바뀐다', r.text);
    check(/289,000원/.test(r.text), '데이터에 있는 금액은 그대로');
    const prompt = d.calls.chat[1].messages[d.calls.chat[1].messages.length - 1].content;
    check(/"avg30":299000/.test(prompt) && /"verdict"/.test(prompt), 'AI 에게 가격 기록·서버 판정을 준다');
    check(r.items.every(c => /^https:\/\/link\.coupang\.com\//.test(c.link)), '카드 링크는 서버 값(제휴 링크)', r.items.map(c => c.link).join(' '));
  }

  section('3. 가격 — 지어낸 금액이면 AI 문장을 버린다');
  {
    const d = makeDeps({ answer: { ok: true, finish: 'stop', text: '{"text":"[P1] 은 지금 249,000원이에요!","picks":["P1"]}' } });
    const r = await Lite.answer({ question: '소니 이어폰 얼마야' }, d);
    check(!/249,000/.test(r.text), '데이터에 없는 249,000원은 나가지 않는다', r.text);
    check(r.lite.gate.includes('UNVERIFIED_PRICE'), '사유 기록: UNVERIFIED_PRICE');
    check(r.items.length > 0 && /가격 기록 기준/.test(r.text), '대신 데이터만으로 답하고 카드는 보여 준다');
  }
  {
    const d = makeDeps({ answer: { ok: true, finish: 'stop', text: '{"text":"예산 30만원 안에서는 [P1] 이 좋아요.","picks":["P1"]}' } });
    const r = await Lite.answer({ question: '30만원 이하 이어폰' }, d);
    check(/30만원/.test(r.text) && !r.lite.gate.includes('UNVERIFIED_PRICE'), '사용자가 말한 예산 금액은 되받아도 된다', r.text);
  }

  section('4. 상품 — 목록에 없는 번호는 버린다');
  {
    const d = makeDeps({ answer: { ok: true, finish: 'stop', text: '{"text":"[P7] 추천해요","picks":["P7","P2","P2"]}' } });
    const r = await Lite.answer({ question: '이어폰 추천' }, d);
    check(r.items.length === 1 && r.items[0].productId === '102', '없는 P7·중복 P2 는 빠지고 P2 하나만', r.items.map(c => c.productId).join(','));
  }

  section('5. 예산 — 코드가 먼저 거른다');
  {
    const d = makeDeps({ plan: { ok: true, text: '{"search":true,"query":"무선 이어폰","maxPrice":50000,"minPrice":null}' },
      answer: { ok: true, finish: 'stop', text: '{"text":"[P1] 추천","picks":["P1"]}' } });
    const r = await Lite.answer({ question: '5만원 이하 이어폰' }, d);
    const prompt = d.calls.chat[1].messages[d.calls.chat[1].messages.length - 1].content;
    check(!/289000/.test(prompt) && /19900/.test(prompt), 'AI 는 예산 밖 상품을 아예 못 본다');
    check(r.items.length === 1 && r.items[0].productId === '103', '카드도 예산 안 상품만');
  }

  section('6. 실패해도 멈추지 않는다');
  {
    const r = await Lite.answer({ question: '이어폰 추천' }, makeDeps({ answer: { ok: false, text: '', reason: '5xx' } }));
    check(r.lite.llm === 'failed' && r.items.length === 3 && /가격 기록 기준/.test(r.text), 'AI 실패 → 데이터로 답 + 카드');
  }
  {
    const r = await Lite.answer({ question: '이어폰 추천' }, makeDeps({ answer: { ok: true, finish: 'length', text: '{"text":"[P1] 은 정말' } }));
    check(r.lite.llm === 'truncated' && !/정말$/.test(r.text), '잘린 답은 내보내지 않는다');
  }
  {
    const d = makeDeps({ plan: { ok: true, text: '음 검색이 필요해 보여요' } });
    const r = await Lite.answer({ question: '갤럭시 버즈 3 프로 최저가' }, d);
    check(d.calls.search[0] === '갤럭시 버즈 3 프로' && !r.lite.planned, '계획 JSON 이 깨지면 질문에 적힌 상품 이름으로 검색', d.calls.search[0]);
  }
  {
    const r = await Lite.answer({ question: '이어폰 추천' }, makeDeps({ search: { ok: false, items: [] }, answer: { ok: false } }));
    check(r.items.length === 0 && /검색이 잘 되지 않아요/.test(r.text), '검색 실패 + AI 실패 → 솔직하게 안내');
  }

  section('7. 잡담 — 검색 안 하고 상품도 안 지어낸다');
  {
    const d = makeDeps({ plan: { ok: true, text: '{"search":false,"query":"","maxPrice":null,"minPrice":null}' },
      answer: { ok: true, finish: 'stop', text: '{"text":"안녕하세요! 찾는 상품이 있으면 말씀해 주세요.","picks":["P1"]}' } });
    const r = await Lite.answer({ question: '안녕' }, d);
    check(d.calls.search.length === 0 && r.items.length === 0 && /안녕하세요/.test(r.text), '검색 0회 · 카드 0개 · 답은 그대로');
  }
  {
    const d = makeDeps({ plan: { ok: true, text: '{"search":false}' },
      answer: { ok: true, finish: 'stop', text: '{"text":"보통 10만원쯤 해요","picks":[]}' } });
    const r = await Lite.answer({ question: '좋은 이어폰 가격대가 어때' }, d);
    check(!/10만원/.test(r.text), '상품 없이 금액을 지어내면 버린다', r.text);
  }

  section('7b. 금액 읽기');
  {
    const W = Lite._internal.wonAmounts;
    check(JSON.stringify(W('보통 10만원쯤, 3만 5천원, 5천원, 289,000원, 29.9만원대')) === JSON.stringify([100000, 35000, 299000, 5000, 289000]),
      '만원·천원·숫자원 꼴을 모두 읽는다', JSON.stringify(W('보통 10만원쯤, 3만 5천원, 5천원, 289,000원, 29.9만원대')));
    check(W('2개 들어 있고 3년 보증').length === 0, '금액이 아닌 숫자는 안 읽는다');
  }

  section('8. 링크 — 답변 속 URL 은 지운다');
  {
    const d = makeDeps({ answer: { ok: true, finish: 'stop', text: '{"text":"[P2] 여기서 사세요 https://evil.example/buy","picks":["P2"]}' } });
    const r = await Lite.answer({ question: '에어팟' }, d);
    check(!/https?:\/\//.test(r.text), 'URL 제거', r.text);
  }

  section('9. 화면 상품 후속 질문 — 서버가 확인한 상품만 쓴다');
  {
    const d = makeDeps({ plan: { ok: true, text: '{"search":false}' }, context: [{ ...ROWS[1] }],
      answer: { ok: true, finish: 'stop', text: '{"text":"[P1] 은 지금 319,000원이에요.","picks":["P1"]}' } });
    const r = await Lite.answer({ question: '이거 지금 사도 돼?', contextProducts: [{ productId: '102', lprice: 1000 }] }, d);
    check(d.calls.search.length === 0 && r.items.length === 1 && r.items[0].productId === '102', '검색 없이 화면 상품으로 답');
    check(r.items[0].lprice === 319000, '가격은 브라우저 값(1,000원)이 아니라 서버 값');
  }

  section('10. cleanLlmArtifacts — JSON 잔해 정리');
  {
    const C = Lite._internal.cleanLlmArtifacts;
    // 버그 1: picks JSON 배열 누출
    check(C('추천합니다 picks=["P2","P3"]').indexOf('picks') < 0,
      'picks=["P2","P3"] 제거');
    check(C('추천합니다 picks:["P1"]').indexOf('picks') < 0,
      'picks:["P1"] 제거');
    // 버그 2: 빈 배열 누출
    check(C('추천할 상품이 없습니다 []').indexOf('[]') < 0,
      '빈 배열 [] 제거');
    check(C('데이터 {} 없음').indexOf('{}') < 0,
      '빈 객체 {} 제거');
    // 버그 3: 연속 쉼표
    check(C('으로는,,,') === '으로는,',
      '연속 쉼표를 하나로');
    check(C('좋아요,.') === '좋아요.',
      '쉼표+마침표 → 마침표만');
    // 따옴표 안 P-ref 벗기기
    check(C('"P2" 추천합니다') === 'P2 추천합니다',
      '"P2" → P2 (stripRefs 가 잡을 수 있게)');
    // 안전성
    check(C('') === '', '빈 문자열 안전');
    check(C(null) === '', 'null 안전');
    check(C('일반 텍스트 입니다') === '일반 텍스트 입니다', '일반 텍스트 변경 없음');
  }

  section('11. 통합: JSON 잔해가 최종 텍스트에 나오지 않는다');
  {
    // picks JSON 이 텍스트에 삽입된 경우
    const d1 = makeDeps({ answer: { ok: true, finish: 'stop',
      text: '{"text":"이 상품 추천합니다 picks=[\\"P1\\",\\"P2\\"]","picks":["P1","P2"]}' } });
    const r1 = await Lite.answer({ question: '이어폰 추천' }, d1);
    check(r1.text.indexOf('picks') < 0, 'picks= 최종 텍스트에서 사라짐', r1.text);

    // 빈 배열이 텍스트에 삽입된 경우
    const d2 = makeDeps({ answer: { ok: true, finish: 'stop',
      text: '{"text":"추천할 상품이 없습니다 []","picks":[]}' } });
    const r2 = await Lite.answer({ question: '할인 상품' }, d2);
    check(r2.text.indexOf('[]') < 0, '빈 배열 최종 텍스트에서 사라짐', r2.text);
  }

  section('12. 기존 엔진에 연결');
  {
    const fs = require('fs');
    const src = fs.readFileSync(require('path').join(__dirname, '..', 'api', 'ai.js'), 'utf8');
    const at = src.indexOf('Lite.shouldUse(body)');
    check(at > src.indexOf("guard(req, res, { name: 'ai'") && at > src.indexOf('identify(req)'), 'lite 도 같은 신원 확인·속도 제한 뒤에 탄다');
  }

  section('13. eval 2026-12-13 — 금액 표기');
  {
    const I = Lite._internal;
    const known = new Set([379000, 1940250]);
    check(I.formatBareWon('WH-1000XM5 는 379000입니다.', known) === 'WH-1000XM5 는 379,000원입니다.', '원 없는 금액 → 379,000원', I.formatBareWon('WH-1000XM5 는 379000입니다.', known));
    check(/1,940,250원/.test(I.formatBareWon('아이폰 18 Pro 는 1940250', known)), '문장 끝 금액도');
    check(I.formatBareWon('60000mAh 대용량, A1707 2016', known) === '60000mAh 대용량, A1707 2016', '용량·모델코드·연도는 그대로');
    const d = makeDeps({ answer: { ok: true, finish: 'stop', text: '{"text":"소니는 249000입니다.","picks":["P1"]}' } });
    const r = await Lite.answer({ question: '소니 얼마' }, d);
    check(!/249/.test(r.text) && r.lite.gate.includes('UNVERIFIED_PRICE'), '원 없이 쓴 지어낸 금액도 막는다', r.text);
    const d2 = makeDeps({ answer: { ok: true, finish: 'stop', text: '{"text":"「소니 WF-1000XM5」는 289000입니다.","picks":["P1"]}' } });
    const r2 = await Lite.answer({ question: '소니 얼마' }, d2);
    check(/289,000원입니다/.test(r2.text), 'AI 답의 데이터 금액은 쉼표·원 붙여 나간다', r2.text);
  }

  section('14. eval 2026-12-13 — 상품 이름이 잘리지 않는다');
  {
    const I = Lite._internal;
    check(I.shortName('[평생 A/S] 볼티움 블루투스 무선 오픈형 공기전도 이어폰 에어코어 VTU-A600, 그래파이트 그레이, 에어코어') === '볼티움 블루투스 무선 오픈형 공기전도 이어폰 에어코어',
      '앞 광고 괄호·옵션 나열을 떼고 낱말 경계에서 줄인다', I.shortName('[평생 A/S] 볼티움 블루투스 무선 오픈형 공기전도 이어폰 에어코어 VTU-A600, 그래파이트 그레이, 에어코어'));
    check(I.shortName('소니 WH-1000XM5') === '소니 WH-1000XM5', '짧은 이름은 그대로');
    check(!/…/.test(I.shortName('필립스 무선 ENC노이즈캔슬링 블루투스 이어폰 고음질 장시간 재생 방수 기능')), '«…» 를 붙이지 않는다');
    const d = makeDeps({ answer: { ok: true, finish: 'stop', text: '{"text":"[P1] 또는 [P3]도 좋아요.","picks":["P1","P3"]}' } });
    const r = await Lite.answer({ question: '이어폰 추천' }, d);
    check(/「소니 WF-1000XM5 무선 이어폰」 또는 「QCY T13 무선 이어폰」도/.test(r.text), '혹시 쓴 [P1] 도 온전한 이름으로', r.text);
    const prompt = d.calls.chat[1].messages[d.calls.chat[1].messages.length - 1].content;
    check(/"name":"소니 WF-1000XM5 무선 이어폰"/.test(prompt) && /"priceText":"289,000원"/.test(prompt), 'AI 에게 짧은 이름·표기 금액을 준다');
  }

  section('15. eval 2026-12-13 — 일반 지식 질문은 설명한다');
  {
    check(/일반 지식/.test(Lite._internal.ANSWER_SYSTEM) && /상식으로/.test(Lite._internal.ANSWER_SYSTEM), '답변 지침이 용어 설명을 허용한다');
    const d = makeDeps({ plan: { ok: true, text: '{"search":false,"query":"","queries":[],"maxPrice":null,"minPrice":null}' },
      answer: { ok: true, finish: 'stop', text: '{"text":"OLED 는 픽셀이 스스로 빛을 내고, LCD 는 백라이트를 씁니다.","picks":[]}' } });
    const r = await Lite.answer({ question: 'OLED랑 LCD 차이가 뭐야' }, d);
    check(d.calls.search.length === 0 && /백라이트/.test(r.text), '검색 없이 설명이 그대로 나간다', r.text);
  }

  section('16. eval 2026-12-13 — 비교는 상품마다 따로 찾는다');
  {
    const A = [{ productId: 'a1', title: 'Apple 에어팟 프로 2 USB-C', lprice: 319000, link: 'https://link.coupang.com/re/a1' },
      { productId: 'a2', title: '에어팟 프로 2 호환 실리콘 케이스', lprice: 9900, link: 'https://link.coupang.com/re/a2' }];
    const B = [{ productId: 'b1', title: '갤럭시 버즈3 프로 호환 실리콘 이어팁 세트', lprice: 12800, link: 'https://link.coupang.com/re/b1' },
      { productId: 'b2', title: '삼성전자 갤럭시 버즈3 프로 블루투스 이어폰', lprice: 269000, link: 'https://link.coupang.com/re/b2' }];
    const d = makeDeps({
      plan: { ok: true, text: '{"search":true,"query":"에어팟 프로 2","queries":["에어팟 프로 2","갤럭시 버즈3 프로"],"maxPrice":null,"minPrice":null}' },
      answer: { ok: true, finish: 'stop', text: '{"text":"둘을 비교해요.","picks":["P1","P2"]}' }
    });
    d.search = async q => { d.calls.search.push(q); return { ok: true, items: (/버즈/.test(q) ? B : A).map(x => ({ ...x })) }; };
    const r = await Lite.answer({ question: '에어팟 프로 2랑 갤럭시 버즈3 프로 비교해줘' }, d);
    check(d.calls.search.length === 2, '검색어 2개로 따로 검색', d.calls.search.join(' | '));
    const prompt = d.calls.chat[1].messages[d.calls.chat[1].messages.length - 1].content;
    check(/에어팟 프로 2 USB-C/.test(prompt) && /버즈3 프로 블루투스 이어폰/.test(prompt), '두 본품이 모두 AI 에게 간다');
    check(!/케이스/.test(prompt) && !/이어팁/.test(prompt), '본품을 찾을 땐 케이스·이어팁은 빠진다');
    check(r.items.map(c => c.productId).join(',') === 'a1,b2', '카드도 두 본품', r.items.map(c => c.productId).join(','));
  }
  {
    const I = Lite._internal;
    const only = [{ title: '아이패드 미니 케이스' }, { title: '아이패드 미니 보조배터리 거치대' }];
    check(I.mainOnly('아이패드 미니', only).length === 2, '부속만 있으면 비우지 않고 그대로 (AI 가 «본품 없음» 이라 말한다)');
    check(/본품은 찾지 못했다/.test(I.ANSWER_SYSTEM), '답변 지침: 부속을 본품처럼 추천하지 않는다');
  }

  section('17. eval 2026-12-13 — 0건이면 질문에 적힌 상품 이름으로 한 번 더');
  {
    const d = makeDeps({ plan: { ok: true, text: '{"search":true,"query":"3만원대 기계식 키보드 유선","queries":["3만원대 기계식 키보드 유선"],"maxPrice":39999,"minPrice":30000}' },
      answer: { ok: true, finish: 'stop', text: '{"text":"「QCY T13 무선 이어폰」을 추천해요.","picks":["P3"]}' } });
    let n = 0;
    d.search = async q => { d.calls.search.push(q); n++; return n === 1 ? { ok: true, items: [] } : { ok: true, items: ROWS.map(x => ({ ...x })) }; };
    const r = await Lite.answer({ question: '3만원대 기계식 키보드' }, d);
    check(d.calls.search.length === 2 && d.calls.search[1] === '기계식 키보드' && r.lite.retried, '두 번째는 금액을 뺀 상품 이름', d.calls.search.join(' | '));
    check(/3만원대.*minPrice 30000, maxPrice 39999/.test(Lite._internal.PLAN_SYSTEM), '계획 지침: «N만원대» 범위를 알려 준다');
  }
  {
    const d = makeDeps({ plan: { ok: true, text: '{"search":true,"query":"무선 이어폰","maxPrice":null,"minPrice":null}' } });
    const r = await Lite.answer({ question: '이어폰 추천' }, d);
    check(d.calls.search.length === 1 && d.calls.search[0] === '무선 이어폰' && r.items.length > 0, 'queries 없이 query 만 와도 그대로 동작');
  }

  section('18. eval 2026-12-13 2차 — 상태 표시·꺾쇠·상태 검색어');
  {
    const I = Lite._internal;
    check(I.shortName('Apple 에어팟 프로 2 액티브 노이즈 캔슬링 블루투스 이어폰 중고 C타입') === 'Apple 에어팟 프로 2 액티브 노이즈 캔슬링 블루투스 (중고)',
      '잘린 이름에 (중고) 가 남는다', I.shortName('Apple 에어팟 프로 2 액티브 노이즈 캔슬링 블루투스 이어폰 중고 C타입'));
    check(/\(해외판\)$/.test(I.shortName('삼성전자 갤럭시 버즈3 프로 노이즈 캔슬링 블루투스 무선 이어폰 아랍어 버전')), '아랍어 버전 → (해외판)');
    check(/\(부품\)$/.test(I.shortName('(새제품) 에어팟 프로 2세대 C타입 왼쪽 이어폰 유닛 프로2 한쪽 단품')), '한쪽 유닛 → (부품)');
    check(I.shortName('닌텐도스위치 본체 단품 중고 조이콘') === '닌텐도스위치 본체 단품 중고 조이콘', '이름에 이미 있으면 다시 붙이지 않는다');
    check(I.shortName('소니 WH-1000XM5') === '소니 WH-1000XM5', '상태 말 없으면 그대로');
    check(I.fixQuotes('「A」는 «17,910원», «Allilio 공기청정기»는') === '「A」는 17,910원, 「Allilio 공기청정기」는', '금액 꺾쇠는 벗기고 이름 꺾쇠는 「」로');
    const d = makeDeps({ answer: { ok: true, finish: 'stop', text: '{"text":"「소니 WF-1000XM5 무선 이어폰」은 «289,000원»이에요.","picks":["P1"]}' } });
    const r = await Lite.answer({ question: '소니 얼마' }, d);
    check(/289,000원이에요/.test(r.text) && !/«|»/.test(r.text), '최종 답에 꺾쇠가 남지 않는다', r.text);
    check(/새 제품.*넣지 않는다/.test(I.PLAN_SYSTEM), '계획 지침: «새 제품» 같은 상태 말은 검색어에서 뺀다');
    check(/괄호 표시\(중고/.test(I.ANSWER_SYSTEM), '답변 지침: 중고·해외판 표시를 알린다');
  }

  section('19. eval 3차 준비 — 예산 밖 안내·가격 차이·막연한 질문');
  {
    const d = makeDeps({ plan: { ok: true, text: '{"search":true,"query":"무선 이어폰","queries":["무선 이어폰"],"maxPrice":1000,"minPrice":null}' },
      answer: { ok: true, finish: 'stop', text: '{"text":"예산 안에는 없어요. 가장 싼 건 「QCY T13 무선 이어폰」 19,900원이에요. 예산을 늘려도 될까요?","picks":["P1"]}' } });
    const r = await Lite.answer({ question: '1000원짜리 무선 이어폰' }, d);
    const prompt = d.calls.chat[1].messages[d.calls.chat[1].messages.length - 1].content;
    check(/<예산밖>/.test(prompt) && /"price":19900/.test(prompt) && !/289000/.test(prompt), 'AI 에게 예산 밖 최저가 하나만 참고로 준다');
    check(/19,900원/.test(r.text) && !r.lite.gate.includes('UNVERIFIED_PRICE'), '예산 밖 최저가는 말해도 된다', r.text);
    check(r.items.length === 0 && r.lite.outsideBudget, '예산 밖 상품은 카드로 안 나간다');
  }
  {
    const d = makeDeps({ plan: { ok: true, text: '{"search":true,"query":"무선 이어폰","queries":["무선 이어폰"],"maxPrice":1000,"minPrice":null}' },
      answer: { ok: false } });
    const r = await Lite.answer({ question: '1000원짜리 무선 이어폰' }, d);
    check(/예산 밖에서 가장 가까운 건 「QCY T13 무선 이어폰」 19,900원/.test(r.text), 'AI 실패해도 예산 밖 최저가를 안내', r.text);
  }
  {
    const d = makeDeps({ plan: { ok: true, text: '{"search":true,"query":"무선 이어폰","queries":["무선 이어폰"],"maxPrice":400000,"minPrice":null}' } });
    await Lite.answer({ question: '40만원 이하 이어폰' }, d);
    const prompt = d.calls.chat[1].messages[d.calls.chat[1].messages.length - 1].content;
    check(!/<예산밖>/.test(prompt), '예산 안에 상품이 있으면 예산 밖 안내는 없다');
  }
  {
    const I = Lite._internal;
    check(/절반 안팎/.test(I.ANSWER_SYSTEM) && /병행수입/.test(I.ANSWER_SYSTEM), '답변 지침: 같은 모델 큰 가격 차이는 구성 확인을 권한다');
    check(/선물 추천/.test(I.PLAN_SYSTEM) && /대표 품목/.test(I.PLAN_SYSTEM), '계획 지침: 막연한 질문은 대표 품목 2~3개로 검색');
  }

  section('20. stripModifiers — 추천·가성비 수식어 제거');
  {
    const I = Lite._internal;
    check(I.stripModifiers('목 아파 안마기 추천해줘') === '안마기', 'stripModifiers: 증상+추천 제거', I.stripModifiers('목 아파 안마기 추천해줘'));
    check(I.stripModifiers('캠핑 의자 가성비 추천') === '캠핑 의자', 'stripModifiers: 가성비+추천 제거', I.stripModifiers('캠핑 의자 가성비 추천'));
    check(I.stripModifiers('러닝화 추천 10만원대') === '러닝화 10만원대', 'stripModifiers: 추천만 제거, 예산은 보존', I.stripModifiers('러닝화 추천 10만원대'));
    check(I.stripModifiers('에어팟 프로 2') === '에어팟 프로 2', 'stripModifiers: 수식어 없으면 그대로', I.stripModifiers('에어팟 프로 2'));
    check(I.stripModifiers('재택 모니터 추천 가성비') === '재택 모니터', 'stripModifiers: 여러 수식어 제거', I.stripModifiers('재택 모니터 추천 가성비'));
  }

  section('21. ANSWER_SYSTEM — 일반 지식 fallback 확장');
  {
    const I = Lite._internal;
    check(/구매 시기/.test(I.ANSWER_SYSTEM), '답변 지침: 구매 시기 질문은 상식으로 답한다');
    check(/종류 비교/.test(I.ANSWER_SYSTEM) || /종류 차이/.test(I.ANSWER_SYSTEM), '답변 지침: 종류 비교 질문은 상식으로 답한다');
    check(/고르는 법/.test(I.ANSWER_SYSTEM), '답변 지침: 고르는 법 질문은 상식으로 답한다');
  }

  console.log(`\n결과: ${pass} PASS / ${fail} FAIL\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
