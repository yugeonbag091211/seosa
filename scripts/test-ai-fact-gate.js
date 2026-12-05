'use strict';
process.env.NODE_ENV = 'test';
process.env.SEOSA_TEST_MALL = 'TEST_MALL';
const assert=require('node:assert/strict');
const {applyFactGate}=require('../api/_ai-fact-gate');
let pass=0,fail=0;
const a={productId:'P1',vendorItemId:'V1',mall:'쿠팡',title:'삼성 이어폰',lprice:95000};
const b={productId:'P2',vendorItemId:'V2',mall:'쿠팡',title:'소니 헤드셋',lprice:110000};
const base={trustedCards:[a,b],eligibleItems:[a,b],enforceBudget:true,maxPrice:120000};
function check(name,body,opts,expect){
 const r=applyFactGate(body,{...base,...opts});
 const ok=expect==='PASS'?r.failures.length===0:r.failures.includes(expect);
 if(ok){pass++;console.log('PASS',name)}else{fail++;console.error('FAIL',name,r.failures)}
}
check('valid',{text:'추천',items:[a]},null,'PASS');
check('unknown product',{text:'추천',items:[{...a,productId:'fake'}]},null,'UNKNOWN_PRODUCT_ID');
check('different option',{text:'추천',items:[{...a,vendorItemId:'bad'}]},null,'UNKNOWN_PRODUCT_ID');
check('different merchant',{text:'추천',items:[{...a,mall:'TEST_MALL'}]},null,'UNKNOWN_PRODUCT_ID');
check('wrong price',{text:'추천',items:[{...a,lprice:1}]},null,'PRICE_MISMATCH');
check('over budget',{text:'추천',items:[b]},{maxPrice:100000},'BUDGET_VIOLATION');
check('price lookup bypass',{text:'가격',items:[b]},{enforceBudget:false},'PASS');
check('excluded brand',{text:'추천',items:[a]},{excludedBrands:['삼성']},'EXCLUDED_BRAND_VIOLATION');
check('cross product',{text:'추천',items:[{...a,evidence:[{product_id:'P2',field:'price',value:'110000'}]}]},null,'CROSS_PRODUCT_EVIDENCE');
check('false price evidence',{text:'추천',items:[{...a,evidence:[{product_id:'P1',field:'price',value:'50000'}]}]},null,'PRICE_MISMATCH');
check('unsupported history',{text:'지난달 최저가 기록했습니다',items:[a]},{historyQuestion:true,historyVerified:false},'UNSOURCED_PRICE_HISTORY');
check('honest unknown history',{text:'지난달 최저가 자료가 부족해 확인할 수 없어요',items:[a]},{historyQuestion:true,historyVerified:false},'PASS');
check('verified history',{text:'지난달 최저가 95000원',items:[a]},{historyQuestion:true,historyVerified:true},'PASS');
check('wrong highlighted card',{text:'추천',items:[a],topRecommendation:{...b}},null,'CROSS_PRODUCT_EVIDENCE');
const affiliateCard={productId:'AD1',mall:'TEST_MALL',title:'일상용 무선 헤드셋',lprice:99000};
const affiliateInternal={...affiliateCard,vendorItemId:'INTERNAL-OPTION'};
check('non-Coupang private option ID is not required on public card',
 {text:'추천',items:[affiliateCard]}, {trustedCards:[affiliateCard],eligibleItems:[affiliateInternal]}, 'PASS');
check('ambiguous non-Coupang option match must be rejected',
 {text:'추천',items:[affiliateCard]}, {trustedCards:[affiliateCard],
 eligibleItems:[affiliateInternal,{...affiliateInternal,vendorItemId:'OTHER'}]}, 'UNKNOWN_PRODUCT_ID');
check('non-Coupang price mismatch must be rejected',
 {text:'추천',items:[affiliateCard]}, {trustedCards:[affiliateCard],
 eligibleItems:[{...affiliateInternal,lprice:100000}]}, 'UNKNOWN_PRODUCT_ID');

// 묶음(canonical) 카드는 2026-12-05 삭제 — 표시가(displayPrice)로 예산·가격 검사를 우회할 수 없다.
const fakeGroup={productId:'GROUP',mall:'대표판매처',title:'소니 헤드셋 묶음',lprice:199000,
 isCanonicalGroup:true,displayPrice:189000,canonicalLowestMerchant:'최저판매처'};
check('displayPrice no longer bypasses budget',
 {text:'최저가 추천',items:[fakeGroup]}, {trustedCards:[fakeGroup],eligibleItems:[{...fakeGroup}],
 maxPrice:190000, enforceBudget:true},'BUDGET_VIOLATION');

console.log('FACT_GATE_SUMMARY',JSON.stringify({asked:pass+fail,pass,fail,external:0,dbWrites:0}));
if(fail)process.exitCode=1;
