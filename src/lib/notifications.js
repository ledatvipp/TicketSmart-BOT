// Trung tâm thông báo: lưu DB, phân quyền theo audience, trạng thái đã đọc theo từng staff, realtime.
import { prisma } from './db.js';
import { emitToRooms } from './realtime.js';
import { KNOWN_PERMISSIONS, hasPermission, permissionsForStaff } from '../api/security/policyCore.js';

export const NOTIFICATION_TYPES = Object.freeze(['info', 'success', 'warning', 'error']);
const AUDIENCE_PATTERN = /^(?:all|admin|perm:[A-Za-z][A-Za-z0-9.]{1,60})$/;
const DEFAULT_RETENTION_DAYS = 60;
const MAX_BATCH = 200;

function clip(value, max) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}

function parseMetadata(value) {
  try {
    const parsed = JSON.parse(String(value || '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function toNotificationDto(row, { read = false } = {}) {
  return {
    id: row.id,
    type: row.type,
    category: row.category,
    title: row.title,
    message: row.message,
    audience: row.audience,
    metadata: parseMetadata(row.metadata),
    createdAt: row.createdAt,
    read,
  };
}

/** Audience mà một staff được phép thấy. ADMIN thấy mọi audience. */
export function audiencesForUser(user) {
  const audiences = new Set(['all']);
  if (!user) return [...audiences];
  if (user.role === 'ADMIN' || hasPermission(user, '*')) {
    audiences.add('admin');
    for (const permission of KNOWN_PERMISSIONS) audiences.add(`perm:${permission}`);
    return [...audiences];
  }
  for (const permission of permissionsForStaff(user)) {
    if (permission !== '*') audiences.add(`perm:${permission}`);
  }
  return [...audiences];
}

/** Socket rooms tương ứng với audience (ADMIN không tham gia room perm:* nên luôn được thêm riêng). */
function roomsForAudience(audience) {
  if (audience === 'all') return ['authenticated'];
  if (audience === 'admin') return ['role:ADMIN'];
  return [audience, 'role:ADMIN'];
}

/**
 * Tạo thông báo. `dedupeKey` + `dedupeWindowMs` chặn spam: trong cửa sổ thời gian chỉ tạo một thông báo.
 * Không bao giờ throw để không làm hỏng luồng nghiệp vụ gọi nó.
 */
export async function createNotification({
  type = 'info',
  category = 'system',
  title,
  message,
  audience = 'all',
  dedupeKey = null,
  dedupeWindowMs = 0,
  metadata = {},
  ttlDays = null,
} = {}) {
  try {
    const safeTitle = clip(title, 120);
    const safeMessage = clip(message, 600);
    if (!safeTitle || !safeMessage) return null;
    if (!AUDIENCE_PATTERN.test(audience)) return null;
    const safeType = NOTIFICATION_TYPES.includes(type) ? type : 'info';
    const key = dedupeKey ? clip(dedupeKey, 160) : null;

    if (key && dedupeWindowMs > 0) {
      const recent = await prisma.notification.findFirst({
        where: { dedupeKey: key, createdAt: { gte: new Date(Date.now() - dedupeWindowMs) } },
        select: { id: true },
      });
      if (recent) return null;
    }

    const row = await prisma.notification.create({
      data: {
        type: safeType,
        category: clip(category, 40) || 'system',
        title: safeTitle,
        message: safeMessage,
        audience,
        dedupeKey: key,
        metadata: JSON.stringify(metadata || {}).slice(0, 2000),
        expiresAt: ttlDays ? new Date(Date.now() + ttlDays * 86_400_000) : null,
      },
    });
    emitToRooms(roomsForAudience(audience), 'notification:new', toNotificationDto(row));
    return row;
  } catch (error) {
    console.error('[NOTIFICATION]', error?.message || error);
    return null;
  }
}

function visibleWhere(user, extra = []) {
  const now = new Date();
  return {
    AND: [
      { audience: { in: audiencesForUser(user) } },
      { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      { reads: { none: { discordId: user.discordId, dismissed: true } } },
      ...extra,
    ],
  };
}

export async function countUnread(user) {
  return prisma.notification.count({
    where: visibleWhere(user, [{ reads: { none: { discordId: user.discordId } } }]),
  });
}

export async function listNotifications(user, { limit = 30, offset = 0, unreadOnly = false, category = null } = {}) {
  const take = Math.min(100, Math.max(1, Number(limit) || 30));
  const skip = Math.max(0, Number(offset) || 0);
  const extra = [];
  if (unreadOnly) extra.push({ reads: { none: { discordId: user.discordId } } });
  if (category) extra.push({ category: clip(category, 40) });
  const where = visibleWhere(user, extra);

  const [total, unread, rows] = await Promise.all([
    prisma.notification.count({ where }),
    countUnread(user),
    prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take,
      skip,
      include: { reads: { where: { discordId: user.discordId }, select: { readAt: true } } },
    }),
  ]);
  return {
    total,
    unread,
    items: rows.map((row) => toNotificationDto(row, { read: row.reads.length > 0 })),
  };
}

async function markRows(user, ids, data) {
  if (!ids.length) return 0;
  await prisma.$transaction(ids.map((notificationId) => prisma.notificationRead.upsert({
    where: { notificationId_discordId: { notificationId, discordId: user.discordId } },
    create: { notificationId, discordId: user.discordId, ...data },
    update: data,
  })));
  return ids.length;
}

/** Đánh dấu đã đọc: chỉ áp dụng cho thông báo mà user được phép thấy. */
export async function markRead(user, ids) {
  const wanted = [...new Set((Array.isArray(ids) ? ids : []).map((id) => clip(id, 64)).filter(Boolean))].slice(0, MAX_BATCH);
  if (!wanted.length) return 0;
  const visible = await prisma.notification.findMany({
    where: visibleWhere(user, [{ id: { in: wanted } }]),
    select: { id: true },
  });
  return markRows(user, visible.map((row) => row.id), {});
}

export async function markAllRead(user) {
  const unread = await prisma.notification.findMany({
    where: visibleWhere(user, [{ reads: { none: { discordId: user.discordId } } }]),
    select: { id: true },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });
  let marked = 0;
  for (let index = 0; index < unread.length; index += MAX_BATCH) {
    marked += await markRows(user, unread.slice(index, index + MAX_BATCH).map((row) => row.id), {});
  }
  return marked;
}

/** Ẩn thông báo chỉ với user hiện tại. */
export async function dismissNotification(user, id) {
  const visible = await prisma.notification.findFirst({
    where: visibleWhere(user, [{ id: clip(id, 64) }]),
    select: { id: true },
  });
  if (!visible) return false;
  await markRows(user, [visible.id], { dismissed: true });
  return true;
}

export async function purgeNotifications({ retentionDays = DEFAULT_RETENTION_DAYS, now = new Date() } = {}) {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const result = await prisma.notification.deleteMany({
    where: { OR: [{ createdAt: { lt: cutoff } }, { expiresAt: { lte: now } }] },
  });
  return result.count;
}
