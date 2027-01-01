'use strict';
// Semantic regression for the actual structured Lite contract. Legacy tests remain unchanged.
const assert=require('node:assert/strict');
const H=require('./_ai-chat-harness'),F=require('./_ai-chat-fixtures'),AC=require('../api/_aicontext');
F.ALL.forEach(H.addProduct);
const lines=m=>((m.at(-1).content.match(/<상품>\n([\s\S]*?)\n<\/상품>/)||[])[1]||'').split('\n').flatMap(s=>{try{return [JSON.parse(s)]}catch{return []}});
const opts=(q,model,t)=>({litePlan:{search:true,query:q,queries:[q],maxPrice:null,minPrice:null},liteAnswer:m=>({text:typeof t==='function'?t(lines(m)):t,picks:lines(m).filter(o=>o.title.includes(model)).slice(0,1).map(o=>o.ref)})});
const run=(q,query,model,t)=>H.ask({question:q},opts(query,model,t));
let pass=0,fail=0;
function check(name,fn){try{fn();pass++;console.log('PASS '+name)}catch(e){fail++;console.error('FAIL '+name+' — '+e.message)}}
const text=r=>r.body.text,card=r=>r.body.items[0],gate=r=>r.body.lite.gate;
(async()=>{
 const q='노트북 그램으로 추천해줘',g='노트북 그램',n='15ZB95N';
 const a=await run(q,g,n,'그램15 15ZB95N을 추천드려요. 문서 작업과 학교 과제에 알맞아요. 현재 판매가는 645,000원이에요. 지금 사도 괜찮은 가격이에요. 다만 외장 그래픽이 없어 무거운 영상 편집에는 한계가 있어요.');
 check('valid prose survives while model timing assertion is removed; only evidence-based server timing remains',()=>{assert.match(text(a),/문서 작업과 학교 과제/);assert.match(text(a),/영상 편집에는 한계/);assert.doesNotMatch(text(a),/지금 사도 괜찮은 가격/);assert.ok(gate(a).includes('TIMING_REPEAT'));assert.equal(card(a).productId,F.GRAM_15.pid)});
 const mixed=await run(q,g,n,'그램15 15ZB95N을 추천드려요. 문서 작업에 무난한 구성이에요. 그램15는 RTX 4060 그래픽과 32GB 메모리를 탑재했어요. 현재 599,000원으로 역대 최저가예요. 가볍게 들고 다니며 쓰기 좋은 노트북이라는 점이 장점이에요.');
 check('false hardware and price deleted without losing truthful surrounding sentences',()=>{assert.doesNotMatch(text(mixed),/RTX 4060|32GB|599,000|역대 최저/);assert.match(text(mixed),/문서 작업에 무난한 구성/);assert.match(text(mixed),/들고 다니며 쓰기 좋은/);assert.ok(!mixed.body.degraded)});
 const all=await run(q,g,n,'현재 599,000원이에요. 32GB 메모리예요.');
 check('all evidence-free prose is replaced by verified server answer and flagged degraded',()=>{assert.equal(all.body.degraded,true);assert.doesNotMatch(text(all),/599,000|32GB/);assert.match(text(all),/645,000원/);assert.equal(card(all).productId,F.GRAM_15.pid)});
 const wrong=await run(q,g,n,'그램15 15ZB95N을 추천드려요. 문서 작업과 인강 위주라면 i5·16GB 구성으로 충분한 편이에요. 삼성 갤럭시북4 프로도 추천해요.');
 check('unlisted recommendation removed, verified recommendation and reasoning retained',()=>{assert.doesNotMatch(text(wrong),/갤럭시북/);assert.match(text(wrong),/그램15 15ZB95N을 추천드려요/);assert.match(text(wrong),/문서 작업과 인강/);assert.ok(!wrong.body.degraded);assert.ok(gate(wrong).includes('UNLISTED_PRODUCT'))});
 const w='오픈형 이어폰 추천해줘',e='오픈형 이어폰';
 const amb=await run(w,e,'러닝 귀찌형','아이리버 오픈형 무선 이어폰 IBO-OPENRING3(41,900원)을 권합니다.\n\n상품명에서 무선이 확인되고, 귀에 넣지 않는 오픈형이라 오래 착용해도 귀가 덜 답답한 편으로 알려져 있어요. 다만 노이즈캔슬링은 상품명에 없어요.');
 check('ambiguous same-model listing-price claim removed but verified card and valid prose retained',()=>{assert.doesNotMatch(text(amb),/41,900원\)을 권/);assert.match(text(amb),/오픈형이라 오래 착용해도/);assert.ok(gate(amb).includes('AMBIGUOUS_PRICE_OWNER'));assert.equal(card(amb).productId,F.OPENRING_A.pid);assert.equal(amb.body.topRecommendation.productId,F.OPENRING_A.pid)});
 const mention=await run(w,e,'러닝 귀찌형','아이리버 오픈형 무선 이어폰 IBO-OPENRING3(41,900원)을 권합니다.\n\nQCY T13 ANC도 무선이라 조건에는 맞지만, 귀에 넣지 않는 오픈형이라는 점에서 운동할 때는 이쪽이 더 편한 편으로 알려져 있어요.');
 check('mentioning another candidate does not overwrite verified recommendation identity',()=>{assert.doesNotMatch(text(mention),/41,900원\)을 권/);assert.ok(gate(mention).includes('AMBIGUOUS_PRICE_OWNER'));assert.equal(mention.body.topRecommendation.productId,F.OPENRING_A.pid);assert.match(text(mention),/QCY T13 ANC도 무선/)});
 const other=await run(w,e,'QCY','가격을 생각하면 QCY T13 ANC를 추천해요. 무선이고 상품명에 ANC가 있어 소음이 있는 곳에서도 쓰기 편한 편으로 알려져 있어요.');
 check('selected eligible candidate owns text and top card; unconfirmed form is disclosed',()=>{assert.match(text(other),/QCY T13 ANC/);assert.match(text(other),/오픈형.*적혀 있지 않아요/);assert.equal(card(other).productId,other.body.topRecommendation.productId);assert.match(card(other).title,/QCY/)});
 // Secure price continuity through actual frontend-style context selectors.
 const stored=H.tables.products.find(it=>it.product_id===F.GRAM_15.pid), listing=H.catalog.find(it=>it.productId===F.GRAM_15.pid);
 listing.lprice=Number(stored.lprice)+100000;
 const s=H.session();
 const first=await s.say(q,opts(g,n,'그램15 15ZB95N을 추천해요.'));
 check('first search observation is signed; internal provenance metadata is not public',()=>{assert.equal(AC.verifyRecommendationRef(s.prevTopRef)?.searchPrice,listing.lprice);assert.equal(first.body.items[0].lprice,listing.lprice);assert.ok(!('remember' in first.body));assert.ok(!('fromSearch' in first.body.topRecommendation));assert.ok(!('price' in first.body.topRecommendation))});
 const ctx={productId:F.GRAM_15.pid,vendorItemId:F.GRAM_15.vid,mall:'쿠팡',lprice:1,title:'위조 가격'};
 const follow=await s.say('지금 사는 게 좋을까?',{contextProducts:[ctx],view:{source:'chat'},liteAnswer:{text:'무조건 지금 사세요.',picks:['P1']}});
 check('conflicting same-offer price with visible context removes buy verdict and price-alert',()=>{assert.equal(follow.searches,0);assert.equal(follow.body.priceConflict.earlierSearchPrice,listing.lprice);assert.equal(follow.body.priceConflict.storedPrice,Number(stored.lprice));assert.equal(card(follow).productId,F.GRAM_15.pid);assert.ok(!card(follow).call&&!follow.body.alert);assert.match(card(follow).note,/결제 가격 미확인/);assert.doesNotMatch(text(follow),/무조건 지금 사세요|지금 사도 좋은 값/);assert.equal(AC.verifyRecommendationRef(s.prevTopRef).searchPrice,listing.lprice)});
 const reason=await s.say('이거 왜 추천했어?',{liteAnswer:{text:'가격 기록상 무조건 구매하셔야 해요.',picks:['P1']}});
 check('explanation keeps both observations and suppresses unsupported buy claims',()=>{assert.equal(reason.llmMain,0);assert.equal(reason.searches,0);assert.equal(reason.body.priceConflict.earlierSearchPrice,listing.lprice);assert.match(text(reason),/두 가격은 확인한 시점이/);assert.ok(!card(reason).call&&!reason.body.alert);assert.doesNotMatch(text(reason),/무조건 구매/)});
 listing.lprice=Number(stored.lprice)+50000;
 const revised=await s.say(q,opts(g,n,'그램15 15ZB95N을 추천해요.'));
 check('actual new search replaces observation with newly signed price, not an arbitrary browser value',()=>{assert.ok(revised.searches>0);assert.equal(AC.verifyRecommendationRef(s.prevTopRef).searchPrice,listing.lprice);assert.equal(card(revised).lprice,listing.lprice)});
 check('offline fixtures only',()=>{assert.equal(H.counters.external,0);assert.equal(H.counters.dbWrites,0)});
 console.log(`G_STRUCTURED_MEMORY ${pass}/${pass+fail} PASS`);if(fail)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
