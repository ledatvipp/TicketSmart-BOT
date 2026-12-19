import { SlashCommandBuilder, ChannelType, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder } from 'discord.js';
import { randomUUID } from 'node:crypto';
import { ACTION_PERMISSION, resolveContext, assertManualPermission } from './moderation-permissions.js';
import { moderationRequest } from './moderation-client.js';
import { getConfig } from '../utils/api.js';
import { normalizeModerationConfig } from '../../moderation/config.js';
import { BotGuard } from '../security/botGuard.js';
import { runModerationTickNow } from '../jobs/moderation.js';

const descriptions = { warn: 'Ghi cảnh cáo thủ công cho thành viên', warnings: 'Xem cảnh cáo đã ghi cho thành viên', mute: 'Tạm hạn chế chat của thành viên', unmute: 'Gỡ hạn chế chat của thành viên', kick: 'Mời thành viên rời server sau xác nhận', ban: 'Cấm thành viên sau xác nhận', unban: 'Gỡ cấm thành viên theo ID', clear: 'Xem trước và dọn tối đa 100 tin trong 24 giờ', deletemessage: 'Xem trước và dọn tin của một người trong kênh đã chọn' };
const ACTION_META = {
  warn: { title: '⚠️ Đã Ghi Nhận Cảnh Cáo (Warn)', color: 0xF1C40F },
  mute: { title: '🔇 Đã Tạm Khóa Chat (Timeout / Mute)', color: 0xE67E22 },
  unmute: { title: '🔊 Đã Gỡ Hạn Chế Chat (Unmute)', color: 0x2ECC71 },
  kick: { title: '👢 Đã Mời Rời Server (Kick)', color: 0xE74C3C },
  ban: { title: '🔨 Đã Cấm Thành Viên (Ban)', color: 0xC0392B },
  unban: { title: '🔓 Đã Gỡ Lệnh Cấm (Unban)', color: 0x2ECC71 },
  clear: { title: '🧹 Đã Dọn Dẹp Tin Nhắn Kênh (Clear)', color: 0x3498DB },
  deletemessage: { title: '🗑️ Đã Dọn Tin Nhắn Thành Viên', color: 0x3498DB },
};
export function moderationCommandData(name) {
  const data = new SlashCommandBuilder().setName(name).setDescription(descriptions[name]).setDMPermission(false).setDefaultMemberPermissions(ACTION_PERMISSION[name]);
  if (name === 'unban') data.addStringOption((o) => o.setName('userid').setDescription('Discord ID cần gỡ cấm').setRequired(true));
  else if (name !== 'clear') data.addUserOption((o) => o.setName('user').setDescription('Thành viên cần xử lý').setRequired(true));
  if (['clear', 'deletemessage'].includes(name)) data.addIntegerOption((o) => o.setName('count').setDescription('Số tin nhắn tối đa').setMinValue(1).setMaxValue(name === 'clear' ? 100 : 500).setRequired(true));
  if (name === 'mute') data.addIntegerOption((o) => o.setName('minutes').setDescription('Thời gian timeout (phút)').setMinValue(1).setMaxValue(40320).setRequired(true));
  if (name !== 'warnings') data.addStringOption((o) => o.setName('reason').setDescription('Lý do để ghi nhật ký').setMaxLength(400).setRequired(true));
  if (['clear', 'deletemessage'].includes(name)) data.addChannelOption((o) => o.setName('channel').setDescription('Kênh công khai đã chọn trong cấu hình').addChannelTypes(ChannelType.GuildText));
  return data;
}
export async function previewMessages(channel, { userId, count, now = Date.now() }) {
  const found = []; let before; let scanned = 0;
  while (scanned < 500 && found.length < count) {
    const messages = await channel.messages.fetch({ limit: Math.min(100, 500 - scanned), ...(before ? { before } : {}) });
    if (!messages.size) break;
    let tooOld = false;
    for (const message of messages.values()) {
      scanned++;
      if (now - message.createdTimestamp > 86400_000) { tooOld = true; break; }
      if (!userId || message.author?.id === userId) found.push({ id: message.id, authorId: message.author.id, content: String(message.content || '[Tệp hoặc nội dung nhúng]').slice(0, 120) });
      if (found.length >= count) break;
    }
    before = messages.last().id;
    if (tooOld || messages.size < 100) break;
  }
  return found.slice(0, count);
}
async function confirm(interaction, text) {
  const key = `moderation_confirm:${randomUUID()}`;
  const message = await interaction.editReply({ content: text, components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(key).setLabel('Xác nhận').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId(`${key}:cancel`).setLabel('Hủy').setStyle(ButtonStyle.Secondary))] });
  try {
    const click = await message.awaitMessageComponent({ componentType: ComponentType.Button, time: 30_000, filter: (i) => i.user.id === interaction.user.id && [key, `${key}:cancel`].includes(i.customId) });
    await click.deferUpdate(); await interaction.editReply({ components: [] }); return click.customId === key;
  } catch { await interaction.editReply({ content: '⏳ Đã hết thời gian xác nhận thao tác.', components: [] }); return false; }
}
export async function executeModerationCommand(name, interaction) {
  await interaction.deferReply({ ephemeral: true });
  try {
    if (!interaction.guildId) throw new Error('Lệnh chỉ dùng trong server');
    if (name !== 'warnings') {
      const rateCheck = BotGuard.checkAdminCommandRateLimit(interaction.user.id, name, {
        maxActions: ['kick', 'ban', 'clear', 'deletemessage'].includes(name) ? 4 : 8,
        windowMs: 30_000,
      });
      if (!rateCheck.allowed) {
        await interaction.editReply({ content: rateCheck.reason, components: [], allowedMentions: { parse: [] } });
        return;
      }
    }
    const cfgResponse = await getConfig(); const raw = cfgResponse?.data || cfgResponse; const cfg = normalizeModerationConfig(raw?.moderationConfig);
    const channel = interaction.options.getChannel('channel') || interaction.channel;
    const rawReason = interaction.options.getString('reason') || 'Xem cảnh cáo';
    const cleanReason = BotGuard.sanitizeInput(rawReason, { maxLength: 400 }) || 'Thao tác kiểm duyệt';
    const action = { guildId: interaction.guildId, channelId: channel.id, userId: interaction.options.getUser('user')?.id || interaction.options.getString('userid')?.trim() || interaction.user.id, actorId: interaction.user.id, action: name, reason: cleanReason, minutes: interaction.options.getInteger('minutes') || 5, count: interaction.options.getInteger('count') || 1, interactionId: interaction.id };
    const context = await resolveContext(interaction.client, action);
    await assertManualPermission(context, action, cfg, raw.staffRoleId);
    if (name === 'warnings') {
      const rows = await moderationRequest('get', `/warnings/bot?userId=${encodeURIComponent(action.userId)}`);
      const embed = new EmbedBuilder()
        .setColor(rows.length >= 3 ? 0xE74C3C : rows.length > 0 ? 0xF1C40F : 0x2ECC71)
        .setTitle(`📋 Hồ Sơ Cảnh Cáo (${rows.length})`)
        .setDescription(
          rows.length
            ? rows.map((r, idx) => `**#${idx + 1}** • ${r.reason}\n↳ 👮 Bởi: ${r.actorId ? `<@${r.actorId}>` : 'Staff'} — <t:${Math.floor(new Date(r.createdAt).getTime() / 1000)}:f>`).join('\n\n').slice(0, 3800)
            : `✅ Thành viên <@${action.userId}> hiện chưa có cảnh cáo thủ công nào.`
        )
        .addFields(
          { name: '👤 Thành viên', value: `<@${action.userId}> (\`${action.userId}\`)`, inline: true },
          { name: '📊 Mức cảnh báo', value: rows.length >= 3 ? '🔴 Cao (≥ 3 lần)' : rows.length > 0 ? '🟡 Đang theo dõi' : '🟢 Trong sạch', inline: true }
        )
        .setTimestamp();
      await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } }); return;
    }
    if (['clear', 'deletemessage'].includes(name)) {
      const preview = await previewMessages(context.channel, { userId: name === 'deletemessage' ? action.userId : null, count: action.count });
      if (!preview.length) { await interaction.editReply('ℹ️ Không tìm thấy tin nhắn phù hợp trong vòng 24 giờ và 500 tin gần nhất.'); return; }
      if (!(await confirm(interaction, `⚠️ Xác nhận xóa **${preview.length} tin nhắn** trong <#${action.channelId}>?\n${preview.slice(0, 8).map((m) => `• <@${m.authorId}>: ${m.content.replace(/[`@]/g, '')}`).join('\n')}`))) return;
      action.messageIds = preview.map((m) => m.id); action.confirmed = true;
    } else if (['kick', 'ban'].includes(name)) {
      if (!(await confirm(interaction, `⚠️ Xác nhận **${name === 'kick' ? 'MỜI RỜI SERVER (KICK)' : 'CẤM VĨNH VIỄN (BAN)'}** đối với <@${action.userId}> (\`${action.userId}\`)?\n📝 **Lý do:** ${action.reason}`))) return;
      action.confirmed = true;
    }
    const refreshed = await moderationRequest('get', `/configuration/bot`);
    await assertManualPermission(await resolveContext(interaction.client, action), action, refreshed.config, refreshed.staffRoleId);
    const batches = name === 'deletemessage' ? Array.from({ length: Math.ceil(action.messageIds.length / 100) }, (_, i) => action.messageIds.slice(i * 100, i * 100 + 100)) : [action.messageIds || []];
    const ids = [];
    for (let i = 0; i < batches.length; i++) {
      const row = await moderationRequest('post', '/manual/bot', { ...action, messageIds: batches[i], batchIndex: i }); ids.push(row.id);
    }
    // Kích hoạt thực thi ngay lập tức để thao tác có hiệu lực tức thì trên Discord
    await runModerationTickNow(interaction.client).catch(() => {});

    const meta = ACTION_META[name] || { title: `✅ Đã Thực Thi /${name}`, color: 0x5865F2 };
    const fields = [
      { name: '👮 Người thực hiện', value: `<@${interaction.user.id}>`, inline: true },
      { name: '📍 Kênh', value: `<#${action.channelId}>`, inline: true },
    ];
    if (name !== 'clear') {
      fields.unshift({ name: '👤 Đối tượng', value: `<@${action.userId}> (\`${action.userId}\`)`, inline: true });
    }
    if (name === 'mute') {
      fields.push({ name: '⏱️ Thời lượng Timeout', value: `**${action.minutes} phút**`, inline: true });
    }
    if (['clear', 'deletemessage'].includes(name)) {
      fields.push({ name: '🧹 Số tin nhắn xử lý', value: `**${(action.messageIds || []).length} tin**`, inline: true });
    }
    fields.push({ name: '📝 Lý do', value: action.reason, inline: false });

    const resultEmbed = new EmbedBuilder()
      .setColor(meta.color)
      .setTitle(meta.title)
      .setDescription(`Hồ sơ kiểm duyệt **${ids.join(', ')}** đã được ghi nhận và kích hoạt xử lý an toàn.`)
      .addFields(fields)
      .setFooter({ text: `BotGuard Security • Case ID: ${ids[0] || 'N/A'}` })
      .setTimestamp();

    await interaction.editReply({ content: '', embeds: [resultEmbed], components: [], allowedMentions: { parse: [] } });
  } catch (e) { await interaction.editReply({ content: `❌ Không thể xử lý: ${e.message}`.slice(0, 1800), components: [], allowedMentions: { parse: [] } }); }
}

