// Safe Operational Telemetry Module (Feature 17)
import os from 'os';
import fs from 'fs';
import { statfs } from 'fs/promises';
import { isAbsolute, join } from 'path';
import { performance } from 'perf_hooks';
import { prisma as defaultDb } from './db.js';
import { APP_VERSION } from './version.js';
import { getBotStatus, getMetricsSamplerStatus } from './systemMetrics.js';
import { getIo } from './realtime.js';
import { getWebhookWorkerStatus } from './webhooks.js';
import { getHousekeepingStatus } from './housekeeping.js';
import { getTicketLearningWorkerStatus } from '../smartlearn/ticket-learning-worker.js';
import { getCircuitBreakerStatus } from './discord.js';
import { getAiRuntimeSnapshot, getAiUsageSnapshot } from '../intelligence/aiRuntime.js';

const round = (value, digits = 1) => {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
};

function getDbSizes() {
  try {
    const url = process.env.DATABASE_URL || '';
    const match = /^file:(.+)$/i.exec(url);
    if (!match) return { sizeBytes: 0, walSizeBytes: 0 };
    const raw = decodeURIComponent(match[1].split('?')[0]);
    const fullPath = isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw) ? raw : join(process.cwd(), 'prisma', raw);
    const sizeBytes = fs.existsSync(fullPath) ? fs.statSync(fullPath).size : 0;
    const walPath = `${fullPath}-wal`;
    const walSizeBytes = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
    return { sizeBytes, walSizeBytes };
  } catch {
    return { sizeBytes: 0, walSizeBytes: 0 };
  }
}

async function getDiskUsageSafe() {
  try {
    const stats = await statfs(process.cwd());
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    if (!totalBytes) return null;
    const usedBytes = totalBytes - freeBytes;
    return {
      totalBytes,
      freeBytes,
      usedBytes,
      usedPercent: round((usedBytes / totalBytes) * 100),
    };
  } catch {
    return null;
  }
}

/**
 * Thu thập dữ liệu Telemetry tổng hợp an toàn từ 8 phân hệ vận hành.
 * Tuyệt đối không để lộ token, API key, đường dẫn filesystem hay PII khách hàng.
 */
export async function collectSafeTelemetry({ db = defaultDb } = {}) {
  const timestamp = new Date().toISOString();

  // 1. Phân hệ Host / OS
  const totalHostMem = os.totalmem();
  const freeHostMem = os.freemem();
  const usedHostMem = totalHostMem - freeHostMem;
  const disk = await getDiskUsageSafe();

  const host = {
    platform: `${os.platform()} ${os.arch()}`,
    cpuCount: os.cpus().length,
    loadAverage: os.loadavg(),
    uptimeSeconds: Math.floor(os.uptime()),
    memory: {
      totalBytes: totalHostMem,
      freeBytes: freeHostMem,
      usedBytes: usedHostMem,
      usedPercent: round((usedHostMem / totalHostMem) * 100),
    },
    disk,
  };

  // 2. Phân hệ Process
  const mem = process.memoryUsage();
  const processSubsystem = {
    pid: process.pid,
    nodeVersion: process.version,
    appVersion: APP_VERSION,
    uptimeSeconds: Math.floor(process.uptime()),
    memory: {
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
      heapUsagePercent: mem.heapTotal > 0 ? round((mem.heapUsed / mem.heapTotal) * 100) : 0,
      externalBytes: mem.external,
    },
  };

  // 3. Phân hệ Realtime
  let realtimeConnections = 0;
  let realtimeRooms = 0;
  try {
    const io = getIo();
    realtimeConnections = io?.engine?.clientsCount ?? 0;
    realtimeRooms = io?.sockets?.adapter?.rooms?.size ?? 0;
  } catch {}

  const realtime = {
    connections: realtimeConnections,
    roomsActive: realtimeRooms,
    authFailuresRecent: 0,
  };

  // 4. Phân hệ Discord Bot
  let bot = {
    state: 'offline',
    online: false,
    pingMs: null,
    uptimeSeconds: 0,
    guilds: 0,
    usersCount: 0,
    commandsRegistered: 0,
    rssBytes: 0,
    version: APP_VERSION,
    lastSeenAt: null,
    ageSeconds: null,
  };

  try {
    const botStatus = getBotStatus();
    const lastSeenAt = botStatus.lastSeenAt || null;
    const ageSeconds = lastSeenAt ? Math.round((Date.now() - new Date(lastSeenAt).getTime()) / 1000) : null;
    bot = {
      state: botStatus.state || 'offline',
      online: botStatus.state === 'online',
      pingMs: botStatus.pingMs ?? null,
      uptimeSeconds: botStatus.uptimeSeconds || 0,
      guilds: botStatus.guilds || 0,
      usersCount: botStatus.users || 0,
      commandsRegistered: botStatus.commands || 0,
      rssBytes: botStatus.rssBytes || 0,
      version: botStatus.version || APP_VERSION,
      lastSeenAt,
      ageSeconds,
    };
  } catch {}

  // 5. Phân hệ Database
  let dbStatus = 'ok';
  let probeLatencyMs = null;
  const dbStart = performance.now();
  try {
    if (db.$queryRawUnsafe) {
      await db.$queryRawUnsafe('SELECT 1');
      probeLatencyMs = Number((performance.now() - dbStart).toFixed(2));
    }
  } catch {
    dbStatus = 'down';
  }

  const { sizeBytes, walSizeBytes } = getDbSizes();

  let totalTickets = 0;
  let activeTickets = 0;
  let unclaimedTickets = 0;
  let slaBreachedTickets = 0;
  let closedTickets = 0;

  if (dbStatus === 'ok' && db.ticket) {
    try {
      [totalTickets, activeTickets, unclaimedTickets, slaBreachedTickets, closedTickets] = await Promise.all([
        db.ticket.count().catch(() => 0),
        db.ticket.count({ where: { status: { in: ['open', 'claimed'] } } }).catch(() => 0),
        db.ticket.count({ where: { status: 'open', claimerId: null } }).catch(() => 0),
        db.ticket.count({ where: { isSlaBreached: true } }).catch(() => 0),
        db.ticket.count({ where: { status: 'closed' } }).catch(() => 0),
      ]);
    } catch {}
  }

  const database = {
    status: dbStatus,
    probeLatencyMs,
    sizeBytes,
    walSizeBytes,
    filePath: null, // Bắt buộc null theo tiêu chuẩn an toàn dữ liệu
    counts: {
      totalTickets,
      activeTickets,
      unclaimedTickets,
      slaBreachedTickets,
      closedTickets,
    },
  };

  // 6. Phân hệ AI Runtime
  let aiServices = [];
  let aiTokenUsage = [];
  try {
    const rawServices = getAiRuntimeSnapshot() || [];
    aiServices = rawServices.map((svc) => {
      let cleanLastError = null;
      if (svc.lastError) {
        cleanLastError = String(svc.lastError)
          .replace(/[A-Za-z0-9_-]{24,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,38}/g, '[REDACTED]')
          .replace(/sk-[a-zA-Z0-9_-]+/g, '[REDACTED]')
          .replace(/[A-Za-z]:\\[^\s"']+/g, '[REDACTED]')
          .slice(0, 100);
      }
      return {
        service: svc.service,
        circuitOpen: Boolean(svc.circuitOpen),
        requests: svc.requests || 0,
        successes: svc.successes || 0,
        failures: svc.failures || 0,
        retries: svc.retries || 0,
        cacheHits: svc.cacheHits || 0,
        averageLatencyMs: svc.averageLatencyMs || 0,
        lastRequestAt: svc.lastRequestAt || null,
        lastError: cleanLastError,
      };
    });
    aiTokenUsage = getAiUsageSnapshot() || [];
  } catch {}

  const aiRuntime = {
    configuredProviders: [...new Set(aiTokenUsage.map((u) => u.provider).concat(aiServices.map((s) => s.service.split('-')[0])))],
    services: aiServices,
    tokenUsage: aiTokenUsage,
  };

  // 7. Phân hệ Discord REST Resilience (Circuit Breaker)
  let discordRestResilience = {
    circuitBreakerState: 'CLOSED',
    totalRequests: 0,
    successes: 0,
    rateLimitHits429: 0,
    retries: 0,
    failures: 0,
    averageLatencyMs: 0,
  };
  try {
    const cbStatus = getCircuitBreakerStatus('discord_rest');
    discordRestResilience = {
      circuitBreakerState: cbStatus.circuitBreakerState || cbStatus.state || 'CLOSED',
      totalRequests: cbStatus.totalRequests || 0,
      successes: cbStatus.successes || 0,
      rateLimitHits429: cbStatus.rateLimitHits429 || 0,
      retries: cbStatus.retries || 0,
      failures: cbStatus.totalFailures || cbStatus.failures || 0,
      averageLatencyMs: cbStatus.averageLatencyMs || 0,
    };
  } catch {}

  // 8. Phân hệ Workers
  let workers = {};
  try {
    workers = {
      metricsSampler: getMetricsSamplerStatus(),
      housekeeping: getHousekeepingStatus(),
      webhookWorker: getWebhookWorkerStatus(),
      ticketLearning: getTicketLearningWorkerStatus(),
    };
  } catch (error) {
    workers = { error: error?.message || 'Error collecting workers' };
  }

  // 9. Phân hệ Security
  const security = {
    rateLimitViolations24h: 0,
    antiRaidSpikesMitigated: 0,
    buttonSpamThrottles: 0,
    securityEventsSummary: {
      'socket.denied': 0,
      'login.locked': 0,
    },
  };

  const telemetryPayload = {
    success: true,
    timestamp,
    telemetry: {
      host,
      process: processSubsystem,
      realtime,
      bot,
      database,
      aiRuntime,
      discordRestResilience,
      circuitBreakers: discordRestResilience,
      security,
      workers,
    },
  };

  // Xác thực Zero-Leak trước khi trả về
  assertNoLeaks(telemetryPayload);

  return telemetryPayload;
}

/**
 * Kiểm tra chốt chặn an toàn (Zero-Leak Assertion).
 * Ném lỗi ngay lập tức nếu phát hiện bất kỳ chuỗi đường dẫn cục bộ máy chủ hoặc token/secret nào.
 */
export function assertNoLeaks(payload) {
  const serialized = JSON.stringify(payload);

  // 1. Filesystem paths: Windows drives C:\, D:\ hoặc Unix /home, /Users, /usr, /var
  const drivePathRegex = /(?:[a-zA-Z]:[\\\/]|\/(?:home|Users|usr|var|etc)[\\\/])/;
  if (drivePathRegex.test(serialized)) {
    throw new Error('Zero-Leak violation: Local filesystem path detected in telemetry');
  }

  // 2. Tệp môi trường hoặc mã nguồn nội bộ: .env, node_modules
  const envFileRegex = /(?:\.env\b|node_modules)/i;
  if (envFileRegex.test(serialized)) {
    throw new Error('Zero-Leak violation: Sensitive config or environment file reference detected');
  }

  // 3. Discord Bot Token pattern
  const botTokenRegex = /[A-Za-z0-9_-]{24,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,38}/;
  if (botTokenRegex.test(serialized)) {
    throw new Error('Zero-Leak violation: Discord bot token pattern detected in telemetry');
  }

  // 4. AI API Key patterns
  const apiKeyRegex = /sk-or-v1-[a-f0-9]{64}|sk-[a-zA-Z0-9]{32,64}/i;
  if (apiKeyRegex.test(serialized)) {
    throw new Error('Zero-Leak violation: AI API key detected in telemetry');
  }

  // 5. JWT Token pattern
  const jwtRegex = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/;
  if (jwtRegex.test(serialized)) {
    throw new Error('Zero-Leak violation: JWT session token detected in telemetry');
  }

  return true;
}
