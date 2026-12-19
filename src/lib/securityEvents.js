// Ghi nhận sự kiện bảo mật (đăng nhập thất bại, bot secret sai, origin lạ, ...) để admin theo dõi.
// Thiết kế: không bao giờ throw, có ngân sách ghi theo (type, ip) để kẻ tấn công không làm đầy DB,
// và sự kiện nghiêm trọng tự sinh thông báo (có dedupe) tới ADMIN.
import { prisma } from './db.js';
import { emit } from './realtime.js';
import { createNotification } from './notifications.js';
import { clientIp, clientUserAgent, normalizeIp } from './clientInfo.js';

export const SEVERITIES = Object.freeze(['info', 'warning', 'critical']);

/** Danh mục sự kiện: mô tả hiển thị, mức độ mặc định và có thông báo tới ADMIN hay không. */
export const SECURITY_EVENT_CATALOG = Object.freeze({
  'login.success': { severity: 'info', label: 'Đăng nhập thành công' },
  'login.failed': { severity: 'warning', label: 'Đăng nhập thất bại' },
  'login.locked': { severity: 'critical', label: 'Khoá đăng nhập tạm thời', notify: true },
  'login.denied': { severity: 'warning', label: 'Tài khoản Discord không có quyền staff' },
  'refresh.reuse': { severity: 'critical', label: 'Refresh token bị dùng lại', notify: true },
  'session.revoked': { severity: 'info', label: 'Thu hồi phiên đăng nhập' },
  'bot_auth.failed': { severity: 'warning', label: 'Bot secret không hợp lệ' },
  'bot_auth.blocked': { severity: 'critical', label: 'Chặn IP dò bot secret', notify: true },
  'bot_auth.untrusted_ip': { severity: 'critical', label: 'Bot secret dùng từ IP không được phép', notify: true },
  'bot_auth.privilege_denied': { severity: 'warning', label: 'Bot bị từ chối thao tác đặc quyền' },
  'origin.blocked': { severity: 'warning', label: 'Origin không được phép' },
  'host.blocked': { severity: 'warning', label: 'Host header không hợp lệ' },
  'socket.denied': { severity: 'warning', label: 'Socket bị từ chối' },
  'socket.origin_blocked': { severity: 'warning', label: 'Socket Origin không được phép' },
  'rate_limit.exceeded': { severity: 'warning', label: 'Vượt giới hạn request' },
  'anti_nuke.triggered': { severity: 'critical', label: 'Kích hoạt lá chắn Anti-Nuke (Phát hiện phá hoại Guild)', notify: true },
  'backup.restored': { severity: 'warning', label: 'Khôi phục hệ thống từ bản sao lưu', notify: true },
  'backup.imported': { severity: 'info', label: 'Nhập bản sao lưu từ file bên ngoài' },
});

const SENSITIVE_KEY = /secret|token|password|passwd|authorization|cookie|signature|key/i;
const MAX_METADATA_BYTES = 2048;
const EVENT_BUDGET_WINDOW_MS = 60_000;
const EVENT_BUDGET_MAX = 20;
const NOTIFY_DEDUPE_MS = 10 * 60_000;

const budgets = new Map(); // `${type}|${ip}` -> { count, resetAt }
let lastBudgetSweep = 0;

function clip(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max);
}

/** Loại bỏ khoá nhạy cảm, ép về JSON thuần và giới hạn kích thước. */
export function sanitizeMetadata(metadata) {
  const clean = {};
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    for (const [key, value] of Object.entries(metadata).slice(0, 20)) {
      if (SENSITIVE_KEY.test(key)) continue;
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
        clean[clip(key, 40)] = typeof value === 'string' ? clip(value, 200) : value;
      }
    }
  }
  const json = JSON.stringify(clean);
  return json.length > MAX_METADATA_BYTES ? '{}' : json;
}

function withinBudget(type, ip, now) {
  if (now - lastBudgetSweep > EVENT_BUDGET_WINDOW_MS) {
    lastBudgetSweep = now;
    for (const [key, state] of budgets) if (state.resetAt <= now) budgets.delete(key);
  }
  const key = `${type}|${ip || '-'}`;
  const state = budgets.get(key);
  if (!state || state.resetAt <= now) {
    budgets.set(key, { count: 1, resetAt: now + EVENT_BUDGET_WINDOW_MS });
    return true;
  }
  state.count += 1;
  return state.count <= EVENT_BUDGET_MAX;
}

export function resetSecurityEventBudgets() {
  budgets.clear();
  lastBudgetSweep = 0;
}

export function toSecurityEventDto(row) {
  let metadata = {};
  try { metadata = JSON.parse(row.metadata || '{}'); } catch { /* giữ {} */ }
  const catalog = SECURITY_EVENT_CATALOG[row.type];
  return {
    id: row.id,
    type: row.type,
    label: catalog?.label || row.type,
    severity: row.severity,
    ip: row.ip,
    actorId: row.actorId,
    actorName: row.actorName,
    userAgent: row.userAgent,
    path: row.path,
    metadata,
    createdAt: row.createdAt,
  };
}

/**
 * Ghi một sự kiện bảo mật.
 * @param {object} event type bắt buộc; req hoặc ip để xác định nguồn; severity mặc định theo catalog.
 * @returns {Promise<object|null>} bản ghi đã lưu hoặc null nếu bị bỏ qua/lỗi.
 */
export async function recordSecurityEvent({
  type,
  severity,
  req = null,
  ip = null,
  actorId = null,
  actorName = null,
  path = null,
  metadata = {},
  notifyAdmins,
} = {}) {
  try {
    const catalog = SECURITY_EVENT_CATALOG[type];
    if (!catalog) return null;
    const level = SEVERITIES.includes(severity) ? severity : catalog.severity;
    const sourceIp = normalizeIp(ip) || (req ? clientIp(req) : null);
    if (!withinBudget(type, sourceIp, Date.now())) return null;

    const row = await prisma.securityEvent.create({
      data: {
        type,
        severity: level,
        ip: sourceIp,
        actorId: actorId ? clip(actorId, 64) : null,
        actorName: actorName ? clip(actorName, 100) : null,
        userAgent: req ? clientUserAgent(req) : null,
        path: clip(path || req?.originalUrl?.split('?')[0] || '', 200) || null,
        metadata: sanitizeMetadata(metadata),
      },
    });
    emit('security:event', toSecurityEventDto(row));

    const shouldNotify = notifyAdmins ?? Boolean(catalog.notify);
    if (shouldNotify) {
      const detail = [sourceIp ? `IP ${sourceIp}` : null, actorName ? `tài khoản ${clip(actorName, 60)}` : null]
        .filter(Boolean).join(' · ');
      await createNotification({
        type: level === 'critical' ? 'error' : 'warning',
        category: 'security',
        title: catalog.label,
        message: detail ? `Phát hiện: ${catalog.label.toLowerCase()} (${detail}). Xem chi tiết trong Trung tâm bảo mật.` : `Phát hiện: ${catalog.label.toLowerCase()}. Xem chi tiết trong Trung tâm bảo mật.`,
        audience: 'admin',
        dedupeKey: `security:${type}:${sourceIp || actorId || 'global'}`,
        dedupeWindowMs: NOTIFY_DEDUPE_MS,
        metadata: { eventId: row.id, type },
      });
    }
    return row;
  } catch (error) {
    console.error('[SECURITY EVENT]', error?.message || error);
    return null;
  }
}

/** Fire-and-forget cho đường nóng (middleware) — không bắt caller chờ ghi DB. */
export function reportSecurityEvent(event) {
  void recordSecurityEvent(event);
}

export async function listSecurityEvents({ limit = 50, offset = 0, severity = null, type = null, ip = null, since = null } = {}) {
  const where = {};
  if (severity && SEVERITIES.includes(severity)) where.severity = severity;
  if (type && SECURITY_EVENT_CATALOG[type]) where.type = type;
  if (ip) where.ip = normalizeIp(ip) || '__none__';
  if (since instanceof Date && !Number.isNaN(since.getTime())) where.createdAt = { gte: since };
  const take = Math.min(200, Math.max(1, Number(limit) || 50));
  const skip = Math.max(0, Number(offset) || 0);
  const [total, rows] = await Promise.all([
    prisma.securityEvent.count({ where }),
    prisma.securityEvent.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip }),
  ]);
  return { total, items: rows.map(toSecurityEventDto) };
}

/** Thống kê 24h gần nhất + top IP đáng ngờ cho dashboard bảo mật. */
export async function securitySummary({ now = new Date() } = {}) {
  const since = new Date(now.getTime() - 24 * 3_600_000);
  const [bySeverity, byType, topIps] = await Promise.all([
    prisma.securityEvent.groupBy({ by: ['severity'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.securityEvent.groupBy({ by: ['type'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.securityEvent.groupBy({
      by: ['ip'],
      where: { createdAt: { gte: since }, severity: { in: ['warning', 'critical'] }, ip: { not: null } },
      _count: { _all: true },
      orderBy: { _count: { ip: 'desc' } },
      take: 5,
    }),
  ]);
  const severity = { info: 0, warning: 0, critical: 0 };
  for (const row of bySeverity) severity[row.severity] = row._count._all;
  return {
    windowHours: 24,
    severity,
    byType: byType.map((row) => ({ type: row.type, label: SECURITY_EVENT_CATALOG[row.type]?.label || row.type, count: row._count._all }))
      .sort((a, b) => b.count - a.count),
    topIps: topIps.map((row) => ({ ip: row.ip, count: row._count._all })),
  };
}

export async function purgeSecurityEvents({ retentionDays = 90, now = new Date() } = {}) {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const result = await prisma.securityEvent.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return result.count;
}
