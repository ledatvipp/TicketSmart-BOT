<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { MeetingsAPI } from '../../api/endpoints';
import { useToast } from '../../stores/toast';
import { errorMessage } from '../../composables/useAsync';
import {
  MEETING_STATUS,
  extractVoiceChannelIdFromUrl,
  isDiscordId,
  isoToLocalInput,
  localInputToIso,
  meetingUserIds,
  parseDiscordIds,
} from '../../utils/meetingMeta';
import Modal from '../Modal.vue';
import StButton from '../StButton.vue';

// Modal tạo/sửa cuộc họp. `meeting` = null → tạo mới.
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  meeting: { type: Object, default: null },
});
const emit = defineEmits(['update:modelValue', 'saved']);

const MAX_PENALTY = 100_000_000;
const toast = useToast();
const saving = ref(false);
const submitted = ref(false);
const isEdit = computed(() => !!props.meeting?.id);

const emptyForm = () => ({
  title: '',
  description: '',
  scheduledAt: '',
  attendanceDeadline: '',
  voiceUrl: '',
  voiceChannelId: '',
  announcementChannelId: '',
  recordVoice: true,
  status: 'SCHEDULED',
  defaultPenalty: 100000,
  thirdPenalty: 500000,
  notes: '',
  userIdsText: '',
});
const form = reactive(emptyForm());

function fillForm() {
  Object.assign(form, emptyForm());
  submitted.value = false;
  const m = props.meeting;
  if (!m) return;
  Object.assign(form, {
    title: m.title || '',
    description: m.description || '',
    scheduledAt: isoToLocalInput(m.scheduledAt),
    attendanceDeadline: isoToLocalInput(m.attendanceDeadline),
    voiceUrl: m.voiceUrl || '',
    voiceChannelId: m.voiceChannelId || '',
    announcementChannelId: m.announcementChannelId || '',
    recordVoice: m.recordVoice !== false,
    status: m.status || 'SCHEDULED',
    defaultPenalty: m.defaultPenalty ?? 100000,
    thirdPenalty: m.thirdPenalty ?? 500000,
    notes: m.notes || '',
    userIdsText: meetingUserIds(m).join('\n'),
  });
}
watch(() => [props.modelValue, props.meeting], ([open]) => { if (open) fillForm(); }, { immediate: true });

// Tự động trích xuất ID kênh Voice khi dán Link Discord
watch(() => form.voiceUrl, (url) => {
  const extracted = extractVoiceChannelIdFromUrl(url);
  if (extracted && !form.voiceChannelId.trim()) {
    form.voiceChannelId = extracted;
  }
});

const parsedIds = computed(() => parseDiscordIds(form.userIdsText));

function penaltyError(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= MAX_PENALTY ? '' : `Số nguyên từ 0 đến ${MAX_PENALTY.toLocaleString('vi-VN')}`;
}
const channelError = (value) => (!value.trim() || isDiscordId(value) ? '' : 'ID Discord gồm 15–22 chữ số');

const errors = computed(() => {
  const e = {};
  if (!form.title.trim()) e.title = 'Vui lòng nhập tiêu đề';
  if (!form.scheduledAt || !localInputToIso(form.scheduledAt)) e.scheduledAt = 'Vui lòng chọn thời gian họp hợp lệ';
  if (form.attendanceDeadline && !localInputToIso(form.attendanceDeadline)) e.attendanceDeadline = 'Thời gian không hợp lệ';
  if (!form.voiceUrl.trim() && !form.voiceChannelId.trim()) {
    e.voiceUrl = 'Vui lòng nhập Link phòng họp hoặc ID kênh Voice';
  }
  const voice = channelError(form.voiceChannelId); if (voice) e.voiceChannelId = voice;
  const announce = channelError(form.announcementChannelId); if (announce) e.announcementChannelId = announce;
  const dp = penaltyError(form.defaultPenalty); if (dp) e.defaultPenalty = dp;
  const tp = penaltyError(form.thirdPenalty); if (tp) e.thirdPenalty = tp;
  if (parsedIds.value.invalid.length) e.userIds = `ID không hợp lệ: ${parsedIds.value.invalid.slice(0, 5).join(', ')}${parsedIds.value.invalid.length > 5 ? '…' : ''}`;
  return e;
});

function buildPayload() {
  const payload = {
    title: form.title.trim(),
    description: form.description.trim(),
    scheduledAt: localInputToIso(form.scheduledAt),
    voiceUrl: form.voiceUrl.trim(),
    voiceChannelId: form.voiceChannelId.trim(),
    announcementChannelId: form.announcementChannelId.trim(),
    recordVoice: Boolean(form.recordVoice),
    defaultPenalty: Number(form.defaultPenalty),
    thirdPenalty: Number(form.thirdPenalty),
    notes: form.notes.trim(),
    requiredUserIds: parsedIds.value.ids,
  };
  const deadline = localInputToIso(form.attendanceDeadline);
  if (deadline) payload.attendanceDeadline = deadline;
  if (isEdit.value) payload.status = form.status;
  return payload;
}

async function save() {
  submitted.value = true;
  if (Object.keys(errors.value).length) return;
  saving.value = true;
  try {
    const payload = buildPayload();
    const saved = isEdit.value
      ? await MeetingsAPI.update(props.meeting.id, payload)
      : await MeetingsAPI.create(payload);
    toast.success(isEdit.value ? 'Đã cập nhật cuộc họp' : 'Đã tạo cuộc họp');
    emit('update:modelValue', false);
    emit('saved', saved);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể lưu cuộc họp'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Modal :model-value="modelValue" size="xl" :close-on-backdrop="false" @update:model-value="emit('update:modelValue', $event)">
    <template #title>{{ isEdit ? 'Sửa cuộc họp' : 'Tạo cuộc họp' }}</template>

    <form novalidate @submit.prevent="save">
      <div class="form-row">
        <label for="mt-title">Tiêu đề *</label>
        <input id="mt-title" v-model="form.title" maxlength="200" placeholder="VD: Họp tuần đội vận hành" :aria-invalid="submitted && !!errors.title" />
        <small v-if="submitted && errors.title" class="field-error">{{ errors.title }}</small>
      </div>

      <div class="form-row">
        <label for="mt-desc">Mô tả</label>
        <textarea id="mt-desc" v-model="form.description" maxlength="5000" placeholder="Nội dung / chương trình họp"></textarea>
      </div>

      <div class="grid-2">
        <div class="form-row">
          <label for="mt-at">Thời gian họp *</label>
          <input id="mt-at" v-model="form.scheduledAt" type="datetime-local" :aria-invalid="submitted && !!errors.scheduledAt" />
          <small v-if="submitted && errors.scheduledAt" class="field-error">{{ errors.scheduledAt }}</small>
        </div>
        <div class="form-row">
          <label for="mt-deadline">Hạn điểm danh</label>
          <input id="mt-deadline" v-model="form.attendanceDeadline" type="datetime-local" />
          <small v-if="submitted && errors.attendanceDeadline" class="field-error">{{ errors.attendanceDeadline }}</small>
          <small v-else class="muted2">Bỏ trống = giờ họp + 5 phút. Giờ theo múi giờ máy bạn.</small>
        </div>
      </div>

      <div class="grid-2">
        <div class="form-row">
          <label for="mt-vc">ID kênh Voice (Tự động điểm danh & Thư ký AI)</label>
          <input id="mt-vc" v-model="form.voiceChannelId" inputmode="numeric" maxlength="22" placeholder="Nhập ID kênh Voice (15–22 chữ số)" />
          <small v-if="submitted && errors.voiceChannelId" class="field-error">{{ errors.voiceChannelId }}</small>
          <small v-else class="muted2">Chỉ cần nhập ID kênh Voice, hệ thống tự động tạo link phòng họp.</small>
        </div>
        <div class="form-row">
          <label for="mt-ac">ID kênh thông báo</label>
          <input id="mt-ac" v-model="form.announcementChannelId" inputmode="numeric" maxlength="22" placeholder="ID kênh đăng thông báo & biên bản" />
          <small v-if="submitted && errors.announcementChannelId" class="field-error">{{ errors.announcementChannelId }}</small>
        </div>
      </div>

      <div class="form-row">
        <label for="mt-voice">Link phòng họp voice (Tùy chọn nếu đã điền ID kênh Voice)</label>
        <input id="mt-voice" v-model="form.voiceUrl" maxlength="2048" placeholder="https://discord.com/channels/..." :aria-invalid="submitted && !!errors.voiceUrl" />
        <small v-if="submitted && errors.voiceUrl" class="field-error">{{ errors.voiceUrl }}</small>
      </div>

      <div class="form-row ai-toggle-card">
        <label class="ai-toggle-label">
          <input v-model="form.recordVoice" type="checkbox" />
          <div>
            <strong>🎙️ Bật Thư ký AI vào kênh Voice ghi biên bản & tự động điểm danh</strong>
            <div class="muted2 text-sm">
              Bot tự vào phòng khi đến giờ G, điểm danh ngay khi thành viên vào Voice, chép lời tiếng Việt và tự rời phòng nếu trống người quá 3 phút.
            </div>
          </div>
        </label>
      </div>

      <div class="grid-2">
        <div class="form-row">
          <label for="mt-dp">Phạt mặc định (₫)</label>
          <input id="mt-dp" v-model.number="form.defaultPenalty" type="number" min="0" :max="MAX_PENALTY" step="1000" />
          <small v-if="submitted && errors.defaultPenalty" class="field-error">{{ errors.defaultPenalty }}</small>
        </div>
        <div class="form-row">
          <label for="mt-tp">Phạt từ lần 3 trong tháng (₫)</label>
          <input id="mt-tp" v-model.number="form.thirdPenalty" type="number" min="0" :max="MAX_PENALTY" step="1000" />
          <small v-if="submitted && errors.thirdPenalty" class="field-error">{{ errors.thirdPenalty }}</small>
        </div>
      </div>

      <div v-if="isEdit" class="form-row">
        <label for="mt-status">Trạng thái</label>
        <select id="mt-status" v-model="form.status">
          <option v-for="(meta, key) in MEETING_STATUS" :key="key" :value="key">{{ meta.label }}</option>
        </select>
      </div>

      <div class="form-row">
        <label for="mt-users">Người bắt buộc tham gia (Discord ID)</label>
        <textarea id="mt-users" v-model="form.userIdsText" placeholder="Mỗi dòng một ID, hoặc ngăn cách bằng dấu phẩy" :aria-invalid="submitted && !!errors.userIds" style="font-family: ui-monospace, monospace;"></textarea>
        <small v-if="errors.userIds" class="field-error">{{ errors.userIds }}</small>
        <small v-else class="muted2">
          {{ parsedIds.ids.length }} ID hợp lệ (15–22 chữ số).
          <template v-if="isEdit">Khi sửa chỉ thêm người mới, không gỡ người đã có.</template>
        </small>
      </div>

      <div class="form-row">
        <label for="mt-notes">Ghi chú</label>
        <textarea id="mt-notes" v-model="form.notes" maxlength="5000"></textarea>
      </div>
    </form>

    <template #actions="{ close }">
      <StButton variant="ghost" :disabled="saving" @click="close">Hủy</StButton>
      <StButton variant="primary" :disabled="saving" @click="save">{{ saving ? 'Đang lưu…' : isEdit ? 'Lưu thay đổi' : 'Tạo cuộc họp' }}</StButton>
    </template>
  </Modal>
</template>

<style scoped>
.field-error { color: var(--error); font-size: 12px; }
input[aria-invalid="true"], textarea[aria-invalid="true"] { border-color: var(--error); }
.ai-toggle-card { padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-2, rgba(255, 255, 255, 0.02)); }
.ai-toggle-label { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; margin: 0; }
.ai-toggle-label input[type="checkbox"] { width: 18px; height: 18px; margin-top: 2px; flex-shrink: 0; }
@media (max-width: 768px) { .grid-2 { grid-template-columns: 1fr; } }
</style>
