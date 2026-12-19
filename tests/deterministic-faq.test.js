import test from 'node:test';
import assert from 'node:assert/strict';
import { handleDeterministicFaq, handleSmartMessage, selectDeterministicFaq } from '../src/bot/handlers/smartMessageHandler.js';
import { answerTicketQuestion, handleTicketSmartMessage } from '../src/bot/handlers/ticketSmartHandler.js';
import { queueAiSupportMessage, stopAiSupportRuntime } from '../src/bot/handlers/ai-support-handler.js';

const approved = { id: 'article', enabled: true, status: 'PUBLISHED', visibility: 'PUBLIC', score: 0.9, content: 'Bạn dùng /spawn để về điểm xuất phát.' };
const channelId = '123456789012345678';
const cfg = { smartSupportEnabled: true, smartSupportChannelIds: channelId };

function fixture(user = 'player', channel = channelId) {
  const sent = [];
  const bot = { id: 'bot' };
  const member = { id: user };
  const publicChannel = { permissionsFor: () => ({ has: () => true }) };
  const message = { id: `${user}:${channel}`, channelId: channel, guildId: 'guild', author: { id: user, bot: false },
    content: 'Làm sao dùng lệnh spawn?', client: { user: { id: 'bot' } }, channel: publicChannel,
    guild: { members: { me: bot, fetchMe: async () => bot, fetch: async () => member }, roles: { everyone: {}, fetch: async () => {} }, channels: { fetch: async () => publicChannel } },
    reply: async payload => sent.push(payload) };
  return { message, sent, publicChannel };
}

test('FAQ answers only public published articles at score .85 with gap .15', () => {
  assert.equal(selectDeterministicFaq({ results: [{ ...approved, score: 0.849 }] }), null);
  assert.equal(selectDeterministicFaq({ results: [approved, { ...approved, score: 0.751 }] }), null);
  assert.equal(selectDeterministicFaq({ results: [{ ...approved, score: 0.85 }, { ...approved, score: 0.7 }] }).id, 'article');
  for (const patch of [{ visibility: 'STAFF' }, { status: 'DRAFT' }, { enabled: false }]) assert.equal(selectDeterministicFaq({ results: [{ ...approved, ...patch }] }), null);
});

test('FAQ uses lexical approved content, stays silent without match, and rechecks source ACL/config', async () => {
  const { message, sent, publicChannel } = fixture('faq-gates');
  let result = { results: [] };
  const deps = { clusters: async () => [], config: async () => cfg, search: async (query, options) => {
    assert.equal(query, message.content); assert.equal(options.embeddings, false); assert.equal(options.threshold, 0);
    return result;
  } };
  assert.equal(await handleDeterministicFaq(message, cfg, deps), false);
  assert.equal(sent.length, 0);
  result = { results: [approved] };
  publicChannel.permissionsFor = () => ({ has: () => false });
  assert.equal(await handleDeterministicFaq(message, cfg, deps), false);
  publicChannel.permissionsFor = () => ({ has: () => true });
  assert.equal(await handleDeterministicFaq(message, cfg, { ...deps, config: async () => ({ ...cfg, smartSupportEnabled: false }) }), false);
  assert.equal(sent.length, 0);
  assert.equal(await handleDeterministicFaq(message, cfg, deps), true);
  assert.deepEqual(sent[0], { content: approved.content, allowedMentions: { parse: [], repliedUser: false } });
});

test('selected member-channel FAQ needs current bot access and only publishes approved public knowledge', async () => {
  const selectedId = '423456789012345678';
  const selectedConfig = { ...cfg, smartSupportChannelIds: selectedId };
  const { message, sent, publicChannel: channel } = fixture('member-faq', selectedId);
  let botCanRead = true;
  const bot = message.guild.members.me;
  channel.permissionsFor = subject => ({ has: () => subject === bot ? botCanRead : subject?.id === message.author.id });
  let article = approved; let searches = 0; let revokeDuringSearch = false;
  const deps = { clusters: async () => [], config: async () => selectedConfig, search: async (_query, options) => {
    searches++; assert.equal(options.embeddings, false);
    if (revokeDuringSearch) botCanRead = false;
    return { results: [article] };
  } };
  assert.equal(await handleSmartMessage(message, { ...selectedConfig, aiAdminOnly: false }), false);
  assert.equal(await handleDeterministicFaq(message, { ...selectedConfig, smartSupportChannelIds: channelId }, deps), false);
  assert.equal(searches, 0);
  for (const patch of [{ visibility: 'STAFF' }, { visibility: 'PRIVATE' }, { status: 'DRAFT' }]) {
    article = { ...approved, ...patch };
    assert.equal(await handleDeterministicFaq(message, selectedConfig, deps), false);
  }
  article = approved; revokeDuringSearch = true;
  assert.equal(await handleDeterministicFaq(message, selectedConfig, deps), false);
  assert.equal(sent.length, 0);
  const searchesBefore = searches;
  assert.equal(await handleDeterministicFaq(message, selectedConfig, deps), false);
  assert.equal(searches, searchesBefore);
  botCanRead = true; revokeDuringSearch = false;
  assert.equal(await handleDeterministicFaq(message, selectedConfig, deps), true);
  assert.equal(sent[0].content, approved.content);
});

test('FAQ refreshes bot and author members and rejects revoked read/send/embed permissions after search', async () => {
  const selectedId = '523456789012345678';
  const selectedConfig = { ...cfg, smartSupportChannelIds: selectedId };
  const { message, sent, publicChannel: channel } = fixture('fresh-member-faq', selectedId);
  const cachedBot = message.guild.members.me;
  const freshBot = { id: 'bot', fresh: true }; const freshAuthor = { id: message.author.id, fresh: true };
  let deniedBotPermission = 'ViewChannel'; let authorCanRead = true;
  let botReads = 0; let authorReads = 0;
  message.guild.members.fetchMe = async options => { assert.deepEqual(options, { force: true }); botReads++; return freshBot; };
  message.guild.members.fetch = async options => { assert.deepEqual(options, { user: message.author.id, force: true }); authorReads++; return freshAuthor; };
  channel.permissionsFor = subject => ({ has: permissions => subject === cachedBot || (subject === freshBot
    ? !permissions.includes(deniedBotPermission) : subject === freshAuthor && authorCanRead) });
  const deps = { clusters: async () => [], config: async () => selectedConfig, search: async () => ({ results: [approved] }) };
  for (const permission of ['ViewChannel', 'ReadMessageHistory', 'SendMessages', 'EmbedLinks']) {
    deniedBotPermission = permission;
    assert.equal(await handleDeterministicFaq(message, selectedConfig, deps), false);
  }
  deniedBotPermission = 'none'; authorCanRead = false;
  assert.equal(await handleDeterministicFaq(message, selectedConfig, deps), false);
  assert.equal(sent.length, 0);
  assert.equal(botReads, 5); assert.equal(authorReads, 5);
  authorCanRead = true;
  assert.equal(await handleDeterministicFaq(message, selectedConfig, deps), true);
});

test('FAQ cooldown is 60s per guild-user and 30s per channel including concurrent matches', async () => {
  let clock = Date.now() + 100_000;
  const cooldownChannel = '223456789012345678';
  const otherChannel = '323456789012345678';
  const cooldownCfg = { ...cfg, smartSupportChannelIds: `${cooldownChannel},${otherChannel}` };
  const deps = { clusters: async () => [], config: async () => cooldownCfg, search: async () => ({ results: [approved] }), now: () => clock };
  const one = fixture('cooldown-one', cooldownChannel); const two = fixture('cooldown-two', cooldownChannel);
  const results = await Promise.all([handleDeterministicFaq(one.message, cooldownCfg, deps), handleDeterministicFaq(two.message, cooldownCfg, deps)]);
  assert.equal(results.filter(Boolean).length, 1);
  const winner = results[0] ? one : two; const loser = results[0] ? two : one;
  const elsewhere = fixture(winner.message.author.id, otherChannel);
  assert.equal(await handleDeterministicFaq(elsewhere.message, cooldownCfg, deps), false);
  clock += 30_000;
  assert.equal(await handleDeterministicFaq(winner.message, cooldownCfg, deps), false);
  assert.equal(await handleDeterministicFaq(loser.message, cooldownCfg, deps), true);
  clock += 30_000;
  assert.equal(await handleDeterministicFaq(winner.message, cooldownCfg, deps), true);
});

test('missing/default admin policy disables ticket and mentioned casual AI without reading provider inputs', async () => {
  const args = { config: {} };
  Object.defineProperty(args, 'content', { get: () => 'private content' });
  assert.deepEqual(await answerTicketQuestion(args), { handled: false, reason: 'admin_only' });
  const message = {};
  Object.defineProperty(message, 'mentions', { get: () => { throw new Error('must stop before context'); } });
  assert.equal(await handleTicketSmartMessage(message, {}, {}), false);
  const casual = fixture('casual'); casual.message.mentions = { has: () => true };
  assert.equal(queueAiSupportMessage(casual.message, { aiChatConfig: { enabled: true, channelIds: [channelId] } }), false);
  assert.equal(casual.sent.length, 0);
  await stopAiSupportRuntime();
});
