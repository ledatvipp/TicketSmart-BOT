#!/usr/bin/env node
import { mkdtemp, readdir, readFile, realpath, rm } from 'fs/promises';
import { basename, dirname, join, resolve } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';

const testsDir = join(process.cwd(), 'tests');
let files;
try {
  files = (await readdir(testsDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.test.js'))
    .map((entry) => join('tests', entry.name))
    .sort();
} catch (error) {
  console.error(`❌ Không đọc được tests/: ${error.message}`);
  process.exit(1);
}

if (files.length === 0) {
  console.error('❌ Unit test suite rỗng: cần ít nhất một tests/*.test.js');
  process.exit(1);
}

async function migrateTemporaryDatabase(databasePath) {
  const migrationsDirectory = join(process.cwd(), 'prisma', 'migrations');
  const migrations = (await readdir(migrationsDirectory, { withFileTypes: true }))
    .filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  if (!migrations.length) throw new Error('Không tìm thấy migration để cô lập unit tests');
  const sql = await Promise.all(migrations.map(entry => readFile(join(migrationsDirectory, entry.name, 'migration.sql'), 'utf8')));
  let sqlite;
  try { sqlite = await import('node:sqlite'); } catch { /* Node 18 supports the existing Python SQLite fallback. */ }
  if (sqlite) {
    const connection = new sqlite.DatabaseSync(databasePath);
    try {
      connection.exec('PRAGMA foreign_keys=ON');
      for (const statement of sql) connection.exec(statement);
      if (connection.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Unit test migration có lỗi khóa ngoại');
    } finally { connection.close(); }
  } else {
    const result = spawnSync(process.env.PYTHON || 'python3', ['-c',
      'import json,sqlite3,sys\np=json.load(sys.stdin)\nc=sqlite3.connect(p["path"])\nc.execute("PRAGMA foreign_keys=ON")\nfor s in p["sql"]: c.executescript(s)\nassert not list(c.execute("PRAGMA foreign_key_check"))\nc.close()'],
    { input: JSON.stringify({ path: databasePath, sql }), encoding: 'utf8', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Không tạo được unit test database: ${result.stderr}`);
  }
}

const temporaryRoot = await realpath(tmpdir());
const directory = await mkdtemp(join(temporaryRoot, 'discord-unit-tests-'));
const resolvedDirectory = await realpath(directory);
function assertOwnedDirectory(path) {
  if (dirname(path) !== temporaryRoot || !basename(path).startsWith('discord-unit-tests-')) throw new Error('Từ chối thao tác ngoài thư mục unit test tạm');
}
assertOwnedDirectory(resolvedDirectory);
try {
  const databasePath = join(resolvedDirectory, 'unit-tests.db');
  await migrateTemporaryDatabase(databasePath);
  // Define operational values before Prisma can load dotenv. Tests that need
  // credentials, guilds or their own databases explicitly supply fixtures.
  const env = { ...process.env,
    DATABASE_URL: `file:${databasePath.replaceAll('\\', '/')}`, GUILD_ID: '', NODE_ENV: 'test',
    MINIMAX_API_KEY: '', OPENROUTER_API_KEY: '', BOT_TOKEN: '', BOT_API_SECRET: '',
    API_URL: 'http://127.0.0.1:1', JWT_SECRET: 'unit-test-runner-jwt-secret-with-at-least-32-characters', WEBHOOK_ENCRYPTION_KEY: '31'.repeat(32),
  };
  const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env, windowsHide: true });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(`❌ Không chạy được unit tests: ${error.message}`);
  process.exitCode = 1;
} finally {
  const cleanupPath = resolve(await realpath(directory));
  assertOwnedDirectory(cleanupPath);
  if (cleanupPath !== resolvedDirectory) throw new Error('Thư mục unit test tạm đã thay đổi');
  await rm(cleanupPath, { recursive: true, force: true });
}
