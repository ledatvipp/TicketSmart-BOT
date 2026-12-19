import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import { clusterColor, clusterLabel, getDefaultCluster, mergeClusters } from '../../clusters/clusterCatalog.js';
import { compactTicketText as clean, ticketFormSummary, ticketPriorityLabel, ticketWorkflowLabel } from './ticket-presentation.js';

export function formatSlaDisplay(ticket, option = null, config = {}) {
  const targetOption = option || ticket.option || {};
  let responseTargetMinutes = Number(targetOption.slaResponseMinutes);
  if (!responseTargetMinutes || responseTargetMinutes <= 0) {
    const priority = String(ticket.priority || 'normal').toLowerCase();
    if (priority === 'urgent') responseTargetMinutes = Number(config.slaUrgentMinutes) || 15;
    else if (priority === 'high') responseTargetMinutes = Number(config.slaHighMinutes) || 60;
    else responseTargetMinutes = Number(config.slaNormalMinutes) || 240;
  }

  let resolutionTargetMinutes = Number(targetOption.slaResolutionMinutes);
  if (!resolutionTargetMinutes || resolutionTargetMinutes <= 0) {
    resolutionTargetMinutes = Number(config.slaResolutionMinutes) || 1440;
  }

  const openedAtDate = ticket.openedAt ? new Date(ticket.openedAt) : (ticket.createdAt ? new Date(ticket.createdAt) : null);
  if (!openedAtDate || !Number.isFinite(openedAtDate.getTime())) {
    return {
      isResponseBreached: false,
      isResolutionBreached: false,
      isBreached: false,
      text: null,
    };
  }

  const openedAtMs = openedAtDate.getTime();
  const responseDeadlineMs = openedAtMs + responseTargetMinutes * 60_000;
  const resolutionDeadlineMs = openedAtMs + resolutionTargetMinutes * 60_000;
  const responseUnix = Math.floor(responseDeadlineMs / 1000);
  const resUnix = Math.floor(resolutionDeadlineMs / 1000);
  const nowMs = Date.now();

  const isClosed = ticket.status === 'closed' || Boolean(ticket.closedAt);
  const closedMs = ticket.closedAt ? new Date(ticket.closedAt).getTime() : null;

  let isResponseBreached = false;
  let responseLine = '';
  if (ticket.firstResponseAt) {
    const frMs = new Date(ticket.firstResponseAt).getTime();
    if (Number.isFinite(frMs)) {
      isResponseBreached = frMs > responseDeadlineMs;
      const frUnix = Math.floor(frMs / 1000);
      responseLine = `• Phản hồi: ${isResponseBreached ? '⚠️ (Trễ) ' : '✅ '}<t:${frUnix}:R>`;
    } else {
      responseLine = '• Phản hồi: ✅ Đã ghi nhận';
    }
  } else if (isClosed) {
    const responseCheckTime = Number.isFinite(closedMs) ? closedMs : nowMs;
    isResponseBreached = responseCheckTime > responseDeadlineMs;
    if (isResponseBreached) {
      responseLine = `• Phản hồi: 🚨 **Quá hạn** (<t:${responseUnix}:R>)`;
    } else {
      responseLine = '• Phản hồi: ✅ Đã đóng trước hạn';
    }
  } else {
    isResponseBreached = nowMs > responseDeadlineMs;
    if (isResponseBreached) {
      responseLine = `• Phản hồi: 🚨 **Quá hạn** (<t:${responseUnix}:R>)`;
    } else {
      responseLine = `• Phản hồi trước: <t:${responseUnix}:R> (<t:${responseUnix}:t>)`;
    }
  }

  let isResolutionBreached = false;
  let resolutionLine = '';
  if (isClosed) {
    if (Number.isFinite(closedMs)) {
      isResolutionBreached = closedMs > resolutionDeadlineMs;
      resolutionLine = `• Giải quyết: ${isResolutionBreached ? '⚠️ (Trễ) ' : '✅ '}Đã đóng`;
    } else {
      resolutionLine = '• Giải quyết: ✅ Đã đóng';
    }
  } else {
    isResolutionBreached = nowMs > resolutionDeadlineMs;
    if (isResolutionBreached) {
      resolutionLine = `• Giải quyết: 🚨 **Quá hạn** (<t:${resUnix}:R>)`;
    } else {
      resolutionLine = `• Hạn giải quyết: <t:${resUnix}:R> (<t:${resUnix}:t>)`;
    }
  }

  const isBreached = Boolean(isResponseBreached || isResolutionBreached || ticket.slaBreachedAt);

  return {
    isResponseBreached,
    isResolutionBreached,
    isBreached,
    responseLine,
    resolutionLine,
    text: `${responseLine}\n${resolutionLine}`,
  };
}

export function statusColor(ticket, cluster, isBreached = false) {
  if (ticket.status === 'closed' || ticket.workflowStatus === 'resolved') return 0x57f287;
  if (isBreached || ticket.priority === 'urgent') return 0xed4245;
  if (ticket.priority === 'high') return 0xfee75c;
  if (ticket.workflowStatus === 'waiting_user') return 0x9b59b6;
  if (ticket.workflowStatus === 'ai_assisting') return clusterColor(cluster, 0x5865f2);
  return clusterColor(cluster, 0x3498db);
}

export function resolveCluster(ticket, clusters, suppliedCluster) {
  if (suppliedCluster) return suppliedCluster;
  return clusters.find((item) => item.key === ticket.clusterKey) || getDefaultCluster(ticket.clusterKey);
}

export function buildTicketPanelPayload({
  ticket,
  config = {},
  option = null,
  creator = null,
  formData = null,
  clusters = [],
  cluster = null,
  pingRoleIds = [],
}) {
  const number = String(ticket.ticketNum || 0).padStart(4, '0');
  const category = option || ticket.option || {};
  const creatorMention = creator ? `${creator}` : `<@${ticket.creatorId}>`;
  const claimed = Boolean(ticket.claimerId);
  const activeClusters = mergeClusters(clusters);
  const selectedCluster = resolveCluster(ticket, activeClusters, cluster);
  const needsCluster = config.ticketRequireCluster !== false && !selectedCluster;
  const closed = ticket.status === 'closed';

  const sla = formatSlaDisplay(ticket, category, config);
  const isBreached = sla.isBreached;

  const embed = new EmbedBuilder()
    .setColor(statusColor(ticket, selectedCluster, isBreached))
    .setTitle(`${category.emoji || '🎫'} ${clean(category.name || 'Hỗ trợ', 90)} · #${number}`)
    .setDescription([
      ...(isBreached && !closed ? ['🚨 **Ticket đang vi phạm SLA** — cần phản hồi/xử lý gấp!'] : []),
      `${creatorMention} · ${clean(clusterLabel(selectedCluster), 100)}`,
      closed ? 'Ticket đã đóng. Cảm ơn bạn đã liên hệ!' : needsCluster
        ? '**Chọn cụm bên dưới** để tiếp tục hỗ trợ.'
        : ticket.workflowStatus === 'waiting_user'
          ? 'Staff đang chờ bạn bổ sung thông tin.'
          : ticket.workflowStatus === 'resolved'
            ? 'Yêu cầu đã được xử lý. Bạn có thể đóng ticket.'
            : 'Gửi mô tả và ảnh/video nếu có để staff hỗ trợ bạn.',
    ].join('\n\n'))
    .addFields(
      { name: 'Trạng thái', value: ticketWorkflowLabel(ticket), inline: true },
      { name: 'Phụ trách', value: claimed ? `<@${ticket.claimerId}>` : 'Chưa nhận', inline: true },
      { name: 'Ưu tiên', value: ticketPriorityLabel(ticket.priority), inline: true },
    );

  if (sla.text) {
    embed.addFields({
      name: isBreached ? '🚨 Thời Hạn SLA (VI PHẠM)' : '⏳ Thời Hạn SLA',
      value: sla.text,
      inline: false,
    });
  }

  embed.setFooter({ text: 'Hỗ trợ riêng tư · Không gửi mật khẩu hoặc mã OTP' });

  const openedAt = ticket.openedAt ? new Date(ticket.openedAt) : null;
  if (openedAt && Number.isFinite(openedAt.getTime())) embed.setTimestamp(openedAt);

  const supplied = ticketFormSummary(formData ?? ticket.formData);
  if (supplied) embed.addFields({ name: 'Thông tin của bạn', value: supplied, inline: false });

  const quickButtons = [
    new ButtonBuilder().setCustomId('ticket_quick_human').setLabel('Gọi staff').setEmoji('🙋').setStyle(ButtonStyle.Secondary).setDisabled(closed),
    ...(claimed && !closed ? [
      new ButtonBuilder().setCustomId('ticket_transfer').setLabel('Chuyển giao').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
    ] : []),
    new ButtonBuilder().setCustomId('ticket_close').setLabel('Đóng').setEmoji('🔒').setStyle(ButtonStyle.Danger).setDisabled(closed),
  ];

  const normalizedPingRoleIds = [...new Set((pingRoleIds || [])
    .map((id) => String(id || '').trim())
    .filter((id) => /^\d{15,25}$/.test(id)))]
    .slice(0, 3);
  const content = [creatorMention, ...normalizedPingRoleIds.map((id) => `<@&${id}>`)].join(' ').trim();
  const allowedMentions = { parse: [], users: [ticket.creatorId] };
  if (normalizedPingRoleIds.length) allowedMentions.roles = normalizedPingRoleIds;

  const components = [];
  if (needsCluster && config.ticketClusterSelectEnabled !== false) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('ticket_cluster_select')
        .setPlaceholder('🗺️ Chọn cụm máy chủ của ticket')
        .setDisabled(closed)
        .addOptions(activeClusters.slice(0, 25).map((item) => ({
          label: item.name.slice(0, 100),
          value: item.key,
          emoji: item.emoji || '🗺️',
          description: String(item.description || `Hỗ trợ cụm ${item.name}`).slice(0, 100),
        }))),
    ));
  }
  components.push(new ActionRowBuilder().addComponents(quickButtons));

  return {
    content,
    embeds: [embed],
    components: components.slice(0, 5),
    allowedMentions,
  };
}
