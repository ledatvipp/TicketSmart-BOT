// ========================
// TempVoice Core Logic (Pure Node ESM — Zero external npm dependencies)
// ========================

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const DEFAULT_TEMPVOICE_INTERFACE_CHANNEL_ID =
  process.env.TEMPVOICE_INTERFACE_CHANNEL_ID || '1390342105720684614';
export const DEFAULT_TEMPVOICE_CATEGORY_ID =
  process.env.TEMPVOICE_CATEGORY_ID || '1390342102163918960';
export const DEFAULT_TEMPVOICE_CREATOR_NAME = '➕・Tạo Phòng';
export const DEFAULT_TEMPVOICE_ROOM_TEMPLATE = '🔊 {user}';
export const DEFAULT_TEMPVOICE_STATE_PATH =
  process.env.TEMPVOICE_STATE_PATH || resolve(process.cwd(), 'uploads', 'tempvoice-state.json');

// Discord permission bitfields (as BigInt)
export const PERM_BITS = Object.freeze({
  Administrator: 1n << 3n,
  ManageChannels: 1n << 4n,
  ManageGuild: 1n << 5n,
  ViewChannel: 1n << 10n,
  SendMessages: 1n << 11n,
  Connect: 1n << 20n,
  Speak: 1n << 21n,
  MuteMembers: 1n << 22n,
  MoveMembers: 1n << 24n,
  ModerateMembers: 1n << 40n,
});

const STAFF_PERM_MASK =
  PERM_BITS.Administrator |
  PERM_BITS.ManageChannels |
  PERM_BITS.ManageGuild |
  PERM_BITS.MuteMembers |
  PERM_BITS.MoveMembers |
  PERM_BITS.ModerateMembers;

export const TEMPVOICE_REGIONS = Object.freeze([
  { value: 'auto', rtcRegion: null, label: 'Tự động (Auto)', description: 'Discord tự chọn máy chủ tốt nhất', emoji: '🌐' },
  { value: 'singapore', rtcRegion: 'singapore', label: 'Singapore', description: 'Độ trễ thấp nhất cho Việt Nam', emoji: '🇸🇬' },
  { value: 'hongkong', rtcRegion: 'hongkong', label: 'Hong Kong', description: 'Rất gần Việt Nam', emoji: '🇭🇰' },
  { value: 'japan', rtcRegion: 'japan', label: 'Japan', description: 'Khu vực Đông Á', emoji: '🇯🇵' },
  { value: 'sydney', rtcRegion: 'sydney', label: 'Sydney', description: 'Khu vực Châu Đại Dương', emoji: '🇦🇺' },
  { value: 'india', rtcRegion: 'india', label: 'India', description: 'Khu vực Nam Á', emoji: '🇮🇳' },
  { value: 'rotterdam', rtcRegion: 'rotterdam', label: 'Rotterdam', description: 'Khu vực Châu Âu', emoji: '🇳🇱' },
  { value: 'us-west', rtcRegion: 'us-west', label: 'US West', description: 'Bờ Tây Hoa Kỳ', emoji: '🇺🇸' },
  { value: 'us-east', rtcRegion: 'us-east', label: 'US East', description: 'Bờ Đông Hoa Kỳ', emoji: '🇺🇸' },
]);

export const TEMPVOICE_PRIVACY_OPTIONS = Object.freeze([
  { value: 'lock', label: 'Khóa phòng (Lock)', description: 'Chỉ bạn & người được Tin cậy mới vào được', emoji: '🔒' },
  { value: 'unlock', label: 'Mở khóa (Unlock)', description: 'Cho phép thành viên kết nối bình thường', emoji: '🔓' },
  { value: 'invisible', label: 'Ẩn phòng (Invisible)', description: 'Ẩn phòng khỏi danh sách kênh của thành viên', emoji: '👻' },
  { value: 'visible', label: 'Hiện phòng (Visible)', description: 'Hiển thị lại phòng với thành viên', emoji: '👁️' },
  { value: 'close_chat', label: 'Tắt chat (Close Chat)', description: 'Chặn gửi tin nhắn trong kênh chat của phòng', emoji: '🔇' },
  { value: 'open_chat', label: 'Mở chat (Open Chat)', description: 'Cho phép gửi tin nhắn trong kênh chat của phòng', emoji: '💬' },
]);

// Exact 5x3 TempVoice button order
export const TEMPVOICE_ACTIONS = Object.freeze([
  // Row 1
  { key: 'name', row: 1, emojiName: 'tv_name', unicode: '✏️', labelEn: 'NAME', labelVi: 'Đổi tên', accentColor: '#E2E8F0' },
  { key: 'limit', row: 1, emojiName: 'tv_limit', unicode: '👥', labelEn: 'LIMIT', labelVi: 'Giới hạn', accentColor: '#CBD5E1' },
  { key: 'privacy', row: 1, emojiName: 'tv_privacy', unicode: '🔒', labelEn: 'PRIVACY', labelVi: 'Riêng tư', accentColor: '#F43F5E' },
  { key: 'waiting', row: 1, emojiName: 'tv_waiting', unicode: '⏳', labelEn: 'WAITING ROOM', labelVi: 'Phòng chờ', accentColor: '#F59E0B' },
  { key: 'chat', row: 1, emojiName: 'tv_chat', unicode: '💬', labelEn: 'CHAT', labelVi: 'Chat riêng', accentColor: '#E2E8F0' },
  // Row 2
  { key: 'trust', row: 2, emojiName: 'tv_trust', unicode: '➕', labelEn: 'TRUST', labelVi: 'Tin cậy', accentColor: '#22C55E' },
  { key: 'untrust', row: 2, emojiName: 'tv_untrust', unicode: '➖', labelEn: 'UNTRUST', labelVi: 'Bỏ tin cậy', accentColor: '#94A3B8' },
  { key: 'invite', row: 2, emojiName: 'tv_invite', unicode: '📨', labelEn: 'INVITE', labelVi: 'Mời vào', accentColor: '#22C55E' },
  { key: 'kick', row: 2, emojiName: 'tv_kick', unicode: '👢', labelEn: 'KICK', labelVi: 'Đuổi ra', accentColor: '#EF4444' },
  { key: 'region', row: 2, emojiName: 'tv_region', unicode: '🌐', labelEn: 'REGION', labelVi: 'Vùng SV', accentColor: '#CBD5E1' },
  // Row 3
  { key: 'block', row: 3, emojiName: 'tv_block', unicode: '⛔', labelEn: 'BLOCK', labelVi: 'Chặn', accentColor: '#EF4444' },
  { key: 'unblock', row: 3, emojiName: 'tv_unblock', unicode: '✅', labelEn: 'UNBLOCK', labelVi: 'Bỏ chặn', accentColor: '#94A3B8' },
  { key: 'claim', row: 3, emojiName: 'tv_claim', unicode: '👑', labelEn: 'CLAIM', labelVi: 'Nhận chủ', accentColor: '#FACC15' },
  { key: 'transfer', row: 3, emojiName: 'tv_transfer', unicode: '🔁', labelEn: 'TRANSFER', labelVi: 'Chuyển chủ', accentColor: '#F59E0B' },
  { key: 'delete', row: 3, emojiName: 'tv_delete', unicode: '🗑️', labelEn: 'DELETE', labelVi: 'Xóa phòng', accentColor: '#EF4444' },
]);

export function sanitizeRoomText(raw, maxLen = 100) {
  const cleaned = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return [...cleaned].slice(0, maxLen).join('');
}

export function formatRoomName(template, memberName) {
  const safeTemplate = sanitizeRoomText(template || DEFAULT_TEMPVOICE_ROOM_TEMPLATE, 100) || DEFAULT_TEMPVOICE_ROOM_TEMPLATE;
  const safeMember = sanitizeRoomText(memberName || 'Thành viên', 60) || 'Thành viên';
  const rendered = safeTemplate.replace(/\{user\}/gi, safeMember);
  return sanitizeRoomText(rendered, 100) || `🔊 ${safeMember}`.slice(0, 100);
}

export function parseRoomLimit(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: false, value: null, error: 'Vui lòng nhập số từ 0 đến 99 (0 = không giới hạn).' };
  if (!/^\d{1,3}$/.test(text)) {
    return { ok: false, value: null, error: 'Giới hạn người dùng phải là số nguyên từ 0 đến 99.' };
  }
  const num = Number.parseInt(text, 10);
  if (!Number.isFinite(num) || num < 0 || num > 99) {
    return { ok: false, value: null, error: 'Giới hạn người dùng phải nằm trong khoảng 0 đến 99 (0 = không giới hạn).' };
  }
  return { ok: true, value: num, error: null };
}

export function normalizeGuildVoiceConfig(raw = {}, guildId = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rooms = {};
  if (src.rooms && typeof src.rooms === 'object') {
    for (const [roomId, room] of Object.entries(src.rooms)) {
      if (!room || typeof room !== 'object') continue;
      rooms[String(roomId)] = {
        channelId: String(room.channelId || roomId),
        guildId: String(room.guildId || guildId || ''),
        ownerId: String(room.ownerId || ''),
        waitingRoomId: room.waitingRoomId ? String(room.waitingRoomId) : null,
        textThreadId: room.textThreadId ? String(room.textThreadId) : null,
        locked: Boolean(room.locked),
        hidden: Boolean(room.hidden),
        chatClosed: Boolean(room.chatClosed),
        waitingEnabled: Boolean(room.waitingEnabled),
        userLimit: Number.isInteger(room.userLimit) ? Math.max(0, Math.min(99, room.userLimit)) : 0,
        region: room.region ? String(room.region) : 'auto',
        trustedUserIds: Array.isArray(room.trustedUserIds) ? [...new Set(room.trustedUserIds.map(String))] : [],
        blockedUserIds: Array.isArray(room.blockedUserIds) ? [...new Set(room.blockedUserIds.map(String))] : [],
        baseMemberRoleIds: Array.isArray(room.baseMemberRoleIds) ? [...new Set(room.baseMemberRoleIds.map(String))] : [],
        createdAt: Number(room.createdAt) || Date.now(),
      };
    }
  }

  return {
    guildId: String(src.guildId || guildId || ''),
    enabled: src.enabled !== false,
    categoryId: String(src.categoryId || DEFAULT_TEMPVOICE_CATEGORY_ID),
    interfaceChannelId: String(src.interfaceChannelId || DEFAULT_TEMPVOICE_INTERFACE_CHANNEL_ID),
    interfaceMessageId: src.interfaceMessageId ? String(src.interfaceMessageId) : null,
    creatorChannelId: src.creatorChannelId ? String(src.creatorChannelId) : null,
    creatorChannelName: sanitizeRoomText(src.creatorChannelName || DEFAULT_TEMPVOICE_CREATOR_NAME, 100) || DEFAULT_TEMPVOICE_CREATOR_NAME,
    defaultRoomTemplate: sanitizeRoomText(src.defaultRoomTemplate || DEFAULT_TEMPVOICE_ROOM_TEMPLATE, 100) || DEFAULT_TEMPVOICE_ROOM_TEMPLATE,
    defaultUserLimit: Number.isInteger(src.defaultUserLimit) ? Math.max(0, Math.min(99, src.defaultUserLimit)) : 0,
    defaultBitrate: Number.isInteger(src.defaultBitrate) ? Math.max(8000, Math.min(384000, src.defaultBitrate)) : 64000,
    rooms,
  };
}

function toBigIntBitfield(val) {
  if (typeof val === 'bigint') return val;
  if (val && typeof val.bitfield === 'bigint') return val.bitfield;
  if (val && typeof val.bitfield === 'number') return BigInt(val.bitfield);
  if (val && typeof val.bitfield === 'string' && /^\d+$/.test(val.bitfield)) return BigInt(val.bitfield);
  if (typeof val === 'number' && Number.isFinite(val)) return BigInt(Math.trunc(val));
  if (typeof val === 'string' && /^\d+$/.test(val)) return BigInt(val);
  return 0n;
}

function getCollectionValues(col) {
  if (!col) return [];
  if (Array.isArray(col)) return col;
  if (typeof col.values === 'function') return [...col.values()];
  if (typeof col === 'object') return Object.values(col);
  return [];
}

function lookupRole(rolesById, roleId) {
  if (!rolesById) return null;
  if (typeof rolesById.get === 'function') return rolesById.get(roleId) || null;
  return rolesById[roleId] || null;
}

/**
 * Auto-detect non-staff base member role IDs (e.g., `Xác thực`) that explicitly allow
 * ViewChannel or Connect on the Voice category. Needed so Lock/Hide/CloseChat also
 * deny those roles instead of only denying @everyone.
 */
export function detectBaseMemberRoleIds(overwrites, rolesById, guildId) {
  const list = getCollectionValues(overwrites);
  const result = new Set();

  for (const ow of list) {
    if (!ow) continue;
    const id = String(ow.id || '');
    if (!id || id === String(guildId || '')) continue;
    // type: 0 = role in Discord API / discord.js OverwriteType.Role
    const isRole = ow.type === 0 || ow.type === 'role';
    if (!isRole) continue;

    const allow = toBigIntBitfield(ow.allow);
    const grantsAccess = (allow & PERM_BITS.ViewChannel) !== 0n || (allow & PERM_BITS.Connect) !== 0n;
    if (!grantsAccess) continue;

    const role = lookupRole(rolesById, id);
    if (!role) continue;
    if (role.managed) continue;

    const rolePerms = toBigIntBitfield(role.permissions);
    const isStaff = (rolePerms & STAFF_PERM_MASK) !== 0n;
    if (isStaff) continue;

    result.add(id);
  }

  return [...result];
}

/**
 * Compute exact permission overwrites delta for @everyone and all baseMemberRoleIds
 * for each of the 6 TempVoice privacy modes.
 * Note: `null` means reset overwrite flag to inherit/default.
 */
export function computePrivacyPatch(room, mode) {
  const safeRoom = room || {};
  const nextRoomFlags = {
    locked: Boolean(safeRoom.locked),
    hidden: Boolean(safeRoom.hidden),
    chatClosed: Boolean(safeRoom.chatClosed),
  };

  let permDelta = {};
  let summary = '';

  switch (mode) {
    case 'lock':
      nextRoomFlags.locked = true;
      permDelta = { Connect: false };
      summary = '🔒 Đã **khóa phòng**. Chỉ bạn và người được Tin cậy mới có thể kết nối.';
      break;
    case 'unlock':
      nextRoomFlags.locked = false;
      permDelta = { Connect: true };
      summary = '🔓 Đã **mở khóa phòng**. Thành viên đã xác thực có thể kết nối bình thường.';
      break;
    case 'invisible':
      nextRoomFlags.hidden = true;
      permDelta = { ViewChannel: false };
      summary = '👻 Đã **ẩn phòng**. Thành viên thường không thể nhìn thấy phòng này.';
      break;
    case 'visible':
      nextRoomFlags.hidden = false;
      permDelta = { ViewChannel: true };
      summary = '👁️ Đã **hiện phòng**. Thành viên đã xác thực có thể nhìn thấy lại phòng này.';
      break;
    case 'close_chat':
      nextRoomFlags.chatClosed = true;
      permDelta = { SendMessages: false };
      summary = '🔇 Đã **tắt chat**. Thành viên thường không thể nhắn tin trong kênh chat của phòng.';
      break;
    case 'open_chat':
      nextRoomFlags.chatClosed = false;
      permDelta = { SendMessages: true };
      summary = '💬 Đã **mở chat**. Thành viên có thể nhắn tin lại bình thường.';
      break;
    default:
      throw new Error(`Chế độ riêng tư không hợp lệ: ${mode}`);
  }

  const guildId = String(safeRoom.guildId || '');
  const baseRoleIds = Array.isArray(safeRoom.baseMemberRoleIds)
    ? [...new Set(safeRoom.baseMemberRoleIds.map(String).filter((id) => id && id !== guildId))]
    : [];

  // For @everyone: never grant ViewChannel/Connect=true if baseMemberRoleIds are used
  // (keep @everyone denied so unverified members stay gated behind Xác thực).
  const everyoneDelta = {};
  for (const [k, v] of Object.entries(permDelta)) {
    if (v === false) {
      everyoneDelta[k] = false;
    } else if (baseRoleIds.length === 0) {
      everyoneDelta[k] = null;
    } else if (k === 'SendMessages') {
      everyoneDelta[k] = null;
    }
    // When baseRoleIds exist, leave @everyone ViewChannel/Connect untouched on unlock/visible!
  }

  const roleUpdates = [];
  if (guildId && Object.keys(everyoneDelta).length > 0) {
    roleUpdates.push({ targetId: guildId, isEveryone: true, perms: everyoneDelta });
  }
  for (const roleId of baseRoleIds) {
    roleUpdates.push({ targetId: roleId, isEveryone: false, perms: { ...permDelta } });
  }

  return { nextRoomFlags, roleUpdates, summary };
}

export function getRegionMeta(regionValue) {
  const key = String(regionValue || 'auto').toLowerCase();
  return TEMPVOICE_REGIONS.find((r) => r.value === key) || TEMPVOICE_REGIONS[0];
}

/**
 * Atomic JSON file store with serialized write queue (.tmp + rename).
 */
export function createStateStore(filePath = DEFAULT_TEMPVOICE_STATE_PATH) {
  let writeChain = Promise.resolve();

  async function load() {
    try {
      const raw = await readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return { version: 1, guilds: {} };
      const guilds = {};
      if (parsed.guilds && typeof parsed.guilds === 'object') {
        for (const [gid, cfg] of Object.entries(parsed.guilds)) {
          guilds[String(gid)] = normalizeGuildVoiceConfig(cfg, String(gid));
        }
      }
      return { version: 1, guilds };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { version: 1, guilds: {} };
      }
      return { version: 1, guilds: {} };
    }
  }

  function save(state) {
    const payload = JSON.stringify(
      { version: 1, updatedAt: Date.now(), guilds: state?.guilds || {} },
      null,
      2,
    );
    writeChain = writeChain
      .catch(() => {})
      .then(async () => {
        await mkdir(dirname(filePath), { recursive: true });
        const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(tmpPath, payload, 'utf8');
        await rename(tmpPath, filePath);
      });
    return writeChain;
  }

  return { filePath, load, save };
}
