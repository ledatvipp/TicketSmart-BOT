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

function extractDraftClusterLabels(item) {
  if (!item) return [];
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

  const out = [];
  const seen = new Set();
  for (const tag of tags) {
    const str = String(tag || '').trim();
    const match = /^(?:cụm|cluster)\s*:\s*(.+)$/i.exec(str);
    if (!match?.[1]?.trim()) continue;
    for (const part of match[1].split(/[,&|;]+/)) {
      const clean = part.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
  }
  if (out.length) return out;

  const titleMatch = String(item.title || '').match(/^\[([^\]]+)\]/);
  if (titleMatch?.[1]?.trim()) {
    return titleMatch[1]
      .split(/[,&|;]+/)
      .map((s) => s.replace(/^(?:cụm|cluster)\s*:\s*/i, '').trim())
      .filter(Boolean);
  }
  return [];
}

function extractDraftClusterLabel(item) {
  return extractDraftClusterLabels(item).join(' & ');
}

const CATEGORY_HEADING_RE =
  /^###?\s*(?:[✨⚡🐛🛡️⚖️🎉📋🔧🚀]\uFE0F?\s*)?(?:Tính\s*Năng\s*Mới|Cải\s*Tiến(?:\s*&\s*Tối\s*Ưu)?|Sửa\s*Lỗi(?:\s*&\s*Khắc\s*Phục)?|Bảo\s*Mật(?:\s*&\s*An\s*Toàn)?|Cân\s*Bằng(?:\s*Gameplay)?|Sự\s*Kiện(?:\s*&\s*Hoạt\s*Động)?|Cập\s*Nhật\s*Chung).*$/iu;

/**
 * Chuẩn hóa thứ bậc Markdown cho Broadcast Changelog trên Discord:
 * - Tên Cụm / Server luôn là H2 (`## 🌐 Tên Cụm`) -> chữ TO, nổi bật nhất
 * - Nhãn danh mục (Tính Năng Mới / Cải Tiến / Sửa Lỗi...) là **Bold** -> nhỏ hơn tên Cụm
 * - Giữ nguyên 100% inline Discord Markdown (`code`, **bold**, ||spoiler||, *italic*, ~~strike~~, __underline__)
 */
export function normalizeBroadcastClusterHierarchy(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  const lines = normalizeDiscordEmbedMarkdown(rawText).split(/\r?\n/);
  let inCodeBlock = false;
  const result = [];

  for (const rawLine of lines) {
    if (/^\s*```/.test(rawLine)) {
      inCodeBlock = !inCodeBlock;
      result.push(rawLine);
      continue;
    }
    if (inCodeBlock) {
      result.push(rawLine);
      continue;
    }

    const trimmed = rawLine.trim();

    // 1) Dòng chỉ là tên cụm: **[SkyFree]**, [SkyFree], ### 🌐 Cụm: SkyFree, ### [SkyFree], ## 🌐 Cụm: SkyFree
    const bracketOnly = /^(?:\*\*|__)?\[([^\]\n]{1,60})\](?:\*\*|__)?$/.exec(trimmed);
    const headingCluster = /^#{1,3}\s*(?:🌐\s*)?(?:Cụm\s*:\s*)?\[?([^\[\]\n]{1,60})\]?$/i.exec(trimmed);
    if (bracketOnly && !/^https?:/i.test(bracketOnly[1])) {
      const label = bracketOnly[1].replace(/^(?:cụm|cluster)\s*:\s*/i, '').replace(/,/g, ' & ').replace(/\s{2,}/g, ' ').trim();
      if (label && !/^(?:phiên bản|tổng hợp|mới|hot|lưu ý)$/i.test(label)) {
        if (result.length > 0 && result[result.length - 1] !== '') result.push('');
        result.push(`## 🌐 ${label}`);
        continue;
      }
    } else if (headingCluster && /^#{1,3}\s*(?:🌐|Cụm\s*:|\[)/i.test(trimmed)) {
      const label = headingCluster[1].replace(/^(?:cụm|cluster)\s*:\s*/i, '').replace(/\s*[—–-]\s*.*$/, '').replace(/\*\*/g, '').trim();
      if (label) {
        if (result.length > 0 && result[result.length - 1] !== '') result.push('');
        result.push(`## 🌐 ${label}`);
        continue;
      }
    }

    // 2) Heading danh mục -> hạ xuống **Bold** để NHỎ HƠN tên Cụm (##)
    if (CATEGORY_HEADING_RE.test(trimmed)) {
      const inner = trimmed.replace(/^#{1,3}\s*/, '').replace(/^\*\*(.+)\*\*$/, '$1').trim();
      if (result.length > 0 && result[result.length - 1] !== '' && !result[result.length - 1].startsWith('## 🌐 ')) {
        result.push('');
      }
      result.push(`**${inner}**`);
      continue;
    }

    // 3) Heading tiêu đề hạng mục con dạng `### 📌 ...` -> hạ xuống **Bold**
    if (/^###\s*📌\s+/.test(trimmed)) {
      const inner = trimmed.replace(/^###\s*/, '').replace(/\*\*/g, '').trim();
      result.push(`**${inner}**`);
      continue;
    }

    // 4) Đưa dòng trống thừa về chuẩn gọn
    if (trimmed === '') {
      if (result.length > 0 && result[result.length - 1] !== '') result.push('');
      continue;
    }

    // 5) Chuẩn hóa gạch đầu dòng (giữ nguyên toàn bộ format inline `code`, **bold**, ||spoiler||)
    if (/^[-*]\s+/.test(trimmed) && !/^\*\*/.test(trimmed)) {
      result.push(`• ${trimmed.replace(/^[-*]\s+/, '')}`);
      continue;
    }

    result.push(rawLine.trimEnd());
  }

  return result.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function synthesizeBroadcastFallback({ items = [], rawNotes = '', version = '', title = '' } = {}) {
  const effectiveVersion = (version || items[0]?.version || `v${new Date().toISOString().slice(2, 10).replace(/-/g, '.')}`).trim();
  const effectiveTitle = (title || items[0]?.title || 'Tổng Hợp Bản Cập Nhật Hệ Thống').trim();

  // Gom theo TỪNG CỤM TRƯỚC -> bên trong mỗi cụm gom theo Danh mục (FEATURE/IMPROVEMENT/BUGFIX/...)
  const byCluster = new Map();
  let totalPoints = 0;

  for (const item of items) {
    const cat = CATEGORY_HEADERS[item?.category] ? item.category : 'GENERAL';
    const clusterName = extractDraftClusterLabel(item) || 'Toàn Hệ Thống';
    if (!byCluster.has(clusterName)) {
      byCluster.set(clusterName, new Map());
    }
    const catMap = byCluster.get(clusterName);
    if (!catMap.has(cat)) catMap.set(cat, []);

    const sourceText = stripThinkingTags(item?.rawNotes || item?.content || item?.title || '');
    const bullets = sourceText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => Boolean(l) && !/^#{1,3}\s*(?:🌐\s*)?Cụm\s*:/i.test(l) && !/^##\s*🌐\s+/.test(l) && !/^\[Cụm:\s*.+\]:$/i.test(l) && !/^\*\*📌.+\*\*$/.test(l))
      .map((l) => l.replace(/^[-*•]\s+/, '').trim())
      .filter(Boolean);

    if (bullets.length) {
      for (const b of bullets.slice(0, 12)) {
        catMap.get(cat).push(b);
        totalPoints += 1;
      }
    } else if (item?.title) {
      catMap.get(cat).push(item.title.replace(/^\[[^\]]+\]\s*/, '').trim());
      totalPoints += 1;
    }
  }

  if (rawNotes && String(rawNotes).trim()) {
    const extraBullets = stripThinkingTags(rawNotes)
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^[-*•]\s+/, '').trim())
      .filter(Boolean);
    if (extraBullets.length) {
      if (!byCluster.has('Toàn Hệ Thống')) byCluster.set('Toàn Hệ Thống', new Map());
      const catMap = byCluster.get('Toàn Hệ Thống');
      if (!catMap.has('GENERAL')) catMap.set('GENERAL', []);
      for (const b of extraBullets) {
        catMap.get('GENERAL').push(b);
        totalPoints += 1;
      }
    }
  }

  const sections = [];
  for (const [clusterName, catMap] of byCluster.entries()) {
    const catBlocks = [];
    for (const [cat, entries] of catMap.entries()) {
      const unique = [...new Set(entries)];
      if (!unique.length) continue;
      catBlocks.push(`**${CATEGORY_HEADERS[cat]}**\n${unique.map((line) => `• ${line}`).join('\n')}`);
    }
    if (catBlocks.length) {
      sections.push(`## 🌐 ${clusterName}\n${catBlocks.join('\n\n')}`);
    }
  }

  if (!sections.length) {
    sections.push(`## 🌐 Toàn Hệ Thống\n**${CATEGORY_HEADERS.GENERAL}**\n• Nâng cấp hiệu năng và độ ổn định toàn hệ thống.`);
    totalPoints = 1;
  }

  const summary = `Bản phát hành ${effectiveVersion} — ${effectiveTitle} gồm ${totalPoints} hạng mục nâng cấp, sửa lỗi và tối ưu trải nghiệm cộng đồng.`;
  const content = normalizeBroadcastClusterHierarchy(sections.join('\n\n'));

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
        'Bạn là biên tập viên Release Notes chuyên nghiệp cho máy chủ Discord & Minecraft Việt Nam. Hãy gom gọn, làm đẹp ghi chú cập nhật thành Markdown rõ ràng, văn phong hiện đại, súc tích bằng tiếng Việt. BẮT BUỘC GIỮ NGUYÊN mọi định dạng Discord Markdown do Admin nhập (ví dụ `code`, **in đậm**, ||spoiler||, *in nghiêng*, ~~gạch ngang~~, __gạch chân__). Dùng tối đa ## cho tên cụm (vd: `## 🌐 Skyblock`), **Bold** cho tên danh mục (vd: `**✨ Tính Năng Mới**`) và • cho từng dòng chi tiết; tuyệt đối KHÔNG dùng #### hay #####. Trả về đúng JSON theo schema.',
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
        'Bạn là chuyên gia biên tập bản tin Broadcast Changelog cho máy chủ Discord & Minecraft. Hãy tổng hợp các bản nháp và ghi chú thành 1 thông báo phát hành ấn tượng, rõ ràng, dễ đọc bằng tiếng Việt. Quy tắc bắt buộc:\n1) trường title gọn súc tích (dưới 68 ký tự), KHÔNG gắn mã phiên bản vào cuối title.\n2) trường summary tóm gọn điểm nhấn trong 1–2 câu ngắn (dưới 145 ký tự) để hiển thị đẹp trên Banner.\n3) trường content PHẢI gom theo TỪNG CỤM TRƯỚC, sau đó mới chia theo danh mục. TÊN CỤM dùng heading cấp 2 TO NHẤT: `## 🌐 Tên Cụm` (nếu 1 hạng mục áp dụng 2 cụm thì ghi `## 🌐 Skyblock & SkyFree`). DANH MỤC bên trong dùng chữ đậm nhỏ hơn: `**✨ Tính Năng Mới**`, `**⚡ Cải Tiến & Tối Ưu**`, `**🐛 Sửa Lỗi & Khắc Phục**` (tuyệt đối KHÔNG dùng ### cho danh mục và KHÔNG dùng **[Tên Cụm]** bé hơn danh mục!). Từng ý dùng dấu đầu dòng `• `.\n4) BẮT BUỘC GIỮ NGUYÊN mọi định dạng Discord Markdown do Admin nhập như `code`, **in đậm**, ||spoiler||, *in nghiêng*, ~~gạch ngang~~, __gạch chân__.\n5) Cách 1 dòng trống giữa các cụm cho thoáng. Trả về đúng JSON theo schema.',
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
        content: normalizeBroadcastClusterHierarchy(stripThinkingTags(response.data.content)),
        aiRefined: true,
        modelUsed: response.modelUsed || response.provider || 'ai',
      };
    }
  } catch {
    // Fallback an toàn khi AI provider chưa cấu hình
  }

  return fallback;
}
