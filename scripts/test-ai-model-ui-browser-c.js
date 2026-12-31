'use strict';
// Isolated loopback fixture server + actual public/index.html, app.js and styles.
// No real API is loaded. Chrome requests outside the fixture origin are denied.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname,'..');
const publicDir = path.join(root,'public');
const artifacts = path.join(root,'artifacts','c-stage-screenshots');
const profile = path.join(artifacts,'profile-'+process.pid);
const fixture = JSON.parse(fs.readFileSync(path.join(root,'reports','ai-model-ui-c-fixtures.json'),'utf8'));
const { question, responses } = fixture;
let mode = 'exact';
const posted = [];
const served = [];
let denied = 0;
let origin = '';
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'self'";
const mime = {'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff2':'font/woff2'};
function send(res,body,type='application/json; charset=utf-8',status=200) {
  res.writeHead(status,{'content-type':type,'content-security-policy':csp,'cache-control':'no-store'});
  res.end(body);
}
const server=http.createServer(async(req,res)=>{
  try {
    const u=new URL(req.url,'http://127.0.0.1');
    served.push(u.pathname);
    if (u.pathname==='/api/ai' && req.method==='POST') {
      let s='';for await(const chunk of req) {s+=chunk;if(s.length>100000)throw Error('large payload');}
      const body=JSON.parse(s); posted.push({mode,question:body.question,prevTop:body.prevTop,prevTopRef:body.prevTopRef});
      assert.equal(body.question,question);
      send(res,JSON.stringify(responses[mode]));return;
    }
    if (u.pathname.startsWith('/api/')) {
      // Every endpoint stays in memory. Do not proxy unrecognized requests.
      const obj=u.pathname==='/api/init' ? {popular:[],daily:null,monthly:null,priceDrop:[],categories:[]}
        : u.pathname==='/api/search' ? [] : {ok:true,success:true,items:[],products:[],data:[]};
      send(res,JSON.stringify(obj));return;
    }
    if(u.pathname.startsWith('/_vercel/')){send(res,'','application/javascript');return;}
    const name=u.pathname==='/'?'index.html':decodeURIComponent(u.pathname).replace(/^\/+/,'');
    const f=path.resolve(publicDir,name);
    if (!f.startsWith(publicDir+path.sep) || !mime[path.extname(f)] || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
      send(res,'not found','text/plain',404);return;
    }
    let data=fs.readFileSync(f);
    if(name==='index.html') {
      // Remove external preconnects (even DNS hints). CSP and CDP additionally
      // deny external resources; local app markup/rendering is unchanged.
      data=data.toString('utf8').replace(/<link\b[^>]*\brel=["'](?:preconnect|dns-prefetch)["'][^>]*>/gi,'');
    }
    send(res,data,mime[path.extname(f)]);
  }catch(e){send(res,JSON.stringify({error:e.message}),'application/json',500);}
});
const chromeCandidates=[
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const chrome=chromeCandidates.find(f=>fs.existsSync(f));
assert.ok(chrome,'no installed Chromium browser; no install attempted');
fs.mkdirSync(artifacts,{recursive:true});
let proc, socket;
const pending=new Map();let seq=0;
function rpc(method,params={}){
  return new Promise((resolve,reject)=>{
    const id=++seq;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},15000);
    pending.set(id,{resolve,reject,timer});
    socket.send(JSON.stringify({id,method,params}));
  });
}
async function evaluate(expression,awaitPromise=false){
  const r=await rpc('Runtime.evaluate',{expression,awaitPromise,returnByValue:true});
  if(r.exceptionDetails)throw Error('page expression: '+JSON.stringify(r.exceptionDetails));
  return r.result.value;
}
async function until(fn,description,ms=12000){
  const start=Date.now();let last;
  while(Date.now()-start<ms){try{last=await fn();if(last)return last;}catch(e){last=e.message;}await sleep(100);}
  throw Error('timeout '+description+' last='+JSON.stringify(last));
}
const summary=[];
async function sendQuestion(nextMode){
  mode=nextMode;
  await evaluate('Chat.send('+JSON.stringify(question)+')');
  await until(()=>evaluate('!AppState.chatSending && !!document.querySelector("#chat .b-user") && !document.querySelector("#chat .typing")'),'reply');
  const data=await evaluate('(()=>{const b=[...document.querySelectorAll("#chat .b-ai")].at(-1);return {text:b.innerText,regular:b.querySelectorAll(".mini-grid:not(.mini-alternatives .mini-grid) .mini").length,alternatives:b.querySelectorAll(".mini-alternatives .mini").length,sections:b.querySelectorAll(".mini-alternatives").length,altTop:b.querySelectorAll(".mini-alternatives .is-top,.mini-alternatives .mtop").length,top:b.querySelectorAll(".is-top").length,contextCount:AppState.chatCards.length,prevTop:AppState.lastTopProductId,prevRef:AppState.lastTopRecommendationRef,altLabel:b.querySelector(".mini-alternative-title")?.textContent||"",alert:!!document.querySelector("#chatSuggest .is-alert")};})()');
  assert.ok(data.text, 'missing rendered text: '+nextMode);
  assert.equal(data.altTop,0);
  assert.ok(posted.some(x=>x.mode===nextMode),'real local /api/ai was not posted');
  return data;
}
async function openClean(){
  // Always use a fresh mock-only storage state (not a user profile).
  try {await evaluate('localStorage.clear();sessionStorage.clear();');}catch{}
  await rpc('Page.navigate',{url:origin+'/?c_fixture='+mode});
  await until(()=>evaluate('document.readyState==="complete" && typeof Chat==="object" && !!document.getElementById("chatInput")'),'app boot').catch(async e=>{console.error('BOOT',await evaluate('JSON.stringify({href:location.href,ready:document.readyState,chat:typeof Chat,title:document.title,body:document.body?.innerText.slice(0,300),scripts:[...document.scripts].map(s=>s.src).filter(Boolean)})'), 'served',served.slice(-25),'denied',denied);throw e;});
  await evaluate('Chat.open();');
  await sleep(350);
}
async function screenshot(name){
  await sleep(150);
  const box=await evaluate('(()=>{const r=document.getElementById("panel").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()');
  assert.ok(box.width>300 && box.height>400,'panel not visible');
  const shot=await rpc('Page.captureScreenshot',{format:'png',clip:box,captureBeyondViewport:false,fromSurface:true});
  fs.writeFileSync(path.join(artifacts,name+'.png'),Buffer.from(shot.data,'base64'));
}
(async()=>{
  await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
  origin='http://127.0.0.1:'+server.address().port;
  proc=spawn(chrome,[
    '--headless=new','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
    '--user-data-dir='+profile,'--window-size=1360,1000','--no-first-run','--no-default-browser-check',
    '--disable-background-networking','--disable-component-update','--disable-sync','--disable-default-apps',
    '--disable-extensions','--disable-domain-reliability','--disable-client-side-phishing-detection',
    '--disable-breakpad','--disable-crash-reporter','--disable-crashpad-for-testing','--metrics-recording-only','--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--disable-features=OptimizationHints,MediaRouter,Translate','about:blank'
  ],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  let browserOutput=''; proc.stderr.on('data',b=>{browserOutput=(browserOutput+b.toString()).slice(-4000);});
  proc.on('error',e=>console.error('Chromium spawn error:',e.message));
  proc.on('exit',code=>{if(!socket)console.error('Chromium exited:',code,browserOutput);});
  const portFile=path.join(profile,'DevToolsActivePort');
  const port=await until(()=>fs.existsSync(portFile)&&Number(fs.readFileSync(portFile,'utf8').split(/\r?\n/)[0]),'local DevTools port').catch(e=>{throw Error(e.message+' exit='+proc.exitCode+' stderr='+browserOutput)});
  const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const tab=targets.find(t=>t.type==='page');assert.ok(tab);
  socket=new WebSocket(tab.webSocketDebuggerUrl.replace('localhost','127.0.0.1'));
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  socket.addEventListener('message',event=>{
    const m=JSON.parse(event.data);
    if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.error)p.reject(Error(JSON.stringify(m.error)));else p.resolve(m.result);return;}
    if(m.method==='Runtime.exceptionThrown') console.error('PAGE JS',m.params.exceptionDetails?.exception?.description||m.params.exceptionDetails?.text);
    if(m.method==='Fetch.requestPaused'){
      const params=m.params; const url=params.request.url;
      const allowed=url.startsWith(origin+'/') || url.startsWith('data:') || url.startsWith('blob:'+origin+'/');
      if(!allowed){denied++;rpc('Fetch.failRequest',{requestId:params.requestId,errorReason:'BlockedByClient'}).catch(()=>{});return;}
      if(!url.startsWith(origin+'/')){rpc('Fetch.continueRequest',{requestId:params.requestId}).catch(()=>{});return;}
      // Relay only the loopback mock server's responses into the isolated tab.
      // This also works where Chromium's network sandbox cannot reach localhost.
      (async()=>{
        const method=params.request.method;
        const reply=await fetch(url,{method,...(method==='POST'?{body:params.request.postData||'{}',headers:{'content-type':'application/json'}}:{})});
        const body=Buffer.from(await reply.arrayBuffer()).toString('base64');
        const responseHeaders=[...reply.headers].filter(([name])=>!['transfer-encoding','connection','content-encoding','content-length','keep-alive'].includes(name)).map(([name,value])=>({name,value}));
        await rpc('Fetch.fulfillRequest',{requestId:params.requestId,responseCode:reply.status,responseHeaders,body});
      })().catch(e=>{console.error('local fixture relay',url,e.message);rpc('Fetch.failRequest',{requestId:params.requestId,errorReason:'Failed'}).catch(()=>{});});
    }
  });
  await rpc('Page.enable');await rpc('Runtime.enable');await rpc('Fetch.enable',{patterns:[{urlPattern:'*'}]});
  await rpc('Emulation.setDeviceMetricsOverride',{width:1360,height:1000,deviceScaleFactor:1,mobile:false});
  await rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'},{name:'prefers-reduced-motion',value:'reduce'}]});
  for(const [key,expectedRegular,expectedAlt,name] of [['exact',1,0,'01-exact'],['alternatives',0,2,'02-alternatives'],['empty',0,0,'03-empty']]){
    mode=key;await openClean();const data=await sendQuestion(key);
    assert.equal(data.regular,expectedRegular,key+' ordinary card count');
    assert.equal(data.alternatives,expectedAlt,key+' alternative card count');
    assert.equal(data.sections,expectedAlt?1:0);
    if(key!=='exact'){
      assert.match(data.text,/찾지 못|확인하지 못/);
      assert.equal(data.contextCount,0);assert.equal(data.prevTop,'');assert.equal(data.prevRef,'');
      assert.equal(data.alert,false);
    }
    if(expectedAlt)assert.match(data.altLabel,/대체 상품.*요청하신 모델/);
    await screenshot(name);
    summary.push({mode:key,...data,screenshot:name+'.png'});
    console.log('PASS',key,'normal='+data.regular,'alternative='+data.alternatives,'screenshot='+name+'.png');
  }
  // Same conversation: old recommendation must not become the current
  // answer's cards, remembered top or price-alert after a model miss.
  mode='exact';await openClean();await sendQuestion('exact');
  assert.ok(await evaluate('AppState.lastTopProductId'));
  const after=await sendQuestion('alternatives');
  assert.deepEqual([after.regular,after.alternatives,after.contextCount,after.prevTop,after.prevRef],[0,2,0,'','']);
  const afterEmpty=await sendQuestion('empty');
  assert.deepEqual([afterEmpty.regular,afterEmpty.alternatives,afterEmpty.contextCount,afterEmpty.prevTop,afterEmpty.prevRef],[0,0,0,'','']);
  console.log('PASS same-conversation stale recommendation/alert cleared');
  // Compatibility: even a mixed response and an erroneous top pointer may
  // not put the marked substitute in the ordinary grid.
  const alt=responses.alternatives.items[0], exact=responses.exact.items[0];
  responses.mixed={text:'조건을 확인해 주세요.',items:[alt,exact],topProductId:alt.productId,topRecommendation:{index:0,productId:alt.productId,vendorItemId:alt.vendorItemId,mall:alt.mall},alert:{index:0,target:100000},followups:[]};
  const mixed=await sendQuestion('mixed');
  assert.deepEqual([mixed.regular,mixed.alternatives,mixed.sections,mixed.altTop,mixed.top,mixed.alert],[1,1,1,0,0,false]);
  console.log('PASS mixed response split + alternate top/alert suppressed');
  // Mobile-sized WEB viewport: verify the section still fits with no overflow.
  await rpc('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true,screenWidth:390,screenHeight:844});
  mode='alternatives';await openClean();const small=await sendQuestion('alternatives');
  const overflow=await evaluate('(()=>{const p=document.querySelector("#panel");const s=document.querySelector(".mini-alternatives");return s.getBoundingClientRect().right>p.getBoundingClientRect().right+1;})()');
  assert.equal(small.alternatives,2);assert.equal(overflow,false);
  await screenshot('04-mobile-web-alternatives');
  console.log('PASS mobile WEB viewport, no horizontal overflow');
  fs.writeFileSync(path.join(root,'reports','ai-model-ui-c-browser.json'),JSON.stringify({pass:6,fail:0,fixtureOnly:true,localApiPosts:posted.length,externalRequestsAllowed:0,externalRequestsDenied:denied,servedLocalRequests:served.length,cases:summary,mixed,mobileWeb:small},null,2)+'\n','utf8');
  console.log('C_BROWSER_UI 6/6 PASS; local mock API posts='+posted.length+'; external requests allowed=0, denied='+denied);
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;}).finally(async()=>{
  if(socket&&socket.readyState===WebSocket.OPEN){try{socket.send(JSON.stringify({id:++seq,method:'Browser.close'}));}catch{}try{socket.close();}catch{}}
  if(proc&&proc.exitCode===null){await Promise.race([new Promise(r=>proc.once('exit',r)),sleep(3000)]);if(proc.exitCode===null)proc.kill();}
  server.close();
  // Only remove the isolated profile we just created, with a resolved scope check.
  try{
    const real=fs.realpathSync(profile);
    if(real.startsWith(fs.realpathSync(artifacts)+path.sep)&&path.basename(real)==='profile-'+process.pid)fs.rmSync(real,{recursive:true,force:true,maxRetries:2});
  }catch{}
});
