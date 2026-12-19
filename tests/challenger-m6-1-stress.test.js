/**
 * tests/challenger-m6-1-stress.test.js
 * 
 * Milestone 6 Challenger 1: Empirical Adversarial Stress Suite
 * Testing E2E Tiers 1-4 Suite for:
 * 1. Determinism, Concurrency & Flakiness across repeated iterations
 * 2. Tier 3 Cross-Feature Boundary & Adversarial Invariants
 * 3. Tier 4 Real-World Lifecycle Failure Modes & Negative Scenarios
 */

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/db.js';
import { calculateTicketSLA, getSlaAnalytics, safeEpoch } from '../src/services/slaService.js';
import { formatSlaDisplay } from '../src/bot/ui/ticketPanel.js';
import { slaBreachWhere, slaResolutionBreachWhere, autoEscalateWhere } from '../src/services/autoActionPolicy.js';
import {
  interpolateMacro,
  cleanMentions,
  parseFormData,
  getFormFieldValue,
} from '../src/services/macroInterpolator.js';
import { canViewInternal, hasPermission } from '../src/api/security/policyCore.js';
import {
  validateCandidateKnowledge,
  scrubSecretsAndPII,
  checkCompleteness,
  detectDuplicatesAndConflicts,
  hasNegationMismatch,
} from '../src/smartlearn/smartLearnQualityGate.js';
import {
  rankKnowledgeArticles,
  expandKnowledgeQuery,
} from '../src/smartlearn/knowledgeRetrieval.js';
import {
  generateGroundedTriageOrAnswer,
  validateGroundedClaims,
} from '../src/intelligence/groundedAnswer.js';
import {
  resilientDiscordRequest,
  DiscordCircuitOpenError,
  getCircuitBreakerStatus,
  resetCircuitBreaker,
} from '../src/lib/discord.js';
import { BotGuard } from '../src/bot/security/botGuard.js';
import { performHealthCheck } from '../src/lib/healthCheck.js';
import { collectSafeTelemetry, assertNoLeaks } from '../src/lib/safeTelemetry.js';
import { moveTicketRecord, claimTicketRecord, closeTicketRecord } from '../src/services/ticketService.js';
import { getOpenTicketLimit, DEFAULT_MAX_OPEN_TICKETS_PER_USER } from '../src/services/ticketLimit.js';

describe('Challenger 1: Empirical Stress Suite for E2E Tiers 1-4', () => {

  // ============================================================================
  // SECTION 1: DETERMINISM & REPETITIVE EXECUTION (ZERO FLAKINESS)
  // ============================================================================
  describe('1. Determinism & Repetitive Execution Harness', () => {

    test('Stress 1.1: 15 sequential SLA calculations produce 100% deterministic outputs', () => {
      const fixedNow = 1700000000000;
      const ticket = {
        openedAt: new Date(fixedNow - 45 * 60 * 1000),
        firstResponseAt: new Date(fixedNow - 15 * 60 * 1000),
        status: 'open',
      };
      const option = { slaResponseMinutes: 30, slaResolutionMinutes: 120 };

      const baseline = calculateTicketSLA(ticket, option);
      for (let i = 0; i < 15; i++) {
        const run = calculateTicketSLA(ticket, option);
        assert.equal(run.isResponseBreached, baseline.isResponseBreached);
        assert.equal(run.isResolutionBreached, baseline.isResolutionBreached);
        assert.equal(run.isBreached, baseline.isBreached);
      }
    });

    test('Stress 1.2: Multi-move chain (OptA -> OptB -> OptC) accumulates moveCount without race or lockup', async () => {
      const optA = await prisma.option.create({
        data: { name: 'Chall_OptA_' + Date.now(), discordCategoryId: 'catA_' + Date.now() },
      });
      const optB = await prisma.option.create({
        data: { name: 'Chall_OptB_' + Date.now(), discordCategoryId: 'catB_' + Date.now() },
      });
      const optC = await prisma.option.create({
        data: { name: 'Chall_OptC_' + Date.now(), discordCategoryId: 'catC_' + Date.now() },
      });

      const ticket = await prisma.ticket.create({
        data: {
          creatorId: '990000000000000001',
          creatorName: 'ChallengerPlayer',
          type: 'support',
          channelId: 'chan_chall_chain_' + Date.now(),
          optionId: optA.id,
          status: 'open',
          ticketNum: Math.floor(Math.random() * 800000) + 100000,
        },
      });

      const staff = { discordId: 'staff_chall_1', username: 'ChallengerMod', role: 'ADMIN' };

      // Move 1: OptA -> OptB
      const m1 = await moveTicketRecord({
        selector: { id: ticket.id },
        actor: staff,
        user: staff,
        targetOptionId: optB.id,
        reason: 'Move 1',
      });
      assert.equal(m1.status, 'ok');
      assert.equal(m1.ticket.moveCount, 1);
      assert.equal(m1.ticket.optionId, optB.id);

      // Move 2: OptB -> OptC
      const m2 = await moveTicketRecord({
        selector: { id: ticket.id },
        actor: staff,
        user: staff,
        targetOptionId: optC.id,
        reason: 'Move 2',
      });
      assert.equal(m2.status, 'ok');
      assert.equal(m2.ticket.moveCount, 2);
      assert.equal(m2.ticket.optionId, optC.id);

      // Move 3: OptC -> OptA
      const m3 = await moveTicketRecord({
        selector: { id: ticket.id },
        actor: staff,
        user: staff,
        targetOptionId: optA.id,
        reason: 'Move 3',
      });
      assert.equal(m3.status, 'ok');
      assert.equal(m3.ticket.moveCount, 3);
      assert.equal(m3.ticket.optionId, optA.id);

      // Verify DB persistence of moves
      const moves = await prisma.ticketMove.findMany({
        where: { ticketId: ticket.id },
        orderBy: { createdAt: 'asc' },
      });
      assert.equal(moves.length, 3);
    });
  });

  // ============================================================================
  // SECTION 2: TIER 3 CROSS-FEATURE ADVERSARIAL STRESS
  // ============================================================================
  describe('2. Tier 3 Cross-Feature Adversarial Scenarios', () => {

    test('Stress 2.1: Macro interpolation under adversarial payloads (null form, deep nested keys, XSS, prototype pollution)', () => {
      const template = 'User: {user.name}, Staff: {staff.name}, Form: {form.ign}, NonExistent: {form.missing}';
      
      // Null formData
      const nullFormRes = interpolateMacro(template, {
        user: { name: 'Bob' },
        staff: { name: 'Alice' },
        formData: null,
      });
      assert.ok(nullFormRes.includes('User: Bob'));
      assert.ok(nullFormRes.includes('Staff: Alice'));
      assert.ok(nullFormRes.includes('Form: ')); // safely empty

      // Malicious prototype pollution payload and XSS raw string
      const evilContext = {
        formData: JSON.stringify({
          __proto__: { hacked: true },
          constructor: { prototype: { admin: true } },
          ign: '<script>alert("xss")</script>',
          details: { nested: 'secret' },
        }),
      };
      const evilRes = interpolateMacro('{form.__proto__} {form.constructor} {form.ign} {form.details.nested}', evilContext);
      assert.equal(Object.prototype.hacked, undefined, 'Prototype must not be polluted');
      assert.equal(Object.prototype.admin, undefined, 'Object constructor must not be polluted');
      assert.ok(evilRes.includes('<script>alert("xss")</script>'), 'String payload is safely interpolated');
      assert.ok(!evilRes.includes('secret'), 'Nested path traversal is rejected defensively');
    });

    test('Stress 2.2: Quality Gate Negation Mismatch detection on contradictory statements', () => {
      // Direct verification of hasNegationMismatch
      const affirmed = 'Người chơi có thể chuyển vật phẩm giữa các cụm máy chủ.';
      const negated = 'Người chơi không thể chuyển vật phẩm giữa các cụm máy chủ.';

      const mismatch = hasNegationMismatch(affirmed, negated);
      assert.equal(mismatch, true, 'Must detect negation contradiction between "có thể" and "không thể"');

      // Both negated -> no mismatch
      const bothNegated = hasNegationMismatch(negated, negated);
      assert.equal(bothNegated, false);
    });

    test('Stress 2.3: Anti-Raid velocity isolation across different guilds', () => {
      const guild1 = 'guild_iso_1_' + Date.now();
      const guild2 = 'guild_iso_2_' + Date.now();

      // Trigger burst on Guild 1
      for (let i = 0; i < 4; i++) {
        BotGuard.checkGuildTicketVelocity(guild1, {
          spikeBurstThreshold: 4,
          spikeWindowMs: 10_000,
          lockdownDurationMs: 60_000,
        });
      }

      // Guild 1 is locked
      const check1 = BotGuard.checkGuildTicketVelocity(guild1);
      assert.equal(check1.isRaidLocked, true);
      assert.equal(check1.allowed, false);
      assert.equal(BotGuard.isGuildInRaidLockdown(guild1), true);

      // Guild 2 is completely clean and allowed
      const check2 = BotGuard.checkGuildTicketVelocity(guild2);
      assert.equal(check2.allowed, true);
      assert.equal(Boolean(check2.isRaidLocked), false);
      assert.equal(BotGuard.isGuildInRaidLockdown(guild2), false);

      BotGuard.resetGuildSpike(guild1);
      BotGuard.resetGuildSpike(guild2);
    });
  });

  // ============================================================================
  // SECTION 3: TIER 4 LIFECYCLE ADVERSARIAL STRESS & NEGATIVE SCENARIOS
  // ============================================================================
  describe('3. Tier 4 Real-World Lifecycle Failure Modes', () => {

    test('Stress 3.1: Tier 4 negative branch: Delayed first response triggers genuine SLA breach', () => {
      const openedAt = new Date('2026-10-16T10:00:00Z');
      const option = { slaResponseMinutes: 30, slaResolutionMinutes: 120 };

      // Alice opened ticket at 10:00. Bob did NOT reply until 10:45 (45 mins > 30 mins)
      const lateReplyAt = new Date('2026-10-16T10:45:00Z');
      const breachedTicket = {
        openedAt,
        firstResponseAt: lateReplyAt,
        status: 'open',
      };

      const sla = calculateTicketSLA(breachedTicket, option);
      assert.equal(sla.isResponseBreached, true, 'Late reply must flag response breach');
      assert.equal(sla.isBreached, true);
      assert.equal(sla.urgencyLevel, 'breached');
      assert.equal(sla.responseRemainingMinutes, -15);
    });

    test('Stress 3.2: Tier 4 negative branch: Double closing ticket is rejected defensively', async () => {
      const opt = await prisma.option.create({
        data: { name: 'Chall_DoubleCloseOpt_' + Date.now(), discordCategoryId: 'cat_dc_' + Date.now() },
      });

      const ticket = await prisma.ticket.create({
        data: {
          creatorId: '990000000000000002',
          creatorName: 'DoubleCloseUser',
          type: 'support',
          channelId: 'chan_dc_' + Date.now(),
          optionId: opt.id,
          status: 'open',
          ticketNum: Math.floor(Math.random() * 800000) + 100000,
        },
      });

      const staff = { discordId: 'staff_chall_dc', username: 'CloserMod', role: 'ADMIN' };

      // Close 1: OK
      const c1 = await closeTicketRecord({
        selector: { id: ticket.id },
        actor: staff,
        user: staff,
        reason: 'Close attempt 1',
      });
      assert.equal(c1.status, 'ok');

      // Close 2: Already closed -> rejected with invalid_state and currentStatus: closed
      const c2 = await closeTicketRecord({
        selector: { id: ticket.id },
        actor: staff,
        user: staff,
        reason: 'Close attempt 2',
      });
      assert.equal(c2.status, 'invalid_state');
      assert.equal(c2.currentStatus, 'closed');
    });

    test('Stress 3.3: Tier 4 negative branch: Policy denies VIEWER from ticket claiming permission', () => {
      const unauthorizedViewer = { discordId: 'viewer_intruder', username: 'RogueViewer', role: 'VIEWER' };
      const authorizedMod = { discordId: 'mod_worker', username: 'RealMod', role: 'MOD' };

      assert.equal(hasPermission(unauthorizedViewer, 'ticket.claim'), false, 'VIEWER role must lack ticket.claim permission');
      assert.equal(hasPermission(authorizedMod, 'ticket.claim'), true, 'MOD role must possess ticket.claim permission');
      assert.equal(canViewInternal(unauthorizedViewer), false, 'VIEWER role must lack internal note viewing permission');
      assert.equal(canViewInternal(authorizedMod), true, 'MOD role must possess internal note viewing permission');
    });

    test('Stress 3.4: Telemetry leak detection triggers reliably on synthetic secret insertion', () => {
      const leakedTelemetry = {
        process: { pid: 1234 },
        system: { discordToken: `MTAxMDIwMzA0MDUwNjA3MDg5MA.${'abcdef'}.ghijklm_nopqrstuvwxyz0123456789` },
      };

      assert.throws(
        () => assertNoLeaks(leakedTelemetry),
        /Zero-Leak violation/
      );
    });
  });
});
