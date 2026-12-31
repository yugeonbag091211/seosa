import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAiAnswer, splitAiCards } from '../lib/parse.ts';

const row = (id,extra={})=>({productId:id,vendorItemId:id+'-v',mall:'쿠팡',title:'고정 상품 '+id,lprice:100000,...extra});
const regular = row('exact');
const alt = row('alt',{alternative:true});
const signed = {text:'**요청한 상품을 찾지 못했어요.**',turnSig:'opaque-signature',topProductId:'alt',topRecommendationRef:'old-ref',followups:['추천 상품 더 보기']};
test('exact card remains ordinary and recommendation ref is preserved',()=>{
  const a=parseAiAnswer({...signed,text:'요청 상품이에요.',topProductId:'exact',items:[regular]});
  assert.equal(a.modelMissing,false);
  const g=splitAiCards(a);
  assert.deepEqual(g.regular.map(p=>p.productId),['exact']);
  assert.equal(g.alternatives.length,0);
  assert.equal(a.topRecommendationRef,'old-ref');
});
test('whole response alternative marker is recognized even without per-card flag',()=>{
  const a=parseAiAnswer({...signed,itemRole:'alternatives',items:[row('alt')]});
  assert.equal(a.modelMissing,true);
  assert.equal(splitAiCards(a).regular.length,0);
  assert.equal(splitAiCards(a).alternatives.length,1);
  assert.equal(a.topProductId,'');
  assert.equal(a.topRecommendationRef,'');
  assert.equal(a.followups.length,0);
  assert.equal(a.text,signed.text);
  assert.equal(a.turnSig,signed.turnSig);
});
test('mixed results are partitioned; a mismatching top pointer is discarded',()=>{
  const a=parseAiAnswer({...signed,items:[alt,regular,row('old',{identityNote:'다른 옵션: 512GB'})]});
  const g=splitAiCards(a);
  assert.equal(a.modelMissing,false);
  assert.deepEqual(g.regular.map(p=>p.productId),['exact']);
  assert.deepEqual(g.alternatives.map(p=>p.productId),['alt','old']);
  assert.equal(a.topProductId,'');
  assert.equal(a.topRecommendationRef,'');
});
test('explicit missing and legacy absent-no-card state render no normal or alternative rows',()=>{
  for(const fields of [{modelStatus:'missing'},{lite:{absent:'none'}}]){
    const a=parseAiAnswer({...signed,...fields,items:[]});
    assert.equal(a.modelMissing,true);
    assert.deepEqual(splitAiCards(a),{regular:[],alternatives:[]});
    assert.equal(a.topRecommendationRef,'');
  }
});
test('explicit missing cannot turn an unmarked card into an exact recommendation',()=>{
  const a=parseAiAnswer({...signed,modelStatus:'missing',items:[regular]});
  assert.deepEqual(splitAiCards(a),{regular:[],alternatives:[]});
});
test('a conversational no-card answer does not imply that a model is missing',()=>{
  const a=parseAiAnswer({text:'가격 기록이 아직 없어요.',items:[],topRecommendationRef:'prior-ref'});
  assert.equal(a.modelMissing,false);
  assert.equal(a.topRecommendationRef,'prior-ref');
});
