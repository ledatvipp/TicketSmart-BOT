// Quản lý phiên đăng nhập (mỗi refresh token đang hoạt động = một phiên/thiết bị).
import { prisma } from '../../lib/db.js';
import { describeUserAgent } from '../../lib/clientInfo.js';

export function toSessionDto(row, { currentId = null, includeOwner = false, owners = new Map() } = {}) {
  return {
    id: row.id,
    ...(includeOwner ? { discordId: row.discordId, username: owners.get(row.discordId) || null } : {}),
    ip: row.ip,
    device: describeUserAgent(row.userAgent),
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt || row.createdAt,
    expiresAt: row.expiresAt,
    current: Boolean(currentId && row.id === currentId),
  };
}

/** Phiên còn hiệu lực. `discordId` null = tất cả (chỉ dùng cho màn hình ADMIN). */
export async function listActiveSessions({ discordId = null, currentId = null, limit = 200 } = {}) {
  const rows = await prisma.refreshToken.findMany({
    where: { revokedAt: null, expiresAt: { gt: new Date() }, ...(discordId ? { discordId } : {}) },
    orderBy: [{ lastUsedAt: 'desc' }, { createdAt: 'desc' }],
    take: Math.min(500, Math.max(1, limit)),
  });
  const includeOwner = !discordId;
  let owners = new Map();
  if (includeOwner && rows.length) {
    const staff = await prisma.staff.findMany({
      where: { discordId: { in: [...new Set(rows.map((row) => row.discordId))] } },
      select: { discordId: true, username: true },
    });
    owners = new Map(staff.map((item) => [item.discordId, item.username]));
  }
  return rows.map((row) => toSessionDto(row, { currentId, includeOwner, owners }));
}

/**
 * Thu hồi một phiên. Nếu truyền `discordId`, chỉ được thu hồi phiên của chính người đó
 * (chặn IDOR: không thể đoán id để đăng xuất người khác).
 * @returns {Promise<{ id: string, discordId: string } | null>}
 */
export async function revokeSession(id, { discordId = null } = {}) {
  const session = await prisma.refreshToken.findFirst({
    where: { id: String(id || ''), revokedAt: null, ...(discordId ? { discordId } : {}) },
    select: { id: true, discordId: true },
  });
  if (!session) return null;
  const result = await prisma.refreshToken.updateMany({
    where: { id: session.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count === 1 ? session : null;
}

/** Xoá vĩnh viễn token đã hết hạn/thu hồi quá `graceDays` (giữ lại ít ngày để còn phát hiện reuse). */
export async function purgeRefreshTokens({ graceDays = 7, now = new Date() } = {}) {
  const cutoff = new Date(now.getTime() - graceDays * 86_400_000);
  const result = await prisma.refreshToken.deleteMany({
    where: { OR: [{ revokedAt: { lt: cutoff } }, { expiresAt: { lt: cutoff } }] },
  });
  return result.count;
}
