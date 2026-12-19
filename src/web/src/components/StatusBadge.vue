<script setup>
import { computed } from 'vue';

// Huy hiệu trạng thái thống nhất cho: pass/warn/fail, online/offline, info/warning/critical...
const props = defineProps({
  status: { type: String, required: true },
  label: { type: String, default: '' },
  dot: { type: Boolean, default: true },
});

const PRESETS = {
  pass:     { cls: 'badge-green',  text: 'Đạt' },
  ok:       { cls: 'badge-green',  text: 'Tốt' },
  online:   { cls: 'badge-green',  text: 'Online' },
  info:     { cls: 'badge-gray',   text: 'Thông tin' },
  success:  { cls: 'badge-green',  text: 'Thành công' },
  warn:     { cls: 'badge-yellow', text: 'Cảnh báo' },
  warning:  { cls: 'badge-yellow', text: 'Cảnh báo' },
  fail:     { cls: 'badge-red',    text: 'Chưa đạt' },
  error:    { cls: 'badge-red',    text: 'Lỗi' },
  critical: { cls: 'badge-red',    text: 'Nghiêm trọng' },
  offline:  { cls: 'badge-red',    text: 'Offline' },
  unknown:  { cls: 'badge-gray',   text: 'Chưa rõ' },
};

const preset = computed(() => PRESETS[props.status] || PRESETS.unknown);
</script>

<template>
  <span class="badge" :class="preset.cls">
    <span v-if="dot" class="status-dot" aria-hidden="true"></span>
    {{ label || preset.text }}
  </span>
</template>
