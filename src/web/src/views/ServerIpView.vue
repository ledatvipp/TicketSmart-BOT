<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ConfigAPI } from '../api/endpoints';
import { useAuth } from '../stores/auth';
import { useToast } from '../stores/toast';
import { errorMessage } from '../composables/useAsync';
import { DEFAULT_SERVER_IP_KEYWORDS, SERVER_IP_LIMITS, matchesServerIpQuestion, parseKeywordLines } from '../utils/serverIp';
import StButton from '../components/StButton.vue';
import Switch from '../components/Switch.vue';
import SkeletonBlock from '../components/SkeletonBlock.vue';
import DiscordScopePicker from '../components/DiscordScopePicker.vue';

const auth = useAuth();
const toast = useToast();
const canEdit = computed(() => auth.can('config.manage'));

const loading = ref(true);
const saving = ref(false);
const loadError = ref('');
const formError = ref('');
const resourceWarning = ref('');
const resources = reactive({ channels: [], roles: [] });
const form = reactive({
  enabled: false,
  replyText: '',
  keywordsText: DEFAULT_SERVER_IP_KEYWORDS.join('\n'),
  channelIds: [],
  cooldownSeconds: 15,
  maxMessageLength: 120,
});
const sample = ref('ip server là gì vậy ad?');

const keywords = computed(() => parseKeywordLines(form.keywordsText));
const sampleMatches = computed(() => matchesServerIpQuestion(sample.value, {
  keywords: keywords.value,
  maxMessageLength: Number(form.maxMessageLength) || 120,
}));
const replyLength = computed(() => form.replyText.length);

function applyConfig(config = {}) {
  form.enabled = config.enabled === true;
  form.replyText = config.replyText || '';
  form.keywordsText = (config.keywords?.length ? config.keywords : DEFAULT_SERVER_IP_KEYWORDS).join('\n');
  form.channelIds = [...(config.channelIds || [])];
  form.cooldownSeconds = config.cooldownSeconds ?? 15;
  form.maxMessageLength = config.maxMessageLength ?? 120;
}

async function load() {
  loading.value = true; loadError.value = '';
  try {
    const cfg = await ConfigAPI.get();
    applyConfig(cfg.serverIpConfig);
  } catch (error) {
    loadError.value = errorMessage(error, 'Không tải được cấu hình Server IP');
  } finally {
    loading.value = false;
  }
  try {
    const data = await ConfigAPI.discordResources();
    resources.channels = data.channels || []; resources.roles = data.roles || [];
  } catch {
    resourceWarning.value = 'Chưa tải được danh sách kênh Discord. Bạn vẫn có thể nhập ID trực tiếp.';
  }
}

function resetKeywords() { form.keywordsText = DEFAULT_SERVER_IP_KEYWORDS.join('\n'); }

async function save() {
  formError.value = '';
  if (form.enabled && !form.replyText.trim()) { formError.value = 'Cần nhập nội dung trả lời (địa chỉ IP) trước khi bật.'; return; }
  saving.value = true;
  try {
    const saved = await ConfigAPI.update({
      serverIpConfig: {
        enabled: form.enabled,
        replyText: form.replyText.trim(),
        keywords: keywords.value,
        channelIds: form.channelIds,
        cooldownSeconds: Number(form.cooldownSeconds),
        maxMessageLength: Number(form.maxMessageLength),
      },
    });
    applyConfig(saved?.serverIpConfig || undefined);
    toast.success('Đã lưu cấu hình Server IP');
  } catch (error) {
    formError.value = errorMessage(error, 'Không lưu được cấu hình');
    toast.error(formError.value);
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="ops-page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Server IP</h1>
        <p class="page-sub">Bot tự trả lời địa chỉ IP Minecraft khi thành viên hỏi trong kênh chat.</p>
      </div>
    </div>

    <SkeletonBlock v-if="loading" :lines="6" />
    <div v-else-if="loadError" class="alert alert-danger" role="alert">
      {{ loadError }} <StButton variant="ghost" size="sm" @click="load">Thử lại</StButton>
    </div>

    <form v-else class="grid-2 ip-grid" @submit.prevent="save">
      <section class="card">
        <h2>Nội dung trả lời</h2>
        <Switch v-model="form.enabled" :disabled="!canEdit">Bật tự động trả lời IP</Switch>
        <label class="field">Nội dung trả lời
          <textarea v-model="form.replyText" rows="5" :maxlength="SERVER_IP_LIMITS.replyTextMax" :disabled="!canEdit"
            placeholder="Ví dụ: IP server: play.example.net (Java 1.20+)" />
          <span class="muted2 text-xs">{{ replyLength }}/{{ SERVER_IP_LIMITS.replyTextMax }} ký tự. Không ping @everyone/@role (bot đã chặn).</span>
        </label>
        <div class="preview" aria-label="Xem trước tin nhắn">
          <span class="muted2 text-xs">Xem trước</span>
          <div class="preview-msg">{{ form.replyText || 'Chưa có nội dung trả lời' }}</div>
        </div>
      </section>

      <section class="card">
        <h2>Nhận diện câu hỏi</h2>
        <label class="field">Từ khóa (mỗi dòng một cụm, không phân biệt dấu/hoa thường)
          <textarea v-model="form.keywordsText" rows="8" :disabled="!canEdit" />
        </label>
        <div class="flex gap-2">
          <StButton type="button" variant="ghost" size="sm" :disabled="!canEdit" @click="resetKeywords">Khôi phục mặc định</StButton>
          <span class="muted2 text-xs">{{ keywords.length }} từ khóa hợp lệ</span>
        </div>
        <label class="field">Thử câu hỏi
          <input v-model="sample" placeholder="Nhập thử một tin nhắn…" />
        </label>
        <p :class="sampleMatches ? 'ok' : 'muted2'" class="text-sm" role="status">
          {{ sampleMatches ? '✅ Bot sẽ trả lời tin nhắn này' : '— Bot sẽ bỏ qua tin nhắn này' }}
        </p>
        <div class="grid-2">
          <label class="field">Chờ giữa 2 lần trả lời (giây)
            <input v-model.number="form.cooldownSeconds" type="number" :min="SERVER_IP_LIMITS.cooldown[0]" :max="SERVER_IP_LIMITS.cooldown[1]" :disabled="!canEdit" />
          </label>
          <label class="field">Độ dài tin tối đa (ký tự)
            <input v-model.number="form.maxMessageLength" type="number" :min="SERVER_IP_LIMITS.messageLength[0]" :max="SERVER_IP_LIMITS.messageLength[1]" :disabled="!canEdit" />
          </label>
        </div>
        <p class="muted2 text-xs">Chỉ trả lời tin ngắn để tránh nhầm với câu chat dài; cooldown áp dụng theo từng kênh.</p>
      </section>

      <section class="card span-all">
        <h2>Phạm vi kênh</h2>
        <p v-if="resourceWarning" class="muted text-sm" role="status">{{ resourceWarning }}</p>
        <DiscordScopePicker v-model="form.channelIds" :options="resources.channels" label="Kênh được phép (để trống = mọi kênh)" />
        <p v-if="formError" class="alert alert-danger" role="alert">{{ formError }}</p>
        <div class="flex gap-2">
          <StButton v-if="canEdit" type="submit" variant="primary" :disabled="saving">{{ saving ? 'Đang lưu…' : 'Lưu cấu hình' }}</StButton>
          <StButton type="button" variant="ghost" :disabled="saving" @click="load">Tải lại</StButton>
        </div>
      </section>
    </form>
  </div>
</template>

<style scoped>
.ip-grid { align-items: start; }
.span-all { grid-column: 1 / -1; }
.field { display: grid; gap: 6px; margin: 12px 0; }
.field textarea, .field input { width: 100%; }
.preview { display: grid; gap: 6px; margin-top: 8px; }
.preview-msg { background: var(--bg-elevated, rgba(255, 255, 255, 0.04)); border-left: 3px solid var(--brand, #5865f2); border-radius: 6px; padding: 10px 12px; white-space: pre-wrap; word-break: break-word; }
.ok { color: var(--green, #3ba55d); }
.alert-danger { padding: 10px 12px; border-radius: 8px; background: rgba(237, 66, 69, 0.12); color: var(--red, #ed4245); }
@media (max-width: 900px) { .span-all { grid-column: auto; } }
</style>
