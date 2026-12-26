// ========================
// Slash Command: /control
// Discord Control Center dành riêng cho Quản trị viên (Administrator) thay thế Web Dashboard
// ========================

import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
} from 'discord.js';
import apiClient, { clearConfigCache } from '../utils/api.js';
import logger from '../utils/logger.js';
import { buildBotActorHeaders } from '../services/changelogStudioService.js';
import {
  verifyControlGuildAdmin,
  openControlTab,
} from '../handlers/controlInteractionHandler.js';
import { openChangelogStudioInteraction } from '../handlers/changelogInteractionHandler.js';

export const data = new SlashCommandBuilder()
  .setName('control')
  .setDescription('Trung tâm Điều khiển Quản trị Hệ thống ngay trên Discord')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .setDMPermission(false)
  .addSubcommand((sub) =>
    sub
      .setName('dashboard')
      .setDescription('Xem tổng quan CPU, RAM, Bot, Database, Ticket & SLA'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('cum')
      .setDescription('Quản lý Cụm Server (Cluster) — tạo, sửa, bật/tắt, xóa'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('loai-ticket')
      .setDescription('Quản lý Loại Ticket (Option), SLA & phạm vi Cụm'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('panel')
      .setDescription('Cấu hình Embed Panel Ticket, Kênh Log, Staff Role & Auto-Reply IP')
      .addChannelOption((opt) =>
        opt
          .setName('kenh_ticket')
          .setDescription('Gán nhanh Kênh đặt Panel mở Ticket')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(false),
      )
      .addChannelOption((opt) =>
        opt
          .setName('kenh_log')
          .setDescription('Gán nhanh Kênh gửi Log Ticket')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(false),
      )
      .addRoleOption((opt) =>
        opt
          .setName('staff_role')
          .setDescription('Gán nhanh Vai trò Staff mặc định')
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('canned')
      .setDescription('Quản lý Mẫu trả lời nhanh (Canned Responses) cho Staff'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('watchdog')
      .setDescription('Mở nhanh bảng AI Provider (MiniMax/OpenRouter) & Anti-Toxic Watchdog'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('ai')
      .setDescription('Mở nhanh cấu hình AI Providers & kiểm soát mô hình'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('changelog')
      .setDescription('Mở nhanh Broadcast Changelog Studio ngay từ /control'),
  );

export async function execute(interaction, { clientApi = apiClient } = {}) {
  if (!verifyControlGuildAdmin(interaction)) {
    const content = '⛔ Chỉ Quản trị viên (Administrator) trong Server mới có quyền sử dụng `/control`.';
    if (interaction.deferred || interaction.replied) {
      return interaction.editReply({ content, embeds: [], components: [], allowedMentions: { parse: [] } });
    }
    return interaction.reply({ content, ephemeral: true, allowedMentions: { parse: [] } });
  }

  const sub = interaction.options?.getSubcommand?.() || 'dashboard';
  if (sub === 'changelog') {
    return openChangelogStudioInteraction(interaction, { clientApi });
  }

  const subToTab = {
    dashboard: 'dashboard',
    cum: 'clusters',
    'loai-ticket': 'options',
    panel: 'config',
    canned: 'canned',
    watchdog: 'watchdog',
    ai: 'watchdog',
  };
  const targetTab = subToTab[sub] || 'dashboard';

  if (sub === 'panel') {
    const embedChannel = interaction.options?.getChannel?.('kenh_ticket');
    const logChannel = interaction.options?.getChannel?.('kenh_log');
    const staffRole = interaction.options?.getRole?.('staff_role');
    const patch = {};
    if (embedChannel?.id) patch.embedChannelId = embedChannel.id;
    if (logChannel?.id) patch.logChannelId = logChannel.id;
    if (staffRole?.id) patch.staffRoleId = staffRole.id;

    if (Object.keys(patch).length > 0) {
      if (!interaction.deferred && !interaction.replied) {
        await interaction.deferReply({ ephemeral: true });
      }
      try {
        await clientApi.put('/api/config', patch, {
          timeout: 10_000,
          headers: buildBotActorHeaders(interaction.user),
        });
        clearConfigCache();
        return openControlTab(interaction, 'config', {
          clientApi,
          notice: '✅ Đã cập nhật nhanh Kênh / Role vào cấu hình hệ thống.',
        });
      } catch (err) {
        logger?.error?.(`[ControlCommand] Lỗi cập nhật nhanh config: ${err.message}`);
        return interaction.editReply({
          content: `❌ Không thể lưu cấu hình: ${err?.response?.data?.message || err.message}`,
          embeds: [],
          components: [],
        });
      }
    }
  }

  return openControlTab(interaction, targetTab, { clientApi });
}

export default {
  data,
  execute,
};
