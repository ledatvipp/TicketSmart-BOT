// ============================================================================
// Backup & Restore Orchestration Service (Guild + Bot + SQLite)
// Quản lý toàn diện:
// 1. Chụp & khôi phục cấu hình/dữ liệu Bot (GuildConfig, Clusters, Options, Staff, FAQs, Canned, Knowledge...)
// 2. Tạo bản chụp SQLite nhất quán bằng VACUUM INTO (an toàn với WAL mode)
// 3. Tự động Remap Discord Role/Category/Channel IDs mới vào toàn bộ cấu hình Bot sau khi Restore Guild
// 4. Bảo vệ tuyệt đối các kênh Ticket đang mở khi khôi phục Guild
// 5. Lịch Auto-Backup định kỳ và tự động dọn dẹp theo retention policy
// ============================================================================

import crypto from 'crypto';
import { mkdir, readdir, rm, stat } from 'fs/promises';
import { existsSync } from 'fs';
import { join, resolve, basename } from 'path';
import { prisma, getDatabaseStorageStats } from '../lib/db.js';
import { encryptSecret } from '../lib/secrets.js';
import { logAudit } from '../lib/audit.js';
import { emit } from '../lib/realtime.js';
import { createNotification } from '../lib/notifications.js';
import { recordSecurityEvent } from '../lib/securityEvents.js';
import {
  fetchLiveGuildState,
  computeGuildDiff,
  restoreGuildSnapshot,
} from './guildBackupRestore.js';

export const BACKUP_KINDS = Object.freeze(['GUILD', 'BOT', 'FULL']);
export const BACKUP_TRIGGERS = Object.freeze(['MANUAL', 'SCHEDULED', 'PRE_RESTORE', 'ANTI_NUKE', 'IMPORTED']);
export const RESTORE_MODES = Object.freeze(['SAFE_MERGE', 'FULL_SYNC', 'SELECTIVE']);
export const ANTI_NUKE_ACTIONS = Object.freeze(['ALERT_ONLY', 'QUARANTINE', 'QUARANTINE_AND_LOCKDOWN']);

export const ALL_BOT_SCOPES = Object.freeze([
  'guildConfig',
  'clusters',
  'options',
  'staff',
  'faqs',
  'cannedResponses',
  'autoTagRules',
  'knowledge',
  'changelogSchedule',
  'webhooks',
]);

const SQLITE_BACKUP_DIR = resolve(process.cwd(), 'backups', 'sqlite');

export function computeChecksum(payloadObj) {
  const canonical = typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function safeJsonParse(raw, fallback = {}) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function resolveSqliteBackupPath(fileName) {
  if (!fileName) return null;
  const cleanName = basename(String(fileName));
  if (!/^backup-[a-zA-Z0-9_-]+\.db$/.test(cleanName)) return null;
  return join(SQLITE_BACKUP_DIR, cleanName);
}

/**
 * Tạo bản sao lưu nhất quán của toàn bộ SQLite Database bằng VACUUM INTO.
 */
export async function createSqliteSnapshot(backupId, { db = prisma } = {}) {
  const safeId = String(backupId || crypto.randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '');
  const fileName = `backup-${safeId}.db`;
  await mkdir(SQLITE_BACKUP_DIR, { recursive: true });
  const targetPath = join(SQLITE_BACKUP_DIR, fileName);
  if (existsSync(targetPath)) {
    await rm(targetPath, { force: true });
  }
  const escapedPath = targetPath.replaceAll('\\', '/').replaceAll("'", "''");
  await db.$executeRawUnsafe(`VACUUM INTO '${escapedPath}'`);
  return fileName;
}

/**
 * Thu thập toàn bộ cấu hình và dữ liệu nghiệp vụ của Bot từ Prisma.
 */
export async function captureBotSnapshot(guildId, { db = prisma } = {}) {
  const targetGuildId = String(guildId || process.env.GUILD_ID || 'default');
  const [
    guildConfig,
    clusters,
    options,
    staff,
    faqs,
    cannedResponses,
    autoTagRules,
    knowledgeArticles,
    changelogSchedule,
    webhooks,
  ] = await Promise.all([
    db.guildConfig.findUnique({ where: { guildId: targetGuildId } }),
    db.cluster.findMany({ orderBy: { sortOrder: 'asc' } }),
    db.option.findMany({ orderBy: { sortOrder: 'asc' } }),
    db.staff.findMany({ orderBy: { addedAt: 'asc' } }),
    db.faq.findMany({ orderBy: { sortOrder: 'asc' } }),
    db.cannedResponse.findMany({ orderBy: { sortOrder: 'asc' } }),
    db.autoTagRule.findMany({ orderBy: { createdAt: 'asc' } }),
    db.knowledgeArticle.findMany({
      include: { aliases: true },
      orderBy: { updatedAt: 'desc' },
    }),
    db.changelogSchedule.findUnique({ where: { id: 'global' } }),
    db.webhook.findMany({ orderBy: { createdAt: 'asc' } }),
  ]);

  let cleanGuildConfig = null;
  if (guildConfig) {
    const { id: _id, ...restConfig } = guildConfig;
    cleanGuildConfig = restConfig;
  }

  return {
    capturedAt: new Date().toISOString(),
    guildId: targetGuildId,
    guildConfig: cleanGuildConfig,
    clusters: clusters.map(({ createdAt: _c, updatedAt: _u, ...item }) => item),
    options: options.map(({ createdAt: _c, updatedAt: _u, ...item }) => item),
    staff: staff.map((s) => ({
      id: s.id,
      discordId: s.discordId,
      username: s.username,
      avatar: s.avatar,
      role: s.role,
      permissions: s.permissions,
      allowedOptions: s.allowedOptions,
    })),
    faqs: faqs.map(({ createdAt: _c, updatedAt: _u, ...item }) => item),
    cannedResponses: cannedResponses.map(({ createdAt: _c, updatedAt: _u, ...item }) => item),
    autoTagRules: autoTagRules.map(({ createdAt: _c, updatedAt: _u, ...item }) => item),
    knowledgeArticles: knowledgeArticles.map(({
      createdAt: _c,
      updatedAt: _u,
      embedding: _emb,
      embeddingModel: _embModel,
      embeddingHash: _embHash,
      embeddingUpdatedAt: _embAt,
      aliases,
      ...article
    }) => ({
      ...article,
      aliases: (aliases || []).map((a) => ({
        phrase: a.phrase,
        normalized: a.normalized,
        weight: a.weight,
      })),
    })),
    changelogSchedule: changelogSchedule
      ? {
          id: changelogSchedule.id,
          enabled: changelogSchedule.enabled,
          channelId: changelogSchedule.channelId,
          intervalDays: changelogSchedule.intervalDays,
        }
      : null,
    webhooks: webhooks.map((w) => ({
      id: w.id,
      name: w.name,
      url: w.url,
      secret: w.secret ? encryptSecret(w.secret) : null,
      events: w.events,
      enabled: w.enabled,
    })),
  };
}

/**
 * So sánh bản chụp Bot với dữ liệu hiện tại trong DB.
 */
export async function computeBotDiff(guildId, botSnapshot, { db = prisma } = {}) {
  if (!botSnapshot || typeof botSnapshot !== 'object') {
    return {
      hasChanges: false,
      summary: { configChanged: false, clustersDiff: 0, optionsDiff: 0, staffDiff: 0, faqsDiff: 0, cannedDiff: 0, knowledgeDiff: 0 },
    };
  }
  const current = await captureBotSnapshot(guildId, { db });

  const configChanged = JSON.stringify(botSnapshot.guildConfig || null) !== JSON.stringify(current.guildConfig || null);
  const countDiff = (snapArr = [], currArr = [], keyField = 'id') => {
    const currMap = new Map(currArr.map((item) => [item[keyField], JSON.stringify(item)]));
    let diff = 0;
    for (const item of snapArr) {
      const currJson = currMap.get(item[keyField]);
      if (!currJson || currJson !== JSON.stringify(item)) diff += 1;
    }
    return diff;
  };

  const clustersDiff = countDiff(botSnapshot.clusters, current.clusters, 'key');
  const optionsDiff = countDiff(botSnapshot.options, current.options, 'id');
  const staffDiff = countDiff(botSnapshot.staff, current.staff, 'discordId');
  const faqsDiff = countDiff(botSnapshot.faqs, current.faqs, 'id');
  const cannedDiff = countDiff(botSnapshot.cannedResponses, current.cannedResponses, 'shortcut');
  const knowledgeDiff = countDiff(botSnapshot.knowledgeArticles, current.knowledgeArticles, 'slug');

  return {
    hasChanges: Boolean(configChanged || clustersDiff || optionsDiff || staffDiff || faqsDiff || cannedDiff || knowledgeDiff),
    summary: {
      configChanged,
      clustersDiff,
      optionsDiff,
      staffDiff,
      faqsDiff,
      cannedDiff,
      knowledgeDiff,
      snapshotCounts: {
        clusters: (botSnapshot.clusters || []).length,
        options: (botSnapshot.options || []).length,
        staff: (botSnapshot.staff || []).length,
        faqs: (botSnapshot.faqs || []).length,
        cannedResponses: (botSnapshot.cannedResponses || []).length,
        knowledgeArticles: (botSnapshot.knowledgeArticles || []).length,
      },
      currentCounts: {
        clusters: (current.clusters || []).length,
        options: (current.options || []).length,
        staff: (current.staff || []).length,
        faqs: (current.faqs || []).length,
        cannedResponses: (current.cannedResponses || []).length,
        knowledgeArticles: (current.knowledgeArticles || []).length,
      },
    },
  };
}

/**
 * Khôi phục dữ liệu cấu hình Bot từ bản Snapshot (trong Transaction, không xóa Tickets/Messages/Levels).
 */
export async function restoreBotSnapshot(guildId, botSnapshot, { scopes = ALL_BOT_SCOPES, db = prisma } = {}) {
  if (!botSnapshot || typeof botSnapshot !== 'object') {
    throw new Error('Snapshot Bot không hợp lệ');
  }
  const targetGuildId = String(guildId || botSnapshot.guildId || process.env.GUILD_ID || 'default');
  const activeScopes = new Set(Array.isArray(scopes) && scopes.length ? scopes : ALL_BOT_SCOPES);

  const report = {
    guildConfigRestored: false,
    clustersUpserted: 0,
    optionsUpserted: 0,
    staffUpserted: 0,
    faqsUpserted: 0,
    cannedUpserted: 0,
    autoTagsUpserted: 0,
    knowledgeUpserted: 0,
    webhooksUpserted: 0,
    changelogScheduleRestored: false,
  };

  await db.$transaction(async (tx) => {
    if (activeScopes.has('guildConfig') && botSnapshot.guildConfig) {
      const { id: _id, guildId: _gid, ...cfgData } = botSnapshot.guildConfig;
      await tx.guildConfig.upsert({
        where: { guildId: targetGuildId },
        create: { guildId: targetGuildId, ...cfgData },
        update: cfgData,
      });
      report.guildConfigRestored = true;
    }

    if (activeScopes.has('clusters') && Array.isArray(botSnapshot.clusters)) {
      for (const cluster of botSnapshot.clusters) {
        const { id, key, ...data } = cluster;
        if (!key) continue;
        await tx.cluster.upsert({
          where: { key },
          create: { ...(id ? { id } : {}), key, ...data },
          update: data,
        });
        report.clustersUpserted += 1;
      }
    }

    if (activeScopes.has('options') && Array.isArray(botSnapshot.options)) {
      for (const option of botSnapshot.options) {
        const { id, ...data } = option;
        if (!id) continue;
        await tx.option.upsert({
          where: { id },
          create: { id, ...data },
          update: data,
        });
        report.optionsUpserted += 1;
      }
    }

    if (activeScopes.has('staff') && Array.isArray(botSnapshot.staff)) {
      for (const member of botSnapshot.staff) {
        if (!member.discordId) continue;
        const staffData = {
          username: member.username || member.discordId,
          avatar: member.avatar || null,
          role: member.role || 'MOD',
          permissions: member.permissions || '{}',
          allowedOptions: member.allowedOptions || '',
        };
        await tx.staff.upsert({
          where: { discordId: String(member.discordId) },
          create: { discordId: String(member.discordId), ...staffData },
          update: staffData,
        });
        report.staffUpserted += 1;
      }
    }

    if (activeScopes.has('faqs') && Array.isArray(botSnapshot.faqs)) {
      for (const faq of botSnapshot.faqs) {
        const { id, ...data } = faq;
        if (!id) continue;
        await tx.faq.upsert({
          where: { id },
          create: { id, ...data },
          update: data,
        });
        report.faqsUpserted += 1;
      }
    }

    if (activeScopes.has('cannedResponses') && Array.isArray(botSnapshot.cannedResponses)) {
      for (const canned of botSnapshot.cannedResponses) {
        const { id, shortcut, ...data } = canned;
        if (!shortcut) continue;
        await tx.cannedResponse.upsert({
          where: { shortcut },
          create: { ...(id ? { id } : {}), shortcut, ...data },
          update: data,
        });
        report.cannedUpserted += 1;
      }
    }

    if (activeScopes.has('autoTagRules') && Array.isArray(botSnapshot.autoTagRules)) {
      for (const rule of botSnapshot.autoTagRules) {
        const { id, ...data } = rule;
        if (!id) continue;
        await tx.autoTagRule.upsert({
          where: { id },
          create: { id, ...data },
          update: data,
        });
        report.autoTagsUpserted += 1;
      }
    }

    if (activeScopes.has('knowledge') && Array.isArray(botSnapshot.knowledgeArticles)) {
      for (const article of botSnapshot.knowledgeArticles) {
        const { id, slug, aliases = [], ...data } = article;
        if (!slug) continue;
        const saved = await tx.knowledgeArticle.upsert({
          where: { slug },
          create: { ...(id ? { id } : {}), slug, ...data },
          update: data,
        });
        for (const alias of aliases) {
          if (!alias.normalized || !alias.phrase) continue;
          await tx.knowledgeAlias.upsert({
            where: { articleId_normalized: { articleId: saved.id, normalized: alias.normalized } },
            create: {
              articleId: saved.id,
              phrase: alias.phrase,
              normalized: alias.normalized,
              weight: Number(alias.weight ?? 1.0),
            },
            update: {
              phrase: alias.phrase,
              weight: Number(alias.weight ?? 1.0),
            },
          });
        }
        report.knowledgeUpserted += 1;
      }
    }

    if (activeScopes.has('changelogSchedule') && botSnapshot.changelogSchedule) {
      const sched = botSnapshot.changelogSchedule;
      await tx.changelogSchedule.upsert({
        where: { id: 'global' },
        create: {
          id: 'global',
          enabled: Boolean(sched.enabled ?? true),
          channelId: sched.channelId || null,
          intervalDays: Number(sched.intervalDays || 3),
        },
        update: {
          enabled: Boolean(sched.enabled ?? true),
          channelId: sched.channelId || null,
          intervalDays: Number(sched.intervalDays || 3),
        },
      });
      report.changelogScheduleRestored = true;
    }

    if (activeScopes.has('webhooks') && Array.isArray(botSnapshot.webhooks)) {
      for (const wh of botSnapshot.webhooks) {
        const { id, ...data } = wh;
        if (!id) continue;
        await tx.webhook.upsert({
          where: { id },
          create: { id, ...data },
          update: data,
        });
        report.webhooksUpserted += 1;
      }
    }
  });

  return report;
}

function replaceCsvIds(csvString, idMap) {
  if (!csvString || typeof csvString !== 'string') return { value: csvString, count: 0 };
  let count = 0;
  const parts = csvString.split(',').map((token) => {
    const trimmed = token.trim();
    if (idMap[trimmed]) {
      count += 1;
      return idMap[trimmed];
    }
    const roleMentionMatch = /^<@&(\d+)>$/.exec(trimmed);
    if (roleMentionMatch && idMap[roleMentionMatch[1]]) {
      count += 1;
      return `<@&${idMap[roleMentionMatch[1]]}>`;
    }
    return trimmed;
  });
  return { value: parts.join(','), count };
}

function replaceIdsInJsonString(rawJson, combinedMap) {
  if (!rawJson || typeof rawJson !== 'string') return { value: rawJson, count: 0 };
  let count = 0;
  let updated = rawJson;
  for (const [oldId, newId] of Object.entries(combinedMap)) {
    if (!oldId || !newId || oldId === newId) continue;
    if (updated.includes(oldId)) {
      const regex = new RegExp(`\\b${oldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
      const matches = updated.match(regex);
      if (matches) {
        count += matches.length;
        updated = updated.replace(regex, newId);
      }
    }
  }
  return { value: updated, count };
}

/**
 * Tự động ánh xạ (Remap) các Discord Role ID / Category ID / Channel ID đã thay đổi sau khi Restore Guild
 * vào toàn bộ cấu hình của Bot (GuildConfig, Clusters, Options, ChangelogSchedule, BackupPolicy).
 */
export async function remapBotDiscordReferences(guildId, remappedIds = {}, { db = prisma } = {}) {
  const roleMap = { ...(remappedIds.roles || {}) };
  const channelMap = { ...(remappedIds.categories || {}), ...(remappedIds.channels || {}) };
  const combinedMap = { ...roleMap, ...channelMap };

  const activeMappings = Object.entries(combinedMap).filter(([oldId, newId]) => oldId && newId && oldId !== newId);
  if (activeMappings.length === 0) {
    return { totalReferencesUpdated: 0, details: { guildConfig: 0, clusters: 0, options: 0, changelogSchedule: 0, backupPolicy: 0 } };
  }

  const targetGuildId = String(guildId || process.env.GUILD_ID || 'default');
  const details = { guildConfig: 0, clusters: 0, options: 0, changelogSchedule: 0, backupPolicy: 0 };

  await db.$transaction(async (tx) => {
    // 1. Cập nhật GuildConfig
    const config = await tx.guildConfig.findUnique({ where: { guildId: targetGuildId } });
    if (config) {
      const configPatch = {};
      for (const chKey of ['embedChannelId', 'logChannelId', 'smartEscalationChannelId', 'smartLearnReviewChannelId']) {
        if (config[chKey] && channelMap[config[chKey]]) {
          configPatch[chKey] = channelMap[config[chKey]];
          details.guildConfig += 1;
        }
      }
      for (const roleKey of ['staffRoleId', 'smartEscalationRoleId']) {
        if (config[roleKey] && roleMap[config[roleKey]]) {
          configPatch[roleKey] = roleMap[config[roleKey]];
          details.guildConfig += 1;
        }
      }
      for (const [csvKey, mapToUse] of [
        ['smartSupportChannelIds', channelMap],
        ['smartLearnReviewerRoleIds', roleMap],
        ['smartLearnAdminRoleIds', roleMap],
      ]) {
        const res = replaceCsvIds(config[csvKey], mapToUse);
        if (res.count > 0) {
          configPatch[csvKey] = res.value;
          details.guildConfig += res.count;
        }
      }
      for (const jsonKey of ['smartClusterChannelMap', 'chatLevelConfig', 'moderationConfig']) {
        const res = replaceIdsInJsonString(config[jsonKey], combinedMap);
        if (res.count > 0) {
          configPatch[jsonKey] = res.value;
          details.guildConfig += res.count;
        }
      }
      if (Object.keys(configPatch).length > 0) {
        await tx.guildConfig.update({ where: { guildId: targetGuildId }, data: configPatch });
      }
    }

    // 2. Cập nhật Clusters
    const clusters = await tx.cluster.findMany();
    for (const cluster of clusters) {
      const patch = {};
      if (cluster.discordCategoryId && channelMap[cluster.discordCategoryId]) {
        patch.discordCategoryId = channelMap[cluster.discordCategoryId];
        details.clusters += 1;
      }
      const chRes = replaceCsvIds(cluster.supportChannelIds, channelMap);
      if (chRes.count > 0) {
        patch.supportChannelIds = chRes.value;
        details.clusters += chRes.count;
      }
      const roleRes = replaceCsvIds(cluster.staffRoleIds, roleMap);
      if (roleRes.count > 0) {
        patch.staffRoleIds = roleRes.value;
        details.clusters += roleRes.count;
      }
      if (Object.keys(patch).length > 0) {
        await tx.cluster.update({ where: { id: cluster.id }, data: patch });
      }
    }

    // 3. Cập nhật Options
    const options = await tx.option.findMany();
    for (const opt of options) {
      const patch = {};
      if (opt.discordCategoryId && channelMap[opt.discordCategoryId]) {
        patch.discordCategoryId = channelMap[opt.discordCategoryId];
        details.options += 1;
      }
      const allowedRes = replaceCsvIds(opt.allowedStaffRoles, roleMap);
      if (allowedRes.count > 0) {
        patch.allowedStaffRoles = allowedRes.value;
        details.options += allowedRes.count;
      }
      const pingRes = replaceCsvIds(opt.pingStaff, roleMap);
      if (pingRes.count > 0) {
        patch.pingStaff = pingRes.value;
        details.options += pingRes.count;
      }
      if (Object.keys(patch).length > 0) {
        await tx.option.update({ where: { id: opt.id }, data: patch });
      }
    }

    // 4. Cập nhật ChangelogSchedule
    const sched = await tx.changelogSchedule.findUnique({ where: { id: 'global' } });
    if (sched?.channelId && channelMap[sched.channelId]) {
      await tx.changelogSchedule.update({
        where: { id: 'global' },
        data: { channelId: channelMap[sched.channelId] },
      });
      details.changelogSchedule += 1;
    }

    // 5. Cập nhật BackupPolicy
    const policy = await tx.backupPolicy.findUnique({ where: { guildId: targetGuildId } });
    if (policy?.alertChannelId && channelMap[policy.alertChannelId]) {
      await tx.backupPolicy.update({
        where: { guildId: targetGuildId },
        data: { alertChannelId: channelMap[policy.alertChannelId] },
      });
      details.backupPolicy += 1;
    }
  });

  const totalReferencesUpdated = Object.values(details).reduce((sum, n) => sum + n, 0);
  return { totalReferencesUpdated, details };
}

/**
 * Lấy danh sách các Channel ID và Category ID đang phục vụ Ticket mở để bảo vệ tuyệt đối khi Restore Guild.
 */
export async function getProtectedTicketChannelIds({ db = prisma } = {}) {
  const [openTickets, options, clusters] = await Promise.all([
    db.ticket.findMany({
      where: { status: { in: ['creating', 'open', 'claimed'] }, channelId: { not: null } },
      select: { channelId: true },
    }),
    db.option.findMany({
      where: { discordCategoryId: { not: null } },
      select: { discordCategoryId: true },
    }),
    db.cluster.findMany({
      where: { discordCategoryId: { not: null } },
      select: { discordCategoryId: true },
    }),
  ]);

  const protectedIds = new Set();
  for (const t of openTickets) if (t.channelId) protectedIds.add(String(t.channelId));
  for (const o of options) if (o.discordCategoryId) protectedIds.add(String(o.discordCategoryId));
  for (const c of clusters) if (c.discordCategoryId) protectedIds.add(String(c.discordCategoryId));
  return protectedIds;
}

export function toBackupDto(row, { includePayload = false } = {}) {
  if (!row) return null;
  const summary = safeJsonParse(row.summary, {});
  const dto = {
    id: row.id,
    guildId: row.guildId,
    kind: row.kind,
    trigger: row.trigger,
    name: row.name,
    description: row.description,
    status: row.status,
    pinned: Boolean(row.pinned),
    checksum: row.checksum,
    sizeBytes: Number(row.sizeBytes || 0),
    summary,
    hasSqliteFile: Boolean(row.sqliteFilePath && resolveSqliteBackupPath(row.sqliteFilePath) && existsSync(resolveSqliteBackupPath(row.sqliteFilePath))),
    sqliteFileName: row.sqliteFilePath || null,
    creatorId: row.creatorId,
    creatorName: row.creatorName,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (includePayload) {
    dto.payload = safeJsonParse(row.payload, {});
  }
  return dto;
}

export function toRestoreLogDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    backupId: row.backupId,
    backupName: row.backup?.name || null,
    guildId: row.guildId,
    kind: row.kind,
    mode: row.mode,
    status: row.status,
    preBackupId: row.preBackupId,
    remappedIds: safeJsonParse(row.remappedIds, {}),
    report: safeJsonParse(row.report, {}),
    actorId: row.actorId,
    actorName: row.actorName,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
  };
}

/**
 * Tạo bản sao lưu mới (GUILD, BOT hoặc FULL).
 */
export async function createBackup({
  guildId = process.env.GUILD_ID,
  kind = 'FULL',
  trigger = 'MANUAL',
  name = '',
  description = null,
  pinned = false,
  includeSqlite = true,
  actorId = 'system',
  actorName = 'System',
  liveGuildState = null,
  fetcher = fetch,
  db = prisma,
} = {}) {
  const normalizedKind = BACKUP_KINDS.includes(String(kind).toUpperCase()) ? String(kind).toUpperCase() : 'FULL';
  const normalizedTrigger = BACKUP_TRIGGERS.includes(String(trigger).toUpperCase()) ? String(trigger).toUpperCase() : 'MANUAL';
  const targetGuildId = String(guildId || process.env.GUILD_ID || 'default');

  let guildSnapshot = null;
  let botSnapshot = null;
  const warnings = [];

  if (normalizedKind === 'GUILD' || normalizedKind === 'FULL') {
    try {
      guildSnapshot = liveGuildState || (await fetchLiveGuildState(targetGuildId, { fetcher }));
    } catch (error) {
      if (normalizedKind === 'GUILD') throw error;
      warnings.push(`Không thể chụp trạng thái Discord Guild trực tiếp: ${error.message}`);
    }
  }

  if (normalizedKind === 'BOT' || normalizedKind === 'FULL') {
    botSnapshot = await captureBotSnapshot(targetGuildId, { db });
  }

  const backupId = `bkp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  let sqliteFilePath = null;
  if (includeSqlite && (normalizedKind === 'BOT' || normalizedKind === 'FULL')) {
    try {
      sqliteFilePath = await createSqliteSnapshot(backupId, { db });
    } catch (error) {
      warnings.push(`Không thể tạo file SQLite snapshot: ${error.message}`);
    }
  }

  const payloadObj = {
    version: '1.0',
    kind: normalizedKind,
    guildId: targetGuildId,
    createdAt: new Date().toISOString(),
    guild: guildSnapshot,
    bot: botSnapshot,
  };
  const payloadJson = JSON.stringify(payloadObj);
  const checksum = computeChecksum(payloadJson);

  let sqliteSize = 0;
  if (sqliteFilePath) {
    try {
      const fullPath = resolveSqliteBackupPath(sqliteFilePath);
      if (fullPath && existsSync(fullPath)) {
        sqliteSize = (await stat(fullPath)).size;
      }
    } catch { /* ignore */ }
  }

  const summaryObj = {
    guildName: guildSnapshot?.guild?.name || null,
    rolesCount: (guildSnapshot?.roles || []).length,
    categoriesCount: (guildSnapshot?.categories || []).length,
    channelsCount: (guildSnapshot?.channels || []).length,
    emojisCount: (guildSnapshot?.emojis || []).length,
    clustersCount: (botSnapshot?.clusters || []).length,
    optionsCount: (botSnapshot?.options || []).length,
    staffCount: (botSnapshot?.staff || []).length,
    faqsCount: (botSnapshot?.faqs || []).length,
    cannedCount: (botSnapshot?.cannedResponses || []).length,
    knowledgeCount: (botSnapshot?.knowledgeArticles || []).length,
    webhooksCount: (botSnapshot?.webhooks || []).length,
    hasGuildConfig: Boolean(botSnapshot?.guildConfig),
    hasSqliteSnapshot: Boolean(sqliteFilePath),
    sqliteBytes: sqliteSize,
    warnings,
  };

  const defaultName = name?.trim()
    || `${normalizedKind === 'FULL' ? 'Sao lưu Toàn diện' : normalizedKind === 'GUILD' ? 'Sao lưu Guild' : 'Sao lưu Bot'} (${new Date().toLocaleString('vi-VN')})`;

  const created = await db.systemBackup.create({
    data: {
      id: backupId,
      guildId: targetGuildId,
      kind: normalizedKind,
      trigger: normalizedTrigger,
      name: defaultName.slice(0, 140),
      description: description ? String(description).slice(0, 500) : null,
      status: 'COMPLETED',
      pinned: Boolean(pinned),
      checksum,
      sizeBytes: Buffer.byteLength(payloadJson, 'utf8') + sqliteSize,
      summary: JSON.stringify(summaryObj),
      payload: payloadJson,
      sqliteFilePath,
      creatorId: String(actorId),
      creatorName: String(actorName),
    },
  });

  const dto = toBackupDto(created);
  emit('backup:created', dto);
  await logAudit({
    action: 'backup.create',
    actorId,
    actorName,
    metadata: { backupId: created.id, kind: normalizedKind, trigger: normalizedTrigger, pinned: Boolean(pinned) },
  });

  return dto;
}

/**
 * Thực thi khôi phục từ một bản sao lưu (Guild, Bot hoặc Toàn diện).
 */
export async function restoreBackup(
  backupId,
  {
    target = null, // 'GUILD' | 'BOT' | 'FULL'
    guildMode = 'SAFE_MERGE', // 'SAFE_MERGE' | 'FULL_SYNC'
    botScopes = ALL_BOT_SCOPES,
    autoRemapIds = true,
    createPreBackup = null,
    actorId = 'system',
    actorName = 'System',
    liveGuildState = null,
    fetcher = fetch,
    db = prisma,
  } = {},
) {
  const backup = await db.systemBackup.findUnique({ where: { id: String(backupId) } });
  if (!backup) {
    const err = new Error('Không tìm thấy bản sao lưu');
    err.statusCode = 404;
    throw err;
  }

  // Kiểm tra tính toàn vẹn SHA-256
  const actualHash = computeChecksum(backup.payload);
  if (backup.checksum && actualHash !== backup.checksum) {
    const err = new Error('Bản sao lưu không hợp lệ: mã kiểm tra toàn vẹn SHA-256 không khớp');
    err.statusCode = 422;
    throw err;
  }

  const payload = safeJsonParse(backup.payload, {});
  const effectiveTarget = target && BACKUP_KINDS.includes(String(target).toUpperCase())
    ? String(target).toUpperCase()
    : backup.kind;
  const effectiveMode = RESTORE_MODES.includes(String(guildMode).toUpperCase())
    ? String(guildMode).toUpperCase()
    : 'SAFE_MERGE';

  const policy = await getOrCreateBackupPolicy(backup.guildId, { db });
  const shouldPreBackup = createPreBackup !== null ? Boolean(createPreBackup) : Boolean(policy.preRestoreSnapshot);

  let preBackupId = null;
  if (shouldPreBackup) {
    try {
      const pre = await createBackup({
        guildId: backup.guildId,
        kind: effectiveTarget,
        trigger: 'PRE_RESTORE',
        name: `Tự động chụp trước khi khôi phục từ "${backup.name.slice(0, 60)}"`,
        includeSqlite: false,
        actorId,
        actorName,
        liveGuildState,
        fetcher,
        db,
      });
      preBackupId = pre.id;
    } catch (err) {
      console.warn('[PRE-RESTORE SNAPSHOT WARN]', err.message);
    }
  }

  let remappedIds = { roles: {}, categories: {}, channels: {} };
  let guildReport = null;
  let botReport = null;
  let remapReport = null;
  let status = 'COMPLETED';

  // 1. Khôi phục cấu hình Bot trước (nếu target là BOT hoặc FULL)
  if ((effectiveTarget === 'BOT' || effectiveTarget === 'FULL') && payload.bot) {
    botReport = await restoreBotSnapshot(backup.guildId, payload.bot, { scopes: botScopes, db });
  }

  // 2. Khôi phục cấu trúc Discord Guild (nếu target là GUILD hoặc FULL)
  if ((effectiveTarget === 'GUILD' || effectiveTarget === 'FULL') && payload.guild) {
    const protectedChannelIds = await getProtectedTicketChannelIds({ db });
    const guildResult = await restoreGuildSnapshot(backup.guildId, payload.guild, {
      mode: effectiveMode,
      protectedChannelIds,
      liveState: liveGuildState,
      fetcher,
      actorName,
    });
    remappedIds = guildResult.remappedIds;
    guildReport = guildResult.report;
    if (guildReport.errors?.length > 0) {
      status = 'PARTIAL';
    }
  }

  // 3. Tự động Remap ID Discord mới vào cấu hình Bot
  if (autoRemapIds) {
    remapReport = await remapBotDiscordReferences(backup.guildId, remappedIds, { db });
  }

  const restoreLog = await db.backupRestoreLog.create({
    data: {
      backupId: backup.id,
      guildId: backup.guildId,
      kind: effectiveTarget,
      mode: effectiveMode,
      status,
      preBackupId,
      remappedIds: JSON.stringify(remappedIds),
      report: JSON.stringify({
        guild: guildReport,
        bot: botReport,
        remap: remapReport,
      }),
      actorId: String(actorId),
      actorName: String(actorName),
      completedAt: new Date(),
    },
    include: { backup: { select: { name: true } } },
  });

  const dto = toRestoreLogDto(restoreLog);
  emit('backup:restored', dto);

  await logAudit({
    action: 'backup.restore',
    actorId,
    actorName,
    metadata: {
      backupId: backup.id,
      restoreLogId: restoreLog.id,
      target: effectiveTarget,
      mode: effectiveMode,
      remappedCount: remapReport?.totalReferencesUpdated || 0,
    },
  });

  void recordSecurityEvent({
    type: 'backup.restored',
    actorId,
    actorName,
    metadata: {
      backupId: backup.id,
      target: effectiveTarget,
      mode: effectiveMode,
      remappedCount: remapReport?.totalReferencesUpdated || 0,
    },
  });

  return dto;
}

/**
 * Nhập (Import) bản sao lưu từ JSON payload bên ngoài.
 */
export async function importBackupPayload({
  data,
  name = null,
  pinned = false,
  actorId = 'system',
  actorName = 'System',
  db = prisma,
} = {}) {
  if (!data || typeof data !== 'object') {
    throw new Error('Dữ liệu nhập không đúng định dạng JSON');
  }
  const rawPayload = data.payload && typeof data.payload === 'object' ? data.payload : data;
  if (!rawPayload.guild && !rawPayload.bot) {
    throw new Error('File backup phải chứa ít nhất dữ liệu guild hoặc bot');
  }
  const kind = rawPayload.guild && rawPayload.bot ? 'FULL' : rawPayload.guild ? 'GUILD' : 'BOT';
  const guildId = String(rawPayload.guildId || process.env.GUILD_ID || 'default');
  const payloadJson = JSON.stringify({
    version: rawPayload.version || '1.0',
    kind,
    guildId,
    createdAt: rawPayload.createdAt || new Date().toISOString(),
    guild: rawPayload.guild || null,
    bot: rawPayload.bot || null,
  });
  const checksum = computeChecksum(payloadJson);

  if (data.checksum && data.checksum !== checksum) {
    throw new Error('Mã kiểm tra SHA-256 trong file import không khớp với dữ liệu');
  }

  const summaryObj = {
    guildName: rawPayload.guild?.guild?.name || null,
    rolesCount: (rawPayload.guild?.roles || []).length,
    categoriesCount: (rawPayload.guild?.categories || []).length,
    channelsCount: (rawPayload.guild?.channels || []).length,
    emojisCount: (rawPayload.guild?.emojis || []).length,
    clustersCount: (rawPayload.bot?.clusters || []).length,
    optionsCount: (rawPayload.bot?.options || []).length,
    staffCount: (rawPayload.bot?.staff || []).length,
    faqsCount: (rawPayload.bot?.faqs || []).length,
    cannedCount: (rawPayload.bot?.cannedResponses || []).length,
    knowledgeCount: (rawPayload.bot?.knowledgeArticles || []).length,
    webhooksCount: (rawPayload.bot?.webhooks || []).length,
    hasGuildConfig: Boolean(rawPayload.bot?.guildConfig),
    hasSqliteSnapshot: false,
    sqliteBytes: 0,
    warnings: [],
  };

  const created = await db.systemBackup.create({
    data: {
      guildId,
      kind,
      trigger: 'IMPORTED',
      name: (name || data.name || `Backup nhập ngày ${new Date().toLocaleDateString('vi-VN')}`).slice(0, 140),
      description: data.description ? String(data.description).slice(0, 500) : 'Nhập từ file JSON bên ngoài',
      status: 'COMPLETED',
      pinned: Boolean(pinned),
      checksum,
      sizeBytes: Buffer.byteLength(payloadJson, 'utf8'),
      summary: JSON.stringify(summaryObj),
      payload: payloadJson,
      creatorId: String(actorId),
      creatorName: String(actorName),
    },
  });

  void recordSecurityEvent({
    type: 'backup.imported',
    actorId,
    actorName,
    metadata: { backupId: created.id, kind },
  });

  return toBackupDto(created);
}

/**
 * Đọc hoặc khởi tạo cấu hình BackupPolicy mặc định cho Guild.
 */
export async function getOrCreateBackupPolicy(guildId = process.env.GUILD_ID, { db = prisma } = {}) {
  const targetGuildId = String(guildId || process.env.GUILD_ID || 'default');
  let policy = await db.backupPolicy.findUnique({ where: { guildId: targetGuildId } });
  if (!policy) {
    const nextAutoBackupAt = new Date(Date.now() + 24 * 3_600_000);
    policy = await db.backupPolicy.create({
      data: {
        id: targetGuildId === (process.env.GUILD_ID || 'default') ? 'global' : `policy_${targetGuildId}`,
        guildId: targetGuildId,
        nextAutoBackupAt,
      },
    }).catch(async () => db.backupPolicy.findFirst());
  }
  return toPolicyDto(policy);
}

export function toPolicyDto(row) {
  if (!row) return null;
  let whitelistedUserIds = [];
  try {
    const parsed = JSON.parse(row.whitelistedUserIds || '[]');
    if (Array.isArray(parsed)) whitelistedUserIds = parsed.map((id) => String(id).trim()).filter(Boolean);
  } catch { /* ignore */ }
  return {
    id: row.id,
    guildId: row.guildId,
    autoBackupEnabled: Boolean(row.autoBackupEnabled),
    intervalHours: Number(row.intervalHours || 24),
    retentionCount: Number(row.retentionCount || 15),
    includeSqliteSnapshot: Boolean(row.includeSqliteSnapshot),
    preRestoreSnapshot: Boolean(row.preRestoreSnapshot),
    antiNukeEnabled: Boolean(row.antiNukeEnabled),
    antiNukeMaxChannelDelete: Number(row.antiNukeMaxChannelDelete || 3),
    antiNukeMaxRoleDelete: Number(row.antiNukeMaxRoleDelete || 3),
    antiNukeMaxBanKick: Number(row.antiNukeMaxBanKick || 5),
    antiNukeWindowSeconds: Number(row.antiNukeWindowSeconds || 30),
    antiNukeAction: row.antiNukeAction || 'QUARANTINE',
    whitelistedUserIds,
    alertChannelId: row.alertChannelId || null,
    lastAutoBackupAt: row.lastAutoBackupAt,
    nextAutoBackupAt: row.nextAutoBackupAt,
    updatedAt: row.updatedAt,
  };
}

export async function updateBackupPolicyConfig(guildId, input = {}, { actorId = 'system', actorName = 'System', db = prisma } = {}) {
  const current = await getOrCreateBackupPolicy(guildId, { db });
  const patch = {};

  if (input.autoBackupEnabled !== undefined) patch.autoBackupEnabled = Boolean(input.autoBackupEnabled);
  if (input.intervalHours !== undefined) {
    patch.intervalHours = Math.min(720, Math.max(1, Number.parseInt(input.intervalHours, 10) || 24));
  }
  if (input.retentionCount !== undefined) {
    patch.retentionCount = Math.min(100, Math.max(2, Number.parseInt(input.retentionCount, 10) || 15));
  }
  if (input.includeSqliteSnapshot !== undefined) patch.includeSqliteSnapshot = Boolean(input.includeSqliteSnapshot);
  if (input.preRestoreSnapshot !== undefined) patch.preRestoreSnapshot = Boolean(input.preRestoreSnapshot);
  if (input.antiNukeEnabled !== undefined) patch.antiNukeEnabled = Boolean(input.antiNukeEnabled);
  if (input.antiNukeMaxChannelDelete !== undefined) {
    patch.antiNukeMaxChannelDelete = Math.min(25, Math.max(1, Number.parseInt(input.antiNukeMaxChannelDelete, 10) || 3));
  }
  if (input.antiNukeMaxRoleDelete !== undefined) {
    patch.antiNukeMaxRoleDelete = Math.min(25, Math.max(1, Number.parseInt(input.antiNukeMaxRoleDelete, 10) || 3));
  }
  if (input.antiNukeMaxBanKick !== undefined) {
    patch.antiNukeMaxBanKick = Math.min(50, Math.max(1, Number.parseInt(input.antiNukeMaxBanKick, 10) || 5));
  }
  if (input.antiNukeWindowSeconds !== undefined) {
    patch.antiNukeWindowSeconds = Math.min(300, Math.max(5, Number.parseInt(input.antiNukeWindowSeconds, 10) || 30));
  }
  if (input.antiNukeAction !== undefined) {
    const action = String(input.antiNukeAction).toUpperCase();
    if (ANTI_NUKE_ACTIONS.includes(action)) patch.antiNukeAction = action;
  }
  if (input.whitelistedUserIds !== undefined) {
    const rawList = Array.isArray(input.whitelistedUserIds)
      ? input.whitelistedUserIds
      : String(input.whitelistedUserIds || '').split(',');
    const cleaned = [...new Set(rawList.map((id) => String(id).trim()).filter((id) => /^\d{15,22}$/.test(id)))].slice(0, 50);
    patch.whitelistedUserIds = JSON.stringify(cleaned);
  }
  if (input.alertChannelId !== undefined) {
    const ch = String(input.alertChannelId || '').trim();
    patch.alertChannelId = /^\d{15,22}$/.test(ch) ? ch : null;
  }

  if (patch.intervalHours || patch.autoBackupEnabled === true) {
    const hours = patch.intervalHours || current.intervalHours || 24;
    patch.nextAutoBackupAt = new Date(Date.now() + hours * 3_600_000);
  }

  const updated = await db.backupPolicy.update({
    where: { guildId: current.guildId },
    data: patch,
  });

  await logAudit({
    action: 'backup.policy.update',
    actorId,
    actorName,
    metadata: { fields: Object.keys(patch) },
  });

  const dto = toPolicyDto(updated);
  emit('backup:policy_updated', dto);
  return dto;
}

/**
 * Ghim tự động bản sao lưu sạch gần nhất trước sự cố để không bị ghi đè.
 */
export async function pinLatestCleanBackup(guildId, { db = prisma } = {}) {
  const latest = await db.systemBackup.findFirst({
    where: { guildId: String(guildId || process.env.GUILD_ID || 'default'), status: 'COMPLETED' },
    orderBy: { createdAt: 'desc' },
  });
  if (!latest) return null;
  if (!latest.pinned) {
    await db.systemBackup.update({
      where: { id: latest.id },
      data: { pinned: true },
    });
  }
  return toBackupDto({ ...latest, pinned: true });
}

/**
 * Xóa bản sao lưu (chặn nếu đang được ghim).
 */
export async function removeBackupById(backupId, { forceUnpinned = false, db = prisma } = {}) {
  const row = await db.systemBackup.findUnique({ where: { id: String(backupId) } });
  if (!row) return { deleted: false, reason: 'not_found' };
  if (row.pinned && !forceUnpinned) {
    return { deleted: false, reason: 'pinned' };
  }
  if (row.sqliteFilePath) {
    const fullPath = resolveSqliteBackupPath(row.sqliteFilePath);
    if (fullPath && existsSync(fullPath)) {
      await rm(fullPath, { force: true }).catch(() => {});
    }
  }
  await db.systemBackup.delete({ where: { id: row.id } });
  return { deleted: true, backup: toBackupDto(row) };
}

/**
 * Nén lại các bản SystemBackup cũ bị phình dung lượng do nhúng vector embedding của KnowledgeArticle.
 * Đảm bảo tính lại SHA-256 checksum và sizeBytes để toàn vẹn khi restoreBackup.
 */
export async function compactBloatedBackupPayloads({ db = prisma, minPayloadLength = 250_000 } = {}) {
  let candidateIds = [];
  try {
    const rows = await db.$queryRawUnsafe(
      'SELECT id FROM "SystemBackup" WHERE LENGTH(payload) > ?',
      Number(minPayloadLength) || 250_000,
    );
    candidateIds = (Array.isArray(rows) ? rows : []).map((r) => r?.id).filter(Boolean);
  } catch {
    const rows = await db.systemBackup.findMany({ select: { id: true } }).catch(() => []);
    candidateIds = rows.map((r) => r.id).filter(Boolean);
  }

  let compactedCount = 0;
  for (const id of candidateIds) {
    const row = await db.systemBackup.findUnique({ where: { id } }).catch(() => null);
    if (!row?.payload || row.payload.length <= minPayloadLength) continue;

    const parsed = safeJsonParse(row.payload, null);
    const articles = parsed?.bot?.knowledgeArticles;
    if (!Array.isArray(articles) || articles.length === 0) continue;

    let changed = false;
    for (const article of articles) {
      if (!article || typeof article !== 'object') continue;
      for (const field of ['embedding', 'embeddingModel', 'embeddingHash', 'embeddingUpdatedAt']) {
        if (field in article) {
          delete article[field];
          changed = true;
        }
      }
    }
    if (!changed) continue;

    const newPayloadJson = JSON.stringify(parsed);
    const newChecksum = computeChecksum(newPayloadJson);
    let sqliteBytes = 0;
    if (row.sqliteFilePath) {
      try {
        const fullPath = resolveSqliteBackupPath(row.sqliteFilePath);
        if (fullPath && existsSync(fullPath)) {
          sqliteBytes = (await stat(fullPath)).size;
        }
      } catch { /* ignore */ }
    }

    await db.systemBackup.update({
      where: { id: row.id },
      data: {
        payload: newPayloadJson,
        checksum: newChecksum,
        sizeBytes: Buffer.byteLength(newPayloadJson, 'utf8') + sqliteBytes,
      },
    });
    compactedCount += 1;
  }

  return compactedCount;
}

/**
 * Chạy Auto-Backup định kỳ và tự động dọn các bản backup tự động cũ vượt quá retentionCount.
 * Không bao giờ xóa các bản backup có pinned = true.
 */
export async function runScheduledBackupAndPrune(now = new Date(), { db = prisma, fetcher = fetch } = {}) {
  const guildId = process.env.GUILD_ID;
  if (!guildId) return 0;

  const policy = await getOrCreateBackupPolicy(guildId, { db });
  let createdCount = 0;

  if (policy.autoBackupEnabled) {
    const due = !policy.nextAutoBackupAt || new Date(policy.nextAutoBackupAt).getTime() <= now.getTime();
    if (due) {
      try {
        await createBackup({
          guildId,
          kind: 'FULL',
          trigger: 'SCHEDULED',
          name: `Auto-Backup định kỳ (${now.toLocaleDateString('vi-VN')})`,
          includeSqlite: policy.includeSqliteSnapshot,
          actorId: 'scheduler',
          actorName: 'Auto-Backup Scheduler',
          fetcher,
          db,
        });
        createdCount += 1;
        await db.backupPolicy.update({
          where: { guildId },
          data: {
            lastAutoBackupAt: now,
            nextAutoBackupAt: new Date(now.getTime() + policy.intervalHours * 3_600_000),
          },
        });
      } catch (err) {
        console.warn('[AUTO BACKUP SCHEDULER]', err.message);
      }
    }
  }

  const { dbPath: mainDbPath } = getDatabaseStorageStats();
  let mainDbBytes = 0;
  if (mainDbPath && existsSync(mainDbPath)) {
    mainDbBytes = (await stat(mainDbPath).catch(() => ({ size: 0 }))).size || 0;
  }

  const isOversizedSnapshot = async (sqliteFilePath) => {
    if (!sqliteFilePath || !mainDbBytes) return false;
    const fullPath = resolveSqliteBackupPath(sqliteFilePath);
    if (!fullPath || !existsSync(fullPath)) return false;
    const sz = (await stat(fullPath).catch(() => ({ size: 0 }))).size || 0;
    return sz > 200 * 1024 * 1024 && sz > mainDbBytes * 3;
  };

  // Prune các bản SCHEDULED / PRE_RESTORE chưa ghim vượt quá giới hạn lưu trữ an toàn
  let unpinnedAuto = await db.systemBackup.findMany({
    where: {
      guildId,
      pinned: false,
      trigger: { in: ['SCHEDULED', 'PRE_RESTORE'] },
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, sqliteFilePath: true },
  });

  // Nếu DB chính đã thu gọn (< 150MB) nhưng mọi file .db chưa ghim hiện tại đều phình to từ trước khi nén,
  // tự động tạo ngay 1 snapshot nhỏ gọn mới để thay thế an toàn.
  if (policy.includeSqliteSnapshot && mainDbBytes > 0 && mainDbBytes < 150 * 1024 * 1024 && createdCount === 0) {
    const withFiles = [];
    for (const item of unpinnedAuto) {
      if (!item?.sqliteFilePath) continue;
      const fp = resolveSqliteBackupPath(item.sqliteFilePath);
      if (fp && existsSync(fp)) withFiles.push(item);
    }
    if (withFiles.length > 0) {
      let allOversized = true;
      for (const item of withFiles) {
        if (!(await isOversizedSnapshot(item.sqliteFilePath))) {
          allOversized = false;
          break;
        }
      }
      if (allOversized) {
        try {
          await createBackup({
            guildId,
            kind: 'FULL',
            trigger: 'SCHEDULED',
            name: `Auto-Backup gọn sau nén DB (${now.toLocaleDateString('vi-VN')})`,
            includeSqlite: true,
            actorId: 'scheduler',
            actorName: 'Auto-Backup Scheduler',
            fetcher,
            db,
          });
          createdCount += 1;
          await db.backupPolicy.update({
            where: { guildId },
            data: {
              lastAutoBackupAt: now,
              nextAutoBackupAt: new Date(now.getTime() + policy.intervalHours * 3_600_000),
            },
          });
          unpinnedAuto = await db.systemBackup.findMany({
            where: {
              guildId,
              pinned: false,
              trigger: { in: ['SCHEDULED', 'PRE_RESTORE'] },
            },
            orderBy: { createdAt: 'desc' },
            select: { id: true, sqliteFilePath: true },
          });
        } catch (err) {
          console.warn('[AUTO BACKUP COMPACT REFRESH]', err.message);
        }
      }
    }
  }

  const effectiveRetention = Math.max(2, Math.min(Number(policy.retentionCount) || 5, 7));
  const overflow = unpinnedAuto.slice(effectiveRetention);
  let prunedCount = 0;
  for (const item of overflow) {
    const res = await removeBackupById(item.id, { db });
    if (res.deleted) prunedCount += 1;
  }

  // Chỉ giữ tối đa 2 file .db vật lý mới nhất cho nhóm auto-backup chưa ghim (và dọn luôn snapshot cũ >200MB & >3x DB chính nếu đã có bản mới gọn)
  const survivingAuto = unpinnedAuto.slice(0, effectiveRetention);
  const newestSnapshot = survivingAuto[0];
  let hasNewerCompact = false;
  if (newestSnapshot?.sqliteFilePath) {
    const newestFullPath = resolveSqliteBackupPath(newestSnapshot.sqliteFilePath);
    if (newestFullPath && existsSync(newestFullPath) && !(await isOversizedSnapshot(newestSnapshot.sqliteFilePath))) {
      hasNewerCompact = true;
    }
  }

  for (let i = 1; i < survivingAuto.length; i += 1) {
    const item = survivingAuto[i];
    if (!item?.sqliteFilePath) continue;
    const shouldDropOversized = hasNewerCompact && await isOversizedSnapshot(item.sqliteFilePath);
    if (i < 2 && !shouldDropOversized) continue;
    const fullPath = resolveSqliteBackupPath(item.sqliteFilePath);
    if (fullPath && existsSync(fullPath)) {
      await rm(fullPath, { force: true }).catch(() => {});
      if (shouldDropOversized) prunedCount += 1;
    }
    const row = await db.systemBackup.findUnique({
      where: { id: item.id },
      select: { id: true, payload: true },
    }).catch(() => null);
    if (row) {
      await db.systemBackup.update({
        where: { id: row.id },
        data: {
          sqliteFilePath: null,
          sizeBytes: Buffer.byteLength(row.payload || '', 'utf8'),
        },
      }).catch(() => {});
    }
  }

  // Dọn các file .db mồ côi trong backups/sqlite không còn được tham chiếu bởi bản ghi SystemBackup nào
  try {
    const referenced = await db.systemBackup.findMany({
      where: { sqliteFilePath: { not: null } },
      select: { sqliteFilePath: true },
    });
    const referencedNames = new Set(referenced.map((r) => basename(String(r.sqliteFilePath))).filter(Boolean));
    const entries = await readdir(SQLITE_BACKUP_DIR).catch(() => []);
    for (const fileName of entries) {
      if (!/^backup-[a-zA-Z0-9_-]+\.db$/.test(fileName) || referencedNames.has(fileName)) continue;
      const fullPath = join(SQLITE_BACKUP_DIR, fileName);
      const fileStat = await stat(fullPath).catch(() => null);
      if (fileStat && (now.getTime() - fileStat.mtimeMs) >= 5 * 60_000) {
        await rm(fullPath, { force: true }).catch(() => {});
        prunedCount += 1;
      }
    }
  } catch { /* ignore orphan cleanup error */ }

  if (prunedCount > 0) {
    await createNotification({
      type: 'info',
      category: 'system',
      title: 'Dọn dẹp bản sao lưu tự động',
      message: `Đã tự động dọn ${prunedCount} bản sao lưu định kỳ / file SQLite cũ vượt quá giới hạn lưu trữ (${effectiveRetention} bản).`,
      audience: 'admin',
      dedupeKey: `backup:prune:${now.toISOString().slice(0, 10)}`,
      dedupeWindowMs: 12 * 3_600_000,
    });
  }

  return createdCount + prunedCount;
}
