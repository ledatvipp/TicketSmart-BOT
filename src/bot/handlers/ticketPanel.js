import { getClusters, getConfig, getTicketByChannel, updateTicketWorkflow } from '../utils/api.js';
import { isDeepStrictEqual } from 'node:util';
import logger from '../utils/logger.js';
import {
  buildTicketPanelPayload,
  formatSlaDisplay,
  statusColor,
  resolveCluster,
} from '../ui/ticketPanel.js';

export {
  buildTicketPanelPayload,
  formatSlaDisplay,
  statusColor,
  resolveCluster,
};

export async function findTicketPanelMessage(channel, ticket) {
  if (ticket?.panelMessageId) {
    const direct = await channel.messages.fetch(ticket.panelMessageId).catch(() => null);
    if (direct?.author?.id === channel.client.user.id) return direct;
  }
  const pinned = await channel.messages.fetchPinned().catch(() => null);
  return pinned?.find((msg) => msg.author.id === channel.client.user.id && msg.components?.some((row) => row.components?.some((c) => ['ticket_cluster_select', 'ticket_quick_actions', 'ticket_quick_ai', 'ticket_claim', 'ticket_staff_actions', 'ticket_quick_details', 'ticket_quick_human', 'ticket_close', 'ticket_transfer'].includes(c.customId)))) || null;
}

function normalizedRows(rows) {
  const normalizeEmoji = (item) => item.emoji
    ? { ...item, emoji: { ...item.emoji, animated: item.emoji.animated ?? false } }
    : item;
  return rows.map((row) => {
    // Discord drops undefined keys and may supply component IDs/defaults on receipt.
    const { id: rowId, ...data } = JSON.parse(JSON.stringify(row.toJSON()));
    return { ...data, components: data.components.map(({ id: componentId, ...item }) => normalizeEmoji({
      ...item,
      disabled: item.disabled ?? false,
      ...(item.type === 3 ? {
        min_values: item.min_values ?? 1,
        max_values: item.max_values ?? 1,
        options: item.options.map((option) => normalizeEmoji({ ...option, default: option.default ?? false })),
      } : {}),
    })) };
  });
}

function panelMatches(message, payload) {
  return message.content === payload.content
    && message.embeds.length === payload.embeds.length
    && message.embeds.every((embed, index) => embed.equals(payload.embeds[index].toJSON()))
    && isDeepStrictEqual(normalizedRows(message.components), normalizedRows(payload.components));
}

const panelRefreshes = new Map();

export async function refreshTicketPanel(channel, suppliedTicket = null) {
  const previous = panelRefreshes.get(channel.id);
  // A queued caller's snapshot may predate another mutation. Load current DB state after waiting.
  const operation = (previous || Promise.resolve()).catch(() => null)
    .then(() => refreshPanel(channel, previous ? null : suppliedTicket));
  panelRefreshes.set(channel.id, operation);
  try { return await operation; } finally {
    if (panelRefreshes.get(channel.id) === operation) panelRefreshes.delete(channel.id);
  }
}

async function refreshPanel(channel, suppliedTicket) {
  try {
    const [ticket, configResponse, clusters] = await Promise.all([
      suppliedTicket || getTicketByChannel(channel.id),
      getConfig(),
      getClusters().catch(() => []),
    ]);
    if (!ticket) return null;
    const config = configResponse?.data || configResponse || {};
    const payload = buildTicketPanelPayload({ ticket, config, option: ticket.option, clusters });
    payload.allowedMentions = { parse: [], users: [], roles: [], repliedUser: false };
    const message = await findTicketPanelMessage(channel, ticket);
    if (message) {
      if (!panelMatches(message, payload)) await message.edit(payload);
      if (ticket.panelMessageId !== message.id) await updateTicketWorkflow(channel.id, { panelMessageId: message.id });
      return message;
    }
    const created = await channel.send(payload);
    await created.pin().catch(() => {});
    await updateTicketWorkflow(channel.id, { panelMessageId: created.id });
    return created;
  } catch (error) {
    logger.warn('Không cập nhật được ticket panel:', error.message);
    return null;
  }
}
