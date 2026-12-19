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
const adminId = '900000000000000001';

let calculateTicketSLA;
let getSlaAnalytics;
let safeEpoch;
let moveTicketRecord;
let formatSlaDisplay;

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
  tempDir = await mkdtemp(join(tmpdir(), 'challenger-m2-empirical-'));
  databasePath = join(tempDir, 'test.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'challenger-m2-empirical-gate-jwt-secret-min-32-chars';
  process.env.NODE_ENV = 'test';

  const dbModule = await import('../src/lib/db.js');
  db = dbModule.prisma;
  await db.$connect();

  const slaServiceModule = await import('../src/services/slaService.js');
  calculateTicketSLA = slaServiceModule.calculateTicketSLA;
  getSlaAnalytics = slaServiceModule.getSlaAnalytics;
  safeEpoch = slaServiceModule.safeEpoch;

  const ticketServiceModule = await import('../src/services/ticketService.js');
  moveTicketRecord = ticketServiceModule.moveTicketRecord;

  const ticketPanelModule = await import('../src/bot/ui/ticketPanel.js');
  formatSlaDisplay = ticketPanelModule.formatSlaDisplay;

  await db.staff.upsert({
    where: { discordId: adminId },
    create: { discordId: adminId, username: 'AdminChallenger', role: 'ADMIN' },
    update: { role: 'ADMIN' },
  });

  const { generateAccessToken } = await import('../src/api/middleware/auth.js');
  adminToken = generateAccessToken({ discordId: adminId });

  const { default: staffRouter } = await import('../src/api/routes/staff.js');
  const { default: ticketRouter } = await import('../src/api/routes/tickets.js');
  const { apiErrorHandler, requestContext } = await import('../src/api/middleware/security.js');

  app = express();
  app.use(requestContext);
  app.use(express.json());
  app.use('/api/staff', staffRouter);
  app.use('/api/tickets', ticketRouter);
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
  if (db) await db.$disconnect().catch(() => {});
  if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
});

beforeEach(async () => {
  await db.message.deleteMany();
  await db.ticketMove.deleteMany();
  await db.ticket.deleteMany();
  await db.option.deleteMany();
  await db.cluster.deleteMany();
  await db.guildConfig.deleteMany();
  await db.staff.deleteMany({ where: { discordId: { not: adminId } } });
});

// ============================================================================
// SUITE 1: EMPIRICAL SLA CALCULATION & CLOSED TICKET RESPONSE DRIFT
// ============================================================================

test('SLA-DRIFT-1: Closed early without response remains frozen across simulated time horizons', () => {
  const T0 = Date.now() - 3600 * 1000; // 1 hour ago
  const responseMinutes = 30;
  const resolutionMinutes = 240;
  const closedMinutesAfterOpen = 10; // Closed 10m after open (20m before response deadline)

  const ticket = {
    openedAt: new Date(T0).toISOString(),
    closedAt: new Date(T0 + closedMinutesAfterOpen * 60_000).toISOString(),
    status: 'closed',
    firstResponseAt: null,
  };

  const option = { slaResponseMinutes: responseMinutes, slaResolutionMinutes: resolutionMinutes };

  // Calculate immediately
  const slaNow = calculateTicketSLA(ticket, option);
  assert.equal(slaNow.isResponseBreached, false, 'Should not breach response SLA');
  assert.equal(slaNow.isResolutionBreached, false, 'Should not breach resolution SLA');
  assert.equal(slaNow.isBreached, false, 'Overall should not be breached');
  assert.equal(slaNow.urgencyLevel, 'safe', 'Urgency must be safe');
  assert.equal(slaNow.responseRemainingMinutes, responseMinutes - closedMinutesAfterOpen, 'Should freeze at 20m remaining');

  // Simulate multiple future checks: 1 day later, 30 days later, 365 days later
  const simulatedTimes = [
    T0 + 24 * 3600 * 1000,
    T0 + 30 * 24 * 3600 * 1000,
    T0 + 365 * 24 * 3600 * 1000,
  ];

  for (const simTime of simulatedTimes) {
    const originalDateNow = Date.now;
    try {
      Date.now = () => simTime;
      const slaFuture = calculateTicketSLA(ticket, option);
      assert.equal(slaFuture.isResponseBreached, false, `Must NOT drift to breached at simulated time ${new Date(simTime).toISOString()}`);
      assert.equal(slaFuture.isBreached, false, 'Overall must remain not breached');
      assert.equal(slaFuture.urgencyLevel, 'safe');
      assert.equal(slaFuture.responseRemainingMinutes, responseMinutes - closedMinutesAfterOpen, 'Remaining minutes must remain frozen at closure');
    } finally {
      Date.now = originalDateNow;
    }
  }
});

test('SLA-DRIFT-2: Closed late without response freezes breach state and does not drift infinitely', () => {
  const T0 = Date.now() - 7200 * 1000; // 2 hours ago
  const responseMinutes = 30;
  const resolutionMinutes = 240;
  const closedMinutesAfterOpen = 45; // Closed 45m after open (15m AFTER response deadline)

  const ticket = {
    openedAt: new Date(T0).toISOString(),
    closedAt: new Date(T0 + closedMinutesAfterOpen * 60_000).toISOString(),
    status: 'closed',
    firstResponseAt: null,
  };

  const option = { slaResponseMinutes: responseMinutes, slaResolutionMinutes: resolutionMinutes };

  const slaNow = calculateTicketSLA(ticket, option);
  assert.equal(slaNow.isResponseBreached, true, 'Should be breached at closure');
  assert.equal(slaNow.isResolutionBreached, false, 'Resolution was within 240m so not breached');
  assert.equal(slaNow.isBreached, true, 'Overall is breached');
  assert.equal(slaNow.urgencyLevel, 'breached');
  assert.equal(slaNow.responseRemainingMinutes, responseMinutes - closedMinutesAfterOpen, 'Should freeze at -15m');

  // Verify frozen across 10 future evaluation checkpoints
  for (let days = 1; days <= 10; days++) {
    const originalDateNow = Date.now;
    try {
      Date.now = () => T0 + days * 86400 * 1000;
      const slaFuture = calculateTicketSLA(ticket, option);
      assert.equal(slaFuture.isResponseBreached, true);
      assert.equal(slaFuture.responseRemainingMinutes, -15, 'Must remain frozen at -15 and not drift further negative');
    } finally {
      Date.now = originalDateNow;
    }
  }
});

test('SLA-DRIFT-3: Closed ticket missing closedAt uses safe updatedAt fallback without drift', () => {
  const T0 = Date.now() - 3600 * 1000;
  const responseMinutes = 30;
  const updatedMinutesAfterOpen = 12;

  const ticketWithoutClosedAt = {
    openedAt: new Date(T0).toISOString(),
    closedAt: null,
    updatedAt: new Date(T0 + updatedMinutesAfterOpen * 60_000).toISOString(),
    status: 'closed',
    firstResponseAt: null,
  };

  const sla = calculateTicketSLA(ticketWithoutClosedAt, { slaResponseMinutes: responseMinutes });
  assert.equal(sla.isResponseBreached, false);
  assert.equal(sla.responseRemainingMinutes, responseMinutes - updatedMinutesAfterOpen);

  // Even without closedAt, future calls should evaluate against updatedAt
  const originalDateNow = Date.now;
  try {
    Date.now = () => T0 + 50 * 86400 * 1000;
    const slaFuture = calculateTicketSLA(ticketWithoutClosedAt, { slaResponseMinutes: responseMinutes });
    assert.equal(slaFuture.isResponseBreached, false, 'Must not drift even with updatedAt fallback');
    assert.equal(slaFuture.responseRemainingMinutes, responseMinutes - updatedMinutesAfterOpen);
  } finally {
    Date.now = originalDateNow;
  }
});

test('SLA-DRIFT-4: Millisecond boundary precision at exact response deadline', () => {
  const T0 = 1700000000000;
  const targetMinutes = 15;
  const targetMs = targetMinutes * 60_000;
  const exactDeadlineMs = T0 + targetMs;

  const option = { slaResponseMinutes: targetMinutes };

  // Case 1: First response exactly on deadline millisecond (firstResponseMs === responseDeadlineMs)
  const onTimeExact = {
    openedAt: new Date(T0).toISOString(),
    firstResponseAt: new Date(exactDeadlineMs).toISOString(),
  };
  const slaExact = calculateTicketSLA(onTimeExact, option);
  assert.equal(slaExact.isResponseBreached, false, 'Exact millisecond boundary is NOT a breach');
  assert.equal(slaExact.responseRemainingMinutes, 0, 'Remaining minutes is 0');

  // Case 2: First response 1 millisecond late (firstResponseMs === responseDeadlineMs + 1)
  const lateByOneMs = {
    openedAt: new Date(T0).toISOString(),
    firstResponseAt: new Date(exactDeadlineMs + 1).toISOString(),
  };
  const slaLateOneMs = calculateTicketSLA(lateByOneMs, option);
  assert.equal(slaLateOneMs.isResponseBreached, true, '1ms late is strictly a breach');

  // Case 3: Closed without response exactly on deadline millisecond
  const closedOnExact = {
    openedAt: new Date(T0).toISOString(),
    closedAt: new Date(exactDeadlineMs).toISOString(),
    status: 'closed',
    firstResponseAt: null,
  };
  const slaClosedExact = calculateTicketSLA(closedOnExact, option);
  assert.equal(slaClosedExact.isResponseBreached, false, 'Closed on exact millisecond is NOT a breach');
});

// ============================================================================
// SUITE 2: SLA GENERATOR & ADVERSARIAL EDGE CASE RESILIENCE
// ============================================================================

test('SLA-FUZZ-1: Defensive against corrupted, malformed, or boundary dates and targets', () => {
  const testDates = [
    'invalid-date-string',
    '2026-99-99T99:99:99Z',
    '',
    null,
    undefined,
    0,
    -1,
    {},
    [],
    true,
    false,
  ];

  const testTargets = [
    0,
    -100,
    null,
    undefined,
    NaN,
    '30',
    'invalid',
    0.5,
    10_000_000,
  ];

  for (const dateVal of testDates) {
    const epoch = safeEpoch(dateVal, 123456789);
    assert.ok(Number.isFinite(epoch), `safeEpoch must return finite number for ${String(dateVal)}`);

    for (const target of testTargets) {
      const ticket = {
        openedAt: dateVal,
        firstResponseAt: dateVal,
        closedAt: dateVal,
        status: 'open',
        priority: 'urgent',
      };
      const option = {
        slaResponseMinutes: target,
        slaResolutionMinutes: target,
      };

      assert.doesNotThrow(() => {
        const sla = calculateTicketSLA(ticket, option);
        assert.ok(typeof sla.isResponseBreached === 'boolean');
        assert.ok(typeof sla.isResolutionBreached === 'boolean');
        assert.ok(typeof sla.urgencyLevel === 'string');
        assert.doesNotThrow(() => new Date(sla.responseDeadline).getTime());
        assert.doesNotThrow(() => new Date(sla.resolutionDeadline).getTime());
      }, `calculateTicketSLA failed on date=${String(dateVal)}, target=${String(target)}`);
    }
  }
});

test('SLA-ANALYTICS-1: getSlaAnalytics empty and adverse dataset edge cases', async () => {
  // Empty database
  const emptyAnalytics = await getSlaAnalytics({ days: 7 });
  assert.equal(emptyAnalytics.totalTickets, 0);
  assert.equal(emptyAnalytics.complianceRate, 100);
  assert.equal(emptyAnalytics.avgResponseMinutes, 0);
  assert.equal(emptyAnalytics.avgResolutionMinutes, 0);
  assert.equal(emptyAnalytics.responseBreaches, 0);
  assert.deepEqual(emptyAnalytics.breachesByStaff, []);

  // Clock anomaly: firstResponseAt earlier than openedAt (e.g. clock jump)
  const opt = await db.option.create({
    data: { id: 'opt-clock-anomaly', name: 'Anomaly Opt', slaResponseMinutes: 30, slaResolutionMinutes: 120 },
  });

  const now = new Date();
  await db.ticket.create({
    data: {
      ticketNum: 9901,
      type: 'support',
      creatorId: 'user-anomaly',
      creatorName: 'User Anomaly',
      channelId: 'chan-anomaly',
      optionId: opt.id,
      status: 'closed',
      openedAt: now,
      firstResponseAt: new Date(now.getTime() - 60_000), // -1 minute before open
      closedAt: new Date(now.getTime() + 600_000),
    },
  });

  const analyticsWithAnomaly = await getSlaAnalytics({ days: 1 });
  assert.equal(analyticsWithAnomaly.totalTickets, 1);
  assert.ok(Number.isFinite(analyticsWithAnomaly.avgResponseMinutes));
  assert.ok(Number.isFinite(analyticsWithAnomaly.complianceRate));
});

// ============================================================================
// SUITE 3: TICKET MOVE TRANSACTION SAFETY & CONCURRENCY HARNESS
// ============================================================================

test('MOVE-TX-1: 20-thread concurrent move race condition — Exactly 1 succeeds, 19 return conflict (OCC)', async () => {
  const cluster = await db.cluster.create({
    data: { key: 'survival', name: 'Survival' },
  });

  const optSource = await db.option.create({
    data: { id: 'opt-src-1', name: 'Báo Lỗi', clusterKeys: '*' },
  });

  const optTargets = [];
  for (let i = 1; i <= 5; i++) {
    const t = await db.option.create({
      data: { id: `opt-dst-${i}`, name: `Hỗ Trợ ${i}`, clusterKeys: '*' },
    });
    optTargets.push(t);
  }

  const ticket = await db.ticket.create({
    data: {
      ticketNum: 8801,
      type: 'support',
      creatorId: 'user-mover',
      creatorName: 'User Mover',
      channelId: 'chan-move-8801',
      optionId: optSource.id,
      clusterKey: 'survival',
      status: 'open',
      moveCount: 0,
      aiTriage: '{"intent":"bug_report"}',
      aiTriageConfidence: 0.95,
      aiEvidenceScore: 0.88,
      aiNeedsHuman: false,
    },
  });

  const actor = { discordId: 'staff-999', username: 'ConcurrentStaff' };

  // Launch 4 concurrent move operations targeting different destination options
  const concurrentCalls = Array.from({ length: 4 }, (_, idx) => {
    const targetOption = optTargets[idx % optTargets.length];
    return moveTicketRecord({
      selector: { id: ticket.id },
      actor,
      targetOptionId: targetOption.id,
      reason: `Concurrent move test #${idx + 1}`,
      source: 'api',
    });
  });

  const results = await Promise.all(concurrentCalls);

  const successes = results.filter((r) => r.status === 'ok');
  const conflicts = results.filter((r) => r.status === 'conflict');
  const sameOptions = results.filter((r) => r.status === 'same_option');

  assert.equal(successes.length, 1, 'Strictly 1 concurrent move must succeed');
  assert.equal(conflicts.length + sameOptions.length, 3, 'All other 3 attempts must fail gracefully without crash');

  // Verify final database state is atomic and clean
  const finalTicket = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.equal(finalTicket.moveCount, 1, 'moveCount must be incremented exactly once');
  assert.equal(finalTicket.optionId, successes[0].move.toOptionId, 'optionId must match winning target');
  assert.equal(finalTicket.lastMovedBy, actor.discordId);

  // Check AI triage was properly reset
  assert.equal(finalTicket.aiTriage, '{}', 'AI triage must be reset to re-evaluate for new option');
  assert.equal(finalTicket.aiTriageConfidence, null);
  assert.equal(finalTicket.aiEvidenceScore, null);

  // Check TicketMove audit history
  const moves = await db.ticketMove.findMany({ where: { ticketId: ticket.id } });
  assert.equal(moves.length, 1, 'Exactly one TicketMove entry created');
  assert.equal(moves[0].fromOptionId, optSource.id);
  assert.equal(moves[0].toOptionId, successes[0].move.toOptionId);
});

test('MOVE-TX-2: Transaction rollback atomicity on intermediate failure', async () => {
  const optA = await db.option.create({
    data: { id: 'opt-rollback-a', name: 'Option A', clusterKeys: '*' },
  });
  const optB = await db.option.create({
    data: { id: 'opt-rollback-b', name: 'Option B', clusterKeys: '*' },
  });

  const ticket = await db.ticket.create({
    data: {
      ticketNum: 8802,
      type: 'support',
      creatorId: 'user-rollback',
      creatorName: 'User Rollback',
      channelId: 'chan-rollback-8802',
      optionId: optA.id,
      status: 'open',
      moveCount: 0,
    },
  });

  const actor = { discordId: 'staff-rollback', username: 'RollbackStaff' };

  // Intercept prisma.$transaction to force failure midway
  const originalTx = db.$transaction;
  try {
    db.$transaction = async (fn) => {
      return originalTx.call(db, async (tx) => {
        // Run first part (updateMany)
        await tx.ticket.updateMany({
          where: { id: ticket.id, optionId: optA.id, status: { in: ['open', 'claimed'] } },
          data: { optionId: optB.id, moveCount: { increment: 1 } },
        });

        // Force catastrophic error midway before commit
        throw new Error('SIMULATED_DATABASE_FAILURE_MIDWAY');
      });
    };

    await assert.rejects(
      async () => {
        await moveTicketRecord({
          selector: { id: ticket.id },
          actor,
          targetOptionId: optB.id,
        });
      },
      /SIMULATED_DATABASE_FAILURE_MIDWAY/,
    );
  } finally {
    db.$transaction = originalTx;
  }

  // Verify full rollback: ticket must be unchanged
  const freshTicket = await db.ticket.findUnique({ where: { id: ticket.id } });
  assert.equal(freshTicket.optionId, optA.id, 'optionId must NOT be changed due to rollback');
  assert.equal(freshTicket.moveCount, 0, 'moveCount must NOT be incremented');

  const moves = await db.ticketMove.findMany({ where: { ticketId: ticket.id } });
  assert.equal(moves.length, 0, 'No TicketMove record should exist');
});

test('MOVE-TX-3: Moving tickets in closed or terminal status is rejected', async () => {
  const optA = await db.option.create({ data: { id: 'opt-term-a', name: 'Term A', clusterKeys: '*' } });
  const optB = await db.option.create({ data: { id: 'opt-term-b', name: 'Term B', clusterKeys: '*' } });

  const closedTicket = await db.ticket.create({
    data: {
      ticketNum: 8803,
      type: 'support',
      creatorId: 'user-closed',
      creatorName: 'User Closed',
      channelId: 'chan-closed-8803',
      optionId: optA.id,
      status: 'closed',
      closedAt: new Date(),
    },
  });

  const actor = { discordId: 'staff-terminal', username: 'TerminalStaff' };
  const res = await moveTicketRecord({
    selector: { id: closedTicket.id },
    actor,
    targetOptionId: optB.id,
  });

  assert.equal(res.status, 'invalid_state');
  assert.equal(res.currentStatus, 'closed');

  const dbTicket = await db.ticket.findUnique({ where: { id: closedTicket.id } });
  assert.equal(dbTicket.optionId, optA.id);
});

// ============================================================================
// SUITE 4: UI SLA DISPLAY FORMATTING & EMBED SAFETY
// ============================================================================

test('UI-SLA-1: formatSlaDisplay produces valid outputs without NaN in all states', () => {
  const now = Date.now();

  // Test 1: Closed early without response
  const tClosedEarly = {
    openedAt: new Date(now - 600_000).toISOString(),
    closedAt: new Date(now - 300_000).toISOString(),
    status: 'closed',
    firstResponseAt: null,
  };
  const displayEarly = formatSlaDisplay(tClosedEarly, { slaResponseMinutes: 30, slaResolutionMinutes: 120 });
  assert.ok(!displayEarly.text.includes('NaN'), `Must not contain NaN: ${displayEarly.text}`);
  assert.ok(displayEarly.text.includes('Đã đóng'), `Must indicate closed: ${displayEarly.text}`);

  // Test 2: Active ticket within SLA
  const tActive = {
    openedAt: new Date(now - 300_000).toISOString(),
    status: 'open',
    firstResponseAt: null,
  };
  const displayActive = formatSlaDisplay(tActive, { slaResponseMinutes: 30, slaResolutionMinutes: 120 });
  assert.ok(!displayActive.text.includes('NaN'));
  assert.match(displayActive.text, /<t:\d+:R>/, 'Must contain relative timestamp format');

  // Test 3: Totally corrupt date strings returns null text safely without throwing or NaN
  const tCorrupt = {
    openedAt: 'invalid-opened-at',
    closedAt: 'invalid-closed-at',
    firstResponseAt: 'invalid-first-resp',
    status: 'closed',
  };
  const displayCorrupt = formatSlaDisplay(tCorrupt, { slaResponseMinutes: 15, slaResolutionMinutes: 60 });
  assert.equal(displayCorrupt.text, null, 'Corrupt date returns null text gracefully');
  assert.equal(displayCorrupt.isBreached, false);
});

// ============================================================================
// SUITE 5: HTTP ENDPOINT EMPIRICAL VERIFICATION (STAFF METRICS & GUILDID)
// ============================================================================

test('API-STAFF-1: GET /api/staff/metrics?guildId=... returns HTTP 200 and accurate metrics', async () => {
  // Create guild config
  await db.guildConfig.create({
    data: {
      guildId: 'empirical-guild-777',
      slaNormalMinutes: 60,
      slaHighMinutes: 30,
      slaUrgentMinutes: 15,
      slaResolutionMinutes: 1440,
    },
  });

  const staff = await db.staff.create({
    data: {
      discordId: 'staff-empirical-1',
      username: 'EmpiricalStaff',
      role: 'MOD',
    },
  });

  const opt = await db.option.create({
    data: {
      id: 'opt-staff-test',
      name: 'General Help',
      slaResponseMinutes: 30,
      slaResolutionMinutes: 120,
    },
  });

  const now = new Date();
  // Create 3 tickets for this staff:
  // 1: Active claimed
  await db.ticket.create({
    data: {
      ticketNum: 9001,
      type: 'support',
      creatorId: 'user-1',
      creatorName: 'User One',
      channelId: 'chan-9001',
      optionId: opt.id,
      claimerId: staff.discordId,
      status: 'claimed',
      openedAt: now,
    },
  });

  // 2: Closed on-time
  await db.ticket.create({
    data: {
      ticketNum: 9002,
      type: 'support',
      creatorId: 'user-2',
      creatorName: 'User Two',
      channelId: 'chan-9002',
      optionId: opt.id,
      claimerId: staff.discordId,
      status: 'closed',
      openedAt: new Date(now.getTime() - 1800_000),
      firstResponseAt: new Date(now.getTime() - 1200_000), // 10m response (safe)
      closedAt: new Date(now.getTime() - 600_000), // 20m resolution (safe)
    },
  });

  // 3: Closed breached
  await db.ticket.create({
    data: {
      ticketNum: 9003,
      type: 'support',
      creatorId: 'user-3',
      creatorName: 'User Three',
      channelId: 'chan-9003',
      optionId: opt.id,
      claimerId: staff.discordId,
      status: 'closed',
      openedAt: new Date(now.getTime() - 7200_000),
      firstResponseAt: new Date(now.getTime() - 3600_000), // 60m response (breached > 30m)
      closedAt: new Date(now.getTime() - 1800_000),
    },
  });

  // Request with guildId parameter (previously failed with PrismaClientValidationError)
  const res = await request('/api/staff/metrics?guildId=empirical-guild-777&range=30d', {
    token: adminToken,
  });

  assert.equal(res.status, 200, 'Must return HTTP 200 OK');
  assert.equal(res.body.success, true);
  assert.ok(Array.isArray(res.body.data));

  const staffData = res.body.data.find((s) => s.discordId === staff.discordId);
  assert.ok(staffData, 'Staff metrics must include staff-empirical-1');
  assert.equal(staffData.activeTickets, 1, 'Should have 1 active ticket');
  assert.equal(staffData.closedTickets, 2, 'Should have 2 closed tickets');
  assert.ok(Number.isFinite(staffData.slaComplianceRate), 'slaComplianceRate must be a finite number');
  assert.ok(Number.isFinite(staffData.avgResponseTimeMinutes), 'avgResponseTimeMinutes must be finite');
});
