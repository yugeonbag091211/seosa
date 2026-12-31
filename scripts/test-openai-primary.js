#!/usr/bin/env node
'use strict';

/* Offline contract test: OpenAI is the only LLM provider — no free-model fallback. */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const savedEnv = {
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OPENAI_MODEL: process.env.OPENAI_MODEL,
  AI_CACHE_TTL_MS: process.env.AI_CACHE_TTL_MS
};
const realFetch = global.fetch;
const realWarn = console.warn;

process.env.OPENAI_API_KEY = 'sk-test-openai-secret-never-log';
process.env.OPENAI_MODEL = 'gpt-6-luna';
process.env.AI_CACHE_TTL_MS = '0';

const llm = require('../api/_llm');
let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.log(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`); }
}

function openAIResponse(text) {
  return {
    ok: true, status: 200,
    json: async () => ({
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
      usage: { input_tokens: 1000, output_tokens: 100, total_tokens: 1100 }
    })
  };
}

(async () => {
  console.log('=== OpenAI primary provider contract ===');

  // 1) Success: OpenAI must be the first and only upstream call.
  {
    llm._internal._reset();
    const calls = [];
    global.fetch = async (url, opts) => {
      calls.push({ url: String(url), opts, body: JSON.parse(opts.body) });
      if (String(url) === 'https://api.openai.com/v1/responses') return openAIResponse('OPENAI_OK');
      throw new Error(`unexpected fallback call: ${url}`);
    };
    const r = await llm.chat({ role: 'answer', messages: [{ role: 'user', content: 'G304 가격 알려줘' }], maxTokens: 200, budgetMs: 9000 });
    ok(r.ok && r.provider === 'openai' && r.text === 'OPENAI_OK', 'OpenAI success is returned as primary');
    ok(calls.length === 1 && calls[0].url === 'https://api.openai.com/v1/responses', 'OpenAI Responses endpoint is called first');
    ok(calls[0].body.model === 'gpt-6-luna' && calls[0].body.store === false, 'configured model + store:false are enforced');
    ok(calls[0].body.reasoning && calls[0].body.reasoning.effort === 'none', 'Luna uses reasoning:none for interactive latency');
    ok(calls[0].body.max_output_tokens === 200, 'output token ceiling is forwarded');
    const s = llm.stats();
    ok(s.primaryProvider === 'openai' && s.paidCalls === 1 && s.openAI.successes === 1, 'paid-provider accounting records the call');
    ok(Number(r.costUsd) > 0 && Number(s.estimatedCostUsd) > 0, 'known Luna usage produces a cost estimate');
    const otherReq = require('../api/_openai-provider').request('gpt-6.1-sol', { messages: [{ role: 'user', content: 'x' }], maxTokens: 10 });
    ok(!otherReq.body.reasoning, 'Luna latency override is not applied to other models');
  }

  // 방문자 답(_ai-lite)은 얼마나 생각하고 답할지 말한다. 말하지 않거나 모르는 말이면 생각하지 않는다.
  {
    const { request } = require('../api/_openai-provider'), msg = [{ role: 'user', content: '노트북 추천해줘' }];
    const effortOf = effort => request('gpt-6-luna', { messages: msg, maxTokens: 10, effort }).body.reasoning.effort;
    ok(effortOf('low') === 'low' && effortOf('medium') === 'medium', 'reasoning effort asked by the caller is forwarded');
    ok([undefined, null, '', 'high', 'max', 3].every(x => effortOf(x) === 'none'), 'unknown reasoning efforts fall back to none');
    ok(!request('gpt-6.1-sol', { messages: msg, maxTokens: 10, effort: 'medium' }).body.reasoning, 'caller effort is not applied to other models');

    const ttlWas = process.env.AI_CACHE_TTL_MS;
    process.env.AI_CACHE_TTL_MS = '60000';
    llm._internal._reset();
    const sent = [];
    global.fetch = async (url, opts) => { sent.push(JSON.parse(opts.body).reasoning.effort); return openAIResponse('EFFORT_' + sent.length); };
    const say = effort => llm.chat({ role: 'answer', messages: msg, maxTokens: 200, budgetMs: 9000, effort });
    const plain = await say(undefined), deep = await say('medium'), again = await say('medium');
    ok(plain.text === 'EFFORT_1' && deep.text === 'EFFORT_2' && sent.join() === 'none,medium', 'the same question asked with another effort is not served from cache');
    ok(again.text === 'EFFORT_2' && sent.length === 2, 'the same question and effort is served from cache');

    llm._internal._reset(); sent.length = 0;
    const both = await Promise.all([say('low'), say('medium')]);
    ok(sent.length === 2 && both[0].text !== both[1].text, 'simultaneous calls with different efforts are not merged');
    if (ttlWas === undefined) delete process.env.AI_CACHE_TTL_MS; else process.env.AI_CACHE_TTL_MS = ttlWas;
  }

  // A live request on 2026-10-23 hit the fixed 8s OpenAI deadline and fell back
  // before the upstream produced a response. Reproduce that latency boundary.
  {
    llm._internal._reset();
    global.fetch = async (url) => {
      if (String(url) === 'https://api.openai.com/v1/responses') {
        await new Promise(resolve => setTimeout(resolve, 8200));
        return openAIResponse('SLOW_OPENAI_OK');
      }
      throw new Error(`unexpected provider: ${url}`);
    };
    const r = await llm.chat({ role: 'answer', messages: [{ role: 'user', content: '가격 기록을 설명해줘' }],
      maxTokens: 200, perCallMs: 16000, budgetMs: 16000 });
    ok(r.ok && r.provider === 'openai' && r.text === 'SLOW_OPENAI_OK',
      'OpenAI 응답이 8.2초 걸려도 설정된 요청 예산 안이면 조기 폴백하지 않는다', `${r.provider || 'none'} / ${r.reason || ''}`);
  }

  // 2) Quota/rate failure: no free fallback — fail closed, no other provider is called.
  {
    llm._internal._reset();
    const calls = [];
    global.fetch = async (url) => {
      calls.push(String(url));
      if (String(url) === 'https://api.openai.com/v1/responses') {
        return { ok: false, status: 429, json: async () => ({ error: { message: 'quota' } }) };
      }
      throw new Error(`unexpected provider: ${url}`);
    };
    const r = await llm.chat({ role: 'answer', messages: [{ role: 'user', content: '이어폰 추천' }], maxTokens: 200, budgetMs: 9000 });
    ok(!r.ok && r.text === '' && r.provider === 'openai', 'OpenAI failure fails closed (no free fallback)');
    ok(calls.length === 1 && calls[0] === 'https://api.openai.com/v1/responses', 'only OpenAI is contacted');
    ok(Array.isArray(r.tried) && r.tried[0] && r.tried[0].provider === 'openai', 'tried trace records OpenAI failure');
  }

  // 3) Auth errors must not log the API key or upstream body.
  {
    llm._internal._reset();
    const logs = [];
    console.warn = (...args) => logs.push(args.join(' '));
    global.fetch = async url => {
      if (String(url) === 'https://api.openai.com/v1/responses') return { ok: false, status: 401, json: async () => ({ error: { message: process.env.OPENAI_API_KEY } }) };
      throw new Error(`unexpected provider: ${url}`);
    };
    const r = await llm.chat({ role: 'answer', messages: [{ role: 'user', content: '안녕' }], maxTokens: 100, budgetMs: 9000 });
    console.warn = realWarn;
    ok(!r.ok && r.text === '', 'auth failure returns a safe empty failure');
    ok(logs.every(x => !x.includes('sk-test-openai-secret-never-log')), 'OpenAI API key is never logged');
  }

  // 4) No OpenAI key: no upstream request at all.
  {
    llm._internal._reset();
    delete process.env.OPENAI_API_KEY;
    const calls = [];
    global.fetch = async (url) => { calls.push(String(url)); throw new Error(`unexpected request without key: ${url}`); };
    const r = await llm.chat({ role: 'answer', messages: [{ role: 'user', content: '안녕' }], maxTokens: 100, budgetMs: 9000 });
    ok(!r.ok && r.reason === 'nokey', 'missing OpenAI key returns nokey');
    ok(calls.length === 0, 'no network request occurs without a key');
    process.env.OPENAI_API_KEY = 'sk-test-openai-secret-never-log';
  }

  // 5) Responses API finish → chat/completions finish_reason (ai.js 는 'length' 로 잘림을 판정한다).
  {
    const P = require('../api/_openai-provider');
    const out = t => [{ type: 'message', content: [{ type: 'output_text', text: t }] }];
    ok(P.parse({ status: 'completed', output: out('a') }).finish === 'stop', 'completed → stop');
    ok(P.parse({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: out('a') }).finish === 'length',
      'incomplete(max_output_tokens) → length — 잘린 답을 ai.js 가 알아챈다');
    ok(P.parse({ status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: out('a') }).finish === 'content_filter',
      'incomplete(content_filter) → content_filter');
  }

  // 6) Free-model router is gone.
  {
    const fs = require('fs');
    ok(!fs.existsSync(path.join(ROOT, 'api', '_llm-free.js')), 'api/_llm-free.js is removed');
    const src = fs.readFileSync(path.join(ROOT, 'api', '_llm.js'), 'utf8');
    ok(!/openrouter|gemini|groq/i.test(src), 'api/_llm.js has no free-provider references');
  }

  console.log(`\nOpenAI primary: ${pass} PASS / ${fail} FAIL`);
  if (fail) process.exitCode = 1;
})().catch(err => {
  console.warn = realWarn;
  console.error(err && err.stack || err);
  process.exitCode = 1;
}).finally(() => {
  global.fetch = realFetch;
  console.warn = realWarn;
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
