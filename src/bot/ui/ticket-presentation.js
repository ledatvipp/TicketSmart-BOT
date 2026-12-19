import { EmbedBuilder } from 'discord.js';
import { workflowLabel } from '../../tickets/ticketAssistantPolicy.js';
import { clusterColor, clusterLabel, getDefaultCluster, mergeClusters } from '../../clusters/clusterCatalog.js';

export function compactTicketText(value, max = 1000) {
  const text = String(value ?? '').replace(/@everyone|@here/gi, '@ everyone').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export function ticketPriorityLabel(priority) {
  return ({ normal: '🟢 Thường', high: '🟠 Cao', urgent: '🔴 Khẩn' })[priority] || '🟢 Thường';
}

export function ticketWorkflowLabel(ticket) {
  return ticket.status === 'closed' ? 'Đã đóng' : workflowLabel(ticket.workflowStatus);
}

export function ticketAiState(ticket, config = {}, cluster = null) {
  if (ticket.status === 'closed' || ticket.workflowStatus === 'resolved') return 'Đã kết thúc';
  if (config.aiAdminOnly !== false) return 'Staff hỗ trợ trực tiếp';
  if (config.ticketAiEnabled === false || config.ticketAiMode === 'off') return 'Đang tắt';
  if (ticket.aiPaused) return 'Tạm dừng · staff đang hỗ trợ';
  if (config.ticketRequireCluster !== false && !cluster) return 'Chọn cụm để sử dụng';
  return 'Sẵn sàng';
}

export function ticketFormSummary(formData) {
  let parsed = formData;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { return null; }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const entries = Object.values(parsed).filter((item) => item && typeof item === 'object' && (item.label || item.value));
  if (!entries.length) return null;
  const visible = entries.slice(0, 5);
  // Budget each entry before joining, keeping every label visible within Discord's field limit.
  const suffix = entries.length > visible.length ? '\n… Còn thông tin trong biểu mẫu đã lưu.' : '';
  const budget = Math.floor((1024 - suffix.length - (visible.length - 1) * 2) / visible.length);
  const lines = visible.map((item) => {
    const label = compactTicketText(item.label || 'Thông tin', 60).replace(/[\r\n`*]/g, ' ');
    const prefix = `**${label}:** `;
    const value = String(item.value ?? '').replace(/```/g, "'''") || '—';
    return prefix + compactTicketText(value, budget - prefix.length);
  });
  return lines.join('\n\n') + suffix;
}

export function buildTicketStatusEmbed(ticket, clusters = [], config = {}) {
  const cluster = mergeClusters(clusters).find((item) => item.key === ticket.clusterKey) || getDefaultCluster(ticket.clusterKey);
  return new EmbedBuilder()
    .setColor(clusterColor(cluster, 0x5865f2))
    .setTitle(`📋 Ticket #${String(ticket.ticketNum || 0).padStart(4, '0')}`)
    .addFields(
      { name: 'Trạng thái', value: ticketWorkflowLabel(ticket), inline: true },
      { name: 'Phụ trách', value: ticket.claimerId ? `<@${ticket.claimerId}>` : 'Chưa nhận', inline: true },
      { name: 'Ưu tiên', value: ticketPriorityLabel(ticket.priority), inline: true },
      { name: 'Cụm máy chủ', value: compactTicketText(clusterLabel(cluster), 100), inline: true },
      { name: 'Trợ lý AI', value: ticketAiState(ticket, config, cluster), inline: true },
    );
}
