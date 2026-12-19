// ========================
// Slash Command & Handler: /faq
// Tra cứu Câu hỏi thường gặp (công khai) & Quản trị FAQ (chỉ Admin Server)
// ========================

import crypto from 'crypto';
import {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import {
  buildBotActorHeaders,
  sanitizeDiscordText,
} from '../services/changelogStudioService.js';
import { verifyControlGuildAdmin } from '../handlers/controlInteractionHandler.js';

const FAQ_STATE_TTL_MS = 30 * 60_000;
const FAQ_MAX_STATES = 300;
const FAQ_PAGE_SIZE = 6;
const faqListStates = new Map();

function cleanText(value, maxLen) {
  return sanitizeDiscordText(value, maxLen, { trim: true });
}

function isGuildContext(interaction) {
  return typeof interaction?.inGuild === 'function' ? interaction.inGuild() : Boolean(interaction?.guildId);
}

function pruneFaqStates() {
  const now = Date.now();
  for (const [k, v] of faqListStates.entries()) {
    if (now - v.updatedAt > FAQ_STATE_TTL_MS) faqListStates.delete(k);
  }
  while (faqListStates.size >= FAQ_MAX_STATES) {
    const oldest = faqListStates.keys().next().value;
    if (!oldest) break;
    faqListStates.delete(oldest);
  }
}

function saveFaqListState({ search = '', page = 1 } = {}) {
  pruneFaqStates();
  const key = crypto.randomBytes(3).toString('hex');
  faqListStates.set(key, {
    search: cleanText(search, 100),
    page: Math.max(1, Number(page) || 1),
    updatedAt: Date.now(),
  });
  return key;
}

function getFaqListState(key) {
  if (!key) return null;
  const entry = faqListStates.get(String(key));
  if (!entry) return null;
  if (Date.now() - entry.updatedAt > FAQ_STATE_TTL_MS) {
    faqListStates.delete(String(key));
    return null;
  }
  entry.updatedAt = Date.now();
  return entry;
}

export function buildFaqDetailPresentation(item, { stateKey = '', showBackButton = false } = {}) {
  const title = cleanText(item?.title || 'Câu hỏi thường gặp', 240);
  const content = sanitizeDiscordText(item?.content || '*(Chưa có nội dung)*', 3800);
  const category = cleanText(item?.category || 'Chung', 80);
  const keywords = cleanText(item?.keywords || '', 180);
  const views = Math.max(0, Number(item?.views) || 0);

  const fields = [
    { name: '📂 Danh mục', value: category || 'Chung', inline: true },
    { name: '👁️ Lượt xem', value: `\`${views}\``, inline: true },
  ];
  if (keywords) {
    fields.push({ name: '🏷️ Từ khóa', value: cleanText(keywords, 180), inline: true });
  }

  const embed = new EmbedBuilder()
    .setColor(0x0A84FF)
    .setTitle(`❓ ${title}`)
    .setDescription(content)
    .addFields(...fields)
    .setFooter({ text: 'Kho Kiến thức & FAQ Chính thức • Dùng /faq xem hoặc /faq danh-sach' })
    .setTimestamp();

  const components = [];
  if (showBackButton && stateKey) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`faq_public_back:${stateKey}`)
          .setLabel('⬅️ Quay lại danh sách FAQ')
          .setStyle(ButtonStyle.Secondary),
      ),
    );
  }

  return { embeds: [embed], components };
}

export function buildFaqListPresentation({ items = [], search = '', page = 1, stateKey = '' } = {}) {
  const allItems = Array.isArray(items) ? items : [];
  const totalPages = Math.max(1, Math.ceil(allItems.length / FAQ_PAGE_SIZE));
  const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
  const slice = allItems.slice((safePage - 1) * FAQ_PAGE_SIZE, safePage * FAQ_PAGE_SIZE);

  const lines = slice.map((item, idx) => {
    const num = (safePage - 1) * FAQ_PAGE_SIZE + idx + 1;
    const cat = item.category ? ` *(${cleanText(item.category, 30)})*` : '';
    const preview = cleanText(String(item.content || '').replace(/\s+/g, ' '), 95);
    return `**${num}.** ❓ **${cleanText(item.title, 90)}**${cat} — 👁️ \`${item.views ?? 0}\`\n└ *${preview}*`;
  });

  const filterNote = search ? `🔍 **Từ khóa:** \`${cleanText(search, 60)}\`\n\n` : '';
  const embed = new EmbedBuilder()
    .setColor(0x38BDF8)
    .setTitle(`📚 DANH SÁCH CÂU HỎI THƯỜNG GẶP (${allItems.length})`)
    .setDescription(
      cleanText(
        `${filterNote}${slice.length ? lines.join('\n\n') : '*Không tìm thấy câu hỏi FAQ nào phù hợp.*'}`,
        3900,
      ),
    )
    .setFooter({ text: `Trang ${safePage}/${totalPages} • Chọn câu hỏi bên dưới để đọc chi tiết` })
    .setTimestamp();

  const rows = [];
  if (slice.length > 0) {
    const seen = new Set();
    const opts = [];
    for (const item of slice) {
      const id = String(item?.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const opt = new StringSelectMenuOptionBuilder()
        .setLabel(cleanText(`❓ ${item.title || 'FAQ'}`, 100) || id)
        .setValue(id.slice(0, 100));
      const desc = cleanText(item.category ? `Danh mục: ${item.category} • ${item.views ?? 0} lượt xem` : `${item.views ?? 0} lượt xem`, 100);
      if (desc) opt.setDescription(desc);
      opts.push(opt);
    }
    if (opts.length > 0) {
      rows.push(
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`faq_public_select:${stateKey || 'default'}`)
            .setPlaceholder('📖 Chọn một câu hỏi FAQ để xem câu trả lời...')
            .addOptions(opts),
        ),
      );
    }
  }

  if (totalPages > 1) {
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`faq_public_page:${stateKey || 'default'}:${Math.max(1, safePage - 1)}:prev`)
          .setLabel('◀ Trang trước')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(safePage <= 1),
        new ButtonBuilder()
          .setCustomId(`faq_public_page:${stateKey || 'default'}:${Math.min(totalPages, safePage + 1)}:next`)
          .setLabel('Trang sau ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(safePage >= totalPages),
      ),
    );
  }

  return { embeds: [embed], components: rows };
}

export function buildFaqAdminPresentation({ items = [], selectedId = '' } = {}) {
  const list = Array.isArray(items) ? items : [];
  const selected = list.find((i) => i.id === selectedId) || list[0] || null;

  const lines = list.slice(0, 12).map((item) => {
    const mark = selected && item.id === selected.id ? '👉 ' : '';
    const st = item.enabled ? '🟢' : '🔴';
    const cat = item.category ? ` • ${cleanText(item.category, 30)}` : '';
    return `${mark}${st} **${cleanText(item.title, 70)}**${cat} — 👁️ \`${item.views ?? 0}\``;
  });

  const embed = new EmbedBuilder()
    .setColor(0xA855F7)
    .setTitle(`🛠️ QUẢN TRỊ KHO FAQ (${list.length} mục)`)
    .setDescription(lines.length ? lines.join('\n') : '*Chưa có FAQ nào. Nhấn **➕ Tạo FAQ** bên dưới để thêm.*')
    .setFooter({ text: 'Chỉ Quản trị viên (Administrator) • Hỗ trợ /faq xem & tự động autocomplete' })
    .setTimestamp();

  if (selected) {
    embed.addFields(
      { name: '📌 Đang chọn', value: cleanText(selected.title, 150), inline: true },
      { name: 'Trạng thái', value: selected.enabled ? '🟢 Đang bật' : '🔴 Đang ẩn', inline: true },
      { name: 'Danh mục & Lượt xem', value: `${cleanText(selected.category || 'Chung', 50)} • 👁️ \`${selected.views ?? 0}\``, inline: true },
      { name: '📄 Nội dung', value: cleanText(selected.content || '', 800) || '*(Trống)*', inline: false },
    );
  }

  const rows = [];
  if (list.length > 0) {
    const seen = new Set();
    const valid = [];
    for (const item of list) {
      const id = String(item?.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      valid.push(item);
      if (valid.length >= 25) break;
    }
    if (valid.length > 0) {
      let matchedDefault = false;
      const targetId = String(selected?.id || valid[0].id);
      rows.push(
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('faq_admin_select')
            .setPlaceholder('📋 Chọn một mục FAQ để sửa, ẩn/hiện hoặc xóa...')
            .addOptions(
              valid.map((item) => {
                const isDef = !matchedDefault && item.id === targetId;
                if (isDef) matchedDefault = true;
                const opt = new StringSelectMenuOptionBuilder()
                  .setLabel(cleanText(`${item.enabled ? '🟢' : '🔴'} ${item.title || 'FAQ'}`, 100) || item.id)
                  .setValue(item.id.slice(0, 100))
                  .setDefault(isDef);
                const desc = cleanText(item.category ? `Danh mục: ${item.category} • ${item.views ?? 0} views` : `${item.views ?? 0} views`, 100);
                if (desc) opt.setDescription(desc);
                return opt;
              }),
            ),
        ),
      );
    }
  }

  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('faq_admin_create')
        .setLabel('➕ Tạo FAQ')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`faq_admin_edit:${selected?.id || 'none'}`)
        .setLabel('✏️ Sửa FAQ')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(!selected),
      new ButtonBuilder()
        .setCustomId(`faq_admin_toggle:${selected?.id || 'none'}`)
        .setLabel(selected?.enabled ? '⏸️ Ẩn FAQ' : '▶️ Hiện FAQ')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(!selected),
      new ButtonBuilder()
        .setCustomId(`faq_admin_delete:${selected?.id || 'none'}`)
        .setLabel('🗑️ Xóa FAQ')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(!selected),
      new ButtonBuilder()
        .setCustomId('faq_admin_refresh')
        .setLabel('🔄 Làm mới')
        .setStyle(ButtonStyle.Secondary),
    ),
  );

  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('faq_admin_ai_create')
        .setLabel('✨ AI Soạn FAQ nhanh')
        .setStyle(ButtonStyle.Success),
    ),
  );

  return { embeds: [embed], components: rows };
}

export function buildFaqAiModal() {
  return new ModalBuilder()
    .setCustomId('faq_modal_ai_create')
    .setTitle('AI Soạn Nhanh Mục FAQ')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('faq_ai_topic')
          .setLabel('Chủ đề / Ý chính cần hướng dẫn')
          .setPlaceholder('vd: Cách nạp thẻ qua momo và kiểm tra mốc nạp trong Skyblock')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(1000),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('faq_ai_category')
          .setLabel('Danh mục (tùy chọn, vd: Skyblock)')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(80),
      ),
    );
}

function buildFaqModal({ customId, title, item = null }) {
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(title)
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('faq_title')
          .setLabel('Tiêu đề / Câu hỏi')
          .setValue(item ? String(item.title || '').slice(0, 200) : '')
          .setPlaceholder('vd: Làm thế nào để vào cụm Skyblock?')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(200),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('faq_category')
          .setLabel('Danh mục (vd: Nạp thẻ, Luật)')
          .setValue(item ? String(item.category || '').slice(0, 100) : '')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(100),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('faq_keywords')
          .setLabel('Từ khóa tìm kiếm (cách dấu ,)')
          .setValue(item ? String(item.keywords || '').slice(0, 500) : '')
          .setPlaceholder('skyblock, warp, tham gia, newbie')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(500),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('faq_content')
          .setLabel('Nội dung câu trả lời')
          .setValue(item ? String(item.content || '').slice(0, 4000) : '')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(4000),
      ),
    );
}

export const data = new SlashCommandBuilder()
  .setName('faq')
  .setDescription('Tra cứu Kho câu hỏi thường gặp (FAQ) và quản lý nội dung hỗ trợ')
  .setDMPermission(true)
  .addSubcommand((sub) =>
    sub
      .setName('xem')
      .setDescription('Xem nhanh câu trả lời cho một câu hỏi thường gặp')
      .addStringOption((opt) =>
        opt
          .setName('cau_hoi')
          .setDescription('Chọn từ gợi ý hoặc nhập từ khóa câu hỏi FAQ')
          .setRequired(true)
          .setAutocomplete(true),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('cong_khai')
          .setDescription('Gửi câu trả lời công khai ra kênh hiện tại (mặc định chỉ bạn thấy)')
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('danh-sach')
      .setDescription('Duyệt toàn bộ danh sách FAQ theo từng trang')
      .addStringOption((opt) =>
        opt
          .setName('tim_kiem')
          .setDescription('Tìm FAQ theo từ khóa tiêu đề hoặc nội dung')
          .setRequired(false)
          .setMaxLength(100),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('quan-ly')
      .setDescription('Quản trị Kho FAQ (tạo, sửa, bật/tắt, xóa — chỉ Admin)'),
  );

export async function autocomplete(interaction, { clientApi = apiClient } = {}) {
  try {
    const focused = interaction.options.getFocused(true);
    if (focused?.name !== 'cau_hoi') {
      await interaction.respond([]);
      return;
    }
    const query = String(focused?.value || '').trim();
    const qs = query ? `?search=${encodeURIComponent(query)}` : '';
    const resp = await clientApi.get(`/api/faqs${qs}`, { timeout: 2500 });
    const items = Array.isArray(resp?.data?.data) ? resp.data.data : [];
    const choices = items
      .filter((i) => i && i.enabled !== false && i.id)
      .slice(0, 25)
      .map((i) => {
        const prefix = i.category ? `[${cleanText(i.category, 20)}] ` : '';
        return {
          name: cleanText(`${prefix}${i.title || 'FAQ'}`, 100) || String(i.id),
          value: String(i.id).slice(0, 100),
        };
      });
    await interaction.respond(choices);
  } catch (err) {
    logger?.warn?.(`[FaqAutocomplete] Lỗi autocomplete: ${err.message}`);
    await interaction.respond([]).catch(() => {});
  }
}

async function resolvePublicFaqItem(query, clientApi) {
  const trimmed = cleanText(query, 200);
  if (!trimmed) return null;

  if (/^[a-zA-Z0-9_-]{4,64}$/.test(trimmed)) {
    try {
      const byId = await clientApi.get(`/api/faqs/${encodeURIComponent(trimmed)}`, { timeout: 8000 });
      const found = byId?.data?.data;
      if (found && found.enabled !== false) return found;
    } catch {
      // Fallback tìm kiếm theo từ khóa bên dưới
    }
  }

  const searchResp = await clientApi.get(`/api/faqs?search=${encodeURIComponent(trimmed)}`, { timeout: 8000 });
  const list = Array.isArray(searchResp?.data?.data) ? searchResp.data.data : [];
  const enabledMatch = list.find((item) => item && item.enabled !== false);
  if (!enabledMatch) return null;

  try {
    const viewResp = await clientApi.get(`/api/faqs/${encodeURIComponent(enabledMatch.id)}`, { timeout: 6000 });
    if (viewResp?.data?.data && viewResp.data.data.enabled !== false) {
      return viewResp.data.data;
    }
  } catch {
    // Vẫn hiển thị bản ghi đã tìm thấy nếu bước tăng lượt xem gặp lỗi
  }
  return enabledMatch;
}

export async function execute(interaction, { clientApi = apiClient } = {}) {
  const sub = interaction.options?.getSubcommand?.() || 'danh-sach';
  const inGuild = isGuildContext(interaction);

  if (sub === 'quan-ly') {
    if (!verifyControlGuildAdmin(interaction)) {
      return interaction.reply({
        content: '⛔ Chỉ Quản trị viên (Administrator) trong Server mới có quyền quản lý FAQ.',
        ephemeral: true,
      });
    }
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply({ ephemeral: true });
    }
    const headers = buildBotActorHeaders(interaction.user);
    const resp = await clientApi.get('/api/faqs?all=true', { timeout: 10_000, headers });
    const items = Array.isArray(resp?.data?.data) ? resp.data.data : [];
    return interaction.editReply(buildFaqAdminPresentation({ items }));
  }

  if (sub === 'xem') {
    const query = interaction.options?.getString?.('cau_hoi') || '';
    const publicReply = Boolean(interaction.options?.getBoolean?.('cong_khai')) && inGuild;
    const deferOpts = !publicReply && inGuild ? { ephemeral: true } : {};
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply(deferOpts);
    }
    const item = await resolvePublicFaqItem(query, clientApi);
    if (!item) {
      return interaction.editReply({
        content: '🔍 Không tìm thấy câu hỏi FAQ nào phù hợp. Hãy thử `/faq danh-sach` để xem toàn bộ.',
        embeds: [],
        components: [],
      });
    }
    const payload = buildFaqDetailPresentation(item);
    return interaction.editReply({
      ...payload,
      ...(publicReply ? { allowedMentions: { parse: [] } } : {}),
    });
  }

  // danh-sach
  const search = cleanText(interaction.options?.getString?.('tim_kiem') || '', 100);
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply(inGuild ? { ephemeral: true } : {});
  }
  const qs = search ? `?search=${encodeURIComponent(search)}` : '';
  const resp = await clientApi.get(`/api/faqs${qs}`, { timeout: 10_000 });
  const items = (Array.isArray(resp?.data?.data) ? resp.data.data : []).filter((i) => i && i.enabled !== false);
  const stateKey = saveFaqListState({ search, page: 1 });
  return interaction.editReply(buildFaqListPresentation({ items, search, page: 1, stateKey }));
}

async function fetchPublicFaqList(search, clientApi) {
  const qs = search ? `?search=${encodeURIComponent(search)}` : '';
  const resp = await clientApi.get(`/api/faqs${qs}`, { timeout: 10_000 });
  return (Array.isArray(resp?.data?.data) ? resp.data.data : []).filter((i) => i && i.enabled !== false);
}

async function fetchAdminFaqList(clientApi, actorUser) {
  const resp = await clientApi.get('/api/faqs?all=true', {
    timeout: 10_000,
    headers: buildBotActorHeaders(actorUser),
  });
  return Array.isArray(resp?.data?.data) ? resp.data.data : [];
}

export async function handleFaqInteraction(interaction, deps = {}) {
  const customId = interaction?.customId || '';
  if (!customId.startsWith('faq_')) return false;
  const clientApi = deps.clientApi || apiClient;
  const headers = buildBotActorHeaders(interaction.user);

  try {
    // Public List Pagination / Back / Detail Select
    if (customId.startsWith('faq_public_page:') || customId.startsWith('faq_public_back:')) {
      const parts = customId.split(':');
      const stateKey = parts[1] || '';
      const state = getFaqListState(stateKey) || { search: '', page: 1 };
      const targetPage = customId.startsWith('faq_public_page:') ? Math.max(1, Number.parseInt(parts[2], 10) || 1) : state.page;
      state.page = targetPage;
      await interaction.deferUpdate();
      const items = await fetchPublicFaqList(state.search, clientApi);
      await interaction.editReply({
        content: null,
        ...buildFaqListPresentation({ items, search: state.search, page: targetPage, stateKey }),
      });
      return true;
    }

    if (customId.startsWith('faq_public_select:')) {
      const stateKey = customId.split(':')[1] || '';
      const selectedId = String(interaction.values?.[0] || '').trim();
      if (!selectedId) return true;
      await interaction.deferUpdate();
      const resp = await clientApi.get(`/api/faqs/${encodeURIComponent(selectedId)}`, { timeout: 8000 });
      const item = resp?.data?.data;
      if (!item || item.enabled === false) {
        await interaction.editReply({
          content: '⛔ Câu hỏi FAQ này hiện không còn khả dụng.',
          embeds: [],
          components: [],
        });
        return true;
      }
      await interaction.editReply({
        content: null,
        ...buildFaqDetailPresentation(item, { stateKey, showBackButton: true }),
      });
      return true;
    }

    // Admin actions below strictly require Guild Admin
    if (!verifyControlGuildAdmin(interaction)) {
      const denyPayload = {
        content: '⛔ Chỉ Quản trị viên (Administrator) trong Server mới có quyền chỉnh sửa FAQ.',
        ephemeral: true,
      };
      if (interaction.deferred || interaction.replied) await interaction.followUp(denyPayload);
      else await interaction.reply(denyPayload);
      return true;
    }

    if (customId === 'faq_admin_select') {
      const selectedId = String(interaction.values?.[0] || '').trim();
      await interaction.deferUpdate();
      const items = await fetchAdminFaqList(clientApi, interaction.user);
      await interaction.editReply({ content: null, ...buildFaqAdminPresentation({ items, selectedId }) });
      return true;
    }

    if (customId === 'faq_admin_refresh') {
      await interaction.deferUpdate();
      const items = await fetchAdminFaqList(clientApi, interaction.user);
      await interaction.editReply({ content: null, ...buildFaqAdminPresentation({ items }) });
      return true;
    }

    if (customId === 'faq_admin_create') {
      await interaction.showModal(buildFaqModal({ customId: 'faq_modal_create', title: 'Tạo FAQ mới' }));
      return true;
    }

    if (customId === 'faq_admin_ai_create') {
      await interaction.showModal(buildFaqAiModal());
      return true;
    }

    if (customId.startsWith('faq_admin_edit:')) {
      const id = customId.split(':')[1] || '';
      const items = await fetchAdminFaqList(clientApi, interaction.user);
      const item = items.find((i) => i.id === id);
      if (!item) {
        await interaction.reply({ content: '❌ Không tìm thấy FAQ cần sửa.', ephemeral: true });
        return true;
      }
      await interaction.showModal(buildFaqModal({ customId: `faq_modal_edit:${id}`, title: 'Chỉnh sửa FAQ', item }));
      return true;
    }

    if (customId.startsWith('faq_admin_toggle:')) {
      const id = customId.split(':')[1] || '';
      await interaction.deferUpdate();
      const itemsBefore = await fetchAdminFaqList(clientApi, interaction.user);
      const target = itemsBefore.find((i) => i.id === id);
      if (!target) {
        await interaction.editReply({ content: '❌ Không tìm thấy FAQ.', ...buildFaqAdminPresentation({ items: itemsBefore }) });
        return true;
      }
      await clientApi.put(
        `/api/faqs/${encodeURIComponent(id)}`,
        { enabled: !target.enabled },
        { timeout: 10_000, headers },
      );
      const items = await fetchAdminFaqList(clientApi, interaction.user);
      await interaction.editReply({
        content: `✅ Đã ${target.enabled ? 'ẩn' : 'hiện'} FAQ **${cleanText(target.title, 80)}**.`,
        ...buildFaqAdminPresentation({ items, selectedId: id }),
      });
      return true;
    }

    if (customId.startsWith('faq_admin_delete:')) {
      const id = customId.split(':')[1] || '';
      await interaction.deferUpdate();
      await clientApi.delete(`/api/faqs/${encodeURIComponent(id)}`, { timeout: 10_000, headers });
      const items = await fetchAdminFaqList(clientApi, interaction.user);
      await interaction.editReply({
        content: '🗑️ Đã xóa mục FAQ thành công.',
        ...buildFaqAdminPresentation({ items }),
      });
      return true;
    }

    if (interaction.isModalSubmit?.() && customId === 'faq_modal_ai_create') {
      if (interaction.isFromMessage?.()) await interaction.deferUpdate();
      else await interaction.deferReply({ ephemeral: true });

      const topic = interaction.fields.getTextInputValue('faq_ai_topic')?.trim();
      const category = interaction.fields.getTextInputValue('faq_ai_category')?.trim() || '';

      const aiResp = await clientApi.post('/api/intelligence/bot/admin-assist', {
        mode: 'ComposeFaq',
        guildId: interaction.guildId || '',
        topic,
        category,
      }, { timeout: 25_000, headers });

      const composed = aiResp?.data?.data;
      if (!composed?.title || !composed?.content) {
        throw new Error('AI chưa soạn được nội dung FAQ hợp lệ, vui lòng thử lại.');
      }

      const created = await clientApi.post('/api/faqs', {
        title: composed.title,
        category: composed.category || category || '',
        keywords: composed.keywords || '',
        content: composed.content,
        enabled: true,
      }, { timeout: 10_000, headers });

      const selectedId = created?.data?.data?.id || '';
      const items = await fetchAdminFaqList(clientApi, interaction.user);
      await interaction.editReply({
        content: `✨ AI (\`${composed.modelUsed || 'MiniMax'}\`) đã soạn & tạo FAQ **${cleanText(composed.title, 80)}**. Bạn có thể bấm **✏️ Sửa FAQ** nếu muốn tinh chỉnh thêm.`,
        ...buildFaqAdminPresentation({ items, selectedId }),
      });
      return true;
    }

    if (interaction.isModalSubmit?.() && (customId === 'faq_modal_create' || customId.startsWith('faq_modal_edit:'))) {
      const isEdit = customId.startsWith('faq_modal_edit:');
      const id = isEdit ? customId.split(':')[1] || '' : '';
      if (interaction.isFromMessage?.()) await interaction.deferUpdate();
      else await interaction.deferReply({ ephemeral: true });

      const title = interaction.fields.getTextInputValue('faq_title')?.trim();
      const category = interaction.fields.getTextInputValue('faq_category')?.trim() || '';
      const keywords = interaction.fields.getTextInputValue('faq_keywords')?.trim() || '';
      const content = interaction.fields.getTextInputValue('faq_content')?.trim();

      let selectedId = id;
      if (isEdit) {
        await clientApi.put(`/api/faqs/${encodeURIComponent(id)}`, { title, category, keywords, content }, { timeout: 10_000, headers });
      } else {
        const created = await clientApi.post('/api/faqs', { title, category, keywords, content, enabled: true }, { timeout: 10_000, headers });
        selectedId = created?.data?.data?.id || '';
      }
      const items = await fetchAdminFaqList(clientApi, interaction.user);
      await interaction.editReply({
        content: isEdit ? `✅ Đã cập nhật FAQ **${cleanText(title, 80)}**.` : `✅ Đã tạo FAQ **${cleanText(title, 80)}**.`,
        ...buildFaqAdminPresentation({ items, selectedId }),
      });
      return true;
    }
  } catch (err) {
    const msg = err?.response?.data?.message || err?.message || 'Không thể xử lý thao tác FAQ.';
    logger?.error?.(`[FaqHandler] Lỗi ${customId}: ${msg}`);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: `❌ ${msg}`, embeds: [], components: [] }).catch(() => {});
    } else {
      await interaction.reply({ content: `❌ ${msg}`, ephemeral: true }).catch(() => {});
    }
    return true;
  }

  return false;
}

export function registerFaqHandlers(client) {
  client.on('interactionCreate', async (interaction) => {
    try {
      if (interaction.customId?.startsWith('faq_')) {
        await handleFaqInteraction(interaction);
      }
    } catch (err) {
      logger?.error?.(`[FaqCommand] Unhandled error: ${err.message}`);
    }
  });
}

export default {
  data,
  autocomplete,
  execute,
  handleFaqInteraction,
  registerFaqHandlers,
};
