import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { forbiddenReleasePath, safeCleanDir, isDirectExecution } from '../scripts/package-release.js';

describe('package-release - forbiddenReleasePath Artifact Exclusion Suite', () => {

  test('CLI entrypoint is not triggered when imported by tests', () => {
    assert.equal(isDirectExecution, false, 'Khi import trong test suite, isDirectExecution bắt buộc phải là false');
  });

  test('excludes SQLite databases at root and in subdirectories', () => {
    const dbPaths = [
      'data.db',
      './data.db',
      '.\\data.db',
      'data.db-wal',
      'data.db-shm',
      'data.db-journal',
      'prisma/dev.db',
      'prisma/test.db',
      'prisma/dev.db-wal',
      'backups/temp.db',
      'custom/sub/folder/app.db',
      'License/bot.db',
      'app.sqlite',
      'store.sqlite3',
      'store.sqlite-wal',
    ];
    for (const p of dbPaths) {
      assert.equal(forbiddenReleasePath(p), true, `Path "${p}" must be excluded from release`);
    }
    // Non-database code files with 'db' in name should be ALLOWED
    assert.equal(forbiddenReleasePath('src/database.js'), false);
    assert.equal(forbiddenReleasePath('src/db.js'), false);
  });

  test('excludes .agents metadata directory and nested teamwork files', () => {
    const agentPaths = [
      '.agents',
      '.agents/',
      '.agents/teamwork/challenger_m6_2/handoff.md',
      '.agents/teamwork/orchestrator_prod/PROJECT.md',
      '.agents/teamwork/explorer_m6_iter2_3/DISPATCH.md',
      'subfolder/.agents/config.json',
      '.agents\\teamwork\\handoff.md',
      'nested/.agents',
      'nested/.agents/secret.json',
    ];
    for (const p of agentPaths) {
      assert.equal(forbiddenReleasePath(p), true, `Agent metadata path "${p}" must be excluded from release`);
    }
  });

  test('excludes coredumps and crash artifacts', () => {
    const corePaths = [
      'core',
      './core',
      'core.1234',
      'core.98765',
      'src/core',
      'core.dmp',
      'crash.dmp',
    ];
    for (const p of corePaths) {
      assert.equal(forbiddenReleasePath(p), true, `Coredump path "${p}" must be excluded from release`);
    }
    // Legitimate source code or docs with core in name should be ALLOWED
    assert.equal(forbiddenReleasePath('src/core.js'), false);
    assert.equal(forbiddenReleasePath('docs/core.md'), false);
  });

  test('excludes recursive zip files and backup archives', () => {
    const zipPaths = [
      'discord-bot-production.zip',
      'SkyNetBot_backup_20261007_132824.zip',
      'backup.zip',
      'dist-release/discord-smart-ticket-system-v7.3.5.zip',
      'archive.ZIP',
      'sub/nested/bundle.zip',
      'backup.tar',
      'backup.tar.gz',
      'bundle.tgz',
      'dist.7z',
      'data.rar',
    ];
    for (const p of zipPaths) {
      assert.equal(forbiddenReleasePath(p), true, `Zip archive path "${p}" must be excluded from release`);
    }
  });

  test('preserves existing security exclusions (.env, .git, node_modules, logs, dist)', () => {
    const existingForbidden = [
      '.env',
      '.env.production',
      '.env.local',
      '.env.test',
      '.env_backup',
      'License/.env',
      'secret.env',
      '.git',
      '.git/config',
      'dist-release',
      'dist-release/discord-smart-ticket-system/index.js',
      'node_modules',
      'node_modules/express/index.js',
      'src/generated',
      'src/web/dist',
      'uploads/avatar.png',
      'logs/app.log',
      'transcripts/ticket-1.html',
      'backups/backup-1.tar',
      'temp.tmp',
      'file.tmp123',
      'debug.log',
      '.DS_Store',
      'Thumbs.db',
    ];
    for (const p of existingForbidden) {
      assert.equal(forbiddenReleasePath(p), true, `Legacy sensitive path "${p}" must remain excluded`);
    }
    // Allowed example files
    assert.equal(forbiddenReleasePath('.env.example'), false);
    assert.equal(forbiddenReleasePath('config/.env.example'), false);
  });

  test('allows all essential production files and directories', () => {
    const allowedPaths = [
      'package.json',
      'package-lock.json',
      '.env.example',
      'README.md',
      'SECURITY.md',
      'CHANGELOG_v7.3.5_LEVELUP.md',
      'CHANGELOG_v7.3.4_HARDENING.md',
      'index.js',
      'prisma/schema.prisma',
      'prisma/migrations/20260401000000_init/migration.sql',
      'scripts/run-unit-tests.js',
      'scripts/package-release.js',
      'tests/policy.test.js',
      'src/api/index.js',
      'src/bot/index.js',
      'src/intelligence/groundedAnswer.js',
      'src/web/src/App.vue',
    ];
    for (const p of allowedPaths) {
      assert.equal(forbiddenReleasePath(p), false, `Production path "${p}" must NOT be excluded`);
    }
  });

  test('handles path normalization and edge case inputs safely', () => {
    assert.equal(forbiddenReleasePath(''), false);
    assert.equal(forbiddenReleasePath(null), false);
    assert.equal(forbiddenReleasePath(undefined), false);
    // Backslash path normalization
    assert.equal(forbiddenReleasePath('.agents\\sub\\file.txt'), true);
    assert.equal(forbiddenReleasePath('.\\data.db'), true);
    assert.equal(forbiddenReleasePath('src\\api\\index.js'), false);
  });

  test('safeCleanDir removes directory cleanly and tolerates non-existent dir', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'clean-test-'));
    await writeFile(join(tempDir, 'dummy.txt'), 'hello');
    await safeCleanDir(tempDir);
    // Non-existent directory should not throw (force: true)
    await assert.doesNotReject(async () => {
      await safeCleanDir(join(tmpdir(), 'non-existent-dir-12345'));
    });
  });

  test('excludes case-insensitive databases and uppercase extensions', () => {
    const uppercaseDbPaths = [
      'DATA.DB',
      'data.Db',
      './DATA.DB',
      'sub/app.SQLITE',
      'store.SQLITE3',
      'License/BOT.DB',
      'prisma/DEV.DB-WAL',
      'prisma/DEV.DB-SHM',
      'prisma/DEV.DB-JOURNAL',
    ];
    for (const p of uppercaseDbPaths) {
      assert.equal(forbiddenReleasePath(p), true, `Case-insensitive DB path "${p}" must be excluded`);
    }
  });

  test('excludes case-insensitive .Agents metadata directory variations', () => {
    const uppercaseAgentPaths = [
      '.Agents',
      '.AGENTS',
      '.Agents/',
      '.Agents/plan.md',
      '.AGENTS/config.json',
      'subfolder/.Agents/secret.json',
      'nested/.AGENTS',
      '.Agents\\teamwork\\handoff.md',
    ];
    for (const p of uppercaseAgentPaths) {
      assert.equal(forbiddenReleasePath(p), true, `Case-insensitive agent path "${p}" must be excluded`);
    }
  });

  test('excludes uppercase CORE and ARCHIVE.ZIP artifacts', () => {
    const uppercaseArtifacts = [
      'CORE',
      './CORE',
      'src/CORE',
      'CORE.1234',
      'CORE.DMP',
      'ARCHIVE.ZIP',
      'BACKUP.TAR.GZ',
      'RELEASE.7Z',
    ];
    for (const p of uppercaseArtifacts) {
      assert.equal(forbiddenReleasePath(p), true, `Uppercase artifact "${p}" must be excluded`);
    }
  });

  test('excludes hyphenated environment secrets and uppercase .ENV files', () => {
    const sensitiveEnvPaths = [
      '.env-local',
      '.env-production',
      '.env-staging',
      '.env-test',
      '.ENV',
      '.ENV.LOCAL',
      '.ENV-LOCAL',
      '.ENV-PRODUCTION',
      'sub/.env-local',
    ];
    for (const p of sensitiveEnvPaths) {
      assert.equal(forbiddenReleasePath(p), true, `Sensitive env path "${p}" must be excluded`);
    }
  });

  test('excludes heavy non-runtime directories plans/ and License/', () => {
    const heavyPaths = [
      'plans',
      'plans/',
      'plans/ui-mockup.png',
      'plans/architecture.jpg',
      'plans/subfolder/spec.png',
      'PLANS/mockup.png',
      'PLANS/sub/design.pdf',
      'License',
      'License/',
      'License/bot.db',
      'License/VietCraftUpgrade-1.0.3.jar',
      'License/modules/dashboard/public/js/pages/giveaways.js',
      'LICENSE/deep/nested/external.jar',
    ];
    for (const p of heavyPaths) {
      assert.equal(forbiddenReleasePath(p), true, `Heavy directory path "${p}" must be excluded to maintain package size < 7MB`);
    }

    // Đảm bảo không chặn nhầm tài liệu hoặc mã nguồn hợp lệ chứa từ 'plan' hoặc 'license'
    assert.equal(forbiddenReleasePath('docs/plans.md'), false);
    assert.equal(forbiddenReleasePath('src/services/planner.js'), false);
    assert.equal(forbiddenReleasePath('src/licensing.js'), false);
  });
});
