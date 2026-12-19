/** Canonical terminal-state mutation shared by manual and automated close paths. */
export function buildClosedTicketData({ actorId, reason = null, at = new Date() }) {
  return {
    status: 'closed',
    workflowStatus: 'resolved',
    aiPaused: true,
    closedAt: at,
    closedBy: String(actorId),
    closeReason: reason,
  };
}
