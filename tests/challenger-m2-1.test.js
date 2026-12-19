import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const adminId = '100000000000000001';
const correctBotSecret = 'challenger-1-secret-xyz';
const wrongBotSecret = 'invalid-secret-abc';

let tempDir;
let databasePath;
let db;
let app;
let server;
let origin;
let adminToken;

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

async function request(path, { method = 'GET', body, token, botSecretHeader } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (botSecretHeader) headers['X-Bot-Secret'] = botSecretHeader;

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
  tempDir = await mkdtemp(join(tmpdir(), 'challenger-m2-1-'));
  databasePath = join(tempDir, 'test.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'challenger-m2-1-jwt-secret-at-least-32-chars';
  process.env.BOT_API_SECRET = correctBotSecret;
  process.env.NODE_ENV = 'test';

  const { prisma } = await import('../src/lib/db.js');
  db = prisma;
  await db.$connect();

  await db.staff.upsert({
    where: { discordId: adminId },
    create: { discordId: adminId, username: 'AdminTester', role: 'ADMIN' },
    update: { role: 'ADMIN' },
  });

  const { generateAccessToken } = await import('../src/api/middleware/auth.js');
  adminToken = generateAccessToken({ discordId: adminId });

  const { default: meetingsRouter } = await import('../src/api/routes/meetings.js');
  const { default: changelogsRouter } = await import('../src/api/routes/changelogs.js');
  const { apiErrorHandler, requestContext } = await import('../src/api/middleware/security.js');

  app = express();
  app.use(requestContext);
  app.use(express.json());
  app.use('/api/meetings', meetingsRouter);
  app.use('/api/changelogs', changelogsRouter);
  app.use(apiErrorHandler);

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

beforeEach(async () => {
  await db.meetingAttendee.deleteMany();
  await db.meeting.deleteMany();
  await db.changelog.deleteMany();
});

// ============================================================================
// 1. ADVERSARIAL VALIDATION: THIẾU CÁC TRƯỜNG BẮT BUỘC & DỮ LIỆU BẤT HỢP LỆ
// ============================================================================

test('C1.1: POST /api/meetings với title rỗng hoặc khoảng trắng -> 400 Bad Request', async () => {
  const resEmpty = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: '',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
    },
  });
  assert.equal(resEmpty.status, 400);
  assert.equal(resEmpty.body.success, false);

  const resSpaces = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: '     ',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
    },
  });
  assert.equal(resSpaces.status, 400);
  assert.equal(resSpaces.body.success, false);
});

test('C1.2: POST /api/meetings với scheduledAt không hợp lệ hoặc thiếu -> 400 Bad Request', async () => {
  const resBadDate = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Họp Test',
      scheduledAt: 'khong-phai-ngay',
      voiceUrl: 'https://discord.com/channels/123/456',
    },
  });
  assert.equal(resBadDate.status, 400);
  assert.equal(resBadDate.body.success, false);

  const resMissingDate = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Họp Test Thiếu Ngày',
      voiceUrl: 'https://discord.com/channels/123/456',
    },
  });
  assert.equal(resMissingDate.status, 400);
  assert.equal(resMissingDate.body.success, false);
});

test('C1.3: POST /api/changelogs với version rỗng hoặc thiếu trường bắt buộc -> 400 Bad Request', async () => {
  const resNoVersion = await request('/api/changelogs', {
    method: 'POST',
    token: adminToken,
    body: {
      version: '',
      title: 'Changelog Test',
      content: 'Nội dung cập nhật',
    },
  });
  assert.equal(resNoVersion.status, 400);
  assert.equal(resNoVersion.body.success, false);

  const resNoTitle = await request('/api/changelogs', {
    method: 'POST',
    token: adminToken,
    body: {
      version: 'v1.0.0',
      title: '',
      content: 'Nội dung cập nhật',
    },
  });
  assert.equal(resNoTitle.status, 400);
  assert.equal(resNoTitle.body.success, false);

  const resNoContent = await request('/api/changelogs', {
    method: 'POST',
    token: adminToken,
    body: {
      version: 'v1.0.0',
      title: 'Changelog Test',
      content: '',
    },
  });
  assert.equal(resNoContent.status, 400);
  assert.equal(resNoContent.body.success, false);
});

// ============================================================================
// 2. ADVERSARIAL MEETING ID: ĐIỂM DANH / BÁO VẮNG VỚI MEETINGID KHÔNG TỒN TẠI
// ============================================================================

test('C2.1: POST /api/meetings/bot/confirm với meetingId không tồn tại -> Cần 404 sạch sẽ', async () => {
  const nonExistentId = 'nonexistent_meeting_12345';
  const res = await request('/api/meetings/bot/confirm', {
    method: 'POST',
    botSecretHeader: correctBotSecret,
    body: {
      meetingId: nonExistentId,
      discordId: 'user-ghost-1',
      discordName: 'GhostUser',
    },
  });

  // Ghi nhận phản hồi thực tế
  console.log(`[C2.1 bot/confirm non-existent] HTTP status: ${res.status}, body:`, res.body);
  assert.equal(res.status, 404, `Kỳ vọng HTTP 404 khi meetingId không tồn tại nhưng thực tế trả về ${res.status}`);
  assert.equal(res.body.success, false);
});

test('C2.2: POST /api/meetings/bot/excuse với meetingId không tồn tại -> Cần 404 sạch sẽ', async () => {
  const nonExistentId = 'nonexistent_meeting_12345';
  const res = await request('/api/meetings/bot/excuse', {
    method: 'POST',
    botSecretHeader: correctBotSecret,
    body: {
      meetingId: nonExistentId,
      discordId: 'user-ghost-2',
      discordName: 'GhostUser2',
      excuseReason: 'Bận thi học kỳ',
    },
  });

  console.log(`[C2.2 bot/excuse non-existent] HTTP status: ${res.status}, body:`, res.body);
  assert.equal(res.status, 404, `Kỳ vọng HTTP 404 khi meetingId không tồn tại nhưng thực tế trả về ${res.status}`);
  assert.equal(res.body.success, false);
});

test('C2.3: POST /api/meetings/bot/checkin với meetingId không tồn tại -> Cần 404 sạch sẽ', async () => {
  const nonExistentId = 'nonexistent_meeting_12345';
  const res = await request('/api/meetings/bot/checkin', {
    method: 'POST',
    botSecretHeader: correctBotSecret,
    body: {
      meetingId: nonExistentId,
      discordId: 'user-ghost-3',
      discordName: 'GhostUser3',
    },
  });

  console.log(`[C2.3 bot/checkin non-existent] HTTP status: ${res.status}, body:`, res.body);
  assert.equal(res.status, 404, `Kỳ vọng HTTP 404 khi meetingId không tồn tại nhưng thực tế trả về ${res.status}`);
  assert.equal(res.body.success, false);
});

test('C2.4: POST /api/meetings/bot/finalize-penalties với meetingId không tồn tại -> 404', async () => {
  const nonExistentId = 'nonexistent_meeting_12345';
  const res = await request('/api/meetings/bot/finalize-penalties', {
    method: 'POST',
    botSecretHeader: correctBotSecret,
    body: {
      meetingId: nonExistentId,
    },
  });

  console.log(`[C2.4 bot/finalize-penalties non-existent] HTTP status: ${res.status}`);
  assert.equal(res.status, 404);
  assert.equal(res.body.success, false);
});

test('C2.5: POST /api/meetings/bot/update-message-ids với meetingId không tồn tại -> Cần 404 sạch sẽ', async () => {
  const nonExistentId = 'nonexistent_meeting_12345';
  const res = await request('/api/meetings/bot/update-message-ids', {
    method: 'POST',
    botSecretHeader: correctBotSecret,
    body: {
      meetingId: nonExistentId,
      remindMessageId: '123456789012345678',
    },
  });

  console.log(`[C2.5 bot/update-message-ids non-existent] HTTP status: ${res.status}, body:`, res.body);
  assert.equal(res.status, 404, `Kỳ vọng HTTP 404 khi meetingId không tồn tại nhưng thực tế trả về ${res.status}`);
  assert.equal(res.body.success, false);
});

// ============================================================================
// 3. ADVERSARIAL PENALTY LOGIC: VẮNG 1 LẦN, 2 LẦN, 3 LẦN TRONG THÁNG (100k, 100k, 500k)
// ============================================================================

test('C3: Tính phạt lũy tiến khi vắng 1 lần (100k), 2 lần (100k), 3 lần (500k) trong tháng', async () => {
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const discordUser = 'user-serial-absentee';

  // --- Cuộc họp 1: Vắng lần 1 ---
  const m1 = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Họp Số 1 Trong Tháng',
      scheduledAt: new Date(startOfMonth.getTime() + 10 * 3600 * 1000).toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: [discordUser],
      defaultPenalty: 100000,
      thirdPenalty: 500000,
    },
  });
  assert.equal(m1.status, 201);

  const fin1 = await request('/api/meetings/bot/finalize-penalties', {
    method: 'POST',
    botSecretHeader: correctBotSecret,
    body: { meetingId: m1.body.id },
  });
  assert.equal(fin1.status, 200);

  const detail1 = await request(`/api/meetings/${m1.body.id}`, { token: adminToken });
  const att1 = detail1.body.data.attendees.find((a) => a.discordId === discordUser);
  assert.equal(att1.status, 'ABSENT');
  assert.equal(att1.violationCountInMonth, 1, 'Lần vắng 1 phải có violationCountInMonth = 1');
  assert.equal(att1.penaltyAmount, 100000, 'Lần vắng 1 phải chịu phạt 100.000 VNĐ');

  // --- Cuộc họp 2: Vắng lần 2 ---
  const m2 = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Họp Số 2 Trong Tháng',
      scheduledAt: new Date(startOfMonth.getTime() + 20 * 3600 * 1000).toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: [discordUser],
      defaultPenalty: 100000,
      thirdPenalty: 500000,
    },
  });
  assert.equal(m2.status, 201);

  const fin2 = await request('/api/meetings/bot/finalize-penalties', {
    method: 'POST',
    botSecretHeader: correctBotSecret,
    body: { meetingId: m2.body.id },
  });
  assert.equal(fin2.status, 200);

  const detail2 = await request(`/api/meetings/${m2.body.id}`, { token: adminToken });
  const att2 = detail2.body.data.attendees.find((a) => a.discordId === discordUser);
  assert.equal(att2.status, 'ABSENT');
  assert.equal(att2.violationCountInMonth, 2, 'Lần vắng 2 phải có violationCountInMonth = 2');
  assert.equal(att2.penaltyAmount, 100000, 'Lần vắng 2 phải chịu phạt 100.000 VNĐ');

  // --- Cuộc họp 3: Vắng lần 3 ---
  const m3 = await request('/api/meetings', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Họp Số 3 Trong Tháng',
      scheduledAt: new Date(startOfMonth.getTime() + 30 * 3600 * 1000).toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: [discordUser],
      defaultPenalty: 100000,
      thirdPenalty: 500000,
    },
  });
  assert.equal(m3.status, 201);

  const fin3 = await request('/api/meetings/bot/finalize-penalties', {
    method: 'POST',
    botSecretHeader: correctBotSecret,
    body: { meetingId: m3.body.id },
  });
  assert.equal(fin3.status, 200);

  const detail3 = await request(`/api/meetings/${m3.body.id}`, { token: adminToken });
  const att3 = detail3.body.data.attendees.find((a) => a.discordId === discordUser);
  assert.equal(att3.status, 'ABSENT');
  assert.equal(att3.violationCountInMonth, 3, 'Lần vắng 3 phải có violationCountInMonth = 3');
  assert.equal(att3.penaltyAmount, 500000, 'Lần vắng 3 phải chịu phạt 500.000 VNĐ');

  // --- Thống kê tháng ---
  const statsRes = await request('/api/meetings/stats/penalties', { token: adminToken });
  assert.equal(statsRes.status, 200);
  const userStat = statsRes.body.data.users.find((u) => u.discordId === discordUser);
  assert.ok(userStat);
  assert.equal(userStat.totalPenalty, 700000, 'Tổng tiền phạt của user sau 3 lần vắng phải là 100k + 100k + 500k = 700.000 VNĐ');
  assert.equal(userStat.violationCount, 3);
});

// ============================================================================
// 4. ADVERSARIAL AUTH: BOT ENDPOINTS VỚI SECRET SAI HOẶC THIẾU TOKEN
// ============================================================================

test('C4.1: Gọi bot endpoint không có header xác thực -> 401', async () => {
  const res = await request('/api/meetings/bot/confirm', {
    method: 'POST',
    body: {
      meetingId: 'some-meeting-id',
      discordId: 'user-unauth',
    },
  });

  assert.equal(res.status, 401, `Mong muốn 401 khi không có secret nhưng nhận ${res.status}`);
  assert.equal(res.body.success, false);
});

test('C4.2: Gọi bot endpoint với secret sai -> 401 bị từ chối', async () => {
  const endpoints = [
    { path: '/api/meetings/bot/confirm', body: { meetingId: 'm1', discordId: 'u1' } },
    { path: '/api/meetings/bot/checkin', body: { meetingId: 'm1', discordId: 'u1' } },
    { path: '/api/meetings/bot/excuse', body: { meetingId: 'm1', discordId: 'u1', excuseReason: 'bận' } },
    { path: '/api/meetings/bot/finalize-penalties', body: { meetingId: 'm1' } },
    { path: '/api/meetings/bot/update-message-ids', body: { meetingId: 'm1' } },
  ];

  for (const ep of endpoints) {
    const res = await request(ep.path, {
      method: 'POST',
      botSecretHeader: wrongBotSecret,
      body: ep.body,
    });
    assert.equal(res.status, 401, `Mong muốn 401 tại ${ep.path} khi sai bot secret nhưng nhận ${res.status}`);
    assert.equal(res.body.success, false);
  }
});
