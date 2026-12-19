import { prisma } from '../../lib/db.js';
import { emit, disconnectStaff, getIo } from '../../lib/realtime.js';
import { logAudit } from '../../lib/audit.js';
import { revokeAllRefreshTokens } from '../middleware/auth.js';
import { calculateTicketSLA } from '../../services/slaService.js';
import {
  STAFF_ROLES,
  actorFromRequest,
  mergeWhereWithTicketScope,
  normalizePermissionName,
  safeStaff,
  serializeAllowedOptions,
} from '../security/policy.js';
import {
  ValidationError,
  cleanDiscordId,
  cleanEnum,
  cleanHttpUrl,
  cleanString,
  cleanStringArray,
  parseJsonObject,
} from '../security/validation.js';

function normalizePermissions(value) {
  const parsed = parseJsonObject(value, {});
  const entries = Object.entries(parsed);
  if (entries.length > 80) throw new ValidationError('Không được cấu hình quá 80 permission');
  const normalized = {};
  for (const [rawKey, allowed] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9.*_-]{1,79}$/.test(rawKey)) throw new ValidationError(`Permission không hợp lệ: ${rawKey}`);
    if (typeof allowed !== 'boolean') throw new ValidationError(`Permission ${rawKey} phải là boolean`);
    const key = normalizePermissionName(rawKey);
    if (!key) throw new ValidationError(`Permission không được hỗ trợ: ${rawKey}`);
    normalized[key] = allowed;
  }
  return normalized;
}

async function normalizeAllowedOptions(value, allOptions, tx = prisma) {
  if (value === undefined && allOptions === undefined) return undefined;
  if (allOptions === true) return '';
  const ids = cleanStringArray(value ?? [], { maxItems: 100, maxLength: 128 });
  if (ids.includes('*')) return ''; // backward compatibility for older API clients
  if (ids.length === 0) return serializeAllowedOptions([], { allOptions: false });
  const count = await tx.option.count({ where: { id: { in: ids } } });
  if (count !== ids.length) throw new ValidationError('allowedOptions chứa option không tồn tại');
  return serializeAllowedOptions(ids, { allOptions: false });
}

function staffPayload(staff) {
  return safeStaff(staff);
}

export async function getStaff(_req, res, next) {
  try {
    const staff = await prisma.staff.findMany({ orderBy: [{ role: 'asc' }, { addedAt: 'asc' }] });
    res.json({ success: true, data: staff.map(staffPayload) });
  } catch (error) { next(error); }
}

export async function addStaff(req, res, next) {
  try {
    const actor = actorFromRequest(req);
    const discordId = cleanDiscordId(req.body?.discordId);
    const username = cleanString(req.body?.username, { min: 1, max: 100, allowEmpty: false });
    const avatar = cleanHttpUrl(req.body?.avatar, { allowHttp: false, nullable: true });
    const role = cleanEnum(String(req.body?.role || 'MOD').toUpperCase(), STAFF_ROLES, 'Role');
    const permissions = normalizePermissions(req.body?.permissions);
    const allowedOptions = await normalizeAllowedOptions(req.body?.allowedOptions, req.body?.allOptions);

    const staff = await prisma.$transaction(async (tx) => {
      const existing = await tx.staff.findUnique({ where: { discordId } });
      if (existing) {
        const error = new ValidationError('Staff đã tồn tại', 'STAFF_EXISTS');
        error.statusCode = 409;
        throw error;
      }
      return tx.staff.create({
        data: {
          discordId,
          username,
          avatar,
          role,
          permissions: JSON.stringify(permissions),
          allowedOptions: allowedOptions ?? '',
        },
      });
    });

    await logAudit({ action: 'staff.add', actorId: actor.discordId, actorName: actor.username, actorKind: actor.kind, metadata: { discordId, username, role, allowedOptions: staff.allowedOptions } });
    emit('staff:added', staffPayload(staff));
    res.status(201).json({ success: true, data: staffPayload(staff) });
  } catch (error) { next(error); }
}

/** PATCH /api/staff/:discordId/role — cập nhật role, permission và phạm vi option. */
export async function updateStaffRole(req, res, next) {
  try {
    const actor = actorFromRequest(req);
    const discordId = cleanDiscordId(req.params.discordId);
    const role = req.body?.role === undefined ? undefined : cleanEnum(String(req.body.role).toUpperCase(), STAFF_ROLES, 'Role');
    const permissions = req.body?.permissions === undefined ? undefined : normalizePermissions(req.body.permissions);
    const allowedOptions = await normalizeAllowedOptions(req.body?.allowedOptions, req.body?.allOptions);
    if (role === undefined && permissions === undefined && allowedOptions === undefined) throw new ValidationError('Không có thay đổi nào');
    if (req.authKind !== 'bot' && req.user.discordId === discordId && role && role !== 'ADMIN') {
      throw new ValidationError('Không thể tự giảm role ADMIN của mình');
    }

    const staff = await prisma.$transaction(async (tx) => {
      const existing = await tx.staff.findUnique({ where: { discordId } });
      if (!existing) {
        const error = new ValidationError('Không tìm thấy staff', 'NOT_FOUND');
        error.statusCode = 404;
        throw error;
      }
      if (existing.role === 'ADMIN' && role && role !== 'ADMIN') {
        const admins = await tx.staff.count({ where: { role: 'ADMIN' } });
        if (admins <= 1) throw new ValidationError('Không thể hạ quyền ADMIN cuối cùng');
      }
      const data = {};
      if (role !== undefined) data.role = role;
      if (permissions !== undefined) data.permissions = JSON.stringify(permissions);
      if (allowedOptions !== undefined) data.allowedOptions = allowedOptions;
      return tx.staff.update({ where: { discordId }, data });
    });

    await revokeAllRefreshTokens(discordId);
    disconnectStaff(discordId, 'access_changed');
    await logAudit({
      action: 'staff.access', actorId: actor.discordId, actorName: actor.username, actorKind: actor.kind,
      metadata: { discordId, role: staff.role, permissions: JSON.parse(staff.permissions || '{}'), allowedOptions: staff.allowedOptions },
    });
    emit('staff:updated', staffPayload(staff));
    res.json({ success: true, data: staffPayload(staff) });
  } catch (error) { next(error); }
}

export async function getStaffInfo(req, res, next) {
  try {
    const discordId = cleanDiscordId(req.params.discordId);
    const staff = await prisma.staff.findUnique({ where: { discordId } });
    if (!staff) return res.status(404).json({ success: false, message: 'Không tìm thấy staff' });
    const scope = mergeWhereWithTicketScope({ claimerId: discordId }, req.user);
    const [claimed, closed] = await Promise.all([
      prisma.ticket.count({ where: scope }),
      prisma.ticket.count({ where: mergeWhereWithTicketScope({ claimerId: discordId, status: 'closed' }, req.user) }),
    ]);
    res.json({ success: true, data: { ...staffPayload(staff), stats: { claimed, closed } } });
  } catch (error) { next(error); }
}

export async function deleteStaff(req, res, next) {
  try {
    const actor = actorFromRequest(req);
    const discordId = cleanDiscordId(req.params.discordId);
    if (req.authKind !== 'bot' && req.user.discordId === discordId) throw new ValidationError('Không thể xóa chính mình');

    const existing = await prisma.$transaction(async (tx) => {
      const row = await tx.staff.findUnique({ where: { discordId } });
      if (!row) {
        const error = new ValidationError('Không tìm thấy staff', 'NOT_FOUND');
        error.statusCode = 404;
        throw error;
      }
      if (row.role === 'ADMIN') {
        const admins = await tx.staff.count({ where: { role: 'ADMIN' } });
        if (admins <= 1) throw new ValidationError('Không thể xóa ADMIN cuối cùng');
      }
      await tx.refreshToken.deleteMany({ where: { discordId } });
      await tx.staff.delete({ where: { discordId } });
      return row;
    });

    disconnectStaff(discordId, 'staff_removed');
    await logAudit({ action: 'staff.remove', actorId: actor.discordId, actorName: actor.username, actorKind: actor.kind, metadata: { discordId, username: existing.username } });
    emit('staff:removed', { discordId });
    res.json({ success: true, message: 'Đã xóa staff' });
  } catch (error) { next(error); }
}

export async function getLeaderboard(req, res, next) {
  try {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const where = mergeWhereWithTicketScope({
      status: { in: ['claimed', 'closed'] },
      claimedAt: { gte: startOfMonth, lt: endOfMonth },
      claimerId: { not: null },
    }, req.user);
    const claimedTickets = await prisma.ticket.groupBy({
      by: ['claimerId', 'claimerName'], where, _count: { id: true }, orderBy: { _count: { id: 'desc' } },
    });
    const staffList = await prisma.staff.findMany({ where: { discordId: { in: claimedTickets.map((row) => row.claimerId).filter(Boolean) } } });
    const staffMap = Object.fromEntries(staffList.map((row) => [row.discordId, row]));
    const leaderboard = claimedTickets.map((entry, index) => ({
      rank: index + 1,
      discordId: entry.claimerId,
      username: entry.claimerName || staffMap[entry.claimerId]?.username || 'Unknown',
      avatar: staffMap[entry.claimerId]?.avatar || null,
      role: staffMap[entry.claimerId]?.role || 'MOD',
      ticketsClaimed: entry._count.id,
    }));
    res.json({ success: true, data: { leaderboard, period: { start: startOfMonth.toISOString(), end: endOfMonth.toISOString(), month: now.getMonth() + 1, year: now.getFullYear() } } });
  } catch (error) { next(error); }
}

export async function getStaffMetrics(req, res, next) {
  try {
    const range = String(req.query.range || '30d').toLowerCase();
    const guildId = req.query.guildId ? cleanString(req.query.guildId, { max: 64 }) : undefined;

    let since = null;
    const now = new Date();
    if (range === '7d') {
      since = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
    } else if (range === '90d') {
      since = new Date(now.getTime() - 90 * 24 * 60 * 60_000);
    } else if (range === 'all') {
      since = null;
    } else {
      // default 30d
      since = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
    }

    const targetGuildId = guildId || process.env.GUILD_ID;
    const [staffMembers, config] = await Promise.all([
      prisma.staff.findMany({ orderBy: [{ role: 'asc' }, { addedAt: 'asc' }] }),
      targetGuildId
        ? prisma.guildConfig.findUnique({ where: { guildId: targetGuildId } }).catch(() => null)
            .then((cfg) => cfg ?? prisma.guildConfig.findFirst().catch(() => null))
        : prisma.guildConfig.findFirst().catch(() => null),
    ]);

    const staffDiscordIds = staffMembers.map((s) => s.discordId).filter(Boolean);
    if (staffDiscordIds.length === 0) {
      return res.json({ success: true, data: [] });
    }

    // Single query batching (NBP-05-01) for all tickets belonging to all staff
    const ticketWhere = {
      claimerId: { in: staffDiscordIds },
      OR: [
        { status: { in: ['open', 'claimed'] } },
        { status: 'closed', ...(since ? { closedAt: { gte: since } } : {}) },
      ],
    };

    const tickets = await prisma.ticket.findMany({
      where: mergeWhereWithTicketScope(ticketWhere, req.user),
      take: 20_000,
      orderBy: { openedAt: 'desc' },
      include: {
        option: {
          select: {
            id: true,
            slaResponseMinutes: true,
            slaResolutionMinutes: true,
          },
        },
      },
    });

    // In-memory grouping O(N)
    const ticketsByStaff = new Map();
    for (const ticket of tickets) {
      if (!ticket.claimerId) continue;
      if (!ticketsByStaff.has(ticket.claimerId)) {
        ticketsByStaff.set(ticket.claimerId, []);
      }
      ticketsByStaff.get(ticket.claimerId).push(ticket);
    }

    let io = null;
    try {
      io = getIo();
    } catch (_) {}

    const metrics = staffMembers.map((s) => {
      const staffTickets = ticketsByStaff.get(s.discordId) || [];
      const activeTickets = staffTickets.filter((t) => t.status === 'open' || t.status === 'claimed').length;
      const closedTickets = staffTickets.filter((t) => t.status === 'closed').length;

      const responseTimes = [];
      const resolutionTimes = [];
      let compliantCount = 0;

      for (const ticket of staffTickets) {
        const sla = calculateTicketSLA(ticket, ticket.option, config);
        if (!sla.isBreached) compliantCount += 1;

        if (ticket.firstResponseAt && ticket.openedAt) {
          const frMs = new Date(ticket.firstResponseAt).getTime();
          const opMs = new Date(ticket.openedAt).getTime();
          if (Number.isFinite(frMs) && Number.isFinite(opMs)) {
            const diff = (frMs - opMs) / 60_000;
            if (diff >= 0 && Number.isFinite(diff)) responseTimes.push(diff);
          }
        }

        if (ticket.closedAt && ticket.openedAt) {
          const clMs = new Date(ticket.closedAt).getTime();
          const opMs = new Date(ticket.openedAt).getTime();
          if (Number.isFinite(clMs) && Number.isFinite(opMs)) {
            const diff = (clMs - opMs) / 60_000;
            if (diff >= 0 && Number.isFinite(diff)) resolutionTimes.push(diff);
          }
        }
      }

      const rawAvgResp = responseTimes.length > 0
        ? Math.round(responseTimes.reduce((acc, v) => acc + v, 0) / responseTimes.length)
        : 0;

      const rawAvgRes = resolutionTimes.length > 0
        ? Math.round(resolutionTimes.reduce((acc, v) => acc + v, 0) / resolutionTimes.length)
        : 0;

      const avgResponseTimeMinutes = Number.isFinite(rawAvgResp) ? rawAvgResp : 0;
      const avgResolutionTimeMinutes = Number.isFinite(rawAvgRes) ? rawAvgRes : 0;

      const slaComplianceRate = staffTickets.length > 0
        ? Math.round((compliantCount / staffTickets.length) * 1000) / 10
        : 100;

      const isOnline = Boolean(io?.sockets?.adapter?.rooms?.get(`staff:${s.discordId}`)?.size > 0);
      let shiftStatus = 'offline';
      if (isOnline) {
        shiftStatus = activeTickets >= 5 ? 'busy' : 'active';
      } else if (activeTickets > 0) {
        shiftStatus = 'busy';
      } else {
        shiftStatus = 'offline';
      }

      return {
        staffId: s.id,
        discordId: s.discordId,
        displayName: s.username,
        role: s.role,
        activeTickets,
        closedTickets,
        avgResponseTimeMinutes,
        avgResolutionTimeMinutes,
        slaComplianceRate,
        shiftStatus,
      };
    });

    res.json({ success: true, data: metrics });
  } catch (error) { next(error); }
}

