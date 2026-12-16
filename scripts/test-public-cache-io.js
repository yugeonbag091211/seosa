'use strict';
const assert = require('node:assert/strict');
const Module = require('node:module');
const { Readable } = require('node:stream');
const objects = new Map();
let reads=0, writes=0, heads=0, offline=false, etag=0;
class GetObjectCommand { constructor(input){this.input=input;} }
class HeadObjectCommand { constructor(input){this.input=input;} }
class PutObjectCommand { constructor(input){this.input=input;} }
function notFound(){return Object.assign(new Error('absent'),{name:'NotFound',$metadata:{httpStatusCode:404}});}
class S3Client {
  async send(cmd) {
    const q=cmd.input;
    assert.equal(q.Bucket,'seosa-price-history');
    assert(q.Key.startsWith('public-cache/'));
    if (offline) throw new Error('offline');
    const old=objects.get(q.Key);
    if(cmd instanceof GetObjectCommand){
      reads++;if(!old)throw notFound();
      return {ContentLength:old.raw.length,Body:Readable.from([old.raw])};
    }
    if(cmd instanceof HeadObjectCommand){
      heads++;if(!old)throw notFound();
      return {ETag:old.etag,Metadata:old.meta};
    }
    if(cmd instanceof PutObjectCommand){
      writes++;
      if((q.IfNoneMatch==='*'&&old)||(q.IfMatch&&old?.etag!==q.IfMatch)){
        throw Object.assign(new Error('conflict'),{$metadata:{httpStatusCode:412}});
      }
      assert(q.IfNoneMatch==='*'||q.IfMatch);
      objects.set(q.Key,{raw:Buffer.from(q.Body),etag:'"'+(++etag)+'"',meta:q.Metadata});
      return {};
    }
    throw Error('unexpected command');
  }
}
const load=Module._load;
Module._load=function(name,...args){if(name==='@aws-sdk/client-s3')return{S3Client,GetObjectCommand,HeadObjectCommand,PutObjectCommand};return load.call(this,name,...args);};
const C=require('../api/_public-cache');
const D=require('../api/_public-detail-cache');
const req={method:'GET',headers:{},query:{}};
function response(){return{headers:{},code:200,setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},json(v){this.body=v;return this;},end(v){this.body=v;return this;}};}
const home={popular:[],priceDrop:[],daily:{products:[{title:'test'}]}};
let db=0;
async function live(r,s){db++;assert(C.internal(r));assert(!r.headers.authorization);await new Promise(ok=>setTimeout(ok,15));s.setHeader('Cache-Control','public, max-age=0, s-maxage=300');s.json(home);}
async function run(){
  Object.assign(process.env,{VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_SHA:'a'.repeat(40),R2_ACCOUNT_ID:'0'.repeat(32),R2_ACCESS_KEY_ID:'fake',R2_SECRET_ACCESS_KEY:'fake',R2_BUCKET:'seosa-price-history',SEOSA_R2_PUBLIC_CACHE_READTHROUGH:'1'});
  delete process.env.SEOSA_R2_PUBLIC_CACHE_ENABLED;
  assert.equal(await C.serveOrFill('init',req,response(),live),false);
  assert.equal(reads+db+writes,0);
  process.env.SEOSA_R2_PUBLIC_CACHE_ENABLED='1';
  const responses=Array.from({length:8},response);
  assert((await Promise.all(responses.map(s=>C.serveOrFill('init',req,s,live)))).every(Boolean));
  assert.equal(db,1);assert.equal(writes,1);
  responses.forEach(s=>assert.deepEqual(s.body,home));
  const hit=response();assert(await C.serveOrFill('init',req,hit,live));assert.equal(hit.headers['X-Seosa-Public-Cache'],'r2');assert.equal(db,1);
  assert.equal(await C.serveOrFill('init',{...req,headers:{authorization:'test'}},response(),live),false);
  const old=C.envelope('init',home,Date.now()-500);
  assert.equal(await C.putObject(C.key('init'),old),false);
  await assert.rejects(C.putObject('history/v1/shards/00.jsonl.gz',old));
  objects.delete(C.key('init'));
  const partial=response();
  assert(await C.serveOrFill('init',req,partial,async(r,s)=>{db++;C.incomplete(r,true);s.setHeader('Cache-Control','public, max-age=0, s-maxage=30');s.json(home);}));
  assert.equal(db,2);assert.equal(writes,1);assert(!objects.has(C.key('init')));assert.equal(partial.headers['Cache-Control'],'public, max-age=0, s-maxage=30');
  const err=response();assert(await C.serveOrFill('init',req,err,async(r,s)=>{db++;s.status(503).json({error:'test'});}));
  assert.equal(err.code,503);assert.equal(db,3);
  const dreq={method:'GET',query:{productId:'123',mall:'쿠팡',vendorItemId:'456'}},points=[{date:C.day(Date.now()),price:1000}];
  const spec=D.routeSpec('history',dreq);assert(spec);
  assert(await D.store(spec,points,Date.now(),true));
  const detail=response();assert(await D.serve(spec,detail));assert.deepEqual(detail.body,points);
  const other=D.routeSpec('history',{...dreq,query:{...dreq.query,vendorItemId:'457'}});assert.equal(await D.serve(other,response()),false);
  offline=true;
  assert.equal(await D.serve(spec,response()),false);
  assert.equal(await D.store(spec,points,Date.now(),true),false);
  const fallback=response();assert(await C.serveOrFill('init',req,fallback,live));assert.deepEqual(fallback.body,home);assert.equal(db,4);assert(!fallback.headers['X-Seosa-Public-Cache']);
  console.log('Public R2 I/O integration: PASS (mock transport; no external requests)');
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{Module._load=load;});
