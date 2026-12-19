import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { formatSlaDisplay, buildTicketPanelPayload } from '../src/bot/ui/ticketPanel.js';

let tempDir;
let databasePath;
let db;
let app;
let server;
let origin;
let adminToken;
const adminId = '900000000000000001';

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

async function request(path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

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
  tempDir = await mkdtemp(join(tmpdir(), 'challenger-m2-2-'));
  databasePath = join(tempDir, 'test.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'challenger-m2-2-jwt-secret-at-least-32-chars';
  process.env.NODE_ENV = 'test';

  const { prisma } = await import('../src/lib/db.js');
  db = prisma;
  await db.$connect();

  await db.staff.upsert({
    where: { discordId: adminId },
    create: { discordId: adminId, username: 'AdminTesterM2', role: 'ADMIN' },
    update: { role: 'ADMIN' },
  });

  const { generateAccessToken } = await import('../src/api/middleware/auth.js');
  adminToken = generateAccessToken({ discordId: adminId });

  const { default: staffRouter } = await import('../src/api/routes/staff.js');
  const { apiErrorHandler, requestContext } = await import('../src/api/middleware/security.js');

  app = express();
  app.use(requestContext);
  app.use(express.json());
  app.use('/api/staff', staffRouter);
  app.use(apiErrorHandler);

  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  origin = `http://127.0.0.1:${server.address().port}`;

  const { attachSocket } = await import('../src/lib/realtime.js');
  attachSocket(server);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.$disconnect();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.message.deleteMany();
  await db.ticketMove.deleteMany();
  await db.ticket.deleteMany();
  await db.option.deleteMany();
  await db.staff.deleteMany({ where: { discordId: { not: adminId } } });
});

// ============================================================================
// 1. EMPIRICAL TEST: STAFF WORKLOAD SINGLE-QUERY BATCHING (NBP-05-01)
// ============================================================================

test('C2-1.1: NBP-05-01 Single-Query Batching — Exact 1 ticket query issued for N staff members (No N+1 loop)', async () => {
  // Tạo 5 staff members
  const staffMembers = [
    { discordId: '100000000000000001', username: 'Staff_A', role: 'MOD' },
    { discordId: '100000000000000002', username: 'Staff_B', role: 'MOD' },
    { discordId: '100000000000000003', username: 'Staff_C', role: 'MOD' },
    { discordId: '100000000000000004', username: 'Staff_D', role: 'MOD' },
    { discordId: '100000000000000005', username: 'Staff_E', role: 'MOD' },
  ];
  for (const s of staffMembers) {
    await db.staff.create({ data: s });
  }

  const opt = await db.option.create({
    data: {
      id: 'opt-nbp-1',
      name: 'Technical Support',
      slaResponseMinutes: 30,
      slaResolutionMinutes: 120,
    },
  });

  const now = new Date();
  // Tạo 15 tickets phân bổ cho các staff khác nhau
  // Staff A: 3 active (2 open, 1 claimed)
  // Staff B: 2 closed (on-time)
  // Staff C: 5 active (quá tải >= 5)
  // Staff D: 0 tickets
  // Staff E: 1 active, 1 closed (breached)
  const ticketsToCreate = [
    // Staff A (3 active)
    { id: 't-a-1', ticketNum: 1, type: 'support', creatorId: 'user1', creatorName: 'User 1', channelId: 'ch1', status: 'open', claimerId: staffMembers[0].discordId, optionId: opt.id, openedAt: now },
    { id: 't-a-2', ticketNum: 2, type: 'support', creatorId: 'user2', creatorName: 'User 2', channelId: 'ch2', status: 'claimed', claimerId: staffMembers[0].discordId, optionId: opt.id, openedAt: now },
    { id: 't-a-3', ticketNum: 3, type: 'support', creatorId: 'user3', creatorName: 'User 3', channelId: 'ch3', status: 'claimed', claimerId: staffMembers[0].discordId, optionId: opt.id, openedAt: now },
    // Staff B (2 closed)
    {
      id: 't-b-1', ticketNum: 4, type: 'support', creatorId: 'user4', creatorName: 'User 4', channelId: 'ch4', status: 'closed', claimerId: staffMembers[1].discordId, optionId: opt.id,
      openedAt: new Date(now.getTime() - 60 * 60_000), firstResponseAt: new Date(now.getTime() - 50 * 60_000), closedAt: new Date(now.getTime() - 10 * 60_000),
    },
    {
      id: 't-b-2', ticketNum: 5, type: 'support', creatorId: 'user5', creatorName: 'User 5', channelId: 'ch5', status: 'closed', claimerId: staffMembers[1].discordId, optionId: opt.id,
      openedAt: new Date(now.getTime() - 40 * 60_000), firstResponseAt: new Date(now.getTime() - 30 * 60_000), closedAt: new Date(now.getTime() - 5 * 60_000),
    },
    // Staff C (5 active - overload threshold)
    { id: 't-c-1', ticketNum: 6, type: 'support', creatorId: 'u1', creatorName: 'U1', channelId: 'c1', status: 'claimed', claimerId: staffMembers[2].discordId, optionId: opt.id, openedAt: now },
    { id: 't-c-2', ticketNum: 7, type: 'support', creatorId: 'u2', creatorName: 'U2', channelId: 'c2', status: 'claimed', claimerId: staffMembers[2].discordId, optionId: opt.id, openedAt: now },
    { id: 't-c-3', ticketNum: 8, type: 'support', creatorId: 'u3', creatorName: 'U3', channelId: 'c3', status: 'claimed', claimerId: staffMembers[2].discordId, optionId: opt.id, openedAt: now },
    { id: 't-c-4', ticketNum: 9, type: 'support', creatorId: 'u4', creatorName: 'U4', channelId: 'c4', status: 'claimed', claimerId: staffMembers[2].discordId, optionId: opt.id, openedAt: now },
    { id: 't-c-5', ticketNum: 10, type: 'support', creatorId: 'u5', creatorName: 'U5', channelId: 'c5', status: 'claimed', claimerId: staffMembers[2].discordId, optionId: opt.id, openedAt: now },
    // Staff E (1 active, 1 closed late)
    { id: 't-e-1', ticketNum: 11, type: 'support', creatorId: 'u6', creatorName: 'U6', channelId: 'c6', status: 'open', claimerId: staffMembers[4].discordId, optionId: opt.id, openedAt: now },
    {
      id: 't-e-2', ticketNum: 12, type: 'support', creatorId: 'u7', creatorName: 'U7', channelId: 'c7', status: 'closed', claimerId: staffMembers[4].discordId, optionId: opt.id,
      openedAt: new Date(now.getTime() - 200 * 60_000), firstResponseAt: new Date(now.getTime() - 150 * 60_000), closedAt: new Date(now.getTime() - 10 * 60_000),
    },
  ];

  for (const t of ticketsToCreate) {
    await db.ticket.create({ data: t });
  }

  // Cài đặt Spy đếm số lần gọi prisma.ticket.findMany
  let ticketFindManyCalls = 0;
  let lastFindManyArgs = null;
  const originalTicketFindMany = db.ticket.findMany.bind(db.ticket);
  db.ticket.findMany = async (...args) => {
    ticketFindManyCalls++;
    lastFindManyArgs = args[0];
    return originalTicketFindMany(...args);
  };

  try {
    const res = await request('/api/staff/metrics?range=30d', { token: adminToken });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);

    // KIỂM CHỨNG BẮT BUỘC NBP-05-01:
    // Đúng duy nhất 1 query prisma.ticket.findMany, KHÔNG CÓ loop query N+1!
    assert.equal(ticketFindManyCalls, 1, `NBP-05-01 VIOLATION: prisma.ticket.findMany bị gọi ${ticketFindManyCalls} lần thay vì đúng 1 lần duy nhất!`);

    // Kiểm tra cấu trúc single query batching
    assert.ok(lastFindManyArgs, 'Query args phải tồn tại');
    assert.ok(lastFindManyArgs.where, 'Query where clause phải tồn tại');
    assert.ok(Array.isArray(lastFindManyArgs.where.claimerId.in), 'Query phải dùng IN clause cho tất cả staff discord IDs');
    assert.ok(lastFindManyArgs.include.option, 'Query phải bao gồm option để lấy cấu hình SLA');

    // Kiểm tra tính chính xác của in-memory aggregation
    const data = res.body.data;
    assert.ok(Array.isArray(data));

    const staffA = data.find((s) => s.discordId === staffMembers[0].discordId);
    assert.equal(staffA.activeTickets, 3, 'Staff A phải có 3 active tickets');
    assert.equal(staffA.closedTickets, 0, 'Staff A phải có 0 closed tickets');

    const staffB = data.find((s) => s.discordId === staffMembers[1].discordId);
    assert.equal(staffB.activeTickets, 0, 'Staff B phải có 0 active tickets');
    assert.equal(staffB.closedTickets, 2, 'Staff B phải có 2 closed tickets');
    assert.equal(staffB.slaComplianceRate, 100, 'Staff B tuân thủ SLA 100%');
    assert.equal(staffB.avgResponseTimeMinutes, 10, 'Staff B TB phản hồi: (10 + 10)/2 = 10m');
    assert.equal(staffB.avgResolutionTimeMinutes, 43, 'Staff B TB giải quyết: (50 + 35)/2 = 42.5 -> 43m');

    const staffC = data.find((s) => s.discordId === staffMembers[2].discordId);
    assert.equal(staffC.activeTickets, 5, 'Staff C phải có 5 active tickets (ngưỡng quá tải)');

    const staffD = data.find((s) => s.discordId === staffMembers[3].discordId);
    assert.equal(staffD.activeTickets, 0, 'Staff D phải có 0 active tickets');
    assert.equal(staffD.closedTickets, 0, 'Staff D phải có 0 closed tickets');
    assert.equal(staffD.slaComplianceRate, 100, 'Staff 0 tickets mặc định 100% compliance');

    const staffE = data.find((s) => s.discordId === staffMembers[4].discordId);
    assert.equal(staffE.activeTickets, 1, 'Staff E có 1 active');
    assert.equal(staffE.closedTickets, 1, 'Staff E có 1 closed');
    assert.equal(staffE.slaComplianceRate, 50, 'Staff E có 1/2 ticket vi phạm -> 50% SLA compliance');
  } finally {
    db.ticket.findMany = originalTicketFindMany;
  }
});

test('C2-1.2: NBP-05-01 Scale Stress Test — 20 staff members & 100 tickets still executes exactly 1 batch query', async () => {
  const staffCount = 20;
  const createdStaff = [];
  for (let i = 1; i <= staffCount; i++) {
    const id = `2000000000000000${String(i).padStart(2, '0')}`;
    const s = await db.staff.create({
      data: { discordId: id, username: `Staff_Stress_${i}`, role: 'MOD' },
    });
    createdStaff.push(s);
  }

  const opt = await db.option.create({
    data: { id: 'opt-stress-1', name: 'Stress Option', slaResponseMinutes: 60, slaResolutionMinutes: 240 },
  });

  const now = new Date();
  // Tạo 100 tickets chia đều cho 20 staff
  for (let i = 1; i <= 100; i++) {
    const staff = createdStaff[i % staffCount];
    await db.ticket.create({
      data: {
        id: `t-stress-${i}`,
        ticketNum: 1000 + i,
        type: 'support',
        creatorId: `user-stress-${i}`,
        creatorName: `User Stress ${i}`,
        channelId: `ch-stress-${i}`,
        status: i % 2 === 0 ? 'claimed' : 'closed',
        claimerId: staff.discordId,
        optionId: opt.id,
        openedAt: new Date(now.getTime() - (i * 10) * 60_000),
        firstResponseAt: new Date(now.getTime() - (i * 10 - 5) * 60_000),
        closedAt: i % 2 !== 0 ? new Date(now.getTime() - (i * 10 - 20) * 60_000) : null,
      },
    });
  }

  let ticketFindManyCalls = 0;
  const originalTicketFindMany = db.ticket.findMany.bind(db.ticket);
  db.ticket.findMany = async (...args) => {
    ticketFindManyCalls++;
    return originalTicketFindMany(...args);
  };

  try {
    const res = await request('/api/staff/metrics?range=30d', { token: adminToken });
    assert.equal(res.status, 200);
    // Vẫn duy nhất 1 query cho cả 20 staff và 100 tickets!
    assert.equal(ticketFindManyCalls, 1, `Quy mô 20 staff phải thực hiện 1 query duy nhất, thực tế: ${ticketFindManyCalls}`);
    assert.equal(res.body.data.length >= staffCount, true);
  } finally {
    db.ticket.findMany = originalTicketFindMany;
  }
});

test('C2-1.3: Range Filtering applied in batch query and VERIFIED HTTP 200 for guildId query param', async () => {
  const staff = await db.staff.create({
    data: { discordId: '300000000000000001', username: 'RangeStaff', role: 'MOD' },
  });
  const opt = await db.option.create({
    data: { id: 'opt-range-1', name: 'Range Option', slaResponseMinutes: 60, slaResolutionMinutes: 240 },
  });

  const now = new Date();
  // Ticket closed 15 ngày trước
  await db.ticket.create({
    data: {
      id: 't-range-15d',
      ticketNum: 201,
      type: 'support',
      creatorId: 'u-15d',
      creatorName: 'User 15d',
      channelId: 'ch-15d',
      status: 'closed',
      claimerId: staff.discordId,
      optionId: opt.id,
      openedAt: new Date(now.getTime() - 16 * 24 * 60 * 60_000),
      closedAt: new Date(now.getTime() - 15 * 24 * 60 * 60_000),
    },
  });

  // Ticket closed 2 ngày trước
  await db.ticket.create({
    data: {
      id: 't-range-2d',
      ticketNum: 202,
      type: 'support',
      creatorId: 'u-2d',
      creatorName: 'User 2d',
      channelId: 'ch-2d',
      status: 'closed',
      claimerId: staff.discordId,
      optionId: opt.id,
      openedAt: new Date(now.getTime() - 3 * 24 * 60 * 60_000),
      closedAt: new Date(now.getTime() - 2 * 24 * 60 * 60_000),
    },
  });

  // 1. Kiểm tra range=7d -> chỉ thấy ticket 2 ngày trước, không thấy ticket 15 ngày trước
  const res7d = await request('/api/staff/metrics?range=7d', { token: adminToken });
  assert.equal(res7d.status, 200);
  const s7d = res7d.body.data.find((m) => m.discordId === staff.discordId);
  assert.equal(s7d.closedTickets, 1, 'Range 7d chỉ nên đếm 1 ticket closed trong 7 ngày qua');

  // 2. Kiểm tra range=30d -> thấy cả 2 tickets
  const res30d = await request('/api/staff/metrics?range=30d', { token: adminToken });
  assert.equal(res30d.status, 200);
  const s30d = res30d.body.data.find((m) => m.discordId === staff.discordId);
  assert.equal(s30d.closedTickets, 2, 'Range 30d phải đếm cả 2 tickets closed');

  // 3. VERIFIED: GET /api/staff/metrics?guildId=... returns HTTP 200 without PrismaClientValidationError
  const resGuild = await request('/api/staff/metrics?guildId=guild-alpha', { token: adminToken });
  assert.equal(resGuild.status, 200, 'GET /api/staff/metrics?guildId=... must return HTTP 200');
  assert.equal(resGuild.body.success, true);
  assert.ok(Array.isArray(resGuild.body.data), 'resGuild.body.data must be an array');
  const sGuild = resGuild.body.data.find((m) => m.discordId === staff.discordId);
  assert.ok(sGuild, 'Staff metrics must be present when guildId is passed');
  assert.equal(sGuild.closedTickets, 2, 'Should still count the 2 closed tickets');
});

// ============================================================================
// 2. EMPIRICAL TEST: SHIFTSTATUS CALCULATION LOGIC
// ============================================================================

test('C2-2.1: shiftStatus exhaustive decision matrix under realtime socket presence', async () => {
  const { getIo } = await import('../src/lib/realtime.js');
  const io = getIo();

  // Tạo staff cho từng kịch bản
  const scenarios = [
    { id: '400000000000000001', name: 'Staff_Online_Zero', online: true, active: 0, expected: 'active' },
    { id: '400000000000000002', name: 'Staff_Online_Low', online: true, active: 3, expected: 'active' },
    { id: '400000000000000003', name: 'Staff_Online_Boundary_4', online: true, active: 4, expected: 'active' },
    { id: '400000000000000004', name: 'Staff_Online_Overload_5', online: true, active: 5, expected: 'busy' },
    { id: '400000000000000005', name: 'Staff_Online_Heavy_10', online: true, active: 10, expected: 'busy' },
    { id: '400000000000000006', name: 'Staff_Offline_Zero', online: false, active: 0, expected: 'offline' },
    { id: '400000000000000007', name: 'Staff_Offline_HasActive_1', online: false, active: 1, expected: 'busy' },
    { id: '400000000000000008', name: 'Staff_Offline_HasActive_5', online: false, active: 5, expected: 'busy' },
  ];

  const opt = await db.option.create({
    data: { id: 'opt-shift-1', name: 'Shift Option', slaResponseMinutes: 60, slaResolutionMinutes: 240 },
  });

  const now = new Date();
  for (const sc of scenarios) {
    await db.staff.create({ data: { discordId: sc.id, username: sc.name, role: 'MOD' } });
    for (let k = 0; k < sc.active; k++) {
      await db.ticket.create({
        data: {
          id: `t-shift-${sc.id}-${k}`,
          ticketNum: 3000 + (Number(sc.id.slice(-2)) * 10) + k,
          type: 'support',
          creatorId: `u-${sc.id}-${k}`,
          creatorName: `User ${k}`,
          channelId: `ch-${sc.id}-${k}`,
          status: 'claimed',
          claimerId: sc.id,
          optionId: opt.id,
          openedAt: now,
        },
      });
    }
  }

  // Cấu hình mock Socket.IO room presence trong adapter.rooms của Socket.IO instance
  for (const sc of scenarios) {
    if (sc.online) {
      io.sockets.adapter.rooms.set(`staff:${sc.id}`, new Set(['socket-mock-1']));
    } else {
      io.sockets.adapter.rooms.delete(`staff:${sc.id}`);
    }
  }

  try {
    const res = await request('/api/staff/metrics', { token: adminToken });
    assert.equal(res.status, 200);

    for (const sc of scenarios) {
      const staffMetric = res.body.data.find((m) => m.discordId === sc.id);
      assert.ok(staffMetric, `Không tìm thấy metrics cho ${sc.name}`);
      assert.equal(
        staffMetric.shiftStatus,
        sc.expected,
        `Kỳ vọng ${sc.name} (online: ${sc.online}, active: ${sc.active}) có shiftStatus '${sc.expected}' nhưng nhận '${staffMetric.shiftStatus}'`,
      );
    }
  } finally {
    for (const sc of scenarios) {
      io.sockets.adapter.rooms.delete(`staff:${sc.id}`);
    }
  }
});

test('C2-2.2: shiftStatus fallback behavior when staff is not in room', async () => {
  const staff = await db.staff.create({
    data: { discordId: '499999999999999999', username: 'Staff_No_Socket', role: 'MOD' },
  });

  const { getIo } = await import('../src/lib/realtime.js');
  const io = getIo();
  io.sockets.adapter.rooms.delete(`staff:${staff.discordId}`);

  const res = await request('/api/staff/metrics', { token: adminToken });
  assert.equal(res.status, 200, 'Endpoint GET /api/staff/metrics không được lỗi khi staff không có socket room');
  const s = res.body.data.find((m) => m.discordId === staff.discordId);
  assert.equal(s.shiftStatus, 'offline', 'Khi không có socket room và active=0, shiftStatus phải an toàn fallback về offline');
});

// ============================================================================
// 3. EMPIRICAL TEST: DISCORD LIVE COUNTDOWN FORMATTING & UI PANEL INTEGRATION
// ============================================================================

test('C2-3.1: formatSlaDisplay produces valid Discord relative markdown timestamps <t:${unix}:R>', () => {
  const now = Date.now();
  const openedAt = new Date(now - 15 * 60_000).toISOString(); // 15 phút trước
  const ticket = {
    id: 't-sla-fmt-1',
    priority: 'normal',
    openedAt,
    firstResponseAt: null,
    closedAt: null,
  };
  const option = {
    slaResponseMinutes: 60,
    slaResolutionMinutes: 240,
  };

  const sla = formatSlaDisplay(ticket, option);
  assert.equal(sla.isResponseBreached, false);
  assert.equal(sla.isResolutionBreached, false);
  assert.equal(sla.isBreached, false);

  // Kiểm tra định dạng Discord timestamp tuyệt đối chuẩn cú pháp
  const relativeMatch = sla.text.match(/<t:(\d+):R>/g);
  assert.ok(relativeMatch && relativeMatch.length >= 2, 'Phải có ít nhất 2 Discord relative timestamps');

  const shortTimeMatch = sla.text.match(/<t:(\d+):t>/g);
  assert.ok(shortTimeMatch && shortTimeMatch.length >= 2, 'Phải có ít nhất 2 Discord short time timestamps');

  // Xác minh Unix seconds là số nguyên 10 chữ số hợp lệ, không phải NaN hay số thập phân
  const rawTimestamps = [...sla.text.matchAll(/<t:(\d+):[Rt]>/g)].map(m => m[1]);
  for (const ts of rawTimestamps) {
    const unix = Number(ts);
    assert.ok(Number.isInteger(unix), `Timestamp ${ts} phải là số nguyên`);
    assert.ok(unix > 1500000000 && unix < 3000000000, `Timestamp ${unix} phải là Unix seconds hợp lệ`);
  }

  // Xác minh nội dung nhãn tiếng Việt
  assert.match(sla.responseLine, /• Phản hồi trước: <t:\d+:R> \(<t:\d+:t>\)/);
  assert.match(sla.resolutionLine, /• Hạn giải quyết: <t:\d+:R> \(<t:\d+:t>\)/);
});

test('C2-3.2: formatSlaDisplay handles full state lifecycle: Breached, Achieved On-Time, Achieved Late', () => {
  const now = Date.now();
  const openedAtMs = now - 120 * 60_000; // Mở 120m trước
  const targetOption = { slaResponseMinutes: 30, slaResolutionMinutes: 180 };

  // 1. Phản hồi quá hạn (Chưa phản hồi, đã trôi qua 120m > target 30m)
  const ticketBreached = {
    id: 't-b',
    priority: 'normal',
    openedAt: new Date(openedAtMs).toISOString(),
    firstResponseAt: null,
    closedAt: null,
  };
  const slaBreached = formatSlaDisplay(ticketBreached, targetOption);
  assert.equal(slaBreached.isResponseBreached, true);
  assert.equal(slaBreached.isBreached, true);
  assert.match(slaBreached.responseLine, /• Phản hồi: 🚨 \*\*Quá hạn\*\* \(<t:\d+:R>\)/);

  // 2. Phản hồi đúng hạn (phản hồi sau 10m < target 30m)
  const ticketRespondedOnTime = {
    id: 't-ontime',
    priority: 'normal',
    openedAt: new Date(openedAtMs).toISOString(),
    firstResponseAt: new Date(openedAtMs + 10 * 60_000).toISOString(),
    closedAt: null,
  };
  const slaOnTime = formatSlaDisplay(ticketRespondedOnTime, targetOption);
  assert.equal(slaOnTime.isResponseBreached, false);
  assert.match(slaOnTime.responseLine, /• Phản hồi: ✅ <t:\d+:R>/);

  // 3. Phản hồi trễ hạn (phản hồi sau 45m > target 30m)
  const ticketRespondedLate = {
    id: 't-late',
    priority: 'normal',
    openedAt: new Date(openedAtMs).toISOString(),
    firstResponseAt: new Date(openedAtMs + 45 * 60_000).toISOString(),
    closedAt: null,
  };
  const slaLate = formatSlaDisplay(ticketRespondedLate, targetOption);
  assert.equal(slaLate.isResponseBreached, true);
  assert.match(slaLate.responseLine, /• Phản hồi: ⚠️ \(Trễ\) <t:\d+:R>/);

  // 4. Giải quyết đúng hạn (đóng sau 100m < target 180m)
  const ticketClosedOnTime = {
    ...ticketRespondedOnTime,
    status: 'closed',
    closedAt: new Date(openedAtMs + 100 * 60_000).toISOString(),
  };
  const slaClosedOnTime = formatSlaDisplay(ticketClosedOnTime, targetOption);
  assert.equal(slaClosedOnTime.isResolutionBreached, false);
  assert.match(slaClosedOnTime.resolutionLine, /• Giải quyết: ✅ Đã đóng/);

  // 5. Giải quyết trễ hạn (đóng sau 200m > target 180m)
  const ticketClosedLate = {
    ...ticketRespondedOnTime,
    status: 'closed',
    closedAt: new Date(openedAtMs + 200 * 60_000).toISOString(),
  };
  const slaClosedLate = formatSlaDisplay(ticketClosedLate, targetOption);
  assert.equal(slaClosedLate.isResolutionBreached, true);
  assert.match(slaClosedLate.resolutionLine, /• Giải quyết: ⚠️ \(Trễ\) Đã đóng/);
});

test('C2-3.3: formatSlaDisplay edge cases & boundary conditions (fuzzing/defensive)', () => {
  // A. Ticket không có openedAt lẫn createdAt -> trả về text: null mà không throw
  const slaNoDates = formatSlaDisplay({ id: 't-no-date' });
  assert.equal(slaNoDates.text, null);
  assert.equal(slaNoDates.isBreached, false);

  // B. openedAt là chuỗi không hợp lệ
  const slaBadDate = formatSlaDisplay({ id: 't-bad-date', openedAt: 'not-a-valid-date' });
  assert.equal(slaBadDate.text, null);
  assert.equal(slaBadDate.isBreached, false);

  // C. Không có option SLA -> Fallback cấu hình theo Priority
  const now = new Date().toISOString();
  const slaUrgent = formatSlaDisplay({ id: 't-u', priority: 'urgent', openedAt: now }, null, { slaUrgentMinutes: 20 });
  assert.ok(slaUrgent.text);
  assert.match(slaUrgent.responseLine, /• Phản hồi trước: <t:\d+:R>/);

  const slaHigh = formatSlaDisplay({ id: 't-h', priority: 'high', openedAt: now }, null, { slaHighMinutes: 45 });
  assert.ok(slaHigh.text);

  const slaNormal = formatSlaDisplay({ id: 't-n', priority: 'normal', openedAt: now }, null, { slaNormalMinutes: 180 });
  assert.ok(slaNormal.text);

  // D. Ticket có slaBreachedAt trực tiếp -> isBreached phải bằng true
  const slaExplicitBreach = formatSlaDisplay({
    id: 't-exp',
    priority: 'normal',
    openedAt: now,
    slaBreachedAt: now,
  }, { slaResponseMinutes: 100, slaResolutionMinutes: 500 });
  assert.equal(slaExplicitBreach.isBreached, true);
});

test('C2-3.4: buildTicketPanelPayload embed rendering and transfer button state transitions', () => {
  const baseTicket = {
    id: 't-panel-test',
    ticketNum: 777,
    creatorId: 'user-panel-1',
    channelId: 'ch-panel-1',
    status: 'open',
    workflowStatus: 'waiting_staff',
    priority: 'normal',
    clusterKey: 'survival',
    openedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    option: {
      id: 'opt-panel',
      name: 'Vấn đề Nạp Thẻ',
      emoji: '💳',
      slaResponseMinutes: 30,
      slaResolutionMinutes: 120,
    },
  };

  // 1. Unclaimed: Không được có nút ticket_transfer
  const pUnclaimed = buildTicketPanelPayload({ ticket: baseTicket });
  const buttonsUnclaimed = pUnclaimed.components.flatMap(row => row.components).map(c => c.data.custom_id);
  assert.ok(!buttonsUnclaimed.includes('ticket_transfer'), 'Ticket chưa claim không được có nút ticket_transfer');
  const embedUnclaimed = pUnclaimed.embeds[0].toJSON();
  const slaFieldUnclaimed = embedUnclaimed.fields.find(f => f.name.includes('SLA'));
  assert.equal(slaFieldUnclaimed.name, '⏳ Thời Hạn SLA');

  // 2. Claimed: Bắt buộc PHẢI CÓ nút ticket_transfer
  const ticketClaimed = {
    ...baseTicket,
    status: 'claimed',
    claimerId: 'staff-panel-99',
    claimerName: 'SupportMod',
  };
  const pClaimed = buildTicketPanelPayload({ ticket: ticketClaimed });
  const buttonsClaimed = pClaimed.components.flatMap(row => row.components).map(c => c.data.custom_id);
  assert.ok(buttonsClaimed.includes('ticket_transfer'), 'Ticket đã claim phải có nút ticket_transfer');

  // 3. Breached: Đổi màu Embed sang 0xed4245 (Red) và đổi tên field sang '🚨 Thời Hạn SLA (VI PHẠM)'
  const ticketBreached = {
    ...ticketClaimed,
    openedAt: new Date(Date.now() - 60 * 60_000).toISOString(), // 60m > 30m response target
  };
  const pBreached = buildTicketPanelPayload({ ticket: ticketBreached });
  const embedBreached = pBreached.embeds[0].toJSON();
  assert.equal(embedBreached.color, 0xed4245, 'Embed ticket vi phạm SLA phải có màu đỏ 0xed4245');
  const slaFieldBreached = embedBreached.fields.find(f => f.name.includes('SLA'));
  assert.equal(slaFieldBreached.name, '🚨 Thời Hạn SLA (VI PHẠM)');
  assert.match(embedBreached.description, /🚨 \*\*Ticket đang vi phạm SLA\*\*/);

  // 4. Closed: Nút ticket_transfer không hiển thị kể cả khi có claimerId
  const ticketClosed = {
    ...ticketClaimed,
    status: 'closed',
  };
  const pClosed = buildTicketPanelPayload({ ticket: ticketClosed });
  const buttonsClosed = pClosed.components.flatMap(row => row.components).map(c => c.data.custom_id);
  assert.ok(!buttonsClosed.includes('ticket_transfer'), 'Ticket đã đóng không được hiển thị nút ticket_transfer');
});
