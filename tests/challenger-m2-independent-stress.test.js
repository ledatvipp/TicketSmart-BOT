import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

let tempDir;
let databasePath;
let db;
let app;
let server;
let origin;
let adminToken;
let formatSlaDisplay;
let calculateTicketSLA;
const adminId = '900000000000000099';
const botSecret = 'challenger-stress-bot-secret-xyz';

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

async function request(path, { method = 'GET', body, token, isBot = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (isBot) headers['x-bot-secret'] = botSecret;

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
  tempDir = await mkdtemp(join(tmpdir(), 'challenger-stress-m2-'));
  databasePath = join(tempDir, 'stress_test.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'challenger-stress-jwt-secret-at-least-32-chars';
  process.env.BOT_API_SECRET = botSecret;
  process.env.NODE_ENV = 'test';

  const { prisma } = await import('../src/lib/db.js');
  db = prisma;
  await db.$connect();

  const ticketPanel = await import('../src/bot/ui/ticketPanel.js');
  formatSlaDisplay = ticketPanel.formatSlaDisplay;

  const slaService = await import('../src/services/slaService.js');
  calculateTicketSLA = slaService.calculateTicketSLA;

  await db.staff.upsert({
    where: { discordId: adminId },
    create: { discordId: adminId, username: 'AdminStressTester', role: 'ADMIN' },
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
  await db.guildConfig.deleteMany();
  await db.staff.deleteMany({ where: { discordId: { not: adminId } } });
});

// ============================================================================
// SUITE 1: EMPIRICAL VERIFICATION OF GET /api/staff/metrics?guildId=...
// ============================================================================

test('CHALLENGER-C2: 1.1 Genuine 200 OK with existing, non-existing, and default guildId', async () => {
  // Setup a custom guildConfig
  await db.guildConfig.create({
    data: {
      guildId: 'custom-guild-123',
      slaUrgentMinutes: 10,
      slaHighMinutes: 30,
      slaNormalMinutes: 60,
      slaResolutionMinutes: 720,
    },
  });

  const staff = await db.staff.create({
    data: { discordId: '500000000000000001', username: 'GuildStaff1', role: 'MOD' },
  });

  const opt = await db.option.create({
    data: { id: 'opt-guild-1', name: 'General', slaResponseMinutes: 30, slaResolutionMinutes: 120 },
  });

  await db.ticket.create({
    data: {
      id: 't-guild-1',
      ticketNum: 501,
      type: 'support',
      creatorId: 'u-g1',
      creatorName: 'User G1',
      channelId: 'ch-g1',
      status: 'claimed',
      claimerId: staff.discordId,
      optionId: opt.id,
      openedAt: new Date(),
    },
  });

  // 1. With existing guildId
  const resExisting = await request('/api/staff/metrics?guildId=custom-guild-123', { token: adminToken });
  assert.equal(resExisting.status, 200, 'Must return 200 for existing guildId');
  assert.equal(resExisting.body.success, true);
  assert.ok(Array.isArray(resExisting.body.data));
  const s1 = resExisting.body.data.find((m) => m.discordId === staff.discordId);
  assert.ok(s1);
  assert.equal(s1.activeTickets, 1);

  // 2. With non-existing guildId (fallback to findFirst)
  const resNonExisting = await request('/api/staff/metrics?guildId=unknown-guild-999', { token: adminToken });
  assert.equal(resNonExisting.status, 200, 'Must return 200 for non-existing guildId');
  assert.equal(resNonExisting.body.success, true);
  assert.ok(Array.isArray(resNonExisting.body.data));
  const s2 = resNonExisting.body.data.find((m) => m.discordId === staff.discordId);
  assert.ok(s2);
  assert.equal(s2.activeTickets, 1);

  // 3. Without guildId
  const resNoGuild = await request('/api/staff/metrics', { token: adminToken });
  assert.equal(resNoGuild.status, 200, 'Must return 200 without guildId');
  assert.equal(resNoGuild.body.success, true);
});

test('CHALLENGER-C2: 1.2 Adversarial & Fuzz testing for guildId query parameter', async () => {
  const safeAdversarialGuildIds = [
    '', // empty
    ' ', // whitespace
    'abc"def', // quotes
    "'; DROP TABLE Ticket; --", // SQL injection attempt <= 64 chars
    'guild-emoji-🚀-🔥', // Unicode emojis
    '<script>alert(1)</script>', // XSS payload
    '0',
    'undefined',
    'null',
  ];

  for (const guildId of safeAdversarialGuildIds) {
    const encoded = encodeURIComponent(guildId);
    const res = await request(`/api/staff/metrics?guildId=${encoded}`, { token: adminToken });
    assert.equal(
      res.status,
      200,
      `Adversarial guildId "${guildId}" caused HTTP status ${res.status} instead of 200 OK! Body: ${JSON.stringify(res.body)}`
    );
    assert.equal(res.body.success, true);
    assert.ok(Array.isArray(res.body.data));
  }

  // Oversized guildId > 64 chars must be rejected cleanly with 400 Validation Error (NBP validation security)
  const oversizedGuildId = 'a'.repeat(200);
  const resOversized = await request(`/api/staff/metrics?guildId=${oversizedGuildId}`, { token: adminToken });
  assert.equal(resOversized.status, 400, 'Oversized guildId (>64 chars) must return 400 validation error');
  assert.equal(resOversized.body.code, 'VALIDATION_ERROR');
});

test('CHALLENGER-C2: 1.3 Zero-staff short-circuit behavior via bot request', async () => {
  // Remove all staff including admin for this test
  await db.staff.deleteMany();

  // Bot request with valid bot secret bypasses staff user requirement
  const res = await request('/api/staff/metrics?guildId=guild-any', { isBot: true });
  assert.equal(res.status, 200, 'Bot request with 0 staff must return 200');
  assert.equal(res.body.success, true);
  assert.deepEqual(res.body.data, []);

  // Restore admin staff
  await db.staff.create({
    data: { discordId: adminId, username: 'AdminStressTester', role: 'ADMIN' },
  });
});

test('CHALLENGER-C2: 1.4 Strict Schema & Type validation on metrics response payload', async () => {
  const staff = await db.staff.create({
    data: { discordId: '500000000000000002', username: 'SchemaStaff', role: 'SENIOR' },
  });
  const opt = await db.option.create({
    data: { id: 'opt-schema-1', name: 'SchemaOption', slaResponseMinutes: 45, slaResolutionMinutes: 180 },
  });

  const now = new Date();
  await db.ticket.create({
    data: {
      id: 't-schema-1',
      ticketNum: 601,
      type: 'support',
      creatorId: 'u-sc',
      creatorName: 'User Sc',
      channelId: 'ch-sc',
      status: 'closed',
      claimerId: staff.discordId,
      optionId: opt.id,
      openedAt: new Date(now.getTime() - 60 * 60_000),
      firstResponseAt: new Date(now.getTime() - 40 * 60_000),
      closedAt: new Date(now.getTime() - 10 * 60_000),
    },
  });

  const res = await request('/api/staff/metrics?guildId=test-guild&range=30d', { token: adminToken });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.data));

  for (const item of res.body.data) {
    assert.ok(typeof item.staffId === 'string' && item.staffId.length > 0, 'staffId must be non-empty string');
    assert.ok(typeof item.discordId === 'string' && item.discordId.length > 0, 'discordId must be non-empty string');
    assert.ok(typeof item.displayName === 'string', 'displayName must be string');
    assert.ok(['ADMIN', 'SENIOR', 'MOD', 'VIEWER'].includes(item.role), `role "${item.role}" is invalid`);
    assert.ok(Number.isInteger(item.activeTickets) && item.activeTickets >= 0, 'activeTickets must be int >= 0');
    assert.ok(Number.isInteger(item.closedTickets) && item.closedTickets >= 0, 'closedTickets must be int >= 0');
    assert.ok(Number.isFinite(item.avgResponseTimeMinutes) && item.avgResponseTimeMinutes >= 0, 'avgResponseTimeMinutes must be finite >= 0');
    assert.ok(Number.isFinite(item.avgResolutionTimeMinutes) && item.avgResolutionTimeMinutes >= 0, 'avgResolutionTimeMinutes must be finite >= 0');
    assert.ok(Number.isFinite(item.slaComplianceRate) && item.slaComplianceRate >= 0 && item.slaComplianceRate <= 100, 'slaComplianceRate must be 0-100');
    assert.ok(['active', 'busy', 'offline'].includes(item.shiftStatus), `shiftStatus "${item.shiftStatus}" is invalid`);
  }
});

// ============================================================================
// SUITE 2: NBP-05-01 PRESERVATION & QUERY EFFICIENCY UNDER HEAVY SCALE
// ============================================================================

test('CHALLENGER-C2: 2.1 Heavy Scale Batching — Exactly 1 ticket query for 30 staff members & 150 tickets', async () => {
  const staffCount = 30;
  const staffList = [];
  for (let i = 1; i <= staffCount; i++) {
    const s = await db.staff.create({
      data: {
        discordId: `6000000000000000${String(i).padStart(2, '0')}`,
        username: `StressStaff_${i}`,
        role: i <= 5 ? 'ADMIN' : (i <= 15 ? 'SENIOR' : 'MOD'),
      },
    });
    staffList.push(s);
  }

  const opt = await db.option.create({
    data: { id: 'opt-heavy-scale', name: 'Heavy Support', slaResponseMinutes: 30, slaResolutionMinutes: 120 },
  });

  const now = new Date();
  for (let i = 1; i <= 150; i++) {
    const assignedStaff = staffList[i % staffCount];
    const isClosed = i % 3 === 0;
    await db.ticket.create({
      data: {
        id: `t-heavy-${i}`,
        ticketNum: 5000 + i,
        type: 'support',
        creatorId: `user-heavy-${i}`,
        creatorName: `User Heavy ${i}`,
        channelId: `ch-heavy-${i}`,
        status: isClosed ? 'closed' : (i % 2 === 0 ? 'claimed' : 'open'),
        claimerId: assignedStaff.discordId,
        optionId: opt.id,
        openedAt: new Date(now.getTime() - i * 15 * 60_000),
        firstResponseAt: new Date(now.getTime() - (i * 15 - 5) * 60_000),
        closedAt: isClosed ? new Date(now.getTime() - (i * 15 - 10) * 60_000) : null,
      },
    });
  }

  // Instrument Prisma ticket.findMany to count calls
  let findManyCalls = 0;
  let capturedQuery = null;
  const originalFindMany = db.ticket.findMany.bind(db.ticket);
  db.ticket.findMany = async (...args) => {
    findManyCalls++;
    capturedQuery = args[0];
    return originalFindMany(...args);
  };

  try {
    const startTime = Date.now();
    const res = await request('/api/staff/metrics?guildId=heavy-guild&range=30d', { token: adminToken });
    const durationMs = Date.now() - startTime;

    assert.equal(res.status, 200);
    assert.equal(findManyCalls, 1, `NBP-05-01 VIOLATION: Expected exactly 1 ticket.findMany call, received ${findManyCalls}!`);
    assert.ok(capturedQuery.take === 20000, 'Must have safety take limit of 20000 to prevent OOM');
    assert.ok(capturedQuery.orderBy?.openedAt === 'desc', 'Must order by openedAt desc');
    assert.ok(durationMs < 2000, `Metrics endpoint took too long (${durationMs}ms), batch aggregation must be fast`);
    assert.equal(res.body.data.length >= staffCount, true);
  } finally {
    db.ticket.findMany = originalFindMany;
  }
});

// ============================================================================
// SUITE 3: SHIFTSTATUS COMPREHENSIVE COMBINATORIAL TESTING
// ============================================================================

test('CHALLENGER-C2: 3.1 shiftStatus 3x3 Permutation Matrix under Realtime Socket Presence', async () => {
  const { getIo } = await import('../src/lib/realtime.js');
  const io = getIo();

  const testMatrix = [
    // Online staff
    { discordId: '700000000000000001', online: true, activeCount: 0, expected: 'active' },
    { discordId: '700000000000000002', online: true, activeCount: 1, expected: 'active' },
    { discordId: '700000000000000003', online: true, activeCount: 4, expected: 'active' },
    { discordId: '700000000000000004', online: true, activeCount: 5, expected: 'busy' },
    { discordId: '700000000000000005', online: true, activeCount: 9, expected: 'busy' },
    // Offline staff
    { discordId: '700000000000000006', online: false, activeCount: 0, expected: 'offline' },
    { discordId: '700000000000000007', online: false, activeCount: 1, expected: 'busy' },
    { discordId: '700000000000000008', online: false, activeCount: 4, expected: 'busy' },
    { discordId: '700000000000000009', online: false, activeCount: 6, expected: 'busy' },
  ];

  const opt = await db.option.create({
    data: { id: 'opt-matrix-1', name: 'MatrixOption', slaResponseMinutes: 60, slaResolutionMinutes: 240 },
  });

  const now = new Date();
  for (const row of testMatrix) {
    await db.staff.create({
      data: { discordId: row.discordId, username: `Staff_Matrix_${row.discordId.slice(-2)}`, role: 'MOD' },
    });

    for (let k = 0; k < row.activeCount; k++) {
      await db.ticket.create({
        data: {
          id: `t-matrix-${row.discordId}-${k}`,
          ticketNum: 7000 + Number(row.discordId.slice(-2)) * 10 + k,
          type: 'support',
          creatorId: `user-m-${k}`,
          creatorName: `User M ${k}`,
          channelId: `ch-m-${k}`,
          status: 'claimed',
          claimerId: row.discordId,
          optionId: opt.id,
          openedAt: now,
        },
      });
    }

    if (row.online) {
      io.sockets.adapter.rooms.set(`staff:${row.discordId}`, new Set(['socket-test-id']));
    } else {
      io.sockets.adapter.rooms.delete(`staff:${row.discordId}`);
    }
  }

  try {
    const res = await request('/api/staff/metrics?guildId=matrix-guild', { token: adminToken });
    assert.equal(res.status, 200);

    for (const row of testMatrix) {
      const metric = res.body.data.find((m) => m.discordId === row.discordId);
      assert.ok(metric, `Metric for staff ${row.discordId} must exist`);
      assert.equal(
        metric.shiftStatus,
        row.expected,
        `Staff ${row.discordId} (online: ${row.online}, active: ${row.activeCount}) expected '${row.expected}' but got '${metric.shiftStatus}'`
      );
    }
  } finally {
    for (const row of testMatrix) {
      io.sockets.adapter.rooms.delete(`staff:${row.discordId}`);
    }
  }
});

// ============================================================================
// SUITE 4: COUNTDOWN FORMATTING & SLA DISPLAY ORACLE / ADVERSARIAL STRESS
// ============================================================================

test('CHALLENGER-C2: 4.1 formatSlaDisplay Relative Countdown Syntax & Mathematical Integrity', () => {
  const baseNow = Date.now();
  const testTickets = [
    // 1. Ticket opened 10m ago, 30m response target -> 20m remaining
    {
      ticket: { id: 't-fmt-1', openedAt: new Date(baseNow - 10 * 60_000).toISOString(), status: 'open' },
      option: { slaResponseMinutes: 30, slaResolutionMinutes: 120 },
      expectedResponseBreach: false,
    },
    // 2. Ticket opened 50m ago, 30m response target -> 20m overdue
    {
      ticket: { id: 't-fmt-2', openedAt: new Date(baseNow - 50 * 60_000).toISOString(), status: 'open' },
      option: { slaResponseMinutes: 30, slaResolutionMinutes: 120 },
      expectedResponseBreach: true,
    },
    // 3. Ticket opened 250m ago, 120m resolution target -> resolution breached
    {
      ticket: {
        id: 't-fmt-3',
        openedAt: new Date(baseNow - 250 * 60_000).toISOString(),
        firstResponseAt: new Date(baseNow - 240 * 60_000).toISOString(), // responded in 10m
        status: 'claimed',
      },
      option: { slaResponseMinutes: 30, slaResolutionMinutes: 120 },
      expectedResponseBreach: false,
      expectedResolutionBreach: true,
    },
  ];

  for (const { ticket, option, expectedResponseBreach, expectedResolutionBreach } of testTickets) {
    const res = formatSlaDisplay(ticket, option);
    assert.equal(res.isResponseBreached, expectedResponseBreach);
    if (expectedResolutionBreach !== undefined) {
      assert.equal(res.isResolutionBreached, expectedResolutionBreach);
    }

    // Must never contain 'NaN' or 'undefined'
    assert.ok(!res.text.includes('NaN'), `Output must not contain NaN! Output: ${res.text}`);
    assert.ok(!res.text.includes('undefined'), `Output must not contain undefined! Output: ${res.text}`);

    // Check all timestamps match <t:DIGITS:MODE>
    const matches = [...res.text.matchAll(/<t:(\d+):([Rt])>/g)];
    assert.ok(matches.length >= 1, 'Must contain at least 1 Discord timestamp');
    for (const match of matches) {
      const unix = Number(match[1]);
      assert.ok(Number.isInteger(unix), `Unix timestamp ${match[1]} must be an integer`);
      assert.ok(unix > 1500000000 && unix < 3000000000, `Unix timestamp ${unix} out of reasonable range`);
    }
  }
});

test('CHALLENGER-C2: 4.2 formatSlaDisplay Early-closed vs Late-closed Ticket Response Drift Prevention', () => {
  const baseNow = Date.now();
  const openedAtMs = baseNow - 60 * 60_000; // 60 minutes ago
  const option = { slaResponseMinutes: 30, slaResolutionMinutes: 120 };

  // Case A: Closed after 15m (before 30m response deadline) WITHOUT any chat message
  const earlyClosedTicket = {
    id: 't-early-closed',
    openedAt: new Date(openedAtMs).toISOString(),
    closedAt: new Date(openedAtMs + 15 * 60_000).toISOString(),
    status: 'closed',
    firstResponseAt: null,
  };
  const earlySla = formatSlaDisplay(earlyClosedTicket, option);
  assert.equal(earlySla.isResponseBreached, false, 'Early-closed ticket must NOT be response breached');
  assert.match(earlySla.responseLine, /✅ Đã đóng trước hạn/, 'Must display early closed message');

  // Case B: Closed after 45m (after 30m response deadline) WITHOUT any chat message
  const lateClosedTicket = {
    id: 't-late-closed',
    openedAt: new Date(openedAtMs).toISOString(),
    closedAt: new Date(openedAtMs + 45 * 60_000).toISOString(),
    status: 'closed',
    firstResponseAt: null,
  };
  const lateSla = formatSlaDisplay(lateClosedTicket, option);
  assert.equal(lateSla.isResponseBreached, true, 'Late-closed ticket MUST be response breached');
  assert.match(lateSla.responseLine, /🚨 \*\*Quá hạn\*\*/, 'Must display breached message');
});

test('CHALLENGER-C2: 4.3 Fuzzing formatSlaDisplay with Corrupted and Malformed ticket objects', () => {
  const badInputs = [
    { ticket: {} },
    { ticket: { openedAt: '' } },
    { ticket: { openedAt: 'not-a-date' } },
    { ticket: { openedAt: new Date().toISOString(), firstResponseAt: 'bogus-date' } },
    { ticket: { openedAt: new Date().toISOString(), closedAt: 'broken-date', status: 'closed' } },
    { ticket: { openedAt: new Date().toISOString(), priority: 'UNKNOWN_PRIORITY' } },
  ];

  for (const { ticket } of badInputs) {
    assert.doesNotThrow(() => {
      const res = formatSlaDisplay(ticket);
      assert.ok(typeof res === 'object');
      if (res.text) {
        assert.ok(!res.text.includes('NaN'), `Fuzzed ticket resulted in NaN: ${res.text}`);
      }
    }, `Fuzzing threw an exception for ticket: ${JSON.stringify(ticket)}`);
  }
});
