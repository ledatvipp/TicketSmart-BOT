import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const adminId = '100000000000000001';
const botSecret = 'test-meetings-api-bot-secret';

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
  tempDir = await mkdtemp(join(tmpdir(), 'meetings-api-test-'));
  databasePath = join(tempDir, 'meetings.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'meetings-api-jwt-test-secret-32-chars-long';
  process.env.BOT_API_SECRET = botSecret;
  process.env.NODE_ENV = 'test';
  Object.assign(process.env, { GUILD_ID: '', MINIMAX_API_KEY: '', OPENROUTER_API_KEY: '', BOT_TOKEN: '', API_URL: 'http://127.0.0.1:1' });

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

  app = express();
  app.use(express.json());
  app.use('/api/meetings', meetingsRouter);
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

beforeEach(async () => {
  await db.meetingAttendee.deleteMany();
  await db.meeting.deleteMany();
});

// ============================================================================
// TESTS: MEETINGS REST API
// ============================================================================

test('POST /api/meetings: Tạo cuộc họp mới thành công kèm danh sách MeetingAttendee PENDING', async () => {
  const scheduledAt = new Date(Date.now() + 3600 * 1000).toISOString();
  const res = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp kỹ thuật định kỳ',
      description: 'Đánh giá chất lượng và tiến độ tính năng',
      scheduledAt,
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-101', 'user-102', 'user-103'],
      defaultPenalty: 100000,
      thirdPenalty: 500000,
    },
  });

  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.ok(res.body.id);
  assert.equal(res.body.data.title, 'Họp kỹ thuật định kỳ');
  assert.equal(res.body.data.status, 'SCHEDULED');
  assert.equal(res.body.data.attendees.length, 3);

  const pendingAttendees = res.body.data.attendees.filter((a) => a.status === 'PENDING');
  assert.equal(pendingAttendees.length, 3);
});

test('GET /api/meetings: Lấy danh sách cuộc họp có phân trang và lọc status', async () => {
  // Tạo 2 cuộc họp
  await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp A',
      scheduledAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-1'],
    },
  });
  await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp B',
      scheduledAt: new Date(Date.now() + 7200 * 1000).toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-2'],
    },
  });

  const resAll = await request('/api/meetings?page=1&limit=10');
  assert.equal(resAll.status, 200);
  assert.equal(resAll.body.success, true);
  assert.equal(resAll.body.data.length, 2);
  assert.equal(resAll.body.pagination.total, 2);

  const resFiltered = await request('/api/meetings?status=COMPLETED');
  assert.equal(resFiltered.status, 200);
  assert.equal(resFiltered.body.data.length, 0);
});

test('GET /api/meetings/:id: Chi tiết cuộc họp và xử lý khi không tìm thấy (404)', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Chi Tiết',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-det-1'],
    },
  });

  const resDetail = await request(`/api/meetings/${created.body.id}`);
  assert.equal(resDetail.status, 200);
  assert.equal(resDetail.body.data.id, created.body.id);
  assert.equal(resDetail.body.data.attendees.length, 1);

  const resNotFound = await request('/api/meetings/non_existent_cuid_999');
  assert.equal(resNotFound.status, 404);
  assert.equal(resNotFound.body.success, false);
});

test('PUT /api/meetings/:id: Cập nhật thông tin cuộc họp', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Cũ',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-1'],
    },
  });

  const resUpdate = await request(`/api/meetings/${created.body.id}`, {
    method: 'PUT',
    body: {
      title: 'Họp Đã Đổi Tên',
      notes: 'Đã cập nhật tài liệu chuẩn bị',
    },
  });

  assert.equal(resUpdate.status, 200);
  assert.equal(resUpdate.body.data.title, 'Họp Đã Đổi Tên');
  assert.equal(resUpdate.body.data.notes, 'Đã cập nhật tài liệu chuẩn bị');
});

test('DELETE /api/meetings/:id: Xóa cuộc họp và cascade delete các attendee', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Sắp Xóa',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-del-1', 'user-del-2'],
    },
  });

  const attendeeCountBefore = await db.meetingAttendee.count({ where: { meetingId: created.body.id } });
  assert.equal(attendeeCountBefore, 2);

  const resDelete = await request(`/api/meetings/${created.body.id}`, { method: 'DELETE' });
  assert.equal(resDelete.status, 200);
  assert.equal(resDelete.body.success, true);

  const attendeeCountAfter = await db.meetingAttendee.count({ where: { meetingId: created.body.id } });
  assert.equal(attendeeCountAfter, 0);
});

test('PATCH /api/meetings/:id/attendees/:discordId: Admin điều chỉnh thủ công người tham gia', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Xét Miễn Phạt',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-p-1'],
    },
  });

  const resPatch = await request(`/api/meetings/${created.body.id}/attendees/user-p-1`, {
    method: 'PATCH',
    body: {
      status: 'EXCUSED',
      penaltyAmount: 0,
      adminNote: 'Admin miễn phạt do sự cố mạng toàn khu vực',
      excuseReason: 'Mất kết nối Internet',
    },
  });

  assert.equal(resPatch.status, 200);
  assert.equal(resPatch.body.data.status, 'EXCUSED');
  assert.equal(resPatch.body.data.penaltyAmount, 0);
  assert.equal(resPatch.body.data.adminNote, 'Admin miễn phạt do sự cố mạng toàn khu vực');
});

// ============================================================================
// TESTS: BOT ENDPOINTS (botOrAuth)
// ============================================================================

test('POST /api/meetings/bot/confirm: Xác nhận có thể họp qua bot header secret', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Bot Confirm',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-bot-1'],
    },
  });

  const resConfirm = await request('/api/meetings/bot/confirm', {
    method: 'POST',
    bot: true,
    token: null,
    body: {
      meetingId: created.body.id,
      discordId: 'user-bot-1',
      discordName: 'BotUser1',
    },
  });

  assert.equal(resConfirm.status, 200);
  assert.equal(resConfirm.body.data.status, 'CONFIRMED');
  assert.equal(resConfirm.body.data.discordName, 'BotUser1');
});

test('POST /api/meetings/bot/excuse: Báo vắng qua Modal Discord kèm lý do', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Bot Excuse',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-bot-2'],
    },
  });

  const resExcuse = await request('/api/meetings/bot/excuse', {
    method: 'POST',
    bot: true,
    token: null,
    body: {
      meetingId: created.body.id,
      discordId: 'user-bot-2',
      discordName: 'BotUser2',
      excuseReason: 'Bận thi học kỳ tại trường',
    },
  });

  assert.equal(resExcuse.status, 200);
  assert.equal(resExcuse.body.data.status, 'EXCUSED');
  assert.equal(resExcuse.body.data.excuseReason, 'Bận thi học kỳ tại trường');
  assert.ok(resExcuse.body.data.excusedAt);
});

test('POST /api/meetings/bot/checkin: Điểm danh vào voice thành công', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Bot Checkin',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-bot-3'],
    },
  });

  const resCheckin = await request('/api/meetings/bot/checkin', {
    method: 'POST',
    bot: true,
    token: null,
    body: {
      meetingId: created.body.id,
      discordId: 'user-bot-3',
      discordName: 'BotUser3',
    },
  });

  assert.equal(resCheckin.status, 200);
  assert.equal(resCheckin.body.data.status, 'ATTENDED');
  assert.ok(resCheckin.body.data.checkedInAt);
});

test('POST /api/meetings/bot/finalize-penalties: Đánh dấu ABSENT và tính phạt lũy tiến', async () => {
  const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);

  // Tạo 2 vi phạm ABSENT trước đó cho user-violator trong cùng tháng
  for (let i = 1; i <= 2; i++) {
    await db.meeting.create({
      data: {
        title: `Họp Cũ ${i}`,
        scheduledAt: new Date(startOfMonth.getTime() + i * 3600 * 1000),
        voiceUrl: 'https://discord.com/channels/123/456',
        creatorId: adminId,
        creatorName: 'Admin',
        attendees: {
          create: [{ discordId: 'user-violator', status: 'ABSENT', penaltyAmount: 100000 }],
        },
      },
    });
  }

  // Tạo cuộc họp mới có 3 người: 1 người ATTENDED, 1 người vắng lần 1, 1 người vắng lần 3 (user-violator)
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Finalize Penalty',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-attended', 'user-first-absent', 'user-violator'],
      defaultPenalty: 100000,
      thirdPenalty: 500000,
    },
  });

  // User 1 điểm danh
  await request('/api/meetings/bot/checkin', {
    method: 'POST',
    bot: true,
    token: null,
    body: {
      meetingId: created.body.id,
      discordId: 'user-attended',
    },
  });

  // Bot gọi finalize penalties sau giờ G + 5 phút
  const resFinalize = await request('/api/meetings/bot/finalize-penalties', {
    method: 'POST',
    bot: true,
    token: null,
    body: {
      meetingId: created.body.id,
    },
  });

  assert.equal(resFinalize.status, 200);
  assert.equal(resFinalize.body.data.penalizedCount, 2);

  const detail = await request(`/api/meetings/${created.body.id}`);
  const attAttended = detail.body.data.attendees.find((a) => a.discordId === 'user-attended');
  const attFirst = detail.body.data.attendees.find((a) => a.discordId === 'user-first-absent');
  const attThird = detail.body.data.attendees.find((a) => a.discordId === 'user-violator');

  assert.equal(attAttended.status, 'ATTENDED');
  assert.equal(attAttended.penaltyAmount, 0);

  assert.equal(attFirst.status, 'ABSENT');
  assert.equal(attFirst.penaltyAmount, 100000);
  assert.equal(attFirst.violationCountInMonth, 1);

  assert.equal(attThird.status, 'ABSENT');
  assert.equal(attThird.penaltyAmount, 500000);
  assert.equal(attThird.violationCountInMonth, 3);
});

test('POST /api/meetings/bot/update-message-ids: Cập nhật Message IDs của Discord Embed', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Update Msg IDs',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-1'],
    },
  });

  const resUpdateMsgs = await request('/api/meetings/bot/update-message-ids', {
    method: 'POST',
    bot: true,
    token: null,
    body: {
      meetingId: created.body.id,
      remindMessageId: '123456789012345678',
      checkinMessageId: '987654321098765432',
      remindDmSent: true,
      status: 'REMINDED',
    },
  });

  assert.equal(resUpdateMsgs.status, 200);
  assert.equal(resUpdateMsgs.body.data.remindMessageId, '123456789012345678');
  assert.equal(resUpdateMsgs.body.data.checkinMessageId, '987654321098765432');
  assert.equal(resUpdateMsgs.body.data.remindDmSent, true);
  assert.equal(resUpdateMsgs.body.data.status, 'REMINDED');
});

// ============================================================================
// TESTS: STATS & AI SUMMARIZE
// ============================================================================

test('GET /api/meetings/stats/penalties: Thống kê tổng phạt và vi phạm trong tháng', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Stats Pen',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['u-stat-1', 'u-stat-2'],
    },
  });

  await request('/api/meetings/bot/finalize-penalties', {
    method: 'POST',
    bot: true,
    token: null,
    body: { meetingId: created.body.id },
  });

  const resStats = await request('/api/meetings/stats/penalties');
  assert.equal(resStats.status, 200);
  assert.equal(resStats.body.success, true);
  assert.ok(resStats.body.data.totalPenalty >= 200000);
  assert.ok(resStats.body.data.totalViolations >= 2);
  assert.ok(Array.isArray(resStats.body.data.users));
});

test('POST /api/meetings/:id/summarize-ai: Tóm tắt cuộc họp bằng AI (kèm fallback có cấu trúc)', async () => {
  const created = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp Tổng Kết Sprint AI',
      description: 'Đánh giá tính năng mới và phân bổ công việc',
      notes: 'Team cần tập trung tối ưu hiệu năng',
      scheduledAt: new Date().toISOString(),
      voiceUrl: 'https://discord.com/channels/123/456',
      requiredUserIds: ['user-ai-1'],
    },
  });

  const resAi = await request(`/api/meetings/${created.body.id}/summarize-ai`, {
    method: 'POST',
  });

  assert.equal(resAi.status, 200);
  assert.equal(resAi.body.success, true);
  assert.ok(resAi.body.data.aiSummary);
  assert.match(resAi.body.data.aiSummary, /Biên Bản|Họp Tổng Kết Sprint AI/i);
});
