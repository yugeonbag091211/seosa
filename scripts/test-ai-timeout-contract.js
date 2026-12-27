'use strict';

const fs = require('fs');
const assert = require('assert');

const html = require('./_frontend-source').frontendSource();
const ai = fs.readFileSync('api/ai.js', 'utf8');
const vercel = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));

function numberFrom(re, text, label) {
  const m = text.match(re);
  assert(m, `${label} not found`);
  return Number(m[1]);
}

const chatTimeoutMs = numberFrom(/CHAT_TIMEOUT_MS:\s*(\d+)/, html, 'CHAT_TIMEOUT_MS');
const requestBudgetMs = numberFrom(/REQUEST_BUDGET_MS\s*=\s*(\d+)/, ai, 'REQUEST_BUDGET_MS');

const sendAt = html.indexOf('send: function(preset)');
assert(sendAt >= 0, 'Chat.send not found');
const requestAt = html.indexOf("Api.call('askAI'", sendAt);
assert(requestAt >= 0, 'askAI request not found inside Chat.send');
const timerAt = html.indexOf('timer = setTimeout(function()', sendAt);
assert(timerAt >= 0, 'AI response timer not found');

// 서버는 브라우저가 보낸 가격 이력을 읽지 않는다(api/_aicontext.js). 질문마다 이력을 먼저 받느라
// 최대 4초를 기다리던 단계는 없앴다 (2026-12-26) — 다시 생기면 답이 그만큼 늦어진다.
assert(!/getHistoryBatch|ensureHistory/.test(html.slice(sendAt, requestAt)), 'Chat.send must not wait for a history prefetch');
assert(timerAt < requestAt, 'AI response timer must start before askAI');

// Keep enough client-side headroom for cold start, network transit, and JSON parsing.
assert(chatTimeoutMs >= requestBudgetMs + 5000,
  `client timeout needs >=5s headroom: client=${chatTimeoutMs}, backend=${requestBudgetMs}`);

const aiFn = vercel.functions && vercel.functions['api/ai.js'];
assert(aiFn && Number(aiFn.maxDuration) > 0, 'vercel.json must set api/ai.js maxDuration explicitly');
assert(Number(aiFn.maxDuration) * 1000 >= requestBudgetMs + 5000,
  `Vercel maxDuration needs >=5s headroom: max=${aiFn.maxDuration}s, backend=${requestBudgetMs}ms`);

// lite 엔진(기본)도 화면이 포기하기 전에 답한다.
const liteTotalMs = numberFrom(/TOTAL_MS\s*=\s*(\d+)/, fs.readFileSync('api/_ai-lite.js', 'utf8'), 'TOTAL_MS');
assert(chatTimeoutMs >= liteTotalMs + 3000, `client=${chatTimeoutMs}, lite=${liteTotalMs}`);

console.log(JSON.stringify({
  ok: true,
  chatTimeoutMs,
  liteTotalMs,
  requestBudgetMs,
  vercelMaxDurationSec: Number(aiFn.maxDuration)
}));
