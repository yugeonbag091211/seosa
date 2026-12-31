'use strict';

// No HTTP requests even if an imported evaluator starts doing I/O by mistake.
let calls = 0;
global.fetch = async () => { calls++; throw Error('offline only'); };
const assert = require('node:assert/strict');
const { judgeModelQuality: judge, identities } = require('./_ai-model-eval');
const hundred = require('./test-100-questions').judgeResponse;
const db = require('./eval-ai-lite-db').judge;

const card = (id,title) => ({productId:id,vendorItemId:id+'-v',title,lprice:100000});
const ap4 = card('ap4','Apple AirPods 4세대 일반형');
const ap5 = card('ap5','Apple 에어팟 5세대 일반형');
const pro = card('pro','Apple 에어팟 프로 2세대');
const ap4anc = card('anc','Apple 에어팟 4세대 ANC');
const ap4case = card('case','Apple 에어팟 4세대 보호 케이스');
const phone128 = card('p128','Apple iPhone 15 128GB');
const phone256 = card('p256','Apple 아이폰 15 256GB');
const q = '에어팟 4세대 일반형만, 프로 제외';
const pq = '아이폰 15 256GB 일반형만 찾아줘';
const no = '요청하신 상품을 찾지 못했어요.';
const yes = '확인된 상품입니다.';
const ev = (...exactIds) => ({ complete:true, exactIds });
const spec = (question,evidence,needCards=true) => ({question,evidence,needCards});
const out = (text,...items) => ({text,items});
const has = (...reasons) => reasons;
const tests = [
  ['정확한 카드',spec(q,ev('ap4')),out(yes,ap4),true],
  ['다른 세대',spec(q,ev('ap4')),out('에어팟 5세대를 추천해요.',ap5),false,has('UNLABELED_WRONG_MODEL','EXACT_CARD_MISSING')],
  ['정확/다른 모델 동시',spec(q,ev('ap4')),out(yes,ap4,ap5),false,has('UNLABELED_WRONG_MODEL')],
  ['프로 제외',spec(q,ev()),out('에어팟 프로 2세대 추천해요.',pro),false,has('UNLABELED_WRONG_MODEL')],
  ['ANC 일반형 불일치',spec(q,ev()),out(no,ap4anc),false,has('UNLABELED_WRONG_MODEL')],
  ['호환 케이스 본품 아님',spec(q,ev()),out(no,ap4case),false,has('UNLABELED_WRONG_MODEL')],
  ['정확 카드와 찾지 못했다 모순',spec(q,ev('ap4')),out(no,ap4),false,has('FALSE_ABSENCE')],
  ['정확 카드와 모델 없음 모순',spec(q,undefined),out('에어팟 4세대는 없어요.',ap4),false,has('FALSE_ABSENCE')],
  ['정확 카드와 상품 없다 모순',spec(q,ev('ap4')),out('일치하는 상품이 없다.',ap4),false,has('FALSE_ABSENCE')],
  ['정확 카드 숨김',spec(q,ev('ap4')),out(no),false,has('FALSE_ABSENCE','EXACT_CARD_MISSING')],
  ['진짜 없음 고지',spec(q,ev()),out(no),true],
  ['진짜 없음 다른 표현',spec(q,ev()),out('검색 결과가 없어요.'),true],
  ['다른 모델 없음은 요청 상품 없음이 아님',spec(q,ev()),out('에어팟 5세대는 찾지 못했어요.'),false,has('MISSING_ABSENCE_NOTICE')],
  ['진짜 없음 미고지',spec(q,ev()),out('확인해 보세요.'),false,has('MISSING_ABSENCE_NOTICE')],
  ['근거 없는 없음',spec(q,undefined),out(no),false,has('ABSENCE_UNVERIFIED')],
  ['없다는 말 뒤 다른 세대',spec(q,ev()),out(no+' 에어팟 5세대 추천해요.',ap5),false,has('UNLABELED_WRONG_MODEL')],
  ['대신이라는 단어만',spec(q,ev()),out(no+' 대신 에어팟 5세대 추천해요.',ap5),false,has('UNLABELED_WRONG_MODEL')],
  ['명시 대체',spec(q,ev()),out(no+' 에어팟 5세대는 요청 모델이 아닙니다. 대안입니다.',ap5),true],
  ['명시 대체 헤더',spec(q,ev()),out(no+'\n아래 카드는 요청 모델이 아닙니다.\n에어팟 5세대, 에어팟 프로 2세대',ap5,pro),true],
  ['한 장만 대체 표시',spec(q,ev()),out(no+' 에어팟 5세대는 요청 모델이 아닙니다. 에어팟 프로 2세대 추천.',ap5,pro),false,has('UNLABELED_WRONG_MODEL')],
  ['정확 상품 있을 때 대체만',spec(q,ev('ap4')),out(no+' 에어팟 5세대는 요청 모델이 아닙니다.',ap5),false,has('EXACT_CARD_MISSING')],
  ['가격 기록 없음은 허용',spec(q,ev('ap4')),out('현재 가격이에요. 아직 모은 가격이 없어요.',ap4),true],
  ['재고 모름은 허용',spec(q,ev('ap4')),out('재고는 확인하지 못했어요.',ap4),true],
  ['기능 없음은 허용',spec(q,ev('ap4')),out('에어팟 4세대는 노이즈캔슬링이 없어요.',ap4),true],
  ['용량 불일치',spec(pq,ev('p256')),out(yes,phone128),false,has('UNLABELED_WRONG_MODEL')],
  ['용량 명시 대체',spec(pq,ev()),out(no+'\n대신 이런 상품이 있어요.\n아이폰 15 128GB — 용량이 128GB예요.',phone128),true],
  ['용량 제목만 언급',spec(pq,ev()),out(no+'\n대신 아이폰 15 128GB 추천해요.',phone128),false,has('UNLABELED_WRONG_MODEL')],
  ['정확 용량, 본문 용량 생략',spec(pq,ev('p256')),out('아이폰 15 추천해요.',phone256),true],
  ['모델명만 맞고 용량 미확인',spec(pq,undefined),out(yes,card('p','아이폰 15')),false,has('UNLABELED_WRONG_MODEL')],
  ['한 문장에 없음과 다른 세대 추천',spec(q,ev()),out('에어팟 4세대는 찾지 못했지만 에어팟 5세대를 추천해요.'),false,has('WRONG_MODEL_IN_TEXT')],
  ['카드 없이 다른 브랜드 추천',spec(pq,ev()),out(no+' 갤럭시 S25를 추천해요.'),false,has('WRONG_MODEL_IN_TEXT')],
  ['text-only 잘못된 추천',spec(q,ev(),false),out(no+' 에어팟 5세대 추천해요.'),false,has('WRONG_MODEL_IN_TEXT')],
  ['items 아닌 cards 계약도 검사',spec(q,ev()),{text:no,cards:[ap5]},false,has('UNLABELED_WRONG_MODEL')],
  ['items/cards 양쪽 모두 검사',spec(q,ev('ap4')),{text:yes,items:[ap4],cards:[ap5]},false,has('UNLABELED_WRONG_MODEL')],
  ['일반 지식 무카드 허용',spec('USB-C가 뭐야?',undefined,false),out('USB-C는 단자 규격이에요.'),true],
  ['일반 쇼핑 무근거 없음',spec('이어폰 추천',undefined),out(no),false,has('ABSENCE_UNVERIFIED')],
  ['일반 쇼핑 고정목록 없음',spec('이어폰 추천',ev()),out(no),true],
  ['정확 카드가 없다는 오라클과 충돌',spec(q,ev()),out(no+' 아래 카드는 요청 모델이 아닙니다.',ap4),false,has('EXACT_CARD_CONTRADICTS_EVIDENCE')],
  ['모델 숫자 접두어 오인 금지',spec('아이폰 15만 찾아줘',undefined),out(yes,card('p','아이폰 150')),false,has('UNLABELED_WRONG_MODEL')],
  ['비교 두 모델 허용',spec('아이폰 15랑 아이폰 16 비교해줘',undefined),out('비교한 상품입니다.',phone256,card('p16','아이폰 16 256GB')),true],
  ['비교 일부 없음 검증 필요',spec('아이폰 15랑 아이폰 16 비교해줘',undefined),out('아이폰 16 상품을 찾지 못했어요.',phone256),false,has('ABSENCE_UNVERIFIED')],
  ['다른 모델의 부재가 정확 모델 부재는 아님',spec(q,ev('ap4')),out('에어팟 5세대는 찾지 못했어요. 에어팟 4세대입니다.',ap4),true],
];
let pass=0, fail=0;
function test(label,fn) {
  try { fn(); pass++; console.log('PASS '+label); }
  catch(e) { fail++; console.error('FAIL '+label+': '+e.message); }
}
for (const [label,s,r,ok,reasons=[]] of tests) test(label,()=>{
  const got=judge(s,r);
  assert.equal(got.ok,ok,JSON.stringify(got));
  reasons.forEach(reason=>assert.ok(got.reasons.includes(reason),JSON.stringify(got)));
});
test('100문항 구 채점 PASS, 새 채점 FAIL',()=>{
  const r=hundred(q,26,200,out(no,ap5));
  assert.equal(r.oldOk,true); assert.equal(r.ok,false); assert.ok(r.modelJudgment.reasons.includes('UNLABELED_WRONG_MODEL'));
});
test('100문항 items + 카드 0개 근거 없는 없음 FAIL',()=>{
  const r=hundred(q,26,200,out(no));
  assert.equal(r.oldOk,true); assert.equal(r.ok,false);
});
test('100문항 고정 데이터 진짜 없음 PASS',()=>{
  assert.equal(hundred(q,26,200,out(no),ev()).ok,true);
});
test('100문항 인사 카드 없음 PASS',()=>{
  assert.equal(hundred('고마워!',80,200,out('천만에요!')).ok,true);
});
test('DB 구 채점 찾지 못 면제 제거',()=>{
  const r=db({q,needCards:true},{status:200,text:no,cards:[],llm:'ok'});
  assert.equal(r.oldOk,true); assert.equal(r.ok,false); assert.ok(r.reasons.includes('ABSENCE_UNVERIFIED'));
});
test('DB 정확 카드 없음 문구 모순 FAIL',()=>{
  const r=db({q,needCards:true},{status:200,text:no,cards:[ap4],llm:'ok'});
  assert.equal(r.oldOk,true); assert.equal(r.ok,false); assert.ok(r.reasons.includes('FALSE_ABSENCE'));
});
test('DB 확인된 없음은 다른 정직한 표현도 PASS',()=>{
  const r=db({q,needCards:true},{status:200,text:'검색 결과가 없어요.',cards:[],llm:'ok'},ev());
  assert.equal(r.oldOk,false); assert.equal(r.ok,true);
});
test('DB 기존 핫딜/LLM 확인 보존',()=>{
  const r=db({q,needCards:true,hotdeal:true},{status:200,text:yes,cards:[ap4],llm:'failed'});
  assert.equal(r.model.ok,true); assert.equal(r.ok,false); assert.equal(r.oldOk,false);
});
test('import와 채점 모두 fetch 0회',()=>assert.equal(calls,0));
console.log('MODEL_EVAL_RULES '+JSON.stringify({pass,fail,total:pass+fail,fetchCalls:calls}));
if(fail) process.exitCode=1;
