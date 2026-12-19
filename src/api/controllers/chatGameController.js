import { prisma } from '../../lib/db.js';
import { emit } from '../../lib/realtime.js';
import { logAudit } from '../../lib/audit.js';
import { cleanDiscordId, cleanInteger, ValidationError } from '../security/validation.js';
import { parseChatLevelConfig, serializeChatLevelConfig } from '../../services/chatLevelService.js';
import { getChatGameLeaderboard as listLeaderboard, getChatGameProfile as findProfile } from '../../services/chatGameService.js';

function guildIdFromRequest(_req) {
  return cleanDiscordId(process.env.GUILD_ID, 'Guild ID');
}

export async function getChatGameLeaderboard(req, res) {
  const guildId = guildIdFromRequest(req);
  const limit = cleanInteger(req.query.limit ?? 10, { min: 1, max: 20, field: 'Leaderboard limit' });
  const rows = await listLeaderboard(guildId, limit);
  res.json({ success: true, data: rows });
}

export async function getChatGameProfile(req, res) {
  const guildId = guildIdFromRequest(req);
  const userId = cleanDiscordId(req.params.userId, 'User ID');
  const profile = await findProfile(guildId, userId);
  res.json({ success: true, data: profile });
}

/** Bot-only command writes the nested config through the same normalizer as dashboard updates. */
export async function updateChatGamesConfig(req, res) {
  const guildId = cleanDiscordId(process.env.GUILD_ID, 'Guild ID');
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new ValidationError('ChatGames config không hợp lệ');
  const row = await prisma.guildConfig.findUnique({ where: { guildId }, select: { chatLevelConfig: true } });
  const current = parseChatLevelConfig(row?.chatLevelConfig);
  const safePatch = {};
  for (const key of [
    'enabled', 'channelId', 'fallbackChannelName', 'intervalMinMinutes', 'intervalMaxMinutes',
    'answerWindowSeconds', 'bonusExperienceMin', 'bonusExperienceMax', 'categories', 'noRepeatWindow',
    'maxAttemptsPerUser', 'attemptCooldownSeconds', 'requireVerifiedRole', 'announceExpiredAnswer', 'leaderboardLimit',
  ]) {
    if (req.body[key] !== undefined) safePatch[key] = req.body[key];
  }
  const config = { ...current, chatGames: { ...current.chatGames, ...safePatch } };
  const serialized = serializeChatLevelConfig(config);
  const updated = await prisma.guildConfig.upsert({
    where: { guildId },
    create: { guildId, chatLevelConfig: serialized },
    update: { chatLevelConfig: serialized },
    select: { chatLevelConfig: true },
  });
  await logAudit({
    action: 'config.update',
    actorId: req.user?.discordId || 'bot',
    actorName: req.user?.username || 'ChatGames command',
    metadata: { fields: ['chatGames'] },
  });
  emit('config:updated', updated);
  res.json({ success: true, data: parseChatLevelConfig(updated.chatLevelConfig).chatGames });
}

export function chatGameError(error, _req, res, next) {
  if (error instanceof ValidationError) return res.status(error.statusCode || 400).json({ success: false, code: error.code, message: error.message });
  return next(error);
}
