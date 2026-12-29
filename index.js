// Production supervisor: chạy API và Discord bot, tự hồi phục có backoff và ghi rolling crash logs.
// Tạo Prisma Client và áp migration an toàn trước khi mở API/bot; không tự npm install hoặc --accept-data-loss.
import 'dotenv/config';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'fs';
import { prepareDatabase } from './src/lib/databaseBootstrap.js';

if (process.env.SERVER_PORT && (!process.env.PORT || process.env.PORT !== process.env.SERVER_PORT)) {
  process.env.PORT = process.env.SERVER_PORT;
}

const root = dirname(fileURLToPath(import.meta.url));
let appVersion = 'unknown';
try { appVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version || appVersion; } catch { /* startup still continues */ }

// Rolling file logger (tối đa 2MB mỗi file, xoay vòng sang .1)
const RUNTIME_LOG_DIR = join(root, 'logs', 'runtime');
const LATEST_LOG_PATH = join(RUNTIME_LOG_DIR, 'latest.log');
const CRASH_LOG_PATH = join(RUNTIME_LOG_DIR, 'crash.log');
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const writeCounts = new Map();
const lastStderrLines = new Map();

function ensureLogDir() {
  try {
    mkdirSync(RUNTIME_LOG_DIR, { recursive: true });
  } catch { /* ignore */ }
}

function rotateIfNeeded(filePath, forceCheck = false) {
  const count = (writeCounts.get(filePath) || 0) + 1;
  writeCounts.set(filePath, count);
  if (!forceCheck && count % 50 !== 0) return;
  try {
    const st = statSync(filePath);
    if (st.size >= MAX_LOG_BYTES) {
      renameSync(filePath, `${filePath}.1`);
    }
  } catch { /* file may not exist yet */ }
}

function appendLog(filePath, text, forceRotateCheck = false) {
  try {
    ensureLogDir();
    rotateIfNeeded(filePath, forceRotateCheck);
    appendFileSync(filePath, text, 'utf8');
  } catch { /* never crash supervisor because of log IO */ }
}

function appendLatestLog(prefix, chunk) {
  const iso = new Date().toISOString();
  const lines = String(chunk).split(/\r?\n/);
  const formatted = lines
    .filter((line, idx) => line.length > 0 || idx < lines.length - 1)
    .map((line) => `${iso} ${prefix} ${line}\n`)
    .join('');
  if (formatted) appendLog(LATEST_LOG_PATH, formatted, false);
}

function recordStderrSnippet(name, chunk) {
  const current = lastStderrLines.get(name) || [];
  const lines = String(chunk)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);
  if (!lines.length) return;
  current.push(...lines);
  while (current.length > 20) current.shift();
  lastStderrLines.set(name, current);
}

function appendCrashLog(header, details = []) {
  const iso = new Date().toISOString();
  const rssMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
  const block = [
    `================ ${iso} ================`,
    `${header} (supervisorRss=${rssMb}MB)`,
    ...details,
    '',
  ].join('\n');
  appendLog(CRASH_LOG_PATH, `${block}\n`, true);
}

const children = new Map();
const restartHistory = new Map();
const restartTimers = new Map();
const processSpecs = new Map([
  ['API', 'src/api/index.js'],
  ['BOT', 'src/bot/index.js'],
]);

const RESTART_WINDOW_MS = 5 * 60_000;
const STABLE_RUNTIME_MS = 10 * 60_000;
const MAX_RESTARTS_PER_WINDOW = Math.max(1, Number.parseInt(process.env.PROCESS_RESTART_LIMIT, 10) || 5);
const MAX_RESTART_DELAY_MS = 30_000;
const COOLDOWN_RESTART_DELAY_MS = 60_000;
const HARD_EXIT_ON_RESTART_LIMIT = process.env.PROCESS_HARD_EXIT_ON_RESTART_LIMIT === 'true';
let shuttingDown = false;

function recentRestarts(name, now = Date.now()) {
  const history = (restartHistory.get(name) || []).filter((time) => now - time < RESTART_WINDOW_MS);
  restartHistory.set(name, history);
  return history;
}

function scheduleRestart(name, relativeFile, runtimeMs, exitCode) {
  const now = Date.now();
  const history = runtimeMs >= STABLE_RUNTIME_MS ? [] : recentRestarts(name, now);
  history.push(now);
  restartHistory.set(name, history);

  let delay;
  if (history.length > MAX_RESTARTS_PER_WINDOW) {
    if (HARD_EXIT_ON_RESTART_LIMIT) {
      const msg = `[${name}] lỗi liên tiếp quá ${MAX_RESTARTS_PER_WINDOW} lần trong 5 phút. Dừng hệ thống theo PROCESS_HARD_EXIT_ON_RESTART_LIMIT=true.`;
      console.error(msg);
      appendCrashLog(msg);
      shutdown(`${name.toLowerCase()}_restart_limit`, exitCode || 1);
      return;
    }
    delay = COOLDOWN_RESTART_DELAY_MS;
    const warnMsg = `[${name}] lỗi liên tiếp ${history.length} lần trong 5 phút — tạm nghỉ ${Math.round(delay / 1000)}s rồi tự thử lại (không tự đóng container).`;
    console.error(warnMsg);
    appendLatestLog(`[SUPERVISOR]`, warnMsg);
    appendCrashLog(warnMsg);
  } else {
    delay = Math.min(MAX_RESTART_DELAY_MS, 1000 * (2 ** Math.max(0, history.length - 1)));
    const infoMsg = `[${name}] sẽ tự khởi động lại sau ${Math.round(delay / 1000)} giây (${history.length}/${MAX_RESTARTS_PER_WINDOW}).`;
    console.error(infoMsg);
    appendLatestLog(`[SUPERVISOR]`, infoMsg);
  }

  const timer = setTimeout(() => {
    restartTimers.delete(name);
    if (!shuttingDown) startProcess(name, relativeFile);
  }, delay);
  // Pending restarts must keep the supervisor alive even when both children exit.
  restartTimers.set(name, timer);
}

function startProcess(name, relativeFile) {
  if (shuttingDown || children.has(name)) return;
  const startedAt = Date.now();
  lastStderrLines.set(name, []);
  const child = spawn(process.execPath, [join(root, relativeFile)], {
    cwd: root,
    env: process.env,
    stdio: ['inherit', 'pipe', 'pipe'],
  });

  children.set(name, child);
  const startMsg = `Khởi động tiến trình ${name} (${relativeFile}, pid=${child.pid})`;
  appendLatestLog('[SUPERVISOR]', startMsg);

  child.stdout.on('data', (chunk) => {
    process.stdout.write(`[${name}] ${chunk}`);
    appendLatestLog(`[${name}]`, chunk);
  });
  child.stderr.on('data', (chunk) => {
    process.stderr.write(`[${name}] ${chunk}`);
    appendLatestLog(`[${name}:ERR]`, chunk);
    recordStderrSnippet(name, chunk);
  });
  child.on('error', (error) => {
    console.error(`[${name}] không thể khởi động:`, error);
    appendCrashLog(`[${name}] spawn error: ${error?.message || error}`, error?.stack ? [error.stack] : []);
  });
  child.on('exit', (code, signal) => {
    if (children.get(name) === child) children.delete(name);
    if (shuttingDown) return;
    const runtimeMs = Date.now() - startedAt;
    const exitMsg = `[${name}] đã dừng (code=${code}, signal=${signal || 'none'}, runtime=${Math.round(runtimeMs / 1000)}s).`;
    console.error(exitMsg);
    appendLatestLog('[SUPERVISOR]', exitMsg);
    const tail = lastStderrLines.get(name) || [];
    appendCrashLog(exitMsg, tail.length ? ['Last stderr:', ...tail.map((l) => `  ${l}`)] : ['Last stderr: (empty)']);
    scheduleRestart(name, relativeFile, runtimeMs, code || 1);
  });
}

function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n🛑 Đang tắt hệ thống (${signal})...`);
  appendLatestLog('[SUPERVISOR]', `Shutdown (${signal}, exitCode=${exitCode})`);

  for (const timer of restartTimers.values()) clearTimeout(timer);
  restartTimers.clear();

  const running = [...children.values()];
  for (const child of running) child.kill('SIGTERM');
  const timeout = setTimeout(() => {
    for (const child of children.values()) child.kill('SIGKILL');
    process.exit(exitCode);
  }, 10_000);
  timeout.unref();

  if (running.length === 0) return process.exit(exitCode);
  Promise.all(running.map((child) => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', resolve);
  }))).finally(() => {
    clearTimeout(timeout);
    process.exit(exitCode);
  });
}

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
  console.error('[SUPERVISOR UNHANDLED REJECTION]', msg);
  appendCrashLog('[SUPERVISOR UNHANDLED REJECTION]', [msg]);
});
process.on('uncaughtException', (error) => {
  const msg = error?.stack || error?.message || String(error);
  console.error('[SUPERVISOR UNCAUGHT EXCEPTION]', msg);
  appendCrashLog('[SUPERVISOR UNCAUGHT EXCEPTION]', [msg]);
});

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

function watchDeployStamp() {
  const stampPath = join(root, '.deploy-stamp');
  let lastStamp = null;
  try {
    lastStamp = readFileSync(stampPath, 'utf8').trim();
  } catch {
    lastStamp = null;
  }

  const watcher = setInterval(() => {
    if (shuttingDown) return;
    let currentStamp = null;
    try {
      currentStamp = readFileSync(stampPath, 'utf8').trim();
    } catch {
      return;
    }
    if (currentStamp && lastStamp !== null && currentStamp !== lastStamp) {
      lastStamp = currentStamp;
      console.log(`🔄 Phát hiện bản cập nhật SFTP mới (${currentStamp}), đang tự động khởi động lại API & BOT...`);
      appendLatestLog('[SUPERVISOR]', `Phát hiện .deploy-stamp mới (${currentStamp}), restart API & BOT`);
      for (const name of processSpecs.keys()) {
        restartHistory.set(name, []);
        const child = children.get(name);
        if (child) child.kill('SIGTERM');
      }
    } else if (lastStamp === null && currentStamp) {
      lastStamp = currentStamp;
    }
  }, 15_000);
  watcher.unref?.();
}

async function startSupervisor() {
  console.log(`🤖 Discord Smart Ticket System v${appVersion}`);
  appendLatestLog('[SUPERVISOR]', `Khởi động Discord Smart Ticket System v${appVersion} (node=${process.version})`);
  try {
    await prepareDatabase({ root });
  } catch (error) {
    console.error('❌ Không thể chuẩn bị Prisma trước khi khởi động:', error);
    appendCrashLog(`Không thể chuẩn bị Prisma trước khi khởi động: ${error?.message || error}`, error?.stack ? [error.stack] : []);
    process.exitCode = 1;
    return;
  }

  for (const [name, file] of processSpecs) startProcess(name, file);
  watchDeployStamp();
}

void startSupervisor();
