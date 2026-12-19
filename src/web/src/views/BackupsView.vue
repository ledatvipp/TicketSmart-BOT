<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { BackupsAPI } from '../api/endpoints';
import { on } from '../socket';
import { useAuth } from '../stores/auth';
import { useToast } from '../stores/toast';
import { formatBytes, formatDateTime, formatNumber, formatRelative } from '../utils/format';
import StButton from '../components/StButton.vue';
import Tabs from '../components/Tabs.vue';
import StatCard from '../components/StatCard.vue';
import StatusBadge from '../components/StatusBadge.vue';
import EmptyState from '../components/EmptyState.vue';
import SkeletonBlock from '../components/SkeletonBlock.vue';
import Modal from '../components/Modal.vue';
import Switch from '../components/Switch.vue';

const auth = useAuth();
const toast = useToast();

const TABS = [
  { value: 'snapshots', label: 'Bản sao lưu (Snapshots)', icon: 'backup' },
  { value: 'restores', label: 'Lịch sử Khôi phục', icon: 'restore' },
  { value: 'policy', label: 'Auto-Backup & Anti-Nuke', icon: 'shield_lock' },
];

const KIND_LABELS = {
  FULL: 'Toàn diện (Guild + Bot)',
  GUILD: 'Discord Guild',
  BOT: 'Cấu hình Bot',
};

const TRIGGER_LABELS = {
  MANUAL: 'Thủ công',
  SCHEDULED: 'Tự động định kỳ',
  PRE_RESTORE: 'Trước khôi phục',
  ANTI_NUKE: 'Khẩn cấp Anti-Nuke',
  IMPORTED: 'Nhập từ file',
};

const BOT_SCOPE_OPTIONS = [
  { key: 'guildConfig', label: 'Cấu hình chung (GuildConfig, AI, Level, SLA)' },
  { key: 'clusters', label: 'Danh sách Cụm máy chủ (Clusters)' },
  { key: 'options', label: 'Loại Ticket & Form câu hỏi (Options)' },
  { key: 'staff', label: 'Nhân sự & Phân quyền (Staff)' },
  { key: 'faqs', label: 'Câu hỏi thường gặp (FAQs)' },
  { key: 'cannedResponses', label: 'Mẫu câu trả lời nhanh (Canned)' },
  { key: 'autoTagRules', label: 'Quy tắc gắn thẻ tự động (Auto-Tag)' },
  { key: 'knowledge', label: 'Cơ sở tri thức AI (Knowledge Base)' },
  { key: 'changelogSchedule', label: 'Lịch nhắc nhở Changelog' },
  { key: 'webhooks', label: 'Cấu hình Webhooks' },
];

const tab = ref('snapshots');
const overview = ref(null);
const loadingOverview = ref(true);

const backups = ref([]);
const backupsTotal = ref(0);
const loadingBackups = ref(false);
const filters = reactive({ kind: '', pinned: '' });

// Create Backup Modal
const showCreateModal = ref(false);
const creating = ref(false);
const createForm = reactive({
  kind: 'FULL',
  name: '',
  description: '',
  pinned: true,
  includeSqlite: true,
});

// Import Backup Modal
const showImportModal = ref(false);
const importing = ref(false);
const importForm = reactive({
  name: '',
  pinned: true,
  rawJson: '',
});

// Detail / Diff / Restore Modal
const showDetailModal = ref(false);
const loadingDetail = ref(false);
const activeBackup = ref(null);
const restoring = ref(false);
const restoreForm = reactive({
  target: 'FULL',
  guildMode: 'SAFE_MERGE',
  autoRemapIds: true,
  createPreBackup: true,
  botScopes: BOT_SCOPE_OPTIONS.map((s) => s.key),
});

// Policy Form
const savingPolicy = ref(false);
const policyForm = reactive({
  autoBackupEnabled: true,
  intervalHours: 24,
  retentionCount: 15,
  includeSqliteSnapshot: true,
  preRestoreSnapshot: true,
  antiNukeEnabled: true,
  antiNukeMaxChannelDelete: 3,
  antiNukeMaxRoleDelete: 3,
  antiNukeMaxBanKick: 5,
  antiNukeWindowSeconds: 30,
  antiNukeAction: 'QUARANTINE',
  whitelistedUserIdsText: '',
  alertChannelId: '',
});

const unbinders = [];

function syncPolicyForm(policy) {
  if (!policy) return;
  policyForm.autoBackupEnabled = Boolean(policy.autoBackupEnabled);
  policyForm.intervalHours = Number(policy.intervalHours || 24);
  policyForm.retentionCount = Number(policy.retentionCount || 15);
  policyForm.includeSqliteSnapshot = Boolean(policy.includeSqliteSnapshot);
  policyForm.preRestoreSnapshot = Boolean(policy.preRestoreSnapshot);
  policyForm.antiNukeEnabled = Boolean(policy.antiNukeEnabled);
  policyForm.antiNukeMaxChannelDelete = Number(policy.antiNukeMaxChannelDelete || 3);
  policyForm.antiNukeMaxRoleDelete = Number(policy.antiNukeMaxRoleDelete || 3);
  policyForm.antiNukeMaxBanKick = Number(policy.antiNukeMaxBanKick || 5);
  policyForm.antiNukeWindowSeconds = Number(policy.antiNukeWindowSeconds || 30);
  policyForm.antiNukeAction = policy.antiNukeAction || 'QUARANTINE';
  policyForm.whitelistedUserIdsText = Array.isArray(policy.whitelistedUserIds)
    ? policy.whitelistedUserIds.join(', ')
    : '';
  policyForm.alertChannelId = policy.alertChannelId || '';
}

async function loadOverview() {
  loadingOverview.value = true;
  try {
    const data = await BackupsAPI.overview();
    overview.value = data;
    syncPolicyForm(data.policy);
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không tải được tổng quan sao lưu');
  } finally {
    loadingOverview.value = false;
  }
}

async function loadBackups() {
  loadingBackups.value = true;
  try {
    const params = { limit: 50, offset: 0 };
    if (filters.kind) params.kind = filters.kind;
    if (filters.pinned !== '') params.pinned = filters.pinned;
    const data = await BackupsAPI.list(params);
    backups.value = data.items || [];
    backupsTotal.value = data.total || 0;
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không tải được danh sách bản sao lưu');
  } finally {
    loadingBackups.value = false;
  }
}

function openCreateModal() {
  createForm.kind = 'FULL';
  createForm.name = '';
  createForm.description = '';
  createForm.pinned = true;
  createForm.includeSqlite = true;
  showCreateModal.value = true;
}

async function submitCreateBackup() {
  creating.value = true;
  try {
    const created = await BackupsAPI.create({ ...createForm });
    toast.success(`Đã tạo bản sao lưu "${created.name}"`);
    showCreateModal.value = false;
    await Promise.all([loadOverview(), loadBackups()]);
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không thể tạo bản sao lưu');
  } finally {
    creating.value = false;
  }
}

function onImportFileSelected(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    importForm.rawJson = String(reader.result || '');
    if (!importForm.name) {
      importForm.name = file.name.replace(/\.json$/i, '');
    }
  };
  reader.readAsText(file);
}

async function submitImportBackup() {
  if (!importForm.rawJson.trim()) {
    toast.error('Vui lòng chọn file .json hoặc dán nội dung JSON backup');
    return;
  }
  importing.value = true;
  try {
    let parsed;
    try {
      parsed = JSON.parse(importForm.rawJson);
    } catch {
      toast.error('Nội dung file không phải JSON hợp lệ');
      importing.value = false;
      return;
    }
    const created = await BackupsAPI.importBackup({
      name: importForm.name,
      pinned: importForm.pinned,
      data: parsed,
    });
    toast.success(`Đã nhập bản sao lưu "${created.name}"`);
    showImportModal.value = false;
    importForm.rawJson = '';
    await Promise.all([loadOverview(), loadBackups()]);
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không thể nhập bản sao lưu');
  } finally {
    importing.value = false;
  }
}

async function openBackupDetail(item) {
  showDetailModal.value = true;
  loadingDetail.value = true;
  activeBackup.value = item;
  restoreForm.target = item.kind || 'FULL';
  restoreForm.guildMode = 'SAFE_MERGE';
  restoreForm.autoRemapIds = true;
  restoreForm.createPreBackup = true;
  restoreForm.botScopes = BOT_SCOPE_OPTIONS.map((s) => s.key);

  try {
    activeBackup.value = await BackupsAPI.get(item.id, { diff: 'true' });
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không tải được chi tiết bản sao lưu');
  } finally {
    loadingDetail.value = false;
  }
}

async function togglePin(item) {
  try {
    const updated = await BackupsAPI.togglePin(item.id, !item.pinned);
    const idx = backups.value.findIndex((b) => b.id === item.id);
    if (idx !== -1) backups.value[idx] = updated;
    if (activeBackup.value?.id === item.id) activeBackup.value.pinned = updated.pinned;
    toast.success(updated.pinned ? 'Đã ghim bảo vệ bản sao lưu' : 'Đã bỏ ghim bản sao lưu');
    void loadOverview();
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không thể thay đổi trạng thái ghim');
  }
}

async function removeBackup(item) {
  if (item.pinned) {
    toast.error('Bản sao lưu đang được Ghim bảo vệ. Hãy bỏ ghim trước khi xóa.');
    return;
  }
  if (!confirm(`Xóa vĩnh viễn bản sao lưu "${item.name}"?`)) return;
  try {
    await BackupsAPI.remove(item.id);
    backups.value = backups.value.filter((b) => b.id !== item.id);
    if (activeBackup.value?.id === item.id) showDetailModal.value = false;
    toast.success('Đã xóa bản sao lưu');
    void loadOverview();
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không thể xóa bản sao lưu');
  }
}

async function downloadFile(item, format = 'json') {
  try {
    await BackupsAPI.downloadExport(item.id, format, auth.token);
    toast.success(`Đang tải file sao lưu (${format.toUpperCase()})`);
  } catch (err) {
    toast.error(err?.message || 'Không thể tải file sao lưu');
  }
}

async function executeRestore() {
  if (!activeBackup.value) return;
  const modeLabel = restoreForm.guildMode === 'FULL_SYNC'
    ? 'Đồng bộ Toàn diện (Tái tạo + xóa kênh lạ, giữ kênh Ticket)'
    : 'Khôi phục An toàn (Tái tạo kênh/role bị mất & sửa quyền)';

  if (!confirm(`Xác nhận khôi phục từ "${activeBackup.value.name}"?\n• Phạm vi: ${restoreForm.target}\n• Chế độ Guild: ${modeLabel}`)) {
    return;
  }

  restoring.value = true;
  try {
    const log = await BackupsAPI.restore(activeBackup.value.id, {
      target: restoreForm.target,
      guildMode: restoreForm.guildMode,
      botScopes: restoreForm.botScopes,
      autoRemapIds: restoreForm.autoRemapIds,
      createPreBackup: restoreForm.createPreBackup,
    });
    const remapCount = log?.report?.remap?.totalReferencesUpdated || 0;
    toast.success(`Khôi phục thành công! Đã tự động đồng bộ ${remapCount} ID tham chiếu.`);
    showDetailModal.value = false;
    await Promise.all([loadOverview(), loadBackups()]);
    tab.value = 'restores';
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Khôi phục thất bại');
  } finally {
    restoring.value = false;
  }
}

async function savePolicy() {
  savingPolicy.value = true;
  try {
    const whitelistedUserIds = policyForm.whitelistedUserIdsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const updated = await BackupsAPI.updatePolicy({
      autoBackupEnabled: policyForm.autoBackupEnabled,
      intervalHours: Number(policyForm.intervalHours),
      retentionCount: Number(policyForm.retentionCount),
      includeSqliteSnapshot: policyForm.includeSqliteSnapshot,
      preRestoreSnapshot: policyForm.preRestoreSnapshot,
      antiNukeEnabled: policyForm.antiNukeEnabled,
      antiNukeMaxChannelDelete: Number(policyForm.antiNukeMaxChannelDelete),
      antiNukeMaxRoleDelete: Number(policyForm.antiNukeMaxRoleDelete),
      antiNukeMaxBanKick: Number(policyForm.antiNukeMaxBanKick),
      antiNukeWindowSeconds: Number(policyForm.antiNukeWindowSeconds),
      antiNukeAction: policyForm.antiNukeAction,
      whitelistedUserIds,
      alertChannelId: policyForm.alertChannelId.trim() || null,
    });
    if (overview.value) overview.value.policy = updated;
    syncPolicyForm(updated);
    toast.success('Đã lưu cấu hình Auto-Backup & Lá chắn Anti-Nuke');
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không thể lưu cấu hình');
  } finally {
    savingPolicy.value = false;
  }
}

const recentRestores = computed(() => overview.value?.recentRestores || []);
const policy = computed(() => overview.value?.policy);

function countRemapped(remappedIds) {
  if (!remappedIds) return 0;
  return Object.keys(remappedIds.roles || {}).length
    + Object.keys(remappedIds.categories || {}).length
    + Object.keys(remappedIds.channels || {}).length;
}

watch(() => [filters.kind, filters.pinned], () => {
  void loadBackups();
});

onMounted(() => {
  void loadOverview();
  void loadBackups();
  unbinders.push(
    on('backup:created', () => {
      void loadOverview();
      void loadBackups();
    }),
    on('backup:restored', () => {
      void loadOverview();
      void loadBackups();
    }),
  );
});

onBeforeUnmount(() => {
  for (const unbind of unbinders) unbind?.();
});
</script>

<template>
  <section class="ops-page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Sao lưu &amp; Khôi phục (Guild + Bot)</h1>
        <p class="page-sub">
          Bảo vệ cấu trúc Discord Server, cơ sở dữ liệu Bot và chống phá hoại (Anti-Nuke) tự động
        </p>
      </div>
      <div class="flex gap-2" style="flex-wrap: wrap;">
        <StButton variant="ghost" @click="showImportModal = true">
          <span class="material-symbols-outlined symbol-sm">upload_file</span> Nhập JSON
        </StButton>
        <StButton variant="primary" @click="openCreateModal">
          <span class="material-symbols-outlined symbol-sm">add_circle</span> Tạo bản sao lưu ngay
        </StButton>
      </div>
    </div>

    <!-- ── Thẻ thống kê tổng quan ── -->
    <div class="stat-grid">
      <StatCard
        label="Tổng bản sao lưu"
        icon="backup"
        :loading="loadingOverview"
        :value="overview ? formatNumber(overview.counts.total) : '—'"
        :sub="overview ? `${overview.counts.pinned} đã ghim · ${overview.counts.FULL} toàn diện` : ''"
      />
      <StatCard
        label="Bản sao lưu gần nhất"
        icon="history"
        :loading="loadingOverview"
        :tone="overview?.latestBackup ? 'ok' : 'warn'"
        :value="overview?.latestBackup ? formatRelative(overview.latestBackup.createdAt) : 'Chưa có'"
        :sub="overview?.latestBackup ? overview.latestBackup.name : 'Hãy tạo bản sao lưu đầu tiên'"
      />
      <StatCard
        label="Lịch Auto-Backup"
        icon="event_repeat"
        :loading="loadingOverview"
        :tone="policy?.autoBackupEnabled ? 'ok' : 'warn'"
        :value="policy?.autoBackupEnabled ? `Mỗi ${policy.intervalHours}h` : 'Đang tắt'"
        :sub="policy?.nextAutoBackupAt ? `Kế tiếp: ${formatRelative(policy.nextAutoBackupAt)}` : `Giữ tối đa ${policy?.retentionCount || 15} bản tự động`"
      />
      <StatCard
        label="Lá chắn Anti-Nuke"
        icon="shield_lock"
        :loading="loadingOverview"
        :tone="policy?.antiNukeEnabled ? 'ok' : 'danger'"
        :value="policy?.antiNukeEnabled ? 'Đang bảo vệ' : 'Đang tắt'"
        :sub="policy ? `Chế độ ${policy.antiNukeAction} · cửa sổ ${policy.antiNukeWindowSeconds}s` : ''"
      />
    </div>

    <Tabs v-model="tab" :tabs="TABS" class="ops-tabs" />

    <!-- ── TAB 1: DANH SÁCH BẢN SAO LƯU ── -->
    <template v-if="tab === 'snapshots'">
      <div class="filters">
        <select v-model="filters.kind" aria-label="Loại bản sao lưu">
          <option value="">Mọi phân loại</option>
          <option value="FULL">Toàn diện (Guild + Bot)</option>
          <option value="GUILD">Chỉ cấu trúc Discord Guild</option>
          <option value="BOT">Chỉ cấu hình &amp; dữ liệu Bot</option>
        </select>
        <select v-model="filters.pinned" aria-label="Trạng thái ghim">
          <option value="">Tất cả trạng thái ghim</option>
          <option value="true">Đã ghim bảo vệ</option>
          <option value="false">Chưa ghim</option>
        </select>
      </div>

      <div class="card ops-list-card">
        <SkeletonBlock v-if="loadingBackups && !backups.length" :lines="5" :height="48" :gap="12" />
        <EmptyState
          v-else-if="!backups.length"
          icon="cloud_off"
          title="Chưa có bản sao lưu nào"
          description="Hãy bấm 'Tạo bản sao lưu ngay' để chụp toàn bộ cấu trúc kênh, vai trò Discord và dữ liệu cấu hình Bot."
        />
        <div v-else class="table-wrap" style="border: 0;">
          <table>
            <thead>
              <tr>
                <th>Tên bản sao lưu</th>
                <th>Phân loại</th>
                <th>Tóm tắt dữ liệu</th>
                <th>Dung lượng</th>
                <th>Thời gian</th>
                <th style="text-align: right;">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in backups" :key="item.id">
                <td>
                  <div class="flex gap-2" style="align-items: center;">
                    <span
                      v-if="item.pinned"
                      class="material-symbols-outlined symbol-sm"
                      style="color: var(--warning);"
                      title="Đã ghim bảo vệ (Không bị xóa tự động)"
                    >push_pin</span>
                    <strong>{{ item.name }}</strong>
                  </div>
                  <div class="muted text-xs">
                    <code>{{ item.id }}</code> · {{ TRIGGER_LABELS[item.trigger] || item.trigger }} bởi {{ item.creatorName }}
                  </div>
                </td>
                <td>
                  <span class="badge" :class="item.kind === 'FULL' ? 'badge-blue' : item.kind === 'GUILD' ? 'badge-purple' : 'badge-gray'">
                    {{ KIND_LABELS[item.kind] || item.kind }}
                  </span>
                </td>
                <td class="text-xs">
                  <div v-if="item.kind === 'FULL' || item.kind === 'GUILD'">
                    <strong>Guild:</strong> {{ item.summary?.rolesCount || 0 }} roles · {{ item.summary?.categoriesCount || 0 }} danh mục · {{ item.summary?.channelsCount || 0 }} kênh
                  </div>
                  <div v-if="item.kind === 'FULL' || item.kind === 'BOT'" class="muted">
                    <strong>Bot:</strong> {{ item.summary?.clustersCount || 0 }} cụm · {{ item.summary?.optionsCount || 0 }} options · {{ item.summary?.knowledgeCount || 0 }} KB
                    <span v-if="item.hasSqliteFile" class="badge badge-green" style="margin-left: 4px;">+SQLite .db</span>
                  </div>
                </td>
                <td class="text-xs" style="white-space: nowrap;">
                  {{ formatBytes(item.sizeBytes) }}
                </td>
                <td :title="formatDateTime(item.createdAt)" style="white-space: nowrap;">
                  {{ formatRelative(item.createdAt) }}
                </td>
                <td style="text-align: right; white-space: nowrap;">
                  <div class="flex gap-2" style="justify-content: flex-end;">
                    <button
                      class="btn btn-ghost btn-sm"
                      :title="item.pinned ? 'Bỏ ghim' : 'Ghim bảo vệ'"
                      @click="togglePin(item)"
                    >
                      <span class="material-symbols-outlined symbol-sm">{{ item.pinned ? 'keep_off' : 'push_pin' }}</span>
                    </button>
                    <button class="btn btn-ghost btn-sm" title="Tải file JSON" @click="downloadFile(item, 'json')">
                      JSON
                    </button>
                    <button
                      v-if="item.hasSqliteFile"
                      class="btn btn-ghost btn-sm"
                      title="Tải file cơ sở dữ liệu SQLite (.db)"
                      @click="downloadFile(item, 'sqlite')"
                    >
                      SQLite
                    </button>
                    <button class="btn btn-primary btn-sm" @click="openBackupDetail(item)">
                      Xem &amp; Khôi phục
                    </button>
                    <button
                      class="btn btn-danger btn-sm"
                      :disabled="item.pinned"
                      :title="item.pinned ? 'Bỏ ghim trước khi xóa' : 'Xóa bản sao lưu'"
                      @click="removeBackup(item)"
                    >
                      Xóa
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <!-- ── TAB 2: LỊCH SỬ KHÔI PHỤC ── -->
    <template v-else-if="tab === 'restores'">
      <div class="card ops-list-card">
        <EmptyState
          v-if="!recentRestores.length"
          icon="restore"
          title="Chưa có lịch sử khôi phục"
          description="Mọi thao tác khôi phục Guild & Bot cùng bảng ánh xạ ID tự động sẽ được lưu vết tại đây."
        />
        <div v-else class="table-wrap" style="border: 0;">
          <table>
            <thead>
              <tr>
                <th>Thời gian</th>
                <th>Bản sao lưu gốc</th>
                <th>Phạm vi &amp; Chế độ</th>
                <th>Kết quả thực thi</th>
                <th>Tự động Remap ID</th>
                <th>Người thực hiện</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="log in recentRestores" :key="log.id">
                <td :title="formatDateTime(log.createdAt)" style="white-space: nowrap;">
                  {{ formatRelative(log.createdAt) }}
                </td>
                <td>
                  <strong>{{ log.backupName || log.backupId || 'Đã xóa' }}</strong>
                  <div v-if="log.preBackupId" class="muted text-xs">
                    Snapshot an toàn trước restore: <code>{{ log.preBackupId }}</code>
                  </div>
                </td>
                <td>
                  <span class="badge badge-blue">{{ log.kind }}</span>
                  <div class="muted text-xs" style="margin-top: 2px;">Chế độ: <code>{{ log.mode }}</code></div>
                </td>
                <td class="text-xs">
                  <div v-if="log.report?.guild">
                    <strong>Guild:</strong> +{{ log.report.guild.rolesCreated || 0 }} role, +{{ log.report.guild.channelsCreated || 0 }} kênh mới, {{ log.report.guild.channelsUpdated || 0 }} kênh cập nhật
                    <span v-if="log.report.guild.protectedTicketChannelsSkipped">
                      (Bảo vệ {{ log.report.guild.protectedTicketChannelsSkipped }} kênh Ticket)
                    </span>
                  </div>
                  <div v-if="log.report?.bot" class="muted">
                    <strong>Bot:</strong> {{ log.report.bot.optionsUpserted || 0 }} options, {{ log.report.bot.clustersUpserted || 0 }} cụm, {{ log.report.bot.knowledgeUpserted || 0 }} KB
                  </div>
                </td>
                <td class="text-xs">
                  <span class="badge badge-green">
                    {{ log.report?.remap?.totalReferencesUpdated || 0 }} tham chiếu cập nhật
                  </span>
                  <div class="muted text-xs" style="margin-top: 2px;">
                    {{ countRemapped(log.remappedIds) }} ID Discord mới đã ánh xạ
                  </div>
                </td>
                <td>
                  <strong>{{ log.actorName }}</strong>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <!-- ── TAB 3: CẤU HÌNH AUTO-BACKUP & LÁ CHẮN ANTI-NUKE ── -->
    <template v-else>
      <div class="grid-2 ops-overview-grid">
        <div class="card">
          <h3 class="ops-section-title">Lịch Sao lưu Tự động (Auto-Backup)</h3>
          <div style="display: flex; flex-direction: column; gap: 14px;">
            <div class="flex" style="justify-content: space-between; align-items: center;">
              <div>
                <strong>Tự động sao lưu định kỳ</strong>
                <div class="muted text-xs">Tự động chụp cả cấu trúc Discord Guild và dữ liệu Bot theo chu kỳ</div>
              </div>
              <Switch v-model="policyForm.autoBackupEnabled" />
            </div>

            <div class="grid-2">
              <label class="field">
                <span>Chu kỳ sao lưu (giờ)</span>
                <input v-model.number="policyForm.intervalHours" type="number" min="1" max="720" />
              </label>
              <label class="field">
                <span>Số bản tự động giữ lại tối đa</span>
                <input v-model.number="policyForm.retentionCount" type="number" min="2" max="100" />
              </label>
            </div>

            <div class="flex" style="justify-content: space-between; align-items: center;">
              <div>
                <strong>Đính kèm bản chụp SQLite (.db)</strong>
                <div class="muted text-xs">Sử dụng lệnh VACUUM INTO tạo file database độc lập nguyên vẹn</div>
              </div>
              <Switch v-model="policyForm.includeSqliteSnapshot" />
            </div>

            <div class="flex" style="justify-content: space-between; align-items: center;">
              <div>
                <strong>Tự động chụp trước khi Khôi phục (Pre-Restore Snapshot)</strong>
                <div class="muted text-xs">Luôn tạo một điểm quay lui an toàn trước khi chạy bất kỳ lệnh Restore nào</div>
              </div>
              <Switch v-model="policyForm.preRestoreSnapshot" />
            </div>
          </div>
        </div>

        <div class="card">
          <h3 class="ops-section-title">Lá chắn Chống Phá hoại (Anti-Nuke Guard)</h3>
          <div style="display: flex; flex-direction: column; gap: 14px;">
            <div class="flex" style="justify-content: space-between; align-items: center;">
              <div>
                <strong>Kích hoạt Lá chắn Anti-Nuke thời gian thực</strong>
                <div class="muted text-xs">Giám sát Audit Log phát hiện xóa kênh, xóa role hoặc ban/kick hàng loạt</div>
              </div>
              <Switch v-model="policyForm.antiNukeEnabled" />
            </div>

            <div class="grid-2">
              <label class="field">
                <span>Ngưỡng xóa kênh tối đa</span>
                <input v-model.number="policyForm.antiNukeMaxChannelDelete" type="number" min="1" max="25" />
              </label>
              <label class="field">
                <span>Ngưỡng xóa Role tối đa</span>
                <input v-model.number="policyForm.antiNukeMaxRoleDelete" type="number" min="1" max="25" />
              </label>
              <label class="field">
                <span>Ngưỡng Ban/Kick tối đa</span>
                <input v-model.number="policyForm.antiNukeMaxBanKick" type="number" min="1" max="50" />
              </label>
              <label class="field">
                <span>Cửa sổ theo dõi (giây)</span>
                <input v-model.number="policyForm.antiNukeWindowSeconds" type="number" min="5" max="300" />
              </label>
            </div>

            <label class="field">
              <span>Hành động tự động khi phát hiện phá hoại</span>
              <select v-model="policyForm.antiNukeAction">
                <option value="QUARANTINE">Cách ly thủ phạm (Tự động gỡ mọi Role quản trị nguy hiểm &amp; ghim Backup)</option>
                <option value="QUARANTINE_AND_LOCKDOWN">Cách ly thủ phạm + Khóa khẩn cấp các kênh chat công khai</option>
                <option value="ALERT_ONLY">Chỉ gửi cảnh báo khẩn cấp &amp; tự động ghim bản Backup sạch gần nhất</option>
              </select>
            </label>

            <label class="field">
              <span>Danh sách Discord User ID miễn trừ (Whitelist, cách nhau bằng dấu phẩy)</span>
              <input
                v-model="policyForm.whitelistedUserIdsText"
                placeholder="VD: 123456789012345678, 987654321098765432"
              />
            </label>

            <label class="field">
              <span>ID Kênh Discord nhận cảnh báo khẩn cấp (Để trống = dùng kênh Log mặc định)</span>
              <input
                v-model="policyForm.alertChannelId"
                placeholder="VD: 123456789012345678"
              />
            </label>
          </div>
        </div>
      </div>

      <div style="margin-top: 16px; display: flex; justify-content: flex-end;">
        <StButton variant="primary" :loading="savingPolicy" @click="savePolicy">
          <span class="material-symbols-outlined symbol-sm">save</span> Lưu cấu hình bảo vệ
        </StButton>
      </div>
    </template>

    <!-- ── MODAL TẠO BẢN SAO LƯU ── -->
    <Modal :open="showCreateModal" title="Tạo bản sao lưu mới" @close="showCreateModal = false">
      <div style="display: flex; flex-direction: column; gap: 14px;">
        <label class="field">
          <span>Phạm vi sao lưu</span>
          <select v-model="createForm.kind">
            <option value="FULL">🛡️ Toàn diện (Cấu trúc Discord Guild + Cấu hình Bot + SQLite DB)</option>
            <option value="GUILD">🏰 Chỉ cấu trúc Discord Guild (Roles, Categories, Channels, Overwrites)</option>
            <option value="BOT">🤖 Chỉ cấu hình &amp; dữ liệu Bot (GuildConfig, Options, Clusters, FAQs, KB)</option>
          </select>
        </label>

        <label class="field">
          <span>Tên bản sao lưu (Tùy chọn)</span>
          <input v-model="createForm.name" placeholder="VD: Trước khi phân quyền Admin mới..." maxlength="140" />
        </label>

        <label class="field">
          <span>Ghi chú mô tả</span>
          <textarea v-model="createForm.description" rows="2" placeholder="Ghi chú thêm về trạng thái hệ thống..." maxlength="500"></textarea>
        </label>

        <div class="flex" style="justify-content: space-between; align-items: center;">
          <div>
            <strong>Ghim bảo vệ bản sao lưu này</strong>
            <div class="muted text-xs">Không bị xóa bởi tiến trình dọn dẹp tự động</div>
          </div>
          <Switch v-model="createForm.pinned" />
        </div>

        <div v-if="createForm.kind !== 'GUILD'" class="flex" style="justify-content: space-between; align-items: center;">
          <div>
            <strong>Tạo kèm file SQLite Snapshot (.db)</strong>
            <div class="muted text-xs">Sao lưu nguyên vẹn toàn bộ cơ sở dữ liệu bằng VACUUM INTO</div>
          </div>
          <Switch v-model="createForm.includeSqlite" />
        </div>

        <div class="flex gap-2" style="justify-content: flex-end; margin-top: 8px;">
          <StButton variant="ghost" @click="showCreateModal = false">Hủy</StButton>
          <StButton variant="primary" :loading="creating" @click="submitCreateBackup">
            Chụp bản sao lưu
          </StButton>
        </div>
      </div>
    </Modal>

    <!-- ── MODAL NHẬP (IMPORT) BẢN SAO LƯU ── -->
    <Modal :open="showImportModal" title="Nhập bản sao lưu từ file JSON" @close="showImportModal = false">
      <div style="display: flex; flex-direction: column; gap: 14px;">
        <label class="field">
          <span>Chọn file sao lưu (.json) đã tải về trước đó</span>
          <input type="file" accept=".json,application/json" @change="onImportFileSelected" />
        </label>

        <label class="field">
          <span>Tên hiển thị</span>
          <input v-model="importForm.name" placeholder="Tên bản sao lưu sau khi nhập..." maxlength="140" />
        </label>

        <div class="flex" style="justify-content: space-between; align-items: center;">
          <strong>Ghim bảo vệ sau khi nhập</strong>
          <Switch v-model="importForm.pinned" />
        </div>

        <div class="flex gap-2" style="justify-content: flex-end; margin-top: 8px;">
          <StButton variant="ghost" @click="showImportModal = false">Hủy</StButton>
          <StButton variant="primary" :loading="importing" @click="submitImportBackup">
            Nhập bản sao lưu
          </StButton>
        </div>
      </div>
    </Modal>

    <!-- ── MODAL CHI TIẾT, SO SÁNH (DIFF) & KHÔI PHỤC ── -->
    <Modal
      :open="showDetailModal"
      :title="activeBackup ? `Khôi phục & So sánh: ${activeBackup.name}` : 'Chi tiết bản sao lưu'"
      @close="showDetailModal = false"
    >
      <SkeletonBlock v-if="loadingDetail" :lines="6" :height="36" :gap="10" />
      <div v-else-if="activeBackup" style="display: flex; flex-direction: column; gap: 16px;">
        <!-- So sánh trực tiếp (Live Diff) -->
        <div class="card" style="padding: 14px; background: var(--surface-container-low);">
          <h4 style="margin: 0 0 8px 0;">So sánh với trạng thái máy chủ hiện tại (Live Diff)</h4>
          <div v-if="activeBackup.diff?.guild?.summary" class="text-xs" style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px;">
            <div>• Role bị xóa/thiếu: <strong>{{ activeBackup.diff.guild.summary.missingRoles }}</strong></div>
            <div>• Role bị sửa tên/quyền: <strong>{{ activeBackup.diff.guild.summary.modifiedRoles }}</strong></div>
            <div>• Danh mục bị xóa: <strong>{{ activeBackup.diff.guild.summary.missingCategories }}</strong></div>
            <div>• Kênh bị xóa: <strong>{{ activeBackup.diff.guild.summary.missingChannels }}</strong></div>
            <div>• Kênh bị đổi tên/quyền: <strong>{{ activeBackup.diff.guild.summary.modifiedChannels }}</strong></div>
            <div>• Kênh lạ mới phát sinh: <strong>{{ activeBackup.diff.guild.summary.extraChannels }}</strong></div>
          </div>
          <div v-if="activeBackup.diff?.bot?.summary" class="text-xs muted" style="margin-top: 8px;">
            • Cấu hình Bot thay đổi: <strong>{{ activeBackup.diff.bot.summary.configChanged ? 'Có' : 'Không' }}</strong>
            ({{ activeBackup.diff.bot.summary.optionsDiff }} options, {{ activeBackup.diff.bot.summary.clustersDiff }} cụm, {{ activeBackup.diff.bot.summary.knowledgeDiff }} bài KB khác biệt)
          </div>
        </div>

        <!-- Tuỳ chọn Khôi phục -->
        <label class="field">
          <span>Phạm vi khôi phục</span>
          <select v-model="restoreForm.target">
            <option v-if="activeBackup.kind === 'FULL'" value="FULL">🛡️ Khôi phục Toàn diện (Cả Discord Guild &amp; Cấu hình Bot)</option>
            <option v-if="activeBackup.kind === 'FULL' || activeBackup.kind === 'GUILD'" value="GUILD">🏰 Chỉ khôi phục cấu trúc Discord Guild</option>
            <option v-if="activeBackup.kind === 'FULL' || activeBackup.kind === 'BOT'" value="BOT">🤖 Chỉ khôi phục cấu hình &amp; dữ liệu Bot</option>
          </select>
        </label>

        <label v-if="restoreForm.target === 'FULL' || restoreForm.target === 'GUILD'" class="field">
          <span>Chế độ khôi phục Discord Guild</span>
          <select v-model="restoreForm.guildMode">
            <option value="SAFE_MERGE">✅ An toàn (Tái tạo kênh/role bị xóa &amp; sửa lại quyền, giữ nguyên các kênh đang có)</option>
            <option value="FULL_SYNC">🧹 Đồng bộ Toàn diện (Tái tạo + Xóa các kênh rác do hacker tạo, vẫn bảo vệ tuyệt đối kênh Ticket)</option>
          </select>
        </label>

        <div v-if="restoreForm.target === 'FULL' || restoreForm.target === 'BOT'">
          <span class="text-xs muted" style="display: block; margin-bottom: 6px; font-weight: 600;">
            Các thành phần dữ liệu Bot sẽ khôi phục (Không ảnh hưởng các Ticket/Tin nhắn đang mở):
          </span>
          <div style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; font-size: 12px;">
            <label v-for="scope in BOT_SCOPE_OPTIONS" :key="scope.key" class="flex gap-2" style="align-items: center;">
              <input v-model="restoreForm.botScopes" type="checkbox" :value="scope.key" />
              <span>{{ scope.label }}</span>
            </label>
          </div>
        </div>

        <div class="flex" style="justify-content: space-between; align-items: center;">
          <div>
            <strong>Tự động Remap ID Discord mới vào cấu hình Bot</strong>
            <div class="muted text-xs">Tự động cập nhật ID của kênh/role vừa được tái tạo vào GuildConfig, Clusters, Options</div>
          </div>
          <Switch v-model="restoreForm.autoRemapIds" />
        </div>

        <div class="flex" style="justify-content: space-between; align-items: center;">
          <div>
            <strong>Tự động chụp bản sao lưu an toàn trước khi chạy Restore</strong>
            <div class="muted text-xs">Cho phép quay lui lại trạng thái ngay trước lúc bấm khôi phục</div>
          </div>
          <Switch v-model="restoreForm.createPreBackup" />
        </div>

        <div class="flex gap-2" style="justify-content: flex-end; margin-top: 8px;">
          <StButton variant="ghost" @click="showDetailModal = false">Đóng</StButton>
          <StButton variant="danger" :loading="restoring" @click="executeRestore">
            <span class="material-symbols-outlined symbol-sm">settings_backup_restore</span>
            Thực thi Khôi phục ngay
          </StButton>
        </div>
      </div>
    </Modal>
  </section>
</template>
