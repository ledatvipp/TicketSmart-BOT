import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeBroadcastClusterHierarchy,
  synthesizeBroadcastFallback,
} from '../src/intelligence/aiChangelogService.js';

test('normalizeBroadcastClusterHierarchy đổi thứ bậc Cụm (## 🌐) TO hơn Danh mục (**Bold**) và giữ nguyên inline markdown', () => {
  const raw = [
    '**[SkyFree]**',
    '### ⚡ Cải Tiến & Tối Ưu',
    '- Tối ưu TPS',
    '- Thêm code mới (tại `/code`) với **quà VIP** và ||mã bí mật||',
    '### 🐛 Sửa Lỗi & Khắc Phục',
    '- Sửa lỗi hướng dẫn chơi bị lệch',
    '**[Survival]**',
    '### 🐛 Sửa Lỗi & Khắc Phục',
    '- Sửa lỗi Ải 1 không có quái',
    '**[Lobby]**',
    '### ✨ Tính Năng Mới',
    '- Thêm giao diện cho người chơi Bedrock PE',
  ].join('\n');

  const out = normalizeBroadcastClusterHierarchy(raw);
  assert.match(out, /^## 🌐 SkyFree$/m);
  assert.match(out, /^## 🌐 Survival$/m);
  assert.match(out, /^## 🌐 Lobby$/m);
  assert.match(out, /^\*\*⚡ Cải Tiến & Tối Ưu\*\*$/m);
  assert.match(out, /^\*\*🐛 Sửa Lỗi & Khắc Phục\*\*$/m);
  assert.match(out, /^\*\*✨ Tính Năng Mới\*\*$/m);
  assert.doesNotMatch(out, /^###\s*[✨⚡🐛]/m);
  assert.match(out, /`\/code`/);
  assert.match(out, /\*\*quà VIP\*\*/);
  assert.match(out, /\|\|mã bí mật\|\|/);
});

test('synthesizeBroadcastFallback gom theo cụm trước (hỗ trợ đa cụm Skyblock & SkyFree) và giữ định dạng Markdown', () => {
  const res = synthesizeBroadcastFallback({
    version: 'v26.12.19',
    title: 'Cập nhật cuối tuần',
    items: [
      {
        version: 'v26.12.19',
        title: '[Skyblock & SkyFree] Tối ưu Boss',
        category: 'IMPROVEMENT',
        tags: JSON.stringify(['Cụm: Skyblock', 'Cụm: SkyFree']),
        rawNotes: '- Cân bằng `/boss` cho **cả 2 cụm**\n- Quà ẩn: ||1000 xu||',
      },
      {
        version: 'v26.12.19',
        title: '[Lobby] Giao diện Bedrock',
        category: 'FEATURE',
        tags: JSON.stringify(['Cụm: Lobby']),
        rawNotes: '- Thêm menu mới',
      },
    ],
  });

  assert.match(res.content, /## 🌐 Skyblock & SkyFree/);
  assert.match(res.content, /\*\*⚡ Cải Tiến & Tối Ưu\*\*/);
  assert.match(res.content, /`\/boss`/);
  assert.match(res.content, /\*\*cả 2 cụm\*\*/);
  assert.match(res.content, /\|\|1000 xu\|\|/);
  assert.match(res.content, /## 🌐 Lobby/);
  assert.match(res.content, /\*\*✨ Tính Năng Mới\*\*/);
});
