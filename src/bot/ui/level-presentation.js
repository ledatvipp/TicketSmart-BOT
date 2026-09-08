import { AttachmentBuilder, EmbedBuilder, escapeMarkdown } from 'discord.js';
import { cardAccent, cardProgress, renderRankCard } from '../utils/rank-card.js';

const format = new Intl.NumberFormat('vi-VN');
export const quietMentions = Object.freeze({ parse: [], repliedUser: false });

export function rewardGrantSummary(grant) {
  const status = String(grant?.status || '').toUpperCase();
  const summaries = {
    PENDING: 'Sẵn sàng trao khi máy chủ Minecraft kết nối',
    LEASED: 'Đang gửi tới máy chủ Minecraft',
    DEFERRED: 'Hệ thống sẽ tự gửi lại',
    COMPLETED: 'Đã trao thành công',
    FAILED: 'Cần quản trị viên hỗ trợ gửi lại',
  };
  return summaries[status] || 'Đang cập nhật trạng thái';
}

export function profileEmbed(user, profile, { config = {}, position, rank = false } = {}) {
  const { level, needed, experience, total, ratio } = cardProgress(profile);
  const bars = Math.floor(ratio * 12);
  return new EmbedBuilder()
    .setColor(cardAccent(config.accentColor))
    .setAuthor({ name: `${String(user.username || 'Thành viên').slice(0, 80)} • Level Chat`, iconURL: user.displayAvatarURL?.() })
    .setDescription(`**${escapeMarkdown(user.displayName || user.username || 'Thành viên')}** · Level **${format.format(level)}**\n` +
      `\`${'▰'.repeat(bars)}${'▱'.repeat(12 - bars)}\` **${Math.floor(ratio * 100)}%**`)
    .addFields(
      { name: 'Tiến độ cấp tiếp theo', value: `${format.format(experience)} / ${format.format(needed)} XP`, inline: true },
      { name: 'Tổng tích lũy', value: `${format.format(total)} XP`, inline: true },
      ...(rank ? [{ name: 'Xếp hạng', value: position ? `#${format.format(position)}` : 'Chưa xếp hạng', inline: true }] : []),
    )
    .setFooter({ text: 'Trò chuyện có ý nghĩa · Cùng xây dựng cộng đồng' });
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
  return { previousLevel, levelsGained, experienceGained, rewardSpins };
}

export function levelUpEmbed(user, result, config = {}) {
  const { level, needed, experience } = cardProgress(result.profile);
  const meta = levelUpCardMeta(result);
  const levelJourney = meta.levelsGained > 1
    ? `LEVEL ${format.format(meta.previousLevel)} → ${format.format(level)} • +${format.format(meta.levelsGained)} CẤP`
    : `LEVEL ${format.format(meta.previousLevel)} → ${format.format(level)}`;
  return new EmbedBuilder()
    .setColor(cardAccent(config.accentColor))
    .setAuthor({ name: 'LEVEL UP • Cột mốc mới!', iconURL: user.displayAvatarURL?.() })
    .setTitle(`✨ ${levelJourney}`)
    .setDescription(`**${escapeMarkdown(user.displayName || user.username || 'Thành viên')}** vừa mở khóa một cột mốc mới. Tiếp tục trò chuyện có ý nghĩa để tiến xa hơn!`)
    .addFields(
      { name: 'XP vừa nhận', value: `**+${format.format(meta.experienceGained)} XP**`, inline: true },
      { name: 'Tiến độ level tiếp theo', value: `${format.format(experience)} / ${format.format(needed)} XP`, inline: true },
      ...(meta.rewardSpins ? [{ name: '🎁 Phần thưởng Minecraft', value: `**+${format.format(meta.rewardSpins)} lượt quay** đã vào hàng đợi cấp thưởng.`, inline: false }] : []),
    )
    .setFooter({ text: 'LEVEL CHAT • Mỗi đóng góp đều được ghi nhận' })
    .setTimestamp();
}

export async function withRankCard(embed, user, profile, { config = {}, guildName, position, levelUp = false, levelUpMeta = null, render = renderRankCard } = {}) {
  const payload = { embeds: [embed], allowedMentions: quietMentions };
  if (config.imageEnabled === false) return payload;
  try {
    const png = await render({
      username: user.displayName || user.username,
      avatarUrl: user.displayAvatarURL?.({ extension: 'png', size: 256, forceStatic: true }),
      guildName, profile, position, levelUp, levelUpMeta: levelUpMeta || undefined, accentColor: config.accentColor,
    });
    if (!png) return payload;
    const fileName = levelUp ? 'level-up-card.png' : 'level-card.png';
    const description = levelUp && levelUpMeta
      ? `Level ${levelUpMeta.previousLevel ?? '?'} → ${profile?.level || 0} — cột mốc chat của ${user.username || 'thành viên'}`
      : `Level ${profile?.level || 0} — tiến độ chat của ${user.username || 'thành viên'}`;
    const attachment = new AttachmentBuilder(png, { name: fileName, description });
    embed.setImage(`attachment://${fileName}`);
    return { ...payload, files: [attachment] };
  } catch { return payload; }
}

export async function sendLevelPayload(send, payload) {
  try { return await send(payload); }
  catch (error) {
    // Only retry definite Discord rejections, never ambiguous transport errors
    // that could otherwise duplicate an already delivered announcement.
    if (!payload.files?.length || ![50013, 50035].includes(error?.code)) throw error;
    const { files, ...fallback } = payload;
    fallback.embeds = payload.embeds.map((embed) => EmbedBuilder.from(embed).setImage(null));
    return send(fallback);
  }
}
