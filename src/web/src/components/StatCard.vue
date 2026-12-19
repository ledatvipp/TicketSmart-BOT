<script setup>
// Thẻ số liệu dùng chung cho các trang vận hành. Tái sử dụng style `.stat-card` hiện có.
defineProps({
  label: { type: String, required: true },
  value: { type: [String, Number], default: '—' },
  sub: { type: String, default: '' },
  icon: { type: String, default: '' },
  tone: { type: String, default: 'neutral', validator: (value) => ['neutral', 'ok', 'warn', 'danger'].includes(value) },
  loading: { type: Boolean, default: false },
});
</script>

<template>
  <div class="stat-card ops-stat" :class="`tone-${tone}`">
    <div class="ops-stat-head">
      <span class="label">{{ label }}</span>
      <span v-if="icon" class="material-symbols-outlined symbol-md ops-stat-icon" aria-hidden="true">{{ icon }}</span>
    </div>
    <div v-if="loading" class="skeleton" style="height: 34px; width: 60%; margin-top: 8px;"></div>
    <div v-else class="value">{{ value }}</div>
    <div v-if="sub && !loading" class="sub">{{ sub }}</div>
    <slot />
  </div>
</template>
