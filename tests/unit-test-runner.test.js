import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

test('unit runner isolates inherited databases and credentials while preserving real metrics and failures', async () => {
  const temporaryRoot = await realpath(tmpdir());
  const directory = await mkdtemp(join(temporaryRoot, 'unit-runner-regression-'));
  const resolvedDirectory = await realpath(directory);
  const project = join(directory, 'fixture-project');
  const sentinelPath = join(directory, 'inherited.db');
  const sentinel = new DatabaseSync(sentinelPath);
  try { sentinel.exec("CREATE TABLE Sentinel(value TEXT); INSERT INTO Sentinel VALUES ('preserve-inherited-database');"); } finally { sentinel.close(); }
  const checksum = async () => createHash('sha256').update(await readFile(sentinelPath)).digest('hex');
  const originalChecksum = await checksum();
  try {
    await mkdir(join(project, 'tests'), { recursive: true });
    await mkdir(join(project, 'scripts'));
    await writeFile(join(project, 'package.json'), '{"type":"module"}');
    await cp(new URL('../scripts/run-unit-tests.js', import.meta.url), join(project, 'scripts', 'run-unit-tests.js'));
    await cp(new URL('../prisma/migrations/', import.meta.url), join(project, 'prisma', 'migrations'), { recursive: true });
    const usageModule = new URL('../src/intelligence/ai-usage.js', import.meta.url).href;
    const dbModule = new URL('../src/lib/db.js', import.meta.url).href;
    const probe = String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import { recordPersistentAiUsage } from ${JSON.stringify(usageModule)};
import { prisma } from ${JSON.stringify(dbModule)};
test('real isolated metrics', async () => {
  try {
    assert.equal(process.env.GUILD_ID, '');
    assert.equal(process.env.MINIMAX_API_KEY, '');
    assert.equal(process.env.OPENROUTER_API_KEY, '');
    assert.equal(process.env.BOT_TOKEN, '');
    assert.equal(process.env.BOT_API_SECRET, '');
    assert.equal(process.env.API_URL, 'http://127.0.0.1:1');
    assert.match(process.env.DATABASE_URL, /discord-unit-tests-[^/]+\/unit-tests\.db$/);
    for (const purpose of ['meeting-summary', 'changelog-refine']) {
      await recordPersistentAiUsage({ guildId: 'fixture-guild', provider: 'minimax', model: 'fixture-model', purpose }, { input_tokens: 2, output_tokens: 3 });
    }
    const counters = await prisma.aiUsageCounter.findMany({ orderBy: { purpose: 'asc' } });
    assert.equal(counters.length, 2);
    assert.ok(counters.every(row => row.guildId === 'fixture-guild' && row.requests === 1 && row.inputTokens === 2 && row.outputTokens === 3));
    console.log('ISOLATED_DB', process.env.DATABASE_URL);
  } finally { await prisma.$disconnect(); }
});
`;
    await writeFile(join(project, 'tests', 'isolation.test.js'), probe);
    const env = { ...process.env, DATABASE_URL: `file:${sentinelPath.replaceAll('\\', '/')}`, GUILD_ID: 'inherited-fixture-guild', MINIMAX_API_KEY: 'inherited-fixture-key', OPENROUTER_API_KEY: 'inherited-fixture-key', BOT_TOKEN: 'inherited-fixture-token', BOT_API_SECRET: 'inherited-fixture-secret' };
    // This subprocess is a standalone test runner, not a child of the outer
    // runner's internal reporting channel.
    delete env.NODE_TEST_CONTEXT;
    const run = () => spawnSync(process.execPath, ['scripts/run-unit-tests.js'], { cwd: project, env, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    const passed = run();
    assert.equal(passed.status, 0, `${passed.error?.message || ''}\n${passed.stdout}\n${passed.stderr}`);
    assert.match(passed.stdout, /ISOLATED_DB file:.*discord-unit-tests-.*\/unit-tests\.db/);
    assert.equal(await checksum(), originalChecksum);
    const url = passed.stdout.match(/ISOLATED_DB (file:[^\r\n]+)/)[1];
    await assert.rejects(realpath(dirname(url.slice(5))), { code: 'ENOENT' });
    await writeFile(join(project, 'tests', 'isolation.test.js'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('real failure', () => assert.equal(1, 2));\n");
    const failed = run();
    assert.equal(failed.status, 1); assert.match(failed.stdout, /real failure/);
    assert.equal(await checksum(), originalChecksum);
    console.log('Runner isolation fixture proof:', JSON.stringify({ databaseUrl: url, inheritedDatabaseBefore: originalChecksum, inheritedDatabaseAfter: await checksum(), fixturePurposes: ['meeting-summary', 'changelog-refine'], realMetricRows: 2, failingTestExitCode: failed.status }));
  } finally {
    const cleanupPath = await realpath(directory);
    assert.equal(cleanupPath, resolvedDirectory); assert.equal(dirname(cleanupPath), temporaryRoot); assert.ok(basename(cleanupPath).startsWith('unit-runner-regression-'));
    await rm(cleanupPath, { recursive: true, force: true });
  }
});
