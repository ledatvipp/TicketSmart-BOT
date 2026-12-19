import { resolveAiProviderRuntime } from './aiProvider.js';
import { recordAiOutputFailure, recordAiOutputSuccess, recordAiUsage, resilientJsonRequestWithModelFallback } from './aiRuntime.js';
import { extractResponseText } from './openaiResponse.js';
import { recordPersistentAiUsage } from './ai-usage.js';
import { assertCompletionPolicy } from './ai-policy.js';

function outputError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
function messageText(message) {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) throw outputError('INVALID_MESSAGE', 'AI chỉ hỗ trợ tin nhắn văn bản');
  return message.content.map((part) => {
    if (!['text', 'input_text', 'output_text'].includes(part?.type) || typeof part.text !== 'string') throw outputError('INVALID_MESSAGE', 'AI chỉ hỗ trợ tin nhắn văn bản');
    return part.text;
  }).join('\n');
}
export function requiresMiniMaxAdaptiveThinking(model = '') {
  return /^minimax-m3\.[1-9]/i.test(String(model || '').trim());
}
export function buildCompletionPayload(runtime, { instructions = '', messages = [], schema = null, maxTokens = 4096, temperature = 0.3, disableReasoning = false } = {}) {
  if (!Array.isArray(messages) || !messages.length) throw outputError('INVALID_MESSAGE', 'Thiếu tin nhắn AI');
  const normalized = messages.map((message) => {
    if (!['system', 'user', 'assistant'].includes(message?.role)) throw outputError('INVALID_MESSAGE', 'AI role không hợp lệ');
    return { role: message.role, content: messageText(message) };
  });
  const tokens = Math.max(1, Math.min(32768, Math.floor(Number(maxTokens) || 4096)));
  const temp = Math.max(0.01, Math.min(1, Number(temperature) || 0.3));
  if (runtime.provider === 'minimax') {
    const forceAdaptive = requiresMiniMaxAdaptiveThinking(runtime.model);
    const useAdaptive = forceAdaptive || Boolean(runtime.reasoningEnabled && !disableReasoning);
    const cap = runtime.maxCompletionTokens || 4096;
    const miniMaxMaxCompletionTokens = forceAdaptive
      ? Math.min(Math.max(tokens, Math.min(2048, cap)), Math.max(cap, tokens))
      : useAdaptive
        ? cap
        : Math.min(tokens, cap);
    const system = [instructions, schema ? `Return only one valid JSON object matching this schema. Do not include Markdown, explanations or reasoning. JSON SCHEMA: ${JSON.stringify(schema)}` : ''].filter(Boolean).join('\n');
    return {
      model: runtime.model,
      messages: [...(system ? [{ role: 'system', content: system }] : []), ...normalized],
      max_completion_tokens: miniMaxMaxCompletionTokens,
      temperature: temp,
      thinking: { type: useAdaptive ? 'adaptive' : 'disabled' },
      reasoning_split: true,
    };
  }
  return {
    model: runtime.model, instructions,
    input: normalized.map((message) => ({ role: message.role, content: [{ type: message.role === 'assistant' ? 'output_text' : 'input_text', text: message.content }] })),
    max_output_tokens: tokens,
    temperature: temp,
    ...(disableReasoning ? { reasoning: { enabled: false } } : runtime.reasoning ? { reasoning: runtime.reasoning } : {}),
    ...(schema ? { text: { format: { type: 'json_schema', name: 'discord_ai_result', strict: true, schema } } } : {}),
  };
}
export function validateSchemaValue(value, schema, path = '$') {
  const invalid = () => { throw outputError('INVALID_SCHEMA', `AI JSON không khớp schema tại ${path}`); };
  if (!schema || typeof schema !== 'object') invalid();
  if (schema.enum && !schema.enum.some((item) => item === value)) invalid();
  if (Object.hasOwn(schema, 'const') && schema.const !== value) invalid();
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const matchesType = (type) => ({ null: value === null, object: value !== null && typeof value === 'object' && !Array.isArray(value), array: Array.isArray(value), string: typeof value === 'string', boolean: typeof value === 'boolean', number: typeof value === 'number' && Number.isFinite(value), integer: Number.isInteger(value) })[type];
  if (schema.type && !types.some(matchesType)) invalid();
  if (typeof value === 'string' && ((schema.maxLength !== undefined && value.length > schema.maxLength) || (schema.minLength !== undefined && value.length < schema.minLength) || (schema.pattern && !new RegExp(schema.pattern).test(value)))) invalid();
  if (typeof value === 'number' && ((schema.minimum !== undefined && value < schema.minimum) || (schema.maximum !== undefined && value > schema.maximum))) invalid();
  if (Array.isArray(value)) {
    if ((schema.minItems !== undefined && value.length < schema.minItems) || (schema.maxItems !== undefined && value.length > schema.maxItems)) invalid();
    if (schema.uniqueItems && new Set(value.map((item) => JSON.stringify(item))).size !== value.length) invalid();
    if (schema.items) value.forEach((item, index) => validateSchemaValue(item, schema.items, `${path}[${index}]`));
  } else if (value !== null && typeof value === 'object') {
    for (const required of schema.required || []) if (!Object.hasOwn(value, required)) invalid();
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties || {}, key)) { if (schema.additionalProperties === false) invalid(); }
      else validateSchemaValue(value[key], schema.properties[key], `${path}.${key}`);
    }
  }
  return value;
}
export function parseCompletionPayload(payload, provider, schema = null) {
  let text;
  let finishReason;
  if (provider === 'minimax') {
    if (payload?.base_resp?.status_code) throw outputError('PROVIDER_ERROR', 'MiniMax từ chối yêu cầu');
    const choice = payload?.choices?.[0];
    finishReason = choice?.finish_reason || null;
    if (finishReason !== 'stop') throw outputError('INCOMPLETE_OUTPUT', 'AI không hoàn thành nội dung');
    text = typeof choice?.message?.content === 'string' ? choice.message.content.trim() : '';
  } else {
    finishReason = payload?.status || null;
    if (['incomplete', 'failed', 'cancelled', 'in_progress', 'queued'].includes(finishReason) || payload?.incomplete_details) throw outputError('INCOMPLETE_OUTPUT', 'AI không hoàn thành nội dung');
    text = extractResponseText(payload);
  }
  // Only assistant content is accepted; reasoning fields are never returned or logged.
  text = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (/<\/?think>/i.test(text)) throw outputError('INCOMPLETE_OUTPUT', 'AI không hoàn thành nội dung');
  if (!text) throw outputError('EMPTY_OUTPUT', 'AI không trả về nội dung');
  let data = null;
  if (schema) {
    try { data = JSON.parse(text); }
    catch { throw outputError('INVALID_JSON', 'AI không trả về JSON hợp lệ'); }
    validateSchemaValue(data, schema);
  }
  const usage = payload?.usage || {};
  const inputTokens = Number(usage.input_tokens ?? usage.prompt_tokens ?? 0) || 0;
  const outputTokens = Number(usage.output_tokens ?? usage.completion_tokens ?? 0) || 0;
  return { text, data, finishReason, usage: { inputTokens, outputTokens, totalTokens: Number(usage.total_tokens ?? inputTokens + outputTokens) || 0, reasoningTokens: Number(usage.output_tokens_details?.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens ?? 0) || 0 } };
}
export async function requestAiCompletion({ config = {}, purpose = 'answer', instructions = '', messages = [], schema = null, maxTokens = 4096, temperature = 0.3, timeoutMs = 30000, retries = 2, overrideApiKey = '', disableReasoning = false } = {}) {
  assertCompletionPolicy(config, purpose);
  const runtime = await resolveAiProviderRuntime(config, { purpose, overrideApiKey });
  if (!runtime) throw outputError('AI_NOT_CONFIGURED', 'AI provider chưa được cấu hình');
  const body = buildCompletionPayload(runtime, { instructions, messages, schema, maxTokens, temperature, disableReasoning });
  let result;
  try {
    result = await resilientJsonRequestWithModelFallback(runtime.provider === 'minimax' ? runtime.completionsUrl : runtime.responsesUrl, { method: 'POST', headers: runtime.headers, body: JSON.stringify(body) }, { service: `${runtime.provider}-${purpose}`, timeoutMs, retries, fallbackModel: runtime.fallbackModel, circuitFailures: 4, circuitSeconds: 45 });
  } catch (error) { await recordPersistentAiUsage(runtime, {}, error); throw error; }
  recordAiUsage(runtime.provider, result.modelUsed || runtime.model, result.payload?.usage);
  let parsed;
  try { parsed = parseCompletionPayload(result.payload, runtime.provider, schema); }
  catch (error) { recordAiOutputFailure(`${runtime.provider}-${purpose}${result.fallbackUsed ? '-fallback' : ''}`, error); await recordPersistentAiUsage({ ...runtime, model: result.modelUsed || runtime.model }, result.payload?.usage, error); throw error; }
  recordAiOutputSuccess(`${runtime.provider}-${purpose}${result.fallbackUsed ? '-fallback' : ''}`);
  await recordPersistentAiUsage({ ...runtime, model: result.modelUsed || runtime.model }, result.payload?.usage);
  return { ...parsed, provider: runtime.provider, model: result.modelUsed || runtime.model, modelUsed: result.modelUsed || runtime.model, requestedModel: result.requestedModel || runtime.model, fallbackUsed: result.fallbackUsed, requestId: result.requestId, attempts: result.attempts, latencyMs: result.latencyMs };
}
