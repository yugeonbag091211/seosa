'use strict';
const assert = require('node:assert/strict');
const Module = require('node:module');
const titles = ['MSI RTX 3060 그래픽카드', 'MSI 지포스 RTX 5060 Ti',
  'AFOX 라데온 RX 580', 'MSI RTX 3050', 'AFOX GeForce GT730',
  '그래픽카드 지지대', 'ADATA DDR4 램', 'MSI RTX 5070', 'RTX 4060', 'GTX 1060'];
const candidates = titles.map((title, i) => ({
  title, productId: String(9000000000+i), lprice: 50000+i*10000, oprice: 50000+i*10000,
  link: 'https://www.coupang.com/vp/products/'+(9000000000+i),
  image: 'https://example.test/gpu.png'
}));
function mock(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = Object.assign(new Module(id), {filename:id,id,loaded:true,exports});
}
let calls = 0;
mock('../api/_coupang', {searchCoupang: async (_q, opts) => {
  calls++;
  assert.equal(opts.limit, 10);
  return {items:candidates, from:'api'};
}});
mock('../api/_supabase', {from(){throw Error('Unexpected DB access')},rpc(){throw Error('Unexpected RPC')}});
const shop = require('../api/_shop');
const http = require('../api/_http');
http.applyCors = () => true;
require('../api/_ratelimit').guard = () => true;
require('../api/_morph-analyzer').ensureReady = async () => {};
let saved = null;
shop.saveProducts = async (_q, rows) => {saved=rows;};
require('../api/_trust').attachTrust = async () => {};
require('../api/_facets').attachPriceChange = async () => {};
const handler = require('../api/search');
(async () => {
  const direct = await shop.searchAll('그래픽카드', {coupangLimit:10, coupangOpts:{source:'search'}});
  assert.equal(direct.items.length, 10);
  assert.deepEqual(direct.allItems.map(x=>x.title), [titles[0],titles[5]]);
  const strict = await shop.fetchCoupang('그래픽카드',10,{source:'ai'});
  assert.deepEqual(strict.items.map(x=>x.title), [titles[0],titles[5]]);
  let status=200, body=null;
  const res={status(n){status=n;return this;},setHeader(){return this;},json(x){body=x;return this;}};
  await handler({method:'GET',headers:{},query:{keyword:'그래픽카드'}},res);
  assert.equal(status,200);
  assert.equal(body.length,10);
  assert.deepEqual(new Set(body.map(x=>x.title)),new Set(titles));
  assert.deepEqual(saved.map(x=>x.title), [titles[0],titles[5]]);
  assert.equal(calls,3,'exactly one mocked provider call per search');
  console.log('PUBLIC_SEARCH_PROVIDER_PASS: 10/10 shown, storage and AI filtering unchanged, real API/DB calls 0');
})().catch(err=>{console.error(err);process.exitCode=1;});
