import { prisma } from '../lib/db.js';
import { leaseBotActions, acknowledgeBotAction } from '../services/botActionOutbox.js';
import { captureResolvedTicketLearning } from './resolvedTicketLearning.js';

export const SMARTLEARN_TICKET_EXTRACT_KIND = 'smartlearn-ticket-extract';
const KINDS = Object.freeze([SMARTLEARN_TICKET_EXTRACT_KIND]);
const TERMINAL_SKIP_REASONS = new Set(['disabled', 'missing_context', 'ticket_not_closed', 'no_verified_resolution', 'already_learned', 'recently_rejected']);
let worker = null;

export async function runTicketLearningOnce({ db = prisma, capture = captureResolvedTicketLearning } = {}) {
  const actions = await leaseBotActions({ db, kinds: KINDS, limit: 1 });
  if (!actions.length) return null;
  const action = actions[0];
  let renewal = null;
  const heartbeat = setInterval(() => {
    if (renewal) return;
    renewal = db.botActionDelivery.updateMany({
      where: { id: action.deliveryId, kind: SMARTLEARN_TICKET_EXTRACT_KIND, status: 'processing', attempts: action.attempt },
      data: { lockedAt: new Date() },
    }).catch(() => {}).finally(() => { renewal = null; });
  }, 10_000);
  heartbeat.unref?.();
  let success = false;
  try {
    const result = await capture(db, action.ticketId, { guildId: action.guildId });
    success = Boolean(result && (!result.skipped || TERMINAL_SKIP_REASONS.has(result.reason)));
  } catch {
    // Keep transcript contents and provider response details out of the outbox.
  } finally {
    clearInterval(heartbeat);
    await renewal;
  }
  return acknowledgeBotAction(action.deliveryId, {
    db, kinds: KINDS, attempt: action.attempt, success,
    error: success ? null : 'extraction_unavailable',
  });
}

export function startTicketLearningWorker({ db = prisma, capture = captureResolvedTicketLearning, pollIntervalMs = 5000 } = {}) {
  if (worker) return;
  const state = { stopped: false, timer: null, active: null };
  worker = state;
  const delay = Math.max(1000, Math.min(60_000, Number(pollIntervalMs) || 5000));
  const tick = () => {
    if (state.stopped) return;
    state.active = runTicketLearningOnce({ db, capture }).catch(() => {
      console.warn('[SMARTLEARN TICKET WORKER] Không thể xử lý hàng đợi học ticket');
    }).finally(() => {
      state.active = null;
      if (!state.stopped) {
        state.timer = setTimeout(tick, delay);
        state.timer.unref?.();
      }
    });
  };
  tick();
}

export async function stopTicketLearningWorker() {
  const state = worker;
  if (!state) return;
  state.stopped = true;
  clearTimeout(state.timer);
  await state.active;
  if (worker === state) worker = null;
}

export function getTicketLearningWorkerStatus() {
  return {
    status: worker && !worker.stopped ? 'running' : 'stopped',
    busy: Boolean(worker?.active),
  };
}
