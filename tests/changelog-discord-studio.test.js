import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { normalizeDiscordEmbedMarkdown } from '../src/lib/discord.js';
import { synthesizeBroadcastFallback } from '../src/intelligence/aiChangelogService.js';
import {
  verifyChangelogAdmin,
  composeClusterBroadcastDraft,
  formatChangelogSubheading,
  listBroadcastableChannels,
  resolveAttachmentBanner,
  sanitizeDiscordText,
  buildBotActorHeaders,
  parseFlexibleVietnamScheduleTime,
  extractScheduleMetaFromChangelog,
  getStudioSession,
  CA_CON_ROLE_ID,
  resetAdminCacheForTest,
  clearStudioSessionsForTest,
} from '../src/bot/services/changelogStudioService.js';
import { buildChangelogBannerSvg, renderChangelogBannerPng } from '../src/bot/utils/changelog-banner.js';
import { runChangelogSchedulerTick } from '../src/bot/jobs/changelogScheduler.js';
import { parseBotActor } from '../src/api/middleware/botAuth.js';
import {
  buildChangelogReminderPresentation,
  buildChangelogTestDmPayload,
  buildStudioPresentation,
  buildStudioPublishedPresentation,
  buildChangelogHistoryDetailPresentation,
  buildPublicUpdatesPresentation,
  buildPublicUpdateDetailPresentation,
} from '../src/bot/ui/changelog-presentation.js';
import { extractChangelogVisualMeta } from '../src/bot/utils/changelog-banner.js';
import {
  handleChangelogInteraction,
  buildRecordChangelogModal,
} from '../src/bot/handlers/changelogInteractionHandler.js';
import * as changelogCommand from '../src/bot/commands/changelog.js';
import * as updatesCommand from '../src/bot/commands/updates.js';

function createFakePermissions(allowFlags = []) {
  const set = new Set(allowFlags);
  return {
    has(flag) {
      return set.has(flag);
    },
  };
}

function createMockGuild({
  id = '1390328557040828569',
  ownerId = '900000000000000001',
  members = [],
  channels = [],
} = {}) {
  const membersMap = new Map(members.map((m) => [String(m.id), m]));
  const channelsMap = new Map(channels.map((c) => [String(c.id), c]));
  return {
    id,
    ownerId,
    members: {
      cache: membersMap,
      async fetch(userId) {
        return membersMap.get(String(userId)) || null;
      },
    },
    channels: {
      cache: channelsMap,
      async fetch() {
        return channelsMap;
      },
    },
  };
}

function createMockClient(guild) {
  const guildsMap = new Map(guild ? [[String(guild.id), guild]] : []);
  return {
    guilds: {
      cache: Object.assign(guildsMap, {
        first() {
          return guildsMap.values().next().value || null;
        },
      }),
    },
  };
}

function createFakeApiClient(initialDrafts = []) {
  const drafts = initialDrafts.map((d) => ({ ...d }));
  const calls = [];
  return {
    calls,
    drafts,
    async get(url, config) {
      calls.push({ method: 'GET', url, config });
      if (url.startsWith('/api/changelogs?status=DRAFT')) {
        return { data: { success: true, data: drafts.filter((d) => d.status === 'DRAFT') } };
      }
      if (url.startsWith('/api/changelogs?status=PUBLISHED')) {
        return {
          data: {
            success: true,
            data: [{ id: 'pub1', discordChannelId: '200000000000000002' }],
          },
        };
      }
      if (url.startsWith('/api/changelogs/schedule/config')) {
        return {
          data: {
            success: true,
            data: {
              id: 'global',
              intervalDays: 3,
              admins: [{ discordId: '100000000000000004', username: 'AdminDb' }],
            },
          },
        };
      }
      throw new Error(`Unexpected GET ${url}`);
    },
    async post(url, body, config) {
      calls.push({ method: 'POST', url, body, config });
      if (url === '/api/changelogs/ai-summary') {
        return {
          data: {
            success: true,
            data: {
              version: body.version || 'v26.11.14',
              title: 'Tổng Hợp Cập Nhật Skyblock & SMP',
              category: 'FEATURE',
              summary: 'Bản cập nhật lớn tối ưu cả 2 cụm Skyblock và SMP.',
              content:
                '### 🌐 Cụm: Skyblock\n• Thêm boss đảo và nhiệm vụ mới\n\n### 🌐 Cụm: SMP\n• Fix lỗi trùng lặp vật phẩm giao dịch',
              modelUsed: 'openrouter/test',
              sourceIds: body.ids || [],
            },
          },
        };
      }
      if (url === '/api/changelogs/broadcast') {
        const ids = Array.isArray(body.sourceIds) ? body.sourceIds : [];
        for (const d of drafts) {
          if (ids.includes(d.id)) d.status = 'ARCHIVED';
        }
        return {
          data: {
            success: true,
            discordMessageId: '888888888888888888',
            bannerUrl: body.bannerUrl || (body.imageFile ? 'https://cdn.example/banner.png' : null),
            data: {
              id: 'pub_new_01',
              version: body.version,
              title: body.title,
              category: body.category,
              content: body.content,
              discordChannelId: body.discordChannelId,
              discordMessageId: '888888888888888888',
              status: 'PUBLISHED',
            },
          },
        };
      }
      if (url === '/api/changelogs/bot/record') {
        const created = {
          id: `draft_${drafts.length + 1}`,
          version: body.version,
          title: `[${body.cluster}] ${body.title}`,
          category: body.category,
          tags: JSON.stringify([`Cụm: ${body.cluster}`]),
          rawNotes: body.rawNotes,
          content: `### 🌐 Cụm: ${body.cluster} — ${body.title}\n${body.content}`,
          authorId: body.authorId,
          authorName: body.authorName,
          status: 'DRAFT',
        };
        drafts.push(created);
        return { data: { success: true, patched: false, data: created } };
      }
      if (url === '/api/changelogs/schedule/remind-now') {
        return {
          data: {
            success: true,
            dmSummary: {
              totalTargets: 2,
              sentCount: 2,
              failedCount: 0,
              results: [
                { discordId: '100000000000000004', username: 'AdminA', ok: true },
                { discordId: '100000000000000005', username: 'AdminB', ok: true },
              ],
            },
          },
        };
      }
      throw new Error(`Unexpected POST ${url}`);
    },
    async delete(url, config) {
      calls.push({ method: 'DELETE', url, config });
      const id = url.split('/').pop();
      const idx = drafts.findIndex((d) => d.id === id);
      if (idx >= 0) drafts.splice(idx, 1);
      return { data: { success: true } };
    },
  };
}

function createSampleDrafts() {
  return [
    {
      id: 'draft_skyblock',
      version: 'v2.0.2',
      title: '[Skyblock] Cập nhật mới',
      category: 'FEATURE',
      tags: JSON.stringify(['Cụm: Skyblock']),
      rawNotes: '- Thêm boss đảo chính\n- Tăng tỉ lệ rớt ngọc',
      content: '### 🌐 Cụm: Skyblock — Cập nhật mới\n- Thêm boss đảo chính\n- Tăng tỉ lệ rớt ngọc',
      authorId: '100000000000000004',
      authorName: 'LeDat',
      status: 'DRAFT',
    },
    {
      id: 'draft_smp',
      version: 'v6.0.2',
      title: '[SMP] Fix lỗi nhỏ',
      category: 'BUGFIX',
      tags: JSON.stringify(['Cụm: SMP']),
      rawNotes: '- Sửa lỗi giao dịch mất đồ',
      content: '### 🌐 Cụm: SMP — Fix lỗi nhỏ\n- Sửa lỗi giao dịch mất đồ',
      authorId: '100000000000000004',
      authorName: 'LeDat',
      status: 'DRAFT',
    },
  ];
}

function assertAllModalLabelsValid(modalBuilder) {
  const json = modalBuilder.toJSON();
  for (const row of json.components || []) {
    for (const comp of row.components || []) {
      assert.ok(comp.label && comp.label.length >= 1 && comp.label.length <= 45, `Label vượt 45 ký tự: "${comp.label}"`);
    }
  }
}

beforeEach(() => {
  resetAdminCacheForTest();
  clearStudioSessionsForTest();
});

test('Phân quyền verifyChangelogAdmin chặn user thường cả trong Guild lẫn trong DM', async () => {
  const adminId = '100000000000000004';
  const strangerId = '999999999999999999';

  const guild = createMockGuild({
    members: [
      { id: adminId, permissions: createFakePermissions([PermissionFlagsBits.ManageGuild]) },
      { id: strangerId, permissions: createFakePermissions([]) },
    ],
  });
  const client = createMockClient(guild);
  const fakeApi = createFakeApiClient();

  assert.equal(
    await verifyChangelogAdmin(
      {
        user: { id: strangerId },
        guildId: guild.id,
        guild,
        member: guild.members.cache.get(strangerId),
        client,
        inGuild: () => true,
      },
      { clientApi: fakeApi },
    ),
    false,
  );

  assert.equal(
    await verifyChangelogAdmin(
      {
        user: { id: adminId },
        guildId: guild.id,
        guild,
        member: guild.members.cache.get(adminId),
        client,
        inGuild: () => true,
      },
      { clientApi: fakeApi },
    ),
    true,
  );

  // Kiểm tra trong DM: stranger bị từ chối, Admin được phép
  assert.equal(
    await verifyChangelogAdmin(
      {
        user: { id: strangerId },
        guildId: null,
        client,
        inGuild: () => false,
      },
      { clientApi: fakeApi },
    ),
    false,
  );

  assert.equal(
    await verifyChangelogAdmin(
      {
        user: { id: adminId },
        guildId: null,
        client,
        inGuild: () => false,
      },
      { clientApi: fakeApi },
    ),
    true,
  );
});

test('Gom cụm composeClusterBroadcastDraft và synthesizeBroadcastFallback tách rõ Cụm & Phiên bản', () => {
  const drafts = createSampleDrafts();
  const composed = composeClusterBroadcastDraft(drafts);

  assert.match(composed.title, /Skyblock/);
  assert.match(composed.title, /SMP/);
  assert.match(composed.content, /### 🌐 Cụm: Skyblock/);
  assert.match(composed.content, /### 🌐 Cụm: SMP/);
  assert.match(composed.content, /\(v2\.0\.2\)/);
  assert.match(composed.content, /\(v6\.0\.2\)/);

  const fallback = synthesizeBroadcastFallback({ items: drafts });
  assert.match(fallback.content, /\*\*\[Cụm Skyblock · v2\.0\.2\]\*\*/);
  assert.match(fallback.content, /\*\*\[Cụm SMP · v6\.0\.2\]\*\*/);
});

test('listBroadcastableChannels ưu tiên kênh thông báo/changelog và giới hạn tối đa 25 kênh', async () => {
  const channels = [];
  for (let i = 1; i <= 30; i += 1) {
    channels.push({
      id: `3000000000000000${String(i).padStart(2, '0')}`,
      name: i === 28 ? 'cap-nhat-changelog' : `general-${i}`,
      type: ChannelType.GuildText,
      rawPosition: i,
    });
  }
  const guild = createMockGuild({ channels });
  const client = createMockClient(guild);

  const listed = await listBroadcastableChannels(client);
  assert.equal(listed.length, 25);
  assert.equal(listed[0].name, 'cap-nhat-changelog');
});

test('resolveAttachmentBanner xác thực kích thước & định dạng và chuyển sang Data URL', async () => {
  const bytes = Buffer.from('fake-png-bytes');
  const resolved = await resolveAttachmentBanner(
    {
      url: 'https://cdn.discordapp.com/attachments/1/2/banner.png',
      name: 'banner.png',
      contentType: 'image/png',
      size: bytes.length,
    },
    {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async arrayBuffer() {
          return bytes;
        },
      }),
    },
  );

  assert.equal(resolved.fileName, 'banner.png');
  assert.ok(resolved.imageFile.startsWith('data:image/png;base64,'));

  await assert.rejects(
    () =>
      resolveAttachmentBanner({
        url: 'https://cdn.discordapp.com/attachments/1/2/script.exe',
        name: 'script.exe',
        contentType: 'application/octet-stream',
        size: 128,
      }),
    /PNG, JPG, WEBP hoặc GIF/,
  );
});

test('buildChangelogReminderPresentation & buildStudioPresentation đáp ứng giới hạn Discord UI', () => {
  const reminder = buildChangelogReminderPresentation({ intervalDays: 3 });
  assert.equal(reminder.components[0].components.length, 2);
  assert.equal(reminder.components[0].components[1].data.custom_id, 'changelog_studio_open');

  const bigContent = Array.from({ length: 120 }, (_, i) => `- Dòng thay đổi chi tiết số ${i + 1} cho toàn bộ cụm máy chủ`).join('\n');
  const presentation = buildStudioPresentation(
    {
      id: 'abcd1234',
      drafts: createSampleDrafts(),
      selectedIds: ['draft_skyblock', 'draft_smp'],
      version: 'v26.11.14',
      title: 'Cập nhật siêu lớn',
      category: 'FEATURE',
      summary: 'Tóm tắt gọn.',
      content: bigContent,
      discordChannelId: '200000000000000002',
      mentionText: '@everyone',
      bannerUrl: 'https://example.com/banner.png',
    },
    {
      channels: [
        { id: '200000000000000002', name: 'thông-báo-cập-nhật', type: ChannelType.GuildAnnouncement, isAnnouncement: true },
        { id: '200000000000000003', name: 'chat-chung', type: ChannelType.GuildText, isAnnouncement: false },
      ],
      editorName: 'LeDat',
    },
  );

  const totalEmbedChars = presentation.embeds.reduce((acc, e) => {
    const j = e.toJSON();
    return (
      acc +
      (j.title?.length || 0) +
      (j.description?.length || 0) +
      (j.footer?.text?.length || 0) +
      (j.fields || []).reduce((fAcc, f) => fAcc + f.name.length + f.value.length, 0)
    );
  }, 0);
  assert.ok(totalEmbedChars < 5500, `Tổng ký tự embed (${totalEmbedChars}) phải < 5500`);
  assert.equal(presentation.components.length, 5);

  const published = buildStudioPublishedPresentation({
    record: { version: 'v26.11.14', title: 'Test Broadcast' },
    discordChannelId: '200000000000000002',
    discordMessageId: '888888888888888888',
    guildId: '1390328557040828569',
    archivedCount: 2,
  });
  assert.match(published.components[0].components[0].data.url, /discord\.com\/channels\/1390328557040828569/);
});

test('E2E Studio Workflow: /changelog studio -> chọn nháp/kênh -> AI Summary -> Modal Edit & Media -> Broadcast', async () => {
  const adminId = '100000000000000004';
  const adminMember = {
    id: adminId,
    displayName: 'LeDat',
    permissions: createFakePermissions([PermissionFlagsBits.Administrator]),
  };
  const guild = createMockGuild({
    members: [adminMember],
    channels: [
      { id: '200000000000000002', name: 'thong-bao-update', type: ChannelType.GuildAnnouncement, rawPosition: 1 },
      { id: '200000000000000003', name: 'changelog-dev', type: ChannelType.GuildText, rawPosition: 2 },
    ],
  });
  const client = createMockClient(guild);
  const fakeApi = createFakeApiClient(createSampleDrafts());

  // 1. Chạy /changelog studio
  let latestReplyPayload = null;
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
        getString: () => '@everyone',
        getBoolean: () => false,
      },
      async deferReply() {
        this.deferred = true;
      },
      async editReply(payload) {
        latestReplyPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );

  assert.ok(latestReplyPayload, 'Phải render Studio presentation');
  const aiCustomId = latestReplyPayload.components[2].components[0].data.custom_id;
  const sessionId = aiCustomId.split(':')[1];

  // 2. Chọn chỉ 1 nháp qua StringSelectMenu
  let updatedPayload = null;
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_drafts:${sessionId}`,
      values: ['draft_skyblock'],
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isStringSelectMenu: () => true,
      isButton: () => false,
      isModalSubmit: () => false,
      async update(payload) {
        updatedPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );
  assert.match(updatedPayload.embeds[0].toJSON().fields[0].value, /\*\*1\/2\*\* bản nháp/);

  // 3. Đổi kênh đích qua StringSelectMenu
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_channel:${sessionId}`,
      values: ['200000000000000003'],
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isStringSelectMenu: () => true,
      isButton: () => false,
      isModalSubmit: () => false,
      async update(payload) {
        updatedPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );
  assert.match(updatedPayload.embeds[0].toJSON().fields[1].value, /200000000000000003/);

  // 4. Chọn lại cả 2 nháp rồi nhấn ✨ AI Summary
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_drafts:${sessionId}`,
      values: ['draft_skyblock', 'draft_smp'],
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isStringSelectMenu: () => true,
      isButton: () => false,
      isModalSubmit: () => false,
      async update(payload) {
        updatedPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );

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
      async editReply(payload) {
        updatedPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );
  assert.match(updatedPayload.embeds[1].toJSON().title, /Tổng Hợp Cập Nhật Skyblock & SMP/);
  assert.match(updatedPayload.embeds[0].toJSON().fields[3].value, /AI Summary/);

  // 4b. Mở & submit Modal Edit nội dung thủ công + kiểm tra nút Gom lại theo Cụm
  let editModal = null;
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_edit:${sessionId}`,
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async showModal(modal) {
        editModal = modal;
      },
    },
    { clientApi: fakeApi },
  );
  assertAllModalLabelsValid(editModal);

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
        getTextInputValue(key) {
          return {
            studio_version: 'v7.8.0',
            studio_title: 'Tiêu Đề Đã Sửa Thủ Công',
            studio_category: 'IMPROVEMENT',
            studio_summary: 'Tóm tắt mới sau chỉnh sửa',
            studio_content: '### 🌐 Cụm: Skyblock\n• Thay đổi đã chỉnh sửa',
          }[key] || '';
        },
      },
      async deferUpdate() {},
      async editReply(payload) {
        updatedPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );
  assert.match(updatedPayload.embeds[1].toJSON().title, /\[v7\.8\.0\] Tiêu Đề Đã Sửa Thủ Công/);

  // Test nút 🔄 Gom theo Cụm rồi chạy lại ✨ AI Summary
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_regroup:${sessionId}`,
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async update(payload) {
        updatedPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );
  assert.match(updatedPayload.embeds[1].toJSON().description, /### 🌐 Cụm: Skyblock/);
  assert.match(updatedPayload.embeds[1].toJSON().description, /### 🌐 Cụm: SMP/);

  // 5. Mở & submit Modal Media (gắn Banner URL + đổi Ping + đổi màu)
  let shownModal = null;
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_media:${sessionId}`,
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async showModal(modal) {
        shownModal = modal;
      },
    },
    { clientApi: fakeApi },
  );
  assertAllModalLabelsValid(shownModal);

  await handleChangelogInteraction(
    {
      customId: `changelog_studio_modal_media:${sessionId}`,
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
        getTextInputValue(key) {
          return {
            studio_banner: 'https://cdn.example/new-banner.png',
            studio_mention: '@here',
            studio_color: '#30D158',
            studio_channel_id: '200000000000000002',
          }[key] || '';
        },
      },
      async deferUpdate() {},
      async editReply(payload) {
        updatedPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );
  assert.equal(updatedPayload.embeds[1].toJSON().image?.url, 'https://cdn.example/new-banner.png');

  // 6. Phát thông báo Broadcast!
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_publish:${sessionId}`,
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
      async editReply(payload) {
        updatedPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );

  assert.match(updatedPayload.embeds[0].toJSON().title, /ĐÃ PHÁT THÔNG BÁO CHANGELOG/);
  assert.equal(fakeApi.drafts.filter((d) => d.status === 'ARCHIVED').length, 2);

  const broadcastCall = fakeApi.calls.find((c) => c.url === '/api/changelogs/broadcast');
  assert.ok(broadcastCall);
  assert.equal(broadcastCall.body.mentionText, '@here');
  assert.equal(broadcastCall.body.discordChannelId, '200000000000000002');
  const actorHeader = JSON.parse(broadcastCall.config.headers['X-Bot-Actor']);
  assert.equal(actorHeader.discordId, adminId);
});

test('Nút Xóa nháp, Modal ghi nháp đính kèm action row và lệnh /changelog nhap + nhac-admin hoạt động đúng', async () => {
  assertAllModalLabelsValid(buildRecordChangelogModal({ defaultCategory: 'FEATURE', defaultCluster: 'Skyblock' }));

  const adminId = '100000000000000004';
  const adminMember = {
    id: adminId,
    displayName: 'LeDat',
    permissions: createFakePermissions([PermissionFlagsBits.Administrator]),
  };
  const guild = createMockGuild({
    members: [adminMember],
    channels: [{ id: '200000000000000002', name: 'changelog', type: ChannelType.GuildText, rawPosition: 1 }],
  });
  const client = createMockClient(guild);
  const fakeApi = createFakeApiClient(createSampleDrafts());

  // Submit modal ghi nháp -> kiểm tra message có sẵn 3 nút Studio
  let modalReply = null;
  await handleChangelogInteraction(
    {
      customId: 'changelog_submit_modal:FEATURE',
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => true,
      fields: {
        getTextInputValue(key) {
          return {
            changelog_cluster: 'OneBlock',
            changelog_version: 'v3.1.0',
            changelog_title: 'Mở mùa giải mới',
            changelog_category: 'FEATURE',
            changelog_notes: '- Reset đảo toàn server\n- Thêm phase Nether',
          }[key] || '';
        },
      },
      async deferReply() {},
      async editReply(payload) {
        modalReply = payload;
      },
    },
    { clientApi: fakeApi },
  );

  assert.equal(modalReply.components[0].components.length, 3);
  assert.equal(modalReply.components[0].components[0].data.custom_id, 'changelog_studio_open');
  assert.equal(modalReply.components[0].components[1].data.custom_id, 'changelog_studio_open_ai');

  // Test /changelog nhap
  let draftsReply = null;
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
      options: { getSubcommand: () => 'nhap' },
      async deferReply() {
        this.deferred = true;
      },
      async editReply(payload) {
        draftsReply = payload;
      },
    },
    { clientApi: fakeApi },
  );
  assert.match(draftsReply.embeds[0].toJSON().title, /BẢN NHÁP CHANGELOG ĐANG CHỜ PHÁT \(3\)/);

  // Test /changelog nhac-admin
  let remindReply = null;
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
        getSubcommand: () => 'nhac-admin',
        getUser: () => null,
      },
      async deferReply() {
        this.deferred = true;
      },
      async editReply(payload) {
        remindReply = payload;
      },
    },
    { clientApi: fakeApi },
  );
  assert.match(remindReply.embeds[0].toJSON().description, /2\/2/);

  // Test mở Studio trong DM (inGuild = false) và xóa bản nháp đã chọn (changelog_studio_delete)
  let dmStudioPayload = null;
  await handleChangelogInteraction(
    {
      customId: 'changelog_studio_open',
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      guildId: null,
      guild: null,
      client,
      inGuild: () => false,
      deferred: false,
      replied: false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferReply(opts) {
        assert.equal(opts?.ephemeral, undefined, 'DM deferReply không nên truyền ephemeral');
        this.deferred = true;
      },
      async editReply(payload) {
        dmStudioPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );

  assert.equal(fakeApi.drafts.length, 3);
  const dmSessionId = dmStudioPayload.components[2].components[0].data.custom_id.split(':')[1];
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_delete:${dmSessionId}`,
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      guildId: null,
      guild: null,
      client,
      inGuild: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferUpdate() {},
      async editReply(payload) {
        dmStudioPayload = payload;
      },
    },
    { clientApi: fakeApi },
  );
  assert.equal(fakeApi.drafts.length, 0, 'Xóa toàn bộ nháp đang chọn thành công');
});

test('Discord HTTP 500 regression: multi-default drafts, lone UTF-16 surrogates, non-ASCII HTTP header & Small-Caps channel matching', async () => {
  clearStudioSessionsForTest();

  // 1. sanitizeDiscordText strips control chars and never breaks surrogate pairs when slicing emojis
  const emojiText = '\x00\x07' + '🚀🛠️🚨'.repeat(25);
  const sliced = sanitizeDiscordText(emojiText, 25);
  assert.ok(!/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(sliced), 'Không được còn control character');
  assert.ok(
    !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(sliced),
    'Cắt chuỗi Emoji không được tạo lone UTF-16 surrogate'
  );
  assert.ok(sliced.length <= 25, 'Độ dài UTF-16 không vượt quá maxLen');

  // 2. buildBotActorHeaders produces 100% pure US-ASCII header and parseBotActor decodes Vietnamese + Emoji identically
  const headers = buildBotActorHeaders({
    id: '757748633444548659',
    username: 'Đạt Nguyễn 🚀',
    globalName: 'Mèo Ú ✨',
  });
  assert.match(headers['X-Bot-Actor'], /^[\x20-\x7E]+$/, 'X-Bot-Actor chỉ được phép chứa US-ASCII an toàn cho HTTP');
  const decodedActor = parseBotActor({ headers: { 'x-bot-actor': headers['X-Bot-Actor'] } });
  assert.equal(decodedActor?.discordId, '757748633444548659');
  assert.equal(decodedActor?.username, 'Mèo Ú ✨');

  // 3. listBroadcastableChannels ranks IS7MC Small-Caps channels above unrelated channels
  const smallCapsGuild = createMockGuild({
    channels: [
      { id: '300000000000000001', name: 'general-chat', type: ChannelType.GuildText, position: 0 },
      { id: '1390328557539950741', name: '┃📌┃ᴜᴘᴅᴀᴛᴇ﹒ʟᴏɢ', type: ChannelType.GuildText, position: 1 },
      { id: '1390332656390115439', name: '┃📣┃ᴛʜᴏ̂ɴɢ﹒ʙᴀ́ᴏ', type: ChannelType.GuildAnnouncement, position: 2 },
    ],
  });
  const rankedChannels = await listBroadcastableChannels({
    guilds: { cache: new Map([[smallCapsGuild.id, smallCapsGuild]]), first: () => smallCapsGuild },
  });
  assert.notEqual(rankedChannels[0].id, '300000000000000001', 'Kênh general-chat không được đứng đầu');
  assert.ok(
    rankedChannels.slice(0, 2).some((c) => c.id === '1390332656390115439'),
    'Kênh ┃📣┃ᴛʜᴏ̂ɴɢ﹒ʙᴀ́ᴏ phải được nhận diện'
  );
  assert.ok(
    rankedChannels.slice(0, 2).some((c) => c.id === '1390328557539950741'),
    'Kênh ┃📌┃ᴜᴘᴅᴀᴛᴇ﹒ʟᴏɢ phải được nhận diện'
  );

  // 4. buildStudioPresentation with 25 drafts (multi-selected + emojis) has 0 default:true options on drafts select menu
  const twentyFiveDrafts = Array.from({ length: 25 }, (_, i) => ({
    id: `draft_${i + 1}`,
    version: `v26.11.${10 + i}`,
    title: `🚀 Bản nháp thứ ${i + 1} — 🛠️ Fix \x07`,
    content: `- Dòng cập nhật ${i + 1}`,
    status: 'DRAFT',
    category: 'FEATURE',
    authorName: 'Đạt Nguyễn',
    tags: JSON.stringify([`Cụm: Skyblock`]),
  }));

  const presentation = buildStudioPresentation(
    {
      id: 'sess_25_test',
      ownerId: '757748633444548659',
      drafts: twentyFiveDrafts,
      selectedIds: twentyFiveDrafts.map((d) => d.id),
      channelId: '1390332656390115439',
      version: 'v26.11.14',
      title: 'Tổng hợp 25 bản nháp',
      content: '- Nội dung gộp',
      category: 'FEATURE',
      mentionMode: 'none',
      createThread: false,
      autoCrosspost: true,
    },
    { channels: rankedChannels, editorName: 'Đạt Nguyễn 🚀' }
  );

  const draftsSelect = presentation.components[0].components[0].toJSON();
  assert.equal(draftsSelect.options.length, 25);
  const draftDefaultCount = draftsSelect.options.filter((o) => o.default === true).length;
  assert.equal(
    draftDefaultCount,
    0,
    'StringSelectMenu 1-value (changelog_studio_drafts) tuyệt đối không được set default:true nhiều option'
  );

  const channelSelect = presentation.components[1].components[0].toJSON();
  const channelDefaultCount = channelSelect.options.filter((o) => o.default === true).length;
  assert.ok(channelDefaultCount <= 1, 'changelog_studio_channel tối đa 1 option default:true');
});

test('Changelog v2: Slash Schema (8 subcommands), Autocomplete, /changelog nhanh, Thread toggle, Test DM, /changelog sua Live Edit, /changelog lich-su & lich-nhac', async () => {
  resetAdminCacheForTest();
  clearStudioSessionsForTest();

  // 1. Validate Discord SlashCommandBuilder schema constraints
  const cmdJson = changelogCommand.data.toJSON();
  assert.equal(cmdJson.name, 'changelog');
  const subNames = cmdJson.options.map((o) => o.name);
  for (const expectedSub of ['studio', 'ghi', 'nhanh', 'sua', 'lich-su', 'lich-nhac', 'nhap', 'nhac-admin']) {
    assert.ok(subNames.includes(expectedSub), `Phải có subcommand /changelog ${expectedSub}`);
  }
  assert.ok(cmdJson.description.length <= 100);
  for (const sub of cmdJson.options) {
    assert.ok(sub.description.length <= 100, `Mô tả subcommand ${sub.name} <= 100 ký tự`);
    let seenOptional = false;
    for (const opt of sub.options || []) {
      assert.ok(opt.description.length <= 100, `Mô tả option ${sub.name}.${opt.name} <= 100 ký tự`);
      if (opt.required) {
        assert.equal(seenOptional, false, `Option bắt buộc ${sub.name}.${opt.name} phải đứng trước option tùy chọn`);
      } else {
        seenOptional = true;
      }
    }
  }

  // 2. Build Stateful v2 Fake API
  const items = [
    {
      id: 'chg_draft_1',
      version: 'v26.11.14',
      title: '[Cụm: Skyblock] Cập nhật đảo mới',
      content: '- Thêm đảo băng',
      rawNotes: '- Thêm đảo băng',
      status: 'DRAFT',
      category: 'FEATURE',
      authorName: 'LeDat',
      tags: JSON.stringify(['Cụm: Skyblock']),
      updatedAt: new Date().toISOString(),
    },
    {
      id: 'chg_pub_1',
      version: 'v26.11.12',
      title: 'Bản cập nhật SMP lớn',
      content: '- Cân bằng PvP Arena',
      rawNotes: '- Cân bằng PvP Arena',
      status: 'PUBLISHED',
      category: 'BALANCE',
      authorName: 'LeDat',
      discordChannelId: '1390328557539950741',
      discordMessageId: '777777777777777777',
      tags: JSON.stringify(['Cụm: SMP']),
      publishedAt: new Date().toISOString(),
    },
    {
      id: 'chg_arch_1',
      version: 'v26.11.01',
      title: 'Bản tin cũ đã lưu trữ',
      content: '- Nội dung cũ',
      rawNotes: '- Nội dung cũ',
      status: 'ARCHIVED',
      category: 'BUGFIX',
      authorName: 'LeDat',
      tags: JSON.stringify(['Cụm: Tu tiên']),
      updatedAt: new Date().toISOString(),
    },
  ];
  const schedule = {
    id: 'global',
    enabled: true,
    intervalDays: 3,
    channelId: null,
    lastRemindedAt: null,
    nextReminderAt: new Date(Date.now() + 3 * 86400_000).toISOString(),
    admins: [{ discordId: '100000000000000001', username: 'LeDat' }],
  };
  const apiCalls = [];
  const fakeApi = {
    async get(url) {
      apiCalls.push({ method: 'GET', url });
      if (url.startsWith('/api/clusters')) {
        return { data: { success: true, data: [{ name: 'Skyblock' }, { name: 'SMP' }, { name: 'Tu tiên' }] } };
      }
      if (url.startsWith('/api/changelogs/schedule/config')) {
        return { data: { success: true, data: { ...schedule } } };
      }
      if (url.startsWith('/api/changelogs?')) {
        const qs = new URLSearchParams(url.split('?')[1] || '');
        const status = qs.get('status');
        const page = Math.max(1, Number(qs.get('page') || 1));
        const limit = Math.max(1, Number(qs.get('limit') || 8));
        const filtered = status ? items.filter((i) => i.status === status) : [...items];
        const sliced = filtered.slice((page - 1) * limit, page * limit);
        return {
          data: {
            success: true,
            data: sliced,
            pagination: {
              page,
              limit,
              total: filtered.length,
              totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
            },
          },
        };
      }
      if (url.startsWith('/api/changelogs/')) {
        const id = decodeURIComponent(url.replace('/api/changelogs/', '').split('?')[0]);
        const found = items.find((i) => i.id === id) || null;
        return { data: { success: true, data: found } };
      }
      throw new Error(`Unexpected GET ${url}`);
    },
    async post(url, body) {
      apiCalls.push({ method: 'POST', url, body });
      if (url === '/api/changelogs/bot/record') {
        const created = {
          id: `chg_quick_${items.length + 1}`,
          version: body.version,
          title: body.title,
          content: body.rawNotes || body.content,
          rawNotes: body.rawNotes || body.content,
          status: 'DRAFT',
          category: body.category || 'FEATURE',
          authorName: 'LeDat',
          tags: JSON.stringify(body.tags || []),
        };
        items.unshift(created);
        return { data: { success: true, mode: 'created', data: created } };
      }
      if (url === '/api/changelogs/broadcast') {
        const target = body.changelogId ? items.find((i) => i.id === body.changelogId) : null;
        const pub = target || { id: 'chg_broadcast_new' };
        pub.status = 'PUBLISHED';
        pub.title = body.title;
        pub.content = body.content;
        pub.discordChannelId = body.discordChannelId;
        pub.discordMessageId = pub.discordMessageId || '999999999999999999';
        return {
          data: {
            success: true,
            discordMessageId: pub.discordMessageId,
            editMode: Boolean(body.editExistingMessage),
            data: pub,
          },
        };
      }
      if (url === '/api/changelogs/schedule/remind-now') {
        return {
          data: {
            success: true,
            data: { ...schedule },
            dmSummary: { totalTargets: 1, sentCount: 1, failedCount: 0 },
          },
        };
      }
      throw new Error(`Unexpected POST ${url}`);
    },
    async put(url, body) {
      apiCalls.push({ method: 'PUT', url, body });
      if (url === '/api/changelogs/schedule/config') {
        if (body.enabled !== undefined) schedule.enabled = Boolean(body.enabled);
        if (body.intervalDays !== undefined) schedule.intervalDays = Number(body.intervalDays);
        return { data: { success: true, data: { ...schedule } } };
      }
      if (url.startsWith('/api/changelogs/')) {
        const id = decodeURIComponent(url.replace('/api/changelogs/', '').split('?')[0]);
        const found = items.find((i) => i.id === id);
        if (found && body.status) found.status = body.status;
        return { data: { success: true, data: found } };
      }
      throw new Error(`Unexpected PUT ${url}`);
    },
    async delete(url) {
      apiCalls.push({ method: 'DELETE', url });
      const id = decodeURIComponent(url.replace('/api/changelogs/', '').split('?')[0]);
      const idx = items.findIndex((i) => i.id === id);
      const removed = idx >= 0 ? items.splice(idx, 1)[0] : null;
      return {
        data: {
          success: true,
          discordMessageDeleted: Boolean(removed?.discordMessageId && url.includes('deleteDiscordMessage=true')),
        },
      };
    },
  };

  const adminId = '100000000000000001';
  const adminMember = {
    id: adminId,
    permissions: createFakePermissions([PermissionFlagsBits.Administrator]),
  };
  const guild = createMockGuild({
    members: [adminMember],
    channels: [
      { id: '1390328557539950741', name: '┃📌┃ᴜᴘᴅᴀᴛᴇ﹒ʟᴏɢ', type: ChannelType.GuildText, position: 0 },
      { id: '1390332656390115439', name: '┃📣┃ᴛʜᴏ̂ɴɢ﹒ʙᴀ́ᴏ', type: ChannelType.GuildAnnouncement, position: 1 },
    ],
  });
  const client = {
    guilds: { cache: new Map([[guild.id, guild]]), first: () => guild },
  };
  const baseUser = { id: adminId, username: 'LeDat', displayName: 'LeDat' };

  // 3. Test Autocomplete (cum, phien_ban, ma_ban_tin)
  for (const [optName, query, expectedMatch] of [
    ['cum', 'tu', 'Tu tiên'],
    ['phien_ban', '26.11', 'v26.11.14'],
    ['ma_ban_tin', 'smp', 'chg_pub_1'],
  ]) {
    let choices = null;
    await changelogCommand.autocomplete(
      {
        options: {
          getFocused: () => ({ name: optName, value: query }),
        },
        async respond(list) {
          choices = list;
        },
      },
      { clientApi: fakeApi }
    );
    assert.ok(Array.isArray(choices) && choices.length > 0, `Autocomplete ${optName} phải trả về kết quả`);
    assert.ok(
      choices.some((c) => c.value === expectedMatch || c.name.includes(expectedMatch)),
      `Autocomplete ${optName} thiếu ${expectedMatch}`
    );
  }

  // 4. Test /changelog nhanh splitting `;` into bullet lines
  let quickReply = null;
  await changelogCommand.execute(
    {
      user: baseUser,
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: {
        getSubcommand: () => 'nhanh',
        getString: (name) => ({ cum: 'Prison', noi_dung: 'Thêm mỏ mới; Fix lỗi pickaxe', phan_loai: 'FEATURE' }[name] ?? null),
        getBoolean: () => null,
      },
      async deferReply() { this.deferred = true; },
      async editReply(p) { quickReply = p; },
    },
    { clientApi: fakeApi }
  );
  const recCall = apiCalls.find((c) => c.method === 'POST' && c.url === '/api/changelogs/bot/record');
  assert.ok(recCall, '/changelog nhanh phải gọi /api/changelogs/bot/record');
  assert.equal(recCall.body.rawNotes, '- Thêm mỏ mới\n- Fix lỗi pickaxe');
  assert.match(quickReply.embeds[0].toJSON().title, /Ghi nhận nhanh Changelog thành công/);

  // 5. Test Thread toggle + Test DM in Studio session
  let studioPayload = null;
  await handleChangelogInteraction(
    {
      customId: 'changelog_studio_open',
      user: baseUser,
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      deferred: false,
      replied: false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferReply() { this.deferred = true; },
      async editReply(p) { studioPayload = p; },
    },
    { clientApi: fakeApi }
  );
  const sessionId = studioPayload.components[2].components[0].data.custom_id.split(':')[1];

  await handleChangelogInteraction(
    {
      customId: `changelog_studio_thread:${sessionId}`,
      user: baseUser,
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async update(p) { studioPayload = p; },
    },
    { clientApi: fakeApi }
  );
  const threadBtn = studioPayload.components
    .flatMap((row) => row.components || [])
    .find((b) => String(b.data?.custom_id || '').startsWith('changelog_studio_thread:'));
  assert.ok(threadBtn, 'Studio phải hiển thị nút bật/tắt Thread');
  assert.match(threadBtn.data.label, /Thread: Bật/);

  let dmSentPayload = null;
  let dmConfirmReply = null;
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_test_dm:${sessionId}`,
      user: {
        ...baseUser,
        async send(payload) {
          dmSentPayload = payload;
        },
      },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      deferred: false,
      replied: false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferReply() { this.deferred = true; },
      async editReply(p) { dmConfirmReply = p; },
    },
    { clientApi: fakeApi }
  );
  assert.ok(dmSentPayload?.embeds?.length >= 1, 'Gửi thử DM phải gửi Embed tới interaction.user.send');
  assert.match(dmConfirmReply.content, /tin nhắn riêng \(DM\)/);

  // 6. Test /changelog sua + Live Edit broadcast (editExistingMessage: true)
  let editStudioPayload = null;
  await changelogCommand.execute(
    {
      user: baseUser,
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: {
        getSubcommand: () => 'sua',
        getString: (name) => (name === 'ma_ban_tin' ? 'chg_pub_1' : null),
      },
      async deferReply() { this.deferred = true; },
      async editReply(p) { editStudioPayload = p; },
    },
    { clientApi: fakeApi }
  );
  const editSessionId = editStudioPayload.components[2].components[0].data.custom_id.split(':')[1];
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_publish:${editSessionId}`,
      user: baseUser,
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferUpdate() {},
      async editReply(p) { editStudioPayload = p; },
    },
    { clientApi: fakeApi }
  );
  const liveEditBroadcast = apiCalls.find(
    (c) => c.method === 'POST' && c.url === '/api/changelogs/broadcast' && c.body.editExistingMessage === true
  );
  assert.ok(liveEditBroadcast, '/changelog sua phát lại phải gửi editExistingMessage: true');
  assert.equal(liveEditBroadcast.body.changelogId, 'chg_pub_1');

  // 7. Test /changelog lich-su, filter ARCHIVED, restore -> DRAFT, and delete (?deleteDiscordMessage=true)
  let historyPayload = null;
  await changelogCommand.execute(
    {
      user: baseUser,
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: {
        getSubcommand: () => 'lich-su',
        getString: () => 'ALL',
      },
      async deferReply() { this.deferred = true; },
      async editReply(p) { historyPayload = p; },
    },
    { clientApi: fakeApi }
  );
  assert.match(historyPayload.embeds[0].toJSON().title, /LỊCH SỬ BẢN TIN CHANGELOG \(ALL\)/);

  await handleChangelogInteraction(
    {
      customId: 'changelog_history_filter:ARCHIVED',
      user: baseUser,
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferUpdate() {},
      async editReply(p) { historyPayload = p; },
    },
    { clientApi: fakeApi }
  );
  assert.match(historyPayload.embeds[0].toJSON().title, /\(ARCHIVED\)/);

  let restorePayload = null;
  await handleChangelogInteraction(
    {
      customId: 'changelog_history_restore:chg_arch_1',
      user: baseUser,
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferUpdate() {},
      async editReply(p) { restorePayload = p; },
    },
    { clientApi: fakeApi }
  );
  assert.match(restorePayload.content, /khôi phục bản tin từ \*\*ARCHIVED\*\* về \*\*DRAFT\*\*/);
  assert.equal(items.find((i) => i.id === 'chg_arch_1')?.status, 'DRAFT');

  let deletePayload = null;
  await handleChangelogInteraction(
    {
      customId: 'changelog_history_delete:chg_pub_1',
      user: baseUser,
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferUpdate() {},
      async editReply(p) { deletePayload = p; },
    },
    { clientApi: fakeApi }
  );
  assert.ok(
    apiCalls.some((c) => c.method === 'DELETE' && c.url.includes('chg_pub_1?deleteDiscordMessage=true')),
    'Xóa từ lịch sử phải truyền deleteDiscordMessage=true'
  );
  assert.match(deletePayload.content, /đã gỡ tin nhắn tương ứng trên Discord/);

  // 8. Test /changelog lich-nhac (bat_tat: false, chu_ky_ngay: 5, gui_ngay: true)
  let schedPayload = null;
  await changelogCommand.execute(
    {
      user: baseUser,
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: {
        getSubcommand: () => 'lich-nhac',
        getBoolean: (name) => (name === 'bat_tat' ? false : name === 'gui_ngay' ? true : null),
        getInteger: (name) => (name === 'chu_ky_ngay' ? 5 : null),
      },
      async deferReply() { this.deferred = true; },
      async editReply(p) { schedPayload = p; },
    },
    { clientApi: fakeApi }
  );
  assert.equal(schedule.enabled, false);
  assert.equal(schedule.intervalDays, 5);
  assert.match(schedPayload.embeds[0].toJSON().description, /5 ngày\/lần/);
  assert.match(schedPayload.embeds[0].toJSON().description, /1\/1/);
});

test('v3 banner PNG generator, VN schedule parser, Studio Row 5, Sub-Admin bypass, /updates & scheduler tick', async () => {
  clearStudioSessionsForTest();
  resetAdminCacheForTest();

  // 1. Native 1200x420 PNG Banner Generator
  const pngRes = await renderChangelogBannerPng({
    version: 'v26.11.14',
    title: '🚀 Cập nhật mùa giải mới',
    clusters: ['Skyblock', 'SMP'],
    category: 'FEATURE',
    theme: 'emerald',
  });
  assert.equal(pngRes.width, 1200);
  assert.equal(pngRes.height, 420);
  assert.equal(pngRes.buffer.subarray(0, 4).toString('hex'), '89504e47');
  assert.ok(pngRes.dataUri.startsWith('data:image/png;base64,'));

  // 2. Flexible VN Schedule Time Parser
  const baseNow = Date.UTC(2026, 10, 14, 10, 0, 0); // 17:00 VN UTC+7
  const relParsed = parseFlexibleVietnamScheduleTime('+45m', baseNow);
  assert.equal(relParsed.ok, true);
  assert.equal(relParsed.date.getTime(), baseNow + 45 * 60_000);

  const absParsed = parseFlexibleVietnamScheduleTime('20:30 15/11/2026', baseNow);
  assert.equal(absParsed.ok, true);
  assert.equal(absParsed.iso, '2026-11-15T13:30:00.000Z');

  const pastParsed = parseFlexibleVietnamScheduleTime('15:00 14/11/2026', baseNow);
  assert.equal(pastParsed.ok, false);

  // 3. Slash command metadata limits (/changelog 10 subcommands + /updates)
  const changelogJson = changelogCommand.data.toJSON();
  assert.equal(changelogJson.options.length, 10);
  for (const sub of changelogJson.options) {
    assert.ok(sub.description.length <= 100, `Subcommand ${sub.name} description exceeds 100 chars`);
    let seenOptional = false;
    for (const opt of sub.options || []) {
      assert.ok(opt.description.length <= 100, `Option ${sub.name}.${opt.name} description exceeds 100 chars`);
      if (opt.required) {
        assert.equal(seenOptional, false, `Option ${sub.name}.${opt.name} required comes after optional`);
      } else {
        seenOptional = true;
      }
    }
  }
  const updatesJson = updatesCommand.data.toJSON();
  assert.equal(updatesJson.name, 'updates');
  assert.equal(updatesJson.default_member_permissions, undefined);

  // 4. Studio Row 5 (autobanner, pin, select_toggle, export, schedule) + Sub-Admin + /updates + Scheduler
  const subAdminId = '200000000000000002';
  const regularPlayerId = '300000000000000003';
  const schedule = {
    id: 'global',
    enabled: false,
    intervalDays: 3,
    channelId: subAdminId,
    admins: [{ discordId: subAdminId, username: 'SubAdminSky' }],
  };
  const drafts = [
    {
      id: 'd_v3_1',
      version: 'v26.11.14',
      title: '[Skyblock] Cập nhật Boss Băng',
      content: '- Boss Băng xuất hiện mỗi 2 giờ',
      status: 'DRAFT',
      category: 'FEATURE',
      authorId: subAdminId,
      authorName: 'SubAdminSky',
      tags: JSON.stringify(['Cụm: Skyblock']),
      updatedAt: new Date().toISOString(),
    },
    {
      id: 'd_v3_2',
      version: 'v26.11.14',
      title: '[SMP] Tối ưu TPS Arena',
      content: '- Giảm lag khi PvP đông người',
      status: 'DRAFT',
      category: 'IMPROVEMENT',
      authorId: subAdminId,
      authorName: 'SubAdminSky',
      tags: JSON.stringify(['Cụm: SMP']),
      updatedAt: new Date().toISOString(),
    },
  ];
  const publicItems = [
    {
      id: 'pub_v3_1',
      version: 'v26.11.14',
      title: '[Skyblock] Mở Đảo Mùa Đông',
      content: '- Ra mắt đảo mùa đông cực đẹp',
      status: 'PUBLISHED',
      category: 'EVENT',
      authorName: 'LeDat',
      discordChannelId: '1390328557539950741',
      discordMessageId: '888888888888888888',
      tags: JSON.stringify(['Cụm: Skyblock']),
      publishedAt: new Date().toISOString(),
    },
    drafts[0],
  ];

  const apiCalls = [];
  const fakeApi = {
    async get(url) {
      apiCalls.push({ method: 'GET', url });
      if (url.startsWith('/api/changelogs/schedule/config')) {
        return { data: { success: true, data: { ...schedule } } };
      }
      if (url.startsWith('/api/changelogs/stats')) {
        return {
          data: {
            success: true,
            data: {
              totals: { total: 3, published: 1, draft: 2, scheduled: 0, archived: 0 },
              byCategory: { FEATURE: 2, IMPROVEMENT: 1 },
              byCluster: [{ cluster: 'Skyblock', published: 1, draft: 1, scheduled: 0, total: 2, lastUpdatedAt: new Date().toISOString() }],
              recentFeedback: [{ id: 'pub_v3_1', version: 'v26.11.14', title: '[Skyblock] Mở Đảo', likes: 12, dislikes: 1, approvalRate: 92 }],
            },
          },
        };
      }
      if (url.startsWith('/api/changelogs?')) {
        const qs = new URLSearchParams(url.split('?')[1] || '');
        const status = qs.get('status');
        const list = status === 'DRAFT' ? drafts : status === 'PUBLISHED' ? [publicItems[0]] : publicItems;
        return { data: { success: true, data: list, pagination: { page: 1, limit: 6, total: list.length, totalPages: 1 } } };
      }
      if (url.startsWith('/api/changelogs/')) {
        const id = decodeURIComponent(url.replace('/api/changelogs/', '').split('?')[0]);
        return { data: { success: true, data: publicItems.find((x) => x.id === id) || null } };
      }
      throw new Error(`Unexpected GET ${url}`);
    },
    async post(url, body) {
      apiCalls.push({ method: 'POST', url, body });
      if (url === '/api/changelogs/schedule-broadcast') {
        return {
          data: {
            success: true,
            data: { id: 'sched_v3_1', version: body.version, title: body.title, status: 'SCHEDULED' },
          },
        };
      }
      if (url === '/api/changelogs/schedule/run-due') {
        return {
          data: {
            success: true,
            data: {
              count: 1,
              published: [{ id: 'sched_v3_1', version: 'v26.11.14', title: 'Scheduled Update', authorId: subAdminId }],
            },
          },
        };
      }
      throw new Error(`Unexpected POST ${url}`);
    },
    async put(url, body) {
      apiCalls.push({ method: 'PUT', url, body });
      if (url === '/api/changelogs/schedule/config') {
        if (body.channelId !== undefined) {
          schedule.channelId = body.channelId;
          const custom = String(body.channelId).split(',').filter(Boolean);
          schedule.admins = custom.map((id) => ({ discordId: id, username: `Admin ${id.slice(-4)}` }));
        }
        return { data: { success: true, data: { ...schedule } } };
      }
      throw new Error(`Unexpected PUT ${url}`);
    },
  };

  const regularMember = { id: regularPlayerId, permissions: createFakePermissions([]) };
  const subAdminMember = { id: subAdminId, permissions: createFakePermissions([]) };
  const guild = createMockGuild({
    members: [regularMember, subAdminMember],
    channels: [{ id: '1390328557539950741', name: 'update-log', type: ChannelType.GuildText, position: 0 }],
  });
  const dmMessages = [];
  const client = {
    guilds: { cache: new Map([[guild.id, guild]]), first: () => guild },
    users: {
      async fetch(id) {
        return {
          id,
          async send(msg) {
            dmMessages.push({ to: id, msg });
          },
        };
      },
    },
  };

  // Sub-Admin without Guild Admin passes via schedule/config admins!
  const subAdminAllowed = await verifyChangelogAdmin(
    {
      user: { id: subAdminId, username: 'SubAdminSky' },
      member: subAdminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
    },
    { clientApi: fakeApi }
  );
  assert.equal(subAdminAllowed, true, 'Sub-Admin trong config phải vượt qua verifyChangelogAdmin trong Guild');

  const regDenied = await verifyChangelogAdmin(
    {
      user: { id: regularPlayerId, username: 'Player1' },
      member: regularMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
    },
    { clientApi: fakeApi }
  );
  assert.equal(regDenied, false);

  // Open Studio as Sub-Admin & exercise Row 5 buttons
  let studioPayload = null;
  await handleChangelogInteraction(
    {
      customId: 'changelog_studio_open',
      user: { id: subAdminId, username: 'SubAdminSky' },
      member: subAdminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      deferred: false,
      replied: false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferReply() { this.deferred = true; },
      async editReply(p) { studioPayload = p; },
    },
    { clientApi: fakeApi }
  );
  assert.equal(studioPayload.components.length, 5, 'Studio UI phải có đủ 5 ActionRows');
  const sessionId = studioPayload.components[2].components[0].data.custom_id.split(':')[1];

  // Toggle Pin + AutoBanner + Select Toggle + Export + Schedule Modal
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_pin:${sessionId}`,
      user: { id: subAdminId, username: 'SubAdminSky' },
      member: subAdminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async update(p) { studioPayload = p; },
    },
    { clientApi: fakeApi }
  );
  const pinBtn = studioPayload.components.flatMap((r) => r.components).find((b) => String(b.data?.custom_id || '').startsWith('changelog_studio_pin:'));
  assert.match(pinBtn.data.label, /Ghim: Bật/);

  await handleChangelogInteraction(
    {
      customId: `changelog_studio_autobanner:${sessionId}`,
      user: { id: subAdminId, username: 'SubAdminSky' },
      member: subAdminMember,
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
    { clientApi: fakeApi }
  );
  assert.equal(studioPayload.files?.length, 1, 'AutoBanner phải đính kèm ảnh PNG trực tiếp vào Studio preview');
  assert.equal(studioPayload.embeds[1].toJSON().image?.url, 'attachment://studio_banner_preview.png');

  await handleChangelogInteraction(
    {
      customId: `changelog_studio_select_toggle:${sessionId}`,
      user: { id: subAdminId, username: 'SubAdminSky' },
      member: subAdminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async update(p) { studioPayload = p; },
    },
    { clientApi: fakeApi }
  );
  const toggleBtn = studioPayload.components.flatMap((r) => r.components).find((b) => String(b.data?.custom_id || '').startsWith('changelog_studio_select_toggle:'));
  assert.match(toggleBtn.data.label, /Chọn hết nháp/);

  let exportReply = null;
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_export:${sessionId}`,
      user: { id: subAdminId, username: 'SubAdminSky' },
      member: subAdminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async reply(p) { exportReply = p; },
    },
    { clientApi: fakeApi }
  );
  assert.equal(exportReply.files?.length, 1);
  assert.match(exportReply.files[0].name, /\.md$/);

  let schedModal = null;
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_schedule:${sessionId}`,
      user: { id: subAdminId, username: 'SubAdminSky' },
      member: subAdminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async showModal(m) { schedModal = m; },
    },
    { clientApi: fakeApi }
  );
  assert.ok(schedModal, 'Bấm Hẹn Giờ Đăng phải mở Modal');
  for (const row of schedModal.components) {
    for (const input of row.components) {
      assert.ok(input.data.label.length <= 45, `Modal label "${input.data.label}" vượt 45 ký tự`);
    }
  }

  let schedConfirmPayload = null;
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_modal_schedule:${sessionId}`,
      user: { id: subAdminId, username: 'SubAdminSky' },
      member: subAdminMember,
      guildId: guild.id,
      guild,
      client,
      message: { id: 'msg_1' },
      inGuild: () => true,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => true,
      isFromMessage: () => true,
      fields: { getTextInputValue: (k) => (k === 'schedule_time' ? '+2h' : '') },
      async deferUpdate() {},
      async editReply(p) { schedConfirmPayload = p; },
    },
    { clientApi: fakeApi }
  );
  assert.match(schedConfirmPayload.embeds[0].toJSON().title, /HẸN GIỜ PHÁT SÓNG/);
  assert.ok(apiCalls.some((c) => c.method === 'POST' && c.url === '/api/changelogs/schedule-broadcast'));

  // /updates public command works for non-admin players & blocks DRAFT lookup
  let updatesPayload = null;
  await updatesCommand.execute(
    {
      user: { id: regularPlayerId, username: 'Player1' },
      guildId: guild.id,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: { getString: () => null },
      async deferReply() { this.deferred = true; },
      async editReply(p) { updatesPayload = p; },
    },
    { clientApi: fakeApi }
  );
  assert.match(updatesPayload.embeds[0].toJSON().title, /BẢN TIN CẬP NHẬT/);
  const selectCustomId = updatesPayload.components[0].components[0].data.custom_id;

  let blockedPublicPayload = null;
  await handleChangelogInteraction(
    {
      customId: selectCustomId,
      values: ['d_v3_1'],
      user: { id: regularPlayerId, username: 'Player1' },
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => false,
      isStringSelectMenu: () => true,
      isModalSubmit: () => false,
      async deferUpdate() {},
      async editReply(p) { blockedPublicPayload = p; },
    },
    { clientApi: fakeApi }
  );
  assert.match(blockedPublicPayload.content, /không khả dụng công khai/);

  // Scheduler tick runs /schedule/run-due and DMs author even when reminder enabled=false
  await runChangelogSchedulerTick(client, { clientApi: fakeApi });
  assert.ok(apiCalls.some((c) => c.method === 'POST' && c.url === '/api/changelogs/schedule/run-due'));
  assert.equal(dmMessages.length, 1);
  assert.equal(dmMessages[0].to, subAdminId);

  // extractScheduleMetaFromChangelog parses sched:<JSON> written by changelogsController
  const parsedSchedMeta = extractScheduleMetaFromChangelog({
    discordChannelId: '1390328557539950741',
    tags: JSON.stringify([
      'scheduled',
      `sched:${JSON.stringify({ scheduledAt: '2026-11-15T13:30:00.000Z', pinMessage: true, mentionText: '@here' })}`,
    ]),
  });
  assert.equal(parsedSchedMeta?.scheduledAt, '2026-11-15T13:30:00.000Z');
  assert.equal(parsedSchedMeta?.channelId, '1390328557539950741');
  assert.equal(parsedSchedMeta?.pinMessage, true);
  assert.equal(parsedSchedMeta?.mentionText, '@here');
});

test('Changelog Studio v4: banner BALANCE/EVENT + summary, /updates bộ lọc cụm/loại + reactions, history publish-now/reschedule', async () => {
  clearStudioSessionsForTest();
  resetAdminCacheForTest();

  // 1. Banner vector icons cho BALANCE, EVENT, GENERAL + subtitle/summary
  const balSvg = buildChangelogBannerSvg({
    version: 'v4.0.0',
    title: 'Cân Bằng Vũ Khí',
    category: 'BALANCE',
    summary: 'Tối ưu sát thương PvP toàn cụm',
    clusters: ['Skyblock'],
  });
  assert.ok(balSvg.includes('CÂN BẰNG GAMEPLAY'));
  assert.ok(balSvg.includes('Tối ưu sát thương PvP toàn cụm'));

  const evtSvg = buildChangelogBannerSvg({
    version: 'v4.0.1',
    title: 'Sự Kiện Trung Thu',
    category: 'EVENT',
    subtitle: 'Nhân đôi kinh nghiệm cuối tuần',
  });
  assert.ok(evtSvg.includes('SỰ KIỆN ĐẶC BIỆT'));
  assert.ok(evtSvg.includes('Nhân đôi kinh nghiệm cuối tuần'));

  const genSvg = buildChangelogBannerSvg({
    version: 'v4.0.2',
    title: 'Bảo Trì Hệ Thống',
    category: 'GENERAL',
  });
  assert.ok(genSvg.includes('CẬP NHẬT HỆ THỐNG'));

  // 2. Presentation /updates với clusterOptions + category filter + reset + reactions
  const pubPayload = buildPublicUpdatesPresentation({
    items: [
      {
        id: 'pub_1',
        version: 'v4.0.0',
        title: '[Skyblock] Mở Boss',
        category: 'EVENT',
        tags: JSON.stringify(['Cụm: Skyblock']),
        publishedAt: new Date().toISOString(),
      },
    ],
    pagination: { page: 1, totalPages: 2, total: 10 },
    cluster: 'Skyblock',
    category: 'EVENT',
    stateKey: 's1',
    clusterOptions: ['Skyblock', 'SMP', 'Prison'],
  });
  const selectIds = pubPayload.components.flatMap((r) => r.components).map((c) => c.data.custom_id);
  assert.ok(selectIds.includes('changelog_public_cluster:s1'));
  assert.ok(selectIds.includes('changelog_public_category:s1'));
  assert.ok(selectIds.includes('changelog_public_reset:s1'));
  for (const row of pubPayload.components) {
    const json = row.toJSON();
    for (const comp of json.components) {
      if (comp.type === 3) {
        assert.ok(comp.options.length <= 25);
        assert.ok(comp.options.filter((o) => o.default === true).length <= 1);
      }
    }
  }

  const pubDetail = buildPublicUpdateDetailPresentation({
    item: {
      id: 'pub_1',
      version: 'v4.0.0',
      title: 'Mở Boss',
      content: '- Chi tiết',
      category: 'EVENT',
      reactions: { likes: 12, dislikes: 2, totalVotes: 14, approvalRate: 86 },
    },
    stateKey: 's1',
  });
  assert.ok(pubDetail.embeds[0].toJSON().fields.some((f) => f.name.includes('Đánh giá Cộng đồng') && f.value.includes('86%')));

  // 3. History detail for SCHEDULED includes Phát ngay + Đổi giờ hẹn + Phản hồi when present
  const schedDetail = buildChangelogHistoryDetailPresentation({
    item: {
      id: 'sched_1',
      version: 'v4.1.0',
      title: '[SMP] Đua Top',
      status: 'SCHEDULED',
      category: 'EVENT',
      content: '- Sắp diễn ra',
      tags: JSON.stringify(['scheduled', `sched:${JSON.stringify({ scheduledAt: new Date(Date.now() + 3600_000).toISOString() })}`]),
      reactions: { likes: 5, dislikes: 0, totalVotes: 5, approvalRate: 100 },
    },
  });
  const schedBtnIds = schedDetail.components.flatMap((r) => r.components).map((b) => b.data.custom_id);
  assert.ok(schedBtnIds.includes('changelog_history_publish_now:sched_1'));
  assert.ok(schedBtnIds.includes('changelog_history_reschedule:sched_1'));

  // 4. Interactive /updates cluster/category filter + reset + detail ?reactions=true + schedule reschedule/publish_now
  const adminUser = { id: '900000000000000001', username: 'OwnerV4' };
  const playerUser = { id: '300000000000000099', username: 'PlayerV4' };
  const guild = { id: '1390328557040828569', ownerId: adminUser.id };
  const calls = [];
  const fakeApi = {
    async get(url) {
      calls.push({ method: 'GET', url });
      if (url.startsWith('/api/clusters')) return { data: { success: true, data: [{ key: 'skyblock', name: 'Skyblock' }, { key: 'smp', name: 'SMP' }] } };
      if (url.startsWith('/api/changelogs/pub_1')) {
        return {
          data: {
            success: true,
            data: {
              id: 'pub_1',
              version: 'v4.0.0',
              title: '[Skyblock] Update',
              status: 'PUBLISHED',
              category: 'FEATURE',
              content: '- Done',
              reactions: { likes: 9, dislikes: 1, totalVotes: 10, approvalRate: 90 },
            },
          },
        };
      }
      if (url.startsWith('/api/changelogs?')) {
        return {
          data: {
            success: true,
            data: [
              { id: 'pub_1', version: 'v4.0.0', title: '[Skyblock] Update', status: 'PUBLISHED', category: 'FEATURE', tags: JSON.stringify(['Cụm: Skyblock']) },
            ],
            pagination: { page: 1, totalPages: 1, total: 1 },
          },
        };
      }
      return { data: { success: true, data: [] } };
    },
    async post(url, body) {
      calls.push({ method: 'POST', url, body });
      if (url === '/api/changelogs/sched_1/reschedule') {
        return {
          data: {
            success: true,
            scheduledAt: body.scheduledAt,
            data: { id: 'sched_1', version: 'v4.1.0', title: 'Scheduled', status: 'SCHEDULED', category: 'EVENT', content: '- A', tags: '[]' },
          },
        };
      }
      if (url === '/api/changelogs/sched_1/publish-now') {
        return {
          data: {
            success: true,
            data: { id: 'sched_1', version: 'v4.1.0', title: 'Scheduled', status: 'PUBLISHED', category: 'EVENT', content: '- A', tags: '[]' },
          },
        };
      }
      return { data: { success: true } };
    },
  };

  let upPayload = null;
  await updatesCommand.execute(
    {
      user: playerUser,
      guildId: guild.id,
      inGuild: () => true,
      deferred: false,
      replied: false,
      options: { getString: () => null },
      async deferReply() { this.deferred = true; },
      async editReply(p) { upPayload = p; },
    },
    { clientApi: fakeApi },
  );
  const clusterMenuId = upPayload.components.find((r) => r.components[0]?.data?.custom_id?.startsWith('changelog_public_cluster:')).components[0].data.custom_id;
  const stateKey = clusterMenuId.split(':')[1];

  await handleChangelogInteraction(
    {
      customId: clusterMenuId,
      values: ['Skyblock'],
      user: playerUser,
      guildId: guild.id,
      guild,
      inGuild: () => true,
      isStringSelectMenu: () => true,
      async deferUpdate() {},
      async editReply(p) { upPayload = p; },
    },
    { clientApi: fakeApi },
  );
  assert.ok(calls.some((c) => c.method === 'GET' && c.url.includes('cluster=Skyblock')));

  await handleChangelogInteraction(
    {
      customId: `changelog_public_reset:${stateKey}`,
      user: playerUser,
      guildId: guild.id,
      guild,
      inGuild: () => true,
      isButton: () => true,
      async deferUpdate() {},
      async editReply(p) { upPayload = p; },
    },
    { clientApi: fakeApi },
  );
  assert.ok(calls.some((c) => c.method === 'GET' && c.url === '/api/changelogs?status=PUBLISHED&page=1&limit=6'));

  let detailView = null;
  await handleChangelogInteraction(
    {
      customId: `changelog_public_select:${stateKey}`,
      values: ['pub_1'],
      user: playerUser,
      guildId: guild.id,
      guild,
      inGuild: () => true,
      isStringSelectMenu: () => true,
      async deferUpdate() {},
      async editReply(p) { detailView = p; },
    },
    { clientApi: fakeApi },
  );
  assert.ok(calls.some((c) => c.url === '/api/changelogs/pub_1?reactions=true'));
  assert.ok(detailView.embeds[0].toJSON().fields.some((f) => f.value.includes('90%')));

  // Reschedule modal + submit + publish-now
  let reschedModal = null;
  await handleChangelogInteraction(
    {
      customId: 'changelog_history_reschedule:sched_1',
      user: adminUser,
      guildId: guild.id,
      guild,
      inGuild: () => true,
      isButton: () => true,
      async showModal(m) { reschedModal = m; },
    },
    { clientApi: fakeApi },
  );
  assert.ok(reschedModal.toJSON().title.length <= 45);
  assert.ok(reschedModal.toJSON().components[0].components[0].label.length <= 45);

  await handleChangelogInteraction(
    {
      customId: 'changelog_history_modal_reschedule:sched_1',
      user: adminUser,
      guildId: guild.id,
      guild,
      inGuild: () => true,
      isModalSubmit: () => true,
      isFromMessage: () => true,
      fields: { getTextInputValue: () => '+2h' },
      async deferUpdate() {},
      async editReply() {},
    },
    { clientApi: fakeApi },
  );
  assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/changelogs/sched_1/reschedule'));

  let pubNowView = null;
  await handleChangelogInteraction(
    {
      customId: 'changelog_history_publish_now:sched_1',
      user: adminUser,
      guildId: guild.id,
      guild,
      inGuild: () => true,
      isButton: () => true,
      async deferUpdate() {},
      async editReply(p) { pubNowView = p; },
    },
    { clientApi: fakeApi },
  );
  assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/changelogs/sched_1/publish-now'));
  assert.match(pubNowView.content, /Đã phát sóng bản tin ngay/);
});

test('Discord Studio mặc định tag @Cá Con, hỗ trợ chọn ping none và chuẩn hóa Modal Media (@Cá Con / tat)', async () => {
  clearStudioSessionsForTest();
  resetAdminCacheForTest();

  assert.equal(CA_CON_ROLE_ID, '1390328557066256455');
  const expectedMention = '<@&1390328557066256455>';

  // Kiểm tra schema Slash Command /changelog hợp lệ (bao gồm lựa chọn @Cá Con ở /changelog studio ping)
  const cmdJson = changelogCommand.data.toJSON();
  const studioSub = cmdJson.options.find((o) => o.name === 'studio');
  const pingOpt = studioSub.options.find((o) => o.name === 'ping');
  assert.ok(pingOpt.description.length <= 100);
  assert.ok(pingOpt.choices.some((c) => c.value === 'ca_con' && c.name.includes('@Cá Con')));
  assert.ok(pingOpt.choices.some((c) => c.value === 'none'));

  const adminId = '100000000000000004';
  const adminMember = {
    id: adminId,
    displayName: 'LeDat',
    permissions: createFakePermissions([PermissionFlagsBits.Administrator]),
  };
  const guild = createMockGuild({
    members: [adminMember],
    channels: [{ id: '200000000000000002', name: 'thong-bao-update', type: ChannelType.GuildAnnouncement, rawPosition: 1 }],
  });
  const client = createMockClient(guild);
  const fakeApi = createFakeApiClient(createSampleDrafts());

  // 1. Mở Studio qua nút changelog_studio_open -> tự động gán @Cá Con
  let studioPayload = null;
  await handleChangelogInteraction(
    {
      customId: 'changelog_studio_open',
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      deferred: false,
      replied: false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async deferReply() { this.deferred = true; },
      async editReply(p) { studioPayload = p; },
    },
    { clientApi: fakeApi },
  );

  const openSessionId = studioPayload.components[2].components[0].data.custom_id.split(':')[1];
  const openSession = getStudioSession(openSessionId);
  assert.equal(openSession.mentionText, expectedMention);
  assert.match(studioPayload.embeds[0].toJSON().fields[2].value, /@Cá Con/);

  // Phát thẳng không cần chỉnh Modal -> phải gửi mentionText = <@&1390328557066256455>
  let publishedPayload = null;
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_publish:${openSessionId}`,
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
      async editReply(p) { publishedPayload = p; },
    },
    { clientApi: fakeApi },
  );
  const defaultBroadcastCall = fakeApi.calls.find((c) => c.method === 'POST' && c.url === '/api/changelogs/broadcast');
  assert.equal(defaultBroadcastCall.body.mentionText, expectedMention);
  assert.match(publishedPayload.embeds[0].toJSON().description, /@Cá Con/);

  // 2. /changelog studio với ping: 'none' -> mentionText === ''
  let mutedStudioPayload = null;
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
        getString: (name) => (name === 'ping' ? 'none' : null),
        getBoolean: () => false,
      },
      async deferReply() { this.deferred = true; },
      async editReply(p) { mutedStudioPayload = p; },
    },
    { clientApi: fakeApi },
  );
  const mutedSessionId = mutedStudioPayload.components[2].components[0].data.custom_id.split(':')[1];
  assert.equal(getStudioSession(mutedSessionId).mentionText, '');
  assert.match(mutedStudioPayload.embeds[0].toJSON().fields[2].value, /Không tag/);

  // 3. Mở Modal Media kiểm tra label <= 45 ký tự -> nhập '@Cá Con' -> quy đổi thành <@&1390328557066256455>
  let mediaModal = null;
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_media:${mutedSessionId}`,
      user: { id: adminId, username: 'LeDat', displayName: 'LeDat' },
      member: adminMember,
      guildId: guild.id,
      guild,
      client,
      inGuild: () => true,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      async showModal(m) { mediaModal = m; },
    },
    { clientApi: fakeApi },
  );
  assertAllModalLabelsValid(mediaModal);

  await handleChangelogInteraction(
    {
      customId: `changelog_studio_modal_media:${mutedSessionId}`,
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
        getTextInputValue: (k) => ({ studio_mention: '@Cá Con' }[k] || ''),
      },
      async deferUpdate() {},
      async editReply(p) { mutedStudioPayload = p; },
    },
    { clientApi: fakeApi },
  );
  assert.equal(getStudioSession(mutedSessionId).mentionText, expectedMention);
  assert.match(mutedStudioPayload.embeds[0].toJSON().fields[2].value, /@Cá Con/);

  // 4. Nhập 'tat' trong Modal Media -> tắt mention về ''
  await handleChangelogInteraction(
    {
      customId: `changelog_studio_modal_media:${mutedSessionId}`,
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
        getTextInputValue: (k) => ({ studio_mention: 'tat' }[k] || ''),
      },
      async deferUpdate() {},
      async editReply(p) { mutedStudioPayload = p; },
    },
    { clientApi: fakeApi },
  );
  assert.equal(getStudioSession(mutedSessionId).mentionText, '');
  assert.match(mutedStudioPayload.embeds[0].toJSON().fields[2].value, /Không tag/);
});

test('Update Log không bao giờ tạo hay hiển thị #### trên Discord Embed (Studio, Test DM, Detail & Banner)', () => {
  const drafts = [
    {
      id: 'd_box',
      version: 'v26.11.30',
      title: '[BoxPvP] Sửa dame',
      category: 'BUGFIX',
      tags: JSON.stringify(['Cụm: BoxPvP']),
      content: '### 🌐 Cụm: BoxPvP — [BoxPvP] Sửa dame\n• Sửa lỗi bug dame qua Skills\n#### Lưu ý thêm\n• Cân bằng sát thương',
      status: 'DRAFT',
    },
    {
      id: 'd_smp',
      version: 'v26.11.29',
      title: 'SMP',
      category: 'BUGFIX',
      tags: JSON.stringify(['Cụm: SMP']),
      content: '• Sửa lỗi Totem không hoạt động',
      status: 'DRAFT',
    },
  ];

  const composed = composeClusterBroadcastDraft(drafts);
  assert.match(composed.content, /### 🌐 Cụm: BoxPvP/);
  assert.match(composed.content, /🔹 \*\*\[BoxPvP\] Sửa dame\*\* \(v26\.11\.30\)/);
  assert.match(composed.content, /\*\*Lưu ý thêm\*\*/);
  assert.match(composed.content, /### 🌐 Cụm: SMP/);
  assert.match(composed.content, /🔹 \*\*SMP\*\* \(v26\.11\.29\)/);
  assert.doesNotMatch(composed.content, /^#{4,}\s+/m);
  assert.equal(formatChangelogSubheading('#### **Tiêu đề** mới', 'v1.0'), '🔹 **Tiêu đề mới** (v1.0)');

  const legacyWithH4 = [
    '### 🌐 Cụm: BoxPvP',
    '#### 🔹 [BoxPvP] Sửa dame (v26.11.30)',
    '• Sửa lỗi Skills',
    '##### Cấp 5',
    '###### Hỗ trợ C#',
  ].join('\n');

  const normalized = normalizeDiscordEmbedMarkdown(legacyWithH4);
  assert.doesNotMatch(normalized, /^#{4,}\s+/m);
  assert.match(normalized, /### 🌐 Cụm: BoxPvP/);
  assert.match(normalized, /🔹 \*\*\[BoxPvP\] Sửa dame\*\* \(v26\.11\.30\)/);
  assert.match(normalized, /\*\*Cấp 5\*\*/);
  assert.match(normalized, /\*\*Hỗ trợ C#\*\*/);

  const studioPres = buildStudioPresentation({
    id: 'sess_h4',
    version: 'v26.11.30',
    title: 'Test Studio',
    category: 'FEATURE',
    summary: 'Tóm tắt',
    content: legacyWithH4,
    drafts,
    selectedIds: ['d_box'],
  });
  assert.doesNotMatch(studioPres.embeds[1].toJSON().description, /^#{4,}\s+/m);

  const dmPayload = buildChangelogTestDmPayload({
    version: 'v26.11.30',
    title: 'Test DM',
    category: 'FEATURE',
    content: legacyWithH4,
  });
  assert.doesNotMatch(dmPayload.embeds[0].toJSON().description, /^#{4,}\s+/m);

  const histPres = buildChangelogHistoryDetailPresentation({
    item: { id: 'c_1', version: 'v26.11.30', title: 'Hist', category: 'FEATURE', status: 'PUBLISHED', content: legacyWithH4 },
  });
  assert.doesNotMatch(histPres.embeds[0].toJSON().description, /^#{4,}\s+/m);

  const pubPres = buildPublicUpdateDetailPresentation({
    item: { id: 'c_1', version: 'v26.11.30', title: 'Pub', category: 'FEATURE', status: 'PUBLISHED', content: legacyWithH4 },
  });
  assert.doesNotMatch(pubPres.embeds[0].toJSON().description, /^#{4,}\s+/m);

  const visualMeta = extractChangelogVisualMeta({
    content: composed.content,
  });
  assert.deepEqual(visualMeta.clusters, ['BoxPvP', 'SMP']);
});

