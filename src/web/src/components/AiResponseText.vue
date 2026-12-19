<script>
import { defineComponent, h } from 'vue';

function inline(text) {
  const parts = [];
  let offset = 0;
  for (const match of text.matchAll(/(`[^`]+`|\*\*[^*]+\*\*)/g)) {
    parts.push(text.slice(offset, match.index));
    parts.push(h(match[0][0] === '`' ? 'code' : 'strong', match[0].replace(/^`|`$/g, '').replace(/^\*\*|\*\*$/g, '')));
    offset = match.index + match[0].length;
  }
  parts.push(text.slice(offset));
  return parts;
}

// Provider text is always a Vue text node; HTML and event attributes are never parsed.
export default defineComponent({
  props: { text: { type: String, default: '' } },
  setup(props) {
    return () => {
      const nodes = [];
      const sections = props.text.split(/```([^\n`]*)\n([\s\S]*?)```/g);
      for (let i = 0; i < sections.length; i += 3) {
        for (const line of sections[i].split('\n')) {
          const heading = line.match(/^(#{1,3})\s+(.+)/);
          const list = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)/);
          if (heading) nodes.push(h(`h${heading[1].length + 1}`, inline(heading[2])));
          else if (list) nodes.push(h('div', { class: 'ai-list-line' }, ['• ', ...inline(list[1])]));
          else if (line.startsWith('> ')) nodes.push(h('blockquote', inline(line.slice(2))));
          else nodes.push(h('div', { class: 'ai-text-line' }, line ? inline(line) : '\u00a0'));
        }
        if (sections[i + 2] !== undefined) nodes.push(h('pre', [h('code', sections[i + 2])]));
      }
      return h('div', { class: 'ai-response-text' }, nodes);
    };
  },
});
</script>

<style scoped>
.ai-response-text { overflow-wrap: anywhere; line-height: 1.65; }
.ai-text-line, .ai-list-line { white-space: pre-wrap; }
.ai-list-line { padding-left: 12px; }
pre { white-space: pre-wrap; overflow-x: auto; padding: 12px; background: var(--surface-container); border-radius: 8px; }
blockquote { margin: 8px 0; padding-left: 12px; border-left: 3px solid var(--outline); }
h2, h3, h4 { margin: 12px 0 6px; }
</style>
