import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CLUSTERS,
  detectCluster,
  getDefaultCluster,
  mergeClusters,
} from '../src/clusters/clusterCatalog.js';
import {
  normalizeAiChatConfig,
  normalizeConversationLearningConfig,
  syncChannelWithSibling,
} from '../src/intelligence/support-config.js';

const SKYFREE_CHAT_ID = '1577984230083002468';
const SKYFREE_TICKET_CATEGORY_ID = '1579658225966649456';

test('SkyFree cluster được định nghĩa đầy đủ và nằm ngay sau Skyblock', () => {
  const skyfree = getDefaultCluster('skyfree');
  assert.ok(skyfree);
  assert.equal(skyfree.name, 'SkyFree');
  assert.equal(skyfree.discordCategoryId, SKYFREE_TICKET_CATEGORY_ID);
  assert.equal(skyfree.sortOrder, 35);

  const merged = mergeClusters([]);
  assert.ok(merged.length <= 25, 'Số cụm không vượt quá giới hạn 25 options của Discord select menu');
  const skyblockIdx = merged.findIndex((c) => c.key === 'skyblock');
  const skyfreeIdx = merged.findIndex((c) => c.key === 'skyfree');
  assert.ok(skyblockIdx >= 0 && skyfreeIdx === skyblockIdx + 1);
  assert.equal(DEFAULT_CLUSTERS.filter((c) => c.key === 'skyfree').length, 1);
});

test('detectCluster phân biệt chính xác SkyFree và Skyblock', () => {
  const skyfreeMsg = detectCluster('Cụm SkyFree có reset đảo không ạ');
  assert.equal(skyfreeMsg.cluster?.key, 'skyfree');

  const spacedSkyFree = detectCluster('hỏi lỗi nâng cấp bên sky free');
  assert.equal(spacedSkyFree.cluster?.key, 'skyfree');

  const skyblockMsg = detectCluster('cụm skyblock lag quá');
  assert.equal(skyblockMsg.cluster?.key, 'skyblock');
});

test('syncChannelWithSibling tự động bổ sung #chat-skyfree khi đã bật cho cụm khác và giữ nguyên opt-out', () => {
  const syncedChat = syncChannelWithSibling(
    { enabled: true, channelIds: ['1493617706010935457', '1509925929722445864'], style: 'friendly' },
    SKYFREE_CHAT_ID,
  );
  assert.ok(syncedChat);
  assert.ok(syncedChat.channelIds.includes(SKYFREE_CHAT_ID));
  const normalizedChat = normalizeAiChatConfig(syncedChat);
  assert.equal(normalizedChat.enabled, true);
  assert.ok(normalizedChat.channelIds.includes(SKYFREE_CHAT_ID));

  const alreadyHas = syncChannelWithSibling(
    { enabled: true, channelIds: ['1412018905399951431', SKYFREE_CHAT_ID] },
    SKYFREE_CHAT_ID,
  );
  assert.equal(alreadyHas, null);

  const optedOut = syncChannelWithSibling(
    { enabled: false, channelIds: [] },
    SKYFREE_CHAT_ID,
  );
  assert.equal(optedOut, null);

  const learningNormalized = normalizeConversationLearningConfig({
    enabled: true,
    channelIds: ['1509925929722445864', SKYFREE_CHAT_ID],
    helperRoleIds: ['1390328557066256464'],
  });
  assert.ok(learningNormalized.channelIds.includes(SKYFREE_CHAT_ID));
});
