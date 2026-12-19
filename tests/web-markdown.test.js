// Kiểm thử parser markdown an toàn của dashboard (không sinh HTML, chỉ cho link http/https).
import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownExcerpt, parseInline, parseMarkdown } from '../src/web/src/utils/markdown.js';

const flatten = (nodes) => nodes.map((n) => (n.t === 'text' ? n.v : n.t === 'code' ? n.v : flatten(n.c || []))).join('');

test('parseMarkdown nhận diện tiêu đề, danh sách, trích dẫn, đường kẻ và khối code', () => {
  const blocks = parseMarkdown('# Tiêu đề\n\n- một\n- hai\n1. a\n\n> trích\n\n---\n```\n<b>raw</b>\n```\nĐoạn\nhai dòng');
  assert.deepEqual(blocks.map((b) => b.t), ['h', 'list', 'list', 'quote', 'hr', 'pre', 'p']);
  assert.equal(blocks[0].level, 3);
  assert.equal(blocks[1].ordered, false);
  assert.equal(blocks[1].items.length, 2);
  assert.equal(blocks[2].ordered, true);
  assert.equal(blocks[5].v, '<b>raw</b>');
  assert.equal(blocks[6].lines.length, 2);
});

test('parseInline: đậm, nghiêng, code và link http/https lồng nhau', () => {
  const nodes = parseInline('**đậm** và *nghiêng* với `mã` và [trang](https://example.com/a?b=1)');
  assert.deepEqual(nodes.map((n) => n.t), ['strong', 'text', 'em', 'text', 'code', 'text', 'a']);
  assert.equal(nodes[6].href, 'https://example.com/a?b=1');
  assert.equal(flatten(parseInline('**a `b` c**')), 'a b c');
});

test('parseInline không tạo link nguy hiểm và giữ nguyên HTML như văn bản thuần', () => {
  for (const evil of ['[x](javascript:alert(1))', '[x](data:text/html;base64,AAA)', '[x](//evil.com)']) {
    assert.ok(!parseInline(evil).some((n) => n.t === 'a'), evil);
  }
  const html = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const nodes = parseInline(html);
  assert.deepEqual(nodes, [{ t: 'text', v: html }], 'HTML không được diễn giải, Vue sẽ escape khi render');
  assert.ok(!parseInline('[x](https://a.com" onclick="evil)').some((n) => n.t === 'a' && /onclick/.test(n.href) && n.href.includes('"')));
});

test('parseInline giới hạn độ sâu lồng và markdownExcerpt rút gọn văn bản thuần', () => {
  assert.ok(parseInline('**[**[**[a](https://x.io)**](https://x.io)**](https://x.io)**').length > 0);
  assert.equal(markdownExcerpt('# Tiêu đề\n- **mục** [link](https://x.io)\n```js\ncode\n```'), 'Tiêu đề mục link');
  assert.equal(markdownExcerpt('a'.repeat(300), 10), `${'a'.repeat(10)}…`);
});
