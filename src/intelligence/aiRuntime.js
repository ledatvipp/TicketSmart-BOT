import crypto from 'crypto';

const services = new Map();
const caches = new Map();

function stateFor(service) {
  if (!services.has(service)) {
    services.set(service, {
      requests: 0,
      successes: 0,
      failures: 0,
      retries: 0,
      cacheHits: 0,
      consecutiveFailures: 0,
      circuitOpenUntil: 0,
      lastError: null,
      lastRequestAt: null,
      lastSuccessAt: null,
      totalLatencyMs: 0,
    });
  }
  return services.get(service);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelay(response, attempt) {
  const retryAfter = Number(response?.headers?.get?.('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(3000, retryAfter * 1000);
  return Math.min(2500, 300 * (2 ** attempt) + Math.floor(Math.random() * 180));
}

function retryableStatus(status) {
  return [408, 409, 425, 429].includes(status) || status >= 500;
}

export class CircuitOpenError extends Error {
  constructor(service, until) {
    super(`Circuit breaker ${service} đang tạm mở đến ${new Date(until).toISOString()}`);
    this.name = 'CircuitOpenError';
    this.code = 'CIRCUIT_OPEN';
    this.service = service;
  }
}

const requestWaiters = [];
let activeRequests = 0;
const MAX_REQUESTS = 2;
const MAX_WAITERS = 32;
async function acquireRequestSlot() {
  if (activeRequests < MAX_REQUESTS) { activeRequests += 1; return; }
  if (requestWaiters.length >= MAX_WAITERS) {
    const error = new Error('AI đang bận, vui lòng thử lại sau');
    error.code = 'AI_QUEUE_FULL';
    throw error;
  }
  await new Promise((resolve, reject) => {
    const waiter = { resolve, timer: null };
    waiter.timer = setTimeout(() => {
      const index = requestWaiters.indexOf(waiter);
      if (index !== -1) requestWaiters.splice(index, 1);
      const error = new Error('AI chờ quá lâu, vui lòng thử lại sau');
      error.code = 'AI_QUEUE_TIMEOUT';
      reject(error);
    }, 30000);
    requestWaiters.push(waiter);
  });
}
function releaseRequestSlot() {
  const waiter = requestWaiters.shift();
  if (waiter) { clearTimeout(waiter.timer); waiter.resolve(); }
  else activeRequests -= 1;
}
export async function resilientJsonRequest(url, request = {}, options = {}) {
  await acquireRequestSlot();
  try { return await performJsonRequest(url, request, options); }
  finally { releaseRequestSlot(); }
}

async function performJsonRequest(url, request = {}, {
  service = 'ai-provider',
  timeoutMs = 9000,
  retries = 2,
  circuitFailures = 4,
  circuitSeconds = 45,
} = {}) {
  retries = Math.max(0, Math.min(2, Number.isFinite(Number(retries)) ? Math.floor(Number(retries)) : 2));
  timeoutMs = Math.max(100, Math.min(120000, Number(timeoutMs) || 30000));
  const state = stateFor(service);
  const now = Date.now();
  if (state.circuitOpenUntil > now) throw new CircuitOpenError(service, state.circuitOpenUntil);

  state.requests += 1;
  state.lastRequestAt = new Date().toISOString();
  const startedAt = Date.now();
  let lastError;
  let attempts = 0;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    attempts = attempt + 1;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const clientRequestId = crypto.randomUUID();
    try {
      const response = await fetch(url, {
        ...request,
        signal: controller.signal,
        headers: {
          ...(request.headers || {}),
          'X-Client-Request-Id': clientRequestId,
        },
      });
      const raw = await response.text();
      let payload = null;
      try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = { raw }; }

      if (response.ok && payload?.raw !== undefined) {
        const error = new Error(`${service}: phản hồi JSON không hợp lệ`);
        error.status = 502;
        error.code = 'INVALID_RESPONSE';
        throw error;
      }
      if (!response.ok) {
        const error = new Error(`${service}: provider HTTP ${response.status}`);
        error.status = response.status;
        error.requestId = response.headers.get('x-request-id') || clientRequestId;
        if (attempt < retries && retryableStatus(response.status)) {
          state.retries += 1;
          await sleep(retryDelay(response, attempt));
          lastError = error;
          continue;
        }
        throw error;
      }

      state.successes += 1;
      state.consecutiveFailures = 0;
      state.circuitOpenUntil = 0;
      state.lastError = null;
      state.lastSuccessAt = new Date().toISOString();
      state.totalLatencyMs += Date.now() - startedAt;
      return {
        payload,
        requestId: response.headers.get('x-request-id') || payload?.id || clientRequestId,
        clientRequestId,
        attempts: attempt + 1,
        latencyMs: Date.now() - startedAt,
      };
    } catch (error) {
      lastError = error;
      const retryableNetwork = error?.name === 'AbortError' || error instanceof TypeError || ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN'].includes(error?.cause?.code || error?.code);
      if (attempt < retries && retryableNetwork) {
        state.retries += 1;
        await sleep(Math.min(2500, 300 * (2 ** attempt) + Math.floor(Math.random() * 180)));
        continue;
      }
      break;
    } finally {
      clearTimeout(timeout);
    }
  }

  state.failures += 1;
  state.consecutiveFailures += 1;
  state.lastError = lastError?.status ? `${service}: provider HTTP ${lastError.status}` : `${service}: request thất bại hoặc hết thời gian`;
  state.totalLatencyMs += Date.now() - startedAt;
  if (state.consecutiveFailures >= circuitFailures) {
    state.circuitOpenUntil = Date.now() + Math.max(10, circuitSeconds) * 1000;
  }
  if (lastError) lastError.attempts = attempts;
  if (lastError?.status || lastError?.code === 'CIRCUIT_OPEN') throw lastError;
  const safeError = new Error(`${service}: request thất bại hoặc hết thời gian`);
  safeError.attempts = lastError?.attempts || retries + 1;
  safeError.code = lastError?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR';
  throw safeError;
}


function shouldTryModelFallback(error) {
  if (error?.code === 'INVALID_RESPONSE') return false;
  const status = Number(error?.status);
  if (!Number.isFinite(status)) return ['TIMEOUT', 'NETWORK_ERROR', 'CIRCUIT_OPEN'].includes(error?.code);
  return [408, 409, 425, 429].includes(status) || status >= 500;
}

function replaceRequestModel(request = {}, model) {
  if (!model || typeof request.body !== 'string') return request;
  let body;
  try { body = JSON.parse(request.body); } catch { return request; }
  return { ...request, body: JSON.stringify({ ...body, model }) };
}

export async function resilientJsonRequestWithModelFallback(url, request = {}, {
  fallbackModel = '',
  ...options
} = {}) {
  const retryBudget = Math.max(0, Math.min(2, Number.isFinite(Number(options.retries)) ? Math.floor(Number(options.retries)) : 2));
  const reserveFallback = Boolean(fallbackModel) && retryBudget > 0;
  let requestedModel = '';
  try {
    if (typeof request.body === 'string') requestedModel = String(JSON.parse(request.body)?.model || '').trim();
  } catch { /* invalid JSON will be handled by the request itself */ }

  try {
    const result = await resilientJsonRequest(url, request, { ...options, retries: reserveFallback ? retryBudget - 1 : retryBudget });
    return {
      ...result,
      requestedModel,
      modelUsed: String(result.payload?.model || requestedModel || '').trim(),
      fallbackUsed: false,
    };
  } catch (primaryError) {
    const fallback = String(fallbackModel || '').trim();
    const remainingAttempts = retryBudget + 1 - (primaryError.attempts || 1);
    if (!fallback || fallback === requestedModel || remainingAttempts <= 0 || !shouldTryModelFallback(primaryError)) throw primaryError;

    const fallbackRequest = replaceRequestModel(request, fallback);
    try {
      const result = await resilientJsonRequest(url, fallbackRequest, {
        ...options,
        retries: remainingAttempts - 1,
        service: `${options.service || 'ai-provider'}-fallback`,
      });
      return {
        ...result,
        attempts: (primaryError.attempts || 1) + result.attempts,
        requestedModel,
        modelUsed: String(result.payload?.model || fallback).trim(),
        fallbackUsed: true,
        fallbackModel: fallback,
        primaryError: String(primaryError?.message || primaryError || '').slice(0, 300),
      };
    } catch (fallbackError) {
      fallbackError.primaryError = primaryError;
      throw fallbackError;
    }
  }
}

export function getCached(namespace, key) {
  const bucket = caches.get(namespace);
  if (!bucket) return null;
  const item = bucket.get(key);
  if (!item) return null;
  if (item.expiresAt <= Date.now()) {
    bucket.delete(key);
    return null;
  }
  stateFor(namespace).cacheHits += 1;
  return item.value;
}

export function setCached(namespace, key, value, ttlMs = 300000, maxEntries = 500) {
  if (!caches.has(namespace)) caches.set(namespace, new Map());
  const bucket = caches.get(namespace);
  bucket.set(key, { value, expiresAt: Date.now() + Math.max(1000, ttlMs) });
  while (bucket.size > maxEntries) bucket.delete(bucket.keys().next().value);
  return value;
}

export function clearRuntimeCache(namespace = null) {
  if (namespace) caches.delete(namespace);
  else caches.clear();
}

export function getAiRuntimeSnapshot() {
  return [...services.entries()].map(([service, value]) => ({
    service,
    ...value,
    circuitOpen: value.circuitOpenUntil > Date.now(),
    averageLatencyMs: value.successes + value.failures
      ? Math.round(value.totalLatencyMs / (value.successes + value.failures))
      : 0,
  }));
}

const tokenUsage = new Map();
export function recordAiUsage(provider, model, usage = {}) {
  const key = `${provider}:${model}`;
  if (!tokenUsage.has(key)) tokenUsage.set(key, { provider, model, requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0 });
  const row = tokenUsage.get(key);
  row.requests += 1;
  const input = Math.max(0, Number(usage.input_tokens ?? usage.prompt_tokens ?? 0) || 0);
  const output = Math.max(0, Number(usage.output_tokens ?? usage.completion_tokens ?? 0) || 0);
  row.inputTokens += input;
  row.outputTokens += output;
  row.totalTokens += Math.max(0, Number(usage.total_tokens ?? input + output) || 0);
  row.reasoningTokens += Math.max(0, Number(usage.output_tokens_details?.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens ?? 0) || 0);
  // Model IDs can be changed through dashboard; keep process memory bounded.
  while (tokenUsage.size > 100) tokenUsage.delete(tokenUsage.keys().next().value);
}
export function getAiUsageSnapshot() { return [...tokenUsage.values()].map((row) => ({ ...row })); }

export function recordAiOutputFailure(service, error) {
  const state = stateFor(service);
  state.successes = Math.max(0, state.successes - 1);
  state.failures += 1;
  state.consecutiveOutputFailures = (state.consecutiveOutputFailures || 0) + 1;
  state.consecutiveFailures = Math.max(state.consecutiveFailures, state.consecutiveOutputFailures);
  state.lastError = `${service}: ${error?.code || 'INVALID_OUTPUT'}`;
  if (state.consecutiveFailures >= 4) state.circuitOpenUntil = Date.now() + 45000;
}

export function recordAiOutputSuccess(service) { stateFor(service).consecutiveOutputFailures = 0; }
