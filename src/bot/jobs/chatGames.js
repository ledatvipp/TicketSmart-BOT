import { EmbedBuilder } from 'discord.js';
import { getConfig } from '../utils/api.js';
import logger from '../utils/logger.js';
import {
  categoryMeta,
  chatGameAnswerForDisplay,
  createDueChatGameRound,
  expireDueChatGameRounds,
  getChatGameRoundsNeedingPresentation,
  getChatGameOpenRoundsNeedingMessage,
  cancelStaleChatGameRounds,
  markChatGamePresentationUpdated,
  openChatGameRound,
  attachChatGameQuestionMessage,
  cancelChatGameRound,
  getPendingChatGameRounds,
} from '../../services/chatGameService.js';

let timer = null;
let initialTimer = null;
let running = false;
const recoveryCursors = new Map();

async function resolveGameChannel(client, guild, games) {
  if (games.channelId) {
    return guild.channels.cache.get(games.channelId)
      || await guild.channels.fetch(games.channelId).catch(() => null);
  }
  const matches = guild.channels.cache.filter((channel) => channel.type === 0 && channel.name === games.fallbackChannelName);
  return matches.size === 1 ? matches.first() : null;
}

export function questionEmbed(round, games) {
  const meta = categoryMeta(round.category);
  const accent = Number.parseInt(String(games.accentColor || '').replace('#', ''), 16);
  return new EmbedBuilder()
    .setColor(Number.isFinite(accent) ? accent : meta.color)
    .setAuthor({ name: `${meta.emoji} CHATGAMES • ${meta.label}` })
    .setTitle('🎯 Trả lời nhanh')
    .setDescription(`${round.questionText}\n\nGõ đáp án trong kênh này. Người đúng đầu tiên nhận **+${round.bonusExperience} EXP**.`)
    .addFields(
      { name: '⏳ Thời gian', value: `${games.answerWindowSeconds} giây`, inline: true },
      { name: '💬 Lượt trả lời', value: `${games.maxAttemptsPerUser} lượt/người`, inline: true },
    )
    .setFooter({ text: `ChatGame round ${round.id} • Cách nhau ${games.attemptCooldownSeconds} giây/lượt` })
    .setTimestamp();
}

export function winnerEmbed(round, games) {
  const meta = categoryMeta(round.category);
  const answer = games.announceExpiredAnswer ? `\n\n✅ Đáp án: **${chatGameAnswerForDisplay(round)}**` : '';
  return new EmbedBuilder()
    .setColor(0x57F287)
    .setAuthor({ name: `${meta.emoji} CHATGAMES • ${meta.label}` })
    .setTitle('🏆 Đã tìm thấy người chiến thắng!')
    .setDescription(`${round.questionText}\n\n🏆 <@${round.winnerUserId}> trả lời đúng đầu tiên!${answer}`)
    .addFields(
      { name: '⚡ Tốc độ', value: `**${round.winnerResponseMs ?? 0} ms**`, inline: true },
      { name: '✨ EXP nhận được', value: `**+${round.bonusExperience} EXP**`, inline: true },
    )
    .setFooter({ text: `ChatGame round ${round.id} • Phản xạ quá nhanh!` })
    .setTimestamp();
}

export function expiredEmbed(round, games) {
  const meta = categoryMeta(round.category);
  const answer = games.announceExpiredAnswer ? `\n\n✅ Đáp án: **${chatGameAnswerForDisplay(round)}**` : '';
  return new EmbedBuilder()
    .setColor(0x95A5A6)
    .setAuthor({ name: `${meta.emoji} CHATGAMES • ${meta.label}` })
    .setTitle('⌛ Hết thời gian')
    .setDescription(`${round.questionText}\n\nChưa có đáp án đúng.${answer}\n\nHẹn bạn ở câu hỏi tiếp theo!`)
    .setFooter({ text: `ChatGame round ${round.id}` })
    .setTimestamp();
}

export async function updatePresentation(channel, round, games, db) {
  if (!round.questionMessageId) return;
  let message;
  try {
    message = await channel.messages.fetch(round.questionMessageId);
  } catch (error) {
    if (error.code !== 10008) throw error;
    // Only Discord's Unknown Message proves the prompt was deleted.
    await markChatGamePresentationUpdated(round.id, new Date(), db);
    return;
  }
  const embed = round.status === 'WON' ? winnerEmbed(round, games) : expiredEmbed(round, games);
  await message.edit({ embeds: [embed], components: [], allowedMentions: { parse: [] } });
  await markChatGamePresentationUpdated(round.id, new Date(), db);
}

export function isChatGameQuestionMessage(message, roundId, botUserId) {
  if (!botUserId || message.author?.id !== botUserId || message.webhookId) return false;
  const marker = `ChatGame round ${roundId}`;
  return message.embeds?.some((embed) => {
    const footer = String(embed.footer?.text || '');
    return footer === marker || footer.startsWith(`${marker} • `);
  }) || false;
}

async function findQuestionMessage(channel, round, botUserId) {
  let before = recoveryCursors.get(round.id);
  const scheduledAt = new Date(round.scheduledAt).getTime();
  // Bound Discord work while looking beyond the latest page in busy channels.
  for (let page = 0; page < 5; page += 1) {
    const messages = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    const message = messages.find((item) => isChatGameQuestionMessage(item, round.id, botUserId));
    if (message) {
      recoveryCursors.delete(round.id);
      return { message, complete: true };
    }
    const oldest = messages.last();
    if (messages.size < 100 || oldest?.createdTimestamp < scheduledAt) {
      recoveryCursors.delete(round.id);
      return { message: null, complete: true };
    }
    before = oldest?.id;
    if (!before) break;
  }
  // Continue older history next tick so legacy rows cannot pin the recovery batch.
  if (before) {
    if (recoveryCursors.size >= 1000) recoveryCursors.delete(recoveryCursors.keys().next().value);
    recoveryCursors.set(round.id, before);
  }
  return { message: null, complete: false };
}

export async function recoverPending(channel, pending, config, botUserId, { db, now = new Date() } = {}) {
  const { message, complete } = await findQuestionMessage(channel, pending, botUserId);
  if (message) {
    await openChatGameRound({ roundId: pending.id, questionMessageId: message.id, now: message.createdAt, config, db });
    return;
  }
  const createdAt = new Date(pending.createdAt || pending.scheduledAt || Date.now()).getTime();
  if (complete && now.getTime() - createdAt > 2 * 60_000) {
    await cancelChatGameRound({ roundId: pending.id, config, now, db });
  }
}

export async function publishChatGameRound(channel, round, config, { db } = {}) {
  let message;
  try {
    message = await channel.send({ embeds: [questionEmbed(round, config.chatGames)], allowedMentions: { parse: [] } });
  } catch (error) {
    // A transport timeout may occur after delivery; let history reconcile it.
    if ([10003, 50001, 50013, 50035].includes(error.code)
      || (error.status >= 400 && error.status < 500 && error.status !== 429)) {
      await cancelChatGameRound({ roundId: round.id, config, db });
    }
    throw error;
  }
  // The answer window begins at Discord's actual message timestamp.
  return openChatGameRound({ roundId: round.id, questionMessageId: message.id, now: message.createdAt, config, db });
}

export async function tick(client) {
  if (running) return;
  running = true;
  try {
    const response = await getConfig();
    if (!response) return;
    const cfg = response?.data || response || {};
    const levelConfig = cfg.chatLevelConfig || {};
    const games = levelConfig.chatGames || {};
    if (!games.enabled) {
      const guildId = cfg.guildId || process.env.GUILD_ID;
      if (guildId) await cancelStaleChatGameRounds({ guildId, config: levelConfig });
      return;
    }
    const configuredGuildId = String(cfg.guildId || process.env.GUILD_ID || '');
    const guilds = configuredGuildId
      ? [client.guilds.cache.get(configuredGuildId)].filter(Boolean)
      : [];
    for (const guild of guilds) {
      const channel = await resolveGameChannel(client, guild, games);
      if (!channel?.isTextBased?.()) continue;
      await cancelStaleChatGameRounds({ guildId: guild.id, channelId: channel.id, config: levelConfig });
      const pending = await getPendingChatGameRounds(guild.id, channel.id);
      for (const round of pending) {
        await recoverPending(channel, round, levelConfig, client.user?.id);
      }
      const openWithoutMessage = await getChatGameOpenRoundsNeedingMessage(guild.id, channel.id);
      for (const round of openWithoutMessage) {
        const { message, complete } = await findQuestionMessage(channel, round, client.user?.id);
        if (message) await attachChatGameQuestionMessage(round.id, message.id);
        else if (complete && ['WON', 'EXPIRED'].includes(round.status)) await markChatGamePresentationUpdated(round.id);
      }
      await expireDueChatGameRounds({ guildId: guild.id, channelId: channel.id, config: levelConfig });
      const terminal = await getChatGameRoundsNeedingPresentation(guild.id, channel.id);
      for (const round of terminal) await updatePresentation(channel, round, games).catch((error) => logger.warn('[ChatGames] presentation:', error.message));
      const created = await createDueChatGameRound({ guildId: guild.id, channelId: channel.id, config: levelConfig });
      if (created.created) {
        try {
          await publishChatGameRound(channel, created.round, levelConfig);
        } catch (error) {
          logger.warn('[ChatGames] không thể gửi câu hỏi:', error.message);
        }
      }
    }
  } catch (error) {
    logger.warn('[ChatGames] scheduler tick:', error.message);
  } finally {
    running = false;
  }
}

export function startChatGamesScheduler(client, intervalMs = 15_000) {
  stopChatGamesScheduler();
  timer = setInterval(() => tick(client), intervalMs);
  timer.unref?.();
  initialTimer = setTimeout(() => { initialTimer = null; tick(client); }, 10_000);
  initialTimer.unref?.();
  logger.info(`✅ ChatGames scheduler started (every ${intervalMs}ms)`);
}

export function stopChatGamesScheduler() {
  if (timer) { clearInterval(timer); timer = null; }
  if (initialTimer) { clearTimeout(initialTimer); initialTimer = null; }
}
