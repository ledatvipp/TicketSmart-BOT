// Auto Cleanup: xóa kênh Discord của ticket đã đóng sau thời gian giữ lại được cấu hình.
// Việc xóa đi qua outbox bền vững (kind 'delete-channel') nên idempotent và tự retry khi bot offline.
import { prisma } from '../lib/db.js';
import { logAudit } from '../lib/audit.js';
import { enqueueBotAction } from './botActionOutbox.js';

const HOUR_MS = 60 * 60_000;
export const CLOSED_RETENTION_HOURS_RANGE = Object.freeze([0, 720]);
export const CLOSED_CLEANUP_BATCH = 25;
const SYSTEM_ACTOR = Object.freeze({ discordId: 'system', username: 'AutoCleanup' });

/** Ép về số nguyên giờ hợp lệ; sai/không có → 0 (tắt). */
export function normalizeRetentionHours(value) {
  const hours = Number(value);
  if (!Number.isFinite(hours)) return 0;
  return Math.max(CLOSED_RETENTION_HOURS_RANGE[0], Math.min(CLOSED_RETENTION_HOURS_RANGE[1], Math.floor(hours)));
}

/** Điều kiện ticket đã đóng, còn kênh, chưa xếp lịch xóa và quá hạn giữ. */
export function closedCleanupWhere(cutoff) {
  return {
    status: 'closed',
    channelId: { not: null },
    channelCleanupQueuedAt: null,
    closedAt: { lte: cutoff },
  };
}

/**
 * Xếp lịch xóa kênh cho các ticket đã đóng quá hạn. Mỗi ticket chỉ thắng đúng một lần nhờ
 * updateMany có guard (channelCleanupQueuedAt = null) trong cùng transaction với việc ghi outbox.
 * @returns {Promise<number>} số kênh vừa được xếp lịch
 */
export async function enqueueClosedTicketCleanups({
  retentionHours, now = new Date(), limit = CLOSED_CLEANUP_BATCH, db = prisma,
} = {}) {
  const hours = normalizeRetentionHours(retentionHours);
  if (hours <= 0) return 0;
  const cutoff = new Date(now.getTime() - hours * HOUR_MS);
  const due = await db.ticket.findMany({
    where: closedCleanupWhere(cutoff),
    orderBy: { closedAt: 'asc' },
    take: Math.max(1, Math.min(100, Number(limit) || CLOSED_CLEANUP_BATCH)),
    select: { id: true, ticketNum: true, channelId: true },
  });

  let queued = 0;
  for (const ticket of due) {
    const won = await db.$transaction(async (tx) => {
      const changed = await tx.ticket.updateMany({
        where: { id: ticket.id, ...closedCleanupWhere(cutoff) },
        data: { channelCleanupQueuedAt: now },
      });
      if (changed.count !== 1) return false;
      await enqueueBotAction(tx, {
        dedupeKey: `closed-cleanup:${ticket.id}`,
        kind: 'delete-channel',
        ticketId: ticket.id,
        channelId: ticket.channelId,
        // requireClosedTicket: bot kiểm tra lại trạng thái trước khi xóa (phòng ticket bị mở lại).
        payload: { reason: `Auto cleanup: ticket #${ticket.ticketNum} đã đóng quá ${hours} giờ`, requireClosedTicket: true },
        now,
      });
      return true;
    }).catch((error) => {
      // dedupeKey trùng = đã có delivery cho ticket này → coi như đã xử lý.
      if (error?.code === 'P2002') return false;
      throw error;
    });
    if (!won) continue;
    queued += 1;
    await logAudit({
      action: 'ticket.channel.cleanup',
      actorId: SYSTEM_ACTOR.discordId,
      actorName: SYSTEM_ACTOR.username,
      actorKind: 'system',
      ticketId: ticket.id,
      metadata: { retentionHours: hours },
    }).catch(() => {});
  }
  return queued;
}
