<script setup>
import { computed, onMounted, ref } from 'vue';
import { AuthAPI } from '../api/endpoints';
import { useAuth } from '../stores/auth';
import { useToast } from '../stores/toast';
import { formatDateTime, formatRelative } from '../utils/format';
import StButton from '../components/StButton.vue';
import EmptyState from '../components/EmptyState.vue';
import SkeletonBlock from '../components/SkeletonBlock.vue';

const auth = useAuth();
const toast = useToast();
const sessions = ref([]);
const loading = ref(true);
const busyId = ref('');
const loggingOutAll = ref(false);

const permissionCount = computed(() => (auth.isAdmin ? 'Toàn quyền' : Object.values(auth.user?.permissions || {}).filter(Boolean).length));
const otherSessions = computed(() => sessions.value.filter((session) => !session.current));

async function load() {
  loading.value = true;
  try {
    sessions.value = await AuthAPI.sessions();
  } catch {
    toast.error('Không tải được danh sách phiên đăng nhập');
  } finally {
    loading.value = false;
  }
}

async function revoke(session) {
  if (!confirm(`Đăng xuất thiết bị "${session.device}"${session.ip ? ` (${session.ip})` : ''}?`)) return;
  busyId.value = session.id;
  try {
    await AuthAPI.revokeSession(session.id);
    sessions.value = sessions.value.filter((item) => item.id !== session.id);
    toast.success('Đã đăng xuất thiết bị');
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không thể thu hồi phiên');
  } finally {
    busyId.value = '';
  }
}

async function logoutEverywhere() {
  if (!confirm('Đăng xuất khỏi TẤT CẢ thiết bị, kể cả thiết bị này?')) return;
  loggingOutAll.value = true;
  try {
    await AuthAPI.logoutAll();
    await auth.logout();
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không thể đăng xuất mọi thiết bị');
    loggingOutAll.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="ops-page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Tài khoản của tôi</h1>
        <p class="page-sub">Thông tin đăng nhập và các thiết bị đang truy cập dashboard</p>
      </div>
    </div>

    <div class="card account-card">
      <img v-if="auth.user?.avatar" :src="auth.user.avatar" alt="" class="account-avatar" />
      <div v-else class="account-avatar account-avatar-fallback">{{ (auth.user?.username || '?')[0].toUpperCase() }}</div>
      <div class="flex-1">
        <div class="account-name">{{ auth.user?.username }}</div>
        <div class="muted text-sm">Discord ID: <code>{{ auth.user?.discordId }}</code></div>
      </div>
      <div class="account-meta">
        <span class="badge badge-brand">{{ auth.user?.role }}</span>
        <span class="muted text-sm">Quyền: {{ permissionCount }}</span>
      </div>
    </div>

    <div class="card ops-list-card">
      <div class="ops-card-head">
        <div>
          <h3 class="ops-section-title">Phiên đăng nhập</h3>
          <p class="muted text-sm" style="margin: 0;">Nếu thấy thiết bị lạ, hãy đăng xuất thiết bị đó ngay và đổi mật khẩu/tài khoản Discord.</p>
        </div>
        <StButton variant="danger" size="sm" :disabled="loggingOutAll || loading" @click="logoutEverywhere">
          <span class="material-symbols-outlined symbol-sm">logout</span> Đăng xuất mọi thiết bị
        </StButton>
      </div>

      <SkeletonBlock v-if="loading" :lines="3" :height="52" :gap="12" />
      <EmptyState v-else-if="!sessions.length" icon="devices" title="Không có phiên nào đang hoạt động" />
      <ul v-else class="ops-list">
        <li v-for="session in sessions" :key="session.id" class="ops-list-item session-row" :class="{ current: session.current }">
          <span class="material-symbols-outlined session-icon" aria-hidden="true">{{ /Android|iOS/.test(session.device) ? 'smartphone' : 'computer' }}</span>
          <div class="flex-1">
            <div class="session-title">
              {{ session.device }}
              <span v-if="session.current" class="badge badge-green">Thiết bị này</span>
            </div>
            <div class="muted text-sm">
              <code>{{ session.ip || 'IP không rõ' }}</code> ·
              hoạt động <time :title="formatDateTime(session.lastUsedAt)">{{ formatRelative(session.lastUsedAt) }}</time> ·
              đăng nhập {{ formatDateTime(session.createdAt) }}
            </div>
          </div>
          <button
            v-if="!session.current"
            class="btn btn-ghost btn-sm"
            :disabled="busyId === session.id"
            @click="revoke(session)"
          >Đăng xuất</button>
        </li>
      </ul>
      <p v-if="!loading && otherSessions.length === 0 && sessions.length" class="muted text-sm" style="margin: 14px 0 0;">
        Không có thiết bị nào khác đang đăng nhập.
      </p>
    </div>
  </section>
</template>
