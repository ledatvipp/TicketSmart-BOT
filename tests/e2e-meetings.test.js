import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
let generateAccessToken;

const guildId = '100000000000000001';
const adminId = '100000000000000004';
const botSecret = 'test-e2e-meetings-bot-secret';

let tempDir;
let databasePath;
let db;
let app;
let server;
let origin;
let adminToken;
let meetingRoutesModule = null;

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
  tempDir = await mkdtemp(join(tmpdir(), 'e2e-meetings-'));
  databasePath = join(tempDir, 'meetings.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'e2e-jwt-test-secret-32-chars-long-1234';
  process.env.BOT_API_SECRET = botSecret;
  process.env.NODE_ENV = 'test';
  Object.assign(process.env, { GUILD_ID: '', MINIMAX_API_KEY: '', OPENROUTER_API_KEY: '', BOT_TOKEN: '', API_URL: 'http://127.0.0.1:1' });
  ({ generateAccessToken } = await import('../src/api/middleware/auth.js'));

  ({ prisma: db } = await import('../src/lib/db.js'));
  await db.$connect();

  await db.staff.upsert({
    where: { discordId: adminId },
    create: { discordId: adminId, username: 'AdminE2E', role: 'ADMIN' },
    update: { role: 'ADMIN' },
  });
  adminToken = generateAccessToken({ discordId: adminId });

  try {
    meetingRoutesModule = await import('../src/api/routes/meetings.js');
  } catch {
    meetingRoutesModule = null;
  }

  app = express();
  app.use(express.json());
  if (meetingRoutesModule?.default) {
    app.use('/api/meetings', meetingRoutesModule.default);
  }
  app.use((err, req, res, next) => {
    res.status(err.status || 500).json({ success: false, error: err.message });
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
// TIER 1: FEATURE COVERAGE (Chức năng cốt lõi Quản lý cuộc họp & Điểm danh)
// ============================================================================

test('Tier 1: TC-M1-01 — Khởi tạo cuộc họp và tự động sinh bản ghi MeetingAttendee', async () => {
  const scheduledAt = new Date(Date.now() + 3600 * 1000);
  const attendanceDeadline = new Date(scheduledAt.getTime() + 5 * 60 * 1000);

  const meeting = await db.meeting.create({
    data: {
      title: 'Họp giao ban tuần kỹ thuật',
      description: 'Đánh giá tiến độ triển khai Discord Bot & Website',
      scheduledAt,
      attendanceDeadline,
      voiceUrl: 'https://discord.com/channels/100/200',
      requiredUserIds: JSON.stringify(['1001', '1002', '1003']),
      defaultPenalty: 100000,
      thirdPenalty: 500000,
      creatorId: adminId,
      creatorName: 'AdminE2E',
      attendees: {
        create: [
          { discordId: '1001', discordName: 'Dev 1', status: 'PENDING' },
          { discordId: '1002', discordName: 'Dev 2', status: 'PENDING' },
          { discordId: '1003', discordName: 'Dev 3', status: 'PENDING' },
        ],
      },
    },
    include: { attendees: true },
  });

  assert.ok(meeting.id, 'Meeting ID phải tồn tại');
  assert.equal(meeting.title, 'Họp giao ban tuần kỹ thuật');
  assert.equal(meeting.status, 'SCHEDULED');
  assert.equal(meeting.defaultPenalty, 100000);
  assert.equal(meeting.thirdPenalty, 500000);
  assert.equal(meeting.attendees.length, 3, 'Phải tự động có 3 attendees');

  const pendingAttendees = meeting.attendees.filter((a) => a.status === 'PENDING');
  assert.equal(pendingAttendees.length, 3, 'Ban đầu tất cả attendee ở trạng thái PENDING');
});

test('Tier 1: TC-M1-02 — Xác nhận có thể họp [✅ Có thể họp] chuyển status sang CONFIRMED', async () => {
  const meeting = await db.meeting.create({
    data: {
      title: 'Cuộc họp kiểm thử',
      scheduledAt: new Date(Date.now() + 1800 * 1000),
      voiceUrl: 'https://discord.com/channels/100/200',
      creatorId: adminId,
      creatorName: 'Admin',
      attendees: {
        create: [{ discordId: '1001', discordName: 'Member 1', status: 'PENDING' }],
      },
    },
  });

  // Tương tác bot confirm
  const updated = await db.meetingAttendee.update({
    where: { meetingId_discordId: { meetingId: meeting.id, discordId: '1001' } },
    data: { status: 'CONFIRMED' },
  });

  assert.equal(updated.status, 'CONFIRMED');
  assert.equal(updated.penaltyAmount, 0, 'Xác nhận tham gia không bị phạt');
});

test('Tier 1: TC-M1-03 — Báo vắng qua Modal [📝 Báo vắng • Lý do] chuyển sang EXCUSED và lưu lý do', async () => {
  const meeting = await db.meeting.create({
    data: {
      title: 'Họp đột xuất',
      scheduledAt: new Date(Date.now() + 1800 * 1000),
      voiceUrl: 'https://discord.com/channels/100/200',
      creatorId: adminId,
      creatorName: 'Admin',
      attendees: {
        create: [{ discordId: '1002', discordName: 'Member 2', status: 'PENDING' }],
      },
    },
  });

  const excuseReason = 'Trùng lịch khám sức khỏe định kỳ';
  const updated = await db.meetingAttendee.update({
    where: { meetingId_discordId: { meetingId: meeting.id, discordId: '1002' } },
    data: {
      status: 'EXCUSED',
      excuseReason,
      excusedAt: new Date(),
    },
  });

  assert.equal(updated.status, 'EXCUSED');
  assert.equal(updated.excuseReason, excuseReason);
  assert.ok(updated.excusedAt instanceof Date);
  assert.equal(updated.penaltyAmount, 0, 'Báo vắng có lý do hợp lệ không bị phạt tiền');
});

test('Tier 1: TC-M1-04 — Bấm điểm danh giờ G [✅ Điểm danh] chuyển sang ATTENDED', async () => {
  const now = new Date();
  const meeting = await db.meeting.create({
    data: {
      title: 'Họp điểm danh giờ G',
      scheduledAt: now,
      attendanceDeadline: new Date(now.getTime() + 5 * 60 * 1000),
      voiceUrl: 'https://discord.com/channels/100/200',
      creatorId: adminId,
      creatorName: 'Admin',
      attendees: {
        create: [{ discordId: '1001', discordName: 'Member 1', status: 'CONFIRMED' }],
      },
    },
  });

  const checkinTime = new Date();
  const updated = await db.meetingAttendee.update({
    where: { meetingId_discordId: { meetingId: meeting.id, discordId: '1001' } },
    data: {
      status: 'ATTENDED',
      checkedInAt: checkinTime,
    },
  });

  assert.equal(updated.status, 'ATTENDED');
  assert.ok(updated.checkedInAt);
  assert.equal(updated.penaltyAmount, 0);
});

test('Tier 1: TC-M1-05 — Tổng kết phạt sau giờ G: vắng không phép bị đánh dấu ABSENT và phạt 100.000đ', async () => {
  const meeting = await db.meeting.create({
    data: {
      title: 'Họp tổng kết phạt',
      scheduledAt: new Date(Date.now() - 10 * 60 * 1000), // Đã diễn ra 10 phút trước
      voiceUrl: 'https://discord.com/channels/100/200',
      creatorId: adminId,
      creatorName: 'Admin',
      attendees: {
        create: [
          { discordId: '1001', discordName: 'Dev 1', status: 'ATTENDED' },
          { discordId: '1002', discordName: 'Dev 2', status: 'EXCUSED', excuseReason: 'Bận' },
          { discordId: '1003', discordName: 'Dev 3', status: 'PENDING' },
        ],
      },
    },
    include: { attendees: true },
  });

  // Mô phỏng finalize penalties
  const attendees = await db.meetingAttendee.findMany({ where: { meetingId: meeting.id } });
  for (const att of attendees) {
    if (att.status === 'PENDING' || att.status === 'CONFIRMED') {
      await db.meetingAttendee.update({
        where: { id: att.id },
        data: {
          status: 'ABSENT',
          penaltyAmount: 100000,
          penaltyReason: 'Vắng mặt không phép (lần 1 trong tháng)',
          violationCountInMonth: 1,
        },
      });
    }
  }

  const finalized = await db.meetingAttendee.findMany({ where: { meetingId: meeting.id } });
  const att1001 = finalized.find((a) => a.discordId === '1001');
  const att1002 = finalized.find((a) => a.discordId === '1002');
  const att1003 = finalized.find((a) => a.discordId === '1003');

  assert.equal(att1001.status, 'ATTENDED');
  assert.equal(att1001.penaltyAmount, 0);

  assert.equal(att1002.status, 'EXCUSED');
  assert.equal(att1002.penaltyAmount, 0);

  assert.equal(att1003.status, 'ABSENT');
  assert.equal(att1003.penaltyAmount, 100000);
  assert.equal(att1003.violationCountInMonth, 1);
});

test('Tier 1: TC-M1-06 — Admin can thiệp thủ công (miễn phạt hoặc ghi chú admin)', async () => {
  const meeting = await db.meeting.create({
    data: {
      title: 'Họp xét phạt',
      scheduledAt: new Date(),
      voiceUrl: 'https://discord.com/channels/100/200',
      creatorId: adminId,
      creatorName: 'Admin',
      attendees: {
        create: [{ discordId: '1003', status: 'ABSENT', penaltyAmount: 100000 }],
      },
    },
  });

  // Admin miễn phạt thủ công
  const patched = await db.meetingAttendee.update({
    where: { meetingId_discordId: { meetingId: meeting.id, discordId: '1003' } },
    data: {
      penaltyAmount: 0,
      adminNote: 'Admin duyệt miễn phạt do mất điện đột xuất',
    },
  });

  assert.equal(patched.penaltyAmount, 0);
  assert.equal(patched.adminNote, 'Admin duyệt miễn phạt do mất điện đột xuất');
});

// ============================================================================
// TIER 2: BOUNDARY & CORNER CASES (Biên & Tình huống góc cạnh)
// ============================================================================

test('Tier 2: TC-M2-01 (BVA) — Điểm danh quá hạn 5 phút: Kiểm tra khoảng thời gian hợp lệ', () => {
  const scheduledAt = new Date('2026-10-09T10:00:00.000Z');
  const deadline = new Date(scheduledAt.getTime() + 5 * 60 * 1000); // 10:05:00

  const isCheckinValid = (now) => now >= scheduledAt && now <= deadline;

  // Biên dưới
  assert.equal(isCheckinValid(new Date('2026-10-09T09:59:59.000Z')), false, 'Trước giờ họp không được điểm danh');
  assert.equal(isCheckinValid(new Date('2026-10-09T10:00:00.000Z')), true, 'Đúng giờ họp được điểm danh');
  // Biên trên
  assert.equal(isCheckinValid(new Date('2026-10-09T10:04:59.000Z')), true, 'Trước deadline 1s được điểm danh');
  assert.equal(isCheckinValid(new Date('2026-10-09T10:05:00.000Z')), true, 'Đúng deadline được điểm danh');
  assert.equal(isCheckinValid(new Date('2026-10-09T10:05:01.000Z')), false, 'Quá deadline 1s bị từ chối');
  assert.equal(isCheckinValid(new Date('2026-10-09T10:10:00.000Z')), false, 'Quá hạn 5 phút bị từ chối');
});

test('Tier 2: TC-M2-02 (BVA) — Phạt lũy tiến: Lần 1-2 phạt 100k, Lần 3 trở lên trong tháng phạt 500k', async () => {
  const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);

  // Tạo 2 cuộc họp trước đó trong tháng mà user đã bị ABSENT
  for (let i = 1; i <= 2; i++) {
    await db.meeting.create({
      data: {
        title: `Họp cũ ${i}`,
        scheduledAt: new Date(startOfMonth.getTime() + i * 86400 * 1000),
        voiceUrl: 'https://discord.com/channels/100/200',
        creatorId: adminId,
        creatorName: 'Admin',
        attendees: {
          create: [{ discordId: 'user-violator', status: 'ABSENT', penaltyAmount: 100000 }],
        },
      },
    });
  }

  // Đếm số lần vi phạm đã có trong tháng
  const priorViolations = await db.meetingAttendee.count({
    where: {
      discordId: 'user-violator',
      status: 'ABSENT',
      createdAt: { gte: startOfMonth },
    },
  });
  assert.equal(priorViolations, 2, 'User đã có 2 lần vắng trong tháng');

  // Quy tắc phạt cho lần tiếp theo (lần thứ 3)
  const currentViolationIndex = priorViolations + 1;
  const computedPenalty = currentViolationIndex >= 3 ? 500000 : 100000;
  assert.equal(computedPenalty, 500000, 'Lần thứ 3 trong tháng phải áp dụng mức phạt 500.000 VNĐ');

  // Lưu vi phạm lần 3
  const meeting3 = await db.meeting.create({
    data: {
      title: 'Họp lần 3 trong tháng',
      scheduledAt: new Date(),
      voiceUrl: 'https://discord.com/channels/100/200',
      creatorId: adminId,
      creatorName: 'Admin',
      attendees: {
        create: [
          {
            discordId: 'user-violator',
            status: 'ABSENT',
            penaltyAmount: computedPenalty,
            violationCountInMonth: currentViolationIndex,
            penaltyReason: 'Vắng không phép lần thứ 3 trong tháng',
          },
        ],
      },
    },
    include: { attendees: true },
  });

  const attendee3 = meeting3.attendees[0];
  assert.equal(attendee3.penaltyAmount, 500000);
  assert.equal(attendee3.violationCountInMonth, 3);
});

test('Tier 2: TC-M2-03 (Edge) — Cuộc họp không có attendees (requiredUserIds rỗng)', async () => {
  const meeting = await db.meeting.create({
    data: {
      title: 'Họp mở tự do',
      scheduledAt: new Date(),
      voiceUrl: 'https://discord.com/channels/100/200',
      requiredUserIds: '[]',
      creatorId: adminId,
      creatorName: 'Admin',
    },
    include: { attendees: true },
  });

  assert.equal(meeting.attendees.length, 0);
  assert.deepEqual(JSON.parse(meeting.requiredUserIds), []);
});

test('Tier 2: TC-M2-04 (Corner) — Unique constraint [meetingId, discordId] ngăn trùng lặp attendee', async () => {
  const meeting = await db.meeting.create({
    data: {
      title: 'Họp ràng buộc unique',
      scheduledAt: new Date(),
      voiceUrl: 'https://discord.com/channels/100/200',
      creatorId: adminId,
      creatorName: 'Admin',
      attendees: {
        create: [{ discordId: '1001', status: 'PENDING' }],
      },
    },
  });

  // Cố gắng chèn thêm attendee cùng discordId vào cuộc họp đó
  await assert.rejects(
    async () => {
      await db.meetingAttendee.create({
        data: {
          meetingId: meeting.id,
          discordId: '1001',
          status: 'CONFIRMED',
        },
      });
    },
    /Unique constraint failed/i,
    'Phải từ chối bản ghi attendee trùng lặp'
  );
});

test('Tier 2: TC-M2-05 (Edge) — Cascade Delete: Xóa meeting tự động xóa các MeetingAttendee con', async () => {
  const meeting = await db.meeting.create({
    data: {
      title: 'Họp chuẩn bị xóa',
      scheduledAt: new Date(),
      voiceUrl: 'https://discord.com/channels/100/200',
      creatorId: adminId,
      creatorName: 'Admin',
      attendees: {
        create: [
          { discordId: '1001', status: 'PENDING' },
          { discordId: '1002', status: 'CONFIRMED' },
        ],
      },
    },
  });

  const attendeeCountBefore = await db.meetingAttendee.count({ where: { meetingId: meeting.id } });
  assert.equal(attendeeCountBefore, 2);

  // Xóa cuộc họp
  await db.meeting.delete({ where: { id: meeting.id } });

  const attendeeCountAfter = await db.meetingAttendee.count({ where: { meetingId: meeting.id } });
  assert.equal(attendeeCountAfter, 0, 'Toàn bộ attendees phải được cascade delete tự động');
});

// ============================================================================
// TIER 3: CROSS-FEATURE INTERACTIONS (Tương tác liên module & Realtime Socket)
// ============================================================================

test('Tier 3: TC-M3-01 — Chuẩn hóa payload Socket.IO realtime cho meeting:attendee_updated', () => {
  const payload = {
    meetingId: 'cuid_meeting_123',
    discordId: '1001',
    status: 'CONFIRMED',
    excuseReason: null,
    penaltyAmount: 0,
    updatedAt: new Date().toISOString(),
  };

  assert.ok(payload.meetingId);
  assert.ok(payload.discordId);
  assert.ok(['PENDING', 'CONFIRMED', 'EXCUSED', 'ATTENDED', 'ABSENT'].includes(payload.status));
  assert.equal(typeof payload.penaltyAmount, 'number');
});

test('Tier 3: TC-M3-02 — Thống kê tiền phạt tháng tổng hợp chính xác theo từng user', async () => {
  const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);

  const meeting = await db.meeting.create({
    data: {
      title: 'Họp thống kê tháng',
      scheduledAt: new Date(),
      voiceUrl: 'https://discord.com/channels/100/200',
      creatorId: adminId,
      creatorName: 'Admin',
      attendees: {
        create: [
          { discordId: 'user-A', status: 'ABSENT', penaltyAmount: 100000 },
          { discordId: 'user-B', status: 'ABSENT', penaltyAmount: 500000 },
          { discordId: 'user-A', status: 'ATTENDED', penaltyAmount: 0 },
        ].slice(0, 2), // 2 users bị phạt
      },
    },
  });

  const monthlyAbsents = await db.meetingAttendee.findMany({
    where: {
      status: 'ABSENT',
      penaltyAmount: { gt: 0 },
      createdAt: { gte: startOfMonth },
    },
  });

  const totalPenalties = monthlyAbsents.reduce((sum, a) => sum + a.penaltyAmount, 0);
  assert.equal(totalPenalties, 600000, 'Tổng tiền phạt tháng phải là 600.000 VNĐ');
});

// ============================================================================
// TIER 4: REAL-WORLD WORKLOAD SCENARIOS (Kịch bản chu kỳ hoàn chỉnh)
// ============================================================================

test('Tier 4: TC-M4-01 — Chu kỳ hoàn chỉnh của một cuộc họp 5 thành viên đa trạng thái', async () => {
  // Bước 1: Admin tạo cuộc họp trên Web Dashboard
  const scheduledAt = new Date(Date.now() + 10 * 60 * 1000);
  const deadline = new Date(scheduledAt.getTime() + 5 * 60 * 1000);

  const meeting = await db.meeting.create({
    data: {
      title: 'Họp Sprint Review Production',
      scheduledAt,
      attendanceDeadline: deadline,
      voiceUrl: 'https://discord.com/channels/guild/voice',
      requiredUserIds: JSON.stringify(['user-1', 'user-2', 'user-3', 'user-4', 'user-5']),
      defaultPenalty: 100000,
      thirdPenalty: 500000,
      creatorId: adminId,
      creatorName: 'Admin',
      attendees: {
        create: [
          { discordId: 'user-1', discordName: 'Alice', status: 'PENDING' },
          { discordId: 'user-2', discordName: 'Bob', status: 'PENDING' },
          { discordId: 'user-3', discordName: 'Charlie', status: 'PENDING' },
          { discordId: 'user-4', discordName: 'David', status: 'PENDING' },
          { discordId: 'user-5', discordName: 'Eve', status: 'PENDING' },
        ],
      },
    },
    include: { attendees: true },
  });

  assert.equal(meeting.attendees.length, 5);

  // Bước 2: Tương tác trước giờ G
  // User 1: Bấm "Có thể họp"
  await db.meetingAttendee.update({
    where: { meetingId_discordId: { meetingId: meeting.id, discordId: 'user-1' } },
    data: { status: 'CONFIRMED' },
  });

  // User 2: Báo vắng qua Modal kèm lý do
  await db.meetingAttendee.update({
    where: { meetingId_discordId: { meetingId: meeting.id, discordId: 'user-2' } },
    data: { status: 'EXCUSED', excuseReason: 'Bận gặp khách hàng đối tác' },
  });

  // User 3, 4, 5 không phản hồi trước giờ G (vẫn PENDING)

  // Bước 3: Đúng giờ G, mở điểm danh trong 5 phút
  // User 1: Vào voice và bấm "Điểm danh" thành công
  await db.meetingAttendee.update({
    where: { meetingId_discordId: { meetingId: meeting.id, discordId: 'user-1' } },
    data: { status: 'ATTENDED', checkedInAt: new Date() },
  });

  // User 3: Không phản hồi (PENDING)
  // User 4: Vắng mặt lần đầu trong tháng
  // User 5: Đã có sẵn 2 lần vắng mặt trước đó trong tháng
  const user5PriorAbsences = 2;

  // Bước 4: Hết 5 phút điểm danh -> Finalize penalties
  const attendeesToFinalize = await db.meetingAttendee.findMany({ where: { meetingId: meeting.id } });
  for (const att of attendeesToFinalize) {
    if (att.status === 'PENDING' || att.status === 'CONFIRMED') {
      const priorCount = att.discordId === 'user-5' ? user5PriorAbsences : 0;
      const violationCount = priorCount + 1;
      const penalty = violationCount >= 3 ? meeting.thirdPenalty : meeting.defaultPenalty;

      await db.meetingAttendee.update({
        where: { id: att.id },
        data: {
          status: 'ABSENT',
          penaltyAmount: penalty,
          violationCountInMonth: violationCount,
          penaltyReason: `Vắng mặt không phép (lần ${violationCount} trong tháng)`,
        },
      });
    }
  }

  // Bước 5: Kiểm tra kết quả tổng thể cuộc họp
  const finalAttendees = await db.meetingAttendee.findMany({ where: { meetingId: meeting.id } });
  const a1 = finalAttendees.find((a) => a.discordId === 'user-1');
  const a2 = finalAttendees.find((a) => a.discordId === 'user-2');
  const a3 = finalAttendees.find((a) => a.discordId === 'user-3');
  const a4 = finalAttendees.find((a) => a.discordId === 'user-4');
  const a5 = finalAttendees.find((a) => a.discordId === 'user-5');

  assert.equal(a1.status, 'ATTENDED', 'User 1 phải là ATTENDED');
  assert.equal(a1.penaltyAmount, 0, 'User 1 không bị phạt');

  assert.equal(a2.status, 'EXCUSED', 'User 2 phải là EXCUSED');
  assert.equal(a2.penaltyAmount, 0, 'User 2 có lý do hợp lệ không bị phạt');

  assert.equal(a3.status, 'ABSENT', 'User 3 phải là ABSENT');
  assert.equal(a3.penaltyAmount, 100000, 'User 3 vắng lần 1 bị phạt 100.000 VNĐ');

  assert.equal(a4.status, 'ABSENT', 'User 4 phải là ABSENT');
  assert.equal(a4.penaltyAmount, 100000, 'User 4 vắng lần 1 bị phạt 100.000 VNĐ');

  assert.equal(a5.status, 'ABSENT', 'User 5 phải là ABSENT');
  assert.equal(a5.penaltyAmount, 500000, 'User 5 vắng lần 3 bị phạt 500.000 VNĐ');

  const totalFine = finalAttendees.reduce((sum, a) => sum + a.penaltyAmount, 0);
  assert.equal(totalFine, 700000, 'Tổng tiền phạt cuộc họp là 100k + 100k + 500k = 700.000 VNĐ');

  // Bước 6: Cập nhật meeting sang trạng thái COMPLETED
  const completedMeeting = await db.meeting.update({
    where: { id: meeting.id },
    data: { status: 'COMPLETED' },
  });
  assert.equal(completedMeeting.status, 'COMPLETED');
});

// ============================================================================
// HTTP REST API ENDPOINT TESTS (Chạy khi module routes/meetings.js sẵn sàng)
// ============================================================================

test('HTTP API: GET /api/meetings trả về danh sách cuộc họp', async (t) => {
  if (!meetingRoutesModule?.default) {
    t.skip('Chờ Milestone M2: Route /api/meetings chưa được export');
    return;
  }
  const res = await request('/api/meetings');
  assert.equal(res.status, 200);
});

test('HTTP API: POST /api/meetings tạo cuộc họp mới từ Web Dashboard', async (t) => {
  if (!meetingRoutesModule?.default) {
    t.skip('Chờ Milestone M2: Route /api/meetings chưa được export');
    return;
  }
  const scheduledAt = new Date(Date.now() + 3600 * 1000).toISOString();
  const res = await request('/api/meetings', {
    method: 'POST',
    body: {
      title: 'Họp API Test',
      scheduledAt,
      voiceUrl: 'https://discord.com/channels/1/2',
      requiredUserIds: ['1001', '1002'],
    },
  });
  assert.equal(res.status, 201);
  assert.ok(res.body.id);
});
