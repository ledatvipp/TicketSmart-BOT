import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { normalizeModerationConfig } from '../src/moderation/config.js';
import {
  looksLikeServerPriceChat,
  rmtEvidence,
  toxicEvidence,
} from '../src/moderation/policy.js';
import {
  classifyWatchdogBatch,
  confirmHackedSpamWithAi,
} from '../src/intelligence/aiWatchdogClassifier.js';
import {
  buildCompletionPayload,
  requiresMiniMaxAdaptiveThinking,
} from '../src/intelligence/ai-completion.js';
import {
  clearAiProviderCredentialCache,
  fetchMiniMaxCodingPlanQuota,
} from '../src/intelligence/aiProvider.js';
import {
  handleChatWatchdog,
  flushWatchdogAiBatchNow,
  getWatchdogRuntimeStats,
  resetWatchdogState,
} from '../src/bot/handlers/chatWatchdogHandler.js';
import {
  buildControlDashboardPresentation,
  buildControlWatchdogPresentation,
} from '../src/bot/ui/control-presentation.js';
import { handleControlInteraction } from '../src/bot/handlers/controlInteractionHandler.js';
import watchdogCommand from '../src/bot/commands/watchdog.js';
import configRouter from '../src/api/routes/config.js';
import { prisma } from '../src/lib/db.js';

function createMockGuildChannel({ id = 'ch-1', name = 'chat-chung', slowmode = 0 } = {}) {
  const sent = [];
  const deleted = [];
  const bulkDeleted = [];
  const rateLimitCalls = [];
  const messagesStore = new Map();

  return {
    id,
    name,
    type: 0,
    rateLimitPerUser: slowmode,
    parent: null,
    sent,
    deleted,
    bulkDeleted,
    rateLimitCalls,
    messagesStore,
    messages: {
      fetch: async (msgId) => messagesStore.get(msgId) || null,
    },
    send: async (payload) => {
      const sentMsg = {
        id: `sent-${sent.length + 1}`,
        payload,
        delete: async () => {},
      };
      sent.push(payload);
      return sentMsg;
    },
    bulkDelete: async (ids) => {
      bulkDeleted.push(ids);
      return new Map();
    },
    setRateLimitPerUser: async (seconds, reason) => {
      rateLimitCalls.push({ seconds, reason });
    },
  };
}

function createMockMessage({
  id = 'msg-1',
  content = '',
  channel,
  guildId = 'guild-test-1',
  userId = 'user-1',
  username = 'PlayerOne',
} = {}) {
  const ch = channel || createMockGuildChannel();
  let wasDeleted = false;
  const msg = {
    id,
    content,
    channelId: ch.id,
    channel: ch,
    guildId,
    guild: {
      id: guildId,
      channels: { cache: new Map([[ch.id, ch]]) },
      members: { fetch: async () => null },
    },
    author: {
      id: userId,
      username,
      tag: `${username}#0001`,
      bot: false,
    },
    member: {
      id: userId,
      moderatable: true,
      permissions: { has: () => false },
      roles: { cache: new Map() },
    },
    attachments: new Map(),
    stickers: new Map(),
    get deleted() {
      return wasDeleted;
    },
    delete: async () => {
      wasDeleted = true;
      ch.deleted.push(id);
    },
  };
  ch.messagesStore.set(id, msg);
  return msg;
}

function assertDiscordComponentLimits(presentation) {
  assert.ok(Array.isArray(presentation.components), 'components phải là mảng');
  assert.ok(presentation.components.length >= 1 && presentation.components.length <= 5, 'Tối đa 5 ActionRows');
  for (const row of presentation.components) {
    const json = row.toJSON();
    assert.ok(json.components.length >= 1 && json.components.length <= 5, 'Mỗi ActionRow tối đa 5 thành phần');
    for (const comp of json.components) {
      assert.ok(comp.custom_id && comp.custom_id.length <= 100, `custom_id hợp lệ: ${comp.custom_id}`);
      if (comp.type === 3) {
        assert.ok(comp.options.length <= 25, 'SelectMenu tối đa 25 options');
        const defaultCount = comp.options.filter((o) => o.default === true).length;
        assert.ok(defaultCount <= 1, `SelectMenu chỉ tối đa 1 default (hiện có ${defaultCount})`);
      }
    }
  }
}

test('Lớp 1: looksLikeServerPriceChat miễn trừ thảo luận giá nạp server & learnedPatterns khớp an toàn', () => {
  const serverPromo = 'Hôm trc nạp gói 100k còn hôm nay hết x2 rồi là 200k á';
  assert.equal(looksLikeServerPriceChat(serverPromo), true);
  assert.equal(rmtEvidence(serverPromo), null);

  const realRmt = 'bán acc vip 200k ck momo ib zalo';
  const rmtHit = rmtEvidence(realRmt);
  assert.ok(rmtHit?.confirmed);
  assert.equal(rmtHit.category, 'rmt');

  const cfg = normalizeModerationConfig({
    learnedPatterns: [
      { pattern: 'não cá vàng đần độn', category: 'toxic', confidence: 0.95 },
      { pattern: 'hơi ngu', category: 'toxic', confidence: 0.8 }, // dưới ngưỡng 0.92 -> bỏ qua
      { pattern: 'ngáo', category: 'toxic', confidence: 0.96 }, // dưới 5 ký tự -> bỏ qua
    ],
  });

  const learnedHit = toxicEvidence('ông đúng kiểu não cá vàng đần độn luôn á', cfg);
  assert.ok(learnedHit?.confirmed);
  assert.equal(learnedHit.countsForStrike, false);
  assert.equal(learnedHit.term, 'não cá vàng đần độn');

  assert.equal(toxicEvidence('bạn chơi hơi ngu tí thôi', cfg), null);
  assert.equal(toxicEvidence('ngáo ngơ quá', cfg), null);
});

test('Lớp 2 (AI Watchdog): ưu tiên MiniMax, parse JSON code-fence, phân biệt gamer slang & tự fallback OpenRouter', async (t) => {
  const savedEnv = {
    MINIMAX_API_KEY: process.env.MINIMAX_API_KEY,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
  };
  const origFetch = global.fetch;

  t.after(() => {
    global.fetch = origFetch;
    if (savedEnv.MINIMAX_API_KEY === undefined) delete process.env.MINIMAX_API_KEY;
    else process.env.MINIMAX_API_KEY = savedEnv.MINIMAX_API_KEY;
    if (savedEnv.OPENROUTER_API_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = savedEnv.OPENROUTER_API_KEY;
    clearAiProviderCredentialCache();
  });

  process.env.MINIMAX_API_KEY = 'sk-api-minimax-watchdog-unit-test-key';
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-watchdog-fallback-unit-test-key';

  const calls = [];
  global.fetch = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, body: JSON.parse(init?.body || '{}') });

    if (u.includes('minimax')) {
      return new Response(JSON.stringify({
        id: 'mm-resp-1',
        model: 'MiniMax-M3',
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: [
                '```json',
                JSON.stringify({
                  classifications: [
                    { id: 'm1', category: 'clean', confidence: 0.96, reason: 'Cảm thán vui vẻ khi chơi game.' },
                    { id: 'm2', category: 'toxic', confidence: 0.94, reason: 'Xúc phạm công kích trực tiếp người khác.' },
                    { id: 'm3', category: 'trading_vnd', confidence: 0.92, reason: 'Gạ giao dịch mua bán xu bằng tiền thật.' },
                    { id: 'm4', category: 'trading_vnd', confidence: 0.85, reason: 'Có nhắc tới tiền.' },
                  ],
                  new_patterns: [
                    { pattern: 'óc bã đậu', category: 'toxic', confidence: 0.91 },
                  ],
                }),
                '```',
              ].join('\n'),
            },
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    throw new Error(`Unexpected URL ${u}`);
  };

  const guildConfig = {
    guildId: 'guild-ai-1',
    aiAdminOnly: false,
    miniMaxModel: 'MiniMax-M3',
    openRouterModel: 'google/gemini-2.5-flash',
    moderationConfig: JSON.stringify({
      enabled: true,
      aiWatchdogEnabled: true,
      aiWatchdogProvider: 'auto',
    }),
  };

  const batchMessages = [
    { id: 'm1', channelId: 'c1', channelName: 'skyblock', authorName: 'A', content: 'vcl nay rớt đồ xịn thế' },
    { id: 'm2', channelId: 'c1', channelName: 'skyblock', authorName: 'B', content: 'mày cút mẹ đi thằng óc bã đậu' },
    { id: 'm3', channelId: 'c1', channelName: 'skyblock', authorName: 'C', content: 'bán 500m xu 200k ck momo ib' },
    { id: 'm4', channelId: 'c1', channelName: 'skyblock', authorName: 'D', content: 'Hôm trước nạp gói x2 có 100k giờ lên 200k hả ad?' },
  ];

  const res = await classifyWatchdogBatch({ guildConfig, messages: batchMessages });
  assert.equal(res.skipped, null);
  assert.equal(res.provider, 'minimax');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.includes('minimax'));

  const byId = Object.fromEntries(res.classifications.map((c) => [c.id, c]));
  assert.equal(byId.m1.category, 'clean');
  assert.equal(byId.m2.category, 'toxic');
  assert.equal(byId.m3.category, 'trading_vnd');
  // Safety override: AI nhầm giá nạp server là trading_vnd nhưng policy ép về clean!
  assert.equal(byId.m4.category, 'clean');
  assert.equal(res.newPatterns.length, 1);
  assert.equal(res.newPatterns[0].pattern, 'óc bã đậu');

  // Test fallback: MiniMax lỗi HTTP 500 -> tự động chuyển sang OpenRouter thành công
  calls.length = 0;
  global.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('minimax')) {
      return new Response(JSON.stringify({ error: { message: 'MiniMax busy' } }), { status: 500 });
    }
    if (u.includes('openrouter')) {
      return new Response(JSON.stringify({
        id: 'or-resp-1',
        model: 'google/gemini-2.5-flash',
        status: 'completed',
        output_text: JSON.stringify({
          classifications: [
            { id: 'm1', category: 'clean', confidence: 0.95, reason: 'Chat bình thường.' },
          ],
          new_patterns: [],
        }),
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({
                  classifications: [
                    { id: 'm1', category: 'clean', confidence: 0.95, reason: 'Chat bình thường.' },
                  ],
                  new_patterns: [],
                }),
              },
            ],
          },
        ],
        usage: { input_tokens: 60, output_tokens: 30, total_tokens: 90 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error(`Unexpected URL ${u}`);
  };

  const fallbackRes = await classifyWatchdogBatch({
    guildConfig,
    messages: [batchMessages[0]],
  });
  assert.equal(fallbackRes.provider, 'openrouter');
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('minimax'));
  assert.ok(calls[1].includes('openrouter'));

  // Test fail-closed khi aiAdminOnly: true và adminInitiated: false
  calls.length = 0;
  const blockedRes = await classifyWatchdogBatch({
    guildConfig: { ...guildConfig, aiAdminOnly: true },
    messages: [batchMessages[0]],
    adminInitiated: false,
  });
  assert.equal(blockedRes.skipped, 'ai_admin_only');
  assert.equal(calls.length, 0);

  // Test confirmHackedSpamWithAi với MiniMax
  global.fetch = async () => new Response(JSON.stringify({
    model: 'MiniMax-M3',
    choices: [{
      finish_reason: 'stop',
      message: {
        content: JSON.stringify({
          is_hacked_spam: true,
          confidence: 0.93,
          reason: 'Gửi link phishing quà tặng miễn phí liên tiếp qua nhiều kênh.',
        }),
      },
    }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  const hackedRes = await confirmHackedSpamWithAi({
    guildConfig,
    userTag: 'CompromisedUser#1234',
    messages: [
      { channelName: 'chat-chung', content: 'free 50$ steam gift https://fake.example/1', attachmentCount: 1 },
      { channelName: 'skyblock', content: 'free 50$ steam gift https://fake.example/2', attachmentCount: 1 },
    ],
  });
  assert.equal(hackedRes.skipped, null);
  assert.equal(hackedRes.isHackedSpam, true);
  assert.equal(hackedRes.confidence, 0.93);
  assert.equal(hackedRes.provider, 'minimax');
});

test('Tích hợp chatWatchdogHandler: enqueue batch 5s -> flush gọi AI xử lý toxic & drama slowmode', async (t) => {
  resetWatchdogState();
  t.after(() => resetWatchdogState());

  const channel = createMockGuildChannel({ id: '1390328558102122501', name: 'chat-chung', slowmode: 0 });
  const cfg = {
    aiAdminOnly: false,
    moderationConfig: {
      enabled: true,
      channelIds: ['1390328558102122501'],
      antiToxicEnabled: true,
      autoDeleteToxic: true,
      antiWarEnabled: true,
      warSlowmodeSeconds: 18,
      aiWatchdogEnabled: true,
      aiWatchdogMinConfidence: 0.78,
      aiWatchdogStrikeConfidence: 0.88,
    },
  };

  // Câu mỉa mai / kéo bè lách Lớp 1 nhưng có tín hiệu cho Lớp 2
  const toxicMsg = createMockMessage({
    id: '1390328558102122601',
    content: 'ông kia đánh dở như vậy mà cũng vào đây thể hiện hả',
    channel,
    guildId: '1390328558102122401',
    userId: '1390328558102122701',
    username: 'ToxicPlayer',
  });
  const dramaMsg = createMockMessage({
    id: '1390328558102122602',
    content: 'nghe nói bên kia đang rủ anh em kéo sang bóc phốt admin luôn kìa',
    channel,
    guildId: '1390328558102122401',
    userId: '1390328558102122702',
    username: 'DramaPlayer',
  });

  const det1 = await handleChatWatchdog(toxicMsg, cfg, { enableAiBatchInTest: true, autoSchedule: false });
  const det2 = await handleChatWatchdog(dramaMsg, cfg, { enableAiBatchInTest: true, autoSchedule: false });
  assert.equal(det1, false);
  assert.equal(det2, false);
  assert.equal(getWatchdogRuntimeStats().pendingQueueSize, 2);

  const flushRes = await flushWatchdogAiBatchNow({
    clientApi: {
      post: async (url, payload) => {
        assert.equal(url, '/api/intelligence/bot/watchdog-classify');
        assert.equal(payload.mode, 'batch');
        assert.equal(payload.messages.length, 2);
        return {
          data: {
            data: {
              provider: 'minimax',
              model: 'MiniMax-M3',
              latencyMs: 320,
              classifications: [
                { id: '1390328558102122601', category: 'toxic', confidence: 0.91, reason: 'Xúc phạm trí tuệ người khác.' },
                { id: '1390328558102122602', category: 'drama', confidence: 0.87, reason: 'Kéo bè phái gây xung đột kênh chat.' },
              ],
            },
          },
        };
      },
    },
  });

  assert.equal(flushRes.processed, 2);
  assert.equal(flushRes.flagged, 2);
  assert.equal(toxicMsg.deleted, true);
  assert.ok(channel.rateLimitCalls.some((c) => c.seconds === 18));

  const stats = getWatchdogRuntimeStats();
  assert.equal(stats.batchesRun, 1);
  assert.equal(stats.messagesClassified, 2);
  assert.equal(stats.aiViolationsCaught, 2);
  assert.equal(stats.dramaTriggeredByAi, 1);
  assert.equal(stats.lastProvider, 'minimax');
});

test('UI & /watchdog: tuân thủ giới hạn Discord API (<5 rows/items, Modal title/label <= 45 ký tự)', async () => {
  const dash = buildControlDashboardPresentation({});
  assertDiscordComponentLimits(dash);
  const dashJson = JSON.stringify(dash.components.map((r) => r.toJSON()));
  assert.ok(dashJson.includes('control_tab:watchdog'));

  const watchdogPres = buildControlWatchdogPresentation({
    config: {
      aiProvider: 'openrouter',
      miniMaxModel: 'MiniMax-M3',
      moderationConfig: { enabled: true, aiWatchdogProvider: 'auto' },
    },
    aiStatus: {
      providers: {
        minimax: { ready: true, keySource: 'dashboard', keyHint: 'sk-a...1234', lastTestStatus: 'ok' },
        openrouter: { ready: true, keySource: 'env', keyHint: 'sk-o...9999', lastTestStatus: null },
      },
    },
    runtimeStats: { pendingQueueSize: 2, batchesRun: 5, messagesClassified: 18, aiViolationsCaught: 3, lastProvider: 'minimax', lastModel: 'MiniMax-M3', lastLatencyMs: 250 },
  });
  assertDiscordComponentLimits(watchdogPres);

  // Kiểm tra Modal giới hạn 45 ký tự của nút gắn Key MiniMax & sửa Rules
  for (const btnId of ['control_watchdog_key:minimax', 'control_watchdog_edit_rules']) {
    let shownModal = null;
    const fakeBtnInteraction = {
      customId: btnId,
      guildId: 'g-1',
      memberPermissions: { has: () => true },
      user: { id: '123456789012345678', username: 'Admin' },
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      showModal: async (modal) => { shownModal = modal.toJSON(); },
    };
    const handled = await handleControlInteraction(fakeBtnInteraction, {
      clientApi: {
        get: async () => ({ data: { data: { moderationConfig: {} } } }),
      },
    });
    assert.equal(handled, true);
    assert.ok(shownModal, `Phải mở modal cho ${btnId}`);
    assert.ok(shownModal.title.length <= 45, `Title quá 45 ký tự (${shownModal.title.length}): ${shownModal.title}`);
    for (const row of shownModal.components) {
      const input = row.components[0];
      assert.ok(input.label.length <= 45, `Label quá 45 ký tự (${input.label.length}): ${input.label}`);
    }
  }

  // Kiểm tra Slash command /watchdog
  const cmdJson = watchdogCommand.data.toJSON();
  assert.equal(cmdJson.name, 'watchdog');
  assert.deepEqual(
    cmdJson.options.map((o) => o.name),
    ['panel', 'channel', 'keyword', 'test-message'],
  );

  let editedReply = null;
  const fakeCmdInteraction = {
    guildId: 'g-1',
    channelId: 'ch-test',
    channel: { name: 'skyblock' },
    memberPermissions: { has: () => true },
    user: { id: '123456789012345678', username: 'Admin' },
    deferred: false,
    replied: false,
    options: {
      getSubcommand: () => 'test-message',
      getString: (name) => {
        if (name === 'noi_dung') return 'vcl nay server bảo trì lâu thế';
        if (name === 'ngu_canh') return 'mọi người vào chơi chưa';
        return '';
      },
    },
    deferReply: async () => { fakeCmdInteraction.deferred = true; },
    editReply: async (payload) => { editedReply = payload; },
  };
  await watchdogCommand.execute(fakeCmdInteraction, {
    clientApi: {
      get: async () => ({ data: { data: { moderationConfig: { aiWatchdogMinConfidence: 0.78 } } } }),
      post: async () => ({
        data: {
          data: {
            provider: 'minimax',
            model: 'MiniMax-M3',
            latencyMs: 180,
            classifications: [{ id: 'test-1', category: 'clean', confidence: 0.96, reason: 'Cảm thán tự nhiên.' }],
            newPatterns: [],
          },
        },
      }),
    },
  });
  assert.ok(editedReply?.embeds?.[0], 'Phải trả về Embed kết quả test-message');
});

test('API Bot-Admin AI Provider: cho phép Bot Admin gắn & test MiniMax key, từ chối non-admin & playground', async (t) => {
  const testGuildId = '999888777666555444';
  const botSecret = 'unit-test-bot-secret-watchdog-hybrid';
  const saved = {
    GUILD_ID: process.env.GUILD_ID,
    BOT_API_SECRET: process.env.BOT_API_SECRET,
    WEBHOOK_ENCRYPTION_KEY: process.env.WEBHOOK_ENCRYPTION_KEY,
  };
  const origFetch = global.fetch;

  process.env.GUILD_ID = testGuildId;
  process.env.BOT_API_SECRET = botSecret;
  if (!process.env.WEBHOOK_ENCRYPTION_KEY) {
    process.env.WEBHOOK_ENCRYPTION_KEY = '31'.repeat(32);
  }

  let server;
  t.after(async () => {
    global.fetch = origFetch;
    if (server) await new Promise((resolve) => server.close(resolve));
    await prisma.aiProviderCredential.deleteMany({ where: { guildId: testGuildId } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { actorId: '777888999000111222' } }).catch(() => {});
    await prisma.guildConfig.deleteMany({ where: { guildId: testGuildId } }).catch(() => {});
    clearAiProviderCredentialCache();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  await prisma.guildConfig.upsert({
    where: { guildId: testGuildId },
    update: { aiProvider: 'openrouter', miniMaxModel: 'MiniMax-M3.1-Flash', aiAdminOnly: true },
    create: { guildId: testGuildId, aiProvider: 'openrouter', miniMaxModel: 'MiniMax-M3.1-Flash', aiAdminOnly: true },
  });

  const app = express();
  app.use(express.json());
  app.use('/api/config', configRouter);
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const adminHeaders = {
    'Content-Type': 'application/json',
    'x-bot-secret': botSecret,
    'x-bot-actor': JSON.stringify({ discordId: '777888999000111222', username: 'AdminTester', isAdmin: true }),
  };
  const nonAdminHeaders = {
    'Content-Type': 'application/json',
    'x-bot-secret': botSecret,
    'x-bot-actor': JSON.stringify({ discordId: '777888999000111222', username: 'NormalUser', isAdmin: false }),
  };

  // Non-admin bot bị 403
  const rForbidden = await fetch(`${baseUrl}/api/config/ai-provider/minimax/key`, {
    method: 'PUT',
    headers: nonAdminHeaders,
    body: JSON.stringify({ apiKey: 'sk-api-minimax-secret-1234567890' }),
  });
  assert.equal(rForbidden.status, 403);

  // Admin bot gắn key MiniMax thành công
  const rSave = await fetch(`${baseUrl}/api/config/ai-provider/minimax/key`, {
    method: 'PUT',
    headers: adminHeaders,
    body: JSON.stringify({ apiKey: 'sk-api-minimax-secret-1234567890' }),
  });
  assert.equal(rSave.status, 200);
  const saveJson = await rSave.json();
  assert.equal(saveJson.data.providers.minimax.ready, true);
  assert.ok(!JSON.stringify(saveJson).includes('sk-api-minimax-secret-1234567890'), 'Không được trả lộ API key thật');

  // Admin bot đọc status
  const rGet = await fetch(`${baseUrl}/api/config/ai-provider`, { headers: adminHeaders });
  assert.equal(rGet.status, 200);
  const getJson = await rGet.json();
  assert.equal(getJson.data.providers.minimax.ready, true);

  // Mock fetch chỉ trả OK cho MiniMax test endpoint và xác nhận M3.1-Flash luôn bật adaptive thinking
  let capturedMinimaxBody = null;
  global.fetch = async (url, init) => {
    if (String(url).startsWith(baseUrl)) return origFetch(url, init);
    if (String(url).includes('coding_plan/remains')) {
      return new Response(JSON.stringify({ model_remains: [], base_resp: { status_code: 0 } }), { status: 200 });
    }
    capturedMinimaxBody = JSON.parse(init?.body || '{}');
    return new Response(JSON.stringify({
      model: 'MiniMax-M3.1-Flash',
      choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const rTest = await fetch(`${baseUrl}/api/config/ai-provider/minimax/test`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({}),
  });
  assert.equal(rTest.status, 200);
  const testJson = await rTest.json();
  assert.equal(testJson.data.ok, true);
  assert.equal(testJson.data.provider, 'minimax');
  assert.equal(capturedMinimaxBody?.model, 'MiniMax-M3.1-Flash');
  assert.deepEqual(capturedMinimaxBody?.thinking, { type: 'adaptive' });
  assert.ok(capturedMinimaxBody?.max_completion_tokens >= 2048);

  // Playground vẫn chặn request từ bot
  const rPlayground = await origFetch(`${baseUrl}/api/config/ai-provider/minimax/playground`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ prompt: 'Hello' }),
  });
  assert.ok(rPlayground.status === 401 || rPlayground.status === 403);
});

test('MiniMax-M3.1-Flash payload adaptive thinking & Coding Plan quota parser + Control UI', async (t) => {
  const origFetch = global.fetch;
  const origMiniKey = process.env.MINIMAX_API_KEY;
  const origGuild = process.env.GUILD_ID;
  t.after(() => {
    global.fetch = origFetch;
    if (origMiniKey === undefined) delete process.env.MINIMAX_API_KEY;
    else process.env.MINIMAX_API_KEY = origMiniKey;
    if (origGuild === undefined) delete process.env.GUILD_ID;
    else process.env.GUILD_ID = origGuild;
    clearAiProviderCredentialCache();
  });

  // 1. MiniMax-M3.1-Flash bắt buộc thinking.type = 'adaptive' ngay cả khi disableReasoning: true
  assert.equal(requiresMiniMaxAdaptiveThinking('MiniMax-M3.1-Flash'), true);
  assert.equal(requiresMiniMaxAdaptiveThinking('MiniMax-M3'), false);

  const flashPayload = buildCompletionPayload(
    { provider: 'minimax', model: 'MiniMax-M3.1-Flash', reasoningEnabled: false, maxCompletionTokens: 4096 },
    { messages: [{ role: 'user', content: 'Return OK' }], maxTokens: 500, disableReasoning: true },
  );
  assert.deepEqual(flashPayload.thinking, { type: 'adaptive' });
  assert.ok(flashPayload.max_completion_tokens >= 2048);

  const m3Payload = buildCompletionPayload(
    { provider: 'minimax', model: 'MiniMax-M3', reasoningEnabled: false, maxCompletionTokens: 4096 },
    { messages: [{ role: 'user', content: 'Return OK' }], maxTokens: 500, disableReasoning: true },
  );
  assert.deepEqual(m3Payload.thinking, { type: 'disabled' });
  assert.equal(m3Payload.max_completion_tokens, 500);

  // 2. fetchMiniMaxCodingPlanQuota parse đúng key sk-cp- và không lộ key
  process.env.GUILD_ID = '';
  clearAiProviderCredentialCache();
  const cpKey = 'sk-cp-unit-test-coding-plan-1234567890';
  process.env.MINIMAX_API_KEY = cpKey;
  global.fetch = async (url, init) => {
    assert.ok(String(url).includes('/coding_plan/remains'));
    assert.equal(init.headers.Authorization, `Bearer ${cpKey}`);
    return new Response(JSON.stringify({
      model_remains: [
        {
          model_name: 'general',
          end_time: 1794718800000,
          weekly_end_time: 1794787200000,
          current_interval_remaining_percent: 98,
          current_weekly_remaining_percent: 81,
        },
      ],
      base_resp: { status_code: 0, status_msg: 'success' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const quota = await fetchMiniMaxCodingPlanQuota({}, { allowInTest: true });
  assert.equal(quota?.planType, 'coding_plan');
  assert.equal(quota?.intervalRemainingPercent, 98);
  assert.equal(quota?.weeklyRemainingPercent, 81);
  assert.ok(!JSON.stringify(quota).includes('sk-cp-'), 'Tuyệt đối không được trả lộ key trong object quota');

  // Key pay-as-you-go (sk-api-) bỏ qua không gọi API coding_plan/remains
  process.env.MINIMAX_API_KEY = 'sk-api-unit-test-payg-1234567890';
  clearAiProviderCredentialCache();
  global.fetch = async () => { throw new Error('Không được gọi Coding Plan API với key sk-api-'); };
  assert.equal(await fetchMiniMaxCodingPlanQuota({}, { allowInTest: true }), null);

  // 3. Giao diện Control UI hiển thị hạn mức & chọn mặc định auto_minimax_m31_flash
  const pres = buildControlWatchdogPresentation({
    config: {
      aiProvider: 'openrouter',
      miniMaxModel: 'MiniMax-M3.1-Flash',
      moderationConfig: { enabled: true, aiWatchdogProvider: 'auto' },
    },
    aiStatus: {
      miniMaxQuota: quota,
      providers: {
        minimax: { ready: true, keySource: 'dashboard', keyHint: 'sk-cp-h7...z7oQ', lastTestStatus: 'ok' },
        openrouter: { ready: true, keySource: 'dashboard', keyHint: 'sk-or-v1...da03', lastTestStatus: 'ok' },
      },
    },
  });
  assertDiscordComponentLimits(pres);
  const embedJson = JSON.stringify(pres.embeds[0].toJSON());
  assert.ok(embedJson.includes('Hạn mức MiniMax (Coding Plan)'));
  assert.ok(embedJson.includes('98%'));
  assert.ok(embedJson.includes('81%'));

  const selectRow = pres.components[1].toJSON();
  const flashOpt = selectRow.components[0].options.find((o) => o.value === 'auto_minimax_m31_flash');
  assert.equal(flashOpt?.default, true);
});

test('Chống bắt nhầm (False Positive Shield): tên server chính chủ iS7mc, trêu bot/Morse, giao dịch in-game & learnedPatterns độc hại', async () => {
  const {
    applySafetyOverrides,
    parseWatchdogJsonResponse,
  } = await import('../src/intelligence/aiWatchdogClassifier.js');
  const {
    looksLikeOfficialServerMention,
    looksLikeExternalAdOrLink,
  } = await import('../src/moderation/policy.js');
  const { detectSpamViolation } = await import('../src/bot/handlers/chatWatchdogHandler.js');

  assert.equal(looksLikeOfficialServerMention('Anh em vào is7mc.net chơi đi'), true);
  assert.equal(looksLikeExternalAdOrLink('Anh em vào play.is7mc.net chơi đi'), false);
  assert.equal(looksLikeExternalAdOrLink('Qua play.other-server.net hay lắm ae'), true);

  // 1. normalizeModerationConfig & parseWatchdogJsonResponse tự loại bỏ pattern nhiễm độc (tên sv, bot, nick người chơi)
  const sanitizedCfg = normalizeModerationConfig({
    learnedPatterns: [
      { pattern: 'lật đổ bot is7mc', category: 'spam', confidence: 0.9 },
      { pattern: 'lật đổ bot / điệt hạ bot (mã hóa morse)', category: 'spam', confidence: 0.9 },
      { pattern: 'bot phế', category: 'toxic', confidence: 0.95 },
      { pattern: 'thk meobeo', category: 'toxic', confidence: 0.93 },
      { pattern: 'meobeo', category: 'toxic', confidence: 0.95 },
      { pattern: 'thu all', category: 'trading_vnd', confidence: 0.86 },
      { pattern: '1 viên 150k', category: 'trading_vnd', confidence: 0.9 },
      { pattern: 'não cá vàng đần độn', category: 'toxic', confidence: 0.94 },
    ],
  });
  assert.deepEqual(sanitizedCfg.learnedPatterns, [
    { pattern: 'não cá vàng đần độn', category: 'toxic', confidence: 0.94 },
  ]);

  const parsedAi = parseWatchdogJsonResponse(
    JSON.stringify({
      classifications: [],
      new_patterns: [
        { pattern: 'lật đổ bot is7mc', category: 'spam', confidence: 0.95 },
        { pattern: 'não bã đậu đần độn', category: 'toxic', confidence: 0.91 },
      ],
    }),
  );
  assert.equal(parsedAi.newPatterns.length, 1);
  assert.equal(parsedAi.newPatterns[0].pattern, 'não bã đậu đần độn');

  // 2. applySafetyOverrides chặn AI bắt nhầm iS7mc thành quảng cáo/spam, đùa bot/Morse, và trade xu in-game
  const msgMap = new Map([
    ['m-sv', { id: 'm-sv', content: 'tối nay vô is7mc.net farm skyblock với tui không' }],
    ['m-bot', { id: 'm-bot', content: 'bot is7mc nay phế thế ae ơi lật đổ bot haha' }],
    ['m-morse', { id: 'm-morse', content: '-.. .. . - / .... .- / -... --- -' }],
    ['m-ingame', { id: 'm-ingame', content: 'thu all ngọc rồng 1 viên 150k xu trong game nhé' }],
    ['m-real-ad', { id: 'm-real-ad', content: 'vào play.rivalmc.net tặng 500k xu miễn phí discord.gg/abcxyz' }],
  ]);

  const safeOut = applySafetyOverrides(
    [
      { id: 'm-sv', category: 'spam', confidence: 0.93, reason: 'Quảng cáo tên miền server is7mc.net.' },
      { id: 'm-bot', category: 'spam', confidence: 0.91, reason: "Khớp mẫu 'lật đổ bot is7mc' - quảng bá/lật đổ bot." },
      { id: 'm-morse', category: 'toxic', confidence: 0.9, reason: 'Dùng Morse mã hóa diệt hạ bot mang tính quấy rối.' },
      { id: 'm-ingame', category: 'trading_vnd', confidence: 0.9, reason: 'Có mức giá 150k nghi RMT.' },
      { id: 'm-real-ad', category: 'spam', confidence: 0.95, reason: 'Quảng cáo server ngoài & link invite.' },
    ],
    msgMap,
  );
  const byId = Object.fromEntries(safeOut.map((r) => [r.id, r]));
  assert.equal(byId['m-sv'].category, 'clean');
  assert.equal(byId['m-bot'].category, 'clean');
  assert.equal(byId['m-morse'].category, 'clean');
  assert.equal(byId['m-ingame'].category, 'clean');
  assert.equal(byId['m-real-ad'].category, 'spam');

  // 3. Layer 1 spam không bắt nhầm 5 emoji vui vẻ, câu viết hoa vừa phải, hoặc gửi link is7mc.net
  const ch = createMockGuildChannel();
  assert.equal(
    detectSpamViolation(createMockMessage({ id: 'e1', content: 'cười xỉu 😂😂😂😂😂', channel: ch }), [], {}, Date.now()),
    null,
  );
  assert.equal(
    detectSpamViolation(createMockMessage({ id: 'c1', content: 'ANH EM OI LEN SAN BOSS SKYBLOCK DI', channel: ch }), [], {}, Date.now()),
    null,
  );
  assert.equal(
    detectSpamViolation(createMockMessage({ id: 'l1', content: 'Trang chủ https://is7mc.net đang mở event nhé', channel: ch }), [], {}, Date.now()),
    null,
  );
});

test('Nới nhẹ AI & Lớp 1: cho qua khẩu ngữ gamer nhẹ, nhắc game khác, link phổ thông & không bắt quảng cáo mơ hồ', async () => {
  const { applySafetyOverrides } = await import('../src/intelligence/aiWatchdogClassifier.js');
  const { looksLikeExternalAdOrLink } = await import('../src/moderation/policy.js');
  const { detectSpamViolation } = await import('../src/bot/handlers/chatWatchdogHandler.js');

  // 1. Link YouTube/TikTok/Modrinth và lỗi gõ thiếu dấu cách sau dấu chấm (leo.top, vip.pro) không bị xem là link quảng cáo ngoài
  for (const cleanLinkOrTypo of [
    'Xem clip hướng dẫn farm ở https://vt.tiktok.com/ZSNk1234/ nè ae',
    'Tải modpack tối ưu fps tại https://modrinth.com/mod/sodium nha',
    'nay leo.top hay vip.pro dữ vậy bạn',
    'tối ae vào is7mc.net chơi nhé',
  ]) {
    assert.equal(looksLikeExternalAdOrLink(cleanLinkOrTypo), false, `Expected safe: ${cleanLinkOrTypo}`);
  }
  assert.equal(looksLikeExternalAdOrLink('Qua play.rivalmc.pro:25565 test server đi'), true);

  // 2. Câu cảm thán gamer nhẹ ("đm lag", "cay vcl") không bị Lớp 1 xóa cứng
  assert.equal(toxicEvidence('đm con creeper nổ mất hết đồ r vcl'), null);
  assert.equal(toxicEvidence('lag vcl nay đánh boss trượt hết'), null);

  // 3. AI gắn nhãn quảng cáo/thô tục máy móc sẽ được applySafetyOverrides nới về clean nếu không có link ngoài / công kích nặng
  const msgs = new Map([
    ['c-slang', { id: 'c-slang', content: 'cay vcl đánh nãy giờ không rơi viên ngọc nào haha' }],
    ['c-othergame', { id: 'c-othergame', content: 'chơi xong is7mc tối làm ván Valorant hoặc Roblox giải trí không ae' }],
    ['c-link', { id: 'c-link', content: 'clip showcase farm trên https://www.youtube.com/watch?v=abc123 đỉnh lắm' }],
    ['c-hard-toxic', { id: 'c-hard-toxic', content: 'mày cút mẹ mày đi thằng óc chó hạ đẳng' }],
    ['c-real-ad', { id: 'c-real-ad', content: 'qua sv minevn.xyz chơi tặng vip discord.gg/minevn' }],
  ]);

  const out = applySafetyOverrides(
    [
      { id: 'c-slang', category: 'toxic', confidence: 0.91, reason: 'Có từ viết tắt vcl.' },
      { id: 'c-othergame', category: 'spam', confidence: 0.92, reason: 'Nhắc tên game khác rủ rê ngoài server.' },
      { id: 'c-link', category: 'spam', confidence: 0.9, reason: 'Chứa liên kết ngoài.' },
      { id: 'c-hard-toxic', category: 'toxic', confidence: 0.97, reason: 'Lăng mạ xúc phạm nặng thành viên.' },
      { id: 'c-real-ad', category: 'spam', confidence: 0.96, reason: 'Quảng cáo domain và invite server ngoài.' },
    ],
    msgs,
  );
  const byId = Object.fromEntries(out.map((r) => [r.id, r]));
  assert.equal(byId['c-slang'].category, 'clean');
  assert.equal(byId['c-othergame'].category, 'clean');
  assert.equal(byId['c-link'].category, 'clean');
  assert.equal(byId['c-hard-toxic'].category, 'toxic');
  assert.equal(byId['c-real-ad'].category, 'spam');

  // 4. Ngưỡng nới burst/emoji/caps Lớp 1 không phạt quá chặt
  const ch = createMockGuildChannel();
  assert.equal(
    detectSpamViolation(createMockMessage({ id: 'cap1', content: 'VÀO SỰ KIỆN PHÁT ĐỒ TỐI NAY ANH EM ƠI ĐÔNG VUI LẮM LUÔN NÈ', channel: ch }), [], {}, Date.now()),
    null,
  );
});
