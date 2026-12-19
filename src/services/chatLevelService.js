import crypto from 'crypto';
import { prisma } from '../lib/db.js';
import { ValidationError, cleanBoolean, cleanDiscordId, cleanInteger, cleanString, parseJsonObject } from '../api/security/validation.js';
import { chatLevelAheadWhere, chatLevelRankOrderBy } from './chatLevelRankPolicy.js';
import { RANK_TIERS, getRankTier } from './chatLevelTiers.js';

export const DEFAULT_CHAT_LEVEL_CONFIG = Object.freeze({
  version: 1,
  enabled: false,
  requiredVerifiedRoleIds: ['1543196526946291783'],
  allowedChannelIds: [],
  xpPerMessage: 20,
  minContentLength: 10,
  cooldownSeconds: 60,
  similarityWindow: 10,
  similarityThreshold: 0.7,
  profanityTerms: ['đm', 'dmm', 'dcm', 'vcl', 'clm', 'fuck', 'shit', 'bitch'],
  profanityXpMultiplier: 0.5,
  levelRoles: [],
  rewardSpins: 1,
  rewardMilestones: [],
  minecraftServiceId: 'default',
  maxRewardAttempts: 12,
  rewardRetryBaseSeconds: 60,
  announcementEnabled: true,
  announcementChannelId: null,
  imageEnabled: true,
  accentColor: '#5865F2',
  adminRoleIds: [],
  globalXpMultiplier: 1.0,
  roleMultipliers: [],
  streakBonusEnabled: true,
  happyHourEnabled: false,
  happyHourStart: 20,
  happyHourEnd: 22,
  happyHourMultiplier: 2.0,
  qualityBonusEnabled: true,
  qualityBonusXp: 5,
  dailyCapXp: 0,
  chatGames: {
    enabled: false,
    channelId: null,
    fallbackChannelName: 'chat-chung',
    intervalMinMinutes: 25,
    intervalMaxMinutes: 35,
    answerWindowSeconds: 60,
    bonusExperienceMin: 50,
    bonusExperienceMax: 60,
    categories: ['minecraft', 'vietnam', 'arithmetic'],
    noRepeatWindow: 10,
    maxAttemptsPerUser: 5,
    attemptCooldownSeconds: 1,
    requireVerifiedRole: true,
    announceExpiredAnswer: true,
    leaderboardLimit: 10,
  },
});

const MAX_CONFIG_BYTES = 20_000;
const DISCORD_ID = /^\d{15,22}$/;
const MINECRAFT_SERVICE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_REWARD_RETRY_SECONDS = 86_400;
// Discord dispatches message events concurrently. SQLite serializes writes, but an
// absolute profile update still loses progress when two transactions read the same
// profile first. Keep each guild/user award transition ordered in this bot process.
const awardQueues = new Map();

export async function withChatAwardQueue(guildId, userId, operation) {
  const key = `${guildId}:${userId}`;
  const previous = awardQueues.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  awardQueues.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    // Do not remove a successor's queue entry.
    if (awardQueues.get(key) === current) awardQueues.delete(key);
  }
}

function idArray(value, label, maxItems = 50) {
  const values = Array.isArray(value) ? value : [];
  if (values.length > maxItems) throw new ValidationError(`${label} không được vượt quá ${maxItems} mục`);
  return [...new Set(values.map((id) => cleanDiscordId(id, label)))];
}

function optionalId(value, label) {
  if (value === null || value === undefined || value === '') return null;
  return cleanDiscordId(value, label);
}

function minecraftServiceId(value) {
  const id = cleanString(value, { min: 1, max: 64, allowEmpty: false, field: 'Minecraft service ID' });
  if (!MINECRAFT_SERVICE_ID.test(id)) throw new ValidationError('Minecraft service ID chỉ gồm chữ, số, dấu chấm, gạch dưới hoặc gạch ngang');
  return id;
}

function profanityTerms(value) {
  const values = value ?? DEFAULT_CHAT_LEVEL_CONFIG.profanityTerms;
  if (!Array.isArray(values)) throw new ValidationError('Danh sách từ giảm XP phải là một mảng');
  if (values.length > 100) throw new ValidationError('Danh sách từ giảm XP không được vượt quá 100 mục');
  const unique = new Map();
  for (const value of values) {
    if (typeof value !== 'string') throw new ValidationError('Từ giảm XP phải là chuỗi ký tự');
    const term = cleanString(value, { min: 1, max: 64, allowEmpty: false, field: 'Từ giảm XP' });
    const normalized = normalizeChatContent(term);
    if (!normalized) throw new ValidationError('Từ giảm XP phải chứa chữ hoặc số');
    if (!unique.has(normalized)) unique.set(normalized, term);
  }
  return [...unique.values()];
}

function profanityXpMultiplier(value) {
  const multiplier = Number(value ?? DEFAULT_CHAT_LEVEL_CONFIG.profanityXpMultiplier);
  if (!Number.isFinite(multiplier) || multiplier < 0.1 || multiplier > 0.9) {
    throw new ValidationError('Tỷ lệ XP khi có từ giảm XP phải từ 0.1 đến 0.9');
  }
  return multiplier;
}

function roleMultipliers(value) {
  const values = Array.isArray(value) ? value : [];
  if (values.length > 50) throw new ValidationError('Role multipliers không được vượt quá 50 mục');
  return values.map((item) => {
    const roleId = cleanDiscordId(item?.roleId, 'Role multiplier roleId');
    const multiplier = Number(item?.multiplier ?? 1.0);
    if (!Number.isFinite(multiplier) || multiplier < 1.0 || multiplier > 5.0) {
      throw new ValidationError('Hệ số nhân role multiplier phải từ 1.0 đến 5.0');
    }
    return { roleId, multiplier: Math.round(multiplier * 100) / 100 };
  }).filter((item, index, self) => index === self.findIndex((t) => t.roleId === item.roleId));
}

function globalXpMultiplier(value) {
  const multiplier = Number(value ?? DEFAULT_CHAT_LEVEL_CONFIG.globalXpMultiplier ?? 1.0);
  if (!Number.isFinite(multiplier) || multiplier < 1.0 || multiplier > 5.0) {
    throw new ValidationError('Hệ số nhân toàn cục globalXpMultiplier phải từ 1.0 đến 5.0');
  }
  return Math.round(multiplier * 100) / 100;
}

function happyHourMultiplierValue(value) {
  const multiplier = Number(value ?? DEFAULT_CHAT_LEVEL_CONFIG.happyHourMultiplier ?? 2.0);
  if (!Number.isFinite(multiplier) || multiplier < 1.0 || multiplier > 5.0) {
    throw new ValidationError('Hệ số Giờ Vàng happyHourMultiplier phải từ 1.0 đến 5.0');
  }
  return Math.round(multiplier * 100) / 100;
}

function normalizeChatGamesConfig(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const categories = Array.isArray(source.categories) ? source.categories : DEFAULT_CHAT_LEVEL_CONFIG.chatGames.categories;
  const allowedCategories = ['minecraft', 'vietnam', 'arithmetic', 'scramble'];
  const normalizedCategories = [...new Set(categories.map((item) => String(item).trim().toLowerCase()))]
    .filter((item) => allowedCategories.includes(item));
  if (!normalizedCategories.length) throw new ValidationError('ChatGames cần ít nhất một chủ đề hợp lệ');
  const minMinutes = cleanInteger(source.intervalMinMinutes ?? DEFAULT_CHAT_LEVEL_CONFIG.chatGames.intervalMinMinutes, {
    min: 1, max: 1440, field: 'ChatGames intervalMinMinutes',
  });
  const maxMinutes = cleanInteger(source.intervalMaxMinutes ?? DEFAULT_CHAT_LEVEL_CONFIG.chatGames.intervalMaxMinutes, {
    min: minMinutes, max: 1440, field: 'ChatGames intervalMaxMinutes',
  });
  const bonusMin = cleanInteger(source.bonusExperienceMin ?? DEFAULT_CHAT_LEVEL_CONFIG.chatGames.bonusExperienceMin, {
    min: 1, max: 1000, field: 'ChatGames bonusExperienceMin',
  });
  const bonusMax = cleanInteger(source.bonusExperienceMax ?? DEFAULT_CHAT_LEVEL_CONFIG.chatGames.bonusExperienceMax, {
    min: bonusMin, max: 1000, field: 'ChatGames bonusExperienceMax',
  });
  const channelId = source.channelId === null || source.channelId === undefined || source.channelId === ''
    ? null : cleanDiscordId(source.channelId, 'ChatGames channel ID');
  const fallbackChannelName = cleanString(source.fallbackChannelName ?? DEFAULT_CHAT_LEVEL_CONFIG.chatGames.fallbackChannelName, {
    min: 1, max: 100, allowEmpty: false, field: 'ChatGames fallback channel',
  });
  return {
    ...DEFAULT_CHAT_LEVEL_CONFIG.chatGames,
    ...source,
    enabled: cleanBoolean(source.enabled, DEFAULT_CHAT_LEVEL_CONFIG.chatGames.enabled),
    channelId,
    fallbackChannelName,
    intervalMinMinutes: minMinutes,
    intervalMaxMinutes: maxMinutes,
    answerWindowSeconds: cleanInteger(source.answerWindowSeconds ?? DEFAULT_CHAT_LEVEL_CONFIG.chatGames.answerWindowSeconds, {
      min: 10, max: 600, field: 'ChatGames answerWindowSeconds',
    }),
    bonusExperienceMin: bonusMin,
    bonusExperienceMax: bonusMax,
    categories: normalizedCategories,
    noRepeatWindow: cleanInteger(source.noRepeatWindow ?? DEFAULT_CHAT_LEVEL_CONFIG.chatGames.noRepeatWindow, {
      min: 0, max: 100, field: 'ChatGames noRepeatWindow',
    }),
    maxAttemptsPerUser: cleanInteger(source.maxAttemptsPerUser ?? DEFAULT_CHAT_LEVEL_CONFIG.chatGames.maxAttemptsPerUser, {
      min: 1, max: 30, field: 'ChatGames maxAttemptsPerUser',
    }),
    attemptCooldownSeconds: cleanInteger(source.attemptCooldownSeconds ?? DEFAULT_CHAT_LEVEL_CONFIG.chatGames.attemptCooldownSeconds, {
      min: 0, max: 30, field: 'ChatGames attemptCooldownSeconds',
    }),
    requireVerifiedRole: cleanBoolean(source.requireVerifiedRole, DEFAULT_CHAT_LEVEL_CONFIG.chatGames.requireVerifiedRole),
    announceExpiredAnswer: cleanBoolean(source.announceExpiredAnswer, DEFAULT_CHAT_LEVEL_CONFIG.chatGames.announceExpiredAnswer),
    leaderboardLimit: cleanInteger(source.leaderboardLimit ?? DEFAULT_CHAT_LEVEL_CONFIG.chatGames.leaderboardLimit, {
      min: 1, max: 20, field: 'ChatGames leaderboardLimit',
    }),
  };
}

export { RANK_TIERS, getRankTier };

export function calculateMemberMultiplier(memberRoleIds = [], config = {}) {
  let multiplier = Number(config.globalXpMultiplier ?? 1.0);
  if (!Number.isFinite(multiplier) || multiplier < 1.0) multiplier = 1.0;

  const roleMultipliersList = Array.isArray(config.roleMultipliers) ? config.roleMultipliers : [];
  let bestRoleMultiplier = 1.0;
  if (Array.isArray(memberRoleIds) && memberRoleIds.length && roleMultipliersList.length) {
    const roleSet = new Set(memberRoleIds.map(String));
    for (const item of roleMultipliersList) {
      if (item?.roleId && roleSet.has(String(item.roleId))) {
        const val = Number(item.multiplier);
        if (Number.isFinite(val) && val > bestRoleMultiplier) {
          bestRoleMultiplier = val;
        }
      }
    }
  }
  return Math.min(10.0, Math.round(multiplier * bestRoleMultiplier * 100) / 100);
}

const VN_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

function vnDayIndex(date) {
  const ms = new Date(date).getTime();
  return Number.isFinite(ms) ? Math.floor((ms + VN_OFFSET_MS) / DAY_MS) : 0;
}

function vnTimeParts(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return null;
  const shifted = new Date(date.getTime() + VN_OFFSET_MS);
  return {
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    dayStartUtcMs: Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - VN_OFFSET_MS,
  };
}

export function calculateDailyChatStreak(lastAwardedAt, now = new Date()) {
  if (!lastAwardedAt) return { isNewDay: true, streakBonus: 0 };
  const diffMs = now.getTime() - new Date(lastAwardedAt).getTime();
  const hours = diffMs / 3_600_000;
  const dayDiff = vnDayIndex(now) - vnDayIndex(lastAwardedAt);
  if ((hours >= 18 && hours <= 48) || (dayDiff === 1 && hours >= 0 && hours <= 48)) {
    return { isNewDay: true, streakBonus: 5 };
  }
  return { isNewDay: false, streakBonus: 0 };
}

function buildChatLevelConfig(value) {
  const source = value === undefined ? {} : parseJsonObject(value, {});
  const sourceJson = JSON.stringify(source);
  if (Buffer.byteLength(sourceJson, 'utf8') > MAX_CONFIG_BYTES) throw new ValidationError('Chat level config quá lớn');
  // Config is returned to the dashboard and bot. Credentials must never enter it,
  // including via extension objects submitted directly to the API.
  const pending = [source];
  while (pending.length) {
    const item = pending.pop();
    for (const [key, child] of Object.entries(item)) {
      if (/(?:token|secret|password|api[_-]?key|credential|(?:private|signing|encryption)[_-]?key)/i.test(key)) {
        throw new ValidationError('Cấu hình Level Chat không được chứa token, secret, mật khẩu hoặc API key');
      }
      if (child && typeof child === 'object') pending.push(child);
    }
  }
  const accentColor = source.accentColor ?? DEFAULT_CHAT_LEVEL_CONFIG.accentColor;
  if (typeof accentColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(accentColor)) {
    throw new ValidationError('Màu Level Chat phải có dạng #RRGGBB');
  }
  const requestedSimilarityThreshold = Number(source.similarityThreshold ?? DEFAULT_CHAT_LEVEL_CONFIG.similarityThreshold);
  if (!Number.isFinite(requestedSimilarityThreshold) || requestedSimilarityThreshold < 0.5 || requestedSimilarityThreshold > 1) {
    throw new ValidationError('Ngưỡng tương đồng phải từ 0.5 đến 1');
  }
  const config = {
    ...DEFAULT_CHAT_LEVEL_CONFIG,
    ...source,
    version: 1,
    enabled: cleanBoolean(source.enabled, DEFAULT_CHAT_LEVEL_CONFIG.enabled),
    requiredVerifiedRoleIds: idArray(source.requiredVerifiedRoleIds ?? DEFAULT_CHAT_LEVEL_CONFIG.requiredVerifiedRoleIds, 'Verified role ID'),
    allowedChannelIds: idArray(source.allowedChannelIds ?? [], 'Allowed channel ID', 100),
    xpPerMessage: cleanInteger(source.xpPerMessage ?? DEFAULT_CHAT_LEVEL_CONFIG.xpPerMessage, { min: 1, max: 100, field: 'XP mỗi tin nhắn' }),
    minContentLength: cleanInteger(source.minContentLength ?? DEFAULT_CHAT_LEVEL_CONFIG.minContentLength, { min: 1, max: 1000, field: 'Độ dài tối thiểu' }),
    cooldownSeconds: cleanInteger(source.cooldownSeconds ?? DEFAULT_CHAT_LEVEL_CONFIG.cooldownSeconds, { min: 0, max: 3600, field: 'Cooldown' }),
    similarityWindow: cleanInteger(source.similarityWindow ?? DEFAULT_CHAT_LEVEL_CONFIG.similarityWindow, { min: 1, max: 100, field: 'Cửa sổ so sánh' }),
    // Older 0.9 configs remain valid but are tightened to the 70% anti-repeat guarantee.
    similarityThreshold: Math.min(DEFAULT_CHAT_LEVEL_CONFIG.similarityThreshold, requestedSimilarityThreshold),
    profanityTerms: profanityTerms(source.profanityTerms),
    profanityXpMultiplier: profanityXpMultiplier(source.profanityXpMultiplier),
    minecraftServiceId: minecraftServiceId(source.minecraftServiceId ?? DEFAULT_CHAT_LEVEL_CONFIG.minecraftServiceId),
    maxRewardAttempts: cleanInteger(source.maxRewardAttempts ?? DEFAULT_CHAT_LEVEL_CONFIG.maxRewardAttempts, { min: 1, max: 100, field: 'Số lần thử thưởng tối đa' }),
    rewardRetryBaseSeconds: cleanInteger(source.rewardRetryBaseSeconds ?? DEFAULT_CHAT_LEVEL_CONFIG.rewardRetryBaseSeconds, { min: 1, max: 3600, field: 'Thời gian retry thưởng cơ bản' }),
    announcementEnabled: cleanBoolean(source.announcementEnabled, DEFAULT_CHAT_LEVEL_CONFIG.announcementEnabled),
    imageEnabled: cleanBoolean(source.imageEnabled, DEFAULT_CHAT_LEVEL_CONFIG.imageEnabled),
    accentColor: accentColor.toUpperCase(),
    announcementChannelId: optionalId(source.announcementChannelId, 'Announcement channel ID'),
    adminRoleIds: idArray(source.adminRoleIds ?? [], 'Admin role ID'),
    globalXpMultiplier: globalXpMultiplier(source.globalXpMultiplier),
    roleMultipliers: roleMultipliers(source.roleMultipliers),
    streakBonusEnabled: cleanBoolean(source.streakBonusEnabled, DEFAULT_CHAT_LEVEL_CONFIG.streakBonusEnabled),
    happyHourEnabled: cleanBoolean(source.happyHourEnabled, DEFAULT_CHAT_LEVEL_CONFIG.happyHourEnabled),
    happyHourStart: cleanInteger(source.happyHourStart ?? DEFAULT_CHAT_LEVEL_CONFIG.happyHourStart, { min: 0, max: 23, field: 'Giờ bắt đầu Giờ Vàng' }),
    happyHourEnd: cleanInteger(source.happyHourEnd ?? DEFAULT_CHAT_LEVEL_CONFIG.happyHourEnd, { min: 0, max: 23, field: 'Giờ kết thúc Giờ Vàng' }),
    happyHourMultiplier: happyHourMultiplierValue(source.happyHourMultiplier),
    qualityBonusEnabled: cleanBoolean(source.qualityBonusEnabled, DEFAULT_CHAT_LEVEL_CONFIG.qualityBonusEnabled),
    qualityBonusXp: cleanInteger(source.qualityBonusXp ?? DEFAULT_CHAT_LEVEL_CONFIG.qualityBonusXp, { min: 0, max: 50, field: 'Thưởng tin nhắn chất lượng' }),
    dailyCapXp: cleanInteger(source.dailyCapXp ?? DEFAULT_CHAT_LEVEL_CONFIG.dailyCapXp, { min: 0, max: 100_000, field: 'Giới hạn XP ngày' }),
    chatGames: normalizeChatGamesConfig(source.chatGames),
  };
  const roleRows = Array.isArray(source.levelRoles) ? source.levelRoles : [];
  if (roleRows.length > 100) throw new ValidationError('Level roles không được vượt quá 100 mục');
  config.levelRoles = roleRows.map((row) => ({
    minLevel: cleanInteger(row?.minLevel, { min: 1, max: 100_000, field: 'Level role minLevel' }),
    roleId: cleanDiscordId(row?.roleId, 'Level role ID'),
  })).sort((a, b) => a.minLevel - b.minLevel || a.roleId.localeCompare(b.roleId));
  config.levelRoles = config.levelRoles.filter((row, index, rows) => index === 0 || row.roleId !== rows[index - 1].roleId);

  config.rewardSpins = cleanInteger(source.rewardSpins ?? DEFAULT_CHAT_LEVEL_CONFIG.rewardSpins, { min: 0, max: 100_000, field: 'Reward spins' });
  const milestoneRows = Array.isArray(source.rewardMilestones) ? source.rewardMilestones : [];
  if (milestoneRows.length > 100) throw new ValidationError('Reward milestones không được vượt quá 100 mục');
  const milestones = new Map();
  for (const row of milestoneRows) {
    const minLevel = cleanInteger(row?.minLevel, { min: 1, max: 100_000, field: 'Reward milestone minLevel' });
    milestones.set(minLevel, { minLevel, spins: cleanInteger(row?.spins, { min: 0, max: 100_000, field: 'Reward milestone spins' }) });
  }
  config.rewardMilestones = [...milestones.values()].sort((a, b) => a.minLevel - b.minLevel);

  const serialized = JSON.stringify(config);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_CONFIG_BYTES) throw new ValidationError('Chat level config quá lớn');
  return config;
}

// Config được chuẩn hóa ở mỗi tin nhắn (Level Chat + ChatGames) nhưng hầu như không đổi.
// Kết quả được memo theo nội dung và đóng băng sâu để chia sẻ an toàn giữa các lời gọi.
const CONFIG_CACHE_LIMIT = 16;
const MAX_CACHEABLE_KEY_LENGTH = MAX_CONFIG_BYTES + 64;
const normalizedConfigCache = new Map();
const preparedConfigs = new WeakSet();

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function configCacheKey(value) {
  let key = null;
  if (value === undefined) key = 'default';
  else if (typeof value === 'string') key = `s:${value}`;
  else if (value && typeof value === 'object') {
    try {
      let compatible = true;
      const encoded = JSON.stringify(value, function (name, child) {
        const original = this[name];
        const descriptor = Object.getOwnPropertyDescriptor(this, name);
        if ((typeof child === 'number' && !Number.isFinite(child))
            || ['undefined', 'function', 'symbol', 'bigint'].includes(typeof child)
            || descriptor?.get || descriptor?.set
            || (original && typeof original === 'object'
              && (typeof original.toJSON === 'function' || Object.getOwnPropertySymbols(original).length > 0
                || (!Array.isArray(original) && ![Object.prototype, null].includes(Object.getPrototypeOf(original)))))) {
          compatible = false;
        }
        return child;
      });
      if (compatible) key = `o:${encoded}`;
    } catch { key = null; }
  }
  return key !== null && key.length <= MAX_CACHEABLE_KEY_LENGTH ? key : null;
}

export function normalizeChatLevelConfig(value) {
  if (value && typeof value === 'object' && preparedConfigs.has(value)) return value;
  const key = configCacheKey(value);
  if (key === null) return buildChatLevelConfig(value);
  const cached = normalizedConfigCache.get(key);
  if (cached) {
    normalizedConfigCache.delete(key);
    normalizedConfigCache.set(key, cached);
    return cached;
  }
  // Config không hợp lệ ném lỗi tại đây và không bao giờ được cache.
  const built = deepFreeze(structuredClone(buildChatLevelConfig(value)));
  preparedConfigs.add(built);
  normalizedConfigCache.set(key, built);
  while (normalizedConfigCache.size > CONFIG_CACHE_LIMIT) normalizedConfigCache.delete(normalizedConfigCache.keys().next().value);
  return built;
}

export function serializeChatLevelConfig(value) {
  return JSON.stringify(normalizeChatLevelConfig(value));
}

export function parseChatLevelConfig(value) {
  try { return normalizeChatLevelConfig(value); }
  catch (error) {
    console.warn('[CHAT LEVEL CONFIG] Invalid stored config, using disabled default:', error.message);
    return { ...DEFAULT_CHAT_LEVEL_CONFIG, requiredVerifiedRoleIds: [...DEFAULT_CHAT_LEVEL_CONFIG.requiredVerifiedRoleIds] };
  }
}

export function experienceForNextLevel(nextLevel) {
  const level = Number(nextLevel);
  if (!Number.isInteger(level) || level < 1) throw new RangeError('nextLevel must be a positive integer');
  return 100 + (25 * (level - 1));
}

export function normalizeChatContent(content) {
  return String(content || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function usefulCharacterCount(content) {
  return [...normalizeChatContent(content).replace(/\s/g, '')].length;
}

export function contentSimilarity(left, right) {
  if (left === right) return 1;
  const a = new Set(String(left || '').split(' ').filter(Boolean));
  const b = new Set(String(right || '').split(' ').filter(Boolean));
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Danh sách từ giảm XP hầu như không đổi: biên dịch regex một lần cho mỗi bộ từ.
const PROFANITY_CACHE_LIMIT = 16;
const profanityMatcherCache = new Map();

function profanityMatchers(terms) {
  const key = terms.join('\u0000');
  const cached = profanityMatcherCache.get(key);
  if (cached) return cached;
  const matchers = [];
  for (const term of terms) {
    const characters = [...normalizeChatContent(term).replace(/\s/g, '')];
    if (!characters.length) continue;
    const pattern = characters.map(escapeRegExp).join('[^\\p{L}\\p{N}]*');
    matchers.push(new RegExp(`(^|[^\\p{L}\\p{N}])${pattern}(?=$|[^\\p{L}\\p{N}])`, 'u'));
  }
  profanityMatcherCache.set(key, matchers);
  while (profanityMatcherCache.size > PROFANITY_CACHE_LIMIT) profanityMatcherCache.delete(profanityMatcherCache.keys().next().value);
  return matchers;
}

function containsConfiguredProfanity(content, terms) {
  const matchers = profanityMatchers(terms);
  if (!matchers.length) return false;
  const comparableContent = String(content || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .replace(/https?:\/\/\S+/g, ' ');
  return matchers.some((matcher) => matcher.test(comparableContent));
}

export function isHappyHourActive(now = new Date(), config = {}) {
  if (!config?.happyHourEnabled) return false;
  const vn = vnTimeParts(now);
  if (!vn) return false;
  const startHour = Number.isInteger(config.happyHourStart) ? config.happyHourStart : 20;
  const endHour = Number.isInteger(config.happyHourEnd) ? config.happyHourEnd : 22;
  if (startHour === endHour) return false;
  return startHour < endHour
    ? vn.hour >= startHour && vn.hour < endHour
    : vn.hour >= startHour || vn.hour < endHour;
}

export function getHappyHourStatus(config = {}, now = new Date()) {
  const enabled = Boolean(config?.happyHourEnabled);
  const startHour = Number.isInteger(config?.happyHourStart) ? config.happyHourStart : 20;
  const endHour = Number.isInteger(config?.happyHourEnd) ? config.happyHourEnd : 22;
  const multiplier = Math.max(1.0, Number(config?.happyHourMultiplier) || 2.0);
  const vn = vnTimeParts(now) || { hour: 0, minute: 0 };
  const active = isHappyHourActive(now, config);
  const currentMinutes = vn.hour * 60 + vn.minute;
  const startMinutes = startHour * 60;
  const endMinutes = endHour * 60;
  let minutesRemaining = 0;
  let minutesUntilStart = 0;
  if (enabled && startHour !== endHour) {
    if (active) {
      minutesRemaining = endMinutes > currentMinutes ? endMinutes - currentMinutes : (1440 - currentMinutes) + endMinutes;
    } else {
      minutesUntilStart = startMinutes > currentMinutes ? startMinutes - currentMinutes : (1440 - currentMinutes) + startMinutes;
    }
  }
  return {
    enabled,
    active,
    startHour,
    endHour,
    multiplier,
    vnHour: vn.hour,
    minutesRemaining,
    minutesUntilStart,
  };
}

export function experienceForChatMessage(config, content, { memberRoleIds = [], lastAwardedAt = null, now = new Date(), isReply = false } = {}) {
  const moderated = containsConfiguredProfanity(content, config.profanityTerms);
  const baseMultiplier = calculateMemberMultiplier(memberRoleIds, config);
  const happyHour = isHappyHourActive(now, config);
  const happyMult = happyHour ? Math.max(1.0, Number(config.happyHourMultiplier) || 2.0) : 1.0;
  const multiplier = Math.min(10.0, Math.round(baseMultiplier * happyMult * 100) / 100);
  const { streakBonus } = config.streakBonusEnabled ? calculateDailyChatStreak(lastAwardedAt, now) : { streakBonus: 0 };
  const usefulLen = usefulCharacterCount(content);
  const configuredQualityXp = Number.isFinite(Number(config?.qualityBonusXp)) ? Number(config.qualityBonusXp) : 5;
  const qualityBonus = !moderated && config.qualityBonusEnabled !== false && configuredQualityXp > 0
    && (usefulLen >= 55 || (Boolean(isReply) && usefulLen >= 18))
    ? Math.max(0, Math.round(configuredQualityXp))
    : 0;

  let exp = config.xpPerMessage;
  if (moderated) {
    exp = Math.floor(exp * config.profanityXpMultiplier);
  } else {
    exp = Math.round(exp * multiplier) + streakBonus + qualityBonus;
  }

  return {
    moderated,
    multiplier,
    happyHour,
    streakBonus,
    qualityBonus,
    experienceGained: Math.max(0, exp),
  };
}

export function rewardSpinsForLevel(config, level) {
  let spins = config.rewardSpins;
  for (const milestone of config.rewardMilestones) {
    if (milestone.minLevel <= level) spins = milestone.spins;
    else break;
  }
  return spins;
}

function calculateProgress(profile, gainedExperience) {
  let level = profile.level;
  let experience = profile.experience + gainedExperience;
  const crossedLevels = [];
  while (experience >= experienceForNextLevel(level + 1)) {
    experience -= experienceForNextLevel(level + 1);
    level += 1;
    crossedLevels.push(level);
  }
  return { level, experience, crossedLevels };
}

async function createRewardGrants(tx, { guildId, userId, crossedLevels, config }) {
  const grants = [];
  for (const level of crossedLevels) {
    const spins = rewardSpinsForLevel(config, level);
    if (spins <= 0) continue;
    await tx.chatLevelRewardGrant.upsert({
      where: { guildId_userId_level: { guildId, userId, level } },
      create: {
        guildId,
        userId,
        level,
        spins,
        minecraftServiceId: config.minecraftServiceId,
        maxAttempts: config.maxRewardAttempts,
        retryBaseSeconds: config.rewardRetryBaseSeconds,
      },
      update: {},
    });
    grants.push({ guildId, userId, level, spins, minecraftServiceId: config.minecraftServiceId });
  }
  return grants;
}

export async function grantChatBonusExperienceInTransaction(tx, { guildId, userId, experience, config }) {
  const gainedExperience = cleanInteger(experience, { min: 1, max: 1000, field: 'ChatGames EXP' });
  const normalizedConfig = normalizeChatLevelConfig(config);
  const profile = await tx.chatLevelProfile.upsert({
    where: { guildId_userId: { guildId, userId } },
    create: { guildId, userId },
    update: {},
  });
  const { level, experience: currentExperience, crossedLevels } = calculateProgress(profile, gainedExperience);
  const updated = await tx.chatLevelProfile.update({
    where: { guildId_userId: { guildId, userId } },
    data: { level, experience: currentExperience, totalExperience: { increment: gainedExperience } },
  });
  const grants = await createRewardGrants(tx, { guildId, userId, crossedLevels, config: normalizedConfig });
  return { profile: updated, gainedExperience, crossedLevels, grants };
}

export async function grantChatBonusExperience({ guildId, userId, experience, config, db = prisma }) {
  return withChatAwardQueue(guildId, userId, () => db.$transaction((tx) => grantChatBonusExperienceInTransaction(tx, {
    guildId, userId, experience, config,
  })));
}

/**
 * Trừ XP phạt khi thành viên vi phạm nội quy kênh chat và bị Watchdog Auto-Timeout.
 * Không làm âm điểm (clamped >= 0).
 */
export async function deductChatPenaltyExperience({ guildId, userId, penaltyExperience, db = prisma }) {
  const rawPenalty = Math.max(0, Math.floor(Number(penaltyExperience) || 0));
  if (!rawPenalty || !DISCORD_ID.test(String(guildId || '')) || !DISCORD_ID.test(String(userId || ''))) {
    return { deducted: 0, profile: null };
  }
  return withChatAwardQueue(guildId, userId, () => db.$transaction(async (tx) => {
    const profile = await tx.chatLevelProfile.findUnique({
      where: { guildId_userId: { guildId: String(guildId), userId: String(userId) } },
    });
    if (!profile) return { deducted: 0, profile: null };
    const nextExp = Math.max(0, profile.experience - rawPenalty);
    const nextTotal = Math.max(0, profile.totalExperience - rawPenalty);
    const actualDeducted = Math.max(profile.experience - nextExp, profile.totalExperience - nextTotal);
    if (actualDeducted <= 0) return { deducted: 0, profile };
    const updated = await tx.chatLevelProfile.update({
      where: { guildId_userId: { guildId: String(guildId), userId: String(userId) } },
      data: {
        experience: nextExp,
        totalExperience: nextTotal,
      },
    });
    return { deducted: actualDeducted, profile: updated };
  }));
}


/**
 * Award one qualifying Discord message. Database writes, levels and grants share
 * a transaction; Discord announcements and role mutations deliberately happen later.
 */
export async function awardChatMessage({ guildId, userId, messageId, channelId, content, memberRoleIds = [], isReply = false, config, now = new Date(), db = prisma }) {
  const normalizedConfig = normalizeChatLevelConfig(config);
  const normalizedContent = normalizeChatContent(content);
  if (!normalizedConfig.enabled) return { awarded: false, reason: 'disabled' };
  if (!DISCORD_ID.test(String(guildId)) || !DISCORD_ID.test(String(userId)) || !DISCORD_ID.test(String(messageId))) {
    throw new ValidationError('Guild, user và message ID phải là Discord ID hợp lệ');
  }
  if (String(content || '').trim().startsWith('!')) return { awarded: false, reason: 'command' };
  if (!normalizedConfig.allowedChannelIds.length) return { awarded: false, reason: 'allowlist_empty' };
  if (!normalizedConfig.allowedChannelIds.includes(String(channelId || ''))) return { awarded: false, reason: 'channel' };
  if (normalizedConfig.requiredVerifiedRoleIds.length && !normalizedConfig.requiredVerifiedRoleIds.some((id) => memberRoleIds.includes(id))) return { awarded: false, reason: 'role' };
  if (usefulCharacterCount(content) < normalizedConfig.minContentLength) return { awarded: false, reason: 'too_short' };

  return withChatAwardQueue(guildId, userId, async () => {
    try {
      return await db.$transaction(async (tx) => {
      const duplicate = await tx.chatLevelMessage.findUnique({ where: { guildId_messageId: { guildId, messageId } } });
      if (duplicate) return { awarded: false, reason: 'duplicate' };

      // Ledger entries for otherwise eligible messages are created before dynamic
      // anti-farm checks so a delayed Discord replay can never turn a rejected
      // cooldown/similarity message into earned XP.
      await tx.chatLevelMessage.create({ data: { guildId, userId, messageId, normalizedContent, awardedExperience: 0, createdAt: now } });

      const profile = await tx.chatLevelProfile.upsert({
        where: { guildId_userId: { guildId, userId } },
        create: { guildId, userId },
        update: {},
      });
      if (normalizedConfig.cooldownSeconds > 0 && profile.lastAwardedAt && now.getTime() - profile.lastAwardedAt.getTime() < normalizedConfig.cooldownSeconds * 1000) {
        return { awarded: false, reason: 'cooldown' };
      }
      const recent = await tx.chatLevelMessage.findMany({
        where: { guildId, userId, awardedExperience: { gt: 0 } }, orderBy: { createdAt: 'desc' }, take: normalizedConfig.similarityWindow,
        select: { normalizedContent: true },
      });
      if (recent.some((row) => contentSimilarity(normalizedContent, row.normalizedContent) >= normalizedConfig.similarityThreshold)) {
        return { awarded: false, reason: 'similar' };
      }

      const { moderated, experienceGained: rawGain, multiplier, happyHour, streakBonus, qualityBonus } = experienceForChatMessage(normalizedConfig, content, {
        memberRoleIds,
        lastAwardedAt: profile.lastAwardedAt,
        now,
        isReply,
      });
      if (rawGain === 0) return { awarded: false, reason: 'profanity', moderated: true };

      let experienceGained = rawGain;
      if (normalizedConfig.dailyCapXp > 0) {
        const vn = vnTimeParts(now);
        const daySum = vn
          ? await tx.chatLevelMessage.aggregate({
            where: { guildId, userId, awardedExperience: { gt: 0 }, createdAt: { gte: new Date(vn.dayStartUtcMs) } },
            _sum: { awardedExperience: true },
          })
          : null;
        const earnedToday = Number(daySum?._sum?.awardedExperience || 0);
        const remaining = Math.max(0, normalizedConfig.dailyCapXp - earnedToday);
        if (remaining <= 0) return { awarded: false, reason: 'daily_cap' };
        experienceGained = Math.min(rawGain, remaining);
      }

      const { level, experience, crossedLevels } = calculateProgress(profile, experienceGained);
      await tx.chatLevelMessage.update({
        where: { guildId_messageId: { guildId, messageId } },
        data: { awardedExperience: experienceGained },
      });
      const updated = await tx.chatLevelProfile.update({
        where: { guildId_userId: { guildId, userId } },
        data: { level, experience, totalExperience: { increment: experienceGained }, lastAwardedAt: now },
      });
      const grants = await createRewardGrants(tx, { guildId, userId, crossedLevels, config: normalizedConfig });
      return { awarded: true, experienceGained, moderated, multiplier, happyHour, streakBonus, qualityBonus, profile: updated, crossedLevels, grants };
      });
    } catch (error) {
      if (isUniqueError(error)) return { awarded: false, reason: 'duplicate' };
      throw error;
    }
  });
}

export async function getChatLevelProfile(guildId, userId, db = prisma) {
  return db.chatLevelProfile.findUnique({ where: { guildId_userId: { guildId, userId } } });
}

const LEDGER_PRUNE_BATCH = 1000;

/**
 * Xóa các dòng ledger cũ (chỉ phục vụ chống trùng/lặp nội dung gần đây). Dọn theo lô nhỏ để
 * không giữ khóa ghi SQLite lâu; mỗi lần gọi chỉ xử lý tối đa `maxBatches` lô.
 */
export async function pruneChatLevelLedger({ retentionDays = 30, now = new Date(), maxBatches = 20, db = prisma } = {}) {
  const days = Math.max(1, Math.min(3650, Math.floor(Number(retentionDays)) || 30));
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  let removed = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const rows = await db.chatLevelMessage.findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take: LEDGER_PRUNE_BATCH });
    if (!rows.length) break;
    const result = await db.chatLevelMessage.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
    removed += result.count;
    if (rows.length < LEDGER_PRUNE_BATCH) break;
  }
  return removed;
}

/** Admin-only operation; callers must authorize before invoking it. */
export async function addChatExperience({ guildId, userId, experience, config, now = new Date(), db = prisma }) {
  const gainedExperience = cleanInteger(experience, { min: 1, max: 1_000_000, field: 'EXP' });
  const normalizedConfig = normalizeChatLevelConfig(config);
  return db.$transaction(async (tx) => {
    const profile = await tx.chatLevelProfile.upsert({
      where: { guildId_userId: { guildId, userId } }, create: { guildId, userId }, update: {},
    });
    const { level, experience: currentExperience, crossedLevels } = calculateProgress(profile, gainedExperience);
    const updated = await tx.chatLevelProfile.update({
      where: { guildId_userId: { guildId, userId } },
      data: { level, experience: currentExperience, totalExperience: { increment: gainedExperience }, lastAwardedAt: now },
    });
    const grants = await createRewardGrants(tx, { guildId, userId, crossedLevels, config: normalizedConfig });
    return { profile: updated, gainedExperience, crossedLevels, grants };
  });
}

export function totalExperienceAtLevel(level) {
  let total = 0;
  for (let current = 1; current <= level; current += 1) total += experienceForNextLevel(current);
  return total;
}

/** Thống kê XP 7 ngày, hôm nay và chuỗi ngày chat gần nhất (theo giờ VN UTC+7). */
export async function getMemberActivityStats({ guildId, userId, now = new Date(), db = prisma }) {
  if (!DISCORD_ID.test(String(guildId || '')) || !DISCORD_ID.test(String(userId || ''))) {
    return { weeklyXp: 0, weeklyMessages: 0, todayXp: 0, todayMessages: 0, streakDays: 0, activeToday: false };
  }
  const since35d = new Date(now.getTime() - 35 * DAY_MS);
  const since7dMs = now.getTime() - 7 * DAY_MS;
  const vn = vnTimeParts(now);
  const todayIndex = vnDayIndex(now);
  const rows = await db.chatLevelMessage.findMany({
    where: { guildId: String(guildId), userId: String(userId), awardedExperience: { gt: 0 }, createdAt: { gte: since35d } },
    select: { awardedExperience: true, createdAt: true },
  });
  let weeklyXp = 0;
  let weeklyMessages = 0;
  let todayXp = 0;
  let todayMessages = 0;
  const activeDayIndices = new Set();
  for (const row of rows) {
    const ms = new Date(row.createdAt).getTime();
    const xp = Number(row.awardedExperience) || 0;
    activeDayIndices.add(vnDayIndex(ms));
    if (ms >= since7dMs) {
      weeklyXp += xp;
      weeklyMessages += 1;
    }
    if (vn && ms >= vn.dayStartUtcMs) {
      todayXp += xp;
      todayMessages += 1;
    }
  }
  const activeToday = activeDayIndices.has(todayIndex);
  let cursor = activeToday ? todayIndex : (activeDayIndices.has(todayIndex - 1) ? todayIndex - 1 : null);
  let streakDays = 0;
  while (cursor !== null && activeDayIndices.has(cursor)) {
    streakDays += 1;
    cursor -= 1;
  }
  return { weeklyXp, weeklyMessages, todayXp, todayMessages, streakDays, activeToday };
}

/** Bảng xếp hạng XP kiếm được trong 7 ngày gần nhất. */
export async function getWeeklyChatLeaderboard(guildId, limit = 10, now = new Date(), db = prisma) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 10));
  const since7d = new Date(now.getTime() - 7 * DAY_MS);
  const grouped = await db.chatLevelMessage.groupBy({
    by: ['userId'],
    where: { guildId, awardedExperience: { gt: 0 }, createdAt: { gte: since7d } },
    _sum: { awardedExperience: true },
    _count: { id: true },
    orderBy: [{ _sum: { awardedExperience: 'desc' } }, { _count: { id: 'desc' } }],
    take: safeLimit,
  });
  if (!grouped.length) return [];
  const profiles = await db.chatLevelProfile.findMany({
    where: { guildId, userId: { in: grouped.map((g) => g.userId) } },
  });
  const byUser = new Map(profiles.map((p) => [p.userId, p]));
  return grouped.map((g, index) => {
    const profile = byUser.get(g.userId);
    return {
      ...(profile || { guildId, userId: g.userId, level: 0, experience: 0, totalExperience: 0, lastAwardedAt: null }),
      weeklyExperience: g._sum?.awardedExperience || 0,
      weeklyMessages: g._count?.id || 0,
      position: index + 1,
    };
  });
}

/** Admin-only operation; setting a higher level also queues its missing rewards. */
export async function setChatLevel({ guildId, userId, level, config, now = new Date(), db = prisma }) {
  const targetLevel = cleanInteger(level, { min: 0, max: 100_000, field: 'Level' });
  const normalizedConfig = normalizeChatLevelConfig(config);
  return db.$transaction(async (tx) => {
    const profile = await tx.chatLevelProfile.upsert({
      where: { guildId_userId: { guildId, userId } }, create: { guildId, userId }, update: {},
    });
    const crossedLevels = targetLevel > profile.level
      ? Array.from({ length: targetLevel - profile.level }, (_value, index) => profile.level + index + 1)
      : [];
    const updated = await tx.chatLevelProfile.update({
      where: { guildId_userId: { guildId, userId } },
      data: { level: targetLevel, experience: 0, totalExperience: totalExperienceAtLevel(targetLevel), lastAwardedAt: now },
    });
    const grants = await createRewardGrants(tx, { guildId, userId, crossedLevels, config: normalizedConfig });
    return { profile: updated, crossedLevels, grants };
  });
}

export async function getChatLeaderboard(guildId, limit = 10, db = prisma) {
  return db.chatLevelProfile.findMany({
    where: { guildId },
    orderBy: chatLevelRankOrderBy(),
    take: Math.min(100, Math.max(1, limit)),
  });
}

/** Số liệu tổng quan cho dashboard: quy mô, mức hoạt động và phân bố bậc danh hiệu. */
export async function getChatLevelOverview({ guildId, now = new Date(), db = prisma }) {
  const since = (ms) => new Date(now.getTime() - ms);
  const [totals, active24h, active7d, ...tierCounts] = await Promise.all([
    db.chatLevelProfile.aggregate({ where: { guildId }, _count: { _all: true }, _sum: { totalExperience: true }, _max: { level: true } }),
    db.chatLevelProfile.count({ where: { guildId, lastAwardedAt: { gte: since(86_400_000) } } }),
    db.chatLevelProfile.count({ where: { guildId, lastAwardedAt: { gte: since(7 * 86_400_000) } } }),
    ...RANK_TIERS.map((tier) => db.chatLevelProfile.count({
      where: { guildId, level: Number.isFinite(tier.maxLevel) ? { gte: tier.minLevel, lte: tier.maxLevel } : { gte: tier.minLevel } },
    })),
  ]);
  return {
    members: totals._count._all,
    totalExperience: totals._sum.totalExperience || 0,
    highestLevel: totals._max.level || 0,
    active24h,
    active7d,
    tiers: RANK_TIERS.map((tier, index) => ({ key: tier.key, name: tier.name, color: tier.color, minLevel: tier.minLevel, count: tierCounts[index] })),
  };
}

/**
 * Exact 1-based rank using the same deterministic ordering as the leaderboard.
 * Passing an already loaded profile avoids a duplicate lookup for profile APIs.
 */
export async function getChatRankPosition(guildId, userId, db = prisma, loadedProfile = undefined) {
  const profile = loadedProfile === undefined
    ? await db.chatLevelProfile.findUnique({ where: { guildId_userId: { guildId, userId } } })
    : loadedProfile;
  if (!profile) return null;

  const ahead = await db.chatLevelProfile.count({ where: chatLevelAheadWhere(guildId, profile) });
  return ahead + 1;
}

function rewardRetryDelaySeconds(attemptCount, retryBaseSeconds, requestedSeconds = 0) {
  const exponent = Math.max(0, Math.min(30, Number(attemptCount || 1) - 1));
  const exponential = Math.min(MAX_REWARD_RETRY_SECONDS, Math.max(1, Number(retryBaseSeconds) || 60) * (2 ** exponent));
  return Math.min(MAX_REWARD_RETRY_SECONDS, Math.max(exponential, Number(requestedSeconds) || 0));
}

function deadLetterMessage(prefix, grant, reason = null) {
  const details = reason ? `: ${reason}` : '';
  return `${prefix} after ${grant.attemptCount}/${grant.maxAttempts} delivery attempts${details}`.slice(0, 500);
}

async function requeueExpiredRewardLeases(tx, { minecraftServiceId: serviceId, now }) {
  const expired = await tx.chatLevelRewardGrant.findMany({
    where: { minecraftServiceId: serviceId, status: 'LEASED', leaseExpiresAt: { lte: now } },
    orderBy: { createdAt: 'asc' },
  });
  for (const grant of expired) {
    const failed = grant.attemptCount >= grant.maxAttempts;
    const delaySeconds = rewardRetryDelaySeconds(grant.attemptCount, grant.retryBaseSeconds);
    await tx.chatLevelRewardGrant.updateMany({
      where: { id: grant.id, minecraftServiceId: serviceId, status: 'LEASED', leaseExpiresAt: { lte: now } },
      data: failed
        ? { status: 'FAILED', leaseToken: null, leaseExpiresAt: null, lastError: deadLetterMessage('Lease expired', grant) }
        : { status: 'DEFERRED', leaseToken: null, leaseExpiresAt: null, nextAttemptAt: new Date(now.getTime() + delaySeconds * 1000), lastError: `Lease expired; retrying in ${delaySeconds}s` },
    });
  }
}

export async function leaseRewardGrants({ minecraftServiceId: serviceId = 'default', limit = 20, leaseSeconds = 120, now = new Date(), db = prisma }) {
  const scopedServiceId = minecraftServiceId(serviceId);
  const take = Math.min(100, Math.max(1, Number(limit) || 20));
  const seconds = Math.min(900, Math.max(30, Number(leaseSeconds) || 120));
  return db.$transaction(async (tx) => {
    await requeueExpiredRewardLeases(tx, { minecraftServiceId: scopedServiceId, now });
    const candidates = await tx.chatLevelRewardGrant.findMany({
      where: { minecraftServiceId: scopedServiceId, status: { in: ['PENDING', 'DEFERRED'] }, nextAttemptAt: { lte: now } }, orderBy: { createdAt: 'asc' }, take,
    });
    const result = [];
    for (const candidate of candidates) {
      const leaseToken = crypto.randomBytes(24).toString('base64url');
      const leaseExpiresAt = new Date(now.getTime() + seconds * 1000);
      const claimed = await tx.chatLevelRewardGrant.updateMany({
        where: { id: candidate.id, minecraftServiceId: scopedServiceId, status: { in: ['PENDING', 'DEFERRED'] }, nextAttemptAt: { lte: now } },
        data: { status: 'LEASED', leaseToken, leaseExpiresAt, attemptCount: { increment: 1 } },
      });
      if (claimed.count === 1) result.push({ ...candidate, status: 'LEASED', leaseToken, leaseExpiresAt, attemptCount: candidate.attemptCount + 1 });
    }
    return result;
  });
}

export async function completeRewardGrant({ grantId, leaseToken, minecraftServiceId: serviceId = 'default', deliveryReference = null, now = new Date(), db = prisma }) {
  const scopedServiceId = minecraftServiceId(serviceId);
  const updated = await db.chatLevelRewardGrant.updateMany({
    where: { id: grantId, minecraftServiceId: scopedServiceId, status: 'LEASED', leaseToken, leaseExpiresAt: { gt: now } },
    data: { status: 'COMPLETED', completedAt: now, deliveryReference, leaseToken: null, leaseExpiresAt: null, lastError: null },
  });
  return updated.count === 1;
}

export async function deferRewardGrant({ grantId, leaseToken, minecraftServiceId: serviceId = 'default', retryAfterSeconds = 0, reason = null, now = new Date(), db = prisma }) {
  const scopedServiceId = minecraftServiceId(serviceId);
  return db.$transaction(async (tx) => {
    const grant = await tx.chatLevelRewardGrant.findFirst({
      where: { id: grantId, minecraftServiceId: scopedServiceId, status: 'LEASED', leaseToken, leaseExpiresAt: { gt: now } },
    });
    if (!grant) return false;
    const failed = grant.attemptCount >= grant.maxAttempts;
    const delaySeconds = rewardRetryDelaySeconds(grant.attemptCount, grant.retryBaseSeconds, retryAfterSeconds);
    const updated = await tx.chatLevelRewardGrant.updateMany({
      where: { id: grantId, minecraftServiceId: scopedServiceId, status: 'LEASED', leaseToken, leaseExpiresAt: { gt: now } },
      data: failed
        ? { status: 'FAILED', leaseToken: null, leaseExpiresAt: null, lastError: deadLetterMessage('Delivery deferred', grant, reason) }
        : { status: 'DEFERRED', nextAttemptAt: new Date(now.getTime() + delaySeconds * 1000), lastError: reason || `Delivery deferred; retrying in ${delaySeconds}s`, leaseToken: null, leaseExpiresAt: null },
    });
    return updated.count === 1;
  });
}

export async function retryRewardGrant(id, db = prisma, now = new Date()) {
  const updated = await db.chatLevelRewardGrant.updateMany({
    where: { id, status: { in: ['PENDING', 'DEFERRED', 'FAILED'] } },
    data: { status: 'PENDING', nextAttemptAt: now, attemptCount: 0, lastError: null, leaseToken: null, leaseExpiresAt: null },
  });
  return updated.count === 1;
}

export async function recordMinecraftServiceSeen(serverId, { now = new Date(), db = prisma } = {}) {
  const scopedServiceId = minecraftServiceId(serverId);
  return db.minecraftLevelServiceStatus.upsert({
    where: { serverId: scopedServiceId },
    create: { serverId: scopedServiceId, lastSeenAt: now },
    update: { lastSeenAt: now },
  });
}

export function buildChatLevelSetupStatus({ config, serviceStatus = null, grants = [] }) {
  const normalizedConfig = normalizeChatLevelConfig(config);
  const counts = { pending: 0, deferred: 0, failed: 0 };
  for (const row of grants) {
    const key = String(row.status || '').toLowerCase();
    if (Object.hasOwn(counts, key)) counts[key] += Number(row._count?.status ?? row.count ?? 0);
  }
  const remediation = [];
  if (!normalizedConfig.enabled) remediation.push('enable_chat_levels');
  if (!normalizedConfig.allowedChannelIds.length) remediation.push('add_allowed_channel');
  if (!serviceStatus?.lastSeenAt) remediation.push('connect_minecraft_service');
  if (counts.failed) remediation.push('retry_failed_rewards');
  return {
    ready: normalizedConfig.enabled && normalizedConfig.allowedChannelIds.length > 0 && Boolean(serviceStatus?.lastSeenAt),
    configEnabled: normalizedConfig.enabled,
    allowListPresent: normalizedConfig.allowedChannelIds.length > 0,
    minecraftServiceId: normalizedConfig.minecraftServiceId,
    serviceLastSeenAt: serviceStatus?.lastSeenAt || null,
    pendingCount: counts.pending,
    deferredCount: counts.deferred,
    failedCount: counts.failed,
    remediation,
  };
}

export async function getChatLevelSetupStatus({ guildId, db = prisma }) {
  const configRow = await db.guildConfig.findUnique({ where: { guildId }, select: { chatLevelConfig: true } });
  const config = parseChatLevelConfig(configRow?.chatLevelConfig);
  const [serviceStatus, grants] = await Promise.all([
    db.minecraftLevelServiceStatus.findUnique({ where: { serverId: config.minecraftServiceId } }),
    db.chatLevelRewardGrant.groupBy({
      by: ['status'],
      where: { guildId, minecraftServiceId: config.minecraftServiceId, status: { in: ['PENDING', 'DEFERRED', 'FAILED'] } },
      _count: { status: true },
    }),
  ]);
  return buildChatLevelSetupStatus({ config, serviceStatus, grants });
}
