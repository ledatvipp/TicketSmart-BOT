<script setup>
// Danh sách phần thưởng quay (grant) giao sang Minecraft + nút thử lại.
import { formatDateTime, formatRelative } from '../../utils/format';
import { GRANT_STATUS_META } from '../../utils/chatLevel';
import StButton from '../StButton.vue';

defineProps({
  rows: { type: Array, default: () => [] },
  retryingId: { type: String, default: '' },
});
defineEmits(['retry']);

const RETRYABLE = new Set(['FAILED', 'DEFERRED', 'PENDING']);
const meta = (status) => GRANT_STATUS_META[status] || { label: status, badge: 'badge-gray' };
</script>

<template>
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th scope="col">Thành viên</th>
          <th scope="col">Cấp</th>
          <th scope="col">Lượt quay</th>
          <th scope="col">Trạng thái</th>
          <th scope="col">Lần thử</th>
          <th scope="col">Lần tới / hoàn tất</th>
          <th scope="col">Lỗi gần nhất</th>
          <th scope="col"><span class="sr-only">Thao tác</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="grant in rows" :key="grant.id">
          <td><code class="gr-id">{{ grant.userId }}</code></td>
          <td>{{ grant.level }}</td>
          <td>{{ grant.spins }}</td>
          <td><span class="badge" :class="meta(grant.status).badge">{{ meta(grant.status).label }}</span></td>
          <td>{{ grant.attemptCount }}/{{ grant.maxAttempts }}</td>
          <td class="muted" :title="formatDateTime(grant.completedAt || grant.nextAttemptAt)">
            {{ grant.status === 'COMPLETED' ? formatRelative(grant.completedAt) : formatRelative(grant.nextAttemptAt) }}
          </td>
          <td class="gr-error" :title="grant.lastError || ''">{{ grant.lastError || '—' }}</td>
          <td>
            <StButton
              v-if="RETRYABLE.has(grant.status)"
              size="sm"
              variant="ghost"
              :disabled="retryingId === grant.id"
              :aria-label="`Thử lại phần thưởng cấp ${grant.level}`"
              @click="$emit('retry', grant)"
            >
              <span class="material-symbols-outlined symbol-sm" aria-hidden="true">replay</span> Thử lại
            </StButton>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.gr-id { font-size: 12px; }
.gr-error { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--on-surface-variant); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>
