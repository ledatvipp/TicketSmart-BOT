// Structured Health Check Module (Feature 17)
import { performance } from 'perf_hooks';
import { prisma as defaultDb } from './db.js';
import { APP_VERSION } from './version.js';
import { getBotStatus } from './systemMetrics.js';
import { getIo } from './realtime.js';
import { getWebhookWorkerStatus } from './webhooks.js';
import { getHousekeepingStatus } from './housekeeping.js';
import { getTicketLearningWorkerStatus } from '../smartlearn/ticket-learning-worker.js';
import { getMetricsSamplerStatus } from './systemMetrics.js';

/**
 * Kiểm tra sức khỏe toàn diện 5 thành phần (Database, Memory, Bot, Realtime, Workers).
 * 
 * HTTP status semantics:
 * - HTTP 503: database.status === 'down' HOẶC memory.status === 'critical' (status: 'unhealthy', success: false).
 * - HTTP 200: database.status === 'up' (status: 'healthy' hoặc 'degraded', success: true).
 *   Tránh deadlock khởi động bot tại waitForApi() khi bot chưa kịp online.
 */
export async function performHealthCheck({ db = defaultDb, timeoutMs = 3000 } = {}) {
  const timestamp = new Date().toISOString();
  const uptimeSeconds = Math.floor(process.uptime());

  // 1. Kiểm tra Database (SELECT 1 kèm đo latencyMs và timeout)
  let database = { status: 'down', latencyMs: null, error: null };
  const dbStart = performance.now();
  try {
    const probePromise = db.$queryRawUnsafe ? db.$queryRawUnsafe('SELECT 1') : Promise.resolve();
    let timeoutHandle;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutHandle = setTimeout(() => reject(new Error(`Database probe timed out after ${timeoutMs}ms`)), timeoutMs);
    });

    await Promise.race([probePromise, timeoutPromise]);
    clearTimeout(timeoutHandle);

    const latencyMs = Number((performance.now() - dbStart).toFixed(2));
    database = {
      status: latencyMs > 500 ? 'degraded' : 'ok',
      latencyMs,
    };
  } catch (error) {
    database = {
      status: 'down',
      latencyMs: null,
      error: error?.message || 'Database connection error',
    };
  }

  // 2. Kiểm tra Memory (Heap, RSS, Used Ratio)
  const mem = process.memoryUsage();
  const heapUsedMb = Number((mem.heapUsed / 1024 / 1024).toFixed(1));
  const heapTotalMb = Number((mem.heapTotal / 1024 / 1024).toFixed(1));
  const rssMb = Number((mem.rss / 1024 / 1024).toFixed(1));
  const usedRatio = heapTotalMb > 0 ? Number((mem.heapUsed / mem.heapTotal).toFixed(3)) : 0;
  const heapUsagePercent = Number((usedRatio * 100).toFixed(1));

  let memoryStatus = 'ok';
  if (usedRatio >= 0.98) {
    memoryStatus = 'critical';
  } else if (usedRatio >= 0.85 || rssMb > 1500) {
    memoryStatus = 'degraded';
  }

  const memory = {
    status: memoryStatus,
    heapUsedMb,
    heapTotalMb,
    heapUsagePercent,
    usedRatio,
    rssMb,
  };

  // 3. Kiểm tra Discord Bot (Đọc từ systemMetrics heartbeat)
  let bot = { status: 'down', state: 'unknown', pingMs: null, lastSeenAt: null };
  try {
    const botStatus = getBotStatus();
    const isOnline = botStatus.state === 'online';
    bot = {
      status: isOnline ? (botStatus.pingMs >= 500 ? 'degraded' : 'ok') : 'down',
      state: botStatus.state || 'offline',
      pingMs: botStatus.pingMs ?? null,
      lastSeenAt: botStatus.lastSeenAt || null,
      uptimeSeconds: botStatus.uptimeSeconds || 0,
    };
  } catch {
    bot = { status: 'down', state: 'offline', pingMs: null, lastSeenAt: null };
  }

  // 4. Kiểm tra Realtime (Socket.IO engine clients)
  let realtime = { status: 'ok', clientsCount: 0 };
  try {
    const io = getIo();
    realtime = {
      status: io ? 'ok' : 'degraded',
      clientsCount: io?.engine?.clientsCount ?? 0,
    };
  } catch {
    realtime = { status: 'degraded', clientsCount: 0 };
  }

  // 5. Kiểm tra Background Workers
  let workersDetails = {};
  try {
    workersDetails = {
      metricsSampler: getMetricsSamplerStatus(),
      housekeeping: getHousekeepingStatus(),
      webhookWorker: getWebhookWorkerStatus(),
      ticketLearning: getTicketLearningWorkerStatus(),
    };
  } catch (error) {
    workersDetails = {
      error: error?.message || 'Error checking workers',
    };
  }

  const workerEntries = Object.entries(workersDetails).filter(([k]) => k !== 'error');
  const totalWorkers = workerEntries.length;
  const runningWorkers = workerEntries.filter(([, v]) => v?.status === 'running').length;
  const workersStatus = runningWorkers === totalWorkers ? 'ok' : (runningWorkers > 0 ? 'degraded' : 'down');

  const workers = {
    status: workersStatus,
    total: totalWorkers,
    running: runningWorkers,
    details: workersDetails,
  };

  const components = {
    database,
    memory,
    bot,
    realtime,
    workers,
  };

  // Quyết định mã trạng thái HTTP và overall status
  const isCriticalDown = database.status === 'down' || memory.status === 'critical' || memory.usedRatio >= 0.98;

  let overallStatus = 'healthy';
  let success = true;
  let statusCode = 200;

  if (isCriticalDown) {
    overallStatus = 'unhealthy';
    success = false;
    statusCode = 503;
  } else if (
    database.status === 'degraded' ||
    memory.status === 'degraded' ||
    bot.status !== 'ok' ||
    realtime.status !== 'ok' ||
    workers.status !== 'ok'
  ) {
    overallStatus = 'degraded';
    success = true;
    statusCode = 200;
  } else {
    overallStatus = 'healthy';
    success = true;
    statusCode = 200;
  }

  return {
    statusCode,
    payload: {
      success,
      status: overallStatus,
      timestamp,
      version: APP_VERSION,
      uptimeSeconds,
      components,
    },
  };
}
