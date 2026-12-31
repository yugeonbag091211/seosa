'use strict';
/**
 * 테스트 전용 — OpenAI Responses API 호출을 «chat/completions 모양» 가짜 LLM 에 잇는 다리.
 *
 * 2026-12-03 무료 AI(OpenRouter 등)를 빼면서 운영 LLM 은 OpenAI 하나가 됐다. 오프라인
 * 테스트들은 가짜 LLM 을 chat/completions 모양({ max_tokens, messages } → { choices })으로
 * 짜 두었다. 시나리오를 다시 쓰지 않도록, 이 다리가 OpenAI 요청을 그 모양으로 바꿔
 * 기존 가짜 fetch 에 넘기고, 응답을 Responses 모양({ output:[{content:[output_text]}] })
 * 으로 돌려준다.
 *
 *   require('./_openai-stub').install();   // 테스트 파일 맨 위(환경변수 설정 뒤)에서 한 번
 *
 * install 이후에 global.fetch 를 몇 번 다시 넣어도 다리가 유지된다(setter 로 안쪽만 바꾼다).
 */
const OPENAI_URL = 'api.openai.com/v1/responses';
const LEGACY_URL = 'https://openrouter.ai/api/v1/chat/completions';

function toLegacyBody(body) {
  const messages = [];
  if (body.instructions) messages.push({ role: 'system', content: String(body.instructions) });
  for (const m of Array.isArray(body.input) ? body.input : []) {
    messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') });
  }
  return { model: body.model, max_tokens: body.max_output_tokens, messages, ...(body.text?.format?.name ? { schemaName: body.text.format.name } : {}) };
}

function toOpenAIResponse(res) {
  if (!res || !res.ok) return res;
  return {
    ok: true,
    status: res.status || 200,
    headers: res.headers,
    json: async () => {
      const j = await res.json();
      const choice = j && Array.isArray(j.choices) ? j.choices[0] : null;
      const text = choice && choice.message && typeof choice.message.content === 'string' ? choice.message.content : '';
      const fr = choice && choice.finish_reason;
      const out = { status: fr === 'length' ? 'incomplete' : 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] };
      if (fr === 'length') out.incomplete_details = { reason: 'max_output_tokens' };
      if (j && j.usage) {
        out.usage = { input_tokens: j.usage.prompt_tokens || 0, output_tokens: j.usage.completion_tokens || 0 };
      }
      return out;
    },
    text: async () => (typeof res.text === 'function' ? res.text() : '')
  };
}

function bridge(inner) {
  return async function bridgedFetch(url, opts) {
    if (String(url).includes(OPENAI_URL)) {
      const body = JSON.parse((opts && opts.body) || '{}');
      const legacy = Object.assign({}, opts, { body: JSON.stringify(toLegacyBody(body)) });
      return toOpenAIResponse(await inner(LEGACY_URL, legacy));
    }
    return inner(url, opts);
  };
}

let installed = false;
function install() {
  if (!process.env.OPENAI_API_KEY) process.env.OPENAI_API_KEY = 'sk-test-offline';
  if (!process.env.OPENAI_MODEL) process.env.OPENAI_MODEL = 'gpt-6-luna';
  if (process.env.OPENAI_FAILURE_COOLDOWN_MS === undefined) process.env.OPENAI_FAILURE_COOLDOWN_MS = '0';
  if (installed) return;
  installed = true;
  let inner = globalThis.fetch;
  let wrapped = bridge((...a) => inner(...a));
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    get() { return wrapped; },
    set(fn) { inner = fn; }
  });
}

module.exports = { install, toLegacyBody, toOpenAIResponse };
