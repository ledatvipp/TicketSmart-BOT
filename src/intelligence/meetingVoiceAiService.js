import { decryptSecret } from '../lib/secrets.js';
import { requestLightAdminAiText } from './aiLightAssistService.js';
import { stripThinkingTags } from './aiChangelogService.js';

export const OPENROUTER_CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const GROQ_AUDIO_TRANSCRIPTIONS_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const DEFAULT_OPENROUTER_AUDIO_MODELS = [
  'google/gemini-2.0-flash-001',
  'google/gemini-2.5-flash',
];
export const DEFAULT_GROQ_STT_MODEL = 'whisper-large-v3-turbo';

// Danh sách câu ảo giác phổ biến của Whisper / LLM khi gặp khoảng lặng hoặc nhiễu mic
const HALLUCINATION_PATTERNS = [
  /^hãy\s+subscribe/i,
  /cảm\s+ơn\s+các\s+bạn\s+đã\s+(xem|theo\s+dõi|lắng\s+nghe)/i,
  /hẹn\s+gặp\s+lại\s+các\s+bạn\s+trong\s+những\s+video/i,
  /đừng\s+quên\s+(nhấn\s+)?(like|đăng\s+ký|subscribe)/i,
  /subtitles?\s+by/i,
  /amara\.org/i,
  /ghiền\s+mì\s+gõ/i,
  /la\s+la\s+school/i,
  /^\[(im\s*lặng|silence|music|âm\s*nhạc|tiếng\s*ồn|noise|không\s*có\s*tiếng.*)\]$/i,
  /^(không\s+có\s+(tiếng\s+nói|âm\s+thanh|lời\s+thoại)|đoạn\s+âm\s+thanh\s+(trống|im\s+lặng)).*$/i,
];

/**
 * Làm sạch kết quả STT và lọc bỏ ảo giác khi âm thanh rỗng/nhiễu
 */
export function cleanTranscriptSnippet(rawText, speakerName = '') {
  if (!rawText) return '';
  let text = stripThinkingTags(String(rawText || '')).trim();

  // Gỡ bọc ngoặc kép hoặc code fence nếu model trả thừa
  text = text.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/i, '').trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('“') && text.endsWith('”'))) {
    text = text.slice(1, -1).trim();
  }

  // Nếu model tự lặp lại tên người nói ở đầu câu: "[Admin]: Alo" -> "Alo"
  if (speakerName) {
    const escaped = speakerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`^\\[?${escaped}\\]?\\s*:\\s*`, 'i'), '').trim();
  }

  if (!text || text === '""' || text === "''") return '';

  for (const pattern of HALLUCINATION_PATTERNS) {
    if (pattern.test(text)) return '';
  }

  // Loại bỏ chuỗi chỉ toàn dấu câu hoặc ký tự đơn lẻ vô nghĩa
  const alphaNum = text.replace(/[^\p{L}\p{N}]/gu, '');
  if (alphaNum.length < 2) return '';

  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Giải mã OpenRouter API Key từ DB Dashboard (AiProviderCredential) hoặc biến môi trường
 */
export async function resolveOpenRouterApiKey(config = {}) {
  const guildId = String(config?.guildId || process.env.GUILD_ID || '').trim();
  try {
    const { prisma } = await import('../lib/db.js');
    let row = null;
    if (guildId) {
      row = await prisma.aiProviderCredential.findUnique({
        where: { guildId_provider: { guildId, provider: 'openrouter' } },
      });
    }
    if (!row) {
      row = await prisma.aiProviderCredential.findFirst({
        where: { provider: 'openrouter' },
        orderBy: { updatedAt: 'desc' },
      });
    }
    if (row?.apiKeyCiphertext) {
      const decrypted = String(decryptSecret(row.apiKeyCiphertext) || '').trim();
      if (decrypted) return decrypted;
    }
  } catch {
    // Bỏ qua lỗi DB trong môi trường test hoặc trước khi init
  }

  const envKey = String(process.env.OPENROUTER_API_KEY || '').trim();
  return envKey || '';
}

function extractChatCompletionText(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

/**
 * Chuyển đổi gói WAV 16kHz Mono thành văn bản tiếng Việt
 * Ưu tiên Groq Whisper (nếu có GROQ_API_KEY), mặc định dùng OpenRouter Multimodal Audio
 */
export async function transcribeMeetingAudioWav(wavBuffer, options = {}) {
  if (!Buffer.isBuffer(wavBuffer) || wavBuffer.length <= 44) {
    return { text: '', provider: 'none', model: '' };
  }

  const {
    speakerName = 'Thành viên',
    meetingTitle = 'Cuộc họp nội bộ',
    config = {},
    fetchImpl = globalThis.fetch,
  } = options;

  // 1. Nhánh Groq Whisper (Tùy chọn nếu cấu hình GROQ_API_KEY)
  const groqKey = String(process.env.GROQ_API_KEY || '').trim();
  if (groqKey && typeof FormData !== 'undefined' && typeof Blob !== 'undefined') {
    const groqModel = String(process.env.GROQ_STT_MODEL || DEFAULT_GROQ_STT_MODEL).trim();
    try {
      const form = new FormData();
      form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', groqModel);
      form.append('language', 'vi');
      form.append('response_format', 'json');
      form.append('temperature', '0');

      const res = await fetchImpl(GROQ_AUDIO_TRANSCRIPTIONS_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${groqKey}` },
        body: form,
        signal: AbortSignal.timeout(25_000),
      });

      if (res.ok) {
        const data = await res.json();
        const cleaned = cleanTranscriptSnippet(data?.text || '', speakerName);
        return { text: cleaned, provider: 'groq', model: groqModel };
      }
    } catch {
      // Tự động fallback sang OpenRouter bên dưới
    }
  }

  // 2. Nhánh mặc định: OpenRouter Multimodal Audio (tận dụng sẵn OpenRouter API Key)
  const openRouterKey = options.openRouterApiKey || (await resolveOpenRouterApiKey(config));
  if (!openRouterKey) {
    return { text: '', provider: 'unconfigured', model: '' };
  }

  const preferredModel = String(
    process.env.OPENROUTER_AUDIO_MODEL || config?.openRouterAudioModel || DEFAULT_OPENROUTER_AUDIO_MODELS[0]
  ).trim();
  const candidateModels = [...new Set([preferredModel, ...DEFAULT_OPENROUTER_AUDIO_MODELS].filter(Boolean))];
  const base64Audio = wavBuffer.toString('base64');

  const referer = String(process.env.OPENROUTER_HTTP_REFERER || process.env.PUBLIC_BASE_URL || '').trim();
  const appTitle = String(process.env.OPENROUTER_APP_TITLE || 'IS7MC Meeting Secretary').trim().slice(0, 80);

  const prompt = [
    `Hãy chép lời chính xác đoạn âm thanh tiếng Việt này của "${speakerName}" trong cuộc họp "${meetingTitle}".`,
    'Yêu cầu bắt buộc:',
    '- Chỉ trả về đúng lời nói bằng văn bản tiếng Việt tự nhiên (giữ nguyên thuật ngữ Minecraft, Discord, plugin, server nếu có).',
    '- Nếu chỉ có tiếng ồn, tiếng thở, tiếng gõ phím, nhạc hoặc im lặng không nghe rõ chữ: trả về đúng chuỗi rỗng "".',
    '- Không thêm tên người nói ở đầu câu, không giải thích, không bịa thêm từ.',
  ].join('\n');

  let lastError = null;
  for (const model of candidateModels) {
    try {
      const res = await fetchImpl(OPENROUTER_CHAT_COMPLETIONS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${openRouterKey}`,
          'Content-Type': 'application/json',
          ...(referer ? { 'HTTP-Referer': referer } : {}),
          ...(appTitle ? { 'X-OpenRouter-Title': appTitle } : {}),
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 600,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                {
                  type: 'input_audio',
                  input_audio: {
                    data: base64Audio,
                    format: 'wav',
                  },
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(30_000),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        lastError = new Error(`OpenRouter Audio HTTP ${res.status}: ${errBody.slice(0, 180)}`);
        // Thử model kế tiếp nếu model hiện tại không hỗ trợ audio hoặc bị lỗi 4xx/5xx
        continue;
      }

      const data = await res.json();
      const raw = extractChatCompletionText(data);
      const cleaned = cleanTranscriptSnippet(raw, speakerName);
      return { text: cleaned, provider: 'openrouter', model };
    } catch (err) {
      lastError = err;
    }
  }

  if (lastError && process.env.NODE_ENV !== 'test') {
    console.warn('[MeetingVoiceAI] Không thể chép lời đoạn âm thanh:', lastError.message);
  }
  return { text: '', provider: 'error', model: candidateModels[0] || '' };
}

/**
 * Định dạng mốc giờ HH:mm:ss theo múi giờ Asia/Bangkok
 */
export function formatBangkokClock(date) {
  if (!date) return '00:00:00';
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '00:00:00';
  return d.toLocaleTimeString('vi-VN', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * Định dạng 1 dòng lời thoại chuẩn: [21:04:12] AdminA: Nội dung phát biểu
 */
export function formatTranscriptLine(segment) {
  if (!segment?.content) return '';
  const clock = formatBangkokClock(segment.startedAt || segment.createdAt || new Date());
  const speaker = String(segment.speakerName || segment.discordName || segment.speakerId || segment.discordId || 'Thành viên').trim();
  return `[${clock}] ${speaker}: ${String(segment.content).trim()}`;
}

/**
 * Xuất toàn bộ biên bản lời thoại (Transcript) thành nội dung file .txt sạch đẹp
 */
export function formatTranscriptDocument(meeting = {}, segments = []) {
  const scheduledStr = meeting.scheduledAt
    ? new Date(meeting.scheduledAt).toLocaleString('vi-VN', { timeZone: 'Asia/Bangkok' })
    : 'Chưa rõ';
  const endedStr = meeting.endedAt
    ? new Date(meeting.endedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Bangkok' })
    : new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Bangkok' });

  const lines = Array.isArray(segments)
    ? segments.map((seg) => formatTranscriptLine(seg)).filter(Boolean)
    : [];

  const body = lines.length > 0
    ? lines.join('\n')
    : (meeting.transcriptText ? String(meeting.transcriptText).trim() : '(Không ghi nhận được đoạn hội thoại giọng nói nào trong phiên họp)');

  return [
    '============================================================',
    `BIÊN BẢN LỜI THOẠI CUỘC HỌP: ${meeting.title || 'Cuộc họp nội bộ'}`,
    `Mã cuộc họp : ${meeting.id || 'N/A'}`,
    `Lịch họp    : ${scheduledStr} (Giờ Bangkok)`,
    `Kết thúc    : ${endedStr} (Giờ Bangkok)`,
    `Số lượt nói : ${lines.length}`,
    '============================================================',
    '',
    body,
    '',
  ].join('\n');
}

/**
 * Biên bản dự phòng có cấu trúc đầy đủ 5 mục nếu AI Provider chưa cấu hình hoặc gián đoạn
 */
export function buildFallbackMeetingMinutes(meeting = {}, attendees = [], segments = []) {
  const attended = attendees.filter((a) => a.status === 'ATTENDED');
  const excused = attendees.filter((a) => a.status === 'EXCUSED');
  const absent = attendees.filter((a) => a.status === 'ABSENT');
  const totalPenalties = absent.reduce((sum, a) => sum + (a.penaltyAmount || 0), 0);
  const formattedDate = meeting.scheduledAt
    ? new Date(meeting.scheduledAt).toLocaleString('vi-VN', { timeZone: 'Asia/Bangkok' })
    : 'Chưa rõ';

  const speakerStats = new Map();
  for (const seg of segments) {
    if (!seg?.content) continue;
    const name = seg.speakerName || seg.discordName || seg.speakerId || seg.discordId || 'Thành viên';
    speakerStats.set(name, (speakerStats.get(name) || 0) + 1);
  }

  const speakerSummary = speakerStats.size > 0
    ? [...speakerStats.entries()].map(([name, count]) => `${name} (${count} lượt phát biểu)`).join(', ')
    : 'Chưa có dữ liệu phát biểu thoại';

  const highlightLines = segments
    .filter((s) => s?.content)
    .slice(0, 8)
    .map((s) => `- **[${formatBangkokClock(s.startedAt)}] ${s.speakerName || s.discordName || s.speakerId || s.discordId}:** ${s.content}`)
    .join('\n');

  const penaltyLines = absent.length > 0
    ? absent.map((a) => `- <@${a.discordId}> (${a.discordName || 'Thành viên'}): Phạt **${(a.penaltyAmount || meeting.defaultPenalty || 100000).toLocaleString('vi-VN')}đ** — ${a.penaltyReason || 'Vắng mặt không phép'}`).join('\n')
    : '- Không có thành viên nào vắng mặt không phép.';

  const excusedLines = excused.length > 0
    ? excused.map((e) => `- <@${e.discordId}> (${e.discordName || 'Thành viên'}): *${e.excuseReason || 'Không rõ lý do'}*`).join('\n')
    : '- Không có.';

  return [
    `### 📌 1. Tổng quan & Điểm danh`,
    `- **Cuộc họp:** ${meeting.title || 'Cuộc họp nội bộ'}`,
    `- **Thời gian:** ${formattedDate} (Giờ Bangkok)`,
    `- **Quân số:** Có mặt **${attended.length}** • Báo vắng có phép **${excused.length}** • Vắng không phép **${absent.length}**`,
    `- **Thống kê phát biểu:** ${speakerSummary}`,
    '',
    `### 💬 2. Nội dung thảo luận chính`,
    highlightLines || (meeting.description ? `- ${meeting.description}` : '- Không ghi nhận nội dung thảo luận giọng nói.'),
    '',
    `### ✅ 3. Quyết định đã chốt`,
    meeting.notes ? `- ${meeting.notes}` : '- Xem chi tiết trong tệp lời thoại đính kèm.',
    '',
    `### 📋 4. Phân công công việc (Action Items)`,
    '- Các thành viên rà soát nhiệm vụ được giao trong tệp transcript đính kèm.',
    '',
    `### ⚠️ 5. Tổng hợp vắng mặt & Xử phạt (Tổng phạt: ${totalPenalties.toLocaleString('vi-VN')}đ)`,
    `**Báo vắng có phép:**\n${excusedLines}`,
    `**Vắng không phép:**\n${penaltyLines}`,
  ].join('\n');
}

/**
 * Tổng hợp Biên bản cuộc họp AI (Meeting Minutes) từ Điểm danh + Ghi chú + Lời thoại Voice
 */
export async function buildAiMeetingMinutes({ meeting, attendees = [], segments = [], config = {}, completionFn } = {}) {
  const attended = attendees.filter((a) => a.status === 'ATTENDED');
  const excused = attendees.filter((a) => a.status === 'EXCUSED');
  const absent = attendees.filter((a) => a.status === 'ABSENT');
  const totalPenalties = absent.reduce((sum, a) => sum + (a.penaltyAmount || 0), 0);

  const attendeesDetails = attendees.map((a) => {
    const parts = [`- ${a.discordName || a.discordId} (<@${a.discordId}>): [${a.status}]`];
    if (a.excuseReason) parts.push(`Lý do vắng: "${a.excuseReason}"`);
    if (a.penaltyAmount > 0) parts.push(`Phạt: ${a.penaltyAmount.toLocaleString('vi-VN')}đ`);
    if (a.adminNote) parts.push(`Ghi chú: ${a.adminNote}`);
    return parts.join(' • ');
  }).join('\n');

  const rawLines = segments.length > 0
    ? segments.map((seg) => formatTranscriptLine(seg)).filter(Boolean).join('\n')
    : String(meeting?.transcriptText || '').trim();

  // Giới hạn độ dài transcript đưa vào prompt (~18.000 ký tự) để luôn an toàn ngữ cảnh
  const maxChars = 18_000;
  const transcriptForPrompt = rawLines.length > maxChars
    ? `${rawLines.slice(0, 9_000)}\n...(đã lược bớt phần giữa)...\n${rawLines.slice(-9_000)}`
    : rawLines;

  const formattedScheduled = meeting?.scheduledAt
    ? new Date(meeting.scheduledAt).toLocaleString('vi-VN', { timeZone: 'Asia/Bangkok' })
    : 'Chưa rõ';

  const prompt = `Bạn là Thư ký AI chuyên nghiệp cho đội ngũ quản trị máy chủ Discord / Minecraft.
Dưới đây là dữ liệu thực tế của phiên họp vừa kết thúc:

- Tiêu đề cuộc họp: ${meeting?.title || 'Cuộc họp nội bộ'}
- Thời gian lịch họp: ${formattedScheduled} (Giờ Bangkok)
- Mô tả / Chương trình họp: ${meeting?.description || 'Không có'}
- Ghi chú của chủ trì: ${meeting?.notes || 'Không có'}
- Thống kê điểm danh: Có mặt ${attended.length} | Báo vắng có phép ${excused.length} | Vắng không phép ${absent.length} (Tổng phạt: ${totalPenalties.toLocaleString('vi-VN')}đ)
- Danh sách thành viên chi tiết:
${attendeesDetails || 'Chưa có danh sách thành viên'}

- Lời thoại thu âm thực tế trong phòng Voice (${segments.length} lượt phát biểu):
${transcriptForPrompt || '(Không có dữ liệu lời thoại giọng nói)'}

Hãy viết **Biên Bản Cuộc Họp** súc tích, chuyên nghiệp, chuẩn xác bằng Markdown tiếng Việt theo đúng 5 đề mục sau (tuyệt đối chỉ dựa trên thông tin có thật ở trên, không tự bịa quyết định không có trong lời thoại):
### 📌 1. Tổng quan & Điểm danh
### 💬 2. Nội dung thảo luận chính
### ✅ 3. Quyết định đã chốt
### 📋 4. Phân công công việc (Action Items — ghi rõ ai làm gì, hạn lúc nào nếu được nhắc tới; BẮT BUỘC gắn thẻ \`<@discordId>\` tương ứng của thành viên từ danh sách trên ngay cạnh người được giao việc)
### ⚠️ 5. Tổng hợp vắng mặt & Xử phạt`;

  try {
    const aiResult = await requestLightAdminAiText({
      guildConfig: config || {},
      guildId: meeting?.guildId || config?.guildId || process.env.GUILD_ID,
      purpose: 'meeting-summary',
      instructions: 'Bạn là Thư ký AI tổng hợp biên bản cuộc họp trung thực, rõ ràng, có cấu trúc Markdown tiếng Việt súc tích.',
      userContent: prompt,
      maxTokens: 2400,
      temperature: 0.25,
      timeoutMs: 25_000,
      ...(completionFn ? { completionFn } : {}),
    });

    const cleaned = stripThinkingTags(String(aiResult?.text || '')).trim();
    if (cleaned) {
      return cleaned;
    }
  } catch (err) {
    if (process.env.NODE_ENV !== 'test') {
      console.warn('[MeetingVoiceAI] Fallback biên bản cuộc họp do AI lỗi/chưa cấu hình:', err.message);
    }
  }

  return buildFallbackMeetingMinutes(meeting, attendees, segments);
}

/**
 * Trích xuất danh sách <@discordId> được giao việc trong mục Action Items của Biên bản AI
 */
export function extractActionItemMentions(markdown = '', allowedDiscordIds = null) {
  const text = String(markdown || '');
  if (!text) return [];

  // Ưu tiên tìm đúng phần văn bản dưới tiêu đề mục 4 (Phân công công việc / Action Items)
  const headingMatch = /(?:^|\n)#{2,4}\s*[^\n]*(?:4\.|Phân\s*công\s*công\s*việc|Action\s*Items)[^\n]*\n([\s\S]*?)(?=\n#{2,4}\s+|$)/i.exec(text);
  const scopeText = headingMatch ? headingMatch[1] : '';
  if (!scopeText) return [];

  const allowedSet = allowedDiscordIds
    ? new Set([...allowedDiscordIds].map((id) => String(id).trim()).filter(Boolean))
    : null;

  const mentions = [];
  const seen = new Set();
  for (const match of scopeText.matchAll(/<@!?(\d{15,22})>/g)) {
    const id = match[1];
    if (seen.has(id)) continue;
    if (allowedSet && allowedSet.size > 0 && !allowedSet.has(id)) continue;
    seen.add(id);
    mentions.push(`<@${id}>`);
    if (mentions.length >= 15) break;
  }

  return mentions;
}
