'use strict';

/*
 * Hard model identity, separate from relevance/ranking. Read user terms and
 * listing titles, never search-plan or LLM-generated product assertions.
 * The existing matcher still owns condition, accessory, colour and budget
 * decisions. Unknown/ambiguous storage is not evidence of the requested option.
 */
const C = require('./_ai-conditions');
const ID = require('./_aiidentity');
const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
  .replace(/에어팟/g,'airpods').replace(/아이폰/g,'iphone').replace(/아이패드/g,'ipad')
  .replace(/갤럭시\s*탭/g,'galaxy tab').replace(/갤럭시\s*북/g,'galaxy book')
  .replace(/갤럭시/g,'galaxy').replace(/버즈/g,'buds').replace(/맥북/g,'macbook').replace(/엣지/g,'edge')
  .replace(/프로\s*맥스/g,'pro max').replace(/프로/g,'pro').replace(/울트라/g,'ultra')
  .replace(/플러스/g,'plus').replace(/맥스/g,'max').replace(/미니/g,'mini').replace(/에어(?=\s|[mM]\d)/g,'air')
  .replace(/일반형|기본형|일반\s*모델|기본\s*모델/g,'base')
  .replace(/액티브\s*노이즈\s*캔슬링|노이즈\s*캔슬링/g,'anc')
  .replace(/플레이스테이션|플스/g,'ps').replace(/닌텐도\s*스위치/g,'switch')
  .replace(/기가바이트|기가(?!비트)/g,'gb').replace(/테라바이트|테라/g,'tb')
  .replace(/세대/g,' gen ').replace(/[\[\]()]/g,' ').replace(/\s+/g,' ').trim();
const variant = s => (s || '').replace(/\s+/g,'').replace(/\+/g,'plus');
const families = [
  ['airpods', /\bairpods\s*(pro|max)?\s*(\d{1,2}(?!\d))?(?:\s*gen)?(?:\s*(pro|max|anc|base))?/g,
    m => ({generation:m[2],variant:variant(m[1]||m[3]) || (m[2]?'nonpro':'')})],
  ['iphone', /\biphone\s*(\d{1,2})(?!\d)\s*(pro\s*max|pro|max|plus|mini|base|e)?/g,
    m => ({generation:m[1],variant:variant(m[2])||'base'})],
  ['galaxy-tab', /\bgalaxy\s*tab\s*([sa])\s*(\d{1,2})(?!\d)\s*(fe\s*(?:\+|plus)|fe|ultra|plus|\+|lite|base)?/g,
    m => ({generation:m[1]+m[2],variant:variant(m[3])||'base'})],
  ['galaxy-phone', /\bgalaxy\s*([sa])\s*(\d{1,2})(?!\d)\s*(ultra|plus|\+|fe|edge|base)?/g,
    m => ({generation:m[1]+m[2],variant:variant(m[3])||'base'})],
  ['galaxy-book', /\bgalaxy\s*book\s*(\d{1,2})(?!\d)\s*(pro\s*360|pro|ultra|360|base)?/g,
    m => ({generation:m[1],variant:variant(m[2])||'base'})],
  ['buds', /\b(?:galaxy\s*)?buds\s*(\d{1,2})(?!\d)\s*(pro|fe|base)?/g,
    m => ({generation:m[1],variant:variant(m[2])||'base'})],
  ['ipad', /\bipad\s*(air|pro|mini)?\s*(m[1-9]|a\d{1,2}|\d{1,2}(?!\d))?(?:\s*gen)?/g,
    m => ({generation:m[2],variant:variant(m[1])||'base'})],
  ['macbook', /\bmacbook\s*(air|pro)\s*(?:\d{2}\s*(?:인치|inch)?\s*)?(m[1-9])?(?:\s*(pro|max))?/g,
    m => ({generation:m[2],variant:m[1],chip:m[3]})],
  ['ps', /\bps\s*(\d{1,2})(?!\d)\s*(pro|slim|base)?/g,m=>({generation:m[1],variant:variant(m[2])||'base'})],
  ['switch', /\bswitch\s*(\d{1,2}|oled|lite)/g,m=>({generation:m[1]})]
];
const familyLine = /시리즈|라인업|전\s*모델|모델\s*전체/;
const exclusive = /(?:일반형|기본형|프로|맥스|울트라|플러스|세대|모델|본품|케이스|필름|커버|이어팁|유닛|부품|낱개|단품|(?:\d{1,4}\s*(?:gb|tb|기가|테라))|\b(?:pro|max|ultra|plus|anc)|\d)\s*만(?!\s*(?:원|큼))|(?:프로|맥스|울트라|플러스|일반형|다른\s*(?:모델|세대)|\bfe(?:\+)?)(?:은|는|을|를)?\s*(?:제외|빼고|말고)/i;
function parse(value, asked) {
  const text = normalize(asked ? C.positiveOf(value) : value);
  const out = [];
  for (const [family,re,read] of families) for (const m of text.matchAll(re)) {
    const row = {family,...read(m),at:m.index,end:m.index+m[0].length};
    if (!row.generation && (!row.variant || row.variant==='base')) continue;
    // iPad Air/Pro 11/13 often denotes screen size; a chip name identifies
    // the model, not the inches. Bare numbered base/mini remains a generation.
    if (family==='ipad' && ['air','pro'].includes(row.variant) && /^(11|13)$/.test(row.generation||'')) {
      const chip = /\b(m[1-9]|a\d{1,2})\b/.exec(text.slice(row.end));
      if (chip && !/\bgen\b/.test(m[0])) row.generation=chip[1];
      else if (!/\bgen\b/.test(m[0])) row.generation=undefined;
    }
    out.push(row);
  }
  out.sort((a,b)=>a.at-b.at);
  for(let i=0;i<out.length;i++){
    const row=out[i], tail=text.slice(row.end,out[i+1]?.at??text.length);
    if (['iphone','galaxy-phone','galaxy-tab','ipad','macbook','galaxy-book'].includes(row.family)) {
      // Use the existing storage unit normalization, not a price or year token.
      // Explicit RAM is not storage. Older phones/tablets also have 16/32 GB.
      const storageText=tail.replace(/(?:\bram\b|램|메모리)\s*[:=]?\s*\d+\s*gb|\d+\s*gb\s*(?:ram\b|램|메모리)/g,' ');
      const minimum=['macbook','galaxy-book'].includes(row.family)?64:8;
      const sizes=[...ID.storageOf(storageText)].filter(s=>Number.parseInt(s,10)>=minimum);
      const bare=asked&&/^\s*(8|16|32|64|128|256|512|1024|2048)(?!\d)/.exec(storageText);
      row.storage=sizes.length?sizes:bare?[bare[1]+'gb']:[];
    }
    if(asked && familyLine.test(tail)) row.variant='';
    // Bare AirPods 4 includes the ANC edition; explicit base does not.
    if(!asked&&row.family==='airpods') {
      if (row.variant==='anc' && /^\s*(?:없|미지원|미탑재|off|not\s+supported)/.test(tail)) row.variant='base';
      else if(row.variant==='nonpro') row.variant=/\banc\b/.test(tail)&&!/anc\s*(?:없|미지원|미탑재)/.test(tail)?'anc':'base';
    }
  }
  return out;
}
function same(w,a,ignoreStorage=false){
  if(w.family!==a.family||w.generation&&w.generation!==a.generation)return false;
  if(w.variant && (w.variant==='nonpro' ? !['base','anc','nonpro'].includes(a.variant) : w.variant!==a.variant))return false;
  if(w.chip&&w.chip!==a.chip)return false;
  if(!ignoreStorage&&w.storage?.length&&(!a.storage?.length||!a.storage.every(v=>w.storage.includes(v))))return false;
  return true;
}
/*
 * Null means no explicit known model (normal relevance still applies).
 * The optional matcher extends the same contract to other named model codes
 * using the existing identity engine's "model" evidence, not fuzzy score.
 */
function modelMatch(request, matcher, {other=false, fallback=false, exclusiveText=request}={}){
  if(other||!request||C.wantsOther(request)||/대신\s*(?:살|쓸|구매|사용|추천|할\s*만|비슷)/.test(request))return null;
  const wanted=parse(request,true);
  if(!wanted.length&&!fallback)return null;
  if(!wanted.length&&!(matcher&&matcher.model))return null;
  return {
    wanted, exclusive:exclusive.test(request) || exclusive.test(exclusiveText) || !!matcher?.spare,
    matches(title){
      if(wanted.length){
        const actual=parse(title,false);
        // Unspecified compatibility on accessory listings is not a claim of
        // compatibility. The existing matcher requires an explicit warning.
        if(!actual.length&&matcher?.spare&&matcher.of(title).has('model?')&&matcher.of(title).rank<2)return true;
        return actual.some(a=>wanted.some(w=>same(w,a)));
      }
      const m=matcher.of(title);
      return !m.has('model')&&!m.has('thing')&&!m.has('part')&&!m.has('contract');
    },
    unknownStorage(title){
      return wanted.length>0 && parse(title,false).some(a=>!a.storage?.length && wanted.some(w=>w.storage?.length && same(w,a,true)));
    },
    sameModel(title){
      return wanted.length?parse(title,false).some(a=>wanted.some(w=>same(w,a,true))):matcher.of(title).rank<3;
    },
    sameFamily(title){
      return wanted.length?parse(title,false).some(a=>wanted.some(w=>w.family===a.family)):matcher.akin(title)>0;
    }
  };
}
module.exports={modelMatch};
