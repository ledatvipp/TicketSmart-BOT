import crypto from 'node:crypto';
import { requestAiCompletion, validateSchemaValue } from './ai-completion.js';
import { getAiProviderStatus } from './aiProvider.js';
import { prisma } from '../lib/db.js';

const MAX_CACHE_ENTRIES = 120;
const responseCache = new Map();

function createInitialTelemetry() {
  return {
    totalRequests: 0,
    cacheHits: 0,
    jsonRepairRescues: 0,
    lastProvider: null,
    lastModel: null,
    lastLatencyMs: 0,
    lastPurpose: null,
    lastError: null,
    providers: {},
  };
}

let lightAiTelemetry = createInitialTelemetry();

function ensureProviderStat(provider) {
  const key = String(provider || 'unknown');
  if (!lightAiTelemetry.providers[key]) {
    lightAiTelemetry.providers[key] = { attempts: 0, successes: 0, failures: 0, totalLatencyMs: 0 };
  }
  return lightAiTelemetry.providers[key];
}

export function getLightAiMetrics() {
  const providers = {};
  for (const [k, v] of Object.entries(lightAiTelemetry.providers)) {
    providers[k] = {
      ...v,
      avgLatencyMs: v.attempts > 0 ? Math.round(v.totalLatencyMs / v.attempts) : 0,
    };
  }
  return {
    ...lightAiTelemetry,
    cacheSize: responseCache.size,
    providers,
  };
}

export function resetLightAiMetrics() {
  lightAiTelemetry = createInitialTelemetry();
}

export function clearLightAiCache() {
  responseCache.clear();
}

function buildCacheKey(parts) {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function getCachedEntry(key) {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    responseCache.delete(key);
    return null;
  }
  // LRU bump
  responseCache.delete(key);
  responseCache.set(key, entry);
  lightAiTelemetry.cacheHits += 1;
  return entry.value;
}

function setCachedEntry(key, value, ttlMs) {
  if (!ttlMs || ttlMs <= 0) return;
  responseCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  while (responseCache.size > MAX_CACHE_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    if (oldest === undefined) break;
    responseCache.delete(oldest);
  }
}

export function stripThinkingAndCodeFences(rawText = '') {
  let text = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();

  const fenced = /^```(?:json|markdown|md)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced) {
    text = fenced[1].trim();
  }
  return text;
}

/**
 * Sửa lỗi JSON phổ biến từ LLM (dấu phẩy thừa, xuống dòng/tab chưa escape trong chuỗi)
 */
export function repairLikelyJsonString(rawJson = '') {
  const input = String(rawJson || '').replace(/^\uFEFF/, '').trim();
  if (!input) return '';

  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        out += ch;
      } else if (ch === '\\') {
        escaped = true;
        out += ch;
      } else if (ch === '"') {
        inString = false;
        out += ch;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    }
    out += ch;
  }

  // Gỡ dấu phẩy thừa ngay trước dấu đóng object/array bên ngoài chuỗi
  let finalOut = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      finalOut += ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
      finalOut += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j += 1;
      if (out[j] === '}' || out[j] === ']') {
        continue;
      }
    }
    finalOut += ch;
  }

  return finalOut;
}

function tryParseObjectWithRepair(candidate = '') {
  try {
    const direct = JSON.parse(candidate);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return { value: direct, repaired: false };
    }
  } catch {
    const repairedText = repairLikelyJsonString(candidate);
    if (repairedText && repairedText !== candidate) {
      try {
        const rescued = JSON.parse(repairedText);
        if (rescued && typeof rescued === 'object' && !Array.isArray(rescued)) {
          return { value: rescued, repaired: true };
        }
      } catch {
        // Thất bại cả bản repaired
      }
    }
  }
  return null;
}

export function extractBalancedJsonObject(rawText = '') {
  const cleaned = stripThinkingAndCodeFences(rawText);
  if (!cleaned) return null;

  const direct = tryParseObjectWithRepair(cleaned);
  if (direct) {
    if (direct.repaired) lightAiTelemetry.jsonRepairRescues += 1;
    return direct.value;
  }

  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        const candidate = cleaned.slice(start, i + 1);
        const parsed = tryParseObjectWithRepair(candidate);
        if (parsed) {
          if (parsed.repaired) lightAiTelemetry.jsonRepairRescues += 1;
          return parsed.value;
        }
        start = -1;
      }
    }
  }

  return null;
}

export async function loadEffectiveGuildConfig(guildConfig = null, guildId = process.env.GUILD_ID) {
  const normalizedGuildId = String(guildId || guildConfig?.guildId || process.env.GUILD_ID || '').trim();
  let dbCfg = null;

  if (!guildConfig && normalizedGuildId) {
    dbCfg = await prisma.guildConfig
      .findUnique({ where: { guildId: normalizedGuildId } })
      .catch(() => null);
  }

  const base = {
    aiAdminOnly: true,
    ...(dbCfg || {}),
    ...(guildConfig && typeof guildConfig === 'object' ? guildConfig : {}),
  };

  if (normalizedGuildId && !base.guildId) {
    base.guildId = normalizedGuildId;
  }
  return base;
}

export async function resolveLightAiProviderOrder(config = {}) {
  try {
    const status = await getAiProviderStatus(config);
    const providers = [];
    if (status?.providers?.minimax?.ready) providers.push('minimax');
    if (status?.providers?.openrouter?.ready) providers.push('openrouter');
    if (providers.length > 0) return providers;
  } catch {
    // Fallback sang cấu hình mặc định bên dưới
  }

  return [config?.aiProvider === 'minimax' ? 'minimax' : 'openrouter'];
}

export async function requestLightAdminAiJson({
  guildConfig = null,
  guildId = process.env.GUILD_ID,
  purpose = 'admin-light-assist',
  instructions = '',
  userContent = '',
  schema,
  maxTokens = 2048,
  temperature = 0.25,
  timeoutMs = 18_000,
  overrideApiKey = '',
  cacheTtlMs = 0,
  skipCache = false,
  completionFn = requestAiCompletion,
} = {}) {
  lightAiTelemetry.totalRequests += 1;
  lightAiTelemetry.lastPurpose = purpose;

  const cfg = await loadEffectiveGuildConfig(guildConfig, guildId);
  const safeMaxTokens = Math.max(1024, Math.min(8192, Math.floor(Number(maxTokens) || 2048)));
  const cacheKey = cacheTtlMs > 0 && !skipCache
    ? buildCacheKey({ kind: 'json', guildId: cfg.guildId || '', purpose, instructions, userContent, schema, safeMaxTokens, temperature })
    : '';
  if (cacheKey) {
    const cached = getCachedEntry(cacheKey);
    if (cached) return { ...cached, cached: true };
  }

  const providers = await resolveLightAiProviderOrder(cfg);
  const fullInstructions = [
    String(instructions || '').trim(),
    `BẮT BUỘC: Chỉ trả về DUY NHẤT một JSON object hợp lệ khớp chính xác JSON Schema sau (không kèm giải thích ngoài JSON): ${JSON.stringify(schema)}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  let lastError = null;

  for (const provider of providers) {
    const stat = ensureProviderStat(provider);
    stat.attempts += 1;
    const t0 = Date.now();
    try {
      const response = await completionFn({
        config: { ...cfg, aiProvider: provider },
        purpose,
        instructions: fullInstructions,
        messages: [{ role: 'user', content: String(userContent || '') }],
        schema: null,
        maxTokens: safeMaxTokens,
        temperature,
        timeoutMs,
        retries: 0,
        overrideApiKey,
        disableReasoning: true,
      });

      const parsed = extractBalancedJsonObject(response?.text || '');
      if (!parsed) {
        const err = new Error('AI không trả về JSON hợp lệ');
        err.code = 'INVALID_JSON';
        throw err;
      }

      validateSchemaValue(parsed, schema);

      const latencyMs = Number(response?.latencyMs) || (Date.now() - t0);
      stat.successes += 1;
      stat.totalLatencyMs += latencyMs;
      lightAiTelemetry.lastProvider = response?.provider || provider;
      lightAiTelemetry.lastModel = response?.modelUsed || response?.model || provider;
      lightAiTelemetry.lastLatencyMs = latencyMs;
      lightAiTelemetry.lastError = null;

      const result = {
        data: parsed,
        text: response?.text || '',
        provider: lightAiTelemetry.lastProvider,
        modelUsed: lightAiTelemetry.lastModel,
        latencyMs,
      };
      setCachedEntry(cacheKey, result, cacheTtlMs);
      return result;
    } catch (error) {
      const latencyMs = Date.now() - t0;
      stat.failures += 1;
      stat.totalLatencyMs += latencyMs;
      lightAiTelemetry.lastError = String(error?.message || error).slice(0, 180);
      lastError = error;
    }
  }

  throw lastError || new Error('AI provider chưa được cấu hình');
}

export async function requestLightAdminAiText({
  guildConfig = null,
  guildId = process.env.GUILD_ID,
  purpose = 'admin-light-assist',
  instructions = '',
  userContent = '',
  maxTokens = 2048,
  temperature = 0.25,
  timeoutMs = 18_000,
  overrideApiKey = '',
  cacheTtlMs = 0,
  skipCache = false,
  completionFn = requestAiCompletion,
} = {}) {
  lightAiTelemetry.totalRequests += 1;
  lightAiTelemetry.lastPurpose = purpose;

  const cfg = await loadEffectiveGuildConfig(guildConfig, guildId);
  const safeMaxTokens = Math.max(1024, Math.min(8192, Math.floor(Number(maxTokens) || 2048)));
  const cacheKey = cacheTtlMs > 0 && !skipCache
    ? buildCacheKey({ kind: 'text', guildId: cfg.guildId || '', purpose, instructions, userContent, safeMaxTokens, temperature })
    : '';
  if (cacheKey) {
    const cached = getCachedEntry(cacheKey);
    if (cached) return { ...cached, cached: true };
  }

  const providers = await resolveLightAiProviderOrder(cfg);
  let lastError = null;

  for (const provider of providers) {
    const stat = ensureProviderStat(provider);
    stat.attempts += 1;
    const t0 = Date.now();
    try {
      const response = await completionFn({
        config: { ...cfg, aiProvider: provider },
        purpose,
        instructions: String(instructions || '').trim(),
        messages: [{ role: 'user', content: String(userContent || '') }],
        schema: null,
        maxTokens: safeMaxTokens,
        temperature,
        timeoutMs,
        retries: 0,
        overrideApiKey,
        disableReasoning: true,
      });

      const cleaned = stripThinkingAndCodeFences(response?.text || '');
      if (!cleaned) {
        const err = new Error('AI không trả về nội dung');
        err.code = 'EMPTY_OUTPUT';
        throw err;
      }

      const latencyMs = Number(response?.latencyMs) || (Date.now() - t0);
      stat.successes += 1;
      stat.totalLatencyMs += latencyMs;
      lightAiTelemetry.lastProvider = response?.provider || provider;
      lightAiTelemetry.lastModel = response?.modelUsed || response?.model || provider;
      lightAiTelemetry.lastLatencyMs = latencyMs;
      lightAiTelemetry.lastError = null;

      const result = {
        text: cleaned,
        provider: lightAiTelemetry.lastProvider,
        modelUsed: lightAiTelemetry.lastModel,
        latencyMs,
      };
      setCachedEntry(cacheKey, result, cacheTtlMs);
      return result;
    } catch (error) {
      const latencyMs = Date.now() - t0;
      stat.failures += 1;
      stat.totalLatencyMs += latencyMs;
      lightAiTelemetry.lastError = String(error?.message || error).slice(0, 180);
      lastError = error;
    }
  }

  throw lastError || new Error('AI provider chưa được cấu hình');
}
