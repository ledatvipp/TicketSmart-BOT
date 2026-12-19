<script setup>
import { computed } from 'vue';
import { formatDateTime } from '../../utils/format';
import { categoryMeta, parseTags, statusMeta } from '../../utils/changelogMeta';
import Modal from '../Modal.vue';
import StButton from '../StButton.vue';
import SafeMarkdown from '../SafeMarkdown.vue';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  changelog: { type: Object, default: null },
  canEdit: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue', 'edit', 'publish', 'archive', 'remove']);

const category = computed(() => categoryMeta(props.changelog?.category));
const status = computed(() => statusMeta(props.changelog?.status));
const tags = computed(() => parseTags(props.changelog?.tags));
</script>

<template>
  <Modal :model-value="modelValue && !!changelog" size="lg" @update:model-value="emit('update:modelValue', $event)">
    <template #title>
      <template v-if="changelog">
        <span class="badge badge-brand cd-version">v{{ String(changelog.version).replace(/^v/i, '') }}</span>
        <span class="cd-title">{{ changelog.title }}</span>
      </template>
    </template>

    <template v-if="changelog">
      <div class="cd-meta">
        <span class="badge" :class="category.badge">{{ category.label }}</span>
        <span class="badge" :class="status.badge">{{ status.label }}</span>
        <span v-if="changelog.aiRefined" class="badge badge-gray">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">auto_awesome</span> Đã làm đẹp bằng AI
        </span>
      </div>
      <p class="muted text-sm cd-dates">
        <template v-if="changelog.authorName">Tác giả: <strong>{{ changelog.authorName }}</strong> · </template>
        Tạo {{ formatDateTime(changelog.createdAt) }}
        <template v-if="changelog.publishedAt"> · Xuất bản {{ formatDateTime(changelog.publishedAt) }}</template>
      </p>

      <p v-if="changelog.aiSummary" class="cd-summary">{{ changelog.aiSummary }}</p>

      <SafeMarkdown :text="changelog.content" />

      <div v-if="tags.length" class="cd-tags">
        <span v-for="tag in tags" :key="tag" class="chip cd-tag">#{{ tag }}</span>
      </div>
    </template>

    <template #actions="{ close }">
      <template v-if="canEdit && changelog">
        <StButton v-if="changelog.status !== 'PUBLISHED'" variant="primary" :disabled="busy" @click="emit('publish', changelog)">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">publish</span> Xuất bản
        </StButton>
        <StButton v-if="changelog.status !== 'ARCHIVED'" :disabled="busy" @click="emit('archive', changelog)">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">inventory_2</span> Lưu trữ
        </StButton>
        <StButton :disabled="busy" @click="emit('edit', changelog)">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">edit</span> Sửa
        </StButton>
        <StButton variant="danger" :disabled="busy" @click="emit('remove', changelog)">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">delete</span> Xóa
        </StButton>
      </template>
      <StButton variant="ghost" @click="close">Đóng</StButton>
    </template>
  </Modal>
</template>

<style scoped>
.cd-version { margin-right: 8px; vertical-align: middle; font-family: ui-monospace, monospace; }
.cd-title { overflow-wrap: anywhere; }
.cd-meta { display: flex; flex-wrap: wrap; gap: 6px; }
.cd-dates { margin: 8px 0 14px; }
.cd-summary { margin: 0 0 14px; padding: 10px 14px; border-left: 3px solid var(--primary); background: var(--surface-container); border-radius: 0 8px 8px 0; font-size: 13px; overflow-wrap: anywhere; }
.cd-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 16px; }
.cd-tag { padding: 2px 10px; font-size: 12px; cursor: default; }
</style>
