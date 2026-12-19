// ========================
// Slash Command: /hop
// Quản lý lịch họp, điểm danh tự động Voice & Thư ký AI ghi biên bản ngay trong Discord
// ========================

import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  EmbedBuilder,
} from 'discord.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import {
  formatBangkokDateTime,
  formatCurrency,
  buildStage1Presentation,
  buildStage2Presentation,
} from '../ui/meeting-presentation.js';
import { runMeetingSchedulerTick } from '../jobs/meetingScheduler.js';
import {
  stopAndFinalizeMeetingRecording,
  abortMeetingRecording,
} from '../services/meetingVoiceRecorder.js';
import { invalidateVoiceMeetingsCache } from '../events/voiceStateUpdate.js';

/**
 * Phân tích thời gian họp linh hoạt theo giờ Việt Nam / Bangkok (GMT+7):
 * - "ngay" / "now" -> Bắt đầu ngay lập tức
 * - "+15m" / "15p" / "+1h" -> Sau N phút/giờ kể từ hiện tại
 * - "21:00" -> 21:00 hôm nay (hoặc ngày mai nếu giờ đó đã qua hơn 2 phút)
 * - "21:00 15/11/2026" hoặc "15/11/2026 21:00"
 */
export function parseBangkokScheduleInput(rawInput, now = new Date()) {
  const text = String(rawInput || '').trim();
  if (!text) return null;

  if (/^(ngay|now|bây\s*giờ|bay\s*gio|liền|lien)$/i.test(text)) {
    return new Date(now.getTime());
  }

  const relMatch = /^\+?(\d{1,4})\s*(m|min|p|phut|phút|h|hr|g|gio|giờ)$/i.exec(text);
  if (relMatch) {
    const val = Number.parseInt(relMatch[1], 10);
    const unit = relMatch[2].toLowerCase();
    const mult = unit.startsWith('h') || unit.startsWith('g') ? 3600_000 : 60_000;
    return new Date(now.getTime() + val * mult);
  }

  // Giờ hiện tại ở GMT+7
  const bangkokOffsetMs = 7 * 3600_000;
  const bangkokNow = new Date(now.getTime() + bangkokOffsetMs);

  let hour = null;
  let minute = null;
  let day = bangkokNow.getUTCDate();
  let month = bangkokNow.getUTCMonth() + 1;
  let year = bangkokNow.getUTCFullYear();
  let hasExplicitDate = false;

  // Dạng "HH:mm DD/MM/YYYY" hoặc "HH:mm DD-MM-YYYY" (năm tùy chọn)
  const timeFirst = /^(\d{1,2})[:h](\d{2})(?:\s+(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?)?$/i.exec(text);
  const dateFirst = /^(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?\s+(\d{1,2})[:h](\d{2})$/i.exec(text);

  if (timeFirst) {
    hour = Number.parseInt(timeFirst[1], 10);
    minute = Number.parseInt(timeFirst[2], 10);
    if (timeFirst[3] && timeFirst[4]) {
      hasExplicitDate = true;
      day = Number.parseInt(timeFirst[3], 10);
      month = Number.parseInt(timeFirst[4], 10);
      if (timeFirst[5]) {
        const y = Number.parseInt(timeFirst[5], 10);
        year = y < 100 ? 2000 + y : y;
      }
    }
  } else if (dateFirst) {
    hasExplicitDate = true;
    day = Number.parseInt(dateFirst[1], 10);
    month = Number.parseInt(dateFirst[2], 10);
    if (dateFirst[3]) {
      const y = Number.parseInt(dateFirst[3], 10);
      year = y < 100 ? 2000 + y : y;
    }
    hour = Number.parseInt(dateFirst[4], 10);
    minute = Number.parseInt(dateFirst[5], 10);
  } else {
    const parsedIso = new Date(text);
    if (!Number.isNaN(parsedIso.getTime())) return parsedIso;
    return null;
  }

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0) - bangkokOffsetMs;
  let targetDate = new Date(targetUtcMs);

  // Nếu chỉ nhập "HH:mm" và giờ đó hôm nay đã qua quá 2 phút -> tự động tính sang ngày mai
  if (!hasExplicitDate && targetDate.getTime() < now.getTime() - 2 * 60_000) {
    targetDate = new Date(targetDate.getTime() + 24 * 3600_000);
  }

  return targetDate;
}

export const data = new SlashCommandBuilder()
  .setName('hop')
  .setDescription('🎙️ Quản lý lịch họp, tự động điểm danh Voice & Thư ký AI ghi biên bản')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('tao')
      .setDescription('📅 Tạo cuộc họp mới (Tự động điểm danh Voice + Thư ký AI ghi biên bản)')
      .addStringOption((opt) =>
        opt.setName('title').setDescription('Tiêu đề cuộc họp (VD: Họp Admin tuần 2)').setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('time')
          .setDescription('Giờ họp VN: "ngay", "+15p", "21:00", hoặc "21:00 15/11/2026"')
          .setRequired(true)
      )
      .addChannelOption((opt) =>
        opt
          .setName('voice_channel')
          .setDescription('Kênh Voice diễn ra cuộc họp')
          .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
          .setRequired(true)
      )
      .addRoleOption((opt) =>
        opt
          .setName('required_role')
          .setDescription('Role bắt buộc tham gia (Tự động lấy toàn bộ thành viên trong Role)')
          .setRequired(false)
      )
      .addChannelOption((opt) =>
        opt
          .setName('announce_channel')
          .setDescription('Kênh đăng thông báo & Biên Bản AI (mặc định là kênh hiện tại)')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(false)
      )
      .addBooleanOption((opt) =>
        opt
          .setName('record_ai')
          .setDescription('Bật Thư ký AI vào Voice ghi âm & xuất Biên Bản tự động (mặc định: Bật)')
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt.setName('description').setDescription('Nội dung / chương trình cuộc họp').setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('ket-thuc')
      .setDescription('🛑 Kết thúc cuộc họp đang diễn ra & xuất Biên Bản AI + file lời thoại .txt')
      .addStringOption((opt) =>
        opt
          .setName('id')
          .setDescription('Mã cuộc họp (để trống sẽ tự chọn cuộc họp đang diễn ra mới nhất)')
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('huy')
      .setDescription('🚫 Hủy lịch họp sắp tới hoặc đang diễn ra (không tính phạt điểm danh)')
      .addStringOption((opt) =>
        opt
          .setName('id')
          .setDescription('Mã cuộc họp (để trống sẽ tự chọn cuộc họp chưa kết thúc mới nhất)')
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName('reason')
          .setDescription('Lý do hủy cuộc họp (tùy chọn)')
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('diem-danh')
      .setDescription('✅ Điểm danh hoặc ghi nhận phép thủ công cho thành viên')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Thành viên cần cập nhật điểm danh').setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('status')
          .setDescription('Trạng thái điểm danh mới')
          .setRequired(true)
          .addChoices(
            { name: '🔵 Có mặt (ATTENDED)', value: 'ATTENDED' },
            { name: '🟡 Xin phép hợp lệ (EXCUSED)', value: 'EXCUSED' },
            { name: '❌ Vắng không phép (ABSENT)', value: 'ABSENT' }
          )
      )
      .addStringOption((opt) =>
        opt
          .setName('note')
          .setDescription('Lý do xin phép hoặc ghi chú của Admin')
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName('id')
          .setDescription('Mã cuộc họp (để trống sẽ tự chọn cuộc họp đang diễn ra / sắp tới)')
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('danh-sach')
      .setDescription('📋 Xem danh sách các cuộc họp sắp tới và đang diễn ra')
  )
  .addSubcommand((sub) =>
    sub
      .setName('thong-ke')
      .setDescription('💰 Thống kê vi phạm vắng họp & tiền phạt trong tháng')
      .addIntegerOption((opt) =>
        opt.setName('month').setDescription('Tháng (1-12, mặc định tháng hiện tại)').setMinValue(1).setMaxValue(12)
      )
      .addIntegerOption((opt) =>
        opt.setName('year').setDescription('Năm (VD: 2026)').setMinValue(2024).setMaxValue(2100)
      )
  );

export async function execute(interaction) {
  const sub = interaction.options.getSubcommand();
  await interaction.deferReply({ ephemeral: true });

  try {
    if (sub === 'tao') {
      const title = interaction.options.getString('title', true).trim();
      const timeStr = interaction.options.getString('time', true).trim();
      const voiceChannel = interaction.options.getChannel('voice_channel', true);
      const requiredRole = interaction.options.getRole('required_role');
      const announceChannel = interaction.options.getChannel('announce_channel') || interaction.channel;
      const recordVoice = interaction.options.getBoolean('record_ai') ?? true;
      const description = interaction.options.getString('description')?.trim() || '';

      const scheduledAt = parseBangkokScheduleInput(timeStr);
      if (!scheduledAt) {
        await interaction.editReply({
          content: '❌ **Định dạng thời gian không hợp lệ!** Hãy nhập `"ngay"`, `"+15p"`, `"21:00"` hoặc `"21:00 15/11/2026"`.',
        });
        return;
      }

      let requiredUserIds = [];
      if (requiredRole && interaction.guild) {
        await interaction.guild.members.fetch().catch(() => {});
        const roleMembers = requiredRole.members
          .filter((m) => !m.user?.bot)
          .map((m) => m.id);
        requiredUserIds = [...new Set(roleMembers)];
      }

      const guildId = interaction.guildId || process.env.GUILD_ID || '@me';
      const voiceUrl = `https://discord.com/channels/${guildId}/${voiceChannel.id}`;

      const resp = await apiClient.post('/api/meetings', {
        title,
        description,
        scheduledAt: scheduledAt.toISOString(),
        voiceUrl,
        voiceChannelId: voiceChannel.id,
        announcementChannelId: announceChannel?.id || interaction.channelId,
        recordVoice,
        requiredUserIds,
        creatorId: interaction.user.id,
        creatorName: interaction.user.displayName || interaction.user.username || 'Admin',
        guildId,
      });

      const created = resp.data?.data;

      // Kích hoạt ngay lập tức nếu lịch họp nằm trong khung <= 30 phút (hoặc bắt đầu "ngay")
      if (scheduledAt.getTime() - Date.now() <= 30 * 60_000) {
        await runMeetingSchedulerTick(interaction.client);
      }

      await interaction.editReply({
        content: [
          `✅ **Đã tạo cuộc họp thành công!**`,
          `• **Tiêu đề:** ${created.title}`,
          `• **Mã họp:** \`${created.id}\``,
          `• **Thời gian:** ${formatBangkokDateTime(created.scheduledAt)} (Giờ Bangkok)`,
          `• **Phòng Voice:** <#${voiceChannel.id}>`,
          `• **Kênh thông báo:** <#${announceChannel?.id || interaction.channelId}>`,
          `• **Thành viên bắt buộc:** ${requiredUserIds.length} người${requiredRole ? ` (Role <@&${requiredRole.id}>)` : ''}`,
          `• **Thư ký AI & Auto Điểm danh Voice:** ${recordVoice ? '🟢 Bật tự động' : '⚪ Chỉ điểm danh'}`,
        ].join('\n'),
      });
      return;
    }

    if (sub === 'ket-thuc') {
      let targetId = interaction.options.getString('id')?.trim() || '';
      if (!targetId) {
        const listResp = await apiClient.get('/api/meetings?limit=20');
        const items = listResp.data?.data || [];
        const active = items.find((m) => m.status === 'IN_PROGRESS')
          || items.find((m) => m.status !== 'COMPLETED' && m.status !== 'CANCELLED');
        targetId = active?.id || '';
      }

      if (!targetId) {
        await interaction.editReply({
          content: '❌ Hiện không có cuộc họp nào đang diễn ra để kết thúc.',
        });
        return;
      }

      await interaction.editReply({
        content: `⏳ **Đang đóng phiên thu âm & tổng hợp Biên Bản AI cho cuộc họp \`${targetId}\`...**`,
      });

      const actorLabel = interaction.user.displayName || interaction.user.username || 'Admin';
      const result = await stopAndFinalizeMeetingRecording(interaction.client, targetId, {
        endedReason: `Lệnh /hop ket-thuc bởi ${actorLabel}`,
        fallbackChannelId: interaction.channelId,
      });

      await interaction.editReply({
        content: [
          `✅ **Đã kết thúc cuộc họp "${result?.meeting?.title || targetId}"!**`,
          `• **Số lượt phát biểu đã chép lời:** ${result?.segmentsCount || 0}`,
          `• Biên Bản AI và tệp lời thoại \`.txt\` đã được đăng lên kênh thông báo & lưu trên Web Dashboard.`,
        ].join('\n'),
      });
      return;
    }

    if (sub === 'huy') {
      let targetId = interaction.options.getString('id')?.trim() || '';
      const reason = interaction.options.getString('reason')?.trim() || '';
      if (!targetId) {
        const listResp = await apiClient.get('/api/meetings?limit=20');
        const items = listResp.data?.data || [];
        const open = items.find((m) => m.status === 'IN_PROGRESS')
          || items.find((m) => m.status !== 'COMPLETED' && m.status !== 'CANCELLED');
        targetId = open?.id || '';
      }

      if (!targetId) {
        await interaction.editReply({
          content: '❌ Hiện không có cuộc họp nào đang mở hoặc sắp diễn ra để hủy.',
        });
        return;
      }

      const actorLabel = interaction.user.displayName || interaction.user.username || 'Admin';
      const cancelResp = await apiClient.post(`/api/meetings/${targetId}/cancel`, {
        reason,
        actorId: interaction.user.id,
        actorName: actorLabel,
      });
      const cancelled = cancelResp.data?.data;

      invalidateVoiceMeetingsCache();
      await abortMeetingRecording(interaction.client, targetId, {
        reason: reason || 'Hủy bằng lệnh /hop huy',
        cancelledBy: actorLabel,
      });

      await interaction.editReply({
        content: [
          `🚫 **Đã hủy lịch họp "${cancelled?.title || targetId}" thành công!**`,
          `• Toàn bộ điểm danh & khoản phạt của cuộc họp này đã được gỡ bỏ.`,
          ...(reason ? [`• **Lý do:** ${reason}`] : []),
        ].join('\n'),
      });
      return;
    }

    if (sub === 'diem-danh') {
      const targetUser = interaction.options.getUser('user', true);
      const nextStatus = interaction.options.getString('status', true);
      const note = interaction.options.getString('note')?.trim() || '';
      let targetId = interaction.options.getString('id')?.trim() || '';

      if (!targetId) {
        const listResp = await apiClient.get('/api/meetings?limit=20');
        const items = (listResp.data?.data || []).filter((m) => m.status !== 'CANCELLED');
        const target = items.find((m) => m.status === 'IN_PROGRESS')
          || items.find((m) => m.status === 'NOTIFIED' || m.status === 'REMINDED')
          || items.find((m) => m.status !== 'COMPLETED')
          || items[0];
        targetId = target?.id || '';
      }

      if (!targetId) {
        await interaction.editReply({
          content: '❌ Không tìm thấy cuộc họp nào phù hợp để cập nhật điểm danh.',
        });
        return;
      }

      const actorLabel = interaction.user.displayName || interaction.user.username || 'Admin';
      const member = interaction.guild?.members?.fetch
        ? await interaction.guild.members.fetch(targetUser.id).catch(() => null)
        : null;
      const targetName = member?.displayName || targetUser.globalName || targetUser.username || targetUser.id;
      const targetAvatar = targetUser.displayAvatarURL?.() || null;

      await apiClient.patch(`/api/meetings/${targetId}/attendees/${targetUser.id}`, {
        status: nextStatus,
        discordName: targetName,
        discordAvatar: targetAvatar,
        actorId: interaction.user.id,
        actorName: actorLabel,
        ...(nextStatus === 'EXCUSED' && note ? { excuseReason: note } : {}),
        ...(note ? { adminNote: note } : {}),
      });

      invalidateVoiceMeetingsCache();

      // Làm mới ngay Embed Stage 2 hoặc Stage 1 trên kênh thông báo
      const detailResp = await apiClient.get(`/api/meetings/${targetId}`).catch(() => null);
      const updatedMeeting = detailResp?.data?.data;
      if (updatedMeeting?.announcementChannelId && interaction.client?.channels?.fetch) {
        const channel = await interaction.client.channels.fetch(updatedMeeting.announcementChannelId).catch(() => null);
        const msgId = updatedMeeting.checkinMessageId || updatedMeeting.remindMessageId;
        if (channel?.messages?.fetch && msgId) {
          const msg = await channel.messages.fetch(msgId).catch(() => null);
          if (msg?.editable && updatedMeeting.status !== 'COMPLETED' && updatedMeeting.status !== 'CANCELLED') {
            const presentation = updatedMeeting.checkinMessageId
              ? buildStage2Presentation(updatedMeeting, { checkinClosed: Boolean(updatedMeeting.penaltiesFinalized) })
              : buildStage1Presentation(updatedMeeting);
            await msg.edit({
              embeds: presentation.embeds,
              components: presentation.components,
            }).catch(() => {});
          }
        }
      }

      const statusLabel = nextStatus === 'ATTENDED'
        ? '🔵 Có mặt'
        : nextStatus === 'EXCUSED'
          ? '🟡 Xin phép hợp lệ (miễn phạt)'
          : '❌ Vắng mặt';

      await interaction.editReply({
        content: [
          `✅ **Đã cập nhật điểm danh cho <@${targetUser.id}> trong cuộc họp "${updatedMeeting?.title || targetId}"!**`,
          `• **Trạng thái mới:** ${statusLabel}`,
          ...(note ? [`• **Ghi chú:** ${note}`] : []),
        ].join('\n'),
      });
      return;
    }

    if (sub === 'danh-sach') {
      const listResp = await apiClient.get('/api/meetings?limit=15');
      const items = (listResp.data?.data || []).filter((m) => m.status !== 'CANCELLED');
      const activeOrUpcoming = items.filter((m) => m.status !== 'COMPLETED').slice(0, 10);

      if (activeOrUpcoming.length === 0) {
        await interaction.editReply({
          content: '📭 Hiện không có cuộc họp nào sắp tới hoặc đang diễn ra. Dùng `/hop tao` để lên lịch họp mới!',
        });
        return;
      }

      const lines = activeOrUpcoming.map((m, idx) => {
        const attended = (m.attendees || []).filter((a) => a.status === 'ATTENDED').length;
        const total = (m.attendees || []).length;
        const statusBadge = m.status === 'IN_PROGRESS' ? '🔴 Đang họp' : m.status === 'NOTIFIED' ? '🟡 Đã nhắc' : '📅 Đã lên lịch';
        return `**${idx + 1}. ${m.title}** (${statusBadge})\n   🕒 ${formatBangkokDateTime(m.scheduledAt)} • 👥 ${attended}/${total} có mặt • ID: \`${m.id}\``;
      });

      const embed = new EmbedBuilder()
        .setTitle('📅 Danh Sách Cuộc Họp Đang Hoạt Động')
        .setColor(0x3498DB)
        .setDescription(lines.join('\n\n'))
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
      return;
    }

    if (sub === 'thong-ke') {
      const month = interaction.options.getInteger('month');
      const year = interaction.options.getInteger('year');
      const params = new URLSearchParams();
      if (month) params.set('month', String(month));
      if (year) params.set('year', String(year));

      const statsResp = await apiClient.get(`/api/meetings/stats/penalties?${params.toString()}`);
      const stats = statsResp.data?.data;

      const userLines = (stats?.users || []).slice(0, 15).map((u, i) => (
        `**${i + 1}.** <@${u.discordId}> — Vắng **${u.violationCount}** lần • Phạt: **${formatCurrency(u.totalPenalty)}**`
      ));

      const embed = new EmbedBuilder()
        .setTitle(`💰 Thống Kê Vi Phạm Họp Tháng ${stats?.month}/${stats?.year}`)
        .setColor(stats?.totalPenalty > 0 ? 0xE74C3C : 0x2ECC71)
        .setDescription(
          `📊 **Tổng lượt vắng không phép:** ${stats?.totalViolations || 0}\n` +
          `💵 **Tổng tiền phạt ghi nhận:** **${formatCurrency(stats?.totalPenalty || 0)}**\n\n` +
          (userLines.length > 0 ? userLines.join('\n') : '*🎉 Không có thành viên nào vi phạm trong tháng này!*')
        )
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    }
  } catch (error) {
    logger.error('[HopCmd] Lỗi thực thi lệnh /hop:', error.message);
    const msg = error.response?.data?.message || 'Không thể thực hiện lệnh /hop lúc này.';
    await interaction.editReply({ content: `❌ ${msg}` });
  }
}
