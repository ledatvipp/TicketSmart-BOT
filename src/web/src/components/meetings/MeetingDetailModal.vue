<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { MeetingsAPI } from '../../api/endpoints';
import { useToast } from '../../stores/toast';
import { useAuth } from '../../stores/auth';
import { errorMessage, useRequestGuard } from '../../composables/useAsync';
import { formatCurrencyVnd, formatDateTime } from '../../utils/format';
import { meetingStatusMeta, recordingStatusMeta, safeHttpUrl } from '../../utils/meetingMeta';
import Modal from '../Modal.vue';
import StButton from '../StButton.vue';
import SkeletonBlock from '../SkeletonBlock.vue';
import SafeMarkdown from '../SafeMarkdown.vue';
import AttendanceBar from './AttendanceBar.vue';
import MeetingAttendeeTable from './MeetingAttendeeTable.vue';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  meetingId: { type: String, default: '' },
  refreshTick: { type: Number, default: 0 },
});
const emit = defineEmits(['update:modelValue', 'edit', 'deleted', 'changed']);

const auth = useAuth();
const toast = useToast();
const guard = useRequestGuard();

const meeting = ref(null);
const loading = ref(false);
const error = ref('');
const summarizing = ref(false);
const endingSession = ref(false);
const cancelling = ref(false);
const deleting = ref(false);
let finalizePollTimer = null;
let finalizePollAttempts = 0;

function stopFinalizePolling() {
  if (finalizePollTimer) {
    clearTimeout(finalizePollTimer);
    finalizePollTimer = null;
  }
  finalizePollAttempts = 0;
}

function scheduleFinalizePolling() {
  stopFinalizePolling();
  const tick = async () => {
    if (!props.modelValue || !meeting.value) return;
    if (!['STOP_REQUESTED', 'PROCESSING'].includes(meeting.value.recordingStatus) || meeting.value.status === 'COMPLETED' || meeting.value.status === 'CANCELLED') {
      stopFinalizePolling();
      return;
    }
    finalizePollAttempts += 1;
    await load({ silent: true });
    if (meeting.value?.status === 'COMPLETED' || meeting.value?.status === 'CANCELLED') {
      toast.success('Thư ký AI đã xuất xong Biên bản cuộc họp!');
      emit('changed');
      stopFinalizePolling();
      return;
    }
    if (finalizePollAttempts < 12) {
      finalizePollTimer = setTimeout(() => { void tick(); }, 3000);
    }
  };
  finalizePollTimer = setTimeout(() => { void tick(); }, 3000);
}

const canControlMeeting = computed(() => Boolean(meeting.value && !['COMPLETED', 'CANCELLED'].includes(meeting.value.status)));

const status = computed(() => meetingStatusMeta(meeting.value?.status));
const recStatus = computed(() => recordingStatusMeta(meeting.value?.recordingStatus));
const voiceUrl = computed(() => safeHttpUrl(meeting.value?.voiceUrl));

const transcriptSegments = computed(() => {
  const segs = meeting.value?.transcriptSegments;
  return Array.isArray(segs) ? segs : [];
});

const hasTranscript = computed(() => (
  transcriptSegments.value.length > 0 || Boolean(String(meeting.value?.transcriptText || '').trim())
));

function formatClock(iso) {
  if (!iso) return '00:00:00';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '00:00:00';
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function downloadTranscriptTxt() {
  if (!meeting.value) return;
  const lines = transcriptSegments.value.length > 0
    ? transcriptSegments.value.map((s) => `[${formatClock(s.startedAt)}] ${s.speakerName || s.discordName || s.speakerId || s.discordId}: ${s.content}`)
    : [String(meeting.value.transcriptText || '').trim()];

  const header = [
    '============================================================',
    `BIÊN BẢN LỜI THOẠI CUỘC HỌP: ${meeting.value.title || 'Cuộc họp'}`,
    `Thời gian: ${formatDateTime(meeting.value.scheduledAt)}`,
    '============================================================',
    '',
  ];

  const blob = new Blob([header.concat(lines).join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `bien-ban-loi-thoai-${String(meeting.value.id).slice(-8)}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function load({ silent = false } = {}) {
  if (!props.meetingId) return;
  const token = guard.next();
  if (!silent) { loading.value = true; meeting.value = null; }
  error.value = '';
  try {
    const data = await MeetingsAPI.get(props.meetingId);
    if (guard.isCurrent(token)) meeting.value = data;
  } catch (err) {
    if (!guard.isCurrent(token)) return;
    if (err?.response?.status === 404) {
      emit('update:modelValue', false);
      emit('deleted', props.meetingId);
      return;
    }
    if (!silent || !meeting.value) error.value = errorMessage(err, 'Không tải được chi tiết cuộc họp');
  } finally {
    if (guard.isCurrent(token)) loading.value = false;
  }
}

function onAttendeeUpdated(updated) {
  if (meeting.value) {
    meeting.value = {
      ...meeting.value,
      attendees: meeting.value.attendees.map((item) => (item.discordId === updated.discordId ? { ...item, ...updated } : item)),
    };
  }
  emit('changed');
}

async function summarize() {
  summarizing.value = true;
  try {
    const data = await MeetingsAPI.summarizeAi(props.meetingId);
    const summary = data?.aiSummary ?? data?.meeting?.aiSummary ?? '';
    if (meeting.value) meeting.value = { ...meeting.value, aiSummary: summary };
    toast.success('Đã tạo biên bản AI');
    emit('changed');
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể tạo biên bản AI'));
  } finally {
    summarizing.value = false;
  }
}

async function endSessionNow() {
  if (!meeting.value || endingSession.value) return;
  if (!confirm(`Kết thúc cuộc họp "${meeting.value.title}" ngay và xuất Biên Bản AI?`)) return;
  endingSession.value = true;
  try {
    const res = await MeetingsAPI.endSession(meeting.value.id);
    if (res?.meeting) {
      meeting.value = res.meeting;
    }
    if (res?.awaitingBotFinalize) {
      toast.info('Đã gửi tín hiệu kết thúc — Thư ký AI đang rời Voice & xuất Biên bản…');
      scheduleFinalizePolling();
    } else {
      toast.success('Đã kết thúc cuộc họp & xuất Biên Bản AI!');
    }
    emit('changed');
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể kết thúc cuộc họp'));
  } finally {
    endingSession.value = false;
  }
}

async function cancelMeetingNow() {
  if (!meeting.value || cancelling.value) return;
  const reasonInput = window.prompt(`Nhập lý do hủy lịch họp "${meeting.value.title}" (có thể bỏ trống):`, '');
  if (reasonInput === null) return;
  cancelling.value = true;
  try {
    const updated = await MeetingsAPI.cancel(meeting.value.id, { reason: reasonInput.trim() });
    meeting.value = updated;
    stopFinalizePolling();
    toast.success('Đã hủy lịch họp và gỡ toàn bộ phạt điểm danh');
    emit('changed');
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể hủy cuộc họp'));
  } finally {
    cancelling.value = false;
  }
}

async function remove() {
  if (!meeting.value || !confirm(`Xóa cuộc họp "${meeting.value.title}"? Hành động này không thể hoàn tác.`)) return;
  deleting.value = true;
  try {
    await MeetingsAPI.remove(meeting.value.id);
    toast.success('Đã xóa cuộc họp');
    emit('update:modelValue', false);
    emit('deleted', meeting.value.id);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể xóa cuộc họp'));
  } finally {
    deleting.value = false;
  }
}

watch(() => [props.modelValue, props.meetingId], ([open]) => {
  stopFinalizePolling();
  if (open) void load();
  else guard.invalidate();
}, { immediate: true });
watch(() => props.refreshTick, () => { if (props.modelValue && meeting.value) void load({ silent: true }); });
onBeforeUnmount(() => stopFinalizePolling());
</script>

<template>
  <Modal :model-value="modelValue" size="xl" @update:model-value="emit('update:modelValue', $event)">
    <template #title>
      <span class="md-title">{{ meeting?.title || 'Chi tiết cuộc họp' }}</span>
      <span v-if="meeting" class="badge md-badge" :class="status.badge">{{ status.label }}</span>
      <span v-if="meeting?.recordVoice !== false && meeting?.recordingStatus && meeting.recordingStatus !== 'IDLE'" class="badge md-badge" :class="recStatus.badge">
        {{ recStatus.label }}
      </span>
    </template>

    <SkeletonBlock v-if="loading" :lines="6" :height="28" :gap="12" />
    <div v-else-if="error" class="card ops-alert tone-danger" role="alert">
      <span class="material-symbols-outlined" aria-hidden="true">error</span>
      <span class="flex-1">{{ error }}</span>
      <StButton size="sm" @click="load()">Thử lại</StButton>
    </div>

    <template v-else-if="meeting">
      <dl class="ops-kv md-kv">
        <div><dt>Thời gian họp</dt><dd>{{ formatDateTime(meeting.scheduledAt) }}</dd></div>
        <div><dt>Hạn điểm danh</dt><dd>{{ meeting.attendanceDeadline ? formatDateTime(meeting.attendanceDeadline) : '—' }}</dd></div>
        <div>
          <dt>Phòng họp</dt>
          <dd>
            <a v-if="voiceUrl" :href="voiceUrl" target="_blank" rel="noopener noreferrer" class="md-link">{{ voiceUrl }}</a>
            <span v-else>{{ meeting.voiceUrl || '—' }}</span>
          </dd>
        </div>
        <div><dt>Thư ký AI Voice</dt><dd>{{ meeting.recordVoice !== false ? `Bật (${recStatus.label})` : 'Tắt' }}</dd></div>
        <div><dt>Người tạo</dt><dd>{{ meeting.creatorName || meeting.creatorId || '—' }}</dd></div>
        <div><dt>Phạt mặc định</dt><dd>{{ formatCurrencyVnd(meeting.defaultPenalty) }}</dd></div>
        <div><dt>Phạt từ lần 3 trong tháng</dt><dd>{{ formatCurrencyVnd(meeting.thirdPenalty) }}</dd></div>
        <div v-if="meeting.voiceChannelId"><dt>ID kênh voice</dt><dd><code>{{ meeting.voiceChannelId }}</code></dd></div>
        <div v-if="meeting.announcementChannelId"><dt>ID kênh thông báo</dt><dd><code>{{ meeting.announcementChannelId }}</code></dd></div>
      </dl>

      <section v-if="meeting.description" class="md-section">
        <h3 class="ops-section-title">Mô tả</h3>
        <p class="md-text">{{ meeting.description }}</p>
      </section>
      <section v-if="meeting.notes" class="md-section">
        <h3 class="ops-section-title">Ghi chú</h3>
        <p class="md-text">{{ meeting.notes }}</p>
      </section>

      <section class="md-section">
        <h3 class="ops-section-title">Điểm danh ({{ meeting.attendees.length }} người)</h3>
        <AttendanceBar :attendees="meeting.attendees" />
        <div class="md-table">
          <MeetingAttendeeTable
            :meeting-id="meeting.id"
            :attendees="meeting.attendees"
            :can-edit="auth.isAdmin"
            @updated="onAttendeeUpdated"
          />
        </div>
      </section>

      <section class="md-section">
        <div class="ops-card-head">
          <h3 class="ops-section-title">📑 Biên bản Cuộc họp AI</h3>
          <StButton v-if="auth.isAdmin" size="sm" :disabled="summarizing" @click="summarize">
            <span class="material-symbols-outlined symbol-sm" aria-hidden="true">auto_awesome</span>
            {{ summarizing ? 'Đang tổng hợp…' : meeting.aiSummary ? 'Tổng hợp lại' : 'Tạo Biên bản AI' }}
          </StButton>
        </div>
        <div v-if="meeting.aiSummary" class="card md-summary"><SafeMarkdown :text="meeting.aiSummary" /></div>
        <p v-else class="muted text-sm">Chưa có biên bản.{{ auth.isAdmin ? ' Biên bản sẽ tự động xuất khi kết thúc họp Voice hoặc bấm “Tạo Biên bản AI”.' : '' }}</p>
      </section>

      <section class="md-section">
        <div class="ops-card-head">
          <h3 class="ops-section-title">📜 Lời thoại cuộc họp ({{ transcriptSegments.length }} lượt nói)</h3>
          <StButton v-if="hasTranscript" size="sm" variant="ghost" @click="downloadTranscriptTxt">
            <span class="material-symbols-outlined symbol-sm" aria-hidden="true">download</span>
            Tải .txt
          </StButton>
        </div>
        <div v-if="transcriptSegments.length > 0" class="card md-transcript">
          <div v-for="seg in transcriptSegments" :key="seg.id" class="md-seg">
            <span class="md-seg-time">[{{ formatClock(seg.startedAt) }}]</span>
            <strong class="md-seg-speaker">{{ seg.speakerName || seg.discordName || seg.speakerId || seg.discordId }}:</strong>
            <span class="md-seg-content">{{ seg.content }}</span>
          </div>
        </div>
        <pre v-else-if="meeting.transcriptText" class="card md-transcript md-transcript-raw">{{ meeting.transcriptText }}</pre>
        <p v-else class="muted text-sm">Chưa có lời thoại giọng nói nào được ghi nhận trong phiên họp này.</p>
      </section>
    </template>

    <template #actions="{ close }">
      <StButton
        v-if="auth.isAdmin && canControlMeeting"
        variant="primary"
        :disabled="endingSession || cancelling || meeting?.recordingStatus === 'STOP_REQUESTED'"
        @click="endSessionNow"
      >
        <span class="material-symbols-outlined symbol-sm" aria-hidden="true">stop_circle</span>
        {{ meeting?.recordingStatus === 'STOP_REQUESTED' ? 'Đang xuất biên bản…' : endingSession ? 'Đang kết thúc…' : 'Kết thúc họp & Xuất Biên Bản AI' }}
      </StButton>
      <StButton
        v-if="auth.isAdmin && canControlMeeting"
        variant="ghost"
        :disabled="cancelling || endingSession"
        @click="cancelMeetingNow"
      >
        <span class="material-symbols-outlined symbol-sm" aria-hidden="true">event_busy</span>
        {{ cancelling ? 'Đang hủy…' : 'Hủy lịch họp' }}
      </StButton>
      <StButton v-if="auth.isAdmin && meeting" variant="danger" :disabled="deleting" @click="remove">
        <span class="material-symbols-outlined symbol-sm" aria-hidden="true">delete</span> Xóa
      </StButton>
      <StButton v-if="auth.isAdmin && meeting" @click="emit('edit', meeting)">
        <span class="material-symbols-outlined symbol-sm" aria-hidden="true">edit</span> Sửa
      </StButton>
      <StButton variant="ghost" @click="close">Đóng</StButton>
    </template>
  </Modal>
</template>

<style scoped>
.md-title { overflow-wrap: anywhere; }
.md-badge { margin-left: 8px; vertical-align: middle; }
.md-kv { margin-bottom: 18px; }
.md-link { color: var(--primary); }
.md-section { margin-top: 18px; }
.md-section .ops-section-title { margin-bottom: 10px; }
.md-section .ops-card-head { margin-bottom: 8px; }
.md-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; }
.md-table { margin-top: 12px; }
.md-summary { padding: 14px 16px; }
.md-transcript { max-height: 300px; overflow-y: auto; padding: 12px 14px; display: grid; gap: 8px; font-size: 13px; line-height: 1.5; }
.md-transcript-raw { margin: 0; white-space: pre-wrap; font-family: inherit; }
.md-seg { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; }
.md-seg-time { font-family: ui-monospace, monospace; font-size: 11.5px; color: var(--muted, #8b949e); flex-shrink: 0; }
.md-seg-speaker { color: var(--primary); flex-shrink: 0; }
.md-seg-content { overflow-wrap: anywhere; }
</style>
