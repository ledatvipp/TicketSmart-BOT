import {
  AttachmentBuilder,
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} from 'discord.js';
import { randomUUID } from 'node:crypto';
import { BotGuard } from '../security/botGuard.js';
import apiClient from '../utils/api.js';
import { renderAnnouncementBannerPng, resolveAnnouncementTheme } from '../utils/changelog-banner.js';
import logger from '../utils/logger.js';

const MENTION_CHOICES = [
  { name: 'Không ping (Im lặng)', value: 'none' },
  { name: 'Ping @here (Thành viên đang online)', value: 'here' },
  { name: 'Ping @everyone (Toàn bộ Server)', value: 'everyone' },
];

const TONE_CHOICES = [
  { name: '🏛️ Chuyên nghiệp & Trang trọng', value: 'chuyen_nghiep' },
  { name: '🔥 Hào hứng & Sự kiện sôi nổi', value: 'hao_hung' },
  { name: '🚨 Khẩn cấp & Bảo trì quan trọng', value: 'khan_cap' },
  { name: '💚 Thân thiện & Gần gũi', value: 'than_thien' },
];

function parseHexColor(input, fallback = 0x5865F2) {
  const clean = String(input || '').trim().replace(/^#/, '');
  return /^[0-9A-Fa-f]{6}$/.test(clean) ? Number.parseInt(clean, 16) : fallback;
}

function isValidHttpImage(url) {
  if (!url) return false;
  try {
    const parsed = new URL(String(url).trim());
    return ['http:', 'https:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

export const data = new SlashCommandBuilder()
  .setName('announce')
  .setDescription('Phát thông báo Embed chuyên nghiệp hoặc nhờ AI (MiniMax / OpenRouter) biên tập')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sc) =>
    sc
      .setName('send')
      .setDescription('Gửi trực tiếp thông báo Embed vào kênh chỉ định')
      .addChannelOption((o) =>
        o
          .setName('channel')
          .setDescription('Kênh nhận thông báo')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true)
      )
      .addStringOption((o) =>
        o.setName('title').setDescription('Tiêu đề thông báo').setMaxLength(150).setRequired(true)
      )
      .addStringOption((o) =>
        o.setName('content').setDescription('Nội dung thông báo (hỗ trợ xuống dòng bằng \\n)').setMaxLength(3500).setRequired(true)
      )
      .addStringOption((o) =>
        o.setName('mention').setDescription('Chế độ ping thông báo').addChoices(...MENTION_CHOICES)
      )
      .addStringOption((o) =>
        o.setName('color').setDescription('Mã màu Hex (VD: #5865F2, #2ECC71, #F59E0B)').setMaxLength(10)
      )
      .addStringOption((o) =>
        o.setName('image_url').setDescription('Link ảnh Banner đính kèm (http/https)').setMaxLength(500)
      )
  )
  .addSubcommand((sc) =>
    sc
      .setName('ai')
      .setDescription('Nhờ AI soạn thông báo + tạo Banner Vàng Cam tự động, xem trước rồi đăng')
      .addChannelOption((o) =>
        o
          .setName('channel')
          .setDescription('Kênh dự kiến đăng thông báo')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true)
      )
      .addStringOption((o) =>
        o
          .setName('topic')
          .setDescription('Ý chính cần thông báo (VD: Bảo trì cụm Skyblock 22h tối nay 30p, tặng quà đền bù)')
          .setMaxLength(1500)
          .setRequired(true)
      )
      .addStringOption((o) =>
        o.setName('tone').setDescription('Phong cách văn bản').addChoices(...TONE_CHOICES)
      )
      .addStringOption((o) =>
        o.setName('cluster').setDescription('Tên Cụm máy chủ (VD: Skyblock, Survival, Toàn Server)').setMaxLength(50)
      )
      .addStringOption((o) =>
        o.setName('mention').setDescription('Chế độ ping khi đăng').addChoices(...MENTION_CHOICES)
      )
      .addStringOption((o) =>
        o.setName('image_url').setDescription('Link ảnh Banner đính kèm (http/https)').setMaxLength(500)
      )
  );

function buildAnnouncementPayload({ title, content, footer, colorHex, imageUrl, mentionMode, guild, author }) {
  const embed = new EmbedBuilder()
    .setColor(parseHexColor(colorHex, 0x5865F2))
    .setTitle(title)
    .setDescription(content.replace(/\\n/g, '\n'))
    .setFooter({
      text: footer || `${guild?.name || 'Server'} • Thông báo bởi ${author.displayName || author.username}`,
      iconURL: guild?.iconURL?.() || undefined,
    })
    .setTimestamp();

  if (isValidHttpImage(imageUrl)) {
    embed.setImage(imageUrl.trim());
  }

  const mentionContent =
    mentionMode === 'everyone' ? '@everyone' : mentionMode === 'here' ? '@here' : undefined;
  const allowedMentions =
    mentionMode === 'everyone' || mentionMode === 'here'
      ? { parse: ['everyone'] }
      : { parse: [] };

  return {
    ...(mentionContent ? { content: mentionContent } : {}),
    embeds: [embed],
    allowedMentions,
  };
}

export async function execute(interaction) {
  await interaction.deferReply({ ephemeral: true });

  if (!interaction.guildId || !interaction.guild) {
    return interaction.editReply('❌ Lệnh này chỉ dùng trong máy chủ Discord.');
  }

  if (
    !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) &&
    !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
  ) {
    return interaction.editReply('❌ Bạn cần quyền **Manage Server** hoặc **Administrator** để phát thông báo.');
  }

  const sub = interaction.options.getSubcommand();
  const targetChannel = interaction.options.getChannel('channel', true);
  const mentionMode = interaction.options.getString('mention') || 'none';
  const imageUrl = interaction.options.getString('image_url') || '';

  const rateCheck = BotGuard.checkAdminCommandRateLimit(interaction.user.id, `announce:${sub}`, {
    maxActions: 4,
    windowMs: 30_000,
  });
  if (!rateCheck.allowed) {
    return interaction.editReply({ content: rateCheck.reason, allowedMentions: { parse: [] } });
  }

  try {
    if (sub === 'send') {
      const title = BotGuard.sanitizeInput(interaction.options.getString('title', true), { maxLength: 150 });
      const content = BotGuard.sanitizeInput(interaction.options.getString('content', true), { maxLength: 3500 });
      const colorHex = interaction.options.getString('color') || '#5865F2';

      const payload = buildAnnouncementPayload({
        title,
        content,
        footer: `${interaction.guild.name} • Ban Quản Trị`,
        colorHex,
        imageUrl,
        mentionMode,
        guild: interaction.guild,
        author: interaction.user,
      });

      const sent = await targetChannel.send(payload);
      return interaction.editReply({
        content: `✅ Đã phát thông báo thành công vào kênh <#${targetChannel.id}>! ([Xem tin nhắn](${sent.url}))`,
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'ai') {
      const aiLimit = BotGuard.checkAiCommandRateLimit(interaction.user.id);
      if (!aiLimit.allowed) {
        return interaction.editReply({ content: aiLimit.reason, allowedMentions: { parse: [] } });
      }

      const topic = interaction.options.getString('topic', true);
      const tone = interaction.options.getString('tone') || 'chuyen_nghiep';
      const cluster = interaction.options.getString('cluster') || '';

      const resp = await apiClient.post('/api/intelligence/bot/admin-assist', {
        mode: 'ComposeAnnouncement',
        guildId: interaction.guildId,
        topic,
        tone,
        cluster,
      });

      const composed = resp.data?.data;
      if (!composed) {
        return interaction.editReply('❌ Không nhận được bản thảo từ AI. Vui lòng thử lại.');
      }

      let renderedBanner = null;
      if (!isValidHttpImage(imageUrl)) {
        try {
          renderedBanner = await renderAnnouncementBannerPng({
            title: composed.title,
            content: composed.content,
            cluster: cluster || 'Toàn Server',
            tone,
            authorName: interaction.user.displayName || interaction.user.username,
            serverName: interaction.guild?.name || 'IS7MC NETWORK',
            theme: resolveAnnouncementTheme(tone),
          });
        } catch (renderErr) {
          logger.warn(`[Command /announce ai] Không tạo được ảnh Banner tự động: ${renderErr.message}`);
        }
      }

      let includeBanner = Boolean(renderedBanner);
      const confirmKey = `announce_ai:${randomUUID()}`;

      const buildPreviewState = () => {
        const effectiveImage = isValidHttpImage(imageUrl)
          ? imageUrl
          : includeBanner && renderedBanner
            ? `attachment://${renderedBanner.fileName}`
            : '';
        const payload = buildAnnouncementPayload({
          title: composed.title,
          content: composed.content,
          footer: composed.footer,
          colorHex: composed.colorHex,
          imageUrl: effectiveImage,
          mentionMode,
          guild: interaction.guild,
          author: interaction.user,
        });
        const files = !isValidHttpImage(imageUrl) && includeBanner && renderedBanner
          ? [new AttachmentBuilder(renderedBanner.buffer, { name: renderedBanner.fileName })]
          : [];

        const buttons = [
          new ButtonBuilder()
            .setCustomId(`${confirmKey}:publish`)
            .setLabel(`✅ Đăng vào #${targetChannel.name}`.slice(0, 80))
            .setStyle(ButtonStyle.Success),
        ];
        if (renderedBanner && !isValidHttpImage(imageUrl)) {
          buttons.push(
            new ButtonBuilder()
              .setCustomId(`${confirmKey}:toggle_banner`)
              .setLabel(includeBanner ? '🖼️ Bỏ ảnh Banner' : '🎨 Kèm ảnh Banner')
              .setStyle(ButtonStyle.Secondary)
          );
        }
        buttons.push(
          new ButtonBuilder()
            .setCustomId(`${confirmKey}:cancel`)
            .setLabel('❌ Hủy bỏ')
            .setStyle(ButtonStyle.Secondary)
        );
        return { payload, files, row: new ActionRowBuilder().addComponents(...buttons) };
      };

      const initialState = buildPreviewState();
      const previewMsg = await interaction.editReply({
        content: `✨ **Bản Xem Trước Thông Báo (Biên tập bởi \`${composed.modelUsed}\`)**\n📍 **Kênh đích:** <#${targetChannel.id}> • **Chế độ Ping:** \`${mentionMode}\`\n👉 Kiểm tra nội dung bên dưới và nhấn nút để phát sóng:`,
        embeds: initialState.payload.embeds,
        files: initialState.files,
        components: [initialState.row],
        allowedMentions: { parse: [] },
      });

      try {
        while (true) {
          const click = await previewMsg.awaitMessageComponent({
            componentType: ComponentType.Button,
            time: 120_000,
            filter: (i) =>
              i.user.id === interaction.user.id &&
              [`${confirmKey}:publish`, `${confirmKey}:toggle_banner`, `${confirmKey}:cancel`].includes(i.customId),
          });
          await click.deferUpdate();

          if (click.customId === `${confirmKey}:toggle_banner`) {
            includeBanner = !includeBanner;
            const nextState = buildPreviewState();
            await interaction.editReply({
              content: `✨ **Bản Xem Trước Thông Báo (Biên tập bởi \`${composed.modelUsed}\`)**\n📍 **Kênh đích:** <#${targetChannel.id}> • **Chế độ Ping:** \`${mentionMode}\` • **Banner:** ${includeBanner ? 'Đang bật' : 'Đã ẩn'}`,
              embeds: nextState.payload.embeds,
              files: nextState.files,
              attachments: nextState.files.length ? undefined : [],
              components: [nextState.row],
              allowedMentions: { parse: [] },
            });
            continue;
          }

          if (click.customId === `${confirmKey}:cancel`) {
            return interaction.editReply({
              content: '🗑️ Đã hủy đăng bản thảo thông báo.',
              components: [],
            });
          }

          const finalState = buildPreviewState();
          const sent = await targetChannel.send({
            ...finalState.payload,
            ...(finalState.files.length ? { files: finalState.files } : {}),
          });
          return interaction.editReply({
            content: `🎉 **Đã phát sóng thông báo thành công vào <#${targetChannel.id}>!** ([Mở tin nhắn](${sent.url}))`,
            embeds: finalState.payload.embeds,
            files: finalState.files,
            components: [],
            allowedMentions: { parse: [] },
          });
        }
      } catch {
        return interaction.editReply({
          content: '⏳ Đã hết thời gian chờ xác nhận đăng thông báo (120s). Bản xem trước vẫn được giữ lại.',
          components: [],
        });
      }
    }
  } catch (error) {
    logger.error(`[Command /announce ${sub}] Lỗi:`, error.message);
    return interaction.editReply({ content: `❌ Lỗi phát thông báo: ${error.message}`, components: [] });
  }
}
