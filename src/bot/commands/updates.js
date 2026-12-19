// ========================
// Slash Command: /updates
// Lệnh công khai cho toàn bộ người chơi tra cứu bản cập nhật (Changelog) đã phát theo Cụm
// ========================

import { SlashCommandBuilder } from 'discord.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import {
  getClusterAutocompleteChoices,
  resolvePublicClusterChoices,
  savePublicUpdatesState,
  sanitizeDiscordText,
} from '../services/changelogStudioService.js';
import { buildPublicUpdatesPresentation } from '../ui/changelog-presentation.js';

const CATEGORY_CHOICES = [
  { name: '✨ Tính năng mới (FEATURE)', value: 'FEATURE' },
  { name: '⚡ Cải tiến / Tối ưu (IMPROVEMENT)', value: 'IMPROVEMENT' },
  { name: '🐛 Sửa lỗi (BUGFIX)', value: 'BUGFIX' },
  { name: '🛡️ Bảo mật (SECURITY)', value: 'SECURITY' },
  { name: '⚖️ Cân bằng (BALANCE)', value: 'BALANCE' },
  { name: '🎉 Sự kiện (EVENT)', value: 'EVENT' },
  { name: '📢 Cập nhật chung (GENERAL)', value: 'GENERAL' },
];

export const data = new SlashCommandBuilder()
  .setName('updates')
  .setDescription('Xem danh sách bản cập nhật (Changelog) mới nhất của các Cụm máy chủ')
  .setDMPermission(true)
  .addStringOption((opt) =>
    opt
      .setName('cum')
      .setDescription('Lọc theo Cụm máy chủ (vd: Skyblock, SMP)')
      .setRequired(false)
      .setAutocomplete(true)
  )
  .addStringOption((opt) =>
    opt
      .setName('phan_loai')
      .setDescription('Lọc theo danh mục thay đổi')
      .setRequired(false)
      .addChoices(...CATEGORY_CHOICES)
  )
  .addStringOption((opt) =>
    opt
      .setName('tim_kiem')
      .setDescription('Tìm kiếm bản cập nhật theo từ khóa')
      .setRequired(false)
      .setMaxLength(80)
  );

export async function autocomplete(interaction, { clientApi = apiClient } = {}) {
  try {
    const focused = interaction.options.getFocused(true);
    if (focused?.name === 'cum') {
      const query = typeof focused?.value === 'string' ? focused.value : String(focused?.value || '');
      const choices = await getClusterAutocompleteChoices(query, { clientApi });
      await interaction.respond(Array.isArray(choices) ? choices.slice(0, 25) : []);
      return;
    }
    await interaction.respond([]);
  } catch (err) {
    logger?.warn?.(`[UpdatesAutocomplete] Lỗi autocomplete: ${err.message}`);
    await interaction.respond([]).catch(() => {});
  }
}

export async function execute(interaction, { clientApi = apiClient } = {}) {
  const deferOpts = interaction?.inGuild?.() ? { ephemeral: true } : {};
  try {
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply(deferOpts);
    }

    const cluster = sanitizeDiscordText(interaction.options?.getString?.('cum') || '', 60, { trim: true });
    const category = sanitizeDiscordText(interaction.options?.getString?.('phan_loai') || '', 20, { trim: true }).toUpperCase();
    const search = sanitizeDiscordText(interaction.options?.getString?.('tim_kiem') || '', 80, { trim: true });

    const params = new URLSearchParams({
      status: 'PUBLISHED',
      page: '1',
      limit: '6',
    });
    if (cluster) params.set('cluster', cluster);
    if (category) params.set('category', category);
    if (search) params.set('search', search);

    const resp = await clientApi.get(`/api/changelogs?${params.toString()}`, { timeout: 10_000 });
    const body = resp?.data || {};
    const items = Array.isArray(body.data) ? body.data : Array.isArray(body.items) ? body.items : [];
    const pagination = body.pagination || { page: 1, limit: 6, total: items.length, totalPages: 1 };
    const clusterOptions = await resolvePublicClusterChoices(items, { clientApi });

    const stateKey = savePublicUpdatesState({
      cluster,
      category,
      search,
      page: pagination.page || 1,
      clusterOptions,
    });
    const presentation = buildPublicUpdatesPresentation({
      items,
      pagination,
      cluster,
      category,
      search,
      stateKey,
      clusterOptions,
    });

    return interaction.editReply(presentation);
  } catch (err) {
    logger?.error?.(`[UpdatesCommand] Lỗi /updates: ${err.message}`);
    const content = '❌ Không thể tải danh sách bản cập nhật lúc này. Vui lòng thử lại sau.';
    if (interaction.deferred || interaction.replied) {
      return interaction.editReply({ content, embeds: [], components: [] });
    }
    return interaction.reply({ content, ...deferOpts });
  }
}

export default {
  data,
  autocomplete,
  execute,
};
