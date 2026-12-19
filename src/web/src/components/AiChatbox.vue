<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { AiProviderAPI } from '../api/endpoints';
import { useAuth } from '../stores/auth';
import { useToast } from '../stores/toast';
import StButton from './StButton.vue';
import AiResponseText from './AiResponseText.vue';

const props = defineProps({
  provider: { type: String, default: 'openrouter' },
  model: { type: String, default: '' },
  isReady: { type: Boolean, default: false },
  keyHint: { type: String, default: '' },
});
const emit = defineEmits(['openSettings', 'usageUpdated', 'update:model']);

const auth = useAuth();
const toast = useToast();

// Arena Mode: 'chat' (Chat & Diagnostic Arena) | 'task' (Structured Task & Approval Arena)
const arenaMode = ref('chat');

// ─────────────────────────────────────────────────────────────────────────────
// 1. CHAT & DIAGNOSTIC ARENA STATE
// ─────────────────────────────────────────────────────────────────────────────
const chatMessages = ref([
  {
    id: 'welcome',
    role: 'assistant',
    content:
      'Xin chào Admin! Đây là **AI Chat & Diagnostic Arena** (đã kết nối dữ liệu trực tiếp từ **Discord Guild**, **.env** và **Database**).\n- Bạn có thể hỏi trực tiếp về **thành viên, roles, kênh trong Discord Guild** (ví dụ: `Liệt kê danh sách người chơi có roles Admin`), **ticket cụ thể** (`Kiểm tra ticket #12`), **các ticket gần đây**, hoặc **tình trạng hệ thống**.\n- Sử dụng thanh công cụ bên dưới để chạy **Chẩn đoán hệ thống**, **Soi Database**, **Ping kết nối Model**, hoặc chuyển sang tab **Task Arena** để tạo bản nháp có kiểm duyệt.',
    meta: null,
  },
]);
const chatInput = ref('');
const systemInstructions = ref(
  'Bạn là Trợ lý Quản trị (Admin Copilot) cho hệ thống Discord Bot & Support Desk. Trả lời bằng tiếng Việt rõ ràng, ngắn gọn, có cấu trúc gạch đầu dòng và ưu tiên dữ liệu thực tế từ Discord Guild, .env và Database.',
);
const showAdvancedChat = ref(false);
const temperature = ref(0.4);
const chatBusy = ref(false);
const pingBusy = ref(false);
const chatError = ref('');
const chatScrollRef = ref(null);

// Live Diagnostic Inspector Panel
const activeInspector = ref(''); // '' | 'diagnostics' | 'database' | 'ticket'
const inspectorBusy = ref(false);
const diagnosticsData = ref(null);
const dbStatsData = ref(null);
const selectedTable = ref('');
const tableSampleData = ref(null);
const ticketLookupNum = ref('');
const ticketDiagData = ref(null);

const QUICK_PROMPTS = [
  {
    icon: 'admin_panel_settings',
    label: 'Danh sách Admin & Roles trong Guild',
    prompt: 'Liệt kê danh sách người chơi có roles Admin và tổng quan các roles trong Discord Guild hiện tại.',
  },
  {
    icon: 'confirmation_number',
    label: 'Tóm tắt 5 ticket gần đây',
    prompt: 'Hãy liệt kê và đánh giá nhanh các ticket gần đây trong hệ thống, chỉ ra ticket nào cần ưu tiên xử lý.',
  },
  {
    icon: 'shield',
    label: 'Tư vấn cấu hình Anti-War',
    prompt: 'Đề xuất bộ từ khóa chặn (blockedKeywords) và cấu hình Anti-Toxic / Anti-War tối ưu cho kênh livechat đông thành viên.',
  },
  {
    icon: 'new_releases',
    label: 'Soạn mẫu Broadcast Changelog',
    prompt: 'Viết giúp tôi một mẫu thông báo Broadcast Changelog chuyên nghiệp cho bản cập nhật hệ thống Discord Bot mới.',
  },
];

async function scrollChatToBottom() {
  await nextTick();
  if (chatScrollRef.value) {
    chatScrollRef.value.scrollTop = chatScrollRef.value.scrollHeight;
  }
}

function applyQuickPrompt(text) {
  chatInput.value = text;
}

async function sendChatMessage(overridePrompt = '') {
  const text = String(overridePrompt || chatInput.value || '').trim();
  if (!text || chatBusy.value) return;
  if (!props.isReady) {
    chatError.value = 'Chưa cấu hình API Key cho provider hiện tại.';
    toast.error(chatError.value);
    return;
  }

  chatError.value = '';
  if (!overridePrompt) chatInput.value = '';

  const historyPayload = chatMessages.value
    .filter((m) => m.id !== 'welcome' && (m.role === 'user' || m.role === 'assistant'))
    .slice(-6)
    .map((m) => ({ role: m.role, content: m.content }));

  chatMessages.value.push({
    id: `u-${Date.now()}`,
    role: 'user',
    content: text,
  });
  historyPayload.push({ role: 'user', content: text });
  await scrollChatToBottom();

  chatBusy.value = true;
  try {
    const res = await AiProviderAPI.playground(
      props.provider,
      {
        prompt: text,
        messages: historyPayload,
        instructions: systemInstructions.value.trim() || undefined,
        temperature: Number(temperature.value) || 0.4,
        model: props.model || undefined,
      },
      { timeout: 35000 },
    );

    chatMessages.value.push({
      id: `a-${Date.now()}`,
      role: 'assistant',
      content: res?.response || '(Không có nội dung phản hồi)',
      meta: {
        modelUsed: res?.modelUsed || res?.model || props.model,
        latencyMs: res?.latencyMs,
        totalTokens: res?.usage?.totalTokens ?? 0,
        contextType: res?.tokenStats?.contextType || 'DEFAULT',
        cacheHit: !!res?.tokenStats?.cacheHit,
        fallbackUsed: !!res?.fallbackUsed,
      },
    });
    emit('usageUpdated');
    await scrollChatToBottom();
  } catch (e) {
    const msg = e.response?.data?.message || e.message || 'Lỗi gọi AI Playground';
    chatError.value = msg;
    toast.error(msg);
  } finally {
    chatBusy.value = false;
  }
}

async function testConnectivity() {
  if (pingBusy.value) return;
  pingBusy.value = true;
  chatError.value = '';
  try {
    const res = await AiProviderAPI.test(props.provider, {
      model: props.model || undefined,
    });
    toast.success(
      `Kết nối ${props.provider.toUpperCase()} OK · Model: ${res.modelUsed || res.model} (${res.latencyMs || 0}ms)`,
    );
    emit('usageUpdated');
  } catch (e) {
    const msg = e.response?.data?.message || e.message || 'Kiểm tra kết nối thất bại';
    chatError.value = msg;
    toast.error(msg);
  } finally {
    pingBusy.value = false;
  }
}

function clearChat() {
  chatMessages.value = chatMessages.value.slice(0, 1);
  chatError.value = '';
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text || ''));
    toast.success('Đã sao chép nội dung');
  } catch {
    toast.error('Không thể sao chép');
  }
}

// Live Diagnostics & Database Inspector
async function openSystemDiagnostics() {
  activeInspector.value = activeInspector.value === 'diagnostics' ? '' : 'diagnostics';
  if (activeInspector.value !== 'diagnostics') return;
  inspectorBusy.value = true;
  try {
    diagnosticsData.value = await AiProviderAPI.getDiagnostics();
  } catch (e) {
    toast.error(e.response?.data?.message || 'Không tải được chẩn đoán hệ thống');
  } finally {
    inspectorBusy.value = false;
  }
}

async function openDatabaseInspector() {
  activeInspector.value = activeInspector.value === 'database' ? '' : 'database';
  if (activeInspector.value !== 'database') return;
  inspectorBusy.value = true;
  try {
    dbStatsData.value = await AiProviderAPI.getDatabaseStats();
    if (dbStatsData.value?.tables?.length && !selectedTable.value) {
      await loadTableSample(dbStatsData.value.tables[0].name);
    }
  } catch (e) {
    toast.error(e.response?.data?.message || 'Không đọc được thống kê Database');
  } finally {
    inspectorBusy.value = false;
  }
}

async function loadTableSample(tableName) {
  if (!tableName) return;
  selectedTable.value = tableName;
  inspectorBusy.value = true;
  try {
    tableSampleData.value = await AiProviderAPI.getTableData(tableName, 5);
  } catch (e) {
    toast.error(e.response?.data?.message || `Không đọc được bảng ${tableName}`);
  } finally {
    inspectorBusy.value = false;
  }
}

async function inspectSingleTicket() {
  const num = Number(ticketLookupNum.value);
  if (!Number.isSafeInteger(num) || num < 1) {
    toast.error('Nhập số Ticket hợp lệ (ví dụ: 1, 2, 15)');
    return;
  }
  activeInspector.value = 'ticket';
  inspectorBusy.value = true;
  try {
    ticketDiagData.value = await AiProviderAPI.getTicketDiagnostics(num);
  } catch (e) {
    ticketDiagData.value = null;
    toast.error(e.response?.data?.message || `Không tìm thấy ticket #${num}`);
  } finally {
    inspectorBusy.value = false;
  }
}

function askAiAboutTicket(num) {
  arenaMode.value = 'chat';
  void sendChatMessage(
    `Phân tích chi tiết ticket #${num}, tóm tắt vấn đề của người chơi và gợi ý câu trả lời cho Staff.`,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. TASK & DRAFT ARENA STATE (Preserves full AdminAiDraft governance)
// ─────────────────────────────────────────────────────────────────────────────
const tasks = [
  { kind: 'ticket-summary', label: '📝 Tóm tắt ticket', action: 'Lưu tóm tắt nội bộ' },
  { kind: 'ticket-reply', label: '💬 Soạn phản hồi ticket', action: 'Duyệt gửi Discord' },
  { kind: 'knowledge-revision', label: '📚 Biên tập kiến thức', action: 'Tạo candidate chờ review' },
  { kind: 'config-proposal', label: '⚙️ Đề xuất cấu hình', action: 'Duyệt lưu cấu hình' },
  { kind: 'moderation-analysis', label: '🛡️ Phân tích kiểm duyệt (chỉ đọc)' },
];
const kind = ref('ticket-summary');
const targetId = ref('');
const targets = ref([]);
const recent = ref([]);
const prompt = ref('');
const draft = ref(null);
const edited = ref('');
const analysis = ref(null);
const busy = ref(false);
const error = ref('');
const confirmed = ref(false);
const time = ref(Date.now());
let timer;
let generation = 0;

const identity = computed(() =>
  JSON.stringify({
    id: auth.user?.discordId,
    role: auth.user?.role,
    permissions: auth.user?.permissions,
    allowedOptions: auth.user?.allowedOptions,
    allOptions: auth.user?.allOptions,
  }),
);
const selectedTask = computed(() => tasks.find((task) => task.kind === kind.value));
const selectedTarget = computed(() => targets.value.find((row) => row.id === targetId.value));
const expired = computed(() => draft.value && new Date(draft.value.expiresAt).getTime() <= time.value);
const editable = computed(
  () => draft.value?.status === 'DRAFT' && !expired.value && !draft.value.sourceChanged,
);
const metadata = computed(() => draft.value?.metadata || analysis.value);
const statusLabel = computed(
  () =>
    ({
      DRAFT: 'Chờ duyệt',
      APPLIED: 'Đã lưu',
      QUEUED: 'Chờ Discord xác nhận',
      SENT: 'Discord đã xác nhận gửi',
      FAILED: 'Gửi thất bại',
      FAILED_UNCERTAIN: 'Cần kiểm tra giao nhận',
      CANCELLED: 'Đã hủy gửi do nguồn hoặc quyền thay đổi',
      UNCERTAIN: 'Chưa xác định giao nhận, cần staff kiểm tra',
    })[draft.value?.status] || draft.value?.status,
);

function reset() {
  draft.value = null;
  edited.value = '';
  analysis.value = null;
  confirmed.value = false;
  error.value = '';
}

function setDraft(row) {
  draft.value = row;
  edited.value = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload, null, 2);
  confirmed.value = false;
}

async function execute(fn) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  const request = generation;
  try {
    const result = await fn();
    if (request === generation) return result;
  } catch (e) {
    if (request === generation) {
      error.value = e.response?.data?.message || e.message;
      toast.error(error.value);
    }
  } finally {
    if (request === generation) busy.value = false;
  }
}

async function loadTargets() {
  const request = ++generation;
  targets.value = [];
  targetId.value = '';
  reset();
  busy.value = false;
  try {
    const rows = await AiProviderAPI.draftTargets(kind.value);
    if (request === generation) targets.value = rows;
  } catch (e) {
    if (request === generation) error.value = e.response?.data?.message || e.message;
  }
}

async function loadRecent() {
  const request = generation;
  const rows = await AiProviderAPI.drafts();
  if (request === generation) recent.value = rows;
}

async function generate() {
  const selected = kind.value;
  const row = await execute(() =>
    selected === 'moderation-analysis'
      ? AiProviderAPI.analyzeModeration(targetId.value)
      : AiProviderAPI.createDraft({
          kind: selected,
          targetId: targetId.value,
          prompt: prompt.value,
        }),
  );
  if (!row) return;
  if (selected === 'moderation-analysis') analysis.value = row;
  else setDraft(row);
  emit('usageUpdated');
  await loadRecent().catch(() => {});
}

async function refresh() {
  const row = await execute(() => AiProviderAPI.readDraft(draft.value.id));
  if (row) setDraft(row);
}

async function open(row) {
  arenaMode.value = 'task';
  kind.value = row.kind;
  await nextTick();
  await loadTargets();
  targetId.value = row.targetId;
  const result = await execute(() => AiProviderAPI.readDraft(row.id));
  if (result) setDraft(result);
}

async function saveEdit() {
  let payload = edited.value;
  if (kind.value === 'config-proposal') {
    try {
      payload = JSON.parse(payload);
    } catch {
      error.value = 'Đề xuất cấu hình phải là JSON hợp lệ';
      return;
    }
  }
  const row = await execute(() =>
    AiProviderAPI.editDraft(draft.value.id, payload, draft.value.revision),
  );
  if (row) setDraft(row);
}

async function approve() {
  const original =
    typeof draft.value.payload === 'string'
      ? draft.value.payload
      : JSON.stringify(draft.value.payload, null, 2);
  if (edited.value !== original) {
    error.value = 'Hãy lưu chỉnh sửa rồi đọc và xác nhận bản nháp mới trước khi duyệt';
    return;
  }
  const row = await execute(() => AiProviderAPI.approveDraft(draft.value.id, draft.value.revision));
  if (row) {
    setDraft(row);
    emit('usageUpdated');
    await loadRecent().catch(() => {});
  }
}

watch(kind, loadTargets);
watch(targetId, reset);
watch(edited, () => {
  confirmed.value = false;
});
watch(identity, () => {
  generation++;
  recent.value = [];
  targets.value = [];
  prompt.value = '';
  reset();
  busy.value = false;
  if (auth.isAdmin) {
    loadTargets();
    loadRecent().catch(() => {});
  }
});

onMounted(async () => {
  timer = setInterval(() => {
    time.value = Date.now();
  }, 1000);
  if (auth.isAdmin) {
    await loadTargets();
    await loadRecent().catch(() => {});
  }
});

onUnmounted(() => {
  generation++;
  clearInterval(timer);
});
</script>

<template>
  <section class="admin-playground">
    <!-- Top Header & Arena Mode Switcher -->
    <header class="ap-header">
      <div>
        <div class="ap-title-row">
          <h2>AI Playground & Command Arena</h2>
          <span class="badge badge-blue">{{ provider.toUpperCase() }}</span>
          <span class="badge" :class="isReady ? 'badge-green' : 'badge-red'">
            {{ isReady ? 'Key sẵn sàng' : 'Thiếu API Key' }}
          </span>
        </div>
        <p class="budget">
          Model: <strong>{{ model || 'Model mặc định' }}</strong> · Ngữ cảnh trực tiếp ≤6.5 KB · Đầu ra ≤900 token · Chế độ tiết kiệm (Reasoning tắt)
        </p>
      </div>

      <div class="arena-switcher" role="tablist" aria-label="Chế độ AI Playground">
        <button
          type="button"
          role="tab"
          :aria-selected="arenaMode === 'chat'"
          class="arena-tab-btn"
          :class="{ active: arenaMode === 'chat' }"
          @click="arenaMode = 'chat'"
        >
          <span class="material-symbols-outlined symbol-sm">forum</span>
          Chat & Diagnostic Arena
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="arenaMode === 'task'"
          class="arena-tab-btn"
          :class="{ active: arenaMode === 'task' }"
          @click="arenaMode = 'task'"
        >
          <span class="material-symbols-outlined symbol-sm">task_alt</span>
          Task & Draft Arena
          <span v-if="recent.length" class="mini-count">{{ recent.length }}</span>
        </button>
      </div>
    </header>

    <p v-if="!auth.isAdmin" role="alert" class="error-text">
      Chỉ tài khoản ADMIN có quyền config.manage được dùng AI Playground.
    </p>

    <template v-else>
      <div v-if="!isReady" class="key-warning-banner">
        <span class="material-symbols-outlined">key_off</span>
        <span class="flex-1">Chưa cấu hình API Key cho provider <strong>{{ provider }}</strong>.</span>
        <StButton size="sm" variant="primary" @click="emit('openSettings')">
          Mở cấu hình Key
        </StButton>
      </div>

      <!-- ═══════════════════════════════════════════════════════════════════
           MODE 1: CHAT & DIAGNOSTIC ARENA
           ═══════════════════════════════════════════════════════════════════ -->
      <div v-if="arenaMode === 'chat'" class="chat-arena-layout">
        <!-- Toolbar: Live Diagnostics / DB / Ticket Lookup / Ping -->
        <div class="diagnostic-toolbar">
          <div class="diag-buttons">
            <button
              type="button"
              class="tool-pill"
              :class="{ active: activeInspector === 'diagnostics' }"
              @click="openSystemDiagnostics"
            >
              <span class="material-symbols-outlined symbol-sm">monitor_heart</span>
              Chẩn đoán hệ thống
            </button>
            <button
              type="button"
              class="tool-pill"
              :class="{ active: activeInspector === 'database' }"
              @click="openDatabaseInspector"
            >
              <span class="material-symbols-outlined symbol-sm">database</span>
              Soi Database
            </button>
            <div class="ticket-quick-lookup">
              <input
                v-model="ticketLookupNum"
                type="number"
                min="1"
                placeholder="Ticket #..."
                class="ticket-num-input"
                @keydown.enter.prevent="inspectSingleTicket"
              />
              <button type="button" class="tool-pill" @click="inspectSingleTicket">
                <span class="material-symbols-outlined symbol-sm">manage_search</span>
                Tra cứu
              </button>
            </div>
          </div>

          <div class="diag-right">
            <button
              type="button"
              class="tool-pill"
              :disabled="pingBusy || !isReady"
              @click="testConnectivity"
            >
              <span class="material-symbols-outlined symbol-sm">bolt</span>
              {{ pingBusy ? 'Đang ping…' : 'Ping Model' }}
            </button>
            <button
              type="button"
              class="tool-pill"
              :class="{ active: showAdvancedChat }"
              @click="showAdvancedChat = !showAdvancedChat"
            >
              <span class="material-symbols-outlined symbol-sm">tune</span>
              Tham số AI
            </button>
            <button type="button" class="tool-pill" @click="clearChat">
              <span class="material-symbols-outlined symbol-sm">delete_sweep</span>
              Xóa chat
            </button>
          </div>
        </div>

        <!-- Collapsible Parameter Tuning Panel -->
        <div v-if="showAdvancedChat" class="advanced-params-box">
          <div class="param-col">
            <label>
              System Prompt (Chỉ dẫn vai trò cho AI)
              <textarea
                v-model="systemInstructions"
                rows="2"
                maxlength="1200"
                placeholder="Chỉ dẫn cách AI trả lời..."
              />
            </label>
          </div>
          <div class="param-col param-narrow">
            <label>
              Temperature ({{ Number(temperature).toFixed(2) }})
              <input
                v-model.number="temperature"
                type="range"
                min="0.05"
                max="1.0"
                step="0.05"
              />
              <small class="muted text-xs">Thấp = chính xác, Cao = sáng tạo</small>
            </label>
          </div>
        </div>

        <!-- Collapsible Live Inspector Drawer (Diagnostics / Database / Ticket) -->
        <div v-if="activeInspector" class="inspector-drawer">
          <div class="inspector-head">
            <strong>
              <template v-if="activeInspector === 'diagnostics'">🩺 Báo cáo Chẩn đoán Hệ thống Trực tiếp</template>
              <template v-else-if="activeInspector === 'database'">🗄️ Trình Soi Cấu Trúc & Số Liệu Database</template>
              <template v-else>🎫 Hồ sơ Chẩn đoán Ticket #{{ ticketLookupNum }}</template>
            </strong>
            <button type="button" class="link-btn" @click="activeInspector = ''">Đóng bảng</button>
          </div>

          <p v-if="inspectorBusy" class="muted text-sm">Đang truy vấn dữ liệu thực tế…</p>

          <!-- Diagnostics View -->
          <div v-else-if="activeInspector === 'diagnostics' && diagnosticsData" class="inspector-content">
            <div class="diag-metrics-row">
              <div class="diag-metric">
                <span class="muted text-xs">Điểm sức khỏe</span>
                <strong>{{ diagnosticsData.healthScore ?? 100 }}/100</strong>
              </div>
              <div class="diag-metric">
                <span class="muted text-xs">Ticket đang mở</span>
                <strong>{{ diagnosticsData.summary?.openTickets ?? 0 }}</strong>
              </div>
              <div class="diag-metric">
                <span class="muted text-xs">Chưa nhận (Unclaimed)</span>
                <strong>{{ diagnosticsData.summary?.unclaimedTickets ?? 0 }}</strong>
              </div>
              <div class="diag-metric">
                <span class="muted text-xs">Đánh giá TB</span>
                <strong>{{ diagnosticsData.summary?.avgRating ?? '—' }} ⭐</strong>
              </div>
              <StButton
                size="sm"
                variant="primary"
                @click="sendChatMessage('Dựa vào số liệu hệ thống hiện tại, hãy phân tích các điểm nghẽn vận hành và đề xuất hành động cho Admin.')"
              >
                Nhờ AI phân tích sâu
              </StButton>
            </div>
            <ul v-if="diagnosticsData.issues?.length" class="diag-issues-list">
              <li v-for="iss in diagnosticsData.issues" :key="iss.code">
                <span class="badge" :class="iss.severity === 'WARN' ? 'badge-yellow' : 'badge-blue'">
                  {{ iss.severity }}
                </span>
                <strong>{{ iss.title }}:</strong> {{ iss.detail }}
              </li>
            </ul>
          </div>

          <!-- Database View -->
          <div v-else-if="activeInspector === 'database' && dbStatsData" class="inspector-content">
            <div class="db-table-pills">
              <button
                v-for="tbl in dbStatsData.tables"
                :key="tbl.name"
                type="button"
                class="chip"
                :class="{ active: selectedTable === tbl.name }"
                @click="loadTableSample(tbl.name)"
              >
                {{ tbl.name }} ({{ tbl.count }})
              </button>
            </div>
            <div v-if="tableSampleData" class="db-sample-box">
              <div class="db-sample-meta">
                <span>Bảng <strong>{{ tableSampleData.tableName }}</strong> · Tổng: {{ tableSampleData.totalRows }} bản ghi</span>
                <button
                  type="button"
                  class="link-btn"
                  @click="sendChatMessage(`Hãy tóm tắt tình trạng dữ liệu bảng ${tableSampleData.tableName} và thống kê database hiện tại.`)"
                >
                  Hỏi AI về bảng này →
                </button>
              </div>
              <pre class="code-preview">{{ JSON.stringify(tableSampleData.sampleRows, null, 2) }}</pre>
            </div>
          </div>

          <!-- Single Ticket View -->
          <div v-else-if="activeInspector === 'ticket' && ticketDiagData" class="inspector-content">
            <div class="diag-metrics-row">
              <div class="diag-metric">
                <span class="muted text-xs">Ticket</span>
                <strong>#{{ ticketDiagData.ticket?.ticketNum }} ({{ ticketDiagData.ticket?.status }})</strong>
              </div>
              <div class="diag-metric">
                <span class="muted text-xs">Người tạo</span>
                <strong>{{ ticketDiagData.ticket?.creatorName || ticketDiagData.ticket?.creatorId }}</strong>
              </div>
              <div class="diag-metric">
                <span class="muted text-xs">Số tin nhắn</span>
                <strong>{{ ticketDiagData.messagesCount ?? 0 }}</strong>
              </div>
              <StButton size="sm" variant="primary" @click="askAiAboutTicket(ticketDiagData.ticket?.ticketNum)">
                ✨ Phân tích Ticket #{{ ticketDiagData.ticket?.ticketNum }} bằng AI
              </StButton>
            </div>
          </div>
        </div>

        <!-- Chat Message Stream -->
        <div ref="chatScrollRef" class="chat-stream">
          <div
            v-for="msg in chatMessages"
            :key="msg.id"
            class="chat-bubble-row"
            :class="msg.role === 'user' ? 'is-user' : 'is-assistant'"
          >
            <div class="chat-avatar">
              <span class="material-symbols-outlined symbol-sm">
                {{ msg.role === 'user' ? 'person' : 'smart_toy' }}
              </span>
            </div>
            <div class="chat-bubble">
              <div class="chat-bubble-top">
                <strong>{{ msg.role === 'user' ? (auth.user?.username || 'Admin') : 'AI Copilot' }}</strong>
                <button
                  v-if="msg.role === 'assistant'"
                  type="button"
                  class="copy-mini-btn"
                  title="Sao chép câu trả lời"
                  @click="copyText(msg.content)"
                >
                  <span class="material-symbols-outlined symbol-sm">content_copy</span>
                </button>
              </div>

              <AiResponseText :text="msg.content" />

              <div v-if="msg.meta" class="chat-meta-bar">
                <span>Model: <strong>{{ msg.meta.modelUsed }}</strong></span>
                <span>·</span>
                <span>Ngữ cảnh: <code>{{ msg.meta.contextType }}</code></span>
                <span>·</span>
                <span>{{ msg.meta.totalTokens }} tokens</span>
                <span v-if="msg.meta.latencyMs != null">· {{ (msg.meta.latencyMs / 1000).toFixed(2) }}s</span>
                <span v-if="msg.meta.cacheHit" class="cache-tag">⚡ Cache Hit</span>
              </div>
            </div>
          </div>

          <div v-if="chatBusy" class="chat-bubble-row is-assistant">
            <div class="chat-avatar">
              <span class="material-symbols-outlined symbol-sm">smart_toy</span>
            </div>
            <div class="chat-bubble thinking-bubble">
              <span>AI đang đối chiếu ngữ cảnh hệ thống và tổng hợp câu trả lời…</span>
            </div>
          </div>
        </div>

        <!-- Quick Prompts Strip -->
        <div class="quick-prompts-strip">
          <button
            v-for="qp in QUICK_PROMPTS"
            :key="qp.label"
            type="button"
            class="qp-chip"
            :disabled="chatBusy"
            @click="applyQuickPrompt(qp.prompt)"
          >
            <span class="material-symbols-outlined symbol-sm">{{ qp.icon }}</span>
            {{ qp.label }}
          </button>
        </div>

        <!-- Chat Input Box -->
        <form class="chat-composer" @submit.prevent="sendChatMessage()">
          <textarea
            v-model="chatInput"
            rows="2"
            maxlength="2000"
            :disabled="chatBusy"
            placeholder="Nhập câu hỏi cho AI (VD: Kiểm tra ticket #5, thống kê database, gợi ý xử lý drama livechat)... Nhấn Enter để gửi, Shift+Enter xuống dòng"
            @keydown.enter.exact.prevent="sendChatMessage()"
          />
          <StButton
            type="submit"
            variant="primary"
            :disabled="chatBusy || !isReady || !chatInput.trim()"
          >
            <span class="material-symbols-outlined symbol-sm">send</span>
            {{ chatBusy ? 'Đang gửi…' : 'Gửi' }}
          </StButton>
        </form>
        <p v-if="chatError" role="alert" class="error-text">{{ chatError }}</p>
      </div>

      <!-- ═══════════════════════════════════════════════════════════════════
           MODE 2: TASK & DRAFT ARENA (Structured Governance Workflow)
           ═══════════════════════════════════════════════════════════════════ -->
      <div v-else class="task-arena-layout">
        <div class="task-fields">
          <label>
            Tác vụ chuẩn hóa
            <select v-model="kind" :disabled="busy">
              <option v-for="task in tasks" :key="task.kind" :value="task.kind">
                {{ task.label }}
              </option>
            </select>
          </label>
          <label>
            Nguồn dữ liệu thực tế
            <select v-model="targetId" :disabled="busy">
              <option value="">Chọn nguồn…</option>
              <option v-for="row in targets" :key="row.id" :value="row.id">
                {{ row.label }}
              </option>
            </select>
          </label>
        </div>

        <p v-if="selectedTarget" class="source-link-row">
          <RouterLink :to="selectedTarget.sourceLink" class="link-btn">
            🔗 Mở nguồn đã chọn
          </RouterLink>
          <span>· ID: <code>{{ targetId }}</code></span>
        </p>

        <label v-if="kind !== 'moderation-analysis'">
          Yêu cầu bổ sung cho AI
          <textarea
            v-model="prompt"
            rows="3"
            maxlength="2000"
            :disabled="busy"
            placeholder="Nêu phần cần làm rõ hoặc giọng điệu mong muốn; không nhập mật khẩu hoặc khóa API."
          />
        </label>

        <div class="task-action-row">
          <StButton variant="primary" :disabled="busy || !isReady || !targetId" @click="generate">
            <span class="material-symbols-outlined symbol-sm">auto_awesome</span>
            {{
              busy
                ? 'Đang xử lý…'
                : kind === 'moderation-analysis'
                  ? 'Phân tích nguồn (chỉ đọc)'
                  : 'Tạo bản nháp chuẩn hóa'
            }}
          </StButton>
        </div>

        <p v-if="error" role="alert" class="error-text">{{ error }}</p>

        <article v-if="draft" class="draft-editor">
          <div class="draft-status">
            <strong>{{ statusLabel }}</strong>
            <span>
              Hết hạn: {{ new Date(draft.expiresAt).toLocaleString('vi-VN') }} · Phiên bản {{ draft.revision }}
            </span>
          </div>
          <p v-if="expired" class="error-text">Bản nháp đã hết hạn. Hãy tạo bản mới.</p>
          <p v-if="draft.sourceChanged" class="error-text">
            Nguồn đã thay đổi. Hãy tạo bản mới trước khi duyệt.
          </p>
          <p v-if="draft.kind === 'knowledge-revision'" class="budget">
            Duyệt ở đây chỉ tạo candidate. SmartLearn vẫn yêu cầu review và xác nhận xuất bản cho nguồn riêng tư.
          </p>
          <p v-if="draft.kind === 'config-proposal'" class="budget">
            Chỉ thay đổi các trường FAQ, thu thập Q&A và kiểm duyệt được cho phép. Provider và khóa bảo mật được giữ nguyên.
          </p>
          <label>
            Nội dung đã biên tập
            <textarea
              v-model="edited"
              rows="10"
              :maxlength="draft.kind === 'config-proposal' ? 6500 : 1800"
              :disabled="!editable || busy"
            />
          </label>
          <div class="actions">
            <StButton :disabled="!editable || busy" @click="saveEdit">Lưu chỉnh sửa</StButton>
            <StButton variant="ghost" :disabled="busy" @click="refresh">
              Kiểm tra nguồn / giao nhận
            </StButton>
          </div>
          <template v-if="editable">
            <label class="confirm">
              <input v-model="confirmed" type="checkbox" :disabled="busy" />
              Tôi đã đọc bản nháp và xác nhận đúng nguồn, nội dung và thao tác.
            </label>
            <StButton variant="primary" :disabled="busy || !confirmed" @click="approve">
              {{ selectedTask?.action }}
            </StButton>
          </template>
          <p v-if="draft.status === 'QUEUED'">
            Đã xếp hàng gửi; chưa có xác nhận Discord. Mã giao nhận: {{ draft.result.deliveryId }}
          </p>
          <p v-if="draft.result?.requiresSmartLearnReview">
            <RouterLink to="/knowledge" class="link-btn">
              Mở SmartLearn để review candidate {{ draft.result.candidateId }}
            </RouterLink>
          </p>
        </article>

        <article v-if="analysis" class="draft-editor">
          <strong>Phân tích chỉ đọc</strong>
          <AiResponseText :text="analysis.response" />
          <RouterLink :to="analysis.sourceLink" class="link-btn">
            Mở trường hợp kiểm duyệt →
          </RouterLink>
        </article>

        <p v-if="metadata" class="budget">
          Model thực tế: {{ metadata.modelUsed || 'Không có thông tin' }} ·
          {{ metadata.cacheHit ? 'Cache, không gọi model mới' : 'Yêu cầu model' }} ·
          {{ metadata.usage?.totalTokens ?? 0 }} token · {{ metadata.inputBytes }} byte đầu vào ·
          {{
            metadata.elapsedMs == null
              ? 'Chưa có thời gian xử lý'
              : `${(metadata.elapsedMs / 1000).toFixed(1)} giây`
          }}
        </p>
        <p v-if="metadata?.dataScope" class="budget">
          Phạm vi dữ liệu: nguồn {{ metadata.dataScope.targetId }} · guild {{ metadata.dataScope.guildId }} · mẫu ngữ cảnh có giới hạn.
        </p>

        <details v-if="recent.length" class="recent-drafts-box">
          <summary>Bản nháp gần đây của tài khoản này ({{ recent.length }})</summary>
          <ul>
            <li v-for="row in recent" :key="row.id">
              <button type="button" class="recent-draft-btn" :disabled="busy" @click="open(row)">
                <span>{{ tasks.find((task) => task.kind === row.kind)?.label }}</span>
                <span class="badge badge-gray">{{ row.status }}</span>
                <span class="muted text-xs">{{ new Date(row.createdAt).toLocaleString('vi-VN') }}</span>
              </button>
            </li>
          </ul>
        </details>
      </div>
    </template>
  </section>
</template>

<style scoped>
.admin-playground {
  display: grid;
  gap: 16px;
  padding: 22px;
  border: 1px solid var(--outline-variant, #344054);
  border-radius: 16px;
  background: var(--surface-container-low, #171d2b);
}

.ap-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--outline-variant, #2f3035);
}

.ap-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 4px;
}

.ap-title-row h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
}

.budget {
  color: var(--on-surface-variant, #98a2b3);
  font-size: 12.5px;
  margin: 0;
  line-height: 1.6;
}

.arena-switcher {
  display: inline-flex;
  padding: 4px;
  border-radius: 12px;
  background: var(--surface-container-high, #2b2d31);
  border: 1px solid var(--outline-variant, #344054);
  gap: 4px;
}

.arena-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--on-surface-variant, #98a2b3);
  font-size: 13px;
  font-weight: 600;
  transition: all 150ms ease;
}

.arena-tab-btn.active {
  background: var(--primary, #0071e3);
  color: #fff;
  box-shadow: 0 2px 10px rgba(0, 113, 227, 0.25);
}

.mini-count {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  background: rgba(255, 255, 255, 0.2);
}

.key-warning-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--error, #ff453a), transparent 86%);
  border: 1px solid color-mix(in srgb, var(--error, #ff453a), transparent 55%);
}

/* CHAT ARENA STYLES */
.chat-arena-layout {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.diagnostic-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 12px;
  background: var(--surface-container, #1c1c1e);
  border: 1px solid var(--outline-variant, #2f3035);
}

.diag-buttons,
.diag-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.tool-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 11px;
  border-radius: 8px;
  border: 1px solid var(--outline-variant, #344054);
  background: var(--surface-container-high, #2b2d31);
  color: var(--on-surface, #f5f5f7);
  font-size: 12px;
  font-weight: 500;
  transition: all 140ms ease;
}

.tool-pill:hover:not(:disabled) {
  border-color: var(--primary, #0071e3);
}

.tool-pill.active {
  border-color: var(--primary, #0071e3);
  background: color-mix(in srgb, var(--primary, #0071e3), transparent 82%);
  color: var(--primary, #2997ff);
}

.ticket-quick-lookup {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ticket-num-input {
  width: 96px !important;
  padding: 5px 9px !important;
  font-size: 12px !important;
  border-radius: 8px !important;
}

.advanced-params-box {
  display: grid;
  grid-template-columns: 3fr 1fr;
  gap: 14px;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--surface-container, #1c1c1e);
  border: 1px solid var(--outline-variant, #2f3035);
}

.inspector-drawer {
  padding: 14px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--primary, #0071e3), var(--outline-variant) 60%);
  background: var(--surface-container, #1c1c1e);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.inspector-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.diag-metrics-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.diag-metric {
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--surface-container-high, #2b2d31);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.diag-issues-list {
  margin: 6px 0 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
  font-size: 12.5px;
}

.db-table-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.db-sample-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.db-sample-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12.5px;
}

.code-preview {
  margin: 0;
  padding: 10px;
  border-radius: 8px;
  background: var(--surface-container-lowest, #0b0d13);
  font-size: 11.5px;
  max-height: 180px;
  overflow: auto;
}

.chat-stream {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 420px;
  min-height: 240px;
  overflow-y: auto;
  padding: 14px;
  border-radius: 12px;
  background: var(--surface-container, #141720);
  border: 1px solid var(--outline-variant, #2b2f3a);
}

.chat-bubble-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.chat-bubble-row.is-user {
  flex-direction: row-reverse;
}

.chat-avatar {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--surface-container-highest, #2d3240);
  color: var(--on-surface);
  flex-shrink: 0;
}

.chat-bubble-row.is-user .chat-avatar {
  background: var(--primary, #0071e3);
  color: #fff;
}

.chat-bubble {
  max-width: min(780px, 88%);
  padding: 10px 14px;
  border-radius: 12px;
  background: var(--surface-container-high, #232733);
  border: 1px solid var(--outline-variant, #343946);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.chat-bubble-row.is-user .chat-bubble {
  background: color-mix(in srgb, var(--primary, #0071e3), var(--surface-container-high) 78%);
  border-color: color-mix(in srgb, var(--primary, #0071e3), transparent 55%);
}

.chat-bubble-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--on-surface-variant);
}

.copy-mini-btn {
  background: none;
  border: 0;
  color: var(--on-surface-variant);
  padding: 2px;
  border-radius: 4px;
}

.copy-mini-btn:hover {
  color: var(--on-surface);
}

.chat-meta-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--outline-variant, rgba(255, 255, 255, 0.1));
  font-size: 11px;
  color: var(--on-surface-variant);
}

.cache-tag {
  color: var(--success, #30d158);
  font-weight: 600;
}

.thinking-bubble {
  font-style: italic;
  color: var(--on-surface-variant);
}

.quick-prompts-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.qp-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--outline-variant);
  background: var(--surface-container);
  color: var(--on-surface-variant);
  font-size: 12px;
  transition: all 140ms ease;
}

.qp-chip:hover:not(:disabled) {
  border-color: var(--primary);
  color: var(--on-surface);
}

.chat-composer {
  display: flex;
  gap: 10px;
  align-items: stretch;
}

.chat-composer textarea {
  flex: 1;
  resize: vertical;
  min-height: 54px;
}

/* TASK ARENA STYLES */
.task-arena-layout {
  display: grid;
  gap: 14px;
}

.task-fields {
  display: grid;
  grid-template-columns: 1fr 2fr;
  gap: 14px;
}

label {
  display: grid;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
}

select,
textarea {
  width: 100%;
  box-sizing: border-box;
  color: inherit;
  background: var(--surface-container-highest, #101522);
  border: 1px solid var(--outline-variant, #344054);
  border-radius: 10px;
  padding: 10px 12px;
  font: inherit;
}

textarea {
  resize: vertical;
}

.source-link-row {
  margin: 0;
  font-size: 13px;
}

.link-btn {
  background: none;
  border: 0;
  color: var(--primary, #2997ff);
  font-weight: 600;
  cursor: pointer;
  padding: 0;
}

.draft-editor {
  display: grid;
  gap: 14px;
  padding: 18px;
  border: 1px solid var(--outline-variant, #344054);
  border-radius: 12px;
  background: var(--surface-container, #1c1c1e);
}

.draft-status,
.actions {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
}

.draft-status span {
  color: var(--on-surface-variant, #98a2b3);
  font-size: 12.5px;
}

.confirm {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
}

.error-text {
  color: var(--error, #f97066);
  margin: 0;
}

.recent-drafts-box summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  color: var(--on-surface-variant);
}

.recent-drafts-box ul {
  list-style: none;
  padding: 0;
  margin: 10px 0 0;
  display: grid;
  gap: 6px;
}

.recent-draft-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--outline-variant);
  background: var(--surface-container);
  color: var(--on-surface);
  font-size: 12.5px;
}

@media (max-width: 768px) {
  .task-fields,
  .advanced-params-box {
    grid-template-columns: 1fr;
  }
  .admin-playground {
    padding: 14px;
  }
  .chat-composer {
    flex-direction: column;
  }
}
</style>
