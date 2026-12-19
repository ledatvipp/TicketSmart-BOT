import { getStaff } from '../utils/api.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import { syncStaffMemberAccess } from '../security/ticketChannelPermissions.js';

let timer = null;
let running = false;

async function fetchTicketsByStatus(status) {
  const tickets = [];
  let page = 1;
  let totalPages = 1;
  do {
    const response = await apiClient.get('/api/tickets', {
      params: { status, page, limit: 100 },
      timeout: 15_000,
    });
    const data = response.data?.data || {};
    tickets.push(...(data.tickets || []));
    totalPages = Math.max(1, Number(data.pagination?.totalPages || 1));
    page += 1;
  } while (page <= totalPages && page <= 10_000);
  return tickets;
}

export async function syncTicketAccessScopes(client) {
  if (running) return { skipped: true, changed: 0, failed: 0 };
  running = true;
  try {
    const [staffRows, open, claimed] = await Promise.all([
      getStaff(),
      fetchTicketsByStatus('open'),
      fetchTicketsByStatus('claimed'),
    ]);
    const tickets = [...open, ...claimed];
    let changed = 0;
    let failed = 0;

    for (const ticket of tickets) {
      if (!ticket.channelId || !ticket.optionId) continue;
      const channel = client.channels?.cache?.get?.(String(ticket.channelId))
        || await client.channels?.fetch?.(String(ticket.channelId)).catch(() => null);
      if (!channel) continue;
      const result = await syncStaffMemberAccess({
        channel,
        staffRows,
        optionId: ticket.optionId,
        creatorId: ticket.creatorId,
        reason: `RBAC reconcile ticket #${ticket.ticketNum}`,
      });
      changed += result.changed;
      failed += result.failed;
    }

    if (changed || failed) {
      logger.info(`[TicketAccessSync] reconciled=${changed}, failed=${failed}, tickets=${tickets.length}`);
    }
    return { skipped: false, changed, failed, tickets: tickets.length };
  } catch (error) {
    logger.warn('[TicketAccessSync] lỗi:', error.message);
    return { skipped: false, changed: 0, failed: 1, error: error.message };
  } finally {
    running = false;
  }
}

export function startTicketAccessSync(client, intervalMs = 60_000) {
  stopTicketAccessSync();
  timer = setInterval(() => syncTicketAccessScopes(client), intervalMs);
  timer.unref?.();
}

export function stopTicketAccessSync() {
  if (timer) clearInterval(timer);
  timer = null;
}
