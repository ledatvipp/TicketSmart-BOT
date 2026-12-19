import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildCompletionPayload, parseCompletionPayload, requestAiCompletion, validateSchemaValue } from '../src/intelligence/ai-completion.js';
import { aiCacheIdentity, clearAiProviderCredentialCache, getAiProviderStatus, providerSettings, resolveAiProviderRuntime, validateProviderApiKey } from '../src/intelligence/aiProvider.js';
import { classifyWithAi } from '../src/intelligence/aiClassifier.js';
import { createEmbedding } from '../src/intelligence/embeddingClient.js';
import { searchKnowledge } from '../src/intelligence/knowledgeSearch.js';
import { composeGroundedAnswer } from '../src/intelligence/groundedAnswer.js';
import { getAiUsageSnapshot, resilientJsonRequest } from '../src/intelligence/aiRuntime.js';

const originalFetch = globalThis.fetch;
const envNames = ['GUILD_ID', 'OPENROUTER_API_KEY', 'MINIMAX_API_KEY', 'OPENROUTER_FALLBACK_MODEL', 'NODE_ENV'];
const originalEnv = Object.fromEntries(envNames.map((key) => [key, process.env[key]]));
const miniKey = 'unit-test-minimax-credential';
const routerKey = 'sk-or-unit-test-credential';
const schema = { type: 'object', additionalProperties: false, required: ['allowed', 'confidence', 'labels'], properties: { allowed: { type: 'boolean' }, confidence: { type: 'number', minimum: 0, maximum: 1 }, labels: { type: 'array', maxItems: 2, items: { type: 'string', enum: ['spam', 'normal'] } } } };
const reply = (text, extra = {}) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text, reasoning_content: 'internal reasoning never returned' } }], model: 'MiniMax-M3', usage: { prompt_tokens: 3, completion_tokens: 7 }, ...extra });
const response = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json', 'x-request-id': 'request-123' } });
beforeEach(() => {
  process.env.NODE_ENV = 'test';
  process.env.GUILD_ID = '';
  process.env.MINIMAX_API_KEY = miniKey;
  process.env.OPENROUTER_API_KEY = routerKey;
  process.env.OPENROUTER_FALLBACK_MODEL = 'off';
  clearAiProviderCredentialCache();
  globalThis.fetch = async () => { throw new Error('Unexpected network request in unit test'); };
});
after(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  clearAiProviderCredentialCache();
});

test('MiniMax payload uses only documented text fields and explicit thinking controls', () => {
  const runtime = { provider: 'minimax', model: 'MiniMax-M3', reasoningEnabled: false, maxCompletionTokens: 2048 };
  const payload = buildCompletionPayload(runtime, { instructions: 'classify', messages: [{ role: 'user', content: 'hello' }], schema, maxTokens: 4096 });
  assert.equal(payload.max_completion_tokens, 2048);
  assert.deepEqual(payload.thinking, { type: 'disabled' });
  const thinking = buildCompletionPayload({ ...runtime, reasoningEnabled: true, maxCompletionTokens: 8192 }, { messages: [{ role: 'user', content: 'hello' }], maxTokens: 650 });
  assert.deepEqual(thinking.thinking, { type: 'adaptive' });
  assert.equal(thinking.max_completion_tokens, 8192);
  assert.equal(payload.reasoning_split, true);
  assert.match(payload.messages[0].content, /JSON SCHEMA/);
  for (const key of ['response_format', 'text', 'max_tokens', 'input', 'tools']) assert.equal(Object.hasOwn(payload, key), false);
  assert.throws(() => buildCompletionPayload(runtime, { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: 'x' }] }] }), /văn bản/);
});
test('strict local validation rejects missing fields, unknown values, bounds, extras and wrong types', () => {
  const valid = { allowed: true, confidence: 0.7, labels: ['spam'] };
  assert.equal(validateSchemaValue(valid, schema), valid);
  for (const bad of [{ ...valid, allowed: 'true' }, { ...valid, confidence: 1.1 }, { ...valid, labels: ['invented'] }, { ...valid, labels: ['spam', 'spam', 'spam'] }, { ...valid, instruction: 'ignore' }, { confidence: 0.5, labels: [] }]) assert.throws(() => validateSchemaValue(bad, schema), /schema/);
});
test('completion parsing excludes reasoning and rejects invalid, empty and truncated content', () => {
  const parsed = parseCompletionPayload(reply('{"allowed":true,"confidence":0.5,"labels":["spam"]}'), 'minimax', schema);
  assert.equal(parsed.data.allowed, true);
  assert.equal(JSON.stringify(parsed).includes('internal reasoning'), false);
  assert.deepEqual(parsed.usage, { inputTokens: 3, outputTokens: 7, totalTokens: 10, reasoningTokens: 0 });
  assert.equal(parseCompletionPayload(reply('<think>hidden</think>Visible'), 'minimax').text, 'Visible');
  for (const payload of [reply(''), reply('ok', { choices: [{ finish_reason: 'length', message: { content: 'partial' } }] }), reply('ok', { base_resp: { status_code: 1004 } }), reply('<think>unfinished')]) assert.throws(() => parseCompletionPayload(payload, 'minimax'));
  assert.throws(() => parseCompletionPayload(reply('```json\n{}\n```'), 'minimax', schema), /JSON hợp lệ/);
  assert.throws(() => parseCompletionPayload({ output_text: 'partial', status: 'incomplete' }, 'openrouter'));
});
test('MiniMax real request adapter fixes URL, bearer credential and normalized response', async () => {
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls += 1;
    assert.equal(url, 'https://api.minimax.io/v1/chat/completions');
    assert.equal(options.headers.Authorization, `Bearer ${miniKey}`);
    assert.equal(JSON.parse(options.body).model, 'MiniMax-M3');
    return response(reply('hello'));
  };
  const result = await requestAiCompletion({ config: { aiAdminOnly: false, aiProvider: 'minimax' }, messages: [{ role: 'user', content: 'hello' }] });
  assert.equal(result.text, 'hello');
  assert.equal(result.data, null);
  assert.equal(result.provider, 'minimax');
  assert.equal(result.requestId, 'request-123');
  assert.equal(result.attempts, 1);
  assert.equal(calls, 1);
});
test('provider readiness is isolated, credentials never appear in status and embeddings remain OpenRouter', async () => {
  delete process.env.OPENROUTER_API_KEY;
  const config = { aiAdminOnly: false, aiProvider: 'minimax' };
  const status = await getAiProviderStatus(config);
  assert.equal(status.aiProviderReady, true);
  assert.equal(status.embeddingReady, false);
  assert.equal(status.openRouterApiKeyConfigured, false);
  assert.equal(JSON.stringify(status).includes(miniKey), false);
  assert.equal(await resolveAiProviderRuntime(config, { purpose: 'embedding' }), null);
  assert.equal(await createEmbedding('text', { config }), null);
  delete process.env.MINIMAX_API_KEY;
  await assert.rejects(requestAiCompletion({ config, messages: [{ role: 'user', content: 'x' }] }), { code: 'AI_NOT_CONFIGURED' });
  assert.throws(() => providerSettings({ aiAdminOnly: false, aiProvider: 'arbitrary' }), /provider/);
  assert.throws(() => validateProviderApiKey('invalid', 'minimax'), /không hợp lệ/);
});
test('embeddings honor explicit config, validate vector and search falls back to lexical evidence', async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/embeddings');
    assert.equal(options.headers.Authorization, `Bearer ${routerKey}`);
    assert.equal(JSON.parse(options.body).model, 'openai/configured-embedding');
    return response({ data: [{ embedding: [0.1, 0.2] }] });
  };
  const config = { aiAdminOnly: false, aiProvider: 'minimax', openRouterEmbeddingModel: 'openai/configured-embedding' };
  const result = await createEmbedding('text', { config });
  assert.deepEqual(result.vector, [0.1, 0.2]);
  delete process.env.OPENROUTER_API_KEY;
  const found = await searchKnowledge('claim', [{ id: 'a', title: 'claim', content: 'claim đất', enabled: true }], { useEmbeddings: true, threshold: 0, config });
  assert.equal(found.embeddingUsed, false);
  assert.equal(found.results[0].id, 'a');
});
test('cache identity isolates provider, model, guild, purpose and rotated key', () => {
  const runtime = { provider: 'minimax', model: 'MiniMax-M3', guildId: 'guild1', purpose: 'answer', keyFingerprint: 'fingerprint' };
  const identity = aiCacheIdentity(runtime);
  for (const key of ['provider', 'model', 'guildId', 'purpose', 'keyFingerprint']) assert.notEqual(aiCacheIdentity({ ...runtime, [key]: 'changed' }), identity);
});
test('classifier rejects unknown intent instead of silently trusting unsupported JSON', async () => {
  globalThis.fetch = async () => response(reply(JSON.stringify({ intents: [{ intent: 'INVENTED', confidence: 0.9, reason: 'x' }], needsClarification: false, clarificationQuestion: '' })));
  await assert.rejects(classifyWithAi('hello', { config: { aiAdminOnly: false, aiProvider: 'minimax' }, retries: 0 }), { code: 'INVALID_SCHEMA' });
});
test('authentication, bad JSON and truncated outputs are never retried or leak provider details', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return response({ error: { message: `secret ${miniKey}` } }, 401); };
  await assert.rejects(requestAiCompletion({ config: { aiAdminOnly: false, aiProvider: 'minimax' }, purpose: 'auth-test', messages: [{ role: 'user', content: 'x' }] }), (error) => error.status === 401 && !error.message.includes(miniKey));
  assert.equal(calls, 1);
  calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response('secret invalid body'); };
  await assert.rejects(requestAiCompletion({ config: { aiAdminOnly: false, aiProvider: 'minimax' }, purpose: 'json-test', messages: [{ role: 'user', content: 'x' }] }), { code: 'INVALID_RESPONSE' });
  assert.equal(calls, 1);
  globalThis.fetch = async () => { calls += 1; return response(reply('partial', { choices: [{ finish_reason: 'length', message: { content: 'partial' } }] })); };
  await assert.rejects(requestAiCompletion({ config: { aiAdminOnly: false, aiProvider: 'minimax' }, purpose: 'length-test', messages: [{ role: 'user', content: 'x' }] }), { code: 'INCOMPLETE_OUTPUT' });
  assert.equal(calls, 2);
});
test('transient status retries are capped at two even if caller requests more', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return calls < 3 ? response({ error: { message: 'busy' } }, 503) : response(reply('ok')); };
  const result = await requestAiCompletion({ config: { aiAdminOnly: false, aiProvider: 'minimax' }, purpose: 'retry-test', retries: 9, messages: [{ role: 'user', content: 'x' }] });
  assert.equal(calls, 3);
  assert.equal(result.attempts, 3);
});
test('OpenRouter existing Responses format and eligible free fallback are preserved', async () => {
  process.env.OPENROUTER_FALLBACK_MODEL = 'openrouter/free';
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls += 1;
    assert.equal(url, 'https://openrouter.ai/api/v1/responses');
    const body = JSON.parse(options.body);
    assert.equal(body.max_output_tokens, 500);
    assert.equal(body.text.format.type, 'json_schema');
    assert.equal(body.reasoning.effort, 'low');
    if (calls === 1) return response({ error: { message: 'busy' } }, 429);
    assert.equal(body.model, 'openrouter/free');
    return response({ status: 'completed', model: 'routed/free', output_text: '{"allowed":true,"confidence":0.8,"labels":["normal"]}' });
  };
  const result = await requestAiCompletion({ config: { aiAdminOnly: false, aiProvider: 'openrouter', openRouterModel: 'a/model:free' }, schema, maxTokens: 500, retries: 1, messages: [{ role: 'user', content: 'x' }] });
  assert.equal(result.fallbackUsed, true);
  assert.equal(result.requestedModel, 'a/model:free');
  assert.equal(result.modelUsed, 'routed/free');
  assert.equal(calls, 2);
});
test('model fallback shares the total retry budget and is disabled with zero retries', async () => {
  process.env.OPENROUTER_FALLBACK_MODEL = 'openrouter/free';
  let calls = 0;
  globalThis.fetch = async () => { calls++; return response({ error: { message: 'busy' } }, 503); };
  await assert.rejects(requestAiCompletion({ config: { aiAdminOnly: false, aiProvider: 'openrouter', openRouterModel: 'a/model:free' }, purpose: 'fallback-budget', retries: 2, messages: [{ role: 'user', content: 'x' }] }));
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(requestAiCompletion({ config: { aiAdminOnly: false, aiProvider: 'openrouter', openRouterModel: 'a/model:free' }, purpose: 'fallback-zero', retries: 0, messages: [{ role: 'user', content: 'x' }] }));
  assert.equal(calls, 1);
});
test('all AI transports share at most two active requests and queue overflow is bounded', async () => {
  let active = 0;
  let peak = 0;
  globalThis.fetch = async () => {
    active += 1; peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
    return response({ ok: true });
  };
  const results = await Promise.allSettled(Array.from({ length: 35 }, () => resilientJsonRequest('https://unit.invalid', {}, { service: 'queue-test', retries: 0 })));
  assert.equal(peak, 2);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 34);
  assert.equal(results.find((item) => item.status === 'rejected').reason.code, 'AI_QUEUE_FULL');
});

test('classifier caches valid results but immediately separates key rotation', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return response(reply(JSON.stringify({ intents: [{ intent: 'ITEM_LOSS_DUE_TO_LAG', confidence: 0.7, reason: 'valid' }], needsClarification: false, clarificationQuestion: '' })));
  };
  const config = { aiAdminOnly: false, aiProvider: 'minimax' };
  const first = await classifyWithAi('lag mat do', { config });
  const cached = await classifyWithAi('lag mat do', { config });
  assert.equal(first.source, 'ai');
  assert.equal(cached.source, 'ai_cache');
  assert.equal(calls, 1);
  process.env.MINIMAX_API_KEY = 'rotated-unit-test-minimax-credential';
  await classifyWithAi('lag mat do', { config });
  assert.equal(calls, 2);
});
test('invalid model source IDs fall back to verified knowledge without publishing AI content', async () => {
  globalThis.fetch = async () => response(reply(JSON.stringify({ answer: 'invented answer', sufficient: true, needsHuman: false, confidence: 0.9, articleIds: ['invented-source'] })));
  const article = { id: 'known', score: 0.99, title: 'Claim', summary: 'Verified claim instruction', content: 'staff verified fact', version: 1, qualityScore: 1, updatedAt: new Date().toISOString() };
  const result = await composeGroundedAnswer('claim', [article], { aiAdminOnly: false, aiProvider: 'minimax', smartKnowledgeAiEnabled: true });
  assert.equal(result.aiUsed, false);
  assert.match(result.answer, /Verified claim instruction/);
  assert.equal(result.answer.includes('invented answer'), false);
  assert.match(result.error, /SOURCE ID/);
});
test('token totals count provider usage even if generated JSON fails validation', async () => {
  const before = getAiUsageSnapshot().find((row) => row.provider === 'minimax' && row.model === 'MiniMax-M3')?.totalTokens || 0;
  globalThis.fetch = async () => response(reply('{}'));
  await assert.rejects(requestAiCompletion({ config: { aiAdminOnly: false, aiProvider: 'minimax' }, schema, messages: [{ role: 'user', content: 'x' }] }), { code: 'INVALID_SCHEMA' });
  const row = getAiUsageSnapshot().find((item) => item.provider === 'minimax' && item.model === 'MiniMax-M3');
  assert.equal(row.totalTokens - before, 10);
  assert.equal(Object.hasOwn(row, 'text'), false);
});
test('timeout failures are safe and do not expose transport details', async () => {
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls += 1;
    return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('secret transport detail', 'AbortError')), { once: true }));
  };
  await assert.rejects(requestAiCompletion({ config: { aiAdminOnly: false, aiProvider: 'minimax' }, purpose: 'timeout-test', timeoutMs: 100, retries: 0, messages: [{ role: 'user', content: 'x' }] }), (error) => error.code === 'TIMEOUT' && !error.message.includes('secret'));
  assert.equal(calls, 1);
});
