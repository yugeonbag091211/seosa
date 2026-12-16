'use strict';
const assert = require('node:assert/strict');
const E = require('./_public-cache-events');
const ok = { recorded: 1, saved: 1, stateSaved: true, violations: [] };
assert(E.dailyRefreshEligible(ok));
for (const x of [{recorded:0},{stateSaved:false},{lockLost:true},{seedOnly:true},{blocked:true},{exitCode:1},{violations:['bad']},{saved:NaN},{recorded:'1'}]) {
  assert(!E.dailyRefreshEligible({...ok,...x}), JSON.stringify(x));
}
const h = { outcome:'done', evaluated:true, upserted:1, expired:0, swept:false };
assert(E.hotRefreshEligible(h));
assert(E.hotRefreshEligible({...h,upserted:0,expired:1}));
assert(E.hotRefreshEligible({...h,upserted:0,swept:true}));
for (const x of [{dryRun:true},{outcome:'failed'},{evaluated:false},{upserted:0}]) assert(!E.hotRefreshEligible({...h,...x}));
let outputs=[];
assert(!E.markRefresh(false,'mock',(...x)=>outputs.push(x)));
assert(!E.markRefresh(true,'',(...x)=>outputs.push(x)));
assert(E.markRefresh(true,'mock',(...x)=>outputs.push(x)));
assert.deepEqual(outputs,[['mock','public_cache_refresh=1\n']]);
assert(!E.markRefresh(true,'mock',()=>{throw Error('test');}));
console.log('Public snapshot event tests passed');
