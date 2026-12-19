import { discordInviteCodes } from './policy.js';

const cache = new Map();
const pending = new Map();
async function resolveInvite(code) {
  const response = await fetch(`https://discord.com/api/v10/invites/${encodeURIComponent(code)}?with_counts=false`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Không xác minh được invite');
  return (await response.json())?.guild?.id || null;
}

export async function inspectDiscordInvites(content, config, guildId, read = resolveInvite, now = Date.now()) {
  if (!config.blockExternalInvites) return null;
  for (const code of discordInviteCodes(content)) {
    if ((config.allowedInviteCodes || []).includes(code)) continue;
    for (const [oldCode, row] of cache) if (row.expiresAt <= now) cache.delete(oldCode);
    let target;
    try {
      if (read !== resolveInvite) target = await read(code);
      else {
        const cached = cache.get(code);
        if (cached) target = cached.guildId;
        else {
          if (pending.size >= 20 && !pending.has(code)) return { code, status: 'review' };
          let promise = pending.get(code);
          if (!promise) { promise = resolveInvite(code).finally(() => pending.delete(code)); pending.set(code, promise); }
          target = await promise;
          cache.set(code, { guildId: target, expiresAt: now + 300_000 });
          while (cache.size > 500) cache.delete(cache.keys().next().value);
        }
      }
    } catch { return { code, status: 'review' }; }
    if (!target) return { code, status: 'review' };
    if (target !== guildId) return { code, status: 'blocked' };
  }
  return null;
}
