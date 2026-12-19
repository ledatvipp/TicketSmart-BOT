import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits, ChannelType } from 'discord.js';
import {
  BANNER_THEMES,
  DEFAULT_BANNER_THEME_KEY,
  buildAiSummaryCardSvg,
  buildChangelogBannerSvg,
  cleanBannerTitle,
  extractChangelogVisualMeta,
  renderAiSummaryCardPng,
  renderChangelogBannerPng,
  resolveBannerTheme,
  wrapTextByPixelWidth,
} from '../src/bot/utils/changelog-banner.js';
import {
  clearStudioSessionsForTest,
  getStudioSession,
  resetAdminCacheForTest,
} from '../src/bot/services/changelogStudioService.js';
import { handleChangelogInteraction } from '../src/bot/handlers/changelogInteractionHandler.js';
import * as changelogCommand from '../src/bot/commands/changelog.js';

function createAdminContext() {
  const adminId = '100000000000000004';
  const adminMember = {
    id: adminId,
    displayName: 'LeDat',
    permissions: { has: (flag) => flag === PermissionFlagsBits.Administrator },
  };
  const channelsMap = new Map([
    ['200000000000000002', { id: '200000000000000002', name: 'update-log', type: ChannelType.GuildAnnouncement, rawPosition: 1 }],
  ]);
  const membersMap = new Map([[adminId, adminMember]]);
  const guild = {
    id: '1390328557040828569',
    ownerId: adminId,
    members: { cache: membersMap, async fetch(uid) { return membersMap.get(String(uid)) || null; } },
    channels: { cache: channelsMap, async fetch() { return channelsMap; } },
  };
  const client = {
    guilds: {
      cache: Object.assign(new Map([[guild.id, guild]]), { first: () => guild }),
    },
  };
  return { adminId, adminMember, guild, client };
}

test('Bảng màu Banner mặc định là Vàng Cam Hoàng Kim (amber) & hỗ trợ xoay vòng toàn bộ themes', () => {
  assert.equal(DEFAULT_BANNER_THEME_KEY, 'amber');
  assert.equal(BANNER_THEMES[0].key, 'amber');
  assert.equal(BANNER_THEMES[0].embedColor, '#F59E0B');
  assert.equal(resolveBannerTheme().key, 'amber');
  assert.equal(resolveBannerTheme(1).key, 'sunset');
  assert.equal(resolveBannerTheme('1').key, 'sunset');
  assert.equal(resolveBannerTheme('gold').key, 'gold');
  assert.equal(resolveBannerTheme('blue').key, 'blue');
});

test('cleanBannerTitle, wrapTextByPixelWidth & extractChangelogVisualMeta xử lý tiếng Việt chuẩn không cắt nửa từ', () => {
  const cleaned = cleanBannerTitle('Tổng Hợp Cập Nhật Các Cụm: BoxPvP, Skyblock & SMP — v26.11.18', 'v26.11.18');
  assert.equal(cleaned, 'Tổng Hợp Cập Nhật Các Cụm: BoxPvP, Skyblock & SMP');

  const wrapped = wrapTextByPixelWidth(
    'Bản cập nhật lớn đến từ 3 cụm máy chủ: Skyblock nhận Đền Ước Nguyện 7 Ngọc Rồng, nâng cấp hiển thị giáp và tối ưu toàn hệ thống.',
    640,
    16,
    2,
  );
  assert.equal(wrapped.length, 2);
  assert.ok(!wrapped[1].endsWith('nâ…'), 'Không được cắt nửa từ tiếng Việt');

  const meta = extractChangelogVisualMeta({
    content: [
      '### 🌐 Cụm: Skyblock',
      '• Thêm Đền Ước Nguyện 7 Ngọc Rồng.',
      '• Tối ưu hiển thị giáp Thần Khí.',
      '### 🌐 Cụm: SMP',
      '• Gỡ nút HOPPER nạp nhanh cho gọn.',
      '### 🌐 Cụm: BoxPvP',
      '• Sửa lỗi câu cá nhận nhầm Xu Free.',
    ].join('\n'),
  });
  assert.equal(meta.clusters.length, 3);
  assert.equal(meta.totalChanges, 4);
  assert.equal(meta.highlights.length, 3);
  assert.equal(meta.breakdown.feature, 1);
  assert.equal(meta.breakdown.improvement, 2);
  assert.equal(meta.breakdown.bugfix, 1);
  assert.equal(meta.highlightItems[0].kind, 'feature');
  assert.equal(meta.highlightItems[2].kind, 'bugfix');
});

test('renderChangelogBannerPng (1200x420) & renderAiSummaryCardPng (1200x620) sinh ảnh PNG Vàng Cam hợp lệ', async () => {
  const aiSvg = buildChangelogBannerSvg({
    version: 'v26.11.19',
    title: 'Cập Nhật Kinh Tế & Giao Dịch — v26.11.19',
    summary: 'Tối ưu cân bằng cửa hàng và đồng bộ vật phẩm toàn server.',
    content: '### 🌐 Cụm: Skyblock\n• Thêm vật phẩm mới\n### 🌐 Cụm: SMP\n• Sửa lỗi trade',
    clusters: ['Skyblock', 'SMP'],
    aiSynthesized: true,
  });
  assert.ok(aiSvg.includes('AI RELEASE SUMMARY'));
  assert.ok(aiSvg.includes('AI SUMMARY'));
  assert.ok(aiSvg.includes('#F97316'));

  const aiBanner = await renderChangelogBannerPng({
    version: 'v26.11.19',
    title: 'Cập Nhật Kinh Tế & Giao Dịch',
    summary: 'Tối ưu cân bằng cửa hàng toàn cụm.',
    clusters: ['Skyblock', 'SMP'],
    aiSynthesized: true,
  });
  assert.equal(aiBanner.width, 1200);
  assert.equal(aiBanner.height, 420);
  assert.equal(aiBanner.theme.key, 'amber');
  assert.equal(aiBanner.buffer.subarray(0, 4).toString('hex'), '89504e47');

  const summarySvg = buildAiSummaryCardSvg({
    title: 'Tóm Tắt Kênh — #chat-skyblock',
    summary: 'Người chơi trao đổi về boss mới và tỉ lệ rơi ngọc.',
    keyPoints: ['Thắc mắc cách vào phụ bản', 'Đề xuất tăng tỷ lệ rơi đồ hiếm'],
    metrics: [
      { label: 'TIN NHẮN', value: '30' },
      { label: 'ĐIỂM CHÍNH', value: '02' },
    ],
    recommendation: 'Bổ sung hướng dẫn vào /faq.',
    statusLabel: 'AN TOÀN',
    modelUsed: 'MiniMax-M3.1-Flash',
  });
  assert.ok(summarySvg.includes('TÓM TẮT TỔNG QUAN'));
  assert.ok(summarySvg.includes('CÁC ĐIỂM TRỌNG TÂM'));
  assert.ok(summarySvg.includes('#chat-skyblock'));
  assert.ok(summarySvg.includes('TIN NHẮN: 30'));
  assert.ok(summarySvg.includes('KHUYẾN NGHỊ'));
  assert.ok(summarySvg.includes('MiniMax-M3.1-Flash'));

  const card = await renderAiSummaryCardPng({
    title: 'Tóm Tắt Kênh #chat-skyblock',
    summary: 'Người chơi trao đổi tích cực về boss mới.',
    keyPoints: ['Không có toxic', 'Cộng đồng hỗ trợ tân thủ tốt'],
    recommendation: 'Tiếp tục duy trì.',
    statusLabel: 'AN TOÀN',
  });
  assert.equal(card.width, 1200);
  assert.equal(card.height, 620);
  assert.equal(card.theme.key, 'amber');
  assert.equal(card.buffer.subarray(0, 4).toString('hex'), '89504e47');
});

test('AutoBanner xoay vòng theme thật (amber -> sunset) & AI Summary tự tạo Banner Vàng Cam', async () => {
  clearStudioSessionsForTest();
  resetAdminCacheForTest();
  const { adminId, adminMember, guild, client } = createAdminContext();

  const drafts = [
    {
      id: 'd1',
      version: 'v26.11.19',
      title: '[Skyblock] Mở Đền Ước Nguyện',
      category: 'FEATURE',
      tags: JSON.stringify(['Cụm: Skyblock']),
      content: '- Thêm Đền Ước Nguyện 7 Ngọc Rồng',
      authorName: 'LeDat',
      status: 'DRAFT',
    },
  ];
  const fakeApi = {
    async get(url) {
      if (url.startsWith('/api/changelogs?status=DRAFT')) return { data: { success: true, data: drafts } };
      if (url.startsWith('/api/changelogs?status=PUBLISHED')) return { data: { success: true, data: [] } };
      return { data: { success: true, data: {} } };
    },
    async post(url) {
      if (url === '/api/changelogs/ai-summary') {
        return {
          data: {
            success: true,
            data: {
              version: 'v26.11.19',
              title: 'Nâng Cấp Đền Ước Nguyện Skyblock',
              summary: 'Bổ sung Đền Ước Nguyện 7 Ngọc cùng nhiều phần thưởng giá trị.',
              content: '### 🌐 Cụm: Skyblock\n• Thêm Đền Ước Nguyện 7 Ngọc Rồng\n• Tối ưu hiển thị giáp',
              modelUsed: 'MiniMax-M3.1-Flash',
            },
          },
        };
      }
      throw new Error(`Unexpected POST ${url}`);
    },
  };

  let studioPayload = null;
  await changelogCommand.execute(
    {
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: {
        getSubcommand: () => 'studio',
        getChannel: () => null,
        getAttachment: () => null,
        getString: () => null,
        getBoolean: () => false,
      },
      async deferReply() { this.deferred = true; },
      async editReply(p) { studioPayload = p; },
    },
    { clientApi: fakeApi },
  );

  const sessionId = studioPayload.components[2].components[0].data.custom_id.split(':')[1];
  const session = getStudioSession(sessionId);
  assert.equal(session.color, '#F59E0B');

  // Bấm AI Summary -> tự tạo banner Vàng Cam AI Summary
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_ai:${sessionId}`,
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferUpdate() {},
      async editReply(p) { studioPayload = p; },
    },
    { clientApi: fakeApi },
  );
  assert.equal(session.bannerAutoGenerated, true);
  assert.equal(session.bannerThemeName, 'Vàng Cam Hoàng Kim');
  assert.equal(studioPayload.files?.length, 1);
  assert.match(studioPayload.embeds[0].toJSON().fields[2].value, /Vàng Cam Hoàng Kim/);

  // Bấm Tự Tạo Banner lần nữa -> xoay sang Sunset (Cam Cháy Rực Lửa), không kẹt ở theme 0!
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_autobanner:${sessionId}`,
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferUpdate() {},
      async editReply(p) { studioPayload = p; },
    },
    { clientApi: fakeApi },
  );
  assert.equal(session.bannerThemeIndex, 1);
  assert.equal(session.bannerThemeName, 'Cam Cháy Rực Lửa');
  assert.equal(session.color, '#EA580C');

  // Sửa nội dung qua Modal Edit -> banner tự tạo phải tự cập nhật mới lại giữ nguyên themeIndex=1
  const imageBeforeEdit = session.imageFile;
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_modal_edit:${sessionId}`,
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => true,
      isFromMessage: () => true,
      fields: {
        getTextInputValue: (k) => ({
          studio_version: 'v26.11.20',
          studio_title: 'Cập Nhật Tiêu Đề Mới Sau Khi Sửa',
          studio_category: 'IMPROVEMENT',
          studio_summary: 'Tóm tắt mới đã được cập nhật.',
          studio_content: '### 🌐 Cụm: Skyblock\n• Thêm tính năng rèn trang bị siêu cấp',
        })[k] || '',
      },
      async deferUpdate() {},
      async editReply(p) { studioPayload = p; },
    },
    { clientApi: fakeApi },
  );
  assert.equal(session.bannerThemeIndex, 1);
  assert.equal(session.bannerAutoGenerated, true);
  assert.notEqual(session.imageFile, imageBeforeEdit);

  // Thử /changelog banner với kieu_anh = summary_card
  let cmdBannerReply = null;
  await changelogCommand.execute(
    {
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: {
        getSubcommand: () => 'banner',
        getString: (name) => ({
          tieu_de: 'Tổng Kết Cập Nhật Tuần',
          cum: 'Skyblock, SMP',
          phien_ban: 'v26.11.19',
          phan_loai: 'FEATURE',
          chu_de_mau: null,
          mo_ta: 'Thêm Đền Ước Nguyện; Tối ưu trade SMP',
          kieu_anh: 'summary_card',
        })[name] ?? null,
      },
      async deferReply() { this.deferred = true; },
      async editReply(p) { cmdBannerReply = p; },
    },
    { clientApi: fakeApi },
  );
  assert.equal(cmdBannerReply.files?.length, 1);
  assert.match(cmdBannerReply.embeds[0].toJSON().title, /Thẻ AI Summary 1200×620/);
  assert.equal(cmdBannerReply.embeds[0].toJSON().color, 0xF59E0B);
});
