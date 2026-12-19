import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CLUSTERS,
  mergeClusters,
  getDefaultCluster,
  clusterLabel,
  detectCluster,
  clusterColor,
  articleMatchesCluster,
} from '../src/clusters/clusterCatalog.js';
import {
  getTicketChannelPrefix,
  getPriorityEmoji,
  buildTicketChannelName,
  updateChannelPriorityName,
} from '../src/bot/handlers/ticketManager.js';

test('DEFAULT_CLUSTERS chứa danh sách các cụm mặc định', () => {
  assert.ok(Array.isArray(DEFAULT_CLUSTERS));
  assert.ok(DEFAULT_CLUSTERS.length >= 5);
  const keys = DEFAULT_CLUSTERS.map((c) => c.key);
  assert.ok(keys.includes('smp'));
  assert.ok(keys.includes('survival'));
  assert.ok(keys.includes('skyblock'));
  assert.ok(keys.includes('skyfree'));
});

test('mergeClusters kết hợp DB clusters và default clusters', () => {
  const dbClusters = [
    { key: 'smp', name: 'SMP Tuỳ Chỉnh', emoji: '🌟', isActive: true },
    { key: 'custom-cluster', name: 'Cụm Mới', emoji: '🔥', isActive: true },
  ];
  const merged = mergeClusters(dbClusters);
  const smp = merged.find((c) => c.key === 'smp');
  assert.equal(smp.name, 'SMP Tuỳ Chỉnh');
  assert.equal(smp.emoji, '🌟');

  const custom = merged.find((c) => c.key === 'custom-cluster');
  assert.ok(custom);
  assert.equal(custom.name, 'Cụm Mới');
});

test('getDefaultCluster trả về cụm mặc định hợp lệ theo key', () => {
  const def = getDefaultCluster('smp');
  assert.ok(def);
  assert.equal(def.key, 'smp');
  assert.equal(getDefaultCluster('non-existent'), null);
});

test('clusterLabel định dạng nhãn kèm emoji chuẩn xác', () => {
  const label = clusterLabel({ emoji: '🌲', name: 'Sinh Tồn' });
  assert.equal(label, '🌲 Sinh Tồn');
  assert.equal(clusterLabel(null), '❔ Chưa chọn cụm');
});

test('clusterColor phân tích mã màu hex sang số nguyên', () => {
  assert.equal(clusterColor({ color: '#57F287' }), 0x57F287);
  assert.equal(clusterColor(null, 0x123456), 0x123456);
});

test('detectCluster phát hiện cụm từ nội dung text', () => {
  const detected = detectCluster('Mình đang chơi Skyblock và bị lỗi đảo');
  assert.ok(detected.cluster);
  assert.equal(detected.cluster.key, 'skyblock');

  const detectedSkyFree = detectCluster('Cho mình hỏi bên SkyFree nâng cấp đồ kiểu gì');
  assert.ok(detectedSkyFree.cluster);
  assert.equal(detectedSkyFree.cluster.key, 'skyfree');
});

test('articleMatchesCluster kiểm tra phạm vi bài viết knowledge base', () => {
  assert.equal(articleMatchesCluster({ clusterKeys: '*' }, 'skyblock'), true);
  assert.equal(articleMatchesCluster({ clusterKeys: 'skyblock,smp' }, 'skyblock'), true);
  assert.equal(articleMatchesCluster({ clusterKeys: 'survival' }, 'skyblock'), false);
});

test('getTicketChannelPrefix tạo slug hợp lệ từ cluster và optionData', () => {
  assert.equal(getTicketChannelPrefix({ key: 'skyblock', name: 'Skyblock' }, null), 'skyblock');
  assert.equal(getTicketChannelPrefix({ key: 'skyfree', name: 'SkyFree' }, null), 'skyfree');
  assert.equal(getTicketChannelPrefix({ key: 'survival', name: 'Survival' }, null), 'survival');
  assert.equal(getTicketChannelPrefix({ key: 'tu-tien', name: 'Tu Tiên' }, null), 'tu-tien');
  assert.equal(getTicketChannelPrefix({ name: 'Tài Khoản' }, null), 'tai-khoan');
  assert.equal(getTicketChannelPrefix(null, { name: 'Hỗ Trợ Nạp Thẻ' }), 'ho-tro-nap-the');
  assert.equal(getTicketChannelPrefix(null, null), 'ticket');
});

test('getPriorityEmoji trả về icon tương ứng mức độ ưu tiên', () => {
  assert.equal(getPriorityEmoji('urgent'), '🔴');
  assert.equal(getPriorityEmoji('high'), '🟢');
  assert.equal(getPriorityEmoji('normal'), '🟢');
  assert.equal(getPriorityEmoji(undefined), '🟢');
});

test('buildTicketChannelName tạo tên kênh chứa emoji trạng thái và kết thúc bằng id 4 chữ số', () => {
  assert.equal(
    buildTicketChannelName({ priority: 'normal', prefix: 'skyblock', ticketNum: 768 }),
    '🟢-skyblock-0768'
  );
  assert.equal(
    buildTicketChannelName({ priority: 'urgent', prefix: 'skyblock', ticketNum: 768 }),
    '🔴-skyblock-0768'
  );
  assert.equal(
    buildTicketChannelName({ priority: 'normal', prefix: 'survival', ticketNum: 1, claimerName: 'zonecluck' }),
    '🟢-zonecluck-0001'
  );
  assert.equal(
    buildTicketChannelName({ priority: 'urgent', prefix: 'survival', ticketNum: 1, claimerName: 'PE_LeDat09' }),
    '🔴-pe-ledat09-0001'
  );
  // Đảm bảo khớp regex nhận diện kênh ticket /-\d{4}$/
  assert.ok(/-\d{4}$/.test(buildTicketChannelName({ priority: 'normal', prefix: 'skyblock', ticketNum: 12 })));
  assert.ok(/-\d{4}$/.test(buildTicketChannelName({ priority: 'urgent', prefix: 'skyblock', ticketNum: 12 })));
});

test('updateChannelPriorityName đổi tiền tố emoji của channel một cách an toàn', async () => {
  let renamedTo = null;
  const mockChannel = {
    name: '🟢-skyblock-0768',
    setName: async (val) => { renamedTo = val; },
  };

  await updateChannelPriorityName(mockChannel, 'urgent');
  assert.equal(renamedTo, '🔴-skyblock-0768');

  mockChannel.name = '🔴-skyblock-0768';
  await updateChannelPriorityName(mockChannel, 'normal');
  assert.equal(renamedTo, '🟢-skyblock-0768');

  // Kênh cũ chưa có icon
  mockChannel.name = 'skyblock-0768';
  await updateChannelPriorityName(mockChannel, 'urgent');
  assert.equal(renamedTo, '🔴-skyblock-0768');
});
