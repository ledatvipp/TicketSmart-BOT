// ========================
// Giao diện Discord Control Center (/control)
// Đảm bảo tuyệt đối giới hạn Discord API (tối đa 5 ActionRow/tin nhắn, 5 nút/hàng, 25 option/Select, tối đa 1 default: true)
// ========================

import {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { sanitizeDiscordText } from '../services/changelogStudioService.js';
import { normalizeModerationConfig } from '../../moderation/config.js';

function cleanText(value, maxLen) {
  return sanitizeDiscordText(value, maxLen, { trim: true });
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${Math.round(n)} B`;
}

function formatDurationShort(seconds) {
  const sec = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function formatMinutes(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 60) {
    const hrs = n / 60;
    return `${Number.isInteger(hrs) ? hrs : hrs.toFixed(1)} giờ`;
  }
  return `${Math.round(n)} phút`;
}

function parseServerIpConfigSafe(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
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

export function buildControlNavRow(activeTab = 'dashboard') {
  const tabs = [
    { id: 'dashboard', label: '📊 Tổng quan' },
    { id: 'clusters', label: '🗺️ Cụm Server' },
    { id: 'options', label: '🎫 Loại Ticket' },
    { id: 'config', label: '⚙️ Panel & IP' },
    { id: 'canned', label: '💬 Mẫu trả lời' },
  ];

  return new ActionRowBuilder().addComponents(
    ...tabs.map((tab) =>
      new ButtonBuilder()
        .setCustomId(`control_tab:${tab.id}`)
        .setLabel(tab.label)
        .setStyle(tab.id === activeTab ? ButtonStyle.Primary : ButtonStyle.Secondary),
    ),
  );
}

function buildControlSelectRow({ customId, placeholder, items = [], selectedId = '', buildOption }) {
  const validItems = [];
  const seenIds = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const id = String(item?.id || '').trim();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    validItems.push(item);
    if (validItems.length >= 25) break;
  }
  if (!validItems.length) return null;

  let matchedDefault = false;
  const targetId = String(selectedId || validItems[0].id);
  const options = validItems.map((item) => {
    const meta = buildOption(item);
    const id = String(item.id).slice(0, 100);
    const isDefault = !matchedDefault && id === targetId;
    if (isDefault) matchedDefault = true;
    const opt = new StringSelectMenuOptionBuilder()
      .setLabel(cleanText(meta.label, 100) || id)
      .setValue(id)
      .setDefault(isDefault);
    const desc = cleanText(meta.description || '', 100);
    if (desc) opt.setDescription(desc);
    return opt;
  });

  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(cleanText(placeholder, 100) || 'Chọn một mục...')
      .addOptions(options),
  );
}

export function buildControlDashboardPresentation({
  systemStatus = {},
  overview = {},
  byOption = [],
  staffMetrics = [],
} = {}) {
  const snap = systemStatus?.snapshot || systemStatus || {};
  const app = snap.app || {};
  const host = snap.host || {};
  const proc = snap.process || {};
  const db = snap.database || {};
  const bot = snap.bot || {};

  const mem = host.memory || {};
  const memText = mem.total
    ? `${formatBytes(mem.used)} / ${formatBytes(mem.total)} (${Math.round(Number(mem.percent) || 0)}%)`
    : `${formatBytes(proc.rssBytes)} RSS`;
  const cpuPercent = Number.isFinite(Number(host.cpuPercent)) ? `${Number(host.cpuPercent).toFixed(1)}%` : '—';
  const dbText = `${db.ok === false ? '🔴 Lỗi' : '🟢 Khỏe'} • ${Number.isFinite(Number(db.latencyMs)) ? `${db.latencyMs}ms` : '—'}${db.sizeBytes ? ` (${formatBytes(db.sizeBytes)})` : ''}`;
  const botText = `${bot.online ? '🟢 Online' : '🟡 Đang kết nối'} • Ping: ${Number.isFinite(Number(bot.pingMs)) ? `${bot.pingMs}ms` : '—'}\nUptime: ${formatDurationShort(bot.uptimeSeconds || proc.uptimeSeconds)}`;

  const totalTickets = Number(overview?.totalTickets) || 0;
  const openTickets = Number(overview?.openTickets) || 0;
  const claimedTickets = Number(overview?.claimedTickets) || 0;
  const closedTickets = Number(overview?.closedTickets) || 0;
  const slaBreached = Number(overview?.slaBreached) || 0;
  const ratingCount = Number(overview?.ratingCount) || 0;
  const avgRating = Number(overview?.avgRating) || 0;

  const topOptions = (Array.isArray(byOption) ? byOption : [])
    .slice(0, 5)
    .map((o, idx) => `${idx + 1}. ${o.emoji || '🎫'} **${cleanText(o.optionName || 'Khác', 45)}**: \`${Number(o.count) || 0}\``);

  const staffArr = Array.isArray(staffMetrics) ? staffMetrics : [];
  const onShiftStaff = staffArr.filter((s) => String(s.shiftStatus || '').toUpperCase() === 'ONLINE' || Number(s.activeTickets) > 0);
  const topStaffLines = [...staffArr]
    .sort((a, b) => (Number(b.closedTickets) || 0) - (Number(a.closedTickets) || 0))
    .slice(0, 3)
    .map(
      (s) =>
        `• **${cleanText(s.displayName || s.discordId || 'Staff', 35)}** (${s.role || 'STAFF'}) — Đóng: \`${s.closedTickets || 0}\` • Đang xử lý: \`${s.activeTickets || 0}\` • SLA: \`${Math.round(Number(s.slaComplianceRate) || 100)}%\``,
    );

  const embed = new EmbedBuilder()
    .setColor(0x0A84FF)
    .setTitle('🎛️ DISCORD CONTROL CENTER — TỔNG QUAN HỆ THỐNG')
    .setDescription(
      [
        `Quản trị trực tiếp trên Discord cho **Pterodactyl Host** *(v${cleanText(app.version || '7.3.5', 20)} • Node ${cleanText(app.nodeVersion || process.version, 20)})*`,
        'Dùng các tab bên dưới để điều chỉnh **Cụm Server**, **Loại Ticket**, **Panel & Auto-Reply IP** và **Mẫu trả lời**.',
      ].join('\n'),
    )
    .addFields(
      {
        name: '🖥️ Tài nguyên Host / Process',
        value: `CPU: \`${cpuPercent}\`\nRAM: \`${memText}\`\nHeap: \`${formatBytes(proc.heapUsedBytes)}\` • p99: \`${proc.eventLoopDelayMs?.p99 ?? '—'}ms\``,
        inline: true,
      },
      {
        name: '🤖 Discord Bot & Database',
        value: `${botText}\nDB: ${dbText}`,
        inline: true,
      },
      {
        name: '🎫 Thống kê Ticket & SLA',
        value: [
          `Tổng: **${totalTickets}** (Mở: \`${openTickets}\` • Nhận: \`${claimedTickets}\` • Đóng: \`${closedTickets}\`)`,
          `Quá hạn SLA: \`${slaBreached}\` • Phản hồi TB: \`${formatMinutes(overview?.avgFirstResponseMinutes)}\` • Đóng TB: \`${formatMinutes(overview?.avgCloseTimeMinutes)}\``,
          `Đánh giá: **${ratingCount ? `${avgRating.toFixed(2)}★ (${ratingCount})` : 'Chưa có'}**`,
        ].join('\n'),
        inline: false,
      },
      {
        name: '📂 Top Loại Ticket',
        value: topOptions.length ? topOptions.join('\n') : '*Chưa có dữ liệu ticket.*',
        inline: true,
      },
      {
        name: `👮 Nhân sự (${onShiftStaff.length}/${staffArr.length} hoạt động)`,
        value: topStaffLines.length ? topStaffLines.join('\n') : '*Chưa có nhân sự nào được ghi nhận.*',
        inline: true,
      },
    )
    .setFooter({ text: 'Control Center v4 • Chỉ Quản trị viên (Administrator)' })
    .setTimestamp();

  const actionsRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('control_dashboard_refresh')
      .setLabel('🔄 Làm mới chỉ số')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('control_config_publish_panel')
      .setLabel('🚀 Đăng Panel Ticket')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('control_tab:watchdog')
      .setLabel('🛡️ AI & Anti-Toxic')
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    embeds: [embed],
    components: [buildControlNavRow('dashboard'), actionsRow],
  };
}

export function buildControlClustersPresentation({ clusters = [], selectedId = '' } = {}) {
  const list = Array.isArray(clusters) ? clusters : [];
  const selected = list.find((c) => c.id === selectedId) || list[0] || null;

  const lines = list.slice(0, 12).map((c) => {
    const mark = selected && c.id === selected.id ? '👉 ' : '';
    const state = c.isActive ? '🟢' : '🔴';
    const count = c._count?.tickets ?? 0;
    const catInfo = c.discordCategoryId ? ` • Cat \`${c.discordCategoryId}\`` : '';
    return `${mark}${state} ${c.emoji || '🗺️'} **${cleanText(c.name, 50)}** (\`${c.key}\`) — 🎫 \`${count}\`${catInfo}`;
  });

  const embed = new EmbedBuilder()
    .setColor(0x30D158)
    .setTitle(`🗺️ QUẢN LÝ CỤM SERVER (${list.length} cụm)`)
    .setDescription(lines.length ? lines.join('\n') : '*Chưa có Cụm máy chủ nào. Nhấn **➕ Tạo Cụm** bên dưới để thêm.*')
    .setFooter({ text: 'Chọn một Cụm bên dưới để Sửa, Bật/Tắt hoặc Xóa' })
    .setTimestamp();

  if (selected) {
    embed.addFields(
      { name: '📌 Đang chọn', value: `${selected.emoji || '🗺️'} **${cleanText(selected.name, 60)}** (\`${selected.key}\`)`, inline: true },
      { name: 'Trạng thái', value: selected.isActive ? '🟢 Đang bật' : '🔴 Đang tắt', inline: true },
      { name: 'Category ID', value: selected.discordCategoryId ? `\`${selected.discordCategoryId}\`` : '*Mặc định*', inline: true },
      { name: 'Màu & Bí danh', value: `Màu: \`${selected.color || '#5865F2'}\` • Alias: \`${cleanText(selected.aliases || '—', 80)}\``, inline: false },
    );
    if (selected.description) {
      embed.addFields({ name: 'Mô tả', value: cleanText(selected.description, 300), inline: false });
    }
  }

  const rows = [buildControlNavRow('clusters')];
  const selectRow = buildControlSelectRow({
    customId: 'control_cluster_select',
    placeholder: '🗺️ Chọn một Cụm để thao tác...',
    items: list,
    selectedId: selected?.id || '',
    buildOption: (c) => ({
      label: `${c.isActive ? '🟢' : '🔴'} ${c.name} (${c.key})`,
      description: `Ticket: ${c._count?.tickets ?? 0}${c.discordCategoryId ? ` • Category ${c.discordCategoryId}` : ''}`,
    }),
  });
  if (selectRow) rows.push(selectRow);

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('control_cluster_create')
      .setLabel('➕ Tạo Cụm')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`control_cluster_edit:${selected?.id || 'none'}`)
      .setLabel('✏️ Sửa Cụm')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId(`control_cluster_toggle:${selected?.id || 'none'}`)
      .setLabel(selected?.isActive ? '⏸️ Tắt Cụm' : '▶️ Bật Cụm')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId(`control_cluster_delete:${selected?.id || 'none'}`)
      .setLabel('🗑️ Xóa Cụm')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId('control_cluster_refresh')
      .setLabel('🔄 Làm mới')
      .setStyle(ButtonStyle.Secondary),
  );
  rows.push(actionRow);

  return { embeds: [embed], components: rows };
}

export function buildControlOptionsPresentation({ options = [], selectedId = '' } = {}) {
  const list = Array.isArray(options) ? options : [];
  const selected = list.find((o) => o.id === selectedId) || list[0] || null;

  const lines = list.slice(0, 12).map((o) => {
    const mark = selected && o.id === selected.id ? '👉 ' : '';
    const state = o.isActive ? '🟢' : '🔴';
    const sla = o.slaResponseMinutes ? ` • SLA ${o.slaResponseMinutes}p` : '';
    return `${mark}${state} ${o.emoji || '🎫'} **${cleanText(o.name, 55)}** — Cụm: \`${cleanText(o.clusterKeys || '*', 40)}\`${sla} • 🎫 \`${o._count?.tickets ?? 0}\``;
  });

  const embed = new EmbedBuilder()
    .setColor(0xF59E0B)
    .setTitle(`🎫 QUẢN LÝ LOẠI TICKET (${list.length} loại)`)
    .setDescription(lines.length ? lines.join('\n') : '*Chưa có Loại Ticket nào. Nhấn **➕ Tạo Loại Ticket** để tạo mới.*')
    .setFooter({ text: 'Chọn một Loại Ticket bên dưới để Sửa, Bật/Tắt hoặc Xóa' })
    .setTimestamp();

  if (selected) {
    const slaLabel = selected.slaResponseMinutes ? `\`${selected.slaResponseMinutes} phút\`` : '*Theo SLA chung*';
    embed.addFields(
      { name: '📌 Đang chọn', value: `${selected.emoji || '🎫'} **${cleanText(selected.name, 80)}**`, inline: true },
      { name: 'Trạng thái', value: selected.isActive ? '🟢 Đang bật' : '🔴 Đang tắt', inline: true },
      { name: 'SLA & Cụm', value: `SLA: ${slaLabel} • Cụm: \`${cleanText(selected.clusterKeys || '*', 50)}\``, inline: true },
    );
    if (selected.description) {
      embed.addFields({ name: 'Mô tả', value: cleanText(selected.description, 300), inline: false });
    }
  }

  const rows = [buildControlNavRow('options')];
  const selectRow = buildControlSelectRow({
    customId: 'control_option_select',
    placeholder: '🎫 Chọn một Loại Ticket để thao tác...',
    items: list,
    selectedId: selected?.id || '',
    buildOption: (o) => ({
      label: `${o.isActive ? '🟢' : '🔴'} ${o.emoji || '🎫'} ${o.name}`,
      description: `Cụm: ${o.clusterKeys || '*'} • SLA: ${o.slaResponseMinutes ? `${o.slaResponseMinutes}p` : 'Chung'} • Ticket: ${o._count?.tickets ?? 0}`,
    }),
  });
  if (selectRow) rows.push(selectRow);

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('control_option_create')
      .setLabel('➕ Tạo Loại Ticket')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`control_option_edit:${selected?.id || 'none'}`)
      .setLabel('✏️ Sửa')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId(`control_option_toggle:${selected?.id || 'none'}`)
      .setLabel(selected?.isActive ? '⏸️ Tắt' : '▶️ Bật')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId(`control_option_delete:${selected?.id || 'none'}`)
      .setLabel('🗑️ Xóa')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId('control_option_refresh')
      .setLabel('🔄 Làm mới')
      .setStyle(ButtonStyle.Secondary),
  );
  rows.push(actionRow);

  return { embeds: [embed], components: rows };
}

export function buildControlConfigPresentation({ config = {} } = {}) {
  const serverIp = parseServerIpConfigSafe(config?.serverIpConfig);
  const keywords = Array.isArray(serverIp.keywords) ? serverIp.keywords : [];

  const embed = new EmbedBuilder()
    .setColor(0xA855F7)
    .setTitle('⚙️ CẤU HÌNH PANEL TICKET & AUTO-REPLY SERVER IP')
    .setDescription(
      'Chỉnh sửa trực tiếp giao diện Panel mở Ticket, kênh Log, Staff Role hoặc cấu hình tự động trả lời IP Server.',
    )
    .addFields(
      {
        name: '📡 Kênh & Role Hệ Thống',
        value: [
          `• Kênh Panel Ticket: ${config?.embedChannelId ? `<#${config.embedChannelId}> (\`${config.embedChannelId}\`)` : '*Chưa đặt*'}`,
          `• Kênh Log Ticket: ${config?.logChannelId ? `<#${config.logChannelId}> (\`${config.logChannelId}\`)` : '*Chưa đặt*'}`,
          `• Staff Role: ${config?.staffRoleId ? `<@&${config.staffRoleId}> (\`${config.staffRoleId}\`)` : '*Chưa đặt*'}`,
        ].join('\n'),
        inline: false,
      },
      {
        name: '🎨 Nội dung Embed Panel',
        value: [
          `• Tiêu đề: **${cleanText(config?.embedTitle || '(Mặc định)', 100)}**`,
          `• Màu: \`${config?.embedColor || '#5865F2'}\` • Placeholder: \`${cleanText(config?.selectPlaceholder || '(Mặc định)', 60)}\``,
          `• Mô tả: ${cleanText(config?.embedDesc || '(Chưa đặt)', 180)}`,
        ].join('\n'),
        inline: false,
      },
      {
        name: '🎛️ Công tắc nhanh',
        value: [
          `• AI Ticket: ${config?.ticketAiEnabled ? '🟢 Bật' : '🔴 Tắt'}`,
          `• Bắt buộc chọn Cụm: ${config?.ticketRequireCluster ? '🟢 Bật' : '🔴 Tắt'}`,
          `• Menu Cụm ngoài Panel: ${config?.ticketClusterSelectEnabled ? '🟢 Bật' : '🔴 Tắt'}`,
        ].join('\n'),
        inline: true,
      },
      {
        name: `🌐 Auto-Reply Server IP (${serverIp.enabled ? '🟢 Bật' : '🔴 Tắt'})`,
        value: [
          `• Cooldown: \`${serverIp.cooldownSeconds ?? 45}s\` • Max len: \`${serverIp.maxMessageLength ?? 90}\``,
          `• Từ khóa: \`${cleanText(keywords.slice(0, 6).join(', ') || '(mặc định)', 100)}\``,
          `• Nội dung trả lời: ${cleanText(serverIp.replyText || '(Chưa cấu hình)', 140)}`,
        ].join('\n'),
        inline: true,
      },
      {
        name: '⏱️ Hạn SLA Ticket (Toàn cục)',
        value: [
          `• Khẩn cấp (Urgent): \`${formatMinutes(config?.slaUrgentMinutes ?? 60)}\` • Cao (High): \`${formatMinutes(config?.slaHighMinutes ?? 240)}\` • Bình thường: \`${formatMinutes(config?.slaNormalMinutes ?? 720)}\``,
          `• Hạn xử lý (Resolution): \`${formatMinutes(config?.slaResolutionMinutes ?? 4320)}\` • Tự đóng im lặng: \`${Number(config?.defaultAutoCloseHours) > 0 ? `${config.defaultAutoCloseHours} giờ` : 'Tắt'}\``,
        ].join('\n'),
        inline: false,
      },
    )
    .setFooter({ text: 'Dùng /control panel với options để gán nhanh Kênh/Role, hoặc nhấn nút bên dưới' })
    .setTimestamp();

  const actionsRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('control_config_edit_panel')
      .setLabel('📝 Sửa Embed Panel')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('control_config_edit_ip')
      .setLabel('🌐 Sửa Auto-Reply IP')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('control_config_toggle_ai')
      .setLabel(`🤖 AI Ticket: ${config?.ticketAiEnabled ? 'Bật' : 'Tắt'}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('control_config_toggle_cluster')
      .setLabel(`🗺️ Chọn Cụm: ${config?.ticketRequireCluster ? 'Bật' : 'Tắt'}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('control_config_publish_panel')
      .setLabel('🚀 Đăng Panel lên Kênh')
      .setStyle(ButtonStyle.Success),
  );

  const slaRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('control_config_edit_sla')
      .setLabel('⏱️ Chỉnh SLA Ticket')
      .setStyle(ButtonStyle.Primary),
  );

  return {
    embeds: [embed],
    components: [buildControlNavRow('config'), actionsRow, slaRow],
  };
}

export function buildControlCannedPresentation({ items = [], selectedId = '' } = {}) {
  const list = Array.isArray(items) ? items : [];
  const selected = list.find((i) => i.id === selectedId) || list[0] || null;

  const lines = list.slice(0, 15).map((item) => {
    const mark = selected && item.id === selected.id ? '👉 ' : '• ';
    const cat = item.category ? ` *(${cleanText(item.category, 30)})*` : '';
    return `${mark}\`/${item.shortcut}\` — **${cleanText(item.title, 70)}**${cat}`;
  });

  const embed = new EmbedBuilder()
    .setColor(0xEC4899)
    .setTitle(`💬 MẪU TRẢ LỜI NHANH (CANNED RESPONSES — ${list.length})`)
    .setDescription(lines.length ? lines.join('\n') : '*Chưa có Mẫu trả lời nào. Nhấn **➕ Tạo Mẫu** để thêm.*')
    .setFooter({ text: 'Staff dùng /canned <shortcut> trong Ticket để chèn nhanh câu trả lời' })
    .setTimestamp();

  if (selected) {
    embed.addFields(
      { name: '⌨️ Shortcut', value: `\`/${selected.shortcut}\``, inline: true },
      { name: '📂 Danh mục', value: cleanText(selected.category || 'Chung', 60), inline: true },
      { name: '📝 Tiêu đề', value: cleanText(selected.title, 120), inline: true },
      { name: '📄 Nội dung mẫu', value: cleanText(selected.content || '', 900) || '*(Trống)*', inline: false },
    );
  }

  const rows = [buildControlNavRow('canned')];
  const selectRow = buildControlSelectRow({
    customId: 'control_canned_select',
    placeholder: '💬 Chọn một Mẫu trả lời để xem/sửa...',
    items: list,
    selectedId: selected?.id || '',
    buildOption: (i) => ({
      label: `/${i.shortcut} — ${i.title}`,
      description: i.category ? `Danh mục: ${i.category}` : i.content,
    }),
  });
  if (selectRow) rows.push(selectRow);

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('control_canned_create')
      .setLabel('➕ Tạo Mẫu')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`control_canned_edit:${selected?.id || 'none'}`)
      .setLabel('✏️ Sửa Mẫu')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId(`control_canned_delete:${selected?.id || 'none'}`)
      .setLabel('🗑️ Xóa Mẫu')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId('control_canned_refresh')
      .setLabel('🔄 Làm mới')
      .setStyle(ButtonStyle.Secondary),
  );
  rows.push(actionRow);

  return { embeds: [embed], components: rows };
}

export function buildControlWatchdogPresentation({ config = {}, aiStatus = {}, runtimeStats = {} } = {}) {
  const modCfg = normalizeModerationConfig(config?.moderationConfig || {});
  const providers = aiStatus?.providers || {};
  const minimaxInfo = providers.minimax || {};
  const openrouterInfo = providers.openrouter || {};

  const minimaxReady = Boolean(
    minimaxInfo.ready ?? aiStatus?.miniMaxApiKeyConfigured ?? config?.miniMaxApiKeyConfigured,
  );
  const minimaxHint = minimaxInfo.keyHint || aiStatus?.miniMaxKeyHint || '';
  const minimaxSource = minimaxInfo.keySource || aiStatus?.miniMaxApiKeySource || 'none';
  const minimaxTest = minimaxInfo.lastTestStatus || null;

  const openrouterReady = Boolean(
    openrouterInfo.ready ?? aiStatus?.openRouterApiKeyConfigured ?? config?.openRouterApiKeyConfigured,
  );
  const openrouterHint = openrouterInfo.keyHint || aiStatus?.openRouterKeyHint || '';
  const openrouterSource = openrouterInfo.keySource || aiStatus?.openRouterApiKeySource || 'none';
  const openrouterTest = openrouterInfo.lastTestStatus || null;

  const miniMaxModel = String(config?.miniMaxModel || 'MiniMax-M3').trim();
  const openRouterModel = String(config?.openRouterModel || 'google/gemini-2.5-flash').trim();
  const activeMode = modCfg.aiWatchdogProvider || 'auto';

  let selectedOption = 'auto_minimax_m3';
  if (activeMode === 'openrouter') selectedOption = 'openrouter';
  else if (activeMode === 'auto' && /m3\.1-flash/i.test(miniMaxModel)) selectedOption = 'auto_minimax_m31_flash';
  else if (activeMode === 'auto') selectedOption = 'auto_minimax_m3';
  else if (activeMode === 'minimax' && /m3\.1-flash/i.test(miniMaxModel)) selectedOption = 'minimax_m31_flash';
  else if (activeMode === 'minimax' && /m2\.5/i.test(miniMaxModel)) selectedOption = 'minimax_m25';
  else if (activeMode === 'minimax') selectedOption = 'minimax_m3';

  const modeLabels = {
    auto: 'Tự động (Ưu tiên MiniMax -> dự phòng OpenRouter)',
    minimax: 'Chỉ dùng MiniMax',
    openrouter: 'Chỉ dùng OpenRouter',
  };

  const formatProviderLine = (label, ready, hint, source, testStatus, modelName) => {
    const statusBadge = ready ? '🟢 Sẵn sàng' : '🔴 Chưa có Key';
    const parts = [`**${label}**: ${statusBadge}`, `Model: \`${cleanText(modelName, 60)}\``];
    if (hint) parts.push(`Key: \`${cleanText(hint, 24)}\` (${source})`);
    if (testStatus) parts.push(`Test: ${testStatus === 'ok' ? '✅ OK' : '⚠️ Lỗi'}`);
    return parts.join(' • ');
  };

  const quota = aiStatus?.miniMaxQuota;
  const formatQuotaReset = (ms) => {
    const num = Number(ms);
    return Number.isFinite(num) && num > 0 ? ` (hồi <t:${Math.floor(num / 1000)}:R>)` : '';
  };
  const miniMaxQuotaLine = quota && quota.intervalRemainingPercent !== null
    ? `• Hạn mức MiniMax (Coding Plan): 5h còn **${quota.intervalRemainingPercent}%**${formatQuotaReset(quota.intervalEndTime)}${quota.weeklyRemainingPercent !== null ? ` • Tuần còn **${quota.weeklyRemainingPercent}%**${formatQuotaReset(quota.weeklyEndTime)}` : ''}`
    : null;

  const learnedPreview = modCfg.learnedPatterns
    .slice(0, 6)
    .map((p) => `\`${cleanText(p.pattern, 32)}\` (${p.category}, ${Math.round(p.confidence * 100)}%)`)
    .join(', ');

  const sensitivityLabel = modCfg.aiWatchdogMinConfidence >= 0.89
    ? '🌿 Thoáng / Thân thiện (Khuyên dùng)'
    : modCfg.aiWatchdogMinConfidence >= 0.83
      ? '⚖️ Cân bằng'
      : '🔒 Nghiêm ngặt';

  const embed = new EmbedBuilder()
    .setColor(modCfg.aiWatchdogEnabled ? 0x10b981 : 0xf59e0b)
    .setTitle('🛡️ AI Provider & Anti-Toxic Watchdog (SkyBotNet Hybrid)')
    .setDescription(
      [
        'Kiểm duyệt 2 lớp linh hoạt theo ngữ cảnh (không bắt cứng nhắc/máy móc):',
        '• **Lớp 1 (<5ms)**: Chặn từ tục nặng, link phishing/invite lậu, giữ nguyên chat `iS7mc.net`, YouTube/TikTok/Modrinth, đùa bot & câu cảm thán nhẹ.',
        '• **Lớp 2 (Batch 5s AI)**: Hiểu khẩu ngữ gamer Việt Nam (`vcl`/`vl`/`đm` cảm thán vô hại -> bỏ qua; chỉ xử lý công kích nặng/RMT/quảng cáo server ngoài).',
      ].join('\n'),
    )
    .addFields(
      {
        name: '🤖 AI Providers',
        value: [
          `• Chế độ Watchdog AI: **${modeLabels[activeMode] || activeMode}**`,
          `• AI chung (/config): \`${cleanText(config?.aiProvider || 'openrouter', 24)}\` • Only-Admin: **${config?.aiAdminOnly === false ? 'Tắt' : 'Bật'}**`,
          `• ${formatProviderLine('MiniMax', minimaxReady, minimaxHint, minimaxSource, minimaxTest, miniMaxModel)}`,
          ...(miniMaxQuotaLine ? [miniMaxQuotaLine] : []),
          `• ${formatProviderLine('OpenRouter', openrouterReady, openrouterHint, openrouterSource, openrouterTest, openRouterModel)}`,
        ].join('\n').slice(0, 1024),
        inline: false,
      },
      {
        name: '⚖️ Cấu hình Watchdog',
        value: [
          `• Watchdog tổng: **${modCfg.enabled ? '🟢 BẬT' : '🔴 TẮT'}** • AI Lớp 2: **${modCfg.aiWatchdogEnabled ? '🟢 BẬT' : '⏸️ TẮT'}**`,
          `• Anti-Toxic: **${modCfg.antiToxicEnabled ? '🟢 BẬT' : '🔴 TẮT'}** • Tự xóa Toxic: **${modCfg.autoDeleteToxic ? '🟢 BẬT' : '⚪ Chỉ nhắc/log'}**`,
          `• Anti-War (Drama Slowmode): **${modCfg.antiWarEnabled ? `🟢 BẬT (${modCfg.warSlowmodeSeconds}s)` : '🔴 TẮT'}** • Cooldown chưa link: **${modCfg.unverifiedChatCooldownEnabled && modCfg.unverifiedChatCooldownSeconds > 0 ? `⏳ BẬT (${modCfg.unverifiedChatCooldownSeconds}s)` : '🔴 TẮT'}**`,
          `• Chặn giả danh tên Staff: **${modCfg.antiImpersonationEnabled !== false ? '🟢 BẬT' : '🔴 TẮT'}** • Từ khóa tên: **${modCfg.blockedNameTerms?.length || 0}** / Ngoại lệ: **${modCfg.allowedNameTerms?.length || 0}**`,
          `• Độ nhạy AI: **${sensitivityLabel}** • Ngưỡng xử lý: \`${modCfg.aiWatchdogMinConfidence}\` / Strike: \`${modCfg.aiWatchdogStrikeConfidence}\``,
        ].join('\n').slice(0, 1024),
        inline: false,
      },
      {
        name: '📚 Phạm vi & Bộ nhớ AI',
        value: [
          `• Kênh theo dõi: **${modCfg.channelIds.length}** ${modCfg.channelIds.length === 0 ? '(mặc định toàn server trừ kênh ticket/loại trừ)' : modCfg.channelIds.slice(0, 5).map((id) => `<#${id}>`).join(', ')}`,
          `• Kênh Log: ${modCfg.logChannelId ? `<#${modCfg.logChannelId}>` : 'Chưa đặt'} • Từ khóa chặn: **${modCfg.blockedKeywords.length}**`,
          `• Patterns AI tự học: **${modCfg.learnedPatterns.length}/60**${learnedPreview ? `\n• Gần đây: ${learnedPreview}` : ''}`,
        ].join('\n').slice(0, 1024),
        inline: false,
      },
      {
        name: '📈 Thống kê Batch AI (Runtime)',
        value: [
          `Đang chờ: **${Number(runtimeStats?.pendingQueueSize || 0)}** • Tổng Batch: **${Number(runtimeStats?.batchesRun || 0)}**`,
          `Đã phân loại: **${Number(runtimeStats?.messagesClassified || 0)}** • Vi phạm AI bắt: **${Number(runtimeStats?.aiViolationsCaught || 0)}** • Drama slowmode: **${Number(runtimeStats?.dramaTriggeredByAi || 0)}**`,
          `Provider gần nhất: **${cleanText(runtimeStats?.lastProvider || 'Chưa chạy', 32)}**${runtimeStats?.lastModel ? ` (\`${cleanText(runtimeStats.lastModel, 48)}\`, ${Number(runtimeStats?.lastLatencyMs || 0)}ms)` : ''}${runtimeStats?.lastError ? `\n• Lỗi gần nhất: \`${cleanText(runtimeStats.lastError, 120)}\`` : ''}`,
        ].join('\n').slice(0, 1024),
        inline: false,
      },
    )
    .setFooter({ text: 'IS7MC Anti-Toxic Hybrid • Gắn MINIMAX_API_KEY ngay bằng nút bên dưới' })
    .setTimestamp();

  const selectMenu = new StringSelectMenuBuilder()
    .setCustomId('control_watchdog_provider_select')
    .setPlaceholder('🤖 Chọn chế độ AI Provider & Model cho Watchdog...')
    .addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel('Tự động: Ưu tiên MiniMax-M3.1-Flash (Fallback OR)')
        .setDescription('Khuyên dùng giống SkyBotNet — nhanh & tối ưu hạn mức nhất')
        .setValue('auto_minimax_m31_flash')
        .setDefault(selectedOption === 'auto_minimax_m31_flash'),
      new StringSelectMenuOptionBuilder()
        .setLabel('Tự động: Ưu tiên MiniMax-M3 (Fallback OpenRouter)')
        .setDescription('Bản M3 chuẩn suy luận sâu, dự phòng OpenRouter')
        .setValue('auto_minimax_m3')
        .setDefault(selectedOption === 'auto_minimax_m3'),
      new StringSelectMenuOptionBuilder()
        .setLabel('Chỉ MiniMax (MiniMax-M3.1-Flash)')
        .setDescription('Nhanh, nhẹ & tiết kiệm hạn mức nhất')
        .setValue('minimax_m31_flash')
        .setDefault(selectedOption === 'minimax_m31_flash'),
      new StringSelectMenuOptionBuilder()
        .setLabel('Chỉ MiniMax (MiniMax-M3)')
        .setDescription('Model M3 chuẩn')
        .setValue('minimax_m3')
        .setDefault(selectedOption === 'minimax_m3'),
      new StringSelectMenuOptionBuilder()
        .setLabel('Chỉ MiniMax (MiniMax-M2.5)')
        .setDescription('Model M2.5 tốc độ phản hồi cực nhanh')
        .setValue('minimax_m25')
        .setDefault(selectedOption === 'minimax_m25'),
      new StringSelectMenuOptionBuilder()
        .setLabel('Chỉ OpenRouter')
        .setDescription(`Dùng OpenRouter (${cleanText(openRouterModel, 55)})`)
        .setValue('openrouter')
        .setDefault(selectedOption === 'openrouter'),
    );

  const keyRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('control_watchdog_key:minimax')
      .setLabel('🔑 Key MiniMax')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('control_watchdog_test:minimax')
      .setLabel('🧪 Test MiniMax')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('control_watchdog_key:openrouter')
      .setLabel('🔑 Key OpenRouter')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('control_watchdog_test:openrouter')
      .setLabel('🧪 Test OR')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('control_watchdog_refresh')
      .setLabel('🔄 Làm mới')
      .setStyle(ButtonStyle.Secondary),
  );

  const watchdogRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('control_watchdog_toggle_ai')
      .setLabel(modCfg.aiWatchdogEnabled ? '⏸️ Tắt AI Watchdog' : '▶️ Bật AI Watchdog')
      .setStyle(modCfg.aiWatchdogEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('control_watchdog_toggle_toxic')
      .setLabel(modCfg.autoDeleteToxic ? '🗑️ Xóa Toxic: BẬT' : '🗑️ Xóa Toxic: TẮT')
      .setStyle(modCfg.autoDeleteToxic ? ButtonStyle.Danger : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('control_watchdog_toggle_war')
      .setLabel(modCfg.antiWarEnabled ? '🕊️ Anti-War: BẬT' : '🕊️ Anti-War: TẮT')
      .setStyle(modCfg.antiWarEnabled ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('control_watchdog_edit_rules')
      .setLabel('⚙️ Ngưỡng & Keyword')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('control_watchdog_toggle_unverified_cooldown')
      .setLabel(modCfg.unverifiedChatCooldownEnabled ? `⏳ Cooldown Chưa Link: ${modCfg.unverifiedChatCooldownSeconds}s` : '⏳ Cooldown Chưa Link: TẮT')
      .setStyle(modCfg.unverifiedChatCooldownEnabled ? ButtonStyle.Primary : ButtonStyle.Secondary),
  );

  const impersonationRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('control_watchdog_toggle_impersonation')
      .setLabel(modCfg.antiImpersonationEnabled !== false ? '🛡️ Chặn Tên Staff: BẬT' : '🛡️ Chặn Tên Staff: TẮT')
      .setStyle(modCfg.antiImpersonationEnabled !== false ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('control_watchdog_scan_nicknames')
      .setLabel('🧹 Quét Tên Giả Danh')
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    embeds: [embed],
    components: [
      buildControlNavRow('watchdog'),
      new ActionRowBuilder().addComponents(selectMenu),
      keyRow,
      watchdogRow,
      impersonationRow,
    ],
  };
}
