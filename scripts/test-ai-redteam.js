#!/usr/bin/env node
'use strict';
// All provider responses are simulated. No external API calls.
// 2026-12-03: LLM 은 OpenAI 하나 — 예비 모델 없이 실패는 실패로 끝나야 한다.
const assert = require('node:assert/strict');
process.env.OPENAI_API_KEY = 'sk-test-redteam';
process.env.OPENAI_MODEL = 'gpt-6-luna';
delete process.env.OPENAI_FAILURE_COOLDOWN_MS;
process.env.AI_CACHE_TTL_MS = '300000';
const llm = require('../api/_llm');
const rate = require('../api/_ratelimit');
const oldFetch = global.fetch;
const oldWarn = console.warn;
console.warn = () => {};
let passes = 0;
const calls = [];
let mode = 'ok';
let active = 0, peak = 0;
function response(m) {
  const status = typeof m === 'number' ? m : m && m.status;
  if (status) return { ok: false, status, headers: { get: () => m.retryAfter || '' },
    text: async () => '{"error":"offline"}', json: async () => ({ error: 'offline' }) };
  if (m === 'malformed') return { ok: true, status: 200, json: async () => { throw Error('bad json'); } };
  if (m === 'body-hang') return { ok: true, status: 200, json: () => new Promise(() => {}) };
  const body = m === 'empty' || m === 'error-shaped' ? {}
    : { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] };
  return { ok: true, status: 200, json: async () => body };
}
global.fetch = async (url, options) => {
  if (String(url) !== 'https://api.openai.com/v1/responses') throw new Error(`unexpected fetch: ${url}`);
  const body = JSON.parse(options.body);
  calls.push({ provider: 'openai', model: body.model });
  active++; peak = Math.max(active, peak);
  try {
    if (mode === 'network' || mode === 'reset') throw Error(mode);
    if (mode === 'fetch-hang') return await new Promise(() => {});
    if (mode === 'slow') await new Promise(resolve => setTimeout(resolve, 25));
    return response(mode);
  } finally { active--; }
};
const ask = (id = 'same', extra = {}) => llm.chat({ role: 'answer',
  messages: [{ role: 'user', content: id }], maxTokens: 50, temperature: 0,
  perCallMs: 1000, budgetMs: 5000, ...extra });
function reset(m = 'ok') {
  llm._internal._reset(); calls.length = 0; active = 0; peak = 0; mode = m;
}
function check(label, condition) {
  assert.ok(condition, label); passes++;
  console.log(`PASS ${label}`);
}
async function run() {
  for (const m of ['ok', 'empty', 'malformed', 'error-shaped', 400, 401, 402, 403,
    404, 408, 429, 500, 502, 503, 504, 'network', 'reset']) {
    reset(m);
    const r = await ask(`openai-${m}`);
    check(`openai ${m} terminates`, typeof r.ok === 'boolean' && calls.length === 1
      && (m === 'ok' ? r.ok : !r.ok && r.text === ''));
    check(`openai ${m}: no other provider`, calls.every(c => c.provider === 'openai'));
  }
  for (const [m, label] of [[429, 'quota'], [401, 'auth'], [500, 'server']]) {
    reset(m);
    await ask(`cool-${m}-a`); calls.length = 0;
    const r = await ask(`cool-${m}-b`);
    check(`${label} cooldown persists`, calls.length === 0 && !r.ok && r.reason === 'cooldown');
  }
  for (const n of [10, 50, 100, 200]) {
    reset('slow');
    const result = await Promise.all(Array.from({ length: n }, () => ask(`identical-${n}`)));
    check(`identical ${n}: one upstream`, calls.length === 1 && result.every(r => r.ok));
    console.log(`METRIC identical_${n}_calls=${calls.length}`);
  }
  reset('slow');
  await Promise.all(Array.from({ length: 100 }, (_, i) => ask(`unique-${i}`)));
  check('100 unique: inflight cap', peak <= 2 && llm.stats().openAI.inflight === 0 && calls.length <= 100);
  console.log(`METRIC unique_100_calls=${calls.length} peak=${peak}`);
  reset(429);
  const storm = await Promise.all(Array.from({ length: 100 }, (_, i) => ask(`storm-${i}`)));
  check('100-user 429 storm terminates', storm.every(r => !r.ok) && calls.length <= 2);
  console.log(`METRIC all_429_calls=${calls.length}`);
  calls.length = 0;
  await ask('after-storm');
  check('429 cooldown prevents next wave', calls.length === 0);
  reset('body-hang');
  const started = Date.now();
  const timed = await ask('body-hang', { budgetMs: 5000 });
  check('body hang times out without fallback', !timed.ok && timed.reason === 'timeout' && Date.now() - started < 2500);
  check('body hang releases slot', llm.stats().openAI.inflight === 0);
  reset('fetch-hang');
  const allTimed = await ask('all-timeout', { budgetMs: 9000 });
  check('fetch hang terminates', !allTimed.ok && llm.stats().openAI.inflight === 0 && calls.length === 1);
  for (let i = 0; i < 10000; i++) {
    rate.check({ headers: { 'x-forwarded-for': `198.51.100.${i}` } },
      { name: 'redteam-memory', limit: 30, windowMs: 60000 });
  }
  check('rate bucket map stays bounded', rate._internal.buckets.size <= rate._internal.MAX_KEYS);
  const verifiedAtCapacity = rate.check({ headers: { 'x-forwarded-for': '203.0.113.9' } },
    { name: 'redteam-auth', key: 'user:verified@example.test', limit: 30, windowMs: 60000 });
  check('verified user admitted during guest key flood', verifiedAtCapacity.ok
    && rate._internal.buckets.size <= rate._internal.MAX_KEYS);
  rate._internal.buckets.clear();
  // Exercise the actual handler: 50 verified accounts behind one NAT must not
  // consume a shared 300/minute allowance.
  const auth = require('../api/_auth');
  const handler = require('../api/ai');
  const savedChat = llm.chat;
  const savedLog = console.log;
  process.env.AUTH_SECRET = 'offline-redteam-signing-key';
  llm.chat = async () => ({ ok: true, text: '안녕하세요.', model: 'fake', provider: 'fake',
    finish: 'stop', tried: [], usage: null, costUsd: 0 });
  const statuses = [];
  const promptLengths = [];
  const bombStatuses = [];
  let outageResponse;
  console.log = () => {};
  try {
    for (let u = 0; u < 50; u++) {
      const token = auth.issueToken(`redteam-${u}@example.test`);
      for (let n = 0; n < 7; n++) {
        const req = { method: 'POST', headers: { authorization: `Bearer ${token}`,
          'x-forwarded-for': '203.0.113.50' }, body: { question: '안녕하세요' } };
        const res = { statusCode: 200, setHeader() {}, status(code) { this.statusCode = code; return this; },
          json() { statuses.push(this.statusCode); return this; }, end() { statuses.push(this.statusCode); } };
        await handler(req, res);
      }
    }
    llm.chat = async opts => {
      promptLengths.push(opts.messages.reduce((n, m) => n + String(m.content || '').length, 0));
      return { ok: true, text: '안녕하세요.', model: 'fake', provider: 'fake',
        finish: 'stop', tried: [], usage: null, costUsd: 0 };
    };
    const token = auth.issueToken('prompt-bomb@example.test');
    for (const size of [10_000, 100_000, 1_000_000, 5_000_000]) {
      const huge = '가'.repeat(size);
      const req = { method: 'POST', headers: { authorization: `Bearer ${token}`,
        'x-forwarded-for': '203.0.113.51' }, body: {
        question: `안녕하세요 ${huge}`, chatHistory: [{ role: 'assistant', text: huge }],
        profile: { note: huge }, view: { source: 'search', keyword: huge },
        contextProducts: [{ title: huge, price: 10000 }]
      } };
      const res = { statusCode: 200, setHeader() {}, status(code) { this.statusCode = code; return this; },
        json() { bombStatuses.push(this.statusCode); return this; }, end() { bombStatuses.push(this.statusCode); } };
      await handler(req, res);
    }
    llm.chat = async () => ({ ok: false, reason: 'rate', text: '', model: '', tried: [] });
    const outageReq = { method: 'POST', headers: { authorization: `Bearer ${token}`,
      'x-forwarded-for': '203.0.113.51' }, body: { question: '안녕하세요' } };
    const outageRes = { statusCode: 200, setHeader() {}, status(code) { this.statusCode = code; return this; },
      json(body) { outageResponse = { status: this.statusCode, body }; return this; } };
    await handler(outageReq, outageRes);
  } finally { llm.chat = savedChat; console.log = savedLog; }
  check('50 verified users on one IP avoid shared 429', statuses.length === 350
    && statuses.every(s => s !== 429));
  check('10KB to 5MB inputs keep upstream prompt bounded', bombStatuses.length === 4
    && bombStatuses.every(s => s < 500) && promptLengths.length > 0
    && Math.max(...promptLengths) < 100000);
  check('all-provider outage on general question degrades without 500', outageResponse
    && outageResponse.status === 200 && outageResponse.body.degraded
    && !outageResponse.body.error);
  reset('ok', 'ok', 'ok');
  check('zero cost', llm.stats().paidCalls === 0 && llm.stats().estimatedCostUsd === 0);
  console.log(`TOTAL ${passes} PASS / 0 FAIL`);
}
run().catch(e => { console.warn = oldWarn; console.error(e); process.exitCode = 1; })
  .finally(() => { global.fetch = oldFetch; console.warn = oldWarn; });
