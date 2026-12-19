<script setup>
import { computed } from 'vue';
import { formatDateTime } from '../../utils/format';
import { markdownExcerpt } from '../../utils/markdown';
import { categoryMeta, parseTags, statusMeta } from '../../utils/changelogMeta';

// Một mục trên timeline phiên bản.
const props = defineProps({
  changelog: { type: Object, required: true },
  canEdit: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['open', 'edit', 'publish', 'archive', 'remove']);

const category = computed(() => categoryMeta(props.changelog.category));
const status = computed(() => statusMeta(props.changelog.status));
const tags = computed(() => parseTags(props.changelog.tags));
const excerpt = computed(() => props.changelog.aiSummary || markdownExcerpt(props.changelog.content));
const dateValue = computed(() => props.changelog.publishedAt || props.changelog.createdAt);
const dateLabel = computed(() => (props.changelog.publishedAt ? 'Xuất bản' : 'Tạo'));
</script>

<template>
  <li class="cl-item" :class="`cat-${(changelog.category || 'GENERAL').toLowerCase()}`">
    <span class="cl-dot" aria-hidden="true"><span class="material-symbols-outlined">{{ category.icon }}</span></span>
    <article
      class="card card-hover cl-card"
      role="button"
      tabindex="0"
      :aria-label="`Xem chi tiết bản ${changelog.version}: ${changelog.title}`"
      @click="emit('open', changelog)"
      @keydown.enter.self.prevent="emit('open', changelog)"
      @keydown.space.self.prevent="emit('open', changelog)"
    >
      <header class="cl-head">
        <span class="badge badge-brand cl-version">v{{ String(changelog.version).replace(/^v/i, '') }}</span>
        <span class="badge" :class="category.badge">{{ category.label }}</span>
        <span class="badge" :class="status.badge">{{ status.label }}</span>
        <span v-if="changelog.aiRefined" class="badge badge-gray" title="Nội dung đã được AI làm đẹp">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">auto_awesome</span> AI
        </span>
      </header>

      <h3 class="cl-title">{{ changelog.title }}</h3>
      <p v-if="excerpt" class="cl-excerpt muted text-sm">{{ excerpt }}</p>

      <div v-if="tags.length" class="cl-tags">
        <span v-for="tag in tags" :key="tag" class="chip cl-tag">#{{ tag }}</span>
      </div>

      <footer class="cl-foot text-sm muted2">
        <span>
          <time :datetime="dateValue" :title="formatDateTime(dateValue)">{{ dateLabel }} {{ formatDateTime(dateValue) }}</time>
          <template v-if="changelog.authorName"> · {{ changelog.authorName }}</template>
        </span>
        <span v-if="canEdit" class="cl-actions" @click.stop @keydown.stop>
          <button v-if="changelog.status !== 'PUBLISHED'" class="btn btn-ghost btn-sm" :disabled="busy" :aria-label="`Xuất bản bản ${changelog.version}`" title="Xuất bản" @click="emit('publish', changelog)">
            <span class="material-symbols-outlined symbol-sm" aria-hidden="true">publish</span>
          </button>
          <button v-if="changelog.status !== 'ARCHIVED'" class="btn btn-ghost btn-sm" :disabled="busy" :aria-label="`Lưu trữ bản ${changelog.version}`" title="Lưu trữ" @click="emit('archive', changelog)">
            <span class="material-symbols-outlined symbol-sm" aria-hidden="true">inventory_2</span>
          </button>
          <button class="btn btn-ghost btn-sm" :disabled="busy" :aria-label="`Sửa bản ${changelog.version}`" title="Sửa" @click="emit('edit', changelog)">
            <span class="material-symbols-outlined symbol-sm" aria-hidden="true">edit</span>
          </button>
          <button class="btn btn-ghost btn-sm cl-danger" :disabled="busy" :aria-label="`Xóa bản ${changelog.version}`" title="Xóa" @click="emit('remove', changelog)">
            <span class="material-symbols-outlined symbol-sm" aria-hidden="true">delete</span>
          </button>
        </span>
      </footer>
    </article>
  </li>
</template>

<style scoped>
.cl-item { position: relative; display: block; padding-left: 44px; }
.cl-item::before { content: ''; position: absolute; left: 15px; top: 34px; bottom: -16px; width: 2px; background: var(--outline-variant); }
.cl-item:last-child::before { display: none; }
.cl-dot {
  position: absolute; left: 0; top: 10px; width: 32px; height: 32px; display: grid; place-items: center;
  border-radius: 50%; background: var(--surface-container-high); color: var(--on-surface-variant); border: 2px solid var(--surface);
}
.cl-dot .material-symbols-outlined { font-size: 18px; }
.cat-feature .cl-dot { color: var(--success-2); }
.cat-bugfix .cl-dot { color: var(--error); }
.cat-improvement .cl-dot { color: var(--orange); }
.cl-card { display: grid; gap: 10px; cursor: pointer; }
.cl-card:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.cl-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.cl-version { font-family: ui-monospace, monospace; }
.cl-title { margin: 0; font-size: 16px; line-height: 1.35; overflow-wrap: anywhere; }
.cl-excerpt { margin: 0; display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.cl-tags { display: flex; flex-wrap: wrap; gap: 6px; }
.cl-tag { padding: 2px 10px; font-size: 12px; cursor: default; }
.cl-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.cl-actions { display: inline-flex; gap: 2px; }
.cl-danger:hover { color: var(--error); }
</style>
