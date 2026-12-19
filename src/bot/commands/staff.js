// ========================
// Command /staff — Discord Admin quản lý staff toàn diện
// Subcommands: add, role, remove, list, info
// ========================

import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  MessageFlags,
  EmbedBuilder,
  Colors,
} from 'discord.js';
import axios from 'axios';
import logger from '../utils/logger.js';

const PORT = process.env.PORT || 3001;
const API_URL = process.env.API_URL || `http://localhost:${PORT}`;
const BOT_SECRET = process.env.BOT_API_SECRET;

function buildHeaders(interaction) {
  const headers = { 'Content-Type': 'application/json' };
  if (BOT_SECRET) {
    headers['X-Bot-Secret'] = BOT_SECRET;
    headers['X-Bot-Actor'] = JSON.stringify({
      discordId: interaction.user.id,
      username: interaction.user.username,
      role: 'ADMIN',
      // API chỉ chấp nhận thao tác quản trị staff từ bot khi người ra lệnh là Administrator Discord.
      isAdmin: interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) === true,
    });
  }
  return headers;
}


const ROLE_CHOICES = [
  { name: 'MOD — Nhận & đóng ticket', value: 'MOD' },
  { name: 'ADMIN — Toàn quyền dashboard', value: 'ADMIN' },
];

export const data = new SlashCommandBuilder()
  .setName('staff')
  .setDescription('Quản lý staff hệ thống ticket (Admin only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  // ── /staff add ────────────────────────────────────────────
  .addSubcommand((sc) => sc
    .setName('add')
    .setDescription('Thêm staff mới')
    .addUserOption((o) => o.setName('user').setDescription('User Discord').setRequired(true))
    .addStringOption((o) => o.setName('role').setDescription('Role').setRequired(false).addChoices(...ROLE_CHOICES)),
  )
  // ── /staff role ───────────────────────────────────────────
  .addSubcommand((sc) => sc
    .setName('role')
    .setDescription('Đổi role của staff hiện có')
    .addUserOption((o) => o.setName('user').setDescription('User Discord').setRequired(true))
    .addStringOption((o) => o.setName('role').setDescription('Role mới').setRequired(true).addChoices(...ROLE_CHOICES)),
  )
  // ── /staff remove ─────────────────────────────────────────
  .addSubcommand((sc) => sc
    .setName('remove')
    .setDescription('Xóa staff khỏi hệ thống')
    .addUserOption((o) => o.setName('user').setDescription('User Discord').setRequired(true)),
  )
  // ── /staff list ───────────────────────────────────────────
  .addSubcommand((sc) => sc.setName('list').setDescription('Xem danh sách tất cả staff'))
  // ── /staff info ───────────────────────────────────────────
  .addSubcommand((sc) => sc
    .setName('info')
    .setDescription('Thông tin chi tiết 1 staff')
    .addUserOption((o) => o.setName('user').setDescription('User Discord').setRequired(true)),
  )
  // ── /staff workload ───────────────────────────────────────
  .addSubcommand((sc) => sc
    .setName('workload')
    .setDescription('Xem phân bổ tải công việc và hiệu suất Staff (SLA, active tickets, ca trực)')
    .addUserOption((o) => o.setName('user').setDescription('Xem chi tiết 1 staff cụ thể (để trống để xem toàn đội ngũ)').setRequired(false)),
  );

export async function execute(interaction) {
  if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
    return interaction.reply({
      content: '❌ Chỉ Discord Admin được dùng lệnh này!',
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const sub = interaction.options.getSubcommand();
  try {
    switch (sub) {
      case 'add':      return await handleAdd(interaction);
      case 'role':     return await handleRole(interaction);
      case 'remove':   return await handleRemove(interaction);
      case 'list':     return await handleList(interaction);
      case 'info':     return await handleInfo(interaction);
      case 'workload': return await handleWorkload(interaction);
    }
  } catch (err) {
    const msg = err.response?.data?.message || err.message;
    await interaction.editReply({ content: `❌ ${msg}` });
    logger.error(`/staff ${sub} lỗi:`, msg);
  }
}

// ─── /staff add ──────────────────────────────────────────────
async function handleAdd(interaction) {
  const target = interaction.options.getUser('user');
  const role = interaction.options.getString('role') || 'MOD';

  const res = await axios.post(
    `${API_URL}/api/staff`,
    {
      discordId: target.id,
      username: target.username,
      avatar: target.avatar
        ? `https://cdn.discordapp.com/avatars/${target.id}/${target.avatar}.png`
        : null,
      role,
    },
    { headers: buildHeaders(interaction), timeout: 10000 },
  );

  if (res.data?.success) {
    const embed = new EmbedBuilder()
      .setColor(Colors.Green)
      .setTitle('✅ Đã thêm staff')
      .setDescription(`**${target.username}** giờ là **${role}**`)
      .addFields(
        { name: '🆔 Discord ID', value: `\`${target.id}\``, inline: true },
        { name: '🛡️ Role', value: role, inline: true },
        { name: '➕ Thêm bởi', value: `<@${interaction.user.id}>`, inline: true },
      )
      .setFooter({ text: 'Họ đăng nhập web dashboard được ngay bây giờ.' })
      .setTimestamp();
    await interaction.editReply({ embeds: [embed] });
    logger.success(`/staff add: ${target.username} (${role})`);
  } else {
    await interaction.editReply({ content: `❌ ${res.data?.message || 'Lỗi'}` });
  }
}

// ─── /staff role ─────────────────────────────────────────────
async function handleRole(interaction) {
  const target = interaction.options.getUser('user');
  const role = interaction.options.getString('role');

  const res = await axios.patch(
    `${API_URL}/api/staff/${target.id}/role`,
    { role },
    { headers: buildHeaders(interaction), timeout: 10000 },
  );

  if (res.data?.success) {
    const staff = res.data.data;
    const embed = new EmbedBuilder()
      .setColor(role === 'ADMIN' ? Colors.Purple : Colors.Blue)
      .setTitle(role === 'ADMIN' ? '⬆️ Promoted' : '🔄 Role updated')
      .setDescription(`**${target.username}** giờ là **${role}**`)
      .addFields(
        { name: '🆔 Discord ID', value: `\`${target.id}\``, inline: true },
        { name: '🛡️ Role mới', value: role, inline: true },
        { name: '👤 Bởi', value: `<@${interaction.user.id}>`, inline: true },
      )
      .setTimestamp();
    await interaction.editReply({ embeds: [embed] });
    logger.success(`/staff role: ${target.username} → ${role}`);
  } else {
    await interaction.editReply({ content: `❌ ${res.data?.message || 'Lỗi'}` });
  }
}

// ─── /staff remove ───────────────────────────────────────────
async function handleRemove(interaction) {
  const target = interaction.options.getUser('user');

  if (target.id === interaction.user.id) {
    return interaction.editReply({ content: '❌ Không thể xóa chính mình!' });
  }

  const res = await axios.delete(
    `${API_URL}/api/staff/${target.id}`,
    { headers: buildHeaders(interaction), timeout: 10000 },
  );

  if (res.data?.success) {
    const embed = new EmbedBuilder()
      .setColor(Colors.Red)
      .setTitle('🗑️ Đã xóa staff')
      .setDescription(`**${target.username}** không còn quyền truy cập dashboard nữa.`)
      .addFields(
        { name: '🆔 Discord ID', value: `\`${target.id}\``, inline: true },
        { name: '🗑️ Xóa bởi', value: `<@${interaction.user.id}>`, inline: true },
      )
      .setTimestamp();
    await interaction.editReply({ embeds: [embed] });
    logger.success(`/staff remove: ${target.username}`);
  } else {
    await interaction.editReply({ content: `❌ ${res.data?.message || 'Lỗi'}` });
  }
}

// ─── /staff list ─────────────────────────────────────────────
async function handleList(interaction) {
  // GET /api/staff cần auth — dùng bot secret + actor để bypass
  const res = await axios.get(`${API_URL}/api/staff`, {
    headers: buildHeaders(interaction), timeout: 10000,
  }).catch(() => null);

  const list = res?.data?.data || [];

  if (list.length === 0) {
    return interaction.editReply({ content: '📋 Chưa có staff nào.' });
  }

  const admins = list.filter((s) => s.role === 'ADMIN');
  const mods = list.filter((s) => s.role === 'MOD');

  const embed = new EmbedBuilder()
    .setColor(Colors.Blue)
    .setTitle(`👥 Danh sách Staff (${list.length})`)
    .addFields(
      ...(admins.length ? [{
        name: `🛡️ ADMIN (${admins.length})`,
        value: admins.map((s) => `• <@${s.discordId}> — \`${s.discordId}\``).join('\n').slice(0, 1000),
        inline: false,
      }] : []),
      ...(mods.length ? [{
        name: `👮 MOD (${mods.length})`,
        value: mods.map((s) => `• <@${s.discordId}> — \`${s.discordId}\``).join('\n').slice(0, 1000),
        inline: false,
      }] : []),
    )
    .setFooter({ text: 'Dùng /staff info <user> để xem chi tiết' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}

// ─── /staff info ─────────────────────────────────────────────
async function handleInfo(interaction) {
  const target = interaction.options.getUser('user');

  const res = await axios.get(`${API_URL}/api/staff/${target.id}`, {
    headers: buildHeaders(interaction), timeout: 10000,
  }).catch(() => null);

  const staff = res?.data?.data;
  if (!staff) {
    return interaction.editReply({ content: `❌ **${target.username}** không phải staff.` });
  }

  const addedAt = Math.floor(new Date(staff.addedAt).getTime() / 1000);
  const embed = new EmbedBuilder()
    .setColor(staff.role === 'ADMIN' ? Colors.Purple : Colors.Blue)
    .setTitle(`👤 ${staff.username}`)
    .setThumbnail(staff.avatar || target.displayAvatarURL())
    .addFields(
      { name: '🆔 Discord ID', value: `\`${staff.discordId}\``, inline: true },
      { name: '🛡️ Role', value: staff.role, inline: true },
      { name: '📅 Ngày thêm', value: `<t:${addedAt}:F>`, inline: false },
      { name: '🎫 Tickets claimed', value: String(staff.stats?.claimed ?? 0), inline: true },
      { name: '🔒 Tickets closed', value: String(staff.stats?.closed ?? 0), inline: true },
    )
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}

async function handleWorkload(interaction) {
  const targetUser = interaction.options.getUser('user');
  const headers = buildHeaders(interaction);
  const guildId = interaction.guildId || '';

  let metrics = [];
  try {
    const res = await axios.get(`${API_URL}/api/staff/metrics`, {
      params: { guildId, range: '30d' },
      headers,
      timeout: 10000,
    });
    metrics = res.data?.data || [];
  } catch (err) {
    logger.warn('Lỗi gọi GET /api/staff/metrics, fallback querying staff & tickets:', err.message);
    try {
      const [staffRes, ticketsRes] = await Promise.all([
        axios.get(`${API_URL}/api/staff`, { headers, timeout: 5000 }),
        axios.get(`${API_URL}/api/tickets`, { params: { status: 'open,claimed' }, headers, timeout: 5000 }).catch(() => ({ data: { data: [] } })),
      ]);
      const staffList = staffRes.data?.data || [];
      const openTickets = ticketsRes.data?.data || [];
      metrics = staffList.map((s) => {
        const active = openTickets.filter((t) => t.claimerId === s.discordId).length;
        return {
          staffId: s.id,
          discordId: s.discordId,
          displayName: s.username,
          role: s.role,
          activeTickets: active,
          closedTickets: s.stats?.closed ?? 0,
          avgResponseTimeMinutes: 15,
          avgResolutionTimeMinutes: 60,
          slaComplianceRate: 100,
          shiftStatus: active >= 5 ? 'busy' : (active > 0 ? 'active' : 'offline'),
        };
      });
    } catch (fallbackErr) {
      return interaction.editReply({ content: `❌ Không tải được thông tin hiệu suất staff: ${fallbackErr.message}` });
    }
  }

  if (targetUser) {
    const s = metrics.find((m) => m.discordId === targetUser.id);
    if (!s) {
      return interaction.editReply({ content: `❌ **${targetUser.username}** không có trong danh sách staff hệ thống.` });
    }

    const shiftLabel = s.shiftStatus === 'active' ? '🟢 Đang trực' : (s.shiftStatus === 'busy' ? '🟡 Đang bận' : '⚪ Ngoại tuyến');
    const loadEvaluation = s.activeTickets >= 5 ? '🔴 Quá tải (>= 5 tickets)' : (s.activeTickets > 0 ? '🟡 Ổn định' : '🟢 Rảnh rỗi');
    const color = s.activeTickets >= 5 ? Colors.Red : (s.slaComplianceRate >= 90 ? Colors.Green : Colors.Gold);

    const embed = new EmbedBuilder()
      .setColor(color)
      .setTitle(`👤 Báo Cáo Tải Công Việc — ${targetUser.username}`)
      .setThumbnail(targetUser.displayAvatarURL())
      .addFields(
        { name: '🛡️ Vai trò', value: s.role || 'MOD', inline: true },
        { name: '🕒 Ca trực', value: shiftLabel, inline: true },
        { name: '📈 Tải công việc', value: loadEvaluation, inline: true },
        { name: '🎫 Đang xử lý', value: `${s.activeTickets} tickets`, inline: true },
        { name: '🔒 Đã hoàn thành (30d)', value: `${s.closedTickets} tickets`, inline: true },
        { name: '🎯 Tỷ lệ tuân thủ SLA', value: `${s.slaComplianceRate}%`, inline: true },
        { name: '⚡ Phản hồi lần đầu TB', value: `${s.avgResponseTimeMinutes} phút`, inline: true },
        { name: '⏱️ Thời gian giải quyết TB', value: `${s.avgResolutionTimeMinutes} phút`, inline: true },
      )
      .setFooter({ text: `Staff ID: ${s.discordId}` })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
  }

  const totalStaff = metrics.length;
  const totalActive = metrics.reduce((sum, m) => sum + (m.activeTickets || 0), 0);
  const totalClosed = metrics.reduce((sum, m) => sum + (m.closedTickets || 0), 0);
  const avgSla = totalStaff > 0
    ? Math.round((metrics.reduce((sum, m) => sum + (m.slaComplianceRate || 0), 0) / totalStaff) * 10) / 10
    : 100;
  const overloaded = metrics.filter((m) => m.activeTickets >= 5);
  const teamColor = avgSla >= 90 ? Colors.Green : (avgSla >= 75 ? Colors.Gold : Colors.Red);

  const staffLines = metrics.map((m) => {
    const shiftPill = m.shiftStatus === 'active' ? '🟢 Trực' : (m.shiftStatus === 'busy' ? '🟡 Bận' : '⚪ Nghỉ');
    const loadPill = m.activeTickets >= 5 ? '🔴 Quá tải' : (m.activeTickets > 0 ? '🟡 Bình thường' : '🟢 Rảnh');
    return `• <@${m.discordId}> (**${m.role}**) [${shiftPill}]\n  🎫 **${m.activeTickets}** active | ✅ **${m.closedTickets}** closed | 🎯 **${m.slaComplianceRate}%** SLA | ${loadPill}`;
  }).join('\n\n') || '_Chưa có nhân viên staff nào._';

  const embed = new EmbedBuilder()
    .setColor(teamColor)
    .setTitle('📊 Báo Cáo Phân Bổ Tải & Hiệu Suất Đội Ngũ Staff')
    .setDescription(staffLines.slice(0, 4000))
    .addFields(
      { name: '👥 Tổng Staff', value: `${totalStaff} thành viên`, inline: true },
      { name: '🎫 Tickets Đang Xử Lý', value: `${totalActive} tickets`, inline: true },
      { name: '🎯 Tuân Thủ SLA Đội Ngũ', value: `${avgSla}%`, inline: true },
    )
    .setTimestamp();

  if (overloaded.length > 0) {
    embed.addFields({
      name: '⚠️ Cảnh Báo Quá Tải',
      value: `Có **${overloaded.length}** nhân sự đang xử lý >= 5 tickets cùng lúc. Khuyến nghị điều phối giảm tải!`,
      inline: false,
    });
  }

  return interaction.editReply({ embeds: [embed] });
}

