<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { TicketsAPI, MessagesAPI, AuditAPI, CannedAPI, FaqAPI, OptionsAPI } from '../api/endpoints';
import { useToast } from '../stores/toast';
import { useAuth } from '../stores/auth';
import { on, subscribeTicket, unsubscribeTicket } from '../socket';
import { interpolateMacro } from '../utils/macroInterpolator';
import StButton from '../components/StButton.vue';

const route = useRoute();
const router = useRouter();
const toast = useToast();
const auth = useAuth();

const ticket = ref(null);
const messages = ref([]);
const auditEntries = ref([]);
const cannedList = ref([]);
const similarTickets = ref([]);
const loading = ref(true);
const noteDraft = ref('');
const tagsDraft = ref('');
const replyDraft = ref('');
const replying = ref(false);
const transcriptEl = ref(null);
const replyEl = ref(null);
const closeSheetOpen = ref(false);
const closeType = ref('success');
const closeReason = ref('');
const closing = ref(false);
const summaryPreview = ref(null);
const summaryBusy = ref(false);
const showInternalNotes = ref(true);
const sendingInternal = ref(false);
const internalNotesCount = computed(() => (messages.value || []).filter((m) => m.isInternal).length);
const displayedMessages = computed(() => {
  if (showInternalNotes.value) return messages.value || [];
  return (messages.value || []).filter((m) => !m.isInternal);
});

// ─── Move Ticket State ──────────────────────────────────────────────────
const moveModalOpen = ref(false);
const moveTargetOptionId = ref('');
const moveReason = ref('');
const moving = ref(false);
const availableOptions = ref([]);

async function openMoveModal() {
  moveReason.value = '';
  moveTargetOptionId.value = '';
  moveModalOpen.value = true;
  try {
    const opts = await OptionsAPI.list();
    availableOptions.value = (opts || []).filter(o => o.id !== ticket.value?.optionId && o.isActive !== false);
    if (availableOptions.value.length) {
      moveTargetOptionId.value = availableOptions.value[0].id;
    }
  } catch (e) {
    toast.error('Không tải được danh sách loại ticket');
  }
}

async function confirmMoveTicket() {
  if (!moveTargetOptionId.value) {
    toast.error('Vui lòng chọn loại ticket cần chuyển');
    return;
  }
  moving.value = true;
  try {
    await TicketsAPI.move(ticket.value.id, {
      targetOptionId: moveTargetOptionId.value,
      reason: moveReason.value || 'Chuyển phân loại từ Web Command Center',
    });
    toast.success('Chuyển loại ticket thành công');
    moveModalOpen.value = false;
    await load();
  } catch (e) {
    toast.error(e.response?.data?.message || 'Lỗi khi chuyển ticket');
  } finally {
    moving.value = false;
  }
}

async function previewAiSummary() {
  if (summaryBusy.value) return;
  summaryBusy.value = true;
  const id = ticketId.value;
  try {
    const result = await TicketsAPI.previewSummary(id);
    if (id === ticketId.value) summaryPreview.value = result;
  } catch (error) { toast.error(error.response?.data?.message || 'Không tạo được tóm tắt AI'); }
  finally { summaryBusy.value = false; }
}
async function approveAiSummary() {
  if (!summaryPreview.value || summaryBusy.value) return;
  summaryBusy.value = true;
  const id = ticketId.value;
  try {
    const result = await TicketsAPI.approveSummary(id, summaryPreview.value.previewToken);
    if (id === ticketId.value) { Object.assign(ticket.value, result); summaryPreview.value = null; }
    toast.success('Đã lưu tóm tắt nội bộ');
  } catch (error) { toast.error(error.response?.data?.message || 'Không lưu được tóm tắt'); }
  finally { summaryBusy.value = false; }
}

const searchOpen = ref(false);
const searchTerm = ref('');
const cannedOpen = ref(false);

const autoCompleteActive = ref(false);
const autoCompleteIndex = ref(0);

const ticketId = computed(() => route.params.id);
const pad4 = (n) => String(n ?? 0).padStart(4, '0');

const unbinds = [];
const nowTick = ref(Date.now());
let tickerInterval = null;

const isClosed = computed(() => ticket.value?.status === 'closed');

// ─── Dual SLA Metrics ───────────────────────────────────────────────────
const slaMetrics = computed(() => {
  if (!ticket.value) return null;
  const t = ticket.value;
  const priority = (t.priority || 'normal').toLowerCase();
  const respTarget = Number(t.option?.slaResponseMinutes) || (priority === 'urgent' ? 15 : priority === 'high' ? 60 : 240);
  const resolTarget = Number(t.option?.slaResolutionMinutes) || 1440;
  const openedAt = new Date(t.openedAt || t.createdAt || Date.now()).getTime();
  const now = nowTick.value;

  const respDeadline = openedAt + respTarget * 60_000;
  const resolDeadline = openedAt + resolTarget * 60_000;

  const hasResp = Boolean(t.firstResponseAt);
  const isClosedTicket = t.status === 'closed' || Boolean(t.closedAt);

  let respElapsed = 0;
  let respRemaining = 0;
  let respBreached = false;
  let respPercent = 0;

  if (hasResp) {
    const firstRespMs = new Date(t.firstResponseAt).getTime();
    respElapsed = Math.max(0, Math.round((firstRespMs - openedAt) / 60_000));
    respBreached = firstRespMs > respDeadline;
    respPercent = 100;
  } else {
    respElapsed = Math.max(0, Math.round((now - openedAt) / 60_000));
    respRemaining = Math.round((respDeadline - now) / 60_000);
    respBreached = now > respDeadline;
    respPercent = Math.min(100, Math.max(0, Math.round((respElapsed / respTarget) * 100)));
  }

  let resolElapsed = 0;
  let resolRemaining = 0;
  let resolBreached = false;
  let resolPercent = 0;

  if (isClosedTicket) {
    const closedMs = new Date(t.closedAt || now).getTime();
    resolElapsed = Math.max(0, Math.round((closedMs - openedAt) / 60_000));
    resolBreached = closedMs > resolDeadline;
    resolPercent = 100;
  } else {
    resolElapsed = Math.max(0, Math.round((now - openedAt) / 60_000));
    resolRemaining = Math.round((resolDeadline - now) / 60_000);
    resolBreached = now > resolDeadline;
    resolPercent = Math.min(100, Math.max(0, Math.round((resolElapsed / resolTarget) * 100)));
  }

  const isOverallBreached = respBreached || resolBreached || Boolean(t.slaBreachedAt);
  let statusBadge = { label: '🟢 Đúng hạn', class: 'badge-green' };
  if (isOverallBreached) {
    statusBadge = { label: '🚨 Vi phạm SLA', class: 'badge-red' };
  } else if ((!hasResp && respRemaining <= 15) || (!isClosedTicket && resolRemaining <= 60)) {
    statusBadge = { label: '⚠️ Sắp quá hạn', class: 'badge-yellow' };
  }

  return {
    respTarget,
    resolTarget,
    hasResp,
    isClosed: isClosedTicket,
    respElapsed,
    respRemaining,
    respBreached,
    respPercent,
    resolElapsed,
    resolRemaining,
    resolBreached,
    resolPercent,
    isOverallBreached,
    statusBadge,
  };
});

async function load() {
  loading.value = true;
  try {
    const [t, msgs, audit, canned, similar] = await Promise.all([
      TicketsAPI.get(ticketId.value),
      MessagesAPI.list(ticketId.value),
      AuditAPI.list({ ticketId: ticketId.value, limit: 100 }),
      CannedAPI.list().catch(() => []),
      FaqAPI.similar(ticketId.value).catch(() => []),
    ]);
    ticket.value = t;
    messages.value = msgs;
    auditEntries.value = audit.items;
    cannedList.value = canned;
    similarTickets.value = similar;
    noteDraft.value = t.note || '';
    tagsDraft.value = (t.tags || '').split(',').map((x) => x.trim()).filter(Boolean).join(', ');
    await nextTick();
    scrollBottom();
  } catch {
    toast.error('Không tải được ticket');
  } finally {
    loading.value = false;
  }
}

function scrollBottom() {
  if (transcriptEl.value) transcriptEl.value.scrollTop = transcriptEl.value.scrollHeight;
}

onMounted(async () => {
  await load();
  subscribeTicket(ticketId.value);
  tickerInterval = setInterval(() => { nowTick.value = Date.now(); }, 1000);

  unbinds.push(on('message', (msg) => {
    if (messages.value.find((m) => m.id === msg.id || (msg.discordMessageId && m.discordMessageId === msg.discordMessageId))) return;
    messages.value.push(msg);
    nextTick(scrollBottom);
  }));
  unbinds.push(on('audit', (entry) => { auditEntries.value.unshift(entry); }));
  unbinds.push(on('ticket:updated', (t) => {
    if (t.id === ticketId.value) Object.assign(ticket.value, t);
  }));
  unbinds.push(on('canned:updated', () => {
    CannedAPI.list().then((items) => { cannedList.value = items; }).catch(() => {});
  }));

  window.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  unsubscribeTicket(ticketId.value);
  for (const fn of unbinds) fn();
  clearInterval(tickerInterval);
  window.removeEventListener('keydown', onKeydown);
});

watch(ticketId, async () => { summaryPreview.value = null; await load(); });

function onKeydown(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
    e.preventDefault();
    searchOpen.value = true;
    nextTick(() => document.querySelector('input[data-tx-search]')?.focus());
  } else if (e.key === 'Escape') {
    if (autoCompleteActive.value) autoCompleteActive.value = false;
    else if (searchOpen.value) searchOpen.value = false;
    else if (cannedOpen.value) cannedOpen.value = false;
  } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && document.activeElement === replyEl.value) {
    e.preventDefault();
    sendReply();
  }
}

// Actions
async function setPriority(p) {
  try {
    ticket.value = { ...ticket.value, ...(await TicketsAPI.setPriority(ticketId.value, p)) };
    toast.success(`Priority: ${p}`);
  } catch { toast.error('Lỗi'); }
}

async function saveNote() {
  try {
    ticket.value = { ...ticket.value, ...(await TicketsAPI.setNote(ticketId.value, noteDraft.value)) };
    toast.success('Đã lưu ghi chú');
  } catch { toast.error('Lỗi'); }
}

async function saveTags() {
  try {
    const arr = tagsDraft.value.split(',').map((x) => x.trim()).filter(Boolean);
    ticket.value = { ...ticket.value, ...(await TicketsAPI.setTags(ticketId.value, arr)) };
    toast.success('Đã lưu tags');
  } catch { toast.error('Lỗi'); }
}

async function claim() {
  try {
    await TicketsAPI.claim(ticketId.value, auth.user.discordId, auth.user.username);
    toast.success('Đã claim');
    await load();
  } catch (e) { toast.error(e.response?.data?.message || 'Lỗi'); }
}

const CLOSE_TYPES = [
  { value: 'success', label: 'Hỗ trợ thành công', hint: 'Gửi kết quả hỗ trợ và đánh giá' },
  { value: 'proof', label: 'Đã làm xong + bằng chứng', hint: 'Có thể dán link ảnh/bằng chứng' },
  { value: 'no_response', label: 'User không phản hồi', hint: 'Gửi thông báo đóng ticket' },
  { value: 'rejected', label: 'Từ chối yêu cầu', hint: 'Gửi lý do từ chối' },
  { value: 'silent', label: 'Đóng im lặng', hint: 'Không gửi DM, không đánh giá' },
];

async function closeTicketFromSheet() {
  if (closeType.value !== 'silent' && !closeReason.value.trim()) {
    toast.error('Nhập nội dung gửi cho người chơi hoặc chọn đóng im lặng');
    return;
  }
  closing.value = true;
  try {
    await TicketsAPI.close(ticketId.value, {
      closeType: closeType.value,
      reason: closeType.value === 'silent' ? '' : closeReason.value.trim(),
      closedById: auth.user.discordId,
      closedByName: auth.user.username,
    });
    toast.success('Đã đóng');
    closeSheetOpen.value = false;
    await load();
  } catch (e) {
    toast.error(e.response?.data?.message || 'Lỗi');
  } finally {
    closing.value = false;
  }
}

async function downloadTranscript() {
  try {
    await TicketsAPI.downloadTranscript(ticketId.value, auth.token);
    toast.success('Đã tải transcript');
  } catch (e) {
    toast.error(e.message || 'Lỗi tải');
  }
}

async function sendReply() {
  if (!replyDraft.value.trim() || replying.value) return;
  replying.value = true;
  try {
    await TicketsAPI.reply(ticketId.value, replyDraft.value);
    replyDraft.value = '';
    toast.success('Đã gửi reply');
  } catch (e) {
    toast.error(e.response?.data?.message || 'Lỗi gửi');
  } finally {
    replying.value = false;
  }
}

function useCanned(c) {
  const content = interpolateMacro(c.content, {
    ticket: ticket.value,
    staff: {
      id: auth.user?.discordId,
      name: auth.user?.username || 'Staff',
    },
  }, { platform: 'web' });
  replyDraft.value = replyDraft.value ? `${replyDraft.value}\n${content}` : content;
  cannedOpen.value = false;
  nextTick(() => replyEl.value?.focus());
}

async function sendInternalNote() {
  if (!replyDraft.value.trim() || sendingInternal.value) return;
  sendingInternal.value = true;
  try {
    const res = await MessagesAPI.createInternal(ticketId.value, replyDraft.value.trim());
    if (res && !messages.value.some((m) => m.id === res.id)) {
      messages.value.push(res);
    }
    if (ticket.value) ticket.value.note = replyDraft.value.trim();
    replyDraft.value = '';
    toast.success('Đã lưu ghi chú nội bộ');
    nextTick(scrollBottom);
  } catch (e) {
    toast.error(e.response?.data?.message || 'Lỗi lưu ghi chú nội bộ');
  } finally {
    sendingInternal.value = false;
  }
}

// Search
const searchMatches = computed(() => {
  if (!searchTerm.value) return [];
  const q = searchTerm.value.toLowerCase();
  return displayedMessages.value.filter((m) => (m.content || '').toLowerCase().includes(q));
});

function splitContent(content) {
  if (!content) return [];
  if (!searchTerm.value) return [{ text: content, isMatch: false }];
  const q = searchTerm.value;
  const parts = content.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'));
  return parts.filter(Boolean).map((part) => ({
    text: part,
    isMatch: part.toLowerCase() === q.toLowerCase(),
  }));
}

function jumpToMatch(msgId) {
  const el = document.getElementById(`msg-${msgId}`);
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el?.classList.add('flash');
  setTimeout(() => el?.classList.remove('flash'), 1500);
}

function messageMedia(m) {
  return Array.isArray(m.attachments) ? m.attachments : [];
}

function messageFiles(m) {
  return messageMedia(m).filter((a) => !a.kind || a.kind === 'attachment');
}

function messageEmbeds(m) {
  return messageMedia(m).filter((a) => a.kind === 'embed');
}

function isImageFile(a) {
  return Boolean(a?.url && (
    a.contentType?.startsWith('image/') ||
    /\.(png|jpe?g|gif|webp)(\?.*)?$/i.test(a.url)
  ));
}

// Formatting
const fmtTime = (t) => new Date(t).toLocaleString('vi-VN');
const fmtDate = (t) => new Date(t).toLocaleDateString('vi-VN');

function timeSince(date) {
  if (!date) return '—';
  const ms = nowTick.value - new Date(date).getTime();
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

const slaColor = computed(() => {
  if (!ticket.value || isClosed.value) return 'var(--on-surface-variant)';
  const since = ticket.value.lastMessageAt || ticket.value.openedAt;
  const hrs = (nowTick.value - new Date(since).getTime()) / 3600_000;
  if (hrs < 1) return 'var(--success-2)';
  if (hrs < 6) return 'var(--warning-2)';
  return 'var(--error)';
});

const ACTION_META = {
  'ticket.create':    { icon: 'add_circle',      color: 'var(--success-2)',  label: 'Tạo' },
  'ticket.claim':     { icon: 'pan_tool',        color: 'var(--warning-2)',  label: 'Claim' },
  'ticket.close':     { icon: 'lock',            color: 'var(--error)',      label: 'Đóng' },
  'ticket.reply':     { icon: 'reply',           color: 'var(--primary)',    label: 'Reply từ web' },
  'ticket.note':      { icon: 'edit_note',       color: 'var(--outline)',    label: 'Ghi chú' },
  'ticket.priority':  { icon: 'priority_high',   color: 'var(--orange)',     label: 'Priority' },
  'ticket.tags':      { icon: 'sell',            color: 'var(--outline)',    label: 'Tags' },
  'ticket.rating':    { icon: 'star',            color: 'var(--warning-2)',  label: 'Rating' },
  'ticket.sla.breach':{ icon: 'warning',         color: 'var(--error)',      label: 'SLA breach' },
};
function actionMeta(action) {
  return ACTION_META[action] || { icon: 'circle', color: 'var(--outline)', label: action };
}

const formDataParsed = computed(() => {
  if (!ticket.value?.formData || ticket.value.formData === '{}') return null;
  try {
    const data = JSON.parse(ticket.value.formData);
    return Object.values(data);
  } catch { return null; }
});

const watchersList = computed(() => (ticket.value?.watchers || '').split(',').filter(Boolean));
const tagsList = computed(() => (ticket.value?.tags || '').split(',').map((t) => t.trim()).filter(Boolean));

const STATUS_BADGE = {
  open:    { class: 'badge-green',  label: 'Đang mở',   icon: 'radio_button_checked' },
  claimed: { class: 'badge-yellow', label: 'Đang xử lý', icon: 'pending' },
  closed:  { class: 'badge-gray',   label: 'Đã đóng',   icon: 'check_circle' },
};

const PRIORITY_META = {
  urgent: { label: 'URGENT', color: 'var(--error)',    bg: 'rgba(255,180,171,.15)' },
  high:   { label: 'HIGH',   color: 'var(--orange)',   bg: 'rgba(251,146,60,.15)' },
  normal: { label: 'NORMAL', color: 'var(--outline)',  bg: 'var(--surface-container-high)' },
};

const matchedCanned = computed(() => {
  if (!autoCompleteActive.value) return [];
  const text = replyDraft.value;
  const slashIdx = text.lastIndexOf('/');
  if (slashIdx === -1) return [];
  const query = text.slice(slashIdx + 1).toLowerCase();
  return cannedList.value.filter((c) => c.shortcut.toLowerCase().startsWith(query));
});

watch(replyDraft, (newVal) => {
  const slashIdx = newVal.lastIndexOf('/');
  if (slashIdx !== -1) {
    const charBefore = slashIdx > 0 ? newVal[slashIdx - 1] : '\n';
    if (charBefore === ' ' || charBefore === '\n') {
      autoCompleteActive.value = true;
      autoCompleteIndex.value = 0;
      return;
    }
  }
  autoCompleteActive.value = false;
});

function selectAutocomplete(c) {
  const text = replyDraft.value;
  const slashIdx = text.lastIndexOf('/');
  if (slashIdx !== -1) {
    const beforeSlash = text.slice(0, slashIdx);
    const content = c.content
      .replaceAll('{user}', `@${ticket.value?.creatorName || 'user'}`)
      .replaceAll('{ticketNum}', pad4(ticket.value?.ticketNum));
    replyDraft.value = beforeSlash + content;
  } else {
    useCanned(c);
  }
  autoCompleteActive.value = false;
  nextTick(() => replyEl.value?.focus());
}

function onComposerKeydown(e) {
  if (autoCompleteActive.value && matchedCanned.value.length > 0) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      autoCompleteIndex.value = (autoCompleteIndex.value + 1) % matchedCanned.value.length;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      autoCompleteIndex.value = (autoCompleteIndex.value - 1 + matchedCanned.value.length) % matchedCanned.value.length;
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      selectAutocomplete(matchedCanned.value[autoCompleteIndex.value]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      autoCompleteActive.value = false;
    }
  }
}

function downloadHTMLTranscript() {
  try {
    const html = renderTicketHTML(ticket.value, messages.value);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `transcript-ticket-${pad4(ticket.value.ticketNum)}.html`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success('Đã tải transcript HTML');
  } catch (e) {
    toast.error('Lỗi tải transcript HTML');
  }
}

function renderTicketHTML(t, msgs) {
  const pad4Val = String(t.ticketNum ?? 0).padStart(4, '0');
  const title = `Transcript Ticket #${pad4Val}`;
  
  const msgHTMLs = msgs.map(m => {
    const timeStr = new Date(m.timestamp).toLocaleString('vi-VN');
    const avatar = m.authorAvatar 
      ? `<img src="${m.authorAvatar}" class="avatar" />` 
      : `<div class="avatar-placeholder">${(m.authorName || '?')[0].toUpperCase()}</div>`;
    const isBotBadge = m.isBot ? `<span class="bot-badge">BOT</span>` : '';
    const isStaff = !m.isBot && m.authorId !== t.creatorId;
    const staffBadge = isStaff ? `<span class="staff-badge">STAFF</span>` : '';
    const msgClass = isStaff ? 'msg msg-staff' : 'msg';
    
    let contentHtml = (m.content || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>');
      
    contentHtml = contentHtml.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    
    let attachmentsHtml = '';
    if (m.attachments && m.attachments.length) {
      attachmentsHtml = `<div class="attachments">` + 
        m.attachments.map(a => `
          <a href="${a.url}" target="_blank" class="attachment-item">
            <span class="attachment-icon">📎</span>
            ${a.name}
          </a>
        `).join('') + `</div>`;
    }
    
    return `
      <div class="${msgClass}">
        ${avatar}
        <div class="msg-body">
          <div class="msg-header">
            <span class="author">${m.authorName}</span>
            ${isBotBadge}
            ${staffBadge}
            <span class="time">${timeStr}</span>
          </div>
          <div class="content">${contentHtml}</div>
          ${attachmentsHtml}
        </div>
      </div>
    `;
  }).join('');

  let closedMetaHtml = '';
  if (t.closedAt) {
    closedMetaHtml = `
      <div class="meta-item">
        <div class="meta-label">Thời gian đóng</div>
        <div class="meta-value">${new Date(t.closedAt).toLocaleString('vi-VN')}</div>
      </div>
      <div class="meta-item">
        <div class="meta-label">Lý do đóng</div>
        <div class="meta-value">${t.closeReason || 'Không có lý do'}</div>
      </div>
    `;
  }

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <style>
    body {
      background-color: #313338;
      color: #dbdee1;
      font-family: 'gg sans', 'Whitney', 'Helvetica Neue', Helvetica, Arial, sans-serif;
      margin: 0;
      padding: 40px 20px;
      display: flex;
      justify-content: center;
    }
    .container {
      width: 100%;
      max-width: 1000px;
      background-color: #2b2d31;
      border-radius: 8px;
      box-shadow: 0 4px 20px rgba(0,0,0,0.3);
      overflow: hidden;
      border: 1px solid #3f4147;
    }
    .header {
      padding: 30px;
      background: linear-gradient(135deg, #1e1f22 0%, #2b2d31 100%);
      border-bottom: 1px solid #3f4147;
    }
    .header h1 {
      margin: 0 0 10px 0;
      font-size: 28px;
      color: #ffffff;
      font-weight: 700;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 15px;
      margin-top: 20px;
    }
    .meta-item {
      background-color: #1e1f22;
      padding: 12px 16px;
      border-radius: 6px;
      border: 1px solid #383a40;
    }
    .meta-label {
      font-size: 11px;
      color: #949ba4;
      text-transform: uppercase;
      font-weight: 700;
      letter-spacing: 0.5px;
      margin-bottom: 4px;
    }
    .meta-value {
      font-size: 14px;
      color: #f2f3f5;
      font-weight: 500;
    }
    .chat-area {
      padding: 20px 30px;
    }
    .msg {
      display: flex;
      gap: 16px;
      padding: 12px 16px;
      margin: 8px 0;
      border-radius: 6px;
      transition: background-color 0.15s ease;
    }
    .msg:hover {
      background-color: rgba(255,255,255,0.015);
    }
    .msg-staff {
      background-color: rgba(157, 123, 255, 0.03);
      border-left: 3px solid #cebdff;
    }
    .msg-staff:hover {
      background-color: rgba(157, 123, 255, 0.05);
    }
    .avatar {
      width: 40px;
      height: 40px;
      border-radius: 50%;
      object-fit: cover;
      flex-shrink: 0;
    }
    .avatar-placeholder {
      width: 40px;
      height: 40px;
      border-radius: 50%;
      background-color: #4e5058;
      color: #ffffff;
      display: grid;
      place-items: center;
      font-weight: 700;
      font-size: 16px;
      flex-shrink: 0;
    }
    .msg-body {
      flex: 1;
      min-width: 0;
    }
    .msg-header {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 4px;
      flex-wrap: wrap;
    }
    .author {
      font-weight: 600;
      color: #f2f3f5;
      font-size: 15px;
    }
    .bot-badge {
      background-color: #5865f2;
      color: #ffffff;
      font-size: 9px;
      font-weight: 700;
      padding: 2px 6px;
      border-radius: 3px;
    }
    .staff-badge {
      background-color: #cebdff;
      color: #390094;
      font-size: 9px;
      font-weight: 700;
      padding: 2px 6px;
      border-radius: 3px;
    }
    .time {
      font-size: 12px;
      color: #949ba4;
    }
    .content {
      font-size: 14.5px;
      line-height: 1.5;
      color: #dbdee1;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .attachments {
      margin-top: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .attachment-item {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: #00a8fc;
      text-decoration: none;
      background-color: #2b2d31;
      border: 1px solid #1e1f22;
      padding: 8px 12px;
      border-radius: 4px;
      width: fit-content;
      max-width: 100%;
      transition: background-color 0.15s ease;
    }
    .attachment-item:hover {
      background-color: #35373c;
      text-decoration: underline;
    }
    .attachment-icon {
      font-size: 14px;
    }
    .footer {
      padding: 20px 30px;
      background-color: #111214;
      border-top: 1px solid #3f4147;
      text-align: center;
      font-size: 12px;
      color: #949ba4;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>${title}</h1>
      <div class="meta-grid">
        <div class="meta-item">
          <div class="meta-label">Người tạo</div>
          <div class="meta-value">${t.creatorName || 'Không rõ'}</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">Phân loại</div>
          <div class="meta-value">${t.option?.emoji || '◈'} ${t.option?.name || 'Chung'}</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">Độ ưu tiên</div>
          <div class="meta-value" style="text-transform: uppercase;">${t.priority}</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">Thời gian mở</div>
          <div class="meta-value">${new Date(t.openedAt).toLocaleString('vi-VN')}</div>
        </div>
        ${closedMetaHtml}
      </div>
    </div>
    <div class="chat-area">
      ${msgHTMLs}
    </div>
    <div class="footer">
      Generated by Discord Ticket System Web Dashboard
    </div>
  </div>
</body>
</html>`;
}
</script>

<template>
  <div v-if="loading" class="empty">
    <span class="material-symbols-outlined" style="font-size: 32px; opacity: 0.5;">progress_activity</span>
    <div style="margin-top: 8px;">Đang tải...</div>
  </div>

  <template v-else-if="ticket">
    <!-- ─── BACK + ACTIONS ─── -->
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px;">
      <StButton variant="ghost" @click="router.push('/tickets')">
        <span class="material-symbols-outlined symbol-sm">arrow_back</span> Quay lại
      </StButton>

      <div class="flex gap-2">
        <StButton variant="ghost" icon @click="searchOpen = !searchOpen" title="Tìm trong transcript (Ctrl+F)">
          <span class="material-symbols-outlined">search</span>
        </StButton>
        <StButton variant="ghost" @click="downloadTranscript" title="Tải transcript .md">
          <span class="material-symbols-outlined symbol-sm">download</span>
          <span>Tải .md</span>
        </StButton>
        <StButton variant="ghost" @click="downloadHTMLTranscript" title="Tải transcript HTML">
          <span class="material-symbols-outlined symbol-sm">html</span>
          <span>Tải HTML</span>
        </StButton>
        <StButton v-if="!isClosed && auth.can('ticket.move')" variant="ghost" @click="openMoveModal" title="Chuyển phân loại ticket">
          <span class="material-symbols-outlined symbol-sm">drive_file_move</span> Chuyển loại
        </StButton>
        <StButton v-if="!isClosed && ticket.status === 'open'" variant="primary" @click="claim">
          <span class="material-symbols-outlined symbol-sm">pan_tool</span> Claim
        </StButton>
        <StButton v-if="!isClosed" variant="danger" @click="closeSheetOpen = true">
          <span class="material-symbols-outlined symbol-sm">lock</span> Đóng
        </StButton>
      </div>
    </div>

    <div v-if="closeSheetOpen" class="modal-backdrop" @click.self="closeSheetOpen = false">
      <div class="modal-panel size-md close-sheet">
        <div class="modal-header">
          <div>
            <p class="close-eyebrow">Close ticket</p>
            <h2 class="modal-title">Đóng Ticket #{{ pad4(ticket.ticketNum) }}</h2>
          </div>
          <button class="modal-close" @click="closeSheetOpen = false">
            <span class="material-symbols-outlined">close</span>
          </button>
        </div>

        <div class="close-type-grid">
          <button
            v-for="type in CLOSE_TYPES"
            :key="type.value"
            :class="{ active: closeType === type.value }"
            @click="closeType = type.value"
          >
            <strong>{{ type.label }}</strong>
            <span>{{ type.hint }}</span>
          </button>
        </div>

        <div v-if="closeType !== 'silent'" class="form-row" style="margin-top: 16px;">
          <label>Nội dung gửi cho người chơi</label>
          <textarea
            v-model="closeReason"
            placeholder="Nhập kết quả hỗ trợ, hướng dẫn tiếp theo, hoặc dán link ảnh/bằng chứng..."
            style="min-height: 130px;"
          ></textarea>
          <div class="muted text-xs">Có nội dung thì hệ thống sẽ ghi nhận staff hỗ trợ và gửi đánh giá cho user.</div>
        </div>

        <div v-else class="silent-note">
          Đóng im lặng sẽ chỉ đóng ticket và ghi audit nội bộ. Bot sẽ không gửi DM và không gửi đánh giá.
        </div>

        <div class="modal-actions">
          <StButton variant="ghost" @click="closeSheetOpen = false">Hủy</StButton>
          <StButton variant="danger" :disabled="closing" @click="closeTicketFromSheet">
            <span class="material-symbols-outlined symbol-sm">lock</span>
            {{ closing ? 'Đang đóng...' : 'Đóng ticket' }}
          </StButton>
        </div>
      </div>
    </div>

    <!-- Move Ticket Modal -->
    <div v-if="moveModalOpen" class="modal-backdrop" @click.self="moveModalOpen = false">
      <div class="modal-panel size-md">
        <div class="modal-header">
          <div>
            <p class="close-eyebrow">Move ticket</p>
            <h2 class="modal-title">Chuyển loại Ticket #{{ pad4(ticket.ticketNum) }}</h2>
          </div>
          <button class="modal-close" @click="moveModalOpen = false">
            <span class="material-symbols-outlined">close</span>
          </button>
        </div>

        <div style="margin-top: 16px;">
          <div class="form-row">
            <label style="display: block; font-size: 12px; font-weight: 600; margin-bottom: 6px;">Chọn phân loại đích</label>
            <select v-model="moveTargetOptionId" style="width: 100%; padding: 8px 12px; border-radius: var(--r-sm); border: 1px solid var(--outline-variant); background: var(--surface-container-high);">
              <option v-for="opt in availableOptions" :key="opt.id" :value="opt.id">
                {{ opt.emoji || '◈' }} {{ opt.name }}
              </option>
            </select>
            <p v-if="!availableOptions.length" class="muted text-xs mt-1">Không có phân loại khả dụng khác để chuyển.</p>
          </div>

          <div class="form-row" style="margin-top: 14px;">
            <label style="display: block; font-size: 12px; font-weight: 600; margin-bottom: 6px;">Lý do chuyển loại</label>
            <textarea
              v-model="moveReason"
              rows="3"
              placeholder="Nhập lý do chuyển phân loại (vd: người chơi chọn nhầm danh mục bug/payment)..."
              style="width: 100%; font-size: 13px;"
            ></textarea>
          </div>
        </div>

        <div class="modal-actions" style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px;">
          <StButton variant="ghost" @click="moveModalOpen = false" :disabled="moving">Hủy</StButton>
          <StButton variant="primary" @click="confirmMoveTicket" :disabled="moving || !moveTargetOptionId">
            {{ moving ? 'Đang chuyển...' : 'Xác nhận chuyển' }}
          </StButton>
        </div>
      </div>
    </div>

    <!-- ─── HERO CARD ─── -->
    <div class="card" style="margin-bottom: 20px; padding: 24px;">
      <div class="flex" style="align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;">
        <div class="flex-1" style="min-width: 280px;">
          <div class="flex gap-3" style="align-items: center; margin-bottom: 8px; flex-wrap: wrap;">
            <h1 style="font-size: 28px; font-weight: 600; letter-spacing: -0.02em; margin: 0; color: var(--on-surface);">
              Ticket #{{ pad4(ticket.ticketNum) }}
            </h1>
            <span :class="['badge', STATUS_BADGE[ticket.status].class]" style="font-size: 12px; padding: 4px 12px;">
              <span class="material-symbols-outlined" style="font-size: 14px;">{{ STATUS_BADGE[ticket.status].icon }}</span>
              {{ STATUS_BADGE[ticket.status].label }}
            </span>
            <span :style="{
              padding: '4px 12px', borderRadius: 'var(--r-full)', fontSize: '11px', fontWeight: '600',
              letterSpacing: '0.06em', color: PRIORITY_META[ticket.priority].color,
              background: PRIORITY_META[ticket.priority].bg,
            }">{{ PRIORITY_META[ticket.priority].label }}</span>
          </div>

          <div class="muted text-sm flex gap-4" style="flex-wrap: wrap;">
            <span class="flex gap-2" style="align-items: center;">
              <span class="material-symbols-outlined symbol-sm">label</span>
              {{ ticket.option?.emoji || '◈' }} {{ ticket.option?.name || '—' }}
            </span>
            <span class="flex gap-2" style="align-items: center;">
              <span class="material-symbols-outlined symbol-sm">person</span>
              {{ ticket.creatorName }}
            </span>
            <span class="flex gap-2" style="align-items: center;">
              <span class="material-symbols-outlined symbol-sm">schedule</span>
              {{ fmtTime(ticket.openedAt) }}
            </span>
            <span v-if="!isClosed" class="flex gap-2" :style="{ color: slaColor, fontWeight: 600 }">
              <span class="material-symbols-outlined symbol-sm">timer</span>
              {{ timeSince(ticket.lastMessageAt || ticket.openedAt) }} không hoạt động
            </span>
          </div>

          <!-- Tags inline -->
          <div v-if="tagsList.length" class="flex gap-2 mt-3" style="flex-wrap: wrap;">
            <span v-for="t in tagsList" :key="t" class="chip" style="padding: 4px 12px; font-size: 11px;">
              <span class="material-symbols-outlined" style="font-size: 13px;">sell</span>
              {{ t }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- ─── MAIN GRID ─── -->
    <div style="display: grid; grid-template-columns: 1fr 360px; gap: 20px; align-items: start;">

      <!-- LEFT: Transcript + Reply -->
      <div style="display: flex; flex-direction: column; gap: 16px; min-width: 0;">
        <div class="card" style="display: flex; flex-direction: column; height: 65vh; padding: 0; overflow: hidden;">

          <!-- Transcript header -->
          <div class="flex" style="align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid var(--outline-variant); gap: 12px;">
            <div class="flex gap-2" style="align-items: center;">
              <span class="material-symbols-outlined">forum</span>
              <strong style="font-size: 14px;">Transcript</strong>
              <span class="muted text-sm">· {{ messages.length }} tin nhắn</span>
            </div>

            <div class="flex gap-2" style="align-items: center;">
              <!-- Toggle Internal Notes -->
              <button
                type="button"
                :class="['topnav-btn', { active: showInternalNotes }]"
                :style="showInternalNotes ? 'color: var(--warning-2, #f59e0b); background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.3);' : 'opacity: 0.65;'"
                @click="showInternalNotes = !showInternalNotes"
                :title="showInternalNotes ? 'Ẩn ghi chú nội bộ' : 'Hiện ghi chú nội bộ'"
              >
                <span class="material-symbols-outlined symbol-sm">lock</span>
                <span style="font-size: 11px; margin-left: 4px; font-weight: 600;">Ghi chú ({{ internalNotesCount }})</span>
              </button>

              <!-- Search inline -->
              <Transition name="route">
                <div v-if="searchOpen" class="flex gap-2" style="align-items: center; flex: 1; max-width: 360px;">
                  <input
                    data-tx-search v-model="searchTerm"
                    placeholder="Tìm trong transcript..."
                    style="flex: 1; padding: 6px 12px; font-size: 12px; border-radius: 999px;"
                  />
                  <span v-if="searchTerm" class="muted text-xs">{{ searchMatches.length }}</span>
                  <button class="topnav-btn" @click="searchOpen = false">
                    <span class="material-symbols-outlined symbol-sm">close</span>
                  </button>
                </div>
              </Transition>

              <span v-if="!isClosed" class="badge badge-green" style="font-size: 10px;">
                <span style="width:6px;height:6px;border-radius:50%;background:var(--success-2);box-shadow:0 0 8px var(--success-2);"></span>
                LIVE
              </span>
            </div>
          </div>

          <!-- Search results -->
          <Transition name="route">
            <div v-if="searchOpen && searchTerm && searchMatches.length" style="padding: 8px 14px; border-bottom: 1px solid var(--outline-variant); max-height: 140px; overflow-y: auto; background: var(--surface-container);">
              <div
                v-for="m in searchMatches.slice(0, 8)" :key="'s-' + m.id"
                @click="jumpToMatch(m.id)"
                style="padding: 6px 10px; cursor: pointer; border-radius: 8px; font-size: 11px;"
                onmouseover="this.style.background='var(--surface-container-high)'" onmouseout="this.style.background=''"
              >
                <strong>{{ m.authorName }}</strong>
                <span class="muted2"> · {{ fmtTime(m.timestamp) }}</span>
                <div class="muted text-xs" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">{{ m.content }}</div>
              </div>
            </div>
          </Transition>

          <!-- Messages list -->
          <div ref="transcriptEl" style="flex: 1; overflow-y: auto; padding: 12px;">
            <div v-if="!displayedMessages.length" class="empty">
              <span class="material-symbols-outlined" style="font-size: 32px; opacity: 0.4;">chat_bubble_outline</span>
              <div style="margin-top: 8px;">{{ messages.length ? 'Không có tin nhắn phù hợp với bộ lọc' : 'Chưa có tin nhắn' }}</div>
            </div>
            <div v-for="m in displayedMessages" :key="m.id" :id="`msg-${m.id}`" :class="['msg', { bot: m.isBot, 'msg-staff': !m.isBot && m.authorId !== ticket.creatorId, 'msg-internal': m.isInternal }]">
              <img v-if="m.authorAvatar" :src="m.authorAvatar" class="avatar" />
              <div v-else class="avatar" style="display: grid; place-items: center; font-weight: 700; font-size: 13px; background: var(--primary-container); color: var(--on-primary);">
                {{ (m.authorName || '?')[0].toUpperCase() }}
              </div>
              <div class="flex-1">
                <div>
                  <span class="author">{{ m.authorName }}</span>
                  <span v-if="m.isBot" class="badge badge-brand" style="margin-left: 6px; font-size: 9px; padding: 1px 5px;">BOT</span>
                  <span v-if="m.isInternal" class="badge badge-amber" style="margin-left: 6px; font-size: 9px; padding: 1px 5px; display: inline-flex; align-items: center; gap: 2px;">
                    <span class="material-symbols-outlined" style="font-size: 11px;">lock</span> GHI CHÚ NỘI BỘ
                  </span>
                  <span class="time">{{ fmtTime(m.timestamp) }}</span>
                </div>
                <div class="content">
                  <template v-for="(part, idx) in splitContent(m.content)" :key="idx">
                    <mark v-if="part.isMatch" style="background: var(--primary); color: var(--on-primary); padding: 0 3px; border-radius: 3px;">{{ part.text }}</mark>
                    <span v-else>{{ part.text }}</span>
                  </template>
                </div>
                <div v-if="messageFiles(m).length" class="message-media">
                  <a
                    v-for="a in messageFiles(m)"
                    :key="a.url"
                    :href="a.url"
                    target="_blank"
                    :class="['media-file', { image: isImageFile(a) }]"
                  >
                    <img v-if="isImageFile(a)" :src="a.url" :alt="a.name || 'attachment'" loading="lazy" />
                    <span v-else class="material-symbols-outlined">attach_file</span>
                    <strong>{{ a.name || 'Attachment' }}</strong>
                  </a>
                </div>

                <div v-if="messageEmbeds(m).length" class="message-embeds">
                  <a
                    v-for="e in messageEmbeds(m)"
                    :key="`${m.id}-embed-${e.index}`"
                    :href="e.url || e.image || e.thumbnail || undefined"
                    :target="e.url || e.image || e.thumbnail ? '_blank' : undefined"
                    class="embed-card"
                  >
                    <img v-if="e.thumbnail" :src="e.thumbnail" alt="" class="embed-thumb" loading="lazy" />
                    <div class="embed-body">
                      <small v-if="e.provider || e.author">{{ e.provider || e.author }}</small>
                      <strong v-if="e.title">{{ e.title }}</strong>
                      <p v-if="e.description">{{ e.description }}</p>
                      <img v-if="e.image" :src="e.image" alt="" class="embed-image" loading="lazy" />
                      <small v-if="e.footer">{{ e.footer }}</small>
                    </div>
                  </a>
                </div>
              </div>
            </div>
          </div>

          <!-- Reply composer (INSIDE transcript card khi không closed) -->
          <div v-if="!isClosed" style="position: relative; border-top: 1px solid var(--outline-variant); padding: 12px 14px; background: var(--surface-container);">
            <!-- Canned Response Autocomplete Composer Popup -->
            <div v-if="autoCompleteActive && matchedCanned.length" class="canned-autocomplete">
              <div
                v-for="(c, idx) in matchedCanned" :key="'ac-' + c.id"
                :class="['canned-autocomplete-item', { active: idx === autoCompleteIndex }]"
                @click="selectAutocomplete(c)"
              >
                <div style="font-size: 12px; font-weight: 600; display: flex; justify-content: space-between;">
                  <span><code style="background: transparent; color: var(--primary);">/{{ c.shortcut }}</code> {{ c.title }}</span>
                  <span class="muted text-xs">Phím Enter để chọn</span>
                </div>
                <div class="muted text-xs" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">{{ c.content }}</div>
              </div>
            </div>

            <div class="flex" style="align-items: flex-start; gap: 10px;">
              <textarea
                ref="replyEl"
                v-model="replyDraft"
                @keydown="onComposerKeydown"
                placeholder="Reply như staff hoặc lưu ghi chú nội bộ... (gõ / để chèn canned, Ctrl+Enter để gửi reply)"
                style="flex: 1; min-height: 50px; max-height: 200px; font-size: 13px; resize: vertical;"
              ></textarea>
              <div class="flex" style="flex-direction: column; gap: 6px;">
                <div class="flex gap-1" style="align-items: center;">
                  <button class="topnav-btn" @click="cannedOpen = !cannedOpen" title="Canned responses">
                    <span class="material-symbols-outlined">format_quote</span>
                  </button>
                  <StButton variant="warning" size="sm" :disabled="!replyDraft.trim() || sendingInternal" @click="sendInternalNote" :title="sendingInternal ? 'Đang lưu...' : 'Lưu ghi chú nội bộ (chỉ Staff thấy)'">
                    <span class="material-symbols-outlined symbol-sm">lock</span>
                  </StButton>
                </div>
                <StButton variant="primary" size="sm" icon :disabled="!replyDraft.trim() || replying" @click="sendReply" :title="replying ? 'Đang gửi...' : 'Gửi reply (Ctrl+Enter)'">
                  <span class="material-symbols-outlined symbol-sm">{{ replying ? 'progress_activity' : 'send' }}</span>
                </StButton>
              </div>
            </div>
            <div class="muted text-xs mt-2">
              Biến: <code>{user}</code> <code>{ticketNum}</code> <code>{staff}</code> <code>{option}</code> <code>{cluster}</code> <code>{serverIp}</code> · Bấm nút khóa để lưu ghi chú nội bộ
            </div>

            <!-- Canned dropdown -->
            <Transition name="route">
              <div v-if="cannedOpen" style="margin-top: 10px; border: 1px solid var(--outline-variant); border-radius: var(--r-md); max-height: 240px; overflow-y: auto; background: var(--surface-container-low);">
                <div v-if="!cannedList.length" class="empty" style="padding: 20px;">Chưa có canned</div>
                <div
                  v-for="c in cannedList" :key="c.id"
                  @click="useCanned(c)"
                  style="padding: 8px 12px; cursor: pointer; border-bottom: 1px solid var(--outline-variant);"
                  onmouseover="this.style.background='var(--surface-variant)'" onmouseout="this.style.background=''"
                >
                  <div style="font-size: 12px; font-weight: 600;">
                    <code style="background: transparent; color: var(--primary);">/{{ c.shortcut }}</code> {{ c.title }}
                  </div>
                  <div class="muted text-xs" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">{{ c.content }}</div>
                </div>
              </div>
            </Transition>
          </div>

          <!-- Closed state — gợi ý download -->
          <div v-else style="border-top: 1px solid var(--outline-variant); padding: 14px; background: var(--surface-container); text-align: center;">
            <span class="material-symbols-outlined" style="vertical-align: middle; color: var(--outline);">lock</span>
            <span class="muted text-sm" style="margin: 0 8px;">Ticket đã đóng, không gửi tin nhắn được nữa.</span>
            <StButton variant="ghost" size="sm" @click="downloadTranscript">
              <span class="material-symbols-outlined symbol-sm">download</span> Tải .md
            </StButton>
            <StButton variant="ghost" size="sm" @click="downloadHTMLTranscript" style="margin-left: 8px;">
              <span class="material-symbols-outlined symbol-sm">html</span> Tải HTML
            </StButton>
          </div>
        </div>
      </div>

      <!-- RIGHT: Sidebar info -->
      <div style="display: flex; flex-direction: column; gap: 14px; position: sticky; top: calc(var(--topnav-h) + 24px);">

        <!-- Dual SLA Monitoring Card -->
        <div v-if="slaMetrics" class="card" style="border-left: 3px solid var(--primary); padding: 16px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
            <h3 class="sidebar-section-title" style="margin: 0;">
              <span class="material-symbols-outlined symbol-sm">timer</span>
              Theo dõi SLA
            </h3>
            <span :class="['badge', slaMetrics.statusBadge.class]" style="font-size: 11px;">
              {{ slaMetrics.statusBadge.label }}
            </span>
          </div>

          <!-- 1. First Response SLA -->
          <div style="margin-bottom: 14px;">
            <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px;">
              <span class="muted">Phản hồi ban đầu</span>
              <span v-if="slaMetrics.hasResp" :class="slaMetrics.respBreached ? 'text-red' : 'text-green'" style="font-weight: 600;">
                {{ slaMetrics.respBreached ? '✗ Trễ' : '✓ Đạt' }} ({{ slaMetrics.respElapsed }}m / {{ slaMetrics.respTarget }}m)
              </span>
              <span v-else :class="slaMetrics.respBreached ? 'text-red' : (slaMetrics.respRemaining <= 15 ? 'text-yellow' : 'text-green')" style="font-weight: 600;">
                {{ slaMetrics.respBreached ? `🚨 Quá hạn ${Math.abs(slaMetrics.respRemaining)}m` : `⚡ Còn ${slaMetrics.respRemaining}m` }}
              </span>
            </div>
            <div style="background: var(--surface-container-high); border-radius: 4px; height: 6px; overflow: hidden;">
              <div
                :style="{
                  width: `${slaMetrics.respPercent}%`,
                  height: '100%',
                  background: slaMetrics.respBreached ? 'var(--red, #ef4444)' : (slaMetrics.respPercent > 80 ? 'var(--yellow, #f59e0b)' : 'var(--green, #10b981)'),
                  transition: 'width 0.3s ease'
                }"
              ></div>
            </div>
          </div>

          <!-- 2. Resolution SLA -->
          <div>
            <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px;">
              <span class="muted">Thời gian giải quyết</span>
              <span v-if="slaMetrics.isClosed" :class="slaMetrics.resolBreached ? 'text-red' : 'text-green'" style="font-weight: 600;">
                {{ slaMetrics.resolBreached ? '✗ Trễ' : '✓ Đạt' }} ({{ Math.round(slaMetrics.resolElapsed / 60) }}h / {{ Math.round(slaMetrics.resolTarget / 60) }}h)
              </span>
              <span v-else :class="slaMetrics.resolBreached ? 'text-red' : (slaMetrics.resolRemaining <= 60 ? 'text-yellow' : 'text-green')" style="font-weight: 600;">
                {{ slaMetrics.resolBreached ? `🚨 Quá hạn ${Math.abs(Math.round(slaMetrics.resolRemaining / 60))}h` : `⌛ Còn ${Math.round(slaMetrics.resolRemaining / 60)}h ${slaMetrics.resolRemaining % 60}m` }}
              </span>
            </div>
            <div style="background: var(--surface-container-high); border-radius: 4px; height: 6px; overflow: hidden;">
              <div
                :style="{
                  width: `${slaMetrics.resolPercent}%`,
                  height: '100%',
                  background: slaMetrics.resolBreached ? 'var(--red, #ef4444)' : (slaMetrics.resolPercent > 80 ? 'var(--yellow, #f59e0b)' : 'var(--green, #10b981)'),
                  transition: 'width 0.3s ease'
                }"
              ></div>
            </div>
          </div>
        </div>

        <!-- Form data nếu có -->
        <div v-if="formDataParsed && formDataParsed.length" class="card">
          <h3 class="sidebar-section-title">
            <span class="material-symbols-outlined symbol-sm">description</span>
            User cung cấp
          </h3>
          <div v-for="(f, i) in formDataParsed" :key="i" style="margin-bottom: 10px;">
            <div class="muted text-xs" style="margin-bottom: 2px; font-weight: 600;">{{ f.label }}</div>
            <div style="font-size: 13px; word-break: break-word; color: var(--on-surface);">{{ f.value || '—' }}</div>
          </div>
        </div>

        <!-- Priority quick -->
        <div class="card">
          <h3 class="sidebar-section-title">
            <span class="material-symbols-outlined symbol-sm">priority_high</span>
            Priority
          </h3>
          <div class="flex gap-2">
            <button v-for="p in ['normal','high','urgent']" :key="p"
              :class="['chip', { active: ticket.priority === p }]"
              style="flex: 1; justify-content: center; font-size: 11px; padding: 6px 8px;"
              :disabled="isClosed"
              @click="!isClosed && setPriority(p)">
              {{ p.toUpperCase() }}
            </button>
          </div>
        </div>

        <!-- Tags -->
        <div class="card">
          <h3 class="sidebar-section-title">
            <span class="material-symbols-outlined symbol-sm">sell</span>
            Tags
          </h3>
          <input v-model="tagsDraft" placeholder="urgent, refund, bug..." style="width: 100%; font-size: 12px;" :disabled="isClosed" />
          <div class="muted text-xs mt-2">Phân cách bằng dấu phẩy</div>
          <StButton variant="ghost" size="sm" style="margin-top: 8px; width: 100%;" :disabled="isClosed" @click="saveTags">
            <span class="material-symbols-outlined symbol-sm">save</span> Lưu
          </StButton>
        </div>

        <div v-if="auth.can('ticket.viewInternal')" class="card">
          <h3 class="sidebar-section-title">Tóm tắt AI · nội bộ</h3>
          <p class="text-sm" style="white-space: pre-wrap; overflow-wrap: anywhere;">{{ summaryPreview?.summary || ticket.aiSummary || 'Chưa có tóm tắt.' }}</p>
          <p v-if="summaryPreview" class="muted text-xs">Bản nháp từ một phần hội thoại. Đọc và kiểm tra trước khi lưu.</p>
          <StButton variant="ghost" size="sm" :disabled="summaryBusy" @click="previewAiSummary">{{ summaryBusy ? 'Đang xử lý…' : 'Tạo tóm tắt' }}</StButton>
          <StButton v-if="summaryPreview && auth.can('ticket.workflow')" size="sm" :disabled="summaryBusy" @click="approveAiSummary">Duyệt và lưu</StButton>
        </div>

        <!-- Internal note -->
        <div class="card">
          <h3 class="sidebar-section-title">
            <span class="material-symbols-outlined symbol-sm">edit_note</span>
            Ghi chú nội bộ
            <span class="muted text-xs" style="font-weight: 400; margin-left: auto;">staff only</span>
          </h3>
          <textarea v-model="noteDraft" style="width: 100%; min-height: 80px; font-size: 13px;" placeholder="Chỉ staff thấy..."></textarea>
          <StButton variant="ghost" size="sm" style="margin-top: 8px; width: 100%;" @click="saveNote">
            <span class="material-symbols-outlined symbol-sm">save</span> Lưu ghi chú
          </StButton>
        </div>

        <!-- Details -->
        <div class="card">
          <h3 class="sidebar-section-title">
            <span class="material-symbols-outlined symbol-sm">info</span>
            Chi tiết
          </h3>
          <div style="font-size: 12px; line-height: 2;">
            <div class="detail-row">
              <span class="muted">Channel</span>
              <code style="font-size: 10px;">{{ ticket.channelId || '—' }}</code>
            </div>
            <div class="detail-row">
              <span class="muted">Người tạo</span>
              <span>{{ ticket.creatorName }}</span>
            </div>
            <div class="detail-row">
              <span class="muted">Staff</span>
              <span>{{ ticket.claimerName || '—' }}</span>
            </div>
            <div class="detail-row">
              <span class="muted">Messages</span>
              <span>{{ ticket.messageCount || messages.length }}</span>
            </div>
            <div v-if="ticket.firstResponseAt" class="detail-row">
              <span class="muted">First response</span>
              <span class="text-xs">{{ fmtDate(ticket.firstResponseAt) }}</span>
            </div>
            <div v-if="ticket.claimedAt" class="detail-row">
              <span class="muted">Claimed</span>
              <span class="text-xs">{{ fmtDate(ticket.claimedAt) }}</span>
            </div>
            <div v-if="ticket.closedAt" class="detail-row">
              <span class="muted">Đóng lúc</span>
              <span class="text-xs">{{ fmtDate(ticket.closedAt) }}</span>
            </div>
            <div class="detail-row">
              <span class="muted">Tổng thời gian</span>
              <span :style="{ color: slaMetrics?.isOverallBreached ? 'var(--red, #ef4444)' : 'var(--green, #10b981)', fontWeight: 600 }">{{ timeSince(ticket.openedAt) }}</span>
            </div>
          </div>
        </div>

        <!-- Watchers + Similar combined -->
        <div v-if="watchersList.length || similarTickets.length" class="card">
          <div v-if="watchersList.length">
            <h3 class="sidebar-section-title">
              <span class="material-symbols-outlined symbol-sm">visibility</span>
              Watchers ({{ watchersList.length }})
            </h3>
            <div class="flex" style="flex-wrap: wrap; gap: 4px; margin-bottom: 14px;">
              <span v-for="w in watchersList" :key="w" class="chip" style="font-size: 10px; padding: 3px 8px;">
                <@{{ w }}>
              </span>
            </div>
          </div>

          <div v-if="similarTickets.length">
            <h3 class="sidebar-section-title">
              <span class="material-symbols-outlined symbol-sm">link</span>
              Tương tự
            </h3>
            <div style="display: flex; flex-direction: column; gap: 4px;">
              <RouterLink v-for="s in similarTickets.slice(0, 5)" :key="s.id" :to="`/tickets/${s.id}`"
                style="padding: 6px 10px; border-radius: var(--r-sm); font-size: 12px; transition: background 150ms;"
                onmouseover="this.style.background='var(--surface-variant)'" onmouseout="this.style.background=''"
              >
                <strong style="color: var(--primary);">#{{ String(s.ticketNum).padStart(4, '0') }}</strong>
                <span class="muted" style="margin-left: 4px;">{{ s.creatorName }}</span>
                <div v-if="s.tags" class="muted text-xs">{{ s.tags }}</div>
              </RouterLink>
            </div>
          </div>
        </div>

        <!-- Activity timeline -->
        <div class="card">
          <h3 class="sidebar-section-title">
            <span class="material-symbols-outlined symbol-sm">history</span>
            Activity ({{ auditEntries.length }})
          </h3>
          <div v-if="!auditEntries.length" class="muted text-xs">Không có hoạt động</div>
          <div v-else style="position: relative;">
            <div style="position: absolute; left: 9px; top: 4px; bottom: 4px; width: 2px; background: var(--outline-variant);"></div>
            <div v-for="e in auditEntries.slice(0, 15)" :key="e.id" style="display: flex; gap: 12px; padding: 6px 0; position: relative;">
              <div :style="{
                width: '20px', height: '20px', borderRadius: '50%',
                background: 'var(--surface-container)',
                border: '2px solid ' + actionMeta(e.action).color,
                display: 'grid', placeItems: 'center', flexShrink: 0, zIndex: 1,
              }">
                <span class="material-symbols-outlined" :style="{ fontSize: '11px', color: actionMeta(e.action).color }">{{ actionMeta(e.action).icon }}</span>
              </div>
              <div class="flex-1" style="min-width: 0; font-size: 12px;">
                <div><strong>{{ e.actorName }}</strong> · {{ actionMeta(e.action).label }}</div>
                <div class="muted text-xs">{{ fmtTime(e.createdAt) }}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </template>
</template>

<style scoped>
.sidebar-section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 12px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--on-surface-variant);
}
.sidebar-section-title .material-symbols-outlined { color: var(--primary); }

.detail-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 2px 0;
}
.detail-row > span:last-child { text-align: right; color: var(--on-surface); }

@keyframes flash-row {
  0%   { background: var(--brand-glow); }
  100% { background: transparent; }
}
:deep(.msg.flash) { animation: flash-row 1.5s ease-out; }

code {
  background: var(--surface-container);
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-family: ui-monospace, monospace;
  color: var(--primary);
}

.chip:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.message-media,
.message-embeds {
  display: grid;
  gap: 8px;
  margin-top: 8px;
}

.media-file {
  display: inline-grid;
  max-width: min(420px, 100%);
  gap: 6px;
  align-items: start;
  color: var(--primary);
  font-size: 12px;
}

.media-file.image {
  overflow: hidden;
  border: 1px solid var(--outline-variant);
  border-radius: 12px;
  background: var(--surface-container);
}

.media-file img {
  display: block;
  width: 100%;
  max-height: 320px;
  object-fit: contain;
  background: var(--surface-container-high);
}

.media-file.image strong {
  padding: 0 10px 8px;
  overflow: hidden;
  color: var(--on-surface-variant);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.embed-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 12px;
  max-width: 520px;
  padding: 12px;
  border-left: 4px solid var(--primary);
  border-radius: 10px;
  background: var(--surface-container);
  border-top: 1px solid var(--outline-variant);
  border-right: 1px solid var(--outline-variant);
  border-bottom: 1px solid var(--outline-variant);
}

.embed-body {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.embed-body strong {
  color: var(--on-surface);
}

.embed-body p,
.embed-body small {
  margin: 0;
  color: var(--on-surface-variant);
  white-space: pre-wrap;
}

.embed-thumb {
  grid-column: 2;
  grid-row: 1;
  width: 72px;
  height: 72px;
  border-radius: 8px;
  object-fit: cover;
}

.embed-image {
  width: 100%;
  max-height: 280px;
  border-radius: 8px;
  object-fit: contain;
  background: var(--surface-container-high);
}

.close-eyebrow {
  margin: 0 0 4px;
  color: var(--primary);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: .08em;
  text-transform: uppercase;
}

.close-type-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.close-type-grid button {
  display: grid;
  gap: 4px;
  padding: 13px;
  border: 1px solid var(--outline-variant);
  border-radius: 12px;
  background: var(--surface-container-low);
  color: var(--on-surface);
  text-align: left;
}

.close-type-grid button.active {
  border-color: var(--primary);
  background: color-mix(in srgb, var(--primary), transparent 88%);
  box-shadow: 0 0 0 3px var(--brand-glow);
}

.close-type-grid span,
.silent-note {
  color: var(--on-surface-variant);
  font-size: 12px;
}

.silent-note {
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--outline-variant);
  border-radius: 12px;
  background: var(--surface-container);
}

@media (max-width: 640px) {
  .close-type-grid {
    grid-template-columns: 1fr;
  }
}

.msg.msg-internal {
  background: rgba(245, 158, 11, 0.08);
  border-left: 3px solid #f59e0b;
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
}
.msg.msg-internal:hover {
  background: rgba(245, 158, 11, 0.14);
}
</style>
