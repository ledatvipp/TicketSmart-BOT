// ============================================================================
// Guild Backup & Restore Service
// Sao lưu, so sánh (Diff) và khôi phục cấu trúc Discord Server (Roles,
// Categories, Channels, Permission Overwrites) qua Discord REST API v10.
// Tự động bảo vệ kênh Ticket đang mở và trả về bảng ánh xạ ID (oldId -> newId).
// ============================================================================

const DISCORD_API_BASE = 'https://discord.com/api/v10';

// Discord Channel Types
export const CHANNEL_TYPES = Object.freeze({
  GUILD_TEXT: 0,
  GUILD_VOICE: 2,
  GUILD_CATEGORY: 4,
  GUILD_ANNOUNCEMENT: 5,
  GUILD_STAGE_VOICE: 13,
  GUILD_FORUM: 15,
});

const SUPPORTED_CHANNEL_TYPES = new Set([0, 2, 4, 5, 13, 15]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getBotToken() {
  const token = String(process.env.BOT_TOKEN || '').trim();
  if (!token) throw new Error('BOT_TOKEN chưa được cấu hình');
  return token;
}

/**
 * Gọi Discord REST API v10 với cơ chế tự động chờ khi gặp 429 Rate Limit.
 */
export async function discordRestRequest(method, path, { body = undefined, reason = undefined, token = null, fetcher = fetch } = {}) {
  const botToken = token || getBotToken();
  const headers = {
    Authorization: `Bot ${botToken}`,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (reason) headers['X-Audit-Log-Reason'] = encodeURIComponent(String(reason).slice(0, 450));

  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetcher(`${DISCORD_API_BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status === 429) {
      let retryMs = 1500;
      try {
        const data = await res.json();
        if (Number.isFinite(Number(data?.retry_after))) {
          retryMs = Math.min(10_000, Math.ceil(Number(data.retry_after) * 1000) + 150);
        }
      } catch { /* ignore */ }
      await sleep(retryMs);
      continue;
    }

    if (res.status === 204) return null;
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }

    if (!res.ok) {
      const err = new Error(`Discord REST ${method} ${path} thất bại (${res.status}): ${typeof parsed === 'object' ? JSON.stringify(parsed) : text}`);
      err.status = res.status;
      err.details = parsed;
      throw err;
    }
    return parsed;
  }

  throw new Error(`Discord REST ${method} ${path} vượt quá giới hạn retry 429`);
}

/**
 * Chuẩn hóa dữ liệu Guild raw từ Discord API thành cấu trúc Snapshot ổn định.
 */
export function normalizeGuildSnapshotData({ guild, roles = [], channels = [], emojis = [] }) {
  const guildId = String(guild?.id || '');
  const roleById = new Map();
  for (const r of roles) {
    if (r?.id) roleById.set(String(r.id), r);
  }

  const everyoneRole = roleById.get(guildId) || null;
  const normalizedRoles = roles
    .filter((r) => r && String(r.id) !== guildId && !r.managed)
    .map((r) => ({
      id: String(r.id),
      name: String(r.name || 'role'),
      color: Number(r.color || 0),
      hoist: Boolean(r.hoist),
      mentionable: Boolean(r.mentionable),
      permissions: String(r.permissions ?? '0'),
      position: Number(r.position || 0),
      unicodeEmoji: r.unicode_emoji || null,
    }))
    .sort((a, b) => a.position - b.position);

  const normalizeOverwrites = (overwrites = []) => {
    if (!Array.isArray(overwrites)) return [];
    return overwrites.map((ow) => {
      const id = String(ow.id);
      const isEveryone = id === guildId;
      const role = roleById.get(id);
      return {
        id,
        type: Number(ow.type ?? 0), // 0 = role, 1 = member
        allow: String(ow.allow ?? '0'),
        deny: String(ow.deny ?? '0'),
        isEveryone,
        roleName: isEveryone ? '@everyone' : (role?.name || null),
      };
    });
  };

  const validChannels = channels.filter((c) => c && SUPPORTED_CHANNEL_TYPES.has(Number(c.type)));

  const categories = validChannels
    .filter((c) => Number(c.type) === CHANNEL_TYPES.GUILD_CATEGORY)
    .map((c) => ({
      id: String(c.id),
      name: String(c.name || 'category'),
      type: CHANNEL_TYPES.GUILD_CATEGORY,
      position: Number(c.position || 0),
      permissionOverwrites: normalizeOverwrites(c.permission_overwrites),
    }))
    .sort((a, b) => a.position - b.position);

  const categoryById = new Map(categories.map((cat) => [cat.id, cat]));

  const regularChannels = validChannels
    .filter((c) => Number(c.type) !== CHANNEL_TYPES.GUILD_CATEGORY)
    .map((c) => ({
      id: String(c.id),
      name: String(c.name || 'channel'),
      type: Number(c.type || 0),
      parentId: c.parent_id ? String(c.parent_id) : null,
      parentName: c.parent_id && categoryById.has(String(c.parent_id)) ? categoryById.get(String(c.parent_id)).name : null,
      position: Number(c.position || 0),
      topic: c.topic ? String(c.topic).slice(0, 1024) : null,
      nsfw: Boolean(c.nsfw),
      rateLimitPerUser: Number(c.rate_limit_per_user || 0),
      bitrate: c.bitrate ? Number(c.bitrate) : null,
      userLimit: c.user_limit != null ? Number(c.user_limit) : null,
      defaultAutoArchiveDuration: c.default_auto_archive_duration ? Number(c.default_auto_archive_duration) : null,
      permissionOverwrites: normalizeOverwrites(c.permission_overwrites),
    }))
    .sort((a, b) => a.position - b.position);

  const normalizedEmojis = (Array.isArray(emojis) ? emojis : [])
    .filter((e) => e && e.id && e.name)
    .slice(0, 200)
    .map((e) => ({
      id: String(e.id),
      name: String(e.name),
      animated: Boolean(e.animated),
    }));

  return {
    capturedAt: new Date().toISOString(),
    guild: {
      id: guildId,
      name: String(guild?.name || 'Discord Server'),
      description: guild?.description || null,
      verificationLevel: Number(guild?.verification_level ?? 0),
      defaultMessageNotifications: Number(guild?.default_message_notifications ?? 0),
      explicitContentFilter: Number(guild?.explicit_content_filter ?? 0),
      afkTimeout: Number(guild?.afk_timeout ?? 300),
      afkChannelId: guild?.afk_channel_id ? String(guild.afk_channel_id) : null,
      systemChannelId: guild?.system_channel_id ? String(guild.system_channel_id) : null,
      systemChannelFlags: Number(guild?.system_channel_flags ?? 0),
      iconHash: guild?.icon || null,
      bannerHash: guild?.banner || null,
      everyonePermissions: everyoneRole ? String(everyoneRole.permissions ?? '0') : null,
    },
    roles: normalizedRoles,
    categories,
    channels: regularChannels,
    emojis: normalizedEmojis,
  };
}

/**
 * Tải trực tiếp cấu trúc Guild từ Discord REST API.
 */
export async function fetchLiveGuildState(guildId, { fetcher = fetch, token = null } = {}) {
  if (!guildId) throw new Error('Thiếu guildId để chụp trạng thái Discord Guild');
  const [guild, roles, channels, emojis] = await Promise.all([
    discordRestRequest('GET', `/guilds/${guildId}`, { fetcher, token }),
    discordRestRequest('GET', `/guilds/${guildId}/roles`, { fetcher, token }),
    discordRestRequest('GET', `/guilds/${guildId}/channels`, { fetcher, token }),
    discordRestRequest('GET', `/guilds/${guildId}/emojis`, { fetcher, token }).catch(() => []),
  ]);
  return normalizeGuildSnapshotData({ guild, roles, channels, emojis });
}

/**
 * Kiểm tra xem một kênh có phải kênh Ticket cần bảo vệ không.
 */
export function isProtectedTicketChannel(channel, protectedChannelIds = new Set()) {
  if (!channel) return false;
  if (protectedChannelIds.has(String(channel.id))) return true;
  if (channel.parentId && protectedChannelIds.has(String(channel.parentId))) return true;
  const name = String(channel.name || '').toLowerCase();
  const topic = String(channel.topic || '');
  if (/^ticket-\d+/i.test(name) || /-\d{4}$/.test(name) || /Ticket\s*#\d+/i.test(topic)) {
    return true;
  }
  return false;
}

/**
 * So sánh bản chụp Guild (Snapshot) với trạng thái hiện tại của Guild.
 */
export function computeGuildDiff(snapshot, current, { protectedChannelIds = new Set() } = {}) {
  if (!snapshot || !current) {
    return {
      hasChanges: false,
      summary: { missingRoles: 0, modifiedRoles: 0, missingCategories: 0, missingChannels: 0, modifiedChannels: 0, extraChannels: 0 },
      details: { missingRoles: [], modifiedRoles: [], missingCategories: [], missingChannels: [], modifiedChannels: [], extraChannels: [] },
    };
  }

  const currentRoleById = new Map((current.roles || []).map((r) => [r.id, r]));
  const currentRoleByName = new Map((current.roles || []).map((r) => [r.name.toLowerCase(), r]));

  const missingRoles = [];
  const modifiedRoles = [];
  for (const snapRole of snapshot.roles || []) {
    const live = currentRoleById.get(snapRole.id) || currentRoleByName.get(snapRole.name.toLowerCase());
    if (!live) {
      missingRoles.push({ id: snapRole.id, name: snapRole.name, color: snapRole.color });
    } else if (
      live.name !== snapRole.name
      || live.permissions !== snapRole.permissions
      || live.color !== snapRole.color
      || live.hoist !== snapRole.hoist
    ) {
      modifiedRoles.push({
        id: snapRole.id,
        liveId: live.id,
        name: snapRole.name,
        liveName: live.name,
        permissionsChanged: live.permissions !== snapRole.permissions,
      });
    }
  }

  const currentCatById = new Map((current.categories || []).map((c) => [c.id, c]));
  const currentCatByName = new Map((current.categories || []).map((c) => [c.name.toLowerCase(), c]));
  const missingCategories = [];
  for (const snapCat of snapshot.categories || []) {
    const live = currentCatById.get(snapCat.id) || currentCatByName.get(snapCat.name.toLowerCase());
    if (!live) {
      missingCategories.push({ id: snapCat.id, name: snapCat.name });
    }
  }

  const currentChanById = new Map((current.channels || []).map((c) => [c.id, c]));
  const currentChanByKey = new Map(
    (current.channels || []).map((c) => [`${c.type}:${(c.parentName || '').toLowerCase()}:${c.name.toLowerCase()}`, c]),
  );

  const missingChannels = [];
  const modifiedChannels = [];
  const matchedLiveChannelIds = new Set();

  for (const snapCh of snapshot.channels || []) {
    const key = `${snapCh.type}:${(snapCh.parentName || '').toLowerCase()}:${snapCh.name.toLowerCase()}`;
    const live = currentChanById.get(snapCh.id) || currentChanByKey.get(key);
    if (!live) {
      missingChannels.push({ id: snapCh.id, name: snapCh.name, type: snapCh.type, parentName: snapCh.parentName });
    } else {
      matchedLiveChannelIds.add(live.id);
      const overwritesChanged = JSON.stringify(
        (live.permissionOverwrites || []).map((o) => `${o.roleName || o.id}:${o.allow}:${o.deny}`).sort(),
      ) !== JSON.stringify(
        (snapCh.permissionOverwrites || []).map((o) => `${o.roleName || o.id}:${o.allow}:${o.deny}`).sort(),
      );
      if (live.name !== snapCh.name || live.rateLimitPerUser !== snapCh.rateLimitPerUser || overwritesChanged) {
        modifiedChannels.push({
          id: snapCh.id,
          liveId: live.id,
          name: snapCh.name,
          liveName: live.name,
          overwritesChanged,
        });
      }
    }
  }

  const extraChannels = (current.channels || [])
    .filter((c) => !matchedLiveChannelIds.has(c.id) && !isProtectedTicketChannel(c, protectedChannelIds))
    .map((c) => ({ id: c.id, name: c.name, type: c.type }));

  const guildNameChanged = Boolean(snapshot.guild?.name && current.guild?.name && snapshot.guild.name !== current.guild.name);

  return {
    hasChanges: Boolean(
      guildNameChanged
      || missingRoles.length
      || modifiedRoles.length
      || missingCategories.length
      || missingChannels.length
      || modifiedChannels.length
      || extraChannels.length,
    ),
    guildNameChanged,
    summary: {
      missingRoles: missingRoles.length,
      modifiedRoles: modifiedRoles.length,
      missingCategories: missingCategories.length,
      missingChannels: missingChannels.length,
      modifiedChannels: modifiedChannels.length,
      extraChannels: extraChannels.length,
    },
    details: {
      missingRoles: missingRoles.slice(0, 50),
      modifiedRoles: modifiedRoles.slice(0, 50),
      missingCategories: missingCategories.slice(0, 50),
      missingChannels: missingChannels.slice(0, 100),
      modifiedChannels: modifiedChannels.slice(0, 100),
      extraChannels: extraChannels.slice(0, 100),
    },
  };
}

/**
 * Ánh xạ lại danh sách permission_overwrites của một Category/Channel theo roleIdMap mới.
 */
function buildRestoredOverwrites(overwrites = [], { guildId, roleIdMap, liveRoleByName, liveRoleIds }) {
  const result = [];
  for (const ow of overwrites) {
    let targetId = ow.id;
    if (ow.isEveryone || ow.id === guildId) {
      targetId = guildId;
    } else if (ow.type === 0) {
      if (roleIdMap[ow.id]) {
        targetId = roleIdMap[ow.id];
      } else if (!liveRoleIds.has(ow.id) && ow.roleName) {
        const byName = liveRoleByName.get(String(ow.roleName).toLowerCase());
        if (byName) targetId = byName.id;
      }
      if (targetId !== guildId && !liveRoleIds.has(targetId) && !Object.values(roleIdMap).includes(targetId)) {
        continue;
      }
    }
    result.push({
      id: targetId,
      type: Number(ow.type ?? 0),
      allow: String(ow.allow ?? '0'),
      deny: String(ow.deny ?? '0'),
    });
  }
  return result;
}

/**
 * Khôi phục cấu trúc Discord Guild từ bản Snapshot.
 * - SAFE_MERGE: Tái tạo các Role/Category/Channel bị mất và khôi phục quyền/tên, không xóa kênh hiện có.
 * - FULL_SYNC: Thực hiện SAFE_MERGE + dọn dẹp các kênh rác mới phát sinh (nhưng bảo vệ tuyệt đối kênh Ticket).
 */
export async function restoreGuildSnapshot(
  guildId,
  snapshot,
  {
    mode = 'SAFE_MERGE',
    protectedChannelIds = new Set(),
    liveState = null,
    fetcher = fetch,
    token = null,
    actorName = 'System Restore',
  } = {},
) {
  if (!guildId) throw new Error('Thiếu guildId để khôi phục Guild');
  if (!snapshot || typeof snapshot !== 'object') throw new Error('Snapshot Guild không hợp lệ');

  const current = liveState || (await fetchLiveGuildState(guildId, { fetcher, token }));
  const reason = `Khôi phục Guild (${mode}) bởi ${actorName}`;

  const roleIdMap = {};
  const categoryIdMap = {};
  const channelIdMap = {};
  const report = {
    guildUpdated: false,
    rolesCreated: 0,
    rolesUpdated: 0,
    categoriesCreated: 0,
    categoriesUpdated: 0,
    channelsCreated: 0,
    channelsUpdated: 0,
    extraChannelsDeleted: 0,
    protectedTicketChannelsSkipped: 0,
    errors: [],
  };

  // 1. Khôi phục thông tin chung của Guild (nếu bị đổi tên / mức xác minh)
  if (snapshot.guild) {
    try {
      const patch = {};
      if (snapshot.guild.name && snapshot.guild.name !== current.guild?.name) patch.name = snapshot.guild.name;
      if (snapshot.guild.verificationLevel != null && snapshot.guild.verificationLevel !== current.guild?.verificationLevel) {
        patch.verification_level = snapshot.guild.verificationLevel;
      }
      if (snapshot.guild.explicitContentFilter != null && snapshot.guild.explicitContentFilter !== current.guild?.explicitContentFilter) {
        patch.explicit_content_filter = snapshot.guild.explicitContentFilter;
      }
      if (Object.keys(patch).length > 0) {
        await discordRestRequest('PATCH', `/guilds/${guildId}`, { body: patch, reason, fetcher, token });
        report.guildUpdated = true;
      }
    } catch (err) {
      report.errors.push(`Guild settings: ${err.message}`);
    }
  }

  // 2. Khôi phục quyền @everyone nếu bị thay đổi
  if (snapshot.guild?.everyonePermissions && snapshot.guild.everyonePermissions !== current.guild?.everyonePermissions) {
    try {
      await discordRestRequest('PATCH', `/guilds/${guildId}/roles/${guildId}`, {
        body: { permissions: snapshot.guild.everyonePermissions },
        reason,
        fetcher,
        token,
      });
    } catch (err) {
      report.errors.push(`@everyone role: ${err.message}`);
    }
  }

  // 3. Khôi phục Roles
  const liveRoleById = new Map((current.roles || []).map((r) => [r.id, r]));
  const liveRoleByName = new Map((current.roles || []).map((r) => [r.name.toLowerCase(), r]));
  const liveRoleIds = new Set((current.roles || []).map((r) => r.id));

  for (const snapRole of snapshot.roles || []) {
    try {
      const existing = liveRoleById.get(snapRole.id) || liveRoleByName.get(snapRole.name.toLowerCase());
      if (existing) {
        if (existing.id !== snapRole.id) {
          roleIdMap[snapRole.id] = existing.id;
        }
        const needsUpdate = existing.name !== snapRole.name
          || existing.color !== snapRole.color
          || existing.hoist !== snapRole.hoist
          || existing.mentionable !== snapRole.mentionable
          || existing.permissions !== snapRole.permissions;
        if (needsUpdate) {
          await discordRestRequest('PATCH', `/guilds/${guildId}/roles/${existing.id}`, {
            body: {
              name: snapRole.name,
              color: snapRole.color,
              hoist: snapRole.hoist,
              mentionable: snapRole.mentionable,
              permissions: snapRole.permissions,
            },
            reason,
            fetcher,
            token,
          });
          report.rolesUpdated += 1;
        }
      } else {
        const created = await discordRestRequest('POST', `/guilds/${guildId}/roles`, {
          body: {
            name: snapRole.name,
            color: snapRole.color,
            hoist: snapRole.hoist,
            mentionable: snapRole.mentionable,
            permissions: snapRole.permissions,
          },
          reason,
          fetcher,
          token,
        });
        if (created?.id) {
          roleIdMap[snapRole.id] = String(created.id);
          liveRoleIds.add(String(created.id));
          liveRoleByName.set(snapRole.name.toLowerCase(), { id: String(created.id), name: snapRole.name });
          report.rolesCreated += 1;
        }
      }
    } catch (err) {
      report.errors.push(`Role "${snapRole.name}": ${err.message}`);
    }
  }

  // 4. Khôi phục Categories
  const liveCatById = new Map((current.categories || []).map((c) => [c.id, c]));
  const liveCatByName = new Map((current.categories || []).map((c) => [c.name.toLowerCase(), c]));

  for (const snapCat of snapshot.categories || []) {
    try {
      const overwrites = buildRestoredOverwrites(snapCat.permissionOverwrites, {
        guildId,
        roleIdMap,
        liveRoleByName,
        liveRoleIds,
      });
      const existing = liveCatById.get(snapCat.id) || liveCatByName.get(snapCat.name.toLowerCase());
      if (existing) {
        categoryIdMap[snapCat.id] = existing.id;
        channelIdMap[snapCat.id] = existing.id;
        await discordRestRequest('PATCH', `/channels/${existing.id}`, {
          body: {
            name: snapCat.name,
            position: snapCat.position,
            permission_overwrites: overwrites,
          },
          reason,
          fetcher,
          token,
        });
        report.categoriesUpdated += 1;
      } else {
        const created = await discordRestRequest('POST', `/guilds/${guildId}/channels`, {
          body: {
            name: snapCat.name,
            type: CHANNEL_TYPES.GUILD_CATEGORY,
            position: snapCat.position,
            permission_overwrites: overwrites,
          },
          reason,
          fetcher,
          token,
        });
        if (created?.id) {
          categoryIdMap[snapCat.id] = String(created.id);
          channelIdMap[snapCat.id] = String(created.id);
          report.categoriesCreated += 1;
        }
      }
    } catch (err) {
      report.errors.push(`Category "${snapCat.name}": ${err.message}`);
    }
  }

  // 5. Khôi phục Channels (Text, Voice, Announcement, Stage, Forum)
  const liveChanById = new Map((current.channels || []).map((c) => [c.id, c]));
  const liveChanByKey = new Map(
    (current.channels || []).map((c) => [`${c.type}:${(c.parentName || '').toLowerCase()}:${c.name.toLowerCase()}`, c]),
  );
  const matchedLiveChannelIds = new Set();

  for (const snapCh of snapshot.channels || []) {
    try {
      const overwrites = buildRestoredOverwrites(snapCh.permissionOverwrites, {
        guildId,
        roleIdMap,
        liveRoleByName,
        liveRoleIds,
      });
      const resolvedParentId = snapCh.parentId
        ? (categoryIdMap[snapCh.parentId] || (liveCatById.has(snapCh.parentId) ? snapCh.parentId : null))
        : null;

      const lookupKey = `${snapCh.type}:${(snapCh.parentName || '').toLowerCase()}:${snapCh.name.toLowerCase()}`;
      const existing = liveChanById.get(snapCh.id) || liveChanByKey.get(lookupKey);

      if (existing) {
        matchedLiveChannelIds.add(existing.id);
        if (existing.id !== snapCh.id) {
          channelIdMap[snapCh.id] = existing.id;
        }
        // Không ghi đè permission_overwrites của kênh Ticket đang hoạt động
        if (isProtectedTicketChannel(existing, protectedChannelIds)) {
          report.protectedTicketChannelsSkipped += 1;
          continue;
        }
        await discordRestRequest('PATCH', `/channels/${existing.id}`, {
          body: {
            name: snapCh.name,
            parent_id: resolvedParentId,
            position: snapCh.position,
            ...(snapCh.topic !== null ? { topic: snapCh.topic } : {}),
            nsfw: Boolean(snapCh.nsfw),
            rate_limit_per_user: Number(snapCh.rateLimitPerUser || 0),
            permission_overwrites: overwrites,
          },
          reason,
          fetcher,
          token,
        });
        report.channelsUpdated += 1;
      } else {
        const createBody = {
          name: snapCh.name,
          type: snapCh.type,
          parent_id: resolvedParentId,
          position: snapCh.position,
          nsfw: Boolean(snapCh.nsfw),
          rate_limit_per_user: Number(snapCh.rateLimitPerUser || 0),
          permission_overwrites: overwrites,
        };
        if (snapCh.topic) createBody.topic = snapCh.topic;
        if (snapCh.bitrate && [2, 13].includes(snapCh.type)) createBody.bitrate = snapCh.bitrate;
        if (snapCh.userLimit != null && snapCh.type === 2) createBody.user_limit = snapCh.userLimit;

        const created = await discordRestRequest('POST', `/guilds/${guildId}/channels`, {
          body: createBody,
          reason,
          fetcher,
          token,
        });
        if (created?.id) {
          channelIdMap[snapCh.id] = String(created.id);
          matchedLiveChannelIds.add(String(created.id));
          report.channelsCreated += 1;
        }
      }
    } catch (err) {
      report.errors.push(`Channel "${snapCh.name}": ${err.message}`);
    }
  }

  // 6. Nếu chế độ FULL_SYNC: dọn các kênh rác do hacker tạo (nhưng bảo vệ tuyệt đối kênh Ticket đang mở)
  if (mode === 'FULL_SYNC') {
    for (const liveCh of current.channels || []) {
      if (matchedLiveChannelIds.has(liveCh.id)) continue;
      if (isProtectedTicketChannel(liveCh, protectedChannelIds)) {
        report.protectedTicketChannelsSkipped += 1;
        continue;
      }
      try {
        await discordRestRequest('DELETE', `/channels/${liveCh.id}`, {
          reason: `${reason} - Dọn kênh phát sinh ngoài bản sao lưu`,
          fetcher,
          token,
        });
        report.extraChannelsDeleted += 1;
      } catch (err) {
        report.errors.push(`Delete extra channel "${liveCh.name}": ${err.message}`);
      }
    }
  }

  return {
    remappedIds: {
      roles: roleIdMap,
      categories: categoryIdMap,
      channels: channelIdMap,
    },
    report,
  };
}
