<script setup>
import { reactive, ref } from 'vue';
import { ChangelogsAPI } from '../../api/endpoints';
import { useToast } from '../../stores/toast';
import { errorMessage, useRequestGuard } from '../../composables/useAsync';
import { formatDateTime } from '../../utils/format';
import StButton from '../StButton.vue';
import Switch from '../Switch.vue';
import SkeletonBlock from '../SkeletonBlock.vue';

const toast = useToast();
const guard = useRequestGuard();

const open = ref(false);
const loaded = ref(false);
const loading = ref(false);
const saving = ref(false);
const reminding = ref(false);
const error = ref('');
const schedule = ref(null);
const admins = ref([]);
const form = reactive({ enabled: true, extraAdminIds: '', intervalDays: 3 });

const extraIdsError = () => {
  const raw = form.extraAdminIds.trim();
  if (!raw) return '';
  const parts = raw.split(/[\s,;]+/).filter(Boolean);
  const invalid = parts.some((id) => !/^\d{15,22}$/.test(id));
  return invalid ? 'Mỗi Discord User ID phải gồm 15–22 chữ số (cách nhau bằng dấu phẩy)' : '';
};

const intervalError = () => {
  const n = Number(form.intervalDays);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? '' : 'Chu kỳ phải là số nguyên từ 1 đến 90 ngày';
};

function apply(data) {
  const rawDays = Number(data?.intervalDays);
  const normalizedDays = !rawDays || rawDays === 10 ? 3 : rawDays;
  schedule.value = { ...data, intervalDays: normalizedDays };
  if (Array.isArray(data?.admins)) {
    admins.value = data.admins;
  }
  Object.assign(form, {
    enabled: !!data.enabled,
    extraAdminIds: data.channelId || '',
    intervalDays: normalizedDays,
  });
}

async function load() {
  const token = guard.next();
  loading.value = true;
  error.value = '';
  try {
    const data = await ChangelogsAPI.getSchedule();
    if (!guard.isCurrent(token)) return;
    apply(data);
    loaded.value = true;
  } catch (err) {
    if (guard.isCurrent(token)) error.value = errorMessage(err, 'Không tải được cấu hình lịch nhắc DM Admin');
  } finally {
    if (guard.isCurrent(token)) loading.value = false;
  }
}

function toggle() {
  open.value = !open.value;
  if (open.value && !loaded.value) void load();
}

async function save() {
  const problem = extraIdsError() || intervalError();
  if (problem) { toast.error(problem); return; }
  saving.value = true;
  try {
    const data = await ChangelogsAPI.updateSchedule({
      enabled: form.enabled,
      channelId: form.extraAdminIds.trim() || null,
      intervalDays: Number(form.intervalDays),
    });
    apply(data);
    toast.success('Đã lưu cấu hình lịch nhắc định kỳ gửi DM cho từng Admin');
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể lưu cấu hình'));
  } finally {
    saving.value = false;
  }
}

async function sendReminderNow() {
  const problem = extraIdsError();
  if (problem) {
    toast.error(problem);
    return;
  }
  reminding.value = true;
  try {
    const res = await ChangelogsAPI.remindNow({
      channelId: form.extraAdminIds.trim() || undefined,
      targetUserId: 'ALL',
    });
    if (res?.data) apply(res.data);
    const dm = res?.dmSummary;
    if (dm && dm.totalTargets > 0) {
      toast.success(
        `📨 Đã gửi thông báo qua Discord DMs cho ${dm.sentCount}/${dm.totalTargets} Admin (kèm nút 📝 Ghi Nhận Changelog / Update)!`
      );
    } else {
      toast.success('📨 Đã kích hoạt gửi Embed nhắc nhở qua Discord DMs cho các Admin!');
    }
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể gửi DM nhắc nhở sang Discord'));
  } finally {
    reminding.value = false;
  }
}
</script>

<template>
  <div class="card cs-panel">
    <button class="cs-toggle" :aria-expanded="open" aria-controls="cl-schedule-body" @click="toggle">
      <span class="material-symbols-outlined" aria-hidden="true">forward_to_inbox</span>
      <span class="flex-1">
        <strong>Chu kỳ nhắc từng Admin ghi Changelog qua Discord DMs (Embed + Modal)</strong>
        <span class="muted text-sm cs-sub">
          Định kỳ gửi tin nhắn riêng (DM) kèm nút [📝 Ghi Nhận Changelog / Update] để từng Admin tự do nhập Tên Cụm và thay đổi thẳng vào Database
        </span>
      </span>
      <span class="badge" :class="form.enabled ? 'badge-green' : 'badge-gray'">{{ form.intervalDays || 3 }} ngày/lần · Qua DM</span>
      <span class="material-symbols-outlined" aria-hidden="true">{{ open ? 'expand_less' : 'expand_more' }}</span>
    </button>

    <div v-if="open" id="cl-schedule-body" class="cs-body">
      <SkeletonBlock v-if="loading && !loaded" :lines="3" :height="28" :gap="12" />
      <div v-else-if="error" class="ops-alert tone-danger card" role="alert">
        <span class="material-symbols-outlined" aria-hidden="true">error</span>
        <span class="flex-1">{{ error }}</span>
        <StButton size="sm" @click="load">Thử lại</StButton>
      </div>
      <template v-else>
        <div class="grid-3">
          <div class="form-row">
            <label>Trạng thái tự động gửi DM</label>
            <Switch v-model="form.enabled">{{ form.enabled ? 'Đang bật gửi DM định kỳ' : 'Đang tắt' }}</Switch>
          </div>
          <div class="form-row">
            <label for="cs-extra-admins">Danh sách Admin nhận DM (Tự động + ID bổ sung)</label>
            <div v-if="admins.length" class="cs-admin-pills">
              <span v-for="adm in admins" :key="adm.discordId" class="cs-admin-pill" :title="`Discord ID: ${adm.discordId}`">
                👤 {{ adm.username }}
              </span>
            </div>
            <p v-else class="muted text-xs" style="margin: 0 0 6px;">
              Tự động gửi DM cho Chủ Server & toàn bộ Admin trong Discord/Database.
            </p>
            <input
              id="cs-extra-admins"
              v-model="form.extraAdminIds"
              placeholder="Thêm Discord User ID của Admin khác (tùy chọn, cách nhau dấu phẩy)"
            />
            <small v-if="extraIdsError()" class="field-error">{{ extraIdsError() }}</small>
          </div>
          <div class="form-row">
            <label for="cs-interval">Chu kỳ nhắc (ngày)</label>
            <input id="cs-interval" v-model.number="form.intervalDays" type="number" min="1" max="90" step="1" />
            <small v-if="intervalError()" class="field-error">{{ intervalError() }}</small>
          </div>
        </div>
        <p v-if="schedule" class="muted text-sm cs-meta">
          Nhắc DM gần nhất: {{ schedule.lastRemindedAt ? formatDateTime(schedule.lastRemindedAt) : 'Chưa gửi' }}
          · Nhắc kế tiếp: {{ schedule.nextReminderAt ? formatDateTime(schedule.nextReminderAt) : 'Khi đến chu kỳ' }}
          · Đang nhận diện: <strong>{{ admins.length }} Admin</strong>
        </p>
        <div class="flex gap-2" style="flex-wrap: wrap;">
          <StButton variant="primary" size="sm" :disabled="saving" @click="save">
            <span class="material-symbols-outlined symbol-sm">save</span>
            {{ saving ? 'Đang lưu…' : 'Lưu cấu hình lịch 3 ngày' }}
          </StButton>
          <StButton variant="ghost" size="sm" :disabled="reminding" @click="sendReminderNow">
            <span class="material-symbols-outlined symbol-sm">forward_to_inbox</span>
            {{ reminding ? 'Đang gửi DM cho các Admin…' : '📨 Gửi DM Nhắc Tất Cả Admin Ngay' }}
          </StButton>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.cs-panel { padding: 0; }
.cs-toggle {
  display: flex; align-items: center; gap: 12px; width: 100%; padding: 14px 18px;
  background: none; border: 0; color: inherit; font: inherit; text-align: left; cursor: pointer; border-radius: inherit;
}
.cs-toggle:hover { background: var(--surface-variant); }
.cs-sub { display: block; }
.cs-body { padding: 4px 18px 18px; }
.cs-meta { margin: 0 0 14px; }
.cs-admin-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}
.cs-admin-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  background: var(--primary-soft, rgba(10, 132, 255, 0.14));
  color: var(--primary, #38bdf8);
  border: 1px solid rgba(56, 189, 248, 0.28);
}
.field-error { color: var(--error); font-size: 12px; }
@media (max-width: 768px) { .grid-3 { grid-template-columns: 1fr; } }
</style>
