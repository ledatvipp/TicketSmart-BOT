import { requestLightAdminAiJson } from './aiLightAssistService.js';
import { normalizeDiscordEmbedMarkdown } from '../lib/discord.js';

export function stripThinkingTags(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  return rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

export const CATEGORY_HEADERS = Object.freeze({
  FEATURE: '✨ Tính Năng Mới',
  BUGFIX: '🐛 Sửa Lỗi & Khắc Phục',
  IMPROVEMENT: '⚡ Cải Tiến & Tối Ưu',
  SECURITY: '🛡️ Bảo Mật & An Toàn',
  BALANCE: '⚖️ Cân Bằng Gameplay',
  EVENT: '🎉 Sự Kiện & Hoạt Động',
  GENERAL: '📋 Cập Nhật Chung',
});

export function formatChangelogFallback(rawNotes, category = 'GENERAL', version = 'v1.0.0', title = '') {
  const cleanNotes = stripThinkingTags(rawNotes);
  const lines = cleanNotes
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (l.startsWith('-') || l.startsWith('*') || l.startsWith('•') ? l.replace(/^[•*]\s*/, '- ') : `- ${l}`))
    .join('\n');

  const categoryTitle = CATEGORY_HEADERS[category] || CATEGORY_HEADERS.GENERAL;
  const headerText = title ? `${version} — ${title}` : `${version} — ${categoryTitle}`;
  const content = normalizeDiscordEmbedMarkdown(
    `## [${headerText}]\n\n### ${categoryTitle}\n${lines || '- Cập nhật và tối ưu vận hành hệ thống định kỳ.'}`,
  );
  const firstBullet = lines.split('\n')[0]?.replace(/^[-*•]\s*/, '') || title || 'Cập nhật hệ thống';
  const summary = `Phiên bản ${version}: ${firstBullet}`.slice(0, 240);

  return { content, summary, aiRefined: true };
}

function extractDraftClusterLabel(item) {
  if (!item) return '';
  let tags = [];
  if (Array.isArray(item.tags)) {
    tags = item.tags;
  } else if (typeof item.tags === 'string' && item.tags.trim()) {
    try {
      const parsed = JSON.parse(item.tags);
      if (Array.isArray(parsed)) tags = parsed;
    } catch {
      tags = item.tags.split(',').map((t) => t.trim());
    }
  }

  for (const tag of tags) {
    const str = String(tag || '').trim();
    const match = /^(?:cụm|cluster)\s*:\s*(.+)$/i.exec(str);
    if (match?.[1]?.trim()) return match[1].trim();
  }

  const titleMatch = String(item.title || '').match(/^\[([^\]]+)\]/);
  return titleMatch?.[1]?.trim() || '';
}

export function synthesizeBroadcastFallback({ items = [], rawNotes = '', version = '', title = '' } = {}) {
  const effectiveVersion = (version || items[0]?.version || `v${new Date().toISOString().slice(2, 10).replace(/-/g, '.')}`).trim();
  const effectiveTitle = (title || items[0]?.title || 'Tổng Hợp Bản Cập Nhật Hệ Thống').trim();

  const grouped = {
    FEATURE: [],
    IMPROVEMENT: [],
    BUGFIX: [],
    GENERAL: [],
  };

  for (const item of items) {
    const cat = grouped[item?.category] ? item.category : 'GENERAL';
    const cluster = extractDraftClusterLabel(item);
    const clusterBadge = cluster
      ? `**[Cụm ${cluster}${item?.version ? ` · ${item.version}` : ''}]** `
      : '';
    const sourceText = stripThinkingTags(item?.rawNotes || item?.content || item?.title || '');
    const bullets = sourceText
      .split('\n')
      .map((l) => l.trim().replace(/^#+\s+.*$/, '').trim())
      .filter(Boolean)
      .map((l) => l.replace(/^[-*•]\s*/, '').trim())
      .filter((l) => Boolean(l) && !/^\[Cụm:\s*.+\]:$/i.test(l));

    if (bullets.length) {
      for (const b of bullets.slice(0, 8)) {
        if (clusterBadge) {
          const cleanLine = b.replace(new RegExp(`^\\*?\\*?\\[?(?:Cụm\\s+)?${cluster.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]?\\*?\\*?[:\\s-]*`, 'i'), '').trim() || b;
          grouped[cat].push(`${clusterBadge}${cleanLine}`);
        } else {
          grouped[cat].push(item.title && !b.toLowerCase().includes(item.title.toLowerCase()) ? `**${item.title}**: ${b}` : b);
        }
      }
    } else if (item?.title) {
      grouped[cat].push(`${clusterBadge}**${item.title}** (${item.version || effectiveVersion})`);
    }
  }

  if (rawNotes && String(rawNotes).trim()) {
    const extraBullets = stripThinkingTags(rawNotes)
      .split('\n')
      .map((l) => l.trim().replace(/^[-*•]\s*/, '').trim())
      .filter(Boolean);
    for (const b of extraBullets) {
      grouped.GENERAL.push(b);
    }
  }

  const sections = [];
  for (const [cat, entries] of Object.entries(grouped)) {
    const unique = [...new Set(entries)];
    if (!unique.length) continue;
    sections.push(`### ${CATEGORY_HEADERS[cat]}\n${unique.map((line) => `• ${line}`).join('\n')}`);
  }

  if (!sections.length) {
    sections.push(`### ${CATEGORY_HEADERS.GENERAL}\n• Nâng cấp hiệu năng và độ ổn định toàn hệ thống.`);
  }

  const totalPoints = Object.values(grouped).reduce((acc, arr) => acc + arr.length, 0) || 1;
  const summary = `Bản phát hành ${effectiveVersion} — ${effectiveTitle} gồm ${totalPoints} hạng mục nâng cấp, sửa lỗi và tối ưu trải nghiệm cộng đồng.`;
  const content = sections.join('\n\n');

  return {
    version: effectiveVersion,
    title: effectiveTitle,
    summary,
    content,
    aiRefined: true,
    modelUsed: 'deterministic-synthesizer',
  };
}

const REFINE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'summary', 'content'],
  properties: {
    title: { type: 'string' },
    summary: { type: 'string' },
    content: { type: 'string' },
  },
};

export async function refineChangelogWithAi({ rawNotes = '', content = '', category = 'GENERAL', version = 'v1.0.0', title = '', guildId = process.env.GUILD_ID } = {}) {
  const sourceNotes = String(rawNotes || content || '').trim();
  const fallback = formatChangelogFallback(sourceNotes, category, version, title);

  try {
    const response = await requestLightAdminAiJson({
      guildId,
      purpose: 'changelog-refine',
      maxTokens: 2400,
      timeoutMs: 22_000,
      schema: REFINE_SCHEMA,
      instructions:
        'Bạn là biên tập viên Release Notes chuyên nghiệp cho máy chủ Discord & Minecraft Việt Nam. Hãy gom gọn, làm đẹp ghi chú cập nhật thành Markdown rõ ràng (CHỈ dùng tối đa ### cho phân mục và • hoặc - cho các dòng chi tiết, tuyệt đối KHÔNG dùng #### hay ##### vì Discord không hỗ trợ heading cấp 4+), văn phong hiện đại, súc tích bằng tiếng Việt. Trả về đúng JSON theo schema.',
      userContent: JSON.stringify({
        version,
        title: title || 'Bản cập nhật mới',
        category,
        rawNotes: sourceNotes.slice(0, 3500),
      }),
    });

    if (response?.data?.content) {
      return {
        title: stripThinkingTags(response.data.title) || title || 'Bản cập nhật mới',
        summary: stripThinkingTags(response.data.summary) || fallback.summary,
        content: normalizeDiscordEmbedMarkdown(stripThinkingTags(response.data.content)),
        aiRefined: true,
        modelUsed: response.modelUsed || response.provider || 'ai',
      };
    }
  } catch {
    // Fallback an toàn khi không có khóa API hoặc mạng gián đoạn
  }

  return {
    title: title || 'Bản cập nhật mới',
    ...fallback,
    modelUsed: 'fallback',
  };
}

export async function synthesizeBroadcastChangelog({ items = [], rawNotes = '', version = '', title = '', guildId = process.env.GUILD_ID } = {}) {
  const fallback = synthesizeBroadcastFallback({ items, rawNotes, version, title });

  try {
    const response = await requestLightAdminAiJson({
      guildId,
      purpose: 'changelog-broadcast-summary',
      maxTokens: 2400,
      timeoutMs: 22_000,
      schema: REFINE_SCHEMA,
      instructions:
        'Bạn là chuyên gia biên tập bản tin Broadcast Changelog cho máy chủ Discord & Minecraft. Hãy tổng hợp các bản nháp changelog và ghi chú từ các Admin thành 1 thông báo phát hành ấn tượng, chuyên nghiệp bằng tiếng Việt. Yêu cầu: trường title phải thật gọn súc tích (dưới 68 ký tự) và KHÔNG gắn mã phiên bản vào cuối title; trường summary tóm gọn điểm nhấn trong 1–2 câu ngắn (dưới 145 ký tự) để hiển thị đẹp trên ảnh Banner; trường content chia rõ theo từng Cụm hoặc **[Tên Cụm]** kết hợp tiêu đề Markdown tối đa cấp 3 (### ✨ Tính Năng Mới, ### ⚡ Cải Tiến & Tối Ưu, ### 🐛 Sửa Lỗi & Khắc Phục — tuyệt đối KHÔNG dùng #### hay #####) và dấu đầu dòng • ngắn gọn. Trả về đúng JSON theo schema.',
      userContent: JSON.stringify({
        version: fallback.version,
        title: fallback.title,
        draftItems: items.slice(0, 20).map((it) => ({
          version: it.version,
          title: it.title,
          category: it.category,
          tags: it.tags,
          notes: (it.rawNotes || it.content || '').slice(0, 800),
          author: it.authorName,
        })),
        extraNotes: String(rawNotes || '').slice(0, 2000),
      }),
    });

    if (response?.data?.content) {
      return {
        version: fallback.version,
        title: stripThinkingTags(response.data.title) || fallback.title,
        summary: stripThinkingTags(response.data.summary) || fallback.summary,
        content: normalizeDiscordEmbedMarkdown(stripThinkingTags(response.data.content)),
        aiRefined: true,
        modelUsed: response.modelUsed || response.provider || 'ai',
      };
    }
  } catch {
    // Fallback an toàn khi AI provider chưa cấu hình
  }

  return fallback;
}
