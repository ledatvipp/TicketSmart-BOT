// ============================================================================
// Backups & Disaster Recovery Controller
// Cung cấp REST API cho Web Dashboard và Discord Bot:
// - Tạo, liệt kê, xem chi tiết, so sánh (Diff), ghim, xóa bản sao lưu
// - Xuất (Export JSON / SQLite .db) và Nhập (Import JSON)
// - Khôi phục (Restore Guild / Bot / Toàn diện) kèm tự động Remap ID
// - Quản lý cấu hình Auto-Backup & Lá chắn Anti-Nuke
// ============================================================================

import { existsSync } from 'fs';
import { prisma } from '../../lib/db.js';
import { logAudit } from '../../lib/audit.js';
import { emit } from '../../lib/realtime.js';
import { recordSecurityEvent } from '../../lib/securityEvents.js';
import { cleanInteger, cleanString } from '../security/validation.js';
import {
  BACKUP_KINDS,
  BACKUP_TRIGGERS,
  ALL_BOT_SCOPES,
  createBackup,
  restoreBackup,
  importBackupPayload,
  computeBotDiff,
  getOrCreateBackupPolicy,
  updateBackupPolicyConfig,
  pinLatestCleanBackup,
  removeBackupById,
  resolveSqliteBackupPath,
  getProtectedTicketChannelIds,
  toBackupDto,
  toRestoreLogDto,
} from '../../services/backupService.js';
import {
  fetchLiveGuildState,
  computeGuildDiff,
} from '../../services/guildBackupRestore.js';

function resolveActor(req) {
  return {
    actorId: req.user?.discordId || 'admin',
    actorName: req.user?.username || 'Admin',
  };
}

export async function getBackupOverview(req, res, next) {
  try {
    const guildId = String(process.env.GUILD_ID || 'default');
    const [
      totalCount,
      pinnedCount,
      byKind,
      latestBackup,
      recentRestores,
      policy,
    ] = await Promise.all([
      prisma.systemBackup.count({ where: { guildId } }),
      prisma.systemBackup.count({ where: { guildId, pinned: true } }),
      prisma.systemBackup.groupBy({
        by: ['kind'],
        where: { guildId },
        _count: { _all: true },
      }),
      prisma.systemBackup.findFirst({
        where: { guildId, status: 'COMPLETED' },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.backupRestoreLog.findMany({
        where: { guildId },
        orderBy: { createdAt: 'desc' },
        take: 15,
        include: { backup: { select: { name: true } } },
      }),
      getOrCreateBackupPolicy(guildId),
    ]);

    const counts = { total: totalCount, pinned: pinnedCount, FULL: 0, GUILD: 0, BOT: 0 };
    for (const row of byKind) {
      counts[row.kind] = row._count._all;
    }

    res.json({
      success: true,
      data: {
        counts,
        latestBackup: latestBackup ? toBackupDto(latestBackup) : null,
        policy,
        recentRestores: recentRestores.map(toRestoreLogDto),
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function listBackups(req, res, next) {
  try {
    const guildId = String(process.env.GUILD_ID || 'default');
    const limit = cleanInteger(req.query.limit, { min: 1, max: 100, fallback: 25 });
    const offset = cleanInteger(req.query.offset, { min: 0, max: 10_000, fallback: 0 });
    const where = { guildId };

    if (req.query.kind && BACKUP_KINDS.includes(String(req.query.kind).toUpperCase())) {
      where.kind = String(req.query.kind).toUpperCase();
    }
    if (req.query.trigger && BACKUP_TRIGGERS.includes(String(req.query.trigger).toUpperCase())) {
      where.trigger = String(req.query.trigger).toUpperCase();
    }
    if (req.query.pinned === 'true' || req.query.pinned === '1') {
      where.pinned = true;
    } else if (req.query.pinned === 'false' || req.query.pinned === '0') {
      where.pinned = false;
    }

    const [total, rows] = await Promise.all([
      prisma.systemBackup.count({ where }),
      prisma.systemBackup.findMany({
        where,
        orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
        take: limit,
        skip: offset,
      }),
    ]);

    res.json({
      success: true,
      data: {
        total,
        items: rows.map((r) => toBackupDto(r)),
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function getBackupDetail(req, res, next) {
  try {
    const row = await prisma.systemBackup.findUnique({ where: { id: String(req.params.id) } });
    if (!row) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy bản sao lưu' });
    }

    const dto = toBackupDto(row, { includePayload: true });
    const includeDiff = req.query.diff !== 'false' && req.query.diff !== '0';

    let guildDiff = null;
    let botDiff = null;
    if (includeDiff) {
      if (dto.payload?.bot) {
        botDiff = await computeBotDiff(row.guildId, dto.payload.bot).catch(() => null);
      }
      if (dto.payload?.guild && process.env.BOT_TOKEN && process.env.GUILD_ID) {
        try {
          const [liveGuild, protectedChannelIds] = await Promise.all([
            fetchLiveGuildState(row.guildId),
            getProtectedTicketChannelIds(),
          ]);
          guildDiff = computeGuildDiff(dto.payload.guild, liveGuild, { protectedChannelIds });
        } catch (err) {
          guildDiff = { error: err.message, hasChanges: false };
        }
      }
    }

    // Trả về danh sách rút gọn cho UI xem trước thay vì toàn bộ raw payload nặng
    const preview = {
      guild: dto.payload?.guild
        ? {
            name: dto.payload.guild.guild?.name,
            roles: (dto.payload.guild.roles || []).map((r) => ({ id: r.id, name: r.name, color: r.color, position: r.position })),
            categories: (dto.payload.guild.categories || []).map((c) => ({ id: c.id, name: c.name, position: c.position })),
            channels: (dto.payload.guild.channels || []).map((c) => ({
              id: c.id,
              name: c.name,
              type: c.type,
              parentName: c.parentName,
              overwritesCount: (c.permissionOverwrites || []).length,
            })),
          }
        : null,
      bot: dto.payload?.bot
        ? {
            hasGuildConfig: Boolean(dto.payload.bot.guildConfig),
            clusters: (dto.payload.bot.clusters || []).map((c) => ({ key: c.key, name: c.name, emoji: c.emoji })),
            options: (dto.payload.bot.options || []).map((o) => ({ id: o.id, name: o.name, emoji: o.emoji, isActive: o.isActive })),
            staffCount: (dto.payload.bot.staff || []).length,
            faqsCount: (dto.payload.bot.faqs || []).length,
            cannedCount: (dto.payload.bot.cannedResponses || []).length,
            knowledgeCount: (dto.payload.bot.knowledgeArticles || []).length,
          }
        : null,
    };

    delete dto.payload;

    res.json({
      success: true,
      data: {
        ...dto,
        preview,
        diff: {
          guild: guildDiff,
          bot: botDiff,
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function createBackupHandler(req, res, next) {
  try {
    const { actorId, actorName } = resolveActor(req);
    const kind = req.body?.kind ? String(req.body.kind).toUpperCase() : 'FULL';
    if (!BACKUP_KINDS.includes(kind)) {
      return res.status(400).json({ success: false, message: 'Loại sao lưu không hợp lệ (GUILD, BOT hoặc FULL)' });
    }
    const name = req.body?.name ? cleanString(req.body.name, { max: 140 }) : '';
    const description = req.body?.description ? cleanString(req.body.description, { max: 500 }) : null;
    const pinned = Boolean(req.body?.pinned);
    const includeSqlite = req.body?.includeSqlite !== undefined ? Boolean(req.body.includeSqlite) : true;

    const created = await createBackup({
      guildId: process.env.GUILD_ID || 'default',
      kind,
      trigger: 'MANUAL',
      name,
      description,
      pinned,
      includeSqlite,
      actorId,
      actorName,
    });

    res.status(201).json({ success: true, data: created });
  } catch (error) {
    next(error);
  }
}

export async function togglePinBackup(req, res, next) {
  try {
    const { actorId, actorName } = resolveActor(req);
    const row = await prisma.systemBackup.findUnique({ where: { id: String(req.params.id) } });
    if (!row) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy bản sao lưu' });
    }
    const nextPinned = req.body?.pinned !== undefined ? Boolean(req.body.pinned) : !row.pinned;
    const updated = await prisma.systemBackup.update({
      where: { id: row.id },
      data: { pinned: nextPinned },
    });

    const dto = toBackupDto(updated);
    emit('backup:updated', dto);
    await logAudit({
      action: nextPinned ? 'backup.pin' : 'backup.unpin',
      actorId,
      actorName,
      metadata: { backupId: row.id, name: row.name },
    });

    res.json({ success: true, data: dto });
  } catch (error) {
    next(error);
  }
}

export async function deleteBackup(req, res, next) {
  try {
    const { actorId, actorName } = resolveActor(req);
    const result = await removeBackupById(req.params.id);
    if (!result.deleted) {
      if (result.reason === 'not_found') {
        return res.status(404).json({ success: false, message: 'Không tìm thấy bản sao lưu' });
      }
      if (result.reason === 'pinned') {
        return res.status(409).json({
          success: false,
          message: 'Bản sao lưu này đang được Ghim bảo vệ. Vui lòng bỏ ghim trước khi xóa.',
          code: 'BACKUP_PINNED',
        });
      }
    }

    emit('backup:deleted', { id: req.params.id });
    await logAudit({
      action: 'backup.delete',
      actorId,
      actorName,
      metadata: { backupId: req.params.id, name: result.backup?.name },
    });

    res.json({ success: true, data: { id: req.params.id } });
  } catch (error) {
    next(error);
  }
}

export async function exportBackup(req, res, next) {
  try {
    const row = await prisma.systemBackup.findUnique({ where: { id: String(req.params.id) } });
    if (!row) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy bản sao lưu' });
    }

    const format = String(req.query.format || 'json').toLowerCase();
    if (format === 'sqlite' || format === 'db') {
      const dbPath = resolveSqliteBackupPath(row.sqliteFilePath);
      if (!dbPath || !existsSync(dbPath)) {
        return res.status(404).json({ success: false, message: 'Bản sao lưu này không có file SQLite .db đính kèm' });
      }
      res.setHeader('Content-Type', 'application/vnd.sqlite3');
      res.setHeader('Content-Disposition', `attachment; filename="skynet-sqlite-${row.id}.db"`);
      return res.sendFile(dbPath);
    }

    const exportBundle = {
      id: row.id,
      name: row.name,
      description: row.description,
      kind: row.kind,
      guildId: row.guildId,
      checksum: row.checksum,
      exportedAt: new Date().toISOString(),
      payload: JSON.parse(row.payload || '{}'),
    };

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="skynet-backup-${row.kind.toLowerCase()}-${row.id}.json"`);
    return res.send(JSON.stringify(exportBundle, null, 2));
  } catch (error) {
    next(error);
  }
}

export async function importBackup(req, res, next) {
  try {
    const { actorId, actorName } = resolveActor(req);
    const created = await importBackupPayload({
      data: req.body?.data || req.body,
      name: req.body?.name,
      pinned: Boolean(req.body?.pinned),
      actorId,
      actorName,
    });
    emit('backup:created', created);
    res.status(201).json({ success: true, data: created });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || 'Không thể nhập bản sao lưu' });
  }
}

export async function restoreBackupHandler(req, res, next) {
  try {
    const { actorId, actorName } = resolveActor(req);
    const target = req.body?.target ? String(req.body.target).toUpperCase() : null;
    const guildMode = req.body?.guildMode ? String(req.body.guildMode).toUpperCase() : 'SAFE_MERGE';
    const botScopes = Array.isArray(req.body?.botScopes) ? req.body.botScopes : ALL_BOT_SCOPES;
    const autoRemapIds = req.body?.autoRemapIds !== undefined ? Boolean(req.body.autoRemapIds) : true;
    const createPreBackup = req.body?.createPreBackup !== undefined ? Boolean(req.body.createPreBackup) : null;

    const result = await restoreBackup(req.params.id, {
      target,
      guildMode,
      botScopes,
      autoRemapIds,
      createPreBackup,
      actorId,
      actorName,
    });

    res.json({ success: true, data: result });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
}

export async function getBackupPolicy(req, res, next) {
  try {
    const policy = await getOrCreateBackupPolicy(process.env.GUILD_ID || 'default');
    res.json({ success: true, data: policy });
  } catch (error) {
    next(error);
  }
}

export async function updateBackupPolicy(req, res, next) {
  try {
    const { actorId, actorName } = resolveActor(req);
    const updated = await updateBackupPolicyConfig(process.env.GUILD_ID || 'default', req.body || {}, {
      actorId,
      actorName,
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
}

export async function reportAntiNukeIncident(req, res, next) {
  try {
    const guildId = String(req.body?.guildId || process.env.GUILD_ID || 'default');
    const executorId = String(req.body?.executorId || 'unknown');
    const executorTag = String(req.body?.executorTag || executorId);
    const category = String(req.body?.category || 'unknown');
    const count = Number(req.body?.count || 0);
    const threshold = Number(req.body?.threshold || 0);
    const quarantined = Boolean(req.body?.quarantined);

    // Tự động ghim bản sao lưu sạch gần nhất
    const pinnedBackup = await pinLatestCleanBackup(guildId);
    const policy = await getOrCreateBackupPolicy(guildId);

    await recordSecurityEvent({
      type: 'anti_nuke.triggered',
      severity: 'critical',
      actorId: executorId,
      actorName: executorTag,
      metadata: {
        category,
        count,
        threshold,
        quarantined,
        pinnedBackupId: pinnedBackup?.id || null,
      },
      notifyAdmins: true,
    });

    await logAudit({
      action: 'security.antinuke.triggered',
      actorId: executorId,
      actorName: executorTag,
      actorKind: 'system',
      metadata: {
        category,
        count,
        threshold,
        quarantined,
        pinnedBackupId: pinnedBackup?.id || null,
      },
    });

    res.json({
      success: true,
      data: {
        pinnedBackup,
        policy,
      },
    });
  } catch (error) {
    next(error);
  }
}
