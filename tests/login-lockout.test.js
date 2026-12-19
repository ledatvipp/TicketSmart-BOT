// Khoá đăng nhập bền vững + phản hồi đồng nhất của đăng nhập mật khẩu nội bộ.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const staffId = '400000000000000001';
const password = 'Correct-Horse-Battery-9';
let tempDir;
let db;
let server;
let origin;
let throttle;

async function replayMigrations(dbPath) {
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationsDir, { withFileTypes: true })).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  const { DatabaseSync } = await import('node:sqlite');
  const connection = new DatabaseSync(dbPath);
  try {
    connection.exec('PRAGMA foreign_keys=ON');
    for (const entry of entries) connection.exec(await readFile(new URL(`${entry.name}/migration.sql`, migrationsDir), 'utf8'));
  } finally { connection.close(); }
}

const login = (username, pass) => fetch(`${origin}/api/auth/local`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username, password: pass }),
}).then(async (response) => ({ status: response.status, headers: response.headers, body: await response.json(), cookie: response.headers.get('set-cookie') }));

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'login-lockout-test-'));
  const databasePath = join(tempDir, 'login.db');
  await replayMigrations(databasePath);
  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'login-lockout-jwt-test-secret-32-chars-long-ab';
  process.env.BOT_API_SECRET = 'login-lockout-bot-secret-32-chars-long-abcd';
  process.env.NODE_ENV = 'test';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  Object.assign(process.env, { GUILD_ID: '', MINIMAX_API_KEY: '', OPENROUTER_API_KEY: '', BOT_TOKEN: '', API_URL: 'http://127.0.0.1:1' });

  ({ prisma: db } = await import('../src/lib/db.js'));
  await db.$connect();
  const { hashPassword } = await import('../src/api/security/passwords.js');
  const staff = await db.staff.create({ data: { discordId: staffId, username: 'LoginTester', role: 'MOD' } });
  await db.localAccount.create({ data: { username: 'tester', passwordHash: await hashPassword(password), staffId: staff.id } });
  throttle = await import('../src/lib/loginThrottle.js');
  const { default: authRouter } = await import('../src/api/routes/auth.js');
  const { apiErrorHandler } = await import('../src/api/middleware/security.js');
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use(apiErrorHandler);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  await db?.$disconnect();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.loginThrottle.deleteMany();
  await db.securityEvent.deleteMany();
  const events = await import('../src/lib/securityEvents.js');
  events.resetSecurityEventBudgets();
});

test('throttle: khoá sau 5 lần sai, tài khoản/IP khác không bị ảnh hưởng, tự mở khi hết cửa sổ', async () => {
  const now = 1_800_000_000_000;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const state = await throttle.registerLoginFailure('victim', '203.0.113.1', now);
    assert.equal(state.locked, false, `lần ${attempt} chưa khoá`);
  }
  const fifth = await throttle.registerLoginFailure('victim', '203.0.113.1', now);
  assert.equal(fifth.locked, true);
  assert.ok(fifth.retryAfter > 0 && fifth.retryAfter <= throttle.LOGIN_WINDOW_SECONDS);

  assert.equal(await throttle.getLoginRetryAfter('victim', '203.0.113.1', now + 1_000) > 0, true);
  assert.equal(await throttle.getLoginRetryAfter('victim', '203.0.113.2', now), 0, 'cùng tài khoản nhưng IP khác vẫn được thử');
  assert.equal(await throttle.getLoginRetryAfter('other', '203.0.113.1', now), 0, 'tài khoản khác từ cùng IP vẫn được thử');
  assert.equal(await throttle.getLoginRetryAfter('VICTIM ', '203.0.113.1', now), 1 * (await throttle.getLoginRetryAfter('victim', '203.0.113.1', now)), 'chuẩn hoá chữ hoa/khoảng trắng để không né khoá');

  const later = now + (throttle.LOGIN_WINDOW_SECONDS + 5) * 1000;
  assert.equal(await throttle.getLoginRetryAfter('victim', '203.0.113.1', later), 0);
  assert.equal((await throttle.registerLoginFailure('victim', '203.0.113.1', later)).locked, false, 'cửa sổ mới bắt đầu lại từ 1');
});

test('throttle: bucket IP chặn một nguồn dò nhiều tài khoản; khoá bucket không lộ tên tài khoản', async () => {
  const now = 1_800_000_000_000;
  let locked = false;
  for (let index = 0; index < throttle.LOGIN_LIMITS.source && !locked; index += 1) {
    locked = (await throttle.registerLoginFailure(`user${index}`, '198.51.100.50', now)).locked;
  }
  assert.equal(locked, true);
  assert.ok(await throttle.getLoginRetryAfter('chua-tung-thu', '198.51.100.50', now) > 0);
  const keys = (await db.loginThrottle.findMany()).map((row) => row.bucketKey);
  assert.ok(keys.every((key) => /^[a-f0-9]{64}$/.test(key)));
  assert.ok(!keys.some((key) => key.includes('user0') || key.includes('198.51')));
  assert.ok(await throttle.purgeLoginThrottle(now + (throttle.LOGIN_WINDOW_SECONDS + 1) * 1000) >= keys.length);
});

test('đăng nhập: sai mật khẩu trả cùng phản hồi cho tài khoản có/không tồn tại, rồi khoá 429', async () => {
  const wrongKnown = await login('tester', 'Wrong-Password-1');
  const wrongUnknown = await login('khong-ton-tai', 'Wrong-Password-1');
  assert.equal(wrongKnown.status, 401);
  assert.equal(wrongUnknown.status, 401);
  assert.deepEqual(wrongKnown.body, wrongUnknown.body, 'không lộ việc username có tồn tại');

  // Đã có 1 lần sai của 'tester'; lần sai thứ 5 vẫn trả 401 nhưng kích hoạt khoá, lần thứ 6 mới bị 429.
  for (let index = 0; index < 4; index += 1) assert.equal((await login('tester', 'Wrong-Password-1')).status, 401);
  const locked = await login('tester', 'Wrong-Password-1');
  assert.equal(locked.status, 429);
  assert.equal(locked.body.code, 'LOGIN_LOCKED');
  assert.ok(Number(locked.headers.get('retry-after')) > 0);

  // Dù đúng mật khẩu, khi đang khoá vẫn bị chặn (không cho kẻ dò thử tiếp).
  const rightButLocked = await login('tester', password);
  assert.equal(rightButLocked.status, 429);
  assert.equal(rightButLocked.cookie, null);

  const events = await db.securityEvent.findMany();
  const types = new Set(events.map((row) => row.type));
  assert.ok(types.has('login.failed') && types.has('login.locked'));
  assert.ok(!JSON.stringify(events).includes('Wrong-Password-1'), 'không ghi mật khẩu vào nhật ký');
});

test('đăng nhập đúng: xoá bộ đếm, lưu phiên kèm IP/thiết bị và cookie refresh SameSite=Strict', async () => {
  await login('tester', 'Wrong-Password-1');
  await login('tester', 'Wrong-Password-1');
  const ok = await login('tester', password);
  assert.equal(ok.status, 200);
  assert.ok(ok.body.data.token);
  assert.match(ok.cookie, /HttpOnly/);
  assert.match(ok.cookie, /SameSite=Strict/);

  assert.equal(await throttle.getLoginRetryAfter('tester', '127.0.0.1'), 0);
  const session = await db.refreshToken.findFirst({ where: { discordId: staffId }, orderBy: { createdAt: 'desc' } });
  assert.ok(session.ip, 'phiên lưu IP');
  assert.ok(session.userAgent, 'phiên lưu User-Agent');
  assert.ok(session.lastUsedAt);
  assert.ok((await db.securityEvent.findMany()).some((row) => row.type === 'login.success'));
});
