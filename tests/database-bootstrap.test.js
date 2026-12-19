import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { prepareDatabase } from '../src/lib/databaseBootstrap.js';
import {
  buildSingleConnectionUrl,
  reconcileFailedMigrations,
  splitSqlStatements,
} from '../scripts/resolve-failed-migrations.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = join(ROOT, 'prisma', 'migrations');
const FAILED_MIGRATION_NAME = '20261111180000_meeting_voice_secretary';

async function createSeededPreVoiceDatabase(dbPath, { partialColumns = false } = {}) {
  const entries = (await readdir(MIGRATIONS_DIR, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  const targetIndex = entries.findIndex((entry) => entry.name === FAILED_MIGRATION_NAME);
  assert.ok(targetIndex > 0, `Không tìm thấy migration ${FAILED_MIGRATION_NAME}`);

  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(`
      CREATE TABLE "_prisma_migrations" (
        "id" TEXT PRIMARY KEY NOT NULL,
        "checksum" TEXT NOT NULL,
        "finished_at" DATETIME,
        "migration_name" TEXT NOT NULL,
        "logs" TEXT,
        "rolled_back_at" DATETIME,
        "started_at" DATETIME NOT NULL DEFAULT current_timestamp,
        "applied_steps_count" INTEGER NOT NULL DEFAULT 0
      );
    `);

    const insertApplied = db.prepare(`
      INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "logs", "rolled_back_at", "started_at", "applied_steps_count")
      VALUES (?, ?, ?, ?, '', NULL, ?, 1)
    `);

    for (let i = 0; i < targetIndex; i += 1) {
      const name = entries[i].name;
      const sqlBuf = await readFile(join(MIGRATIONS_DIR, name, 'migration.sql'));
      db.exec(sqlBuf.toString('utf8'));
      const checksum = crypto.createHash('sha256').update(sqlBuf).digest('hex');
      const ts = 1790000000000 + i * 100;
      insertApplied.run(crypto.randomUUID(), checksum, ts + 50, name, ts);
    }

    // Mô phỏng initDb() đã áp dụng toàn bộ hoặc một phần DDL trước khi prisma migrate deploy chạy
    if (partialColumns) {
      db.exec('ALTER TABLE "Meeting" ADD COLUMN "recordVoice" BOOLEAN NOT NULL DEFAULT true;');
    } else {
      const voiceSql = await readFile(join(MIGRATIONS_DIR, FAILED_MIGRATION_NAME, 'migration.sql'), 'utf8');
      db.exec(voiceSql);
    }

    // Chèn dòng migration lỗi (finished_at IS NULL, rolled_back_at IS NULL) giống P3009/P3018 thực tế
    const voiceBuf = await readFile(join(MIGRATIONS_DIR, FAILED_MIGRATION_NAME, 'migration.sql'));
    const voiceChecksum = crypto.createHash('sha256').update(voiceBuf).digest('hex');
    db.prepare(`
      INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "logs", "rolled_back_at", "started_at", "applied_steps_count")
      VALUES (?, ?, NULL, ?, 'Database error code: 1 - duplicate column name: recordVoice', NULL, ?, 0)
    `).run(crypto.randomUUID(), voiceChecksum, FAILED_MIGRATION_NAME, 1794619158568);
  } finally {
    db.close();
  }
}

describe('Database Bootstrap & Auto-Recovery (P3005 / P3009 / P3018)', () => {
  test('prepareDatabase runs normal flow: db:generate -> db:deploy', async () => {
    const calls = [];
    await prepareDatabase({
      root: ROOT,
      env: { DATABASE_URL: 'file:./data.db' },
      runScript: async (script, opts) => {
        calls.push({ script, env: opts.env });
      },
    });
    assert.deepEqual(calls.map((c) => c.script), ['db:generate', 'db:deploy']);
  });

  test('prepareDatabase ignores EPERM/EBUSY on db:generate and continues to db:deploy', async () => {
    const calls = [];
    await prepareDatabase({
      root: ROOT,
      env: { DATABASE_URL: 'file:./data.db' },
      runScript: async (script) => {
        calls.push(script);
        if (script === 'db:generate') {
          throw new Error('EPERM: operation not permitted, rename query_engine');
        }
      },
    });
    assert.deepEqual(calls, ['db:generate', 'db:deploy']);
  });

  test('prepareDatabase handles P3005 via db:baseline-existing and retries db:deploy', async () => {
    const calls = [];
    let deployCount = 0;
    await prepareDatabase({
      root: ROOT,
      env: { DATABASE_URL: 'file:./data.db' },
      runScript: async (script, opts) => {
        calls.push({ script, env: opts.env });
        if (script === 'db:deploy') {
          deployCount += 1;
          if (deployCount === 1) throw new Error('Error: P3005 database schema is not empty');
        }
      },
    });
    assert.deepEqual(calls.map((c) => c.script), ['db:generate', 'db:deploy', 'db:baseline-existing', 'db:deploy']);
    assert.equal(calls[2].env.BASELINE_EXISTING_DB, 'I_HAVE_A_VERIFIED_BACKUP');
  });

  test('prepareDatabase handles P3009 and P3018 via db:resolve-failed with confirmation env', async () => {
    for (const code of ['P3009', 'P3018']) {
      const calls = [];
      let deployCount = 0;
      await prepareDatabase({
        root: ROOT,
        env: { DATABASE_URL: 'file:./data.db' },
        runScript: async (script, opts) => {
          calls.push({ script, env: opts.env });
          if (script === 'db:deploy') {
            deployCount += 1;
            if (deployCount === 1) throw new Error(`Error: ${code} migration failed to apply`);
          }
        },
      });
      assert.deepEqual(calls.map((c) => c.script), ['db:generate', 'db:deploy', 'db:resolve-failed', 'db:deploy']);
      assert.equal(calls[2].env.RESOLVE_FAILED_MIGRATIONS, 'AUTO_RECOVER_SQLITE');
    }
  });

  test('prepareDatabase stops after MAX_DEPLOY_RECOVERY_ATTEMPTS on persistent P3009', async () => {
    const calls = [];
    await assert.rejects(
      () => prepareDatabase({
        root: ROOT,
        env: { DATABASE_URL: 'file:./data.db' },
        runScript: async (script) => {
          calls.push(script);
          if (script === 'db:deploy') throw new Error('Error: P3009 persistent failure');
        },
      }),
      /P3009 persistent failure/,
    );
    const resolveCalls = calls.filter((s) => s === 'db:resolve-failed').length;
    assert.equal(resolveCalls, 5);
  });

  test('splitSqlStatements preserves semicolons in single-quoted strings and strips comments', () => {
    const sql = `
      -- Comment header; ignore semicolon here
      CREATE TABLE "ModBlacklistPanel" (
        "policyNote" TEXT NOT NULL DEFAULT 'Không tự động ban; nếu tên mod chưa có, hỏi Staff.',
        "weird" TEXT NOT NULL DEFAULT 'it''s; fine /* not comment */'
      );
      /* Block comment;
         also ignored */
      ALTER TABLE "Meeting" ADD COLUMN "recordVoice" BOOLEAN NOT NULL DEFAULT true;
    `;
    const statements = splitSqlStatements(sql);
    assert.equal(statements.length, 2);
    assert.match(statements[0], /^CREATE TABLE "ModBlacklistPanel"/);
    assert.ok(statements[0].includes("'Không tự động ban; nếu tên mod chưa có, hỏi Staff.'"));
    assert.ok(statements[0].includes("'it''s; fine /* not comment */'"));
    assert.equal(statements[1], 'ALTER TABLE "Meeting" ADD COLUMN "recordVoice" BOOLEAN NOT NULL DEFAULT true');
  });

  test('buildSingleConnectionUrl preserves file path and sets single-connection params', () => {
    assert.equal(
      buildSingleConnectionUrl('file:./data.db?mode=rwc&connection_limit=5'),
      'file:./data.db?mode=rwc&connection_limit=1&pool_timeout=30',
    );
    assert.equal(buildSingleConnectionUrl('file::memory:'), null);
    assert.equal(buildSingleConnectionUrl('postgresql://localhost/db'), null);
  });

  test('integration: prepareDatabase automatically heals P3009 when Meeting columns and table already exist', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'db-boot-p3009-full-'));
    try {
      const dbPath = join(tempDir, 'test.db');
      await createSeededPreVoiceDatabase(dbPath, { partialColumns: false });
      const testEnv = { ...process.env, DATABASE_URL: `file:${dbPath.replaceAll('\\', '/')}` };

      await prepareDatabase({ root: ROOT, env: testEnv });

      const verifyDb = new DatabaseSync(dbPath);
      try {
        const rows = verifyDb.prepare(
          'SELECT finished_at, rolled_back_at FROM "_prisma_migrations" WHERE migration_name = ? ORDER BY started_at ASC',
        ).all(FAILED_MIGRATION_NAME);
        assert.ok(rows.some((row) => row.finished_at !== null && row.rolled_back_at === null), 'Migration phải được đánh dấu applied');

        const meetingCols = new Set(verifyDb.prepare('PRAGMA table_info("Meeting")').all().map((r) => r.name));
        for (const col of ['recordVoice', 'penaltiesFinalized', 'recordingStatus', 'startedAt', 'endedAt', 'summaryMessageId', 'transcriptText']) {
          assert.ok(meetingCols.has(col), `Thiếu cột Meeting.${col}`);
        }
        const segmentTable = verifyDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='MeetingTranscriptSegment'").get();
        assert.ok(segmentTable, 'Phải có bảng MeetingTranscriptSegment');
      } finally {
        verifyDb.close();
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test('integration: reconcileFailedMigrations completes missing columns/tables on partial initDb state and db:deploy succeeds', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'db-boot-p3009-partial-'));
    try {
      const dbPath = join(tempDir, 'partial.db');
      await createSeededPreVoiceDatabase(dbPath, { partialColumns: true });
      const testEnv = { ...process.env, DATABASE_URL: `file:${dbPath.replaceAll('\\', '/')}` };

      await prepareDatabase({ root: ROOT, env: testEnv });

      const verifyDb = new DatabaseSync(dbPath);
      try {
        const meetingCols = new Set(verifyDb.prepare('PRAGMA table_info("Meeting")').all().map((r) => r.name));
        for (const col of ['recordVoice', 'penaltiesFinalized', 'recordingStatus', 'startedAt', 'endedAt', 'summaryMessageId', 'transcriptText']) {
          assert.ok(meetingCols.has(col), `Thiếu cột bổ sung Meeting.${col}`);
        }
        const segIdx = verifyDb.prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND name='MeetingTranscriptSegment_meetingId_startedAt_idx'",
        ).get();
        assert.ok(segIdx, 'Phải tạo đủ index MeetingTranscriptSegment_meetingId_startedAt_idx');
      } finally {
        verifyDb.close();
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test('reconcileFailedMigrations refuses destructive/non-additive statements cleanly', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'db-boot-negative-'));
    try {
      const fakeRoot = join(tempDir, 'fake-root');
      const badMigrationDir = join(fakeRoot, 'prisma', 'migrations', '20269999000000_destructive_drop');
      await mkdir(badMigrationDir, { recursive: true });
      await writeFile(join(badMigrationDir, 'migration.sql'), 'DROP TABLE "Option";\n', 'utf8');

      const dbPath = join(tempDir, 'neg.db');
      const db = new DatabaseSync(dbPath);
      try {
        db.exec(`
          CREATE TABLE "_prisma_migrations" (
            "id" TEXT PRIMARY KEY NOT NULL,
            "checksum" TEXT NOT NULL,
            "finished_at" DATETIME,
            "migration_name" TEXT NOT NULL,
            "logs" TEXT,
            "rolled_back_at" DATETIME,
            "started_at" DATETIME NOT NULL DEFAULT current_timestamp,
            "applied_steps_count" INTEGER NOT NULL DEFAULT 0
          );
          INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "rolled_back_at", "started_at", "applied_steps_count")
          VALUES ('neg-1', 'abc', NULL, '20269999000000_destructive_drop', NULL, 1794619158568, 0);
        `);
      } finally {
        db.close();
      }

      const testEnv = { ...process.env, DATABASE_URL: `file:${dbPath.replaceAll('\\', '/')}` };
      await assert.rejects(
        () => reconcileFailedMigrations({ root: fakeRoot, env: testEnv }),
        /Từ chối tự động gỡ kẹt migration 20269999000000_destructive_drop/,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
