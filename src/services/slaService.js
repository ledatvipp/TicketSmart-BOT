import { prisma } from '../lib/db.js';
import { mergeWhereWithTicketScope } from '../api/security/policy.js';

/**
 * Safely parses a Date/epoch value, returning fallback if invalid or null.
 *
 * @param {any} val
 * @param {number|null} fallback
 * @returns {number|null}
 */
export function safeEpoch(val, fallback = Date.now()) {
  if (!val) return fallback;
  const ms = val instanceof Date ? val.getTime() : new Date(val).getTime();
  return Number.isFinite(ms) ? ms : fallback;
}

/**
 * Calculates deterministic SLA metrics for a ticket based on option targets and guild fallback config.
 *
 * @param {object} ticket
 * @param {object|null} option
 * @param {object|null} config
 * @returns {object}
 */
export function calculateTicketSLA(ticket, option = null, config = null) {
  if (!ticket) {
    return {
      isResponseBreached: false,
      isResolutionBreached: false,
      isBreached: false,
      isDualBreached: false,
      responseDeadline: null,
      resolutionDeadline: null,
      responseRemainingMinutes: null,
      resolutionRemainingMinutes: null,
      urgencyLevel: 'safe',
    };
  }

  // Response target (priority fallback or option override)
  let responseTargetMinutes = Number(option?.slaResponseMinutes);
  if (!responseTargetMinutes || responseTargetMinutes <= 0) {
    const priority = String(ticket.priority || 'normal').toLowerCase();
    if (priority === 'urgent') {
      responseTargetMinutes = Number(config?.slaUrgentMinutes) || 15;
    } else if (priority === 'high') {
      responseTargetMinutes = Number(config?.slaHighMinutes) || 60;
    } else {
      responseTargetMinutes = Number(config?.slaNormalMinutes) || 240;
    }
  }

  // Resolution target (option override or config fallback: default 1440m = 24h)
  let resolutionTargetMinutes = Number(option?.slaResolutionMinutes);
  if (!resolutionTargetMinutes || resolutionTargetMinutes <= 0) {
    resolutionTargetMinutes = Number(config?.slaResolutionMinutes) || 1440;
  }

  const openedAtMs = safeEpoch(ticket.openedAt || ticket.createdAt, Date.now());

  const responseDeadline = new Date(openedAtMs + responseTargetMinutes * 60_000);
  const resolutionDeadline = new Date(openedAtMs + resolutionTargetMinutes * 60_000);
  const responseDeadlineMs = responseDeadline.getTime();
  const resolutionDeadlineMs = resolutionDeadline.getTime();
  const now = Date.now();
  const isClosed = ticket.status === 'closed' || Boolean(ticket.closedAt);
  const closedMs = ticket.closedAt ? safeEpoch(ticket.closedAt, null) : (isClosed ? safeEpoch(ticket.updatedAt, now) : null);

  // First response evaluation
  let isResponseBreached = false;
  let responseRemainingMinutes = null;
  const firstResponseMs = ticket.firstResponseAt ? safeEpoch(ticket.firstResponseAt, null) : null;

  if (firstResponseMs !== null) {
    isResponseBreached = firstResponseMs > responseDeadlineMs;
    responseRemainingMinutes = Math.round((responseDeadlineMs - firstResponseMs) / 60_000);
  } else {
    // Closed ticket response drift fix: evaluate against closed time if closed without response
    const responseCheckTime = isClosed ? (closedMs ?? now) : now;
    isResponseBreached = responseCheckTime > responseDeadlineMs;
    responseRemainingMinutes = Math.round((responseDeadlineMs - responseCheckTime) / 60_000);
  }

  // Resolution evaluation
  let isResolutionBreached = false;
  let resolutionRemainingMinutes = null;

  if (closedMs !== null) {
    isResolutionBreached = closedMs > resolutionDeadlineMs;
    resolutionRemainingMinutes = Math.round((resolutionDeadlineMs - closedMs) / 60_000);
  } else {
    isResolutionBreached = now > resolutionDeadlineMs;
    resolutionRemainingMinutes = Math.round((resolutionDeadlineMs - now) / 60_000);
  }

  const isBreached = Boolean(isResponseBreached || isResolutionBreached || ticket.slaBreachedAt);
  const isDualBreached = Boolean(isResponseBreached && isResolutionBreached);

  // Urgency classification
  let urgencyLevel = 'safe';
  if (isBreached) {
    urgencyLevel = 'breached';
  } else if (isClosed) {
    urgencyLevel = 'safe';
  } else {
    // Find active earliest deadline
    const activeRemaining = !ticket.firstResponseAt ? responseRemainingMinutes : resolutionRemainingMinutes;
    if (activeRemaining !== null && Number.isFinite(activeRemaining)) {
      if (activeRemaining <= 15) {
        urgencyLevel = 'critical';
      } else if (activeRemaining <= 60) {
        urgencyLevel = 'warning';
      } else {
        urgencyLevel = 'safe';
      }
    }
  }

  return {
    isResponseBreached,
    isResolutionBreached,
    isBreached,
    isDualBreached,
    responseDeadline: responseDeadline.toISOString(),
    resolutionDeadline: resolutionDeadline.toISOString(),
    responseRemainingMinutes,
    resolutionRemainingMinutes,
    urgencyLevel,
  };
}

/**
 * Computes aggregated SLA Analytics respecting RBAC ticket scope.
 *
 * @param {object} filter
 * @returns {Promise<object>}
 */
export async function getSlaAnalytics(filter = {}) {
  const {
    guildId,
    clusterId,
    clusterKey = clusterId,
    optionId,
    startDate,
    endDate,
    days = 30,
    user,
  } = filter;

  let start = startDate ? new Date(startDate) : null;
  let end = endDate ? new Date(endDate) : new Date();

  if (!start && days) {
    start = new Date();
    start.setDate(start.getDate() - (Number(days) - 1));
    start.setHours(0, 0, 0, 0);
  }

  const targetGuildId = guildId || process.env.GUILD_ID;
  const config = targetGuildId
    ? await prisma.guildConfig.findUnique({ where: { guildId: targetGuildId } }).catch(() => null)
        .then((cfg) => cfg ?? prisma.guildConfig.findFirst().catch(() => null))
    : await prisma.guildConfig.findFirst().catch(() => null);

  const where = mergeWhereWithTicketScope({
    ...(start || end ? {
      openedAt: {
        ...(start ? { gte: start } : {}),
        ...(end ? { lte: end } : {}),
      },
    } : {}),
    ...(optionId ? { optionId } : {}),
    ...(clusterKey ? { clusterKey } : {}),
  }, user);

  const tickets = await prisma.ticket.findMany({
    where,
    include: {
      option: {
        select: {
          id: true,
          name: true,
          emoji: true,
          slaResponseMinutes: true,
          slaResolutionMinutes: true,
        },
      },
    },
    take: 10_000,
    orderBy: { openedAt: 'desc' },
  });

  const totalTickets = tickets.length;
  let responseBreaches = 0;
  let resolutionBreaches = 0;
  let dualBreaches = 0;
  let breachedCount = 0;

  const responseTimes = [];
  const resolutionTimes = [];

  const staffBreachMap = new Map();
  const optionBreachMap = new Map();

  for (const ticket of tickets) {
    const sla = calculateTicketSLA(ticket, ticket.option, config);

    if (sla.isResponseBreached) responseBreaches += 1;
    if (sla.isResolutionBreached) resolutionBreaches += 1;
    if (sla.isDualBreached) dualBreaches += 1;
    if (sla.isBreached) breachedCount += 1;

    if (ticket.firstResponseAt && ticket.openedAt) {
      const frMs = new Date(ticket.firstResponseAt).getTime();
      const opMs = new Date(ticket.openedAt).getTime();
      if (Number.isFinite(frMs) && Number.isFinite(opMs)) {
        const diff = (frMs - opMs) / 60_000;
        if (diff >= 0 && Number.isFinite(diff)) responseTimes.push(diff);
      }
    }

    if (ticket.closedAt && ticket.openedAt) {
      const clMs = new Date(ticket.closedAt).getTime();
      const opMs = new Date(ticket.openedAt).getTime();
      if (Number.isFinite(clMs) && Number.isFinite(opMs)) {
        const diff = (clMs - opMs) / 60_000;
        if (diff >= 0 && Number.isFinite(diff)) resolutionTimes.push(diff);
      }
    }

    // Staff breakdown
    if (ticket.claimerId) {
      const current = staffBreachMap.get(ticket.claimerId) || {
        staffId: ticket.claimerId,
        displayName: ticket.claimerName || ticket.claimerId,
        responseBreaches: 0,
        resolutionBreaches: 0,
        totalBreaches: 0,
        totalClaimed: 0,
      };
      current.totalClaimed += 1;
      if (sla.isResponseBreached) current.responseBreaches += 1;
      if (sla.isResolutionBreached) current.resolutionBreaches += 1;
      if (sla.isBreached) current.totalBreaches += 1;
      staffBreachMap.set(ticket.claimerId, current);
    }

    // Option breakdown
    const optId = ticket.optionId || 'unassigned';
    const optName = ticket.option?.name || 'Chưa phân loại';
    const optCurrent = optionBreachMap.get(optId) || {
      optionId: optId,
      optionName: optName,
      total: 0,
      breached: 0,
      responseBreaches: 0,
      resolutionBreaches: 0,
    };
    optCurrent.total += 1;
    if (sla.isResponseBreached) optCurrent.responseBreaches += 1;
    if (sla.isResolutionBreached) optCurrent.resolutionBreaches += 1;
    if (sla.isBreached) optCurrent.breached += 1;
    optionBreachMap.set(optId, optCurrent);
  }

  const complianceRate = totalTickets > 0
    ? Math.round(((totalTickets - breachedCount) / totalTickets) * 1000) / 10
    : 100;

  const avgResponseMinutes = responseTimes.length > 0
    ? Math.round(responseTimes.reduce((acc, v) => acc + v, 0) / responseTimes.length)
    : 0;

  const avgResolutionMinutes = resolutionTimes.length > 0
    ? Math.round(resolutionTimes.reduce((acc, v) => acc + v, 0) / resolutionTimes.length)
    : 0;

  const breachesByStaff = Array.from(staffBreachMap.values())
    .sort((a, b) => b.totalBreaches - a.totalBreaches || b.totalClaimed - a.totalClaimed);

  const byOption = Array.from(optionBreachMap.values()).map((o) => ({
    ...o,
    complianceRate: o.total > 0
      ? Math.round(((o.total - o.breached) / o.total) * 1000) / 10
      : 100,
  })).sort((a, b) => b.breached - a.breached || b.total - a.total);

  return {
    totalTickets,
    evaluatedTickets: totalTickets,
    complianceRate,
    avgResponseMinutes,
    avgResolutionMinutes,
    responseBreaches,
    resolutionBreaches,
    dualBreaches,
    breachesByStaff,
    byOption,
  };
}
