// Kiểm thử tích hợp: thông báo, trung tâm bảo mật, phiên đăng nhập, heartbeat bot, chặn dò bot secret.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const adminId = '200000000000000001';
const modId = '200000000000000002';
const botSecret = 'test-security-center-bot-secret-0123456789abcdef';
const jwtSecret = 'security-center-jwt-test-secret-32-chars-long-xyz';

let tempDir;
let db;
let server;
let origin;
let adminToken;
let modToken;
let notifications;
let events;
let botGuard;

async function replayMigrations(dbPath) {
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  const { DatabaseSync } = await import('node:sqlite');
  const connection = new DatabaseSync(dbPath);
  try {
    connection.exec('PRAGMA foreign_keys=ON');
    for (const entry of entries) connection.exec(await readFile(new URL(`${entry.name}/migration.sql`, migrationsDir), 'utf8'));
  } finally {
    connection.close();
  }
}

async function call(path, { method = 'GET', body, token, headers = {} } = {}) {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: response.status, body: json, headers: response.headers };
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'security-center-test-'));
  const databasePath = join(tempDir, 'security-center.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = jwtSecret;
  process.env.BOT_API_SECRET = botSecret;
  process.env.NODE_ENV = 'test';
  delete process.env.BOT_API_ALLOWED_IPS;
  Object.assign(process.env, { GUILD_ID: '', MINIMAX_API_KEY: '', OPENROUTER_API_KEY: '', BOT_TOKEN: '', API_URL: 'http://127.0.0.1:1' });

  ({ prisma: db } = await import('../src/lib/db.js'));
  await db.$connect();
  for (const [discordId, username, role] of [[adminId, 'AdminTester', 'ADMIN'], [modId, 'ModTester', 'MOD']]) {
    await db.staff.upsert({ where: { discordId }, create: { discordId, username, role }, update: { role } });
  }

  const { generateAccessToken, generateRefreshToken } = await import('../src/api/middleware/auth.js');
  adminToken = generateAccessToken({ discordId: adminId });
  modToken = generateAccessToken({ discordId: modId });
  globalThis.__seedRefresh = generateRefreshToken;

  notifications = await import('../src/lib/notifications.js');
  events = await import('../src/lib/securityEvents.js');
  ({ createBotSecretGuard: botGuard } = await import('../src/api/middleware/botSecretGuard.js'));
  const { default: notificationsRouter } = await import('../src/api/routes/notifications.js');
  const { default: securityRouter } = await import('../src/api/routes/security.js');
  const { default: systemRouter } = await import('../src/api/routes/system.js');
  const { default: authRouter } = await import('../src/api/routes/auth.js');
  const { default: staffRouter } = await import('../src/api/routes/staff.js');
  const { apiErrorHandler } = await import('../src/api/middleware/security.js');

  const app = express();
  app.use(botGuard({ options: { maxFailures: 3, blockMs: 60_000 } }));
  app.use(express.json());
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/security', securityRouter);
  app.use('/api/system', systemRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/staff', staffRouter);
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
  events.resetSecurityEventBudgets();
  await db.notificationRead.deleteMany();
  await db.notification.deleteMany();
  await db.securityEvent.deleteMany();
});

test('thông báo: audience admin chỉ ADMIN thấy, audience all ai cũng thấy', async () => {
  await notifications.createNotification({ title: 'Cho mọi người', message: 'Nội dung công khai', audience: 'all' });
  await notifications.createNotification({ title: 'Chỉ admin', message: 'Nội dung nội bộ', audience: 'admin' });

  const mod = await call('/api/notifications', { token: modToken });
  assert.equal(mod.status, 200);
  assert.deepEqual(mod.body.data.items.map((item) => item.title), ['Cho mọi người']);
  assert.equal(mod.body.data.unread, 1);

  const admin = await call('/api/notifications', { token: adminToken });
  assert.equal(admin.body.data.items.length, 2);
  assert.equal(admin.body.data.unread, 2);

  assert.equal((await call('/api/notifications')).status, 401);
});

test('thông báo: đã đọc/ẩn là theo từng người và không đọc được thông báo ngoài audience', async () => {
  const shared = await notifications.createNotification({ title: 'Chung', message: 'Tin chung', audience: 'all' });
  const secret = await notifications.createNotification({ title: 'Riêng admin', message: 'Tin nội bộ', audience: 'admin' });

  const read = await call('/api/notifications/read', { method: 'POST', token: adminToken, body: { ids: [shared.id] } });
  assert.equal(read.body.data.marked, 1);
  assert.equal((await call('/api/notifications/unread-count', { token: adminToken })).body.data.unread, 1);
  assert.equal((await call('/api/notifications/unread-count', { token: modToken })).body.data.unread, 1, 'MOD vẫn chưa đọc');

  // MOD không thể đánh dấu/ẩn thông báo admin dù đoán được id (IDOR).
  const forged = await call('/api/notifications/read', { method: 'POST', token: modToken, body: { ids: [secret.id] } });
  assert.equal(forged.body.data.marked, 0);
  assert.equal((await call(`/api/notifications/${secret.id}`, { method: 'DELETE', token: modToken })).status, 404);

  const dismissed = await call(`/api/notifications/${shared.id}`, { method: 'DELETE', token: modToken });
  assert.equal(dismissed.status, 200);
  assert.equal((await call('/api/notifications', { token: modToken })).body.data.items.length, 0);
  assert.equal((await call('/api/notifications', { token: adminToken })).body.data.items.length, 2, 'ẩn không ảnh hưởng người khác');

  const all = await call('/api/notifications/read-all', { method: 'POST', token: adminToken });
  assert.equal(all.body.data.unread, 0);
  assert.equal((await call('/api/notifications/read', { method: 'POST', token: adminToken, body: { ids: 'x' } })).status, 400);
});

test('thông báo: dedupe chặn spam và nội dung bị làm sạch', async () => {
  const first = await notifications.createNotification({ title: 'Cảnh báo', message: 'a', audience: 'admin', dedupeKey: 'dup', dedupeWindowMs: 60_000 });
  const second = await notifications.createNotification({ title: 'Cảnh báo', message: 'a', audience: 'admin', dedupeKey: 'dup', dedupeWindowMs: 60_000 });
  assert.ok(first);
  assert.equal(second, null);
  assert.equal(await notifications.createNotification({ title: 'x', message: 'y', audience: 'perm:../../etc' }), null, 'audience sai định dạng bị từ chối');
  assert.equal(await notifications.createNotification({ title: '', message: 'y' }), null);
});

test('trung tâm bảo mật: chỉ ADMIN, không lộ secret trong posture', async () => {
  assert.equal((await call('/api/security/overview', { token: modToken })).status, 403);
  assert.equal((await call('/api/security/overview')).status, 401);

  const overview = await call('/api/security/overview', { token: adminToken });
  assert.equal(overview.status, 200);
  const { posture } = overview.body.data;
  assert.ok(posture.score >= 0 && posture.score <= 100);
  assert.ok(posture.checks.length >= 8);
  const raw = JSON.stringify(overview.body);
  assert.ok(!raw.includes(botSecret) && !raw.includes(jwtSecret), 'posture không được chứa secret');
  // Test chạy qua HTTP thuần nên mục HTTPS phải báo lỗi.
  assert.equal(posture.checks.find((item) => item.id === 'https').status, 'fail');
});

test('trung tâm bảo mật: sự kiện được lọc và metadata nhạy cảm bị loại', async () => {
  await events.recordSecurityEvent({ type: 'login.failed', ip: '203.0.113.5', actorName: 'kẻ lạ', metadata: { password: 'hunter2', reason: 'bad_password', nested: { a: 1 } } });
  await events.recordSecurityEvent({ type: 'login.success', ip: '198.51.100.7', actorName: 'AdminTester' });
  assert.equal(await events.recordSecurityEvent({ type: 'khong.ton.tai', ip: '1.1.1.1' }), null);

  const all = await call('/api/security/events', { token: adminToken });
  assert.equal(all.body.data.total, 2);
  const failed = await call('/api/security/events?severity=warning&type=login.failed', { token: adminToken });
  assert.equal(failed.body.data.total, 1);
  assert.deepEqual(failed.body.data.items[0].metadata, { reason: 'bad_password' });
  assert.equal((await call('/api/security/events?ip=198.51.100.7', { token: adminToken })).body.data.total, 1);
  assert.equal((await call('/api/security/events', { token: modToken })).status, 403);
});

test('sự kiện bảo mật: ngân sách chống làm đầy DB từ một IP', async () => {
  for (let index = 0; index < 40; index += 1) {
    await events.recordSecurityEvent({ type: 'login.failed', ip: '203.0.113.99' });
  }
  const stored = await db.securityEvent.count({ where: { ip: '203.0.113.99' } });
  assert.equal(stored, 20);
});

test('phiên đăng nhập: chỉ thu hồi được phiên của chính mình, admin thu hồi được mọi phiên', async () => {
  const adminSession = await globalThis.__seedRefresh(adminId, db, { ip: '203.0.113.10', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537' });
  const modSession = await globalThis.__seedRefresh(modId, db, { ip: '203.0.113.11', userAgent: 'curl/8' });
  const adminRow = await db.refreshToken.findFirst({ where: { discordId: adminId, revokedAt: null }, orderBy: { createdAt: 'desc' } });
  const modRow = await db.refreshToken.findFirst({ where: { discordId: modId, revokedAt: null }, orderBy: { createdAt: 'desc' } });
  assert.ok(adminSession && modSession && adminRow && modRow);

  const mine = await call('/api/auth/sessions', { token: modToken });
  assert.equal(mine.status, 200);
  assert.ok(mine.body.data.every((item) => !('discordId' in item)), 'danh sách của tôi không lộ chủ sở hữu');
  assert.ok(!mine.body.data.some((item) => item.id === adminRow.id));
  assert.equal(mine.body.data.find((item) => item.id === modRow.id).device, 'Script/CLI · OS khác');

  // MOD thử thu hồi phiên của admin => 404, phiên admin vẫn còn.
  assert.equal((await call(`/api/auth/sessions/${adminRow.id}`, { method: 'DELETE', token: modToken })).status, 404);
  assert.equal((await db.refreshToken.findUnique({ where: { id: adminRow.id } })).revokedAt, null);

  assert.equal((await call('/api/security/sessions', { token: modToken })).status, 403);
  const everyone = await call('/api/security/sessions', { token: adminToken });
  assert.ok(everyone.body.data.some((item) => item.id === modRow.id && item.username === 'ModTester'));

  assert.equal((await call(`/api/security/sessions/${modRow.id}`, { method: 'DELETE', token: adminToken })).status, 200);
  assert.ok((await db.refreshToken.findUnique({ where: { id: modRow.id } })).revokedAt);
  assert.equal((await call(`/api/security/sessions/${modRow.id}`, { method: 'DELETE', token: adminToken })).status, 404);
});

test('heartbeat bot: bắt buộc secret, admin xem được trạng thái online', async () => {
  const body = { guilds: 3, users: 120, pingMs: 42, uptimeSeconds: 99, rssBytes: 5e7, commands: 12, version: '7.3.5' };
  assert.equal((await call('/api/system/heartbeat', { method: 'POST', body })).status, 401);
  assert.equal((await call('/api/system/heartbeat', { method: 'POST', body, token: adminToken })).status, 401, 'token người dùng không thay được bot secret');
  assert.equal((await call('/api/system/heartbeat', { method: 'POST', body, headers: { 'X-Bot-Secret': botSecret } })).status, 200);

  assert.equal((await call('/api/system/status', { token: modToken })).status, 403);
  const status = await call('/api/system/status', { token: adminToken });
  assert.equal(status.status, 200);
  const { snapshot } = status.body.data;
  assert.equal(snapshot.bot.online, true);
  assert.equal(snapshot.bot.guilds, 3);
  assert.equal(snapshot.database.ok, true);
  assert.ok(snapshot.host.memory.total > 0);
  assert.ok(Array.isArray(status.body.data.history));
});

test('chặn dò bot secret: sai bị từ chối, vượt ngưỡng thì chặn IP nhưng secret đúng vẫn đi qua', async () => {
  const wrong = { 'X-Bot-Secret': 'x'.repeat(48) };
  for (let index = 0; index < 2; index += 1) {
    assert.equal((await call('/api/system/heartbeat', { method: 'POST', body: {}, headers: wrong })).status, 401);
  }
  const blocked = await call('/api/system/heartbeat', { method: 'POST', body: {}, headers: wrong });
  assert.equal(blocked.status, 401, 'lần thứ 3 vẫn trả 401 nhưng kích hoạt khoá');
  const locked = await call('/api/system/heartbeat', { method: 'POST', body: {}, headers: wrong });
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers.get('retry-after')) > 0);

  const real = await call('/api/system/heartbeat', { method: 'POST', body: { guilds: 1 }, headers: { 'X-Bot-Secret': botSecret } });
  assert.equal(real.status, 200, 'bot thật không bị khoá oan');

  await new Promise((resolve) => setTimeout(resolve, 100)); // reportSecurityEvent là fire-and-forget
  const types = (await db.securityEvent.findMany()).map((row) => row.type);
  assert.ok(types.includes('bot_auth.failed'));
  assert.ok(types.includes('bot_auth.blocked'));
});

test('thao tác staff do bot cần xác nhận Administrator của người ra lệnh', async () => {
  const actor = (isAdmin) => JSON.stringify({ discordId: '300000000000000009', username: 'DiscordAdmin', isAdmin });
  const payload = { discordId: '300000000000000010', username: 'NewStaff', role: 'ADMIN' };
  const secret = { 'X-Bot-Secret': botSecret };

  const noClaim = await call('/api/staff', { method: 'POST', body: payload, headers: secret });
  assert.equal(noClaim.status, 403);
  assert.equal(noClaim.body.code, 'BOT_ADMIN_CLAIM_REQUIRED');
  const notAdmin = await call('/api/staff', { method: 'POST', body: payload, headers: { ...secret, 'X-Bot-Actor': actor(false) } });
  assert.equal(notAdmin.status, 403);
  assert.equal(await db.staff.findUnique({ where: { discordId: payload.discordId } }), null, 'không được tạo ADMIN khi bị từ chối');

  const ok = await call('/api/staff', { method: 'POST', body: payload, headers: { ...secret, 'X-Bot-Actor': actor(true) } });
  assert.ok([200, 201].includes(ok.status), `bot có xác nhận phải thành công, nhận ${ok.status}`);
  assert.ok(await db.staff.findUnique({ where: { discordId: payload.discordId } }));
});
