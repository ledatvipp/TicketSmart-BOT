import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PrismaClient } from '../src/generated/client/index.js';

describe('Challenger M1 Deep Empirical Integrity: Migration Replay, Foreign Keys & Constraint Boundaries', () => {
  let tempDir;
  let upgradeDbPath;
  let freshDbPath;
  let upgradeConn;
  let freshConn;
  let prisma;

  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'challenger-m1-deep-'));
    upgradeDbPath = join(tempDir, 'upgrade_migration.db');
    freshDbPath = join(tempDir, 'fresh_migration.db');

    const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
    const entries = (await readdir(migrationsDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));

    // ── 1. Simulate Upgrade Database: Apply migrations 1..25, seed data, then apply migration 26
    upgradeConn = new DatabaseSync(upgradeDbPath);
    upgradeConn.exec('PRAGMA foreign_keys = ON;');
    
    // Migrations 0 to 24 (all migrations before 20261016090000_production_upgrade)
    const priorMigrations = entries.filter((e) => !e.name.includes('20261016090000_production_upgrade'));
    for (const entry of priorMigrations) {
      const sql = await readFile(new URL(`${entry.name}/migration.sql`, migrationsDir), 'utf8');
      upgradeConn.exec(sql);
    }

    // Seed realistic pre-migration data into GuildConfig and Option
    upgradeConn.prepare(`
      INSERT INTO "GuildConfig" (id, guildId, embedTitle, embedDesc)
      VALUES 
        ('cfg_pre_1', 'guild_111111111111111111', 'Server Alpha Support', 'Hỗ trợ Alpha'),
        ('cfg_pre_2', 'guild_222222222222222222', 'Server Beta Support', 'Hỗ trợ Beta')
    `).run();

    upgradeConn.prepare(`
      INSERT INTO "Option" (id, name, description, clusterKeys, formFields, updatedAt)
      VALUES 
        ('opt_pre_1', 'Kỹ Thuật', 'Hỗ trợ kỹ thuật server', '*', '[]', '2026-10-15T00:00:00Z'),
        ('opt_pre_2', 'Tài Khoản', 'Hỗ trợ tài khoản', '*', '[]', '2026-10-15T00:00:00Z')
    `).run();

    // Link a ticket to opt_pre_1
    upgradeConn.prepare(`
      INSERT INTO "Ticket" (id, ticketNum, optionId, type, creatorId, creatorName, status, priority)
      VALUES ('tkt_pre_1', 101, 'opt_pre_1', 'Kỹ Thuật', 'user_999', 'PlayerOne', 'open', 'normal')
    `).run();

    // Now apply migration 26 (the M1 forward migration)
    const m26Entry = entries.find((e) => e.name.includes('20261016090000_production_upgrade'));
    assert.ok(m26Entry, 'Migration 20261016090000_production_upgrade must exist');
    const m26Sql = await readFile(new URL(`${m26Entry.name}/migration.sql`, migrationsDir), 'utf8');
    upgradeConn.exec(m26Sql);

    // ── 2. Fresh Database: Apply all 26 migrations sequentially from scratch
    freshConn = new DatabaseSync(freshDbPath);
    freshConn.exec('PRAGMA foreign_keys = ON;');
    for (const entry of entries) {
      const sql = await readFile(new URL(`${entry.name}/migration.sql`, migrationsDir), 'utf8');
      freshConn.exec(sql);
    }

    // Prisma client against fresh database
    const freshDbUrl = `file:${freshDbPath.replaceAll('\\', '/')}`;
    prisma = new PrismaClient({
      datasources: { db: { url: freshDbUrl } },
    });
    await prisma.$connect();
  });

  after(async () => {
    if (upgradeConn) upgradeConn.close();
    if (freshConn) freshConn.close();
    if (prisma) await prisma.$disconnect();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  // ════════════════════════════════════════════════════════════════════════════
  // 1. MIGRATION REPLAY ON PRE-EXISTING DATA (UPGRADE PATH INTEGRITY)
  // ════════════════════════════════════════════════════════════════════════════

  test('M1-EXP-01: Upgraded database backfills GuildConfig.slaResolutionMinutes with 1440 default', () => {
    const configs = upgradeConn.prepare('SELECT id, guildId, slaResolutionMinutes FROM "GuildConfig" ORDER BY id ASC').all();
    assert.equal(configs.length, 2, 'Must preserve pre-existing GuildConfig records');
    assert.equal(configs[0].slaResolutionMinutes, 1440, 'cfg_pre_1 must automatically have 1440');
    assert.equal(configs[1].slaResolutionMinutes, 1440, 'cfg_pre_2 must automatically have 1440');
  });

  test('M1-EXP-02: Upgraded database sets Option.slaResolutionMinutes to NULL on pre-existing rows', () => {
    const options = upgradeConn.prepare('SELECT id, name, slaResolutionMinutes FROM "Option" ORDER BY id ASC').all();
    assert.equal(options.length, 2, 'Must preserve pre-existing Option records');
    assert.equal(options[0].slaResolutionMinutes, null, 'opt_pre_1 slaResolutionMinutes must be null by default');
    assert.equal(options[1].slaResolutionMinutes, null, 'opt_pre_2 slaResolutionMinutes must be null by default');
  });

  test('M1-EXP-03: Zero foreign key violations across upgraded database after migration 26', () => {
    const fkErrors = upgradeConn.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, [], 'Upgraded database must have 0 FK violations');
  });

  test('M1-EXP-04: Pre-existing relations between Ticket and Option remain intact after upgrade', () => {
    const row = upgradeConn.prepare(`
      SELECT t.id as ticketId, t.ticketNum, t.optionId, o.name as optionName, o.slaResolutionMinutes
      FROM "Ticket" t
      JOIN "Option" o ON t.optionId = o.id
      WHERE t.id = 'tkt_pre_1'
    `).get();

    assert.ok(row, 'Joined query across Ticket and Option must succeed');
    assert.equal(row.ticketNum, 101);
    assert.equal(row.optionName, 'Kỹ Thuật');
    assert.equal(row.slaResolutionMinutes, null);
  });

  // ════════════════════════════════════════════════════════════════════════════
  // 2. FOREIGN KEY ENFORCEMENT & INTEGRITY CHECKS
  // ════════════════════════════════════════════════════════════════════════════

  test('M1-EXP-05: PRAGMA foreign_keys = ON rejects orphan Ticket referencing non-existent optionId', () => {
    assert.throws(
      () => {
        freshConn.prepare(`
          INSERT INTO "Ticket" (id, ticketNum, optionId, type, creatorId, creatorName, status)
          VALUES ('tkt_orphan_fail', 9991, 'non_existent_option_xyz', 'Bug', 'u1', 'User', 'open')
        `).run();
      },
      /FOREIGN KEY constraint failed/i,
      'Inserting ticket with dangling optionId must be rejected by SQLite FK check'
    );
  });

  test('M1-EXP-06: Deleting an Option sets Ticket.optionId to NULL (ON DELETE SET NULL)', () => {
    freshConn.prepare(`
      INSERT INTO "Option" (id, name, slaResolutionMinutes, updatedAt)
      VALUES ('opt_temp_delete', 'Tạm thời', 120, '2026-10-16T00:00:00Z')
    `).run();

    freshConn.prepare(`
      INSERT INTO "Ticket" (id, ticketNum, optionId, type, creatorId, creatorName, status)
      VALUES ('tkt_cascade_check', 9992, 'opt_temp_delete', 'Tạm thời', 'u2', 'User2', 'open')
    `).run();

    let ticket = freshConn.prepare('SELECT optionId FROM "Ticket" WHERE id = ?').get('tkt_cascade_check');
    assert.equal(ticket.optionId, 'opt_temp_delete');

    // Delete the option
    freshConn.prepare('DELETE FROM "Option" WHERE id = ?').run('opt_temp_delete');

    ticket = freshConn.prepare('SELECT optionId FROM "Ticket" WHERE id = ?').get('tkt_cascade_check');
    assert.equal(ticket.optionId, null, 'Ticket optionId must become NULL after option deletion');

    const fkErrors = freshConn.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, [], 'No FK violations after SET NULL');
  });

  test('M1-EXP-07: Full table inventory has exactly 57 tables with 0 foreign key violations', () => {
    const tables = freshConn
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name);

    assert.equal(tables.length, 57, 'Total tables must be exactly 57');
    const fkErrors = freshConn.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, [], 'Full schema must have 0 FK violations');
  });

  // ════════════════════════════════════════════════════════════════════════════
  // 3. CONSTRAINT BOUNDARY & EDGE CASE TESTING
  // ════════════════════════════════════════════════════════════════════════════

  test('M1-EXP-08: GuildConfig.slaResolutionMinutes NOT NULL constraint strictly enforced', () => {
    // Attempt inserting explicit NULL into slaResolutionMinutes on GuildConfig
    assert.throws(
      () => {
        freshConn.prepare(`
          INSERT INTO "GuildConfig" (id, guildId, slaResolutionMinutes)
          VALUES ('cfg_null_fail', 'guild_null_test', NULL)
        `).run();
      },
      /NOT NULL constraint failed: GuildConfig\.slaResolutionMinutes/i,
      'Explicit NULL in GuildConfig.slaResolutionMinutes must fail NOT NULL constraint'
    );

    // Insert valid row
    freshConn.prepare(`
      INSERT INTO "GuildConfig" (id, guildId)
      VALUES ('cfg_bound_1', 'guild_bound_1')
    `).run();

    // Attempt updating to NULL
    assert.throws(
      () => {
        freshConn.prepare('UPDATE "GuildConfig" SET slaResolutionMinutes = NULL WHERE id = ?').run('cfg_bound_1');
      },
      /NOT NULL constraint failed: GuildConfig\.slaResolutionMinutes/i,
      'Updating GuildConfig.slaResolutionMinutes to NULL must fail NOT NULL constraint'
    );
  });

  test('M1-EXP-09: GuildConfig.slaResolutionMinutes accepts boundary values (0, 1, 1440, 525600, 2147483647)', () => {
    const testValues = [0, 1, 15, 60, 240, 1440, 10080, 525600, 2147483647];
    for (const val of testValues) {
      freshConn.prepare('UPDATE "GuildConfig" SET slaResolutionMinutes = ? WHERE id = ?').run(val, 'cfg_bound_1');
      const row = freshConn.prepare('SELECT slaResolutionMinutes FROM "GuildConfig" WHERE id = ?').get('cfg_bound_1');
      assert.equal(row.slaResolutionMinutes, val, `Must store and retrieve ${val}`);
    }
  });

  test('M1-EXP-10: Option.slaResolutionMinutes accepts NULL, zero, and boundary values', () => {
    freshConn.prepare(`
      INSERT INTO "Option" (id, name, slaResolutionMinutes, updatedAt)
      VALUES ('opt_bound_1', 'Option Boundary Test', NULL, '2026-10-16T00:00:00Z')
    `).run();

    let row = freshConn.prepare('SELECT slaResolutionMinutes FROM "Option" WHERE id = ?').get('opt_bound_1');
    assert.equal(row.slaResolutionMinutes, null);

    // Update to 0 (meaning immediate resolution or special mode)
    freshConn.prepare('UPDATE "Option" SET slaResolutionMinutes = 0 WHERE id = ?').run('opt_bound_1');
    row = freshConn.prepare('SELECT slaResolutionMinutes FROM "Option" WHERE id = ?').get('opt_bound_1');
    assert.equal(row.slaResolutionMinutes, 0);

    // Update to 7200 minutes (5 days)
    freshConn.prepare('UPDATE "Option" SET slaResolutionMinutes = 7200 WHERE id = ?').run('opt_bound_1');
    row = freshConn.prepare('SELECT slaResolutionMinutes FROM "Option" WHERE id = ?').get('opt_bound_1');
    assert.equal(row.slaResolutionMinutes, 7200);

    // Update back to NULL
    freshConn.prepare('UPDATE "Option" SET slaResolutionMinutes = NULL WHERE id = ?').run('opt_bound_1');
    row = freshConn.prepare('SELECT slaResolutionMinutes FROM "Option" WHERE id = ?').get('opt_bound_1');
    assert.equal(row.slaResolutionMinutes, null);
  });

  // ════════════════════════════════════════════════════════════════════════════
  // 4. PRISMA CLIENT E2E CRUD & TYPE INTEGRITY
  // ════════════════════════════════════════════════════════════════════════════

  test('M1-EXP-11: Prisma Client defaults GuildConfig.slaResolutionMinutes to 1440 when omitted', async () => {
    const config = await prisma.guildConfig.create({
      data: {
        guildId: 'prisma_guild_default_test',
        embedTitle: 'Prisma Default Test',
      },
    });

    assert.equal(config.slaResolutionMinutes, 1440, 'Default value must be 1440');
    assert.equal(config.slaUrgentMinutes, 15);
    assert.equal(config.slaHighMinutes, 60);
    assert.equal(config.slaNormalMinutes, 240);
  });

  test('M1-EXP-12: Prisma Client respects custom slaResolutionMinutes on GuildConfig and Option', async () => {
    const config = await prisma.guildConfig.create({
      data: {
        guildId: 'prisma_guild_custom_test',
        slaResolutionMinutes: 2880, // 48 hours
      },
    });
    assert.equal(config.slaResolutionMinutes, 2880);

    const option = await prisma.option.create({
      data: {
        name: 'VIP Support',
        slaResponseMinutes: 10,
        slaResolutionMinutes: 120, // 2 hours
      },
    });
    assert.equal(option.slaResponseMinutes, 10);
    assert.equal(option.slaResolutionMinutes, 120);

    // Query filter by slaResolutionMinutes
    const matchingOptions = await prisma.option.findMany({
      where: {
        slaResolutionMinutes: {
          gt: 60,
        },
      },
    });
    assert.ok(matchingOptions.some((o) => o.id === option.id));
  });

  test('M1-EXP-13: Prisma Client allows setting Option.slaResolutionMinutes to null for global fallback', async () => {
    const option = await prisma.option.create({
      data: {
        name: 'Fallback Option',
        slaResolutionMinutes: null,
      },
    });
    assert.equal(option.slaResolutionMinutes, null);

    // Update from null to value, then value to null
    const updated1 = await prisma.option.update({
      where: { id: option.id },
      data: { slaResolutionMinutes: 300 },
    });
    assert.equal(updated1.slaResolutionMinutes, 300);

    const updated2 = await prisma.option.update({
      where: { id: option.id },
      data: { slaResolutionMinutes: null },
    });
    assert.equal(updated2.slaResolutionMinutes, null);
  });

  test('M1-EXP-14: Prisma Client rejects invalid types for slaResolutionMinutes at runtime', async () => {
    await assert.rejects(
      async () => {
        // @ts-expect-error Intentional invalid type test
        await prisma.guildConfig.create({
          data: {
            guildId: 'prisma_type_fail',
            slaResolutionMinutes: 'invalid_string',
          },
        });
      },
      /Argument `slaResolutionMinutes`: Invalid value provided/i,
      'Prisma must reject string type for integer field'
    );
  });

  // ════════════════════════════════════════════════════════════════════════════
  // 5. STRESS & CONCURRENT TRANSACTIONS
  // ════════════════════════════════════════════════════════════════════════════

  test('M1-EXP-15: Batch insertion and concurrent updates maintain constraint integrity', async () => {
    const count = 30;
    const promises = [];

    for (let i = 0; i < count; i++) {
      promises.push(
        prisma.option.create({
          data: {
            name: `Stress Option ${i}`,
            slaResolutionMinutes: i % 2 === 0 ? (i + 1) * 60 : null,
          },
        })
      );
    }

    const created = await Promise.all(promises);
    assert.equal(created.length, count);

    // Verify all have correct values
    for (let i = 0; i < count; i++) {
      const expected = i % 2 === 0 ? (i + 1) * 60 : null;
      assert.equal(created[i].slaResolutionMinutes, expected);
    }

    // Final FK check on freshConn
    const fkErrors = freshConn.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, []);
  });
});
