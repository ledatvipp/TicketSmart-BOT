<script setup>
// Trạng thái rỗng thống nhất (icon + tiêu đề + mô tả + slot cho nút hành động).
defineProps({
  icon: { type: String, default: 'inbox' },
  title: { type: String, required: true },
  description: { type: String, default: '' },
});
</script>

<template>
  <div class="empty-state">
    <span class="material-symbols-outlined empty-state-icon" aria-hidden="true">{{ icon }}</span>
    <strong class="empty-state-title">{{ title }}</strong>
    <p v-if="description" class="empty-state-desc">{{ description }}</p>
    <div v-if="$slots.default" class="empty-state-actions"><slot /></div>
  </div>
</template>
