// ========================
// Meeting Interaction Handler
// Xử lý nút bấm xác nhận, modal báo vắng, điểm danh khóa đúng phòng voice,
// và nút Kết thúc họp & Xuất Biên Bản AI
// discord.js v14, ES Modules
// ========================

import {
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import {
  buildStage1Presentation,
  buildStage2Presentation,
} from '../ui/meeting-presentation.js';
import { stopAndFinalizeMeetingRecording } from '../services/meetingVoiceRecorder.js';

/**
 * Trợ giúp kiểm tra trạng thái Voice State của user
 */
function checkUserInVoice(interaction) {
  if (interaction.member?.voice?.channelId) {
    return interaction.member.voice.channelId;
  }

  if (interaction.client?.guilds?.cache) {
    for (const guild of interaction.client.guilds.cache.values()) {
      const member = guild.members?.cache?.get(interaction.user.id);
      if (member?.voice?.channelId) {
        return member.voice.channelId;
      }
    }
  }

  return null;
}

/**
 * Kiểm tra quyền kết thúc cuộc họp (Người tạo cuộc họp hoặc Admin / ManageGuild)
 */
function canEndMeeting(interaction, meeting) {
  if (meeting?.creatorId && interaction.user?.id === meeting.creatorId) {
    return true;
  }
  const perms = interaction.memberPermissions || interaction.member?.permissions;
  if (perms?.has?.(PermissionFlagsBits.Administrator) || perms?.has?.(PermissionFlagsBits.ManageGuild)) {
    return true;
  }
  return false;
}

/**
 * Trợ giúp cập nhật lại Embed trên tin nhắn sau khi thành viên tương tác thành công
 */
async function tryUpdateMeetingMessage(interaction, meetingId, stage = 1) {
  try {
    if (!interaction.message || !interaction.message.editable) return;
    const res = await apiClient.get(`/api/meetings/${meetingId}`);
    const meeting = res.data?.data;
    if (!meeting) return;

    const presentation = stage === 2
      ? buildStage2Presentation(meeting, { checkinClosed: Boolean(meeting.penaltiesFinalized) })
      : buildStage1Presentation(meeting);

    await interaction.message.edit({
      embeds: presentation.embeds,
      components: presentation.components,
    });
  } catch (err) {
    logger.warn(`Không thể cập nhật embed cuộc họp ${meetingId}:`, err.message);
  }
}

/**
 * Xử lý nút bấm Meeting buttons:
 * - meeting_confirm:<meetingId>
 * - meeting_absent:<meetingId>
 * - meeting_checkin:<meetingId>
 * - meeting_end:<meetingId>
 */
export async function handleMeetingButton(interaction) {
  const { customId } = interaction;

  if (customId.startsWith('meeting_confirm:')) {
    const meetingId = customId.split(':')[1];
    try {
      await interaction.deferReply({ ephemeral: true });

      await apiClient.post('/api/meetings/bot/confirm', {
        meetingId,
        discordId: interaction.user.id,
        discordName: interaction.user.displayName || interaction.user.username,
        discordAvatar: interaction.user.displayAvatarURL?.() || null,
      });

      await interaction.editReply({
        content: '✅ **Xác nhận thành công!** Bạn đã đăng ký có thể tham gia cuộc họp.',
      });

      await tryUpdateMeetingMessage(interaction, meetingId, 1);
    } catch (error) {
      logger.error(`Lỗi meeting_confirm [${meetingId}]:`, error.message);
      const msg = error.response?.data?.message || 'Có lỗi xảy ra khi xác nhận tham gia.';
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: `❌ ${msg}` });
      } else {
        await interaction.reply({ content: `❌ ${msg}`, ephemeral: true });
      }
    }
    return true;
  }

  if (customId.startsWith('meeting_absent:')) {
    const meetingId = customId.split(':')[1];
    try {
      const modal = new ModalBuilder()
        .setCustomId(`meeting_excuse_modal:${meetingId}`)
        .setTitle('Báo Vắng Cuộc Họp');

      const reasonInput = new TextInputBuilder()
        .setCustomId('excuse_reason')
        .setLabel('Lý do vắng mặt')
        .setPlaceholder('Vui lòng nêu rõ lý do bạn không thể tham gia cuộc họp...')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMinLength(2)
        .setMaxLength(1000);

      const row = new ActionRowBuilder().addComponents(reasonInput);
      modal.addComponents(row);

      await interaction.showModal(modal);
    } catch (error) {
      logger.error(`Lỗi hiển thị modal meeting_absent [${meetingId}]:`, error.message);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({
          content: '❌ Không thể mở form báo vắng. Vui lòng thử lại sau!',
          ephemeral: true,
        });
      }
    }
    return true;
  }

  if (customId.startsWith('meeting_checkin:')) {
    const meetingId = customId.split(':')[1];
    try {
      // 1. Kiểm tra xem user có đang ở trong voice channel không
      const voiceChannelId = checkUserInVoice(interaction);

      if (!voiceChannelId) {
        await interaction.reply({
          content: '⚠️ **Bạn chưa tham gia phòng thoại!** Vui lòng vào phòng họp trước khi bấm Điểm danh.',
          ephemeral: true,
        });
        return true;
      }

      await interaction.deferReply({ ephemeral: true });

      // 2. Đối chiếu đúng kênh Voice của cuộc họp (nếu cuộc họp chỉ định voiceChannelId cụ thể)
      const detailResp = await apiClient.get(`/api/meetings/${meetingId}`).catch(() => null);
      const meeting = detailResp?.data?.data;

      if (meeting?.penaltiesFinalized) {
        await interaction.editReply({
          content: '🔒 **Đã hết thời gian điểm danh!** Sổ điểm danh cuộc họp này đã được khóa.',
        });
        return true;
      }

      if (meeting?.voiceChannelId && meeting.voiceChannelId !== voiceChannelId) {
        await interaction.editReply({
          content: `⚠️ **Bạn đang ở sai kênh thoại!** Vui lòng chuyển sang đúng phòng họp <#${meeting.voiceChannelId}> rồi thử lại.`,
        });
        return true;
      }

      // 3. Gửi request điểm danh lên backend API
      await apiClient.post('/api/meetings/bot/checkin', {
        meetingId,
        discordId: interaction.user.id,
        discordName: interaction.user.displayName || interaction.user.username,
        discordAvatar: interaction.user.displayAvatarURL?.() || null,
      });

      await interaction.editReply({
        content: '🎙️ **Điểm danh thành công!** Trạng thái có mặt của bạn đã được ghi nhận vào hệ thống.',
      });

      await tryUpdateMeetingMessage(interaction, meetingId, 2);
    } catch (error) {
      logger.error(`Lỗi meeting_checkin [${meetingId}]:`, error.message);
      const msg = error.response?.data?.message || 'Có lỗi xảy ra khi điểm danh.';
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: `❌ ${msg}` });
      } else {
        await interaction.reply({ content: `❌ ${msg}`, ephemeral: true });
      }
    }
    return true;
  }

  if (customId.startsWith('meeting_end:')) {
    const meetingId = customId.split(':')[1];
    try {
      await interaction.deferReply({ ephemeral: true });

      const detailResp = await apiClient.get(`/api/meetings/${meetingId}`).catch(() => null);
      const meeting = detailResp?.data?.data;
      if (!meeting) {
        await interaction.editReply({ content: '❌ Không tìm thấy thông tin cuộc họp này.' });
        return true;
      }

      if (!canEndMeeting(interaction, meeting)) {
        await interaction.editReply({
          content: '⛔ **Không đủ quyền!** Chỉ người tạo cuộc họp hoặc Quản trị viên mới có thể kết thúc và xuất Biên Bản AI.',
        });
        return true;
      }

      if (meeting.status === 'COMPLETED' && meeting.recordingStatus === 'COMPLETED') {
        await interaction.editReply({
          content: 'ℹ️ Cuộc họp này đã kết thúc và xuất Biên Bản AI trước đó.',
        });
        return true;
      }

      await interaction.editReply({
        content: '⏳ **Đang đóng phiên thu âm & tổng hợp Biên Bản Cuộc Họp AI...** Vui lòng chờ vài giây.',
      });

      const actorLabel = interaction.user.displayName || interaction.user.username || 'Admin';
      const result = await stopAndFinalizeMeetingRecording(interaction.client, meetingId, {
        endedReason: `Kết thúc bởi ${actorLabel}`,
        fallbackChannelId: interaction.channelId,
      });

      await interaction.editReply({
        content: `✅ **Đã kết thúc cuộc họp & xuất Biên Bản AI thành công!**\n• Số lượt phát biểu đã chép lời: **${result?.segmentsCount || 0}**\n• Biên bản chi tiết và tệp \`.txt\` đã được đăng lên kênh thông báo & lưu trên Web Dashboard.`,
      });
    } catch (error) {
      logger.error(`Lỗi meeting_end [${meetingId}]:`, error.message);
      const msg = error.response?.data?.message || 'Có lỗi xảy ra khi kết thúc cuộc họp.';
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: `❌ ${msg}` });
      } else {
        await interaction.reply({ content: `❌ ${msg}`, ephemeral: true });
      }
    }
    return true;
  }

  return false;
}

/**
 * Xử lý Modal Submit:
 * - meeting_excuse_modal:<meetingId>
 */
export async function handleMeetingModal(interaction) {
  const { customId } = interaction;

  if (customId.startsWith('meeting_excuse_modal:')) {
    const meetingId = customId.split(':')[1];
    try {
      const excuseReason = interaction.fields.getTextInputValue('excuse_reason');

      await interaction.deferReply({ ephemeral: true });

      await apiClient.post('/api/meetings/bot/excuse', {
        meetingId,
        discordId: interaction.user.id,
        discordName: interaction.user.displayName || interaction.user.username,
        discordAvatar: interaction.user.displayAvatarURL?.() || null,
        excuseReason,
      });

      await interaction.editReply({
        content: `📝 **Báo vắng thành công!** Lý do của bạn đã được lưu: *"${excuseReason}"*.`,
      });

      await tryUpdateMeetingMessage(interaction, meetingId, 1);
    } catch (error) {
      logger.error(`Lỗi submit modal meeting_excuse [${meetingId}]:`, error.message);
      const msg = error.response?.data?.message || 'Có lỗi xảy ra khi gửi báo vắng.';
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: `❌ ${msg}` });
      } else {
        await interaction.reply({ content: `❌ ${msg}`, ephemeral: true });
      }
    }
    return true;
  }

  return false;
}

/**
 * Interaction router chung cho mọi meeting interactions (Buttons & Modals)
 */
export async function handleMeetingInteraction(interaction) {
  if (interaction.isButton()) {
    if (interaction.customId?.startsWith('meeting_')) {
      return await handleMeetingButton(interaction);
    }
  } else if (interaction.isModalSubmit()) {
    if (interaction.customId?.startsWith('meeting_excuse_modal:')) {
      return await handleMeetingModal(interaction);
    }
  }
  return false;
}

/**
 * Đăng ký event listener cho Meeting interactions vào Discord Client
 */
export function registerMeetingHandlers(client) {
  client.on('interactionCreate', async (interaction) => {
    try {
      if (interaction.customId?.startsWith('meeting_')) {
        await handleMeetingInteraction(interaction);
      }
    } catch (err) {
      logger.error('Lỗi trong Meeting Interaction Handler:', err.message);
    }
  });
}
