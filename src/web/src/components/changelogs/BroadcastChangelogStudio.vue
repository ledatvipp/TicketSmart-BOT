<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { BannersAPI, ChangelogsAPI, ConfigAPI } from '../../api/endpoints';
import { useAuth } from '../../stores/auth';
import { useToast } from '../../stores/toast';
import { errorMessage } from '../../composables/useAsync';
import { CATEGORIES, categoryMeta, parseTags } from '../../utils/changelogMeta';
import StButton from '../StButton.vue';

const props = defineProps({
  items: { type: Array, default: () => [] },
});
const emit = defineEmits(['broadcasted']);

const auth = useAuth();
const toast = useToast();

const expanded = ref(true);
const synthesizing = ref(false);
const broadcasting = ref(false);
const sendingManualPrompt = ref(false);
const recordingCluster = ref(false);
const showClusterPrompt = ref(true);

const selectedIds = ref([]);
const rawNotes = ref('');
const channels = ref([]);
const adminRecipients = ref([]);
const savedBanners = ref([]);
const fileInputRef = ref(null);
const manualTargetAdminId = ref('ALL');

const CLUSTER_PRESETS = [
  'Skyblock',
  'Survival',
  'OneBlock',
  'BoxPvP',
  'Lobby',
  'Discord',
  'Toàn Server',
];

const clusterDraft = reactive({
  cluster: 'Skyblock',
  version: `v${new Date().toISOString().slice(2, 10).replace(/-/g, '.')}`,
  title: '',
  category: 'FEATURE',
  notes: '',
});

const form = reactive({
  version: '',
  title: '',
  category: 'FEATURE',
  summary: '',
  content: '',
  bannerUrl: '',
  imageFile: '',
  imageFileName: '',
  discordChannelId: '',
  mentionText: '<@&1390328557066256455>',
  color: '#5865F2',
  archiveDrafts: true,
});

const COLOR_PRESETS = [
  { hex: '#5865F2', label: 'Blurple' },
  { hex: '#2ECC71', label: 'Emerald' },
  { hex: '#F59E0B', label: 'Gold' },
  { hex: '#A855F7', label: 'Purple' },
  { hex: '#EC4899', label: 'Rose' },
];

const draftItems = computed(() =>
  (props.items || []).filter((item) => item.status === 'DRAFT'),
);

const previewBannerSrc = computed(() => form.imageFile || form.bannerUrl.trim() || '');

const canSynthesize = computed(
  () => selectedIds.value.length > 0 || rawNotes.value.trim().length > 0,
);

const canBroadcast = computed(
  () =>
    !broadcasting.value &&
    form.version.trim().length > 0 &&
    form.title.trim().length > 0 &&
    form.content.trim().length > 0,
);

function extractClusterLabels(draft) {
  const tags = parseTags(draft?.tags);
  const fromTags = tags
    .filter((t) => /^cụm\s*:/i.test(t) || /^cluster\s*:/i.test(t))
    .map((t) => t.replace(/^(?:cụm|cluster)\s*:\s*/i, '').trim())
    .filter(Boolean);
  if (fromTags.length) return fromTags;

  const titleMatch = String(draft?.title || '').match(/^\[([^\]]+)\]/);
  if (titleMatch?.[1]) return [titleMatch[1].trim()];
  return [];
}

watch(
  draftItems,
  (drafts) => {
    const validIds = new Set(drafts.map((d) => d.id));
    selectedIds.value = selectedIds.value.filter((id) => validIds.has(id));
    if (selectedIds.value.length === 0 && drafts.length > 0) {
      selectedIds.value = drafts.slice(0, 8).map((d) => d.id);
    }
    if (!form.version && drafts[0]?.version) {
      form.version = drafts[0].version;
    }
  },
  { immediate: true },
);

function toggleDraft(id) {
  const idx = selectedIds.value.indexOf(id);
  if (idx >= 0) selectedIds.value.splice(idx, 1);
  else selectedIds.value.push(id);
}

function selectAllDrafts() {
  if (selectedIds.value.length === draftItems.value.length) {
    selectedIds.value = [];
  } else {
    selectedIds.value = draftItems.value.map((d) => d.id);
  }
}

const deletingDraftId = ref('');
const deletingBulkDrafts = ref(false);

async function removeDraftItem(draft, event) {
  event?.stopPropagation?.();
  event?.preventDefault?.();
  if (!draft?.id || deletingDraftId.value) return;
  deletingDraftId.value = draft.id;
  try {
    await ChangelogsAPI.remove(draft.id);
    selectedIds.value = selectedIds.value.filter((id) => id !== draft.id);
    toast.success(`🗑️ Đã xóa bản nháp "${draft.title}"`);
    emit('broadcasted');
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể xóa bản nháp'));
  } finally {
    deletingDraftId.value = '';
  }
}

async function removeSelectedDrafts() {
  if (!selectedIds.value.length || deletingBulkDrafts.value) return;
  const idsToDelete = [...selectedIds.value];
  if (!confirm(`Xóa ${idsToDelete.length} bản nháp đã chọn khỏi danh sách? Hành động này không thể hoàn tác.`)) {
    return;
  }
  deletingBulkDrafts.value = true;
  try {
    await Promise.all(idsToDelete.map((id) => ChangelogsAPI.remove(id).catch(() => null)));
    selectedIds.value = [];
    toast.success(`🗑️ Đã xóa gọn ${idsToDelete.length} bản nháp đã chọn!`);
    emit('broadcasted');
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể xóa các bản nháp đã chọn'));
  } finally {
    deletingBulkDrafts.value = false;
  }
}

async function triggerManualDiscordPrompt() {
  sendingManualPrompt.value = true;
  try {
    const res = await ChangelogsAPI.remindNow({
      targetUserId: manualTargetAdminId.value || 'ALL',
    });
    if (Array.isArray(res?.data?.admins)) {
      adminRecipients.value = res.data.admins;
    }
    const dm = res?.dmSummary;
    if (dm && dm.totalTargets > 0) {
      toast.success(
        `📨 Đã gửi thông báo qua Discord DMs cho ${dm.sentCount}/${dm.totalTargets} Admin (kèm nút 📝 Ghi Nhận Changelog / Update)!`
      );
    } else {
      toast.success('📨 Đã kích hoạt gửi thủ công Embed thu thập Changelog qua Discord DMs cho các Admin!');
    }
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể gửi thông báo DM cho Admin'));
  } finally {
    sendingManualPrompt.value = false;
  }
}

async function saveClusterUpdateToDb() {
  if (!clusterDraft.cluster.trim()) {
    toast.error('Vui lòng nhập hoặc chọn Tên Cụm (VD: Skyblock, Survival).');
    return;
  }
  if (!clusterDraft.title.trim() || !clusterDraft.notes.trim()) {
    toast.error('Vui lòng nhập Tiêu đề hạng mục và Nội dung update của cụm.');
    return;
  }
  recordingCluster.value = true;
  try {
    const res = await ChangelogsAPI.recordClusterUpdate({
      cluster: clusterDraft.cluster.trim(),
      version: clusterDraft.version.trim() || form.version.trim() || 'v1.0.0',
      title: clusterDraft.title.trim(),
      category: clusterDraft.category,
      rawNotes: clusterDraft.notes.trim(),
      content: clusterDraft.notes.trim(),
    });
    const modeMsg = res?.patched
      ? `Đã gộp (patch) update cụm [${clusterDraft.cluster}] vào bản nháp ${clusterDraft.version}!`
      : `Đã tạo bản nháp update mới cho cụm [${clusterDraft.cluster}]!`;
    toast.success(`✅ ${modeMsg}`);
    clusterDraft.title = '';
    clusterDraft.notes = '';
    emit('broadcasted', res?.data);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể lưu update của cụm'));
  } finally {
    recordingCluster.value = false;
  }
}

function appendClusterToRawNotes() {
  if (!clusterDraft.notes.trim() && !clusterDraft.title.trim()) {
    toast.error('Hãy nhập nội dung update của cụm trước khi đưa vào ô tổng hợp.');
    return;
  }
  const cname = clusterDraft.cluster.trim() || 'Toàn Server';
  const block = [
    `[Cụm: ${cname}] ${clusterDraft.title.trim() || 'Cập nhật cụm'} (${categoryMeta(clusterDraft.category).label}):`,
    clusterDraft.notes.trim(),
  ]
    .filter(Boolean)
    .join('\n');

  rawNotes.value = [rawNotes.value.trim(), block].filter(Boolean).join('\n\n');
  if (!form.version && clusterDraft.version) form.version = clusterDraft.version;
  clusterDraft.title = '';
  clusterDraft.notes = '';
  toast.info(`Đã thêm ghi chú Cụm [${cname}] vào ô tổng hợp!`);
}

function synthesizeManual() {
  const chosen = draftItems.value.filter((d) => selectedIds.value.includes(d.id));
  if (!chosen.length && !rawNotes.value.trim()) {
    toast.error('Hãy chọn ít nhất 1 bản nháp hoặc nhập ghi chú cụm để gom.');
    return;
  }

  if (!form.version.trim()) {
    form.version = chosen[0]?.version || clusterDraft.version || '1.0.0';
  }
  if (!form.title.trim()) {
    form.title =
      chosen.length === 1
        ? chosen[0].title
        : `Tổng hợp cập nhật các Cụm · Phiên bản ${form.version}`;
  }

  // Phân nhóm theo Cụm (Skyblock, Survival, ...) để tổng hợp rõ ràng
  const byCluster = new Map();
  for (const d of chosen) {
    const clusters = extractClusterLabels(d);
    const groupKey = clusters.length ? clusters.join(' & ') : 'Toàn Server / Chung';
    if (!byCluster.has(groupKey)) byCluster.set(groupKey, []);
    byCluster.get(groupKey).push(d);
  }

  const stripH4Plus = (text) =>
    String(text || '').replace(/^([ \t]*)#{4,}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm, (_, indent, head) => {
      const clean = String(head || '').trim().replace(/^(\*\*|__)(.+)\1$/, '$2').replace(/\*\*/g, '').trim();
      return clean ? `${indent}**${clean}**` : _;
    });

  const sections = [];
  for (const [clusterName, list] of byCluster.entries()) {
    const itemsText = list
      .map((d) => {
        const cleanTitle =
          String(d.title || 'Cập nhật mới')
            .replace(/[\r\n]+/g, ' ')
            .replace(/^#{1,6}\s*/, '')
            .replace(/\*\*/g, '')
            .trim() || 'Cập nhật mới';
        const cleanVersion = String(d.version || '').replace(/[\r\n]+/g, ' ').trim();
        const verTag = cleanVersion ? ` (${cleanVersion})` : '';
        const body = stripH4Plus(String(d.content || '').trim());
        return body ? `🔹 **${cleanTitle}**${verTag}\n${body}` : `🔹 **${cleanTitle}**${verTag}`;
      })
      .join('\n\n');
    sections.push(`### 🌐 Cụm: ${clusterName}\n${itemsText}`);
  }

  if (rawNotes.value.trim()) {
    sections.push(`### 🛠️ Ghi chú cập nhật bổ sung\n${stripH4Plus(rawNotes.value.trim())}`);
  }

  const clusterList = [...byCluster.keys()];
  form.summary = clusterList.length
    ? `Tổng hợp cập nhật phiên bản ${form.version} cho các cụm: ${clusterList.join(', ')}.`
    : `Bản cập nhật tổng hợp ${form.version} với các nâng cấp và tối ưu hệ thống.`;
  form.content = sections.join('\n\n');
  toast.success('Đã gom nội dung theo từng Cụm vào khung Broadcast Changelog!');
}

async function runAiSummary() {
  if (!canSynthesize.value) {
    toast.error('Hãy chọn bản nháp hoặc nhập ghi chú cụm trước khi nhấn AI Summary.');
    return;
  }
  synthesizing.value = true;
  try {
    const res = await ChangelogsAPI.aiSummary({
      changelogIds: selectedIds.value,
      rawNotes: rawNotes.value.trim() || undefined,
      targetVersion: form.version.trim() || undefined,
    });
    const data = res?.data || res;
    if (data) {
      form.version = data.version || form.version || '1.0.0';
      form.title = data.title || form.title;
      form.category = data.category || form.category || 'FEATURE';
      form.summary = data.summary || form.summary;
      form.content = data.content || form.content;
    }
    if (res?.aiUsed) {
      toast.success('✨ AI Summary đã gom theo từng Cụm và làm đẹp nội dung Broadcast Changelog!');
    } else {
      toast.info(res?.warning || 'Đã tổng hợp theo mẫu chuẩn phân cụm.');
    }
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể chạy AI Summary'));
  } finally {
    synthesizing.value = false;
  }
}

function onFileChange(event) {
  const file = event.target?.files?.[0];
  if (!file) return;
  if (!/^image\/(png|jpe?g|webp|gif)$/i.test(file.type)) {
    toast.error('Chỉ hỗ trợ ảnh PNG, JPG, WEBP hoặc GIF.');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    toast.error('Kích thước ảnh banner tối đa 5MB.');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    form.imageFile = String(reader.result || '');
    form.imageFileName = file.name;
    toast.success(`Đã đính kèm ảnh banner: ${file.name}`);
  };
  reader.readAsDataURL(file);
}

function clearBanner() {
  form.imageFile = '';
  form.imageFileName = '';
  form.bannerUrl = '';
  if (fileInputRef.value) fileInputRef.value.value = '';
}

function pickSavedBanner(banner) {
  if (!banner?.imageUrl) return;
  form.imageFile = '';
  form.imageFileName = '';
  form.bannerUrl = banner.imageUrl;
  toast.info(`Đã chọn banner: ${banner.name || banner.title || 'Thư viện'}`);
}

async function handleBroadcast() {
  if (!canBroadcast.value) {
    toast.error('Vui lòng điền đủ Phiên bản, Tiêu đề và Nội dung trước khi Broadcast.');
    return;
  }
  broadcasting.value = true;
  try {
    const payload = {
      version: form.version.trim(),
      title: form.title.trim(),
      category: form.category,
      summary: form.summary.trim() || undefined,
      content: form.content.trim(),
      bannerUrl: form.bannerUrl.trim() || undefined,
      imageFile: form.imageFile || undefined,
      discordChannelId: form.discordChannelId.trim() || undefined,
      mentionText: form.mentionText.trim() || undefined,
      color: form.color,
      sourceChangelogIds: selectedIds.value,
      archiveDrafts: form.archiveDrafts,
    };

    const res = await ChangelogsAPI.broadcast(payload);
    if (res?.discordSent) {
      toast.success('🚀 Đã xuất bản và Broadcast Embed kèm Banner lên Discord thành công!');
    } else if (res?.discordError) {
      toast.info(`Đã xuất bản lên Website, nhưng gửi Discord lỗi: ${res.discordError}`);
    } else {
      toast.success('Đã xuất bản Broadcast Changelog lên Website!');
    }
    rawNotes.value = '';
    emit('broadcasted', res?.data);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể Broadcast Changelog'));
  } finally {
    broadcasting.value = false;
  }
}

onMounted(async () => {
  try {
    const [res, banners, cfg, sched] = await Promise.all([
      ConfigAPI.discordResources().catch(() => ({ channels: [] })),
      BannersAPI.list().catch(() => []),
      ConfigAPI.get().catch(() => null),
      ChangelogsAPI.getSchedule().catch(() => null),
    ]);
    channels.value = res?.channels || [];
    savedBanners.value = Array.isArray(banners) ? banners.slice(0, 8) : [];
    if (cfg?.announcementChannelId && !form.discordChannelId) {
      form.discordChannelId = cfg.announcementChannelId;
    }
    if (Array.isArray(sched?.admins)) {
      adminRecipients.value = sched.admins;
    }
  } catch {}
});
</script>

<template>
  <section class="card bcs-card">
    <header class="bcs-header" @click="expanded = !expanded">
      <div class="bcs-title-group">
        <span class="bcs-icon material-symbols-outlined" aria-hidden="true">campaign</span>
        <div>
          <div class="bcs-heading-row">
            <h2>Changelog & Broadcast Studio (Theo Cụm Máy Chủ)</h2>
            <span class="badge badge-blue">Gửi DM Admin + Phân Cụm + AI Summary</span>
            <span v-if="draftItems.length" class="badge badge-yellow">
              {{ draftItems.length }} bản nháp chờ gộp
            </span>
          </div>
          <p class="muted text-sm">
            Gửi thủ công thông báo qua <strong>Discord DMs</strong> cho từng Admin để thu thập update bất cứ lúc nào, phân loại theo từng cụm (<strong>Skyblock, Survival, Lobby...</strong>), tổng hợp bằng AI và Broadcast kèm Banner lên Discord.
          </p>
        </div>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" @click.stop="expanded = !expanded">
        <span class="material-symbols-outlined symbol-sm">{{ expanded ? 'expand_less' : 'expand_more' }}</span>
        {{ expanded ? 'Thu gọn' : 'Mở Studio' }}
      </button>
    </header>

    <div v-if="expanded" class="bcs-body">
      <!-- ═════════════════════════════════════════════════════════════════════
           THANH KÍCH HOẠT THỦ CÔNG QUA DISCORD DM & PROMPT NHẬP UPDATE THEO CỤM
           ═════════════════════════════════════════════════════════════════════ -->
      <div class="manual-trigger-bar">
        <div class="mt-left">
          <div class="mt-title">
            <span class="material-symbols-outlined symbol-sm">forward_to_inbox</span>
            <strong>Gửi Thủ Công Thông Báo Nhắc Admin Ghi Update (Qua Discord DMs)</strong>
          </div>
          <p class="muted text-xs" style="margin: 2px 0 0;">
            Khi cần thu thập changelog đột xuất mà không đợi chu kỳ 3 ngày, nhấn gửi ngay để Bot nhắn tin riêng (DM) kèm nút chọn Cụm cho từng Admin.
          </p>
        </div>
        <div class="mt-controls">
          <select v-model="manualTargetAdminId" class="mt-channel-select" aria-label="Chọn Admin nhận DM">
            <option value="ALL">
              👥 Gửi DM cho tất cả Admin ({{ adminRecipients.length ? `${adminRecipients.length} Admin` : 'Tự động' }})
            </option>
            <option v-for="adm in adminRecipients" :key="adm.discordId" :value="adm.discordId">
              👤 Chỉ gửi DM: {{ adm.username }} ({{ adm.discordId }})
            </option>
          </select>
          <StButton
            variant="primary"
            size="sm"
            :disabled="sendingManualPrompt"
            @click="triggerManualDiscordPrompt"
          >
            <span class="material-symbols-outlined symbol-sm">forward_to_inbox</span>
            {{ sendingManualPrompt ? 'Đang gửi DM cho Admin…' : '📨 Gửi DM Thu Thập Cho Admin Ngay' }}
          </StButton>
          <StButton
            variant="ghost"
            size="sm"
            @click="showClusterPrompt = !showClusterPrompt"
          >
            <span class="material-symbols-outlined symbol-sm">add_notes</span>
            {{ showClusterPrompt ? 'Ẩn khung nhập Cụm' : '📝 Nhập Update Theo Cụm' }}
          </StButton>
        </div>
      </div>

      <!-- PROMPT NHẬP NHANH UPDATE THEO CỤM (SKYBLOCK, SURVIVAL,...) -->
      <div v-if="showClusterPrompt" class="cluster-prompt-box">
        <div class="cp-header">
          <div>
            <strong>📝 Prompt Nhập Update Theo Cụm (Dành cho Admin từng Cụm)</strong>
            <span class="muted text-xs" style="margin-left: 8px;">
              Chọn rõ cụm máy chủ để khi tổng hợp hoặc chạy AI Summary sẽ tự động chia mục theo từng cụm.
            </span>
          </div>
          <div class="cluster-chips">
            <button
              v-for="cName in CLUSTER_PRESETS"
              :key="cName"
              type="button"
              class="chip"
              :class="{ active: clusterDraft.cluster.toLowerCase() === cName.toLowerCase() }"
              @click="clusterDraft.cluster = cName"
            >
              🌐 {{ cName }}
            </button>
          </div>
        </div>

        <div class="grid-4 cp-inputs">
          <div class="form-row">
            <label>Tên Cụm (Skyblock, Survival...) *</label>
            <input
              v-model="clusterDraft.cluster"
              placeholder="VD: Skyblock, Survival..."
              maxlength="50"
            />
          </div>
          <div class="form-row">
            <label>Mã Phiên bản / Đợt update *</label>
            <input
              v-model="clusterDraft.version"
              placeholder="VD: v26.10.14"
              maxlength="40"
            />
          </div>
          <div class="form-row">
            <label>Tiêu đề hạng mục *</label>
            <input
              v-model="clusterDraft.title"
              placeholder="VD: Mở sự kiện Săn Boss & Fix lỗi đảo"
              maxlength="120"
            />
          </div>
          <div class="form-row">
            <label>Phân loại</label>
            <select v-model="clusterDraft.category">
              <option v-for="(meta, key) in CATEGORIES" :key="key" :value="key">
                {{ meta.label }}
              </option>
            </select>
          </div>
        </div>

        <div class="cp-notes-row">
          <textarea
            v-model="clusterDraft.notes"
            rows="2"
            placeholder="Nhập các thay đổi của cụm (mỗi dòng 1 ý, VD: - Tăng tỉ lệ rơi đồ Boss Rồng | - Giảm lag khu vực спаwn)..."
          />
          <div class="cp-actions">
            <StButton
              variant="primary"
              size="sm"
              :disabled="recordingCluster"
              @click="saveClusterUpdateToDb"
            >
              <span class="material-symbols-outlined symbol-sm">save</span>
              {{ recordingCluster ? 'Đang lưu…' : `➕ Lưu / Patch Bản Nháp [${clusterDraft.cluster || 'Cụm'}]` }}
            </StButton>
            <StButton variant="ghost" size="sm" @click="appendClusterToRawNotes">
              <span class="material-symbols-outlined symbol-sm">playlist_add</span>
              Đưa thẳng vào ô Tổng hợp
            </StButton>
          </div>
        </div>
      </div>

      <!-- ═════════════════════════════════════════════════════════════════════
           LƯỚI 2 CỘT: CHỌN NGUỒN BẢN NHÁP CỤM & SOẠN BROADCAST EMBED
           ═════════════════════════════════════════════════════════════════════ -->
      <div class="bcs-grid">
        <!-- CỘT 1: Chọn nguồn bản nháp & Gom bằng AI / Thủ công -->
        <div class="bcs-col">
          <div class="bcs-section-head">
            <h3>1. Nguồn bản nháp các Cụm ({{ selectedIds.length }}/{{ draftItems.length }} đã chọn)</h3>
            <div v-if="draftItems.length" class="bcs-head-actions">
              <button
                v-if="selectedIds.length"
                type="button"
                class="link-btn text-danger"
                :disabled="deletingBulkDrafts"
                title="Xóa tất cả bản nháp đang tích chọn"
                @click="removeSelectedDrafts"
              >
                🗑️ {{ deletingBulkDrafts ? 'Đang xóa…' : `Xóa đã chọn (${selectedIds.length})` }}
              </button>
              <button
                type="button"
                class="link-btn"
                @click="selectAllDrafts"
              >
                {{ selectedIds.length === draftItems.length ? 'Bỏ chọn hết' : 'Chọn tất cả' }}
              </button>
            </div>
          </div>

          <div v-if="draftItems.length" class="draft-picker-list">
            <label
              v-for="draft in draftItems"
              :key="draft.id"
              class="draft-pick-item"
              :class="{ selected: selectedIds.includes(draft.id) }"
            >
              <input
                type="checkbox"
                :checked="selectedIds.includes(draft.id)"
                @change="toggleDraft(draft.id)"
              />
              <div class="draft-pick-meta">
                <div class="draft-pick-top">
                  <span class="version-chip">{{ String(draft.version || '').startsWith('v') ? draft.version : `v${draft.version}` }}</span>
                  <span
                    v-for="cLabel in extractClusterLabels(draft)"
                    :key="cLabel"
                    class="cluster-badge"
                  >
                    🌐 {{ cLabel }}
                  </span>
                  <strong>{{ draft.title }}</strong>
                  <span class="badge" :class="categoryMeta(draft.category).badge">
                    {{ categoryMeta(draft.category).label }}
                  </span>
                </div>
                <p class="muted text-xs line-clamp-2">{{ draft.summary || draft.content }}</p>
              </div>
              <button
                type="button"
                class="draft-delete-btn"
                :disabled="deletingDraftId === draft.id || deletingBulkDrafts"
                title="Xóa bản nháp này"
                aria-label="Xóa bản nháp"
                @click.stop.prevent="removeDraftItem(draft, $event)"
              >
                <span class="material-symbols-outlined symbol-sm">
                  {{ deletingDraftId === draft.id ? 'hourglass_empty' : 'delete' }}
                </span>
              </button>
            </label>
          </div>
          <div v-else class="empty-drafts-hint">
            <span class="material-symbols-outlined">info</span>
            <span>
              Chưa có bản nháp (`DRAFT`) nào. Bạn có thể nhập nhanh ở khung <strong>Prompt Nhập Update Theo Cụm</strong> phía trên hoặc bấm <strong>📨 Gửi DM Thu Thập Cho Admin Ngay</strong>.
            </span>
          </div>

          <div class="form-row" style="margin-top: 8px;">
            <label for="bcs-raw-notes">Ghi chú bổ sung từ các Cụm (tùy chọn)</label>
            <textarea
              id="bcs-raw-notes"
              v-model="rawNotes"
              rows="4"
              placeholder="[Cụm: Skyblock]&#10;- Thêm đảo mới và nâng cấp máy farm&#10;[Cụm: Survival]&#10;- Cân bằng sát thương vũ khí và sửa lỗi nhiệm vụ..."
            />
          </div>

          <div class="bcs-synth-actions">
            <StButton
              variant="ghost"
              size="sm"
              :disabled="!canSynthesize || synthesizing"
              @click="synthesizeManual"
            >
              <span class="material-symbols-outlined symbol-sm">merge_type</span>
              Tự Tổng Hợp Theo Cụm
            </StButton>
            <StButton
              variant="primary"
              size="sm"
              :disabled="!canSynthesize || synthesizing"
              @click="runAiSummary"
            >
              <span class="material-symbols-outlined symbol-sm">auto_awesome</span>
              {{ synthesizing ? 'AI đang gom & phân cụm…' : '✨ AI Summary (Gom Theo Cụm & Làm Đẹp)' }}
            </StButton>
          </div>

          <!-- Đính kèm ảnh Banner -->
          <div class="bcs-banner-box">
            <div class="bcs-section-head">
              <h3>2. Ảnh Banner đính kèm Discord Embed</h3>
              <button v-if="previewBannerSrc" type="button" class="link-btn text-danger" @click="clearBanner">
                Xóa ảnh
              </button>
            </div>

            <div class="banner-upload-row">
              <input
                ref="fileInputRef"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                class="hidden-file"
                @change="onFileChange"
              />
              <StButton variant="ghost" size="sm" @click="fileInputRef?.click()">
                <span class="material-symbols-outlined symbol-sm">upload_file</span>
                {{ form.imageFileName ? `Đã chọn: ${form.imageFileName}` : 'Tải ảnh Banner từ máy' }}
              </StButton>
              <input
                v-model="form.bannerUrl"
                type="url"
                placeholder="Hoặc dán URL ảnh Banner (https://...png)"
                class="flex-1"
                @input="form.imageFile = ''; form.imageFileName = ''"
              />
            </div>

            <div v-if="savedBanners.length" class="saved-banners-strip">
              <span class="muted text-xs">Thư viện Banner nhanh:</span>
              <button
                v-for="b in savedBanners"
                :key="b.id"
                type="button"
                class="chip"
                @click="pickSavedBanner(b)"
              >
                🖼️ {{ b.name || b.title || `#${b.id}` }}
              </button>
            </div>
          </div>
        </div>

        <!-- CỘT 2: Khung Broadcast Changelog & Live Discord Preview -->
        <div class="bcs-col">
          <div class="bcs-section-head">
            <h3>3. Nội dung Broadcast Changelog</h3>
            <div class="color-dots">
              <button
                v-for="preset in COLOR_PRESETS"
                :key="preset.hex"
                type="button"
                class="color-dot"
                :class="{ active: form.color === preset.hex }"
                :style="{ background: preset.hex }"
                :title="preset.label"
                @click="form.color = preset.hex"
              />
            </div>
          </div>

          <div class="grid-3">
            <div class="form-row">
              <label>Phiên bản *</label>
              <input v-model="form.version" placeholder="VD: 2.6.0" maxlength="32" />
            </div>
            <div class="form-row">
              <label>Danh mục</label>
              <select v-model="form.category">
                <option v-for="(meta, key) in CATEGORIES" :key="key" :value="key">
                  {{ meta.label }}
                </option>
              </select>
            </div>
            <div class="form-row">
              <label>Kênh thông báo Discord</label>
              <select v-if="channels.length" v-model="form.discordChannelId">
                <option value="">— Kênh mặc định hệ thống —</option>
                <option v-for="ch in channels" :key="ch.id" :value="ch.id">
                  #{{ ch.name }}
                </option>
              </select>
              <input
                v-else
                v-model="form.discordChannelId"
                placeholder="Channel ID (để trống = mặc định)"
              />
            </div>
          </div>

          <div class="grid-2">
            <div class="form-row">
              <label>Tiêu đề bản cập nhật *</label>
              <input
                v-model="form.title"
                placeholder="VD: Tổng hợp Big Update Cụm Skyblock & Survival"
                maxlength="200"
              />
            </div>
            <div class="form-row">
              <label>Ping / Mention trên Discord</label>
              <div class="mention-row">
                <input v-model="form.mentionText" placeholder="Mặc định: @Cá Con (<@&1390328557066256455>)" />
                <button type="button" class="chip" @click="form.mentionText = '<@&1390328557066256455>'">@Cá Con</button>
                <button type="button" class="chip" @click="form.mentionText = '@here'">@here</button>
                <button type="button" class="chip" @click="form.mentionText = '@everyone'">@everyone</button>
                <button type="button" class="chip" @click="form.mentionText = 'none'">Tắt</button>
              </div>
            </div>
          </div>

          <div class="form-row">
            <label>Tóm tắt điểm nhấn (hiển thị dạng trích dẫn nổi bật)</label>
            <input
              v-model="form.summary"
              placeholder="Tóm tắt 1–2 câu nổi bật nhất của đợt cập nhật này…"
              maxlength="450"
            />
          </div>

          <div class="form-row">
            <label>Nội dung chi tiết theo Cụm (hỗ trợ Markdown Discord) *</label>
            <textarea
              v-model="form.content"
              rows="6"
              placeholder="### 🌐 Cụm: Skyblock&#10;• Ra mắt Boss đảo mới và cân bằng kinh tế.&#10;&#10;### 🌐 Cụm: Survival&#10;• Tối ưu TPS và sửa lỗi nhiệm vụ hàng ngày."
            />
          </div>

          <!-- LIVE DISCORD EMBED PREVIEW -->
          <div class="discord-preview-wrap">
            <div class="discord-preview-label">
              <span class="material-symbols-outlined symbol-sm">visibility</span>
              Xem trước Embed thông báo trên Discord
            </div>
            <div v-if="form.mentionText" class="discord-mention-pill">{{ form.mentionText }}</div>
            <div class="discord-embed" :style="{ borderLeftColor: form.color }">
              <div class="de-author">📢 Bản Cập Nhật Mới · v{{ form.version || '1.0.0' }}</div>
              <div class="de-title">
                {{ form.title || 'Tiêu đề bản cập nhật sẽ hiển thị tại đây' }}
              </div>
              <div v-if="form.summary" class="de-summary">
                ✨ <em>{{ form.summary }}</em>
              </div>
              <div class="de-content">{{ form.content || 'Nội dung chi tiết các thay đổi theo từng Cụm sẽ được trình bày rõ ràng trong Embed...' }}</div>
              <div class="de-fields">
                <div class="de-field">
                  <span class="de-field-name">🔖 Phiên bản</span>
                  <span class="de-field-val"><code>v{{ form.version || '1.0.0' }}</code></span>
                </div>
                <div class="de-field">
                  <span class="de-field-name">📂 Phân loại</span>
                  <span class="de-field-val">{{ categoryMeta(form.category).label }}</span>
                </div>
                <div class="de-field">
                  <span class="de-field-name">✍️ Tổng hợp bởi</span>
                  <span class="de-field-val">{{ auth.user?.username || 'Admin' }}</span>
                </div>
              </div>
              <div v-if="previewBannerSrc" class="de-banner">
                <img :src="previewBannerSrc" alt="Discord Changelog Banner Preview" />
              </div>
              <div class="de-footer">
                Bản tin Cập nhật Chính thức • v{{ form.version || '1.0.0' }} • Hãy thả 👍 hoặc 👎 để đánh giá!
              </div>
            </div>
            <div class="discord-reactions-row" title="Bot sẽ tự động gắn sẵn 2 reaction Like (👍) và Dislike (👎) dưới Embed trên Discord">
              <span class="discord-reaction-pill active">
                <span class="dr-emoji">👍</span>
                <span class="dr-count">1</span>
              </span>
              <span class="discord-reaction-pill active">
                <span class="dr-emoji">👎</span>
                <span class="dr-count">1</span>
              </span>
              <span class="discord-reaction-hint">Tự động đính kèm Reaction Like / Dislike khi đăng</span>
            </div>
          </div>

          <div class="bcs-footer-bar">
            <label v-if="selectedIds.length" class="archive-check">
              <input v-model="form.archiveDrafts" type="checkbox" />
              <span>Lưu trữ {{ selectedIds.length }} bản nháp lẻ sau khi xuất bản bản gộp</span>
            </label>
            <span v-else />
            <StButton
              variant="primary"
              :disabled="!canBroadcast"
              @click="handleBroadcast"
            >
              <span class="material-symbols-outlined symbol-sm">rocket_launch</span>
              {{ broadcasting ? 'Đang phát sóng lên Discord…' : '🚀 Broadcast Lên Discord & Website' }}
            </StButton>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.bcs-card {
  padding: 0;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--primary), var(--outline-variant) 65%);
  background:
    radial-gradient(circle at 100% 0%, color-mix(in srgb, var(--primary), transparent 90%), transparent 45%),
    var(--surface-container-low);
}

.bcs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 20px;
  cursor: pointer;
  border-bottom: 1px solid var(--outline-variant);
}

.bcs-title-group {
  display: flex;
  align-items: flex-start;
  gap: 14px;
}

.bcs-icon {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: var(--primary);
  color: #fff;
  font-size: 22px;
  flex-shrink: 0;
}

.bcs-heading-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 4px;
}

.bcs-heading-row h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
}

.bcs-body {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* MANUAL TRIGGER BAR */
.manual-trigger-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 16px;
  border-radius: 12px;
  background: var(--surface-container);
  border: 1px solid var(--outline-variant);
}

.mt-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  color: var(--on-surface);
}

.mt-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.mt-channel-select,
.mt-channel-input {
  min-width: 200px;
  padding: 6px 10px;
  font-size: 12.5px;
}

/* CLUSTER PROMPT BOX */
.cluster-prompt-box {
  padding: 14px 16px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--primary), var(--surface-container) 93%);
  border: 1px solid color-mix(in srgb, var(--primary), var(--outline-variant) 55%);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.cluster-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.cp-inputs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.cp-notes-row {
  display: flex;
  gap: 10px;
  align-items: stretch;
}

.cp-notes-row textarea {
  flex: 1;
}

.cp-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  justify-content: center;
}

.bcs-grid {
  display: grid;
  grid-template-columns: 5fr 7fr;
  gap: 22px;
  align-items: start;
}

.bcs-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bcs-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bcs-section-head h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  color: var(--on-surface);
}

.bcs-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.link-btn {
  background: none;
  border: 0;
  color: var(--primary);
  font-size: 12px;
  font-weight: 600;
  padding: 2px 6px;
  cursor: pointer;
}

.link-btn:hover {
  text-decoration: underline;
}

.text-danger {
  color: var(--error, #ef4444) !important;
}

.draft-delete-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}

.draft-delete-btn:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(239, 68, 68, 0.35);
  color: #f87171;
}

.draft-delete-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.draft-picker-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 230px;
  overflow-y: auto;
  padding-right: 4px;
}

.draft-pick-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--outline-variant);
  background: var(--surface-container);
  cursor: pointer;
  transition: border-color 150ms ease, background 150ms ease;
}

.draft-pick-item.selected {
  border-color: var(--primary);
  background: color-mix(in srgb, var(--primary), var(--surface-container) 90%);
}

.draft-pick-meta {
  flex: 1;
  min-width: 0;
}

.draft-pick-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 3px;
}

.version-chip {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--surface-container-highest);
  color: var(--primary);
  font-weight: 600;
}

.cluster-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--primary), transparent 82%);
  color: var(--primary);
  border: 1px solid color-mix(in srgb, var(--primary), transparent 60%);
}

.line-clamp-2 {
  margin: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.empty-drafts-hint {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px dashed var(--outline-variant);
  background: var(--surface-container);
  font-size: 12.5px;
  color: var(--on-surface-variant);
}

.bcs-synth-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.bcs-banner-box {
  margin-top: 6px;
  padding: 14px;
  border-radius: 12px;
  border: 1px solid var(--outline-variant);
  background: var(--surface-container);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.banner-upload-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.hidden-file {
  display: none;
}

.saved-banners-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.color-dots {
  display: flex;
  align-items: center;
  gap: 6px;
}

.color-dot {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2px solid transparent;
  padding: 0;
}

.color-dot.active {
  border-color: var(--on-surface);
  transform: scale(1.15);
}

.mention-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.mention-row input {
  flex: 1;
}

/* Discord Embed Preview */
.discord-preview-wrap {
  padding: 14px;
  border-radius: 12px;
  background: #1e1f22;
  border: 1px solid rgba(255, 255, 255, 0.08);
  color: #dbdee1;
}

.discord-preview-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: #949ba4;
  margin-bottom: 8px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.discord-mention-pill {
  display: inline-block;
  margin-bottom: 6px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(88, 101, 242, 0.3);
  color: #c9cdfb;
  font-size: 12.5px;
  font-weight: 600;
}

.discord-embed {
  background: #2b2d31;
  border-left: 4px solid #5865f2;
  border-radius: 4px;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.de-author {
  font-size: 12px;
  font-weight: 600;
  color: #b5bac1;
}

.de-title {
  font-size: 15px;
  font-weight: 700;
  color: #f2f3f5;
}

.de-summary {
  padding-left: 10px;
  border-left: 3px solid #4e5058;
  color: #e3e5e8;
  font-size: 13px;
}

.de-content {
  font-size: 13px;
  line-height: 1.5;
  white-space: pre-wrap;
  color: #dbdee1;
  max-height: 180px;
  overflow-y: auto;
}

.de-fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 4px;
}

.de-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}

.de-field-name {
  font-weight: 700;
  color: #b5bac1;
}

.de-field-val {
  color: #dbdee1;
}

.de-banner {
  margin-top: 6px;
  border-radius: 6px;
  overflow: hidden;
  max-height: 220px;
  background: #111214;
}

.de-banner img {
  width: 100%;
  height: 100%;
  max-height: 220px;
  object-fit: cover;
  display: block;
}

.de-footer {
  font-size: 11px;
  color: #949ba4;
  margin-top: 4px;
}

.discord-reactions-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.discord-reaction-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 8px;
  background: #2b2d31;
  border: 1px solid rgba(88, 101, 242, 0.55);
  background: rgba(88, 101, 242, 0.16);
  color: #dee0fc;
  font-size: 12.5px;
  font-weight: 600;
  user-select: none;
}

.dr-emoji {
  font-size: 14px;
  line-height: 1;
}

.dr-count {
  font-size: 12px;
  color: #c9cdfb;
}

.discord-reaction-hint {
  font-size: 11px;
  color: #949ba4;
  margin-left: 4px;
}

.bcs-footer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 4px;
}

.archive-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--on-surface-variant);
  cursor: pointer;
}

@media (max-width: 1024px) {
  .bcs-grid,
  .cp-inputs {
    grid-template-columns: 1fr;
  }
  .cp-notes-row {
    flex-direction: column;
  }
}
</style>
