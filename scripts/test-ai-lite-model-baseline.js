'use strict';

/*
 * A-stage baseline: real Lite.answer, no handler/production env changes.
 * Every dependency that can obtain data is replaced by a fixed fixture.
 * Broad search intentionally returns sibling models first. The oracle uses
 * manually assigned exact product IDs, not the engine's matching functions.
 */
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const { judgeModelQuality } = require('./_ai-model-eval');

// Fail closed even if a future engine path accidentally attempts external I/O.
const safety = { externalAttempts: 0, dbAttempts: 0 };
function blocked(kind) {
  return () => { safety[kind]++; throw new Error('OFFLINE EVAL: blocked ' + kind); };
}
global.fetch = blocked('externalAttempts');
for (const name of ['node:http','node:https']) {
  const mod = require(name);
  mod.request = mod.get = blocked('externalAttempts');
}
const net = require('node:net');
net.connect = net.createConnection = net.Socket.prototype.connect = blocked('externalAttempts');
const tls = require('node:tls');
tls.connect = blocked('externalAttempts');
const load = Module._load;
Module._load = function(request, parent, isMain) {
  if (/(?:^|[/\\])_(?:supabase|neonpg)(?:\.js)?$/.test(request) || request === 'pg') {
    return new Proxy({}, { get: blocked('dbAttempts') });
  }
  return load.apply(this, arguments);
};
const Lite = require('../api/_ai-lite');

// [category, user question, exact title, wrong title(s)].
// Synthetic catalog, NOT claims that these models are actually sold.
const CASES = [
  ['세대','에어팟 4세대 일반형만, 프로 제외','Apple 에어팟 4세대 일반형 무선 이어폰',['Apple 2026 에어팟 5 액티브 노이즈 캔슬링 블루투스 이어폰','에어팟 2세대 무선 이어폰','에어팟 프로 2세대']],
  ['세대','에어팟 5세대 일반형 최저가 찾아줘','Apple AirPods 5 일반형 블루투스 이어폰',['Apple 에어팟 4세대 일반형','에어팟 프로 2세대']],
  ['변형','에어팟 프로 2세대만 추천해줘','Apple AirPods Pro 2세대 무선 이어폰',['에어팟 2세대 일반형','에어팟 프로 3세대']],
  ['변형','에어팟 4세대 ANC 모델만 찾아줘','Apple 에어팟 4세대 ANC 무선 이어폰',['에어팟 4세대 일반형','에어팟 프로 2세대']],
  ['세대','아이폰 15 일반형만 찾아줘','Apple 아이폰 15 일반형 128GB 자급제',['아이폰 16 128GB 자급제','아이폰 15 프로 128GB 자급제']],
  ['세대','아이폰 16 일반형만 추천해줘','Apple iPhone 16 128GB 자급제',['아이폰 15 128GB 자급제','아이폰 16 프로 128GB']],
  ['변형','아이폰 15 프로 맥스만 찾아줘','Apple iPhone 15 Pro Max 256GB 자급제',['Apple 아이폰 15 프로 256GB','Apple 아이폰 16 프로 맥스 256GB']],
  ['변형','아이폰 16 프로만, 맥스 제외','Apple 아이폰 16 프로 128GB 자급제',['아이폰 16 프로 맥스 256GB','아이폰 16 일반형 128GB']],
  ['용량','아이폰 15 256GB 일반형만 찾아줘','Apple 아이폰 15 256GB 자급제',['아이폰 15 128GB 자급제','아이폰 16 256GB 자급제']],
  ['용량','아이폰 16 프로 512GB만 찾아줘','Apple 아이폰 16 Pro 512GB 자급제',['아이폰 16 프로 256GB','아이폰 16 프로 맥스 512GB']],
  ['세대','갤럭시 S24 일반형만 찾아줘','삼성 갤럭시 S24 256GB 자급제',['갤럭시 S25 256GB 자급제','갤럭시 S24 울트라 256GB']],
  ['세대','갤럭시 S25 일반형만 추천해줘','삼성 Galaxy S25 256GB 자급제',['갤럭시 S24 256GB 자급제','갤럭시 S25 플러스 256GB']],
  ['변형','갤럭시 S24 울트라만 찾아줘','삼성 갤럭시 S24 Ultra 256GB',['갤럭시 S24 256GB','갤럭시 S25 울트라 256GB']],
  ['변형','갤럭시 S25 플러스만 찾아줘','삼성 갤럭시 S25+ 256GB',['갤럭시 S25 일반형 256GB','갤럭시 S25 울트라 256GB']],
  ['용량','갤럭시 S25 512GB 일반형만 찾아줘','삼성 갤럭시 S25 512GB 자급제',['갤럭시 S25 256GB 자급제','갤럭시 S24 512GB 자급제']],
  ['세대','아이패드 10세대 일반형만 찾아줘','Apple 아이패드 10세대 64GB Wi-Fi',['Apple 아이패드 9세대 64GB Wi-Fi','Apple 아이패드 에어 5세대 64GB']],
  ['세대','아이패드 미니 7세대만 찾아줘','Apple iPad mini 7세대 128GB Wi-Fi',['아이패드 미니 6세대 64GB','아이패드 7세대 128GB']],
  ['세대','아이패드 에어 5세대만 찾아줘','Apple 아이패드 에어 5세대 64GB',['아이패드 에어 4세대 64GB','아이패드 프로 5세대 128GB']],
  ['변형','아이패드 프로 M4만 찾아줘','Apple iPad Pro M4 256GB Wi-Fi',['아이패드 에어 M4 256GB','아이패드 프로 M2 256GB']],
  ['용량','아이패드 미니 7세대 256GB만 찾아줘','Apple 아이패드 미니 7세대 256GB',['아이패드 미니 7세대 128GB','아이패드 미니 6세대 256GB']]
];

function row(id, title, price) {
  return { productId: String(id), vendorItemId: String(id + 100000), title,
    lprice: price, oprice: price, savePct: 0, mall: '쿠팡', isCoupang: true,
    link: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey='+id+'&itemId='+id+'&vendorItemId='+(id+100000), image: '' };
}
function makeDeps(question, rows, mode) {
  const calls = { plan: 0, answer: 0, search: 0 };
  const noMatch = { text: '조건에 맞는 상품을 찾지 못했어요.', picks: [] };
  return { calls,
    chat: async req => {
      if (req.role === 'classify') {
        calls.plan++;
        return { ok: true, finish: 'stop', text: JSON.stringify({ search: true, query: question, queries: [question], maxPrice: null, minPrice: null }) };
      }
      calls.answer++;
      const prompt = req.messages.at(-1).content;
      const lines = (prompt.match(/<상품>\n([\s\S]*?)\n<\/상품>/)?.[1] || '').split('\n').flatMap(line => {
        try { const p = JSON.parse(line); return p.ref ? [p] : []; } catch { return []; }
      });
      let answer = noMatch;
      if (mode !== 'false-absence' && lines.length) {
        // Same valid structured answer policy for every scenario: select first
        // candidate supplied by the engine, not the expected fixture ID.
        answer = { text: '[P1]을 추천해요.', picks: ['P1'] };
      }
      return { ok: true, finish: 'stop', text: JSON.stringify(answer) };
    },
    search: async () => { calls.search++; return { ok: true, items: rows.map(r => ({...r})) }; },
    attachHistory: async () => {},
    resolveContext: async () => ({ verified: [] }),
    selectorsFrom: () => [],
    drops: async () => [],
    catalog: async () => [],
    today: () => '2026-12-31'
  };
}

async function main() {
  const results = [];
  async function run(i, mode) {
    const [category, question, title, alternatives] = CASES[i];
    const base = 9100000000 + i*10;
    const correct = row(base+9, title, 399000);
    const distractors = alternatives.map((t,j) => row(base+j+1,t,199000+j*10000));
    const present = mode !== 'absent' && mode !== 'empty';
    const rows = mode === 'empty' ? [] : present ? [...distractors, correct] : distractors;
    const deps = makeDeps(question, rows, mode);
    const spec = { question, needCards: true, evidence: { complete: true, exactIds: present ? [correct.productId] : [] } };
    // Verify fixture's declared exact product is recognizable by the independent title oracle.
    // A malformed oracle is an infrastructure failure, never counted as the engine's fault.
    const oracle = judgeModelQuality({ ...spec, evidence: { complete: true, exactIds: [correct.productId] } }, { text: '요청하신 상품입니다.', items: [correct] });
    assert.equal(oracle.ok, true, 'Fixture exact identity invalid: '+question+' '+JSON.stringify(oracle));
    // Also validate the live/title-only parser for every distractor, so the
    // oracle can't pass merely because fixture IDs happen to differ.
    for (const wrong of distractors) {
      const check = judgeModelQuality({question,needCards:true}, {text:'추천해요.',items:[wrong]});
      assert.ok(check.reasons.includes('UNLABELED_WRONG_MODEL'), 'Fixture wrong identity not recognized: '+question+' / '+wrong.title+' '+JSON.stringify(check));
    }
    const result = await Lite.answer({ question }, deps);
    assert.equal(result.engine, 'lite');
    assert.ok(deps.calls.search > 0, 'Fixture must exercise search: '+question);
    const judgment = judgeModelQuality(spec, result);
    const oldOK = !!String(result.text || '').trim(); // former HTTP+nonempty proxy; no HTTP in direct engine test
    results.push({ id: i+1, category, mode, question, catalog: rows.map(r=>({productId:r.productId,title:r.title})),
      expectedExactIds: spec.evidence.exactIds, oldOK, judgment, text: result.text,
      cards: (result.items || []).map(c=>({productId:c.productId,title:c.title,lprice:c.lprice})), trace: result.lite, mockCalls: deps.calls });
    console.log((judgment.ok?'PASS':'FAIL')+' ['+mode+'] #'+(i+1)+' '+question+(judgment.ok?'':' — '+judgment.reasons.join(', ')));
  }
  for (let i=0;i<CASES.length;i++) {
    await run(i,'present');
    await run(i,'absent');
  }
  // Additional controls: empty result vs misleading no-match with real exact data.
  for (const i of [0,4,10,15]) { await run(i,'empty'); await run(i,'false-absence'); }
  assert.deepEqual(safety, { externalAttempts: 0, dbAttempts: 0 });
  const summarize = list => ({ total: list.length, pass: list.filter(r=>r.judgment.ok).length,
    fail: list.filter(r=>!r.judgment.ok).length, oldPass: list.filter(r=>r.oldOK).length });
  const groups = Object.fromEntries(['present','absent','empty','false-absence'].map(mode=>[mode,summarize(results.filter(r=>r.mode===mode))]));
  const categories = Object.fromEntries([...new Set(results.map(r=>r.category))].map(category=>[category,summarize(results.filter(r=>r.category===category))]));
  const summary = { ...summarize(results), groups, categories, safety, realOpenAI: 0, realMerchant: 0, dbWrites: 0 };
  const report = path.join(__dirname,'..','reports','ai-lite-model-baseline-a.json');
  fs.writeFileSync(report,JSON.stringify({summary,results},null,2)+'\n','utf8');
  console.log('A_BASELINE '+JSON.stringify(summary));
  if (summary.fail) process.exitCode = 1;
}
main().catch(err => { console.error('BASELINE_INFRASTRUCTURE_FAILURE',err.stack||err); process.exitCode=2; });
