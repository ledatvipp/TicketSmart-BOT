import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PrismaClient, Prisma } from '../src/generated/client/index.js';

describe('Challenger 2 Empirical Verification: Milestone 1 Prisma & SQLite Runtime', () => {
  let tempDir;
  let dbPath;
  let conn;
  let prisma;

  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'challenger-m1-2-empirical-'));
    dbPath = join(tempDir, 'empirical_test.db');

    // Replay all 26 migrations sequentially
    const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
    const entries = (await readdir(migrationsDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));

    conn = new DatabaseSync(dbPath);
    conn.exec('PRAGMA foreign_keys = ON;');
    for (const entry of entries) {
      const sqlPath = new URL(`${entry.name}/migration.sql`, migrationsDir);
      const sql = await readFile(sqlPath, 'utf8');
      conn.exec(sql);
    }

    const dbUrl = `file:${dbPath.replaceAll('\\', '/')}`;
    prisma = new PrismaClient({
      datasources: { db: { url: dbUrl } },
    });
    await prisma.$connect();
  });

  after(async () => {
    if (prisma) await prisma.$disconnect();
    if (conn) conn.close();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  // ─── 1. DMMF SCHEMA CORRECTNESS ─────────────────────────────────────────

  test('EMP-DMMF-01: DMMF Option model contains slaResolutionMinutes with exact nullability and type', () => {
    const models = Prisma.dmmf.datamodel.models;
    const optionModel = models.find((m) => m.name === 'Option');
    assert.ok(optionModel, 'DMMF must contain Option model');

    const slaResField = optionModel.fields.find((f) => f.name === 'slaResolutionMinutes');
    assert.ok(slaResField, 'Option model must contain slaResolutionMinutes field');
    assert.equal(slaResField.kind, 'scalar', 'Field kind must be scalar');
    assert.equal(slaResField.type, 'Int', 'Field type must be Int');
    assert.equal(slaResField.isRequired, false, 'slaResolutionMinutes must be optional (nullable)');
    assert.equal(slaResField.isList, false, 'slaResolutionMinutes must not be a list');
    assert.equal(slaResField.hasDefaultValue, false, 'slaResolutionMinutes in Option must not have default value');

    // Also verify Option.slaResponseMinutes is intact
    const slaRespField = optionModel.fields.find((f) => f.name === 'slaResponseMinutes');
    assert.ok(slaRespField, 'Option model must contain slaResponseMinutes field');
    assert.equal(slaRespField.type, 'Int');
    assert.equal(slaRespField.isRequired, false);
  });

  test('EMP-DMMF-02: DMMF GuildConfig model contains slaResolutionMinutes with non-null and default 1440', () => {
    const models = Prisma.dmmf.datamodel.models;
    const guildConfigModel = models.find((m) => m.name === 'GuildConfig');
    assert.ok(guildConfigModel, 'DMMF must contain GuildConfig model');

    const slaResField = guildConfigModel.fields.find((f) => f.name === 'slaResolutionMinutes');
    assert.ok(slaResField, 'GuildConfig model must contain slaResolutionMinutes field');
    assert.equal(slaResField.kind, 'scalar', 'Field kind must be scalar');
    assert.equal(slaResField.type, 'Int', 'Field type must be Int');
    assert.equal(slaResField.isRequired, true, 'slaResolutionMinutes in GuildConfig must be required (non-null)');
    assert.equal(slaResField.isList, false, 'slaResolutionMinutes must not be a list');
    assert.equal(slaResField.hasDefaultValue, true, 'slaResolutionMinutes in GuildConfig must have default value');
    assert.equal(slaResField.default, 1440, 'slaResolutionMinutes default must be 1440 (24h)');

    // Verify existing SLA fields in GuildConfig remain intact
    const urgent = guildConfigModel.fields.find((f) => f.name === 'slaUrgentMinutes');
    assert.ok(urgent && urgent.default === 15);
    const high = guildConfigModel.fields.find((f) => f.name === 'slaHighMinutes');
    assert.ok(high && high.default === 60);
    const normal = guildConfigModel.fields.find((f) => f.name === 'slaNormalMinutes');
    assert.ok(normal && normal.default === 240);
  });

  // ─── 2. SQLITE SCHEMA & MIGRATION INTEGRITY ─────────────────────────────

  test('EMP-SQL-01: SQLite PRAGMA table_info matches schema constraints for Option and GuildConfig', () => {
    const fkErrors = conn.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, [], 'Full migration replay must produce 0 foreign key violations');

    const optionCols = conn.prepare('PRAGMA table_info("Option")').all();
    const optSlaCol = optionCols.find((c) => c.name === 'slaResolutionMinutes');
    assert.ok(optSlaCol, 'Option table in SQLite must have column slaResolutionMinutes');
    assert.equal(optSlaCol.type, 'INTEGER', 'SQLite type must be INTEGER');
    assert.equal(optSlaCol.notnull, 0, 'SQLite column must be nullable (notnull=0)');
    assert.equal(optSlaCol.dflt_value, null, 'SQLite default value must be null');

    const guildCols = conn.prepare('PRAGMA table_info("GuildConfig")').all();
    const guildSlaCol = guildCols.find((c) => c.name === 'slaResolutionMinutes');
    assert.ok(guildSlaCol, 'GuildConfig table in SQLite must have column slaResolutionMinutes');
    assert.equal(guildSlaCol.type, 'INTEGER', 'SQLite type must be INTEGER');
    assert.equal(guildSlaCol.notnull, 1, 'SQLite column must be NOT NULL (notnull=1)');
    assert.equal(guildSlaCol.dflt_value, '1440', 'SQLite default value must be 1440');
  });

  test('EMP-SQL-02: Adversarial pre-existing data migration preserves existing records and applies defaults', async () => {
    const preTempDir = await mkdtemp(join(tmpdir(), 'challenger-pre-data-'));
    const preDbPath = join(preTempDir, 'pre_data.db');
    const preConn = new DatabaseSync(preDbPath);
    preConn.exec('PRAGMA foreign_keys = ON;');

    try {
      const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
      const entries = (await readdir(migrationsDir, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name));

      // Replay first 25 migrations (excluding 20261016090000_production_upgrade)
      const initialMigrations = entries.filter((e) => !e.name.includes('20261016090000'));
      assert.equal(initialMigrations.length, 25, 'Must have exactly 25 migrations prior to M1');

      for (const entry of initialMigrations) {
        const sql = await readFile(new URL(`${entry.name}/migration.sql`, migrationsDir), 'utf8');
        preConn.exec(sql);
      }

      // Insert pre-existing Option and GuildConfig
      preConn.prepare(`
        INSERT INTO "Option" (id, name, createdAt, updatedAt)
        VALUES ('pre_opt_1', 'Pre-existing Option', '2026-10-15T00:00:00.000Z', '2026-10-15T00:00:00.000Z')
      `).run();

      preConn.prepare(`
        INSERT INTO "GuildConfig" (id, guildId)
        VALUES ('pre_guild_cfg_1', '123456789012345678')
      `).run();

      // Now apply migration 26
      const m26Sql = await readFile(
        new URL('20261016090000_production_upgrade/migration.sql', migrationsDir),
        'utf8'
      );
      preConn.exec(m26Sql);

      // Verify pre-existing data integrity
      const postOpt = preConn.prepare('SELECT id, name, slaResolutionMinutes FROM "Option" WHERE id = ?').get('pre_opt_1');
      assert.equal(postOpt.id, 'pre_opt_1');
      assert.equal(postOpt.name, 'Pre-existing Option');
      assert.equal(postOpt.slaResolutionMinutes, null, 'Existing Option row should receive NULL for new optional column');

      const postGuild = preConn.prepare('SELECT id, guildId, slaResolutionMinutes FROM "GuildConfig" WHERE id = ?').get('pre_guild_cfg_1');
      assert.equal(postGuild.id, 'pre_guild_cfg_1');
      assert.equal(postGuild.guildId, '123456789012345678');
      assert.equal(postGuild.slaResolutionMinutes, 1440, 'Existing GuildConfig row should automatically receive default 1440');

      const fkCheck = preConn.prepare('PRAGMA foreign_key_check').all();
      assert.deepEqual(fkCheck, [], 'Migration on pre-existing data must not violate foreign keys');
    } finally {
      preConn.close();
      await rm(preTempDir, { recursive: true, force: true });
    }
  });

  // ─── 3. PRISMA CLIENT RUNTIME QUERIES: OPTION ───────────────────────────

  test('EMP-PRISMA-OPT-01: Create Option omitting slaResolutionMinutes defaults to null', async () => {
    const opt = await prisma.option.create({
      data: {
        name: 'Technical Support',
        emoji: '🔧',
      },
    });

    assert.ok(opt.id);
    assert.equal(opt.name, 'Technical Support');
    assert.equal(opt.slaResolutionMinutes, null, 'Omitted slaResolutionMinutes must be null');
  });

  test('EMP-PRISMA-OPT-02: Create Option with explicit slaResolutionMinutes and update lifecycle', async () => {
    const opt = await prisma.option.create({
      data: {
        name: 'Billing Support',
        slaResponseMinutes: 30,
        slaResolutionMinutes: 120, // 2 hours
      },
    });

    assert.equal(opt.slaResponseMinutes, 30);
    assert.equal(opt.slaResolutionMinutes, 120);

    // Update to 720 (12 hours)
    const updated = await prisma.option.update({
      where: { id: opt.id },
      data: { slaResolutionMinutes: 720 },
    });
    assert.equal(updated.slaResolutionMinutes, 720);

    // Update back to null (clearing override)
    const reset = await prisma.option.update({
      where: { id: opt.id },
      data: { slaResolutionMinutes: null },
    });
    assert.equal(reset.slaResolutionMinutes, null);
  });

  test('EMP-PRISMA-OPT-03: Boundary values for Option.slaResolutionMinutes (0 and max 32-bit int)', async () => {
    // 0 represents immediate target
    const optZero = await prisma.option.create({
      data: {
        name: 'Urgent Dispatch',
        slaResolutionMinutes: 0,
      },
    });
    assert.equal(optZero.slaResolutionMinutes, 0, 'Zero must be stored as 0, not coerced to null');

    // Large boundary: 1 month (43200) and max 32-bit int (2147483647)
    const optMax = await prisma.option.create({
      data: {
        name: 'Archival Support',
        slaResolutionMinutes: 2147483647,
      },
    });
    assert.equal(optMax.slaResolutionMinutes, 2147483647);
  });

  test('EMP-PRISMA-OPT-04: Type safety rejects non-integer values for Option.slaResolutionMinutes', async () => {
    await assert.rejects(
      async () => {
        await prisma.option.create({
          data: {
            name: 'Invalid String SLA',
            slaResolutionMinutes: 'invalid_string',
          },
        });
      },
      (err) => {
        assert.ok(err.name === 'PrismaClientValidationError', `Expected PrismaClientValidationError, got ${err.name}`);
        return true;
      }
    );
  });

  test('EMP-PRISMA-OPT-05: Query filtering on Option.slaResolutionMinutes', async () => {
    await prisma.option.createMany({
      data: [
        { name: 'Filter Fast', slaResolutionMinutes: 60 },
        { name: 'Filter Slow', slaResolutionMinutes: 1440 },
        { name: 'Filter Default', slaResolutionMinutes: null },
      ],
    });

    const fastOptions = await prisma.option.findMany({
      where: { slaResolutionMinutes: { lte: 60 } },
    });
    assert.ok(fastOptions.some((o) => o.name === 'Filter Fast'));
    assert.ok(!fastOptions.some((o) => o.name === 'Filter Slow'));

    const nullOptions = await prisma.option.findMany({
      where: { slaResolutionMinutes: null },
    });
    assert.ok(nullOptions.some((o) => o.name === 'Filter Default'));

    const overriddenOptions = await prisma.option.findMany({
      where: { slaResolutionMinutes: { not: null } },
    });
    assert.ok(overriddenOptions.some((o) => o.name === 'Filter Fast'));
    assert.ok(overriddenOptions.some((o) => o.name === 'Filter Slow'));
    assert.ok(!overriddenOptions.some((o) => o.name === 'Filter Default'));
  });

  // ─── 4. PRISMA CLIENT RUNTIME QUERIES: GUILDCONFIG ─────────────────────

  test('EMP-PRISMA-GUILD-01: Create GuildConfig omitting slaResolutionMinutes uses default 1440', async () => {
    const config = await prisma.guildConfig.create({
      data: {
        guildId: '111222333444555666',
      },
    });

    assert.ok(config.id);
    assert.equal(config.guildId, '111222333444555666');
    assert.equal(config.slaResolutionMinutes, 1440, 'Default slaResolutionMinutes must be 1440');
  });

  test('EMP-PRISMA-GUILD-02: Create GuildConfig with custom slaResolutionMinutes and update lifecycle', async () => {
    const config = await prisma.guildConfig.create({
      data: {
        guildId: '999888777666555444',
        slaResolutionMinutes: 480, // 8 hours
      },
    });

    assert.equal(config.slaResolutionMinutes, 480);

    const updated = await prisma.guildConfig.update({
      where: { guildId: '999888777666555444' },
      data: { slaResolutionMinutes: 2880 }, // 48 hours
    });
    assert.equal(updated.slaResolutionMinutes, 2880);
  });

  test('EMP-PRISMA-GUILD-03: GuildConfig rejects null for slaResolutionMinutes (NOT NULL constraint)', async () => {
    await assert.rejects(
      async () => {
        await prisma.guildConfig.create({
          data: {
            guildId: 'null_sla_guild',
            slaResolutionMinutes: null,
          },
        });
      },
      (err) => {
        assert.ok(
          err.name === 'PrismaClientValidationError' || err.message.includes('NOT NULL'),
          `Expected validation or NOT NULL error, got: ${err.message}`
        );
        return true;
      }
    );
  });

  test('EMP-PRISMA-GUILD-04: Boundary values for GuildConfig.slaResolutionMinutes', async () => {
    const cfgZero = await prisma.guildConfig.create({
      data: {
        guildId: 'guild_sla_zero',
        slaResolutionMinutes: 0,
      },
    });
    assert.equal(cfgZero.slaResolutionMinutes, 0);

    const cfgMax = await prisma.guildConfig.create({
      data: {
        guildId: 'guild_sla_max',
        slaResolutionMinutes: 2147483647,
      },
    });
    assert.equal(cfgMax.slaResolutionMinutes, 2147483647);
  });

  // ─── 5. RELATIONAL INTEGRATION: TICKET WITH OPTION SLA ─────────────────

  test('EMP-REL-01: Ticket query includes Option with slaResolutionMinutes', async () => {
    const opt = await prisma.option.create({
      data: {
        name: 'Escalated Tier 2',
        slaResponseMinutes: 15,
        slaResolutionMinutes: 180,
      },
    });

    const ticket = await prisma.ticket.create({
      data: {
        ticketNum: 99001,
        type: 'support',
        creatorId: 'user_emp_1',
        creatorName: 'Empirical Tester',
        optionId: opt.id,
      },
      include: {
        option: true,
      },
    });

    assert.ok(ticket.option, 'Ticket must include Option relation');
    assert.equal(ticket.option.slaResolutionMinutes, 180, 'Option SLA resolution minutes must be accessible from Ticket');

    // Relational query filter
    const matchedTickets = await prisma.ticket.findMany({
      where: {
        option: {
          slaResolutionMinutes: { lte: 200 },
        },
      },
    });
    assert.ok(matchedTickets.some((t) => t.ticketNum === 99001));
  });
});
