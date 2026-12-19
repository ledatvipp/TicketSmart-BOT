// Tra cứu thông tin hiển thị (tên, avatar) của thành viên guild qua Discord REST.
// Dùng cho dashboard (bảng xếp hạng Level Chat). Có cache TTL + giới hạn song song để không
// vượt rate limit; mọi lỗi mạng/API đều "mềm": thành viên không tra được sẽ trả về null.
const BASE = 'https://discord.com/api/v10';
const DISCORD_ID = /^\d{15,22}$/;
const HIT_TTL_MS = 10 * 60_000;
const MISS_TTL_MS = 2 * 60_000;
const MAX_ENTRIES = 500;
const CONCURRENCY = 4;
const REQUEST_TIMEOUT_MS = 3_000;

const cache = new Map(); // `${guildId}:${userId}` -> { value, expiresAt } (LRU)

export function clearGuildMemberCache() {
  cache.clear();
}

function avatarUrlFor(user) {
  if (user.avatar && /^[a-f0-9_]+$/i.test(user.avatar)) {
    return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`;
  }
  return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;
}

export function toMemberSummary(member) {
  const user = member?.user;
  if (!user || !DISCORD_ID.test(String(user.id))) return null;
  return {
    username: String(user.username || '').slice(0, 80),
    displayName: String(member.nick || user.global_name || user.username || '').slice(0, 80),
    avatarUrl: avatarUrlFor(user),
  };
}

function remember(key, value, ttl, now) {
  cache.delete(key);
  cache.set(key, { value, expiresAt: now + ttl });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
}

/**
 * @returns {Promise<Record<string, {username:string, displayName:string, avatarUrl:string}|null>>}
 */
export async function resolveGuildMembers(guildId, userIds, { fetchImpl = fetch, now = Date.now, token = process.env.BOT_TOKEN } = {}) {
  const result = {};
  const ids = [...new Set((userIds || []).map(String).filter((id) => DISCORD_ID.test(id)))];
  const missing = [];
  for (const id of ids) {
    const hit = cache.get(`${guildId}:${id}`);
    if (hit && hit.expiresAt > now()) {
      cache.delete(`${guildId}:${id}`);
      cache.set(`${guildId}:${id}`, hit);
      result[id] = hit.value;
    } else {
      result[id] = null;
      missing.push(id);
    }
  }
  if (!missing.length || !token || !DISCORD_ID.test(String(guildId))) return result;

  let rateLimited = false;
  const queue = [...missing];
  async function worker() {
    while (queue.length && !rateLimited) {
      const id = queue.shift();
      try {
        const response = await fetchImpl(`${BASE}/guilds/${guildId}/members/${id}`, {
          headers: { Authorization: `Bot ${token}` },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (response.status === 429) { rateLimited = true; return; }
        if (response.status === 404) { remember(`${guildId}:${id}`, null, MISS_TTL_MS, now()); continue; }
        if (!response.ok) continue;
        const summary = toMemberSummary(await response.json());
        result[id] = summary;
        remember(`${guildId}:${id}`, summary, summary ? HIT_TTL_MS : MISS_TTL_MS, now());
      } catch { /* lỗi mạng/timeout: bỏ qua, thử lại ở lần sau */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return result;
}
