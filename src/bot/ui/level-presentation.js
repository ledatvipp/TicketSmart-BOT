import { AttachmentBuilder, EmbedBuilder, escapeMarkdown } from 'discord.js';
import { cardAccent, cardProgress, renderRankCard } from '../utils/rank-card.js';
import { calculateMemberMultiplier, getHappyHourStatus, getRankTier } from '../../services/chatLevelService.js';

const format = new Intl.NumberFormat('vi-VN');
export const quietMentions = Object.freeze({ parse: [], repliedUser: false });

export function profileEmbed(user, profile, { config = {}, position, rank = false, memberRoleIds = [], stats = null } = {}) {
  const { level, needed, experience, total, ratio } = cardProgress(profile);
  const tier = getRankTier(level);
  const bars = Math.floor(ratio * 12);
  const roleMult = calculateMemberMultiplier(memberRoleIds, config);
  const happy = getHappyHourStatus(config);
  const totalMult = Math.min(10, Math.round(roleMult * (happy.active ? happy.multiplier : 1) * 100) / 100);
  const avgPerMsg = Math.max(1, Math.round((Number(config.xpPerMessage) || 20) * totalMult));
  const estMsgsLeft = Math.max(1, Math.ceil(Math.max(0, needed - experience) / avgPerMsg));
  const streakDays = Number(stats?.streakDays ?? profile?.stats?.streakDays ?? 0);
  const weeklyXp = Number(stats?.weeklyXp ?? profile?.stats?.weeklyXp ?? 0);
  const weeklyMessages = Number(stats?.weeklyMessages ?? profile?.stats?.weeklyMessages ?? 0);

  const bonusNotes = [];
  if (happy.active) bonusNotes.push(`⚡ **Giờ Vàng x${happy.multiplier}** (còn ${happy.minutesRemaining}p)`);
  else if (happy.enabled) bonusNotes.push(`⏰ Giờ Vàng **${happy.startHour}:00–${happy.endHour}:00** (x${happy.multiplier})`);
  if (totalMult > 1) bonusNotes.push(`✨ Hệ số của bạn: **x${totalMult}**`);
  if (config.qualityBonusEnabled !== false && (Number(config.qualityBonusXp) || 5) > 0) {
    bonusNotes.push(`💬 Chat hay/Reply: **+${Number(config.qualityBonusXp) || 5} XP**`);
  }

  return new EmbedBuilder()
    .setColor(cardAccent(config.accentColor || tier.color))
    .setAuthor({ name: `${String(user.username || 'Thành viên').slice(0, 80)} • Level Chat`, iconURL: user.displayAvatarURL?.() })
    .setDescription(
      `**${escapeMarkdown(user.displayName || user.username || 'Thành viên')}** · ${tier.emoji} **${tier.name}** · Level **${format.format(level)}**\n` +
      `\`${'▰'.repeat(bars)}${'▱'.repeat(12 - bars)}\` **${Math.floor(ratio * 100)}%** *(còn ~${format.format(estMsgsLeft)} tin để lên Lv ${format.format(level + 1)})*`,
    )
    .addFields(
      { name: 'Tiến độ cấp tiếp theo', value: `${format.format(experience)} / ${format.format(needed)} XP`, inline: true },
      { name: 'Tổng tích lũy', value: `${format.format(total)} XP`, inline: true },
      { name: 'Danh hiệu', value: `${tier.emoji} ${tier.name}`, inline: true },
      ...(rank ? [{ name: 'Xếp hạng', value: position ? `#${format.format(position)}` : 'Chưa xếp hạng', inline: true }] : []),
      { name: '🔥 Chuỗi ngày', value: streakDays > 0 ? `**${format.format(streakDays)} ngày**` : 'Chưa có streak', inline: true },
      { name: '📅 7 ngày qua', value: `**+${format.format(weeklyXp)} XP** (${format.format(weeklyMessages)} tin)`, inline: true },
      ...(bonusNotes.length ? [{ name: '🚀 Hiệu ứng & Thưởng XP', value: bonusNotes.join(' · '), inline: false }] : []),
    )
    .setFooter({ text: 'Trò chuyện có ý nghĩa · Streak ngày +5 XP · Reply/chat chi tiết được cộng thêm XP' });
}

export function levelUpCardMeta(result = {}) {
  const profile = result.profile || {};
  const currentLevel = Number.isSafeInteger(profile.level) && profile.level >= 0 ? profile.level : 0;
  const crossedLevels = Array.isArray(result.crossedLevels)
    ? result.crossedLevels.filter((level) => Number.isSafeInteger(level) && level > 0).sort((a, b) => a - b)
    : [];
  const levelsGained = Math.max(1, crossedLevels.length || 1);
  const previousLevel = crossedLevels.length ? Math.max(0, crossedLevels[0] - 1) : Math.max(0, currentLevel - levelsGained);
  const rewardSpins = Array.isArray(result.grants)
    ? result.grants.reduce((total, grant) => total + (Number.isSafeInteger(grant?.spins) && grant.spins > 0 ? grant.spins : 0), 0)
    : 0;
  const experienceGained = Number.isSafeInteger(result.experienceGained) && result.experienceGained > 0
    ? result.experienceGained
    : Number.isSafeInteger(result.gainedExperience) && result.gainedExperience > 0 ? result.gainedExperience : 0;
  return {
    previousLevel,
    levelsGained,
    experienceGained,
    rewardSpins,
    happyHour: Boolean(result.happyHour),
    streakBonus: Number(result.streakBonus) || 0,
    qualityBonus: Number(result.qualityBonus) || 0,
  };
}

export function levelUpEmbed(user, result, config = {}) {
  const { level } = cardProgress(result.profile);
  const meta = levelUpCardMeta(result);
  const currentTier = getRankTier(level);
  const previousTier = getRankTier(meta.previousLevel);
  const isTierUp = currentTier.key !== previousTier.key;

  const levelJourney = meta.levelsGained > 1
    ? `LEVEL ${format.format(meta.previousLevel)} → ${format.format(level)} • +${format.format(meta.levelsGained)} CẤP`
    : `LEVEL ${format.format(meta.previousLevel)} → ${format.format(level)}`;
  const summaryParts = [
    `✨ **${escapeMarkdown(user.displayName || user.username || 'Thành viên')}** đạt **${levelJourney}**`,
    `${currentTier.emoji} **${currentTier.name}**`,
    ...(meta.rewardSpins ? [`🎁 **+${format.format(meta.rewardSpins)} lượt quay**`] : []),
    ...(meta.happyHour ? ['⚡ **Giờ Vàng**'] : []),
    ...(meta.qualityBonus > 0 ? [`💬 **+${meta.qualityBonus} Chất lượng**`] : []),
    ...(meta.streakBonus > 0 ? [`🔥 **+${meta.streakBonus} Streak**`] : []),
  ];
  const embed = new EmbedBuilder()
    .setColor(cardAccent(config.accentColor || currentTier.color))
    .setDescription(
      summaryParts.join(' · ') +
      (isTierUp ? `\n🎉 Chúc mừng thăng hạng lên bậc **${currentTier.emoji} ${currentTier.name}**!` : '')
    );
  return embed;
}

export async function withRankCard(embed, user, profile, { config = {}, guildName, position, levelUp = false, levelUpMeta = null, stats = null, render = renderRankCard } = {}) {
  const payload = { embeds: [embed], allowedMentions: quietMentions };
  if (config.imageEnabled === false) return payload;
  const happy = getHappyHourStatus(config);
  const resolvedStats = stats || profile?.stats || null;
  const cardStats = resolvedStats || happy.active
    ? {
        streakDays: Number(resolvedStats?.streakDays || 0),
        weeklyXp: Number(resolvedStats?.weeklyXp || 0),
        happyHour: happy.active,
        happyMultiplier: happy.multiplier,
      }
    : null;
  try {
    const png = await render({
      username: user.displayName || user.username,
      avatarUrl: user.displayAvatarURL?.({ extension: 'png', size: 256, forceStatic: true }),
      guildName, profile, position, levelUp, levelUpMeta: levelUpMeta || undefined, stats: cardStats, accentColor: config.accentColor,
    });
    if (!png) return payload;
    const fileName = levelUp ? 'level-up-card.png' : 'level-card.png';
    const description = levelUp && levelUpMeta
      ? `Level ${levelUpMeta.previousLevel ?? '?'} → ${profile?.level || 0} — cột mốc chat của ${user.username || 'thành viên'}`
      : `Level ${profile?.level || 0} — tiến độ chat của ${user.username || 'thành viên'}`;
    const attachment = new AttachmentBuilder(png, { name: fileName, description });
    // Khi đã có ảnh card chứa đầy đủ thông tin, chỉ gửi ảnh sắc nét (không kèm các dòng chữ trùng lặp trong Embed)
    return { files: [attachment], allowedMentions: quietMentions, _fallbackEmbed: embed };
  } catch { return payload; }
}

export async function sendLevelPayload(send, payload) {
  const { _fallbackEmbed, ...discordPayload } = payload;
  try { return await send(discordPayload); }
  catch (error) {
    // Only retry definite Discord rejections, never ambiguous transport errors
    // that could otherwise duplicate an already delivered announcement.
    if (!discordPayload.files?.length || ![50013, 50035].includes(error?.code)) throw error;
    const { files, ...fallback } = discordPayload;
    const embeds = _fallbackEmbed ? [_fallbackEmbed] : (discordPayload.embeds || []);
    fallback.embeds = embeds.map((embed) => EmbedBuilder.from(embed).setImage(null));
    return send(fallback);
  }
}
