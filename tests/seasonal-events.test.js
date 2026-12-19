import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, watch } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ChannelType, Collection, PermissionFlagsBits } from 'discord.js';
import { createSeasonalJobs, eventWindow } from '../src/bot/jobs/seasonalEvents.js';

const guildId = '1390328557040828569';
const channelId = '1390332656390115439';
const roleId = '1390328557066256455';
const poster = Buffer.from('prepared poster');
const dec12 = '2026-12-12T00:00:00Z';

async function waitForPreparedPoster(directory) {
  const observer = watch(directory, { signal: AbortSignal.timeout(10000) });
  for await (const event of observer) if (event.filename === '2026-12-12.png') break;
}

async function fixture(t, time = dec12) {
  const directory = await mkdtemp(join(tmpdir(), 'is7mc-seasonal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sent = [], icons = [];
  const state = { now: new Date(time), generationCount: 0 };
  const channel = {
    guildId, type: ChannelType.GuildAnnouncement,
    messages: { fetch: async () => new Collection() },
    permissionsFor: () => ({ has: bit => bit === PermissionFlagsBits.ReadMessageHistory }),
    send: async message => { sent.push(message); return { id: String(sent.length) }; },
  };
  const guild = {
    icon: 'previous',
    channels: { fetch: async id => { assert.equal(id, channelId); return channel; } },
    roles: { fetch: async id => { assert.equal(id, roleId); return { name: 'Cá Con', mentionable: true }; } },
    members: { me: {} },
    async setIcon(bytes, reason) {
      icons.push({ bytes, reason });
      this.icon = String(icons.length);
      return this;
    },
  };
  const client = {
    user: { id: 'bot' }, guilds: { fetch: async id => { assert.equal(id, guildId); return guild; } },
  };
  const options = {
    directory, clock: () => state.now,
    generate: async (month, logo, config) => {
      state.generationCount++;
      assert.equal(month, 12);
      assert.equal(logo.subarray(1, 4).toString(), 'PNG');
      assert.equal(config.guildId, guildId);
      return poster;
    },
  };
  return { state, options, guild, channel, sent, icons, directory, jobs: () => createSeasonalJobs(client, options) };
}

test('delivers the twelve double dates at 07:00 Vietnam, with preparation exactly 24 hours earlier', () => {
  for (let month = 1; month <= 12; month++) {
    const start = Date.UTC(2028, month - 1, month);
    const id = new Date(start).toISOString().slice(0, 10);
    const window = offset => eventWindow(new Date(start + offset));
    assert.equal(window(-86_400_001).prepare, false, id);
    assert.equal(window(-86_400_000).prepare, true, id);
    assert.equal(window(-1).due, false, id);
    assert.deepEqual(window(0), { id, month, start, prepare: true, due: true });
    assert.equal(window(17 * 3_600_000 - 1).due, true, id);
    assert.equal(window(17 * 3_600_000).due, false, id);
  }
  for (const [time, next] of [
    ['2026-12-31T18:00:00Z', '2027-01-01'],
    ['2027-01-31T23:59:59Z', '2027-02-02'],
    ['2028-02-29T16:59:59Z', '2028-03-03'],
    ['2027-02-28T17:00:00Z', '2027-03-03'],
  ]) assert.equal(eventWindow(new Date(time)).id, next);
});

test('a missed 07:00 post catches up once with the intended ping, poster, link and stable nonce', async t => {
  const f = await fixture(t, '2026-12-12T16:59:59Z');
  const jobs = f.jobs();
  await Promise.all([jobs.promotion(), jobs.promotion()]);
  await jobs.promotion();
  await f.jobs().promotion(); // New process with the same receipt directory.
  assert.equal(f.sent.length, 1);
  assert.equal(f.state.generationCount, 0);
  const [message] = f.sent;
  assert.equal(message.nonce, 'is7mc-2026-12-12');
  assert.equal(message.enforceNonce, true);
  assert.deepEqual(message.allowedMentions, { parse: [], roles: [roleId] });
  assert.equal(message.content, '<@&' + roleId + '>');
  assert.equal(message.files[0].name, 'is7mc-2026-12-12.png');
  assert.equal(message.files[0].attachment.subarray(1, 4).toString(), 'PNG');
  assert.equal(message.embeds[0].image.url, 'attachment://' + message.files[0].name);
  assert.match(message.embeds[0].title, /12\/12.*100%/);
  assert.equal(message.components[0].components[0].url, 'https://www.is7mc.net/napthe');
  assert.equal(await readFile(join(f.directory, '2026-12-12.sent'), 'utf8'), '1');
});

test('a lost send acknowledgement reconciles the next page of Discord history before retrying', async t => {
  const f = await fixture(t);
  let delivered;
  let fetches = 0;
  let sends = 0;
  function historyMessage(id, author, file) {
    return [id, { id, author: { id: author }, createdTimestamp: +f.state.now,
      attachments: new Collection([['file', { name: file }]]) }];
  }
  f.channel.send = async message => {
    sends++;
    delivered = historyMessage('confirmed', 'bot', message.files[0].name);
    throw Error('lost acknowledgement');
  };
  f.channel.messages.fetch = async ({ before, limit }) => {
    assert.equal(limit, 100);
    if (!delivered) return new Collection();
    fetches++;
    if (before) {
      assert.equal(before, '99');
      return new Collection([delivered]);
    }
    return new Collection(Array.from({ length: 100 }, (_, n) => n % 2
      ? historyMessage(String(n), 'bot', 'unrelated.png')
      : historyMessage(String(n), 'other', 'is7mc-2026-12-12.png')));
  };
  await assert.rejects(f.jobs().promotion(), /lost acknowledgement/);
  await f.jobs().promotion();
  assert.equal(sends, 1);
  assert.equal(fetches, 2);
  assert.equal(await readFile(join(f.directory, '2026-12-12.sent'), 'utf8'), 'confirmed');
});

test('unavailable history, a wrong guild and an unmentionable role each prevent a send and allow retry', async t => {
  const f = await fixture(t);
  const jobs = f.jobs();
  f.channel.guildId = 'other';
  await assert.rejects(jobs.promotion(), /IS7MC/);
  f.channel.guildId = guildId;
  const permissions = f.channel.permissionsFor;
  f.channel.permissionsFor = () => ({ has: () => false });
  await assert.rejects(jobs.promotion(), /lịch sử/);
  f.channel.permissionsFor = permissions;
  f.channel.messages.fetch = async () => { throw Error('missing history'); };
  await assert.rejects(jobs.promotion(), /missing history/);
  f.channel.messages.fetch = async () => new Collection();
  const originalRole = f.guild.roles.fetch;
  f.guild.roles.fetch = async () => ({ name: 'Cá Con', mentionable: false });
  await assert.rejects(jobs.promotion(), /Cá Con/);
  assert.equal(f.sent.length, 0);
  f.guild.roles.fetch = originalRole;
  await jobs.promotion();
  assert.equal(f.sent.length, 1);
});

test('a slow permission lookup that crosses local midnight cannot publish the expired offer', async t => {
  const f = await fixture(t, '2026-12-12T16:59:59Z');
  f.guild.roles.fetch = async () => {
    f.state.now = new Date('2026-12-12T17:00:00Z');
    return { name: 'Cá Con', mentionable: true };
  };
  const jobs = f.jobs();
  await jobs.promotion();
  assert.equal(f.sent.length, 0);
});

test('a failed early preview survives reboot without a new charge and retries in the final 24 hours', async t => {
  const f = await fixture(t, '2026-11-20T00:00:00Z');
  let attempts = 0, failed;
  const firstAttempt = new Promise(resolve => { failed = resolve; });
  const generate = f.options.generate;
  f.options.generate = async (...args) => {
    if (++attempts === 1) {
      failed();
      throw Error('provider offline');
    }
    return generate(...args);
  };
  await f.jobs().promotion();
  await firstAttempt;
  const restarted = f.jobs();
  await restarted.promotion();
  await restarted.promotion();
  assert.equal(attempts, 1);
  f.state.now = new Date('2026-12-11T00:00:00Z');
  const published = waitForPreparedPoster(f.directory);
  await restarted.promotion();
  await published;
  assert.equal(attempts, 2);
  assert.deepEqual(await readFile(join(f.directory, '2026-12-12.png')), poster);
  assert.equal(f.sent.length, 0);
});

test('successful preparation persists the monthly poster and survives restart until delivery', async t => {
  const f = await fixture(t, '2026-12-11T00:00:00Z');
  const published = waitForPreparedPoster(f.directory);
  const jobs = f.jobs();
  await Promise.all([jobs.promotion(), jobs.promotion()]);
  await published;
  assert.equal(f.sent.length, 0);
  assert.deepEqual(await readFile(join(f.directory, '2026-12-12.png')), poster);
  f.state.now = new Date(dec12);
  await f.jobs().promotion();
  assert.deepEqual(f.sent[0].files[0].attachment, poster);
  assert.equal(f.state.generationCount, 1);
});

test('failed pre-generation uses the bundled artwork at 07:00 and the icon sync runs independently', async t => {
  const f = await fixture(t, '2026-12-09T12:00:00+07:00');
  let started, failGeneration;
  const generating = new Promise(resolve => { started = resolve; });
  f.options.generate = async () => {
    f.state.generationCount++;
    started();
    return new Promise((_, reject) => { failGeneration = reject; });
  };
  const jobs = f.jobs();
  await jobs.syncIcon();
  await jobs.syncIcon();
  await f.jobs().syncIcon();
  assert.equal(f.icons.length, 1);
  assert.match(f.icons[0].reason, /logo/);
  f.state.now = new Date('2026-12-11T23:59:59Z');
  await jobs.promotion();
  await generating;
  await jobs.syncIcon();
  assert.equal(f.icons.length, 2);
  assert.match(f.icons[1].reason, /giang-sinh/);
  assert.equal(f.sent.length, 0);
  failGeneration(Error('image providers unavailable'));
  await new Promise(resolve => setImmediate(resolve));
  f.state.now = new Date(dec12);
  await jobs.promotion();
  assert.equal(f.sent.length, 1);
  assert.equal(f.state.generationCount, 1);
  const png = f.sent[0].files[0].attachment;
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 800);
});
