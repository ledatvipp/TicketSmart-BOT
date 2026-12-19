import { prisma } from '../lib/db.js';
import { performSystemAudit, diagnoseSingleTicket } from './system-diagnostics.js';
import { getFullDatabaseOverview, getTableSampleData } from './database-inspector.js';
import { hasPermission, mergeWhereWithTicketScope } from '../api/security/policyCore.js';
import { redactLearningText } from '../smartlearn/resolvedTicketLearning.js';
import { boundedText, compactContextJson } from './assistance-budget.js';

const guildLiveCache = new Map();
const GUILD_LIVE_TTL_MS = 20_000;

export function contextIntent(prompt = '') {
  const text = String(prompt);
  const match = text.match(/(?:\bticket\s*#?\s*|#\s*)(\d{1,7})\b/i);
  if (match) return { type: 'TICKET_SPECIFIC', ticketNum: Number(match[1]) };
  if (/rating|feedback|hài lòng|\bsao\b|đánh giá dịch vụ|đánh giá của người/i.test(text)) return { type: 'RATINGS_REVIEW' };
  if (/chẩn đoán|chuẩn đoán|sức khỏe|tồn đọng|sla/i.test(text)) return { type: 'SYSTEM_HEALTH' };
  if (/data\.db|database|cơ sở dữ liệu|dung lượng|schema|\bbảng\b|\btable\b|guildconfig|auditlog/i.test(text)) return { type: 'DATABASE_INSPECT' };
  if (/chẩn đoán|chuẩn đoán|sức khỏe|tồn đọng|vấn đề|sự cố|sla|rủi ro|quá tải|spam|báo cáo/i.test(text)) return { type: 'SYSTEM_HEALTH' };
  if (/các ticket|danh sách.*ticket|ticket.*gần đây|ticket.*mới nhất|nhiều ticket|\d+\s*ticket/i.test(text)) return { type: 'TICKETS_RECENT' };
  if (
    /guild|server|máy chủ|discord|role|roles|vai trò|admin|quản trị|staff|nhân sự|thành viên|member|người chơi.*role|danh sách.*người|ai có|ai là|chủ server|owner|kênh|channel|bot|env|cấu hình|config|cụm|cluster|changelog|update|moderation|anti|livechat|war|họp|meeting|model/i.test(
      text
    )
  ) {
    return { type: 'DISCORD_GUILD_LIVE' };
  }
  return { type: 'MICRO_SYSTEM_BADGE' };
}

async function fetchLiveGuildAndEnvContext({ guildId, db = prisma } = {}) {
  const effectiveGuildId = String(guildId || process.env.GUILD_ID || '').trim();
  const cached = guildLiveCache.get(effectiveGuildId || 'default');
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const envSummary = {
    botConfigured: Boolean(process.env.BOT_TOKEN),
    aiProvider: 'openrouter',
    openRouterModel: process.env.OPENROUTER_MODEL || 'anthropic/claude-haiku-5.5',
    miniMaxModel: process.env.MINIMAX_MODEL || 'MiniMax-M3.1-Flash',
    aiAdminOnly: true,
    embeddingModel: process.env.OPENROUTER_EMBEDDING_MODEL || 'openai/text-embedding-3-small',
    port: process.env.PORT || '30023',
    allowedHosts: process.env.ALLOWED_HOSTS || 'localhost',
  };

  let dbSummary = {};
  try {
    const [guildCfg, staffRows, clusters, openTickets, totalTickets, draftChangelogs, pendingSuggestions, aiUsageRows] = await Promise.all([
      effectiveGuildId && db.guildConfig?.findUnique
        ? db.guildConfig.findUnique({ where: { guildId: effectiveGuildId } }).catch(() => null)
        : null,
      db.staff?.findMany ? db.staff.findMany({ select: { username: true, role: true, discordTag: true } }).catch(() => []) : [],
      db.cluster?.findMany ? db.cluster.findMany({ select: { key: true, name: true, mode: true } }).catch(() => []) : [],
      db.ticket?.count ? db.ticket.count({ where: { status: { in: ['open', 'claimed'] } } }).catch(() => 0) : 0,
      db.ticket?.count ? db.ticket.count().catch(() => 0) : 0,
      db.changelog?.count ? db.changelog.count({ where: { status: 'DRAFT' } }).catch(() => 0) : 0,
      db.suggestion?.count ? db.suggestion.count({ where: { status: 'PENDING' } }).catch(() => 0) : 0,
      db.aiUsageCounter?.findMany
        ? db.aiUsageCounter.findMany({
            ...(effectiveGuildId ? { where: { guildId: effectiveGuildId } } : {}),
            take: 25,
            orderBy: { requests: 'desc' },
            select: { provider: true, model: true, purpose: true, requests: true, failures: true },
          }).catch(() => [])
        : [],
    ]);

    if (guildCfg?.openRouterModel) envSummary.openRouterModel = guildCfg.openRouterModel;
    if (guildCfg?.miniMaxModel) envSummary.miniMaxModel = guildCfg.miniMaxModel;
    if (guildCfg?.aiProvider) envSummary.aiProvider = guildCfg.aiProvider;
    if (typeof guildCfg?.aiAdminOnly === 'boolean') envSummary.aiAdminOnly = guildCfg.aiAdminOnly;

    const aiUsageByProvider = {};
    for (const row of Array.isArray(aiUsageRows) ? aiUsageRows : []) {
      const p = String(row.provider || 'unknown');
      if (!aiUsageByProvider[p]) aiUsageByProvider[p] = { requests: 0, failures: 0 };
      aiUsageByProvider[p].requests += Number(row.requests) || 0;
      aiUsageByProvider[p].failures += Number(row.failures) || 0;
    }

    dbSummary = {
      staffAccountsInDb: (staffRows || []).map((s) => `${s.username} (Quyền DB: ${s.role})`),
      clusters: (clusters || []).map((c) => `${c.name} [${c.key}]`),
      tickets: { openOrClaimed: openTickets, total: totalTickets },
      draftChangelogs,
      pendingSuggestions,
      slaConfig: guildCfg
        ? {
            urgentMinutes: guildCfg.slaUrgentMinutes,
            highMinutes: guildCfg.slaHighMinutes,
            normalMinutes: guildCfg.slaNormalMinutes,
            resolutionMinutes: guildCfg.slaResolutionMinutes,
          }
        : null,
      aiUsageByProvider,
    };
  } catch {}

  let discordGuildLive = { available: false, reason: 'Chưa cấu hình BOT_TOKEN hoặc GUILD_ID' };

  if (process.env.BOT_TOKEN && /^\d{15,22}$/.test(effectiveGuildId)) {
    try {
      const headers = { Authorization: `Bot ${process.env.BOT_TOKEN}` };
      const [guildRes, rolesRes, membersRes, channelsRes] = await Promise.all([
        fetch(`https://discord.com/api/v10/guilds/${effectiveGuildId}`, { headers })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetch(`https://discord.com/api/v10/guilds/${effectiveGuildId}/roles`, { headers })
          .then((r) => (r.ok ? r.json() : []))
          .catch(() => []),
        fetch(`https://discord.com/api/v10/guilds/${effectiveGuildId}/members?limit=1000`, { headers })
          .then((r) => (r.ok ? r.json() : []))
          .catch(() => []),
        fetch(`https://discord.com/api/v10/guilds/${effectiveGuildId}/channels`, { headers })
          .then((r) => (r.ok ? r.json() : []))
          .catch(() => []),
      ]);

      const roleMap = new Map();
      const adminRoleIds = new Set();
      const sortedRoles = Array.isArray(rolesRes)
        ? [...rolesRes].sort((a, b) => (b.position || 0) - (a.position || 0))
        : [];

      for (const r of sortedRoles) {
        const rid = String(r.id);
        const rName = String(r.name || '');
        roleMap.set(rid, rName);
        try {
          const perms = BigInt(r.permissions || '0');
          if ((perms & 0x8n) === 0x8n || /\b(admin|administrator|owner|quản trị)\b/i.test(rName)) {
            adminRoleIds.add(rid);
          }
        } catch {}
      }

      const ownerId = guildRes?.owner_id ? String(guildRes.owner_id) : null;
      let ownerDisplay = 'Không rõ';
      const adminMembers = [];
      const specialRoleMembers = new Map();
      let caConCount = 0;
      const caConSample = [];
      const botMembersList = [];
      const roleMemberCounts = new Map();

      if (Array.isArray(membersRes)) {
        for (const m of membersRes) {
          const u = m?.user;
          if (!u) continue;
          const uid = String(u.id || '');
          const username = u.username || 'user';
          const displayName = m.nick || u.global_name || username;
          const memberRoleIds = Array.isArray(m.roles) ? m.roles.map(String) : [];
          const memberRoleNames = memberRoleIds
            .map((rid) => roleMap.get(rid))
            .filter((name) => Boolean(name && name.trim()));

          for (const rName of memberRoleNames) {
            roleMemberCounts.set(rName, (roleMemberCounts.get(rName) || 0) + 1);
          }

          const isOwner = Boolean(ownerId && uid === ownerId);
          if (isOwner) {
            ownerDisplay = `${displayName} (@${username})`;
          }

          if (u.bot) {
            botMembersList.push(`${displayName} (@${username}) [Roles: ${memberRoleNames.join(', ') || 'Bot'}]`);
            continue;
          }

          const hasAdminRole = isOwner || memberRoleIds.some((rid) => adminRoleIds.has(rid));
          if (hasAdminRole) {
            adminMembers.push({
              displayName,
              username: `@${username}`,
              isGuildOwner: isOwner,
              roles: memberRoleNames,
            });
          }

          const nonDefaultRoles = memberRoleNames.filter((n) => !/^cá con$/i.test(n.trim()));
          if (nonDefaultRoles.length > 0) {
            for (const rName of nonDefaultRoles) {
              if (!specialRoleMembers.has(rName)) specialRoleMembers.set(rName, []);
              specialRoleMembers.get(rName).push(`${displayName} (@${username})`);
            }
          } else {
            caConCount += 1;
            if (caConSample.length < 15) {
              caConSample.push(`${displayName} (@${username})`);
            }
          }
        }
      }

      const rolesSummary = sortedRoles
        .filter((r) => r.name && r.name !== '@everyone')
        .map((r) => {
          const isAdmin = adminRoleIds.has(String(r.id));
          const count = roleMemberCounts.get(r.name) || 0;
          return `${r.name} (${count} thành viên${isAdmin ? ', Role Admin/Owner' : ''})`;
        });

      const textChannels = Array.isArray(channelsRes)
        ? channelsRes
            .filter((c) => c.type === 0 || c.type === 5)
            .slice(0, 30)
            .map((c) => `#${c.name}`)
        : [];
      const voiceChannels = Array.isArray(channelsRes)
        ? channelsRes
            .filter((c) => c.type === 2)
            .slice(0, 15)
            .map((c) => `🔊 ${c.name}`)
        : [];

      const membersBySpecialRole = {};
      for (const [rName, list] of specialRoleMembers.entries()) {
        membersBySpecialRole[rName] = list;
      }

      const totalFetched = Array.isArray(membersRes) ? membersRes.length : 0;
      discordGuildLive = {
        available: true,
        guildName: guildRes?.name || 'Discord Server',
        guildOwner: ownerDisplay,
        totalMembersFetched: totalFetched,
        humanCount: totalFetched - botMembersList.length,
        botCount: botMembersList.length,
        adminAndOwnerMembers: adminMembers,
        membersByRoleExcludingDefault: membersBySpecialRole,
        defaultRoleCaConSummary: `${caConCount} thành viên chỉ có role Cá Con (Mẫu: ${caConSample.join(', ')})`,
        rolesInGuild: rolesSummary,
        botsInGuild: botMembersList,
        textChannels,
        voiceChannels,
      };
    } catch (err) {
      discordGuildLive = { available: false, reason: `Lỗi truy vấn Discord API: ${err.message}` };
    }
  }

  const snapshot = {
    envAndAiRuntime: envSummary,
    discordGuildLive,
    databaseSummary: dbSummary,
  };

  guildLiveCache.set(effectiveGuildId || 'default', {
    data: snapshot,
    expiresAt: Date.now() + GUILD_LIVE_TTL_MS,
  });

  return snapshot;
}

export async function getSystemLiveContextDetails({ prompt = '', user, guildId, db = prisma } = {}) {
  const intent = contextIntent(prompt);
  // Giữ tương thích tuyệt đối với unit test truyền user=null và không có guildId
  if (intent.type === 'MICRO_SYSTEM_BADGE' && (!user || !guildId)) {
    return { context: '', contextType: intent.type, contextBytes: 0, estimatedTokensUsed: 0 };
  }
  if (!hasPermission(user, 'ticket.view') || !hasPermission(user, 'ticket.viewInternal')) {
    throw Object.assign(new Error('Cần quyền xem ticket và nội dung nội bộ để phân tích dữ liệu'), { statusCode: 403 });
  }
  let data;
  let effectiveType = intent.type;
  const options = { user, guildId, db };
  if (intent.type === 'TICKET_SPECIFIC') {
    const ticket = await diagnoseSingleTicket(intent.ticketNum, options);
    data = ticket ? {
      ticketNum: ticket.ticketNum, status: ticket.status, priority: ticket.priority,
      type: ticket.type, clusterKey: ticket.clusterKey, slaBreached: ticket.slaBreached,
      sampledMessages: ticket.messages.length, sampleLimit: 30,
      messages: ticket.messages.slice(-12).map(m => ({ sender: m.isBot ? 'bot' : m.authorId === ticket.creatorId ? 'người tạo' : 'người tham gia', at: m.timestamp, text: boundedText(redactLearningText(m.content, 450), 280) })),
      history: ticket.playerHistory.recentTickets,
    } : { ticketNum: intent.ticketNum, available: false };
  } else if (intent.type === 'SYSTEM_HEALTH') {
    const [audit, liveGuild] = await Promise.all([
      performSystemAudit(options),
      fetchLiveGuildAndEnvContext({ guildId, db }),
    ]);
    data = {
      stats: audit.stats,
      issues: audit.issues,
      recommendations: audit.recommendations,
      oldestUnclaimed: audit.criticalTickets.map(t => ({ ticketNum: t.ticketNum, priority: t.priority, daysOld: t.daysOld, slaBreached: t.isSlaBreached })),
      discordGuildLive: liveGuild.discordGuildLive,
      envAndAiRuntime: liveGuild.envAndAiRuntime,
    };
  } else if (intent.type === 'DATABASE_INSPECT') {
    const overview = await getFullDatabaseOverview(options);
    data = { tables: overview.tables, config: overview.configSnapshot, scope: 'Chỉ các bảng nghiệp vụ được cho phép trong phạm vi quyền hiện tại' };
    const table = ['Ticket', 'Message', 'Rating', 'Cluster', 'Option', 'GuildConfig', 'AuditLog'].find(name => new RegExp(`\\b${name}\\b`, 'i').test(prompt));
    if (table) data.sample = await getTableSampleData(table, 2, options);
  } else if (intent.type === 'RATINGS_REVIEW') {
    const where = { ticket: { is: mergeWhereWithTicketScope({}, user) } };
    const [aggregate, recent] = await Promise.all([
      db.rating.aggregate({ where, _avg: { score: true }, _count: { score: true } }),
      db.rating.findMany({ where, take: 5, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { score: true, comment: true, ticket: { select: { ticketNum: true } } } }),
    ]);
    data = { count: aggregate._count.score, average: aggregate._avg.score, recent: recent.map(row => ({ score: row.score, ticketNum: row.ticket.ticketNum, comment: redactLearningText(row.comment, 200) })) };
  } else if (intent.type === 'TICKETS_RECENT') {
    data = await db.ticket.findMany({ where: mergeWhereWithTicketScope({}, user), take: 5, orderBy: [{ openedAt: 'desc' }, { id: 'desc' }], select: { ticketNum: true, type: true, status: true, priority: true, openedAt: true, slaBreachedAt: true } });
  } else {
    effectiveType = 'DISCORD_GUILD_LIVE';
    data = await fetchLiveGuildAndEnvContext({ guildId, db });
  }
  const context = compactContextJson({ source: 'dữ liệu trực tiếp từ Discord Guild, .env và Database hiện tại', type: effectiveType, data });
  return { context, contextType: effectiveType, contextBytes: Buffer.byteLength(context), estimatedTokensUsed: Math.ceil(Buffer.byteLength(context) / 3) };
}

export async function getSystemLiveContext(options = {}) {
  return (await getSystemLiveContextDetails(options)).context;
}
