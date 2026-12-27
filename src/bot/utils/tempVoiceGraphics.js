// ========================
// TempVoice Vector Graphics & Application Emoji Sync
// Pure Vector SVG -> PNG via @resvg/resvg-js worker (Noto Sans, zero external network assets)
// ========================

import { escapeCardText, renderCardWorker } from './rank-card.js';
import { TEMPVOICE_ACTIONS } from '../services/tempVoiceCore.js';
import logger from './logger.js';

// Crisp 24x24 vector SVG icon paths matching the TempVoice interface screenshot
const ICON_SVGS = Object.freeze({
  name: `
    <path d="M9 6H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h4" fill="none" stroke="#E2E8F0" stroke-width="2" stroke-linecap="round"/>
    <path d="M15 6h4a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-4" fill="none" stroke="#E2E8F0" stroke-width="2" stroke-linecap="round"/>
    <line x1="12" y1="3" x2="12" y2="21" stroke="#E2E8F0" stroke-width="2.2" stroke-linecap="round"/>
  `,
  limit: `
    <circle cx="9" cy="8.5" r="3.2" fill="#CBD5E1"/>
    <path d="M3 18.5c0-3.1 2.7-5 6-5s6 1.9 6 5" fill="#CBD5E1"/>
    <circle cx="16.5" cy="9.5" r="2.5" fill="#94A3B8"/>
    <path d="M15.8 14.3c2.8.3 5.2 1.8 5.2 4.2h-4.3" fill="#94A3B8"/>
  `,
  privacy: `
    <path d="M12 2.8 4.8 5.8v5.5c0 4.6 3.1 8.8 7.2 10 4.1-1.2 7.2-5.4 7.2-10V5.8L12 2.8Z" fill="none" stroke="#F43F5E" stroke-width="2" stroke-linejoin="round"/>
    <rect x="9" y="11" width="6" height="5" rx="1.2" fill="#F43F5E"/>
    <path d="M10.2 11V9.4a1.8 1.8 0 0 1 3.6 0V11" fill="none" stroke="#F43F5E" stroke-width="1.8" stroke-linecap="round"/>
  `,
  waiting: `
    <circle cx="12" cy="12" r="8.5" fill="none" stroke="#F59E0B" stroke-width="2" stroke-dasharray="3.2 2.8" stroke-linecap="round"/>
    <path d="M12 7.2V12l3.4 2.2" fill="none" stroke="#F59E0B" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
  `,
  chat: `
    <path d="M4.5 5.5h15a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.2V17H4.5A1.5 1.5 0 0 1 3 15.5V7a1.5 1.5 0 0 1 1.5-1.5Z" fill="#E2E8F0"/>
    <line x1="8" y1="9.6" x2="16" y2="9.6" stroke="#1E1F22" stroke-width="1.7" stroke-linecap="round"/>
    <line x1="8" y1="13" x2="13.5" y2="13" stroke="#1E1F22" stroke-width="1.7" stroke-linecap="round"/>
  `,
  trust: `
    <circle cx="9.5" cy="8.2" r="3.4" fill="#CBD5E1"/>
    <path d="M3 19c0-3.3 2.9-5.3 6.5-5.3 1.4 0 2.7.3 3.7.9" fill="#CBD5E1"/>
    <circle cx="17.5" cy="16.5" r="4.5" fill="#22C55E"/>
    <path d="M17.5 14.3v4.4M15.3 16.5h4.4" stroke="#0B1410" stroke-width="1.9" stroke-linecap="round"/>
  `,
  untrust: `
    <circle cx="9.5" cy="8.2" r="3.4" fill="#94A3B8"/>
    <path d="M3 19c0-3.3 2.9-5.3 6.5-5.3 1.4 0 2.7.3 3.7.9" fill="#94A3B8"/>
    <circle cx="17.5" cy="16.5" r="4.5" fill="#475569"/>
    <path d="M15.3 16.5h4.4" stroke="#F8FAFC" stroke-width="1.9" stroke-linecap="round"/>
    <line x1="4" y1="20" x2="20" y2="4" stroke="#EF4444" stroke-width="1.9" stroke-linecap="round"/>
  `,
  invite: `
    <path d="M6.4 4.2 9 3.6c.6-.1 1.2.2 1.4.8l1 2.7c.2.6 0 1.2-.5 1.6l-1.4 1.1c.9 1.8 2.4 3.3 4.2 4.2l1.1-1.4c.4-.5 1-.7 1.6-.5l2.7 1c.6.2.9.8.8 1.4l-.6 2.6c-.1.6-.7 1.1-1.4 1.1-7.2 0-13-5.8-13-13 0-.7.5-1.3 1.1-1.4Z" fill="#CBD5E1"/>
    <circle cx="17.5" cy="6.8" r="4" fill="#22C55E"/>
    <path d="M17.5 4.8v4M15.5 6.8h4" stroke="#0B1410" stroke-width="1.7" stroke-linecap="round"/>
  `,
  kick: `
    <path d="M6.4 4.2 9 3.6c.6-.1 1.2.2 1.4.8l1 2.7c.2.6 0 1.2-.5 1.6l-1.4 1.1c.9 1.8 2.4 3.3 4.2 4.2l1.1-1.4c.4-.5 1-.7 1.6-.5l2.7 1c.6.2.9.8.8 1.4l-.6 2.6c-.1.6-.7 1.1-1.4 1.1-7.2 0-13-5.8-13-13 0-.7.5-1.3 1.1-1.4Z" fill="#94A3B8"/>
    <circle cx="17.5" cy="6.8" r="4" fill="#EF4444"/>
    <path d="M15.6 4.9 19.4 8.7M19.4 4.9 15.6 8.7" stroke="#FFF1F2" stroke-width="1.6" stroke-linecap="round"/>
  `,
  region: `
    <circle cx="12" cy="12" r="8.5" fill="none" stroke="#CBD5E1" stroke-width="1.9"/>
    <ellipse cx="12" cy="12" rx="4" ry="8.5" fill="none" stroke="#CBD5E1" stroke-width="1.6"/>
    <line x1="3.8" y1="9.2" x2="20.2" y2="9.2" stroke="#CBD5E1" stroke-width="1.5"/>
    <line x1="3.8" y1="14.8" x2="20.2" y2="14.8" stroke="#CBD5E1" stroke-width="1.5"/>
  `,
  block: `
    <circle cx="9.5" cy="8.2" r="3.4" fill="#CBD5E1"/>
    <path d="M3 19c0-3.3 2.9-5.3 6.5-5.3 1.4 0 2.7.3 3.7.9" fill="#CBD5E1"/>
    <circle cx="17.5" cy="16.5" r="4.5" fill="none" stroke="#EF4444" stroke-width="2.1"/>
    <line x1="14.4" y1="19.6" x2="20.6" y2="13.4" stroke="#EF4444" stroke-width="2.1" stroke-linecap="round"/>
  `,
  unblock: `
    <circle cx="9.5" cy="8.2" r="3.4" fill="#94A3B8"/>
    <path d="M3 19c0-3.3 2.9-5.3 6.5-5.3 1.4 0 2.7.3 3.7.9" fill="#94A3B8"/>
    <circle cx="17.5" cy="16.5" r="4.5" fill="none" stroke="#94A3B8" stroke-width="1.9"/>
    <path d="M15.4 16.5l1.5 1.5 3-3" fill="none" stroke="#22C55E" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  `,
  claim: `
    <path d="M3.5 17.5 2.5 7.5l5 4 4.5-6 4.5 6 5-4-1 10Z" fill="#FACC15" stroke="#EAB308" stroke-width="1.2" stroke-linejoin="round"/>
    <rect x="4" y="18.2" width="16" height="2.2" rx="1" fill="#EAB308"/>
  `,
  transfer: `
    <path d="M3 16.5 2.2 8l4.4 3.4L10.5 6l3.9 5.4L18.8 8l-.8 8.5Z" fill="#F59E0B" stroke="#D97706" stroke-width="1.1" stroke-linejoin="round"/>
    <rect x="3.5" y="17.3" width="14" height="2.1" rx="1" fill="#D97706"/>
    <path d="M16 14.5h5.5m0 0-2.1-2.1m2.1 2.1-2.1 2.1" fill="none" stroke="#FDE047" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
  `,
  delete: `
    <path d="M4.5 7h15" stroke="#EF4444" stroke-width="2" stroke-linecap="round"/>
    <path d="M9 7V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v2" fill="none" stroke="#EF4444" stroke-width="1.9"/>
    <path d="M6.8 7l1 12.2a1.8 1.8 0 0 0 1.8 1.6h4.8a1.8 1.8 0 0 0 1.8-1.6l1-12.2" fill="#EF4444" fill-opacity="0.24" stroke="#EF4444" stroke-width="1.9" stroke-linejoin="round"/>
    <line x1="10.2" y1="10.6" x2="10.2" y2="17" stroke="#EF4444" stroke-width="1.8" stroke-linecap="round"/>
    <line x1="13.8" y1="10.6" x2="13.8" y2="17" stroke="#EF4444" stroke-width="1.8" stroke-linecap="round"/>
  `,
});

const cachedLegendRef = { buffer: null };
const cachedEmojiMapRef = { appId: '', map: null };

export function buildTempVoiceIconSvg(actionKey, size = 128) {
  const inner = ICON_SVGS[actionKey] || ICON_SVGS.chat;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">${inner}</svg>`;
}

export function buildTempVoiceLegendSvg() {
  const width = 1410;
  const height = 260;
  const padX = 24;
  const padY = 22;
  const cols = 5;
  const rows = 3;
  const gapX = 16;
  const gapY = 14;
  const tileW = Math.floor((width - padX * 2 - gapX * (cols - 1)) / cols);
  const tileH = Math.floor((height - padY * 2 - gapY * (rows - 1)) / rows);

  const tilesSvg = TEMPVOICE_ACTIONS.map((action, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = padX + col * (tileW + gapX);
    const y = padY + row * (tileH + gapY);
    const iconSvg = ICON_SVGS[action.key] || ICON_SVGS.chat;
    const iconScale = 1.45;
    const iconX = x + 18;
    const iconY = y + Math.round((tileH - 24 * iconScale) / 2);
    const textX = x + 68;
    const titleSize = action.labelEn.length >= 11 ? 19 : 22;

    return `
      <g>
        <rect x="${x}" y="${y}" width="${tileW}" height="${tileH}" rx="12" fill="#1E1F22" stroke="#36393F" stroke-width="1.5"/>
        <rect x="${x}" y="${y + 10}" width="4" height="${tileH - 20}" rx="2" fill="${action.accentColor}" fill-opacity="0.85"/>
        <g transform="translate(${iconX}, ${iconY}) scale(${iconScale})">${iconSvg}</g>
        <text x="${textX}" y="${y + 30}" font-family="Noto Sans" font-size="${titleSize}" font-weight="700" fill="#F8FAFC" letter-spacing="0.4">${escapeCardText(action.labelEn)}</text>
        <text x="${textX}" y="${y + 50}" font-family="Noto Sans" font-size="14" font-weight="400" fill="#94A3B8">${escapeCardText(action.labelVi)}</text>
      </g>
    `;
  }).join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect x="0" y="0" width="${width}" height="${height}" rx="16" fill="#2B2D31"/>
    ${tilesSvg}
  </svg>`;
}

export async function renderTempVoiceLegendPng() {
  if (cachedLegendRef.buffer) return cachedLegendRef.buffer;
  const svg = buildTempVoiceLegendSvg();
  const buffer = await renderCardWorker(svg, { timeoutMs: 8000 });
  cachedLegendRef.buffer = buffer;
  return buffer;
}

export async function renderTempVoiceIconPng(actionKey, size = 128) {
  const svg = buildTempVoiceIconSvg(actionKey, size);
  return renderCardWorker(svg, { timeoutMs: 6000 });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sync the 15 TempVoice Application Emojis via raw Discord REST API v10
 * (compatible with discord.js 14.14.1 which predates ApplicationEmojiManager).
 * Falls back cleanly to empty map (Unicode emojis) if anything fails.
 */
export async function syncTempVoiceApplicationEmojis(client, { fetchImpl = globalThis.fetch } = {}) {
  const appId = String(client?.application?.id || process.env.CLIENT_ID || '').trim();
  const token = String(client?.token || process.env.BOT_TOKEN || '').trim();
  if (!appId || !token || typeof fetchImpl !== 'function') {
    return {};
  }

  if (cachedEmojiMapRef.appId === appId && cachedEmojiMapRef.map && Object.keys(cachedEmojiMapRef.map).length === TEMPVOICE_ACTIONS.length) {
    return cachedEmojiMapRef.map;
  }

  const baseUrl = `https://discord.com/api/v10/applications/${appId}/emojis`;
  const headers = {
    Authorization: `Bot ${token}`,
    'Content-Type': 'application/json',
  };

  try {
    const listResp = await fetchImpl(baseUrl, { method: 'GET', headers });
    if (!listResp.ok) {
      logger?.warn?.(`[TempVoice] Không đọc được Application Emojis (HTTP ${listResp.status}), dùng Unicode fallback.`);
      return {};
    }
    const listJson = await listResp.json();
    const existingItems = Array.isArray(listJson?.items) ? listJson.items : [];
    const byName = new Map(existingItems.map((e) => [String(e.name), e]));

    const emojiMap = {};
    for (const action of TEMPVOICE_ACTIONS) {
      const existing = byName.get(action.emojiName);
      if (existing?.id) {
        emojiMap[action.key] = { id: String(existing.id), name: String(existing.name) };
        continue;
      }

      try {
        const pngBuffer = await renderTempVoiceIconPng(action.key, 128);
        const dataUri = `data:image/png;base64,${pngBuffer.toString('base64')}`;
        const createResp = await fetchImpl(baseUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: action.emojiName,
            image: dataUri,
          }),
        });
        if (createResp.ok) {
          const created = await createResp.json();
          if (created?.id) {
            emojiMap[action.key] = { id: String(created.id), name: String(created.name || action.emojiName) };
          }
        } else {
          logger?.warn?.(`[TempVoice] Tạo emoji ${action.emojiName} trả HTTP ${createResp.status}`);
        }
      } catch (iconErr) {
        logger?.warn?.(`[TempVoice] Lỗi render/upload emoji ${action.emojiName}: ${iconErr.message}`);
      }

      await sleep(150);
    }

    cachedEmojiMapRef.appId = appId;
    cachedEmojiMapRef.map = emojiMap;
    logger?.info?.(`[TempVoice] Đã đồng bộ ${Object.keys(emojiMap).length}/${TEMPVOICE_ACTIONS.length} custom emojis.`);
    return emojiMap;
  } catch (err) {
    logger?.warn?.(`[TempVoice] Không đồng bộ được Application Emojis: ${err.message}`);
    return {};
  }
}
