import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTicketSLA } from '../src/services/slaService.js';
import { slaResolutionBreachWhere, slaBreachWhere } from '../src/services/autoActionPolicy.js';
import { formatSlaDisplay } from '../src/bot/ui/ticketPanel.js';

test('M2 SLA: calculateTicketSLA calculates deterministic deadlines and remaining minutes', () => {
  const now = Date.now();
  const openedAt = new Date(now - 10 * 60_000).toISOString(); // 10 minutes ago
  const ticket = {
    id: 't-1',
    priority: 'normal',
    openedAt,
    firstResponseAt: null,
    closedAt: null,
  };
  const option = {
    slaResponseMinutes: 120,
    slaResolutionMinutes: 240,
  };

  const sla = calculateTicketSLA(ticket, option);
  assert.equal(sla.isResponseBreached, false);
  assert.equal(sla.isResolutionBreached, false);
  assert.equal(sla.isBreached, false);
  assert.equal(sla.isDualBreached, false);
  assert.ok(sla.responseRemainingMinutes <= 110 && sla.responseRemainingMinutes >= 109);
  assert.ok(sla.resolutionRemainingMinutes <= 230 && sla.resolutionRemainingMinutes >= 229);
  assert.equal(sla.urgencyLevel, 'safe');
});

test('M2 SLA: calculateTicketSLA detects first response breach', () => {
  const now = Date.now();
  const openedAt = new Date(now - 40 * 60_000).toISOString(); // 40 minutes ago
  const ticket = {
    id: 't-2',
    priority: 'normal',
    openedAt,
    firstResponseAt: null,
    closedAt: null,
  };
  const option = {
    slaResponseMinutes: 30,
    slaResolutionMinutes: 120,
  };

  const sla = calculateTicketSLA(ticket, option);
  assert.equal(sla.isResponseBreached, true);
  assert.equal(sla.isResolutionBreached, false);
  assert.equal(sla.isBreached, true);
  assert.equal(sla.isDualBreached, false);
  assert.equal(sla.urgencyLevel, 'breached');
});

test('M2 SLA: calculateTicketSLA respects achieved first response within target', () => {
  const now = Date.now();
  const openedAt = new Date(now - 50 * 60_000).toISOString(); // 50m ago
  const firstResponseAt = new Date(now - 35 * 60_000).toISOString(); // responded 15m after opening (target 30m)
  const ticket = {
    id: 't-3',
    priority: 'normal',
    openedAt,
    firstResponseAt,
    closedAt: null,
  };
  const option = {
    slaResponseMinutes: 30,
    slaResolutionMinutes: 120,
  };

  const sla = calculateTicketSLA(ticket, option);
  assert.equal(sla.isResponseBreached, false);
  assert.equal(sla.isResolutionBreached, false);
  assert.equal(sla.isBreached, false);
  assert.ok(sla.resolutionRemainingMinutes <= 70 && sla.resolutionRemainingMinutes >= 69);
});

test('M2 SLA: calculateTicketSLA detects dual breach when both response and resolution exceed limits', () => {
  const now = Date.now();
  const openedAt = new Date(now - 200 * 60_000).toISOString(); // 200m ago
  const ticket = {
    id: 't-4',
    priority: 'normal',
    openedAt,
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

test('M2 SLA: calculateTicketSLA determines critical and warning urgency levels', () => {
  const now = Date.now();
  // Ticket has 10 minutes left before response deadline (target 30m, opened 20m ago)
  const ticketCritical = {
    id: 't-crit',
    priority: 'normal',
    openedAt: new Date(now - 20 * 60_000).toISOString(),
    firstResponseAt: null,
    closedAt: null,
  };
  const slaCrit = calculateTicketSLA(ticketCritical, { slaResponseMinutes: 30, slaResolutionMinutes: 120 });
  assert.equal(slaCrit.urgencyLevel, 'critical');

  // Ticket has 45 minutes left before response deadline (target 60m, opened 15m ago)
  const ticketWarning = {
    id: 't-warn',
    priority: 'normal',
    openedAt: new Date(now - 15 * 60_000).toISOString(),
    firstResponseAt: null,
    closedAt: null,
  };
  const slaWarn = calculateTicketSLA(ticketWarning, { slaResponseMinutes: 60, slaResolutionMinutes: 180 });
  assert.equal(slaWarn.urgencyLevel, 'warning');
});

test('M2 Policy: slaResolutionBreachWhere creates valid filter criteria', () => {
  const cutoff = new Date('2026-10-16T12:00:00Z');
  const where = slaResolutionBreachWhere('t-100', cutoff);

  assert.equal(where.id, 't-100');
  assert.deepEqual(where.status, { in: ['open', 'claimed'] });
  assert.equal(where.closedAt, null);
  assert.deepEqual(where.openedAt, { lte: cutoff });
});

test('M2 Remediation: calculateTicketSLA does not breach response SLA for early-closed ticket without response', () => {
  const now = Date.now();
  // Opened 50m ago, closed 40m ago (10m after opening), target response 30m
  const ticket = {
    id: 't-early-closed',
    openedAt: new Date(now - 50 * 60_000).toISOString(),
    closedAt: new Date(now - 40 * 60_000).toISOString(),
    firstResponseAt: null,
    status: 'closed',
  };
  const option = { slaResponseMinutes: 30, slaResolutionMinutes: 120 };
  const sla = calculateTicketSLA(ticket, option);

  assert.equal(sla.isResponseBreached, false, 'Early closed ticket must not breach response SLA');
  assert.equal(sla.isResolutionBreached, false);
  assert.equal(sla.isBreached, false);
  assert.equal(sla.urgencyLevel, 'safe');
  assert.equal(sla.responseRemainingMinutes, 20, 'Response remaining should freeze at 20m');
});

test('M2 Remediation: calculateTicketSLA detects breach for late-closed ticket closed after response target', () => {
  const now = Date.now();
  // Opened 90m ago, closed 45m ago (45m after opening), target response 30m
  const ticket = {
    id: 't-late-closed',
    openedAt: new Date(now - 90 * 60_000).toISOString(),
    closedAt: new Date(now - 45 * 60_000).toISOString(),
    firstResponseAt: null,
    status: 'closed',
  };
  const option = { slaResponseMinutes: 30, slaResolutionMinutes: 120 };
  const sla = calculateTicketSLA(ticket, option);

  assert.equal(sla.isResponseBreached, true, 'Late closed ticket must breach response SLA');
  assert.equal(sla.isBreached, true);
  assert.equal(sla.urgencyLevel, 'breached');
  assert.equal(sla.responseRemainingMinutes, -15, 'Response remaining should freeze at -15m');
});

test('M2 Remediation: calculateTicketSLA handles invalid date strings gracefully without throwing RangeError', () => {
  const invalidTicket = {
    id: 't-invalid-dates',
    openedAt: 'invalid-date-string',
    firstResponseAt: 'invalid-response-date',
    closedAt: 'invalid-closed-date',
    status: 'open',
  };
  const option = { slaResponseMinutes: 30, slaResolutionMinutes: 120 };
  const sla = calculateTicketSLA(invalidTicket, option);

  assert.ok(typeof sla.responseDeadline === 'string', 'Should return valid ISO string');
  assert.ok(typeof sla.resolutionDeadline === 'string', 'Should return valid ISO string');
  assert.ok(Number.isFinite(sla.responseRemainingMinutes), 'Remaining minutes must be finite');
  assert.ok(Number.isFinite(sla.resolutionRemainingMinutes), 'Resolution remaining minutes must be finite');
  assert.equal(sla.isBreached, false);
});

test('M2 Remediation: formatSlaDisplay formats early-closed tickets and invalid dates safely', () => {
  const now = Date.now();
  // 1. Early closed ticket
  const earlyClosed = {
    id: 't-fmt-early',
    openedAt: new Date(now - 30 * 60_000).toISOString(),
    closedAt: new Date(now - 20 * 60_000).toISOString(),
    firstResponseAt: null,
    status: 'closed',
  };
  const slaDisplay = formatSlaDisplay(earlyClosed, { slaResponseMinutes: 30, slaResolutionMinutes: 120 });
  assert.equal(slaDisplay.isResponseBreached, false);
  assert.equal(slaDisplay.isBreached, false);
  assert.match(slaDisplay.responseLine, /• Phản hồi: ✅ Đã đóng trước hạn/);
  assert.match(slaDisplay.resolutionLine, /• Giải quyết: ✅ Đã đóng/);

  // 2. Invalid firstResponseAt does not produce <t:NaN:R>
  const invalidResponseTicket = {
    id: 't-fmt-nan',
    openedAt: new Date(now - 10 * 60_000).toISOString(),
    firstResponseAt: 'invalid-timestamp',
    closedAt: null,
    status: 'open',
  };
  const slaDisplayNan = formatSlaDisplay(invalidResponseTicket, { slaResponseMinutes: 30, slaResolutionMinutes: 120 });
  assert.ok(!slaDisplayNan.text.includes('NaN'), 'Output text must never contain NaN');
  assert.match(slaDisplayNan.responseLine, /• Phản hồi: ✅ Đã ghi nhận/);
});
