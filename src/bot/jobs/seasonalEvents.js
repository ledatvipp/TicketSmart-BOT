import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ChannelType, PermissionFlagsBits as Permission } from 'discord.js';
import { seasonalIcon } from './seasonalIconCalendar.js';
import { composePromotionPoster, generatePromotionPoster } from '../../intelligence/promotionPoster.js';
import logger from '../utils/logger.js';

const guildId = '1390328557040828569';
const channelId = '1390332656390115439';
const roleId = '1390328557066256455';
const supportUrl = 'https://www.is7mc.net/napthe';
const assets = new URL('../assets/', import.meta.url);
const dayMs = 86400000;

export function eventWindow(now) {
  const vn = new Date(now.getTime() + 7 * 3600000);
  const year = vn.getUTCFullYear();
  const month = vn.getUTCMonth() + 1;
  // 07:00 in Vietnam is exactly 00:00 UTC; the local event ends 17 hours later.
  let start = Date.UTC(year, month - 1, month);
  if (+now >= start + 17 * 3600000) {
    const next = new Date(Date.UTC(year, month, 1));
    start = Date.UTC(next.getUTCFullYear(), next.getUTCMonth(), next.getUTCMonth() + 1);
  }
  const date = new Date(start);
  return { id: date.toISOString().slice(0, 10), month: date.getUTCMonth() + 1, start,
    prepare: +now >= start - dayMs, due: +now >= start && +now < start + 17 * 3600000 };
}

export function promotionMessage(event, poster) {
  const date = `${event.month}/${event.month}`;
  const filename = `is7mc-${event.id}.png`;
  return {
    content: `<@&${roleId}>`,
    allowedMentions: { parse: [], roles: [roleId] },
    nonce: `is7mc-${event.id}`,
    enforceNonce: true,
    embeds: [{
      title: `🐡 Ngày đôi ${date} · Ủng hộ nhận thêm 100% xu`,
      description: 'Hôm nay, cứ mỗi **100 xu** bạn ủng hộ, IS7MC tặng thêm **100 xu**. Cảm ơn bạn đã đồng hành cùng đàn cá!',
      color: 0xFFBA52,
      fields: [
        { name: '✨ Rủ bạn đi săn XP', value: 'Hôm nay có **x2 kinh nghiệm Minecraft** ở các cụm mở booster sự kiện. Nhặt một quả cầu kinh nghiệm, nhận gấp đôi XP!' },
        { name: '⏰ Đến khi nào?', value: `Đến **23:59 ngày ${date}**, giờ Việt Nam.` },
      ],
      image: { url: `attachment://${filename}` },
      footer: { text: 'IS7MC Network • is7mc.net' },
    }],
    files: [{ attachment: poster, name: filename, description: `Cá nóc IS7MC mừng ngày đôi ${date} · Ủng hộ +100% xu` }],
    components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Ủng hộ', url: supportUrl }] }],
  };
}

async function optionalFile(path) {
  try { return await readFile(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

async function save(path, content) {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, content);
  await rename(temp, path);
}

// Reconcile the Discord send/receipt gap even after the short Discord nonce window.
async function existingPost(channel, event, authorId) {
  let before;
  while (true) {
    const messages = await channel.messages.fetch({ limit: 100, ...(before && { before }), cache: false });
    const found = messages.find(message => message.author.id === authorId && message.createdTimestamp >= event.start &&
      message.attachments.some(file => file.name === `is7mc-${event.id}.png`));
    if (found) return found.id;
    const oldest = messages.last();
    if (messages.size < 100 || oldest.createdTimestamp < event.start) return null;
    before = oldest.id;
  }
}

export function createSeasonalJobs(client, {
  directory = join(process.cwd(), 'backups', 'seasonal-discord', guildId),
  clock = () => new Date(), generate = generatePromotionPoster, compose = composePromotionPoster,
} = {}) {
  let iconKey, complete, earlyPreview, busy = false, nextGeneration = 0;
  let preparing;
  const readyDir = () => mkdir(directory, { recursive: true });
  const logo = () => readFile(new URL('seasonal-icons/logo.png', assets));
  const guild = () => client.guilds.fetch(guildId);

  async function syncIcon() {
    const icon = seasonalIcon(clock());
    if (iconKey === icon) return;
    await readyDir();
    const recordPath = join(directory, 'guild-icon.json');
    const saved = JSON.parse((await optionalFile(recordPath)) || 'null');
    const target = await guild();
    if (saved?.name !== icon || saved.hash !== target.icon) {
      const bytes = await readFile(new URL(`seasonal-icons/${icon}.png`, assets));
      const updated = await target.setIcon(bytes, `Lịch sự kiện IS7MC · ${icon}`);
      await save(recordPath, JSON.stringify({ name: icon, hash: updated.icon }));
    }
    iconKey = icon;
  }

  async function promotion() {
    const event = eventWindow(clock());
    if (busy || complete === event.id || (!event.prepare && earlyPreview === event.id)) return;
    busy = true;
    try {
      await readyDir();
      const receipt = join(directory, `${event.id}.sent`);
      if (await optionalFile(receipt)) { complete = event.id; return; }
      const path = join(directory, `${event.id}.png`);
      let poster = await optionalFile(path);
      if (!event.prepare) {
        // Prepare the next campaign once on installation or rollover, without
        // charging for a new request on every restart if the provider is down.
        earlyPreview = event.id;
        if (poster) return;
        try { await writeFile(join(directory, `${event.id}.preview`), '', { flag: 'wx' }); }
        catch (error) { if (error.code === 'EEXIST') return; throw error; }
      }
      if (!poster && !preparing && +clock() >= nextGeneration && !event.due) {
        nextGeneration = +clock() + 6 * 3600000;
        preparing = (async () => {
          await save(path, await generate(event.month, await logo(), { guildId }));
          logger.success(`[Ngày đôi] Poster AI ${event.id} đã sẵn sàng`);
        })()
          .catch(error => logger.warn(`[Ngày đôi] Chưa tạo được poster ${event.id}: ${error.message}`))
          .finally(() => { preparing = null; });
      }
      if (!event.due) return;
      const target = await guild();
      const channel = await target.channels.fetch(channelId);
      if (![ChannelType.GuildAnnouncement, ChannelType.GuildText].includes(channel?.type) || channel.guildId !== guildId) {
        throw new Error('Không tìm thấy kênh thông báo IS7MC');
      }
      const permissions = channel.permissionsFor(target.members.me);
      if (!permissions?.has(Permission.ReadMessageHistory)) throw new Error('Bot cần quyền đọc lịch sử kênh thông báo');
      const previous = await existingPost(channel, event, client.user.id);
      if (previous) { await save(receipt, previous); complete = event.id; return; }
      const role = await target.roles.fetch(roleId);
      if (!role || role.name !== 'Cá Con' || (!role.mentionable && !permissions?.has(Permission.MentionEveryone))) {
        throw new Error('Bot chưa thể nhắc đúng vai trò Cá Con');
      }
      if (!poster) {
        // A cold start at 07:00 must not wait for either provider's request timeout.
        poster ??= await compose(event.month, await logo(), await readFile(new URL('promotion-fallback.png', assets)));
        await save(path, poster);
      }
      if (eventWindow(clock()).id !== event.id) return;
      const sent = await channel.send(promotionMessage(event, poster));
      await save(receipt, sent.id);
      complete = event.id;
      logger.success(`[Ngày đôi] Đã đăng ${event.id}, tin ${sent.id}`);
    } finally { busy = false; }
  }
  return { syncIcon, promotion };
}

export function startSeasonalEvents(client) {
  if (process.env.GUILD_ID && process.env.GUILD_ID !== guildId) return;
  const jobs = createSeasonalJobs(client);
  for (const [name, run] of Object.entries(jobs)) {
    let running = false;
    let retryAfter = 0;
    const tick = async () => {
      if (running || Date.now() < retryAfter) return;
      running = true;
      try { await run(); }
      catch (error) {
        retryAfter = Date.now() + 60000;
        logger.warn(`[Lịch IS7MC/${name}] ${error.message}`);
      } finally { running = false; }
    };
    void tick();
    setInterval(tick, 15000).unref();
  }
}

