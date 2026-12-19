import { prisma } from '../../lib/db.js';
import crypto from 'node:crypto';
import { emit } from '../../lib/realtime.js';
import { normalizeModerationConfig, parseJson, validId } from '../../moderation/config.js';
import { MODERATION_KINDS } from '../../moderation/policy.js';
import { canReadSource, canReadModerationCase, assertNativeActor } from '../../moderation/source-access.js';
import { redactLearningText } from '../../smartlearn/resolvedTicketLearning.js';
import { queueObservation, cleanupModeration, moderationConfigForGuild } from '../../services/moderation-service.js';
import { leaseBotActions, acknowledgeBotAction, enqueueBotAction } from '../../services/botActionOutbox.js';

const pack = (row) => ({ ...row, evidence: parseJson(row.evidence, []), messageIds: parseJson(row.messageIds, []) });
async function configuredGuild() { return prisma.guildConfig.findFirst(); }
async function sourceAllowed(req, row) { return canReadModerationCase(row, req.user.discordId); }
export async function listCases(req, res) {
  const cfg = await configuredGuild(); if (!cfg) return res.json({ success: true, data: { items: [], total: 0 } });
  const where = { guildId: cfg.guildId, ...(validId(req.query.userId) ? { userId: req.query.userId } : {}), ...(['REVIEW', 'CONFIRMED', 'DISMISSED', 'COMPLETED', 'FAILED', 'PENDING'].includes(req.query.status) ? { status: req.query.status } : {}) };
  const limit = Math.floor(Math.min(100, Math.max(1, Number(req.query.limit) || 30))); const offset = Math.floor(Math.max(0, Number(req.query.offset) || 0));
  const rows = await prisma.moderationCase.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit, skip: offset });
  const items = [];
  for (const row of rows) {
    if (await sourceAllowed(req, row)) items.push(pack(row));
  }
  res.json({ success: true, data: { items, total: items.length, hasMore: rows.length === limit, offset, limit } });
}
export async function getCase(req, res) {
  const row = await prisma.moderationCase.findUnique({ where: { id: req.params.id } });
  const cfg = await configuredGuild();
  if (!row || row.guildId !== cfg?.guildId || !(await sourceAllowed(req, row))) return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ' });
  const deliveries = await prisma.botActionDelivery.findMany({ where: { kind: { in: MODERATION_KINDS }, dedupeKey: { contains: `:${row.id}:` } }, select: { id: true, kind: true, status: true, attempts: true, lastError: true, deliveredAt: true } });
  res.json({ success: true, data: { ...pack(row), deliveries } });
}
export async function overview(req, res) {
  // Overview contains no unscoped evidence or member identities.
  const cfg = await configuredGuild(); const channels = normalizeModerationConfig(cfg?.moderationConfig).channelIds;
  const visible = [];
  for (const channelId of channels) if (await canReadSource(cfg.guildId, channelId, req.user.discordId)) visible.push(channelId);
  const counts = await prisma.moderationCase.groupBy({ by: ['status'], where: { guildId: cfg?.guildId || '', channelId: { in: visible } }, _count: { id: true } });
  res.json({ success: true, data: { counts: Object.fromEntries(counts.map((r) => [r.status, r._count.id])), enabled: normalizeModerationConfig(cfg?.moderationConfig).enabled } });
}
export async function reviewCase(req, res) {
  const { action } = req.body || {}; const reason = String(req.body?.reason || '').trim().slice(0, 500);
  if (!['confirm', 'dismiss'].includes(action) || !reason) return res.status(400).json({ success: false, message: 'Chọn quyết định và nhập lý do' });
  const row = await prisma.moderationCase.findUnique({ where: { id: req.params.id } }); const cfg = await configuredGuild();
  if (!row || row.guildId !== cfg?.guildId || !(await sourceAllowed(req, row))) return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ' });
  try { await assertNativeActor({ guildId: row.guildId, channelId: row.channelId, actorId: req.user.discordId, action: 'review' }); } catch (error) { return res.status(403).json({ success: false, message: error.message }); }
  const changed = await prisma.$transaction(async (tx) => {
    const result = await tx.moderationCase.updateMany({ where: { id: row.id, status: { in: ['REVIEW', 'CONFIRMED', 'PENDING'] } }, data: { status: action === 'dismiss' ? 'DISMISSED' : 'CONFIRMED', reviewerId: req.user.discordId, reviewReason: reason } });
    if (!result.count) return false;
    if (action === 'dismiss') await tx.botActionDelivery.updateMany({ where: { kind: { in: MODERATION_KINDS }, status: { in: ['pending', 'retry'] }, dedupeKey: { contains: `:${row.id}:` } }, data: { status: 'dead', lastError: 'Hồ sơ đã được bỏ qua' } });
    if (action === 'confirm' && row.status === 'REVIEW') {
      const config = normalizeModerationConfig(cfg.moderationConfig);
      if (config.enabled && config.channelIds.includes(row.channelId) && config.remindersEnabled) {
        await tx.moderationCase.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() + 300_000) } });
        // Review confirmation authorizes one gentle reminder only. Its stable
        // case key shares idempotency with any already queued reminder.
        await tx.botActionDelivery.upsert({ where: { dedupeKey: `moderation-remind:${row.id}:reminder` }, update: {}, create: { dedupeKey: `moderation-remind:${row.id}:reminder`, kind: 'moderation-remind', channelId: row.channelId, payload: JSON.stringify({ guildId: row.guildId, userId: row.userId, caseId: row.id, expiresAt: new Date(Date.now() + 300_000).toISOString() }), status: 'pending' } });
      }
    }
    await tx.auditLog.create({ data: { action: `moderation.${action}`, actorId: req.user.discordId, actorName: req.user.username, actorKind: 'user', metadata: JSON.stringify({ caseId: row.id, reason }) } });
    return true;
  });
  if (!changed) return res.status(409).json({ success: false, message: 'Hồ sơ đã được xử lý' });
  emit('moderation:updated', { id: row.id }); res.json({ success: true });
}
export async function observeMessage(req, res) { const row = await queueObservation(req.body || {}); res.json({ success: true, data: row ? { id: row.id } : null }); }
let lastCleanup = 0;
export async function runModeration(_req, res) {
  if (Date.now() - lastCleanup > 3600_000) { await cleanupModeration(); lastCleanup = Date.now(); }
  res.json({ success: true, data: { actions: await leaseBotActions({ kinds: MODERATION_KINDS, limit: 25 }) } });
}
export async function botCase(req, res) {
  const row = await prisma.moderationCase.findUnique({ where: { id: req.params.id } });
  if (!row) return res.status(404).json({ success: false });
  const { config, raw } = await moderationConfigForGuild(row.guildId);
  const ticket = await prisma.ticket.findFirst({ where: { channelId: validId(req.query.channelId) ? req.query.channelId : row.channelId }, select: { id: true } });
  let timeoutAuthorized = false;
  if (row.category === 'spam' && row.origin === 'AUTOMATIC' && row.timeoutUntil) {
    const previous = await prisma.moderationCase.findMany({ where: { guildId: row.guildId, userId: row.userId, origin: 'AUTOMATIC', category: 'spam', status: 'CONFIRMED', id: { not: row.id }, createdAt: { gte: new Date(new Date(row.createdAt).getTime() - 900_000), lt: row.createdAt } }, select: { reminderDeliveredAt: true } });
    timeoutAuthorized = previous.length >= 2 && previous.some((r) => r.reminderDeliveredAt && r.reminderDeliveredAt <= row.createdAt);
  }
  res.json({ success: true, data: { case: pack(row), config, staffRoleId: raw?.staffRoleId, ticketChannel: !!ticket, timeoutAuthorized } });
}
export async function ackModeration(req, res) {
  if (!Number.isInteger(req.body?.attempt) || req.body.attempt < 1 || typeof req.body?.success !== 'boolean') return res.status(400).json({ success: false });
  const delivery = await prisma.botActionDelivery.findUnique({ where: { id: req.params.id } });
  const result = await acknowledgeBotAction(req.params.id, { success: req.body.success, attempt: req.body.attempt, error: String(req.body.error || '').slice(0, 1000), kinds: MODERATION_KINDS, onDelivered: async (tx, item, now) => {
    const payload = parseJson(item.payload);
    if (payload.caseId && item.kind === 'moderation-remind' && req.body.delivered === true) await tx.moderationCase.updateMany({ where: { id: payload.caseId }, data: { reminderDeliveredAt: now } });
    if (payload.caseId && item.kind === 'moderation-manual') {
      const updated = await tx.moderationCase.updateMany({ where: { id: payload.caseId, status: 'PENDING' }, data: { status: req.body.outcome === 'completed' ? 'COMPLETED' : 'CANCELLED' } });
      const cfg = await tx.guildConfig.findUnique({ where: { guildId: payload.guildId } }); const config = normalizeModerationConfig(cfg?.moderationConfig);
      if (updated.count && config.logChannelId) await enqueueBotAction(tx, { dedupeKey: `moderation-log:${payload.caseId}:manual`, kind: 'moderation-log', channelId: config.logChannelId, payload: { guildId: payload.guildId, userId: payload.userId, caseId: payload.caseId } });
      if (updated.count && req.body.outcome === 'completed' && payload.action === 'warn') await enqueueBotAction(tx, {
        dedupeKey: `moderation-warn-notice:${payload.caseId}:notice`, kind: 'moderation-warn-notice', channelId: item.channelId,
        payload: { guildId: payload.guildId, userId: payload.userId, actorId: payload.actorId, action: 'warn', caseId: payload.caseId, expiresAt: new Date(now.getTime() + 300000).toISOString() },
      });
    }
    await tx.auditLog.create({ data: { action: 'moderation.delivery', actorId: 'system', actorName: 'Moderation', actorKind: 'system', metadata: JSON.stringify({ deliveryId: item.id, caseId: payload.caseId, outcome: req.body.outcome || 'delivered' }) } });
  } });
  if (['conflict', 'stale_attempt', 'not_found'].includes(result.status)) return res.status(409).json({ success: false, data: result.status });
  if (delivery && req.body.success === false) {
    const payload = parseJson(delivery.payload);
    await prisma.auditLog.create({ data: { action: 'moderation.error', actorId: 'system', actorName: 'Moderation', actorKind: 'system', metadata: JSON.stringify({ deliveryId: delivery.id, caseId: payload.caseId, error: String(req.body.error || '').slice(0, 1000) }) } });
    if (payload.caseId && result.status === 'dead' && delivery.kind === 'moderation-manual') await prisma.moderationCase.updateMany({ where: { id: payload.caseId, origin: 'MANUAL' }, data: { status: 'FAILED' } });
  }
  res.json({ success: true, data: { status: result.status } });
}
export async function botWarnings(req, res) {
  const cfg = await configuredGuild();
  if (!cfg || !validId(req.query.userId)) return res.status(400).json({ success: false });
  const rows = await prisma.moderationCase.findMany({ where: { guildId: cfg.guildId, userId: req.query.userId, origin: 'MANUAL', category: 'warn', status: 'COMPLETED' }, orderBy: { createdAt: 'desc' }, take: 20 });
  res.json({ success: true, data: rows.map(pack) });
}
export async function nativeEvent(req, res) {
  const input = req.body || {}; if (![input.guildId, input.channelId, input.userId].every(validId) || !/^[\w:-]{1,160}$/.test(input.eventId || '')) return res.status(400).json({ success: false });
  const { config } = await moderationConfigForGuild(input.guildId); if (!config.enabled || !config.logChannelId) return res.json({ success: true });
  const contentAllowed = config.channelIds.includes(input.channelId) && !(await prisma.ticket.findFirst({ where: { channelId: input.channelId }, select: { id: true } }));
  try { await prisma.$transaction(async (tx) => {
    const row = await tx.moderationCase.create({ data: { dedupeKey: `native:${input.guildId}:${input.eventId}`, guildId: input.guildId, userId: input.userId, channelId: input.channelId, origin: 'NATIVE', category: String(input.category || 'native').slice(0, 50), status: 'COMPLETED', actorId: validId(input.actorId) ? input.actorId : null, evidence: JSON.stringify(contentAllowed ? [{ content: redactLearningText(input.content || '', 4000) }] : []), reason: redactLearningText(input.reason || '', 500) } });
    if (input.skipLog !== true) {
      await enqueueBotAction(tx, { dedupeKey: `moderation-log:${row.id}:native`, kind: 'moderation-log', channelId: config.logChannelId, payload: { guildId: row.guildId, userId: row.userId, caseId: row.id } });
    }
  }); } catch (e) { if (e.code !== 'P2002') throw e; }
  res.json({ success: true });
}
export async function manualAction(req, res) {
  const cfg = await configuredGuild(); const input = req.body || {};
  // Dashboard actor comes only from the authenticated session. Bot submissions
  // are internal command records; the Discord worker still fetches actor live.
  const actorId = req.authKind === 'bot' ? input.actorId : req.user.discordId;
  const kinds = ['warn', 'mute', 'unmute', 'kick', 'ban', 'unban', 'clear', 'deletemessage'];
  if (!cfg || !kinds.includes(input.action) || ![input.channelId, input.userId, actorId].every(validId) || !String(input.reason || '').trim()) return res.status(400).json({ success: false, message: 'Thao tác thiếu thông tin hợp lệ' });
  if (req.authKind !== 'bot' && !(await canReadSource(cfg.guildId, input.channelId, actorId))) return res.status(403).json({ success: false, message: 'Không có quyền xem kênh nguồn' });
  const currentConfig = normalizeModerationConfig(cfg.moderationConfig);
  try { await assertNativeActor({ guildId: cfg.guildId, channelId: input.channelId, actorId, userId: input.userId, action: input.action, exemptRoleIds: [...currentConfig.exemptRoleIds, cfg.staffRoleId].filter(Boolean) }); } catch (error) { return res.status(403).json({ success: false, message: error.message }); }
  if (['clear', 'deletemessage'].includes(input.action) && (input.confirmed !== true || !Array.isArray(input.messageIds) || input.messageIds.length > 100 || input.messageIds.some((id) => !validId(id)))) return res.status(400).json({ success: false, message: 'Cần xác nhận danh sách tối đa 100 tin nhắn' });
  if (['kick', 'ban'].includes(input.action) && input.confirmed !== true) return res.status(400).json({ success: false, message: 'Cần xác nhận thao tác' });
  const count = Math.max(1, Math.min(100, Number(input.count) || 1)); const minutes = Math.max(1, Math.min(40320, Number(input.minutes) || 5));
  const row = await prisma.$transaction(async (tx) => {
    const dedupeKey = `manual:${cfg.guildId}:${validId(input.interactionId) ? input.interactionId : crypto.randomUUID()}:${Number.isInteger(input.batchIndex) && input.batchIndex >= 0 && input.batchIndex <= 4 ? input.batchIndex : 0}`;
    const existing = await tx.moderationCase.findUnique({ where: { dedupeKey } }); if (existing) return existing;
    const row = await tx.moderationCase.create({ data: { dedupeKey, guildId: cfg.guildId, channelId: input.channelId, userId: input.userId, actorId, origin: 'MANUAL', category: input.action, reason: String(input.reason).slice(0, 500), status: 'PENDING', timeoutUntil: input.action === 'mute' ? new Date(Date.now() + minutes * 60_000) : null, messageIds: JSON.stringify(input.messageIds || []), expiresAt: new Date(Date.now() + 300_000) } });
    await enqueueBotAction(tx, { dedupeKey: `moderation-manual:${row.id}:execute`, kind: 'moderation-manual', channelId: row.channelId, payload: { caseId: row.id, guildId: row.guildId, userId: row.userId, actorId, action: input.action, count, messageIds: input.messageIds || [], timeoutUntil: row.timeoutUntil?.toISOString(), expiresAt: row.expiresAt.toISOString() } });
    return row;
  });
  res.json({ success: true, data: pack(row) });
}
export async function botConfiguration(_req, res) {
  const cfg = await configuredGuild();
  const { config } = cfg ? await moderationConfigForGuild(cfg.guildId) : { config: normalizeModerationConfig() };
  res.json({ success: true, data: { guildId: cfg?.guildId, config, aiAdminOnly: cfg?.aiAdminOnly !== false, staffRoleId: cfg?.staffRoleId } });
}
export async function listSlowmode(_req, res) {
  const rows = await prisma.moderationSlowmodeState.findMany({ take: 100 }); const items = [];
  for (const row of rows) { const { config } = await moderationConfigForGuild(row.guildId); items.push({ ...row, restore: row.expiresAt <= new Date() || !config.enabled || !config.slowmodeEnabled || !config.channelIds.includes(row.channelId) }); }
  res.json({ success: true, data: items });
}
export async function saveSlowmode(req, res) {
  const input = req.body || {};
  if (![input.guildId, input.channelId].every(validId) || !Number.isInteger(input.originalDelay) || input.originalDelay < 0 || input.originalDelay > 21600 || input.appliedDelay !== 10 || !Number.isFinite(new Date(input.expiresAt).getTime())) return res.status(400).json({ success: false });
  const { config } = await moderationConfigForGuild(input.guildId);
  if (!config.enabled || !config.slowmodeEnabled || !config.channelIds.includes(input.channelId)) return res.status(409).json({ success: false });
  const row = await prisma.moderationSlowmodeState.upsert({ where: { guildId_channelId: { guildId: input.guildId, channelId: input.channelId } }, update: {}, create: { guildId: input.guildId, channelId: input.channelId, originalDelay: input.originalDelay, appliedDelay: 10, expiresAt: new Date(Math.min(Date.now() + 300_000, new Date(input.expiresAt).getTime())) } });
  res.json({ success: true, data: row });
}
export async function removeSlowmode(req, res) { await prisma.moderationSlowmodeState.deleteMany({ where: { id: req.params.id } }); res.json({ success: true }); }
