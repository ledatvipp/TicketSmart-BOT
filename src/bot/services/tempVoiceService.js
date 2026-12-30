// ========================
// TempVoice Service — Join-to-Create, Permissions (verified-role aware), Lifecycle & All 15 Actions
// ========================

import {
  ChannelType,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import {
  DEFAULT_TEMPVOICE_BITRATE,
  DEFAULT_TEMPVOICE_CATEGORY_ID,
  DEFAULT_TEMPVOICE_CREATOR_NAME,
  DEFAULT_TEMPVOICE_INTERFACE_CHANNEL_ID,
  DEFAULT_TEMPVOICE_ROOM_TEMPLATE,
  DEFAULT_TEMPVOICE_STATE_PATH,
  buildSafeDefaultRoomName,
  checkRenameWindow,
  computePrivacyPatch,
  createStateStore,
  detectBaseMemberRoleIds,
  getRegionMeta,
  normalizeGuildVoiceConfig,
  parseRoomLimit,
  sanitizeRoomText,
  upsertUserPref,
  validateAndCleanRoomName,
} from './tempVoiceCore.js';
import {
  renderTempVoiceLegendPng,
  syncTempVoiceApplicationEmojis,
} from '../utils/tempVoiceGraphics.js';
import {
  buildOwnerLeftClaimPayload,
  buildRoomWelcomePayload,
  buildTempVoiceInterfacePayload,
  buildWaitingRoomPromptPayload,
} from '../ui/tempVoice-presentation.js';
import { toxicEvidence } from '../../moderation/policy.js';
import logger from '../utils/logger.js';

const CREATOR_COOLDOWN_MS = 2500;
const EMPTY_CLEANUP_GRACE_MS = 800;

const OWNER_VOICE_ALLOW_BITS =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.Connect |
  PermissionFlagsBits.Speak |
  PermissionFlagsBits.Stream |
  PermissionFlagsBits.UseVAD |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.ReadMessageHistory |
  PermissionFlagsBits.EmbedLinks |
  PermissionFlagsBits.AttachFiles |
  PermissionFlagsBits.PrioritySpeaker;

const OWNER_VOICE_ALLOW_OBJ = Object.freeze({
  ViewChannel: true,
  Connect: true,
  Speak: true,
  Stream: true,
  UseVAD: true,
  SendMessages: true,
  ReadMessageHistory: true,
  EmbedLinks: true,
  AttachFiles: true,
  PrioritySpeaker: true,
});

const isToxicRoomName = (text) => Boolean(toxicEvidence(text));

const store = createStateStore(DEFAULT_TEMPVOICE_STATE_PATH);
let memoryState = { version: 1, guilds: {} };
let stateLoaded = false;

const creatingUsers = new Set();
const creatorCooldowns = new Map();
const cleanupTimers = new Map();
const renameHistory = new Map();
const ownerLeftNotified = new Set();
const cachedEmojiMaps = new Map();

async function ensureLoaded() {
  if (stateLoaded) return memoryState;
  memoryState = await store.load();
  stateLoaded = true;
  return memoryState;
}

export async function getGuildVoiceConfig(guildId) {
  await ensureLoaded();
  const gid = String(guildId || '');
  if (!memoryState.guilds[gid]) {
    memoryState.guilds[gid] = normalizeGuildVoiceConfig({}, gid);
  }
  return memoryState.guilds[gid];
}

async function persistState() {
  await ensureLoaded();
  await store.save(memoryState);
}

export function isTempVoiceAdmin(member) {
  if (!member) return false;
  if (member.guild?.ownerId && String(member.id) === String(member.guild.ownerId)) return true;
  return Boolean(member.permissions?.has?.(PermissionFlagsBits.Administrator));
}

export function isProtectedFromRoomModeration(member) {
  if (!member) return true;
  if (member.user?.bot) return true;
  if (member.guild?.ownerId && String(member.id) === String(member.guild.ownerId)) return true;
  return Boolean(
    member.permissions?.any?.([
      PermissionFlagsBits.Administrator,
      PermissionFlagsBits.ModerateMembers,
      PermissionFlagsBits.ManageChannels,
      PermissionFlagsBits.MoveMembers,
    ]),
  );
}

function getHumanMemberCount(voiceChannel) {
  if (!voiceChannel?.members) return 0;
  let count = 0;
  for (const m of voiceChannel.members.values()) {
    if (!m.user?.bot) count += 1;
  }
  return count;
}

function findRoomByChannelOrWaiting(config, channelId) {
  const cid = String(channelId || '');
  if (!cid || !config?.rooms) return null;
  if (config.rooms[cid]) {
    return { roomId: cid, room: config.rooms[cid], isWaiting: false };
  }
  for (const [roomId, room] of Object.entries(config.rooms)) {
    if (room?.waitingRoomId && String(room.waitingRoomId) === cid) {
      return { roomId, room, isWaiting: true };
    }
  }
  return null;
}

export async function findMemberTempRoom(member) {
  if (!member?.guild?.id) return null;
  const config = await getGuildVoiceConfig(member.guild.id);
  const voiceChannelId = member.voice?.channelId;
  if (!voiceChannelId) return null;

  const found = findRoomByChannelOrWaiting(config, voiceChannelId);
  if (!found || found.isWaiting) return null;

  const channel = member.guild.channels.cache.get(found.roomId)
    || await member.guild.channels.fetch(found.roomId).catch(() => null);
  if (!channel) return null;

  return { config, roomId: found.roomId, room: found.room, channel };
}

export function assertRoomOwner(member, room) {
  if (!member || !room) {
    return { ok: false, message: '❌ Không tìm thấy phòng Voice tạm thời của bạn.' };
  }
  if (String(room.ownerId) === String(member.id) || isTempVoiceAdmin(member)) {
    return { ok: true };
  }
  return { ok: false, message: `⛔ Chỉ chủ phòng (<@${room.ownerId}>) mới có quyền điều chỉnh cài đặt phòng này.` };
}

function cloneCategoryOverwrites(category) {
  if (!category?.permissionOverwrites?.cache) return [];
  const list = [];
  for (const ow of category.permissionOverwrites.cache.values()) {
    list.push({
      id: ow.id,
      type: ow.type,
      allow: ow.allow.bitfield,
      deny: ow.deny.bitfield,
    });
  }
  return list;
}

function ensureOverwrite(overwrites, id, type, allowBits, denyBits) {
  const existing = overwrites.find((ow) => String(ow.id) === String(id));
  if (existing) {
    existing.allow = (BigInt(existing.allow || 0n) & ~denyBits) | allowBits;
    existing.deny = (BigInt(existing.deny || 0n) & ~allowBits) | denyBits;
  } else {
    overwrites.push({
      id: String(id),
      type,
      allow: allowBits,
      deny: denyBits,
    });
  }
}

async function resolveBotEmojiMap(client) {
  const appId = String(client?.application?.id || process.env.CLIENT_ID || '');
  if (appId && cachedEmojiMaps.has(appId)) {
    return cachedEmojiMaps.get(appId);
  }
  const map = await syncTempVoiceApplicationEmojis(client);
  if (appId && Object.keys(map).length > 0) {
    cachedEmojiMaps.set(appId, map);
  }
  return map;
}

async function removeOldTempVoiceMessages(interfaceChannel, botUserId) {
  if (!interfaceChannel?.messages?.fetch) return;
  try {
    const recent = await interfaceChannel.messages.fetch({ limit: 25 });
    for (const msg of recent.values()) {
      if (!msg.author?.bot) continue;
      if (String(msg.author.id) === String(botUserId)) continue;
      const isOldTempVoice = msg.embeds?.some((e) => /^TempVoice Interface$/i.test(String(e.title || '').trim()));
      if (isOldTempVoice && msg.deletable) {
        await msg.delete().catch((err) => {
          logger?.warn?.(`[TempVoice] Không xóa được message TempVoice cũ ${msg.id}: ${err.message}`);
        });
      }
    }
  } catch (err) {
    logger?.warn?.(`[TempVoice] Không quét được tin nhắn cũ ở ${interfaceChannel.id}: ${err.message}`);
  }
}

/**
 * Ensures the TempVoice creator voice channel + 5x3 interface message are set up in the guild.
 */
export async function ensureTempVoiceSetup(
  guild,
  client,
  {
    interfaceChannelId,
    categoryId,
    creatorChannelId,
    forceRepost = false,
  } = {},
) {
  if (!guild) throw new Error('Không tìm thấy Discord Guild.');
  const config = await getGuildVoiceConfig(guild.id);

  const targetInterfaceId = String(interfaceChannelId || config.interfaceChannelId || DEFAULT_TEMPVOICE_INTERFACE_CHANNEL_ID);
  const interfaceChannel = guild.channels.cache.get(targetInterfaceId)
    || await guild.channels.fetch(targetInterfaceId).catch(() => null);
  if (!interfaceChannel || interfaceChannel.type !== ChannelType.GuildText) {
    throw new Error(`Không tìm thấy kênh văn bản thiết lập Voice (${targetInterfaceId}).`);
  }

  const targetCategoryId = String(categoryId || interfaceChannel.parentId || config.categoryId || DEFAULT_TEMPVOICE_CATEGORY_ID);
  const category = guild.channels.cache.get(targetCategoryId)
    || await guild.channels.fetch(targetCategoryId).catch(() => null);

  config.interfaceChannelId = interfaceChannel.id;
  config.categoryId = category?.id || targetCategoryId;

  // Ensure Join-to-Create channel exists
  let creatorChannel = null;
  const candidateCreatorId = creatorChannelId || config.creatorChannelId;
  if (candidateCreatorId) {
    creatorChannel = guild.channels.cache.get(candidateCreatorId)
      || await guild.channels.fetch(candidateCreatorId).catch(() => null);
    if (creatorChannel && creatorChannel.type !== ChannelType.GuildVoice) {
      creatorChannel = null;
    }
  }

  if (!creatorChannel) {
    // Also check if a channel with the exact creator name already exists in the category
    creatorChannel = [...guild.channels.cache.values()].find(
      (c) =>
        c.type === ChannelType.GuildVoice
        && c.parentId === config.categoryId
        && c.name === config.creatorChannelName,
    ) || null;
  }

  if (!creatorChannel) {
    creatorChannel = await guild.channels.create({
      name: config.creatorChannelName || DEFAULT_TEMPVOICE_CREATOR_NAME,
      type: ChannelType.GuildVoice,
      parent: category?.id || undefined,
      position: 0,
      permissionOverwrites: cloneCategoryOverwrites(category),
      reason: 'TempVoice: tạo kênh Join-to-Create tự động',
    });
    logger?.info?.(`[TempVoice] Đã tạo kênh Join-to-Create "${creatorChannel.name}" (${creatorChannel.id}).`);
  }
  config.creatorChannelId = creatorChannel.id;

  // Render legend + sync custom application emojis
  const [emojiMap, legendBuffer] = await Promise.all([
    resolveBotEmojiMap(client).catch(() => ({})),
    renderTempVoiceLegendPng().catch((err) => {
      logger?.warn?.(`[TempVoice] Không render được ảnh legend: ${err.message}`);
      return null;
    }),
  ]);

  const payload = buildTempVoiceInterfacePayload({ emojiMap, legendBuffer });

  // Refresh or post interface message
  let postedMsg = null;
  if (!forceRepost && config.interfaceMessageId) {
    const existingMsg = await interfaceChannel.messages.fetch(config.interfaceMessageId).catch(() => null);
    if (existingMsg && existingMsg.author?.id === client.user?.id && existingMsg.editable) {
      postedMsg = await existingMsg.edit(payload).catch(() => null);
    }
  }

  if (!postedMsg) {
    if (forceRepost && config.interfaceMessageId) {
      const oldBotMsg = await interfaceChannel.messages.fetch(config.interfaceMessageId).catch(() => null);
      if (oldBotMsg?.deletable) await oldBotMsg.delete().catch(() => {});
    }
    postedMsg = await interfaceChannel.send(payload);
  }
  config.interfaceMessageId = postedMsg.id;

  await removeOldTempVoiceMessages(interfaceChannel, client.user?.id);
  await persistState();

  return { config, interfaceChannel, creatorChannel, interfaceMessage: postedMsg };
}

/**
 * Bootstraps TempVoice on bot ready: reconciles orphaned empty rooms & ensures setup on default channel.
 */
export async function bootstrapTempVoice(client) {
  await ensureLoaded();

  // Reconcile tracked rooms
  for (const [guildId, config] of Object.entries(memoryState.guilds)) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    let dirty = false;
    for (const [roomId, room] of Object.entries(config.rooms || {})) {
      const ch = await guild.channels.fetch(roomId).catch(() => null);
      if (!ch) {
        if (room.waitingRoomId) {
          const waitCh = await guild.channels.fetch(room.waitingRoomId).catch(() => null);
          if (waitCh) await waitCh.delete('TempVoice reconcile: phòng chính đã mất').catch(() => {});
        }
        delete config.rooms[roomId];
        dirty = true;
        continue;
      }
      if (getHumanMemberCount(ch) === 0) {
        await destroyTempRoom(guild, config, roomId, 'TempVoice reconcile: phòng trống khi khởi động lại');
        dirty = true;
      }
    }
    if (dirty) await persistState();
  }

  // Auto-setup guild containing the default interface channel
  const targetChannelId = DEFAULT_TEMPVOICE_INTERFACE_CHANNEL_ID;
  const targetChannel = client.channels.cache.get(targetChannelId)
    || await client.channels.fetch(targetChannelId).catch(() => null);

  if (targetChannel?.guild) {
    const config = await getGuildVoiceConfig(targetChannel.guild.id);
    if (config.enabled) {
      await ensureTempVoiceSetup(targetChannel.guild, client, {
        interfaceChannelId: targetChannelId,
      }).catch((err) => {
        logger?.error?.(`[TempVoice] Bootstrap thất bại: ${err.message}`);
      });
    }
  } else {
    logger?.warn?.(`[TempVoice] Chưa tìm thấy kênh giao diện mặc định ${targetChannelId} khi khởi động.`);
  }
}

async function destroyTempRoom(guild, config, roomId, reason = 'TempVoice: phòng trống') {
  const room = config?.rooms?.[roomId];
  delete config.rooms[roomId];

  if (cleanupTimers.has(roomId)) {
    clearTimeout(cleanupTimers.get(roomId));
    cleanupTimers.delete(roomId);
  }
  renameHistory.delete(roomId);
  ownerLeftNotified.delete(roomId);

  if (room?.waitingRoomId) {
    const waitCh = guild.channels.cache.get(room.waitingRoomId)
      || await guild.channels.fetch(room.waitingRoomId).catch(() => null);
    if (waitCh) await waitCh.delete(reason).catch(() => {});
  }

  if (room?.textThreadId) {
    const thread = guild.channels.cache.get(room.textThreadId)
      || await guild.channels.fetch(room.textThreadId).catch(() => null);
    if (thread) await thread.delete(reason).catch(() => {});
  }

  const mainCh = guild.channels.cache.get(roomId)
    || await guild.channels.fetch(roomId).catch(() => null);
  if (mainCh) await mainCh.delete(reason).catch(() => {});
}

function scheduleEmptyCleanup(guild, config, roomId) {
  if (cleanupTimers.has(roomId)) return;
  const timer = setTimeout(async () => {
    cleanupTimers.delete(roomId);
    try {
      const room = config.rooms?.[roomId];
      if (!room) return;
      const mainCh = guild.channels.cache.get(roomId)
        || await guild.channels.fetch(roomId).catch(() => null);
      if (!mainCh) {
        await destroyTempRoom(guild, config, roomId, 'TempVoice: phòng chính không còn tồn tại');
        await persistState();
        return;
      }
      if (getHumanMemberCount(mainCh) === 0) {
        await destroyTempRoom(guild, config, roomId, 'TempVoice: tự động xóa phòng trống');
        await persistState();
      }
    } catch (err) {
      logger?.warn?.(`[TempVoice] Lỗi dọn phòng ${roomId}: ${err.message}`);
    }
  }, EMPTY_CLEANUP_GRACE_MS);
  timer.unref?.();
  cleanupTimers.set(roomId, timer);
}

async function createTempVoiceRoom(member, config) {
  const userId = String(member.id);
  const now = Date.now();
  const lastAt = creatorCooldowns.get(userId) || 0;
  if (creatingUsers.has(userId) || now - lastAt < CREATOR_COOLDOWN_MS) return;

  creatingUsers.add(userId);
  creatorCooldowns.set(userId, now);

  let createdChannel = null;
  try {
    const guild = member.guild;

    // Anti-duplicate: if user already owns an active room, move them back instead of creating a second one
    for (const [existingRoomId, existingRoom] of Object.entries(config.rooms || {})) {
      if (String(existingRoom?.ownerId) !== userId) continue;
      const existingCh = guild.channels.cache.get(existingRoomId)
        || await guild.channels.fetch(existingRoomId).catch(() => null);
      if (existingCh) {
        await member.voice.setChannel(existingCh, 'TempVoice: chuyển về phòng hiện có').catch(() => {});
        return;
      }
      delete config.rooms[existingRoomId];
    }

    const category = guild.channels.cache.get(config.categoryId)
      || await guild.channels.fetch(config.categoryId).catch(() => null);

    const pref = config.userPrefs?.[userId] || null;
    const prefTrusted = Array.isArray(pref?.trustedUserIds)
      ? pref.trustedUserIds.map(String).filter((id) => id && id !== userId)
      : [];
    const prefBlocked = Array.isArray(pref?.blockedUserIds)
      ? pref.blockedUserIds.map(String).filter((id) => id && id !== userId && !prefTrusted.includes(id))
      : [];

    const overwrites = cloneCategoryOverwrites(category);
    ensureOverwrite(overwrites, userId, 1, OWNER_VOICE_ALLOW_BITS, 0n);

    const trustAllow =
      PermissionFlagsBits.ViewChannel |
      PermissionFlagsBits.Connect |
      PermissionFlagsBits.Speak |
      PermissionFlagsBits.SendMessages;
    for (const tid of prefTrusted) {
      ensureOverwrite(overwrites, tid, 1, trustAllow, 0n);
    }

    const blockDeny =
      PermissionFlagsBits.ViewChannel |
      PermissionFlagsBits.Connect |
      PermissionFlagsBits.SendMessages;
    for (const bid of prefBlocked) {
      const cachedTarget = guild.members.cache.get(bid);
      if (cachedTarget && isProtectedFromRoomModeration(cachedTarget)) continue;
      ensureOverwrite(overwrites, bid, 1, 0n, blockDeny);
    }

    const botId = guild.members.me?.id || member.client?.user?.id;
    if (botId) {
      const botAllow =
        PermissionFlagsBits.ViewChannel |
        PermissionFlagsBits.Connect |
        PermissionFlagsBits.ManageChannels |
        PermissionFlagsBits.MoveMembers |
        PermissionFlagsBits.SendMessages;
      ensureOverwrite(overwrites, botId, 1, botAllow, 0n);
    }

    const baseMemberRoleIds = detectBaseMemberRoleIds(
      category?.permissionOverwrites?.cache || [],
      guild.roles.cache,
      guild.id,
    );

    const displayName = member.displayName || member.user?.globalName || member.user?.username || 'Member';
    const prefNameCheck = pref?.lastName
      ? validateAndCleanRoomName(pref.lastName, { extraToxicCheck: isToxicRoomName })
      : { ok: false };
    const roomName = prefNameCheck.ok
      ? prefNameCheck.name
      : buildSafeDefaultRoomName(config.defaultRoomTemplate, displayName, userId, { extraToxicCheck: isToxicRoomName });

    const userLimit = Number.isInteger(pref?.lastLimit) ? pref.lastLimit : (config.defaultUserLimit || 0);
    const maxBitrate = guild.maximumBitrate || 96000;
    const desiredBitrate = pref?.lastBitrate ? pref.lastBitrate * 1000 : (config.defaultBitrate || DEFAULT_TEMPVOICE_BITRATE);
    const bitrate = Math.max(8000, Math.min(desiredBitrate, maxBitrate));
    const regionMeta = getRegionMeta(pref?.lastRegion || 'auto');

    createdChannel = await guild.channels.create({
      name: roomName,
      type: ChannelType.GuildVoice,
      parent: category?.id || undefined,
      userLimit,
      bitrate,
      ...(regionMeta.rtcRegion ? { rtcRegion: regionMeta.rtcRegion } : {}),
      permissionOverwrites: overwrites,
      reason: `TempVoice: phòng tự động của ${member.user?.username || userId}`,
    });

    config.rooms[createdChannel.id] = {
      channelId: createdChannel.id,
      guildId: guild.id,
      ownerId: userId,
      waitingRoomId: null,
      textThreadId: null,
      locked: false,
      hidden: false,
      chatClosed: false,
      waitingEnabled: false,
      userLimit,
      bitrate,
      region: regionMeta.value,
      trustedUserIds: [...prefTrusted],
      blockedUserIds: [...prefBlocked],
      baseMemberRoleIds,
      createdAt: Date.now(),
    };
    await persistState();

    // Move user in; if they disconnected quickly, clean up immediately
    try {
      await member.voice.setChannel(createdChannel, 'TempVoice: chuyển vào phòng vừa tạo');
    } catch {
      await destroyTempRoom(guild, config, createdChannel.id, 'TempVoice: người dùng rời trước khi vào phòng');
      await persistState();
      return;
    }

    if (typeof createdChannel.send === 'function') {
      const welcome = buildRoomWelcomePayload(
        createdChannel,
        config.rooms[createdChannel.id],
        config.interfaceChannelId,
      );
      await createdChannel.send(welcome).catch(() => {});
    }

    logger?.info?.(`[TempVoice] Tạo phòng "${roomName}" (${createdChannel.id}) cho ${displayName}.`);
  } catch (err) {
    logger?.error?.(`[TempVoice] Lỗi tạo phòng cho ${userId}: ${err.message}`);
    if (createdChannel) {
      delete config.rooms[createdChannel.id];
      await createdChannel.delete('TempVoice: rollback lỗi tạo phòng').catch(() => {});
      await persistState();
    }
  } finally {
    creatingUsers.delete(userId);
  }
}

async function notifyWaitingRoomArrival(member, room, mainChannel) {
  if (!mainChannel || typeof mainChannel.send !== 'function') return;
  const displayName = member.displayName || member.user?.globalName || member.user?.username || member.id;
  const prompt = buildWaitingRoomPromptPayload({
    roomId: room.channelId,
    userId: member.id,
    displayName,
    avatarUrl: member.user?.displayAvatarURL?.({ size: 128 }) || null,
  });

  await mainChannel.send({
    content: `<@${room.ownerId}>`,
    embeds: prompt.embeds,
    components: prompt.components,
    allowedMentions: { users: [room.ownerId] },
  }).catch((err) => {
    logger?.warn?.(`[TempVoice] Không gửi được thông báo phòng chờ vào ${mainChannel.id}: ${err.message}`);
  });
}

export async function handleTempVoiceStateUpdate(oldState, newState) {
  const member = newState?.member || oldState?.member;
  if (!member || member.user?.bot) return;

  const guild = newState?.guild || oldState?.guild;
  if (!guild) return;

  const config = await getGuildVoiceConfig(guild.id);
  if (!config.enabled) return;

  const oldChId = oldState?.channelId;
  const newChId = newState?.channelId;
  if (oldChId === newChId) return;

  // 1. User left a tracked room -> schedule cleanup if empty, or prompt claim if owner left
  if (oldChId && config.rooms?.[oldChId]) {
    const oldRoom = config.rooms[oldChId];
    const oldCh = oldState.channel || guild.channels.cache.get(oldChId);
    if (!oldCh || getHumanMemberCount(oldCh) === 0) {
      scheduleEmptyCleanup(guild, config, oldChId);
    } else if (String(member.id) === String(oldRoom.ownerId) && !ownerLeftNotified.has(oldChId)) {
      ownerLeftNotified.add(oldChId);
      if (typeof oldCh.send === 'function') {
        await oldCh.send(buildOwnerLeftClaimPayload(oldRoom.ownerId)).catch(() => {});
      }
    }
  }

  // 2. User joined a tracked room -> cancel pending cleanup & reset owner-left flag if owner returns
  if (newChId && config.rooms?.[newChId]) {
    if (cleanupTimers.has(newChId)) {
      clearTimeout(cleanupTimers.get(newChId));
      cleanupTimers.delete(newChId);
    }
    if (String(member.id) === String(config.rooms[newChId].ownerId)) {
      ownerLeftNotified.delete(newChId);
    }
  }

  // 3. User joined Join-to-Create channel
  if (newChId && config.creatorChannelId && String(newChId) === String(config.creatorChannelId)) {
    await createTempVoiceRoom(member, config);
    return;
  }

  // 4. User joined a waiting room -> smart handling for blocked/trusted, else notify owner
  if (newChId) {
    const found = findRoomByChannelOrWaiting(config, newChId);
    if (found?.isWaiting && String(member.id) !== String(found.room.ownerId)) {
      const uid = String(member.id);
      if (found.room.blockedUserIds.includes(uid)) {
        await member.voice.disconnect('TempVoice: người bị chặn vào phòng chờ').catch(() => {});
        return;
      }
      const mainChannel = guild.channels.cache.get(found.roomId)
        || await guild.channels.fetch(found.roomId).catch(() => null);
      if (found.room.trustedUserIds.includes(uid) && mainChannel) {
        await member.voice.setChannel(mainChannel, 'TempVoice: người tin cậy tự động vào phòng').catch(() => {});
        return;
      }
      await notifyWaitingRoomArrival(member, found.room, mainChannel);
    }
  }
}

export async function handleTempVoiceChannelDelete(channel) {
  if (!channel?.guild?.id) return;
  const config = await getGuildVoiceConfig(channel.guild.id);
  const found = findRoomByChannelOrWaiting(config, channel.id);
  if (!found) return;

  if (found.isWaiting) {
    found.room.waitingRoomId = null;
    found.room.waitingEnabled = false;
    await persistState();
  } else {
    await destroyTempRoom(channel.guild, config, found.roomId, 'TempVoice: phòng chính đã bị xóa');
    await persistState();
  }
}

// ========================
// 15 Room Action Methods
// ========================

export async function renameRoom(channel, room, newName, config = null) {
  const checked = validateAndCleanRoomName(newName, { extraToxicCheck: isToxicRoomName });
  if (!checked.ok) return { ok: false, message: `❌ ${checked.reason}` };

  const win = checkRenameWindow(renameHistory.get(channel.id) || [], Date.now());
  if (!win.allowed) {
    const mins = Math.floor(win.retryAfterSeconds / 60);
    const secs = win.retryAfterSeconds % 60;
    const waitText = mins > 0
      ? (secs > 0 ? `${mins} phút ${secs} giây` : `${mins} phút`)
      : `${secs} giây`;
    return {
      ok: false,
      message: `⏳ Giới hạn Discord: chỉ đổi tên tối đa 2 lần / 10 phút. Vui lòng thử lại sau **${waitText}**.`,
    };
  }

  await channel.setName(checked.name, `TempVoice rename by ${room.ownerId}`);
  renameHistory.set(channel.id, win.nextHistory);

  const cfg = config || (room.guildId ? await getGuildVoiceConfig(room.guildId) : null);
  if (cfg) {
    upsertUserPref(cfg, room.ownerId, { lastName: checked.name });
    await persistState();
  }
  return { ok: true, message: `✅ Đã đổi tên phòng thành **${checked.name}**.` };
}

export async function setRoomLimit(channel, room, rawLimit, config = null) {
  const parsed = parseRoomLimit(rawLimit);
  if (!parsed.ok) return { ok: false, message: `❌ ${parsed.error}` };

  await channel.setUserLimit(parsed.value, `TempVoice limit by ${room.ownerId}`);
  room.userLimit = parsed.value;
  const cfg = config || (room.guildId ? await getGuildVoiceConfig(room.guildId) : null);
  if (cfg) upsertUserPref(cfg, room.ownerId, { lastLimit: parsed.value });
  await persistState();
  return {
    ok: true,
    message: parsed.value === 0
      ? '✅ Đã đặt giới hạn: **Không giới hạn**.'
      : `✅ Đã đặt giới hạn phòng: **${parsed.value} người**.`,
  };
}

export async function setRoomBitrate(channel, room, rawKbps, config = null) {
  const kbps = Number.parseInt(String(rawKbps), 10);
  if (!Number.isFinite(kbps) || kbps < 8 || kbps > 384) {
    return { ok: false, message: '❌ Bitrate phải nằm trong khoảng **8–384 kbps**.' };
  }
  const maxBitrate = channel.guild?.maximumBitrate || 96000;
  const targetBitrate = Math.max(8000, Math.min(kbps * 1000, maxBitrate));
  const appliedKbps = Math.round(targetBitrate / 1000);

  await channel.setBitrate(targetBitrate, `TempVoice bitrate by ${room.ownerId}`);
  room.bitrate = targetBitrate;
  const cfg = config || (room.guildId ? await getGuildVoiceConfig(room.guildId) : null);
  if (cfg) upsertUserPref(cfg, room.ownerId, { lastBitrate: appliedKbps });
  await persistState();

  if (appliedKbps < kbps) {
    return {
      ok: true,
      message: `✅ Đã đặt chất lượng âm thanh **${appliedKbps} kbps** (giới hạn tối đa hiện tại của server là ${appliedKbps} kbps).`,
    };
  }
  return { ok: true, message: `✅ Đã đặt chất lượng âm thanh **${appliedKbps} kbps**.` };
}

export async function resetUserPrefs(guildId, userId) {
  const cfg = await getGuildVoiceConfig(guildId);
  const uid = String(userId || '');
  if (cfg.userPrefs?.[uid]) {
    delete cfg.userPrefs[uid];
    await persistState();
    return { ok: true, message: '✅ Đã xóa toàn bộ cài đặt ghi nhớ cá nhân TempVoice của bạn. Lần tạo phòng tới sẽ dùng mặc định.' };
  }
  return { ok: true, message: 'ℹ️ Bạn chưa có cài đặt ghi nhớ cá nhân nào để đặt lại.' };
}

export async function applyPrivacyMode(channel, room, mode) {
  const guild = channel.guild;
  // Refresh baseMemberRoleIds dynamically if empty
  if (!Array.isArray(room.baseMemberRoleIds) || room.baseMemberRoleIds.length === 0) {
    const parent = channel.parent;
    room.baseMemberRoleIds = detectBaseMemberRoleIds(
      parent?.permissionOverwrites?.cache || channel.permissionOverwrites.cache,
      guild.roles.cache,
      guild.id,
    );
  }

  const { nextRoomFlags, roleUpdates, summary } = computePrivacyPatch(room, mode);

  for (const update of roleUpdates) {
    await channel.permissionOverwrites.edit(update.targetId, update.perms, {
      type: 0,
      reason: `TempVoice privacy: ${mode}`,
    });
  }

  // Always keep owner overwrite explicit so they can never lock themselves out
  await channel.permissionOverwrites.edit(room.ownerId, {
    ViewChannel: true,
    Connect: true,
    Speak: true,
    SendMessages: true,
  }, { type: 1, reason: 'TempVoice: giữ quyền chủ phòng' });

  // Also ensure trusted users keep Connect/ViewChannel when locking or hiding
  if (mode === 'lock' || mode === 'invisible') {
    for (const trustedId of room.trustedUserIds || []) {
      await channel.permissionOverwrites.edit(trustedId, {
        ViewChannel: true,
        Connect: true,
        Speak: true,
      }, { type: 1, reason: 'TempVoice: giữ quyền người được tin cậy' }).catch(() => {});
    }
  }

  Object.assign(room, nextRoomFlags);
  await persistState();
  return { ok: true, message: summary };
}

export async function toggleWaitingRoom(channel, room, config) {
  const guild = channel.guild;

  if (room.waitingEnabled && room.waitingRoomId) {
    const existing = guild.channels.cache.get(room.waitingRoomId)
      || await guild.channels.fetch(room.waitingRoomId).catch(() => null);
    if (existing) {
      await existing.delete('TempVoice: tắt phòng chờ').catch(() => {});
    }
    room.waitingRoomId = null;
    room.waitingEnabled = false;
    await persistState();
    return { ok: true, message: '✅ Đã **tắt & xóa** phòng chờ.' };
  }

  // Create waiting room right below the main room using the category's base overwrites
  const overwrites = cloneCategoryOverwrites(channel.parent);
  if (!Array.isArray(room.baseMemberRoleIds) || room.baseMemberRoleIds.length === 0) {
    room.baseMemberRoleIds = detectBaseMemberRoleIds(
      channel.parent?.permissionOverwrites?.cache || channel.permissionOverwrites.cache,
      guild.roles.cache,
      guild.id,
    );
  }
  ensureOverwrite(overwrites, guild.id, 0, 0n, PermissionFlagsBits.Speak);
  for (const roleId of room.baseMemberRoleIds) {
    ensureOverwrite(overwrites, roleId, 0, 0n, PermissionFlagsBits.Speak);
  }
  const botId = guild.members.me?.id;
  if (botId) {
    ensureOverwrite(overwrites, botId, 1, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers, 0n);
  }
  // Ensure owner can see/join/speak in waiting room (no MoveMembers grant)
  ensureOverwrite(overwrites, room.ownerId, 1, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect | PermissionFlagsBits.Speak, 0n);

  const waitName = sanitizeRoomText(`⏳ Chờ • ${channel.name.replace(/^🔊\s*/, '')}`, 100) || '⏳ Phòng chờ';
  const waitChannel = await guild.channels.create({
    name: waitName,
    type: ChannelType.GuildVoice,
    parent: channel.parentId || config.categoryId || undefined,
    position: Math.max(0, (channel.position || 0) + 1),
    permissionOverwrites: overwrites,
    reason: `TempVoice waiting room for ${channel.id}`,
  });

  // Lock main room so non-trusted members enter the waiting room instead
  room.waitingRoomId = waitChannel.id;
  room.waitingEnabled = true;
  if (!room.locked) {
    await applyPrivacyMode(channel, room, 'lock');
  } else {
    await persistState();
  }

  return {
    ok: true,
    message: `✅ Đã **bật phòng chờ** <#${waitChannel.id}> và tự động khóa phòng chính. Khi có người vào phòng chờ, bot sẽ gửi nút **Cho vào / Từ chối** ngay trong chat của <#${channel.id}>.`,
  };
}

export async function openOrCreatePrivateChat(channel, room, config) {
  const guild = channel.guild;

  if (room.textThreadId) {
    const existing = guild.channels.cache.get(room.textThreadId)
      || await guild.channels.fetch(room.textThreadId).catch(() => null);
    if (existing) {
      return { ok: true, message: `💬 Kênh chat riêng của phòng bạn: <#${existing.id}>` };
    }
    room.textThreadId = null;
  }

  const interfaceChannel = guild.channels.cache.get(config.interfaceChannelId)
    || await guild.channels.fetch(config.interfaceChannelId).catch(() => null);

  if (interfaceChannel?.threads?.create) {
    try {
      const thread = await interfaceChannel.threads.create({
        name: sanitizeRoomText(`chat-${channel.name}`, 90) || `chat-${room.ownerId}`,
        type: ChannelType.PrivateThread,
        invitable: false,
        reason: `TempVoice private chat for ${channel.id}`,
      });
      await thread.members.add(room.ownerId).catch(() => {});
      for (const m of channel.members.values()) {
        if (!m.user?.bot && m.id !== room.ownerId) {
          await thread.members.add(m.id).catch(() => {});
        }
      }
      room.textThreadId = thread.id;
      await persistState();
      return { ok: true, message: `💬 Đã tạo thread chat riêng: <#${thread.id}> (tự động xóa khi phòng Voice trống).` };
    } catch (err) {
      logger?.warn?.(`[TempVoice] Không tạo được private thread, fallback sang voice chat: ${err.message}`);
    }
  }

  return {
    ok: true,
    message: `💬 Sử dụng trực tiếp kênh chat tích hợp của phòng tại <#${channel.id}> (gửi tin nhắn trong khung chat cạnh phòng Voice).`,
  };
}

export async function trustUsers(channel, room, userIds, config = null) {
  const added = [];
  for (const uid of userIds) {
    const id = String(uid);
    if (!id || id === room.ownerId) continue;
    room.blockedUserIds = room.blockedUserIds.filter((x) => x !== id);
    if (!room.trustedUserIds.includes(id)) room.trustedUserIds.push(id);
    await channel.permissionOverwrites.edit(id, {
      ViewChannel: true,
      Connect: true,
      Speak: true,
      SendMessages: true,
    }, { type: 1, reason: 'TempVoice: trust user' }).catch(() => {});
    added.push(id);
  }
  const cfg = config || (room.guildId ? await getGuildVoiceConfig(room.guildId) : null);
  if (cfg) {
    upsertUserPref(cfg, room.ownerId, {
      trustedUserIds: room.trustedUserIds,
      blockedUserIds: room.blockedUserIds,
    });
  }
  await persistState();
  if (!added.length) return { ok: false, message: 'ℹ️ Không có người dùng hợp lệ để thêm vào danh sách Tin cậy.' };
  return { ok: true, message: `🤝 Đã thêm vào danh sách Tin cậy: ${added.map((id) => `<@${id}>`).join(', ')}.` };
}

export async function untrustUsers(channel, room, userIds, config = null) {
  const removed = [];
  for (const uid of userIds) {
    const id = String(uid);
    if (!room.trustedUserIds.includes(id)) continue;
    room.trustedUserIds = room.trustedUserIds.filter((x) => x !== id);
    await channel.permissionOverwrites.delete(id, 'TempVoice: untrust user').catch(() => {});
    removed.push(id);
  }
  const cfg = config || (room.guildId ? await getGuildVoiceConfig(room.guildId) : null);
  if (cfg) {
    upsertUserPref(cfg, room.ownerId, { trustedUserIds: room.trustedUserIds });
  }
  await persistState();
  if (!removed.length) return { ok: false, message: 'ℹ️ Không tìm thấy người dùng nào trong danh sách Tin cậy.' };
  return { ok: true, message: `✅ Đã gỡ khỏi danh sách Tin cậy: ${removed.map((id) => `<@${id}>`).join(', ')}.` };
}

export async function inviteUsers(channel, room, userIds, inviterMember) {
  const invite = await channel.createInvite({
    maxAge: 3600,
    maxUses: 10,
    unique: true,
    reason: `TempVoice invite by ${inviterMember.id}`,
  });

  const sent = [];
  const failed = [];
  for (const uid of userIds) {
    const id = String(uid);
    if (!id || id === inviterMember.id) continue;
    await channel.permissionOverwrites.edit(id, {
      ViewChannel: true,
      Connect: true,
    }, { type: 1, reason: 'TempVoice: permit invited user' }).catch(() => {});
    if (!room.trustedUserIds.includes(id)) room.trustedUserIds.push(id);

    const target = await channel.guild.members.fetch(id).catch(() => null);
    if (!target || target.user?.bot) {
      failed.push(id);
      continue;
    }
    const ok = await target.send(
      `📨 **${inviterMember.displayName || inviterMember.user.username}** đã mời bạn tham gia phòng Voice **${channel.name}** tại **${channel.guild.name}**!\n👉 Vào ngay: ${invite.url}`,
    ).then(() => true).catch(() => false);
    if (ok) sent.push(id);
    else failed.push(id);
  }
  await persistState();

  const parts = [];
  if (sent.length) parts.push(`📨 Đã gửi lời mời DM tới: ${sent.map((id) => `<@${id}>`).join(', ')}.`);
  if (failed.length) parts.push(`⚠️ Không gửi được DM tới ${failed.map((id) => `<@${id}>`).join(', ')} (vẫn đã cấp quyền vào phòng).`);
  parts.push(`🔗 Link mời (1 giờ): ${invite.url}`);
  return { ok: true, message: parts.join('\n') };
}

export async function kickMember(channel, room, targetUserId) {
  const id = String(targetUserId || '');
  if (id === room.ownerId) return { ok: false, message: '❌ Không thể đuổi chủ phòng.' };
  const target = channel.members.get(id);
  if (!target) return { ok: false, message: 'ℹ️ Thành viên này hiện không ở trong phòng.' };
  if (isProtectedFromRoomModeration(target)) {
    return { ok: false, message: '🛡️ Không thể đuổi Staff hoặc Bot khỏi phòng Voice.' };
  }
  await target.voice.disconnect(`TempVoice kick by ${room.ownerId}`);
  return { ok: true, message: `👢 Đã đuổi <@${id}> khỏi phòng.` };
}

export async function setRoomRegion(channel, room, regionValue, config = null) {
  const meta = getRegionMeta(regionValue);
  await channel.setRTCRegion(meta.rtcRegion, `TempVoice region: ${meta.value}`);
  room.region = meta.value;
  const cfg = config || (room.guildId ? await getGuildVoiceConfig(room.guildId) : null);
  if (cfg) upsertUserPref(cfg, room.ownerId, { lastRegion: meta.value });
  await persistState();
  return { ok: true, message: `🌐 Đã chuyển vùng máy chủ Voice sang ${meta.emoji} **${meta.label}**.` };
}

export async function blockUsers(channel, room, userIds, config = null) {
  const blocked = [];
  const protectedIds = [];
  for (const uid of userIds) {
    const id = String(uid);
    if (!id || id === room.ownerId) continue;
    const member = channel.guild.members.cache.get(id)
      || await channel.guild.members.fetch(id).catch(() => null);
    if (member && isProtectedFromRoomModeration(member)) {
      protectedIds.push(id);
      continue;
    }
    room.trustedUserIds = room.trustedUserIds.filter((x) => x !== id);
    if (!room.blockedUserIds.includes(id)) room.blockedUserIds.push(id);
    await channel.permissionOverwrites.edit(id, {
      ViewChannel: false,
      Connect: false,
      SendMessages: false,
    }, { type: 1, reason: 'TempVoice: block user' }).catch(() => {});
    const target = channel.members.get(id);
    if (target) {
      await target.voice.disconnect(`TempVoice block by ${room.ownerId}`).catch(() => {});
    }
    blocked.push(id);
  }
  const cfg = config || (room.guildId ? await getGuildVoiceConfig(room.guildId) : null);
  if (cfg) {
    upsertUserPref(cfg, room.ownerId, {
      trustedUserIds: room.trustedUserIds,
      blockedUserIds: room.blockedUserIds,
    });
  }
  await persistState();

  const parts = [];
  if (blocked.length) {
    parts.push(`⛔ Đã chặn và ngắt kết nối (nếu đang trong phòng): ${blocked.map((id) => `<@${id}>`).join(', ')}.`);
  }
  if (protectedIds.length) {
    parts.push(`🛡️ Đã bỏ qua Staff/Bot được bảo vệ: ${protectedIds.map((id) => `<@${id}>`).join(', ')}.`);
  }
  if (!parts.length) return { ok: false, message: 'ℹ️ Không có người dùng hợp lệ để chặn.' };
  return { ok: blocked.length > 0, message: parts.join('\n') };
}

export async function unblockUsers(channel, room, userIds, config = null) {
  const unblocked = [];
  for (const uid of userIds) {
    const id = String(uid);
    if (!room.blockedUserIds.includes(id)) continue;
    room.blockedUserIds = room.blockedUserIds.filter((x) => x !== id);
    await channel.permissionOverwrites.delete(id, 'TempVoice: unblock user').catch(() => {});
    unblocked.push(id);
  }
  const cfg = config || (room.guildId ? await getGuildVoiceConfig(room.guildId) : null);
  if (cfg) {
    upsertUserPref(cfg, room.ownerId, { blockedUserIds: room.blockedUserIds });
  }
  await persistState();
  if (!unblocked.length) return { ok: false, message: 'ℹ️ Không tìm thấy người dùng nào trong danh sách Chặn.' };
  return { ok: true, message: `✅ Đã bỏ chặn: ${unblocked.map((id) => `<@${id}>`).join(', ')}.` };
}

export async function claimRoom(channel, room, claimantMember) {
  if (String(room.ownerId) === String(claimantMember.id)) {
    return { ok: false, message: 'ℹ️ Bạn đã là chủ phòng này rồi.' };
  }
  const ownerPresent = channel.members.has(room.ownerId);
  if (ownerPresent && !isTempVoiceAdmin(claimantMember)) {
    return { ok: false, message: `⛔ Chủ phòng <@${room.ownerId}> vẫn đang có mặt trong phòng nên bạn chưa thể nhận quyền.` };
  }
  const oldOwnerId = room.ownerId;
  room.ownerId = String(claimantMember.id);
  ownerLeftNotified.delete(channel.id);

  await channel.permissionOverwrites.edit(claimantMember.id, { ...OWNER_VOICE_ALLOW_OBJ }, {
    type: 1,
    reason: 'TempVoice: claim ownership',
  });
  if (oldOwnerId && !room.trustedUserIds.includes(String(oldOwnerId))) {
    await channel.permissionOverwrites.delete(oldOwnerId, 'TempVoice: old owner after claim').catch(() => {});
  }
  await persistState();
  return { ok: true, message: `👑 Bạn đã nhận quyền chủ phòng từ <@${oldOwnerId}>!` };
}

export async function transferRoom(channel, room, newOwnerId) {
  const id = String(newOwnerId || '');
  if (!id) return { ok: false, message: '❌ Người nhận không hợp lệ.' };
  if (id === room.ownerId) return { ok: false, message: 'ℹ️ Người này đã là chủ phòng.' };
  const target = channel.members.get(id);
  if (!target || target.user?.bot) {
    return { ok: false, message: '❌ Người nhận quyền chủ phòng phải đang ở trong phòng Voice (và không phải Bot).' };
  }

  const oldOwnerId = room.ownerId;
  room.ownerId = id;
  ownerLeftNotified.delete(channel.id);

  await channel.permissionOverwrites.edit(id, { ...OWNER_VOICE_ALLOW_OBJ }, {
    type: 1,
    reason: 'TempVoice: transfer ownership',
  });
  await channel.permissionOverwrites.delete(oldOwnerId, 'TempVoice: old owner after transfer').catch(() => {});
  await persistState();
  return { ok: true, message: `🔁 Đã chuyển quyền chủ phòng cho <@${id}>!` };
}

export async function deleteRoom(guild, config, roomId) {
  await destroyTempRoom(guild, config, roomId, 'TempVoice: chủ phòng xóa phòng');
  await persistState();
  return { ok: true, message: '🗑️ Đã xóa phòng Voice tạm thời.' };
}

export async function acceptWaitingMember(guild, roomId, targetUserId, { trust = false } = {}) {
  const config = await getGuildVoiceConfig(guild.id);
  const room = config.rooms?.[roomId];
  if (!room) return { ok: false, message: 'ℹ️ Phòng Voice không còn tồn tại.' };

  const mainChannel = guild.channels.cache.get(roomId)
    || await guild.channels.fetch(roomId).catch(() => null);
  if (!mainChannel) return { ok: false, message: 'ℹ️ Phòng Voice không còn tồn tại.' };

  await mainChannel.permissionOverwrites.edit(targetUserId, {
    ViewChannel: true,
    Connect: true,
    Speak: true,
    ...(trust ? { SendMessages: true } : {}),
  }, { type: 1, reason: trust ? 'TempVoice: waiting trust & accept' : 'TempVoice: waiting accept' });

  if (trust && !room.trustedUserIds.includes(String(targetUserId))) {
    room.trustedUserIds.push(String(targetUserId));
    await persistState();
  }

  const target = await guild.members.fetch(targetUserId).catch(() => null);
  if (target?.voice?.channelId === room.waitingRoomId) {
    await target.voice.setChannel(mainChannel, 'TempVoice: accepted from waiting room').catch(() => {});
  }
  return {
    ok: true,
    message: trust
      ? `🤝 Đã thêm <@${targetUserId}> vào **Tin cậy** và đưa vào phòng.`
      : `✅ Đã chấp nhận <@${targetUserId}> vào phòng.`,
  };
}

export async function rejectWaitingMember(guild, roomId, targetUserId) {
  const config = await getGuildVoiceConfig(guild.id);
  const room = config.rooms?.[roomId];
  if (!room) return { ok: false, message: 'ℹ️ Phòng Voice không còn tồn tại.' };

  const target = await guild.members.fetch(targetUserId).catch(() => null);
  if (target?.voice?.channelId === room.waitingRoomId) {
    await target.voice.disconnect('TempVoice: rejected from waiting room').catch(() => {});
  }
  return { ok: true, message: `❌ Đã từ chối <@${targetUserId}>.` };
}

export async function updateGuildVoiceSettings(guildId, patch = {}) {
  const config = await getGuildVoiceConfig(guildId);
  if (patch.enabled !== undefined) config.enabled = Boolean(patch.enabled);
  if (patch.creatorChannelName !== undefined) {
    config.creatorChannelName = sanitizeRoomText(patch.creatorChannelName, 100) || DEFAULT_TEMPVOICE_CREATOR_NAME;
  }
  if (patch.defaultRoomTemplate !== undefined) {
    config.defaultRoomTemplate = sanitizeRoomText(patch.defaultRoomTemplate, 100) || DEFAULT_TEMPVOICE_ROOM_TEMPLATE;
  }
  if (patch.defaultUserLimit !== undefined) {
    const parsed = parseRoomLimit(patch.defaultUserLimit);
    if (!parsed.ok) throw new Error(parsed.error);
    config.defaultUserLimit = parsed.value;
  }
  await persistState();
  return config;
}

export function getPermissionsCheckSummary(guild) {
  const perms = guild?.members?.me?.permissions;
  if (!perms) return [];
  const needed = [
    ['ManageChannels', PermissionsBitField.Flags.ManageChannels],
    ['MoveMembers', PermissionsBitField.Flags.MoveMembers],
    ['ManageRoles', PermissionsBitField.Flags.ManageRoles],
    ['CreatePrivateThreads', PermissionsBitField.Flags.CreatePrivateThreads],
    ['ManageMessages', PermissionsBitField.Flags.ManageMessages],
  ];
  return needed.filter(([, bit]) => !perms.has(bit)).map(([name]) => name);
}
