import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractBalancedJsonObject,
  requestLightAdminAiJson,
  resolveLightAiProviderOrder,
  stripThinkingAndCodeFences,
} from '../src/intelligence/aiLightAssistService.js';
import {
  assistTicketForStaffWithAi,
  composeFaqWithAi,
  summarizeClosedTicketWithAi,
  triageCommunitySuggestionWithAi,
} from '../src/intelligence/aiAdminCopilotService.js';
import { clearAiProviderCredentialCache } from '../src/intelligence/aiProvider.js';
import {
  buildSuggestionEmbedPayload,
  setSuggestionAiTriage,
} from '../src/api/controllers/communityController.js';
import {
  data as ticketCommandData,
  buildStaffAiDraftPayload,
} from '../src/bot/commands/ticket.js';
import {
  data as faqCommandData,
  buildFaqAdminPresentation,
  buildFaqAiModal,
} from '../src/bot/commands/faq.js';

const SIMPLE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'note'],
  properties: {
    ok: { type: 'boolean' },
    note: { type: 'string', minLength: 2, maxLength: 100 },
  },
};

test('aiLightAssistService: bóc JSON code-fence MiniMax, ưu tiên MiniMax trước OpenRouter và fallback khi MiniMax lỗi', async () => {
  const prevMinimax = process.env.MINIMAX_API_KEY;
  const prevOpenRouter = process.env.OPENROUTER_API_KEY;
  try {
    process.env.MINIMAX_API_KEY = 'sk-cp-test-minimax-key-0123456789abcdef';
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-openrouter-key-0123456789abcdef';
    clearAiProviderCredentialCache();

    const cleaned = stripThinkingAndCodeFences('<think>suy nghĩ nội bộ</think>\n```json\n{"ok":true,"note":"xong"}\n```');
    assert.equal(cleaned, '{"ok":true,"note":"xong"}');

    const extracted = extractBalancedJsonObject('Dưới đây là kết quả:\n```json\n{"ok": true, "note": "Chuẩn MiniMax"}\n```\nHết.');
    assert.deepEqual(extracted, { ok: true, note: 'Chuẩn MiniMax' });

    const order = await resolveLightAiProviderOrder({ aiProvider: 'openrouter', miniMaxModel: 'MiniMax-M3.1-Flash' });
    assert.deepEqual(order, ['minimax', 'openrouter']);

    const attemptedProviders = [];
    const primaryRes = await requestLightAdminAiJson({
      guildConfig: { aiProvider: 'openrouter', aiAdminOnly: true, miniMaxModel: 'MiniMax-M3.1-Flash' },
      purpose: 'admin-test-assist',
      instructions: 'Trả JSON',
      userContent: 'Kiểm tra',
      schema: SIMPLE_SCHEMA,
      completionFn: async ({ config, schema }) => {
        attemptedProviders.push({ provider: config.aiProvider, schemaPassedToCompletion: schema });
        return {
          text: '<think>reasoning</think>\n```json\n{"ok":true,"note":"Chạy qua MiniMax"}\n```',
          provider: 'minimax',
          modelUsed: 'MiniMax-M3.1-Flash',
          latencyMs: 320,
        };
      },
    });
    assert.equal(attemptedProviders.length, 1);
    assert.equal(attemptedProviders[0].provider, 'minimax');
    assert.equal(attemptedProviders[0].schemaPassedToCompletion, null);
    assert.equal(primaryRes.data.note, 'Chạy qua MiniMax');
    assert.equal(primaryRes.modelUsed, 'MiniMax-M3.1-Flash');

    const fallbackProviders = [];
    const fallbackRes = await requestLightAdminAiJson({
      guildConfig: { aiProvider: 'openrouter', aiAdminOnly: true, miniMaxModel: 'MiniMax-M3.1-Flash' },
      purpose: 'admin-test-assist',
      instructions: 'Trả JSON',
      userContent: 'Kiểm tra fallback',
      schema: SIMPLE_SCHEMA,
      completionFn: async ({ config }) => {
        fallbackProviders.push(config.aiProvider);
        if (config.aiProvider === 'minimax') {
          throw new Error('MiniMax timeout giả lập');
        }
        return {
          text: '{"ok":true,"note":"Fallback OpenRouter OK"}',
          provider: 'openrouter',
          modelUsed: 'anthropic/claude-haiku-5.5',
          latencyMs: 540,
        };
      },
    });
    assert.deepEqual(fallbackProviders, ['minimax', 'openrouter']);
    assert.equal(fallbackRes.provider, 'openrouter');
    assert.equal(fallbackRes.data.note, 'Fallback OpenRouter OK');
  } finally {
    process.env.MINIMAX_API_KEY = prevMinimax ?? '';
    process.env.OPENROUTER_API_KEY = prevOpenRouter ?? '';
    clearAiProviderCredentialCache();
  }
});

test('aiAdminCopilotService: TicketStaffAssist, TicketCloseSummary, ComposeFaq và TriageSuggestion hoạt động với MiniMax & fallback an toàn', async () => {
  const prevMinimax = process.env.MINIMAX_API_KEY;
  const prevOpenRouter = process.env.OPENROUTER_API_KEY;
  try {
    process.env.MINIMAX_API_KEY = 'sk-cp-test-minimax-key-0123456789abcdef';
    process.env.OPENROUTER_API_KEY = '';
    clearAiProviderCredentialCache();

    const ticketAssist = await assistTicketForStaffWithAi({
      guildConfig: { aiAdminOnly: true, miniMaxModel: 'MiniMax-M3.1-Flash' },
      ticket: { ticketNum: 42, optionName: 'Báo lỗi nạp', clusterKey: 'skyblock', priority: 'normal' },
      messages: [
        { authorName: 'SteveVN', isBot: false, content: 'Mình nạp thẻ momo 50k vào Skyblock chưa thấy xu lên.' },
      ],
      staffHint: 'Hỏi mã giao dịch momo',
      completionFn: async () => ({
        provider: 'minimax',
        modelUsed: 'MiniMax-M3.1-Flash',
        text: '```json\n{"summary":"Người chơi SteveVN nạp 50k qua MoMo cụm Skyblock nhưng chưa nhận được xu.","missingInfo":["Mã giao dịch MoMo","Tên nhân vật IGN chính xác"],"suggestedPriority":"high","matchedKnowledge":"Nạp thẻ bị chậm","suggestedReply":"Chào bạn @everyone, vui lòng gửi giúp Staff mã giao dịch MoMo và tên nhân vật IGN để kiểm tra ngay nhé!"}\n```',
      }),
    });
    assert.equal(ticketAssist.suggestedPriority, 'high');
    assert.equal(ticketAssist.missingInfo.length, 2);
    assert.ok(!ticketAssist.suggestedReply.includes('@everyone'));
    assert.equal(ticketAssist.modelUsed, 'MiniMax-M3.1-Flash');

    const closeRes = await summarizeClosedTicketWithAi({
      guildConfig: { aiAdminOnly: true, miniMaxModel: 'MiniMax-M3.1-Flash' },
      ticket: { ticketNum: 42, optionName: 'Báo lỗi nạp', clusterKey: 'skyblock' },
      messages: [{ authorName: 'SteveVN', isBot: false, content: 'Cảm ơn ad mình đã nhận được xu rồi ạ.' }],
      completionFn: async () => ({
        provider: 'minimax',
        modelUsed: 'MiniMax-M3.1-Flash',
        text: '{"closeSummary":"Đã hỗ trợ cộng xu MoMo cụm Skyblock cho SteveVN thành công."}',
      }),
    });
    assert.ok(closeRes.closeSummary.includes('Skyblock'));

    const botOnlyClose = await summarizeClosedTicketWithAi({
      guildConfig: { aiAdminOnly: true },
      ticket: { ticketNum: 43 },
      messages: [{ authorName: 'Bot', isBot: true, content: 'Welcome!' }],
      completionFn: async () => {
        throw new Error('Không nên gọi AI khi không có tin nhắn người chơi');
      },
    });
    assert.equal(botOnlyClose.closeSummary, '');

    const faqComposed = await composeFaqWithAi({
      guildConfig: { aiAdminOnly: true, miniMaxModel: 'MiniMax-M3.1-Flash' },
      topic: 'Hướng dẫn dùng lệnh /is home và tạo đảo mới trong Skyblock',
      category: 'Skyblock',
      completionFn: async () => ({
        provider: 'minimax',
        modelUsed: 'MiniMax-M3.1-Flash',
        text: '```json\n{"title":"Cách tạo đảo và về đảo trong Skyblock","category":"Skyblock","keywords":"skyblock, tao dao, is home, dao moi","content":"### 🏝️ Hướng dẫn Skyblock\\n• Dùng `/is create` để tạo đảo mới.\\n• Dùng `/is home` để dịch chuyển nhanh về đảo."}\n```',
      }),
    });
    assert.equal(faqComposed.category, 'Skyblock');
    assert.ok(faqComposed.keywords.includes('is home'));
    assert.equal(faqComposed.modelUsed, 'MiniMax-M3.1-Flash');

    const shortTriage = await triageCommunitySuggestionWithAi({
      type: 'BUG_REPORT',
      cluster: 'Skyblock',
      title: 'Ngắn',
      content: 'Lỗi nhỏ',
    });
    assert.equal(shortTriage, null);

    const longTriage = await triageCommunitySuggestionWithAi({
      guildConfig: { aiAdminOnly: true, miniMaxModel: 'MiniMax-M3.1-Flash' },
      type: 'BUG_REPORT',
      cluster: 'Skyblock',
      title: 'Bug nhân đôi vật phẩm tại chợ đen',
      content: 'Khi người chơi bấm mua vật phẩm cùng lúc với lúc hết hạn đấu giá tại /ah trong cụm Skyblock thì vật phẩm bị rơi ra hai lần.',
      completionFn: async () => ({
        provider: 'minimax',
        modelUsed: 'MiniMax-M3.1-Flash',
        text: '{"tag":"🚨 Cần kiểm tra sớm","summary":"Báo lỗi nghi ngờ dupe vật phẩm tại /ah cụm Skyblock khi hết giờ đấu giá."}',
      }),
    });
    assert.equal(longTriage.tag, '🚨 Cần kiểm tra sớm');
    assert.ok(longTriage.summary.includes('/ah'));
  } finally {
    process.env.MINIMAX_API_KEY = prevMinimax ?? '';
    process.env.OPENROUTER_API_KEY = prevOpenRouter ?? '';
    clearAiProviderCredentialCache();
  }
});

test('CommunityController: buildSuggestionEmbedPayload hiển thị Tóm tắt nhanh (AI) và giữ lại qua cache sau khi vote', () => {
  const suggestionId = 'sug-ai-test-1';
  setSuggestionAiTriage(suggestionId, {
    tag: '💡 Ý tưởng trải nghiệm',
    summary: 'Đề xuất thêm bảng xếp hạng câu cá theo tuần tại cụm Survival.',
  });

  const payloadAfterVote = buildSuggestionEmbedPayload({
    id: suggestionId,
    type: 'SUGGESTION',
    cluster: 'Survival',
    title: 'Thêm BXH Câu Cá Tuần',
    content: 'Nên có bảng top 10 người câu được cá hiếm mỗi tuần ở /spawn Survival.',
    upvotes: 12,
    downvotes: 1,
    status: 'PENDING',
    authorName: 'FisherPro',
    createdAt: new Date().toISOString(),
  });

  const aiField = payloadAfterVote.embeds[0].fields.find((f) => f.name.includes('Tóm tắt nhanh (AI)'));
  assert.ok(aiField, 'Embed góp ý phải hiển thị field Tóm tắt nhanh (AI)');
  assert.ok(aiField.value.includes('💡 Ý tưởng trải nghiệm'));
  assert.ok(aiField.value.includes('bảng xếp hạng câu cá'));
});

test('Discord UI & Commands: /ticket ai-assist và /faq AI Soạn FAQ tuân thủ giới hạn Discord', () => {
  const ticketJson = ticketCommandData.toJSON();
  const ticketSubs = ticketJson.options.map((o) => o.name);
  assert.ok(ticketSubs.includes('ai-assist'), '/ticket phải có subcommand ai-assist');
  const aiAssistSub = ticketJson.options.find((o) => o.name === 'ai-assist');
  assert.ok(aiAssistSub.description.length <= 100);

  const staffDraftPayload = buildStaffAiDraftPayload({
    ticket: { ticketNum: 99 },
    draftId: 'abc123456789',
    draft: {
      summary: 'Người chơi hỏi cách mở khóa rương bảo vệ.',
      missingInfo: ['Tọa độ rương'],
      suggestedPriority: 'normal',
      matchedKnowledge: 'FAQ Bảo vệ rương',
      suggestedReply: 'Bạn hãy thử gõ `/lock` và nhìn vào rương nhé!',
      modelUsed: 'MiniMax-M3.1-Flash',
    },
  });
  const staffButtonIds = staffDraftPayload.components[0].toJSON().components.map((b) => b.custom_id);
  assert.deepEqual(staffButtonIds, [
    'ticket_staff_ai_send:abc123456789',
    'ticket_staff_ai_edit:abc123456789',
    'ticket_staff_ai_note:abc123456789',
  ]);

  const faqJson = faqCommandData.toJSON();
  assert.deepEqual(faqJson.options.map((o) => o.name), ['xem', 'danh-sach', 'quan-ly']);

  const faqAdminView = buildFaqAdminPresentation({ items: [] });
  assert.ok(faqAdminView.components.length <= 5);
  const allFaqButtons = faqAdminView.components.flatMap((row) => row.toJSON().components.map((c) => c.custom_id));
  assert.ok(allFaqButtons.includes('faq_admin_ai_create'), '/faq quan-ly phải có nút faq_admin_ai_create');

  const faqAiModalJson = buildFaqAiModal().toJSON();
  assert.ok(faqAiModalJson.title.length <= 45, `Modal title quá dài: ${faqAiModalJson.title.length}`);
  for (const row of faqAiModalJson.components) {
    const input = row.components[0];
    assert.ok(input.label.length <= 45, `Modal input label quá dài: ${input.label.length}`);
  }
});
