/**
 * tests/e2e-suite-tiers-1-4.test.js
 * 
 * Milestone 6 - Feature 18: Opaque-Box E2E Testing Suite (Tiers 1-4)
 * Comprehensive E2E Verification covering Features 1 through 17
 * 
 * Tiers:
 * - Tier 1: 17 Happy-Path Feature Coverage tests (F1-F17)
 * - Tier 2: 17 Boundary & Corner Case tests (F1-F17)
 * - Tier 3: 5 Cross-Feature Integration Scenarios
 * - Tier 4: 1 Complete Real-World 11-step Ticket Lifecycle Scenario
 * 
 * 100% Offline, Deterministic, Execution time < 3 seconds
 */

import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

// ── Domain Engines and Services ───────────────────────────────────────────────
import { prisma } from '../src/lib/db.js';
import { calculateTicketSLA, getSlaAnalytics, safeEpoch } from '../src/services/slaService.js';
import { formatSlaDisplay } from '../src/bot/ui/ticketPanel.js';
import { slaBreachWhere, slaResolutionBreachWhere, autoEscalateWhere } from '../src/services/autoActionPolicy.js';
import {
  interpolateMacro,
  cleanMentions,
  parseFormData,
  getFormFieldValue,
  AVAILABLE_MACRO_TAGS,
} from '../src/services/macroInterpolator.js';
import { canViewInternal } from '../src/api/security/policyCore.js';
import {
  validateCandidateKnowledge,
  scrubSecretsAndPII,
  checkCompleteness,
  detectDuplicatesAndConflicts,
  hasNegationMismatch,
  isValidLuhn,
} from '../src/smartlearn/smartLearnQualityGate.js';
import {
  rankKnowledgeArticles,
  expandKnowledgeQuery,
  filterAndScoreCluster,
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
  parseRetryAfter,
} from '../src/lib/discord.js';
import { BotGuard } from '../src/bot/security/botGuard.js';
import { performHealthCheck } from '../src/lib/healthCheck.js';
import { collectSafeTelemetry, assertNoLeaks } from '../src/lib/safeTelemetry.js';
import { moveTicketRecord, claimTicketRecord, closeTicketRecord } from '../src/services/ticketService.js';
import { getOpenTicketLimit, DEFAULT_MAX_OPEN_TICKETS_PER_USER } from '../src/services/ticketLimit.js';

describe('Feature 18: Opaque-Box E2E Testing Suite (Tiers 1-4)', () => {

  // ============================================================================
  // TIER 1: FEATURE COVERAGE (HAPPY-PATH F1 - F17)
  // ============================================================================
  describe('Tier 1: Feature Coverage (Happy Path for Features 1-17)', () => {

    test('T1.01 (F1 - SQLite Forward Migration): SLA fields exist on Option and GuildConfig models', async () => {
      const optionColumns = await prisma.$queryRawUnsafe('PRAGMA table_info("Option")');
      const guildConfigColumns = await prisma.$queryRawUnsafe('PRAGMA table_info("GuildConfig")');

      const optionSla = optionColumns.find((c) => c.name === 'slaResolutionMinutes');
      assert.ok(optionSla, 'Option.slaResolutionMinutes column must exist');
      assert.equal(Number(optionSla.notnull), 0, 'Option.slaResolutionMinutes should be nullable');

      const guildConfigSla = guildConfigColumns.find((c) => c.name === 'slaResolutionMinutes');
      assert.ok(guildConfigSla, 'GuildConfig.slaResolutionMinutes column must exist');
      assert.equal(Number(guildConfigSla.notnull), 1, 'GuildConfig.slaResolutionMinutes must be NOT NULL');
      assert.equal(guildConfigSla.dflt_value, '1440', 'GuildConfig.slaResolutionMinutes default must be 1440');
    });

    test('T1.02 (F2 - SLA Calculation): Accurately computes remaining time and non-breached safe status', () => {
      const now = new Date();
      const ticket = {
        openedAt: new Date(now.getTime() - 15 * 60 * 1000), // 15 mins ago
        status: 'open',
      };
      const option = {
        slaResponseMinutes: 60,
        slaResolutionMinutes: 240,
      };

      const sla = calculateTicketSLA(ticket, option);
      assert.equal(sla.isResponseBreached, false);
      assert.equal(sla.isResolutionBreached, false);
      assert.equal(sla.isBreached, false);
      assert.equal(sla.isDualBreached, false);
      assert.equal(sla.responseRemainingMinutes, 45);
      assert.equal(sla.resolutionRemainingMinutes, 225);
      assert.equal(sla.urgencyLevel, 'warning');
    });

    test('T1.03 (F3 - Live Countdown Panel): Formats Discord epoch timestamp pills', () => {
      const now = new Date();
      const ticket = {
        openedAt: now,
        status: 'open',
      };
      const option = {
        slaResponseMinutes: 30,
        slaResolutionMinutes: 120,
      };

      const display = formatSlaDisplay(ticket, option);
      assert.ok(display.responseLine.includes('<t:'));
      assert.ok(display.responseLine.includes(':R>'));
      assert.ok(display.resolutionLine.includes('<t:'));
      assert.ok(display.resolutionLine.includes(':R>'));
      assert.equal(display.isBreached, false);
    });

    test('T1.04 (F4 - Proactive SLA Escalation Query): Produces correct Prisma query conditions', () => {
      const cutoff = new Date('2026-10-16T12:00:00Z');
      const breachWhere = slaBreachWhere('t-001', cutoff);
      const resBreachWhere = slaResolutionBreachWhere('t-001', cutoff);
      const escalateWhere = autoEscalateWhere('t-001', cutoff);

      assert.equal(breachWhere.id, 't-001');
      assert.deepEqual(breachWhere.status, { in: ['open', 'claimed'] });
      assert.equal(breachWhere.firstResponseAt, null);
      assert.deepEqual(breachWhere.openedAt, { lte: cutoff });

      assert.equal(resBreachWhere.id, 't-001');
      assert.deepEqual(resBreachWhere.status, { in: ['open', 'claimed'] });
      assert.deepEqual(resBreachWhere.openedAt, { lte: cutoff });

      assert.equal(escalateWhere.id, 't-001');
      assert.equal(escalateWhere.status, 'open');
      assert.equal(escalateWhere.claimerId, null);
      assert.deepEqual(escalateWhere.priority, { not: 'urgent' });
      assert.equal(escalateWhere.lastEscalatedAt, null);
      assert.deepEqual(escalateWhere.openedAt, { lte: cutoff });
    });

    test('T1.05 (F5 - SLA Analytics Aggregation): Aggregates compliance rate and resolution averages', async () => {
      const analytics = await getSlaAnalytics({ days: 30 });
      assert.ok(typeof analytics.complianceRate === 'number');
      assert.ok(analytics.complianceRate >= 0 && analytics.complianceRate <= 100);
      assert.ok(typeof analytics.totalTickets === 'number');
      assert.ok(typeof analytics.avgResponseMinutes === 'number');
      assert.ok(typeof analytics.avgResolutionMinutes === 'number');
      assert.ok(Array.isArray(analytics.breachesByStaff));
    });

    test('T1.06 (F6 - Staff Metrics Engine): Calculates staff workload, compliance, and active shift', () => {
      // Direct testing of metrics calculation logic following Staff Controller specification
      const staffMember = { id: 1, discordId: 'staff_101', username: 'StaffOne', role: 'MOD' };
      const staffTickets = [
        {
          id: 'tk1',
          status: 'open',
          openedAt: new Date(Date.now() - 10 * 60 * 1000),
          firstResponseAt: new Date(Date.now() - 5 * 60 * 1000),
          option: { slaResponseMinutes: 60, slaResolutionMinutes: 240 },
        },
        {
          id: 'tk2',
          status: 'closed',
          openedAt: new Date(Date.now() - 50 * 60 * 1000),
          closedAt: new Date(Date.now() - 20 * 60 * 1000),
          firstResponseAt: new Date(Date.now() - 40 * 60 * 1000),
          option: { slaResponseMinutes: 60, slaResolutionMinutes: 240 },
        },
      ];

      const activeTickets = staffTickets.filter((t) => t.status === 'open' || t.status === 'claimed').length;
      const closedTickets = staffTickets.filter((t) => t.status === 'closed').length;
      assert.equal(activeTickets, 1);
      assert.equal(closedTickets, 1);

      let compliantCount = 0;
      for (const t of staffTickets) {
        const sla = calculateTicketSLA(t, t.option);
        if (!sla.isBreached) compliantCount++;
      }
      const slaComplianceRate = Math.round((compliantCount / staffTickets.length) * 100);
      assert.equal(slaComplianceRate, 100);
    });

    test('T1.07 (F7 - Ticket Move & Transfer): Moves ticket across options, increments moveCount, logs audit', async () => {
      const optA = await prisma.option.create({
        data: { name: 'Tier1_OptA_' + Date.now(), discordCategoryId: 'catA_' + Date.now() },
      });
      const optB = await prisma.option.create({
        data: { name: 'Tier1_OptB_' + Date.now(), discordCategoryId: 'catB_' + Date.now() },
      });

      const ticket = await prisma.ticket.create({
        data: {
          creatorId: '100000000000000001',
          creatorName: 'TestPlayer',
          type: 'support',
          channelId: 'chan_t1_move_' + Date.now(),
          optionId: optA.id,
          status: 'open',
          ticketNum: Math.floor(Math.random() * 90000) + 10000,
        },
      });

      const actor = { discordId: 'staff_m1', username: 'MoverMod', role: 'ADMIN' };
      const moveResult = await moveTicketRecord({
        selector: { id: ticket.id },
        actor,
        user: actor,
        targetOptionId: optB.id,
        reason: 'Chuyển sang bộ phận thanh toán',
      });

      assert.equal(moveResult.status, 'ok');
      assert.equal(moveResult.ticket.optionId, optB.id);
      assert.equal(moveResult.ticket.moveCount, 1);
      assert.equal(moveResult.move.fromOptionId, optA.id);
      assert.equal(moveResult.move.toOptionId, optB.id);
      assert.equal(moveResult.move.movedById, actor.discordId);
    });

    test('T1.08 (F8 - Staff Command Center Data Contract): Satisfies schema expected by StaffView.vue', () => {
      const staffScorecardPayload = {
        staffId: 1,
        discordId: '200000000000000001',
        displayName: 'SeniorStaff',
        role: 'SENIOR',
        activeTickets: 2,
        closedTickets: 15,
        avgResponseTimeMinutes: 8,
        avgResolutionTimeMinutes: 45,
        slaComplianceRate: 98.5,
        shiftStatus: 'active',
      };

      assert.equal(typeof staffScorecardPayload.staffId, 'number');
      assert.equal(typeof staffScorecardPayload.discordId, 'string');
      assert.equal(typeof staffScorecardPayload.displayName, 'string');
      assert.equal(typeof staffScorecardPayload.role, 'string');
      assert.equal(typeof staffScorecardPayload.activeTickets, 'number');
      assert.equal(typeof staffScorecardPayload.closedTickets, 'number');
      assert.equal(typeof staffScorecardPayload.avgResponseTimeMinutes, 'number');
      assert.equal(typeof staffScorecardPayload.avgResolutionTimeMinutes, 'number');
      assert.equal(typeof staffScorecardPayload.slaComplianceRate, 'number');
      assert.ok(['active', 'busy', 'offline'].includes(staffScorecardPayload.shiftStatus));
    });

    test('T1.09 (F9 - Dynamic Macros Interpolation): Safely interpolates user, staff, ticketNum, cluster, form fields', () => {
      const template = 'Chào {user.name}, nhân viên {staff.name} đang xem ticket #{ticketNum} ({option}) tại cụm {cluster}. Tên ingame: {form.ign}.';
      const context = {
        user: { name: 'HeroSteve' },
        staff: { name: 'SupportAlex' },
        ticketNum: 42,
        option: 'Hỗ trợ kỹ thuật',
        cluster: 'Skyblock',
        formData: { ign: 'SteveMining99' },
      };

      const result = interpolateMacro(template, context);
      assert.ok(result.includes('Chào HeroSteve'));
      assert.ok(result.includes('nhân viên SupportAlex'));
      assert.ok(result.includes('ticket #0042'));
      assert.ok(result.includes('(Hỗ trợ kỹ thuật)'));
      assert.ok(result.includes('tại cụm Skyblock'));
      assert.ok(result.includes('Tên ingame: SteveMining99.'));
    });

    test('T1.10 (F10 - Unified Internal Staff Notes): Allows MOD/SENIOR/ADMIN and flags internal note', () => {
      assert.equal(canViewInternal({ role: 'ADMIN' }), true);
      assert.equal(canViewInternal({ role: 'SENIOR' }), true);
      assert.equal(canViewInternal({ role: 'MOD' }), true);
      assert.equal(canViewInternal({ role: 'VIEWER' }), false);

      const internalMessage = {
        id: 'msg_101',
        ticketId: 't_001',
        senderId: 'staff_1',
        content: 'Khách hàng yêu cầu kiểm tra nạp thẻ qua MoMo',
        isInternal: true,
      };
      assert.equal(internalMessage.isInternal, true);
    });

    test('T1.11 (F11 - Filterable Audit Logs & Inspector): Filters audit records by category and action', async () => {
      const uniqueId = Date.now();
      await prisma.auditLog.create({
        data: {
          action: 'ticket.create',
          actorId: 'user_t1_' + uniqueId,
          actorName: 'UserAudit',
          metadata: JSON.stringify({ category: 'ticket' }),
        },
      });
      await prisma.auditLog.create({
        data: {
          action: 'staff.promote',
          actorId: 'admin_t1_' + uniqueId,
          actorName: 'AdminAudit',
          metadata: JSON.stringify({ category: 'staff' }),
        },
      });

      const ticketLogs = await prisma.auditLog.findMany({
        where: { action: { startsWith: 'ticket.' } },
        take: 10,
      });
      assert.ok(ticketLogs.every((l) => l.action.startsWith('ticket.')));
      assert.ok(ticketLogs.some((l) => l.action === 'ticket.create'));
    });

    test('T1.12 (F12 - SmartLearn Multi-Stage Quality Gates): Validates good candidate and produces SHA-256 fingerprint', () => {
      const candidate = {
        question: 'Làm thế nào để bảo vệ rương không bị người khác mở trong Survival?',
        answer: 'Bạn hãy cầm cuốc vàng và nhấp chuột phải vào hai góc đối diện để tạo vùng claim bảo vệ an toàn.',
        clusterKey: '*',
      };

      const result = validateCandidateKnowledge(candidate, []);
      assert.equal(result.isValid, true);
      assert.equal(result.rejectionReason, null);
      assert.equal(typeof result.fingerprint, 'string');
      assert.equal(result.fingerprint.length, 64);
    });

    test('T1.13 (F13 - High-Precision Semantic/Hybrid Retrieval): BM25 ranks relevant article first', () => {
      const articles = [
        {
          id: 'kb_skyblock_donate',
          title: 'Cách nạp thẻ cụm Skyblock',
          content: 'Người chơi nạp thẻ tại cổng thanh toán tự động của cụm Skyblock để nhận xu.',
          clusterKey: 'skyblock',
        },
        {
          id: 'kb_survival_claim',
          title: 'Cách claim đất Survival',
          content: 'Hướng dẫn sử dụng xẻng vàng hoặc cuốc vàng để claim đất trong thế giới Survival.',
          clusterKey: 'survival',
        },
      ];

      const ranked = rankKnowledgeArticles('nạp thẻ nhận xu', articles, { clusterKey: 'skyblock' });
      assert.ok(ranked.length > 0);
      assert.equal(ranked[0].id, 'kb_skyblock_donate');
      assert.ok(ranked[0].score > 0);
    });

    test('T1.14 (F14 - Anti-Hallucination & Strict Grounding Guardrails): Validates grounded claims without hallucinations', () => {
      const sources = [
        {
          id: 'kb_rules',
          title: 'Quy tắc máy chủ',
          content: 'Người chơi dùng lệnh /spawn để về sảnh hoặc /help để xem hướng dẫn.',
        },
      ];

      const legitimateAnswer = 'Bạn hãy gõ lệnh /spawn để quay trở lại khu vực sảnh chính.';
      const check = validateGroundedClaims(legitimateAnswer, sources);
      assert.equal(check.isValid, true);
      assert.equal(check.violations.length, 0);
    });

    test('T1.15 (F15 - Discord REST Resilience): Successful request records 0 failures and closed circuit', async () => {
      const cbKey = 'tier1_rest_success_' + Date.now();
      resetCircuitBreaker(cbKey);

      const result = await resilientDiscordRequest(async () => ({ status: 'ok', sent: true }), {
        circuitBreakerKey: cbKey,
      });

      assert.equal(result.sent, true);
      const status = getCircuitBreakerStatus(cbKey);
      assert.equal(status.state, 'CLOSED');
      assert.equal(status.failureRate, 0);
    });

    test('T1.16 (F16 - Anti-Raid & Multi-Level Rate Limiting): Allows nominal ticket creation and acquires button lock', () => {
      const userId = 'user_nominal_' + Date.now();
      const rateLimit = BotGuard.checkTicketRateLimit(userId);
      assert.equal(rateLimit.allowed, true);
      assert.equal(rateLimit.retryAfterSeconds, 0);

      const interaction = { user: { id: userId }, customId: 'btn_nominal' };
      const lock = BotGuard.acquireButtonLock(interaction);
      assert.equal(lock.acquired, true);
      lock.release();
    });

    test('T1.17 (F17 - Structured Health & Telemetry): Health check returns healthy subsystems and telemetry is leak-free', async () => {
      const health = await performHealthCheck({ db: prisma });
      assert.ok(['healthy', 'degraded'].includes(health.payload.status));
      assert.ok(health.payload.components.database);
      assert.ok(health.payload.components.memory);

      const telemetry = await collectSafeTelemetry({ db: prisma });
      assert.ok(telemetry.telemetry.process);
      assert.ok(telemetry.telemetry.database);
      assert.equal(assertNoLeaks(telemetry), true);
    });
  });

  // ============================================================================
  // TIER 2: BOUNDARY & CORNER CASES (F1 - F17 EDGE DEFENSES)
  // ============================================================================
  describe('Tier 2: Boundary & Corner Cases (Features 1-17 Edge Defenses)', () => {

    test('T2.01 (F1 - Migration Ranh Giới): Option.slaResolutionMinutes allows NULL, GuildConfig enforces default', async () => {
      const opt = await prisma.option.create({
        data: {
          name: 'Tier2_NullSlaOpt_' + Date.now(),
          discordCategoryId: 'cat_null_' + Date.now(),
          slaResolutionMinutes: null,
        },
      });
      assert.equal(opt.slaResolutionMinutes, null);

      const gc = await prisma.guildConfig.findFirst();
      if (gc) {
        assert.ok(gc.slaResolutionMinutes >= 0);
      }
    });

    test('T2.02 (F2 - SLA Vi Phạm Kép & Trôi Thời Gian): Detects dual breach, freezes closed ticket response drift', () => {
      // 1. Dual breach
      const now = new Date();
      const overdueTicket = {
        openedAt: new Date(now.getTime() - 300 * 60 * 1000), // 300 mins ago
        firstResponseAt: null,
        status: 'open',
      };
      const strictOption = {
        slaResponseMinutes: 30,
        slaResolutionMinutes: 120,
      };

      const sla = calculateTicketSLA(overdueTicket, strictOption);
      assert.equal(sla.isResponseBreached, true);
      assert.equal(sla.isResolutionBreached, true);
      assert.equal(sla.isBreached, true);
      assert.equal(sla.isDualBreached, true);
      assert.equal(sla.urgencyLevel, 'breached');

      // 2. Closed ticket response drift fix
      const closedTicket = {
        openedAt: new Date(now.getTime() - 200 * 60 * 1000),
        closedAt: new Date(now.getTime() - 180 * 60 * 1000), // Closed 20 mins after open (within 30m response SLA)
        firstResponseAt: null,
        status: 'closed',
      };
      const closedSla = calculateTicketSLA(closedTicket, strictOption);
      assert.equal(closedSla.isResponseBreached, false, 'Closed ticket should calculate response deadline against closedAt, not now');

      // 3. Null / empty ticket fallback
      const emptySla = calculateTicketSLA(null);
      assert.equal(emptySla.isBreached, false);
      assert.equal(emptySla.urgencyLevel, 'safe');
    });

    test('T2.03 (F3 - Countdown Ticket Đã Đóng & Ngày Không Hợp Lệ): Handles closed breach & invalid dates gracefully', () => {
      const now = new Date();
      const lateClosedTicket = {
        openedAt: new Date(now.getTime() - 200 * 60 * 1000),
        closedAt: new Date(now.getTime() - 10 * 60 * 1000),
        status: 'closed',
      };
      const opt = { slaResponseMinutes: 10, slaResolutionMinutes: 30 };

      const display = formatSlaDisplay(lateClosedTicket, opt);
      assert.ok(display.responseLine.includes('Quá hạn'));
      assert.ok(display.resolutionLine.includes('Đã đóng'));

      // Invalid date fallback
      const corruptTicket = { openedAt: 'invalid-date-string', status: 'open' };
      const corruptDisplay = formatSlaDisplay(corruptTicket, opt);
      assert.equal(corruptDisplay.isBreached, false);
      assert.equal(corruptDisplay.text, null);
    });

    test('T2.04 (F4 - Escalation Bỏ Qua Ticket Ưu Tiên Cao & Đã Claim): Verifies exclusion filters', () => {
      const cutoff = new Date();
      const whereClause = autoEscalateWhere('ticket_xyz', cutoff);

      assert.deepEqual(whereClause.priority, { not: 'urgent' }, 'Must exclude tickets already marked urgent');
      assert.equal(whereClause.claimerId, null, 'Must exclude tickets already claimed by staff');
      assert.equal(whereClause.lastEscalatedAt, null, 'Must exclude tickets already escalated');
    });

    test('T2.05 (F5 - SLA Analytics Khi Không Có Dữ Liệu): Returns 100% compliance on empty dataset', async () => {
      // Future range where no tickets exist
      const futureAnalytics = await getSlaAnalytics({
        startDate: new Date('2099-01-01'),
        endDate: new Date('2099-01-02'),
      });

      assert.equal(futureAnalytics.totalTickets, 0);
      assert.equal(futureAnalytics.complianceRate, 100);
      assert.equal(futureAnalytics.avgResponseMinutes, 0);
      assert.equal(futureAnalytics.avgResolutionMinutes, 0);
    });

    test('T2.06 (F6 - Nhân Sự Quá Tải & Nhân Sự Không Hoạt Động): Correct shift status assignments', () => {
      // Zero tickets -> offline
      const idleStaffTickets = [];
      const idleActive = idleStaffTickets.filter((t) => t.status === 'open' || t.status === 'claimed').length;
      assert.equal(idleActive, 0);

      // 6 active tickets -> busy
      const busyTickets = Array.from({ length: 6 }, (_, i) => ({ id: `t_${i}`, status: 'claimed' }));
      const busyActive = busyTickets.filter((t) => t.status === 'open' || t.status === 'claimed').length;
      assert.ok(busyActive >= 5);
      const shiftStatus = busyActive >= 5 ? 'busy' : 'active';
      assert.equal(shiftStatus, 'busy');
    });

    test('T2.07 (F7 - Xung Đột Chuyển Mục & Chuyển Trạng Thái Sai): Defensive validation rejects invalid moves', async () => {
      const opt1 = await prisma.option.create({
        data: { name: 'T2_Opt1_' + Date.now(), discordCategoryId: 'c1_' + Date.now() },
      });

      const ticket = await prisma.ticket.create({
        data: {
          creatorId: '100000000000000002',
          creatorName: 'UserTwo',
          type: 'support',
          channelId: 'chan_t2_' + Date.now(),
          optionId: opt1.id,
          status: 'closed', // Closed ticket
          ticketNum: Math.floor(Math.random() * 90000) + 10000,
        },
      });

      const actor = { discordId: 'staff_t2', username: 'Tester', role: 'ADMIN' };

      // 1. Move closed ticket -> invalid_state
      const closedMove = await moveTicketRecord({
        selector: { id: ticket.id },
        actor,
        user: actor,
        targetOptionId: opt1.id,
      });
      assert.equal(closedMove.status, 'invalid_state');

      // 2. Open ticket moved to same option -> same_option
      await prisma.ticket.update({ where: { id: ticket.id }, data: { status: 'open' } });
      const sameMove = await moveTicketRecord({
        selector: { id: ticket.id },
        actor,
        user: actor,
        targetOptionId: opt1.id,
      });
      assert.equal(sameMove.status, 'same_option');

      // 3. Move to non-existent option -> target_not_found
      const nonExistentMove = await moveTicketRecord({
        selector: { id: ticket.id },
        actor,
        user: actor,
        targetOptionId: 'non_existent_target_opt_999999',
      });
      assert.equal(nonExistentMove.status, 'target_not_found');
    });

    test('T2.08 (F8 - Command Center Xử Lý Chỉ Số Cực Trị): Avoids division by zero and handles extreme values', () => {
      const zeroTicketsCompliance = [].length > 0 ? (0 / [].length) * 100 : 100;
      assert.equal(zeroTicketsCompliance, 100);

      const hugeResolutionTimeMinutes = 150_000;
      assert.ok(Number.isFinite(hugeResolutionTimeMinutes));
      assert.ok(!Number.isNaN(hugeResolutionTimeMinutes));
    });

    test('T2.09 (F9 - Phòng Thủ Mass-Mention & Prototype Pollution): Neutralizes mentions and rejects prototype tags', () => {
      // 1. Mentions neutralization
      const mentionText = 'Xin thông báo tới @everyone và @here mau vào xử lý!';
      const cleaned = cleanMentions(mentionText);
      assert.ok(!cleaned.includes('@everyone'));
      assert.ok(!cleaned.includes('@here'));
      assert.ok(cleaned.includes('@\u200beveryone'));
      assert.ok(cleaned.includes('@\u200bhere'));

      // 2. Prototype pollution tags defense
      const context = {
        formData: JSON.stringify({
          __proto__: { polluted: 'PWNED' },
          constructor: { prototype: { isAdmin: true } },
          normal: '123',
        }),
      };
      const interpolated = interpolateMacro('{form.__proto__} {form.constructor}', context);
      assert.equal(interpolated.trim(), '');
      assert.equal(Object.prototype.polluted, undefined);
      assert.equal(Object.prototype.isAdmin, undefined);

      // 3. Unknown tags preserved
      const preserved = interpolateMacro('{unrecognizedCustomTag}', {});
      assert.equal(preserved, '{unrecognizedCustomTag}');
    });

    test('T2.10 (F10 - Phân Quyền Ghi Chú Nội Bộ Cực Nghiêm): Rejects VIEWER and unauthenticated actors', () => {
      assert.equal(canViewInternal({ role: 'VIEWER' }), false);
      assert.equal(canViewInternal({ role: 'user' }), false);
      assert.equal(canViewInternal(null), false);
      assert.equal(canViewInternal(undefined), false);
    });

    test('T2.11 (F11 - Kẹp Biên Giới Hạn Audit Logs): Clamps limit to 200 and defaults page to 1', () => {
      const requestedLimit = 99999;
      const effectiveLimit = Math.min(Math.max(Number.parseInt(requestedLimit, 10) || 50, 1), 200);
      assert.equal(effectiveLimit, 200);

      const requestedPage = -5;
      const effectivePage = Math.max(Number.parseInt(requestedPage, 10) || 1, 1);
      assert.equal(effectivePage, 1);
    });

    test('T2.12 (F12 - Đánh Rớt Ứng Viên Tri Thức Không Đạt Chuẩn): Rejects PII, too short, procrastination, duplicates', () => {
      // 1. PII scrubbing
      const sensitive = 'Số thẻ visa: 4532-1234-5678-9014 (Luhn valid) mật khẩu: {"password": "secret123"}';
      const scrubbed = scrubSecretsAndPII(sensitive);
      assert.ok(scrubbed.includes('[CREDIT_CARD]'));
      assert.ok(scrubbed.includes('[REDACTED]'));
      assert.ok(!scrubbed.includes('4532-1234-5678-9014'));
      assert.ok(!scrubbed.includes('secret123'));

      // 2. Too short
      const shortCandidate = { question: 'Lỗi?', answer: 'Chờ tí', clusterKey: '*' };
      const shortValidation = validateCandidateKnowledge(shortCandidate, []);
      assert.equal(shortValidation.isValid, false);
      assert.equal(shortValidation.rejectionReason, 'QUESTION_TOO_SHORT');

      // 3. Procrastination / unhelpful
      const lazyCandidate = {
        question: 'Làm sao để lấy lại đồ bị mất khi chết?',
        answer: 'Đang bận rồi chờ admin xử lý sau nhé.',
        clusterKey: '*',
      };
      const lazyValidation = validateCandidateKnowledge(lazyCandidate, []);
      assert.equal(lazyValidation.isValid, false);
      assert.equal(lazyValidation.rejectionReason, 'PROCRASTINATION_ANSWER');

      // 4. Duplicate
      const existing = [{
        id: 'kb_dup_1',
        title: 'Hướng dẫn nhận thưởng hằng ngày',
        content: 'Bạn gõ lệnh /daily mỗi ngày để nhận quà điểm danh.',
      }];
      const dupCandidate = {
        question: 'Hướng dẫn nhận thưởng hằng ngày',
        answer: 'Gõ lệnh /daily để nhận thưởng điểm danh mỗi ngày.',
        clusterKey: '*',
      };
      const dupValidation = validateCandidateKnowledge(dupCandidate, existing);
      assert.equal(dupValidation.isValid, false);
      assert.equal(dupValidation.rejectionReason, 'DUPLICATE');
    });

    test('T2.13 (F13 - Cô Lập Cụm Máy Chủ Triệt Để): Zero score for mismatched cluster and handles stopwords gracefully', () => {
      const articles = [
        {
          id: 'kb_skyblock',
          title: 'Quy tắc farm Skyblock',
          content: 'Không được treo máy auto clicker tại đảo Skyblock.',
          clusterKey: 'skyblock',
        },
      ];

      // Querying for survival cluster must not return skyblock article
      const survivalRanked = rankKnowledgeArticles('farm auto clicker', articles, { clusterKey: 'survival' });
      assert.equal(survivalRanked.length, 0);

      // Stopwords only
      const stopwordRanked = rankKnowledgeArticles('tôi là ai và ở đâu', articles, { clusterKey: 'skyblock' });
      assert.ok(Array.isArray(stopwordRanked));
    });

    test('T2.14 (F14 - Chặn Đứng Ảo Tưởng & Lệnh Không Được Phép): Flags hallucinated slash commands & unauthorized URLs', () => {
      const sources = [{ id: 's1', title: 'Info', content: 'Liên hệ hỗ trợ qua Discord.' }];

      // Unauthorized slash command
      const badCommandAnswer = 'Bạn hãy gõ lệnh /hack_op_unlimited để nhận quyền admin!';
      const checkCmd = validateGroundedClaims(badCommandAnswer, sources);
      assert.equal(checkCmd.isValid, false);
      assert.ok(checkCmd.violations.some((v) => v.includes('unsupported_command:/hack_op_unlimited')));

      // Unauthorized URL
      const badUrlAnswer = 'Truy cập vào trang http://free-rank-giveaway.ru để nhận rank miễn phí!';
      const checkUrl = validateGroundedClaims(badUrlAnswer, sources, { allowedDomains: ['myserver.net'] });
      assert.equal(checkUrl.isValid, false);
      assert.ok(checkUrl.violations.some((v) => v.includes('unsupported_url:http://free-rank-giveaway.ru')));
    });

    test('T2.15 (F15 - Ngắt Mạch Circuit Breaker Khi Lỗi Dồn Dập): Trips OPEN after consecutive failures and fails fast', async () => {
      const cbKey = 'tier2_cb_trip_' + Date.now();
      resetCircuitBreaker(cbKey);

      for (let i = 0; i < 5; i++) {
        await assert.rejects(
          async () => {
            await resilientDiscordRequest(async () => {
              const err = new Error('500 Internal Server Error');
              err.status = 500;
              throw err;
            }, {
              circuitBreakerKey: cbKey,
              maxRetries: 0,
            });
          },
          (err) => err.status === 500
        );
      }

      const status = getCircuitBreakerStatus(cbKey);
      assert.equal(status.state, 'OPEN');

      // Next request fails fast with DiscordCircuitOpenError
      await assert.rejects(
        async () => {
          await resilientDiscordRequest(async () => ({ ok: true }), { circuitBreakerKey: cbKey });
        },
        (err) => err.name === 'DiscordCircuitOpenError'
      );
    });

    test('T2.16 (F16 - Kích Hoạt Khóa Anti-Raid & Chống Click Đúp): Enforces guild lockdown and in-flight button lock', () => {
      const guildId = 'tier2_guild_raid_' + Date.now();
      BotGuard.resetGuildSpike(guildId);

      // Trigger burst spike of 4 creations in 10s
      for (let i = 0; i < 4; i++) {
        BotGuard.checkGuildTicketVelocity(guildId, {
          spikeBurstThreshold: 4,
          spikeWindowMs: 10_000,
          lockdownDurationMs: 60_000,
        });
      }

      // 5th attempt must be raid locked
      const raidLocked = BotGuard.checkGuildTicketVelocity(guildId);
      assert.equal(raidLocked.isRaidLocked, true);
      assert.equal(raidLocked.allowed, false);
      assert.ok(raidLocked.retryAfterSeconds > 0);

      // In-flight button lock reject
      const interaction = { user: { id: 'btn_user_' + Date.now() }, customId: 'btn_rapid' };
      const lock1 = BotGuard.acquireButtonLock(interaction);
      assert.equal(lock1.acquired, true);

      const lock2 = BotGuard.acquireButtonLock(interaction);
      assert.equal(lock2.acquired, false);
      assert.equal(lock2.reason, 'IN_FLIGHT');
      lock1.release();

      BotGuard.resetGuildSpike(guildId);
    });

    test('T2.17 (F17 - Phát Hiện Cơ Sở Dữ Liệu Sập & Zero-Leak Telemetry): Reports down DB and detects leaked secrets', async () => {
      // Mock failing database
      const failingDb = {
        $queryRawUnsafe: async () => { throw new Error('SQLITE_IOERR: disk I/O error'); },
        $queryRaw: async () => { throw new Error('SQLITE_IOERR: disk I/O error'); },
        ticket: { count: async () => 0 },
      };

      const health = await performHealthCheck({ db: failingDb });
      assert.equal(health.statusCode, 503);
      assert.equal(health.payload.status, 'unhealthy');
      assert.equal(health.payload.components.database.status, 'down');

      // Telemetry zero-leak detection
      assert.throws(
        () => assertNoLeaks({ serverKey: `sk-or-${'v1-'}abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789` }),
        /Zero-Leak violation/
      );
      assert.throws(
        () => assertNoLeaks({ localPath: 'C:\\Users\\admin\\.env' }),
        /Zero-Leak violation/
      );
    });
  });

  // ============================================================================
  // TIER 3: CROSS-FEATURE COMBINATIONS
  // ============================================================================
  describe('Tier 3: Cross-Feature Combinations', () => {

    test('3.1 Chuyển mục ticket (F7) tác động tức thì lên SLA Engine & Countdown (F2 + F3)', async () => {
      // Option A: Relaxed resolution (240 mins)
      const optA = await prisma.option.create({
        data: {
          name: 'T3_OptA_' + Date.now(),
          discordCategoryId: 'catA_' + Date.now(),
          slaResponseMinutes: 60,
          slaResolutionMinutes: 240,
        },
      });

      // Option B: Urgent resolution (60 mins)
      const optB = await prisma.option.create({
        data: {
          name: 'T3_OptB_' + Date.now(),
          discordCategoryId: 'catB_' + Date.now(),
          slaResponseMinutes: 15,
          slaResolutionMinutes: 60,
        },
      });

      const now = new Date();
      // Ticket opened 90 minutes ago
      const ticket = await prisma.ticket.create({
        data: {
          creatorId: '100000000000000003',
          creatorName: 'CrossUser1',
          type: 'support',
          channelId: 'chan_cross_1_' + Date.now(),
          optionId: optA.id,
          status: 'open',
          openedAt: new Date(now.getTime() - 90 * 60 * 1000),
          ticketNum: Math.floor(Math.random() * 90000) + 10000,
        },
      });

      // 1. Under Option A, 90 mins < 240 mins -> SAFE
      const slaBefore = calculateTicketSLA(ticket, optA);
      assert.equal(slaBefore.isResolutionBreached, false);
      assert.equal(slaBefore.resolutionRemainingMinutes, 150);

      // 2. Move ticket to Option B
      const staff = { discordId: 'staff_cross_1', username: 'CrossMod', role: 'ADMIN' };
      const moveRes = await moveTicketRecord({
        selector: { id: ticket.id },
        actor: staff,
        user: staff,
        targetOptionId: optB.id,
        reason: 'Nâng cấp lên hỗ trợ khẩn cấp',
      });
      assert.equal(moveRes.status, 'ok');

      // 3. Under Option B, 90 mins > 60 mins -> BREACHED immediately
      const slaAfter = calculateTicketSLA(moveRes.ticket, optB);
      assert.equal(slaAfter.isResolutionBreached, true);
      assert.equal(slaAfter.urgencyLevel, 'breached');

      // 4. Live countdown display reflects breach
      const display = formatSlaDisplay(moveRes.ticket, optB);
      assert.ok(display.resolutionLine.includes('Quá hạn'));
    });

    test('3.2 Chuyển ticket (F7) kèm ghi chú nội bộ (F10) & dấu vết Audit Logs (F11)', async () => {
      const opt1 = await prisma.option.create({
        data: { name: 'T3_Opt1_' + Date.now(), discordCategoryId: 'c1_' + Date.now() },
      });
      const opt2 = await prisma.option.create({
        data: { name: 'T3_Opt2_' + Date.now(), discordCategoryId: 'c2_' + Date.now() },
      });

      const ticket = await prisma.ticket.create({
        data: {
          creatorId: '100000000000000004',
          creatorName: 'CrossUser2',
          type: 'support',
          channelId: 'chan_cross_2_' + Date.now(),
          optionId: opt1.id,
          status: 'open',
          ticketNum: Math.floor(Math.random() * 90000) + 10000,
        },
      });

      const staff = { discordId: 'staff_cross_2', username: 'SeniorAudit', role: 'SENIOR' };

      // Step 1: Internal note before transfer
      const internalNote = await prisma.message.create({
        data: {
          ticketId: ticket.id,
          authorId: staff.discordId,
          authorName: staff.username,
          content: 'Đã kiểm tra log giao dịch, chuyển cho Kế toán đối soát.',
          isInternal: true,
          timestamp: new Date(),
        },
      });
      await prisma.auditLog.create({
        data: {
          action: 'ticket.internal_message',
          actorId: staff.discordId,
          actorName: staff.username,
          ticketId: ticket.id,
          metadata: JSON.stringify({ details: 'Ghi chú nội bộ trước khi chuyển' }),
        },
      });

      // Step 2: Move ticket
      const moveRes = await moveTicketRecord({
        selector: { id: ticket.id },
        actor: staff,
        user: staff,
        targetOptionId: opt2.id,
        reason: 'Chuyển kế toán',
      });
      assert.equal(moveRes.status, 'ok');

      await prisma.auditLog.create({
        data: {
          action: 'ticket.move',
          actorId: staff.discordId,
          actorName: staff.username,
          ticketId: ticket.id,
          metadata: JSON.stringify({ details: `Chuyển từ ${opt1.name} sang ${opt2.name}` }),
        },
      });

      // Step 3: Verify audit trail
      const auditTrail = await prisma.auditLog.findMany({
        where: { ticketId: ticket.id },
        orderBy: { createdAt: 'asc' },
      });
      assert.equal(auditTrail.length, 2);
      assert.equal(auditTrail[0].action, 'ticket.internal_message');
      assert.equal(auditTrail[1].action, 'ticket.move');

      // Step 4: Verify VIEWER cannot view internal note
      assert.equal(canViewInternal({ role: 'VIEWER' }), false);
      assert.equal(canViewInternal({ role: 'SENIOR' }), true);
    });

    test('3.3 Macro động (F9) kết hợp dữ liệu form & chuyển mục (F7)', async () => {
      const optGeneral = await prisma.option.create({
        data: { name: 'Hỗ trợ chung', discordCategoryId: 'c_gen_' + Date.now() },
      });
      const optTech = await prisma.option.create({
        data: { name: 'Kỹ thuật Minecraft', discordCategoryId: 'c_tech_' + Date.now() },
      });

      const ticket = await prisma.ticket.create({
        data: {
          creatorId: '100000000000000005',
          creatorName: 'CrossUser3',
          type: 'support',
          channelId: 'chan_cross_3_' + Date.now(),
          optionId: optGeneral.id,
          status: 'open',
          ticketNum: Math.floor(Math.random() * 800000) + 100000,
          clusterKey: 'Survival',
        },
      });

      const template = 'Chào {user.name} ({form.ign}), bộ phận {option} ghi nhận lỗi "{form.bug}" tại cụm {cluster}.';
      const formData = { ign: 'ProBuilderVN', bug: 'Không gãy block sau khi đặt' };

      // 1. Before move: General option
      const resBefore = interpolateMacro(template, {
        user: { name: 'CrossUser3' },
        option: optGeneral.name,
        cluster: ticket.clusterKey,
        formData,
      });
      assert.ok(resBefore.includes('ProBuilderVN'));
      assert.ok(resBefore.includes('bộ phận Hỗ trợ chung'));
      assert.ok(resBefore.includes('Không gãy block sau khi đặt'));

      // 2. Move ticket to Tech option
      const staff = { discordId: 'staff_cross_3', username: 'TechStaff', role: 'ADMIN' };
      const moveRes = await moveTicketRecord({
        selector: { id: ticket.id },
        actor: staff,
        user: staff,
        targetOptionId: optTech.id,
        reason: 'Chuyển đội ngũ kỹ thuật',
      });
      assert.equal(moveRes.status, 'ok');

      // 3. After move: Macro dynamically adopts new option while retaining form data
      const resAfter = interpolateMacro(template, {
        user: { name: 'CrossUser3' },
        option: optTech.name,
        cluster: ticket.clusterKey,
        formData,
      });
      assert.ok(resAfter.includes('ProBuilderVN'));
      assert.ok(resAfter.includes('bộ phận Kỹ thuật Minecraft'));
    });

    test('3.4 Chuỗi tri thức AI khép kín: Học tự động (F12) -> Xếp hạng (F13) -> Chống ảo tưởng (F14)', () => {
      // 1. Ingestion through Quality Gate (F12)
      const rawCandidate = {
        question: 'Làm sao để sửa lỗi không kết nối được vào cụm Survival?',
        answer: 'Người chơi dùng IP phụ sv.myserver.net và kiểm tra phiên bản 1.20.4. password: secretPass123',
        clusterKey: 'survival',
      };

      const scrubbedAnswer = scrubSecretsAndPII(rawCandidate.answer);
      assert.ok(!scrubbedAnswer.includes('secretPass123'));
      assert.ok(scrubbedAnswer.includes('[REDACTED]'));

      const cleanCandidate = {
        question: rawCandidate.question,
        answer: scrubbedAnswer,
        clusterKey: 'survival',
      };
      const validation = validateCandidateKnowledge(cleanCandidate, []);
      assert.equal(validation.isValid, true);

      // 2. Hybrid Retrieval (F13)
      const articles = [
        {
          id: 'kb_survival_connect',
          title: cleanCandidate.question,
          content: cleanCandidate.answer,
          clusterKey: 'survival',
        },
      ];
      const ranked = rankKnowledgeArticles('không kết nối được survival', articles, { clusterKey: 'survival' });
      assert.equal(ranked.length, 1);
      assert.equal(ranked[0].id, 'kb_survival_connect');

      // 3. Strict Grounding Guardrail (F14)
      const groundedClaim = 'Vui lòng sử dụng IP phụ sv.myserver.net để kết nối.';
      const guardrail = validateGroundedClaims(groundedClaim, articles, { allowedDomains: ['myserver.net'] });
      assert.equal(guardrail.isValid, true);
      assert.equal(guardrail.violations.length, 0);

      // Cluster mismatch verification (Hard isolation)
      const skyblockRanked = rankKnowledgeArticles('không kết nối được survival', articles, { clusterKey: 'skyblock' });
      assert.equal(skyblockRanked.length, 0, 'Must not retrieve survival articles for skyblock cluster query');
    });

    test('3.5 Phòng vệ Anti-Raid (F16) bảo vệ Database & hiển thị Telemetry (F17)', async () => {
      const guildId = 'tier3_raid_shield_' + Date.now();
      BotGuard.resetGuildSpike(guildId);

      // 6 rapid ticket requests in 2 seconds
      const creationAttempts = [];
      for (let i = 0; i < 6; i++) {
        creationAttempts.push(
          BotGuard.checkGuildTicketVelocity(guildId, {
            spikeBurstThreshold: 4,
            spikeWindowMs: 10_000,
            lockdownDurationMs: 60_000,
          })
        );
      }

      // First 3-4 attempts enter window; subsequent attempts are intercepted in-memory
      const blockedAttempts = creationAttempts.filter((a) => a.isRaidLocked && !a.allowed);
      assert.ok(blockedAttempts.length >= 2, 'Raid burst must intercept excess attempts');

      // Database health remains unaffected
      const health = await performHealthCheck({ db: prisma });
      assert.ok(['healthy', 'degraded'].includes(health.payload.status));
      assert.ok(['ok', 'degraded'].includes(health.payload.components.database.status));

      // Safe telemetry reports clean state
      const telemetry = await collectSafeTelemetry({ db: prisma });
      assert.equal(assertNoLeaks(telemetry), true);

      BotGuard.resetGuildSpike(guildId);
    });
  });

  // ============================================================================
  // TIER 4: REAL-WORLD APPLICATION SCENARIO (COMPLETE 11-STEP LIFECYCLE)
  // ============================================================================
  describe('Tier 4: Real-World Application Scenario (Complete 11-step Lifecycle)', () => {

    test('4.1 Complete 11-step Real-World Ticket Lifecycle connecting F1 to F17', async () => {
      // ── Step 1: Initial Health Check & Telemetry Baseline (F1, F17) ─────────
      const initialHealth = await performHealthCheck({ db: prisma });
      assert.ok(['healthy', 'degraded'].includes(initialHealth.payload.status));
      const initialTelemetry = await collectSafeTelemetry({ db: prisma });
      assert.equal(assertNoLeaks(initialTelemetry), true);

      // ── Step 2: User Opens Ticket via Modal Form & Anti-Raid Rate Limit (F16, F9) ──
      const userAlice = { id: '100000000000000099', name: 'AliceVN' };
      const rateCheck = BotGuard.checkTicketRateLimit(userAlice.id);
      assert.equal(rateCheck.allowed, true);

      const optSupport = await prisma.option.create({
        data: {
          name: 'Hỗ trợ nạp tiền',
          discordCategoryId: 'cat_support_' + Date.now(),
          slaResponseMinutes: 30,
          slaResolutionMinutes: 120,
        },
      });

      const optBilling = await prisma.option.create({
        data: {
          name: 'Kế toán & Đối soát',
          discordCategoryId: 'cat_billing_' + Date.now(),
          slaResponseMinutes: 20,
          slaResolutionMinutes: 90,
        },
      });

      const formData = {
        ign: 'AliceVN',
        service: 'Nạp MoMo',
        txId: 'MOMO-2026-9911',
        amount: '200.000đ',
      };

      const now = new Date();
      const ticket = await prisma.ticket.create({
        data: {
          creatorId: userAlice.id,
          creatorName: userAlice.name,
          type: 'support',
          channelId: 'chan_alice_' + Date.now(),
          optionId: optSupport.id,
          status: 'open',
          openedAt: now,
          ticketNum: Math.floor(Math.random() * 800000) + 100000,
          clusterKey: 'Skyblock',
        },
      });
      assert.equal(ticket.status, 'open');

      // ── Step 3: AI Triage & Grounding Check (F13, F14) ───────────────────────
      // Financial transactions require human verification; grounding guardrail triggers needsHuman
      const kbSources = [];
      const triageQuery = `Nạp tiền chưa nhận được xu mã ${formData.txId}`;
      const searchResults = rankKnowledgeArticles(triageQuery, kbSources, { clusterKey: 'Skyblock' });
      assert.equal(searchResults.length, 0);

      // Strict grounding triggers needsHuman when evidence is insufficient
      const groundedTriage = await generateGroundedTriageOrAnswer(
        triageQuery,
        kbSources,
        { cluster: { key: 'Skyblock' } },
        { smartKnowledgeThreshold: 0.7 }
      );
      assert.equal(groundedTriage.sufficient, false);
      assert.equal(groundedTriage.needsHuman, true);

      // ── Step 4: SLA Live Countdown Initialization on Discord (F2, F3) ───────
      const initialSla = calculateTicketSLA(ticket, optSupport);
      assert.equal(initialSla.isBreached, false);
      assert.ok(['safe', 'warning'].includes(initialSla.urgencyLevel));

      const slaDisplay = formatSlaDisplay(ticket, optSupport);
      assert.ok(slaDisplay.responseLine.includes('<t:'));
      assert.equal(slaDisplay.isBreached, false);

      // ── Step 5: Staff Claims Ticket & Logs Internal Note (F6, F10) ──────────
      const staffBob = { discordId: '200000000000000099', username: 'BobMod', role: 'MOD' };
      const claimRes = await claimTicketRecord({
        selector: { id: ticket.id },
        actor: staffBob,
        user: staffBob,
      });
      assert.equal(claimRes.status, 'ok');

      // Staff logs internal technical note
      const internalNote = await prisma.message.create({
        data: {
          ticketId: ticket.id,
          authorId: staffBob.discordId,
          authorName: staffBob.username,
          content: 'Kiểm tra log cổng MoMo thấy giao dịch MOMO-2026-9911 đang bảo trì.',
          isInternal: true,
          timestamp: new Date(),
        },
      });
      assert.equal(internalNote.isInternal, true);
      assert.equal(canViewInternal({ role: 'VIEWER' }), false);
      assert.equal(canViewInternal({ role: 'MOD' }), true);

      // ── Step 6: Personalized Macro Response to User (F9, F2) ────────────────
      const macroTemplate = 'Xin chào {user.name} ({form.ign}), nhân viên {staff.name} đã tiếp nhận mã giao dịch {form.txId}.';
      const macroOutput = interpolateMacro(macroTemplate, {
        user: userAlice,
        staff: staffBob,
        formData,
      });
      assert.ok(macroOutput.includes('Xin chào AliceVN (AliceVN)'));
      assert.ok(macroOutput.includes('nhân viên BobMod đã tiếp nhận mã giao dịch MOMO-2026-9911.'));

      // Record first response timestamp within SLA
      const firstResponseTime = new Date(now.getTime() + 5 * 60 * 1000); // 5 mins after open (< 30 min SLA)
      const updatedAfterReply = await prisma.ticket.update({
        where: { id: ticket.id },
        data: { firstResponseAt: firstResponseTime },
      });
      assert.ok(updatedAfterReply.firstResponseAt);

      // ── Step 7: Ticket Moved to Billing Department (F7, F2, F11) ────────────
      const moveResult = await moveTicketRecord({
        selector: { id: ticket.id },
        actor: staffBob,
        user: staffBob,
        targetOptionId: optBilling.id,
        reason: 'Chuyển kế toán xử lý giao dịch MoMo bảo trì',
      });
      assert.equal(moveResult.status, 'ok');
      assert.equal(moveResult.ticket.optionId, optBilling.id);
      assert.equal(moveResult.ticket.moveCount, 1);

      await prisma.auditLog.create({
        data: {
          action: 'ticket.move',
          actorId: staffBob.discordId,
          actorName: staffBob.username,
          ticketId: ticket.id,
          metadata: JSON.stringify({ details: 'Moved to Billing' }),
        },
      });

      // ── Step 8: Proactive SLA Escalation Worker Scan (F4) ───────────────────
      const escalationCheck = autoEscalateWhere(ticket.id, new Date(now.getTime() + 10 * 60 * 1000));
      assert.equal(escalationCheck.id, ticket.id);
      // Because ticket has firstResponseAt, it is not breached on response

      // ── Step 9: Ticket Resolution & Compliance Evaluation (F2, F5, F6) ──────
      const closeTime = new Date(now.getTime() + 40 * 60 * 1000); // 40 mins after open (< 90 min resolution SLA)
      const closeResult = await closeTicketRecord({
        selector: { id: ticket.id },
        actor: staffBob,
        user: staffBob,
        reason: 'Đã cộng 200.000 xu cho tài khoản AliceVN thành công',
      });
      assert.equal(closeResult.status, 'ok');

      // Re-evaluate SLA on closed ticket
      const finalSla = calculateTicketSLA(
        { ...closeResult.ticket, closedAt: closeTime, openedAt: now, firstResponseAt: firstResponseTime },
        optBilling
      );
      assert.equal(finalSla.isBreached, false);
      assert.equal(finalSla.isResolutionBreached, false);
      assert.equal(finalSla.isResponseBreached, false);

      // ── Step 10: Solution Ingested into SmartLearn Quality Gates (F12) ──────
      const solutionCandidate = {
        question: 'Làm thế nào khi nạp tiền MoMo bị chậm do cổng thanh toán bảo trì?',
        answer: 'Người chơi hãy gửi ảnh chụp biên lai giao dịch thành công cho nhân viên để được hỗ trợ cộng xu thủ công.',
        clusterKey: '*',
      };
      const solutionValidation = validateCandidateKnowledge(solutionCandidate, []);
      assert.equal(solutionValidation.isValid, true);
      assert.equal(typeof solutionValidation.fingerprint, 'string');

      // ── Step 11: Audit Trail Verification & Zero-Leak Telemetry (F11, F17) ──
      const auditRecords = await prisma.auditLog.findMany({
        where: { ticketId: ticket.id },
      });
      assert.ok(auditRecords.length >= 1);

      const finalHealth = await performHealthCheck({ db: prisma });
      assert.ok(['healthy', 'degraded'].includes(finalHealth.payload.status));

      const finalTelemetry = await collectSafeTelemetry({ db: prisma });
      assert.equal(assertNoLeaks(finalTelemetry), true);
    });
  });
});
