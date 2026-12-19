export function cutoffFromNow(nowMs, amount, unitMs) {
  return new Date(Number(nowMs) - Number(amount) * Number(unitMs));
}

export function inactiveTicketWhere(ticketId, cutoff) {
  return {
    id: String(ticketId),
    status: { in: ['open', 'claimed'] },
    OR: [
      { lastMessageAt: { lte: cutoff } },
      { lastMessageAt: null, openedAt: { lte: cutoff } },
    ],
  };
}

export function autoEscalateWhere(ticketId, cutoff) {
  return {
    id: String(ticketId),
    status: 'open',
    claimerId: null,
    priority: { not: 'urgent' },
    lastEscalatedAt: null,
    openedAt: { lte: cutoff },
  };
}

export function slaBreachWhere(ticketId, cutoff) {
  return {
    id: String(ticketId),
    status: { in: ['open', 'claimed'] },
    firstResponseAt: null,
    slaBreachedAt: null,
    openedAt: { lte: cutoff },
  };
}

export function buildStaffReplyLookupWhere(ticket, staffIdSet = new Set()) {
  const nonStaffWatcherIds = String(ticket?.watchers || '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id && !staffIdSet.has(id));

  const excludedAuthorIds = [...new Set([ticket?.creatorId, ...nonStaffWatcherIds].filter(Boolean).map(String))];

  return {
    ticketId: String(ticket.id),
    isBot: false,
    isInternal: false,
    ...(excludedAuthorIds.length === 1
      ? { authorId: { not: excludedAuthorIds[0] } }
      : excludedAuthorIds.length > 1
        ? { authorId: { notIn: excludedAuthorIds } }
        : {}),
  };
}

export function slaResolutionBreachWhere(ticketId, cutoff) {
  return {
    id: String(ticketId),
    status: { in: ['open', 'claimed'] },
    firstResponseAt: null,
    slaBreachedAt: null,
    closedAt: null,
    openedAt: { lte: cutoff },
  };
}

