import { AuditLogEvent, EmbedBuilder } from 'discord.js';
import logger from '../utils/logger.js';

export const DEFAULT_ROLE_NOTIFY_USER_ID = '1207847957508915291';
export const DEFAULT_ELEVATED_ROLE_NOTIFY_USER_IDS = Object.freeze(['478386520076582914']);

function parseDiscordIdList(raw, fallback = []) {
  const parsed = String(raw || '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => /^\d{15,25}$/.test(id));
  return parsed.length > 0 ? parsed : [...fallback];
}

/**
 * Xác định danh sách Discord ID nhận thông báo theo mức độ role được cấp.
 * - Nhóm thường/Donator: gửi cho người nhận mặc định (1207847957508915291).
 * - Nhóm role cao (priority >= 2: Admin, Owner, Dev, Mod, Support, Police, Helper, Staff...):
 *   gửi thêm cho danh sách quản trị cấp cao (478386520076582914).
 */
export function resolveRoleNotifyRecipients(matchedRoles = [], env = process.env) {
  const baseIds = parseDiscordIdList(
    env?.ROLE_AUDIT_NOTIFY_USER_IDS || env?.ROLE_AUDIT_NOTIFY_USER_ID,
    [DEFAULT_ROLE_NOTIFY_USER_ID],
  );
  const hasElevatedRole = matchedRoles.some((r) => Number(r?.priority || 0) >= 2);
  if (!hasElevatedRole) {
    return [...new Set(baseIds)];
  }
  const elevatedIds = parseDiscordIdList(
    env?.ELEVATED_ROLE_AUDIT_NOTIFY_USER_IDS,
    DEFAULT_ELEVATED_ROLE_NOTIFY_USER_IDS,
  );
  return [...new Set([...baseIds, ...elevatedIds])];
}

const DEDUPE_TTL_MS = 15_000;
const AUDIT_WINDOW_MS = 10_000;
const recentNotifications = new Map();

export const WATCHED_ROLE_MAP = new Map([
  // Quản trị / Điều hành
  ['1407756571966177500', { category: 'Quản trị (Owner)', color: 0xffa8a5, priority: 4 }],
  ['1390328557066256464', { category: 'Quản trị (Admin)', color: 0xaa3b3b, priority: 4 }],
  ['1479662812455239791', { category: 'Kỹ thuật (Dev)', color: 0x8baabd, priority: 3 }],
  ['1581972253514670130', { category: 'Điều hành (Mod)', color: 0xe67e22, priority: 3 }],
  ['1390328557040828577', { category: 'Quản trị Ticket', color: 0xaa3b3b, priority: 3 }],

  // Staff / Hỗ trợ / Cảnh sát
  ['1424402088221212853', { category: 'Staff (Support)', color: 0x94d7ff, priority: 2 }],
  ['1393133150221107210', { category: 'Staff (Thư ký)', color: 0x9b8666, priority: 2 }],
  ['1395054439974436898', { category: 'Staff (Police)', color: 0x5d9ae6, priority: 2 }],
  ['1394968172003725395', { category: 'Staff (Helper)', color: 0x826bc2, priority: 2 }],
  ['1390328557040828578', { category: 'Staff Ticket', color: 0x94d7ff, priority: 2 }],
  ['1390355950438977577', { category: 'Staff Ticket', color: 0x94d7ff, priority: 2 }],

  // Donator / Ủng hộ
  ['1391105199766114324', { category: 'Donator (Đại gia)', color: 0xf59847, priority: 1 }],
  ['1494364140376948899', { category: 'Donator (Membership)', color: 0xf1c40f, priority: 1 }],
  ['1390963723736186960', { category: 'Donator (Server Booster)', color: 0xa9c9ff, priority: 1 }],
]);

const NAME_RULES = [
  {
    re: /\b(owner|admin|administrator|quan tri|quan ly|giam doc)\b/i,
    category: 'Quản trị (Admin)',
    color: 0xaa3b3b,
    priority: 4,
  },
  {
    re: /\b(mod|moderator|smod|tmod|dev|developer)\b/i,
    category: 'Điều hành (Mod)',
    color: 0xe67e22,
    priority: 3,
  },
  {
    re: /\b(staff|helper|police|support|thu ky|quan su|tuyen dung)\b/i,
    category: 'Staff / Hỗ trợ',
    color: 0x5d9ae6,
    priority: 2,
  },
  {
    re: /\b(donator|donate|vip|mvp|dai gia|membership|ung ho|booster)\b/i,
    category: 'Donator / Ủng hộ',
    color: 0xf59847,
    priority: 1,
  },
];

function foldRoleName(name = '') {
  return String(name || '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Phân loại một Discord Role xem có thuộc nhóm cần thông báo (Admin, Mod, Helper, Police, Staff, Donator...) hay không.
 */
export function classifyWatchedRole(role) {
  if (!role?.id) return null;
  const known = WATCHED_ROLE_MAP.get(String(role.id));
  if (known) {
    return {
      id: String(role.id),
      name: String(role.name || role.id),
      ...known,
    };
  }

  // Không báo các role tự quản lý của bot tích hợp (trừ Boost đã khai báo ID ở trên)
  if (role.managed) return null;

  const folded = foldRoleName(role.name);
  if (!folded) return null;

  for (const rule of NAME_RULES) {
    if (rule.re.test(folded)) {
      return {
        id: String(role.id),
        name: String(role.name || role.id),
        category: rule.category,
        color: rule.color,
        priority: rule.priority,
      };
    }
  }

  return null;
}

/**
 * Lọc danh sách role mới được thêm thuộc nhóm cần giám sát.
 */
export function findWatchedAddedRoles(guild, addedRoleIds = []) {
  const matched = [];
  for (const roleId of addedRoleIds) {
    const role = guild?.roles?.cache?.get?.(roleId);
    const info = classifyWatchedRole(role || { id: roleId, name: '' });
    if (info) matched.push(info);
  }
  return matched.sort((a, b) => b.priority - a.priority);
}

export function buildRoleGrantedEmbed({ guild, member, matchedRoles = [], executorId = null }) {
  const top = matchedRoles[0] || { category: 'Role quan trọng', color: 0x5d9ae6 };
  const userId = String(member?.id || member?.user?.id || '');
  const username = member?.user?.username || member?.displayName || userId;
  const avatarUrl = typeof member?.user?.displayAvatarURL === 'function'
    ? member.user.displayAvatarURL({ size: 256 })
    : null;

  const roleLines = matchedRoles.map((r) => `• <@&${r.id}> (\`${r.name}\`) — *${r.category}*`).join('\n');
  const unixNow = Math.floor(Date.now() / 1000);

  const embed = new EmbedBuilder()
    .setColor(top.color)
    .setTitle('🔔 Thông báo cấp Role Quan Trọng')
    .setDescription(
      `Thành viên <@${userId}> (\`${username}\`) vừa được cấp vai trò thuộc nhóm theo dõi tại **${guild?.name || 'IS7MC NETWORK'}**.`,
    )
    .addFields(
      {
        name: '👤 Thành viên',
        value: `<@${userId}>\nID: \`${userId}\``,
        inline: true,
      },
      {
        name: '🛡️ Người thực hiện',
        value: executorId ? `<@${executorId}>\nID: \`${executorId}\`` : 'Hệ thống / Tự động',
        inline: true,
      },
      {
        name: '⏰ Thời gian',
        value: `<t:${unixNow}:F>`,
        inline: true,
      },
      {
        name: '🏷️ Vai trò vừa được thêm',
        value: roleLines.slice(0, 1024),
        inline: false,
      },
    )
    .setFooter({ text: 'IS7MC NETWORK • Giám sát phân quyền Role' })
    .setTimestamp();

  if (avatarUrl) {
    embed.setThumbnail(avatarUrl);
  }

  return embed;
}

async function resolveRoleGrantExecutor(guild, targetUserId, addedRoleIds = []) {
  try {
    if (!guild?.fetchAuditLogs) return null;
    // Đợi nhẹ để Discord ghi nhận xong audit log entry cho MemberRoleUpdate
    await new Promise((resolve) => setTimeout(resolve, 650));
    const logs = await guild.fetchAuditLogs({
      type: AuditLogEvent.MemberRoleUpdate,
      limit: 6,
    }).catch(() => null);
    if (!logs?.entries) return null;

    const now = Date.now();
    const addedSet = new Set(addedRoleIds.map(String));
    for (const entry of logs.entries.values()) {
      if (String(entry.targetId || entry.target?.id || '') !== String(targetUserId)) continue;
      if (now - entry.createdTimestamp > AUDIT_WINDOW_MS) continue;
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      const addedEntries = changes.filter((c) => c.key === '$add').flatMap((c) => c.new || []);
      if (addedEntries.length === 0 || addedEntries.some((r) => addedSet.has(String(r.id)))) {
        return entry.executorId || entry.executor?.id || null;
      }
    }
  } catch {}
  return null;
}

function shouldDedupe(guildId, userId, matchedRoles) {
  const now = Date.now();
  if (recentNotifications.size > 200) {
    for (const [k, ts] of recentNotifications.entries()) {
      if (now - ts > DEDUPE_TTL_MS) recentNotifications.delete(k);
    }
  }
  const key = `${guildId}:${userId}:${matchedRoles.map((r) => r.id).sort().join(',')}`;
  const prev = recentNotifications.get(key) || 0;
  if (now - prev < DEDUPE_TTL_MS) return true;
  recentNotifications.set(key, now);
  return false;
}

/**
 * Gửi DM thông báo cho quản trị viên khi có thành viên được cấp các role Admin/Mod/Helper/Police/Staff/Donator...
 */
export async function handleImportantRoleGranted(before, after, addedRoleIds = []) {
  try {
    if (!after?.guild || !after?.id || after.user?.bot) return;
    if (!Array.isArray(addedRoleIds) || addedRoleIds.length === 0) return;

    const matchedRoles = findWatchedAddedRoles(after.guild, addedRoleIds);
    if (matchedRoles.length === 0) return;
    if (shouldDedupe(after.guild.id, after.id, matchedRoles)) return;

    const recipients = resolveRoleNotifyRecipients(matchedRoles);
    if (recipients.length === 0) return;

    const executorId = await resolveRoleGrantExecutor(after.guild, after.id, addedRoleIds);
    const embed = buildRoleGrantedEmbed({
      guild: after.guild,
      member: after,
      matchedRoles,
      executorId,
    });

    const roleSummary = matchedRoles.map((r) => r.name).join(', ');
    for (const notifyUserId of recipients) {
      try {
        const recipient = await after.client.users.fetch(notifyUserId).catch(() => null);
        if (!recipient) {
          logger.warn(`[RoleAudit] Không tìm thấy user nhận thông báo ${notifyUserId}`);
          continue;
        }
        await recipient.send({ embeds: [embed] });
        logger.info(
          `[RoleAudit] Đã gửi DM thông báo tới ${notifyUserId}: user=${after.id} nhận role [${roleSummary}]`,
        );
      } catch (dmError) {
        logger.warn(`[RoleAudit] Không thể gửi DM tới ${notifyUserId}: ${dmError.message}`);
      }
    }
  } catch (error) {
    logger.warn(`[RoleAudit] Không thể gửi DM thông báo cấp role: ${error.message}`);
  }
}
