<script setup>
import { computed, onMounted, ref } from 'vue';
import { ConfigAPI, ModerationAPI } from '../api/endpoints';
import { useAuth } from '../stores/auth';
import { useToast } from '../stores/toast';
import StButton from '../components/StButton.vue';
import Switch from '../components/Switch.vue';
import DiscordScopePicker from '../components/DiscordScopePicker.vue';
import Modal from '../components/Modal.vue';

const auth = useAuth(); const toast = useToast();
const tab = ref('cases'); const cases = ref([]); const overview = ref(null); const hasMore = ref(false);
const status = ref(''); const categoryFilter = ref(''); const userId = ref(''); const offset = ref(0); const loading = ref(false); const error = ref('');
const selected = ref(null); const detailOpen = ref(false); const detailLoading = ref(false); const detailError = ref('');
const review = ref({ action: 'dismiss', reason: '' }); const busy = ref(false);
const config = ref(null); const resources = ref({ channels: [], roles: [] }); const domains = ref('');
const inviteCodes = ref(''); const keywords = ref(''); const blockedNameTerms = ref(''); const allowedNameTerms = ref(''); const adminOnly = ref(true);
const configLoading = ref(false); const configBusy = ref(false); const configError = ref(''); const resourceWarning = ref('');
const canConfigure = computed(() => auth.can('config.manage'));
const canManage = computed(() => auth.can('moderation.manage'));
const reviewable = computed(() => ['REVIEW', 'CONFIRMED', 'PENDING'].includes(selected.value?.status));
const labels = { REVIEW: 'Cần xem xét', CONFIRMED: 'Đã xác nhận', DISMISSED: 'Bỏ qua', COMPLETED: 'Đã xử lý', FAILED: 'Thất bại', PENDING: 'Chờ xử lý', pending: 'Chờ giao', retry: 'Chờ thử lại', leased: 'Đang giao', delivered: 'Đã giao', dead: 'Đã dừng' };
const categories = { spam: 'Spam', toxic: 'Công kích / Toxic', drama: 'Tranh cãi / Gây War', rmt: 'Mua bán tiền thật', scam: 'Liên kết bị chặn', advertisement: 'Invite quảng cáo', 'nickname-impersonation': 'Giả danh tên Staff' };
const filteredCases = computed(() => categoryFilter.value ? cases.value.filter(row => row.category === categoryFilter.value) : cases.value);
const label = value => labels[value] || value || '—';
const date = value => value ? new Date(value).toLocaleString('vi-VN') : '—';
const percent = value => `${Math.round(Number(value || 0) * 100)}%`;
const message = err => err.response?.data?.message || err.message || 'Không thể thực hiện thao tác';
function sourceLink(row, messageId) {
  const channelId = row.channelId || selected.value?.channelId;
  const guildId = selected.value?.guildId;
  const id = messageId || row.messageId;
  return [guildId, channelId, id].every(value => /^\d{15,22}$/.test(value || '')) ? `https://discord.com/channels/${guildId}/${channelId}/${id}` : null;
}
async function loadCases() {
  if (userId.value.trim() && !/^\d{15,22}$/.test(userId.value.trim())) { error.value = 'ID người dùng cần có 15–22 chữ số.'; return; }
  loading.value = true; error.value = '';
  try { const data = await ModerationAPI.list({ status: status.value || undefined, userId: userId.value.trim() || undefined, limit: 30, offset: offset.value }); cases.value = data.items; hasMore.value = typeof data.hasMore === 'boolean' ? data.hasMore : true; }
  catch (err) { error.value = message(err); } finally { loading.value = false; }
}
function filter() { offset.value = 0; return loadCases(); }
async function refreshOverview() { try { overview.value = await ModerationAPI.overview(); } catch { /* Cases still have their own loading and error state. */ } }
async function loadConfig() {
  if (!canConfigure.value) return;
  configLoading.value = true; configError.value = ''; resourceWarning.value = '';
  try {
    const data = await ConfigAPI.get();
    adminOnly.value = data.aiAdminOnly !== false;
    config.value = {
      antiToxicEnabled: true,
      antiWarEnabled: true,
      autoDeleteToxic: false,
      antiImpersonationEnabled: true,
      antiImpersonationNotifyUser: true,
      impersonationFallbackPrefix: 'Thành viên',
      blockedNameTerms: [],
      allowedNameTerms: [],
      warSlowmodeSeconds: 15,
      warTriggerCount: 4,
      blockedKeywords: [],
      ...data.moderationConfig,
    };
    inviteCodes.value = (config.value.allowedInviteCodes || []).join('\n');
    domains.value = (config.value.blockedDomains || []).join('\n');
    keywords.value = (config.value.blockedKeywords || []).join('\n');
    blockedNameTerms.value = (config.value.blockedNameTerms || []).join('\n');
    allowedNameTerms.value = (config.value.allowedNameTerms || []).join('\n');
  }
  catch (err) { configError.value = message(err); }
  try { resources.value = await ConfigAPI.discordResources(); } catch { resourceWarning.value = 'Chưa tải được danh sách Discord. Bạn có thể nhập ID trực tiếp.'; }
  configLoading.value = false;
}
async function openCase(id) {
  if (busy.value || detailLoading.value) return;
  selected.value = null; detailOpen.value = true; detailLoading.value = true; detailError.value = '';
  review.value = { action: 'dismiss', reason: '' };
  try { const data = await ModerationAPI.get(id); if (detailOpen.value) selected.value = data; }
  catch (err) { detailError.value = message(err); } finally { detailLoading.value = false; }
}
function close() { if (!busy.value) detailOpen.value = false; }
async function submitReview() {
  if (busy.value || !canManage.value || !reviewable.value || !review.value.reason.trim()) return;
  busy.value = true; detailError.value = '';
  try {
    const id = selected.value.id;
    await ModerationAPI.review(id, { action: review.value.action, reason: review.value.reason.trim() });
    selected.value = await ModerationAPI.get(id); review.value.reason = '';
    toast.success('Đã lưu quyết định kiểm duyệt'); await Promise.all([loadCases(), refreshOverview()]);
  } catch (err) { detailError.value = message(err); toast.error(detailError.value); } finally { busy.value = false; }
}
async function saveConfig() {
  if (!canConfigure.value || configBusy.value || !config.value) return;
  const blockedDomains = [...new Set(domains.value.split(/[\s,]+/).map(value => value.trim().toLowerCase()).filter(Boolean))];
  if (blockedDomains.some(value => !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(value))) { configError.value = 'Chỉ nhập tên miền, ví dụ example.com; không nhập https:// hoặc đường dẫn.'; return; }
  if (blockedDomains.length > 100) { configError.value = 'Tối đa 100 tên miền.'; return; }
  const allowedInviteCodes = [...new Set(inviteCodes.value.split(/[\s,]+/).filter(Boolean))];
  if (allowedInviteCodes.length > 100 || allowedInviteCodes.some(value => !/^[A-Za-z0-9_-]{2,100}$/.test(value))) { configError.value = 'Nhập tối đa 100 mã invite hợp lệ, mỗi dòng một mã.'; return; }
  const blockedKeywords = [...new Set(keywords.value.split(/\r?\n|,/).map(value => value.trim().toLowerCase()).filter(value => value.length >= 2 && value.length <= 80))].slice(0, 200);
  const parsedBlockedNames = [...new Set(blockedNameTerms.value.split(/\r?\n|,/).map(value => value.replace(/\s+/g, ' ').trim().toLowerCase()).filter(value => value.length >= 2 && value.length <= 40))].slice(0, 100);
  const parsedAllowedNames = [...new Set(allowedNameTerms.value.split(/\r?\n|,/).map(value => value.replace(/\s+/g, ' ').trim().toLowerCase()).filter(value => value.length >= 2 && value.length <= 40))].slice(0, 100);
  configBusy.value = true; configError.value = '';
  try {
    const data = await ConfigAPI.update({
      moderationConfig: {
        ...config.value,
        logChannelId: config.value.logChannelId || null,
        blockedDomains,
        allowedInviteCodes,
        blockedKeywords,
        blockedNameTerms: parsedBlockedNames,
        allowedNameTerms: parsedAllowedNames,
        warSlowmodeSeconds: Math.min(120, Math.max(5, Number(config.value.warSlowmodeSeconds) || 15)),
        warTriggerCount: Math.min(20, Math.max(3, Number(config.value.warTriggerCount) || 4)),
        ...(adminOnly.value ? { aiEnabled: false, autoTimeoutSpam: false, slowmodeEnabled: false } : {}),
      },
    });
    config.value = data.moderationConfig;
    domains.value = (config.value.blockedDomains || []).join('\n');
    keywords.value = (config.value.blockedKeywords || []).join('\n');
    blockedNameTerms.value = (config.value.blockedNameTerms || []).join('\n');
    allowedNameTerms.value = (config.value.allowedNameTerms || []).join('\n');
    toast.success('Đã lưu cấu hình kiểm duyệt & Anti-War');
    await refreshOverview();
  } catch (err) { configError.value = message(err); toast.error(configError.value); } finally { configBusy.value = false; }
}
onMounted(() => Promise.all([loadCases(), refreshOverview(), loadConfig()]));
</script>

<template>
  <div class="page-header"><div><h1 class="page-title">Kiểm duyệt & Anti-War</h1><p class="page-sub">Bảo vệ kênh livechat/chat khỏi spam, ngôn từ toxic, công kích cá nhân và gây war.</p></div><span v-if="overview" class="badge" :class="overview.enabled ? 'badge-brand' : 'badge-gray'">{{ overview.enabled ? 'Đang bật' : 'Đang tắt' }}</span></div>
  <div v-if="overview" class="summary-grid"><div v-for="state in ['REVIEW','CONFIRMED','DISMISSED','FAILED']" :key="state" class="card"><strong>{{ overview.counts?.[state] || 0 }}</strong><span>{{ label(state) }}</span></div></div>
  <section class="policy-note"><strong>Cơ chế Anti-Toxic & Kiểm Soát Gây War (Livechat)</strong><p>Hệ thống tự động phát hiện: <strong>(1) Spam</strong> (5 tin tương tự/15s hoặc rải 3 kênh/30s), <strong>(2) Ngôn từ Toxic / xúc phạm nặng</strong>, và <strong>(3) Gây War / tranh cãi leo thang</strong> giữa nhiều thành viên trong kênh chat để gửi nhắc nhở hạ nhiệt, xóa tin vi phạm và ghi log cho Staff.</p><p class="muted text-sm">Trò chuyện thông thường, nói đùa nhẹ hoặc thảo luận game hợp lệ được giữ nguyên. Nhắc nhở tối đa 1 lần/phút/thành viên để tránh làm loãng kênh.</p></section>
  <nav class="tabs" aria-label="Mục kiểm duyệt"><StButton :variant="tab === 'cases' ? 'primary' : 'ghost'" @click="tab = 'cases'">Hồ sơ kiểm duyệt</StButton><StButton v-if="canConfigure" :variant="tab === 'setup' ? 'primary' : 'ghost'" @click="tab = 'setup'">Cấu hình & Bộ lọc</StButton></nav>
  <section v-if="tab === 'cases'">
    <form class="filters" @submit.prevent="filter">
      <select v-model="status" aria-label="Trạng thái hồ sơ"><option value="">Tất cả trạng thái</option><option v-for="state in ['REVIEW','CONFIRMED','DISMISSED','COMPLETED','FAILED','PENDING']" :key="state" :value="state">{{ label(state) }}</option></select>
      <select v-model="categoryFilter" aria-label="Phân loại vi phạm"><option value="">Tất cả phân loại</option><option v-for="(name, key) in categories" :key="key" :value="key">{{ name }}</option></select>
      <input v-model="userId" inputmode="numeric" aria-label="ID người dùng" placeholder="Lọc theo Discord user ID" />
      <StButton :disabled="loading">Lọc</StButton>
      <StButton type="button" variant="ghost" :disabled="loading" @click="loadCases(); refreshOverview()">Làm mới</StButton>
    </form>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p><div v-if="loading" class="empty" role="status">Đang tải hồ sơ…</div>
    <div v-else class="case-list"><article v-for="row in filteredCases" :key="row.id" class="card"><div class="row"><h3><span class="badge" :class="row.category === 'drama' || row.category === 'toxic' ? 'badge-orange' : 'badge-brand'" style="margin-right: 8px;">{{ categories[row.category] || row.category }}</span><span class="muted text-sm">{{ percent(row.confidence) }}</span></h3><span class="badge badge-gray">{{ label(row.status) }}</span></div><p class="preserve">{{ row.reason || 'Chưa ghi lý do' }}</p><p class="muted text-xs">Người dùng {{ row.userId }} · Kênh {{ row.channelId }} · {{ date(row.createdAt) }}</p><StButton size="sm" variant="ghost" @click="openCase(row.id)">Xem bằng chứng & tác vụ</StButton></article></div>
    <p v-if="!loading && !error && !filteredCases.length" class="empty">Không có hồ sơ bạn có thể xem ở trang này.</p>
    <p class="muted text-sm">Chỉ hiện hồ sơ của kênh bạn còn quyền đọc.</p><div class="pagination"><StButton :disabled="loading || offset === 0" @click="offset = Math.max(0, offset - 30); loadCases()">Trước</StButton><span>Trang {{ Math.floor(offset / 30) + 1 }} · {{ filteredCases.length }} hồ sơ hiển thị</span><StButton :disabled="loading || !hasMore" @click="offset += 30; loadCases()">Tiếp</StButton></div>
  </section>
  <section v-else-if="canConfigure">
    <p v-if="configError" class="error-text" role="alert">{{ configError }}</p><p v-if="resourceWarning" class="muted">{{ resourceWarning }}</p><div v-if="configLoading" class="empty">Đang tải cấu hình…</div>
    <form v-else-if="config" @submit.prevent="saveConfig"><fieldset :disabled="configBusy"><div class="content-grid"><section class="card"><h2>Phạm vi kiểm duyệt (Livechat / Kênh Chat)</h2><Switch v-model="config.enabled">Bật hệ thống kiểm duyệt</Switch><p class="muted text-sm">Chọn các kênh livechat, chat chung cần bot theo dõi và bảo vệ.</p><DiscordScopePicker v-model="config.channelIds" :options="resources.channels" label="Kênh được theo dõi" /><DiscordScopePicker v-model="config.exemptRoleIds" :options="resources.roles" label="Vai trò được miễn" /><label>Kênh log kiểm duyệt<select v-model="config.logChannelId"><option :value="null">Chưa chọn</option><option v-if="config.logChannelId && !resources.channels.some(row => row.id === config.logChannelId)" :value="config.logChannelId">{{ config.logChannelId }}</option><option v-for="row in resources.channels" :key="row.id" :value="row.id">{{ row.name }} · {{ row.id }}</option></select></label><label>ID kênh log (nhập trực tiếp)<input v-model="config.logChannelId" pattern="\d{15,22}" placeholder="Discord channel ID" /></label><label>Tên miền bị chặn<textarea v-model="domains" rows="4" placeholder="Mỗi dòng một tên miền, ví dụ example.com" /></label></section>
      <section class="card"><h2>Kiểm soát Toxic, Gây War & Spam</h2>
        <label class="toggle"><Switch v-model="config.antiToxicEnabled" />Bật chống Toxic / xúc phạm nặng trong kênh chat</label>
        <label class="toggle"><Switch v-model="config.antiWarEnabled" />Bật phát hiện Gây War / tranh cãi leo thang (Livechat)</label>
        <label class="toggle"><Switch v-model="config.autoDeleteToxic" />Tự động xóa tin nhắn Toxic nặng / từ khóa cấm</label>
        <label>Từ khóa / cụm từ cấm tùy chỉnh (Anti-Toxic)<textarea v-model="keywords" rows="4" placeholder="Mỗi dòng hoặc cách nhau dấu phẩy (ví dụ: lừa đảo, cày thuê...)" /></label>
        <div class="grid-2">
          <label>Số tin căng thẳng kích hoạt Anti-War<input v-model.number="config.warTriggerCount" type="number" min="3" max="20" /></label>
          <label>Thời gian Slowmode hạ nhiệt (giây)<input v-model.number="config.warSlowmodeSeconds" type="number" min="5" max="120" /></label>
        </div>
        <label class="toggle"><Switch v-model="config.blockExternalInvites" />Chặn invite Discord ngoài danh sách cho phép</label>
        <label>Mã invite được phép<textarea v-model="inviteCodes" rows="2" placeholder="Mỗi dòng một mã invite" /></label>
        <label v-if="!adminOnly" class="toggle"><Switch v-model="config.aiEnabled" />AI kiểm tra ngữ cảnh</label>
        <label class="toggle"><Switch v-model="config.remindersEnabled" />Gửi nhắc nhở hạ nhiệt văn minh tại kênh chat</label>
        <label class="toggle"><Switch v-model="config.autoDeleteSpam" />Xóa tin spam / liên kết bị chặn</label>
        <label v-if="!adminOnly" class="toggle"><Switch v-model="config.autoTimeoutSpam" />Timeout spam tái diễn</label>
        <label v-if="!adminOnly" class="toggle"><Switch v-model="config.slowmodeEnabled" />Tự bật Slowmode khi tranh cãi / gây war kéo dài</label>
      </section>
      <section class="card"><h2>Chặn Đổi Tên Giả Danh Staff</h2>
        <label class="toggle"><Switch v-model="config.antiImpersonationEnabled" />Tự động chặn người chơi đổi tên dễ hiểu nhầm (ADMIN, HELPER, POLICE, QUẢN LÝ...)</label>
        <label class="toggle"><Switch v-model="config.antiImpersonationNotifyUser" />Gửi DM nhắc nhở khi tự động đặt lại tên</label>
        <label>Tiền tố tên thay thế khi Global Name / Username vi phạm<input v-model="config.impersonationFallbackPrefix" maxlength="20" placeholder="Thành viên" /></label>
        <label>Từ khóa tên cấm bổ sung (tùy chọn)<textarea v-model="blockedNameTerms" rows="3" placeholder="Mỗi dòng hoặc cách nhau dấu phẩy" /></label>
        <label>Ngoại lệ tên cho phép (tùy chọn)<textarea v-model="allowedNameTerms" rows="3" placeholder="Mỗi dòng hoặc cách nhau dấu phẩy" /></label>
      </section></div><StButton variant="primary" class="mt-3" :disabled="configBusy">{{ configBusy ? 'Đang lưu…' : 'Lưu cấu hình kiểm duyệt' }}</StButton></fieldset></form><StButton v-else variant="ghost" @click="loadConfig">Thử tải lại</StButton>
  </section>
  <Modal v-if="detailOpen" :model-value="true" size="xl" :close-on-backdrop="!busy" @close="close">
    <template #title>Hồ sơ kiểm duyệt</template><p v-if="detailError" class="error-text" role="alert">{{ detailError }}</p><p v-if="detailLoading" role="status">Đang tải bằng chứng…</p>
    <template v-else-if="selected"><div class="row"><h3>{{ categories[selected.category] || selected.category }}</h3><span class="badge badge-brand">{{ label(selected.status) }}</span></div><p class="preserve">{{ selected.reason || 'Chưa ghi lý do' }}</p><div class="metadata"><p><strong>Người dùng</strong><code>{{ selected.userId }}</code></p><p><strong>Nguồn</strong>{{ selected.origin }} · Kênh {{ selected.channelId }}</p><p><strong>Provider / model</strong>{{ selected.provider || '—' }} / {{ selected.model || '—' }}</p><p><strong>Độ tin cậy</strong>{{ percent(selected.confidence) }} · Policy v{{ selected.policyVersion }}</p><p><strong>Tạo / cập nhật</strong>{{ date(selected.createdAt) }} / {{ date(selected.updatedAt) }}</p><p><strong>Timeout đến</strong>{{ date(selected.timeoutUntil) }}</p><p><strong>Người duyệt</strong>{{ selected.reviewerId || '—' }} · {{ selected.reviewReason || '—' }}</p></div>
      <h3>Bằng chứng nguồn</h3><p v-if="!selected.evidence?.length" class="muted">Không còn nội dung bằng chứng trong thời gian lưu giữ.</p><article v-for="(entry, index) in selected.evidence || []" :key="entry.messageId || index" class="evidence"><p class="preserve">{{ entry.content || '(Không lưu nội dung)' }}</p><p class="muted text-xs">Kênh {{ entry.channelId || selected.channelId }} · Tin {{ entry.messageId || '—' }} · Người gửi {{ entry.userId || entry.authorId || selected.userId }}<span v-if="entry.at"> · {{ date(entry.at) }}</span></p><a v-if="sourceLink(entry)" :href="sourceLink(entry)" target="_blank" rel="noopener noreferrer">Mở tin trên Discord</a><details><summary>Metadata bằng chứng</summary><pre>{{ JSON.stringify(entry, null, 2) }}</pre></details></article><details v-if="selected.messageIds?.length"><summary>ID tin trong hồ sơ ({{ selected.messageIds.length }})</summary><p v-for="id in selected.messageIds" :key="id"><a v-if="sourceLink(selected, id)" :href="sourceLink(selected, id)" target="_blank" rel="noopener noreferrer">{{ id }}</a><code v-else>{{ id }}</code></p></details>
      <h3>Giao tác vụ Discord</h3><p v-if="!selected.deliveries?.length" class="muted">Chưa có tác vụ trong outbox.</p><article v-for="delivery in selected.deliveries || []" :key="delivery.id" class="evidence"><div class="row"><strong>{{ delivery.kind }}</strong><span class="badge badge-gray">{{ label(delivery.status) }}</span></div><p class="muted text-sm">{{ delivery.attempts }} lần thử · Đã giao {{ date(delivery.deliveredAt) }}</p><p v-if="delivery.lastError" class="preserve error-text">{{ delivery.lastError }}</p></article>
      <fieldset v-if="canManage && reviewable" :disabled="busy"><h3>Quyết định kiểm duyệt</h3><label>Hành động<select v-model="review.action"><option value="dismiss">Bỏ qua hồ sơ</option><option value="confirm">Xác nhận vi phạm</option></select></label><label>Lý do<textarea v-model="review.reason" rows="3" maxlength="500" placeholder="Ghi căn cứ sau khi xem bằng chứng" /></label><p class="muted text-sm">Cần quyền đọc kênh nguồn và Moderate Members hiện tại. Xác nhận được ghi nhận vào hồ sơ; tác vụ Discord được theo dõi riêng phía trên.</p></fieldset>
    </template><template #actions><StButton variant="ghost" :disabled="busy" @click="close">Đóng</StButton><StButton v-if="selected && canManage && reviewable" variant="primary" :disabled="busy || !review.reason.trim()" @click="submitReview">{{ busy ? 'Đang lưu…' : 'Lưu quyết định' }}</StButton></template>
  </Modal>
</template>

<style scoped>
.summary-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }.summary-grid strong { display: block; font-size: 26px; }.summary-grid span { color: var(--on-surface-variant); font-size: 13px; }.policy-note { padding: 16px; border: 1px solid var(--outline-variant); border-radius: 12px; margin-bottom: 20px; background: var(--surface-container-low); }.policy-note p:last-child { margin-bottom: 0; }.tabs, .pagination, .row { display: flex; align-items: center; gap: 12px; }.tabs { margin-bottom: 20px; }.row { justify-content: space-between; flex-wrap: wrap; }.row h3 { margin: 0; display: flex; align-items: center; }.case-list { display: grid; gap: 12px; }.content-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }.filters { flex-wrap: wrap; }.filters input { flex: 1; min-width: 180px; }.pagination { justify-content: center; margin-top: 20px; }label { display: grid; gap: 6px; margin: 12px 0; }.toggle { display: flex; align-items: center; gap: 10px; }fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }.evidence { padding: 14px; border-radius: 10px; margin: 12px 0; background: var(--surface-container); }.preserve, pre { white-space: pre-wrap; overflow-wrap: anywhere; }.metadata { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }.metadata p { margin: 0; overflow-wrap: anywhere; }.metadata strong { display: block; margin-bottom: 4px; }details { margin-top: 12px; }summary { cursor: pointer; }pre { font-size: 12px; max-height: 280px; overflow-y: auto; }.error-text { color: var(--error, #ef4444); }textarea { resize: vertical; }
@media (max-width: 850px) { .content-grid, .metadata { grid-template-columns: 1fr; }.summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }.pagination, .tabs { flex-wrap: wrap; } }
</style>
