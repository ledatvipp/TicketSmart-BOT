// Tập trung tất cả API calls — UI chỉ import từ đây
import client from './client';

export const TicketsAPI = {
  previewSummary: (id) => client.post(`/api/tickets/${id}/ai-summary/preview`).then(r => r.data.data),
  approveSummary: (id, previewToken) => client.post(`/api/tickets/${id}/ai-summary/approve`, { previewToken, confirm: true }).then(r => r.data.data),
  list: (params) => client.get('/api/tickets', { params }).then((r) => r.data.data),
  get: (id) => client.get(`/api/tickets/${id}`).then((r) => r.data.data),
  close: (id, data = {}) => client.patch(`/api/tickets/${id}/close`, data).then((r) => r.data.data),
  reply: (id, content) => client.post(`/api/tickets/${id}/reply`, { content }).then((r) => r.data),
  claim: (id, claimerId, claimerName) => client.patch(`/api/tickets/${id}/claim`, { claimerId, claimerName }).then((r) => r.data.data),
  move: (id, payload) => client.patch(`/api/tickets/${id}/move`, payload).then((r) => r.data.data || r.data.ticket),
  moves: (id) => client.get(`/api/tickets/${id}/moves`).then((r) => r.data.data),
  setPriority: (id, priority) => client.patch(`/api/tickets/${id}/priority`, { priority }).then((r) => r.data.data),
  setNote: (id, note) => client.patch(`/api/tickets/${id}/note`, { note }).then((r) => r.data.data),
  setTags: (id, tags) => client.patch(`/api/tickets/${id}/tags`, { tags }).then((r) => r.data.data),
  bulk: (ids, action, value) => client.post('/api/tickets/bulk', { ids, action, value }).then((r) => r.data.data),
  transcriptUrl: (id) => `/api/tickets/${id}/transcript.md`,
  downloadTranscript: async (id, token) => {
    const res = await fetch(`/api/tickets/${id}/transcript.md`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Lỗi tải transcript');
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ticket-${id}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
};

export const CannedAPI = {
  list:   ()       => client.get('/api/canned').then((r) => r.data.data),
  create: (data)   => client.post('/api/canned', data).then((r) => r.data.data),
  update: (id, d)  => client.put(`/api/canned/${id}`, d).then((r) => r.data.data),
  remove: (id)     => client.delete(`/api/canned/${id}`).then((r) => r.data),
};

export const RatingsAPI = {
  list:    (params)    => client.get('/api/ratings', { params }).then((r) => r.data.data),
  byStaff: ()          => client.get('/api/ratings/by-staff').then((r) => r.data.data),
};

export const FaqAPI = {
  list:    (params)    => client.get('/api/faqs', { params }).then((r) => r.data.data),
  get:     (id)        => client.get(`/api/faqs/${id}`).then((r) => r.data.data),
  create:  (d)         => client.post('/api/faqs', d).then((r) => r.data.data),
  update:  (id, d)     => client.put(`/api/faqs/${id}`, d).then((r) => r.data.data),
  remove:  (id)        => client.delete(`/api/faqs/${id}`).then((r) => r.data),
  similar: (ticketId)  => client.get(`/api/faqs/similar/${ticketId}`).then((r) => r.data.data),
};

export const WebhooksAPI = {
  list:   ()    => client.get('/api/webhooks').then((r) => r.data.data),
  create: (d)   => client.post('/api/webhooks', d).then((r) => r.data.data),
  update: (i,d) => client.put(`/api/webhooks/${i}`, d).then((r) => r.data.data),
  remove: (i)   => client.delete(`/api/webhooks/${i}`).then((r) => r.data),
};

export const AutoTagAPI = {
  list:   ()    => client.get('/api/autotag').then((r) => r.data.data),
  create: (d)   => client.post('/api/autotag', d).then((r) => r.data.data),
  update: (i,d) => client.put(`/api/autotag/${i}`, d).then((r) => r.data.data),
  remove: (i)   => client.delete(`/api/autotag/${i}`).then((r) => r.data),
};

export const MessagesAPI = {
  list: (ticketId) => client.get('/api/messages', { params: { ticketId, limit: 2000, includeInternal: true } }).then((r) => r.data.data),
  createInternal: (ticketId, content) => client.post('/api/messages/internal', { ticketId, content }).then((r) => r.data.data),
};

export const OptionsAPI = {
  list: () => client.get('/api/options').then((r) => r.data.data),
  get: (id) => client.get(`/api/options/${id}`).then((r) => r.data.data),
  create: (data) => client.post('/api/options', data).then((r) => r.data.data),
  update: (id, data) => client.put(`/api/options/${id}`, data).then((r) => r.data.data),
  remove: (id) => client.delete(`/api/options/${id}`).then((r) => r.data),
  toggle: (id) => client.patch(`/api/options/${id}/toggle`).then((r) => r.data.data),
};

export const StaffAPI = {
  list: () => client.get('/api/staff').then((r) => r.data.data),
  add: (data) => client.post('/api/staff', data).then((r) => r.data.data),
  remove: (discordId) => client.delete(`/api/staff/${discordId}`).then((r) => r.data),
  leaderboard: () => client.get('/api/staff/leaderboard').then((r) => r.data.data),
  metrics: (params) => client.get('/api/staff/metrics', { params }).then((r) => r.data.data),
};

export const ConfigAPI = {
  discordResources: () => client.get('/api/config/discord-resources').then((r) => r.data.data),
  get: () => client.get('/api/config').then((r) => r.data.data),
  update: (data) => client.put('/api/config', data).then((r) => r.data.data),
  publishSetup: (data) => client.post('/api/config/setup-message', data).then((r) => r.data.data),
  sendAnnouncement: (data) => client.post('/api/config/announcement', data).then((r) => r.data.data),
  publicConfig: () => client.get('/api/config/public').then((r) => r.data),
};

export const AiProviderAPI = {
  draftTargets: kind => client.get('/api/config/ai-provider/draft-targets', { params: { kind } }).then(r => r.data.data),
  drafts: () => client.get('/api/config/ai-provider/drafts').then(r => r.data.data),
  createDraft: data => client.post('/api/config/ai-provider/drafts', data).then(r => r.data.data),
  readDraft: id => client.get(`/api/config/ai-provider/drafts/${id}`).then(r => r.data.data),
  editDraft: (id, payload, revision) => client.patch(`/api/config/ai-provider/drafts/${id}`, { payload, revision }).then(r => r.data.data),
  approveDraft: (id, revision) => client.post(`/api/config/ai-provider/drafts/${id}/approve`, { confirm: true, revision }).then(r => r.data.data),
  analyzeModeration: targetId => client.post('/api/config/ai-provider/moderation-analysis', { targetId }).then(r => r.data.data),
  status: () => client.get('/api/config/ai-provider').then(r => r.data.data),
  saveKey: (provider, apiKey) => client.put(`/api/config/ai-provider/${provider}/key`, { apiKey }).then(r => r.data.data),
  deleteKey: provider => client.delete(`/api/config/ai-provider/${provider}/key`).then(r => r.data.data),
  test: (provider, data) => client.post(`/api/config/ai-provider/${provider}/test`, data).then(r => r.data.data),
  playground: (provider, data, options = {}) => client.post(`/api/config/ai-provider/${provider}/playground`, data, options).then(r => r.data.data),
  getDiagnostics: () => client.get('/api/config/ai-provider/diagnostics').then(r => r.data.data),
  getTicketDiagnostics: (ticketNum) => client.get(`/api/config/ai-provider/diagnostics/ticket/${ticketNum}`).then(r => r.data.data),
  getDatabaseStats: () => client.get('/api/config/ai-provider/database/stats').then(r => r.data.data),
  getTableData: (tableName, limit = 5) => client.get(`/api/config/ai-provider/database/table/${tableName}`, { params: { limit } }).then(r => r.data.data),
};
export const KnowledgeAPI = {
  list: params => client.get('/api/knowledge', { params }).then(r => r.data.data),
  get: id => client.get(`/api/knowledge/${id}`).then(r => r.data.data),
  update: (id, data) => client.put(`/api/knowledge/${id}`, data).then(r => r.data.data),
};
export const SmartLearnAPI = {
  list: params => client.get('/api/smartlearn/candidates', { params }).then(r => r.data.data),
  get: id => client.get(`/api/smartlearn/candidates/${id}`).then(r => r.data.data),
  overview: () => client.get('/api/smartlearn/overview').then(r => r.data.data),
  review: (id, data) => client.post(`/api/smartlearn/candidates/${id}/review`, data).then(r => r.data.data),
};
export const ModerationAPI = {
  list: params => client.get('/api/moderation/cases', { params }).then(r => r.data.data),
  get: id => client.get(`/api/moderation/cases/${id}`).then(r => r.data.data),
  overview: () => client.get('/api/moderation/overview').then(r => r.data.data),
  review: (id, data) => client.post(`/api/moderation/cases/${id}/review`, data).then(r => r.data.data),
};

export const StatsAPI = {
  overview:      ()       => client.get('/api/stats/overview').then((r) => r.data.data),
  sla:           (params) => client.get('/api/stats/sla', { params }).then((r) => r.data.data),
  chart:         (days=7) => client.get('/api/stats/chart', { params: { days } }).then((r) => r.data.data),
  byOption:      ()       => client.get('/api/stats/by-option').then((r) => r.data.data),
  heatmap:       (days=30)=> client.get('/api/stats/heatmap', { params: { days } }).then((r) => r.data.data),
  topRequesters: (limit=10)=> client.get('/api/stats/top-requesters', { params: { limit } }).then((r) => r.data.data),
  distribution: ()        => client.get('/api/stats/distribution').then((r) => r.data.data),
  tagCloud:     ()        => client.get('/api/stats/tag-cloud').then((r) => r.data.data),
  exportUrl:    (params={})=> '/api/stats/export.csv?' + new URLSearchParams(params).toString(),
};

export const BannersAPI = {
  list: () => client.get('/api/banners').then((r) => r.data.data),
  create: (data) => client.post('/api/banners', data).then((r) => r.data.data),
  remove: (id) => client.delete(`/api/banners/${id}`).then((r) => r.data),
};

export const AuditAPI = {
  list: (params = {}) => client.get('/api/audit', { params }).then((r) => r.data.data),
  getById: (id) => client.get(`/api/audit/${id}`).then((r) => r.data.data),
};

let authCookieQueue = Promise.resolve();
function postAuthCookie(path, body) {
  // Serialize Set-Cookie responses so an old refresh/logout cannot replace a newer login's cookie.
  const request = authCookieQueue.then(() => client.post(path, body));
  authCookieQueue = request.then(() => undefined, () => undefined);
  return request;
}

export const AuthAPI = {
  loginWithCode: (code, state) => postAuthCookie('/api/auth/discord', { code, state }).then((r) => r.data.data),
  localLogin: (username, password) => postAuthCookie('/api/auth/local', { username, password }).then((r) => r.data.data),
  me: () => client.get('/api/auth/me').then((r) => r.data.data),
  refresh: () => postAuthCookie('/api/auth/refresh').then((r) => r.data.data),
  logout: () => postAuthCookie('/api/auth/logout').then((r) => r.data),
  logoutAll: () => postAuthCookie('/api/auth/logout-all').then((r) => r.data),
  sessions: () => client.get('/api/auth/sessions').then((r) => r.data.data),
  revokeSession: (id) => client.delete(`/api/auth/sessions/${encodeURIComponent(id)}`).then((r) => r.data),
};

export const NotificationsAPI = {
  list: (params = {}) => client.get('/api/notifications', { params }).then((r) => r.data.data),
  unreadCount: () => client.get('/api/notifications/unread-count').then((r) => r.data.data.unread),
  markRead: (ids) => client.post('/api/notifications/read', { ids }).then((r) => r.data.data),
  markAllRead: () => client.post('/api/notifications/read-all').then((r) => r.data.data),
  dismiss: (id) => client.delete(`/api/notifications/${encodeURIComponent(id)}`).then((r) => r.data.data),
};

export const SystemAPI = {
  status: () => client.get('/api/system/status').then((r) => r.data.data),
};

export const SecurityAPI = {
  overview: () => client.get('/api/security/overview').then((r) => r.data.data),
  events: (params = {}) => client.get('/api/security/events', { params }).then((r) => r.data.data),
  sessions: () => client.get('/api/security/sessions').then((r) => r.data.data),
  revokeSession: (id) => client.delete(`/api/security/sessions/${encodeURIComponent(id)}`).then((r) => r.data),
};

export const BackupsAPI = {
  overview: () => client.get('/api/backups/overview').then((r) => r.data.data),
  list: (params = {}) => client.get('/api/backups', { params }).then((r) => r.data.data),
  get: (id, params = {}) => client.get(`/api/backups/${encodeURIComponent(id)}`, { params }).then((r) => r.data.data),
  create: (data) => client.post('/api/backups', data, { timeout: 60000 }).then((r) => r.data.data),
  togglePin: (id, pinned) => client.patch(`/api/backups/${encodeURIComponent(id)}/pin`, { pinned }).then((r) => r.data.data),
  remove: (id) => client.delete(`/api/backups/${encodeURIComponent(id)}`).then((r) => r.data),
  restore: (id, data = {}) => client.post(`/api/backups/${encodeURIComponent(id)}/restore`, data, { timeout: 120000 }).then((r) => r.data.data),
  importBackup: (data) => client.post('/api/backups/import', data).then((r) => r.data.data),
  getPolicy: () => client.get('/api/backups/policy').then((r) => r.data.data),
  updatePolicy: (data) => client.put('/api/backups/policy', data).then((r) => r.data.data),
  downloadExport: async (id, format = 'json', token = '') => {
    const res = await fetch(`/api/backups/${encodeURIComponent(id)}/export?format=${encodeURIComponent(format)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error('Không thể tải file sao lưu');
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = format === 'sqlite' ? `skynet-sqlite-${id}.db` : `skynet-backup-${id}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
};

// Danh sách trả về { items, pagination } để view tự phân trang.
const paged = (r) => ({ items: r.data.data, pagination: r.data.pagination });
const seg = (value) => encodeURIComponent(value);

export const ChatLevelsAPI = {
  overview: () => client.get('/api/chat-levels/overview').then((r) => r.data.data),
  leaderboard: (params = {}, options = {}) => client.get('/api/chat-levels/leaderboard', { params: { resolve: 1, ...params }, ...options }).then((r) => r.data.data),
  setupStatus: () => client.get('/api/chat-levels/setup-status').then((r) => r.data.data),
  grants: (params = {}, options = {}) => client.get('/api/chat-levels/grants', { params, ...options }).then((r) => r.data.data),
  retryGrant: (id) => client.post(`/api/chat-levels/grants/${seg(id)}/retry`).then((r) => r.data),
};

export const MeetingsAPI = {
  list: (params = {}, options = {}) => client.get('/api/meetings', { params, ...options }).then(paged),
  get: (id) => client.get(`/api/meetings/${seg(id)}`).then((r) => r.data.data),
  create: (data) => client.post('/api/meetings', data).then((r) => r.data.data),
  update: (id, data) => client.put(`/api/meetings/${seg(id)}`, data).then((r) => r.data.data),
  remove: (id) => client.delete(`/api/meetings/${seg(id)}`).then((r) => r.data),
  updateAttendee: (id, discordId, data) => client.patch(`/api/meetings/${seg(id)}/attendees/${seg(discordId)}`, data).then((r) => r.data.data),
  summarizeAi: (id) => client.post(`/api/meetings/${seg(id)}/summarize-ai`, {}, { timeout: 60000 }).then((r) => r.data.data),
  endSession: (id) => client.post(`/api/meetings/${seg(id)}/end-session`, {}, { timeout: 60000 }).then((r) => r.data.data),
  cancel: (id, data = {}) => client.post(`/api/meetings/${seg(id)}/cancel`, data).then((r) => r.data.data),
  penaltyStats: (params = {}) => client.get('/api/meetings/stats/penalties', { params }).then((r) => r.data.data),
};

export const ChangelogsAPI = {
  list: (params = {}, options = {}) => client.get('/api/changelogs', { params, ...options }).then(paged),
  get: (id) => client.get(`/api/changelogs/${seg(id)}`).then((r) => r.data.data),
  create: (data) => client.post('/api/changelogs', data).then((r) => r.data.data),
  update: (id, data) => client.put(`/api/changelogs/${seg(id)}`, data).then((r) => r.data.data),
  remove: (id) => client.delete(`/api/changelogs/${seg(id)}`).then((r) => r.data),
  publish: (id, data = {}) => client.post(`/api/changelogs/${seg(id)}/publish`, data).then((r) => r.data.data),
  aiRefine: (id, data = {}) => client.post(`/api/changelogs/${seg(id)}/ai-refine`, data, { timeout: 60000 }).then((r) => r.data.data),
  aiSummary: (data = {}) => client.post('/api/changelogs/ai-summary', data, { timeout: 60000 }).then((r) => r.data.data),
  broadcast: (data = {}) => client.post('/api/changelogs/broadcast', data, { timeout: 60000 }).then((r) => r.data),
  recordClusterUpdate: (data = {}) => client.post('/api/changelogs/bot/record', data).then((r) => r.data),
  getSchedule: () => client.get('/api/changelogs/schedule/config').then((r) => r.data.data),
  updateSchedule: (data) => client.put('/api/changelogs/schedule/config', data).then((r) => r.data.data),
  remindNow: (data = {}) => client.post('/api/changelogs/schedule/remind-now', data).then((r) => r.data),
};

export const CommunityAPI = {
  overview: () => client.get('/api/community/overview').then((r) => r.data.data),
  listSuggestions: (params = {}, options = {}) => client.get('/api/community/suggestions', { params, ...options }).then(paged),
  createSuggestion: (data) => client.post('/api/community/suggestions', data).then((r) => r.data.data),
  voteSuggestion: (id, voteType) => client.post(`/api/community/suggestions/${seg(id)}/vote`, { voteType }).then((r) => r.data),
  reviewSuggestion: (id, data) => client.post(`/api/community/suggestions/${seg(id)}/review`, data).then((r) => r.data),
  removeSuggestion: (id) => client.delete(`/api/community/suggestions/${seg(id)}`).then((r) => r.data),
  publishSuggestionPanel: (data) => client.post('/api/community/suggestions/publish-panel', data).then((r) => r.data),
  listGiftcodes: (params = {}) => client.get('/api/community/giftcodes', { params }).then((r) => r.data.data),
  createGiftcode: (data) => client.post('/api/community/giftcodes', data).then((r) => r.data.data),
  updateGiftcode: (id, data) => client.patch(`/api/community/giftcodes/${seg(id)}`, data).then((r) => r.data.data),
  broadcastGiftcode: (id, data) => client.post(`/api/community/giftcodes/${seg(id)}/broadcast`, data).then((r) => r.data),
  redeemGiftcode: (data) => client.post('/api/community/giftcodes/redeem', data).then((r) => r.data),
  removeGiftcode: (id) => client.delete(`/api/community/giftcodes/${seg(id)}`).then((r) => r.data),
  listGiveaways: (params = {}) => client.get('/api/community/giveaways', { params }).then((r) => r.data.data),
  createGiveaway: (data) => client.post('/api/community/giveaways', data).then((r) => r.data.data),
  enterGiveaway: (id, data = {}) => client.post(`/api/community/giveaways/${seg(id)}/enter`, data).then((r) => r.data),
  drawGiveaway: (id) => client.post(`/api/community/giveaways/${seg(id)}/draw`, {}).then((r) => r.data.data),
  rerollGiveaway: (id, count = 1) => client.post(`/api/community/giveaways/${seg(id)}/reroll`, { count }).then((r) => r.data),
  removeGiveaway: (id) => client.delete(`/api/community/giveaways/${seg(id)}`).then((r) => r.data),
  listModBlacklist: (params = {}) => client.get('/api/community/mod-blacklist', { params }).then((r) => r.data.data),
  lookupModBlacklist: (data = {}) => client.post('/api/community/mod-blacklist/lookup', data).then((r) => r.data.data),
  saveModBlacklistEntry: (data) => client.post('/api/community/mod-blacklist/entries', data).then((r) => r.data),
  updateModBlacklistEntry: (id, data) => client.patch(`/api/community/mod-blacklist/entries/${seg(id)}`, data).then((r) => r.data),
  removeModBlacklistEntry: (id) => client.delete(`/api/community/mod-blacklist/entries/${seg(id)}`).then((r) => r.data),
  resetModBlacklistDefaults: () => client.post('/api/community/mod-blacklist/reset-defaults', {}).then((r) => r.data),
  updateModBlacklistPanel: (data) => client.put('/api/community/mod-blacklist/panel', data).then((r) => r.data),
  publishModBlacklistPanel: (data) => client.post('/api/community/mod-blacklist/publish', data).then((r) => r.data),
};

