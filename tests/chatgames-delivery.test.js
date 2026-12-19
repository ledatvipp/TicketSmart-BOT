import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Collection } from 'discord.js';
import { PrismaClient } from '../src/generated/client/index.js';
import { normalizeChatLevelConfig } from '../src/services/chatLevelService.js';
import {
  createDueChatGameRound, openChatGameRound, claimChatGameAnswer, expireDueChatGameRounds,
  getChatGameOpenRoundsNeedingMessage, getChatGameRoundsNeedingPresentation, cancelStaleChatGameRounds,
  attachChatGameQuestionMessage,
} from '../src/services/chatGameService.js';
import {
  publishChatGameRound, recoverPending, updatePresentation, isChatGameQuestionMessage,
  questionEmbed, winnerEmbed, expiredEmbed,
} from '../src/bot/jobs/chatGames.js';
import { data, helpEmbed, configEmbed } from '../src/bot/commands/chatgames.js';

const guildId = '100000000000000001';
const channelId = '100000000000000002';
const userId = '100000000000000003';
const botUserId = '100000000000000004';
const start = new Date('2026-10-04T00:00:00.000Z');
const config = normalizeChatLevelConfig({ chatGames: { enabled: true, categories: ['arithmetic'], maxAttemptsPerUser: 2, attemptCooldownSeconds: 2 } });
let temporaryDirectory;
let db;
let messageSequence = 10n;
const messageId = () => String(100000000000000000n + messageSequence++);

// Run the real migration chain without invoking Prisma CLI or loading production dotenv.
async function migrate(databasePath) {
  const migrationDirectory = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(migrationDirectory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  const sql = [];
  for (const entry of entries) sql.push(await readFile(new URL(`${entry.name}/migration.sql`, migrationDirectory), 'utf8'));
  let sqlite;
  try { sqlite = await import('node:sqlite'); } catch { /* Node 18 uses the existing Python fallback. */ }
  if (sqlite) {
    const connection = new sqlite.DatabaseSync(databasePath);
    try {
      connection.exec('PRAGMA foreign_keys=ON');
      for (const statement of sql) connection.exec(statement);
      assert.deepEqual(connection.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { connection.close(); }
    return;
  }
  const result = spawnSync(process.env.PYTHON || 'python3', ['-c',
    'import json,sqlite3,sys\np=json.load(sys.stdin)\nc=sqlite3.connect(p["path"])\nc.execute("PRAGMA foreign_keys=ON")\nfor s in p["sql"]: c.executescript(s)\nassert not list(c.execute("PRAGMA foreign_key_check"))\nc.close()'],
  { input: JSON.stringify({ path: databasePath, sql }), encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
}

before(async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'chatgames-tests-'));
  const databasePath = join(temporaryDirectory, 'chatgames.db');
  await migrate(databasePath);
  db = new PrismaClient({ datasources: { db: { url: `file:${databasePath.replaceAll('\\', '/')}` } } });
  await db.$connect();
});

beforeEach(async () => {
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS reject_chatgame_open');
  await db.chatGameAnswerAttempt.deleteMany();
  await db.chatGameWin.deleteMany();
  await db.chatGameRound.deleteMany();
  await db.chatGameChannelState.deleteMany();
  await db.chatGamePlayerStat.deleteMany();
  await db.chatLevelRewardGrant.deleteMany();
  await db.chatLevelProfile.deleteMany();
});

after(async () => {
  await db?.$disconnect();
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
});

async function pendingRound() {
  await db.chatGameChannelState.create({ data: { guildId, channelId, nextQuestionAt: start } });
  const result = await createDueChatGameRound({ guildId, channelId, config, now: start, random: () => 0, db });
  assert.equal(result.created, true);
  return result.round;
}

const readRound = (round) => db.chatGameRound.findUnique({ where: { id: round.id } });
const sentMessage = (round, overrides = {}) => ({
  id: messageId(), author: { id: botUserId }, webhookId: null,
  createdAt: new Date(start.getTime() + 5000), createdTimestamp: start.getTime() + 5000,
  embeds: [{ footer: { text: `ChatGame round ${round.id} • Cách nhau 2 giây/lượt` } }],
  ...overrides,
});
const historyChannel = (...messages) => ({ messages: { fetch: async () => new Collection(messages.map((message) => [message.id, message])) } });

test('Delivery stays PENDING during send and opens at the acknowledged Discord timestamp', async () => {
  const round = await pendingRound();
  const sent = sentMessage(round);
  const result = await publishChatGameRound({ send: async (payload) => {
    assert.equal((await readRound(round)).status, 'PENDING');
    assert.deepEqual(payload.allowedMentions, { parse: [] });
    return sent;
  } }, round, config, { db });
  assert.equal(result.opened, true);
  const stored = await readRound(round);
  assert.equal(stored.status, 'OPEN');
  assert.equal(stored.questionMessageId, sent.id);
  assert.equal(stored.openedAt.getTime(), sent.createdAt.getTime());
  assert.equal(stored.expiresAt.getTime(), sent.createdAt.getTime() + config.chatGames.answerWindowSeconds * 1000);
});

test('A definite Discord rejection cancels PENDING and releases the active slot', async () => {
  const round = await pendingRound();
  await assert.rejects(publishChatGameRound({ send: async () => { throw Object.assign(new Error('Missing permissions'), { code: 50013 }); } }, round, config, { db }));
  const stored = await readRound(round);
  assert.equal(stored.status, 'CANCELLED');
  assert.equal(stored.activeSlot, null);
  assert.equal(stored.openedAt, null);
  assert.ok((await db.chatGameChannelState.findFirst()).nextQuestionAt > start);
});

test('An ambiguous send failure stays PENDING and is recovered without another send', async () => {
  const round = await pendingRound();
  const sent = sentMessage(round);
  await assert.rejects(publishChatGameRound({ send: async () => { throw new Error('socket timeout after delivery'); } }, round, config, { db }));
  assert.equal((await readRound(round)).status, 'PENDING');
  await recoverPending(historyChannel(sent), round, config, botUserId, { db, now: new Date(start.getTime() + 10000) });
  assert.equal((await readRound(round)).questionMessageId, sent.id);
});

test('A real SQLite OPEN write failure keeps the delivered round recoverable', async () => {
  const round = await pendingRound();
  const sent = sentMessage(round);
  await db.$executeRawUnsafe(`CREATE TRIGGER reject_chatgame_open BEFORE UPDATE OF status ON ChatGameRound WHEN NEW.status = 'OPEN' BEGIN SELECT RAISE(ABORT, 'test write failure'); END`);
  await assert.rejects(publishChatGameRound({ send: async () => sent }, round, config, { db }));
  assert.equal((await readRound(round)).status, 'PENDING');
  await db.$executeRawUnsafe('DROP TRIGGER reject_chatgame_open');
  await recoverPending(historyChannel(sent), round, config, botUserId, { db });
  assert.equal((await readRound(round)).status, 'OPEN');
});

test('Recovery trusts only the current bot, no webhook, and exact round marker', async () => {
  const round = await pendingRound();
  const valid = sentMessage(round);
  const wrongBot = sentMessage(round, { author: { id: userId } });
  const webhook = sentMessage(round, { webhookId: messageId() });
  const wrongMarker = sentMessage(round, { embeds: [{ footer: { text: `ChatGame round ${round.id}extra` } }] });
  for (const message of [wrongBot, webhook, wrongMarker]) assert.equal(isChatGameQuestionMessage(message, round.id, botUserId), false);
  assert.equal(isChatGameQuestionMessage(valid, round.id, botUserId), true);
  assert.equal(isChatGameQuestionMessage(valid, round.id, undefined), false);
  await recoverPending(historyChannel(wrongBot, webhook, wrongMarker, valid), round, config, botUserId, { db });
  assert.equal((await readRound(round)).questionMessageId, valid.id);
});

test('A history fetch failure preserves PENDING even after the recovery grace period', async () => {
  const round = await pendingRound();
  await assert.rejects(recoverPending({ messages: { fetch: async () => { throw new Error('history unavailable'); } } }, round, config, botUserId, { db, now: new Date(Date.now() + 300000) }));
  assert.equal((await readRound(round)).status, 'PENDING');
});

test('Recovery continues beyond 500 messages without cancelling an incompletely scanned round', async () => {
  const round = await pendingRound();
  const sent = sentMessage(round);
  const traffic = Array.from({ length: 550 }, (_, index) => ({ id: messageId(), author: { id: userId },
    createdTimestamp: start.getTime() + 600000 - index * 1000, embeds: [] }));
  const history = [...traffic, sent];
  const requests = [];
  const channel = { messages: { fetch: async ({ before, limit }) => {
    requests.push(before);
    const offset = before ? history.findIndex((message) => message.id === before) + 1 : 0;
    return new Collection(history.slice(offset, offset + limit).map((message) => [message.id, message]));
  } } };
  const now = new Date(Date.now() + 300000);
  await recoverPending(channel, round, config, botUserId, { db, now });
  assert.equal(requests.length, 5);
  assert.equal((await readRound(round)).status, 'PENDING');
  await recoverPending(channel, round, config, botUserId, { db, now });
  assert.equal(requests[5], traffic[499].id);
  assert.equal((await readRound(round)).questionMessageId, sent.id);
});

test('Disabled or moved channel cancellation releases the day-long scheduler hold', async () => {
  const round = await pendingRound();
  const nextChannelId = '100000000000000006';
  assert.equal((await db.chatGameChannelState.findFirst()).nextQuestionAt.getTime(), start.getTime() + 86400000);
  assert.equal(await cancelStaleChatGameRounds({ guildId, channelId: nextChannelId, config, now: start, random: () => 0, db }), 1);
  assert.equal((await readRound(round)).status, 'CANCELLED');
  assert.equal((await db.chatGameChannelState.findFirst()).nextQuestionAt.getTime(), start.getTime() + 25 * 60000);
});

async function expiredRound() {
  const pending = await pendingRound();
  await openChatGameRound({ roundId: pending.id, questionMessageId: messageId(), config, now: start, db });
  await expireDueChatGameRounds({ guildId, channelId, config, now: new Date(start.getTime() + 60000), db });
  return readRound(pending);
}

test('Transient fetch and edit errors leave terminal presentation awaiting retry', async () => {
  const round = await expiredRound();
  for (const channel of [
    { messages: { fetch: async () => { throw Object.assign(new Error('rate limited'), { code: 429 }); } } },
    { messages: { fetch: async () => ({ edit: async () => { throw new Error('edit timeout'); } }) } },
  ]) {
    await assert.rejects(updatePresentation(channel, round, config.chatGames, db));
    assert.equal((await readRound(round)).presentationUpdatedAt, null);
    assert.equal((await getChatGameRoundsNeedingPresentation(guildId, channelId, db)).length, 1);
  }
});

test('Unknown Message completes presentation while a successful edit preserves its question', async () => {
  const round = await expiredRound();
  await updatePresentation({ messages: { fetch: async () => ({ edit: async (payload) => {
    assert.ok(payload.embeds[0].toJSON().description.includes(round.questionText));
    assert.deepEqual(payload.allowedMentions, { parse: [] });
  } }) } }, round, config.chatGames, db);
  assert.ok((await readRound(round)).presentationUpdatedAt);
  await db.chatGameRound.update({ where: { id: round.id }, data: { presentationUpdatedAt: null } });
  await updatePresentation({ messages: { fetch: async () => { throw Object.assign(new Error('Unknown Message'), { code: 10008 }); } } }, round, config.chatGames, db);
  assert.ok((await readRound(round)).presentationUpdatedAt);
});

test('Repaired query exports return real legacy OPEN rows missing question messages', async () => {
  const round = await pendingRound();
  await openChatGameRound({ roundId: round.id, config, now: start, db });
  assert.deepEqual((await getChatGameOpenRoundsNeedingMessage(guildId, channelId, db)).map((row) => row.id), [round.id]);
});

for (const status of ['EXPIRED', 'WON']) {
  test(`A legacy ${status} round without a message can recover its message and finish presentation`, async () => {
    const round = await pendingRound();
    await openChatGameRound({ roundId: round.id, config, now: start, db });
    if (status === 'EXPIRED') {
      await expireDueChatGameRounds({ guildId, channelId, config, now: new Date(start.getTime() + 60000), db });
    } else {
      assert.equal((await claim(round, { content: JSON.parse(round.answerSpec).answers[0], milliseconds: 3000 })).won, true);
    }
    const missing = await getChatGameOpenRoundsNeedingMessage(guildId, channelId, db);
    assert.deepEqual(missing.map((row) => [row.id, row.status]), [[round.id, status]]);
    assert.equal((await getChatGameRoundsNeedingPresentation(guildId, channelId, db)).length, 0);
    const recoveredMessageId = messageId();
    assert.equal(await attachChatGameQuestionMessage(round.id, recoveredMessageId, db), true);
    const presentation = await getChatGameRoundsNeedingPresentation(guildId, channelId, db);
    assert.deepEqual(presentation.map((row) => row.id), [round.id]);
    await updatePresentation({ messages: { fetch: async (id) => {
      assert.equal(id, recoveredMessageId);
      return { edit: async (payload) => assert.ok(payload.embeds[0].toJSON().description.includes(round.questionText)) };
    } } }, presentation[0], config.chatGames, db);
    assert.ok((await readRound(round)).presentationUpdatedAt);
    assert.equal((await getChatGameOpenRoundsNeedingMessage(guildId, channelId, db)).length, 0);
    assert.equal((await getChatGameRoundsNeedingPresentation(guildId, channelId, db)).length, 0);
  });
}

async function claim(round, { content = 'wrong', milliseconds = 0, id = messageId(), claimant = userId } = {}) {
  return claimChatGameAnswer({ guildId, channelId, userId: claimant, messageId: id, content,
    messageCreatedAt: new Date(start.getTime() + milliseconds), memberRoleIds: config.requiredVerifiedRoleIds,
    config, now: new Date(start.getTime() + milliseconds), random: () => 0, db });
}

test('Wrong numeric signs and decimals cannot win; duplicates, cooldown and attempt limit use persisted attempts', async () => {
  const round = await pendingRound();
  await openChatGameRound({ roundId: round.id, config, now: start, db });
  const id = messageId();
  assert.equal((await claim(round, { content: '-16', id })).reason, 'incorrect');
  assert.equal((await claim(round, { content: '16', id })).reason, 'duplicate');
  assert.equal((await claim(round, { content: '16', milliseconds: 1000 })).reason, 'rate_limited');
  assert.equal((await claim(round, { content: '1.6', milliseconds: 2000 })).reason, 'incorrect');
  assert.equal((await claim(round, { content: '16', milliseconds: 4000 })).reason, 'attempt_limited');
  assert.equal(await db.chatGameAnswerAttempt.count(), 4);
  assert.equal(await db.chatLevelProfile.count(), 0);
  assert.equal((await readRound(round)).status, 'OPEN');
});

test('First correct answer awards a single winner and exactly one XP increment', async () => {
  const round = await pendingRound();
  await openChatGameRound({ roundId: round.id, config, now: start, db });
  await db.chatLevelProfile.create({ data: { guildId, userId, experience: 95, totalExperience: 95 } });
  const answer = JSON.parse(round.answerSpec).answers[0];
  const id = messageId();
  const results = await Promise.all([
    claim(round, { content: answer, milliseconds: 3000, id }),
    claim(round, { content: answer, milliseconds: 3000, id }),
  ]);
  assert.equal(results.filter((result) => result.won).length, 1);
  const first = results.find((result) => result.won);
  assert.equal(first.won, true);
  assert.equal(first.reward.gainedExperience, round.bonusExperience);
  assert.equal((await claim(round, { content: answer, milliseconds: 3000, id })).reason, 'no_round');
  const other = await claim(round, { content: answer, milliseconds: 3001, claimant: '100000000000000005' });
  assert.equal(other.reason, 'no_round');
  assert.equal(await db.chatGameWin.count(), 1);
  assert.equal(await db.chatGameAnswerAttempt.count(), 1);
  assert.equal((await db.chatGamePlayerStat.findFirst()).wins, 1);
  const profile = await db.chatLevelProfile.findFirst();
  assert.equal(profile.totalExperience, 95 + round.bonusExperience);
  assert.equal(profile.experience, 95 + round.bonusExperience - 100);
  assert.equal(profile.level, 1);
  assert.equal(await db.chatLevelRewardGrant.count(), 1);
  const stored = await readRound(round);
  assert.equal(stored.status, 'WON');
  assert.equal(stored.activeSlot, null);
  assert.equal(stored.winnerResponseMs, 3000);
});

test('The exact expiry timestamp rejects an answer and expiry releases the active slot', async () => {
  const round = await pendingRound();
  await openChatGameRound({ roundId: round.id, config, now: start, db });
  const answer = JSON.parse(round.answerSpec).answers[0];
  assert.equal((await claim(round, { content: answer, milliseconds: -1 })).reason, 'outside_window');
  assert.equal((await claim(round, { content: answer, milliseconds: 60000 })).reason, 'outside_window');
  assert.equal(await db.chatGameAnswerAttempt.count(), 0);
  assert.equal((await expireDueChatGameRounds({ guildId, channelId, config, now: new Date(start.getTime() + 59999), db })).length, 0);
  assert.equal((await expireDueChatGameRounds({ guildId, channelId, config, now: new Date(start.getTime() + 60000), db })).length, 1);
  assert.equal((await readRound(round)).activeSlot, null);
  assert.equal(await db.chatLevelProfile.count(), 0);
});

test('Serialized slash command preserves subcommands and validated configuration option bounds', () => {
  const command = data.toJSON();
  assert.deepEqual(command.options.map((option) => option.name), ['help', 'leaderboard', 'me', 'config']);
  const options = new Map(command.options.find((option) => option.name === 'config').options.map((option) => [option.name, option]));
  for (const [name, minimum, maximum] of [['max-attempts', 1, 30], ['cooldown-seconds', 0, 30], ['no-repeat', 0, 100]]) {
    assert.equal(options.get(name).min_value, minimum);
    assert.equal(options.get(name).max_value, maximum);
  }
  assert.equal(options.get('verified-only').type, 5);
  assert.equal(options.get('show-answer').type, 5);
  assert.equal(options.get('channel').channel_types[0], 0);
  assert.ok(command.options.every((option) => option.description.length <= 100));
});

test('Help/config embeds use configured channel, rewards and rules; round embeds preserve disclosure', () => {
  const games = { ...config.chatGames, channelId, requireVerifiedRole: true, announceExpiredAnswer: true };
  const help = helpEmbed(games).toJSON();
  const text = JSON.stringify(help);
  assert.ok(text.includes(`<#${channelId}>`));
  assert.ok(text.includes('+50–60 EXP'));
  assert.ok(text.includes('2 lượt/người/vòng'));
  assert.ok(text.includes('xác minh'));
  assert.ok(JSON.stringify(configEmbed(games).toJSON()).includes('Yêu cầu xác minh'));
  const round = { id: 'round-ui', category: 'vietnam', questionText: 'Thủ đô Việt Nam?', bonusExperience: 50,
    winnerUserId: userId, winnerResponseMs: 1234, answerSpec: JSON.stringify({ answers: ['ha noi'], displayAnswer: 'Hà Nội' }) };
  assert.ok(questionEmbed(round, games).toJSON().description.includes(round.questionText));
  for (const builder of [winnerEmbed, expiredEmbed]) {
    const visible = builder(round, games).toJSON();
    const hidden = builder(round, { ...games, announceExpiredAnswer: false }).toJSON();
    assert.ok(visible.description.includes(round.questionText));
    assert.ok(visible.description.includes('Hà Nội'));
    assert.ok(hidden.description.includes(round.questionText));
    assert.ok(!hidden.description.includes('Hà Nội'));
  }
});
