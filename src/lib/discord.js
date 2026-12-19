// Helper gọi Discord REST trực tiếp từ API
import { Buffer } from 'buffer';

const BASE = 'https://discord.com/api/v10';

function token() {
  const t = process.env.BOT_TOKEN;
  if (!t) throw new Error('BOT_TOKEN chưa cấu hình');
  return t;
}

// ==============================================================================
// DISCORD REST RESILIENCE & CIRCUIT BREAKER
// ==============================================================================

export class DiscordCircuitOpenError extends Error {
  constructor(service = 'discord_rest', openUntil = 0) {
    const formattedUntil = openUntil ? new Date(openUntil).toISOString() : 'chưa xác định';
    super(`Discord REST Circuit Breaker [${service}] đang mở đến ${formattedUntil}`);
    this.name = 'DiscordCircuitOpenError';
    this.code = 'CIRCUIT_OPEN';
    this.service = service;
    this.openUntil = openUntil;
  }
}

const CIRCUIT_WINDOW_MS = 30_000;
const CIRCUIT_MIN_REQUESTS = 5;
const CIRCUIT_FAILURE_THRESHOLD = 0.5; // > 50%
const CIRCUIT_COOLDOWN_MS = 15_000;

const circuitBreakers = new Map();

const discordRestMetrics = {
  totalRequests: 0,
  successes: 0,
  rateLimitHits429: 0,
  retries: 0,
  failures: 0,
  totalLatencyMs: 0,
};

export function getOrCreateCircuitBreaker(key = 'discord_rest') {
  let cb = circuitBreakers.get(key);
  if (!cb) {
    cb = {
      state: 'CLOSED', // 'CLOSED' | 'OPEN' | 'HALF_OPEN'
      window: [],
      openUntil: 0,
      trippedAt: 0,
      probeInFlight: false,
    };
    circuitBreakers.set(key, cb);
  }
  return cb;
}

export function resetCircuitBreaker(key = 'discord_rest') {
  const cb = getOrCreateCircuitBreaker(key);
  cb.state = 'CLOSED';
  cb.window = [];
  cb.openUntil = 0;
  cb.trippedAt = 0;
  cb.probeInFlight = false;
  return cb;
}

function pruneCircuitWindow(cb, now = Date.now()) {
  const cutoff = now - CIRCUIT_WINDOW_MS;
  cb.window = cb.window.filter((e) => e.timestamp >= cutoff);
}

export function getCircuitBreakerStatus(key = 'discord_rest') {
  const cb = getOrCreateCircuitBreaker(key);
  const now = Date.now();
  pruneCircuitWindow(cb, now);
  if (cb.state === 'OPEN' && now >= cb.openUntil) {
    cb.state = 'HALF_OPEN';
    cb.probeInFlight = false;
  }
  const total = cb.window.length;
  const failures = cb.window.filter((e) => !e.success).length;
  const failureRate = total > 0 ? failures / total : 0;

  return {
    circuitBreakerState: cb.state,
    state: cb.state,
    failureRate,
    failures,
    totalRequests: discordRestMetrics.totalRequests,
    successes: discordRestMetrics.successes,
    rateLimitHits429: discordRestMetrics.rateLimitHits429,
    retries: discordRestMetrics.retries,
    totalFailures: discordRestMetrics.failures,
    averageLatencyMs: discordRestMetrics.totalRequests > 0
      ? Math.round(discordRestMetrics.totalLatencyMs / discordRestMetrics.totalRequests)
      : 0,
    windowSeconds: Math.round(CIRCUIT_WINDOW_MS / 1000),
    openUntil: cb.openUntil || null,
    trippedAt: cb.trippedAt || null,
  };
}

export function parseRetryAfter(errorOrResponse, fallbackDelayMs = 1000) {
  let seconds = null;
  const headers = errorOrResponse?.headers || errorOrResponse?.response?.headers;
  if (headers) {
    const rawHeader = typeof headers.get === 'function'
      ? headers.get('retry-after')
      : (headers['retry-after'] || headers['Retry-After']);
    if (rawHeader !== undefined && rawHeader !== null) {
      const parsed = parseFloat(rawHeader);
      if (!Number.isNaN(parsed) && parsed >= 0) {
        seconds = parsed;
      }
    }
  }

  if (seconds === null) {
    const rawBody = errorOrResponse?.data?.retry_after
      ?? errorOrResponse?.retryAfter
      ?? errorOrResponse?.retry_after
      ?? errorOrResponse?.body?.retry_after;
    if (rawBody !== undefined && rawBody !== null) {
      const parsed = parseFloat(rawBody);
      if (!Number.isNaN(parsed) && parsed >= 0) {
        seconds = parsed > 1000 ? parsed / 1000 : parsed;
      }
    }
  }

  if (seconds === null && typeof errorOrResponse?.body === 'string') {
    try {
      const parsedJson = JSON.parse(errorOrResponse.body);
      const val = parsedJson.retry_after ?? parsedJson.retryAfter;
      if (val !== undefined && val !== null) {
        const parsed = parseFloat(val);
        if (!Number.isNaN(parsed) && parsed >= 0) {
          seconds = parsed > 1000 ? parsed / 1000 : parsed;
        }
      }
    } catch {}
  }

  const MIN_DELAY_MS = 100;
  const MAX_DELAY_MS = 15000;

  let delayMs = seconds !== null ? Math.ceil(seconds * 1000) : fallbackDelayMs;
  delayMs = Math.max(MIN_DELAY_MS, Math.min(MAX_DELAY_MS, delayMs));

  const jitterMs = Math.floor(Math.random() * 100);
  return delayMs + jitterMs;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isClientError(err, ignoreNotFound = false) {
  const status = Number(err?.status || err?.response?.status || 0);
  if (!status) return false;
  if (status === 404 && ignoreNotFound) return false;
  if (status === 429) return false;
  return status >= 400 && status < 500;
}

export async function resilientDiscordRequest(operation, options = {}) {
  const {
    maxRetries = 3,
    timeoutMs = 10000,
    circuitBreakerKey = 'discord_rest',
    ignoreNotFound = false,
    baseDelayMs = 300,
    maxDelayMs = 5000,
  } = options;

  const cb = getOrCreateCircuitBreaker(circuitBreakerKey);
  const now = Date.now();
  pruneCircuitWindow(cb, now);

  if (cb.state === 'OPEN') {
    if (now >= cb.openUntil) {
      cb.state = 'HALF_OPEN';
      cb.probeInFlight = false;
    } else {
      throw new DiscordCircuitOpenError(circuitBreakerKey, cb.openUntil);
    }
  }

  let isProbe = false;
  if (cb.state === 'HALF_OPEN') {
    if (cb.probeInFlight) {
      throw new DiscordCircuitOpenError(circuitBreakerKey, cb.openUntil);
    }
    cb.probeInFlight = true;
    isProbe = true;
  }

  discordRestMetrics.totalRequests++;
  const requestStartTime = performance.now();

  let attempt = 0;
  while (true) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort(new Error(`Discord request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timeoutId.unref === 'function') timeoutId.unref();

    try {
      const result = await operation({ signal: controller.signal, attempt });
      clearTimeout(timeoutId);

      const latencyMs = Math.round(performance.now() - requestStartTime);
      discordRestMetrics.successes++;
      discordRestMetrics.totalLatencyMs += latencyMs;

      if (isProbe) {
        cb.state = 'CLOSED';
        cb.window = [];
        cb.probeInFlight = false;
      } else {
        cb.window.push({ timestamp: Date.now(), success: true });
      }

      return result;
    } catch (err) {
      clearTimeout(timeoutId);
      const latencyMs = Math.round(performance.now() - requestStartTime);

      const status = Number(err?.status || err?.response?.status || 0);
      if (status === 404 && ignoreNotFound) {
        discordRestMetrics.successes++;
        discordRestMetrics.totalLatencyMs += latencyMs;
        if (isProbe) {
          cb.state = 'CLOSED';
          cb.window = [];
          cb.probeInFlight = false;
        } else {
          cb.window.push({ timestamp: Date.now(), success: true });
        }
        return null;
      }

      if (isClientError(err, ignoreNotFound)) {
        if (isProbe) {
          cb.state = 'CLOSED';
          cb.window = [];
          cb.probeInFlight = false;
        }
        throw err;
      }

      if (attempt < maxRetries) {
        attempt++;
        let waitMs;
        if (status === 429) {
          discordRestMetrics.rateLimitHits429++;
          discordRestMetrics.retries++;
          waitMs = parseRetryAfter(err, 1000) + 150;
        } else {
          discordRestMetrics.retries++;
          const jitter = Math.floor(Math.random() * 200);
          waitMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1) + jitter);
        }
        await sleep(waitMs);
        continue;
      }

      discordRestMetrics.failures++;
      discordRestMetrics.totalLatencyMs += latencyMs;

      if (isProbe) {
        cb.state = 'OPEN';
        cb.openUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
        cb.trippedAt = Date.now();
        cb.probeInFlight = false;
      } else {
        cb.window.push({ timestamp: Date.now(), success: false });
        pruneCircuitWindow(cb, Date.now());
        const total = cb.window.length;
        const failures = cb.window.filter((e) => !e.success).length;
        if (total >= CIRCUIT_MIN_REQUESTS && (failures / total) > CIRCUIT_FAILURE_THRESHOLD) {
          cb.state = 'OPEN';
          cb.openUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
          cb.trippedAt = Date.now();
        }
      }

      throw err;
    }
  }
}

// ==============================================================================
// PUBLIC DISCORD REST METHODS
// ==============================================================================

/**
 * Gửi message vào channel (JSON only)
 */
export async function sendChannelMessage(channelId, { content, embeds, components, allowedMentions, flags } = {}, options = {}) {
  const body = {};
  if (content !== undefined) body.content = content;
  if (embeds) body.embeds = embeds;
  if (components) body.components = components;
  if (flags !== undefined) body.flags = flags;
  body.allowed_mentions = allowedMentions || { parse: ['users'] };

  return resilientDiscordRequest(async ({ signal }) => {
    const res = await fetch(`${BASE}/channels/${channelId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${token()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Discord REST ${res.status}: ${text}`);
      err.status = res.status;
      err.body = text;
      err.headers = res.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return res.json();
  }, options);
}

export async function getChannelMessages(channelId, { limit = 50 } = {}, options = {}) {
  return resilientDiscordRequest(async ({ signal }) => {
    const res = await fetch(`${BASE}/channels/${channelId}/messages?limit=${Math.min(100, Math.max(1, limit))}`, {
      headers: { Authorization: `Bot ${token()}` },
      signal,
    });

    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Discord REST ${res.status}: ${text}`);
      err.status = res.status;
      err.body = text;
      err.headers = res.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return res.json();
  }, options);
}

export async function deleteChannelMessage(channelId, messageId, options = {}) {
  return resilientDiscordRequest(async ({ signal }) => {
    const res = await fetch(`${BASE}/channels/${channelId}/messages/${messageId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bot ${token()}` },
      signal,
    });

    if (!res.ok && res.status !== 404) {
      const text = await res.text();
      const err = new Error(`Discord REST ${res.status}: ${text}`);
      err.status = res.status;
      err.body = text;
      err.headers = res.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return true;
  }, { ...options, ignoreNotFound: true });
}

export async function editChannelMessage(channelId, messageId, { content, embeds, components, allowedMentions, flags } = {}, options = {}) {
  if (!channelId || !messageId) return null;
  const body = {};
  if (content !== undefined) body.content = content;
  if (embeds) body.embeds = embeds;
  if (components) body.components = components;
  if (flags !== undefined) body.flags = flags;
  if (allowedMentions) body.allowed_mentions = allowedMentions;

  return resilientDiscordRequest(async ({ signal }) => {
    const res = await fetch(`${BASE}/channels/${channelId}/messages/${messageId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bot ${token()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Discord REST ${res.status}: ${text}`);
      err.status = res.status;
      err.body = text;
      err.headers = res.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return res.json();
  }, options);
}

/**
 * Gửi message với file đính kèm (multipart/form-data)
 * payload: object đầy đủ (content, embeds, allowed_mentions...)
 * file: { name, content (Buffer hoặc string) }
 */
export async function sendChannelMessageMultipart(channelId, payload, fileOrFiles, options = {}) {
  const boundary = '----TicketHubBoundary' + Math.random().toString(36).slice(2);
  const files = Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles];

  const { allowedMentions, ...restPayload } = payload || {};
  const payloadJson = JSON.stringify({
    ...restPayload,
    allowed_mentions: restPayload.allowed_mentions || allowedMentions || { parse: ['users'] },
    attachments: files.map((f, idx) => ({ id: idx, filename: f.name })),
  });

  const parts = [];
  parts.push(Buffer.from(`--${boundary}\r\n`));
  parts.push(Buffer.from(`Content-Disposition: form-data; name="payload_json"\r\n`));
  parts.push(Buffer.from(`Content-Type: application/json\r\n\r\n`));
  parts.push(Buffer.from(payloadJson + '\r\n'));

  files.forEach((file, idx) => {
    const fileBuf = Buffer.isBuffer(file.content) ? file.content : Buffer.from(String(file.content), 'utf-8');

    let contentType = 'application/octet-stream';
    const nameLower = file.name.toLowerCase();
    if (nameLower.endsWith('.md')) contentType = 'text/markdown; charset=utf-8';
    else if (nameLower.endsWith('.png')) contentType = 'image/png';
    else if (nameLower.endsWith('.jpg') || nameLower.endsWith('.jpeg')) contentType = 'image/jpeg';
    else if (nameLower.endsWith('.gif')) contentType = 'image/gif';
    else if (nameLower.endsWith('.webp')) contentType = 'image/webp';

    parts.push(Buffer.from(`--${boundary}\r\n`));
    parts.push(Buffer.from(`Content-Disposition: form-data; name="files[${idx}]"; filename="${file.name}"\r\n`));
    parts.push(Buffer.from(`Content-Type: ${contentType}\r\n\r\n`));
    parts.push(fileBuf);
    parts.push(Buffer.from(`\r\n`));
  });

  parts.push(Buffer.from(`--${boundary}--\r\n`));

  const body = Buffer.concat(parts);

  return resilientDiscordRequest(async ({ signal }) => {
    const res = await fetch(`${BASE}/channels/${channelId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${token()}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': String(body.length),
      },
      body,
      signal,
    });

    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Discord REST ${res.status}: ${text}`);
      err.status = res.status;
      err.body = text;
      err.headers = res.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return res.json();
  }, options);
}

/**
 * Gửi DM cho user (mở DM channel rồi send)
 */
export async function sendDM(userId, payload, options = {}) {
  const dm = await resilientDiscordRequest(async ({ signal }) => {
    const dmRes = await fetch(`${BASE}/users/@me/channels`, {
      method: 'POST',
      headers: { Authorization: `Bot ${token()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient_id: userId }),
      signal,
    });
    if (!dmRes.ok) {
      const text = await dmRes.text();
      const err = new Error(`Discord REST ${dmRes.status}: ${text}`);
      err.status = dmRes.status;
      err.body = text;
      err.headers = dmRes.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return dmRes.json();
  }, options);
  return sendChannelMessage(dm.id, payload, options);
}

/**
 * Gửi DM kèm file
 */
export async function sendDMWithFile(userId, payload, file, options = {}) {
  const dm = await resilientDiscordRequest(async ({ signal }) => {
    const dmRes = await fetch(`${BASE}/users/@me/channels`, {
      method: 'POST',
      headers: { Authorization: `Bot ${token()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient_id: userId }),
      signal,
    });
    if (!dmRes.ok) {
      const text = await dmRes.text();
      const err = new Error(`Discord REST ${dmRes.status}: ${text}`);
      err.status = dmRes.status;
      err.body = text;
      err.headers = dmRes.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return dmRes.json();
  }, options);
  return sendChannelMessageMultipart(dm.id, payload, file, options);
}

/**
 * Thêm 1 reaction (emoji) của Bot vào tin nhắn Discord
 * PUT /channels/{channel.id}/messages/{message.id}/reactions/{emoji}/@me -> 204 No Content
 */
export async function addMessageReaction(channelId, messageId, emoji, options = {}) {
  if (!channelId || !messageId || !emoji) return false;
  const encodedEmoji = encodeURIComponent(String(emoji).trim());
  return resilientDiscordRequest(async ({ signal }) => {
    const res = await fetch(
      `${BASE}/channels/${channelId}/messages/${messageId}/reactions/${encodedEmoji}/@me`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bot ${token()}`,
        },
        signal,
      }
    );
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Discord REST ${res.status}: ${text}`);
      err.status = res.status;
      err.body = text;
      err.headers = res.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return true;
  }, options);
}

/**
 * Thêm danh sách reactions (mặc định Like 👍 & Dislike 👎) vào tin nhắn Update Log / Changelog trên Discord
 */
export async function addMessageReactions(channelId, messageId, emojis = ['👍', '👎'], options = {}) {
  if (!channelId || !messageId || !Array.isArray(emojis) || emojis.length === 0) {
    return { added: [], failed: [] };
  }
  const added = [];
  const failed = [];
  for (const emoji of emojis) {
    try {
      await addMessageReaction(channelId, messageId, emoji, options);
      added.push(emoji);
    } catch (err) {
      failed.push({ emoji, error: err.message });
    }
  }
  return { added, failed };
}

/**
 * Tự động xuất bản (Crosspost) tin nhắn trên kênh Thông báo (GuildAnnouncement)
 */
export async function crosspostChannelMessage(channelId, messageId, options = {}) {
  if (!channelId || !messageId) return null;
  return resilientDiscordRequest(async ({ signal }) => {
    const res = await fetch(`${BASE}/channels/${channelId}/messages/${messageId}/crosspost`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${token()}`,
      },
      signal,
    });
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Discord REST ${res.status}: ${text}`);
      err.status = res.status;
      err.body = text;
      err.headers = res.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return res.json();
  }, options);
}

/**
 * Mở Thread thảo luận công khai ngay dưới một tin nhắn Discord
 */
export async function createMessageThread(channelId, messageId, { name, autoArchiveDuration = 1440 } = {}, options = {}) {
  if (!channelId || !messageId) return null;
  const threadName = String(name || 'Thảo luận cập nhật').trim().slice(0, 95) || 'Thảo luận cập nhật';
  return resilientDiscordRequest(async ({ signal }) => {
    const res = await fetch(`${BASE}/channels/${channelId}/messages/${messageId}/threads`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${token()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: threadName,
        auto_archive_duration: autoArchiveDuration,
      }),
      signal,
    });
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Discord REST ${res.status}: ${text}`);
      err.status = res.status;
      err.body = text;
      err.headers = res.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return res.json();
  }, options);
}

async function discordChannelMessageAction(path, { method = 'GET', expectJson = false, options = {} } = {}) {
  return resilientDiscordRequest(async ({ signal }) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bot ${token()}`,
      },
      signal,
    });
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Discord REST ${res.status}: ${text}`);
      err.status = res.status;
      err.body = text;
      err.headers = res.headers;
      try { err.data = JSON.parse(text); } catch {}
      throw err;
    }
    return expectJson ? res.json() : true;
  }, options);
}

/**
 * Lấy thông tin tin nhắn Discord (reactions, trạng thái pin, nội dung...)
 */
export async function getChannelMessage(channelId, messageId, options = {}) {
  if (!channelId || !messageId) return null;
  return discordChannelMessageAction(`/channels/${channelId}/messages/${messageId}`, {
    method: 'GET',
    expectJson: true,
    options,
  });
}

/**
 * Ghim tin nhắn Changelog lên đầu kênh Discord
 */
export async function pinChannelMessage(channelId, messageId, options = {}) {
  if (!channelId || !messageId) return false;
  return discordChannelMessageAction(`/channels/${channelId}/pins/${messageId}`, {
    method: 'PUT',
    expectJson: false,
    options,
  });
}

/**
 * Bỏ ghim tin nhắn Changelog trên kênh Discord
 */
export async function unpinChannelMessage(channelId, messageId, options = {}) {
  if (!channelId || !messageId) return false;
  return discordChannelMessageAction(`/channels/${channelId}/pins/${messageId}`, {
    method: 'DELETE',
    expectJson: false,
    options,
  });
}

/**
 * Chuẩn hóa Markdown an toàn cho Discord Embed:
 * Discord chỉ hỗ trợ heading cấp 1-3 (#, ##, ###) và subtext (-#); heading từ 4 dấu # trở lên (####, #####, ######)
 * sẽ bị hiển thị thô thành chữ "####", nên được chuyển sang chữ in đậm sạch sẽ ngoài code block.
 */
export function normalizeDiscordEmbedMarkdown(rawText) {
  if (rawText === null || rawText === undefined) return '';
  const text = String(rawText);
  if (!text) return '';

  const lines = text.split(/\r?\n/);
  let inCodeBlock = false;
  const normalized = lines.map((line) => {
    if (/^\s*```/.test(line)) {
      inCodeBlock = !inCodeBlock;
      return line;
    }
    if (inCodeBlock) return line;

    const match = /^([ \t]*)#{4,}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (!match) return line;

    const indent = match[1] || '';
    let heading = String(match[2] || '').trim();
    heading = heading.replace(/^(\*\*|__)(.+)\1$/, '$2').replace(/\*\*/g, '').trim();
    if (!heading) return line;

    const itemSub = /^(🔹\s+)(.+?)(\s+\([^()\n]+\))?$/.exec(heading);
    if (itemSub) {
      const prefix = itemSub[1];
      const titlePart = itemSub[2].trim();
      const suffix = itemSub[3] || '';
      return `${indent}${prefix}**${titlePart}**${suffix}`;
    }

    return `${indent}**${heading}**`;
  });

  return normalized.join('\n');
}

