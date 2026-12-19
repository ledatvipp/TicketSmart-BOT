<script setup>
import { computed, onMounted, ref } from 'vue';
import { ConfigAPI, KnowledgeAPI, SmartLearnAPI } from '../api/endpoints';
import { useAuth } from '../stores/auth';
import { useToast } from '../stores/toast';
import StButton from '../components/StButton.vue';
import Modal from '../components/Modal.vue';
import Switch from '../components/Switch.vue';
import DiscordScopePicker from '../components/DiscordScopePicker.vue';

const auth = useAuth(); const toast = useToast();
const tab = ref(auth.can('knowledge.view') ? 'articles' : auth.can('smartlearn.view') ? 'candidates' : 'setup'); const articles = ref([]); const candidates = ref([]); const overview = ref(null);
const articleTotal = ref(0); const candidateTotal = ref(0); const articlePage = ref(1); const candidatePage = ref(1);
const articleSearch = ref(''); const candidateSearch = ref(''); const articleStatus = ref('all'); const candidateStatus = ref('PENDING');
const articleLoading = ref(false); const candidateLoading = ref(false); const configLoading = ref(false);
const articleError = ref(''); const candidateError = ref(''); const configError = ref(''); const detailError = ref('');
const article = ref(null); const candidate = ref(null); const modal = ref(''); const detailLoading = ref(false); const busy = ref(false); const configBusy = ref(false); const quickBusyId = ref('');
const review = ref({ action: 'APPROVE', reason: '', answer: '', publicationConfirmed: false });
const config = ref(null); const resources = ref({ channels: [], roles: [] }); const resourceWarning = ref('');
const reviewerRoles = ref([]); const adminRoles = ref([]);
const canConfigure = computed(() => auth.can('config.manage'));
const canViewArticles = computed(() => auth.can('knowledge.view'));
const canViewCandidates = computed(() => auth.can('smartlearn.view'));
const canEdit = computed(() => auth.can('knowledge.manage'));
const canReview = computed(() => auth.can('smartlearn.review'));
const finalCandidate = computed(() => ['APPROVED', 'REJECTED', 'PUBLISHING'].includes(candidate.value?.status));
const isPrivateCandidate = row => Boolean(row && (String(row.sourceType || '').includes('TICKET') || row.sourceTicketId || (row.sourceExamples || []).some(source => source.visibility === 'PRIVATE' || source.requiresPublicationConfirmation || String(source.sourceType || '').includes('TICKET'))));
const privateSource = computed(() => isPrivateCandidate(candidate.value));
const isQuickApprovable = row => Boolean(canReview.value && row && ['PENDING', 'NEEDS_ADMIN'].includes(row.status) && (row.status !== 'NEEDS_ADMIN' || auth.isAdmin) && !isPrivateCandidate(row) && (row.candidateType === 'ADD_ALIAS' || Boolean(String(row.proposedAnswer || '').trim())));
const isQuickRejectable = row => Boolean(canReview.value && row && ['PENDING', 'NEEDS_ADMIN', 'CONFLICTED'].includes(row.status) && (row.status === 'PENDING' || auth.isAdmin));
const reviewValid = computed(() => review.value.reason.trim() && (review.value.action !== 'ALTERNATIVE' || review.value.answer.trim().length >= 3) && (review.value.action === 'REJECT' || !privateSource.value || review.value.publicationConfirmed) && (review.value.action !== 'APPROVE' || candidate.value?.candidateType === 'ADD_ALIAS' || candidate.value?.proposedAnswer));
const names = { PENDING: 'Chờ duyệt', NEEDS_ADMIN: 'Cần admin', CONFLICTED: 'Mâu thuẫn', PUBLISHING: 'Đang xuất bản', APPROVED: 'Đã duyệt', REJECTED: 'Từ chối', DRAFT: 'Bản nháp', PUBLISHED: 'Đã xuất bản', REVIEW_REQUIRED: 'Cần kiểm tra', EXPIRED: 'Hết hạn', ARCHIVED: 'Lưu trữ' };
const label = value => names[value] || value || '—';
const percent = value => `${Math.round(Number(value || 0) * 100)}%`;
const date = value => value ? new Date(value).toLocaleString('vi-VN') : '—';
const errorMessage = error => error.response?.data?.message || error.message || 'Không thể thực hiện thao tác';
const ids = value => Array.isArray(value) ? [...value] : String(value || '').split(',').map(id => id.trim()).filter(Boolean);
function sourceLink(row, messageId) {
  const channel = row.sourceChannelId || row.channelId || candidate.value?.sourceChannelId;
  const message = messageId || row.sourceMessageId || row.messageId;
  return [candidate.value?.guildId, channel, message].every(id => /^\d{15,22}$/.test(id || '')) ? `https://discord.com/channels/${candidate.value.guildId}/${channel}/${message}` : null;
}
async function loadArticles() {
  if (!canViewArticles.value) return;
  articleLoading.value = true; articleError.value = '';
  try { const data = await KnowledgeAPI.list({ all: 'true', search: articleSearch.value.trim() || undefined, status: articleStatus.value, page: articlePage.value, limit: 30 }); articles.value = data.items; articleTotal.value = data.total; }
  catch (error) { articleError.value = errorMessage(error); } finally { articleLoading.value = false; }
}
async function loadCandidates() {
  if (!canViewCandidates.value) return;
  candidateLoading.value = true; candidateError.value = '';
  try { const data = await SmartLearnAPI.list({ status: candidateStatus.value, search: candidateSearch.value.trim() || undefined, page: candidatePage.value, limit: 30 }); candidates.value = data.items; candidateTotal.value = data.total; }
  catch (error) { candidateError.value = errorMessage(error); } finally { candidateLoading.value = false; }
}
function filterArticles() { articlePage.value = 1; return loadArticles(); }
function filterCandidates() { candidatePage.value = 1; return loadCandidates(); }
async function loadConfig() {
  if (!canConfigure.value) return;
  configLoading.value = true; configError.value = ''; resourceWarning.value = '';
  try { config.value = await ConfigAPI.get(); reviewerRoles.value = ids(config.value.smartLearnReviewerRoleIds); adminRoles.value = ids(config.value.smartLearnAdminRoleIds); }
  catch (error) { configError.value = errorMessage(error); }
  try { resources.value = await ConfigAPI.discordResources(); } catch { resourceWarning.value = 'Chưa tải được danh sách Discord. Bạn có thể nhập ID trực tiếp.'; }
  configLoading.value = false;
}
async function open(kind, id) {
  if (busy.value || detailLoading.value) return;
  modal.value = kind; article.value = null; candidate.value = null; detailLoading.value = true; detailError.value = '';
  try {
    const result = await (kind === 'article' ? KnowledgeAPI.get(id) : SmartLearnAPI.get(id));
    if (modal.value !== kind) return;
    if (kind === 'article') article.value = result;
    else { candidate.value = result; review.value = { action: 'APPROVE', reason: 'Đã kiểm tra nguồn & xác nhận hợp lệ', answer: result.proposedAnswer || '', publicationConfirmed: false }; }
  } catch (error) { detailError.value = errorMessage(error); } finally { detailLoading.value = false; }
}
async function quickReview(row, action) {
  if (!canReview.value || quickBusyId.value || busy.value) return;
  quickBusyId.value = row.id; candidateError.value = '';
  try {
    const reason = action === 'APPROVE' ? 'Duyệt nhanh từ Hàng chờ SmartLearn' : 'Từ chối nhanh từ Hàng chờ SmartLearn';
    const result = await SmartLearnAPI.review(row.id, { action, expectedFingerprint: row.reviewFingerprint, reason, publicationConfirmed: false });
    toast.success(action === 'REJECT' ? 'Đã từ chối đề xuất' : result.published ? 'Đã duyệt & xuất bản kiến thức' : 'Đã ghi nhận phiếu duyệt');
    await Promise.all([loadCandidates(), loadArticles()]);
    if (canViewCandidates.value) overview.value = await SmartLearnAPI.overview().catch(() => overview.value);
  } catch (error) {
    const msg = errorMessage(error);
    candidateError.value = msg;
    toast.error(msg);
  } finally {
    quickBusyId.value = '';
  }
}
function close() { if (!busy.value) modal.value = ''; }
async function saveArticle() {
  if (!canEdit.value || busy.value || !article.value?.title?.trim() || !article.value?.content?.trim()) return;
  busy.value = true; detailError.value = '';
  try {
    const fields = ['title', 'summary', 'content', 'category', 'keywords', 'clusterKeys', 'sourceLabel', 'sourceUrl', 'status', 'visibility', 'enabled', 'pinned'];
    await KnowledgeAPI.update(article.value.id, Object.fromEntries(fields.map(key => [key, article.value[key]])));
    toast.success('Đã lưu bài kiến thức'); modal.value = ''; await loadArticles();
  } catch (error) { detailError.value = errorMessage(error); toast.error(detailError.value); } finally { busy.value = false; }
}
async function submitReview() {
  if (!canReview.value || busy.value || !reviewValid.value || finalCandidate.value) return;
  busy.value = true; detailError.value = '';
  try {
    const result = await SmartLearnAPI.review(candidate.value.id, { ...review.value, expectedFingerprint: candidate.value.reviewFingerprint, reason: review.value.reason.trim() });
    candidate.value = result.candidate; review.value.publicationConfirmed = false;
    toast.success(result.published ? 'Đã xuất bản kiến thức' : 'Đã ghi nhận phiếu duyệt');
    await Promise.all([loadCandidates(), loadArticles()]);
    if (canViewCandidates.value) overview.value = await SmartLearnAPI.overview().catch(() => overview.value);
  } catch (error) { detailError.value = errorMessage(error); toast.error(detailError.value); } finally { busy.value = false; }
}
async function saveConfig() {
  if (!canConfigure.value || configBusy.value || !config.value) return;
  configBusy.value = true; configError.value = '';
  try {
    const fields = ['smartLearnEnabled', 'conversationLearningConfig', 'smartLearnReviewChannelId', 'smartLearnDeliveryMode', 'smartLearnStaffVotesRequired', 'smartLearnAdminVotesRequired', 'smartLearnFromResolvedTickets', 'smartLearnMinLearningScore', 'smartLearnMinSourceDiversity'];
    config.value = await ConfigAPI.update({ ...Object.fromEntries(fields.map(key => [key, config.value[key]])), smartLearnReviewerRoleIds: reviewerRoles.value.join(','), smartLearnAdminRoleIds: adminRoles.value.join(',') });
    toast.success('Đã lưu cấu hình SmartLearn');
  } catch (error) { configError.value = errorMessage(error); toast.error(configError.value); } finally { configBusy.value = false; }
}
onMounted(async () => { await Promise.all([loadArticles(), loadCandidates(), loadConfig(), canViewCandidates.value ? SmartLearnAPI.overview().then(data => { overview.value = data; }).catch(() => {}) : Promise.resolve()]); });
</script>

<template>
  <div class="page-header"><div><h1 class="page-title">Kiến thức & SmartLearn</h1><p class="page-sub">Kiến thức có nguồn, được con người kiểm tra trước khi sử dụng.</p></div></div>
  <div v-if="overview" class="summary-grid"><div class="card"><strong>{{ overview.activeArticles }}</strong><span>Bài đang dùng</span></div><div class="card"><strong>{{ overview.pending }}</strong><span>Chờ duyệt</span></div><div class="card"><strong>{{ overview.conflicted }}</strong><span>Cần xử lý mâu thuẫn</span></div><div class="card"><strong>{{ overview.reviewRequired }}</strong><span>Cần kiểm tra lại</span></div></div>
  <nav class="tabs" aria-label="Mục kiến thức"><StButton v-if="canViewArticles" :variant="tab === 'articles' ? 'primary' : 'ghost'" @click="tab = 'articles'">Bài kiến thức</StButton><StButton v-if="canViewCandidates" :variant="tab === 'candidates' ? 'primary' : 'ghost'" @click="tab = 'candidates'">Hàng chờ duyệt</StButton><StButton v-if="canConfigure" :variant="tab === 'setup' ? 'primary' : 'ghost'" @click="tab = 'setup'">Cấu hình học</StButton></nav>
  <section v-if="tab === 'articles' && canViewArticles">
    <form class="filters" @submit.prevent="filterArticles"><input v-model="articleSearch" aria-label="Tìm bài kiến thức" placeholder="Tìm tiêu đề, nội dung hoặc từ khóa…" /><select v-model="articleStatus" aria-label="Trạng thái bài"><option value="all">Tất cả trạng thái</option><option v-for="status in ['DRAFT','PUBLISHED','REVIEW_REQUIRED','EXPIRED','ARCHIVED']" :key="status" :value="status">{{ label(status) }}</option></select><StButton :disabled="articleLoading">Tìm</StButton></form>
    <p v-if="articleError" class="error-text" role="alert">{{ articleError }}</p><div v-if="articleLoading" class="empty" role="status">Đang tải bài kiến thức…</div>
    <div v-else class="content-grid"><article v-for="row in articles" :key="row.id" class="card"><div class="row"><h3>{{ row.title }}</h3><span class="badge badge-gray">{{ label(row.status) }}</span></div><p class="muted excerpt">{{ row.summary || row.content }}</p><p class="muted text-xs">{{ row.visibility }} · Cụm: {{ row.clusterKeys || '*' }} · v{{ row.version }}</p><StButton size="sm" variant="ghost" @click="open('article', row.id)">{{ canEdit ? 'Xem / sửa' : 'Xem chi tiết' }}</StButton></article></div>
    <p v-if="!articleLoading && !articleError && !articles.length" class="empty">Không có bài phù hợp.</p>
    <div class="pagination"><StButton :disabled="articleLoading || articlePage <= 1" @click="articlePage--; loadArticles()">Trước</StButton><span>Trang {{ articlePage }} · {{ articleTotal }} bài</span><StButton :disabled="articleLoading || articlePage * 30 >= articleTotal" @click="articlePage++; loadArticles()">Tiếp</StButton></div>
  </section>
  <section v-else-if="tab === 'candidates' && canViewCandidates">
    <form class="filters" @submit.prevent="filterCandidates"><input v-model="candidateSearch" aria-label="Tìm đề xuất" placeholder="Tìm câu hỏi, câu trả lời…" /><select v-model="candidateStatus" aria-label="Trạng thái đề xuất"><option value="all">Tất cả trạng thái</option><option v-for="status in ['PENDING','NEEDS_ADMIN','CONFLICTED','PUBLISHING','APPROVED','REJECTED']" :key="status" :value="status">{{ label(status) }}</option></select><StButton :disabled="candidateLoading">Tìm</StButton></form>
    <p class="muted text-sm">Nguồn riêng chỉ hiện khi bạn còn quyền đọc. Tổng hàng chờ có thể gồm đề xuất bạn không được truy cập.</p>
    <p v-if="candidateError" class="error-text" role="alert">{{ candidateError }}</p><div v-if="candidateLoading" class="empty" role="status">Đang tải hàng chờ…</div>
    <div v-else class="content-grid"><article v-for="row in candidates" :key="row.id" class="card"><div class="row"><h3>{{ row.proposedTitle || row.question }}</h3><span class="badge badge-gray">{{ label(row.status) }}</span></div><p class="excerpt">{{ row.question }}</p><p v-if="row.proposedAnswer" class="muted excerpt text-sm">💡 {{ row.proposedAnswer }}</p><p class="muted text-sm">{{ row.candidateType }} · {{ row.clusterKey || 'global' }} · {{ row.occurrenceCount }} lần gặp</p><p class="muted text-xs">Đồng ý {{ row.approvalCount }} · Từ chối {{ row.rejectionCount }} · Bằng chứng {{ percent(row.evidenceScore) }}</p><div class="quick-actions"><StButton v-if="isQuickApprovable(row)" size="sm" variant="primary" :disabled="Boolean(quickBusyId)" @click="quickReview(row, 'APPROVE')">{{ quickBusyId === row.id ? 'Đang duyệt…' : 'Duyệt nhanh' }}</StButton><StButton v-if="isQuickRejectable(row)" size="sm" variant="danger" :disabled="Boolean(quickBusyId)" @click="quickReview(row, 'REJECT')">Từ chối</StButton><StButton size="sm" variant="ghost" @click="open('candidate', row.id)">Xem nguồn & phiếu duyệt</StButton></div></article></div>
    <p v-if="!candidateLoading && !candidateError && !candidates.length" class="empty">Không có đề xuất bạn có thể xem ở trang này.</p>
    <div class="pagination"><StButton :disabled="candidateLoading || candidatePage <= 1" @click="candidatePage--; loadCandidates()">Trước</StButton><span>Trang {{ candidatePage }} · {{ candidateTotal }} đề xuất</span><StButton :disabled="candidateLoading || candidatePage * 30 >= candidateTotal" @click="candidatePage++; loadCandidates()">Tiếp</StButton></div>
  </section>
  <section v-else-if="canConfigure">
    <p v-if="configError" class="error-text" role="alert">{{ configError }}</p><p v-if="resourceWarning" class="muted">{{ resourceWarning }}</p><div v-if="configLoading" class="empty">Đang tải cấu hình…</div>
    <form v-else-if="config" @submit.prevent="saveConfig"><fieldset :disabled="configBusy"><div class="content-grid">
      <section class="card"><h2>Nguồn học</h2><Switch v-model="config.smartLearnEnabled">Bật SmartLearn</Switch><label class="toggle"><Switch v-model="config.conversationLearningConfig.enabled" />Học hội thoại công khai</label><DiscordScopePicker v-model="config.conversationLearningConfig.channelIds" :options="resources.channels" label="Kênh học hội thoại" /><DiscordScopePicker v-model="config.conversationLearningConfig.helperRoleIds" :options="resources.roles" label="Vai trò người hỗ trợ" /><div class="content-grid"><label>Chờ hội thoại yên (giây)<input v-model.number="config.conversationLearningConfig.idleSeconds" type="number" min="10" max="300" required /></label><label>Tối đa tin mỗi phiên<input v-model.number="config.conversationLearningConfig.maxMessages" type="number" min="5" max="50" required /></label></div><label class="toggle"><Switch v-model="config.smartLearnFromResolvedTickets" />Đề xuất từ ticket đã giải quyết</label><p class="muted text-sm">Mặc định chờ 30 giây, tối đa 50 tin. Nguồn ticket riêng phải được xác nhận xuất bản công khai khi duyệt.</p></section>
      <section class="card"><h2>Duyệt & xuất bản</h2><DiscordScopePicker v-model="reviewerRoles" :options="resources.roles" label="Vai trò reviewer" /><DiscordScopePicker v-model="adminRoles" :options="resources.roles" label="Vai trò admin SmartLearn" /><label>Kênh nhận đề xuất<select v-model="config.smartLearnReviewChannelId"><option :value="null">Chưa chọn</option><option v-if="config.smartLearnReviewChannelId && !resources.channels.some(row => row.id === config.smartLearnReviewChannelId)" :value="config.smartLearnReviewChannelId">{{ config.smartLearnReviewChannelId }}</option><option v-for="row in resources.channels" :key="row.id" :value="row.id">{{ row.name }} · {{ row.id }}</option></select></label><label>ID kênh duyệt (nhập trực tiếp)<input v-model="config.smartLearnReviewChannelId" pattern="\d{15,22}" placeholder="Discord channel ID" /></label><label>Gửi đề xuất qua<select v-model="config.smartLearnDeliveryMode"><option value="channel">Kênh duyệt</option><option value="dm">DM reviewer</option><option value="both">Kênh và DM</option></select></label><div class="content-grid"><label>Phiếu staff cần có<input v-model.number="config.smartLearnStaffVotesRequired" type="number" min="1" max="10" required /></label><label>Phiếu admin cần có<input v-model.number="config.smartLearnAdminVotesRequired" type="number" min="1" max="10" required /></label><label>Điểm học tối thiểu<input v-model.number="config.smartLearnMinLearningScore" type="number" min="0.2" max="0.95" step="0.01" required /></label><label>Số nguồn tối thiểu<input v-model.number="config.smartLearnMinSourceDiversity" type="number" min="1" max="10" required /></label></div></section>
    </div><StButton variant="primary" class="mt-3" :disabled="configBusy">{{ configBusy ? 'Đang lưu…' : 'Lưu cấu hình học' }}</StButton></fieldset></form>
    <StButton v-else variant="ghost" @click="loadConfig">Thử tải lại</StButton>
  </section>

  <Modal v-if="modal" :model-value="true" size="xl" :close-on-backdrop="!busy" @close="close">
    <template #title>{{ modal === 'article' ? 'Bài kiến thức' : 'Duyệt đề xuất kiến thức' }}</template>
    <p v-if="detailError" role="alert" class="error-text">{{ detailError }}</p><p v-if="detailLoading" role="status">Đang tải chi tiết…</p>
    <fieldset v-else-if="article" :disabled="!canEdit || busy"><label>Tiêu đề<input v-model="article.title" maxlength="180" /></label><label>Tóm tắt<textarea v-model="article.summary" maxlength="600" rows="2" /></label><label>Nội dung<textarea v-model="article.content" maxlength="30000" rows="12" /></label><div class="content-grid"><label>Trạng thái<select v-model="article.status"><option v-for="status in ['DRAFT','PUBLISHED','REVIEW_REQUIRED','EXPIRED','ARCHIVED']" :key="status" :value="status">{{ label(status) }}</option></select></label><label>Phạm vi<select v-model="article.visibility"><option value="PUBLIC">Công khai</option><option value="STAFF_ONLY">Staff</option><option value="INTERNAL">Nội bộ</option></select></label><label>Danh mục<input v-model="article.category" maxlength="100" /></label><label>Cụm áp dụng (dấu phẩy)<input v-model="article.clusterKeys" maxlength="400" /></label><label>Từ khóa<input v-model="article.keywords" maxlength="1200" /></label><label>Nhãn nguồn<input v-model="article.sourceLabel" maxlength="120" /></label></div><label>URL nguồn<input v-model="article.sourceUrl" maxlength="1000" /></label><div class="flex gap-3"><Switch v-model="article.enabled">Bật</Switch><Switch v-model="article.pinned">Ghim</Switch></div><p class="muted text-xs">Cập nhật {{ date(article.updatedAt) }} · Kiểm tra gần nhất {{ date(article.lastReviewedAt) }} · v{{ article.version }}</p></fieldset>
    <template v-else-if="candidate">
      <div class="row"><span class="badge badge-brand">{{ label(candidate.status) }}</span><span class="muted">{{ candidate.candidateType }} · {{ candidate.clusterKey || 'global' }}</span></div><h3>{{ candidate.proposedTitle || candidate.question }}</h3><h4>Câu hỏi</h4><p class="preserve">{{ candidate.question }}</p><h4>Câu trả lời đề xuất</h4><p class="preserve evidence">{{ candidate.proposedAnswer || 'Chưa có câu trả lời. Reviewer cần nhập câu trả lời đã kiểm tra.' }}</p><p class="muted text-sm">{{ candidate.occurrenceCount }} lần gặp · {{ candidate.sourceDiversity }} nguồn · Điểm học {{ percent(candidate.learningScore) }} · Bằng chứng {{ percent(candidate.evidenceScore) }} · Mâu thuẫn {{ percent(candidate.conflictScore) }}</p>
      <section class="evidence"><h3>Nguồn đề xuất</h3><p>{{ candidate.sourceType }} · Kênh {{ candidate.sourceChannelId || '—' }} · Tin {{ candidate.sourceMessageId || '—' }}</p><p v-if="candidate.sourceTicketId">Ticket {{ candidate.sourceTicketId }}</p><p v-if="privateSource" class="private-note">Nguồn riêng: kiểm tra và loại bỏ dữ liệu cá nhân trước khi công khai câu trả lời.</p><a v-if="sourceLink(candidate)" :href="sourceLink(candidate)" target="_blank" rel="noopener noreferrer">Mở tin nguồn trên Discord</a><details v-for="(source, index) in candidate.sourceExamples || []" :key="index"><summary>Nguồn {{ index + 1 }} · {{ source.sourceType || 'Hội thoại' }} · {{ source.visibility || '—' }}</summary><pre>{{ JSON.stringify(source, null, 2) }}</pre></details></section>
      <h3>Phiếu duyệt · {{ candidate.approvalCount }} đồng ý / {{ candidate.rejectionCount }} từ chối</h3><p v-if="!candidate.reviews?.length" class="muted">Chưa có phiếu duyệt.</p><div v-for="vote in candidate.reviews || []" :key="vote.id" class="vote"><strong>{{ vote.reviewerName || vote.reviewerId }}</strong> · {{ vote.reviewerKind }} · {{ vote.action }}<p class="preserve">{{ vote.reason || 'Không ghi lý do' }}</p><p v-if="vote.answer" class="preserve">{{ vote.answer }}</p><small class="muted">{{ date(vote.updatedAt) }}{{ vote.publicationConfirmed ? ' · Đã xác nhận xuất bản công khai' : '' }}</small></div>
      <p v-if="candidate.resolutionNote" class="preserve muted">{{ candidate.resolutionNote }}</p>
      <fieldset v-if="canReview && !finalCandidate" :disabled="busy"><h3>Quyết định của bạn</h3><label>Hành động<select v-model="review.action"><option value="APPROVE">Đồng ý câu trả lời</option><option value="REJECT">Từ chối đề xuất</option><option value="ALTERNATIVE">Dùng câu trả lời khác</option></select></label><label v-if="review.action === 'ALTERNATIVE'">Câu trả lời đã kiểm tra<textarea v-model="review.answer" rows="6" maxlength="30000" /></label><label>Lý do<textarea v-model="review.reason" rows="3" maxlength="1000" placeholder="Nêu căn cứ cho quyết định của bạn" /></label><label v-if="privateSource && review.action !== 'REJECT'" class="confirmation"><input v-model="review.publicationConfirmed" type="checkbox" /><span>Tôi đã kiểm tra nội dung nguồn riêng và đồng ý xuất bản công khai câu trả lời này.</span></label><p class="muted text-sm">Backend kiểm tra lại quyền reviewer và quyền đọc tất cả nguồn. Thay câu trả lời sẽ làm mới các phiếu duyệt trước đó.</p></fieldset>
    </template>
    <template #actions><StButton variant="ghost" :disabled="busy" @click="close">Đóng</StButton><StButton v-if="article && canEdit" variant="primary" :disabled="busy || !article.title?.trim() || !article.content?.trim()" @click="saveArticle">{{ busy ? 'Đang lưu…' : 'Lưu bài' }}</StButton><StButton v-if="candidate && canReview && !finalCandidate" :variant="review.action === 'REJECT' ? 'danger' : 'primary'" :disabled="busy || !reviewValid" @click="submitReview">{{ busy ? 'Đang gửi…' : 'Gửi phiếu duyệt' }}</StButton></template>
  </Modal>
</template>

<style scoped>
.summary-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 20px; }
.summary-grid strong { display: block; font-size: 26px; }.summary-grid span { color: var(--on-surface-variant); font-size: 13px; }
.content-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }.tabs, .pagination, .row, .quick-actions { display: flex; align-items: center; gap: 10px; }.quick-actions { flex-wrap: wrap; margin-top: 10px; }.tabs { margin-bottom: 20px; flex-wrap: wrap; }.pagination { justify-content: center; margin-top: 20px; }.row { justify-content: space-between; flex-wrap: wrap; }.row h3 { margin: 0; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.filters { flex-wrap: wrap; }.filters input { flex: 1; min-width: 180px; }label { display: grid; gap: 6px; margin: 12px 0; }fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }.toggle, .confirmation { display: flex; align-items: center; gap: 10px; }.confirmation input { flex: 0 0 auto; width: auto; }.excerpt { white-space: pre-wrap; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }.preserve, pre { white-space: pre-wrap; overflow-wrap: anywhere; }.evidence { background: var(--surface-container); padding: 14px; border-radius: 10px; margin: 16px 0; }.private-note { color: var(--warning, #b7791f); }.vote { padding: 12px 0; border-bottom: 1px solid var(--outline-variant); }.error-text { color: var(--error, #ef4444); }details { margin-top: 12px; }summary { cursor: pointer; }pre { font-size: 12px; max-height: 280px; overflow-y: auto; }textarea { resize: vertical; }
@media (max-width: 850px) { .content-grid { grid-template-columns: 1fr; }.summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }.pagination { flex-wrap: wrap; } }
</style>
