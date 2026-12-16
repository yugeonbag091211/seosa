'use strict';
// Reproduce a missing DB config / synchronous query setup failure. Both parallel
// branches can reject, but the HTTP response must finish without unhandled rejection.
const assert=require('node:assert/strict');
const Module=require('node:module');
const load=Module._load;
const fake={from(){throw new Error('test database configuration missing');}};
Module._load=function(name,parent,...rest){
  if (name==='./_supabase' && parent?.filename.endsWith('/api/hotdeals.js')) return fake;
  return load.call(this,name,parent,...rest);
};
const handler=require('../api/hotdeals');
Module._load=load;
delete process.env.SEOSA_R2_PUBLIC_CACHE_ENABLED;
let unhandled=0;
const listener=()=>{unhandled++;};
process.on('unhandledRejection',listener);
(async()=>{
  const res={code:200,setHeader(){},status(n){this.code=n;return this;},json(v){this.body=v;return this;}};
  await handler({method:'GET',headers:{},query:{view:'today-drop',limit:'60'}},res);
  await new Promise(ok=>setImmediate(ok));
  assert.equal(res.code,500);
  assert.equal(unhandled,0);
  assert(res.body.error);
  console.log('Parallel hotdeal failure: PASS');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>process.removeListener('unhandledRejection',listener));
