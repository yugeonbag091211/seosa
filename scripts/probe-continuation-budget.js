#!/usr/bin/env node
'use strict';
/*
 * 답을 내보내기 전 검사 (api/_ai-check.js · api/_ai-traits.js · api/_ai-conditions.js · api/_ai-refusal.js · api/_ai-lite.js) — 물어본 것과 상품이 맞나.
 * 외부 호출 0회. 상품 이름과 값은 거의 다 실제 판매 글이고(2026-12-26 검색), 5번은 그날 진짜 GPT 가 틀렸던 답이다.
 *
 *   1  다른 상품  — 다른 모델·회사·부속·한쪽 유닛·약정 상품은 물어본 상품의 자리에 놓지 않는다
 *   2  다른 옵션  — 색·용량·개수가 다르거나 중고면 찾지 못했다고 먼저 말한다
 *   3  안 적힌 것 — 보여 주되 무엇을 확인할지 말한다. «안 적혔다» 를 «없다» 로 답하지 않는다
 *   4  고르기     — 예산·이상하게 싼 것·대신 보여 줄 것
 *   5  진짜 GPT 가 틀렸던 답을 다시 넣는다
 *   6  아무 상품이나 맞다고 우기는 모델을 넣어도 틀린 상품이 결론이 되지 않는다
 *   7  긴 문장·비교·«중고 말고» 처럼 말투가 달라도 같은 상품을 본다
 *   8  할인·예산을 묻는 말, 붙여 쓴 말, 이어서 묻는 말도 같은 검사를 지난다
 *   9  있는 상품을 «없다» 고 하지 않고, 없는 상품은 물어본 이름 그대로 부른다 (10)
 *  11  검색 계획을 못 받았을 때 — 짧은 말과 긴 말 (16)
 *  12  부속을 찾는 말, 그리고 부속 이름이 꾸미는 말일 뿐인 질문 (13)
 *  14  빼 달라는 말에 다른 말이 끼어 있을 때
 *  15  꾸미는 말(두부 모래·기계식)이 상품 이름에 없을 때
 *  17  부속을 두고 «없다» 고 우기는 모델
 *  18  진짜 GPT 시험(2026-12-28)에서 드러난 것 — 한 번 더 찾기 · 먼저 권할 상품 · 참말은 지우지 않기
 *  19  서사 자신을 묻는 말
 *  20  이름에 든 색 · 영문으로 적힌 이름 · 국내판과 해외판
 *  21  앞에서 보던 것과 비슷한 것 · 다른 것
 *  22  물어본 회사 것이 하나도 없을 때 · 해외에서 오는 상품
 *  23  진짜 GPT 세 번째 시험(2026-12-28)에서 드러난 것 — 질문 읽기
 *  24  진짜 GPT 세 번째 시험(2026-12-28)에서 드러난 것 — 답
 *  25  상품 이름에서 읽는 사양
 *  26  딸린 물건 · 빌려 쓰는 상품 · 김치냉장고
 *  27  이름에 부속 낱말이 든 진짜 상품
 *  28  제일 싼 것
 *  29  딸린 물건만 찾았을 때
 *  30  둘을 견주는 말
 *  31  빼 달라는 이름 · 지나가며 말한 이름
 *  32  처음 보는 질문 40개를 진짜 GPT 에 물어 찾은 것 (첫 번째)
 *  33  처음 보는 질문 40개를 진짜 GPT 에 물어 찾은 것 (두 번째)
 *  34  처음 보는 질문 40개를 진짜 GPT 에 물어 찾은 것 (세 번째)
 *  35  처음 보는 질문 40개를 진짜 GPT 에 물어 찾은 것 (네 번째)
 *  36  처음 보는 질문 40개를 진짜 GPT 에 물어 찾은 것 (다섯 번째)
 */
process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'test-auth-secret-check';
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key-not-real';
const Lite = require('../api/_ai-lite');
const CK = require('../api/_ai-check');
const C = require('../api/_ai-conditions');
const V = require('../api/_ai-verdict');
const ABOUT = require('../api/_ai-about');
const PS = require('../api/_pricestat');

let pass = 0, fail = 0;
function check(cond, label, extra) {
  if (cond) { pass++; console.log(`  PASS ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''}`); }
}
function section(t) { console.log(`\n[${t}]`); }

/**
 * 한 검색에서 나온 이름들을 함께 본다 — 같이 찾은 이름도 판단에 쓰인다.
 * rows = [기대(same·maybe·near·other), 상품 이름, 까닭(있으면)]
 */
function judge(question, rows) {
  const M = CK.matcher(question, rows.map(r => r[1]), {});
  for (const [level, title, kind] of rows) {
    const got = M.of(title);
    check(got.level === level && (!kind || got.has(kind)), `«${question}» ${level}${kind ? '(' + kind + ')' : ''} ← ${title.slice(0, 52)}`,
      `${got.level} ${got.why.map(w => w.kind).join(',')}`);
  }
  return M;
}

/* ── 가짜 검색·기록·모델 ───────────────────────────────────────── */
const TODAY = require('../api/_price').kstToday();
const day = n => new Date(Date.parse(TODAY) - n * 86400000).toISOString().slice(0, 10);
const steady = p => { const o = []; for (let i = 59; i >= 0; i--) o.push({ date: day(i), price: p }); return PS.statsFrom(o); };
const item = (id, title, lprice) => ({ productId: String(id), vendorItemId: '9' + id, title, lprice, oprice: 0, savePct: 0, mall: '쿠팡', isCoupang: true, image: '',
  link: `https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=${id}&itemId=1&vendorItemId=9${id}` });
const linesOf = req => ((/<상품>\n([\s\S]*?)\n<\/상품>/.exec(req.messages[req.messages.length - 1].content) || [])[1] || '')
  .split('\n').map(l => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);

/**
 * 질문 하나를 끝까지 지나가게 한다.
 * o = { query 검색어, plan 검색 계획에 더할 값, noplan 검색 계획 호출이 실패했나, say 모델이 할 말 (보인 상품들) => {text, picks}, hist 상품의 가격 기록, input 앞 대화,
 *       find 검색어마다 다른 상품이 나올 때 (검색어) => 상품들 }
 */
async function ask(question, rows, o) {
  const opt = o || {};
  let shown = null, prompt = '', system = '', calls = 0;
  const searched = [], efforts = [];
  const r = await Lite.answer({ question, ...(opt.input || {}) }, {
    chat: async req => {
      calls++; efforts.push(req.effort);
      if (opt.down) return { ok: false, reason: 'timeout' };
      if (req.role === 'classify') return opt.noplan ? { ok: false, reason: 'timeout' } : { ok: true, text: JSON.stringify({ search: true, query: opt.query, queries: [opt.query], maxPrice: null, minPrice: null, ...opt.plan }) };
      shown = linesOf(req); prompt = req.messages[req.messages.length - 1].content; system = req.messages[0].content;
      return { ok: true, finish: 'stop', text: JSON.stringify(opt.say ? opt.say(shown) : { text: '조건에 맞는 상품이에요.', picks: ['P1'] }) };
    },
    search: async q => { searched.push(q); return { ok: true, items: (opt.find ? opt.find(q) : rows).map(x => ({ ...x })) }; },
    attachHistory: async list => { list.forEach(it => { it.hist = opt.hist ? opt.hist(it) : steady(it.lprice); }); },
    resolveContext: async () => ({ verified: opt.context || [] }),
    selectorsFrom: cp => (Array.isArray(cp) ? cp : []),
    drops: async () => opt.drops || [], catalog: async () => [], today: () => TODAY
  });
  return { r, shown, prompt, system, calls, searched, efforts, first: String(r.text).split('\n')[0], card: (r.items || [])[0] || null };
}
const NOTFOUND = /찾지 못했어요/;

const seen = (rows, last, extra) => ({ context: rows, input: { contextProducts: rows.map(x => ({ productId: x.productId, vendorItemId: x.vendorItemId, title: x.title })), view: { source: 'chat' }, lastProduct: last, history: [{ role: 'user', content: last + ' 추천해줘' }, { role: 'assistant', content: '추천해요.' }], ...extra } });
(async () => {
 const a=item(1,'브리츠 스피커',49000), b=item(2,'JBL 스피커',99000), c=item(3,'보스 스피커',159000), d=item(4,'소니 스피커',39000), dup=item(5,'JBL 스피커',99000);
 for(const [q,ctx,rows] of [
   ['더 큰 거 있어?',[a],[a,b]], ['더 비싼 거 있어?',[b],[a,b]], ['더 비싼 거 있어?',[b],[a]], ['더 비싼 거 있어?',[b],[b]], ['더 비싼 거 있어?',[b],[a,b,c]], ['더 비싼 거 있어?',[a,b],[a,b,c]], ['더 비싼 거 있어?',[a,b],[a,b]], ['더 싼 거 있어?',[a],[a,b]], ['더 싼 거 있어?',[a],[a]], ['더 싼 거 있어?',[a],[a,b,d]], ['또 있어?',[b],[b,dup]], ['더 좋은 거 있어?',[b],[b,dup]], ['더 비싼 거 있어?',[b],[]],
 ]) for(const mode of ['plan','noplan','down']){
  const r=await ask(q,rows,{...seen(ctx,'스피커', {history:[{role:'user',content:'10만원 이하 스피커 추천해줘'},{role:'assistant',content:'추천해요.'}]}),query:'스피커',noplan:mode==='noplan',down:mode==='down',say:s=>({text:'',picks:s.length?['P1']:[]})});
  console.log(JSON.stringify({q,mode,ctx:ctx.map(x=>x.productId),rows:rows.map(x=>x.productId),searched:r.searched,items:r.r.items.map(x=>x.productId),text:r.r.text,trace:r.r.lite}));
 }
})().catch(e=>{console.error(e);process.exit(1)});