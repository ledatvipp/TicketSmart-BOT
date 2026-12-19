<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { CommunityAPI, ConfigAPI } from '../api/endpoints';
import { useAuth } from '../stores/auth';
import { useToast } from '../stores/toast';
import { errorMessage } from '../composables/useAsync';
import { formatDateTime } from '../utils/format';
import { on } from '../socket';
import StatCard from '../components/StatCard.vue';
import StButton from '../components/StButton.vue';
import Tabs from '../components/Tabs.vue';
import Modal from '../components/Modal.vue';
import EmptyState from '../components/EmptyState.vue';
import PaginationBar from '../components/PaginationBar.vue';

const auth = useAuth();
const toast = useToast();

const MAIN_TABS = [
  { value: 'modblacklist', label: '🛡️ Mod Cấm & Tra Cứu (Components V2)', icon: 'shield' },
  { value: 'giveaways', label: '🎉 Giveaway Quay Thưởng (Auto-Draw & Reroll)', icon: 'celebration' },
  { value: 'suggestions', label: '💡 Góp Ý & Báo Lỗi (Vote & Thưởng EXP)', icon: 'forum' },
  { value: 'giftcodes', label: '🎁 Trung Tâm Giftcode & Drop Code', icon: 'redeem' },
];

const CLUSTER_PRESETS = ['Toàn Server', 'Skyblock', 'Survival', 'OneBlock', 'BoxPvP', 'Lobby'];

const DURATION_PRESETS = [
  { label: '15 Phút', minutes: 15 },
  { label: '1 Giờ', minutes: 60 },
  { label: '6 Giờ', minutes: 360 },
  { label: '12 Giờ', minutes: 720 },
  { label: '1 Ngày', minutes: 1440 },
  { label: '3 Ngày', minutes: 4320 },
  { label: '7 Ngày', minutes: 10080 },
];

const TYPE_META = {
  SUGGESTION: { label: '💡 Góp ý tính năng', badge: 'badge-brand' },
  BUG_REPORT: { label: '🐛 Báo lỗi (Bug)', badge: 'badge-red' },
  BALANCE: { label: '⚖️ Cân bằng Game', badge: 'badge-amber' },
};

const STATUS_META = {
  PENDING: { label: '⏳ Đang bình chọn', badge: 'badge-gray' },
  APPROVED: { label: '✅ Đã duyệt', badge: 'badge-green' },
  IMPLEMENTED: { label: '🚀 Đã triển khai', badge: 'badge-brand' },
  REJECTED: { label: '❌ Từ chối', badge: 'badge-red' },
};

const activeTab = ref('modblacklist');
const loading = ref(false);
const discordChannels = ref([]);
const discordRoles = ref([]);

const overview = reactive({
  suggestions: { total: 0, pending: 0, approved: 0, bugReports: 0 },
  giftcodes: { total: 0, active: 0, totalRedemptions: 0 },
  giveaways: { total: 0, active: 0, totalEntries: 0 },
  modBlacklist: { total: 59, banned: 51, conditional: 4, allowed: 4 },
});

// ========================
// TAB 0: MOD BLACKLIST & TRA CỨU (COMPONENTS V2)
// ========================
const modEntries = ref([]);
const modStats = reactive({
  total: 0,
  banned: 0,
  bannedClients: 0,
  bannedModules: 0,
  conditional: 0,
  allowed: 0,
});
const modPanel = reactive({
  brandTitle: '🛡️ IS7MC.NET • MOD BLACKLIST',
  headerSubtitle: 'DANH SÁCH MOD / CLIENT',
  policyBanSummary: 'Ban 1–3 ngày tùy trường hợp và bằng chứng.',
  policyNote: 'Không tự động ban; nếu tên mod chưa có, hỏi Staff.',
  footerBrand: 'IS7MC.NET',
  accentColor: 5793266,
  rulesContent: '',
  discordChannelId: '1400717792621232188',
  discordMessageId: '',
});
const modPublishChannelId = ref('1400717792621232188');
const publishingModPanel = ref(false);
const savingModPanel = ref(false);
const savingModEntry = ref(false);
const resettingMods = ref(false);
const modSearchQuery = ref('');
const modFilterStatus = ref('');
const modFilterCategory = ref('');

const modEntryForm = reactive({
  id: '',
  name: '',
  aliases: '',
  category: 'HACK_CLIENT',
  status: 'BANNED',
  reason: 'Client hỗ trợ các module cheat; không cho phép sử dụng trên server.',
  punishment: 'Ban 1–3 ngày tùy bằng chứng và mức độ.',
});

const modLookupInput = ref('Meteor Client');
const modLookupResult = ref(null);
const lookingUpMod = ref(false);

// ========================
// TAB 1: GIVEAWAYS STATE
// ========================
const giveaways = ref([]);
const creatingGiveaway = ref(false);
const busyGiveawayId = ref('');
const selectedGiveawayEntries = ref(null);
const giveawayEntriesModalOpen = ref(false);

const giveawayForm = reactive({
  title: '',
  description: '',
  cluster: 'Toàn Server',
  winnerCount: 1,
  durationMinutes: 1440,
  rewardExperience: 200,
  rewardSpins: 1,
  minChatLevel: 0,
  requiredRoleId: '',
  bannerUrl: '',
  discordChannelId: '',
  mentionText: '',
});

// ========================
// TAB 2: SUGGESTIONS STATE
// ========================
const suggestions = ref([]);
const suggestionPagination = ref({ page: 1, limit: 15, total: 0, totalPages: 1 });
const suggestionFilters = reactive({
  type: 'ALL',
  status: 'ALL',
  cluster: 'ALL',
  sort: 'votes',
  search: '',
});

const panelForm = reactive({
  discordChannelId: '',
  cluster: 'Toàn Server',
  rewardHint: '+100 ~ 500 EXP & Quà In-game',
});
const publishingPanel = ref(false);

const createModalOpen = ref(false);
const creatingSuggestion = ref(false);
const newSuggestionForm = reactive({
  type: 'SUGGESTION',
  cluster: 'Toàn Server',
  minecraftName: '',
  title: '',
  content: '',
  discordChannelId: '',
});

const reviewModalOpen = ref(false);
const reviewingSuggestion = ref(false);
const activeSuggestion = ref(null);
const reviewForm = reactive({
  status: 'APPROVED',
  rewardExperience: 200,
  rewardSpins: 1,
  rewardNote: '',
  adminNote: '',
});

// ========================
// TAB 3: GIFTCODES STATE
// ========================
const giftcodes = ref([]);
const creatingGiftcode = ref(false);
const broadcastingCodeId = ref('');
const selectedRedemptionsCode = ref(null);
const redemptionsModalOpen = ref(false);

const giftForm = reactive({
  code: '',
  title: '',
  description: '',
  cluster: 'Toàn Server',
  maxUses: 50,
  rewardExperience: 150,
  rewardSpins: 1,
  rewardCommand: '',
  minChatLevel: 0,
  expiresAt: '',
  discordChannelId: '',
  mentionText: '',
});

const canManage = computed(() => auth.isAdmin);

function parseWinnerNames(gw) {
  try {
    const arr = JSON.parse(gw.winnerNames || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function generateRandomCode() {
  const prefixes = ['SKYBLOCK', 'SURVIVAL', 'VIP', 'EVENT', 'UPDATE'];
  const prefix = prefixes[Math.floor(Math.random() * prefixes.length)];
  const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
  giftForm.code = `${prefix}-${rand}`;
}

async function loadDiscordResources() {
  try {
    const res = await ConfigAPI.discordResources();
    const list = Array.isArray(res?.channels) ? res.channels : [];
    discordChannels.value = list.filter((c) => c.type === 0 || c.type === 5 || c.type === undefined);
    discordRoles.value = Array.isArray(res?.roles) ? res.roles : [];
    if (discordChannels.value.length) {
      const firstId = discordChannels.value[0].id;
      if (!panelForm.discordChannelId) panelForm.discordChannelId = firstId;
      if (!giftForm.discordChannelId) giftForm.discordChannelId = firstId;
      if (!giveawayForm.discordChannelId) giveawayForm.discordChannelId = firstId;
      if (!modPublishChannelId.value) modPublishChannelId.value = firstId;
    }
  } catch {}
}

async function loadOverview() {
  try {
    const data = await CommunityAPI.overview();
    if (data?.suggestions) Object.assign(overview.suggestions, data.suggestions);
    if (data?.giftcodes) Object.assign(overview.giftcodes, data.giftcodes);
    if (data?.giveaways) Object.assign(overview.giveaways, data.giveaways);
    if (data?.modBlacklist) Object.assign(overview.modBlacklist, data.modBlacklist);
  } catch {}
}

async function loadModBlacklist() {
  try {
    const data = await CommunityAPI.listModBlacklist();
    modEntries.value = Array.isArray(data?.entries) ? data.entries : [];
    if (data?.stats) Object.assign(modStats, data.stats);
    if (data?.panel) {
      Object.assign(modPanel, data.panel);
      if (data.panel.discordChannelId) {
        modPublishChannelId.value = data.panel.discordChannelId;
      }
    }
    if (!modLookupResult.value && modLookupInput.value) {
      await handleTestModLookup();
    }
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể tải danh sách Mod Blacklist'));
  }
}

const filteredModEntries = computed(() => {
  const q = modSearchQuery.value.trim().toLowerCase();
  return modEntries.value.filter((item) => {
    if (modFilterStatus.value && item.status !== modFilterStatus.value) return false;
    if (modFilterCategory.value && item.category !== modFilterCategory.value) return false;
    if (q) {
      const inName = String(item.name || '').toLowerCase().includes(q);
      const inAliases = String(item.aliases || '').toLowerCase().includes(q);
      const inReason = String(item.reason || '').toLowerCase().includes(q);
      if (!inName && !inAliases && !inReason) return false;
    }
    return true;
  });
});

const groupedModPreview = computed(() => {
  const sorted = [...modEntries.value].sort((a, b) =>
    String(a.name).localeCompare(String(b.name), 'vi', { sensitivity: 'base' })
  );
  return {
    bannedClients: sorted.filter((e) => e.status === 'BANNED' && e.category === 'HACK_CLIENT'),
    bannedModules: sorted.filter((e) => e.status === 'BANNED' && e.category === 'HACK_MODULE'),
    bannedMods: sorted.filter((e) => e.status === 'BANNED' && e.category === 'MOD'),
    conditional: sorted.filter((e) => e.status === 'CONDITIONAL'),
    allowed: sorted.filter((e) => e.status === 'ALLOWED'),
  };
});

async function handleTestModLookup(customQuery = '') {
  const query = String(customQuery || modLookupInput.value || '').trim();
  if (!query) return;
  modLookupInput.value = query;
  lookingUpMod.value = true;
  try {
    const res = await CommunityAPI.lookupModBlacklist({ query });
    modLookupResult.value = res;
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể tra cứu Mod'));
  } finally {
    lookingUpMod.value = false;
  }
}

function selectModForEdit(item) {
  modEntryForm.id = item.id;
  modEntryForm.name = item.name;
  modEntryForm.aliases = item.aliases || '';
  modEntryForm.category = item.category || 'HACK_CLIENT';
  modEntryForm.status = item.status || 'BANNED';
  modEntryForm.reason = item.reason || '';
  modEntryForm.punishment = item.punishment || 'Ban 1–3 ngày tùy bằng chứng và mức độ.';
}

function resetModEntryForm() {
  modEntryForm.id = '';
  modEntryForm.name = '';
  modEntryForm.aliases = '';
  modEntryForm.category = 'HACK_CLIENT';
  modEntryForm.status = 'BANNED';
  modEntryForm.reason = 'Client hỗ trợ các module cheat; không cho phép sử dụng trên server.';
  modEntryForm.punishment = 'Ban 1–3 ngày tùy bằng chứng và mức độ.';
}

async function handleSaveModEntry() {
  if (!modEntryForm.name.trim()) {
    toast.error('Vui lòng nhập tên Mod hoặc Client');
    return;
  }
  savingModEntry.value = true;
  try {
    const payload = {
      name: modEntryForm.name.trim(),
      aliases: modEntryForm.aliases.trim(),
      category: modEntryForm.category,
      status: modEntryForm.status,
      reason: modEntryForm.reason.trim(),
      punishment: modEntryForm.punishment.trim(),
    };
    if (modEntryForm.id) {
      await CommunityAPI.updateModBlacklistEntry(modEntryForm.id, payload);
      toast.success(`Đã cập nhật "${payload.name}" và đồng bộ bảng Discord!`);
    } else {
      await CommunityAPI.saveModBlacklistEntry(payload);
      toast.success(`Đã thêm "${payload.name}" vào danh sách Mod và đồng bộ Discord!`);
    }
    resetModEntryForm();
    await Promise.all([loadModBlacklist(), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể lưu mục Mod/Client'));
  } finally {
    savingModEntry.value = false;
  }
}

async function handleDeleteModEntry(item) {
  if (!confirm(`Xóa "${item.name}" khỏi danh sách Mod?`)) return;
  try {
    await CommunityAPI.removeModBlacklistEntry(item.id);
    toast.success(`Đã xóa "${item.name}"`);
    await Promise.all([loadModBlacklist(), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể xóa mục Mod'));
  }
}

async function handleResetDefaultMods() {
  if (!confirm('Khôi phục toàn bộ 59 Mod/Client tiêu chuẩn (Hack clients, Module hack, Có điều kiện, Cho phép)?')) return;
  resettingMods.value = true;
  try {
    const res = await CommunityAPI.resetModBlacklistDefaults();
    toast.success(res?.message || 'Đã khôi phục 59 Mod/Client tiêu chuẩn!');
    await Promise.all([loadModBlacklist(), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể khôi phục danh sách mặc định'));
  } finally {
    resettingMods.value = false;
  }
}

async function handleSaveModPanelConfig() {
  savingModPanel.value = true;
  try {
    await CommunityAPI.updateModBlacklistPanel({
      brandTitle: modPanel.brandTitle,
      headerSubtitle: modPanel.headerSubtitle,
      policyBanSummary: modPanel.policyBanSummary,
      policyNote: modPanel.policyNote,
      footerBrand: modPanel.footerBrand,
      accentColor: modPanel.accentColor,
      rulesContent: modPanel.rulesContent,
    });
    toast.success('Đã lưu cấu hình tiêu đề & quy định Mod Blacklist (đã tự động cập nhật bảng trên Discord nếu đã đăng)!');
    await loadModBlacklist();
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể lưu cấu hình bảng Mod'));
  } finally {
    savingModPanel.value = false;
  }
}

async function handlePublishModPanel() {
  if (!modPublishChannelId.value.trim()) {
    toast.error('Vui lòng chọn hoặc nhập ID kênh Discord');
    return;
  }
  publishingModPanel.value = true;
  try {
    const res = await CommunityAPI.publishModBlacklistPanel({
      channelId: modPublishChannelId.value.trim(),
    });
    toast.success(res?.message || 'Đã đăng bảng Mod Blacklist (Components V2 nút liền khung) lên kênh Discord!');
    await loadModBlacklist();
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể đăng bảng Mod Blacklist lên Discord'));
  } finally {
    publishingModPanel.value = false;
  }
}

async function loadGiveaways() {
  loading.value = true;
  try {
    giveaways.value = (await CommunityAPI.listGiveaways()) || [];
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể tải danh sách Giveaway'));
  } finally {
    loading.value = false;
  }
}

async function loadSuggestions(page = 1) {
  loading.value = true;
  try {
    const res = await CommunityAPI.listSuggestions({
      page,
      limit: suggestionPagination.value.limit,
      type: suggestionFilters.type,
      status: suggestionFilters.status,
      cluster: suggestionFilters.cluster,
      sort: suggestionFilters.sort,
      search: suggestionFilters.search.trim() || undefined,
    });
    suggestions.value = res.items || [];
    if (res.pagination) suggestionPagination.value = res.pagination;
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể tải danh sách góp ý'));
  } finally {
    loading.value = false;
  }
}

async function loadGiftcodes() {
  loading.value = true;
  try {
    giftcodes.value = (await CommunityAPI.listGiftcodes()) || [];
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể tải danh sách Giftcode'));
  } finally {
    loading.value = false;
  }
}

// ========================
// GIVEAWAY HANDLERS
// ========================
async function handleCreateGiveaway() {
  if (!giveawayForm.title.trim()) {
    toast.error('Vui lòng nhập tên phần thưởng (Prize) cho Giveaway');
    return;
  }
  creatingGiveaway.value = true;
  try {
    const created = await CommunityAPI.createGiveaway({
      title: giveawayForm.title.trim(),
      description: giveawayForm.description.trim() || null,
      cluster: giveawayForm.cluster,
      winnerCount: Math.max(1, Number(giveawayForm.winnerCount) || 1),
      durationMinutes: Math.max(1, Number(giveawayForm.durationMinutes) || 60),
      rewardExperience: Math.max(0, Number(giveawayForm.rewardExperience) || 0),
      rewardSpins: Math.max(0, Number(giveawayForm.rewardSpins) || 0),
      minChatLevel: Math.max(0, Number(giveawayForm.minChatLevel) || 0),
      requiredRoleId: giveawayForm.requiredRoleId || null,
      bannerUrl: giveawayForm.bannerUrl.trim() || null,
      discordChannelId: giveawayForm.discordChannelId.trim() || null,
      mentionText: giveawayForm.mentionText.trim(),
    });
    toast.success(
      giveawayForm.discordChannelId
        ? `🎉 Đã khởi tạo và đăng Giveaway "${created.title}" lên kênh Discord!`
        : `🎉 Đã tạo sự kiện Giveaway "${created.title}" thành công!`
    );
    giveawayForm.title = '';
    giveawayForm.description = '';
    await Promise.all([loadGiveaways(), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể tạo Giveaway'));
  } finally {
    creatingGiveaway.value = false;
  }
}

async function handleDrawGiveawayNow(gw) {
  if (!confirm(`Kết thúc sớm và quay số trao giải ngay cho Giveaway "${gw.title}"?`)) return;
  busyGiveawayId.value = gw.id;
  try {
    await CommunityAPI.drawGiveaway(gw.id);
    toast.success(`🎊 Đã quay thưởng và công bố kết quả cho "${gw.title}"!`);
    await Promise.all([loadGiveaways(), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể quay thưởng lúc này'));
  } finally {
    busyGiveawayId.value = '';
  }
}

async function handleRerollGiveaway(gw) {
  busyGiveawayId.value = gw.id;
  try {
    const res = await CommunityAPI.rerollGiveaway(gw.id, 1);
    const names = (res?.newWinners || []).map((w) => w.userName).join(', ');
    toast.success(names ? `🎲 Đã Reroll! Người trúng giải mới: ${names}` : '🎲 Đã Reroll người trúng giải mới!');
    await loadGiveaways();
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể Reroll (cần ít nhất 1 người tham gia)'));
  } finally {
    busyGiveawayId.value = '';
  }
}

async function handleDeleteGiveaway(gw) {
  if (!confirm(`Xóa sự kiện Giveaway "${gw.title}"?`)) return;
  try {
    await CommunityAPI.removeGiveaway(gw.id);
    toast.success('Đã xóa sự kiện Giveaway');
    await Promise.all([loadGiveaways(), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể xóa Giveaway'));
  }
}

function openGiveawayEntriesModal(gw) {
  selectedGiveawayEntries.value = gw;
  giveawayEntriesModalOpen.value = true;
}

// ========================
// SUGGESTION HANDLERS
// ========================
async function handlePublishSuggestionPanel() {
  if (!panelForm.discordChannelId.trim()) {
    toast.error('Vui lòng chọn hoặc nhập Kênh Discord để đăng bảng góp ý');
    return;
  }
  publishingPanel.value = true;
  try {
    await CommunityAPI.publishSuggestionPanel({
      discordChannelId: panelForm.discordChannelId.trim(),
      cluster: panelForm.cluster,
      rewardHint: panelForm.rewardHint,
    });
    toast.success('Đã đăng Bảng Góp Ý & Báo Lỗi lên kênh Discord thành công!');
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể đăng bảng góp ý lên Discord'));
  } finally {
    publishingPanel.value = false;
  }
}

async function handleCreateSuggestion() {
  if (!newSuggestionForm.title.trim() || !newSuggestionForm.content.trim()) {
    toast.error('Vui lòng nhập đầy đủ tiêu đề và nội dung');
    return;
  }
  creatingSuggestion.value = true;
  try {
    await CommunityAPI.createSuggestion({
      type: newSuggestionForm.type,
      cluster: newSuggestionForm.cluster,
      minecraftName: newSuggestionForm.minecraftName.trim() || null,
      title: newSuggestionForm.title.trim(),
      content: newSuggestionForm.content.trim(),
      discordChannelId: newSuggestionForm.discordChannelId.trim() || null,
    });
    toast.success('Đã tạo và đăng bài góp ý thành công!');
    createModalOpen.value = false;
    newSuggestionForm.title = '';
    newSuggestionForm.content = '';
    await Promise.all([loadSuggestions(1), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể tạo góp ý'));
  } finally {
    creatingSuggestion.value = false;
  }
}

async function handleVote(item, voteType) {
  try {
    const res = await CommunityAPI.voteSuggestion(item.id, voteType);
    if (res?.data) {
      const idx = suggestions.value.findIndex((s) => s.id === item.id);
      if (idx !== -1) suggestions.value[idx] = res.data;
    }
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể bình chọn'));
  }
}

function openReviewModal(item) {
  activeSuggestion.value = item;
  reviewForm.status = item.status === 'PENDING' ? 'APPROVED' : item.status;
  reviewForm.rewardExperience = item.rewardExperience > 0 ? item.rewardExperience : 200;
  reviewForm.rewardSpins = item.rewardSpins > 0 ? item.rewardSpins : 1;
  reviewForm.rewardNote = item.rewardNote || '';
  reviewForm.adminNote = item.adminNote || '';
  reviewModalOpen.value = true;
}

async function handleSaveReview() {
  if (!activeSuggestion.value) return;
  reviewingSuggestion.value = true;
  try {
    const res = await CommunityAPI.reviewSuggestion(activeSuggestion.value.id, {
      status: reviewForm.status,
      rewardExperience: Number(reviewForm.rewardExperience) || 0,
      rewardSpins: Number(reviewForm.rewardSpins) || 0,
      rewardNote: reviewForm.rewardNote.trim(),
      adminNote: reviewForm.adminNote.trim(),
    });
    const expAwarded = res?.expAwarded || 0;
    toast.success(
      expAwarded > 0
        ? `Đã duyệt và tự động cộng +${expAwarded} EXP cho ${activeSuggestion.value.authorName}!`
        : 'Đã cập nhật kết quả duyệt góp ý!'
    );
    reviewModalOpen.value = false;
    await Promise.all([loadSuggestions(suggestionPagination.value.page), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể lưu kết quả duyệt'));
  } finally {
    reviewingSuggestion.value = false;
  }
}

async function handleDeleteSuggestion(item) {
  if (!confirm(`Xóa góp ý "${item.title}"?`)) return;
  try {
    await CommunityAPI.removeSuggestion(item.id);
    toast.success('Đã xóa mục góp ý');
    await Promise.all([loadSuggestions(suggestionPagination.value.page), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể xóa góp ý'));
  }
}

// ========================
// GIFTCODE HANDLERS
// ========================
async function handleCreateAndDropGiftcode() {
  if (!giftForm.code.trim()) generateRandomCode();
  if (!giftForm.title.trim()) {
    giftForm.title = `Sự kiện Drop Code ${giftForm.code}`;
  }
  creatingGiftcode.value = true;
  try {
    const created = await CommunityAPI.createGiftcode({
      code: giftForm.code.trim().toUpperCase(),
      title: giftForm.title.trim(),
      description: giftForm.description.trim() || null,
      cluster: giftForm.cluster,
      maxUses: Number(giftForm.maxUses) || 50,
      rewardExperience: Number(giftForm.rewardExperience) || 0,
      rewardSpins: Number(giftForm.rewardSpins) || 0,
      rewardCommand: giftForm.rewardCommand.trim() || null,
      minChatLevel: Number(giftForm.minChatLevel) || 0,
      expiresAt: giftForm.expiresAt ? new Date(giftForm.expiresAt).toISOString() : null,
      discordChannelId: giftForm.discordChannelId.trim() || null,
      mentionText: giftForm.mentionText.trim(),
    });
    toast.success(
      giftForm.discordChannelId
        ? `Đã tạo mã ${created.code} và Drop Embed lên kênh Discord!`
        : `Đã tạo mã Giftcode ${created.code} thành công!`
    );
    generateRandomCode();
    giftForm.title = '';
    giftForm.description = '';
    await Promise.all([loadGiftcodes(), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể tạo Giftcode'));
  } finally {
    creatingGiftcode.value = false;
  }
}

async function handleToggleGiftcodeStatus(gc) {
  const nextStatus = gc.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
  try {
    await CommunityAPI.updateGiftcode(gc.id, { status: nextStatus });
    toast.success(nextStatus === 'ACTIVE' ? `Đã kích hoạt lại mã ${gc.code}` : `Đã tạm dừng mã ${gc.code}`);
    await Promise.all([loadGiftcodes(), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể đổi trạng thái Giftcode'));
  }
}

async function handleBroadcastGiftcodeAgain(gc) {
  const channelId = gc.discordChannelId || giftForm.discordChannelId;
  if (!channelId) {
    toast.error('Hãy chọn kênh Discord ở khung bên trên trước khi Drop lại mã');
    return;
  }
  broadcastingCodeId.value = gc.id;
  try {
    await CommunityAPI.broadcastGiftcode(gc.id, {
      discordChannelId: channelId,
      mentionText: giftForm.mentionText.trim(),
    });
    toast.success(`Đã Drop lại mã ${gc.code} lên kênh Discord!`);
    await loadGiftcodes();
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể Drop mã lên Discord'));
  } finally {
    broadcastingCodeId.value = '';
  }
}

async function handleDeleteGiftcode(gc) {
  if (!confirm(`Xóa mã Giftcode "${gc.code}" và lịch sử nhập của mã này?`)) return;
  try {
    await CommunityAPI.removeGiftcode(gc.id);
    toast.success(`Đã xóa mã ${gc.code}`);
    await Promise.all([loadGiftcodes(), loadOverview()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể xóa Giftcode'));
  }
}

function openRedemptionsModal(gc) {
  selectedRedemptionsCode.value = gc;
  redemptionsModalOpen.value = true;
}

const unsubscribers = [];
onMounted(async () => {
  generateRandomCode();
  await Promise.all([
    loadOverview(),
    loadModBlacklist(),
    loadGiveaways(),
    loadSuggestions(1),
    loadGiftcodes(),
    loadDiscordResources(),
  ]);

  unsubscribers.push(
    on('modblacklist:updated', () => {
      loadModBlacklist();
      loadOverview();
    }),
    on('modblacklist:deleted', () => {
      loadModBlacklist();
      loadOverview();
    }),
    on('modblacklist:published', () => {
      loadModBlacklist();
    }),
    on('giveaway:created', () => {
      loadGiveaways();
      loadOverview();
    }),
    on('giveaway:updated', () => {
      loadGiveaways();
      loadOverview();
    }),
    on('suggestion:created', () => {
      loadSuggestions(suggestionPagination.value.page);
      loadOverview();
    }),
    on('suggestion:updated', () => {
      loadSuggestions(suggestionPagination.value.page);
      loadOverview();
    }),
    on('giftcode:created', () => {
      loadGiftcodes();
      loadOverview();
    }),
    on('giftcode:redeemed', () => {
      loadGiftcodes();
      loadOverview();
    })
  );
});

onBeforeUnmount(() => {
  while (unsubscribers.length) {
    const off = unsubscribers.pop();
    if (typeof off === 'function') off();
  }
});
</script>

<template>
  <div class="ops-page page-stack">
    <div class="page-header">
      <div>
        <h1 class="page-title">Trung tâm Giveaway, Góp ý & Giftcode Cộng đồng</h1>
        <p class="page-sub">Tổ chức Giveaway quay thưởng tự động (1-Click 🎉, Reroll, Đếm ngược), Diễn đàn Góp ý / Báo lỗi & Phát sóng Giftcode.</p>
      </div>
      <div class="flex gap-2">
        <StButton v-if="activeTab === 'suggestions'" variant="primary" @click="createModalOpen = true">
          <span class="material-symbols-outlined symbol-sm">add_comment</span>
          Tạo Góp Ý / Báo Lỗi
        </StButton>
      </div>
    </div>

    <!-- STAT CARDS -->
    <div class="grid-4">
      <StatCard
        label="Giveaway Đang Mở"
        :value="overview.giveaways.active"
        icon="celebration"
        tone="brand"
        :hint="`${overview.giveaways.totalEntries} lượt bấm 🎉 tham gia`"
      />
      <StatCard
        label="Tổng Góp Ý & Báo Lỗi"
        :value="overview.suggestions.total"
        icon="forum"
        :hint="`${overview.suggestions.pending} mục đang chờ duyệt`"
      />
      <StatCard
        label="Đã Duyệt & Thưởng"
        :value="overview.suggestions.approved"
        icon="verified"
        tone="ok"
        hint="Tự động cộng EXP & thông báo DM"
      />
      <StatCard
        label="Lượt Nhập Giftcode"
        :value="overview.giftcodes.totalRedemptions"
        icon="redeem"
        tone="warn"
        :hint="`${overview.giftcodes.active} mã đang hoạt động`"
      />
    </div>

    <Tabs v-model="activeTab" :tabs="MAIN_TABS" />

    <!-- =================================================================== -->
    <!-- TAB 0: MOD CẤM & TRA CỨU MOD (DISCORD COMPONENTS V2 NÚT LIỀN KHUNG) -->
    <!-- =================================================================== -->
    <template v-if="activeTab === 'modblacklist'">
      <section v-if="canManage" class="card panel-publish-box">
        <div class="flex justify-between" style="align-items: center; flex-wrap: wrap; gap: 10px;">
          <div>
            <strong>🛡️ Đăng / Đồng bộ Bảng Mod Blacklist & Tra Cứu Mod (Components V2 — Button liền trong khung)</strong>
            <p class="muted text-xs" style="margin: 2px 0 0;">
              Sử dụng chuẩn <strong>Discord Components V2 (Container type 17)</strong> giống JDA mới: các nút <code>🔎 Tra cứu Mod</code>, <code>📖 Quy định</code> nằm gọn liền bên trong khung viền thẻ. Mọi chỉnh sửa danh sách Mod sẽ tự động đồng bộ lên tin nhắn Discord đã đăng!
            </p>
          </div>
          <span class="chip">⚡ Lệnh Discord: <code>/mod check</code> · <code>/mod panel</code> · <code>/mod add</code></span>
        </div>

        <div class="pp-controls">
          <div class="form-row" style="flex: 2; min-width: 240px;">
            <label>Channel ID hoặc Thread ID hiển thị bảng Mod Blacklist *</label>
            <input
              v-model="modPublishChannelId"
              placeholder="Nhập Thread ID hoặc Channel ID (VD: 1400717792621232188)"
            />
          </div>
          <div v-if="discordChannels.length" class="form-row" style="flex: 1; min-width: 180px;">
            <label>Hoặc chọn nhanh kênh Text</label>
            <select @change="(e) => { if (e.target.value) modPublishChannelId = e.target.value; }">
              <option value="">-- Giữ Thread/Channel ID đang nhập --</option>
              <option v-for="ch in discordChannels" :key="ch.id" :value="ch.id">
                #{{ ch.name }} ({{ ch.id }})
              </option>
            </select>
          </div>
          <StButton variant="primary" :disabled="publishingModPanel" @click="handlePublishModPanel">
            <span class="material-symbols-outlined symbol-sm">send</span>
            {{ publishingModPanel ? 'Đang đăng...' : '🚀 Đăng Bảng Mod Blacklist (V2) lên Discord' }}
          </StButton>
          <StButton variant="ghost" :disabled="resettingMods" @click="handleResetDefaultMods">
            <span class="material-symbols-outlined symbol-sm">restart_alt</span>
            {{ resettingMods ? 'Đang khôi phục...' : 'Khôi phục 59 Mod chuẩn' }}
          </StButton>
        </div>
        <div v-if="modPanel.discordChannelId && modPanel.discordMessageId" class="text-xs muted">
          ✅ Đang liên kết tự động với tin nhắn <code>{{ modPanel.discordMessageId }}</code> tại kênh <code>#{{ modPanel.discordChannelId }}</code>.
        </div>
      </section>

      <!-- STUDIO PREVIEW COMPONENTS V2 + TRA CỨU THỬ NGHIỆM -->
      <section class="card gift-studio">
        <div class="gs-grid">
          <!-- CỘT TRÁI: LIVE PREVIEW BẢNG DISCORD COMPONENTS V2 (NÚT LIỀN TRONG KHUNG) -->
          <div>
            <div class="dp-label">XEM TRƯỚC TRỰC TIẾP DISCORD COMPONENTS V2 (BUTTON LIỀN TRONG CONTAINER)</div>
            <div class="discord-preview-wrap">
              <div class="v2-container-card" style="border-left-color: #5865f2;">
                <div class="v2-heading">{{ modPanel.brandTitle || '🛡️ LMANBER • MOD BLACKLIST' }}</div>
                <div class="v2-subtitle">{{ modPanel.headerSubtitle || 'DANH SÁCH MOD / CLIENT' }}</div>
                <div class="v2-policy-lines">
                  <div>⛔ Client / module hack: <strong>CẤM</strong></div>
                  <div>⚖️ <strong>Xử lý: {{ modPanel.policyBanSummary }}</strong></div>
                  <div>📌 {{ modPanel.policyNote }}</div>
                  <div>🔎 Bấm <strong>Tra cứu Mod</strong> để xem lý do chi tiết.</div>
                </div>

                <div class="v2-divider" />

                <div class="v2-section-block">
                  <div class="v2-sec-title">⛔ CẤM ({{ modStats.banned }})</div>
                  <div v-if="groupedModPreview.bannedClients.length" class="v2-sec-sub">
                    <strong>Hack clients ({{ groupedModPreview.bannedClients.length }}):</strong>
                    <div class="v2-mod-inline-list">
                      {{ groupedModPreview.bannedClients.map((m) => m.name).join(' · ') }}
                    </div>
                  </div>
                  <div v-if="groupedModPreview.bannedModules.length" class="v2-sec-sub" style="margin-top: 4px;">
                    <strong>Module hack ({{ groupedModPreview.bannedModules.length }}):</strong>
                    <div class="v2-mod-inline-list">
                      {{ groupedModPreview.bannedModules.map((m) => m.name).join(' · ') }}
                    </div>
                  </div>
                </div>

                <div class="v2-section-block" style="margin-top: 8px;">
                  <div class="v2-sec-title">⚠️ CÓ ĐIỀU KIỆN ({{ groupedModPreview.conditional.length }})</div>
                  <div class="v2-mod-inline-list">
                    {{ groupedModPreview.conditional.map((m) => m.name).join(' · ') || '(Chưa có)' }}
                  </div>
                </div>

                <div class="v2-section-block" style="margin-top: 8px;">
                  <div class="v2-sec-title">✅ CHO PHÉP ({{ groupedModPreview.allowed.length }})</div>
                  <div class="v2-mod-inline-list">
                    {{ groupedModPreview.allowed.map((m) => m.name).join(' · ') || '(Chưa có)' }}
                  </div>
                </div>

                <div class="v2-divider" />

                <div class="v2-footer-subtext">
                  {{ modPanel.footerBrand || 'LMANBER' }} • {{ modStats.total }} mục • {{ modPanel.policyBanSummary }} • Không phải công cụ quét hack
                </div>

                <!-- NÚT BẤM LIỀN BÊN TRONG CONTAINER V2 -->
                <div class="v2-inline-buttons">
                  <button type="button" class="v2-btn v2-btn-primary" @click="handleTestModLookup('Meteor Client')">
                    🔎 Tra cứu Mod
                  </button>
                  <button type="button" class="v2-btn v2-btn-secondary" @click="handleTestModLookup('Litematica')">
                    📖 Quy định
                  </button>
                  <button type="button" class="v2-btn v2-btn-secondary" @click="handleTestModLookup('Freecam')">
                    ⚠️ Có điều kiện ({{ groupedModPreview.conditional.length }})
                  </button>
                  <button type="button" class="v2-btn v2-btn-success" @click="handleTestModLookup('Sodium')">
                    ✅ Cho phép ({{ groupedModPreview.allowed.length }})
                  </button>
                </div>
              </div>

              <!-- PREVIEW KẾT QUẢ TRA CỨU MOD (EPHEMERAL V2) -->
              <div style="margin-top: 14px;">
                <div class="dp-label">🔎 TEST TRA CỨU MOD & XEM KẾT QUẢ EPHEMERAL V2</div>
                <div class="flex gap-2" style="margin-bottom: 10px;">
                  <input
                    v-model="modLookupInput"
                    placeholder="Nhập tên Mod cần thử tra cứu (VD: Meteor Client, Litematica, Xaero, Sodium)..."
                    style="flex: 1;"
                    @keyup.enter="handleTestModLookup()"
                  />
                  <StButton size="sm" variant="primary" :disabled="lookingUpMod" @click="handleTestModLookup()">
                    🔎 Tra cứu thử
                  </StButton>
                </div>

                <div
                  v-if="modLookupResult"
                  class="v2-container-card"
                  :style="{
                    borderLeftColor:
                      modLookupResult.primary?.status === 'BANNED'
                        ? '#ed4245'
                        : modLookupResult.primary?.status === 'CONDITIONAL'
                          ? '#f59e0b'
                          : modLookupResult.primary?.status === 'ALLOWED'
                            ? '#22c55e'
                            : '#5865f2',
                  }"
                >
                  <div class="v2-heading" style="font-size: 14.5px;">🔎 KẾT QUẢ TRA CỨU MOD</div>
                  <template v-if="modLookupResult.primary">
                    <div style="font-weight: 700; color: #fff; margin: 4px 0;">
                      <span v-if="modLookupResult.primary.status === 'BANNED'">⛔ CẤM</span>
                      <span v-else-if="modLookupResult.primary.status === 'CONDITIONAL'">⚠️ CÓ ĐIỀU KIỆN</span>
                      <span v-else>✅ CHO PHÉP</span>
                      · {{ modLookupResult.primary.name }}
                    </div>
                    <div class="v2-policy-lines">
                      <div>
                        <strong>Loại:</strong>
                        {{
                          modLookupResult.primary.category === 'HACK_CLIENT'
                            ? 'Client'
                            : modLookupResult.primary.category === 'HACK_MODULE'
                              ? 'Module hack'
                              : 'Mod'
                        }}
                      </div>
                      <div><strong>Lý do / Điều kiện:</strong> {{ modLookupResult.primary.reason }}</div>
                      <div><strong>Xử lý:</strong> {{ modLookupResult.primary.punishment }}</div>
                    </div>
                  </template>
                  <template v-else>
                    <div style="font-weight: 700; color: #fff; margin: 4px 0;">
                      ❓ CHƯA CÓ TRONG DANH SÁCH · {{ modLookupResult.query }}
                    </div>
                    <div class="v2-policy-lines">
                      <div><strong>Loại:</strong> Chưa xác định</div>
                      <div><strong>Lý do / Điều kiện:</strong> Mod này chưa có trong danh sách tra cứu nhanh.</div>
                      <div><strong>Xử lý:</strong> {{ modPanel.policyNote }}</div>
                    </div>
                  </template>
                  <div class="v2-divider" />
                  <div class="v2-footer-subtext">
                    Trạng thái là chính sách của server, không phải kết quả quét thiết bị.
                  </div>
                  <div class="v2-inline-buttons">
                    <span class="v2-btn v2-btn-primary">🔎 Tra cứu Mod khác</span>
                    <span class="v2-btn v2-btn-secondary">📖 Quy định</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- CỘT PHẢI: THÊM / SỬA MOD & TÙY CHỈNH TIÊU ĐỀ BẢNG -->
          <div class="page-stack">
            <div class="card" style="padding: 14px;">
              <div class="flex justify-between" style="align-items: center; margin-bottom: 10px;">
                <h3 style="margin: 0;">
                  {{ modEntryForm.id ? `✏️ Chỉnh sửa: ${modEntryForm.name}` : '➕ Thêm / Cập nhật Mod & Client' }}
                </h3>
                <StButton v-if="modEntryForm.id" size="sm" variant="ghost" @click="resetModEntryForm">
                  Hủy sửa
                </StButton>
              </div>

              <div class="grid-3">
                <div class="form-row">
                  <label>Tên Mod / Client *</label>
                  <input v-model="modEntryForm.name" placeholder="VD: Meteor Client, Litematica" />
                </div>
                <div class="form-row">
                  <label>Trạng thái *</label>
                  <select v-model="modEntryForm.status">
                    <option value="BANNED">⛔ CẤM (BANNED)</option>
                    <option value="CONDITIONAL">⚠️ CÓ ĐIỀU KIỆN</option>
                    <option value="ALLOWED">✅ CHO PHÉP</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>Phân loại *</label>
                  <select v-model="modEntryForm.category">
                    <option value="HACK_CLIENT">💻 Hack Client</option>
                    <option value="HACK_MODULE">⚙️ Module Hack</option>
                    <option value="MOD">🧩 Mod thông thường</option>
                  </select>
                </div>
              </div>

              <div class="form-row">
                <label>Từ khóa tìm kiếm phụ (Aliases — cách nhau dấu phẩy)</label>
                <input v-model="modEntryForm.aliases" placeholder="VD: meteor, meteorclient" />
              </div>

              <div class="form-row">
                <label>Lý do cấm / Điều kiện sử dụng *</label>
                <textarea
                  v-model="modEntryForm.reason"
                  rows="2"
                  placeholder="VD: Client hỗ trợ các module cheat; không cho phép sử dụng trên server."
                />
              </div>

              <div class="form-row">
                <label>Hình thức xử lý *</label>
                <input v-model="modEntryForm.punishment" placeholder="VD: Ban 1–3 ngày tùy bằng chứng và mức độ." />
              </div>

              <div style="margin-top: 10px;">
                <StButton variant="primary" :disabled="savingModEntry" @click="handleSaveModEntry">
                  <span class="material-symbols-outlined symbol-sm">save</span>
                  {{ savingModEntry ? 'Đang lưu...' : modEntryForm.id ? 'Lưu Thay Đổi & Đồng Bộ Discord' : 'Thêm Mod & Đồng Bộ Discord' }}
                </StButton>
              </div>
            </div>

            <div class="card" style="padding: 14px;">
              <h3 style="margin: 0 0 10px;">⚙️ Tùy chỉnh Tiêu đề, Thương hiệu & Nội dung Quy định</h3>
              <div class="grid-2">
                <div class="form-row">
                  <label>Tiêu đề chính trên bảng</label>
                  <input v-model="modPanel.brandTitle" placeholder="🛡️ LMANBER • MOD BLACKLIST" />
                </div>
                <div class="form-row">
                  <label>Tên thương hiệu dưới Footer</label>
                  <input v-model="modPanel.footerBrand" placeholder="LMANBER" />
                </div>
              </div>
              <div class="grid-2">
                <div class="form-row">
                  <label>Tóm tắt khung xử lý</label>
                  <input v-model="modPanel.policyBanSummary" placeholder="Ban 1–3 ngày tùy trường hợp và bằng chứng." />
                </div>
                <div class="form-row">
                  <label>Lưu ý cho người chơi</label>
                  <input v-model="modPanel.policyNote" placeholder="Không tự động ban; nếu tên mod chưa có, hỏi Staff." />
                </div>
              </div>
              <div class="form-row">
                <label>Nội dung chi tiết khi bấm nút 📖 Quy định</label>
                <textarea v-model="modPanel.rulesContent" rows="4" />
              </div>
              <div style="margin-top: 10px;">
                <StButton variant="secondary" :disabled="savingModPanel" @click="handleSaveModPanelConfig">
                  <span class="material-symbols-outlined symbol-sm">tune</span>
                  {{ savingModPanel ? 'Đang lưu...' : 'Lưu Cấu Hình Bảng & Quy Định' }}
                </StButton>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- DANH SÁCH 59+ MOD & CLIENT -->
      <section class="card">
        <div class="flex justify-between" style="align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 10px;">
          <h3 style="margin: 0;">📋 Danh sách Mod & Client ({{ filteredModEntries.length }} / {{ modEntries.length }} mục)</h3>
          <div class="flex gap-2" style="flex-wrap: wrap;">
            <input
              v-model="modSearchQuery"
              placeholder="Tìm nhanh tên Mod, alias, lý do..."
              style="min-width: 220px;"
            />
            <select v-model="modFilterStatus">
              <option value="">Tất cả trạng thái</option>
              <option value="BANNED">⛔ CẤM ({{ modStats.banned }})</option>
              <option value="CONDITIONAL">⚠️ CÓ ĐIỀU KIỆN ({{ modStats.conditional }})</option>
              <option value="ALLOWED">✅ CHO PHÉP ({{ modStats.allowed }})</option>
            </select>
            <select v-model="modFilterCategory">
              <option value="">Tất cả phân loại</option>
              <option value="HACK_CLIENT">💻 Hack Clients ({{ modStats.bannedClients }})</option>
              <option value="HACK_MODULE">⚙️ Module Hack ({{ modStats.bannedModules }})</option>
              <option value="MOD">🧩 Mod</option>
            </select>
          </div>
        </div>

        <table class="table">
          <thead>
            <tr>
              <th>Tên Mod / Client</th>
              <th>Trạng thái</th>
              <th>Loại</th>
              <th>Lý do / Điều kiện</th>
              <th>Xử lý</th>
              <th style="text-align: right;">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in filteredModEntries" :key="item.id">
              <td>
                <strong>{{ item.name }}</strong>
                <div v-if="item.aliases" class="text-xs muted">Aliases: {{ item.aliases }}</div>
              </td>
              <td>
                <span v-if="item.status === 'BANNED'" class="badge badge-red">⛔ CẤM</span>
                <span v-else-if="item.status === 'CONDITIONAL'" class="badge badge-amber">⚠️ CÓ ĐIỀU KIỆN</span>
                <span v-else class="badge badge-green">✅ CHO PHÉP</span>
              </td>
              <td>
                <span class="chip">
                  {{
                    item.category === 'HACK_CLIENT'
                      ? 'Client'
                      : item.category === 'HACK_MODULE'
                        ? 'Module hack'
                        : 'Mod'
                  }}
                </span>
              </td>
              <td class="text-sm" style="max-width: 360px;">{{ item.reason }}</td>
              <td class="text-xs muted">{{ item.punishment }}</td>
              <td style="text-align: right; white-space: nowrap;">
                <StButton size="sm" variant="ghost" @click="handleTestModLookup(item.name)">
                  🔎 Xem thử
                </StButton>
                <StButton size="sm" variant="secondary" @click="selectModForEdit(item)">
                  ✏️ Sửa
                </StButton>
                <StButton size="sm" variant="danger" @click="handleDeleteModEntry(item)">
                  <span class="material-symbols-outlined symbol-sm">delete</span>
                </StButton>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </template>

    <!-- =================================================================== -->
    <!-- TAB 1: GIVEAWAY CỘNG ĐỒNG (QUAY THƯỞNG TỰ ĐỘNG, ĐẾM NGƯỢC, REROLL)  -->
    <!-- =================================================================== -->
    <template v-if="activeTab === 'giveaways'">
      <section v-if="canManage" class="card gift-studio">
        <div class="gs-grid">
          <div class="gs-form">
            <div class="flex justify-between" style="align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 8px;">
              <h3 style="margin: 0;">🎉 Tạo Sự Kiện Giveaway Quay Thưởng Tự Động</h3>
              <span class="chip" title="Bạn cũng có thể dùng lệnh /giveaway start, /giveaway end, /giveaway reroll trực tiếp trong Discord">
                ⚡ Hỗ trợ lệnh <code>/giveaway start | end | reroll</code> trên Discord
              </span>
            </div>

            <div class="grid-2">
              <div class="form-row">
                <label>Phần thưởng (Prize) *</label>
                <input v-model="giveawayForm.title" placeholder="VD: 3x Rank VIP 30 Ngày + 500.000 Xu Skyblock" />
              </div>
              <div class="form-row">
                <label>Cụm máy chủ áp dụng</label>
                <select v-model="giveawayForm.cluster">
                  <option v-for="c in CLUSTER_PRESETS" :key="c" :value="c">{{ c }}</option>
                </select>
              </div>
            </div>

            <div class="form-row">
              <label>Thời lượng đếm ngược (Tự động quay số khi hết giờ) *</label>
              <div class="flex gap-2" style="flex-wrap: wrap; align-items: center;">
                <input
                  v-model.number="giveawayForm.durationMinutes"
                  type="number"
                  min="1"
                  max="43200"
                  style="max-width: 130px;"
                />
                <span class="text-xs muted">phút</span>
                <button
                  v-for="preset in DURATION_PRESETS"
                  :key="preset.minutes"
                  type="button"
                  class="chip"
                  :class="{ active: giveawayForm.durationMinutes === preset.minutes }"
                  @click="giveawayForm.durationMinutes = preset.minutes"
                >
                  ⏰ {{ preset.label }}
                </button>
              </div>
            </div>

            <div class="grid-3">
              <div class="form-row">
                <label>Số người trúng giải (Winners) *</label>
                <input v-model.number="giveawayForm.winnerCount" type="number" min="1" max="50" />
              </div>
              <div class="form-row">
                <label>Thưởng thêm EXP cho người trúng</label>
                <input v-model.number="giveawayForm.rewardExperience" type="number" min="0" max="100000" />
              </div>
              <div class="form-row">
                <label>Thưởng Lượt quay cho người trúng</label>
                <input v-model.number="giveawayForm.rewardSpins" type="number" min="0" max="100" />
              </div>
            </div>

            <div class="grid-2">
              <div class="form-row">
                <label>Yêu cầu Level Chat tối thiểu (Chống Clone)</label>
                <input v-model.number="giveawayForm.minChatLevel" type="number" min="0" max="500" />
              </div>
              <div class="form-row">
                <label>Yêu cầu Role Discord (Tùy chọn)</label>
                <select v-if="discordRoles.length" v-model="giveawayForm.requiredRoleId">
                  <option value="">-- Mọi thành viên đều được tham gia --</option>
                  <option v-for="r in discordRoles" :key="r.id" :value="r.id">@{{ r.name }}</option>
                </select>
                <input v-else v-model="giveawayForm.requiredRoleId" placeholder="Discord Role ID (để trống nếu không bắt buộc)" />
              </div>
            </div>

            <div class="form-row">
              <label>Thể lệ / Lời nhắn thêm (Tùy chọn)</label>
              <textarea
                v-model="giveawayForm.description"
                rows="2"
                placeholder="VD: Chúc mừng máy chủ đạt mốc 1.000 người chơi! Hãy bấm nút 🎉 bên dưới để tham gia..."
              />
            </div>

            <div class="grid-2">
              <div class="form-row">
                <label>Kênh Discord đăng Giveaway *</label>
                <select v-if="discordChannels.length" v-model="giveawayForm.discordChannelId">
                  <option value="">-- Chọn kênh Discord --</option>
                  <option v-for="ch in discordChannels" :key="ch.id" :value="ch.id">
                    #{{ ch.name }} ({{ ch.id }})
                  </option>
                </select>
                <input v-else v-model="giveawayForm.discordChannelId" placeholder="Discord Channel ID..." />
              </div>
              <div class="form-row">
                <label>Mention thông báo</label>
                <div class="flex gap-2">
                  <input v-model="giveawayForm.mentionText" placeholder="@everyone hoặc @here" />
                  <button type="button" class="chip" @click="giveawayForm.mentionText = '@everyone'">@everyone</button>
                  <button type="button" class="chip" @click="giveawayForm.mentionText = '@here'">@here</button>
                </div>
              </div>
            </div>

            <div class="flex justify-end mt-2">
              <StButton variant="primary" :disabled="creatingGiveaway" @click="handleCreateGiveaway">
                <span class="material-symbols-outlined symbol-sm">celebration</span>
                {{ creatingGiveaway ? 'Đang khởi tạo...' : '🎉 Bắt Đầu & Đăng Giveaway Lên Discord' }}
              </StButton>
            </div>
          </div>

          <!-- LIVE PREVIEW EMBED GIVEAWAY -->
          <div class="discord-preview-wrap">
            <div class="dp-label">XEM TRƯỚC EMBED GIVEAWAY TRÊN DISCORD</div>
            <div class="dp-embed" style="border-left-color: #5865f2;">
              <div class="dp-title">🎉 GIVEAWAY: {{ giveawayForm.title || 'Rank VIP 30 Ngày + 500.000 Xu' }} 🎉</div>
              <div class="dp-desc">
                <div v-if="giveawayForm.description" style="margin-bottom: 6px;">{{ giveawayForm.description }}</div>
                <div>👉 Nhấn vào nút <strong>🎉 Tham Gia Giveaway</strong> bên dưới để đăng ký quay thưởng!</div>
                <div style="margin-top: 6px;">⏰ <strong>Kết thúc:</strong> sau {{ giveawayForm.durationMinutes }} phút</div>
                <div>👑 <strong>Tổ chức bởi:</strong> @{{ auth.user?.username || 'Admin' }}</div>
                <div>🌐 <strong>Cụm áp dụng:</strong> <code>{{ giveawayForm.cluster }}</code></div>
                <div>🏆 <strong>Số lượng giải:</strong> <strong>{{ giveawayForm.winnerCount }}</strong> người trúng giải</div>
                <div>👥 <strong>Đã tham gia:</strong> <strong>0</strong> thành viên</div>
              </div>
              <div v-if="giveawayForm.rewardExperience > 0 || giveawayForm.rewardSpins > 0" class="dp-reward-box">
                <strong>🎁 Phần thưởng tự động cộng thêm khi trúng:</strong>
                <div>
                  <span v-if="giveawayForm.rewardExperience > 0">✨ +{{ giveawayForm.rewardExperience }} EXP Level Chat </span>
                  <span v-if="giveawayForm.rewardSpins > 0">• 🎰 +{{ giveawayForm.rewardSpins }} Lượt quay</span>
                </div>
              </div>
              <div class="dp-footer">Bấm nút 🎉 bên dưới để tham gia • Tự động quay số công bằng khi hết giờ</div>
            </div>
            <div class="flex gap-2" style="margin-top: 8px; flex-wrap: wrap;">
              <span class="dp-btn-preview" style="background: #5865f2; margin-top: 0;">🎉 Tham Gia Giveaway (0)</span>
              <span class="dp-btn-preview" style="background: #4e5058; margin-top: 0;">👥 Danh sách tham gia</span>
            </div>
            <div class="dp-reactions">
              <span class="dp-react">🎉 1</span>
              <span class="dp-react">👍 1</span>
            </div>
          </div>
        </div>
      </section>

      <!-- GIVEAWAY LIST -->
      <EmptyState
        v-if="!giveaways.length && !loading"
        icon="celebration"
        title="Chưa có sự kiện Giveaway nào"
        description="Hãy tạo Giveaway ở khung phía trên hoặc gõ lệnh /giveaway start trong kênh Discord để khuấy động cộng đồng!"
      />

      <div v-else class="giftcode-list">
        <article v-for="gw in giveaways" :key="gw.id" class="card gc-card">
          <div class="gc-top">
            <div class="flex gap-2" style="align-items: center; flex-wrap: wrap;">
              <span class="badge" :class="gw.status === 'ACTIVE' ? 'badge-green' : 'badge-brand'">
                {{ gw.status === 'ACTIVE' ? '🟢 ĐANG DIỄN RA' : '🎊 ĐÃ KẾT THÚC' }}
              </span>
              <strong style="font-size: 15.5px;">🎉 {{ gw.title }}</strong>
              <span class="chip">🌐 {{ gw.cluster }}</span>
              <span class="chip">🏆 {{ gw.winnerCount }} giải</span>
              <span class="badge badge-brand">👥 {{ gw.entriesCount || 0 }} người tham gia</span>
              <span v-if="gw.rewardExperience > 0" class="badge badge-green">+{{ gw.rewardExperience }} EXP</span>
            </div>

            <div class="gc-actions">
              <StButton size="sm" @click="openGiveawayEntriesModal(gw)">
                <span class="material-symbols-outlined symbol-sm">group</span>
                Người tham gia ({{ gw.entriesCount || 0 }})
              </StButton>
              <StButton
                v-if="canManage && gw.status === 'ACTIVE'"
                size="sm"
                variant="primary"
                :disabled="busyGiveawayId === gw.id"
                @click="handleDrawGiveawayNow(gw)"
              >
                <span class="material-symbols-outlined symbol-sm">casino</span>
                Kết thúc & Quay số ngay
              </StButton>
              <StButton
                v-if="canManage && gw.status === 'ENDED'"
                size="sm"
                variant="primary"
                :disabled="busyGiveawayId === gw.id"
                @click="handleRerollGiveaway(gw)"
              >
                <span class="material-symbols-outlined symbol-sm">refresh</span>
                🎲 Reroll (Quay lại người trúng)
              </StButton>
              <StButton v-if="canManage" size="sm" variant="danger" @click="handleDeleteGiveaway(gw)">
                <span class="material-symbols-outlined symbol-sm">delete</span>
              </StButton>
            </div>
          </div>

          <div class="text-sm muted" style="margin-top: 6px; display: flex; flex-wrap: wrap; gap: 14px;">
            <span>👑 Tổ chức bởi: <strong>{{ gw.hostName }}</strong></span>
            <span>⏰ Kết thúc: <strong>{{ formatDateTime(gw.endsAt) }}</strong></span>
            <span v-if="gw.minChatLevel > 0">🛡️ Yêu cầu Level ≥ {{ gw.minChatLevel }}</span>
          </div>

          <div v-if="gw.status === 'ENDED'" class="sc-admin-reply" style="margin-top: 8px;">
            <strong>🏆 Người trúng giải ({{ parseWinnerNames(gw).length }}/{{ gw.winnerCount }}):</strong>
            <span v-if="parseWinnerNames(gw).length">
              {{ parseWinnerNames(gw).join(', ') }}
            </span>
            <span v-else class="muted">Không có người tham gia</span>
          </div>
        </article>
      </div>
    </template>

    <!-- =================================================================== -->
    <!-- TAB 2: DIỄN ĐÀN GÓP Ý & BÁO LỖI                                     -->
    <!-- =================================================================== -->
    <template v-else-if="activeTab === 'suggestions'">
      <!-- DISCORD SUGGESTION PANEL PUBLISHER -->
      <section v-if="canManage" class="card panel-publish-box">
        <div class="pp-head">
          <div>
            <h3>📢 Đăng Bảng Thu Thập Góp Ý & Báo Lỗi Lên Kênh Discord</h3>
            <p class="muted text-sm" style="margin: 2px 0 0;">
              Gửi Embed có sẵn 3 nút bấm (<strong>💡 Gửi Góp Ý</strong>, <strong>🐛 Báo Lỗi</strong>, <strong>⚖️ Cân Bằng Game</strong>) để Member bấm mở Modal điền thông tin trực tiếp trên Discord.
            </p>
          </div>
        </div>
        <div class="pp-controls">
          <div class="form-row" style="margin: 0; flex: 2; min-width: 220px;">
            <label class="text-xs muted">Kênh Discord nhận bảng Góp ý *</label>
            <select v-if="discordChannels.length" v-model="panelForm.discordChannelId">
              <option value="">-- Chọn kênh Discord --</option>
              <option v-for="ch in discordChannels" :key="ch.id" :value="ch.id">
                #{{ ch.name }} ({{ ch.id }})
              </option>
            </select>
            <input v-else v-model="panelForm.discordChannelId" placeholder="Nhập Discord Channel ID..." />
          </div>
          <div class="form-row" style="margin: 0; flex: 1; min-width: 160px;">
            <label class="text-xs muted">Cụm mặc định</label>
            <select v-model="panelForm.cluster">
              <option v-for="c in CLUSTER_PRESETS" :key="c" :value="c">{{ c }}</option>
            </select>
          </div>
          <div class="form-row" style="margin: 0; flex: 1.5; min-width: 200px;">
            <label class="text-xs muted">Mức thưởng hiển thị trên Embed</label>
            <input v-model="panelForm.rewardHint" placeholder="+100 ~ 500 EXP & Quà In-game" />
          </div>
          <StButton
            variant="primary"
            :disabled="publishingPanel"
            style="align-self: flex-end;"
            @click="handlePublishSuggestionPanel"
          >
            <span class="material-symbols-outlined symbol-sm">send</span>
            {{ publishingPanel ? 'Đang đăng...' : 'Đăng Panel Lên Discord' }}
          </StButton>
        </div>
      </section>

      <!-- FILTERS -->
      <section class="card filter-bar">
        <div class="filter-grid">
          <input
            v-model="suggestionFilters.search"
            type="search"
            placeholder="Tìm theo tiêu đề, nội dung, người gửi, tên Minecraft..."
            @keyup.enter="loadSuggestions(1)"
          />
          <select v-model="suggestionFilters.type" @change="loadSuggestions(1)">
            <option value="ALL">Mọi phân loại</option>
            <option value="SUGGESTION">💡 Góp ý tính năng</option>
            <option value="BUG_REPORT">🐛 Báo lỗi (Bug)</option>
            <option value="BALANCE">⚖️ Cân bằng Gameplay</option>
          </select>
          <select v-model="suggestionFilters.status" @change="loadSuggestions(1)">
            <option value="ALL">Mọi trạng thái</option>
            <option value="PENDING">⏳ Đang bình chọn</option>
            <option value="APPROVED">✅ Đã duyệt</option>
            <option value="IMPLEMENTED">🚀 Đã triển khai</option>
            <option value="REJECTED">❌ Từ chối</option>
          </select>
          <select v-model="suggestionFilters.sort" @change="loadSuggestions(1)">
            <option value="votes">🔥 Nhiều Vote 👍 nhất</option>
            <option value="newest">🕒 Mới nhất</option>
          </select>
        </div>
      </section>

      <!-- SUGGESTION LIST -->
      <EmptyState
        v-if="!suggestions.length && !loading"
        icon="forum"
        title="Chưa có góp ý hoặc báo lỗi nào"
        description="Hãy đăng Bảng Góp Ý lên kênh Discord để thành viên gửi ý tưởng và bình chọn!"
      />

      <div v-else class="suggestion-list">
        <article v-for="item in suggestions" :key="item.id" class="card suggestion-card">
          <div class="sc-vote-col">
            <button class="vote-btn up" title="Ủng hộ (👍)" @click="handleVote(item, 'UP')">
              <span>👍</span>
              <strong>{{ item.upvotes || 0 }}</strong>
            </button>
            <div class="vote-score" :class="{ pos: (item.upvotes - item.downvotes) > 0, neg: (item.upvotes - item.downvotes) < 0 }">
              {{ (item.upvotes - item.downvotes) > 0 ? `+${item.upvotes - item.downvotes}` : (item.upvotes - item.downvotes) }}
            </div>
            <button class="vote-btn down" title="Không đồng tình (👎)" @click="handleVote(item, 'DOWN')">
              <span>👎</span>
              <strong>{{ item.downvotes || 0 }}</strong>
            </button>
          </div>

          <div class="sc-main">
            <div class="sc-badges">
              <span class="badge" :class="(TYPE_META[item.type] || TYPE_META.SUGGESTION).badge">
                {{ (TYPE_META[item.type] || TYPE_META.SUGGESTION).label }}
              </span>
              <span class="badge" :class="(STATUS_META[item.status] || STATUS_META.PENDING).badge">
                {{ (STATUS_META[item.status] || STATUS_META.PENDING).label }}
              </span>
              <span class="chip">🌐 {{ item.cluster || 'Toàn Server' }}</span>
              <span v-if="item.minecraftName" class="chip">🎮 IGN: {{ item.minecraftName }}</span>
              <span v-if="item.rewardExperience > 0" class="badge badge-green">
                ✨ +{{ item.rewardExperience }} EXP
              </span>
              <span v-if="item.rewardSpins > 0" class="badge badge-amber">
                🎰 +{{ item.rewardSpins }} Lượt quay
              </span>
            </div>

            <h3 class="sc-title">{{ item.title }}</h3>
            <p class="sc-content">{{ item.content }}</p>

            <div v-if="item.adminNote" class="sc-admin-reply">
              <strong>🛡️ Phản hồi từ {{ item.reviewerName || 'Admin' }}:</strong>
              <span>{{ item.adminNote }}</span>
            </div>

            <footer class="sc-foot muted text-xs">
              <span>
                Gửi bởi <strong>{{ item.authorName }}</strong> · {{ formatDateTime(item.createdAt) }}
              </span>
              <div v-if="canManage" class="sc-actions">
                <StButton size="sm" variant="primary" @click="openReviewModal(item)">
                  <span class="material-symbols-outlined symbol-sm">verified</span>
                  Duyệt & Trao Thưởng
                </StButton>
                <StButton size="sm" variant="danger" @click="handleDeleteSuggestion(item)">
                  <span class="material-symbols-outlined symbol-sm">delete</span>
                </StButton>
              </div>
            </footer>
          </div>
        </article>
      </div>

      <PaginationBar
        v-if="suggestionPagination.totalPages > 1"
        :page="suggestionPagination.page"
        :total-pages="suggestionPagination.totalPages"
        :total="suggestionPagination.total"
        @update:page="loadSuggestions"
      />
    </template>

    <!-- =================================================================== -->
    <!-- TAB 3: TRUNG TÂM SỰ KIỆN & DROP GIFTCODE                            -->
    <!-- =================================================================== -->
    <template v-else>
      <section v-if="canManage" class="card gift-studio">
        <div class="gs-grid">
          <div class="gs-form">
            <h3 style="margin: 0 0 10px;">🚀 Tạo & Drop Giftcode Sự Kiện Lên Discord</h3>
            <div class="grid-2">
              <div class="form-row">
                <label>Mã Giftcode *</label>
                <div class="flex gap-2">
                  <input v-model="giftForm.code" placeholder="VD: SKYBLOCK-VIP2026" style="text-transform: uppercase; font-family: monospace; font-weight: 700;" />
                  <StButton size="sm" type="button" @click="generateRandomCode">🎲 Random</StButton>
                </div>
              </div>
              <div class="form-row">
                <label>Cụm máy chủ áp dụng</label>
                <select v-model="giftForm.cluster">
                  <option v-for="c in CLUSTER_PRESETS" :key="c" :value="c">{{ c }}</option>
                </select>
              </div>
            </div>

            <div class="form-row">
              <label>Tiêu đề sự kiện / đợt phát quà *</label>
              <input v-model="giftForm.title" placeholder="VD: Quà Mừng Cập Nhật Cụm Skyblock Mùa Mới" />
            </div>

            <div class="grid-3">
              <div class="form-row">
                <label>Giới hạn lượt nhập *</label>
                <input v-model.number="giftForm.maxUses" type="number" min="1" max="100000" />
              </div>
              <div class="form-row">
                <label>Thưởng EXP Discord</label>
                <input v-model.number="giftForm.rewardExperience" type="number" min="0" max="100000" />
              </div>
              <div class="form-row">
                <label>Thưởng Lượt Quay</label>
                <input v-model.number="giftForm.rewardSpins" type="number" min="0" max="100" />
              </div>
            </div>

            <div class="grid-3">
              <div class="form-row">
                <label>Mô tả quà / Lệnh In-game</label>
                <input v-model="giftForm.rewardCommand" placeholder="VD: 50.000 Xu + 1 Chìa khóa Mythic" />
              </div>
              <div class="form-row">
                <label>Level Chat tối thiểu (Chống Clone)</label>
                <input v-model.number="giftForm.minChatLevel" type="number" min="0" max="500" />
              </div>
              <div class="form-row">
                <label>Hạn sử dụng (Tùy chọn)</label>
                <input v-model="giftForm.expiresAt" type="datetime-local" />
              </div>
            </div>

            <div class="grid-2">
              <div class="form-row">
                <label>Kênh Discord nhận Embed Drop Code</label>
                <select v-if="discordChannels.length" v-model="giftForm.discordChannelId">
                  <option value="">-- Chỉ tạo mã (Chưa đăng lên Discord) --</option>
                  <option v-for="ch in discordChannels" :key="ch.id" :value="ch.id">
                    #{{ ch.name }} ({{ ch.id }})
                  </option>
                </select>
                <input v-else v-model="giftForm.discordChannelId" placeholder="Discord Channel ID..." />
              </div>
              <div class="form-row">
                <label>Mention đi kèm</label>
                <div class="flex gap-2">
                  <input v-model="giftForm.mentionText" placeholder="@everyone hoặc @here" />
                  <button type="button" class="chip" @click="giftForm.mentionText = '@everyone'">@everyone</button>
                  <button type="button" class="chip" @click="giftForm.mentionText = '@here'">@here</button>
                </div>
              </div>
            </div>

            <div class="flex justify-end mt-2">
              <StButton variant="primary" :disabled="creatingGiftcode" @click="handleCreateAndDropGiftcode">
                <span class="material-symbols-outlined symbol-sm">rocket_launch</span>
                {{ creatingGiftcode ? 'Đang xử lý...' : '🎁 Tạo & Drop Giftcode Lên Discord' }}
              </StButton>
            </div>
          </div>

          <!-- DISCORD EMBED LIVE PREVIEW -->
          <div class="discord-preview-wrap">
            <div class="dp-label">XEM TRƯỚC EMBED DROP CODE TRÊN DISCORD</div>
            <div class="dp-embed">
              <div class="dp-title">🎁 [SỰ KIỆN DROP CODE] {{ giftForm.title || `Sự kiện Giftcode ${giftForm.code}` }}</div>
              <div class="dp-desc">
                {{ giftForm.description || 'Nhanh tay bấm nút 🎁 Nhập Giftcode Ngay bên dưới và điền tên nhân vật Minecraft (IGN) của bạn để nhận thưởng!' }}
              </div>
              <div class="dp-fields">
                <div>
                  <span class="dp-fn">🔑 Mã Giftcode</span>
                  <code>{{ giftForm.code || 'GIFT-2026' }}</code>
                </div>
                <div>
                  <span class="dp-fn">🌐 Cụm áp dụng</span>
                  <span>{{ giftForm.cluster }}</span>
                </div>
                <div>
                  <span class="dp-fn">📦 Số lượt còn lại</span>
                  <strong>{{ giftForm.maxUses }} / {{ giftForm.maxUses }} lượt</strong>
                </div>
              </div>
              <div class="dp-reward-box">
                <strong>🎉 Phần thưởng nhận được:</strong>
                <div v-if="giftForm.rewardExperience > 0">✨ +{{ giftForm.rewardExperience }} EXP Level Chat Discord</div>
                <div v-if="giftForm.rewardSpins > 0">🎰 +{{ giftForm.rewardSpins }} Lượt quay Vòng quay May mắn</div>
                <div v-if="giftForm.rewardCommand">🎁 Quà In-game: <code>{{ giftForm.rewardCommand }}</code></div>
              </div>
              <div class="dp-footer">Trung tâm Sự kiện & Giftcode • Hãy thả 👍 nếu bạn yêu thích sự kiện này!</div>
            </div>
            <div class="dp-btn-preview">
              🎁 Nhập Giftcode Ngay ({{ giftForm.maxUses }} lượt còn lại)
            </div>
            <div class="dp-reactions">
              <span class="dp-react">👍 1</span>
              <span class="dp-react">👎 1</span>
            </div>
          </div>
        </div>
      </section>

      <!-- GIFTCODE LIST -->
      <div class="giftcode-list">
        <article v-for="gc in giftcodes" :key="gc.id" class="card gc-card">
          <div class="gc-top">
            <div class="flex gap-2" style="align-items: center; flex-wrap: wrap;">
              <code class="gc-code-pill">{{ gc.code }}</code>
              <span class="badge" :class="gc.status === 'ACTIVE' ? 'badge-green' : 'badge-gray'">
                {{ gc.status }}
              </span>
              <span class="chip">🌐 {{ gc.cluster }}</span>
              <span v-if="gc.rewardExperience > 0" class="badge badge-brand">+{{ gc.rewardExperience }} EXP</span>
              <span v-if="gc.rewardSpins > 0" class="badge badge-amber">+{{ gc.rewardSpins }} Spins</span>
              <span v-if="gc.rewardCommand" class="chip">🎁 {{ gc.rewardCommand }}</span>
            </div>
            <div class="gc-actions">
              <StButton size="sm" @click="openRedemptionsModal(gc)">
                <span class="material-symbols-outlined symbol-sm">group</span>
                Danh sách đã nhận ({{ gc.usedCount }}/{{ gc.maxUses }})
              </StButton>
              <StButton
                v-if="canManage"
                size="sm"
                variant="primary"
                :disabled="broadcastingCodeId === gc.id"
                @click="handleBroadcastGiftcodeAgain(gc)"
              >
                <span class="material-symbols-outlined symbol-sm">campaign</span>
                Drop Lại Lên Discord
              </StButton>
              <StButton v-if="canManage" size="sm" @click="handleToggleGiftcodeStatus(gc)">
                {{ gc.status === 'ACTIVE' ? '⏸️ Tạm dừng' : '▶️ Kích hoạt' }}
              </StButton>
              <StButton v-if="canManage" size="sm" variant="danger" @click="handleDeleteGiftcode(gc)">
                <span class="material-symbols-outlined symbol-sm">delete</span>
              </StButton>
            </div>
          </div>

          <h4 style="margin: 8px 0 4px;">{{ gc.title }}</h4>
          <div class="gc-progress-wrap">
            <div class="gc-progress-bar">
              <div
                class="gc-progress-fill"
                :style="{ width: `${Math.min(100, Math.round(((gc.usedCount || 0) / Math.max(1, gc.maxUses)) * 100))}%` }"
              />
            </div>
            <span class="text-xs muted">
              Đã nhập: <strong>{{ gc.usedCount }} / {{ gc.maxUses }}</strong> lượt
              <template v-if="gc.minChatLevel > 0"> · Yêu cầu Level ≥ {{ gc.minChatLevel }}</template>
            </span>
          </div>
        </article>
      </div>
    </template>

    <!-- MODAL TẠO GÓP Ý / BÁO LỖI -->
    <Modal v-model="createModalOpen" size="lg">
      <template #title>💡 Tạo Góp Ý / Báo Lỗi Mới</template>
      <div class="page-stack">
        <div class="grid-3">
          <div class="form-row">
            <label>Phân loại *</label>
            <select v-model="newSuggestionForm.type">
              <option value="SUGGESTION">💡 Góp ý tính năng</option>
              <option value="BUG_REPORT">🐛 Báo lỗi (Bug)</option>
              <option value="BALANCE">⚖️ Cân bằng Gameplay</option>
            </select>
          </div>
          <div class="form-row">
            <label>Cụm máy chủ *</label>
            <select v-model="newSuggestionForm.cluster">
              <option v-for="c in CLUSTER_PRESETS" :key="c" :value="c">{{ c }}</option>
            </select>
          </div>
          <div class="form-row">
            <label>Tên nhân vật Minecraft (IGN)</label>
            <input v-model="newSuggestionForm.minecraftName" placeholder="VD: Steve_VN" />
          </div>
        </div>
        <div class="form-row">
          <label>Tiêu đề *</label>
          <input v-model="newSuggestionForm.title" placeholder="Nhập tiêu đề ngắn gọn..." />
        </div>
        <div class="form-row">
          <label>Nội dung chi tiết *</label>
          <textarea v-model="newSuggestionForm.content" rows="5" placeholder="Mô tả chi tiết ý tưởng hoặc lỗi..." />
        </div>
        <div class="form-row">
          <label>Đăng đồng thời lên Kênh Discord (Tùy chọn)</label>
          <select v-if="discordChannels.length" v-model="newSuggestionForm.discordChannelId">
            <option value="">-- Không đăng lên kênh Discord --</option>
            <option v-for="ch in discordChannels" :key="ch.id" :value="ch.id">#{{ ch.name }}</option>
          </select>
        </div>
      </div>
      <template #actions="{ close }">
        <StButton variant="ghost" @click="close">Hủy</StButton>
        <StButton variant="primary" :disabled="creatingSuggestion" @click="handleCreateSuggestion">
          {{ creatingSuggestion ? 'Đang lưu...' : 'Đăng Góp Ý' }}
        </StButton>
      </template>
    </Modal>

    <!-- MODAL DUYỆT & TRAO THƯỞNG GÓP Ý -->
    <Modal v-model="reviewModalOpen" size="lg">
      <template #title>🛡️ Duyệt Đóng Góp & Trao Thưởng Tự Động</template>
      <div v-if="activeSuggestion" class="page-stack">
        <div class="card" style="padding: 12px;">
          <strong>{{ activeSuggestion.title }}</strong>
          <p class="muted text-sm" style="margin: 4px 0 0;">
            Người gửi: <strong>{{ activeSuggestion.authorName }}</strong>
            <template v-if="activeSuggestion.minecraftName"> · IGN: <code>{{ activeSuggestion.minecraftName }}</code></template>
            · Bình chọn: 👍 {{ activeSuggestion.upvotes }} / 👎 {{ activeSuggestion.downvotes }}
          </p>
        </div>

        <div class="grid-3">
          <div class="form-row">
            <label>Trạng thái phê duyệt *</label>
            <select v-model="reviewForm.status">
              <option value="APPROVED">✅ Đã duyệt (Approved)</option>
              <option value="IMPLEMENTED">🚀 Đã triển khai (Implemented)</option>
              <option value="REJECTED">❌ Từ chối (Rejected)</option>
              <option value="PENDING">⏳ Đang chờ bình chọn</option>
            </select>
          </div>
          <div class="form-row">
            <label>Thưởng EXP Level Chat Discord</label>
            <input v-model.number="reviewForm.rewardExperience" type="number" min="0" max="100000" />
          </div>
          <div class="form-row">
            <label>Thưởng Lượt quay In-game</label>
            <input v-model.number="reviewForm.rewardSpins" type="number" min="0" max="100" />
          </div>
        </div>

        <div class="form-row">
          <label>Ghi chú quà thưởng bổ sung (Xu / Vật phẩm In-game)</label>
          <input v-model="reviewForm.rewardNote" placeholder="VD: +50.000 Xu Skyblock đã trao qua hòm thư" />
        </div>

        <div class="form-row">
          <label>Phản hồi chính thức từ Ban Quản Trị (Hiển thị trên Embed & gửi DM)</label>
          <textarea
            v-model="reviewForm.adminNote"
            rows="4"
            placeholder="Cảm ơn đóng góp chất lượng của bạn! Hệ thống đã cập nhật tính năng này..."
          />
        </div>
      </div>
      <template #actions="{ close }">
        <StButton variant="ghost" @click="close">Hủy</StButton>
        <StButton variant="primary" :disabled="reviewingSuggestion" @click="handleSaveReview">
          {{ reviewingSuggestion ? 'Đang xử lý...' : '✅ Lưu & Trao Thưởng Ngay' }}
        </StButton>
      </template>
    </Modal>

    <!-- MODAL DANH SÁCH NGƯỜI THAM GIA GIVEAWAY -->
    <Modal v-model="giveawayEntriesModalOpen" size="lg">
      <template #title>
        🎉 Danh sách người tham gia Giveaway: {{ selectedGiveawayEntries?.title }}
      </template>
      <div v-if="selectedGiveawayEntries">
        <EmptyState
          v-if="!selectedGiveawayEntries.entries?.length"
          icon="celebration"
          title="Chưa có thành viên nào bấm tham gia"
          description="Khi thành viên bấm nút 🎉 Tham Gia Giveaway trên Discord, danh sách sẽ hiển thị tại đây."
        />
        <table v-else class="table">
          <thead>
            <tr>
              <th>#</th>
              <th>Thành viên Discord</th>
              <th>Trạng thái</th>
              <th>Thời gian tham gia</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(entry, idx) in selectedGiveawayEntries.entries" :key="entry.id">
              <td>{{ idx + 1 }}</td>
              <td>
                <strong>{{ entry.userName }}</strong>
                <div class="text-xs muted">{{ entry.userId }}</div>
              </td>
              <td>
                <span v-if="entry.isWinner" class="badge badge-green">🏆 Trúng giải</span>
                <span v-else class="badge badge-gray">Đã đăng ký</span>
              </td>
              <td class="text-sm muted">{{ formatDateTime(entry.enteredAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <template #actions="{ close }">
        <StButton variant="ghost" @click="close">Đóng</StButton>
      </template>
    </Modal>

    <!-- MODAL DANH SÁCH NGƯỜI CHƠI ĐÃ NHẬP GIFTCODE -->
    <Modal v-model="redemptionsModalOpen" size="lg">
      <template #title>
        👥 Danh sách người chơi đã nhập mã <code>{{ selectedRedemptionsCode?.code }}</code>
      </template>
      <div v-if="selectedRedemptionsCode">
        <EmptyState
          v-if="!selectedRedemptionsCode.redemptions?.length"
          icon="inbox"
          title="Chưa có người chơi nào nhập mã này"
          description="Khi người chơi bấm nút 🎁 Nhập Giftcode trên Discord, tên nhân vật Minecraft (IGN) sẽ hiển thị tại đây."
        />
        <table v-else class="table">
          <thead>
            <tr>
              <th>Thành viên Discord</th>
              <th>Nhân vật Minecraft (IGN)</th>
              <th>Phần thưởng đã nhận</th>
              <th>Thời gian nhập</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in selectedRedemptionsCode.redemptions" :key="r.id">
              <td>
                <strong>{{ r.userName }}</strong>
                <div class="text-xs muted">{{ r.userId }}</div>
              </td>
              <td><code>{{ r.minecraftName }}</code></td>
              <td>
                <span v-if="r.awardedExperience > 0" class="badge badge-brand">+{{ r.awardedExperience }} EXP</span>
                <span v-if="r.awardedSpins > 0" class="badge badge-amber" style="margin-left: 4px;">+{{ r.awardedSpins }} Spins</span>
              </td>
              <td class="text-sm muted">{{ formatDateTime(r.redeemedAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <template #actions="{ close }">
        <StButton variant="ghost" @click="close">Đóng</StButton>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.panel-publish-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
  border: 1px solid color-mix(in srgb, var(--primary), var(--outline-variant) 60%);
}
.pp-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: flex-end;
}
.filter-grid {
  display: grid;
  grid-template-columns: 2fr 1fr 1fr 1fr;
  gap: 10px;
}
.suggestion-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.suggestion-card {
  display: flex;
  gap: 16px;
  align-items: flex-start;
}
.sc-vote-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--surface-container);
  border: 1px solid var(--outline-variant);
  min-width: 64px;
}
.vote-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  padding: 3px 6px;
  cursor: pointer;
  color: var(--on-surface);
  font-size: 12px;
}
.vote-btn:hover {
  background: var(--surface-container-highest);
}
.vote-score {
  font-weight: 800;
  font-size: 14px;
}
.vote-score.pos { color: #30d158; }
.vote-score.neg { color: #ff453a; }
.sc-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sc-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.sc-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}
.sc-content {
  margin: 0;
  white-space: pre-wrap;
  font-size: 13.5px;
  color: var(--on-surface-variant);
}
.sc-admin-reply {
  padding: 10px 12px;
  border-left: 3px solid var(--primary);
  background: var(--surface-container);
  border-radius: 0 8px 8px 0;
  font-size: 13px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.sc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}
.sc-actions {
  display: inline-flex;
  gap: 6px;
}
.gs-grid {
  display: grid;
  grid-template-columns: 7fr 5fr;
  gap: 20px;
  align-items: start;
}
.discord-preview-wrap {
  padding: 14px;
  border-radius: 12px;
  background: #1e1f22;
  color: #dbdee1;
}
.dp-label {
  font-size: 11px;
  font-weight: 700;
  color: #949ba4;
  margin-bottom: 8px;
}
.dp-embed {
  background: #2b2d31;
  border-left: 4px solid #30d158;
  border-radius: 4px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dp-title {
  font-weight: 700;
  color: #f2f3f5;
  font-size: 14.5px;
}
.dp-desc {
  font-size: 12.5px;
  color: #dbdee1;
  line-height: 1.5;
}
.dp-fields {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  font-size: 12px;
}
.dp-fn {
  display: block;
  font-weight: 700;
  color: #b5bac1;
  margin-bottom: 2px;
}
.dp-reward-box {
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(88, 101, 242, 0.14);
  font-size: 12.5px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dp-footer {
  font-size: 11px;
  color: #949ba4;
}
.dp-btn-preview {
  display: inline-block;
  margin-top: 8px;
  padding: 6px 14px;
  border-radius: 4px;
  background: #248046;
  color: #fff;
  font-size: 12.5px;
  font-weight: 600;
}
.dp-reactions {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}
.dp-react {
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(88, 101, 242, 0.2);
  border: 1px solid rgba(88, 101, 242, 0.5);
  font-size: 12px;
}
.giftcode-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gc-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.gc-code-pill {
  font-size: 14px;
  font-weight: 800;
  padding: 3px 10px;
  border-radius: 6px;
  background: var(--surface-container-highest);
  color: var(--primary);
}
.gc-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.gc-progress-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 6px;
}
.gc-progress-bar {
  height: 7px;
  border-radius: 999px;
  background: var(--surface-container-highest);
  overflow: hidden;
}
.gc-progress-fill {
  height: 100%;
  background: var(--primary);
  transition: width 200ms ease;
}
.v2-container-card {
  background: #2b2d31;
  border: 1px solid #3f4147;
  border-left: 4px solid #5865f2;
  border-radius: 8px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: #dbdee1;
  font-size: 13px;
  line-height: 1.5;
}
.v2-heading {
  font-size: 16px;
  font-weight: 800;
  color: #ffffff;
}
.v2-subtitle {
  font-size: 13px;
  font-weight: 800;
  color: #f2f3f5;
  margin-top: 2px;
}
.v2-policy-lines {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.8px;
}
.v2-divider {
  height: 1px;
  background: #3f4147;
  margin: 6px 0;
}
.v2-sec-title {
  font-weight: 800;
  color: #ffffff;
  font-size: 13.5px;
  margin-bottom: 2px;
}
.v2-mod-inline-list {
  color: #dbdee1;
  font-size: 12.5px;
  line-height: 1.55;
}
.v2-footer-subtext {
  font-size: 11.5px;
  color: #949ba4;
}
.v2-inline-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.v2-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 12px;
  border-radius: 5px;
  border: none;
  font-size: 12.5px;
  font-weight: 600;
  color: #ffffff;
  cursor: pointer;
}
.v2-btn-primary {
  background: #5865f2;
}
.v2-btn-secondary {
  background: #4e5058;
}
.v2-btn-success {
  background: #248046;
}
@media (max-width: 960px) {
  .filter-grid,
  .gs-grid {
    grid-template-columns: 1fr;
  }
}
</style>
