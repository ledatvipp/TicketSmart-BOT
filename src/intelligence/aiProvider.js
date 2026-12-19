import crypto from 'crypto';
import { decryptSecret } from '../lib/secrets.js';
import { clearRuntimeCache } from './aiRuntime.js';

export const OPENROUTER_RESPONSES_URL = 'https://openrouter.ai/api/v1/responses';
export const OPENROUTER_EMBEDDINGS_URL = 'https://openrouter.ai/api/v1/embeddings';
export const MINIMAX_COMPLETIONS_URL = 'https://api.minimax.io/v1/chat/completions';
export const MINIMAX_CODING_PLAN_REMAINS_URL = 'https://api.minimax.io/v1/api/openplatform/coding_plan/remains';
export const DEFAULT_OPENROUTER_MODEL = 'qwen/qwen3.7-flash';
export const SUGGESTED_OPENROUTER_MODELS = ['qwen/qwen3.7-flash', 'qwen/qwen3.8-flash', 'anthropic/claude-haiku-5.5', 'qwen/qwen-plus', 'google/gemma-4-26b-a4b-it:free'];
export const DEFAULT_OPENROUTER_EMBEDDING_MODEL = 'openai/text-embedding-3-small';
export const DEFAULT_OPENROUTER_FREE_FALLBACK_MODEL = 'openrouter/free';
export const DEFAULT_MINIMAX_MODEL = 'MiniMax-M3';
const REASONING_EFFORTS = new Set(['minimal', 'low', 'medium', 'high']);
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._~:@/+\-]{0,199}$/;
const credentialCache = new Map();
const CREDENTIAL_TTL_MS = 30_000;
const quotaCache = new Map();
const QUOTA_TTL_MS = 45_000;

export function validateAiProvider(value = 'openrouter') {
  if (!['openrouter', 'minimax'].includes(value)) throw new Error('AI provider không hợp lệ');
  return value;
}
function cleanModel(value, fallback = '') {
  const text = String(value || '').trim();
  return text && MODEL_RE.test(text) ? text : fallback;
}
export function validateProviderModel(value, { allowEmpty = false } = {}) {
  const text = String(value || '').trim();
  if (!text && allowEmpty) return '';
  if (!text || !MODEL_RE.test(text)) throw new Error('AI model ID không hợp lệ');
  return text;
}
export const validateOpenRouterModel = validateProviderModel;
export const validateMiniMaxModel = validateProviderModel;
export function validateProviderApiKey(value, provider = 'openrouter') {
  validateAiProvider(provider);
  const text = String(value || '').trim();
  if (text.length < 20 || text.length > 2048 || /\s/.test(text) || (provider === 'openrouter' && (!text.startsWith('sk-or-') || text.length > 512))) {
    throw new Error(`${provider === 'minimax' ? 'MiniMax' : 'OpenRouter'} API key không hợp lệ`);
  }
  return text;
}
export const validateOpenRouterApiKey = (value) => validateProviderApiKey(value, 'openrouter');
export function providerKeyMeta(apiKey, provider = 'openrouter') {
  const key = validateProviderApiKey(apiKey, provider);
  return { keyHint: `${key.slice(0, 8)}…${key.slice(-4)}`, keyFingerprint: crypto.createHash('sha256').update(key).digest('hex').slice(0, 16) };
}
export const openRouterKeyMeta = (key) => providerKeyMeta(key, 'openrouter');
export function clearAiProviderCredentialCache(provider = null, guildId = null) {
  for (const key of credentialCache.keys()) {
    const [rowGuild, rowProvider] = key.split(':');
    if ((!provider || provider === rowProvider) && (!guildId || guildId === rowGuild)) credentialCache.delete(key);
  }
  quotaCache.clear();
  clearRuntimeCache();
}
async function loadStoredCredential(provider, guildId) {
  if (!guildId) return null;
  const cacheId = `${guildId}:${provider}`;
  const cached = credentialCache.get(cacheId);
  if (cached?.expiresAt > Date.now()) return cached.value;
  try {
    const { prisma } = await import('../lib/db.js');
    const row = await prisma.aiProviderCredential.findUnique({ where: { guildId_provider: { guildId, provider } } });
    const value = row ? { apiKey: decryptSecret(row.apiKeyCiphertext), keyHint: row.keyHint || '', keyFingerprint: row.keyFingerprint || '', source: 'dashboard', lastTestedAt: row.lastTestedAt, lastTestStatus: row.lastTestStatus } : null;
    credentialCache.set(cacheId, { value, expiresAt: Date.now() + (value ? CREDENTIAL_TTL_MS : 5000) });
    return value;
  } catch {
    if (process.env.NODE_ENV !== 'test') console.warn('[AI PROVIDER] Không đọc được credential DB');
    return null;
  }
}
function freeFallbackModel() {
  const raw = String(process.env.OPENROUTER_FALLBACK_MODEL ?? '').trim();
  if (['off', 'none', 'false', '0'].includes(raw.toLowerCase())) return '';
  return cleanModel(raw, DEFAULT_OPENROUTER_FREE_FALLBACK_MODEL);
}
function isFreeModel(model) {
  return model === 'openrouter/free' || model.endsWith(':free');
}
export function providerSettings(config = {}, { provider = config.aiProvider || 'openrouter' } = {}) {
  validateAiProvider(provider);
  const openRouterModel = cleanModel(config.openRouterModel || process.env.OPENROUTER_MODEL, DEFAULT_OPENROUTER_MODEL);
  const model = provider === 'minimax' ? cleanModel(config.miniMaxModel || process.env.MINIMAX_MODEL, DEFAULT_MINIMAX_MODEL) : openRouterModel;
  return {
    provider, model,
    classifierModel: model,
    answerModel: provider === 'minimax' ? model : cleanModel(config.openRouterAnswerModel || process.env.OPENROUTER_ANSWER_MODEL, model),
    triageModel: provider === 'minimax' ? model : cleanModel(config.openRouterTriageModel || process.env.OPENROUTER_TRIAGE_MODEL, model),
    embeddingModel: cleanModel(config.openRouterEmbeddingModel || process.env.OPENROUTER_EMBEDDING_MODEL, DEFAULT_OPENROUTER_EMBEDDING_MODEL),
    freeFallbackModel: provider === 'openrouter' ? freeFallbackModel() : '',
    reasoningEnabled: provider === 'openrouter' ? config.openRouterReasoningEnabled !== false : config.miniMaxThinkingEnabled === true,
    reasoningEffort: REASONING_EFFORTS.has(config.openRouterReasoningEffort) ? config.openRouterReasoningEffort : 'low',
    maxCompletionTokens: Math.max(256, Math.min(32768, Number(config.miniMaxMaxCompletionTokens) || 4096)),
  };
}
export function isAiProviderConfigured(config = {}, { provider = config.aiProvider || 'openrouter' } = {}) {
  validateAiProvider(provider);
  const configured = provider === 'minimax' ? config.miniMaxApiKeyConfigured : config.openRouterApiKeyConfigured;
  return configured === true || (provider === (config.aiProvider || 'openrouter') && config.aiProviderReady === true) || Boolean(String(process.env[provider === 'minimax' ? 'MINIMAX_API_KEY' : 'OPENROUTER_API_KEY'] || '').trim());
}
async function resolveApiKey(config, provider, overrideApiKey = '') {
  if (overrideApiKey) return { apiKey: validateProviderApiKey(overrideApiKey, provider), source: 'request' };
  const guildId = String(config.guildId || process.env.GUILD_ID || '').trim();
  const stored = await loadStoredCredential(provider, guildId);
  if (stored?.apiKey) return { ...stored, apiKey: validateProviderApiKey(stored.apiKey, provider) };
  const envKey = String(process.env[provider === 'minimax' ? 'MINIMAX_API_KEY' : 'OPENROUTER_API_KEY'] || '').trim();
  return envKey ? { apiKey: validateProviderApiKey(envKey, provider), source: 'env' } : null;
}
function attributionHeaders() {
  const referer = String(process.env.OPENROUTER_HTTP_REFERER || process.env.PUBLIC_BASE_URL || '').trim();
  const title = String(process.env.OPENROUTER_APP_TITLE || 'Discord Smart Ticket').trim().slice(0, 80);
  return { ...(referer ? { 'HTTP-Referer': referer } : {}), ...(title ? { 'X-OpenRouter-Title': title } : {}) };
}
export async function resolveAiProviderRuntime(config = {}, { purpose = 'classifier', overrideApiKey = '', provider = config.aiProvider || 'openrouter' } = {}) {
  if (purpose === 'embedding') provider = 'openrouter';
  validateAiProvider(provider);
  const credential = await resolveApiKey(config, provider, overrideApiKey);
  if (!credential) return null;
  const settings = providerSettings(config, { provider });
  const selectedModel = { classifier: settings.classifierModel, answer: settings.answerModel, triage: settings.triageModel, embedding: settings.embeddingModel }[purpose] || settings.model;
  return {
    ...settings, model: selectedModel, purpose,
    fallbackModel: provider === 'openrouter' && purpose !== 'embedding' && isFreeModel(selectedModel) && selectedModel !== settings.freeFallbackModel ? settings.freeFallbackModel : '',
    apiKeySource: credential.source,
    keyFingerprint: providerKeyMeta(credential.apiKey, provider).keyFingerprint,
    guildId: String(config.guildId || process.env.GUILD_ID || '').trim(),
    responsesUrl: OPENROUTER_RESPONSES_URL, embeddingsUrl: OPENROUTER_EMBEDDINGS_URL,
    completionsUrl: MINIMAX_COMPLETIONS_URL,
    headers: { Authorization: `Bearer ${credential.apiKey}`, 'Content-Type': 'application/json', ...(provider === 'openrouter' ? attributionHeaders() : {}) },
    reasoning: provider === 'openrouter' && settings.reasoningEnabled ? { effort: settings.reasoningEffort } : null,
  };
}
export function aiCacheIdentity(runtime, purpose = runtime.purpose) {
  return [runtime.provider, runtime.model, purpose, runtime.guildId, runtime.keyFingerprint].join(':');
}
export async function getAiProviderStatus(config = {}) {
  const providers = {};
  for (const provider of ['openrouter', 'minimax']) {
    try {
      const credential = await resolveApiKey(config, provider);
      providers[provider] = { ready: Boolean(credential), keySource: credential?.source || 'none', keyHint: credential ? providerKeyMeta(credential.apiKey, provider).keyHint : '', lastTestedAt: credential?.lastTestedAt || null, lastTestStatus: credential?.lastTestStatus || null };
    } catch { providers[provider] = { ready: false, keySource: 'none', keyHint: '', lastTestedAt: null, lastTestStatus: null }; }
  }
  const settings = providerSettings(config);
  return {
    ...settings, aiProvider: settings.provider, aiProviderReady: providers[settings.provider].ready, providers,
    openRouterApiKeyConfigured: providers.openrouter.ready, openRouterApiKeySource: providers.openrouter.keySource, openRouterKeyHint: providers.openrouter.keyHint,
    miniMaxApiKeyConfigured: providers.minimax.ready, miniMaxApiKeySource: providers.minimax.keySource, miniMaxKeyHint: providers.minimax.keyHint,
    embeddingProvider: 'openrouter', embeddingReady: providers.openrouter.ready,
  };
}
export async function fetchMiniMaxCodingPlanQuota(config = {}, { timeoutMs = 3000, allowInTest = false } = {}) {
  if (process.env.NODE_ENV === 'test' && !allowInTest) return null;
  try {
    const credential = await resolveApiKey(config, 'minimax');
    if (!credential?.apiKey || !credential.apiKey.startsWith('sk-cp-')) return null;
    const fp = providerKeyMeta(credential.apiKey, 'minimax').keyFingerprint;
    const cached = quotaCache.get(fp);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(500, Math.min(10_000, Number(timeoutMs) || 3000)));
    try {
      const response = await fetch(MINIMAX_CODING_PLAN_REMAINS_URL, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${credential.apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const payload = await response.json().catch(() => null);
      const list = Array.isArray(payload?.model_remains) ? payload.model_remains : [];
      if (!list.length) return null;
      const general = list.find((row) => String(row?.model_name || '').toLowerCase() === 'general') || list[0];
      if (!general || typeof general !== 'object') return null;

      const toPercent = (val) => {
        const n = Number(val);
        return Number.isFinite(n) ? n : null;
      };
      const value = {
        planType: 'coding_plan',
        intervalRemainingPercent: toPercent(general.current_interval_remaining_percent),
        intervalEndTime: Number(general.end_time) || null,
        weeklyRemainingPercent: toPercent(general.current_weekly_remaining_percent),
        weeklyEndTime: Number(general.weekly_end_time) || null,
      };
      quotaCache.set(fp, { value, expiresAt: Date.now() + QUOTA_TTL_MS });
      return value;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}
