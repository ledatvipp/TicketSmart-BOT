import { prisma } from '../lib/db.js';

function boundedEnv(name, fallback, min, max) {
  const parsed = Number(process.env[name] || fallback);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

const MAX_ATTEMPTS = boundedEnv('BOT_ACTION_MAX_ATTEMPTS', 6, 1, 20);
const PROCESSING_TIMEOUT_MS = boundedEnv('BOT_ACTION_PROCESSING_TIMEOUT_MS', 120_000, 30_000, 3_600_000);
const BATCH_SIZE = boundedEnv('BOT_ACTION_BATCH_SIZE', 50, 1, 200);
const RETRY_DELAYS_MS = [30_000, 60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

function truncateError(value) {
  const text = String(value?.message || value || 'Bot action failed');
  return text.length > 1_000 ? `${text.slice(0, 997)}...` : text;
}

function retryAtForAttempt(attempts, now = Date.now()) {
  const delay = RETRY_DELAYS_MS[Math.min(Math.max(attempts - 1, 0), RETRY_DELAYS_MS.length - 1)];
  return new Date(now + delay);
}

export async function enqueueBotAction(tx, {
  dedupeKey,
  kind,
  ticketId = null,
  channelId,
  payload = {},
  now = new Date(),
}) {
  if (!dedupeKey || !kind || !channelId) throw new Error('Bot outbox action thiếu dedupeKey/kind/channelId');
  return tx.botActionDelivery.create({
    data: {
      dedupeKey: String(dedupeKey),
      kind: String(kind),
      ticketId: ticketId ? String(ticketId) : null,
      channelId: String(channelId),
      payload: JSON.stringify(payload || {}),
      status: 'pending',
      attempts: 0,
      nextAttemptAt: now,
    },
  });
}

function parsePayload(raw) {
  try {
    const value = JSON.parse(String(raw || '{}'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function serializeBotAction(delivery) {
  return {
    ...parsePayload(delivery.payload),
    deliveryId: delivery.id,
    kind: delivery.kind,
    ticketId: delivery.ticketId,
    channelId: delivery.channelId,
    attempt: delivery.attempts,
  };
}

async function claimDelivery(candidate, now, staleBefore, kinds, db) {
  const claim = await db.botActionDelivery.updateMany({
    where: {
      id: candidate.id,
      ...(kinds ? { kind: { in: kinds } } : {}),
      OR: [
        { status: { in: ['pending', 'retry'] }, nextAttemptAt: { lte: now } },
        { status: 'processing', lockedAt: { lte: staleBefore } },
      ],
    },
    data: {
      status: 'processing',
      lockedAt: now,
      attempts: { increment: 1 },
    },
  });
  if (claim.count !== 1) return null;
  return db.botActionDelivery.findUnique({ where: { id: candidate.id } });
}

export async function leaseBotActions({ limit = BATCH_SIZE, kinds = null, db = prisma } = {}) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - PROCESSING_TIMEOUT_MS);
  const candidates = await db.botActionDelivery.findMany({
    where: {
      ...(kinds ? { kind: { in: kinds } } : {}),
      OR: [
        { status: { in: ['pending', 'retry'] }, nextAttemptAt: { lte: now } },
        { status: 'processing', lockedAt: { lte: staleBefore } },
      ],
    },
    orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
    take: Math.max(1, Math.min(BATCH_SIZE, Number(limit) || BATCH_SIZE)),
    select: { id: true },
  });

  const leased = [];
  for (const candidate of candidates) {
    const delivery = await claimDelivery(candidate, now, staleBefore, kinds, db);
    if (delivery) leased.push(serializeBotAction(delivery));
  }
  return leased;
}

export async function acknowledgeBotAction(id, { success, error = null, attempt = null, kinds = null, db = prisma, onDelivered = null } = {}) {
  const delivery = await db.botActionDelivery.findUnique({ where: { id: String(id) } });
  if (!delivery) return { status: 'not_found' };
  if (kinds && !kinds.includes(delivery.kind)) return { status: 'not_found' };
  if (delivery.status === 'delivered') return { status: 'already_delivered', delivery };
  if (delivery.status === 'dead') return { status: 'dead', delivery };
  if (delivery.status !== 'processing') return { status: 'conflict', delivery };
  const expectedAttempt = Number(attempt);
  if (!Number.isInteger(expectedAttempt) || expectedAttempt < 1 || delivery.attempts !== expectedAttempt) {
    return { status: 'stale_attempt', delivery };
  }

  const now = new Date();
  if (success === true) {
    return db.$transaction(async (tx) => {
      const updated = await tx.botActionDelivery.updateMany({
        where: { id: delivery.id, status: 'processing', attempts: expectedAttempt },
        data: {
          status: 'delivered',
          lockedAt: null,
          lastError: null,
          deliveredAt: now,
        },
      });
      if (updated.count !== 1) return { status: 'conflict' };

      // Auto-close channel deletion is a second, idempotent durable action.
      // This prevents an ACK-loss from deleting the channel before the send
      // delivery can be recognized as complete on retry.
      if (delivery.kind === 'auto-close' && delivery.channelId) {
        await enqueueBotAction(tx, {
          dedupeKey: `delete-channel:${delivery.id}`,
          kind: 'delete-channel',
          ticketId: delivery.ticketId,
          channelId: delivery.channelId,
          payload: { reason: 'Auto-close inactive' },
          now: new Date(now.getTime() + 5_000),
        });
      }

      if (onDelivered) await onDelivered(tx, delivery, now);

      return { status: 'ok' };
    });
  }

  const dead = delivery.attempts >= MAX_ATTEMPTS;
  const updated = await db.botActionDelivery.updateMany({
    where: { id: delivery.id, status: 'processing', attempts: expectedAttempt },
    data: {
      status: dead ? 'dead' : 'retry',
      lockedAt: null,
      lastError: truncateError(error),
      deliveredAt: null,
      nextAttemptAt: dead ? delivery.nextAttemptAt : retryAtForAttempt(delivery.attempts, now.getTime()),
    },
  });
  return { status: updated.count === 1 ? (dead ? 'dead' : 'retry') : 'conflict' };
}
