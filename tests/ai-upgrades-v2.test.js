import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildChangelogBannerSvg,
  buildAiSummaryCardSvg,
  buildAnnouncementBannerSvg,
  renderAnnouncementBannerPng,
  resolveAnnouncementTheme,
} from '../src/bot/utils/changelog-banner.js';
import {
  clearLightAiCache,
  getLightAiMetrics,
  repairLikelyJsonString,
  extractBalancedJsonObject,
  requestLightAdminAiJson,
  resetLightAiMetrics,
} from '../src/intelligence/aiLightAssistService.js';
import { clearAiProviderCredentialCache } from '../src/intelligence/aiProvider.js';
import {
  askAdminCopilotWithAi,
  assistTicketForStaffWithAi,
  clearAdminCopilotHistory,
  getAdminCopilotHistory,
  rankTicketKnowledgeCandidates,
} from '../src/intelligence/aiAdminCopilotService.js';
import { buildAiMeetingMinutes } from '../src/intelligence/meetingVoiceAiService.js';
import {
  data as aiAdminCommandData,
  handleAiAdminInteraction,
} from '../src/bot/commands/ai-admin.js';
import { data as announceCommandData } from '../src/bot/commands/announce.js';
import { normalizeSmartConfig } from '../src/api/controllers/configController.js';
import { buildControlConfigPresentation } from '../src/bot/ui/control-presentation.js';
import { handleControlInteraction } from '../src/bot/handlers/controlInteractionHandler.js';

function assertModalFieldsValid(modal, label) {
  const json = typeof modal?.toJSON === 'function' ? modal.toJSON() : modal;
  assert.ok(json?.title && json.title.length <= 45, `${label}: modal title > 45`);
  assert.ok(Array.isArray(json.components) && json.components.length >= 1 && json.components.length <= 5, `${label}: bad rows`);
  for (const row of json.components) {
    for (const input of row.components || []) {
      assert.ok(input.label && input.label.length <= 45, `${label}: label > 45 (${input.label})`);
    }
  }
}

test('Image generator v4: renderAnnouncementBannerPng + 3-segment bar + 4-KPI summary card', async () => {
  assert.equal(resolveAnnouncementTheme('chuyen_nghiep'), 'amber');
  assert.equal(resolveAnnouncementTheme('hao_hung'), 'sunset');
  assert.equal(resolveAnnouncementTheme('khan_cap'), 'rose');
  assert.equal(resolveAnnouncementTheme('than_thien'), 'emerald');

  const clSvg = buildChangelogBannerSvg({
    version: 'v26.11.22',
    title: 'Cập Nhật Cụm',
    content: '- Thêm Boss Rồng\n- Tối ưu FPS\n- Sửa lỗi dupe',
  });
  assert.match(clSvg, /#FBBF24/);
  assert.match(clSvg, /#34D399/);
  assert.match(clSvg, /#FB7185/);
  assert.match(clSvg, /glowCrown/);

  const summarySvg = buildAiSummaryCardSvg({
    title: 'Báo Cáo Điều Hành',
    channelTag: '24 GIỜ QUA',
    keyPoints: ['Hiệu suất Ticket: Mở 10, đóng 9'],
    metrics: [
      { label: 'MỞ MỚI', value: '10' },
      { label: 'ĐÃ ĐÓNG', value: '09' },
      { label: 'ĐÁNH GIÁ', value: '4.9★' },
      { label: 'GÓP Ý CHỜ', value: '03' },
    ],
  });
  assert.match(summarySvg, /MỞ MỚI: 10/);
  assert.match(summarySvg, /GÓP Ý CHỜ: 03/);
  assert.match(summarySvg, /font-weight="700"[^>]*>Hiệu suất Ticket:<\/tspan>/);

  const annSvg = buildAnnouncementBannerSvg({
    title: 'Thông Báo Bảo Trì',
    content: 'Bảo trì nâng cấp định kỳ lúc 22:00.',
    cluster: 'Skyblock',
    tone: 'chuyen_nghiep',
  });
  assert.match(annSvg, /THÔNG BÁO CHÍNH THỨC/);
  assert.match(annSvg, /Skyblock/);

  const annPng = await renderAnnouncementBannerPng({
    title: 'Bảo Trì Hệ Thống',
    content: 'Dự kiến 15 phút.',
    tone: 'chuyen_nghiep',
  });
  assert.equal(annPng.width, 1200);
  assert.equal(annPng.height, 380);
  assert.equal(annPng.theme.key, 'amber');
  assert.deepEqual([...annPng.buffer.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test('aiLightAssistService: JSON auto-repair, TTL cache & telemetry metrics', async () => {
  const prevMinimax = process.env.MINIMAX_API_KEY;
  const prevOpenRouter = process.env.OPENROUTER_API_KEY;
  try {
    process.env.MINIMAX_API_KEY = 'sk-cp-test-minimax-key-0123456789abcdef';
    process.env.OPENROUTER_API_KEY = '';
    clearAiProviderCredentialCache();
    clearLightAiCache();
    resetLightAiMetrics();

    const repairedStr = repairLikelyJsonString('{"ok": true,\n"note": "dòng 1\ndòng 2",}');
    assert.deepEqual(JSON.parse(repairedStr), { ok: true, note: 'dòng 1\ndòng 2' });

    const rescued = extractBalancedJsonObject('Trả kết quả:\n```json\n{"ok":true,"note":"cứu hộ thành công",}\n```');
    assert.deepEqual(rescued, { ok: true, note: 'cứu hộ thành công' });

    let callCount = 0;
    const schema = {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'note'],
      properties: { ok: { type: 'boolean' }, note: { type: 'string' } },
    };

    const runCachedCall = () => requestLightAdminAiJson({
      guildConfig: { aiAdminOnly: true, miniMaxModel: 'MiniMax-M3.1-Flash' },
      purpose: 'admin-cache-test',
      instructions: 'Trả JSON',
      userContent: 'Ping cache',
      schema,
      cacheTtlMs: 30_000,
      completionFn: async () => {
        callCount += 1;
        return {
          text: '{"ok": true, "note": "cached\nvalue",}',
          provider: 'minimax',
          modelUsed: 'MiniMax-M3.1-Flash',
          latencyMs: 120,
        };
      },
    });

    const first = await runCachedCall();
    const second = await runCachedCall();
    assert.equal(callCount, 1);
    assert.equal(first.data.note, 'cached\nvalue');
    assert.equal(second.cached, true);

    const metrics = getLightAiMetrics();
    assert.equal(metrics.totalRequests, 2);
    assert.equal(metrics.cacheHits, 1);
    assert.ok(metrics.jsonRepairRescues >= 2);
    assert.equal(metrics.lastProvider, 'minimax');
  } finally {
    clearLightAiCache();
    process.env.MINIMAX_API_KEY = prevMinimax ?? '';
    process.env.OPENROUTER_API_KEY = prevOpenRouter ?? '';
    clearAiProviderCredentialCache();
  }
});

test('rankTicketKnowledgeCandidates: ưu tiên đúng FAQ / KB / Canned khớp với nội dung ticket', () => {
  const { knowledgeItems, cannedItems } = rankTicketKnowledgeCandidates({
    ticket: { optionName: 'Báo lỗi Nạp Thẻ', clusterKey: 'skyblock', formData: 'mất xu khi nạp card 50k' },
    messages: [{ isBot: false, content: 'Em nạp card Viettel 50k ở cụm Skyblock chưa thấy cộng xu' }],
    faqs: [
      { title: 'Hướng dẫn câu cá', category: 'Chung', keywords: 'cau ca, fishing', content: 'Ra hồ câu cá mỗi tối', views: 500 },
      { title: 'Lỗi chưa nhận Xu khi nạp thẻ', category: 'Nạp thẻ', keywords: 'nap card, mat xu, viettel', content: 'Chờ 5 phút hoặc gửi mã seri giao dịch', views: 20 },
    ],
    articles: [
      { title: 'Cách claim đảo Skyblock', category: 'Skyblock', clusterKeys: 'skyblock', keywords: 'dao, is create', summary: 'Gõ /is create', qualityScore: 0.9 },
    ],
    cannedList: [
      { shortcut: 'warp', title: 'Danh sách warp', category: 'Chung', content: 'Gõ /warp' },
      { shortcut: 'napthe', title: 'Kiểm tra giao dịch nạp thẻ', category: 'Nạp thẻ', content: 'Gửi seri thẻ + thời gian nạp để Staff đối soát' },
    ],
  });

  assert.equal(knowledgeItems[0].title, 'Lỗi chưa nhận Xu khi nạp thẻ');
  assert.equal(cannedItems[0].shortcut, 'napthe');
});

test('buildAiMeetingMinutes: chạy qua MiniMax-first aiLightAssistService & fallback sạch khi AI lỗi', async () => {
  const prevMinimax = process.env.MINIMAX_API_KEY;
  try {
    process.env.MINIMAX_API_KEY = 'sk-cp-test-minimax-key-0123456789abcdef';
    clearAiProviderCredentialCache();

    const okMinutes = await buildAiMeetingMinutes({
      meeting: { title: 'Họp Staff Tuần 4', scheduledAt: new Date().toISOString() },
      attendees: [{ discordId: '123456789012345678', discordName: 'ModA', status: 'ATTENDED', penaltyAmount: 0 }],
      segments: [{ speakerName: 'ModA', content: 'Chốt bảo trì cụm BoxPvP lúc 22h.' }],
      config: { aiAdminOnly: true, aiProvider: 'openrouter', miniMaxModel: 'MiniMax-M3.1-Flash' },
      completionFn: async ({ config }) => {
        assert.equal(config.aiProvider, 'minimax');
        return {
          text: '<think>ok</think>\n### 📌 1. Tổng quan & Điểm danh\nCó 1 staff.\n### 📋 4. Phân công công việc\n- <@123456789012345678> theo dõi bảo trì.',
          provider: 'minimax',
          modelUsed: 'MiniMax-M3.1-Flash',
        };
      },
    });
    assert.match(okMinutes, /123456789012345678/);
    assert.ok(!okMinutes.includes('<think>'));

    const fallbackMinutes = await buildAiMeetingMinutes({
      meeting: { title: 'Họp Khẩn' },
      attendees: [],
      segments: [],
      config: { aiAdminOnly: true },
      completionFn: async () => { throw new Error('Network error'); },
    });
    assert.match(fallbackMinutes, /### 📌 1\. Tổng quan & Điểm danh/);
  } finally {
    process.env.MINIMAX_API_KEY = prevMinimax ?? '';
    clearAiProviderCredentialCache();
  }
});

test('askAdminCopilotWithAi: lưu ngữ cảnh đa lượt theo Admin và cho phép xóa ngữ cảnh', async () => {
  const prevMinimax = process.env.MINIMAX_API_KEY;
  try {
    process.env.MINIMAX_API_KEY = 'sk-cp-test-minimax-key-0123456789abcdef';
    clearAiProviderCredentialCache();
    clearAdminCopilotHistory({ guildId: 'g-copilot', actorId: 'adm-1' });

    const seenPrompts = [];
    const mockCompletion = async ({ messages }) => {
      seenPrompts.push(messages[0].content);
      return {
        text: `Trả lời lượt ${seenPrompts.length}`,
        provider: 'minimax',
        modelUsed: 'MiniMax-M3.1-Flash',
      };
    };

    const r1 = await askAdminCopilotWithAi({
      question: 'Ticket SLA đang đặt bao nhiêu?',
      actorId: 'adm-1',
      guildId: 'g-copilot',
      guildConfig: { aiAdminOnly: true },
      completionFn: mockCompletion,
    });
    assert.equal(r1.turnCount, 1);

    const r2 = await askAdminCopilotWithAi({
      question: 'Còn hạn giải quyết thì sao?',
      actorId: 'adm-1',
      guildId: 'g-copilot',
      guildConfig: { aiAdminOnly: true },
      completionFn: mockCompletion,
    });
    assert.equal(r2.turnCount, 2);
    assert.match(seenPrompts[1], /LỊCH SỬ HỎI ĐÁP TRƯỚC ĐÓ/);
    assert.match(seenPrompts[1], /Ticket SLA đang đặt bao nhiêu/);
    assert.equal(getAdminCopilotHistory({ guildId: 'g-copilot', actorId: 'adm-1' }).length, 2);

    clearAdminCopilotHistory({ guildId: 'g-copilot', actorId: 'adm-1' });
    assert.equal(getAdminCopilotHistory({ guildId: 'g-copilot', actorId: 'adm-1' }).length, 0);
  } finally {
    process.env.MINIMAX_API_KEY = prevMinimax ?? '';
    clearAiProviderCredentialCache();
  }
});

test('Slash commands metadata & Control Center SLA Modal đạt chuẩn giới hạn Discord', async () => {
  const aiJson = aiAdminCommandData.toJSON();
  const subNames = aiJson.options.map((o) => o.name);
  assert.ok(subNames.includes('digest'));
  assert.ok(subNames.includes('ai-health'));
  assert.ok(subNames.includes('ask'));
  assert.ok(subNames.includes('summarize-chat'));
  assert.ok(subNames.includes('audit-conflict'));
  assert.ok(subNames.includes('server-security'));

  for (const sc of aiJson.options) {
    assert.ok(sc.description.length <= 100, `/ai-admin ${sc.name} desc > 100`);
  }
  const annJson = announceCommandData.toJSON();
  assert.ok(annJson.description.length <= 100);
  for (const sc of annJson.options) {
    assert.ok(sc.description.length <= 100);
  }

  let modalShown = null;
  await handleAiAdminInteraction({
    customId: 'ai_admin_ask_followup',
    guildId: '1390328557040828569',
    user: { id: '100' },
    memberPermissions: { has: () => true },
    isButton: () => true,
    async showModal(m) { modalShown = m; },
  });
  assertModalFieldsValid(modalShown, 'ai_admin_ask_modal');

  const cfgUi = buildControlConfigPresentation({
    config: {
      slaUrgentMinutes: 60,
      slaHighMinutes: 240,
      slaNormalMinutes: 720,
      slaResolutionMinutes: 4320,
      defaultAutoCloseHours: 48,
    },
  });
  assert.ok(cfgUi.components.length <= 5);
  assert.ok(JSON.stringify(cfgUi.embeds[0].toJSON()).includes('12 giờ'));

  let slaModal = null;
  const fakeApi = {
    get: async () => ({
      data: {
        data: {
          slaUrgentMinutes: 60,
          slaHighMinutes: 240,
          slaNormalMinutes: 720,
          slaResolutionMinutes: 4320,
          defaultAutoCloseHours: 48,
        },
      },
    }),
    put: async () => ({ data: { success: true } }),
  };
  await handleControlInteraction(
    {
      customId: 'control_config_edit_sla',
      guildId: '1390328557040828569',
      guild: { ownerId: '100' },
      user: { id: '100' },
      inGuild: () => true,
      isButton: () => true,
      async showModal(m) { slaModal = m; },
    },
    { clientApi: fakeApi },
  );
  assertModalFieldsValid(slaModal, 'control_modal_config_sla');

  const normalized = normalizeSmartConfig({
    slaUrgentMinutes: 60,
    slaHighMinutes: 240,
    slaNormalMinutes: 720,
    slaResolutionMinutes: 4320,
  });
  assert.equal(normalized.slaNormalMinutes, 720);
  assert.throws(() => normalizeSmartConfig({ slaUrgentMinutes: 1 }), /SLA Urgent/);
});
