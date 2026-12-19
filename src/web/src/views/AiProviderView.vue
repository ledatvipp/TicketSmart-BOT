<script setup>
import { computed, onMounted, ref } from 'vue';
import { AiProviderAPI, ConfigAPI } from '../api/endpoints';
import { useToast } from '../stores/toast';
import StButton from '../components/StButton.vue';
import Switch from '../components/Switch.vue';
import Tabs from '../components/Tabs.vue';
import DiscordScopePicker from '../components/DiscordScopePicker.vue';
import AiChatbox from '../components/AiChatbox.vue';

const toast = useToast();
const activeTab = ref('chat');
const tabs = [
  { value: 'chat', label: '⚡ AI Playground (Chat & Task Arena)' },
  { value: 'settings', label: '⚙️ Cấu hình Provider & Model' },
];

const POPULAR_MODELS = [
  'qwen/qwen3.7-flash',
  'qwen/qwen3.8-flash',
  'qwen/qwen3-235b-a22b:free',
  'deepseek/deepseek-chat-v3-0324:free',
  'google/gemini-2.5-flash',
  'openai/gpt-4o-mini',
  'anthropic/claude-3.5-haiku',
];

const config = ref(null);
const status = ref({});
const resources = ref({ channels: [], roles: [] });
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const key = ref('');
const keyProvider = ref('openrouter');
const supportChannels = ref([]);

const model = computed({
  get: () => (config.value?.aiProvider === 'minimax' ? config.value?.miniMaxModel : config.value?.openRouterModel) || '',
  set: (val) => {
    if (!config.value) return;
    if (config.value.aiProvider === 'minimax') {
      config.value.miniMaxModel = val;
    } else {
      config.value.openRouterModel = val;
    }
  },
});

const currentProvider = computed(() => config.value?.aiProvider || 'openrouter');
const keyStatus = computed(() => status.value?.providers?.[currentProvider.value] || {});

function fail(e) {
  error.value = e.response?.data?.message || e.message || 'Thao tác thất bại';
  toast.error(error.value);
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [cfg, st] = await Promise.all([ConfigAPI.get(), AiProviderAPI.status()]);
    config.value = cfg;
    status.value = st;
    keyProvider.value = config.value?.aiProvider || 'openrouter';
    supportChannels.value = String(config.value.smartSupportChannelIds || '').split(',').filter(Boolean);
    resources.value = await ConfigAPI.discordResources().catch(() => ({ channels: [], roles: [] }));
  } catch (e) {
    fail(e);
  } finally {
    loading.value = false;
  }
}

async function action(fn) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await fn();
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}

function save() {
  return action(async () => {
    const fields = [
      'aiAdminOnly',
      'aiProvider',
      'miniMaxModel',
      'miniMaxThinkingEnabled',
      'miniMaxMaxCompletionTokens',
      'openRouterModel',
      'openRouterAnswerModel',
      'openRouterTriageModel',
      'openRouterEmbeddingModel',
      'openRouterReasoningEnabled',
      'openRouterReasoningEffort',
      'smartSupportEnabled',
      'smartAiEnabled',
      'smartKnowledgeEnabled',
      'smartKnowledgeAiEnabled',
      'smartDefaultClusterKey',
      'smartClusterChannelMap',
      'aiChatConfig',
    ];
    const payload = Object.fromEntries(fields.map((field) => [field, config.value[field]]));
    if (config.value.aiAdminOnly !== false) {
      payload.smartAiEnabled = false;
      payload.smartKnowledgeAiEnabled = false;
      payload.aiChatConfig = { ...payload.aiChatConfig, enabled: false };
    }
    payload.smartSupportChannelIds = supportChannels.value.join(',');
    payload.smartMentionOnly = false;
    config.value = await ConfigAPI.update(payload);
    status.value = await AiProviderAPI.status();
    toast.success('Đã lưu cấu hình AI thành công');
  });
}

function saveKey() {
  return action(async () => {
    status.value = await AiProviderAPI.saveKey(keyProvider.value, key.value);
    key.value = '';
    toast.success('Đã lưu key mã hóa bảo mật');
  });
}

function deleteKey() {
  if (!confirm(`Xóa key dashboard của ${keyProvider.value}?`)) return;
  return action(async () => {
    status.value = await AiProviderAPI.deleteKey(keyProvider.value);
    key.value = '';
    toast.success('Đã xóa key dashboard');
  });
}

async function refreshStatus() {
  try {
    status.value = await AiProviderAPI.status();
  } catch {}
}

onMounted(load);
</script>

<template>
  <div class="page-header">
    <div>
      <h1 class="page-title">AI Playground & Quản trị Model</h1>
      <p class="page-sub">Chat Arena hỏi đáp trực tiếp dữ liệu hệ thống & Task Arena duyệt tác vụ chuẩn hóa</p>
    </div>
    <div class="header-actions">
      <StButton
        v-if="activeTab === 'settings'"
        :disabled="busy || loading"
        variant="primary"
        @click="save"
      >
        Lưu cấu hình
      </StButton>
      <StButton
        v-else
        variant="secondary"
        @click="activeTab = 'settings'"
      >
        ⚙️ Quản lý Provider
      </StButton>
    </div>
  </div>

  <p v-if="error" role="alert" class="error-text">{{ error }}</p>
  <p v-if="loading" class="muted">Đang tải cấu hình AI…</p>

  <div v-else-if="config" class="ai-view-wrapper">
    <datalist id="openrouter-models">
      <option v-for="m in POPULAR_MODELS" :key="m" :value="m" />
    </datalist>

    <!-- View Switcher Tabs -->
    <div class="tabs-nav-bar">
      <Tabs v-model="activeTab" :tabs="tabs" />
    </div>

    <!-- TAB 1: Modern AI Chatbox Playground -->
    <div v-if="activeTab === 'chat'" class="chat-tab-content">
      <AiChatbox
        :provider="currentProvider"
        :model="model"
        :is-ready="!!keyStatus.ready"
        :key-hint="keyStatus.keyHint"
        @update:model="(newModel) => model = newModel"
        @open-settings="activeTab = 'settings'"
        @usage-updated="refreshStatus"
      />

      <!-- Quick stats overview under chatbox -->
      <div class="chat-bottom-stats">
        <div class="stat-pill">
          <span class="stat-label">Provider:</span>
          <span class="stat-val uppercase">{{ config.aiProvider }}</span>
        </div>
        <div class="stat-pill">
          <span class="stat-label">Model hiện tại:</span>
          <span class="stat-val highlight">{{ model }}</span>
        </div>
        <div class="stat-pill">
          <span class="stat-label">Trạng thái Key:</span>
          <span class="stat-val" :class="{ 'text-green': keyStatus.ready, 'text-red': !keyStatus.ready }">
            {{ keyStatus.ready ? '● Sẵn sàng' : '○ Chưa có key' }} ({{ keyStatus.keyHint || 'môi trường' }})
          </span>
        </div>
        <div class="stat-pill">
          <span class="stat-label">Chế độ:</span>
          <span class="stat-val">Chat Arena + Task Arena</span>
        </div>
      </div>
    </div>

    <!-- TAB 2: Full Configuration Grid -->
    <div v-else class="ai-grid">
      <!-- Card 1: Provider & Model Settings -->
      <section class="card">
        <div class="card-header-row">
          <h2>Provider đang dùng</h2>
          <StButton variant="ghost" style="font-size: 12px; padding: 4px 8px;" @click="activeTab = 'chat'">
            Mở Playground
          </StButton>
        </div>

        <label>
          Provider chính
          <select v-model="config.aiProvider">
            <option value="openrouter">OpenRouter</option>
            <option value="minimax">MiniMax trực tiếp</option>
          </select>
        </label>

        <template v-if="config.aiProvider === 'minimax'">
          <label>Model<input v-model="config.miniMaxModel" placeholder="MiniMax-M3" /></label>
          <label class="toggle"><Switch v-model="config.miniMaxThinkingEnabled" /> Bật thinking</label>
          <label>Ngân sách completion token<input v-model.number="config.miniMaxMaxCompletionTokens" type="number" min="256" max="32768" /></label>
          <p class="muted text-sm">Thinking dùng chung ngân sách token; nên tăng ngân sách khi bật. Reasoning không được gửi ra Discord.</p>
        </template>

        <template v-else>
          <label>
            Model mặc định
            <input v-model="config.openRouterModel" list="openrouter-models" placeholder="qwen/qwen3.8-flash" />
            <p class="muted text-sm">Nhập model ID được provider hỗ trợ; kết quả sẽ hiển thị model thực tế.</p>
          </label>

          <div class="quick-picks">
            <button
              v-for="m in POPULAR_MODELS"
              :key="m"
              type="button"
              class="chip-btn"
              :class="{ active: config.openRouterModel === m }"
              @click="config.openRouterModel = m"
            >
              {{ m.split('/').pop() }}
            </button>
          </div>

          <label>Model trả lời riêng (tùy chọn)<input v-model="config.openRouterAnswerModel" list="openrouter-models" placeholder="Để trống = dùng model mặc định" /></label>
          <label>Model triage riêng (tùy chọn)<input v-model="config.openRouterTriageModel" list="openrouter-models" placeholder="Để trống = dùng model mặc định" /></label>
          <label class="toggle"><Switch v-model="config.openRouterReasoningEnabled" /> Bật reasoning (suy luận sâu)</label>
          <label>Reasoning effort<select v-model="config.openRouterReasoningEffort"><option v-for="v in ['minimal','low','medium','high']" :key="v">{{ v }}</option></select></label>
        </template>

        <label>Embedding OpenRouter riêng<input v-model="config.openRouterEmbeddingModel" /></label>
        <p class="muted text-sm">Thiếu key embedding sẽ tìm knowledge base bằng so khớp từ khóa.</p>

        <div style="margin-top: 16px;">
          <StButton variant="primary" style="width: 100%; gap: 8px;" @click="activeTab = 'chat'">
            Mở AI Playground quản trị
          </StButton>
        </div>
      </section>

      <!-- Card 2: API Keys Management & Token Usage -->
      <section class="card">
        <h2>Quản lý API Key & Token</h2>
        <label>
          Kho key
          <select v-model="keyProvider">
            <option value="openrouter">OpenRouter API</option>
            <option value="minimax">MiniMax API</option>
          </select>
        </label>
        <div class="key-status-box">
          <span class="status-dot" :class="{ ok: status.providers?.[keyProvider]?.ready }"></span>
          <span>{{ status.providers?.[keyProvider]?.ready ? 'Đã cấu hình' : 'Chưa có key' }}</span>
          <span class="divider">·</span>
          <span>Hint: {{ status.providers?.[keyProvider]?.keyHint || '—' }}</span>
          <span class="divider">·</span>
          <span>Nguồn: {{ status.providers?.[keyProvider]?.keySource || '—' }}</span>
        </div>
        <p class="muted text-sm">Key được mã hóa bảo mật AES-256 ở backend. Xóa key dashboard sẽ hoàn trả về key trong file cấu hình .env nếu có.</p>

        <label>
          Cập nhật Key mới
          <input v-model="key" type="password" autocomplete="new-password" placeholder="sk-or-v1-... hoặc MiniMax Group/API Key" />
        </label>
        <div class="flex gap-2">
          <StButton :disabled="busy || !key.trim()" variant="primary" @click="saveKey">Lưu key bảo mật</StButton>
          <StButton :disabled="busy" variant="danger" @click="deleteKey">Xóa key dashboard</StButton>
        </div>

        <h3 style="margin-top: 20px;">Lịch sử sử dụng AI Tokens</h3>
        <p class="muted text-xs">Số liệu tiêu thụ token tích lũy thực tế từ bot và dashboard:</p>
        <div v-if="!status.tokenUsage?.length" class="muted text-sm">Chưa có số liệu token.</div>
        <div v-else class="token-table">
          <div v-for="row in status.tokenUsage" :key="row.provider + row.model + row.purpose" class="token-row">
            <div class="token-main">
              <strong class="token-model">{{ row.model }}</strong>
              <span class="token-purpose">({{ row.purpose }})</span>
            </div>
            <div class="token-stats">
              <span>{{ row.totalTokens }} tokens</span>
              <span class="divider">·</span>
              <span>{{ row.requests }} reqs</span>
            </div>
          </div>
        </div>
      </section>

      <!-- Card 3: Public FAQ Settings -->
      <section class="card">
        <h2>FAQ & Kiến thức cộng đồng</h2>
        <label class="toggle"><Switch v-model="config.smartSupportEnabled" /> Bật hỗ trợ FAQ tự động</label>
        <p v-if="config.aiAdminOnly !== false" class="muted">AI chỉ được gọi từ Playground quản trị. FAQ công khai trả lời theo kiến thức đã duyệt và luật xác định.</p>
        <label v-else class="toggle"><Switch v-model="config.smartAiEnabled" /> AI tự động phân loại câu hỏi</label>
        <label class="toggle"><Switch v-model="config.smartKnowledgeEnabled" /> Sử dụng kho Knowledge Base đã duyệt</label>
        <label v-if="config.aiAdminOnly === false" class="toggle"><Switch v-model="config.smartKnowledgeAiEnabled" /> AI diễn đạt câu trả lời có trích dẫn nguồn</label>
        <DiscordScopePicker v-model="supportChannels" :options="resources.channels" label="Kênh FAQ hỗ trợ" />
        <p class="muted text-sm">Danh sách kênh rỗng = tắt FAQ công khai, kể cả khi tag bot.</p>
        <label>Cụm máy chủ mặc định (Cluster Key)<input v-model="config.smartDefaultClusterKey" placeholder="Ví dụ: skyblock" /></label>
        <label>Ánh xạ kênh → cụm (JSON)<textarea v-model="config.smartClusterChannelMap" rows="3" placeholder='{"CHANNEL_ID":"skyblock"}' /></label>
      </section>

      <!-- Card 4: Tag-Bot Chat Configuration -->
      <section v-if="config.aiAdminOnly === false" class="card">
        <h2>Trò chuyện khi Tag Bot</h2>
        <label class="toggle"><Switch v-model="config.aiChatConfig.enabled" /> Bật trò chuyện khi tag bot</label>
        <DiscordScopePicker v-model="config.aiChatConfig.channelIds" :options="resources.channels" label="Kênh cho phép tag chat" />
        <p class="muted text-sm">Danh sách kênh rỗng = tắt chat công khai, kể cả khi tag bot.</p>
        <label>
          Giọng điệu trả lời
          <select v-model="config.aiChatConfig.style">
            <option value="friendly">Thân thiện, hòa đồng</option>
            <option value="concise">Ngắn gọn, súc tích</option>
            <option value="playful">Hài hước, vui vẻ</option>
          </select>
        </label>
        <label>Chỉ dẫn phong cách riêng (System Prompt)<textarea v-model="config.aiChatConfig.customPrompt" rows="3" maxlength="4000" placeholder="Bạn là bot hỗ trợ của server Minecraft..." /></label>
        <label>Số tin nhắn ngữ cảnh giữ lại<input v-model.number="config.aiChatConfig.maxContextMessages" type="number" min="2" max="12" /></label>
        <label>Thời gian giữ ngữ cảnh (phút)<input v-model.number="config.aiChatConfig.ttlMinutes" type="number" min="2" max="60" /></label>
      </section>
    </div>
  </div>
</template>

<style scoped>
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20px;
}

.header-actions {
  display: flex;
  gap: 10px;
}

.tabs-nav-bar {
  margin-bottom: 18px;
}

.chat-tab-content {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.chat-bottom-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  background: var(--surface-container, #1e1f23);
  border-radius: 12px;
  border: 1px solid var(--outline-variant, rgba(255, 255, 255, 0.06));
}

.stat-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  padding: 3px 8px;
  background: var(--surface-container-high, #2b2d31);
  border-radius: 6px;
}

.stat-label {
  color: var(--outline, #8a8d94);
}

.stat-val {
  font-weight: 600;
  color: var(--on-surface, #f5f5f7);
}

.stat-val.highlight {
  color: var(--primary, #0071e3);
}

.stat-val.uppercase {
  text-transform: uppercase;
}

.text-green {
  color: #30d158 !important;
}

.text-red {
  color: #ff453a !important;
}

.text-purple {
  color: #9d7bff !important;
}

.ai-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.card-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

label {
  display: grid;
  gap: 6px;
  margin: 12px 0;
}

.toggle {
  display: flex;
  align-items: center;
  gap: 10px;
}

.quick-picks {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: -6px;
  margin-bottom: 8px;
}

.chip-btn {
  padding: 4px 10px;
  font-size: 0.8rem;
  border-radius: 9999px;
  border: 1px solid var(--border, #374151);
  background: var(--surface-container, #1f2937);
  color: var(--text-muted, #9ca3af);
  cursor: pointer;
  transition: all 0.15s ease;
}

.chip-btn:hover {
  border-color: var(--primary, #0071e3);
  color: var(--text, #f3f4f6);
}

.chip-btn.active {
  background: rgba(0, 113, 227, 0.15);
  border-color: var(--primary, #0071e3);
  color: var(--primary, #0071e3);
  font-weight: 600;
}

.key-status-box {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--surface-container-high, #2b2d31);
  border-radius: 8px;
  font-size: 12px;
  margin: 8px 0;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #ff453a;
}

.status-dot.ok {
  background: #30d158;
  box-shadow: 0 0 8px #30d158;
}

.divider {
  color: var(--outline, #8a8d94);
}

.token-table {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}

.token-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 10px;
  background: var(--surface-container-high, #2b2d31);
  border-radius: 6px;
  font-size: 12px;
}

.token-main {
  display: flex;
  align-items: center;
  gap: 6px;
}

.token-purpose {
  color: var(--outline, #8a8d94);
  font-size: 11px;
}

.token-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--outline, #8a8d94);
}

.error-text {
  color: var(--error, #ef4444);
}

@media (max-width: 900px) {
  .ai-grid {
    grid-template-columns: 1fr;
  }
}
</style>

