// ========================
// Generator Ảnh PNG Banner Update Log (1200x420) & AI Summary Infographic Card (1200x620)
// Pure Vector SVG -> PNG qua @resvg/resvg-js worker (chỉ dùng Noto Sans & Press Start 2P, tuyệt đối không dùng emoji màu)
// ========================

import { escapeCardText, renderCardWorker } from './rank-card.js';

export const DEFAULT_BANNER_THEME_KEY = 'amber';

export const BANNER_THEMES = Object.freeze([
  {
    key: 'amber',
    name: 'Vàng Cam Hoàng Kim',
    accent: '#F97316',
    accentBright: '#FBBF24',
    accentSoft: '#FDE68A',
    accentDeep: '#C2410C',
    embedColor: '#F59E0B',
    bgStart: '#160B04',
    bgMid: '#2D1708',
    bgEnd: '#120803',
    panelBg: '#1D0F06',
    panelInner: '#120904',
    textMuted: '#EDD4BA',
  },
  {
    key: 'sunset',
    name: 'Cam Cháy Rực Lửa',
    accent: '#EA580C',
    accentBright: '#FB923C',
    accentSoft: '#FED7AA',
    accentDeep: '#9A3412',
    embedColor: '#EA580C',
    bgStart: '#1B0A04',
    bgMid: '#371408',
    bgEnd: '#150703',
    panelBg: '#240E05',
    panelInner: '#160803',
    textMuted: '#F3D3BC',
  },
  {
    key: 'gold',
    name: 'Vàng Hoàng Gia',
    accent: '#F59E0B',
    accentBright: '#FCD34D',
    accentSoft: '#FEF3C7',
    accentDeep: '#B45309',
    embedColor: '#F59E0B',
    bgStart: '#181104',
    bgMid: '#302207',
    bgEnd: '#130D03',
    panelBg: '#211706',
    panelInner: '#150E04',
    textMuted: '#EFE0C0',
  },
  {
    key: 'emerald',
    name: 'Xanh Ngọc Lục Bảo',
    accent: '#10B981',
    accentBright: '#34D399',
    accentSoft: '#A7F3D0',
    accentDeep: '#047857',
    embedColor: '#30D158',
    bgStart: '#061A14',
    bgMid: '#0D3326',
    bgEnd: '#051510',
    panelBg: '#09241B',
    panelInner: '#061711',
    textMuted: '#C4E8D9',
  },
  {
    key: 'blue',
    name: 'Xanh Đại Dương',
    accent: '#0A84FF',
    accentBright: '#38BDF8',
    accentSoft: '#BAE6FD',
    accentDeep: '#0369A1',
    embedColor: '#0A84FF',
    bgStart: '#071426',
    bgMid: '#0F274A',
    bgEnd: '#07152B',
    panelBg: '#0A1C36',
    panelInner: '#071224',
    textMuted: '#CBD5E1',
  },
  {
    key: 'purple',
    name: 'Tím Arcane',
    accent: '#A855F7',
    accentBright: '#C084FC',
    accentSoft: '#E9D5FF',
    accentDeep: '#7E22CE',
    embedColor: '#A855F7',
    bgStart: '#160B26',
    bgMid: '#2B154B',
    bgEnd: '#130920',
    panelBg: '#1D0E33',
    panelInner: '#120822',
    textMuted: '#DDD0F2',
  },
  {
    key: 'rose',
    name: 'Đỏ Hồng Neon',
    accent: '#EC4899',
    accentBright: '#F472B6',
    accentSoft: '#FBCFE8',
    accentDeep: '#BE185D',
    embedColor: '#EC4899',
    bgStart: '#230917',
    bgMid: '#40112A',
    bgEnd: '#1B0712',
    panelBg: '#2B0C1C',
    panelInner: '#1A0711',
    textMuted: '#F2CEDE',
  },
]);

const CATEGORY_BADGE_LABELS = Object.freeze({
  FEATURE: 'TÍNH NĂNG MỚI',
  IMPROVEMENT: 'CẢI TIẾN HỆ THỐNG',
  BUGFIX: 'VÁ LỖI & SỬA CHỮA',
  SECURITY: 'BẢO MẬT & AN TOÀN',
  BALANCE: 'CÂN BẰNG GAMEPLAY',
  EVENT: 'SỰ KIỆN ĐẶC BIỆT',
  GENERAL: 'CẬP NHẬT HỆ THỐNG',
});

const KIND_ACCENT_COLORS = Object.freeze({
  feature: '#FBBF24',
  improvement: '#34D399',
  bugfix: '#FB7185',
});

export function sanitizeSvgText(value, maxLen = 200) {
  return [...String(value ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()]
    .slice(0, maxLen)
    .join('');
}

function stripMarkdownDecorators(raw = '') {
  return String(raw || '')
    .replace(/^\s*#+\s*/gm, '')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

export function resolveBannerTheme(themeKeyOrIndex = DEFAULT_BANNER_THEME_KEY) {
  if (typeof themeKeyOrIndex === 'number' && Number.isFinite(themeKeyOrIndex)) {
    const idx = ((Math.floor(themeKeyOrIndex) % BANNER_THEMES.length) + BANNER_THEMES.length) % BANNER_THEMES.length;
    return BANNER_THEMES[idx];
  }
  const raw = String(themeKeyOrIndex || '').trim().toLowerCase();
  if (/^\d+$/.test(raw)) {
    const idx = Number.parseInt(raw, 10) % BANNER_THEMES.length;
    return BANNER_THEMES[idx];
  }
  return BANNER_THEMES.find((t) => t.key === raw) || BANNER_THEMES[0];
}

function measureTextUnits(input = '') {
  let units = 0;
  for (const ch of String(input || '')) {
    if (ch === ' ') units += 0.28;
    else if (/[MW@#%&]/.test(ch)) units += 0.92;
    else if (/[ilIjft.,:;!|'`]/.test(ch)) units += 0.34;
    else if (/[A-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚĂĐĨŨƠƯẠ-Ỹ]/.test(ch)) units += 0.72;
    else if (/[0-9]/.test(ch)) units += 0.58;
    else units += 0.56;
  }
  return units;
}

function estimatePixelWidth(input = '', fontSize = 16) {
  return measureTextUnits(input) * fontSize;
}

/**
 * Làm sạch tiêu đề Update Log: loại bỏ mã version bị lặp ở cuối (vd: "— v26.11.18").
 */
export function cleanBannerTitle(rawTitle = '', version = '') {
  let title = sanitizeSvgText(stripMarkdownDecorators(rawTitle), 140) || 'Bản Cập Nhật Hệ Thống';
  const verClean = sanitizeSvgText(version, 32);

  if (verClean) {
    const escapedVer = verClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    title = title
      .replace(new RegExp(`(?:\\s*[—–\\-|:/•]+\\s*|\\s+\\(?)${escapedVer}\\)?$`, 'i'), '')
      .trim();
  }

  title = title
    .replace(/\s*[—–\-|:/•]+\s*v?\d{1,3}\.\d{1,3}(?:\.\d{1,3})?$/i, '')
    .replace(/\s*[—–\-|:/•]+$/g, '')
    .trim();

  return title || 'Bản Cập Nhật Hệ Thống';
}

/**
 * Ngắt dòng thông minh theo độ rộng pixel và ranh giới từ (không bao giờ cắt ngang nửa từ tiếng Việt).
 */
export function wrapTextByPixelWidth(rawText, maxWidthPx, fontSize, maxLines = 2) {
  const clean = sanitizeSvgText(stripMarkdownDecorators(rawText), 600);
  if (!clean) return [];

  const words = clean.split(' ').filter(Boolean);
  const lines = [];
  let wordIndex = 0;

  while (wordIndex < words.length && lines.length < maxLines) {
    let current = '';
    while (wordIndex < words.length) {
      const word = words[wordIndex];
      const candidate = current ? `${current} ${word}` : word;
      if (estimatePixelWidth(candidate, fontSize) <= maxWidthPx) {
        current = candidate;
        wordIndex += 1;
      } else if (!current) {
        let sliced = '';
        for (const ch of [...word]) {
          if (estimatePixelWidth(`${sliced}${ch}…`, fontSize) > maxWidthPx) break;
          sliced += ch;
        }
        current = sliced || [...word].slice(0, 4).join('');
        wordIndex += 1;
        break;
      } else {
        break;
      }
    }
    if (current) lines.push(current);
  }

  if (wordIndex < words.length && lines.length > 0) {
    const lastIdx = lines.length - 1;
    const trimmedWords = lines[lastIdx].split(' ').filter(Boolean);
    while (
      trimmedWords.length > 1 &&
      estimatePixelWidth(`${trimmedWords.join(' ')}…`, fontSize) > maxWidthPx
    ) {
      trimmedWords.pop();
    }
    let lastText = trimmedWords.join(' ').replace(/[,:;—–\-]+$/g, '').trimEnd();
    while (lastText.length > 3 && estimatePixelWidth(`${lastText}…`, fontSize) > maxWidthPx) {
      lastText = [...lastText].slice(0, -1).join('').trimEnd();
    }
    lines[lastIdx] = `${lastText}…`;
  }

  return lines;
}

function fitHeadlineLines(title, maxWidthPx = 668, baseMaxSize = 44) {
  const clean = sanitizeSvgText(title, 130) || 'Bản Cập Nhật Hệ Thống';
  if (estimatePixelWidth(clean, baseMaxSize) <= maxWidthPx) {
    return { lines: [clean], fontSize: baseMaxSize, lineHeight: baseMaxSize + 6 };
  }
  const candidates = [Math.min(40, baseMaxSize - 4), Math.min(36, baseMaxSize - 6), 33];
  for (const fontSize of candidates) {
    const lines = wrapTextByPixelWidth(clean, maxWidthPx, fontSize, 2);
    if (lines.length <= 2 && !lines[lines.length - 1]?.endsWith('…')) {
      return { lines, fontSize, lineHeight: fontSize + 7 };
    }
  }
  const lines = wrapTextByPixelWidth(clean, maxWidthPx, 33, 2);
  return { lines, fontSize: 33, lineHeight: 40 };
}

function formatDateBanner(dateLabel) {
  const custom = sanitizeSvgText(dateLabel, 24);
  if (custom) return custom;
  const nowVn = new Date(Date.now() + 7 * 3600_000);
  const dd = String(nowVn.getUTCDate()).padStart(2, '0');
  const mm = String(nowVn.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = nowVn.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function classifyChangeKind(text, sectionKind = '') {
  const lower = String(text || '').toLowerCase();
  if (/^(?:sửa|fix|vá|khắc phục|lỗi|tránh|chặn)\b|lỗi\s+/i.test(lower)) return 'bugfix';
  if (/^(?:thêm|mới|ra mắt|mở|bổ sung|tạo|khởi động|phát hành)\b/i.test(lower)) return 'feature';
  if (/^(?:tối ưu|cải tiến|cân bằng|nâng cấp|gỡ|tăng|giảm|làm mượt|đồng bộ|cập nhật)\b/i.test(lower)) return 'improvement';
  if (sectionKind) return sectionKind;
  if (/(?:sửa lỗi|khắc phục|bug)/i.test(lower)) return 'bugfix';
  if (/(?:thêm hệ thống|ra mắt|tính năng mới)/i.test(lower)) return 'feature';
  return 'improvement';
}

/**
 * Trích xuất tối đa 3 điểm nhấn phân loại chi tiết & thống kê từ Markdown Update Log.
 */
export function extractChangelogVisualMeta({
  content = '',
  summary = '',
  clusters = [],
  highlights = null,
} = {}) {
  const manualHighlights = Array.isArray(highlights)
    ? highlights.map((h) => sanitizeSvgText(stripMarkdownDecorators(h), 120)).filter(Boolean).slice(0, 3)
    : [];

  const bulletItems = [];
  const detectedClusters = new Set();
  const breakdown = { feature: 0, improvement: 0, bugfix: 0 };

  for (const c of Array.isArray(clusters) ? clusters : []) {
    const cleanCluster = sanitizeSvgText(c, 26);
    if (cleanCluster) detectedClusters.add(cleanCluster);
  }

  const lines = String(content || '').split(/\r?\n/);
  let currentCluster = '';
  let currentSectionKind = '';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const clusterHeading = /^#{2,3}\s*(?:🌐\s*)?(?:Cụm\s*:\s*)?(.+)$/i.exec(trimmed);
    if (clusterHeading) {
      const cleanedHead = sanitizeSvgText(clusterHeading[1].split('—')[0], 34);
      if (/tính năng mới|ra mắt|feature/i.test(cleanedHead)) {
        currentSectionKind = 'feature';
      } else if (/sửa lỗi|vá lỗi|khắc phục|bug/i.test(cleanedHead)) {
        currentSectionKind = 'bugfix';
      } else if (/cải tiến|tối ưu|cân bằng|improvement/i.test(cleanedHead)) {
        currentSectionKind = 'improvement';
      } else if (cleanedHead && !/^cập nhật chung/i.test(cleanedHead)) {
        currentCluster = cleanedHead.slice(0, 26);
        if (!/^toàn\s+(?:server|hệ thống)/i.test(currentCluster)) {
          detectedClusters.add(currentCluster);
        }
      }
      continue;
    }

    const bracketCluster = /^\[([A-Za-z0-9À-ỹ\s._-]{2,24})\]$/i.exec(stripMarkdownDecorators(trimmed));
    if (bracketCluster) {
      currentCluster = sanitizeSvgText(bracketCluster[1], 24);
      detectedClusters.add(currentCluster);
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      let body = trimmed.replace(/^[-*•]\s+/, '').trim();
      let inlineCluster = currentCluster;
      const prefixTag = /^(?:\*\*\[|\[)([A-Za-z0-9À-ỹ\s._·-]{2,26})(?:\]\*\*|\])[:\s-]*(.+)$/i.exec(body);
      if (prefixTag) {
        const tagPart = sanitizeSvgText(prefixTag[1].replace(/^(?:cụm|cluster)\s+/i, '').split('·')[0], 24);
        if (tagPart) {
          inlineCluster = tagPart;
          detectedClusters.add(tagPart);
        }
        body = prefixTag[2].trim();
      }
      const cleanBody = sanitizeSvgText(stripMarkdownDecorators(body), 120);
      if (cleanBody.length >= 4) {
        const kind = classifyChangeKind(cleanBody, currentSectionKind);
        breakdown[kind] += 1;
        const hasPrefix = inlineCluster && !cleanBody.toLowerCase().startsWith(inlineCluster.toLowerCase());
        bulletItems.push({
          cluster: hasPrefix ? inlineCluster : '',
          body: cleanBody,
          text: hasPrefix ? `${inlineCluster}: ${cleanBody}` : cleanBody,
          kind,
        });
      }
    }
  }

  let pickedItems = manualHighlights.map((text) => ({
    cluster: '',
    body: text,
    text,
    kind: classifyChangeKind(text),
  }));

  if (manualHighlights.length > 0 && bulletItems.length === 0) {
    for (const item of pickedItems) {
      breakdown[item.kind] += 1;
    }
  }

  if (!pickedItems.length && bulletItems.length) {
    const picked = [];
    const usedClusters = new Set();
    for (const item of bulletItems) {
      if (item.cluster && !usedClusters.has(item.cluster.toLowerCase())) {
        usedClusters.add(item.cluster.toLowerCase());
        picked.push(item);
        if (picked.length >= 3) break;
      }
    }
    if (picked.length < 3) {
      for (const item of bulletItems) {
        if (!picked.includes(item)) {
          picked.push(item);
          if (picked.length >= 3) break;
        }
      }
    }
    pickedItems = picked;
  }

  if (!pickedItems.length && summary) {
    const cleanSum = sanitizeSvgText(stripMarkdownDecorators(summary), 160);
    if (cleanSum) {
      pickedItems = cleanSum
        .split(/[.;]+/)
        .map((s) => sanitizeSvgText(s, 110))
        .filter((s) => s.length >= 8)
        .slice(0, 3)
        .map((text) => ({
          cluster: '',
          body: text,
          text,
          kind: classifyChangeKind(text),
        }));
    }
  }

  const finalClusters = [...detectedClusters].filter(Boolean);
  if (finalClusters.length === 0) finalClusters.push('Toàn Hệ Thống');

  return {
    highlights: pickedItems.map((it) => it.text),
    highlightItems: pickedItems,
    totalChanges: bulletItems.length || pickedItems.length,
    clusters: finalClusters.slice(0, 6),
    breakdown,
  };
}

function categoryVectorIcon(category, accent) {
  const cat = String(category || 'FEATURE').toUpperCase();
  if (cat === 'BUGFIX') {
    return `<circle cx="10" cy="10" r="6" fill="none" stroke="${accent}" stroke-width="2.2"/><path d="M10 3v14M4 10h12" stroke="${accent}" stroke-width="1.8"/>`;
  }
  if (cat === 'SECURITY') {
    return `<path d="M10 2L17 5v5c0 4.2-2.9 7.5-7 8.8-4.1-1.3-7-4.6-7-8.8V5l7-3z" fill="none" stroke="${accent}" stroke-width="2.2"/>`;
  }
  if (cat === 'IMPROVEMENT') {
    return `<polygon points="11,2 4,11 10,11 9,18 16,9 10,9" fill="${accent}"/>`;
  }
  if (cat === 'BALANCE') {
    return `<path d="M10 3v14M5 17h10M4 7h12" fill="none" stroke="${accent}" stroke-width="2" stroke-linecap="round"/><polygon points="4,7 2,13 6,13" fill="${accent}"/><polygon points="16,7 14,13 18,13" fill="${accent}"/>`;
  }
  if (cat === 'EVENT') {
    return `<rect x="3" y="4" width="14" height="13" rx="2.5" fill="none" stroke="${accent}" stroke-width="2"/><path d="M3 8h14M7 2v3M13 2v3" stroke="${accent}" stroke-width="2" stroke-linecap="round"/><circle cx="10" cy="12.5" r="2" fill="${accent}"/>`;
  }
  if (cat === 'GENERAL') {
    return `<rect x="4" y="3" width="12" height="14" rx="2.5" fill="none" stroke="${accent}" stroke-width="2"/><path d="M7 8h6M7 12h4" stroke="${accent}" stroke-width="2" stroke-linecap="round"/>`;
  }
  return `<polygon points="10,2 12.6,7.2 18,8 14,12 15,17.5 10,14.8 5,17.5 6,12 2,8 7.4,7.2" fill="${accent}"/>`;
}

function miniVoxelCubeSvg(x, y, size, theme) {
  const s = size;
  const h = Math.round(size * 0.56);
  const w2 = Math.round(size * 0.92);
  return `<g transform="translate(${x} ${y})">
    <polygon points="${w2},0 ${w2 * 2},${h} ${w2},${h * 2} 0,${h}" fill="${theme.accentSoft}"/>
    <polygon points="0,${h} ${w2},${h * 2} ${w2},${h * 2 + s} 0,${h + s}" fill="${theme.accentBright}"/>
    <polygon points="${w2},${h * 2} ${w2 * 2},${h} ${w2 * 2},${h + s} ${w2},${h * 2 + s}" fill="${theme.accentDeep}"/>
  </g>`;
}

function emberVoxelCrestSvg(x, y, theme, scale = 1) {
  return `<g transform="translate(${x} ${y}) scale(${scale})">
    <ellipse cx="70" cy="120" rx="64" ry="14" fill="${theme.accent}" fill-opacity="0.22"/>
    <ellipse cx="70" cy="118" rx="40" ry="9" fill="${theme.accentBright}" fill-opacity="0.38"/>
    <polygon points="70,12 124,42 70,72 16,42" fill="${theme.accentSoft}"/>
    <polygon points="70,20 110,42 70,64 30,42" fill="${theme.accentBright}"/>
    <polygon points="16,42 70,72 70,114 16,84" fill="${theme.accent}"/>
    <polygon points="70,72 124,42 124,84 70,114" fill="${theme.accentDeep}"/>
    <path d="M26 52L42 61V71L26 62ZM48 70L60 77V88L48 81Z" fill="${theme.accentSoft}" opacity="0.54"/>
    <path d="M82 72L98 63V75L82 84ZM104 59L116 52V64L104 71Z" fill="#0B0502" opacity="0.34"/>
    <path d="M70 12L124 42V84L70 114L16 84V42Z" fill="none" stroke="#FFFBEB" stroke-opacity="0.58" stroke-width="1.6"/>
    ${miniVoxelCubeSvg(-36, 36, 15, theme)}
    ${miniVoxelCubeSvg(144, 48, 13, theme)}
  </g>`;
}

function sparkleStarSvg(cx, cy, size, fill) {
  return `<path d="M${cx} ${cy - size} L${cx + size * 0.28} ${cy - size * 0.28} L${cx + size} ${cy} L${cx + size * 0.28} ${cy + size * 0.28} L${cx} ${cy + size} L${cx - size * 0.28} ${cy + size * 0.28} L${cx - size} ${cy} L${cx - size * 0.28} ${cy - size * 0.28} Z" fill="${fill}"/>`;
}

function rpgCanvasDefsAndBackdrop(width, height, theme) {
  const glowCx = width > 1000 ? '0.80' : '0.78';
  const beamW = height > 500 ? 740 : 700;
  return `
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${theme.bgStart}"/>
      <stop offset="52%" stop-color="${theme.bgMid}"/>
      <stop offset="100%" stop-color="${theme.bgEnd}"/>
    </linearGradient>
    <radialGradient id="glowHero" cx="${glowCx}" cy="0.32" r="0.62">
      <stop offset="0%" stop-color="${theme.accent}" stop-opacity="0.42"/>
      <stop offset="55%" stop-color="${theme.accentBright}" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="${theme.accent}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glowCrown" cx="0.44" cy="0.06" r="0.54">
      <stop offset="0%" stop-color="${theme.accentBright}" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="${theme.accentBright}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glowBottomLeft" cx="0.14" cy="0.88" r="0.48">
      <stop offset="0%" stop-color="${theme.accentBright}" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="${theme.accentBright}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="accentBar" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${theme.accentSoft}"/>
      <stop offset="50%" stop-color="${theme.accentBright}"/>
      <stop offset="100%" stop-color="${theme.accent}"/>
    </linearGradient>
    <linearGradient id="panelBg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${theme.panelBg}" stop-opacity="0.96"/>
      <stop offset="100%" stop-color="${theme.panelInner}" stop-opacity="0.98"/>
    </linearGradient>
    <pattern id="bgVoxel" width="48" height="48" patternUnits="userSpaceOnUse">
      <path d="M0 0H24V12H48V24H12V48H0Z" fill="${theme.accentSoft}" opacity="0.034"/>
    </pattern>
    <pattern id="bgMesh" width="16" height="8" patternUnits="userSpaceOnUse">
      <line x1="0" y1="0" x2="16" y2="0" stroke="${theme.accentSoft}" stroke-opacity="0.025" stroke-width="1"/>
    </pattern>
  </defs>

  <rect width="${width}" height="${height}" rx="22" fill="url(#bgGrad)"/>
  <rect width="${width}" height="${height}" rx="22" fill="url(#glowHero)"/>
  <rect width="${width}" height="${height}" rx="22" fill="url(#glowCrown)"/>
  <rect width="${width}" height="${height}" rx="22" fill="url(#glowBottomLeft)"/>
  <rect width="${width}" height="${height}" rx="22" fill="url(#bgVoxel)"/>
  <rect width="${width}" height="${height}" rx="22" fill="url(#bgMesh)"/>

  <!-- Atmospheric diagonal light beams -->
  <polygon points="540,0 ${beamW},0 440,${height} 280,${height}" fill="${theme.accentBright}" opacity="0.05"/>
  <polygon points="820,0 930,0 680,${height} 570,${height}" fill="${theme.accentSoft}" opacity="0.038"/>

  <!-- Subtle bottom-right voxel skyline silhouette -->
  <path d="M680 ${height - 76}H730V${height - 104}H786V${height - 62}H840V${height - 118}H910V${height - 84}H970V${height - 134}H1050V${height - 96}H1120V${height - 122}H${width}V${height}H680Z" fill="${theme.accent}" opacity="0.08"/>

  <!-- Outer frame, inner hairline bevel & RPG double corner brackets with diamond nodes -->
  <rect x="14" y="14" width="${width - 28}" height="${height - 28}" rx="18" fill="none" stroke="${theme.accent}" stroke-opacity="0.44" stroke-width="1.5"/>
  <rect x="24" y="24" width="${width - 48}" height="${height - 48}" rx="14" fill="none" stroke="${theme.accentSoft}" stroke-opacity="0.11" stroke-width="1"/>
  <line x1="68" y1="15" x2="${width - 68}" y2="15" stroke="${theme.accentSoft}" stroke-opacity="0.42" stroke-width="1.2"/>
  <path d="M22 54V22H54M${width - 54} 22H${width - 22}V54M22 ${height - 54}V${height - 22}H54M${width - 54} ${height - 22}H${width - 22}V${height - 54}" fill="none" stroke="${theme.accentBright}" stroke-width="3" stroke-linecap="round"/>
  <polygon points="22,16 28,22 22,28 16,22" fill="${theme.accentSoft}"/>
  <polygon points="${width - 22},16 ${width - 16},22 ${width - 22},28 ${width - 28},22" fill="${theme.accentSoft}"/>
  <polygon points="22,${height - 28} 28,${height - 22} 22,${height - 16} 16,${height - 22}" fill="${theme.accentSoft}"/>
  <polygon points="${width - 22},${height - 28} ${width - 16},${height - 22} ${width - 22},${height - 16} ${width - 28},${height - 22}" fill="${theme.accentSoft}"/>
  <rect x="22" y="48" width="6" height="${height - 96}" rx="3" fill="url(#accentBar)"/>

  <!-- Layered ember glow particles -->
  <circle cx="678" cy="64" r="6" fill="${theme.accentBright}" opacity="0.14"/>
  <circle cx="678" cy="64" r="2.2" fill="${theme.accentSoft}" opacity="0.78"/>
  <circle cx="718" cy="118" r="4.5" fill="${theme.accentBright}" opacity="0.12"/>
  <circle cx="718" cy="118" r="1.8" fill="${theme.accentSoft}" opacity="0.65"/>
  <circle cx="48" cy="${height - 44}" r="5" fill="${theme.accent}" opacity="0.14"/>
  <circle cx="48" cy="${height - 44}" r="2" fill="${theme.accentBright}" opacity="0.68"/>
  <circle cx="1136" cy="${height - 32}" r="5" fill="${theme.accentBright}" opacity="0.14"/>
  <circle cx="1136" cy="${height - 32}" r="2" fill="${theme.accentSoft}" opacity="0.62"/>`;
}

function buildClusterPillsSvg(clusters, theme, startX = 56, y = 340, maxEndX = 746) {
  const safeClusters = [...new Set(
    (Array.isArray(clusters) ? clusters : [])
      .map((c) => sanitizeSvgText(c, 24))
      .filter(Boolean),
  )];
  if (safeClusters.length === 0) safeClusters.push('Toàn Hệ Thống');

  let pillX = startX;
  const rendered = [];

  for (let i = 0; i < safeClusters.length; i += 1) {
    const clusterName = safeClusters[i];
    const remaining = safeClusters.length - i - 1;
    const width = Math.max(82, Math.min(205, Math.ceil(estimatePixelWidth(clusterName, 14.5)) + 44));
    const reserveForOverflow = remaining > 0 ? 78 : 0;

    if (pillX + width + reserveForOverflow > maxEndX) {
      const overflowLabel = `+${safeClusters.length - i} cụm`;
      const overflowW = Math.max(76, Math.ceil(estimatePixelWidth(overflowLabel, 14)) + 26);
      if (pillX + overflowW <= maxEndX) {
        rendered.push(`
  <g transform="translate(${pillX}, ${y})">
    <rect x="0" y="0" width="${overflowW}" height="34" rx="17" fill="${theme.panelBg}" fill-opacity="0.92" stroke="${theme.accentBright}" stroke-opacity="0.7" stroke-width="1.4"/>
    <text x="${overflowW / 2}" y="22" text-anchor="middle" font-family="Noto Sans" font-size="14" font-weight="700" fill="${theme.accentSoft}">${escapeCardText(overflowLabel)}</text>
  </g>`);
        pillX += overflowW + 10;
      }
      break;
    }

    rendered.push(`
  <g transform="translate(${pillX}, ${y})">
    <rect x="0" y="0" width="${width}" height="34" rx="17" fill="${theme.accent}" fill-opacity="0.18" stroke="${theme.accentBright}" stroke-opacity="0.72" stroke-width="1.5"/>
    <circle cx="18" cy="17" r="6" fill="${theme.accent}" fill-opacity="0.36"/>
    <circle cx="18" cy="17" r="3.4" fill="${theme.accentSoft}"/>
    <text x="31" y="22" font-family="Noto Sans" font-size="14.5" font-weight="700" fill="#FFFBEB">${escapeCardText(clusterName)}</text>
  </g>`);
    pillX += width + 10;
  }

  return { svg: rendered.join(''), endX: pillX };
}

function formatHighlightTspan(item, lineText, lineIndex, theme) {
  if (lineIndex === 0 && item.cluster) {
    const prefix = `${item.cluster}:`;
    if (lineText.startsWith(prefix)) {
      const rest = lineText.slice(prefix.length);
      return `<tspan font-weight="700" fill="${theme.accentSoft}">${escapeCardText(prefix)}</tspan>${escapeCardText(rest)}`;
    }
  }
  return escapeCardText(lineText);
}

export function buildChangelogBannerSvg({
  version = 'v1.0.0',
  title = 'Cập Nhật Hệ Thống',
  category = 'FEATURE',
  clusters = [],
  summary = '',
  subtitle = '',
  content = '',
  highlights = null,
  authorName = '',
  themeKeyOrIndex = DEFAULT_BANNER_THEME_KEY,
  serverName = 'IS7MC NETWORK',
  dateLabel = '',
  aiSynthesized = false,
  mode = '',
} = {}) {
  const theme = resolveBannerTheme(themeKeyOrIndex);
  const safeServer = escapeCardText(sanitizeSvgText(serverName, 32) || 'IS7MC NETWORK');
  const safeVersion = escapeCardText(sanitizeSvgText(version, 22) || 'v1.0.0');
  const safeDate = escapeCardText(formatDateBanner(dateLabel));
  const catKey = String(category || 'FEATURE').toUpperCase();
  const catLabel = escapeCardText(CATEGORY_BADGE_LABELS[catKey] || CATEGORY_BADGE_LABELS.GENERAL);
  const isAiMode = Boolean(aiSynthesized || String(mode || '').toLowerCase() === 'ai_summary');

  const visualMeta = extractChangelogVisualMeta({
    content,
    summary: subtitle || summary,
    clusters,
    highlights,
  });

  const cleanTitle = cleanBannerTitle(title, version);
  const headline = fitHeadlineLines(cleanTitle, 682, 44);
  const titleBaseY = headline.lines.length > 1 ? 166 : 188;
  const titleSvg = headline.lines
    .map((line, idx) => {
      const y = titleBaseY + idx * headline.lineHeight;
      const escaped = escapeCardText(line);
      return [
        `<text x="58" y="${y + 3}" font-family="Noto Sans" font-size="${headline.fontSize}" font-weight="700" fill="#070301" fill-opacity="0.72">${escaped}</text>`,
        `<text x="56" y="${y}" font-family="Noto Sans" font-size="${headline.fontSize}" font-weight="700" fill="#FFFDF7">${escaped}</text>`,
      ].join('\n  ');
    })
    .join('\n  ');

  const rawSummary = String(subtitle || summary || '').trim();
  const summarySource = rawSummary || (
    visualMeta.highlights.length
      ? `Điểm nổi bật: ${visualMeta.highlights.slice(0, 2).join(' · ')}`
      : 'Tổng hợp nâng cấp, cân bằng gameplay và tối ưu trải nghiệm máy chủ.'
  );
  const summaryLines = wrapTextByPixelWidth(summarySource, 654, 15.5, 2);
  const summaryBoxSvg = summaryLines.length
    ? `
  <g>
    <rect x="56" y="242" width="690" height="80" rx="12" fill="#090502" fill-opacity="0.62" stroke="${theme.accentBright}" stroke-opacity="0.32" stroke-width="1.2"/>
    <rect x="56" y="253" width="4" height="58" rx="2" fill="url(#accentBar)"/>
    <text x="74" y="261" font-family="Noto Sans" font-size="10.5" font-weight="700" fill="${theme.accentBright}" letter-spacing="1.2">TÓM TẮT NHANH</text>
    ${summaryLines.map((ln, idx) => {
      const lineY = summaryLines.length === 1 ? 293 : 283 + idx * 23;
      return `<text x="74" y="${lineY}" font-family="Noto Sans" font-size="15.5" font-weight="500" fill="${theme.textMuted}">${escapeCardText(ln)}</text>`;
    }).join('\n    ')}
  </g>`
    : '';

  const clusterResult = buildClusterPillsSvg(
    clusters?.length ? clusters : visualMeta.clusters,
    theme,
    56,
    340,
    746,
  );

  let editorChipSvg = '';
  const cleanAuthor = sanitizeSvgText(authorName, 18);
  const editorLabel = cleanAuthor ? `BY ${cleanAuthor.toUpperCase()}` : 'IS7MC.NET';
  const editorChipW = Math.max(96, Math.min(180, Math.ceil(estimatePixelWidth(editorLabel, 12)) + 28));
  if (clusterResult.endX + editorChipW <= 746) {
    const chipX = 746 - editorChipW;
    editorChipSvg = `
  <g transform="translate(${chipX}, 340)">
    <rect x="0" y="0" width="${editorChipW}" height="34" rx="17" fill="${theme.panelInner}" fill-opacity="0.88" stroke="${theme.accent}" stroke-opacity="0.45" stroke-width="1.2"/>
    <text x="${editorChipW / 2}" y="21" text-anchor="middle" font-family="Noto Sans" font-size="12" font-weight="700" fill="${theme.accentSoft}" letter-spacing="0.6">${escapeCardText(editorLabel)}</text>
  </g>`;
  }

  const versionWidth = Math.max(166, Math.min(310, [...safeVersion].length * 17 + 44));
  const dateText = `NGÀY ${safeDate}`;
  const datePillX = 56 + versionWidth + 12;
  const datePillW = Math.max(150, Math.ceil(estimatePixelWidth(dateText, 13.5)) + 30);

  const aiBadgeX = datePillX + datePillW + 10;
  const aiBadgeSvg = isAiMode && aiBadgeX + 148 <= 748
    ? `
  <g transform="translate(${aiBadgeX}, 78)">
    <rect x="0" y="0" width="144" height="38" rx="10" fill="${theme.accentBright}" fill-opacity="0.22" stroke="${theme.accentSoft}" stroke-opacity="0.88" stroke-width="1.4"/>
    ${sparkleStarSvg(19, 19, 7, theme.accentSoft)}
    <text x="34" y="24" font-family="Noto Sans" font-size="13.5" font-weight="700" fill="#FFFBEB" letter-spacing="0.6">AI SUMMARY</text>
  </g>`
    : '';

  // Bên phải: Showcase Voxel-Amber Panel (x=774..1164, y=32..388)
  const panelX = 774;
  const panelW = 390;
  const catBadgeW = Math.min(350, Math.max(196, Math.ceil(estimatePixelWidth(catLabel, 13.5)) + 56));
  const catBadgeX = panelX + Math.round((panelW - catBadgeW) / 2);

  let rightPanelBody = '';
  if (visualMeta.highlightItems.length > 0) {
    const rowBoxes = visualMeta.highlightItems.slice(0, 3).map((item, idx) => {
      const boxY = 122 + idx * 57;
      const lines = wrapTextByPixelWidth(item.text, 280, 13.5, 2);
      const badgeNum = String(idx + 1).padStart(2, '0');
      const kindColor = KIND_ACCENT_COLORS[item.kind] || theme.accentBright;
      const textMarkup = lines
        .map((ln, lIdx) => {
          const ly = lines.length === 1 ? boxY + 30 : boxY + 21 + lIdx * 17.5;
          return `<text x="${panelX + 66}" y="${ly}" font-family="Noto Sans" font-size="13.5" font-weight="500" fill="#FFF7ED">${formatHighlightTspan(item, ln, lIdx, theme)}</text>`;
        })
        .join('\n      ');
      return `
    <g>
      <rect x="${panelX + 18}" y="${boxY}" width="${panelW - 36}" height="50" rx="10" fill="${theme.panelInner}" fill-opacity="0.90" stroke="${theme.accent}" stroke-opacity="0.38" stroke-width="1.1"/>
      <line x1="${panelX + 30}" y1="${boxY + 1}" x2="${panelX + panelW - 30}" y2="${boxY + 1}" stroke="${theme.accentSoft}" stroke-opacity="0.16" stroke-width="1"/>
      <rect x="${panelX + 18}" y="${boxY + 9}" width="3.5" height="32" rx="1.75" fill="${kindColor}"/>
      <rect x="${panelX + 28}" y="${boxY + 12}" width="28" height="26" rx="7" fill="url(#accentBar)"/>
      <text x="${panelX + 42}" y="${boxY + 30}" text-anchor="middle" font-family="Noto Sans" font-size="12" font-weight="700" fill="#1C0A02">${badgeNum}</text>
      <circle cx="${panelX + panelW - 28}" cy="${boxY + 12}" r="2.6" fill="${kindColor}" fill-opacity="0.88"/>
      ${textMarkup}
    </g>`;
    }).join('');

    const clusterStat = String(Math.max(1, visualMeta.clusters.length)).padStart(2, '0');
    const changeStat = String(Math.max(1, visualMeta.totalChanges)).padStart(2, '0');
    const featCount = visualMeta.breakdown.feature || 0;
    const impCount = visualMeta.breakdown.improvement || 0;
    const fixCount = visualMeta.breakdown.bugfix || 0;
    const featImpCount = featCount + impCount;
    const ratioTotal = Math.max(1, featCount + impCount + fixCount);
    const barW = 354;
    const wFeat = featCount > 0 ? Math.max(10, Math.round((featCount / ratioTotal) * barW)) : 0;
    const wImp = impCount > 0 ? Math.max(10, Math.round((impCount / ratioTotal) * barW)) : 0;
    const wFix = Math.max(0, barW - wFeat - wImp);
    const ratioSegmentsSvg = [
      wFeat > 0 ? `<rect x="0" y="0" width="${Math.min(barW, wFeat)}" height="6" rx="3" fill="${KIND_ACCENT_COLORS.feature}"/>` : '',
      wImp > 0 ? `<rect x="${Math.min(barW, wFeat)}" y="0" width="${Math.min(Math.max(0, barW - wFeat), wImp)}" height="6" rx="3" fill="${KIND_ACCENT_COLORS.improvement}"/>` : '',
      wFix > 0 ? `<rect x="${Math.min(barW, wFeat + wImp)}" y="0" width="${wFix}" height="6" rx="3" fill="${KIND_ACCENT_COLORS.bugfix}"/>` : '',
    ].filter(Boolean).join('');

    rightPanelBody = `
    <text x="${panelX + 22}" y="110" font-family="Noto Sans" font-size="12" font-weight="700" fill="${theme.accentSoft}" letter-spacing="1.2">${isAiMode ? 'TÓM TẮT AI TRỌNG TÂM' : 'ĐIỂM NHẤN NỔI BẬT'}</text>
    <line x1="${panelX + 190}" y1="106" x2="${panelX + panelW - 20}" y2="106" stroke="${theme.accent}" stroke-opacity="0.40" stroke-width="1.2"/>
    ${rowBoxes}
    <g transform="translate(${panelX + 18}, 296)">
      <rect x="0" y="0" width="${barW}" height="6" rx="3" fill="#0B0502" fill-opacity="0.72" stroke="${theme.accent}" stroke-opacity="0.24" stroke-width="0.8"/>
      ${ratioSegmentsSvg}
    </g>
    <g transform="translate(${panelX + 18}, 312)">
      <rect x="0" y="0" width="112" height="60" rx="11" fill="${theme.panelInner}" fill-opacity="0.95" stroke="${theme.accentBright}" stroke-opacity="0.38" stroke-width="1.2"/>
      <line x1="12" y1="1" x2="100" y2="1" stroke="${theme.accentSoft}" stroke-opacity="0.28" stroke-width="1.2"/>
      <text x="12" y="21" font-family="Noto Sans" font-size="10.5" font-weight="700" fill="${theme.textMuted}" letter-spacing="0.8">CỤM</text>
      <text x="12" y="48" font-family="Press Start 2P" font-size="16" fill="${theme.accentSoft}">${clusterStat}</text>

      <rect x="121" y="0" width="112" height="60" rx="11" fill="${theme.panelInner}" fill-opacity="0.95" stroke="${theme.accentBright}" stroke-opacity="0.38" stroke-width="1.2"/>
      <line x1="133" y1="1" x2="221" y2="1" stroke="${theme.accentBright}" stroke-opacity="0.35" stroke-width="1.2"/>
      <text x="133" y="21" font-family="Noto Sans" font-size="10.5" font-weight="700" fill="${theme.textMuted}" letter-spacing="0.8">HẠNG MỤC</text>
      <text x="133" y="48" font-family="Press Start 2P" font-size="16" fill="${theme.accentBright}">${changeStat}</text>

      <rect x="242" y="0" width="112" height="60" rx="11" fill="${theme.panelInner}" fill-opacity="0.95" stroke="${theme.accentBright}" stroke-opacity="0.38" stroke-width="1.2"/>
      <line x1="254" y1="1" x2="342" y2="1" stroke="#FB7185" stroke-opacity="0.35" stroke-width="1.2"/>
      <text x="254" y="21" font-family="Noto Sans" font-size="10.5" font-weight="700" fill="${theme.textMuted}" letter-spacing="0.8">MỚI / FIX</text>
      <text x="254" y="47" font-family="Noto Sans" font-size="18" font-weight="700" fill="#FDE68A">+${featImpCount} <tspan fill="#FB7185">/ ${fixCount}</tspan></text>
    </g>`;
  } else {
    const clusterStat = String(Math.max(1, (clusters?.length ? clusters : visualMeta.clusters).length)).padStart(2, '0');
    rightPanelBody = `
    <circle cx="${panelX + 195}" cy="196" r="88" fill="none" stroke="${theme.accentBright}" stroke-opacity="0.22" stroke-width="1.5" stroke-dasharray="6 6"/>
    <circle cx="${panelX + 195}" cy="196" r="66" fill="none" stroke="${theme.accent}" stroke-opacity="0.36" stroke-width="1.5"/>
    ${emberVoxelCrestSvg(panelX + 125, 128, theme, 1)}
    ${sparkleStarSvg(panelX + 94, 144, 9, theme.accentSoft)}
    ${sparkleStarSvg(panelX + 296, 224, 11, theme.accentBright)}
    <text x="${panelX + 195}" y="276" text-anchor="middle" font-family="Noto Sans" font-size="10.5" font-weight="700" fill="${theme.accentSoft}" letter-spacing="2">${safeServer}</text>
    <g transform="translate(${panelX + 18}, 314)">
      <rect x="0" y="0" width="168" height="58" rx="11" fill="${theme.panelInner}" fill-opacity="0.94" stroke="${theme.accentBright}" stroke-opacity="0.35" stroke-width="1.2"/>
      <text x="14" y="21" font-family="Noto Sans" font-size="11" font-weight="700" fill="${theme.textMuted}" letter-spacing="0.8">PHẠM VI</text>
      <text x="14" y="46" font-family="Noto Sans" font-size="17" font-weight="700" fill="${theme.accentSoft}">${clusterStat} CỤM</text>

      <rect x="186" y="0" width="168" height="58" rx="11" fill="${theme.panelInner}" fill-opacity="0.94" stroke="${theme.accentBright}" stroke-opacity="0.35" stroke-width="1.2"/>
      <text x="200" y="21" font-family="Noto Sans" font-size="11" font-weight="700" fill="${theme.textMuted}" letter-spacing="0.8">PHÁT HÀNH</text>
      <text x="200" y="46" font-family="Noto Sans" font-size="17" font-weight="700" fill="${theme.accentBright}">${isAiMode ? 'AI STUDIO' : 'CHÍNH THỨC'}</text>
    </g>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="420" viewBox="0 0 1200 420">
  ${rpgCanvasDefsAndBackdrop(1200, 420, theme)}

  <!-- Floating sparkles -->
  ${sparkleStarSvg(734, 48, 8, theme.accentSoft)}
  ${sparkleStarSvg(710, 88, 5, theme.accentBright)}

  <!-- Left Header Eyebrow -->
  <g transform="translate(56, 36)">
    <polygon points="10,0 20,6 10,12 0,6" fill="${theme.accentSoft}"/>
    <polygon points="0,6 10,12 10,22 0,16" fill="${theme.accentBright}"/>
    <polygon points="10,12 20,6 20,16 10,22" fill="${theme.accentDeep}"/>
    <text x="30" y="16" font-family="Noto Sans" font-size="15.5" font-weight="700" fill="${theme.accentSoft}" letter-spacing="1.6">${safeServer}  •  ${isAiMode ? 'AI RELEASE SUMMARY' : 'UPDATE LOG'}</text>
  </g>

  <!-- Version + Date + AI Pill -->
  <g transform="translate(56, 78)">
    <rect x="0" y="0" width="${versionWidth}" height="38" rx="10" fill="${theme.accent}" fill-opacity="0.24" stroke="${theme.accentBright}" stroke-width="2"/>
    <text x="${versionWidth / 2}" y="27" text-anchor="middle" font-family="Press Start 2P" font-size="16" fill="#FFFFFF">${safeVersion}</text>
  </g>
  <g transform="translate(${datePillX}, 78)">
    <rect x="0" y="0" width="${datePillW}" height="38" rx="10" fill="${theme.panelBg}" fill-opacity="0.88" stroke="${theme.accent}" stroke-opacity="0.55" stroke-width="1.3"/>
    <text x="${datePillW / 2}" y="24" text-anchor="middle" font-family="Noto Sans" font-size="13.5" font-weight="700" fill="${theme.textMuted}">${dateText}</text>
  </g>
  ${aiBadgeSvg}

  <!-- Main Headline -->
  ${titleSvg}
  <rect x="56" y="229" width="76" height="3.5" rx="1.75" fill="url(#accentBar)"/>

  <!-- Summary Quote Box -->
  ${summaryBoxSvg}

  <!-- Cluster Tags & Author Chip -->
  ${clusterResult.svg}
  ${editorChipSvg}

  <!-- Right Showcase Voxel-Amber Panel -->
  <rect x="${panelX}" y="32" width="${panelW}" height="356" rx="16" fill="url(#panelBg)" stroke="${theme.accentBright}" stroke-opacity="0.48" stroke-width="1.5"/>
  <rect x="${panelX + 24}" y="32" width="${panelW - 48}" height="4" rx="2" fill="url(#accentBar)"/>
  <path d="M${panelX + 12} 52V42H${panelX + 22}M${panelX + panelW - 22} 42H${panelX + panelW - 12}V52M${panelX + 12} 368V378H${panelX + 22}M${panelX + panelW - 22} 378H${panelX + panelW - 12}V368" fill="none" stroke="${theme.accent}" stroke-opacity="0.55" stroke-width="1.6"/>
  <g transform="translate(${catBadgeX}, 50)">
    <rect x="0" y="0" width="${catBadgeW}" height="36" rx="18" fill="${theme.accent}" fill-opacity="0.22" stroke="${theme.accentBright}" stroke-opacity="0.72" stroke-width="1.4"/>
    <g transform="translate(15, 8)">${categoryVectorIcon(catKey, theme.accentSoft)}</g>
    <text x="44" y="23" font-family="Noto Sans" font-size="13.5" font-weight="700" fill="#FFFBEB" letter-spacing="0.5">${catLabel}</text>
  </g>
  ${rightPanelBody}
</svg>`;
}

export async function renderChangelogBannerPng(options = {}) {
  const theme = resolveBannerTheme(options?.themeKeyOrIndex ?? options?.theme ?? DEFAULT_BANNER_THEME_KEY);
  const svg = buildChangelogBannerSvg({ ...options, themeKeyOrIndex: theme.key });
  const png = await renderCardWorker(svg, { timeoutMs: 6000 });
  const safeVersion = sanitizeSvgText(options?.version || 'update', 30).replace(/[^a-zA-Z0-9._-]+/g, '_') || 'update';
  const fileName = `changelog_banner_${safeVersion}_${theme.key}.png`;
  const dataUrl = `data:image/png;base64,${png.toString('base64')}`;

  return {
    png,
    buffer: png,
    dataUrl,
    dataUri: dataUrl,
    width: 1200,
    height: 420,
    theme,
    fileName,
  };
}

const STATUS_BADGE_COLORS = Object.freeze({
  safe: { bg: '#064E3B', stroke: '#34D399', text: '#ECFDF5' },
  warn: { bg: '#78350F', stroke: '#FBBF24', text: '#FFFBEB' },
  danger: { bg: '#7F1D1D', stroke: '#F87171', text: '#FEF2F2' },
  amber: { bg: '#7C2D12', stroke: '#FDBA74', text: '#FFF7ED' },
});

function resolveStatusTone(statusLabel = '', statusTone = '') {
  if (statusTone && STATUS_BADGE_COLORS[statusTone]) return STATUS_BADGE_COLORS[statusTone];
  const upper = String(statusLabel || '').toUpperCase();
  if (upper.includes('CĂNG') || upper.includes('CAO') || upper.includes('NGUY')) return STATUS_BADGE_COLORS.danger;
  if (upper.includes('CHÚ Ý') || upper.includes('TRUNG BÌNH')) return STATUS_BADGE_COLORS.warn;
  if (upper.includes('AN TOÀN') || upper.includes('THẤP')) return STATUS_BADGE_COLORS.safe;
  return STATUS_BADGE_COLORS.amber;
}

function splitSummaryHeadlineAndTag(rawTitle = '', explicitTag = '') {
  let cleanTitle = cleanBannerTitle(rawTitle, '');
  let tag = sanitizeSvgText(explicitTag, 34);
  if (!tag) {
    const channelMatch = /\s*[—–\-|:]\s*(#[A-Za-z0-9À-ỹ._-]+)\s*$/u.exec(cleanTitle);
    if (channelMatch?.[1]) {
      tag = channelMatch[1];
      cleanTitle = cleanTitle.slice(0, channelMatch.index).trim();
    }
  }
  return { title: cleanTitle || 'Báo Cáo Tóm Tắt AI', channelTag: tag };
}

function formatPointLineTspan(lineText, lineIndex, theme) {
  if (lineIndex === 0) {
    const colonMatch = /^([^:]{2,28}:)(.*)$/.exec(String(lineText || ''));
    if (colonMatch) {
      return `<tspan font-weight="700" fill="${theme.accentSoft}">${escapeCardText(colonMatch[1])}</tspan>${escapeCardText(colonMatch[2])}`;
    }
  }
  return escapeCardText(lineText);
}

export function buildAiSummaryCardSvg({
  title = 'Báo Cáo Tóm Tắt AI',
  channelTag = '',
  subtitle = '',
  summary = '',
  keyPoints = [],
  recommendation = '',
  metrics = [],
  badgeLabel = 'AI SUMMARY',
  statusLabel = 'HOÀN TẤT',
  statusTone = '',
  modelUsed = 'MiniMax-M3.1-Flash',
  serverName = 'IS7MC NETWORK',
  dateLabel = '',
  themeKeyOrIndex = DEFAULT_BANNER_THEME_KEY,
} = {}) {
  const theme = resolveBannerTheme(themeKeyOrIndex);
  const safeServer = escapeCardText(sanitizeSvgText(serverName, 30) || 'IS7MC NETWORK');
  const safeBadge = escapeCardText(sanitizeSvgText(badgeLabel, 28) || 'AI SUMMARY');
  const safeModel = escapeCardText(sanitizeSvgText(modelUsed, 34) || 'MiniMax-M3.1-Flash');
  const safeDate = escapeCardText(formatDateBanner(dateLabel));
  const safeStatus = escapeCardText(sanitizeSvgText(statusLabel, 28) || 'TỔNG HỢP');
  const statusPalette = resolveStatusTone(statusLabel, statusTone);

  const parsedHeader = splitSummaryHeadlineAndTag(title, channelTag);
  const headline = fitHeadlineLines(parsedHeader.title, 704, 35);
  const titleFontSize = Math.min(35, headline.fontSize);
  const titleSvg = headline.lines
    .map((line, idx) => {
      const y = (headline.lines.length > 1 ? 94 : 108) + idx * (titleFontSize + 6);
      const escaped = escapeCardText(line);
      return [
        `<text x="58" y="${y + 2}" font-family="Noto Sans" font-size="${titleFontSize}" font-weight="700" fill="#070301" fill-opacity="0.72">${escaped}</text>`,
        `<text x="56" y="${y}" font-family="Noto Sans" font-size="${titleFontSize}" font-weight="700" fill="#FFFDF7">${escaped}</text>`,
      ].join('\n  ');
    })
    .join('\n  ');

  // Channel tag pill + subtitle row (luôn giữ trong vùng x=56..760 để không chạm cột KPI bên phải)
  const subY = headline.lines.length > 1 ? 154 : 140;
  let tagPillSvg = '';
  let subOffsetX = 56;
  if (parsedHeader.channelTag) {
    const tagW = Math.max(88, Math.min(220, Math.ceil(estimatePixelWidth(parsedHeader.channelTag, 13.5)) + 28));
    tagPillSvg = `
  <g transform="translate(56, ${subY - 19})">
    <rect x="0" y="0" width="${tagW}" height="26" rx="13" fill="${theme.accent}" fill-opacity="0.24" stroke="${theme.accentBright}" stroke-width="1.3"/>
    <text x="${tagW / 2}" y="18" text-anchor="middle" font-family="Noto Sans" font-size="13.5" font-weight="700" fill="${theme.accentSoft}">${escapeCardText(parsedHeader.channelTag)}</text>
  </g>`;
    subOffsetX = 56 + tagW + 12;
  }

  const maxSubWidth = Math.max(140, 760 - subOffsetX);
  const wrappedSub = wrapTextByPixelWidth(subtitle, maxSubWidth, 14.5, 1)[0] || '';
  const subtitleSvg = wrappedSub
    ? `<text x="${subOffsetX}" y="${subY}" font-family="Noto Sans" font-size="14.5" font-weight="500" fill="${theme.textMuted}">${escapeCardText(wrappedSub)}</text>`
    : '';

  // Key points list
  const points = (Array.isArray(keyPoints) ? keyPoints : [])
    .map((pt) => sanitizeSvgText(stripMarkdownDecorators(pt), 180))
    .filter(Boolean)
    .slice(0, 4);
  if (points.length === 0) {
    points.push('Chưa ghi nhận điểm bất thường hoặc chi tiết phát sinh mới.');
  }

  // Right-side status badge + model/date pill + mini KPI strip (tối đa 4 chip)
  const modelDateLabel = `${safeModel} • ${safeDate}`;
  const statusW = Math.max(150, Math.min(280, Math.ceil(estimatePixelWidth(safeStatus, 14)) + 44));
  const statusX = 1144 - statusW;
  const modelPillW = Math.max(190, Math.min(358, Math.ceil(estimatePixelWidth(modelDateLabel, 12.5)) + 34));

  const normalizedMetrics = (Array.isArray(metrics) ? metrics : [])
    .filter((m) => m?.label && m?.value !== undefined && m?.value !== null && String(m.value) !== '')
    .slice(0, 4);
  if (normalizedMetrics.length === 0) {
    normalizedMetrics.push({ label: 'ĐIỂM CHÍNH', value: String(points.length).padStart(2, '0') });
  }

  let kpiChipsSvg = '';
  if (normalizedMetrics.length <= 2) {
    let kpiX = 1144;
    kpiChipsSvg = normalizedMetrics
      .slice()
      .reverse()
      .map((m) => {
        const chipText = `${sanitizeSvgText(m.label, 14)}: ${sanitizeSvgText(m.value, 14)}`;
        const chipW = Math.max(112, Math.min(176, Math.ceil(estimatePixelWidth(chipText, 12)) + 26));
        kpiX -= chipW + 8;
        return `
  <g transform="translate(${kpiX + 8}, 116)">
    <rect x="0" y="0" width="${chipW}" height="28" rx="8" fill="${theme.panelInner}" fill-opacity="0.92" stroke="${theme.accent}" stroke-opacity="0.48" stroke-width="1.1"/>
    <text x="${chipW / 2}" y="19" text-anchor="middle" font-family="Noto Sans" font-size="12" font-weight="700" fill="${theme.accentSoft}">${escapeCardText(chipText)}</text>
  </g>`;
      })
      .join('');
  } else {
    const gridW = 175;
    const gridGap = 8;
    const gridStartX = 1144 - (gridW * 2 + gridGap);
    kpiChipsSvg = normalizedMetrics
      .map((m, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const cx = gridStartX + col * (gridW + gridGap);
        const cy = 110 + row * 30;
        const lbl = sanitizeSvgText(m.label, 12);
        const val = sanitizeSvgText(m.value, 10);
        const chipText = `${lbl}: ${val}`;
        return `
  <g transform="translate(${cx}, ${cy})">
    <rect x="0" y="0" width="${gridW}" height="25" rx="7" fill="${theme.panelInner}" fill-opacity="0.93" stroke="${theme.accent}" stroke-opacity="0.48" stroke-width="1.1"/>
    <text x="${gridW / 2}" y="17" text-anchor="middle" font-family="Noto Sans" font-size="11.5" font-weight="700" fill="${theme.accentSoft}">${escapeCardText(chipText)}</text>
  </g>`;
      })
      .join('');
  }

  // Summary box (y=172..264)
  const summaryLines = wrapTextByPixelWidth(
    summary || 'Đã hoàn tất phân tích dữ liệu và tổng hợp các điểm trọng tâm bằng AI.',
    1042,
    16.5,
    3,
  );
  const summarySvg = summaryLines
    .map((ln, idx) => {
      const y = (summaryLines.length === 1 ? 232 : summaryLines.length === 2 ? 218 + idx * 25 : 206 + idx * 23);
      return `<text x="76" y="${y}" font-family="Noto Sans" font-size="16.5" font-weight="500" fill="#FFFBEB">${escapeCardText(ln)}</text>`;
    })
    .join('\n  ');

  // Key points section header + rows (y=282..516)
  const slotTop = 298;
  const slotGap = 9;
  const rowCount = points.length;
  const slotHeight = rowCount <= 3 ? 65 : 49;
  const maxLinesPerPoint = rowCount <= 3 ? 2 : 1;

  const pointsSvg = points.map((pt, idx) => {
    const y = slotTop + idx * (slotHeight + slotGap);
    const wrapped = wrapTextByPixelWidth(pt, 980, 15, maxLinesPerPoint);
    const numLabel = String(idx + 1).padStart(2, '0');
    const textBlock = wrapped.map((ln, lIdx) => {
      const textY = wrapped.length === 1
        ? y + Math.round(slotHeight / 2) + 5
        : y + 24 + lIdx * 20;
      return `<text x="122" y="${textY}" font-family="Noto Sans" font-size="15" font-weight="500" fill="#FFF7ED">${formatPointLineTspan(ln, lIdx, theme)}</text>`;
    }).join('\n    ');

    return `
  <g>
    <rect x="56" y="${y}" width="1088" height="${slotHeight}" rx="12" fill="${theme.panelBg}" fill-opacity="0.92" stroke="${theme.accent}" stroke-opacity="0.42" stroke-width="1.3"/>
    <line x1="72" y1="${y + 1}" x2="1128" y2="${y + 1}" stroke="${theme.accentSoft}" stroke-opacity="0.16" stroke-width="1"/>
    <rect x="56" y="${y + 12}" width="4" height="${slotHeight - 24}" rx="2" fill="url(#accentBar)"/>
    <rect x="70" y="${y + Math.round((slotHeight - 30) / 2)}" width="34" height="30" rx="8" fill="url(#accentBar)"/>
    <text x="87" y="${y + Math.round(slotHeight / 2) + 5}" text-anchor="middle" font-family="Noto Sans" font-size="13" font-weight="700" fill="#1C0A02">${numLabel}</text>
    ${textBlock}
  </g>`;
  }).join('');

  // Footer Recommendation Bar (y=528..586)
  const recLines = wrapTextByPixelWidth(
    recommendation || 'Tiếp tục theo dõi kênh và phản hồi kịp thời khi phát sinh tín hiệu mới.',
    848,
    14.5,
    2,
  );
  const recSvg = recLines.map((ln, idx) => {
    const y = (recLines.length === 1 ? 562 : 552 + idx * 20);
    return `<text x="238" y="${y}" font-family="Noto Sans" font-size="14.5" font-weight="500" fill="#FFFBEB">${escapeCardText(ln)}</text>`;
  }).join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="620" viewBox="0 0 1200 620">
  ${rpgCanvasDefsAndBackdrop(1200, 620, theme)}

  <!-- Header -->
  <g transform="translate(56, 36)">
    ${sparkleStarSvg(10, 11, 9, theme.accentSoft)}
    <text x="28" y="16" font-family="Noto Sans" font-size="15.5" font-weight="700" fill="${theme.accentSoft}" letter-spacing="1.6">${safeServer}  •  ${safeBadge}</text>
  </g>
  <g transform="translate(${statusX}, 34)">
    <rect x="0" y="0" width="${statusW}" height="34" rx="17" fill="${statusPalette.bg}" stroke="${statusPalette.stroke}" stroke-width="1.6"/>
    <circle cx="20" cy="17" r="5" fill="${statusPalette.stroke}"/>
    <text x="34" y="22" font-family="Noto Sans" font-size="13.5" font-weight="700" fill="${statusPalette.text}">${safeStatus}</text>
  </g>
  <g transform="translate(${1144 - modelPillW}, 74)">
    <rect x="0" y="0" width="${modelPillW}" height="30" rx="8" fill="${theme.panelBg}" fill-opacity="0.92" stroke="${theme.accent}" stroke-opacity="0.52" stroke-width="1.2"/>
    <text x="${modelPillW / 2}" y="20" text-anchor="middle" font-family="Noto Sans" font-size="12.5" font-weight="700" fill="${theme.textMuted}">${modelDateLabel}</text>
  </g>
  ${kpiChipsSvg}

  ${titleSvg}
  ${tagPillSvg}
  ${subtitleSvg}

  <!-- AI Summary Box -->
  <rect x="56" y="172" width="1088" height="92" rx="14" fill="${theme.panelInner}" fill-opacity="0.92" stroke="${theme.accentBright}" stroke-opacity="0.48" stroke-width="1.4"/>
  <line x1="74" y1="173" x2="1126" y2="173" stroke="${theme.accentSoft}" stroke-opacity="0.24" stroke-width="1"/>
  <rect x="56" y="186" width="5" height="64" rx="2.5" fill="url(#accentBar)"/>
  <text x="76" y="192" font-family="Noto Sans" font-size="11.5" font-weight="700" fill="${theme.accentBright}" letter-spacing="1.2">TÓM TẮT TỔNG QUAN</text>
  ${summarySvg}

  <!-- Section Divider -->
  <text x="58" y="286" font-family="Noto Sans" font-size="11.5" font-weight="700" fill="${theme.accentSoft}" letter-spacing="1.4">CÁC ĐIỂM TRỌNG TÂM</text>
  <line x1="230" y1="282" x2="1144" y2="282" stroke="${theme.accent}" stroke-opacity="0.35" stroke-width="1.2"/>

  <!-- Key Points -->
  ${pointsSvg}

  <!-- Recommendation Footer -->
  <rect x="56" y="528" width="1088" height="58" rx="14" fill="${theme.accent}" fill-opacity="0.17" stroke="${theme.accentBright}" stroke-opacity="0.64" stroke-width="1.4"/>
  <line x1="74" y1="529" x2="1126" y2="529" stroke="${theme.accentSoft}" stroke-opacity="0.28" stroke-width="1"/>
  <rect x="68" y="540" width="154" height="34" rx="9" fill="url(#accentBar)"/>
  ${sparkleStarSvg(86, 557, 6.5, '#1C0A02')}
  <text x="154" y="562" text-anchor="middle" font-family="Noto Sans" font-size="12.5" font-weight="700" fill="#1C0A02" letter-spacing="0.6">KHUYẾN NGHỊ</text>
  ${recSvg}

  <!-- Subtle bottom filigree -->
  <text x="600" y="601" text-anchor="middle" font-family="Noto Sans" font-size="10" font-weight="700" fill="${theme.accentBright}" fill-opacity="0.58" letter-spacing="2.2">${safeServer}  •  AI VISUAL ENGINE</text>
</svg>`;
}

export async function renderAiSummaryCardPng(options = {}) {
  const theme = resolveBannerTheme(options?.themeKeyOrIndex ?? options?.theme ?? DEFAULT_BANNER_THEME_KEY);
  const svg = buildAiSummaryCardSvg({ ...options, themeKeyOrIndex: theme.key });
  const png = await renderCardWorker(svg, { timeoutMs: 6000 });
  const safeSlug = sanitizeSvgText(options?.fileSlug || 'summary', 28).replace(/[^a-zA-Z0-9._-]+/g, '_') || 'summary';
  const fileName = `ai_summary_${safeSlug}_${theme.key}.png`;
  const dataUrl = `data:image/png;base64,${png.toString('base64')}`;

  return {
    png,
    buffer: png,
    dataUrl,
    dataUri: dataUrl,
    width: 1200,
    height: 620,
    theme,
    fileName,
  };
}

export const ANNOUNCEMENT_TONE_META = Object.freeze({
  chuyen_nghiep: { theme: 'amber', badgeLabel: 'THÔNG BÁO CHÍNH THỨC', panelLabel: 'BẢN TIN HỆ THỐNG' },
  hao_hung: { theme: 'sunset', badgeLabel: 'SỰ KIỆN & HOẠT ĐỘNG', panelLabel: 'TIN NÓNG SỰ KIỆN' },
  khan_cap: { theme: 'rose', badgeLabel: 'THÔNG BÁO KHẨN CẤP', panelLabel: 'LƯU Ý QUAN TRỌNG' },
  than_thien: { theme: 'emerald', badgeLabel: 'BẢN TIN CỘNG ĐỒNG', panelLabel: 'THÔNG TIN MÁY CHỦ' },
});

export function resolveAnnouncementTheme(tone = 'chuyen_nghiep') {
  const key = String(tone || '').trim().toLowerCase();
  return ANNOUNCEMENT_TONE_META[key]?.theme || DEFAULT_BANNER_THEME_KEY;
}

export function buildAnnouncementBannerSvg({
  title = 'Thông Báo Từ Ban Quản Trị',
  content = '',
  summary = '',
  cluster = 'Toàn Server',
  tone = 'chuyen_nghiep',
  authorName = '',
  serverName = 'IS7MC NETWORK',
  dateLabel = '',
  themeKeyOrIndex = '',
} = {}) {
  const toneKey = String(tone || 'chuyen_nghiep').trim().toLowerCase();
  const toneMeta = ANNOUNCEMENT_TONE_META[toneKey] || ANNOUNCEMENT_TONE_META.chuyen_nghiep;
  const theme = resolveBannerTheme(themeKeyOrIndex || toneMeta.theme);

  const safeServer = escapeCardText(sanitizeSvgText(serverName, 30) || 'IS7MC NETWORK');
  const safeBadge = escapeCardText(toneMeta.badgeLabel);
  const safePanelBadge = escapeCardText(toneMeta.panelLabel);
  const safeDate = escapeCardText(formatDateBanner(dateLabel));
  const safeCluster = sanitizeSvgText(cluster || 'Toàn Server', 28) || 'Toàn Server';

  const cleanTitle = cleanBannerTitle(title, '');
  const headline = fitHeadlineLines(cleanTitle, 680, 40);
  const titleFontSize = Math.min(40, headline.fontSize);
  const titleBaseY = headline.lines.length > 1 ? 156 : 178;
  const titleSvg = headline.lines
    .map((line, idx) => {
      const y = titleBaseY + idx * (titleFontSize + 7);
      const escaped = escapeCardText(line);
      return [
        `<text x="58" y="${y + 3}" font-family="Noto Sans" font-size="${titleFontSize}" font-weight="700" fill="#070301" fill-opacity="0.72">${escaped}</text>`,
        `<text x="56" y="${y}" font-family="Noto Sans" font-size="${titleFontSize}" font-weight="700" fill="#FFFDF7">${escaped}</text>`,
      ].join('\n  ');
    })
    .join('\n  ');

  const bodyLines = String(summary || content || '')
    .split(/\r?\n/)
    .map((ln) => sanitizeSvgText(stripMarkdownDecorators(ln).replace(/^[-*•>\s]+/, ''), 140))
    .filter((ln) => ln.length >= 6 && !/^xin chào/i.test(ln));
  const summarySource = bodyLines.slice(0, 2).join(' · ') || 'Ban Quản Trị trân trọng gửi tới cộng đồng thông tin cập nhật mới nhất của máy chủ.';
  const quoteLines = wrapTextByPixelWidth(summarySource, 650, 15, 2);

  const clusterW = Math.max(120, Math.min(280, Math.ceil(estimatePixelWidth(safeCluster, 13.5)) + 42));
  const dateText = `NGÀY ${safeDate}`;
  const dateW = Math.max(144, Math.ceil(estimatePixelWidth(dateText, 13)) + 30);

  const cleanAuthor = sanitizeSvgText(authorName, 20);
  const authorLabel = cleanAuthor ? `BIÊN TẬP: ${cleanAuthor.toUpperCase()}` : 'BAN QUẢN TRỊ IS7MC';
  const authorW = Math.max(150, Math.min(260, Math.ceil(estimatePixelWidth(authorLabel, 12)) + 32));

  const panelX = 782;
  const panelW = 382;
  const badgeW = Math.min(340, Math.max(198, Math.ceil(estimatePixelWidth(safePanelBadge, 13)) + 44));
  const badgeX = panelX + Math.round((panelW - badgeW) / 2);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="380" viewBox="0 0 1200 380">
  ${rpgCanvasDefsAndBackdrop(1200, 380, theme)}

  <!-- Top eyebrow -->
  <g transform="translate(56, 36)">
    ${sparkleStarSvg(10, 11, 8.5, theme.accentSoft)}
    <text x="28" y="16" font-family="Noto Sans" font-size="15" font-weight="700" fill="${theme.accentSoft}" letter-spacing="1.6">${safeServer}  •  ${safeBadge}</text>
  </g>

  <!-- Cluster + Date Pills -->
  <g transform="translate(56, 74)">
    <rect x="0" y="0" width="${clusterW}" height="34" rx="17" fill="${theme.accent}" fill-opacity="0.22" stroke="${theme.accentBright}" stroke-width="1.4"/>
    <circle cx="18" cy="17" r="4.2" fill="${theme.accentSoft}"/>
    <text x="31" y="22" font-family="Noto Sans" font-size="13.5" font-weight="700" fill="#FFFBEB">${escapeCardText(safeCluster)}</text>
  </g>
  <g transform="translate(${56 + clusterW + 10}, 74)">
    <rect x="0" y="0" width="${dateW}" height="34" rx="17" fill="${theme.panelBg}" fill-opacity="0.90" stroke="${theme.accent}" stroke-opacity="0.52" stroke-width="1.2"/>
    <text x="${dateW / 2}" y="22" text-anchor="middle" font-family="Noto Sans" font-size="13" font-weight="700" fill="${theme.textMuted}">${dateText}</text>
  </g>

  <!-- Headline & Divider -->
  ${titleSvg}
  <rect x="56" y="216" width="84" height="3.5" rx="1.75" fill="url(#accentBar)"/>

  <!-- Quote Preview Box -->
  <g>
    <rect x="56" y="232" width="694" height="82" rx="12" fill="${theme.panelInner}" fill-opacity="0.88" stroke="${theme.accentBright}" stroke-opacity="0.34" stroke-width="1.2"/>
    <line x1="72" y1="233" x2="734" y2="233" stroke="${theme.accentSoft}" stroke-opacity="0.18" stroke-width="1"/>
    <rect x="56" y="244" width="4" height="58" rx="2" fill="url(#accentBar)"/>
    <text x="74" y="252" font-family="Noto Sans" font-size="10.5" font-weight="700" fill="${theme.accentBright}" letter-spacing="1.2">NỘI DUNG TRỌNG TÂM</text>
    ${quoteLines.map((ln, idx) => {
      const y = quoteLines.length === 1 ? 284 : 274 + idx * 23;
      return `<text x="74" y="${y}" font-family="Noto Sans" font-size="15" font-weight="500" fill="${theme.textMuted}">${escapeCardText(ln)}</text>`;
    }).join('\n    ')}
  </g>

  <!-- Author Pill -->
  <g transform="translate(56, 326)">
    <rect x="0" y="0" width="${authorW}" height="28" rx="14" fill="${theme.panelBg}" fill-opacity="0.90" stroke="${theme.accent}" stroke-opacity="0.45" stroke-width="1.1"/>
    <text x="${authorW / 2}" y="19" text-anchor="middle" font-family="Noto Sans" font-size="11.5" font-weight="700" fill="${theme.accentSoft}" letter-spacing="0.6">${escapeCardText(authorLabel)}</text>
  </g>

  <!-- Right Emblem Showcase Panel -->
  <rect x="${panelX}" y="30" width="${panelW}" height="320" rx="16" fill="url(#panelBg)" stroke="${theme.accentBright}" stroke-opacity="0.52" stroke-width="1.5"/>
  <rect x="${panelX + 24}" y="30" width="${panelW - 48}" height="4" rx="2" fill="url(#accentBar)"/>
  <g transform="translate(${badgeX}, 48)">
    <rect x="0" y="0" width="${badgeW}" height="34" rx="17" fill="${theme.accent}" fill-opacity="0.22" stroke="${theme.accentBright}" stroke-opacity="0.76" stroke-width="1.4"/>
    ${sparkleStarSvg(20, 17, 6.5, theme.accentSoft)}
    <text x="36" y="22" font-family="Noto Sans" font-size="13" font-weight="700" fill="#FFFBEB" letter-spacing="0.6">${safePanelBadge}</text>
  </g>
  <circle cx="${panelX + 191}" cy="196" r="82" fill="none" stroke="${theme.accentBright}" stroke-opacity="0.22" stroke-width="1.4" stroke-dasharray="6 6"/>
  <circle cx="${panelX + 191}" cy="196" r="60" fill="none" stroke="${theme.accent}" stroke-opacity="0.38" stroke-width="1.4"/>
  ${emberVoxelCrestSvg(panelX + 121, 128, theme, 0.98)}
  ${sparkleStarSvg(panelX + 90, 138, 8.5, theme.accentSoft)}
  ${sparkleStarSvg(panelX + 292, 232, 10, theme.accentBright)}
  <text x="${panelX + 191}" y="316" text-anchor="middle" font-family="Noto Sans" font-size="12" font-weight="700" fill="${theme.accentSoft}" letter-spacing="2.2">${safeServer}</text>
</svg>`;
}

export async function renderAnnouncementBannerPng(options = {}) {
  const theme = resolveBannerTheme(
    options?.themeKeyOrIndex ?? options?.theme ?? resolveAnnouncementTheme(options?.tone),
  );
  const svg = buildAnnouncementBannerSvg({ ...options, themeKeyOrIndex: theme.key });
  const png = await renderCardWorker(svg, { timeoutMs: 6000 });
  const fileName = `announcement_${theme.key}.png`;
  const dataUrl = `data:image/png;base64,${png.toString('base64')}`;

  return {
    png,
    buffer: png,
    dataUrl,
    dataUri: dataUrl,
    width: 1200,
    height: 380,
    theme,
    fileName,
  };
}
