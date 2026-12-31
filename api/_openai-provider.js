'use strict';

/*
 * Direct OpenAI provider for SEOSA.
 *
 * The API key is read only from Vercel/server environment variables and is never
 * embedded in source.  This module intentionally only builds/parses the request;
 * timeout, circuit-breaker, fallback and accounting stay centralized in _llm.js.
 */
const ENDPOINT = 'https://api.openai.com/v1/responses';
const DEFAULT_MODEL = 'gpt-6-luna';
const MAX_MODEL_LEN = 80;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

function modelFromEnv() {
  const raw = String(process.env.OPENAI_MODEL || DEFAULT_MODEL).trim().slice(0, MAX_MODEL_LEN);
  return MODEL_RE.test(raw) ? raw : DEFAULT_MODEL;
}

const EFFORTS = ['low', 'medium'];

function request(model, opts) {
  const messages = Array.isArray(opts && opts.messages) ? opts.messages : [];
  const instructions = messages
    .filter(m => m && (m.role === 'system' || m.role === 'developer'))
    .map(m => String(m.content || ''))
    .filter(Boolean)
    .join('\n');

  const input = messages
    .filter(m => m && m.role !== 'system' && m.role !== 'developer')
    .map(m => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content || '')
    }));

  const body = {
    model,
    input,
    max_output_tokens: Math.max(1, Number(opts && opts.maxTokens) || 900),
    store: false
  };
  // GPT-6 Luna defaults to medium reasoning, which can consume most of SEOSA's
  // interactive latency budget before producing visible text. SEOSA already does
  // its product/ranking reasoning deterministically, so use Luna's documented
  // no-reasoning mode for the final conversational pass. Do not apply this to
  // other models because their supported effort levels can differ.
  // 호출부가 effort 를 말하면 그만큼 생각하고 답한다 (_ai-lite). 생각한 글자도 max_output_tokens 에 든다.
  if (/^gpt-6-luna(?:$|-)/i.test(model)) body.reasoning = { effort: EFFORTS.includes(opts && opts.effort) ? opts.effort : 'none' };
  if (instructions) body.instructions = instructions;

  // Structured Output — text.format 으로 JSON 스키마 강제
  if (opts && opts.jsonSchema && typeof opts.jsonSchema === 'object') {
    body.text = {
      format: {
        type: 'json_schema',
        name: String(opts.jsonSchema.name || 'response'),
        strict: true,
        schema: opts.jsonSchema.schema
      }
    };
  }

  return {
    url: ENDPOINT,
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body
  };
}

function parse(data) {
  let text = '';
  const output = Array.isArray(data && data.output) ? data.output : [];
  for (const item of output) {
    if (!item || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part && part.type === 'output_text' && typeof part.text === 'string') text += part.text;
    }
  }
  // Some SDK/proxy surfaces expose output_text as a convenience field. The raw
  // Responses API normally uses output[].content[], but accepting this is harmless.
  if (!text && data && typeof data.output_text === 'string') text = data.output_text;

  const u = data && data.usage;
  const usage = u ? {
    inputTokens: Number(u.input_tokens) || 0,
    outputTokens: Number(u.output_tokens) || 0,
    totalTokens: Number(u.total_tokens) || ((Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0))
  } : null;

  return {
    text,
    finish: finishOf(data),
    usage
  };
}

/*
 * Responses API 는 끝난 까닭을 status·incomplete_details 로 준다. 호출부(api/ai.js)는
 * chat/completions 식 finish_reason 을 읽으므로 같은 말로 맞춘다 — 'incomplete' 를 그대로
 * 넘기면 max_output_tokens 에 걸려 잘린 답이 'length' 로 잡히지 않고 반쪽 문장으로 나간다.
 */
function finishOf(data) {
  const status = String((data && data.status) || '');
  if (status === 'completed') return 'stop';
  if (status === 'incomplete') {
    const why = data && data.incomplete_details && data.incomplete_details.reason;
    return why === 'content_filter' ? 'content_filter' : 'length';
  }
  return status;
}

module.exports = {
  ENDPOINT,
  DEFAULT_MODEL,
  modelFromEnv,
  request,
  parse,
  _internal: { MODEL_RE }
};
