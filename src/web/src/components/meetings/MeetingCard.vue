<script setup>
import { computed } from 'vue';
import { formatDateTime, formatRelative } from '../../utils/format';
import { meetingStatusMeta, safeHttpUrl } from '../../utils/meetingMeta';
import AttendanceBar from './AttendanceBar.vue';

const props = defineProps({ meeting: { type: Object, required: true } });
const emit = defineEmits(['open']);

const status = computed(() => meetingStatusMeta(props.meeting.status));
const voiceUrl = computed(() => safeHttpUrl(props.meeting.voiceUrl));
</script>

<template>
  <article
    class="card card-hover meeting-card"
    role="button"
    tabindex="0"
    :aria-label="`Xem chi tiết cuộc họp ${meeting.title}`"
    @click="emit('open', meeting)"
    @keydown.enter.self.prevent="emit('open', meeting)"
    @keydown.space.self.prevent="emit('open', meeting)"
  >
    <header class="meeting-head">
      <h3 class="meeting-title">{{ meeting.title }}</h3>
      <div class="meeting-badges">
        <span v-if="meeting.recordingStatus === 'RECORDING'" class="badge badge-red">🔴 Thu âm AI</span>
        <span class="badge" :class="status.badge">{{ status.label }}</span>
      </div>
    </header>

    <div class="meeting-time muted text-sm">
      <span class="material-symbols-outlined symbol-sm" aria-hidden="true">schedule</span>
      <time :datetime="meeting.scheduledAt">{{ formatDateTime(meeting.scheduledAt) }}</time>
      <span class="muted2">· {{ formatRelative(meeting.scheduledAt) }}</span>
    </div>

    <AttendanceBar :attendees="meeting.attendees || []" compact />

    <footer class="meeting-foot text-sm">
      <a
        v-if="voiceUrl"
        :href="voiceUrl"
        class="meeting-link"
        target="_blank"
        rel="noopener noreferrer"
        @click.stop
      >
        <span class="material-symbols-outlined symbol-sm" aria-hidden="true">headset_mic</span> Vào phòng họp
      </a>
      <span v-else class="muted2">Chưa có link phòng họp hợp lệ</span>
      <span class="muted2">{{ (meeting.attendees || []).length }} người</span>
    </footer>
  </article>
</template>

<style scoped>
.meeting-card { display: grid; gap: 12px; cursor: pointer; align-content: start; }
.meeting-card:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.meeting-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.meeting-badges { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; flex-shrink: 0; }
.meeting-title { margin: 0; font-size: 15px; line-height: 1.35; overflow-wrap: anywhere; }
.meeting-head .badge { flex-shrink: 0; }
.meeting-time { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.meeting-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.meeting-link { display: inline-flex; align-items: center; gap: 4px; color: var(--primary); text-decoration: none; font-weight: 600; }
.meeting-link:hover { text-decoration: underline; }
</style>
