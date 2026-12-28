// ========================
// Handler Điều Khiển Discord Control Center (/control)
// ========================

import { access, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import apiClient, { clearConfigCache } from '../utils/api.js';
import logger from '../utils/logger.js';
import { buildBotActorHeaders } from '../services/changelogStudioService.js';
import {
  buildControlDashboardPresentation,
  buildControlClustersPresentation,
  buildControlOptionsPresentation,
  buildControlConfigPresentation,
  buildControlCannedPresentation,
  buildControlWatchdogPresentation,
} from '../ui/control-presentation.js';
import { normalizeModerationConfig } from '../../moderation/config.js';
import { getWatchdogRuntimeStats } from './chatWatchdogHandler.js';

function isGuildContext(interaction) {
  return typeof interaction?.inGuild === 'function' ? interaction.inGuild() : Boolean(interaction?.guildId);
}

/**
 * Yêu cầu nghiêm ngặt Guild Owner hoặc quyền Administrator ngay trong Server Discord.
 */
export function verifyControlGuildAdmin(interaction) {
  if (!isGuildContext(interaction) || !interaction?.user?.id) return false;
  const userId = String(interaction.user.id);
  if (interaction.guild?.ownerId && String(interaction.guild.ownerId) === userId) {
    return true;
  }
  if (interaction.memberPermissions?.has?.(PermissionFlagsBits.Administrator)) {
    return true;
  }
  if (interaction.member?.permissions?.has?.(PermissionFlagsBits.Administrator)) {
    return true;
  }
  return false;
}

function extractControlErrorMessage(err) {
  return err?.response?.data?.message || err?.message || 'Đã xảy ra lỗi khi kết nối Backend API.';
}

async function replyControlError(interaction, message, { replaceDeferred = false } = {}) {
  const payload = { content: `❌ ${message}`, embeds: [], components: [], ephemeral: true };
  try {
    if (interaction.deferred || interaction.replied) {
      if (replaceDeferred) {
        return await interaction.editReply({ content: `❌ ${message}`, embeds: [], components: [] });
      }
      return await interaction.followUp(payload);
    }
    return await interaction.reply(payload);
  } catch (err) {
    logger?.warn?.(`[ControlCenter] Không thể gửi thông báo lỗi: ${err.message}`);
  }
}

function parseBoolToggleInput(raw, current = false) {
  const normalized = String(raw || '').trim().toLowerCase();
  if (['bat', 'bật', 'on', 'true', '1', 'yes', 'co', 'có'].includes(normalized)) return true;
  if (['tat', 'tắt', 'off', 'false', '0', 'no', 'khong', 'không'].includes(normalized)) return false;
  return Boolean(current);
}

function parseEmojiAndColor(raw = '') {
  const parts = String(raw || '').split('|').map((s) => s.trim()).filter(Boolean);
  let emoji = '🗺️';
  let color = '#5865F2';
  for (const part of parts) {
    if (/^#[0-9a-fA-F]{6}$/.test(part)) color = part.toUpperCase();
    else emoji = part.slice(0, 16);
  }
  return { emoji, color };
}

function parseOptionalInt(raw, fallback = 0) {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return fallback;
  const n = Number.parseInt(cleaned, 10);
  return Number.isFinite(n) ? n : fallback;
}

function safeParseObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ...raw };
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      return {};
    }
  }
  return {};
}

async function patchControlModerationConfig(clientApi, headers, mutateModCfg, extraTopLevel = {}) {
  const cfgResp = await clientApi.get('/api/config', { timeout: 10_000, headers });
  const currentConfig = cfgResp?.data?.data || {};
  const existingMod = normalizeModerationConfig(currentConfig.moderationConfig || {});
  const updates = typeof mutateModCfg === 'function' ? mutateModCfg(existingMod, currentConfig) : (mutateModCfg || {});
  const mergedMod = normalizeModerationConfig({ ...existingMod, ...updates });
  await clientApi.put('/api/config', { ...extraTopLevel, moderationConfig: mergedMod }, { timeout: 10_000, headers });
  clearConfigCache();
  return mergedMod;
}

export async function loadControlTabPresentation(tab = 'dashboard', { clientApi = apiClient, headers = {}, selectedId = '' } = {}) {
  const key = String(tab || 'dashboard').toLowerCase();

  if (key === 'watchdog') {
    const [cfgRes, aiRes] = await Promise.allSettled([
      clientApi.get('/api/config', { timeout: 10_000, headers }),
      clientApi.get('/api/config/ai-provider', { timeout: 10_000, headers }),
    ]);
    if (cfgRes.status === 'rejected' && cfgRes.reason?.response?.status === 403) throw cfgRes.reason;
    if (aiRes.status === 'rejected' && aiRes.reason?.response?.status === 403) throw aiRes.reason;
    return buildControlWatchdogPresentation({
      config: cfgRes.status === 'fulfilled' ? cfgRes.value?.data?.data || {} : {},
      aiStatus: aiRes.status === 'fulfilled' ? aiRes.value?.data?.data || {} : {},
      runtimeStats: getWatchdogRuntimeStats(),
    });
  }

  if (key === 'clusters') {
    const resp = await clientApi.get('/api/clusters', { timeout: 10_000, headers });
    const clusters = Array.isArray(resp?.data?.data) ? resp.data.data : [];
    return buildControlClustersPresentation({ clusters, selectedId });
  }

  if (key === 'options') {
    const resp = await clientApi.get('/api/options', { timeout: 10_000, headers });
    const options = Array.isArray(resp?.data?.data) ? resp.data.data : [];
    return buildControlOptionsPresentation({ options, selectedId });
  }

  if (key === 'config') {
    const resp = await clientApi.get('/api/config', { timeout: 10_000, headers });
    const config = resp?.data?.data || {};
    return buildControlConfigPresentation({ config });
  }

  if (key === 'canned') {
    const resp = await clientApi.get('/api/canned', { timeout: 10_000, headers });
    const items = Array.isArray(resp?.data?.data) ? resp.data.data : [];
    return buildControlCannedPresentation({ items, selectedId });
  }

  const [statusRes, overviewRes, byOptionRes, staffRes] = await Promise.allSettled([
    clientApi.get('/api/system/status', { timeout: 10_000, headers }),
    clientApi.get('/api/stats/overview', { timeout: 10_000, headers }),
    clientApi.get('/api/stats/by-option', { timeout: 10_000, headers }),
    clientApi.get('/api/staff/metrics', { timeout: 10_000, headers }),
  ]);

  if (statusRes.status === 'rejected' && statusRes.reason?.response?.status === 403) {
    throw statusRes.reason;
  }

  return buildControlDashboardPresentation({
    systemStatus: statusRes.status === 'fulfilled' ? statusRes.value?.data?.data || {} : {},
    overview: overviewRes.status === 'fulfilled' ? overviewRes.value?.data?.data || {} : {},
    byOption: byOptionRes.status === 'fulfilled' ? byOptionRes.value?.data?.data || [] : [],
    staffMetrics: staffRes.status === 'fulfilled' ? staffRes.value?.data?.data || [] : [],
  });
}

export async function openControlTab(interaction, tab = 'dashboard', { clientApi = apiClient, notice = null, selectedId = '' } = {}) {
  if (!verifyControlGuildAdmin(interaction)) {
    await replyControlError(interaction, 'Chỉ Quản trị viên (Administrator) trong Server mới có quyền truy cập `/control`.');
    return true;
  }

  const headers = buildBotActorHeaders(interaction.user);
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ ephemeral: true });
  }

  try {
    const presentation = await loadControlTabPresentation(tab, { clientApi, headers, selectedId });
    await interaction.editReply({
      content: notice || null,
      ...presentation,
    });
  } catch (err) {
    logger?.error?.(`[ControlCenter] Lỗi mở tab ${tab}: ${extractControlErrorMessage(err)}`);
    await replyControlError(interaction, extractControlErrorMessage(err), { replaceDeferred: true });
  }
  return true;
}

async function handleControlButton(interaction, deps = {}) {
  const clientApi = deps.clientApi || apiClient;
  const headers = buildBotActorHeaders(interaction.user);
  const { customId } = interaction;

  if (customId.startsWith('control_tab:')) {
    const tab = customId.split(':')[1] || 'dashboard';
    await interaction.deferUpdate();
    const presentation = await loadControlTabPresentation(tab, { clientApi, headers });
    await interaction.editReply({ content: null, ...presentation });
    return true;
  }

  if (customId === 'control_dashboard_refresh') {
    await interaction.deferUpdate();
    const presentation = await loadControlTabPresentation('dashboard', { clientApi, headers });
    await interaction.editReply({ content: '🔄 Đã cập nhật chỉ số mới nhất.', ...presentation });
    return true;
  }

  // ---- CLUSTERS ----
  if (customId === 'control_cluster_refresh') {
    await interaction.deferUpdate();
    const presentation = await loadControlTabPresentation('clusters', { clientApi, headers });
    await interaction.editReply({ content: null, ...presentation });
    return true;
  }

  if (customId === 'control_cluster_create') {
    const modal = new ModalBuilder()
      .setCustomId('control_modal_cluster_create')
      .setTitle('Tạo Cụm Server mới')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('cluster_key')
            .setLabel('Key cụm (chữ thường, số, -)')
            .setPlaceholder('vd: skyblock, smp-1')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(40),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('cluster_name')
            .setLabel('Tên hiển thị cụm')
            .setPlaceholder('vd: Skyblock')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(80),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('cluster_category_id')
            .setLabel('Discord Category ID (tùy chọn)')
            .setPlaceholder('ID danh mục Discord mở ticket cho cụm này')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(32),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('cluster_emoji_color')
            .setLabel('Emoji | Màu Hex (vd: 🗺️ | #5865F2)')
            .setValue('🗺️ | #5865F2')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(30),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('cluster_desc')
            .setLabel('Mô tả cụm máy chủ')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(400),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId.startsWith('control_cluster_edit:')) {
    const id = customId.split(':')[1] || '';
    const resp = await clientApi.get('/api/clusters', { timeout: 10_000, headers });
    const cluster = (resp?.data?.data || []).find((c) => c.id === id);
    if (!cluster) {
      await replyControlError(interaction, 'Không tìm thấy Cụm để chỉnh sửa.');
      return true;
    }
    const modal = new ModalBuilder()
      .setCustomId(`control_modal_cluster_edit:${id}`)
      .setTitle('Chỉnh sửa Cụm Server')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('cluster_name')
            .setLabel('Tên hiển thị cụm')
            .setValue(String(cluster.name || '').slice(0, 80))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(80),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('cluster_category_id')
            .setLabel('Discord Category ID')
            .setValue(String(cluster.discordCategoryId || '').slice(0, 32))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(32),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('cluster_emoji')
            .setLabel('Emoji đại diện')
            .setValue(String(cluster.emoji || '🗺️').slice(0, 16))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(16),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('cluster_color')
            .setLabel('Màu Hex (#RRGGBB)')
            .setValue(String(cluster.color || '#5865F2').slice(0, 7))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(7),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('cluster_desc')
            .setLabel('Mô tả cụm máy chủ')
            .setValue(String(cluster.description || '').slice(0, 400))
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(400),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId.startsWith('control_cluster_toggle:')) {
    const id = customId.split(':')[1] || '';
    await interaction.deferUpdate();
    await clientApi.patch(`/api/clusters/${encodeURIComponent(id)}/toggle`, {}, { timeout: 10_000, headers });
    clearConfigCache();
    const presentation = await loadControlTabPresentation('clusters', { clientApi, headers, selectedId: id });
    await interaction.editReply({ content: '✅ Đã đổi trạng thái hoạt động của Cụm.', ...presentation });
    return true;
  }

  if (customId.startsWith('control_cluster_delete:')) {
    const id = customId.split(':')[1] || '';
    await interaction.deferUpdate();
    try {
      await clientApi.delete(`/api/clusters/${encodeURIComponent(id)}`, { timeout: 10_000, headers });
      clearConfigCache();
      const presentation = await loadControlTabPresentation('clusters', { clientApi, headers });
      await interaction.editReply({ content: '🗑️ Đã xóa Cụm thành công.', ...presentation });
    } catch (err) {
      const presentation = await loadControlTabPresentation('clusters', { clientApi, headers, selectedId: id }).catch(() => null);
      if (presentation) {
        await interaction.editReply({ content: `⚠️ ${extractControlErrorMessage(err)}`, ...presentation });
      } else {
        await replyControlError(interaction, extractControlErrorMessage(err), { replaceDeferred: true });
      }
    }
    return true;
  }

  // ---- OPTIONS ----
  if (customId === 'control_option_refresh') {
    await interaction.deferUpdate();
    const presentation = await loadControlTabPresentation('options', { clientApi, headers });
    await interaction.editReply({ content: null, ...presentation });
    return true;
  }

  if (customId === 'control_option_create') {
    const modal = new ModalBuilder()
      .setCustomId('control_modal_option_create')
      .setTitle('Tạo Loại Ticket mới')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('option_name')
            .setLabel('Tên Loại Ticket')
            .setPlaceholder('vd: Báo lỗi / Bug Report')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(100),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('option_emoji')
            .setLabel('Emoji đại diện')
            .setValue('🎫')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(20),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('option_cluster_keys')
            .setLabel('Cụm áp dụng (* hoặc key cách dấu ,)')
            .setValue('*')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(120),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('option_sla')
            .setLabel('SLA phản hồi riêng (phút, trống=chung)')
            .setPlaceholder('Để trống = dùng SLA chung (VD: 240)')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(10),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('option_desc')
            .setLabel('Mô tả ngắn loại ticket')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(300),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId.startsWith('control_option_edit:')) {
    const id = customId.split(':')[1] || '';
    const resp = await clientApi.get('/api/options', { timeout: 10_000, headers });
    const option = (resp?.data?.data || []).find((o) => o.id === id);
    if (!option) {
      await replyControlError(interaction, 'Không tìm thấy Loại Ticket để sửa.');
      return true;
    }
    const modal = new ModalBuilder()
      .setCustomId(`control_modal_option_edit:${id}`)
      .setTitle('Chỉnh sửa Loại Ticket')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('option_name')
            .setLabel('Tên Loại Ticket')
            .setValue(String(option.name || '').slice(0, 100))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(100),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('option_emoji')
            .setLabel('Emoji đại diện')
            .setValue(String(option.emoji || '🎫').slice(0, 20))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(20),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('option_cluster_keys')
            .setLabel('Cụm áp dụng (* hoặc key cách dấu ,)')
            .setValue(String(option.clusterKeys || '*').slice(0, 120))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(120),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('option_sla')
            .setLabel('SLA phản hồi riêng (phút, trống=chung)')
            .setValue(option.slaResponseMinutes ? String(option.slaResponseMinutes) : '')
            .setPlaceholder('Để trống = dùng SLA chung (VD: 240)')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(10),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('option_desc')
            .setLabel('Mô tả ngắn loại ticket')
            .setValue(String(option.description || '').slice(0, 300))
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(300),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId.startsWith('control_option_toggle:')) {
    const id = customId.split(':')[1] || '';
    await interaction.deferUpdate();
    await clientApi.patch(`/api/options/${encodeURIComponent(id)}/toggle`, {}, { timeout: 10_000, headers });
    clearConfigCache();
    const presentation = await loadControlTabPresentation('options', { clientApi, headers, selectedId: id });
    await interaction.editReply({ content: '✅ Đã cập nhật trạng thái Loại Ticket.', ...presentation });
    return true;
  }

  if (customId.startsWith('control_option_delete:')) {
    const id = customId.split(':')[1] || '';
    await interaction.deferUpdate();
    try {
      await clientApi.delete(`/api/options/${encodeURIComponent(id)}`, { timeout: 10_000, headers });
      clearConfigCache();
      const presentation = await loadControlTabPresentation('options', { clientApi, headers });
      await interaction.editReply({ content: '🗑️ Đã xóa Loại Ticket.', ...presentation });
    } catch (err) {
      const presentation = await loadControlTabPresentation('options', { clientApi, headers, selectedId: id }).catch(() => null);
      if (presentation) {
        await interaction.editReply({ content: `⚠️ ${extractControlErrorMessage(err)}`, ...presentation });
      } else {
        await replyControlError(interaction, extractControlErrorMessage(err), { replaceDeferred: true });
      }
    }
    return true;
  }

  // ---- CONFIG PANEL & IP ----
  if (customId === 'control_config_edit_panel') {
    const resp = await clientApi.get('/api/config', { timeout: 10_000, headers });
    const cfg = resp?.data?.data || {};
    const modal = new ModalBuilder()
      .setCustomId('control_modal_config_panel')
      .setTitle('Chỉnh sửa Embed Panel Ticket')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('embedTitle')
            .setLabel('Tiêu đề Embed Panel')
            .setValue(String(cfg.embedTitle || '🎫 HỆ THỐNG HỖ TRỢ TICKET').slice(0, 256))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(256),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('embedDesc')
            .setLabel('Nội dung mô tả Panel')
            .setValue(String(cfg.embedDesc || '').slice(0, 2000))
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(2000),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('embedColor')
            .setLabel('Màu Embed (#RRGGBB)')
            .setValue(String(cfg.embedColor || '#5865F2').slice(0, 16))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(16),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('selectPlaceholder')
            .setLabel('Chữ gợi ý menu (Placeholder)')
            .setValue(String(cfg.selectPlaceholder || 'Chọn loại hỗ trợ phù hợp...').slice(0, 100))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(100),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('embedFooter')
            .setLabel('Chân trang Embed (Footer)')
            .setValue(String(cfg.embedFooter || '').slice(0, 256))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(256),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId === 'control_config_edit_ip') {
    const resp = await clientApi.get('/api/config', { timeout: 10_000, headers });
    const cfg = resp?.data?.data || {};
    const serverIp = safeParseObject(cfg.serverIpConfig);
    const modal = new ModalBuilder()
      .setCustomId('control_modal_config_ip')
      .setTitle('Cấu hình Auto-Reply IP Server')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('ip_enabled')
            .setLabel('Bật Auto-Reply IP? (bat / tat)')
            .setValue(serverIp.enabled ? 'bat' : 'tat')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(10),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('ip_reply_text')
            .setLabel('Nội dung Bot trả lời IP')
            .setValue(String(serverIp.replyText || '').slice(0, 500))
            .setPlaceholder('vd: IP Server: play.is7mc.vn (1.20.4 - 1.21)')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(500),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('ip_keywords')
            .setLabel('Từ khóa kích hoạt (cách dấu ,)')
            .setValue(Array.isArray(serverIp.keywords) ? serverIp.keywords.join(', ').slice(0, 400) : '')
            .setPlaceholder('ip la gi, xin ip, server ip, dia chi')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(400),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('ip_cooldown')
            .setLabel('Cooldown (5-600 giây)')
            .setValue(String(serverIp.cooldownSeconds ?? 45))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(10),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId === 'control_config_edit_sla') {
    const resp = await clientApi.get('/api/config', { timeout: 10_000, headers });
    const cfg = resp?.data?.data || {};
    const modal = new ModalBuilder()
      .setCustomId('control_modal_config_sla')
      .setTitle('Chỉnh thời hạn SLA Ticket')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('sla_urgent')
            .setLabel('SLA Khẩn cấp / Urgent (phút)')
            .setValue(String(cfg.slaUrgentMinutes ?? 60))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(8),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('sla_high')
            .setLabel('SLA Ưu tiên cao / High (phút)')
            .setValue(String(cfg.slaHighMinutes ?? 240))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(8),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('sla_normal')
            .setLabel('SLA Bình thường / Normal (phút)')
            .setValue(String(cfg.slaNormalMinutes ?? 720))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(8),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('sla_resolution')
            .setLabel('Hạn xử lý / Resolution (phút)')
            .setValue(String(cfg.slaResolutionMinutes ?? 4320))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(8),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('auto_close_hours')
            .setLabel('Tự đóng nếu im lặng (giờ, 0=tắt)')
            .setValue(String(cfg.defaultAutoCloseHours ?? 48))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(6),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId === 'control_config_toggle_ai' || customId === 'control_config_toggle_cluster') {
    await interaction.deferUpdate();
    const curResp = await clientApi.get('/api/config', { timeout: 10_000, headers });
    const cur = curResp?.data?.data || {};
    const patch =
      customId === 'control_config_toggle_ai'
        ? { ticketAiEnabled: !cur.ticketAiEnabled }
        : { ticketRequireCluster: !cur.ticketRequireCluster };
    await clientApi.put('/api/config', patch, { timeout: 10_000, headers });
    clearConfigCache();
    const presentation = await loadControlTabPresentation('config', { clientApi, headers });
    await interaction.editReply({ content: '✅ Đã cập nhật cài đặt hệ thống.', ...presentation });
    return true;
  }

  if (customId === 'control_config_publish_panel') {
    await interaction.deferUpdate();
    await clientApi.post('/api/config/setup-message', {}, { timeout: 15_000, headers });
    clearConfigCache();
    const presentation = await loadControlTabPresentation('config', { clientApi, headers });
    await interaction.editReply({
      content: '🚀 **Đã đăng lại Panel Ticket mới nhất lên kênh cấu hình!**',
      ...presentation,
    });
    return true;
  }

  // ---- CANNED RESPONSES ----
  if (customId === 'control_canned_refresh') {
    await interaction.deferUpdate();
    const presentation = await loadControlTabPresentation('canned', { clientApi, headers });
    await interaction.editReply({ content: null, ...presentation });
    return true;
  }

  if (customId === 'control_canned_create') {
    const modal = new ModalBuilder()
      .setCustomId('control_modal_canned_create')
      .setTitle('Tạo Mẫu trả lời nhanh')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('canned_shortcut')
            .setLabel('Shortcut (a-z, 0-9, _ , -)')
            .setPlaceholder('vd: xinchao, loi-nap')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(40),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('canned_title')
            .setLabel('Tiêu đề mẫu trả lời')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(120),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('canned_category')
            .setLabel('Danh mục (tùy chọn)')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(80),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('canned_content')
            .setLabel('Nội dung câu trả lời')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(2000),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId.startsWith('control_canned_edit:')) {
    const id = customId.split(':')[1] || '';
    const resp = await clientApi.get('/api/canned', { timeout: 10_000, headers });
    const item = (resp?.data?.data || []).find((i) => i.id === id);
    if (!item) {
      await replyControlError(interaction, 'Không tìm thấy Mẫu trả lời để sửa.');
      return true;
    }
    const modal = new ModalBuilder()
      .setCustomId(`control_modal_canned_edit:${id}`)
      .setTitle('Sửa Mẫu trả lời nhanh')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('canned_shortcut')
            .setLabel('Shortcut (a-z, 0-9, _ , -)')
            .setValue(String(item.shortcut || '').slice(0, 40))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(40),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('canned_title')
            .setLabel('Tiêu đề mẫu trả lời')
            .setValue(String(item.title || '').slice(0, 120))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(120),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('canned_category')
            .setLabel('Danh mục (tùy chọn)')
            .setValue(String(item.category || '').slice(0, 80))
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(80),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('canned_content')
            .setLabel('Nội dung câu trả lời')
            .setValue(String(item.content || '').slice(0, 2000))
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(2000),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId.startsWith('control_canned_delete:')) {
    const id = customId.split(':')[1] || '';
    await interaction.deferUpdate();
    await clientApi.delete(`/api/canned/${encodeURIComponent(id)}`, { timeout: 10_000, headers });
    const presentation = await loadControlTabPresentation('canned', { clientApi, headers });
    await interaction.editReply({ content: '🗑️ Đã xóa Mẫu trả lời.', ...presentation });
    return true;
  }

  if (customId === 'control_watchdog_refresh') {
    await interaction.deferUpdate();
    const presentation = await loadControlTabPresentation('watchdog', { clientApi, headers });
    await interaction.editReply({ content: '🔄 Đã làm mới trạng thái AI & Watchdog.', ...presentation });
    return true;
  }

  if (customId.startsWith('control_watchdog_test:')) {
    const provider = customId.split(':')[1] === 'minimax' ? 'minimax' : 'openrouter';
    const label = provider === 'minimax' ? 'MiniMax' : 'OpenRouter';
    await interaction.deferUpdate();
    let notice = '';
    try {
      const testResp = await clientApi.post(`/api/config/ai-provider/${provider}/test`, {}, { timeout: 35_000, headers });
      const data = testResp?.data?.data || {};
      notice = `✅ Test **${label}** thành công (Model: \`${data.modelUsed || data.model || 'N/A'}\`, ${data.latencyMs || 0}ms).`;
    } catch (err) {
      notice = `❌ Test **${label}** thất bại: ${extractControlErrorMessage(err)}`;
    }
    const presentation = await loadControlTabPresentation('watchdog', { clientApi, headers });
    await interaction.editReply({ content: notice, ...presentation });
    return true;
  }

  if (customId === 'control_watchdog_toggle_ai') {
    await interaction.deferUpdate();
    const updated = await patchControlModerationConfig(clientApi, headers, (cur) => ({
      aiWatchdogEnabled: !cur.aiWatchdogEnabled,
    }));
    const presentation = await loadControlTabPresentation('watchdog', { clientApi, headers });
    await interaction.editReply({
      content: updated.aiWatchdogEnabled
        ? '✅ Đã **BẬT** AI Watchdog Lớp 2 (Batch phân loại ngữ cảnh).'
        : '⏸️ Đã **TẮT** AI Watchdog Lớp 2 (vẫn giữ Lớp 1 deterministic).',
      ...presentation,
    });
    return true;
  }

  if (customId === 'control_watchdog_toggle_toxic') {
    await interaction.deferUpdate();
    const updated = await patchControlModerationConfig(clientApi, headers, (cur) => ({
      autoDeleteToxic: !cur.autoDeleteToxic,
    }));
    const presentation = await loadControlTabPresentation('watchdog', { clientApi, headers });
    await interaction.editReply({
      content: updated.autoDeleteToxic
        ? '🗑️ Đã **BẬT** tự động xóa tin nhắn Toxic nặng.'
        : '⚪ Đã chuyển sang chế độ **Chỉ nhắc & ghi Log** khi phát hiện Toxic.',
      ...presentation,
    });
    return true;
  }

  if (customId === 'control_watchdog_toggle_war') {
    await interaction.deferUpdate();
    const updated = await patchControlModerationConfig(clientApi, headers, (cur) => ({
      antiWarEnabled: !cur.antiWarEnabled,
    }));
    const presentation = await loadControlTabPresentation('watchdog', { clientApi, headers });
    await interaction.editReply({
      content: updated.antiWarEnabled
        ? '🕊️ Đã **BẬT** Anti-War (tự bật slowmode khi AI/Regex phát hiện Drama leo thang).'
        : '⏸️ Đã **TẮT** tự động slowmode khi có Drama.',
      ...presentation,
    });
    return true;
  }

  if (customId === 'control_watchdog_toggle_unverified_cooldown') {
    await interaction.deferUpdate();
    const updated = await patchControlModerationConfig(clientApi, headers, (cur) => ({
      unverifiedChatCooldownEnabled: !cur.unverifiedChatCooldownEnabled,
      unverifiedChatCooldownSeconds: cur.unverifiedChatCooldownSeconds > 0 ? cur.unverifiedChatCooldownSeconds : 5,
    }));
    const presentation = await loadControlTabPresentation('watchdog', { clientApi, headers });
    await interaction.editReply({
      content: updated.unverifiedChatCooldownEnabled
        ? `⏳ Đã **BẬT** Cooldown chat **${updated.unverifiedChatCooldownSeconds}s** cho tài khoản chưa Xác thực.`
        : '⏸️ Đã **TẮT** Cooldown chat riêng cho tài khoản chưa Xác thực.',
      ...presentation,
    });
    return true;
  }

  if (customId === 'control_watchdog_toggle_impersonation') {
    await interaction.deferUpdate();
    const updated = await patchControlModerationConfig(clientApi, headers, (cur) => ({
      antiImpersonationEnabled: !(cur.antiImpersonationEnabled !== false),
    }));
    const presentation = await loadControlTabPresentation('watchdog', { clientApi, headers });
    await interaction.editReply({
      content: updated.antiImpersonationEnabled
        ? '🛡️ Đã **BẬT** tự động chặn đổi tên giả danh Staff (`ADMIN`, `HELPER`, `POLICE`, `QUẢN LÝ`...).'
        : '⏸️ Đã **TẮT** tự động chặn đổi tên giả danh Staff.',
      ...presentation,
    });
    return true;
  }

  if (customId === 'control_watchdog_scan_nicknames') {
    await interaction.deferReply({ ephemeral: true });
    const { scanGuildMemberNicknames } = await import('./nicknameGuardHandler.js');
    const scan = await scanGuildMemberNicknames(interaction.guild, { apply: false });
    const lines = scan.matches.slice(0, 15).map((m, i) => (
      `${i + 1}. <@${m.userId}> (\`${String(m.currentDisplayName).slice(0, 35)}\`) · **${m.matchedLabel}**`
    ));
    await interaction.editReply({
      content: [
        `🔍 Đã quét **${scan.totalScanned}** thành viên — phát hiện **${scan.matches.length}** tên dễ gây hiểu nhầm.`,
        ...(lines.length ? lines : ['✅ Hiện không có thành viên thường nào mang tên vi phạm.']),
        ...(scan.matches.length ? ['\n💡 Dùng `/watchdog nickname hanh_dong:scan thuc_hien:True` để tự động đổi lại tên an toàn.'] : []),
      ].join('\n').slice(0, 1950),
      allowedMentions: { parse: [] },
    });
    return true;
  }

  if (customId.startsWith('control_watchdog_key:')) {
    const provider = customId.split(':')[1] === 'minimax' ? 'minimax' : 'openrouter';
    const isMini = provider === 'minimax';
    const modal = new ModalBuilder()
      .setCustomId(`control_modal_watchdog_key:${provider}`)
      .setTitle(isMini ? 'Gắn MiniMax API Key' : 'Gắn OpenRouter API Key')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('api_key')
            .setLabel(isMini ? 'API Key (MiniMax)' : 'API Key (OpenRouter)')
            .setPlaceholder(isMini ? 'Dán MiniMax API Key vào đây...' : 'sk-or-v1-...')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(300),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('model_name')
            .setLabel('Model mặc định (tùy chọn)')
            .setPlaceholder(isMini ? 'MiniMax-M3.1-Flash, MiniMax-M3 hoặc MiniMax-M2.5 (trống = giữ nguyên)' : 'google/gemini-2.5-flash (trống = giữ nguyên)')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(120),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId === 'control_watchdog_edit_rules') {
    const cfgResp = await clientApi.get('/api/config', { timeout: 2500, headers }).catch(() => null);
    const modCfg = normalizeModerationConfig(cfgResp?.data?.data?.moderationConfig || {});
    const modal = new ModalBuilder()
      .setCustomId('control_modal_watchdog_rules')
      .setTitle('Cài đặt Anti-Toxic & Watchdog AI')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('min_confidence')
            .setLabel('Ngưỡng AI xử lý (0.55 - 0.98)')
            .setValue(String(modCfg.aiWatchdogMinConfidence))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(8),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('strike_confidence')
            .setLabel('Ngưỡng AI trừ điểm Strike (0.65 - 0.99)')
            .setValue(String(modCfg.aiWatchdogStrikeConfidence))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(8),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('war_slowmode')
            .setLabel('Slowmode Drama (giây, 5 - 120)')
            .setValue(String(modCfg.warSlowmodeSeconds))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(4),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('blocked_keywords')
            .setLabel('Từ khóa chặn cứng (cách nhau dấu phẩy)')
            .setValue(modCfg.blockedKeywords.join(', ').slice(0, 1000))
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(1000),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('clear_learned')
            .setLabel('Xóa patterns AI tự học? (co / khong)')
            .setValue('khong')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(10),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  return false;
}

async function handleControlSelectMenu(interaction, deps = {}) {
  const clientApi = deps.clientApi || apiClient;
  const headers = buildBotActorHeaders(interaction.user);
  const { customId } = interaction;
  const selectedId = String(interaction.values?.[0] || '').trim();
  if (!selectedId) return true;

  if (customId === 'control_watchdog_provider_select') {
    await interaction.deferUpdate();
    const selectionMap = {
      auto_minimax_m31_flash: { modProvider: 'auto', miniMaxModel: 'MiniMax-M3.1-Flash', label: 'Tự động (MiniMax-M3.1-Flash -> OpenRouter)' },
      auto_minimax_m3: { modProvider: 'auto', miniMaxModel: 'MiniMax-M3', label: 'Tự động (MiniMax-M3 -> OpenRouter)' },
      minimax_m31_flash: { modProvider: 'minimax', miniMaxModel: 'MiniMax-M3.1-Flash', label: 'Chỉ MiniMax-M3.1-Flash' },
      minimax_m3: { modProvider: 'minimax', miniMaxModel: 'MiniMax-M3', label: 'Chỉ MiniMax-M3' },
      minimax_m25: { modProvider: 'minimax', miniMaxModel: 'MiniMax-M2.5', label: 'Chỉ MiniMax-M2.5' },
      openrouter: { modProvider: 'openrouter', miniMaxModel: null, label: 'Chỉ OpenRouter' },
    };
    const chosen = selectionMap[selectedId];
    if (!chosen) return true;
    await patchControlModerationConfig(
      clientApi,
      headers,
      { aiWatchdogProvider: chosen.modProvider },
      chosen.miniMaxModel ? { miniMaxModel: chosen.miniMaxModel } : {},
    );
    const presentation = await loadControlTabPresentation('watchdog', { clientApi, headers });
    await interaction.editReply({
      content: `✅ Đã chuyển chế độ AI Watchdog sang **${chosen.label}**.`,
      ...presentation,
    });
    return true;
  }

  const tabMap = {
    control_cluster_select: 'clusters',
    control_option_select: 'options',
    control_canned_select: 'canned',
  };
  const targetTab = tabMap[customId];
  if (!targetTab) return false;

  await interaction.deferUpdate();
  const presentation = await loadControlTabPresentation(targetTab, { clientApi, headers, selectedId });
  await interaction.editReply({ content: null, ...presentation });
  return true;
}

async function handleControlModalSubmit(interaction, deps = {}) {
  const clientApi = deps.clientApi || apiClient;
  const headers = buildBotActorHeaders(interaction.user);
  const { customId } = interaction;

  if (interaction.isFromMessage?.()) {
    await interaction.deferUpdate();
  } else {
    await interaction.deferReply({ ephemeral: true });
  }

  if (customId === 'control_modal_cluster_create') {
    const key = interaction.fields.getTextInputValue('cluster_key')?.trim().toLowerCase();
    const name = interaction.fields.getTextInputValue('cluster_name')?.trim();
    const discordCategoryId = interaction.fields.getTextInputValue('cluster_category_id')?.trim() || null;
    const { emoji, color } = parseEmojiAndColor(interaction.fields.getTextInputValue('cluster_emoji_color'));
    const description = interaction.fields.getTextInputValue('cluster_desc')?.trim() || '';

    const created = await clientApi.post(
      '/api/clusters',
      { key, name, emoji, color, description, ...(discordCategoryId ? { discordCategoryId } : {}) },
      { timeout: 10_000, headers },
    );
    clearConfigCache();
    const presentation = await loadControlTabPresentation('clusters', {
      clientApi,
      headers,
      selectedId: created?.data?.data?.id || '',
    });
    await interaction.editReply({ content: `✅ Đã tạo Cụm **${name}** (\`${key}\`).`, ...presentation });
    return true;
  }

  if (customId.startsWith('control_modal_cluster_edit:')) {
    const id = customId.split(':')[1] || '';
    const name = interaction.fields.getTextInputValue('cluster_name')?.trim();
    const discordCategoryId = interaction.fields.getTextInputValue('cluster_category_id')?.trim() || null;
    const emoji = interaction.fields.getTextInputValue('cluster_emoji')?.trim() || '🗺️';
    const color = interaction.fields.getTextInputValue('cluster_color')?.trim() || '#5865F2';
    const description = interaction.fields.getTextInputValue('cluster_desc')?.trim() || '';

    await clientApi.put(
      `/api/clusters/${encodeURIComponent(id)}`,
      { name, emoji, color, description, discordCategoryId },
      { timeout: 10_000, headers },
    );
    clearConfigCache();
    const presentation = await loadControlTabPresentation('clusters', { clientApi, headers, selectedId: id });
    await interaction.editReply({ content: `✅ Đã cập nhật Cụm **${name}**.`, ...presentation });
    return true;
  }

  if (customId === 'control_modal_option_create' || customId.startsWith('control_modal_option_edit:')) {
    const isEdit = customId.startsWith('control_modal_option_edit:');
    const id = isEdit ? customId.split(':')[1] || '' : '';
    const name = interaction.fields.getTextInputValue('option_name')?.trim();
    const emoji = interaction.fields.getTextInputValue('option_emoji')?.trim() || '🎫';
    const clusterKeys = interaction.fields.getTextInputValue('option_cluster_keys')?.trim() || '*';
    const rawSla = interaction.fields.getTextInputValue('option_sla')?.trim() || '';
    const parsedSla = rawSla ? parseOptionalInt(rawSla, 0) : 0;
    const slaResponseMinutes = parsedSla > 0 ? parsedSla : null;
    const description = interaction.fields.getTextInputValue('option_desc')?.trim() || '';

    const body = { name, emoji, clusterKeys, slaResponseMinutes, description };
    let targetId = id;
    if (isEdit) {
      await clientApi.put(`/api/options/${encodeURIComponent(id)}`, body, { timeout: 10_000, headers });
    } else {
      const created = await clientApi.post('/api/options', body, { timeout: 10_000, headers });
      targetId = created?.data?.data?.id || '';
    }
    clearConfigCache();
    const presentation = await loadControlTabPresentation('options', { clientApi, headers, selectedId: targetId });
    await interaction.editReply({
      content: isEdit ? `✅ Đã cập nhật Loại Ticket **${name}**.` : `✅ Đã tạo Loại Ticket **${name}**.`,
      ...presentation,
    });
    return true;
  }

  if (customId === 'control_modal_config_sla') {
    const patch = {
      slaUrgentMinutes: Math.max(5, parseOptionalInt(interaction.fields.getTextInputValue('sla_urgent'), 60)),
      slaHighMinutes: Math.max(10, parseOptionalInt(interaction.fields.getTextInputValue('sla_high'), 240)),
      slaNormalMinutes: Math.max(15, parseOptionalInt(interaction.fields.getTextInputValue('sla_normal'), 720)),
      slaResolutionMinutes: Math.max(60, parseOptionalInt(interaction.fields.getTextInputValue('sla_resolution'), 4320)),
      defaultAutoCloseHours: Math.max(0, parseOptionalInt(interaction.fields.getTextInputValue('auto_close_hours'), 48)),
    };
    await clientApi.put('/api/config', patch, { timeout: 10_000, headers });
    clearConfigCache();
    const presentation = await loadControlTabPresentation('config', { clientApi, headers });
    await interaction.editReply({
      content: `✅ Đã cập nhật thời hạn SLA Ticket (Urgent \`${patch.slaUrgentMinutes}p\` • High \`${patch.slaHighMinutes}p\` • Normal \`${patch.slaNormalMinutes}p\` • Resolution \`${patch.slaResolutionMinutes}p\`).`,
      ...presentation,
    });
    return true;
  }

  if (customId === 'control_modal_config_panel') {
    const patch = {
      embedTitle: interaction.fields.getTextInputValue('embedTitle')?.trim() || '',
      embedDesc: interaction.fields.getTextInputValue('embedDesc')?.trim() || '',
      embedColor: interaction.fields.getTextInputValue('embedColor')?.trim() || '#5865F2',
      selectPlaceholder: interaction.fields.getTextInputValue('selectPlaceholder')?.trim() || '',
      embedFooter: interaction.fields.getTextInputValue('embedFooter')?.trim() || '',
    };
    await clientApi.put('/api/config', patch, { timeout: 10_000, headers });
    clearConfigCache();
    const presentation = await loadControlTabPresentation('config', { clientApi, headers });
    await interaction.editReply({ content: '✅ Đã lưu giao diện Embed Panel mới.', ...presentation });
    return true;
  }

  if (customId === 'control_modal_config_ip') {
    const curResp = await clientApi.get('/api/config', { timeout: 10_000, headers });
    const existingServerIp = safeParseObject(curResp?.data?.data?.serverIpConfig);
    const enabled = parseBoolToggleInput(interaction.fields.getTextInputValue('ip_enabled'), existingServerIp.enabled);
    const replyText = interaction.fields.getTextInputValue('ip_reply_text')?.trim() || '';
    const rawKeywords = interaction.fields.getTextInputValue('ip_keywords')?.trim() || '';
    const cooldownSeconds = Math.min(
      600,
      Math.max(5, parseOptionalInt(interaction.fields.getTextInputValue('ip_cooldown'), existingServerIp.cooldownSeconds ?? 45)),
    );
    const keywords = rawKeywords
      ? rawKeywords.split(',').map((k) => k.trim()).filter(Boolean).slice(0, 30)
      : Array.isArray(existingServerIp.keywords)
        ? existingServerIp.keywords
        : [];

    const nextServerIpConfig = {
      ...existingServerIp,
      enabled,
      replyText,
      keywords,
      cooldownSeconds,
    };
    await clientApi.put('/api/config', { serverIpConfig: nextServerIpConfig }, { timeout: 10_000, headers });
    clearConfigCache();
    const presentation = await loadControlTabPresentation('config', { clientApi, headers });
    await interaction.editReply({ content: '✅ Đã cập nhật cấu hình Auto-Reply IP Server.', ...presentation });
    return true;
  }

  if (customId === 'control_modal_canned_create' || customId.startsWith('control_modal_canned_edit:')) {
    const isEdit = customId.startsWith('control_modal_canned_edit:');
    const id = isEdit ? customId.split(':')[1] || '' : '';
    const shortcut = interaction.fields.getTextInputValue('canned_shortcut')?.trim().toLowerCase();
    const title = interaction.fields.getTextInputValue('canned_title')?.trim();
    const category = interaction.fields.getTextInputValue('canned_category')?.trim() || '';
    const content = interaction.fields.getTextInputValue('canned_content')?.trim();

    const body = { shortcut, title, category, content };
    let targetId = id;
    if (isEdit) {
      await clientApi.put(`/api/canned/${encodeURIComponent(id)}`, body, { timeout: 10_000, headers });
    } else {
      const created = await clientApi.post('/api/canned', body, { timeout: 10_000, headers });
      targetId = created?.data?.data?.id || '';
    }
    const presentation = await loadControlTabPresentation('canned', { clientApi, headers, selectedId: targetId });
    await interaction.editReply({
      content: isEdit ? `✅ Đã cập nhật Mẫu \`/${shortcut}\`.` : `✅ Đã tạo Mẫu \`/${shortcut}\`.`,
      ...presentation,
    });
    return true;
  }

  if (customId.startsWith('control_modal_watchdog_key:')) {
    const provider = customId.split(':')[1] === 'minimax' ? 'minimax' : 'openrouter';
    const label = provider === 'minimax' ? 'MiniMax' : 'OpenRouter';
    const apiKey = interaction.fields.getTextInputValue('api_key')?.trim();
    const modelName = interaction.fields.getTextInputValue('model_name')?.trim();

    await clientApi.put(`/api/config/ai-provider/${provider}/key`, { apiKey }, { timeout: 10_000, headers });
    if (modelName) {
      await clientApi.put(
        '/api/config',
        { [provider === 'minimax' ? 'miniMaxModel' : 'openRouterModel']: modelName },
        { timeout: 10_000, headers },
      );
      clearConfigCache();
    }

    let testSummary = '';
    try {
      const testRes = await clientApi.post(`/api/config/ai-provider/${provider}/test`, {}, { timeout: 30_000, headers });
      const data = testRes?.data?.data || {};
      testSummary = ` • Test kết nối: ✅ OK (\`${data.modelUsed || data.model || 'N/A'}\`, ${data.latencyMs || 0}ms)`;
    } catch (err) {
      testSummary = ` • Test kết nối: ⚠️ ${extractControlErrorMessage(err)}`;
    }

    const presentation = await loadControlTabPresentation('watchdog', { clientApi, headers });
    await interaction.editReply({
      content: `🔑 Đã lưu **${label} API Key** an toàn vào DB${modelName ? ` (Model: \`${modelName}\`)` : ''}${testSummary}`,
      ...presentation,
    });
    return true;
  }

  if (customId === 'control_modal_watchdog_rules') {
    const minConf = Number(interaction.fields.getTextInputValue('min_confidence')?.trim().replace(',', '.'));
    const strikeConf = Number(interaction.fields.getTextInputValue('strike_confidence')?.trim().replace(',', '.'));
    const slowmodeSec = Math.round(Number(interaction.fields.getTextInputValue('war_slowmode')?.trim()));
    const keywordsRaw = interaction.fields.getTextInputValue('blocked_keywords') || '';
    const clearLearnedRaw = String(interaction.fields.getTextInputValue('clear_learned') || '').trim().toLowerCase();

    const blockedKeywords = keywordsRaw
      .split(/[\n,;]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    const shouldClearLearned = ['co', 'có', 'yes', 'true', '1', 'clear', 'xoa'].includes(clearLearnedRaw);

    const updated = await patchControlModerationConfig(clientApi, headers, (cur) => ({
      ...(Number.isFinite(minConf) ? { aiWatchdogMinConfidence: minConf } : {}),
      ...(Number.isFinite(strikeConf) ? { aiWatchdogStrikeConfidence: strikeConf } : {}),
      ...(Number.isFinite(slowmodeSec) ? { warSlowmodeSeconds: slowmodeSec } : {}),
      blockedKeywords,
      ...(shouldClearLearned ? { learnedPatterns: [] } : {}),
      ...(cur.enabled ? {} : {}),
    }));

    const presentation = await loadControlTabPresentation('watchdog', { clientApi, headers });
    await interaction.editReply({
      content: `✅ Đã cập nhật ngưỡng AI (\`${updated.aiWatchdogMinConfidence}\` / \`${updated.aiWatchdogStrikeConfidence}\`), Slowmode (\`${updated.warSlowmodeSeconds}s\`), Từ khóa chặn (**${updated.blockedKeywords.length}**)${shouldClearLearned ? ' và đã xóa bộ nhớ AI tự học' : ''}.`,
      ...presentation,
    });
    return true;
  }

  return false;
}

export async function handleControlInteraction(interaction, deps = {}) {
  if (!interaction?.customId?.startsWith('control_')) return false;
  if (!verifyControlGuildAdmin(interaction)) {
    await replyControlError(interaction, 'Chỉ Quản trị viên (Administrator) trong Server mới có quyền thao tác Control Center.');
    return true;
  }
  try {
    if (interaction.isButton?.()) return await handleControlButton(interaction, deps);
    if (interaction.isStringSelectMenu?.()) return await handleControlSelectMenu(interaction, deps);
    if (interaction.isModalSubmit?.()) return await handleControlModalSubmit(interaction, deps);
  } catch (err) {
    logger?.error?.(`[ControlCenter] Lỗi interaction ${interaction.customId}: ${extractControlErrorMessage(err)}`);
    await replyControlError(interaction, extractControlErrorMessage(err), {
      replaceDeferred: Boolean(interaction.deferred || interaction.replied),
    });
    return true;
  }
  return false;
}

async function applyUnverifiedCooldown5sOnce() {
  const markerPath = resolve(process.cwd(), 'uploads', '.unverified-cooldown-5s-applied');
  try {
    await access(markerPath);
    return;
  } catch {
    // Marker not yet present; run one-shot migration via live API
  }

  try {
    const actorHeaders = {
      'X-Bot-Actor': JSON.stringify({ discordId: 'system', username: 'WatchdogSync', isAdmin: true }),
    };
    const res = await apiClient.get('/api/config', { timeout: 10_000, headers: actorHeaders });
    const rawConfig = res?.data?.data || {};
    const curMod = normalizeModerationConfig(rawConfig.moderationConfig || {});
    const nextMod = normalizeModerationConfig({
      ...curMod,
      unverifiedChatCooldownEnabled: true,
      unverifiedChatCooldownSeconds: 5,
    });
    await apiClient.put('/api/config', { moderationConfig: nextMod }, { timeout: 10_000, headers: actorHeaders });
    clearConfigCache();

    await mkdir(dirname(markerPath), { recursive: true });
    await writeFile(markerPath, JSON.stringify({ appliedAt: new Date().toISOString(), seconds: 5 }), 'utf8');
    logger?.info?.('[WatchdogSync] Đã cập nhật one-shot cooldown người chưa Xác thực về 5s/tin.');
  } catch (err) {
    logger?.warn?.(`[WatchdogSync] Chưa thể đồng bộ cooldown 5s qua API: ${err?.message || err}`);
  }
}

export function registerControlHandlers(client) {
  client.on('interactionCreate', async (interaction) => {
    try {
      if (interaction.customId?.startsWith('control_')) {
        await handleControlInteraction(interaction);
      }
    } catch (err) {
      logger?.error?.(`[ControlCenter] Unhandled error: ${extractControlErrorMessage(err)}`);
    }
  });

  client.once('ready', () => {
    const timer = setTimeout(() => {
      applyUnverifiedCooldown5sOnce().catch(() => {});
    }, 5000);
    timer.unref?.();
  });
}
