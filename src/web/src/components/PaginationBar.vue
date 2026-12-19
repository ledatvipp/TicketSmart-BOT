<script setup>
// Phân trang đơn giản dùng chung: Trước / Sau + thông tin trang.
const props = defineProps({
  page: { type: Number, required: true },
  totalPages: { type: Number, default: 1 },
  total: { type: Number, default: 0 },
  disabled: { type: Boolean, default: false },
});
const emit = defineEmits(['update:page']);

function go(next) {
  if (props.disabled || next < 1 || next > props.totalPages || next === props.page) return;
  emit('update:page', next);
}
</script>

<template>
  <nav v-if="totalPages > 1" class="pager" aria-label="Phân trang">
    <button class="btn btn-ghost btn-sm" :disabled="disabled || page <= 1" aria-label="Trang trước" @click="go(page - 1)">
      <span class="material-symbols-outlined symbol-sm" aria-hidden="true">chevron_left</span>
    </button>
    <span class="pager-info" aria-live="polite">Trang {{ page }} / {{ totalPages }} · {{ total }} mục</span>
    <button class="btn btn-ghost btn-sm" :disabled="disabled || page >= totalPages" aria-label="Trang sau" @click="go(page + 1)">
      <span class="material-symbols-outlined symbol-sm" aria-hidden="true">chevron_right</span>
    </button>
  </nav>
</template>

<style scoped>
.pager { display: flex; align-items: center; justify-content: center; gap: 12px; padding: 14px 0 2px; }
.pager-info { font-size: 12px; color: var(--on-surface-variant); }
</style>
