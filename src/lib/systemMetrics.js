// Thu thập chỉ số hệ thống (CPU/RAM/ổ đĩa/event loop/DB/socket) bằng API chuẩn của Node,
// chạy được trên cả Windows và Linux (không phụ thuộc lệnh shell như top/free/df).
// Bộ lấy mẫu giữ vòng đệm lịch sử trong RAM để vẽ biểu đồ; heartbeat của bot cho biết bot còn sống hay không.
import os from 'os';
import fs from 'fs';
import { statfs } from 'fs/promises';
import { isAbsolute, join } from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';
import { prisma } from './db.js';
import { emit, getIo } from './realtime.js';
import { createNotification } from './notifications.js';
import { APP_VERSION } from './version.js';

export const SAMPLE_INTERVAL_MS = 30_000;
export const HISTORY_SIZE = 120; // 120 mẫu × 30s = 1 giờ
export const BOT_STALE_MS = 90_000;

const history = [];
let timer = null;
let loopMonitor = null;
let previousCpu = null;
let latestCpuPercent = 0;

let botHeartbeat = null;
let botState = 'unknown'; // unknown | online | offline

const round = (value, digits = 1) => {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
};

function readCpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const value of Object.values(cpu.times)) total += value;
    idle += cpu.times.idle;
  }
  return { idle, total };
}

/** % CPU dùng giữa hai lần đọc os.cpus(). Lần đầu chưa có mốc so sánh => 0. */
export function cpuPercentBetween(previous, current) {
  if (!previous || !current) return 0;
  const total = current.total - previous.total;
  const idle = current.idle - previous.idle;
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, round(((total - idle) / total) * 100)));
}

function sqlitePathFromUrl(url = process.env.DATABASE_URL) {
  const match = /^file:(.+)$/i.exec(String(url || ''));
  if (!match) return null;
  const raw = decodeURIComponent(match[1].split('?')[0]);
  // Prisma resolve đường dẫn tương đối theo thư mục chứa schema.prisma.
  return isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw) ? raw : join(process.cwd(), 'prisma', raw);
}

function fileSize(path) {
  try { return fs.statSync(path).size; } catch { return 0; }
}

async function diskUsage() {
  try {
    const stats = await statfs(process.cwd());
    const total = Number(stats.blocks) * Number(stats.bsize);
    const free = Number(stats.bavail) * Number(stats.bsize);
    if (!total) return null;
    return { total, free, used: total - free, percent: round(((total - free) / total) * 100) };
  } catch {
    return null;
  }
}

async function databaseHealth() {
  const startedAt = performance.now();
  try {
    await prisma.$queryRawUnsafe('SELECT 1');
    const path = sqlitePathFromUrl();
    return {
      ok: true,
      latencyMs: round(performance.now() - startedAt, 2),
      sizeBytes: path ? fileSize(path) + fileSize(`${path}-wal`) : null,
    };
  } catch {
    return { ok: false, latencyMs: null, sizeBytes: null };
  }
}

function loopDelay() {
  if (!loopMonitor) return { p50: 0, p99: 0, max: 0 };
  return {
    p50: round(loopMonitor.percentile(50) / 1e6, 2),
    p99: round(loopMonitor.percentile(99) / 1e6, 2),
    max: round(loopMonitor.max / 1e6, 2),
  };
}

export function recordBotHeartbeat(payload = {}, now = Date.now()) {
  const num = (value, max = Number.MAX_SAFE_INTEGER) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.min(parsed, max) : null;
  };
  botHeartbeat = {
    receivedAt: now,
    guilds: num(payload.guilds, 100_000),
    users: num(payload.users, 1_000_000_000),
    pingMs: num(payload.pingMs, 60_000),
    uptimeSeconds: num(payload.uptimeSeconds, 3_153_600_000),
    rssBytes: num(payload.rssBytes),
    version: String(payload.version || '').slice(0, 32) || null,
    commands: num(payload.commands, 10_000),
  };
  return botHeartbeat;
}

export function getBotStatus(now = Date.now()) {
  if (!botHeartbeat) return { state: 'unknown', online: false, lastSeenAt: null };
  const age = now - botHeartbeat.receivedAt;
  return {
    state: age <= BOT_STALE_MS ? 'online' : 'offline',
    online: age <= BOT_STALE_MS,
    lastSeenAt: new Date(botHeartbeat.receivedAt).toISOString(),
    ageSeconds: Math.round(age / 1000),
    ...botHeartbeat,
    receivedAt: undefined,
  };
}

export function resetSystemMetricsForTests() {
  history.length = 0;
  botHeartbeat = null;
  botState = 'unknown';
  previousCpu = null;
  latestCpuPercent = 0;
}

/** Ảnh chụp đầy đủ trạng thái hệ thống cho trang admin. */
export async function collectSystemSnapshot() {
  const memory = process.memoryUsage();
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const [disk, database] = await Promise.all([diskUsage(), databaseHealth()]);
  const cpus = os.cpus();
  return {
    app: { version: APP_VERSION, nodeEnv: process.env.NODE_ENV || 'development', nodeVersion: process.version },
    host: {
      platform: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      cpuModel: cpus[0]?.model?.trim() || 'unknown',
      cpuCount: cpus.length,
      cpuPercent: latestCpuPercent,
      loadAverage: os.loadavg().map((value) => round(value, 2)), // Windows luôn trả [0,0,0]
      uptimeSeconds: Math.round(os.uptime()),
      memory: {
        total: totalMemory,
        used: totalMemory - freeMemory,
        percent: round(((totalMemory - freeMemory) / totalMemory) * 100),
      },
      disk,
    },
    process: {
      pid: process.pid,
      uptimeSeconds: Math.round(process.uptime()),
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      heapTotalBytes: memory.heapTotal,
      eventLoopDelayMs: loopDelay(),
    },
    database,
    realtime: { connections: getIo()?.engine?.clientsCount ?? 0 },
    bot: getBotStatus(),
  };
}

export function getMetricsHistory() {
  return history.slice();
}

async function notifyBotTransition(status) {
  const next = status.state;
  if (next === botState || next === 'unknown') return;
  const previous = botState;
  botState = next;
  if (previous === 'unknown') return; // lần đầu thấy bot: chỉ ghi nhận trạng thái, không thông báo
  if (next === 'offline') {
    await createNotification({
      type: 'error',
      category: 'system',
      title: 'Bot Discord mất kết nối',
      message: 'Không nhận được heartbeat từ bot trong hơn 90 giây. Hãy kiểm tra tiến trình bot.',
      audience: 'admin',
      dedupeKey: 'system:bot-offline',
      dedupeWindowMs: 30 * 60_000,
    });
  } else if (next === 'online') {
    await createNotification({
      type: 'success',
      category: 'system',
      title: 'Bot Discord đã kết nối lại',
      message: 'Heartbeat từ bot đã hoạt động trở lại.',
      audience: 'admin',
      dedupeKey: 'system:bot-online',
      dedupeWindowMs: 10 * 60_000,
    });
  }
}

/** Lấy một mẫu, đẩy vào lịch sử và phát realtime tới ADMIN. */
export async function takeSample(now = Date.now()) {
  const currentCpu = readCpuTimes();
  latestCpuPercent = cpuPercentBetween(previousCpu, currentCpu);
  previousCpu = currentCpu;

  const totalMemory = os.totalmem();
  const sample = {
    t: now,
    cpu: latestCpuPercent,
    memory: round(((totalMemory - os.freemem()) / totalMemory) * 100),
    rssMb: round(process.memoryUsage().rss / 1048576),
    loopP99: loopDelay().p99,
    sockets: getIo()?.engine?.clientsCount ?? 0,
  };
  loopMonitor?.reset();
  history.push(sample);
  if (history.length > HISTORY_SIZE) history.shift();
  emit('system:metrics', sample);
  await notifyBotTransition(getBotStatus(now)).catch((error) => console.error('[SYSTEM METRICS]', error?.message || error));
  return sample;
}

export function startMetricsSampler({ intervalMs = SAMPLE_INTERVAL_MS } = {}) {
  if (timer) return;
  loopMonitor = monitorEventLoopDelay({ resolution: 20 });
  loopMonitor.enable();
  previousCpu = readCpuTimes();
  timer = setInterval(() => { void takeSample(); }, intervalMs);
  timer.unref?.();
}

export function stopMetricsSampler() {
  if (timer) clearInterval(timer);
  timer = null;
  loopMonitor?.disable();
  loopMonitor = null;
}

export function getMetricsSamplerStatus() {
  return {
    status: timer ? 'running' : 'stopped',
    intervalMs: SAMPLE_INTERVAL_MS,
    historySamples: history.length,
  };
}
