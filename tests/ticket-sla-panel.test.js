import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatSlaDisplay,
  buildTicketPanelPayload,
} from '../src/bot/ui/ticketPanel.js';
import * as staffCommand from '../src/bot/commands/staff.js';
import { handleTicketTransferButton, handleTicketTransferModalSubmit } from '../src/bot/handlers/ticketInteractionHandler.js';
import apiClient, { clearStaffCache, clearConfigCache } from '../src/bot/utils/api.js';

test('M2 SLA Panel: formatSlaDisplay renders dynamic Discord timestamps <t:${unix}:R>', () => {
  const now = Date.now();
  const openedAt = new Date(now - 10 * 60_000).toISOString();
  const ticket = {
    id: 't-sla-1',
    priority: 'urgent',
    openedAt,
    firstResponseAt: null,
    closedAt: null,
  };
  const option = {
    slaResponseMinutes: 15,
    slaResolutionMinutes: 120,
  };

  const sla = formatSlaDisplay(ticket, option);
  assert.equal(sla.isResponseBreached, false);
  assert.equal(sla.isResolutionBreached, false);
  assert.equal(sla.isBreached, false);
  assert.match(sla.text, /<t:\d+:R>/, 'Should contain Discord relative timestamp');
  assert.match(sla.text, /• Phản hồi trước: <t:\d+:R>/);
  assert.match(sla.text, /• Hạn giải quyết: <t:\d+:R>/);
});

test('M2 SLA Panel: formatSlaDisplay displays breach indicator when SLA is exceeded', () => {
  const now = Date.now();
  const openedAt = new Date(now - 60 * 60_000).toISOString(); // 60 minutes ago
  const ticket = {
    id: 't-sla-breached',
    priority: 'urgent', // 15m response target
    openedAt,
    firstResponseAt: null,
    closedAt: null,
  };
  const option = {
    slaResponseMinutes: 15,
    slaResolutionMinutes: 120,
  };

  const sla = formatSlaDisplay(ticket, option);
  assert.equal(sla.isResponseBreached, true);
  assert.equal(sla.isBreached, true);
  assert.match(sla.text, /🚨 \*\*Quá hạn\*\*/);
});

test('M2 SLA Panel: buildTicketPanelPayload includes SLA field and transfer button when claimed', () => {
  const ticketUnclaimed = {
    id: 't-u',
    ticketNum: 101,
    creatorId: '111',
    creatorName: 'User',
    channelId: 'ch-1',
    status: 'open',
    workflowStatus: 'waiting_staff',
    priority: 'normal',
    aiPaused: false,
    clusterKey: 'survival',
    optionId: 'opt-1',
    option: { id: 'opt-1', name: 'Support', emoji: '🎫', clusterKeys: '*' },
    openedAt: new Date().toISOString(),
  };

  // Unclaimed payload: no ticket_transfer button (backwards compatible)
  const payloadUnclaimed = buildTicketPanelPayload({ ticket: ticketUnclaimed });
  const buttonsUnclaimed = payloadUnclaimed.components[0].components.map(c => c.data.custom_id);
  assert.ok(!buttonsUnclaimed.includes('ticket_transfer'), 'Unclaimed ticket must not show transfer button');

  // Claimed payload: includes ticket_transfer button
  const ticketClaimed = {
    ...ticketUnclaimed,
    claimerId: '222',
    claimerName: 'StaffMember',
    status: 'claimed',
  };
  const payloadClaimed = buildTicketPanelPayload({ ticket: ticketClaimed });
  const buttonsClaimed = payloadClaimed.components[0].components.map(c => c.data.custom_id);
  assert.ok(buttonsClaimed.includes('ticket_transfer'), 'Claimed ticket must include ticket_transfer button');

  // Check SLA embed field
  const embed = payloadClaimed.embeds[0].toJSON();
  const slaField = embed.fields.find(f => f.name.includes('SLA'));
  assert.ok(slaField, 'Ticket embed must include SLA field');
  assert.match(slaField.value, /<t:\d+:R>/);
});

test('M2 Bot Command: /staff command definition includes workload subcommand', () => {
  assert.equal(staffCommand.data.name, 'staff');
  const subcommands = staffCommand.data.options.map(o => o.name);
  assert.ok(subcommands.includes('workload'), 'staff command must include workload subcommand');
  assert.ok(subcommands.includes('list'), 'staff command must retain list subcommand');
  assert.ok(subcommands.includes('info'), 'staff command must retain info subcommand');
});

test('M2 Transfer Handler: handleTicketTransferButton shows modal', async () => {
  const previousAdapter = apiClient.defaults.adapter;
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/api/config') return { status: 200, data: { data: {} } };
    if (config.url === '/api/staff') return { status: 200, data: { data: [{ discordId: '111222333', role: 'MOD' }] } };
    if (config.url.startsWith('/api/tickets/by-channel/')) {
      return {
        status: 200,
        data: {
          data: {
            id: 't-test',
            channelId: 'ch-transfer-test',
            status: 'claimed',
            claimerId: '111222333',
            claimerName: 'CurrentStaff',
            ticketNum: 42,
          },
        },
      };
    }
    return { status: 200, data: { data: {} } };
  };

  try {
    let modalShown = null;
    const interaction = {
      channelId: 'ch-transfer-test',
      user: { id: '111222333', username: 'CurrentStaff' },
      member: { permissions: { has: () => true } },
      showModal: async (m) => { modalShown = m; },
      reply: async () => {},
    };

    await handleTicketTransferButton(interaction);
    assert.ok(modalShown, 'Should call interaction.showModal');
    const json = modalShown.toJSON();
    assert.equal(json.custom_id, 'ticket_transfer_modal:ch-transfer-test');
    assert.match(json.title, /Bàn giao Ticket/);
    assert.equal(json.components.length, 3);
  } finally {
    apiClient.defaults.adapter = previousAdapter;
  }
});

test('M2 Transfer Handler: handleTicketTransferModalSubmit assigns and updates permissions', async () => {
  const previousAdapter = apiClient.defaults.adapter;
  let patchPayload = null;
  clearStaffCache();
  clearConfigCache();

  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/api/config') return { status: 200, data: { data: {} } };
    if (config.url === '/api/staff') {
      return {
        status: 200,
        data: {
          data: [
            { discordId: '111222333', username: 'OldStaff', role: 'MOD' },
            { discordId: '999888777666555444', username: 'NewStaff', role: 'MOD' },
          ],
        },
      };
    }
    if (config.url === '/api/clusters') return { status: 200, data: { data: [] } };
    if (config.url === '/api/options') return { status: 200, data: { data: [] } };
    if (config.url.startsWith('/api/tickets/by-channel/') && config.method?.toLowerCase() === 'patch') {
      if (config.url.endsWith('/assign')) {
        patchPayload = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
      }
      return {
        status: 200,
        data: {
          success: true,
          data: {
            id: 't-mock',
            channelId: 'ch-test',
            claimerId: '999888777666555444',
            claimerName: 'NewStaff',
            ticketNum: 42,
            openedAt: new Date().toISOString(),
          },
        },
      };
    }
    if (config.url.startsWith('/api/tickets/by-channel/')) {
      return {
        status: 200,
        data: {
          data: {
            id: 't-mock',
            channelId: 'ch-test',
            status: 'claimed',
            claimerId: '111222333',
            claimerName: 'OldStaff',
            ticketNum: 42,
            openedAt: new Date().toISOString(),
          },
        },
      };
    }
    return { status: 200, data: { success: true, data: {} } };
  };

  try {
    let replyPayload = null;
    let editOverwritesPayload = null;
    let channelSentPayload = null;

    const sentMessages = [];
    const interaction = {
      user: { id: '111222333', username: 'OldStaff' },
      member: { permissions: { has: () => true } },
      channelId: 'ch-test',
      channel: {
        id: 'ch-test',
        permissionOverwrites: {
          edit: async (target, perms) => {
            editOverwritesPayload = { target, perms };
          },
        },
        send: async (msg) => {
          sentMessages.push(msg);
          return { id: `msg-${sentMessages.length}`, pin: async () => {} };
        },
        messages: {
          fetchPinned: async () => ({ find: () => null }),
        },
      },
      client: {
        users: {
          fetch: async (id) => ({ id, username: 'NewStaff', bot: false }),
        },
        user: { id: '000000000' },
      },
      fields: {
        getTextInputValue: (key) => {
          if (key === 'target_staff') return '999888777666555444';
          if (key === 'reason') return 'Cần chuyên môn kỹ thuật';
          if (key === 'internal_note') return 'Đã kiểm tra sơ bộ';
          return '';
        },
      },
      deferReply: async () => {},
      editReply: async (payload) => { replyPayload = payload; },
    };

    await handleTicketTransferModalSubmit(interaction);

    assert.ok(patchPayload, 'Should call assignTicketByChannel API');
    assert.equal(patchPayload.discordId, '999888777666555444');
    assert.ok(editOverwritesPayload, 'Should update Discord channel permissionOverwrites');
    assert.ok(sentMessages.length >= 1, 'Should post transfer announcement to channel');
    const transferAnnouncement = sentMessages[0];
    assert.match(transferAnnouncement.content, /<@999888777666555444>/, 'Announcement should mention new staff');
    const embedJson = transferAnnouncement.embeds[0].toJSON();
    assert.match(embedJson.description, /Cần chuyên môn kỹ thuật/);
    assert.match(replyPayload.content, /bàn giao ticket thành công/i);
  } finally {
    apiClient.defaults.adapter = previousAdapter;
    clearStaffCache();
    clearConfigCache();
  }
});
