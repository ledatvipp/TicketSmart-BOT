// Dọn dữ liệu bảo mật/thông báo/outbox/telemetry định kỳ theo lô nhỏ (batch)
// để DB SQLite luôn gọn nhẹ, không khóa ghi lâu và tự động thu hồi dung lượng khi đầy.
import { prisma, getDatabaseStorageStats, optimizeAndCheckpointDb } from './db.js';
import { purgeRefreshTokens } from '../api/security/sessions.js';
import { purgeLoginThrottle } from './loginThrottle.js';
import { purgeSecurityEvents } from './securityEvents.js';
import { purgeNotifications } from './notifications.js';
import { pruneChatLevelLedger } from '../services/chatLevelService.js';
import { compactBloatedBackupPayloads, runScheduledBackupAndPrune } from '../services/backupService.js';

const DEFAULT_INTERVAL_MS = 30 * 60_000;
const BATCH_SIZE = 500;
const MAX_BATCHES = 10;

let timer = null;
let inFlight = null;
let lastRunAt = null;
let lastSummary = null;

function days(name, fallback, pressureMultiplier = 1) {
  const value = Number(process.env[name]);
  const base = Number.isInteger(value) && value >= 1 && value <= 3650 ? value : fallback;
  return Math.max(1, Math.floor(base * pressureMultiplier));
}

function cutoffDate(now, retentionDays) {
  return new Date(now.getTime() - retentionDays * 86_400_000);
}

/**
 * Xóa theo lô nhỏ dựa trên danh sách ID để không giữ khóa ghi SQLite lâu.
 */
async function deleteInBatches(modelDelegate, where, { maxBatches = MAX_BATCHES, batchSize = BATCH_SIZE } = {}) {
  if (!modelDelegate || typeof modelDelegate.findMany !== 'function') return 0;
  let totalDeleted = 0;
  for (let i = 0; i < maxBatches; i += 1) {
    const rows = await modelDelegate.findMany({
      where,
      select: { id: true },
      take: batchSize,
    });
    if (!rows.length) break;
    const res = await modelDelegate.deleteMany({
      where: { id: { in: rows.map((r) => r.id) } },
    });
    totalDeleted += res?.count || 0;
    if (rows.length < batchSize) break;
  }
  return totalDeleted;
}

async function pruneZeroXpChatMessages(now, db = prisma) {
  // Các dòng ChatLevelMessage có awardedExperience = 0 (bị từ chối do cooldown) chỉ cần giữ 24h
  const oneDayAgo = new Date(now.getTime() - 86_400_000);
  return deleteInBatches(db.chatLevelMessage, {
    awardedExperience: 0,
    createdAt: { lt: oneDayAgo },
  });
}

async function pruneOutboxDeliveries(now, pressureMult, db = prisma) {
  const botCutoff = cutoffDate(now, days('BOT_DELIVERY_RETENTION_DAYS', 7, pressureMult));
  const webhookCutoff = cutoffDate(now, days('WEBHOOK_DELIVERY_RETENTION_DAYS', 14, pressureMult));
  const [botDeleted, webhookDeleted] = await Promise.all([
    deleteInBatches(db.botActionDelivery, {
      status: { in: ['delivered', 'dead'] },
      createdAt: { lt: botCutoff },
    }),
    deleteInBatches(db.webhookDelivery, {
      status: { in: ['delivered', 'dead'] },
      createdAt: { lt: webhookCutoff },
    }),
  ]);
  return botDeleted + webhookDeleted;
}

async function pruneTicketRateLimitLogs(now, db = prisma) {
  const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000);
  const twoHoursAgo = new Date(now.getTime() - 2 * 3600_000);
  const [logsDeleted, locksRes] = await Promise.all([
    deleteInBatches(db.ticketCreateLog, { createdAt: { lt: twoDaysAgo } }),
    db.ticketCreationLock?.deleteMany
      ? db.ticketCreationLock.deleteMany({ where: { touchedAt: { lt: twoHoursAgo } } }).catch(() => ({ count: 0 }))
      : { count: 0 },
  ]);
  return logsDeleted + (locksRes?.count || 0);
}

async function pruneSmartTelemetryAndConversations(now, pressureMult, db = prisma) {
  const telemetryCutoff = cutoffDate(now, days('TELEMETRY_RETENTION_DAYS', 30, pressureMult));
  const draftCutoff = cutoffDate(now, days('AI_DRAFT_RETENTION_DAYS', 7, pressureMult));

  let expiredConvs = 0;
  try {
    const convRes = await db.smartConversation.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    expiredConvs = convRes?.count || 0;
  } catch {}

  const [executionsDeleted, detectionsDeleted, draftsDeleted] = await Promise.all([
    deleteInBatches(db.actionExecution, { createdAt: { lt: telemetryCutoff } }).catch(() => 0),
    deleteInBatches(db.intentDetection, {
      createdAt: { lt: telemetryCutoff },
      feedback: { is: null },
    }).catch(() => 0),
    deleteInBatches(db.adminAiDraft, {
      OR: [
        { expiresAt: { lt: now } },
        { status: { in: ['APPLIED', 'REJECTED', 'EXPIRED'] }, updatedAt: { lt: draftCutoff } },
      ],
    }).catch(() => 0),
  ]);

  return expiredConvs + executionsDeleted + detectionsDeleted + draftsDeleted;
}

async function pruneModerationAndGameLogs(now, pressureMult, db = prisma) {
  const modCutoff = cutoffDate(now, days('MODERATION_CASE_RETENTION_DAYS', 30, pressureMult));
  const attemptCutoff = cutoffDate(now, days('CHAT_GAME_ATTEMPT_RETENTION_DAYS', 14, pressureMult));
  const expiredRoundCutoff = cutoffDate(now, days('CHAT_GAME_EXPIRED_RETENTION_DAYS', 30, pressureMult));
  const grantCutoff = cutoffDate(now, days('REWARD_GRANT_RETENTION_DAYS', 60, pressureMult));

  let slowmodeDeleted = 0;
  try {
    const res = await db.moderationSlowmodeState.deleteMany({ where: { expiresAt: { lte: now } } });
    slowmodeDeleted = res?.count || 0;
  } catch {}

  const [casesDeleted, attemptsDeleted, roundsDeleted, grantsDeleted] = await Promise.all([
    deleteInBatches(db.moderationCase, {
      status: { not: 'PENDING' },
      createdAt: { lt: modCutoff },
    }).catch(() => 0),
    deleteInBatches(db.chatGameAnswerAttempt, {
      createdAt: { lt: attemptCutoff },
    }).catch(() => 0),
    deleteInBatches(db.chatGameRound, {
      status: { in: ['EXPIRED', 'CANCELLED'] },
      activeSlot: null,
      closedAt: { lt: expiredRoundCutoff },
    }).catch(() => 0),
    deleteInBatches(db.chatLevelRewardGrant, {
      status: { in: ['COMPLETED', 'FAILED'] },
      updatedAt: { lt: grantCutoff },
    }).catch(() => 0),
  ]);

  return slowmodeDeleted + casesDeleted + attemptsDeleted + roundsDeleted + grantsDeleted;
}

export async function dedupeSlaBreachAuditLogs(db = prisma) {
  const countRows = await db.$queryRawUnsafe(
    `SELECT COUNT(*) AS "cnt" FROM "AuditLog" WHERE "action" = 'ticket.sla.breach'`
  ).catch(() => []);
  const totalCount = Number(countRows?.[0]?.cnt ?? 0);
  if (!Number.isFinite(totalCount) || totalCount <= 1) return 0;

  const keepRows = await db.$queryRawUnsafe(`
    SELECT MAX("id") AS "keepId"
    FROM "AuditLog"
    WHERE "action" = 'ticket.sla.breach'
    GROUP BY COALESCE("ticketId", '__null__')
  `).catch(() => []);
  const keepIds = (Array.isArray(keepRows) ? keepRows : [])
    .map((r) => (r?.keepId != null ? String(r.keepId) : ''))
    .filter(Boolean);

  if (keepIds.length === 0 || totalCount <= keepIds.length) return 0;

  const notInExpr = keepIds.length <= 2000
    ? keepIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',')
    : `SELECT MAX("id") FROM "AuditLog" WHERE "action" = 'ticket.sla.breach' GROUP BY COALESCE("ticketId", '__null__')`;

  const chunkSize = 40_000;
  const maxChunks = 80;
  let deletedTotal = 0;

  for (let chunk = 0; chunk < maxChunks; chunk += 1) {
    const deleted = Number(await db.$executeRawUnsafe(`
      DELETE FROM "AuditLog"
      WHERE rowid IN (
        SELECT rowid FROM "AuditLog"
        WHERE "action" = 'ticket.sla.breach' AND "id" NOT IN (${notInExpr})
        LIMIT ${chunkSize}
      )
    `).catch(() => 0));
    if (!deleted) break;
    deletedTotal += deleted;

    if ((chunk + 1) % 3 === 0) {
      await db.$queryRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {});
    }
    if (deleted < chunkSize) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }

  if (deletedTotal > 0) {
    await db.$queryRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {});
    console.log(`🧹 [HOUSEKEEPING:slaAuditDedupe] Đã dọn ${deletedTotal} bản ghi AuditLog ticket.sla.breach trùng lặp (giữ lại ${keepIds.length} mốc)`);
  }
  return deletedTotal;
}

async function pruneOldAuditLogs(now, pressureMult, db = prisma) {
  const auditCutoff = cutoffDate(now, days('AUDIT_LOG_RETENTION_DAYS', 90, pressureMult));
  const oldDeleted = await deleteInBatches(db.auditLog, {
    createdAt: { lt: auditCutoff },
  }).catch(() => 0);
  const slaDeduped = await dedupeSlaBreachAuditLogs(db).catch(() => 0);
  return oldDeleted + slaDeduped;
}

export async function runHousekeeping(now = new Date()) {
  if (inFlight) return inFlight;

  inFlight = (async () => {
    const storageBefore = getDatabaseStorageStats();
    // Khi DB vượt ngưỡng dung lượng cao (High Pressure), tự động rút ngắn thời gian lưu log tạm còn 30%
    const pressureMult = storageBefore.isHighPressure ? 0.3 : 1.0;

    const jobs = {
      refreshTokens: () => purgeRefreshTokens({ now }),
      loginThrottle: () => purgeLoginThrottle(now.getTime()),
      securityEvents: () => purgeSecurityEvents({ retentionDays: days('SECURITY_EVENT_RETENTION_DAYS', 60, pressureMult), now }),
      notifications: () => purgeNotifications({ retentionDays: days('NOTIFICATION_RETENTION_DAYS', 45, pressureMult), now }),
      chatLevelLedger: () => pruneChatLevelLedger({ retentionDays: days('CHAT_LEVEL_LEDGER_RETENTION_DAYS', 14, pressureMult), now }),
      zeroXpLedger: () => pruneZeroXpChatMessages(now),
      outboxDeliveries: () => pruneOutboxDeliveries(now, pressureMult),
      ticketRateLimits: () => pruneTicketRateLimitLogs(now),
      smartTelemetry: () => pruneSmartTelemetryAndConversations(now, pressureMult),
      moderationAndGames: () => pruneModerationAndGameLogs(now, pressureMult),
      auditLogs: () => pruneOldAuditLogs(now, pressureMult),
      compactBackups: () => compactBloatedBackupPayloads(),
    };

    const result = {};
    let totalPruned = 0;
    for (const [name, job] of Object.entries(jobs)) {
      try {
        const count = await job();
        result[name] = typeof count === 'number' ? count : (count ? 1 : 0);
        if (typeof count === 'number') totalPruned += count;
      } catch (error) {
        result[name] = 0;
        console.error(`[HOUSEKEEPING:${name}]`, error?.message || error);
      }
    }

    // Luôn chạy PRAGMA optimize + incremental_vacuum/VACUUM trước khi chụp & dọn snapshot backup
    const maintenance = await optimizeAndCheckpointDb({
      aggressive: storageBefore.isHighPressure || totalPruned >= 500 || (result.compactBackups || 0) > 0,
      forceVacuum: totalPruned >= 10_000,
    });

    try {
      const backupActions = await runScheduledBackupAndPrune(now);
      result.backups = typeof backupActions === 'number' ? backupActions : (backupActions ? 1 : 0);
    } catch (error) {
      result.backups = 0;
      console.error('[HOUSEKEEPING:backups]', error?.message || error);
    }

    lastRunAt = now.toISOString();
    lastSummary = {
      totalPruned,
      highPressureMode: storageBefore.isHighPressure,
      dbSizeMbBefore: maintenance.before.totalSizeMb,
      dbSizeMbAfter: maintenance.after.totalSizeMb,
      walSizeMbAfter: maintenance.after.walSizeMb,
    };

    if (totalPruned > 0 || storageBefore.isHighPressure) {
      console.log(
        `🧹 [HOUSEKEEPING] Đã dọn ${totalPruned} bản ghi cũ • Dung lượng DB: ${maintenance.before.totalSizeMb}MB -> ${maintenance.after.totalSizeMb}MB (WAL: ${maintenance.after.walSizeMb}MB)`
      );
    }

    return result;
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

export function startHousekeeping({ intervalMs = DEFAULT_INTERVAL_MS } = {}) {
  if (timer) return;
  void runHousekeeping();
  timer = setInterval(() => { void runHousekeeping(); }, intervalMs);
  timer.unref?.();
}

export function stopHousekeeping() {
  if (timer) clearInterval(timer);
  timer = null;
}

export function getHousekeepingStatus() {
  return {
    status: timer ? 'running' : 'stopped',
    intervalMs: DEFAULT_INTERVAL_MS,
    lastRunAt,
    lastSummary,
  };
}
