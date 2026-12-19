import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let tempDir;
let databasePath;
let db;
let calculateTicketSLA;
let slaBreachWhere;
let slaResolutionBreachWhere;
let cutoffFromNow;
let moveTicketRecord;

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

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'challenger-m2-adv-'));
  databasePath = join(tempDir, 'test.db');
  await replayMigrations(databasePath);

  process.env.DATABASE_URL = `file:${databasePath.replaceAll('\\', '/')}`;
  process.env.JWT_SECRET = 'challenger-m2-adv-jwt-secret-at-least-32-chars';
  process.env.NODE_ENV = 'test';

  const dbModule = await import('../src/lib/db.js');
  db = dbModule.prisma;
  await db.$connect();

  const slaServiceModule = await import('../src/services/slaService.js');
  calculateTicketSLA = slaServiceModule.calculateTicketSLA;

  const policyModule = await import('../src/services/autoActionPolicy.js');
  slaBreachWhere = policyModule.slaBreachWhere;
  slaResolutionBreachWhere = policyModule.slaResolutionBreachWhere;
  cutoffFromNow = policyModule.cutoffFromNow;

  const ticketServiceModule = await import('../src/services/ticketService.js');
  moveTicketRecord = ticketServiceModule.moveTicketRecord;
});

after(async () => {
  if (db) {
    await db.$disconnect().catch(() => {});
  }
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('CHALLENGER 1: SLA Engine Boundary & Fallback Tests', async (t) => {
  await t.test('calculateTicketSLA handles null/undefined ticket gracefully', () => {
    const result = calculateTicketSLA(null);
    assert.equal(result.isBreached, false);
    assert.equal(result.isDualBreached, false);
    assert.equal(result.responseDeadline, null);
    assert.equal(result.resolutionDeadline, null);
    assert.equal(result.urgencyLevel, 'safe');
  });

  await t.test('calculateTicketSLA falls back across priority levels when option SLA is missing or <= 0', () => {
    const now = Date.now();
    const config = {
      slaUrgentMinutes: 10,
      slaHighMinutes: 45,
      slaNormalMinutes: 180,
      slaResolutionMinutes: 720,
    };

    // Priority: urgent, option SLA = 0
    const urgentTicket = {
      id: 't-u',
      priority: 'urgent',
      openedAt: new Date(now).toISOString(),
    };
    const slaUrgent = calculateTicketSLA(urgentTicket, { slaResponseMinutes: 0 }, config);
    const expectedUrgentDeadline = new Date(now + 10 * 60_000).toISOString();
    assert.equal(slaUrgent.responseDeadline, expectedUrgentDeadline);
    assert.equal(slaUrgent.resolutionDeadline, new Date(now + 720 * 60_000).toISOString());

    // Priority: high, option SLA = negative
    const highTicket = {
      id: 't-h',
      priority: 'high',
      openedAt: new Date(now).toISOString(),
    };
    const slaHigh = calculateTicketSLA(highTicket, { slaResponseMinutes: -15 }, config);
    assert.equal(slaHigh.responseDeadline, new Date(now + 45 * 60_000).toISOString());

    // Priority: normal, config null -> default 240m response and 1440m resolution
    const normalTicket = {
      id: 't-n',
      priority: 'normal',
      openedAt: new Date(now).toISOString(),
    };
    const slaNormal = calculateTicketSLA(normalTicket, null, null);
    assert.equal(slaNormal.responseDeadline, new Date(now + 240 * 60_000).toISOString());
    assert.equal(slaNormal.resolutionDeadline, new Date(now + 1440 * 60_000).toISOString());
  });

  await t.test('calculateTicketSLA urgency transition: safe -> warning -> critical -> breached', () => {
    const now = Date.now();
    const option = { slaResponseMinutes: 100, slaResolutionMinutes: 500 };

    // Case 1: 80m left -> safe (> 60m)
    const tSafe = { openedAt: new Date(now - 20 * 60_000).toISOString() };
    assert.equal(calculateTicketSLA(tSafe, option).urgencyLevel, 'safe');

    // Case 2: 40m left -> warning (<= 60m and > 15m)
    const tWarn = { openedAt: new Date(now - 60 * 60_000).toISOString() };
    assert.equal(calculateTicketSLA(tWarn, option).urgencyLevel, 'warning');

    // Case 3: 10m left -> critical (<= 15m)
    const tCrit = { openedAt: new Date(now - 90 * 60_000).toISOString() };
    assert.equal(calculateTicketSLA(tCrit, option).urgencyLevel, 'critical');

    // Case 4: -5m left -> breached
    const tBreach = { openedAt: new Date(now - 105 * 60_000).toISOString() };
    const slaBreach = calculateTicketSLA(tBreach, option);
    assert.equal(slaBreach.urgencyLevel, 'breached');
    assert.equal(slaBreach.isResponseBreached, true);
    assert.equal(slaBreach.isBreached, true);
  });

  await t.test('Urgency shifts to resolution countdown once firstResponseAt is achieved', () => {
    const now = Date.now();
    const option = { slaResponseMinutes: 30, slaResolutionMinutes: 120 };
    // Ticket opened 110m ago, but first response was given at 10m (safe).
    // Resolution deadline is 120m, so only 10m remains before resolution breach!
    const ticket = {
      openedAt: new Date(now - 110 * 60_000).toISOString(),
      firstResponseAt: new Date(now - 100 * 60_000).toISOString(),
    };
    const sla = calculateTicketSLA(ticket, option);
    assert.equal(sla.isResponseBreached, false);
    assert.equal(sla.isResolutionBreached, false);
    assert.ok(sla.resolutionRemainingMinutes <= 10 && sla.resolutionRemainingMinutes >= 9);
    // Because resolution has <= 10m left, urgency should be critical!
    assert.equal(sla.urgencyLevel, 'critical');
  });

  await t.test('Remediated: closed tickets without response evaluate response breach against closed time (no drift)', () => {
    const now = Date.now();
    // Ticket opened 120 minutes ago.
    // Closed at 10 minutes (before response target of 30 minutes).
    // firstResponseAt was never set (e.g. user closed it or staff closed without replying).
    const closedEarlyWithoutResponse = {
      openedAt: new Date(now - 120 * 60_000).toISOString(),
      closedAt: new Date(now - 110 * 60_000).toISOString(),
      firstResponseAt: null,
    };
    const sla = calculateTicketSLA(closedEarlyWithoutResponse, { slaResponseMinutes: 30, slaResolutionMinutes: 240 });
    // Remediated behavior: response was checked against closed time, so closed before response target is NOT breached
    assert.equal(sla.isResolutionBreached, false);
    assert.equal(sla.isResponseBreached, false);
    assert.equal(sla.isBreached, false);
    assert.equal(sla.urgencyLevel, 'safe');
  });
});

test('CHALLENGER 1: Dual Breach Scenarios & Escalation Logic', async (t) => {
  await t.test('calculateTicketSLA accurately identifies dual breach when both SLAs are exceeded', () => {
    const now = Date.now();
    const ticket = {
      id: 'dual-1',
      openedAt: new Date(now - 300 * 60_000).toISOString(),
      firstResponseAt: null,
      closedAt: null,
    };
    const option = {
      slaResponseMinutes: 30,
      slaResolutionMinutes: 120,
    };
    const sla = calculateTicketSLA(ticket, option);
    assert.equal(sla.isResponseBreached, true);
    assert.equal(sla.isResolutionBreached, true);
    assert.equal(sla.isBreached, true);
    assert.equal(sla.isDualBreached, true);
    assert.equal(sla.urgencyLevel, 'breached');
  });

  await t.test('calculateTicketSLA single breach vs dual breach distinction', () => {
    const now = Date.now();
    const option = { slaResponseMinutes: 30, slaResolutionMinutes: 120 };

    // Response breach only (opened 50m ago, resolution not yet breached)
    const tRespOnly = {
      openedAt: new Date(now - 50 * 60_000).toISOString(),
      firstResponseAt: null,
      closedAt: null,
    };
    const slaResp = calculateTicketSLA(tRespOnly, option);
    assert.equal(slaResp.isResponseBreached, true);
    assert.equal(slaResp.isResolutionBreached, false);
    assert.equal(slaResp.isDualBreached, false);
    assert.equal(slaResp.isBreached, true);

    // Resolution breach only (first response was met within 15m, but resolution exceeded 120m)
    const tResOnly = {
      openedAt: new Date(now - 150 * 60_000).toISOString(),
      firstResponseAt: new Date(now - 135 * 60_000).toISOString(),
      closedAt: null,
    };
    const slaRes = calculateTicketSLA(tResOnly, option);
    assert.equal(slaRes.isResponseBreached, false);
    assert.equal(slaRes.isResolutionBreached, true);
    assert.equal(slaRes.isDualBreached, false);
    assert.equal(slaRes.isBreached, true);
  });

  await t.test('Auto-action policy predicates: slaBreachWhere vs slaResolutionBreachWhere query isolation', () => {
    const nowMs = Date.now();
    const cutoff = cutoffFromNow(nowMs, 30, 60_000);

    const respWhere = slaBreachWhere('ticket-xyz', cutoff);
    assert.equal(respWhere.id, 'ticket-xyz');
    assert.equal(respWhere.firstResponseAt, null);
    assert.equal(respWhere.slaBreachedAt, null); // Once response breach sets slaBreachedAt, this predicate stops matching!

    const resWhere = slaResolutionBreachWhere('ticket-xyz', cutoff);
    assert.equal(resWhere.id, 'ticket-xyz');
    assert.equal(resWhere.closedAt, null);
    assert.equal(resWhere.slaBreachedAt, undefined); // Resolution breach is NOT blocked by slaBreachedAt being set!
  });
});

test('CHALLENGER 1: Ticket Move Transaction Safety & Concurrency', async (t) => {
  const guildId = `test-guild-${Date.now()}`;
  const now = new Date();

  // Create test options in isolated DB
  const optionA = await db.option.create({
    data: {
      id: `opt-a-${Date.now()}`,
      name: 'Option Alpha',
      clusterKeys: 'skyblock,survival',
      isActive: true,
      slaResponseMinutes: 30,
      slaResolutionMinutes: 120,
    },
  });

  const optionB = await db.option.create({
    data: {
      id: `opt-b-${Date.now()}`,
      name: 'Option Beta',
      clusterKeys: 'skyblock,survival',
      isActive: true,
      slaResponseMinutes: 60,
      slaResolutionMinutes: 240,
    },
  });

  const optionIsolatedCluster = await db.option.create({
    data: {
      id: `opt-iso-${Date.now()}`,
      name: 'Option Prison Only',
      clusterKeys: 'prison',
      isActive: true,
      slaResponseMinutes: 15,
      slaResolutionMinutes: 60,
    },
  });

  const optionInactive = await db.option.create({
    data: {
      id: `opt-inact-${Date.now()}`,
      name: 'Option Disabled',
      clusterKeys: '*',
      isActive: false,
    },
  });

  const testTicket = await db.ticket.create({
    data: {
      id: `ticket-move-${Date.now()}`,
      ticketNum: Math.floor(Math.random() * 9000) + 1000,
      clusterKey: 'survival',
      option: { connect: { id: optionA.id } },
      creatorId: '111122223333444455',
      creatorName: 'TestUser',
      status: 'open',
      type: 'support',
      priority: 'normal',
      openedAt: now,
      moveCount: 0,
      aiTriage: '{"intent":"help"}',
      aiTriageConfidence: 0.95,
      aiEvidenceScore: 0.88,
    },
  });

  const actor = {
    discordId: '999988887777666655',
    username: 'StaffMember',
    kind: 'staff',
  };

  await t.test('1. Successful atomic ticket move updates ticket and records TicketMove in same transaction', async () => {
    const moveRes = await moveTicketRecord({
      selector: { id: testTicket.id },
      actor,
      targetOptionId: optionB.id,
      reason: 'Re-routing to Beta support queue',
      source: 'dashboard',
    });

    assert.equal(moveRes.status, 'ok');
    assert.equal(moveRes.ticket.optionId, optionB.id);
    assert.equal(moveRes.ticket.moveCount, 1);
    assert.equal(moveRes.ticket.aiTriage, '{}');
    assert.equal(moveRes.ticket.aiTriageConfidence, null);
    assert.equal(moveRes.ticket.aiEvidenceScore, null);

    // Verify move record was created atomically in database
    const moveHistory = await db.ticketMove.findMany({
      where: { ticketId: testTicket.id },
    });
    assert.equal(moveHistory.length, 1);
    assert.equal(moveHistory[0].fromOptionId, optionA.id);
    assert.equal(moveHistory[0].toOptionId, optionB.id);
    assert.equal(moveHistory[0].reason, 'Re-routing to Beta support queue');
    assert.equal(moveHistory[0].movedById, actor.discordId);
  });

  await t.test('2. Cluster mismatch validation blocks move without database changes', async () => {
    // Ticket is on 'survival' cluster. Target option requires 'prison'.
    const mismatchRes = await moveTicketRecord({
      selector: { id: testTicket.id },
      actor,
      targetOptionId: optionIsolatedCluster.id,
      reason: 'Should be blocked',
    });

    assert.equal(mismatchRes.status, 'cluster_mismatch');
    assert.equal(mismatchRes.clusterKey, 'survival');

    // Verify ticket did not move
    const freshTicket = await db.ticket.findUnique({ where: { id: testTicket.id } });
    assert.equal(freshTicket.optionId, optionB.id);
    assert.equal(freshTicket.moveCount, 1); // Still 1 from previous test
  });

  await t.test('3. Same option guard rejects redundant moves', async () => {
    const sameRes = await moveTicketRecord({
      selector: { id: testTicket.id },
      actor,
      targetOptionId: optionB.id, // Already optionB
    });

    assert.equal(sameRes.status, 'same_option');
  });

  await t.test('4. Inactive or non-existent target option rejects move', async () => {
    const inactiveRes = await moveTicketRecord({
      selector: { id: testTicket.id },
      actor,
      targetOptionId: optionInactive.id,
    });
    assert.equal(inactiveRes.status, 'target_not_found');

    const nonExistentRes = await moveTicketRecord({
      selector: { id: testTicket.id },
      actor,
      targetOptionId: 'non-existent-opt-id',
    });
    assert.equal(nonExistentRes.status, 'target_not_found');
  });

  await t.test('5. Moving closed ticket rejects with invalid_state', async () => {
    const closedTicket = await db.ticket.create({
      data: {
        id: `ticket-closed-${Date.now()}`,
        ticketNum: Math.floor(Math.random() * 9000) + 1000,
        clusterKey: 'survival',
        option: { connect: { id: optionA.id } },
        creatorId: '111122223333444455',
        creatorName: 'ClosedUser',
        status: 'closed',
        type: 'support',
        closedAt: now,
      },
    });

    const closedRes = await moveTicketRecord({
      selector: { id: closedTicket.id },
      actor,
      targetOptionId: optionB.id,
    });
    assert.equal(closedRes.status, 'invalid_state');
    assert.equal(closedRes.currentStatus, 'closed');
  });

  await t.test('6. Concurrent move collision: optimistic concurrency guard prevents race conditions', async () => {
    // Both operations try to move from optionB to different targets simultaneously
    const optionC = await db.option.create({
      data: {
        id: `opt-c-${Date.now()}`,
        name: 'Option Gamma',
        clusterKeys: '*',
        isActive: true,
      },
    });

    const [res1, res2] = await Promise.all([
      moveTicketRecord({
        selector: { id: testTicket.id },
        actor: { ...actor, username: 'Staff-1' },
        targetOptionId: optionA.id,
        reason: 'Move by Staff 1',
      }),
      moveTicketRecord({
        selector: { id: testTicket.id },
        actor: { ...actor, username: 'Staff-2' },
        targetOptionId: optionC.id,
        reason: 'Move by Staff 2',
      }),
    ]);

    // Exactly one should succeed, and one should get 'conflict' or 'same_option'
    const statuses = [res1.status, res2.status];
    assert.ok(statuses.includes('ok'), `At least one move should succeed: ${JSON.stringify(statuses)}`);
    assert.ok(
      statuses.includes('conflict') || statuses.includes('same_option'),
      `The conflicting move should be detected as conflict: ${JSON.stringify(statuses)}`
    );

    // Verify ticket integrity in database
    const finalTicket = await db.ticket.findUnique({ where: { id: testTicket.id } });
    assert.ok([optionA.id, optionC.id].includes(finalTicket.optionId));
    assert.equal(finalTicket.moveCount, 2); // Initial move was 1, only 1 of the concurrent moves should have incremented to 2!

    const totalMoves = await db.ticketMove.count({ where: { ticketId: testTicket.id } });
    assert.equal(totalMoves, 2); // Exactly 2 move history rows, no orphan or half-committed rows!
  });

  await t.test('7. Atomic Rollback Verification: if transaction fails midway, ticket is not corrupted', async () => {
    // Create a standalone ticket
    const rollbackTicket = await db.ticket.create({
      data: {
        id: `ticket-rollback-${Date.now()}`,
        ticketNum: Math.floor(Math.random() * 9000) + 1000,
        clusterKey: 'survival',
        option: { connect: { id: optionA.id } },
        creatorId: '111122223333444455',
        creatorName: 'RollbackUser',
        status: 'open',
        type: 'support',
        priority: 'normal',
        openedAt: now,
        moveCount: 0,
      },
    });

    // Mock prisma.$transaction to simulate an unexpected error during tx execution
    const originalTransaction = db.$transaction;
    try {
      db.$transaction = async (fn) => {
        // Run real transaction up to error
        return await originalTransaction.call(db, async (tx) => {
          // Perform ticket update
          await tx.ticket.updateMany({
            where: { id: rollbackTicket.id, optionId: optionA.id },
            data: { optionId: optionB.id, moveCount: { increment: 1 } },
          });
          // Intentionally throw error before commit
          throw new Error('Simulated database crash before commit');
        });
      };

      await assert.rejects(
        async () => {
          await moveTicketRecord({
            selector: { id: rollbackTicket.id },
            actor,
            targetOptionId: optionB.id,
          });
        },
        /Simulated database crash before commit/
      );

      // Verify rollback: ticket must still have original optionA and moveCount 0
      const ticketAfterRollback = await db.ticket.findUnique({ where: { id: rollbackTicket.id } });
      assert.equal(ticketAfterRollback.optionId, optionA.id, 'OptionId must not be changed on rollback');
      assert.equal(ticketAfterRollback.moveCount, 0, 'MoveCount must not be incremented on rollback');

      // No move record should exist
      const moves = await db.ticketMove.findMany({ where: { ticketId: rollbackTicket.id } });
      assert.equal(moves.length, 0, 'No TicketMove record should exist after rollback');
    } finally {
      db.$transaction = originalTransaction;
    }
  });
});

test('CHALLENGER 1: SLA Analytics & Metric Aggregation Integrity', async (t) => {
  const slaServiceModule = await import('../src/services/slaService.js');
  const getSlaAnalytics = slaServiceModule.getSlaAnalytics;

  const clusterKey = `cluster-sla-${Date.now()}`;
  const now = Date.now();
  const staff1 = 'staff-111111111111111111';
  const staff2 = 'staff-222222222222222222';

  const option = await db.option.create({
    data: {
      id: `opt-analytics-${Date.now()}`,
      name: 'Analytics Option',
      clusterKeys: clusterKey,
      isActive: true,
      slaResponseMinutes: 30,
      slaResolutionMinutes: 120,
    },
  });

  // Ticket 1: Fully Compliant (responded in 10m <= 30m, closed in 40m <= 120m)
  await db.ticket.create({
    data: {
      id: `t-comp-${Date.now()}`,
      ticketNum: Math.floor(Math.random() * 9000) + 1000,
      clusterKey,
      option: { connect: { id: option.id } },
      creatorId: 'user-1',
      creatorName: 'User1',
      claimerId: staff1,
      claimerName: 'StaffOne',
      status: 'closed',
      type: 'support',
      priority: 'normal',
      openedAt: new Date(now - 100 * 60_000),
      firstResponseAt: new Date(now - 90 * 60_000), // 10m response
      closedAt: new Date(now - 60 * 60_000), // 40m resolution
    },
  });

  // Ticket 2: Response Breached (responded in 45m > 30m, closed in 80m <= 120m)
  await db.ticket.create({
    data: {
      id: `t-resp-breach-${Date.now()}`,
      ticketNum: Math.floor(Math.random() * 9000) + 1000,
      clusterKey,
      option: { connect: { id: option.id } },
      creatorId: 'user-2',
      creatorName: 'User2',
      claimerId: staff1,
      claimerName: 'StaffOne',
      status: 'closed',
      type: 'support',
      priority: 'normal',
      openedAt: new Date(now - 100 * 60_000),
      firstResponseAt: new Date(now - 55 * 60_000), // 45m response
      closedAt: new Date(now - 20 * 60_000), // 80m resolution
    },
  });

  // Ticket 3: Resolution Breached (responded in 15m <= 30m, closed in 150m > 120m)
  await db.ticket.create({
    data: {
      id: `t-res-breach-${Date.now()}`,
      ticketNum: Math.floor(Math.random() * 9000) + 1000,
      clusterKey,
      option: { connect: { id: option.id } },
      creatorId: 'user-3',
      creatorName: 'User3',
      claimerId: staff2,
      claimerName: 'StaffTwo',
      status: 'closed',
      type: 'support',
      priority: 'normal',
      openedAt: new Date(now - 200 * 60_000),
      firstResponseAt: new Date(now - 185 * 60_000), // 15m response
      closedAt: new Date(now - 50 * 60_000), // 150m resolution
    },
  });

  // Ticket 4: Dual Breached (responded in 50m > 30m, closed in 160m > 120m)
  await db.ticket.create({
    data: {
      id: `t-dual-breach-${Date.now()}`,
      ticketNum: Math.floor(Math.random() * 9000) + 1000,
      clusterKey,
      option: { connect: { id: option.id } },
      creatorId: 'user-4',
      creatorName: 'User4',
      claimerId: staff2,
      claimerName: 'StaffTwo',
      status: 'closed',
      type: 'support',
      priority: 'normal',
      openedAt: new Date(now - 200 * 60_000),
      firstResponseAt: new Date(now - 150 * 60_000), // 50m response
      closedAt: new Date(now - 40 * 60_000), // 160m resolution
    },
  });

  const analytics = await getSlaAnalytics({
    clusterKey,
    optionId: option.id,
    days: 30,
  });

  assert.equal(analytics.totalTickets, 4, 'Total tickets evaluated must equal 4');
  assert.equal(analytics.responseBreaches, 2, 'Response breaches must equal 2 (Ticket 2, Ticket 4)');
  assert.equal(analytics.resolutionBreaches, 2, 'Resolution breaches must equal 2 (Ticket 3, Ticket 4)');
  assert.equal(analytics.dualBreaches, 1, 'Dual breaches must equal 1 (Ticket 4)');

  // Compliance rate: 1 out of 4 is completely compliant without any breach = 25.0%
  assert.equal(analytics.complianceRate, 25.0, 'Compliance rate must be 25.0%');

  // Average response time: (10 + 45 + 15 + 50) / 4 = 120 / 4 = 30m
  assert.equal(analytics.avgResponseMinutes, 30, 'Average response time must be 30 minutes');

  // Average resolution time: (40 + 80 + 150 + 160) / 4 = 430 / 4 = 107.5 -> rounded to 108m
  assert.equal(analytics.avgResolutionMinutes, 108, 'Average resolution time must be 108 minutes');

  // Staff breakdown validation
  assert.equal(analytics.breachesByStaff.length, 2);
  const staff1Stats = analytics.breachesByStaff.find((s) => s.staffId === staff1);
  const staff2Stats = analytics.breachesByStaff.find((s) => s.staffId === staff2);

  assert.equal(staff1Stats.totalClaimed, 2);
  assert.equal(staff1Stats.responseBreaches, 1);
  assert.equal(staff1Stats.resolutionBreaches, 0);
  assert.equal(staff1Stats.totalBreaches, 1);

  assert.equal(staff2Stats.totalClaimed, 2);
  assert.equal(staff2Stats.responseBreaches, 1);
  assert.equal(staff2Stats.resolutionBreaches, 2);
  assert.equal(staff2Stats.totalBreaches, 2);
});

