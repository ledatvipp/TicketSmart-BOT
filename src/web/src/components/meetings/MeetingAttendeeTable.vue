<script setup>
import { reactive, ref } from 'vue';
import { MeetingsAPI } from '../../api/endpoints';
import { useToast } from '../../stores/toast';
import { errorMessage } from '../../composables/useAsync';
import { formatCurrencyVnd, formatDateTime } from '../../utils/format';
import { ATTENDEE_STATUS, attendeeStatusMeta, avatarUrl, initialOf } from '../../utils/meetingMeta';
import StButton from '../StButton.vue';

// Bảng người tham gia; admin sửa nhanh từng người (PATCH attendee).
const props = defineProps({
  meetingId: { type: String, required: true },
  attendees: { type: Array, default: () => [] },
  canEdit: { type: Boolean, default: false },
});
const emit = defineEmits(['updated']);

const MAX_PENALTY = 100_000_000;
const toast = useToast();
const editingId = ref(null);
const saving = ref(false);
const draft = reactive({ status: 'PENDING', penaltyAmount: 0, penaltyReason: '', excuseReason: '', adminNote: '' });

const displayName = (item) => item.discordName || item.discordId;

function startEdit(item) {
  editingId.value = item.discordId;
  Object.assign(draft, {
    status: item.status,
    penaltyAmount: item.penaltyAmount || 0,
    penaltyReason: item.penaltyReason || '',
    excuseReason: item.excuseReason || '',
    adminNote: item.adminNote || '',
  });
}
const cancelEdit = () => { editingId.value = null; };

async function save(item) {
  const amount = Number(draft.penaltyAmount);
  if (!Number.isInteger(amount) || amount < 0 || amount > MAX_PENALTY) {
    toast.error(`Tiền phạt phải là số nguyên từ 0 đến ${MAX_PENALTY.toLocaleString('vi-VN')}`);
    return;
  }
  saving.value = true;
  try {
    const updated = await MeetingsAPI.updateAttendee(props.meetingId, item.discordId, {
      status: draft.status,
      penaltyAmount: amount,
      penaltyReason: draft.penaltyReason.trim(),
      excuseReason: draft.excuseReason.trim(),
      adminNote: draft.adminNote.trim(),
    });
    toast.success(`Đã cập nhật ${displayName(item)}`);
    editingId.value = null;
    emit('updated', updated);
  } catch (error) {
    toast.error(errorMessage(error, 'Không thể cập nhật người tham gia'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Thành viên</th>
          <th>Trạng thái</th>
          <th>Lý do vắng</th>
          <th>Điểm danh lúc</th>
          <th>Phạt</th>
          <th v-if="canEdit"><span class="sr-only">Thao tác</span></th>
        </tr>
      </thead>
      <tbody>
        <template v-for="item in attendees" :key="item.discordId">
          <tr>
            <td>
              <div class="att-user">
                <img v-if="avatarUrl(item.discordAvatar)" :src="avatarUrl(item.discordAvatar)" alt="" class="att-avatar" loading="lazy" referrerpolicy="no-referrer" />
                <span v-else class="att-avatar att-avatar-fallback" aria-hidden="true">{{ initialOf(displayName(item)) }}</span>
                <div class="att-name">
                  <strong>{{ displayName(item) }}</strong>
                  <div v-if="item.discordName" class="muted2 text-xs">{{ item.discordId }}</div>
                </div>
              </div>
            </td>
            <td><span class="badge" :class="attendeeStatusMeta(item.status).badge">{{ attendeeStatusMeta(item.status).label }}</span></td>
            <td class="att-reason text-sm">
              <span v-if="item.excuseReason">{{ item.excuseReason }}</span>
              <span v-else class="muted2">—</span>
              <div v-if="item.adminNote" class="muted text-xs">Ghi chú: {{ item.adminNote }}</div>
            </td>
            <td class="text-sm" style="white-space: nowrap;">{{ item.checkedInAt ? formatDateTime(item.checkedInAt) : '—' }}</td>
            <td class="text-sm">
              <template v-if="item.penaltyAmount > 0">
                <strong class="att-penalty">{{ formatCurrencyVnd(item.penaltyAmount) }}</strong>
                <div v-if="item.penaltyReason" class="muted text-xs">{{ item.penaltyReason }}</div>
                <div v-if="item.violationCountInMonth" class="muted2 text-xs">Lần {{ item.violationCountInMonth }} trong tháng</div>
              </template>
              <span v-else class="muted2">—</span>
            </td>
            <td v-if="canEdit" style="text-align: right;">
              <button class="btn btn-ghost btn-sm" :aria-label="`Sửa ${displayName(item)}`" :aria-expanded="editingId === item.discordId" @click="editingId === item.discordId ? cancelEdit() : startEdit(item)">
                <span class="material-symbols-outlined symbol-sm" aria-hidden="true">{{ editingId === item.discordId ? 'expand_less' : 'edit' }}</span>
              </button>
            </td>
          </tr>
          <tr v-if="canEdit && editingId === item.discordId" class="att-edit-row">
            <td :colspan="6">
              <div class="grid-3 att-edit-grid">
                <div class="form-row">
                  <label :for="`att-status-${item.discordId}`">Trạng thái</label>
                  <select :id="`att-status-${item.discordId}`" v-model="draft.status">
                    <option v-for="(meta, key) in ATTENDEE_STATUS" :key="key" :value="key">{{ meta.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label :for="`att-amount-${item.discordId}`">Tiền phạt (₫)</label>
                  <input :id="`att-amount-${item.discordId}`" v-model.number="draft.penaltyAmount" type="number" min="0" :max="MAX_PENALTY" step="1000" />
                </div>
                <div class="form-row">
                  <label :for="`att-preason-${item.discordId}`">Lý do phạt</label>
                  <input :id="`att-preason-${item.discordId}`" v-model="draft.penaltyReason" maxlength="500" />
                </div>
              </div>
              <div class="grid-2 att-edit-grid">
                <div class="form-row">
                  <label :for="`att-excuse-${item.discordId}`">Lý do vắng</label>
                  <input :id="`att-excuse-${item.discordId}`" v-model="draft.excuseReason" maxlength="1000" />
                </div>
                <div class="form-row">
                  <label :for="`att-note-${item.discordId}`">Ghi chú admin</label>
                  <input :id="`att-note-${item.discordId}`" v-model="draft.adminNote" maxlength="1000" />
                </div>
              </div>
              <div class="flex gap-2">
                <StButton variant="primary" size="sm" :disabled="saving" @click="save(item)">{{ saving ? 'Đang lưu…' : 'Lưu' }}</StButton>
                <StButton variant="ghost" size="sm" :disabled="saving" @click="cancelEdit">Hủy</StButton>
              </div>
            </td>
          </tr>
        </template>
        <tr v-if="!attendees.length">
          <td :colspan="canEdit ? 6 : 5" class="muted" style="text-align: center;">Chưa có người tham gia</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.att-user { display: flex; align-items: center; gap: 10px; min-width: 160px; }
.att-avatar { width: 32px; height: 32px; border-radius: 50%; object-fit: cover; flex-shrink: 0; border: 1px solid var(--outline-variant); }
.att-avatar-fallback { display: grid; place-items: center; background: var(--primary-container); color: var(--on-primary); font-weight: 700; font-size: 13px; }
.att-name { min-width: 0; overflow-wrap: anywhere; }
.att-reason { max-width: 240px; overflow-wrap: anywhere; }
.att-penalty { color: var(--error); }
.att-edit-row td { background: var(--surface-container); }
.att-edit-grid { margin-bottom: 4px; gap: 12px; }
.att-edit-grid .form-row { margin-bottom: 10px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
@media (max-width: 768px) { .att-edit-grid.grid-2, .att-edit-grid.grid-3 { grid-template-columns: 1fr; } }
</style>
