<script setup>
// Trạng thái thiết lập Level Chat + gợi ý khắc phục.
import { computed } from 'vue';
import { formatNumber, formatRelative } from '../../utils/format';
import { SETUP_REMEDIATION } from '../../utils/chatLevel';

const props = defineProps({
  status: { type: Object, default: null },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
});
defineEmits(['retry']);

const checks = computed(() => {
  const s = props.status;
  if (!s) return [];
  return [
    { ok: s.configEnabled, label: 'Level Chat đã bật' },
    { ok: s.allowListPresent, label: 'Có kênh được phép tính XP' },
    {
      ok: !!s.serviceLastSeenAt,
      label: s.serviceLastSeenAt
        ? `Plugin "${s.minecraftServiceId}" hoạt động ${formatRelative(s.serviceLastSeenAt)}`
        : `Plugin "${s.minecraftServiceId}" chưa kết nối`,
    },
  ];
});
const remediation = computed(() => (props.status?.remediation || [])
  .map((key) => ({ key, ...(SETUP_REMEDIATION[key] || { icon: 'info', text: key }) })));
</script>

<template>
  <div class="card ls-card">
    <div class="ls-head">
      <h3 class="ls-title">Trạng thái hệ thống</h3>
      <span v-if="status" class="badge" :class="status.ready ? 'badge-green' : 'badge-yellow'">
        {{ status.ready ? 'Sẵn sàng' : 'Cần thiết lập' }}
      </span>
    </div>

    <div v-if="loading" class="skeleton" style="height: 72px;"></div>
    <div v-else-if="error" class="ls-error" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="ls-link" @click="$emit('retry')">Thử lại</button>
    </div>
    <template v-else-if="status">
      <ul class="ls-checks">
        <li v-for="check in checks" :key="check.label" :class="check.ok ? 'ok' : 'bad'">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">{{ check.ok ? 'check_circle' : 'error' }}</span>
          {{ check.label }}
        </li>
      </ul>
      <div class="ls-queue">
        <span><strong>{{ formatNumber(status.pendingCount) }}</strong> chờ giao</span>
        <span><strong>{{ formatNumber(status.deferredCount) }}</strong> hoãn</span>
        <span :class="{ 'ls-fail': status.failedCount }"><strong>{{ formatNumber(status.failedCount) }}</strong> thất bại</span>
      </div>
      <ul v-if="remediation.length" class="ls-todo">
        <li v-for="item in remediation" :key="item.key">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">{{ item.icon }}</span>
          {{ item.text }}
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped>
.ls-card { display: grid; gap: 12px; align-content: start; }
.ls-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ls-title { margin: 0; font-size: 15px; }
.ls-checks, .ls-todo { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; font-size: 13px; }
.ls-checks li, .ls-todo li { display: flex; align-items: center; gap: 8px; }
.ls-checks .ok .material-symbols-outlined { color: var(--success); }
.ls-checks .bad .material-symbols-outlined { color: var(--error); }
.ls-queue { display: flex; gap: 16px; flex-wrap: wrap; font-size: 13px; color: var(--on-surface-variant); }
.ls-queue strong { color: var(--on-surface); font-variant-numeric: tabular-nums; }
.ls-fail strong { color: var(--error); }
.ls-todo { padding: 10px 12px; border-radius: 10px; background: var(--surface-container-high); color: var(--on-surface-variant); }
.ls-todo .material-symbols-outlined { color: var(--warning); }
.ls-error { display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--error); }
.ls-link { background: none; border: 0; color: var(--primary); cursor: pointer; font: inherit; padding: 0; }
</style>
