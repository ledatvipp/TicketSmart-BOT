<script>
// Hiển thị markdown an toàn bằng vnode (KHÔNG dùng v-html): parseMarkdown trả cây node,
// Vue tự escape toàn bộ văn bản nên nội dung người dùng/AI không thể chèn script hay handler.
import { h } from 'vue';
import { parseMarkdown } from '../utils/markdown';

function renderInline(nodes) {
  return nodes.map((node) => {
    switch (node.t) {
      case 'code': return h('code', node.v);
      case 'strong': return h('strong', renderInline(node.c));
      case 'em': return h('em', renderInline(node.c));
      case 'a': return h('a', { href: node.href, target: '_blank', rel: 'noopener noreferrer nofollow' }, renderInline(node.c));
      default: return node.v;
    }
  });
}

function renderBlock(block) {
  switch (block.t) {
    case 'h': return h(`h${block.level}`, renderInline(block.c));
    case 'hr': return h('hr');
    case 'pre': return h('pre', [h('code', block.v)]);
    case 'quote': return h('blockquote', renderInline(block.c));
    case 'list': return h(block.ordered ? 'ol' : 'ul', block.items.map((item) => h('li', renderInline(item))));
    default: return h('p', block.lines.flatMap((line, index) => (index ? [h('br'), ...renderInline(line)] : renderInline(line))));
  }
}

export default {
  name: 'SafeMarkdown',
  props: { text: { type: String, default: '' } },
  render() {
    return h('div', { class: 'safe-md' }, parseMarkdown(this.text).map(renderBlock));
  },
};
</script>

<style scoped>
.safe-md { line-height: 1.65; overflow-wrap: anywhere; font-size: 14px; }
.safe-md :deep(h3), .safe-md :deep(h4), .safe-md :deep(h5), .safe-md :deep(h6) { margin: 16px 0 6px; line-height: 1.3; }
.safe-md :deep(h3) { font-size: 17px; }
.safe-md :deep(h4) { font-size: 15px; }
.safe-md :deep(p) { margin: 0 0 10px; }
.safe-md :deep(ul), .safe-md :deep(ol) { margin: 0 0 10px; padding-left: 22px; }
.safe-md :deep(li) { margin: 3px 0; }
.safe-md :deep(code) { padding: 1px 6px; border-radius: 4px; background: var(--surface-container-high); font-size: 12.5px; }
.safe-md :deep(pre) { margin: 0 0 10px; padding: 12px; overflow-x: auto; border-radius: 8px; background: var(--surface-container); }
.safe-md :deep(pre code) { padding: 0; background: none; white-space: pre; }
.safe-md :deep(blockquote) { margin: 0 0 10px; padding: 2px 12px; border-left: 3px solid var(--outline); color: var(--on-surface-variant); }
.safe-md :deep(hr) { margin: 14px 0; border: 0; border-top: 1px solid var(--outline-variant); }
.safe-md :deep(a) { color: var(--primary); }
.safe-md :deep(> :first-child) { margin-top: 0; }
.safe-md :deep(> :last-child) { margin-bottom: 0; }
</style>
