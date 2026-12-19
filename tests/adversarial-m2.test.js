import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
let generateAccessToken;

const adminId = '100000000000000001';
const regularUserId = '100000000000000002'; // Role VIEWER
const botSecret = 'adversarial-bot-secret';

let tempDir;
let databasePath;
let db;
let app;
let server;
let origin;
let adminToken;
let regularUserToken;

async function replayMigrations(dbPath) {
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  const sqlStatements = [];
  for (const entry of entries) {
    const sqlPath = new URL(`${entry.name}/migration.sql`, migrationsDir);
    sqlStatements.push(await readFile(sqlPath, 'utf8'));
  }

  const { DatabaseSync } = await import('node:sqlite');
  const conn = new DatabaseSync(dbPath);
  try {
    conn.exec('PRAGMA foreign_keys=ON');
    for (const statement of sqlStatements) {
      conn.exec(statement);
    }
    const fkErrors = conn.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, [], 'Migration replay produced foreign key violations');
  } finally {
    conn.close();
  }
}

async function request(path, { method = 'GET', body, token = adminToken, bot = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (bot) headers['X-Bot-Secret'] = botSecret;

  const res = await fetch(`${origin}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  let data = null;
  const text = await res.text();
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, body: data };
}

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'adversarial-m2-'));
  databasePath = join(tempDir, 'adversarial.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'adversarial-jwt-test-secret-32-chars-long';
  process.env.BOT_API_SECRET = botSecret;
  process.env.NODE_ENV = 'test';
  Object.assign(process.env, { GUILD_ID: '', MINIMAX_API_KEY: '', OPENROUTER_API_KEY: '', BOT_TOKEN: '', API_URL: 'http://127.0.0.1:1' });
  ({ generateAccessToken } = await import('../src/api/middleware/auth.js'));

  const { prisma } = await import('../src/lib/db.js');
  db = prisma;
  await db.$connect();

  // Tạo staff Admin
  await db.staff.upsert({
    where: { discordId: adminId },
    create: { discordId: adminId, username: 'AdminUser', role: 'ADMIN' },
    update: { role: 'ADMIN' },
  });
  adminToken = generateAccessToken({ discordId: adminId });

  // Tạo staff thường (role VIEWER)
  await db.staff.upsert({
    where: { discordId: regularUserId },
    create: { discordId: regularUserId, username: 'RegularViewer', role: 'VIEWER' },
    update: { role: 'VIEWER' },
  });
  regularUserToken = generateAccessToken({ discordId: regularUserId });

  const { default: meetingsRouter } = await import('../src/api/routes/meetings.js');
  const { default: changelogsRouter } = await import('../src/api/routes/changelogs.js');

  app = express();
  app.use(express.json());
  app.use('/api/meetings', meetingsRouter);
  app.use('/api/changelogs', changelogsRouter);
  app.use((err, req, res, next) => {
    res.status(err.status || err.statusCode || 500).json({ success: false, message: err.message });
  });

  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.$disconnect();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

// ============================================================================
// 1. ADVERSARIAL: AI FALLBACK (Offline / No API Key)
// ============================================================================

test('ADVERSARIAL AI 1: POST /api/meetings/:id/summarize-ai khi không có AI key trả về 200 Structured Fallback, không bị 500', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Họp Sprint Adversarial Fallback',
      description: 'Kiểm tra fallback khi mất kết nối AI',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-fb-1', 'user-fb-2'],
    },
  });
  assert.equal(created.status, 201);

  const res = await request(`/api/meetings/${created.body.id}/summarize-ai`, {
    method: 'POST',
    token: adminToken,
  });

  assert.equal(res.status, 200, 'Không được trả về 500 khi AI offline');
  assert.equal(res.body.success, true);
  assert.ok(res.body.data.aiSummary, 'Phải có nội dung tóm tắt fallback');
  assert.match(res.body.data.aiSummary, /Biên Bản|Họp Sprint Adversarial Fallback/i);
});

test('ADVERSARIAL AI 2: POST /api/changelogs/:id/ai-refine khi không có AI key trả về 200 Structured Fallback, không bị 500', async () => {
  const created = await request('/api/changelogs', {
    method: 'POST',
    token: adminToken,
    body: {
      version: 'v9.9.9-adv',
      title: 'Adversarial Test Changelog',
      category: 'BUGFIX',
      content: 'Chưa refine',
      rawNotes: '- Ghi chú thô 1\n- Ghi chú thô 2',
    },
  });
  assert.equal(created.status, 201);

  const res = await request(`/api/changelogs/${created.body.id}/ai-refine`, {
    method: 'POST',
    token: adminToken,
  });

  assert.equal(res.status, 200, 'Không được trả về 500 khi AI offline');
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.aiRefined, true);
  assert.ok(res.body.data.aiSummary, 'Phải có summary');
  assert.match(res.body.data.content, /v9\.9\.9-adv/i);
});

// ============================================================================
// 2. ADVERSARIAL: RBAC AUTHORIZATION (Non-ADMIN users must receive 403 Forbidden)
// ============================================================================

test('ADVERSARIAL RBAC 1: PUT /api/meetings/:id với user VIEWER phải bị chặn 403 Forbidden', async () => {
  const meeting = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Họp Bảo Mật RBAC',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-rbac-1'],
    },
  });

  const res = await request(`/api/meetings/${meeting.body.id}`, {
    method: 'PUT',
    token: regularUserToken,
    body: { title: 'Hacked Title' },
  });

  assert.equal(res.status, 403, `Kỳ vọng 403 Forbidden nhưng thực tế nhận được ${res.status}`);
});

test('ADVERSARIAL RBAC 2: DELETE /api/meetings/:id với user VIEWER phải bị chặn 403 Forbidden', async () => {
  const meeting = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Họp Bảo Mật RBAC Xóa',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-rbac-2'],
    },
  });

  const res = await request(`/api/meetings/${meeting.body.id}`, {
    method: 'DELETE',
    token: regularUserToken,
  });

  assert.equal(res.status, 403, `Kỳ vọng 403 Forbidden nhưng thực tế nhận được ${res.status}`);
});

test('ADVERSARIAL RBAC 3: PATCH /api/meetings/:id/attendees/:discordId với user VIEWER phải bị chặn 403 Forbidden', async () => {
  const meeting = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Họp Bảo Mật RBAC Attendee',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-rbac-3'],
    },
  });

  const res = await request(`/api/meetings/${meeting.body.id}/attendees/user-rbac-3`, {
    method: 'PATCH',
    token: regularUserToken,
    body: { penaltyAmount: 0, adminNote: 'Viewer tự miễn phạt' },
  });

  assert.equal(res.status, 403, `Kỳ vọng 403 Forbidden nhưng thực tế nhận được ${res.status}`);
});

test('ADVERSARIAL RBAC 4: PUT /api/changelogs/:id với user VIEWER phải bị chặn 403 Forbidden', async () => {
  const changelog = await request('/api/changelogs', {
    method: 'POST',
    token: adminToken,
    body: {
      version: 'v1.0.0-rbac',
      title: 'Changelog Bảo Mật',
      content: 'Bản gốc',
    },
  });

  const res = await request(`/api/changelogs/${changelog.body.id}`, {
    method: 'PUT',
    token: regularUserToken,
    body: { title: 'Hacked Changelog' },
  });

  assert.equal(res.status, 403, `Kỳ vọng 403 Forbidden nhưng thực tế nhận được ${res.status}`);
});

test('ADVERSARIAL RBAC 5: DELETE /api/changelogs/:id với user VIEWER phải bị chặn 403 Forbidden', async () => {
  const changelog = await request('/api/changelogs', {
    method: 'POST',
    token: adminToken,
    body: {
      version: 'v1.0.1-rbac',
      title: 'Changelog Bảo Mật Xóa',
      content: 'Bản gốc',
    },
  });

  const res = await request(`/api/changelogs/${changelog.body.id}`, {
    method: 'DELETE',
    token: regularUserToken,
  });

  assert.equal(res.status, 403, `Kỳ vọng 403 Forbidden nhưng thực tế nhận được ${res.status}`);
});

test('ADVERSARIAL RBAC 6: PUT /api/changelogs/schedule/config với user VIEWER phải bị chặn 403 Forbidden', async () => {
  const res = await request('/api/changelogs/schedule/config', {
    method: 'PUT',
    token: regularUserToken,
    body: { intervalDays: 10 },
  });

  assert.equal(res.status, 403, `Kỳ vọng 403 Forbidden nhưng thực tế nhận được ${res.status}`);
});
