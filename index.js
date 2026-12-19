// Production supervisor: chạy API và Discord bot, tự hồi phục có giới hạn.
// Tạo Prisma Client và áp migration an toàn trước khi mở API/bot; không tự npm install hoặc --accept-data-loss.
import 'dotenv/config';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { readFileSync } from 'fs';
import { prepareDatabase } from './src/lib/databaseBootstrap.js';

if (process.env.SERVER_PORT && (!process.env.PORT || process.env.PORT !== process.env.SERVER_PORT)) {
  process.env.PORT = process.env.SERVER_PORT;
}

const root = dirname(fileURLToPath(import.meta.url));
let appVersion = 'unknown';
try { appVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version || appVersion; } catch { /* startup still continues */ }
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

  if (history.length > MAX_RESTARTS_PER_WINDOW) {
    console.error(`[${name}] lỗi liên tiếp quá ${MAX_RESTARTS_PER_WINDOW} lần trong 5 phút. Dừng hệ thống để tránh vòng lặp.`);
    shutdown(`${name.toLowerCase()}_restart_limit`, exitCode || 1);
    return;
  }

  const delay = Math.min(MAX_RESTART_DELAY_MS, 1000 * (2 ** Math.max(0, history.length - 1)));
  console.error(`[${name}] sẽ tự khởi động lại sau ${Math.round(delay / 1000)} giây (${history.length}/${MAX_RESTARTS_PER_WINDOW}).`);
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
  const child = spawn(process.execPath, [join(root, relativeFile)], {
    cwd: root,
    env: process.env,
    stdio: ['inherit', 'pipe', 'pipe'],
  });

  children.set(name, child);
  child.stdout.on('data', (chunk) => process.stdout.write(`[${name}] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[${name}] ${chunk}`));
  child.on('error', (error) => console.error(`[${name}] không thể khởi động:`, error));
  child.on('exit', (code, signal) => {
    if (children.get(name) === child) children.delete(name);
    if (shuttingDown) return;
    const runtimeMs = Date.now() - startedAt;
    console.error(`[${name}] đã dừng (code=${code}, signal=${signal || 'none'}, runtime=${Math.round(runtimeMs / 1000)}s).`);
    scheduleRestart(name, relativeFile, runtimeMs, code || 1);
  });
}

function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n🛑 Đang tắt hệ thống (${signal})...`);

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
  try {
    await prepareDatabase({ root });
  } catch (error) {
    console.error('❌ Không thể chuẩn bị Prisma trước khi khởi động:', error);
    process.exitCode = 1;
    return;
  }

  for (const [name, file] of processSpecs) startProcess(name, file);
  watchDeployStamp();
}

void startSupervisor();
