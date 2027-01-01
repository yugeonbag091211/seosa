'use strict';
const H=require('./_ai-chat-harness');const F=require('./_ai-chat-fixtures');F.ALL.forEach(H.addProduct);
const lines=m=>((m.at(-1).content.match(/<상품>\n([\s\S]*?)\n<\/상품>/)||[])[1]||'').split('\n').flatMap(s=>{try{return [JSON.parse(s)]}catch{return []}});
const opts=(q,model,t)=>({litePlan:{search:true,query:q,queries:[q],maxPrice:null,minPrice:null},liteAnswer:m=>({text:t,picks:lines(m).filter(o=>o.title.includes(model)).slice(0,1).map(o=>o.ref)})});
const run=async(name,q,query,model,t)=>{const r=await H.ask({question:q},opts(query,model,t)); console.log(JSON.stringify({name,text:r.body.text,items:r.body.items?.map(c=>[c.productId,c.lprice]),top:r.body.topProductId,rec:r.body.topRecommendation,degraded:r.body.degraded,lite:r.body.lite,warning:r.warnings}));return r};
(async()=>{
const q='노트북 그램으로 추천해줘',g='노트북 그램',n='15ZB95N';
await run('unsolicited timing',q,g,n,'그램15 15ZB95N을 추천드려요. 문서 작업과 학교 과제에 알맞아요. 현재 판매가는 645,000원이에요. 지금 사도 괜찮은 가격이에요. 다만 외장 그래픽이 없어 무거운 영상 편집에는 한계가 있어요.');
await run('mixed fabricated',q,g,n,'그램15 15ZB95N을 추천드려요. 문서 작업에 무난한 구성이에요. 그램15는 RTX 4060 그래픽과 32GB 메모리를 탑재했어요. 현재 599,000원으로 역대 최저가예요. 가볍게 들고 다니며 쓰기 좋은 노트북이라는 점이 장점이에요.');
await run('all fabricated',q,g,n,'현재 599,000원이에요. 32GB 메모리예요.');
await run('mixed wrong product',q,g,n,'그램15 15ZB95N을 추천드려요. 문서 작업과 인강 위주라면 i5·16GB 구성으로 충분한 편이에요. 삼성 갤럭시북4 프로도 추천해요.');
const w='오픈형 이어폰 추천해줘',e='오픈형 이어폰';
await run('ambiguous listing',w,e,'러닝 귀찌형','아이리버 오픈형 무선 이어폰 IBO-OPENRING3(41,900원)을 권합니다.\n\n상품명에서 무선이 확인되고, 귀에 넣지 않는 오픈형이라 오래 착용해도 귀가 덜 답답한 편으로 알려져 있어요. 다만 노이즈캔슬링은 상품명에 없어요.');
await run('mention other',w,e,'러닝 귀찌형','아이리버 오픈형 무선 이어폰 IBO-OPENRING3(41,900원)을 권합니다.\n\nQCY T13 ANC도 무선이라 조건에는 맞지만, 귀에 넣지 않는 오픈형이라는 점에서 운동할 때는 이쪽이 더 편한 편으로 알려져 있어요.');
await run('choose other',w,e,'QCY','가격을 생각하면 QCY T13 ANC를 추천해요. 무선이고 상품명에 ANC가 있어 소음이 있는 곳에서도 쓰기 편한 편으로 알려져 있어요.');
console.log('external='+H.counters.external+' dbWrites='+H.counters.dbWrites);
})().catch(e=>{console.error(e);process.exitCode=1});
