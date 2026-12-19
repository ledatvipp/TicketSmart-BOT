import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ActionRow,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Collection,
  Embed,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
} from 'discord.js';
import {
  buildTicketPanelPayload,
  findTicketPanelMessage,
  refreshTicketPanel,
} from '../src/bot/handlers/ticketPanel.js';
import {
  buildTicketStatusEmbed,
  ticketAiState,
  ticketFormSummary,
} from '../src/bot/ui/ticket-presentation.js';
import { handleTicketStaffActionSelect, handleTicketQuickButton, handleTicketQuickActionSelect, handleTicketAiButton, handleTicketAiQuestionModal, handleTicketAddDetailsModal } from '../src/bot/handlers/ticketInteractionHandler.js';
import apiClient, { clearConfigCache } from '../src/bot/utils/api.js';

const ownerId = '111111111111111111';
const botId = '999999999999999999';
const staffId = '222222222222222222';
const openedAt = '2026-09-30T08:20:00.000Z';

function ticket(overrides = {}) {
  return {
    id: 'ticket-local',
    ticketNum: 42,
    creatorId: ownerId,
    creatorName: 'Player',
    channelId: 'panel-local',
    status: 'open',
    workflowStatus: 'waiting_staff',
    priority: 'normal',
    aiPaused: false,
    clusterKey: 'smp',
    optionId: 'support',
    option: { id: 'support', name: 'Hỗ trợ', emoji: '🎫', clusterKeys: '*' },
    openedAt,
    ...overrides,
  };
}

function rows(payload) {
  return payload.components.map((row) => row.toJSON());
}

function controls(payload) {
  return rows(payload).flatMap((row) => row.components);
}

function field(embed, name) {
  return embed.toJSON().fields.find((item) => item.name === name)?.value;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

// Only the external HTTP adapter is replaced; the production API functions and caches execute.
function localApi(t, { tickets = [], config = {}, staff = [], options = [], workflowFailure = false } = {}) {
  const previous = apiClient.defaults.adapter;
  const byChannel = new Map(tickets.map((item) => [item.channelId, structuredClone(item)]));
  const requests = [];
  clearConfigCache();
  apiClient.defaults.adapter = async (request) => {
    requests.push({ method: request.method, url: request.url, data: request.data });
    let data;
    if (request.method === 'get' && request.url === '/api/config') data = { data: config };
    else if (request.method === 'get' && request.url === '/api/clusters') data = { data: [] };
    else if (request.method === 'get' && request.url === '/api/staff') data = { data: staff };
    else if (request.method === 'get' && request.url === '/api/options') data = { data: options };
    else if (request.method === 'get' && request.url.startsWith('/api/tickets/by-channel/')) {
      const channelId = request.url.slice('/api/tickets/by-channel/'.length);
      assert.ok(byChannel.has(channelId), `Unexpected local ticket read: ${channelId}`);
      data = { data: structuredClone(byChannel.get(channelId)) };
    } else if (request.method === 'patch' && request.url.endsWith('/workflow')) {
      if (workflowFailure) throw new Error('Local workflow unavailable');
      const channelId = request.url.slice('/api/tickets/by-channel/'.length, -'/workflow'.length);
      assert.ok(byChannel.has(channelId), `Unexpected local ticket update: ${channelId}`);
      const patch = typeof request.data === 'string' ? JSON.parse(request.data) : request.data;
      Object.assign(byChannel.get(channelId), patch);
      data = { data: structuredClone(byChannel.get(channelId)) };
    } else {
      assert.fail(`Unexpected HTTP request: ${request.method} ${request.url}`);
    }
    return { data, status: 200, statusText: 'OK', headers: {}, config: request };
  };
  t.after(() => {
    apiClient.defaults.adapter = previous;
    clearConfigCache();
  });
  return { byChannel, requests };
}

// The channel is a local Discord boundary. Its embeds/components use discord.js received objects.
function localChannel(id = 'panel-local', { onSend = null, onEdit = null } = {}) {
  const stored = new Collection();
  const sends = [];
  const edits = [];
  const fetches = [];
  let pins = 0;
  function receive(message, payload) {
    message.content = payload.content || '';
    message.embeds = payload.embeds.map((embed) => new Embed(embed.toJSON()));
    message.components = payload.components.map((row, rowIndex) => {
      const wireRow = JSON.parse(JSON.stringify(row.toJSON()));
      wireRow.id = rowIndex * 10 + 1;
      for (const [componentIndex, component] of wireRow.components.entries()) {
        component.id = rowIndex * 10 + componentIndex + 2;
        component.disabled ??= false;
        if (component.type === 3) {
          component.min_values ??= 1;
          component.max_values ??= 1;
          for (const option of component.options) option.default ??= false;
        }
      }
      return new ActionRow(wireRow);
    });
  }
  function add(payload, { messageId = `message-${stored.size + 1}`, authorId = botId } = {}) {
    const message = {
      id: messageId,
      author: { id: authorId },
      pinned: true,
      async edit(next) {
        edits.push(next);
        if (onEdit) await onEdit(next);
        receive(this, next);
        return this;
      },
      async pin() { pins++; this.pinned = true; },
    };
    receive(message, payload);
    stored.set(messageId, message);
    return message;
  }
  const channel = {
    id,
    client: { user: { id: botId } },
    messages: {
      async fetch(messageId) {
        fetches.push(messageId);
        if (!stored.has(messageId)) throw new Error('Local message missing');
        return stored.get(messageId);
      },
      async fetchPinned() { return stored.filter((message) => message.pinned); },
    },
    async send(payload) {
      sends.push(payload);
      if (onSend) await onSend(payload);
      return add(payload);
    },
  };
  return { channel, add, sends, edits, fetches, get pins() { return pins; } };
}

test('new panel has exactly Gọi staff and Đóng regardless of AI configuration', () => {
  for (const config of [{}, { aiAdminOnly: true }, { aiAdminOnly: false }, { ticketAiEnabled: false }]) {
    const payload = buildTicketPanelPayload({ ticket: ticket(), config });
    assert.ok(payload.embeds[0] instanceof EmbedBuilder);
    assert.ok(payload.components.every((row) => row instanceof ActionRowBuilder));
    assert.equal(rows(payload).length, 1);
    assert.deepEqual(controls(payload).map((item) => [item.custom_id, item.label]), [
      ['ticket_quick_human', 'Gọi staff'], ['ticket_close', 'Đóng'],
    ]);
  }
});

test('missing required cluster preserves its selection alongside two buttons', () => {
  const payload = buildTicketPanelPayload({ ticket: ticket({ clusterKey: null }) });
  assert.equal(rows(payload).length, 2);
  assert.equal(rows(payload)[0].components[0].custom_id, 'ticket_cluster_select');
  assert.ok(rows(payload)[0].components[0].options.length > 0);
  assert.equal(rows(payload)[1].components.length, 2);
});

test('player panel never exposes internal AI summary under any AI policy', () => {
  const aiSummary = 'Private staff-only investigation and internal ticket context';
  for (const config of [{}, { aiAdminOnly: true }, { aiAdminOnly: false }, { ticketAiAutoSummary: true }]) {
    const payload = buildTicketPanelPayload({ ticket: ticket({ aiSummary }), config });
    assert.equal(field(payload.embeds[0], 'Tóm tắt'), undefined);
    assert.equal(JSON.stringify(payload.embeds[0].toJSON()).includes(aiSummary), false);
    assert.deepEqual(controls(payload).map((item) => item.custom_id), ['ticket_quick_human', 'ticket_close']);
  }
});

test('optional cluster needs no selection and admin-only status describes direct staff support', () => {
  const current = ticket({ clusterKey: null });
  const config = { ticketRequireCluster: false };
  assert.equal(rows(buildTicketPanelPayload({ ticket: current, config })).length, 1);
  assert.equal(field(buildTicketStatusEmbed(current, [], config), 'Trợ lý AI'), 'Staff hỗ trợ trực tiếp');
  assert.equal(ticketAiState(current, { ...config, aiAdminOnly: false }), 'Sẵn sàng');
  assert.equal(ticketAiState(ticket({ aiPaused: true }), { aiAdminOnly: false }, {}), 'Tạm dừng · staff đang hỗ trợ');
  assert.equal(ticketAiState(ticket({ clusterKey: null }), { aiAdminOnly: false }), 'Chọn cụm để sử dụng');
});

test('closed panel disables every control including missing-cluster selection and reports closed state', () => {
  const current = ticket({ status: 'closed', clusterKey: null });
  const payload = buildTicketPanelPayload({ ticket: current });
  assert.ok(controls(payload).every((item) => item.disabled === true));
  assert.equal(field(payload.embeds[0], 'Trạng thái'), 'Đã đóng');
  const status = buildTicketStatusEmbed(current);
  assert.equal(field(status, 'Trạng thái'), 'Đã đóng');
  assert.equal(field(status, 'Trợ lý AI'), 'Đã kết thúc');
});

test('five long form answers keep all labels in a valid field without broken code fences', () => {
  const formData = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`field-${i}`, {
    label: `Câu hỏi ${i + 1}`,
    value: `\`\`\`log\n${'Nội dung rất dài '.repeat(200)}\n\`\`\``,
  }]));
  const before = structuredClone(formData);
  const summary = ticketFormSummary(formData);
  assert.ok(summary.length <= 1024);
  assert.equal(summary.includes('```'), false);
  for (let i = 1; i <= 5; i++) assert.ok(summary.includes(`**Câu hỏi ${i}:**`));
  const payload = buildTicketPanelPayload({ ticket: ticket({ formData: JSON.stringify(formData) }) });
  assert.equal(field(payload.embeds[0], 'Thông tin của bạn'), summary);
  assert.doesNotThrow(() => payload.embeds[0].toJSON());
  assert.deepEqual(formData, before);
});

test('six form answers show five labels and a saved-information note within Discord bounds', () => {
  const formData = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`field-${i}`, {
    label: `Nhãn ${i + 1}`, value: 'x'.repeat(1400),
  }]));
  const summary = ticketFormSummary(JSON.stringify(formData));
  assert.ok(summary.length <= 1024);
  for (let i = 1; i <= 5; i++) assert.ok(summary.includes(`**Nhãn ${i}:**`));
  assert.equal(summary.includes('**Nhãn 6:**'), false);
  assert.match(summary, /Còn thông tin trong biểu mẫu đã lưu/);
  assert.equal(ticketFormSummary('not-json'), null);
  assert.equal(ticketFormSummary([]), null);
});

test('panel timestamp is stable openedAt and invalid/missing dates do not invent a new timestamp', () => {
  const first = buildTicketPanelPayload({ ticket: ticket() }).embeds[0].toJSON();
  const second = buildTicketPanelPayload({ ticket: ticket() }).embeds[0].toJSON();
  assert.equal(first.timestamp, openedAt);
  assert.deepEqual(first, second);
  for (const date of [null, 'invalid date']) {
    assert.equal(buildTicketPanelPayload({ ticket: ticket({ openedAt: date }) }).embeds[0].toJSON().timestamp, undefined);
  }
});

test('initial panel mentions only owner and bounded distinct valid staff roles', () => {
  const roleIds = ['333333333333333333', '444444444444444444', '555555555555555555'];
  const payload = buildTicketPanelPayload({
    ticket: ticket(),
    pingRoleIds: ['invalid', roleIds[0], roleIds[0], ` ${roleIds[1]} `, roleIds[2], '666666666666666666'],
  });
  assert.deepEqual(payload.allowedMentions, { parse: [], users: [ownerId], roles: roleIds });
  assert.equal(payload.content, `<@${ownerId}> ${roleIds.map((id) => `<@&${id}>`).join(' ')}`);
});

test('unchanged received panel skips edit despite Discord default component properties', async (t) => {
  const current = ticket({ panelMessageId: 'existing' });
  const api = localApi(t, { tickets: [current] });
  const discord = localChannel();
  const message = discord.add(buildTicketPanelPayload({ ticket: current }), { messageId: 'existing' });
  assert.ok(message.embeds[0] instanceof Embed);
  assert.ok(message.components[0] instanceof ActionRow);
  assert.equal(await refreshTicketPanel(discord.channel, current), message);
  assert.equal(discord.edits.length, 0);
  assert.equal(discord.sends.length, 0);
  assert.equal(api.requests.some((request) => request.method === 'patch'), false);
});

test('changed panel edits once with all mentions suppressed and then skips identical refresh', async (t) => {
  const current = ticket({ panelMessageId: 'existing', priority: 'high' });
  localApi(t, { tickets: [current] });
  const discord = localChannel();
  const message = discord.add(buildTicketPanelPayload({ ticket: ticket() }), { messageId: 'existing' });
  assert.equal(await refreshTicketPanel(discord.channel, current), message);
  assert.equal(discord.edits.length, 1);
  assert.deepEqual(discord.edits[0].allowedMentions, { parse: [], users: [], roles: [], repliedUser: false });
  assert.equal(field(message.embeds[0], 'Ưu tiên'), '🟠 Cao');
  await refreshTicketPanel(discord.channel, current);
  assert.equal(discord.edits.length, 1);
});

test('pinned AI-off panel is rediscovered without creating a replacement', async (t) => {
  const current = ticket();
  const config = { ticketAiEnabled: false };
  const api = localApi(t, { tickets: [current], config });
  const discord = localChannel();
  const message = discord.add(buildTicketPanelPayload({ ticket: current, config }));
  assert.equal(await refreshTicketPanel(discord.channel, current), message);
  assert.equal(discord.sends.length, 0);
  assert.equal(discord.edits.length, 0);
  assert.equal(api.byChannel.get(current.channelId).panelMessageId, message.id);
});

test('legacy pinned panel is found and replaced in place with compact controls', async (t) => {
  const current = ticket();
  localApi(t, { tickets: [current] });
  const discord = localChannel();
  const message = discord.add({
    content: `<@${ownerId}>`,
    embeds: [new EmbedBuilder().setTitle('Old ticket panel')],
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId('ticket_quick_actions').setPlaceholder('Old menu')
      .addOptions({ label: 'Status', value: 'status' }))],
  });
  assert.equal(await findTicketPanelMessage(discord.channel, current), message);
  assert.equal(await refreshTicketPanel(discord.channel, current), message);
  assert.equal(discord.edits.length, 1);
  assert.equal(discord.sends.length, 0);
  assert.equal(message.components.length, 1);
});

test('panel lookup rejects another author and falls back after stale saved message ID', async () => {
  const discord = localChannel();
  discord.add(buildTicketPanelPayload({ ticket: ticket() }), { messageId: 'foreign', authorId: ownerId });
  const genuine = discord.add(buildTicketPanelPayload({ ticket: ticket() }), { messageId: 'genuine' });
  assert.equal(await findTicketPanelMessage(discord.channel, ticket({ panelMessageId: 'foreign' })), genuine);
  assert.equal(await findTicketPanelMessage(discord.channel, ticket({ panelMessageId: 'deleted' })), genuine);
});

test('same-channel concurrent refresh creates once and queued caller reads authoritative ticket', async (t) => {
  const current = ticket();
  const api = localApi(t, { tickets: [current] });
  const entered = deferred();
  const release = deferred();
  const discord = localChannel(current.channelId, { onSend: async () => { entered.resolve(); await release.promise; } });
  const first = refreshTicketPanel(discord.channel, current);
  await entered.promise;
  const queued = refreshTicketPanel(discord.channel, current);
  api.byChannel.get(current.channelId).priority = 'urgent';
  release.resolve();
  const [created, refreshed] = await Promise.all([first, queued]);
  assert.equal(created, refreshed);
  assert.equal(discord.sends.length, 1);
  assert.equal(discord.pins, 1);
  assert.equal(discord.edits.length, 1);
  assert.equal(field(refreshed.embeds[0], 'Ưu tiên'), '🔴 Khẩn');
  assert.equal(api.requests.filter((request) => request.method === 'get' && request.url.endsWith(current.channelId)).length, 1);
  assert.deepEqual(discord.sends[0].allowedMentions, { parse: [], users: [], roles: [], repliedUser: false });
  assert.deepEqual(discord.edits[0].allowedMentions, { parse: [], users: [], roles: [], repliedUser: false });
});

test('different channels refresh independently while one send is blocked', { timeout: 3000 }, async (t) => {
  const slowTicket = ticket({ channelId: 'slow-local' });
  const fastTicket = ticket({ channelId: 'fast-local' });
  localApi(t, { tickets: [slowTicket, fastTicket] });
  const entered = deferred();
  const release = deferred();
  const slow = localChannel(slowTicket.channelId, { onSend: async () => { entered.resolve(); await release.promise; } });
  const fast = localChannel(fastTicket.channelId);
  const blocked = refreshTicketPanel(slow.channel, slowTicket);
  try {
    await entered.promise;
    const fastMessage = await refreshTicketPanel(fast.channel, fastTicket);
    assert.ok(fastMessage);
    assert.equal(fast.sends.length, 1);
    assert.equal(slow.pins, 0);
  } finally {
    release.resolve();
    await blocked;
  }
});

test('failed refresh releases same-channel queue so a waiting refresh recovers', async (t) => {
  const current = ticket();
  localApi(t, { tickets: [current] });
  const entered = deferred();
  const release = deferred();
  let attempts = 0;
  const discord = localChannel(current.channelId, {
    onSend: async () => {
      if (++attempts === 1) {
        entered.resolve();
        await release.promise;
        throw new Error('Local Discord send unavailable');
      }
    },
  });
  const failed = refreshTicketPanel(discord.channel, current);
  await entered.promise;
  const queued = refreshTicketPanel(discord.channel, current);
  release.resolve();
  assert.equal(await failed, null);
  const recovered = await queued;
  assert.ok(recovered);
  assert.equal(discord.sends.length, 2);
  assert.equal(discord.pins, 1);
  assert.equal(await refreshTicketPanel(discord.channel), recovered);
  assert.equal(discord.sends.length, 2);
});

function staffInteraction(channel, action, { administrator = false, userId = staffId } = {}) {
  const replies = [];
  const deferredReplies = [];
  const editedReplies = [];
  return {
    interaction: {
      channel,
      channelId: channel.id,
      values: [action],
      user: { id: userId, username: 'Staff' },
      member: { permissions: { has: () => administrator }, roles: { cache: new Collection() } },
      async reply(payload) { replies.push(payload); },
      async deferReply(payload) { deferredReplies.push(payload); },
      async editReply(payload) { editedReplies.push(payload); },
    },
    replies,
    deferredReplies,
    editedReplies,
  };
}

test('legacy staff controls authorize first then direct staff to dashboard without mutations', async (t) => {
  const api = localApi(t, { tickets: [ticket()], staff: [{ discordId: staffId, allOptions: true }] });
  const discord = localChannel();
  for (const control of ['claim', 'move', 'priority_high', 'priority_urgent', 'waiting_user', 'refresh']) {
    const authorized = staffInteraction(discord.channel, control);
    await handleTicketStaffActionSelect(authorized.interaction, () => assert.fail('legacy controls must not claim'));
    assert.match(authorized.replies[0].content, /dashboard/);
    assert.equal(authorized.deferredReplies.length, 0);
    const unauthorized = staffInteraction(discord.channel, control, { userId: ownerId });
    await handleTicketStaffActionSelect(unauthorized.interaction);
    assert.match(unauthorized.replies[0].content, /chỉ dành cho staff/);
    assert.equal(unauthorized.replies[0].flags, MessageFlags.Ephemeral);
  }
  assert.equal(api.requests.some((request) => request.method === 'patch'), false);
  assert.equal(discord.sends.length, 0);
});

test('staff move remains denied for a staff member without access to the current option', async (t) => {
  localApi(t, { tickets: [ticket()], staff: [{ discordId: staffId, allOptions: false, allowedOptions: ['other'] }] });
  const discord = localChannel();
  const action = staffInteraction(discord.channel, 'move');
  await handleTicketStaffActionSelect(action.interaction, () => assert.fail('move must not claim'));
  assert.match(action.replies[0].content, /không có quyền chuyển ticket/);
  assert.equal(action.replies[0].components, undefined);
});

test('unknown staff action is rejected before defer, update or refresh', async (t) => {
  const api = localApi(t, { tickets: [ticket()], staff: [{ discordId: staffId, allOptions: true }] });
  const discord = localChannel();
  const action = staffInteraction(discord.channel, 'priority_invented');
  await handleTicketStaffActionSelect(action.interaction, () => assert.fail('invalid action must not claim'));
  assert.match(action.replies[0].content, /không hợp lệ/);
  assert.equal(action.deferredReplies.length, 0);
  assert.equal(api.requests.some((request) => request.method === 'patch'), false);
  assert.equal(discord.sends.length, 0);
});

test('legacy player controls and pending forms redirect without provider or persistence work', async (t) => {
  const discord = localChannel();
  for (const config of [{}, { aiAdminOnly: true }]) {
    const api = localApi(t, { tickets: [ticket()], config });
    for (const [handler, customId, values] of [
      [handleTicketQuickButton, 'ticket_quick_ai'],
      [handleTicketQuickButton, 'ticket_quick_details'],
      [handleTicketQuickButton, 'ticket_quick_status'],
      [handleTicketQuickActionSelect, 'ticket_quick_actions', ['ai_help']],
      [handleTicketAiButton, `ticket_ai_ask:${ownerId}`],
      [handleTicketAiButton, `ticket_ai_choice:missing-intent:${ownerId}:missing-detection`],
      [handleTicketAiButton, `ticket_ai_resolved:${ownerId}:missing-detection`],
      [handleTicketAiQuestionModal, `ticket_ai_question:${ownerId}`],
      [handleTicketAddDetailsModal, `ticket_add_details:${ownerId}`],
    ]) {
      const action = staffInteraction(discord.channel, '', { userId: ownerId });
      Object.assign(action.interaction, { customId, values, fields: { getTextInputValue() { assert.fail('obsolete form must not read player data'); } }, showModal() { assert.fail('admin-only control must not open a player AI form'); } });
      await handler(action.interaction);
      assert.match(action.replies[0].content, /trực tiếp trong ticket/);
      assert.equal(action.replies[0].flags, MessageFlags.Ephemeral);
      assert.equal(action.deferredReplies.length, 0);
    }
    assert.equal(api.requests.every((request) => request.method === 'get' && ['/api/config', '/api/staff', '/api/tickets/by-channel/panel-local'].includes(request.url)), true);
  }
  assert.equal(discord.sends.length, 0);
});

test('legacy quick controls and forged AI IDs do not bypass ticket ownership', async (t) => {
  localApi(t, { tickets: [ticket()] });
  const discord = localChannel();
  for (const [handler, customId] of [
    [handleTicketQuickButton, 'ticket_quick_ai'],
    [handleTicketAiButton, `ticket_ai_ask:${staffId}`],
    [handleTicketAiQuestionModal, `ticket_ai_question:${staffId}`],
    [handleTicketAddDetailsModal, `ticket_add_details:${staffId}`],
  ]) {
    const action = staffInteraction(discord.channel, '', { userId: staffId });
    action.interaction.customId = customId;
    await handler(action.interaction);
    assert.match(action.replies[0].content, /không có quyền|không hợp lệ/);
    assert.equal(action.replies[0].flags, MessageFlags.Ephemeral);
  }
});
