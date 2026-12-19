// Auto-actions controller — atomic state transitions + durable Discord outbox.
import { prisma } from '../../lib/db.js';
import { TICKET_KINDS } from '../../moderation/policy.js';
import { emit } from '../../lib/realtime.js';
import { logAudit } from '../../lib/audit.js';
import { captureResolvedTicketLearning } from '../../smartlearn/resolvedTicketLearning.js';
import { buildClosedTicketData } from '../../services/ticketState.js';
import { validateAdminReplyDelivery } from '../../services/admin-ai-drafts.js';
import {
  acknowledgeBotAction,
  enqueueBotAction,
  leaseBotActions,
} from '../../services/botActionOutbox.js';
import {
  autoEscalateWhere,
  buildStaffReplyLookupWhere,
  cutoffFromNow,
  inactiveTicketWhere,
  slaBreachWhere,
  slaResolutionBreachWhere,
} from '../../services/autoActionPolicy.js';
import { enqueueClosedTicketCleanups } from '../../services/closedTicketCleanup.js';

const HOUR_MS = 60 * 60_000;
const MINUTE_MS = 60_000;
const SYSTEM_ACTOR = Object.freeze({ discordId: 'system', username: 'Automation' });

/**
 * POST /api/auto-actions/run (bot secret only)
 * Applies guarded DB transitions, writes Discord side effects to the same
 * transaction, then leases pending/retry outbox rows to the bot worker.
 */
export async function runAutoActions(_req, res) {
  try {
    const config = await prisma.guildConfig.findFirst();
    if (!config) {
      const actions = await leaseBotActions({ kinds: TICKET_KINDS });
      return res.json({ success: true, data: { actions } });
    }

    const nowMs = Date.now();
    const now = new Date(nowMs);
    const openTickets = await prisma.ticket.findMany({
      where: { status: { in: ['open', 'claimed'] } },
      include: { option: true },
    });

    const needsFirstResponseSync = openTickets.some(
      (ticket) => !(ticket.firstResponseAt || ticket.lastStaffMessageAt || ticket.claimedAt),
    );
    const staffIdSet = needsFirstResponseSync
      ? new Set((await prisma.staff.findMany({ select: { discordId: true } })).map((s) => s.discordId))
      : new Set();

    for (const ticket of openTickets) {
      const autoCloseHours = ticket.option?.autoCloseHours ?? config.defaultAutoCloseHours;
      const autoEscalateMinutes = ticket.option?.autoEscalateMinutes ?? config.defaultAutoEscalateMinutes;
      const openedAtMs = new Date(ticket.openedAt).getTime();
      const lastActivityMs = ticket.lastMessageAt ? new Date(ticket.lastMessageAt).getTime() : openedAtMs;
      let effectivePriority = ticket.priority;

      // Tự động kiểm tra & đồng bộ firstResponseAt nếu đã có Admin/Staff trả lời hoặc nhận Ticket
      let effectiveFirstResponseAt = ticket.firstResponseAt || ticket.lastStaffMessageAt || ticket.claimedAt || null;
      if (!effectiveFirstResponseAt) {
        const staffMsg = await prisma.message.findFirst({
          where: buildStaffReplyLookupWhere(ticket, staffIdSet),
          orderBy: { timestamp: 'asc' },
          select: { timestamp: true },
        });
        if (staffMsg?.timestamp) {
          effectiveFirstResponseAt = staffMsg.timestamp;
          await prisma.ticket.update({
            where: { id: ticket.id },
            data: {
              firstResponseAt: staffMsg.timestamp,
              lastStaffMessageAt: ticket.lastStaffMessageAt || staffMsg.timestamp,
              workflowStatus: ticket.workflowStatus === 'waiting_staff' ? 'waiting_user' : ticket.workflowStatus,
            },
          }).catch(() => {});
        }
      }

      // 1) Auto-close inactive ticket. The due condition is checked again in
      // updateMany, so a concurrent reply/lastMessageAt change wins safely.
      if (autoCloseHours > 0) {
        const cutoff = cutoffFromNow(nowMs, autoCloseHours, HOUR_MS);
        const snapshotDue = lastActivityMs <= cutoff.getTime();
        if (snapshotDue) {
          const closeReason = `Auto-close: inactive ${autoCloseHours}h`;
          const closed = await prisma.$transaction(async (tx) => {
            const changed = await tx.ticket.updateMany({
              where: inactiveTicketWhere(ticket.id, cutoff),
              data: buildClosedTicketData({
                actorId: SYSTEM_ACTOR.discordId,
                reason: closeReason,
                at: now,
              }),
            });
            if (changed.count !== 1) return null;

            if (ticket.channelId) {
              await enqueueBotAction(tx, {
                // The transition winner is unique; timestamp lets a future
                // reopen create a separate auto-close delivery.
                dedupeKey: `auto-close:${ticket.id}:${nowMs}`,
                kind: 'auto-close',
                ticketId: ticket.id,
                channelId: ticket.channelId,
                payload: { inactiveHours: autoCloseHours },
                now,
              });
            }

            return tx.ticket.findUnique({
              where: { id: ticket.id },
              include: { option: true },
            });
          });

          if (closed) {
            await logAudit({
              action: 'ticket.close',
              actorId: SYSTEM_ACTOR.discordId,
              actorName: 'AutoClose',
              actorKind: 'system',
              ticketId: ticket.id,
              metadata: { reason: 'inactive', inactiveHours: autoCloseHours },
            });
            await captureResolvedTicketLearning(prisma, ticket.id).catch((error) => {
              console.warn('[AUTO CLOSE SMARTLEARN]', ticket.id, error.message);
            });
            emit('ticket:closed', closed);
            emit('ticket:updated', closed);
            continue;
          }
        }
      }

      // 2) Auto-escalate unclaimed ticket. The UPDATE repeats status, claim,
      // due-time, priority and lastEscalatedAt guards to reject stale snapshots.
      if (autoEscalateMinutes > 0) {
        const cutoff = cutoffFromNow(nowMs, autoEscalateMinutes, MINUTE_MS);
        const snapshotDue = openedAtMs <= cutoff.getTime()
          && ticket.status === 'open'
          && !ticket.claimerId
          && !effectiveFirstResponseAt
          && ticket.priority !== 'urgent'
          && !ticket.lastEscalatedAt;

        if (snapshotDue) {
          const escalated = await prisma.$transaction(async (tx) => {
            const changed = await tx.ticket.updateMany({
              where: autoEscalateWhere(ticket.id, cutoff),
              data: { priority: 'urgent', lastEscalatedAt: now },
            });
            if (changed.count !== 1) return null;

            if (ticket.channelId) {
              await enqueueBotAction(tx, {
                dedupeKey: `auto-escalate:${ticket.id}`,
                kind: 'auto-escalate',
                ticketId: ticket.id,
                channelId: ticket.channelId,
                payload: {
                  waitMinutes: autoEscalateMinutes,
                  allowedStaffRoles: ticket.option?.allowedStaffRoles || '',
                },
                now,
              });
            }

            return tx.ticket.findUnique({
              where: { id: ticket.id },
              include: { option: true },
            });
          });

          if (escalated) {
            await logAudit({
              action: 'ticket.priority',
              actorId: SYSTEM_ACTOR.discordId,
              actorName: 'AutoEscalate',
              actorKind: 'system',
              ticketId: ticket.id,
              metadata: { from: ticket.priority, to: 'urgent', reason: 'no-claim' },
            });
            emit('ticket:updated', escalated);
            effectivePriority = 'urgent';
          }
        }
      }

      // 3.1) Response SLA breach. firstResponseAt is guarded atomically
      const optResponseSla = Number(ticket.option?.slaResponseMinutes);
      const responseSlaMinutes = optResponseSla > 0 ? optResponseSla : pickSla(effectivePriority, config);
      if (responseSlaMinutes > 0) {
        const cutoff = cutoffFromNow(nowMs, responseSlaMinutes, MINUTE_MS);
        const snapshotDue = openedAtMs <= cutoff.getTime()
          && !effectiveFirstResponseAt
          && !ticket.slaBreachedAt;

        if (snapshotDue) {
          const elapsedMinutes = Math.max(0, Math.round((nowMs - openedAtMs) / MINUTE_MS));
          const shouldEscalate = effectivePriority !== 'urgent';
          const breached = await prisma.$transaction(async (tx) => {
            const changed = await tx.ticket.updateMany({
              where: slaBreachWhere(ticket.id, cutoff),
              data: {
                slaBreachedAt: now,
                ...(shouldEscalate ? { priority: 'urgent', lastEscalatedAt: now } : {}),
              },
            });
            if (changed.count !== 1) return null;

            if (ticket.channelId) {
              await enqueueBotAction(tx, {
                dedupeKey: `sla-response-breach:${ticket.id}`,
                kind: 'sla-breach',
                ticketId: ticket.id,
                channelId: ticket.channelId,
                payload: {
                  breachType: 'response',
                  targetMinutes: responseSlaMinutes,
                  elapsedMinutes,
                  allowedStaffRoles: ticket.option?.allowedStaffRoles || '',
                },
                now,
              });
            }

            return tx.ticket.findUnique({
              where: { id: ticket.id },
              include: { option: true },
            });
          });

          if (breached) {
            effectivePriority = 'urgent';
            await logAudit({
              action: 'ticket.sla.breach',
              actorId: SYSTEM_ACTOR.discordId,
              actorName: 'SLA',
              actorKind: 'system',
              ticketId: ticket.id,
              metadata: {
                breachType: 'response',
                targetMinutes: responseSlaMinutes,
                elapsedMinutes,
                escalatedToUrgent: shouldEscalate,
              },
            });
            emit('ticket:updated', breached);
          }
        }
      }

      // 3.2) Resolution SLA breach detection & proactive escalation
      // Không bao giờ cảnh báo sai nếu Admin/Staff đã phản hồi hoặc đã nhận xử lý Ticket
      const optResolutionSla = Number(ticket.option?.slaResolutionMinutes);
      const resolutionSlaMinutes = optResolutionSla > 0 ? optResolutionSla : (config.slaResolutionMinutes ?? 1440);
      if (
        resolutionSlaMinutes > 0
        && ['open', 'claimed'].includes(ticket.status)
        && !ticket.closedAt
        && !ticket.slaBreachedAt
        && !effectiveFirstResponseAt
        && !ticket.claimerId
      ) {
        const resCutoff = cutoffFromNow(nowMs, resolutionSlaMinutes, MINUTE_MS);
        const resSnapshotDue = openedAtMs <= resCutoff.getTime() && !ticket.closedAt && !ticket.slaBreachedAt && !effectiveFirstResponseAt;

        if (resSnapshotDue) {
          const elapsedMinutes = Math.max(0, Math.round((nowMs - openedAtMs) / MINUTE_MS));
          const shouldEscalate = effectivePriority !== 'urgent';

          const [alreadyQueued, alreadyLogged] = await Promise.all([
            prisma.botActionDelivery.findFirst({
              where: { dedupeKey: `sla-resolution-breach:${ticket.id}` },
              select: { id: true },
            }),
            prisma.auditLog.findFirst({
              where: { ticketId: ticket.id, action: 'ticket.sla.breach' },
              select: { id: true },
            }),
          ]);

          if (!alreadyQueued && !alreadyLogged) {
            const resBreached = await prisma.$transaction(async (tx) => {
              const changed = await tx.ticket.updateMany({
                where: slaResolutionBreachWhere(ticket.id, resCutoff),
                data: {
                  slaBreachedAt: ticket.slaBreachedAt || now,
                  ...(shouldEscalate ? { priority: 'urgent', lastEscalatedAt: now } : {}),
                },
              });
              if (changed.count !== 1) return null;

              if (ticket.channelId) {
                await enqueueBotAction(tx, {
                  dedupeKey: `sla-resolution-breach:${ticket.id}`,
                  kind: 'sla-breach',
                  ticketId: ticket.id,
                  channelId: ticket.channelId,
                  payload: {
                    breachType: 'resolution',
                    targetMinutes: resolutionSlaMinutes,
                    elapsedMinutes,
                    allowedStaffRoles: ticket.option?.allowedStaffRoles || '',
                  },
                  now,
                });
              }

              return tx.ticket.findUnique({
                where: { id: ticket.id },
                include: { option: true },
              });
            });

            if (resBreached) {
              effectivePriority = 'urgent';
              await logAudit({
                action: 'ticket.sla.breach',
                actorId: SYSTEM_ACTOR.discordId,
                actorName: 'SLA',
                actorKind: 'system',
                ticketId: ticket.id,
                metadata: {
                  breachType: 'resolution',
                  targetMinutes: resolutionSlaMinutes,
                  elapsedMinutes,
                  escalatedToUrgent: shouldEscalate,
                },
              });
              emit('ticket:updated', resBreached);
            }
          }
        }
      }
    }

    // 4) Auto Cleanup: xếp lịch xóa kênh của ticket đã đóng quá thời gian giữ (nếu bật).
    await enqueueClosedTicketCleanups({ retentionHours: config.closedTicketRetentionHours, now }).catch((error) => {
      console.warn('[CLOSED CLEANUP]', error.message);
    });

    const actions = await leaseBotActions({ kinds: TICKET_KINDS });
    return res.json({ success: true, data: { actions } });
  } catch (error) {
    console.error('[AUTO ACTIONS ERROR]', error);
    return res.status(500).json({ success: false, message: 'Lỗi auto actions' });
  }
}

/** POST /api/auto-actions/:id/ack (bot secret only) */
export async function acknowledgeAutoAction(req, res) {
  try {
    const success = req.body?.success === true;
    const error = success ? null : String(req.body?.error || 'Discord action failed').slice(0, 1_000);
    const attempt = Number(req.body?.attempt);
    if (!Number.isInteger(attempt) || attempt < 1) {
      return res.status(400).json({ success: false, message: 'attempt không hợp lệ' });
    }

    const delivery = await prisma.botActionDelivery.findUnique({ where: { id: req.params.id } });
    const result = await acknowledgeBotAction(req.params.id, { success, error, attempt, kinds: TICKET_KINDS, onDelivered: async (tx, item, now) => {
      if (item.kind !== 'admin-ticket-reply') return;
      const payload = JSON.parse(item.payload);
      const sent = req.body?.delivered === true && ['sent','reconciled'].includes(req.body.outcome) && /^\d{15,22}$/.test(req.body.discordMessageId || '');
      const status = sent ? 'SENT' : req.body?.outcome === 'cancelled' ? 'CANCELLED' : 'UNCERTAIN';
      await tx.adminAiDraft.updateMany({ where: { id: payload.draftId, ownerId: payload.actorId, guildId: payload.guildId, status: 'QUEUED' }, data: { status, appliedAt: sent ? now : null, result: JSON.stringify({ deliveryId: item.id, sent, outcome: req.body?.outcome || 'uncertain', ...(sent ? { discordMessageId: req.body.discordMessageId } : {}) }) } });
      await tx.auditLog.create({ data: { ticketId: item.ticketId, actorId: payload.actorId, actorName: payload.actorName || 'Admin', actorKind: 'user', action: 'admin-ai.reply-delivery', metadata: JSON.stringify({ draftId: payload.draftId, status, deliveryId: item.id }) } });
    } });
    if (result.status === 'dead' && delivery?.kind === 'admin-ticket-reply') {
      const payload = JSON.parse(delivery.payload);
      await prisma.adminAiDraft.updateMany({ where: { id: payload.draftId, status: 'QUEUED' }, data: { status: 'FAILED', result: JSON.stringify({ deliveryId: delivery.id, sent: false }) } });
    }
    if (result.status === 'not_found') {
      return res.status(404).json({ success: false, message: 'Không tìm thấy delivery' });
    }
    if (result.status === 'conflict') {
      return res.status(409).json({ success: false, message: 'Delivery không ở trạng thái processing' });
    }
    if (result.status === 'stale_attempt') {
      return res.status(409).json({ success: false, message: 'ACK/NACK thuộc lease attempt cũ' });
    }

    return res.json({ success: true, data: { status: result.status } });
  } catch (error) {
    console.error('[AUTO ACTION ACK ERROR]', error);
    return res.status(500).json({ success: false, message: 'Lỗi xác nhận auto action' });
  }
}

export async function approvedAdminReply(req, res, next) {
  try {
    const draft = await prisma.adminAiDraft.findUnique({ where: { id: req.params.draftId } });
    if (!draft || draft.guildId !== process.env.GUILD_ID) return res.status(404).json({ success: false, message: 'Không tìm thấy bản duyệt' });
    const ticket = await prisma.ticket.findUnique({ where: { id: draft.targetId }, select: { channelId: true } });
    const data = await validateAdminReplyDelivery({ draftId: draft.id, guildId: draft.guildId, ticketId: draft.targetId, channelId: ticket?.channelId, actorId: draft.ownerId });
    return res.json({ success: true, data });
  }
  catch (error) { next(error); }
}

function pickSla(priority, config) {
  switch (priority) {
    case 'urgent': return config.slaUrgentMinutes;
    case 'high': return config.slaHighMinutes;
    default: return config.slaNormalMinutes;
  }
}
