// Kiểm thử Server IP: chuẩn hóa/validate cấu hình, khớp câu hỏi và handler trả lời.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SERVER_IP_CONFIG, foldText, matchesServerIpQuestion, normalizeKeywords,
  normalizeServerIpConfig, readServerIpConfig,
} from '../src/serverip/config.js';
import { handleServerIpMessage, resetServerIpCooldowns } from '../src/bot/handlers/serverIpHandler.js';

const channelA = '400000000000000001';
const channelB = '400000000000000002';

function fakeMessage({ content = 'ip server là gì?', channelId = channelA, bot = false, guild = true, webhookId = null } = {}) {
  const replies = [];
  return {
    replies,
    guild: guild ? { id: '1' } : null,
    author: { bot },
    webhookId,
    content,
    channelId,
    channel: { name: 'chat' },
    reply: async (payload) => { replies.push(payload); },
  };
}

const enabledCfg = (extra = {}) => ({
  serverIpConfig: { enabled: true, replyText: 'IP: play.example.net', ...extra },
});

beforeEach(() => resetServerIpCooldowns());

test('foldText bỏ dấu tiếng Việt và ký tự đặc biệt', () => {
  assert.equal(foldText('  IP  Là GÌ?! Đây '), 'ip la gi day');
});

test('normalizeKeywords bỏ dấu, loại trùng/rỗng', () => {
  assert.deepEqual(normalizeKeywords(['IP Gì', 'ip gi', '   ', 'Địa chỉ']), ['ip gi', 'dia chi']);
  assert.deepEqual(normalizeKeywords('ip gi\r\nxin ip\n'), ['ip gi', 'xin ip']);
});

test('normalizeServerIpConfig: mặc định tắt, giới hạn số và bắt buộc replyText khi bật', () => {
  const config = normalizeServerIpConfig({});
  assert.equal(config.enabled, false);
  assert.ok(config.keywords.length > 5);
  assert.throws(() => normalizeServerIpConfig({ enabled: true, replyText: '   ' }), /nội dung trả lời/);

  const clamped = normalizeServerIpConfig({ cooldownSeconds: 1, maxMessageLength: 99999, channelIds: [channelA, 'abc', channelA] });
  assert.equal(clamped.cooldownSeconds, 5);
  assert.equal(clamped.maxMessageLength, 300);
  assert.deepEqual(clamped.channelIds, [channelA]);
  assert.throws(() => normalizeServerIpConfig('không phải json'), /JSON/);
  assert.throws(() => normalizeServerIpConfig([]), /object/);
});

test('readServerIpConfig không ném lỗi: cấu hình sai → tắt', () => {
  assert.equal(readServerIpConfig({ enabled: true, replyText: '' }).enabled, false);
  assert.equal(readServerIpConfig('{hỏng').enabled, false);
  assert.equal(readServerIpConfig(undefined).enabled, DEFAULT_SERVER_IP_CONFIG.enabled);
});

test('matchesServerIpQuestion khớp có/không dấu và theo ranh giới từ', () => {
  const config = normalizeServerIpConfig({});
  assert.equal(matchesServerIpQuestion('Cho mình xin IP với', config), true);
  assert.equal(matchesServerIpQuestion('ip server là gì vậy', config), true);
  assert.equal(matchesServerIpQuestion('Địa chỉ server là gì', config), true);
  assert.equal(matchesServerIpQuestion('what is the IP?', config), true);
  assert.equal(matchesServerIpQuestion('mình chơi vip skip tip', config), false);
  assert.equal(matchesServerIpQuestion('hôm nay trời đẹp', config), false);
  assert.equal(matchesServerIpQuestion('ip server ' + 'x'.repeat(200), config), false, 'tin quá dài bị bỏ qua');
});

test('handler trả lời không ping ai và đặt cooldown theo kênh', async () => {
  const cfg = enabledCfg({ cooldownSeconds: 30 });
  const first = fakeMessage();
  assert.equal(await handleServerIpMessage(first, cfg, { now: () => 1_000 }), true);
  assert.equal(first.replies[0].content, 'IP: play.example.net');
  assert.deepEqual(first.replies[0].allowedMentions, { parse: [], repliedUser: false });

  const second = fakeMessage();
  assert.equal(await handleServerIpMessage(second, cfg, { now: () => 10_000 }), false, 'còn cooldown');
  const otherChannel = fakeMessage({ channelId: channelB });
  assert.equal(await handleServerIpMessage(otherChannel, cfg, { now: () => 10_000 }), true, 'cooldown độc lập theo kênh');
  const later = fakeMessage();
  assert.equal(await handleServerIpMessage(later, cfg, { now: () => 40_000 }), true, 'hết cooldown');
});

test('handler bỏ qua bot, webhook, DM, cấu hình tắt và kênh ngoài phạm vi', async () => {
  const cfg = enabledCfg();
  assert.equal(await handleServerIpMessage(fakeMessage({ bot: true }), cfg), false);
  assert.equal(await handleServerIpMessage(fakeMessage({ webhookId: '9' }), cfg), false);
  assert.equal(await handleServerIpMessage(fakeMessage({ guild: false }), cfg), false);
  assert.equal(await handleServerIpMessage(fakeMessage(), { serverIpConfig: { enabled: false, replyText: 'x' } }), false);
  assert.equal(await handleServerIpMessage(fakeMessage(), {}), false);
  assert.equal(await handleServerIpMessage(fakeMessage({ channelId: channelB }), enabledCfg({ channelIds: [channelA] })), false);
  assert.equal(await handleServerIpMessage(fakeMessage({ channelId: channelA }), enabledCfg({ channelIds: [channelA] })), true);
});

test('handler nuốt lỗi gửi tin và không đặt vòng lặp', async () => {
  const message = fakeMessage();
  message.reply = async () => { throw new Error('Missing Permissions'); };
  assert.equal(await handleServerIpMessage(message, enabledCfg()), false);
});
