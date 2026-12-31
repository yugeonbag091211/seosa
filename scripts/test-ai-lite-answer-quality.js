'use strict';

// Actual handler with structured search and answer fixtures, zero live calls.
process.env.AI_LITE_ENABLED = '1';
const H = require('./_ai-chat-harness');
const V = require('../api/_ai-verdict');
const CAT = require('./_ai-eval-catalog');
const assert = require('node:assert/strict');
CAT.PRODUCTS.forEach(p => H.addProduct(p));
const plan = query => ({ search: true, query, queries: [query], maxPrice: null, minPrice: null });
const cases = [
  ['갤럭시 A35 128GB 지금 결제 가격만 찾아줘', '갤럭시 A35 128GB', 'PH-A35', 'PH-A35-V1', 499000],
  ['갤럭시탭 S9 FE 지금 결제 가격만 찾아줘', '갤럭시탭 S9 FE', 'TB-S9FE', 'TB-S9FE-V1', 479000],
  ['필립스 에어프라이어 HD9252 지금 결제 가격만 찾아줘', '필립스 에어프라이어 HD9252', 'AP-PHILIPS', 'AP-PHILIPS-V1', 139000],
  ['갤럭시 S25 512GB 아이시블루 단일 옵션의 재고 가격을 조회해 줘', '갤럭시 S25 512GB 아이시블루', 'PH-S25', 'PH-S25-512', 1298000],
  ['맥북 에어 M3 스타라이트 단일 옵션의 재고 가격을 조회해 줘', '맥북 에어 M3 스타라이트', 'LT-MBA-STAR', 'LT-MBA-STAR-V', 1350000],
  ['갤럭시탭 S9 FE 가격 알려 줘', '갤럭시탭 S9 FE', 'TB-S9FE', 'TB-S9FE-V1', 479000]
];
let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log('PASS ' + label); }
  catch (err) { failed++; console.error('FAIL ' + label + ': ' + err.message); }
}
(async () => {
  for (const [question, query, pid, vid, price] of cases) {
    const r = await H.ask({ question, engine: 'lite' }, {
      litePlan: plan(query), liteAnswer: { text: '일치하는 상품을 확인하지 못했어요.', picks: [] }
    });
    check(question, () => {
      assert.equal(r.body.engine, 'lite');
      assert.ok((r.body.items || []).some(c => c.productId === pid && c.vendorItemId === vid && Number(c.lprice) === price), JSON.stringify(r.body));
      assert.match(r.body.text, new RegExp(price.toLocaleString('en-US')));
      assert.doesNotMatch(r.body.text, /일치하는 상품을 확인하지 못|조건에 맞는 상품을 찾지 못/);
      assert.match(r.body.text, /결제|판매처/);
      if (/재고/.test(question)) {
        assert.match(r.body.text, /재고[^\n]*(?:판매처에서 확인|확인하지 않|알 수 없)/);
        assert.doesNotMatch(r.body.text, /재고(?:가|는)?\s*(?:있어요|충분|확보)/);
      }
    });
  }
  // Explicit regression and positive controls: same numeric amount is not proof of the same price claim.
  const lines = [
    { name: '버즈3 블랙', title: '버즈3 블랙', price: 139000, listPrice: 179000, history: { low: 135000, avg30: 142000, high: 148000 } },
    { name: '버즈3 화이트', title: '버즈3 화이트', price: 99000, listPrice: 179000, history: { low: 95000, avg30: 101000, high: 103500 } }
  ];
  for (const [sentence, bad] of [
    ['버즈3 블랙의 기록상 최저가는 95,000원입니다.', true],
    ['버즈3 블랙의 기록상 최저가는 139,000원입니다.', true],
    ['버즈3 화이트의 현재가는 135,000원입니다.', true],
    ['버즈3 블랙의 30일 평균가는 101,000원입니다.', true],
    ['버즈3 블랙의 현재가는 179,000원입니다.', true],
    ['화이트의 현재가는 135,000원입니다.', true],
    ['버즈3 블랙의 기록상 최저가는 135,000원입니다.', false],
    ['버즈3 화이트의 현재가는 99,000원입니다.', false],
    ['버즈3 블랙의 30일 평균가는 142,000원입니다.', false],
    ['버즈3 화이트의 정가는 179,000원입니다.', false]
  ]) {
    const r = V.check(sentence, lines, null, '가격 기록을 알려줘');
    check(sentence, () => {
      if (bad) {
        assert.equal(r.text, '');
        assert.ok(r.dropped.some(x => ['PRICE_OWNER', 'PRICE_FIELD'].includes(x)), JSON.stringify(r));
      } else assert.equal(r.text, sentence, JSON.stringify(r));
    });
  }
  check('offline: no external requests or DB writes', () => {
    assert.equal(H.counters.external, 0);
    assert.equal(H.counters.dbWrites, 0);
  });
  console.log(`LITE_ANSWER_QUALITY ${passed}/${passed + failed} PASS; paid API calls 0, external ${H.counters.external}, DB writes ${H.counters.dbWrites}`);
  if (failed) process.exitCode = 1;
})().catch(e => { console.error(e); process.exitCode = 1; });
