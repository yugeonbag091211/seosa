'use strict';
// Actual Lite.answer with fixed catalog/LLM. Never import a live API handler.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
let blocked = 0;
const deny = () => { blocked++; throw Error('C fixture: external I/O blocked'); };
global.fetch = deny;
for (const name of ['node:http','node:https']) {
  const m = require(name); m.request = m.get = deny;
}
const net = require('node:net'); net.connect = net.createConnection = net.Socket.prototype.connect = deny;
require('node:tls').connect = deny;
const load = Module._load;
Module._load = function(r, ...args) {
  if (r === 'pg' || /(?:^|[/\\])_(?:supabase|neonpg)(?:\.js)?$/.test(r)) return new Proxy({}, { get: deny });
  return load.call(this, r, ...args);
};
const Lite = require('../api/_ai-lite');
const { judgeModelQuality } = require('./_ai-model-eval');

const question = '에어팟 5세대 일반형 최저가 찾아줘';
const row = (id,title,price) => ({
  productId: String(id), vendorItemId: String(id+100000), title, lprice: price, oprice: price,
  mall: '쿠팡', isCoupang: true, link: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey='+id+'&itemId='+id+'&vendorItemId='+(id+100000), image: ''
});
const exact = row(9100000009, 'Apple AirPods 5 일반형 블루투스 이어폰', 399000);
const other = [row(9100000001, 'Apple 에어팟 4세대 일반형',199000), row(9100000002,'에어팟 프로 2세대',209000)];
function deps(rows) {
  return {
    chat: async req => {
      const plan = { search:true, query:question, queries:[question], maxPrice:null, minPrice:null };
      const hasRef = /"ref":"P1"/.test(req.messages.at(-1).content);
      const answer = hasRef ? { text:'[P1]을 추천해요.',picks:['P1'] } : { text:'조건에 맞는 상품을 찾지 못했어요.',picks:[] };
      return { ok:true, finish:'stop', text:JSON.stringify(req.role === 'classify' ? plan : answer) };
    },
    search: async () => ({ok:true, items:rows.map(r=>({...r}))}),
    attachHistory: async () => {}, resolveContext: async () => ({verified:[]}),
    selectorsFrom:()=>[], drops:async()=>[], catalog:async()=>[], today:()=> '2026-12-31'
  };
}
(async () => {
  const responses = {};
  for (const [mode,rows,expected] of [['exact',[...other,exact],[exact.productId]],['alternatives',other,[]],['empty',[],[]]]) {
    const r = await Lite.answer({question},deps(rows));
    const judge = judgeModelQuality({question, needCards:true, evidence:{complete:true,exactIds:expected}},r);
    assert.ok(judge.ok, mode+': '+JSON.stringify(judge));
    if (mode === 'exact') {
      assert.equal(r.modelStatus,undefined);
      assert.ok(r.items.length && r.items.every(c=>c.productId===exact.productId && c.alternative!==true));
    } else {
      assert.equal(r.modelStatus,'missing');
      assert.match(r.text,/찾지 못|확인하지 못/);
      assert.equal(r.topRecommendation,undefined);
      assert.equal(r.topProductId,undefined);
      if (mode === 'alternatives') {
        assert.equal(r.itemRole,'alternatives');
        assert.ok(r.items.length && r.items.every(c=>c.alternative===true));
      } else assert.equal(r.items.length,0);
    }
    const {remember,...response}=r;
    responses[mode] = response;
    console.log('PASS',mode,'modelStatus=',r.modelStatus||'normal','cards=',r.items.length);
  }
  assert.equal(blocked,0);
  const target = path.join(__dirname,'..','reports','ai-model-ui-c-fixtures.json');
  fs.writeFileSync(target,JSON.stringify({question,fixtureOnly:true,responses},null,2)+'\n','utf8');
  console.log('C_MODEL_STATUS 3/3 PASS; real external calls 0; blocked attempts 0');
})().catch(e=>{console.error(e.stack||e);process.exitCode=1});
