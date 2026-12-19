// Tự động đối soát và gỡ kẹt migration SQLite (P3009/P3018) một cách an toàn, idempotent.
import 'dotenv/config';
import { spawnSync } from 'child_process';
import { readFile } from 'fs/promises';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const ALLOWED_CONFIRMATIONS = new Set(['AUTO_RECOVER_SQLITE', 'I_HAVE_A_VERIFIED_BACKUP']);
const CONSTRAINT_PREFIX_RE = /^(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK)\b/i;

function unquoteIdentifier(raw) {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replaceAll('""', '"');
  }
  if (trimmed.startsWith('`') && trimmed.endsWith('`') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replaceAll('``', '`');
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function escapeSqliteIdentifier(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

export function buildSingleConnectionUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed.startsWith('file:')) return null;
  const [pathPart, queryPart = ''] = trimmed.split('?');
  const filePart = pathPart.slice('file:'.length);
  if (!filePart || filePart === ':memory:') return null;
  const params = new URLSearchParams(queryPart);
  params.set('connection_limit', '1');
  params.set('pool_timeout', '30');
  return `${pathPart}?${params.toString()}`;
}

/**
 * Tách chuỗi SQL thành danh sách câu lệnh độc lập, bỏ qua comment và giữ nguyên dấu `;` bên trong chuỗi/định danh.
 */
export function splitSqlStatements(sql) {
  const source = String(sql || '');
  const statements = [];
  let current = '';
  let mode = 'normal';

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];

    if (mode === 'line_comment') {
      if (ch === '\n') {
        mode = 'normal';
        current += '\n';
      }
      continue;
    }

    if (mode === 'block_comment') {
      if (ch === '*' && next === '/') {
        mode = 'normal';
        current += ' ';
        i += 1;
      }
      continue;
    }

    if (mode === 'single_quote') {
      current += ch;
      if (ch === "'") {
        if (next === "'") {
          current += next;
          i += 1;
        } else {
          mode = 'normal';
        }
      }
      continue;
    }

    if (mode === 'double_quote') {
      current += ch;
      if (ch === '"') {
        if (next === '"') {
          current += next;
          i += 1;
        } else {
          mode = 'normal';
        }
      }
      continue;
    }

    if (mode === 'backtick_ident') {
      current += ch;
      if (ch === '`') {
        if (next === '`') {
          current += next;
          i += 1;
        } else {
          mode = 'normal';
        }
      }
      continue;
    }

    if (mode === 'bracket_ident') {
      current += ch;
      if (ch === ']') {
        mode = 'normal';
      }
      continue;
    }

    // Chế độ normal
    if (ch === '-' && next === '-') {
      mode = 'line_comment';
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      mode = 'block_comment';
      i += 1;
      continue;
    }
    if (ch === "'") {
      mode = 'single_quote';
      current += ch;
      continue;
    }
    if (ch === '"') {
      mode = 'double_quote';
      current += ch;
      continue;
    }
    if (ch === '`') {
      mode = 'backtick_ident';
      current += ch;
      continue;
    }
    if (ch === '[') {
      mode = 'bracket_ident';
      current += ch;
      continue;
    }
    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function splitTopLevelItems(body) {
  const items = [];
  let current = '';
  let depth = 0;
  let mode = 'normal';

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    const next = body[i + 1];

    if (mode === 'single_quote') {
      current += ch;
      if (ch === "'") {
        if (next === "'") {
          current += next;
          i += 1;
        } else {
          mode = 'normal';
        }
      }
      continue;
    }
    if (mode === 'double_quote') {
      current += ch;
      if (ch === '"') {
        if (next === '"') {
          current += next;
          i += 1;
        } else {
          mode = 'normal';
        }
      }
      continue;
    }
    if (mode === 'backtick_ident') {
      current += ch;
      if (ch === '`') {
        if (next === '`') {
          current += next;
          i += 1;
        } else {
          mode = 'normal';
        }
      }
      continue;
    }
    if (mode === 'bracket_ident') {
      current += ch;
      if (ch === ']') mode = 'normal';
      continue;
    }

    if (ch === "'") {
      mode = 'single_quote';
      current += ch;
      continue;
    }
    if (ch === '"') {
      mode = 'double_quote';
      current += ch;
      continue;
    }
    if (ch === '`') {
      mode = 'backtick_ident';
      current += ch;
      continue;
    }
    if (ch === '[') {
      mode = 'bracket_ident';
      current += ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      const trimmed = current.trim();
      if (trimmed) items.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }

  const tail = current.trim();
  if (tail) items.push(tail);
  return items;
}

function extractCreateTableColumns(statement) {
  const openIdx = statement.indexOf('(');
  const closeIdx = statement.lastIndexOf(')');
  if (openIdx === -1 || closeIdx <= openIdx) {
    throw new Error(`Không phân tích được thân CREATE TABLE: ${statement.slice(0, 120)}`);
  }
  const body = statement.slice(openIdx + 1, closeIdx);
  const items = splitTopLevelItems(body);
  const columns = [];
  for (const item of items) {
    if (CONSTRAINT_PREFIX_RE.test(item)) continue;
    const match = /^("(?:[^"]|"")+"|`(?:[^`]|``)+`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_$]*)/.exec(item);
    if (!match) {
      throw new Error(`Không đọc được tên cột trong CREATE TABLE: ${item.slice(0, 80)}`);
    }
    columns.push(unquoteIdentifier(match[1]));
  }
  return columns;
}

const IDENT_PATTERN = '(?:"(?:[^"]|"")+"|`(?:[^`]|``)+`|\\[[^\\]]+\\]|[A-Za-z_][A-Za-z0-9_$]*)';
const ALTER_ADD_RE = new RegExp(
  `^ALTER\\s+TABLE\\s+(${IDENT_PATTERN})\\s+ADD\\s+(?:COLUMN\\s+(${IDENT_PATTERN})|(?!COLUMN\\s)(${IDENT_PATTERN}))(?=\\s|$)`,
  'i',
);
const CREATE_TABLE_RE = new RegExp(
  `^CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+(${IDENT_PATTERN})\\s*\\(`,
  'i',
);
const CREATE_INDEX_RE = new RegExp(
  `^CREATE(?:\\s+UNIQUE)?\\s+INDEX(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+(${IDENT_PATTERN})\\s+ON\\s+(${IDENT_PATTERN})\\s*\\(`,
  'i',
);

async function getExistingTablesAndIndexes(prisma) {
  const rows = await prisma.$queryRawUnsafe(
    "SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%'",
  );
  const tables = new Set();
  const indexes = new Set();
  for (const row of rows) {
    if (row.type === 'table') tables.add(row.name);
    if (row.type === 'index') indexes.add(row.name);
  }
  return { tables, indexes };
}

async function getTableColumns(prisma, tableName) {
  const rows = await prisma.$queryRawUnsafe(`PRAGMA table_info(${escapeSqliteIdentifier(tableName)})`);
  return new Set((Array.isArray(rows) ? rows : []).map((row) => row.name));
}

async function reconcileStatement(prisma, migrationName, statement, catalog) {
  const alterMatch = ALTER_ADD_RE.exec(statement);
  if (alterMatch) {
    const tableName = unquoteIdentifier(alterMatch[1]);
    const columnName = unquoteIdentifier(alterMatch[2] || alterMatch[3]);
    if (!catalog.tables.has(tableName)) {
      throw new Error(`Migration ${migrationName}: bảng "${tableName}" không tồn tại để thêm cột "${columnName}"`);
    }
    const cols = await getTableColumns(prisma, tableName);
    if (cols.has(columnName)) return;
    await prisma.$executeRawUnsafe(statement);
    return;
  }

  const createTableMatch = CREATE_TABLE_RE.exec(statement);
  if (createTableMatch) {
    const tableName = unquoteIdentifier(createTableMatch[1]);
    if (!catalog.tables.has(tableName)) {
      await prisma.$executeRawUnsafe(statement);
      catalog.tables.add(tableName);
      return;
    }
    const expectedCols = extractCreateTableColumns(statement);
    const actualCols = await getTableColumns(prisma, tableName);
    const missing = expectedCols.filter((col) => !actualCols.has(col));
    if (missing.length > 0) {
      throw new Error(`Migration ${migrationName}: bảng "${tableName}" đã tồn tại nhưng thiếu cột ${missing.join(', ')}`);
    }
    return;
  }

  const createIndexMatch = CREATE_INDEX_RE.exec(statement);
  if (createIndexMatch) {
    const indexName = unquoteIdentifier(createIndexMatch[1]);
    const tableName = unquoteIdentifier(createIndexMatch[2]);
    if (!catalog.tables.has(tableName)) {
      throw new Error(`Migration ${migrationName}: bảng "${tableName}" không tồn tại để tạo index "${indexName}"`);
    }
    if (catalog.indexes.has(indexName)) return;
    await prisma.$executeRawUnsafe(statement);
    catalog.indexes.add(indexName);
    return;
  }

  throw new Error(
    `Từ chối tự động gỡ kẹt migration ${migrationName}: phát hiện câu lệnh không thuộc nhóm DDL cộng thêm an toàn (${statement.slice(0, 80)})`,
  );
}

/**
 * Đối soát mọi migration đang ở trạng thái lỗi (finished_at IS NULL, rolled_back_at IS NULL)
 * trong _prisma_migrations và đánh dấu --applied bằng Prisma CLI nếu schema khớp.
 */
export async function reconcileFailedMigrations({
  root = dirname(dirname(fileURLToPath(import.meta.url))),
  env = process.env,
} = {}) {
  const rawDbUrl = String(env.DATABASE_URL || process.env.DATABASE_URL || '').trim();
  const singleUrl = buildSingleConnectionUrl(rawDbUrl);
  if (!singleUrl) {
    throw new Error('reconcileFailedMigrations hiện chỉ hỗ trợ SQLite DATABASE_URL=file:...');
  }

  const { PrismaClient } = await import('../src/generated/client/index.js');
  const prisma = new PrismaClient({ datasources: { db: { url: singleUrl } } });
  const toResolve = [];

  try {
    await prisma.$connect();
    await prisma.$queryRawUnsafe('PRAGMA busy_timeout=15000');

    const catalog = await getExistingTablesAndIndexes(prisma);
    if (!catalog.tables.has('_prisma_migrations')) {
      return { resolved: [] };
    }

    const appliedRows = await prisma.$queryRawUnsafe(
      'SELECT DISTINCT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    );
    const appliedNames = new Set(appliedRows.map((row) => row.migration_name));

    const failedRows = await prisma.$queryRawUnsafe(
      'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL GROUP BY migration_name ORDER BY MIN(started_at) ASC, migration_name ASC',
    );
    const stuckMigrations = failedRows
      .map((row) => row.migration_name)
      .filter((name) => !appliedNames.has(name));

    if (stuckMigrations.length === 0) {
      return { resolved: [] };
    }

    for (const migrationName of stuckMigrations) {
      const sqlPath = join(root, 'prisma', 'migrations', migrationName, 'migration.sql');
      let sql;
      try {
        sql = await readFile(sqlPath, 'utf8');
      } catch (err) {
        throw new Error(`Không đọc được file migration ${sqlPath}: ${err.message}`);
      }
      const statements = splitSqlStatements(sql);
      if (statements.length === 0) {
        throw new Error(`File migration ${migrationName} rỗng, từ chối tự động resolve.`);
      }
      for (const stmt of statements) {
        await reconcileStatement(prisma, migrationName, stmt, catalog);
      }
      toResolve.push(migrationName);
    }

    const fkViolations = await prisma.$queryRawUnsafe('PRAGMA foreign_key_check');
    if (Array.isArray(fkViolations) && fkViolations.length > 0) {
      throw new Error(`Phát hiện vi phạm khóa ngoại sau đối soát: ${JSON.stringify(fkViolations.slice(0, 5))}`);
    }
  } finally {
    await prisma.$disconnect().catch(() => {});
  }

  const prismaCli = join(root, 'node_modules', 'prisma', 'build', 'index.js');
  const schemaPath = join(root, 'prisma', 'schema.prisma');

  for (const migrationName of toResolve) {
    const result = spawnSync(
      process.execPath,
      [prismaCli, 'migrate', 'resolve', '--applied', migrationName, '--schema', schemaPath],
      { cwd: root, env, encoding: 'utf8', windowsHide: true },
    );
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`Không thể resolve migration ${migrationName} (exit ${result.status})`);
    }
  }

  return { resolved: toResolve };
}

const isDirectExecution = Boolean(
  process.argv[1] && (
    import.meta.url === pathToFileURL(process.argv[1]).href
    || import.meta.url === pathToFileURL(resolve(process.argv[1])).href
    || import.meta.url.toLowerCase() === pathToFileURL(resolve(process.argv[1])).href.toLowerCase()
  ),
);

if (isDirectExecution) {
  if (!ALLOWED_CONFIRMATIONS.has(String(process.env.RESOLVE_FAILED_MIGRATIONS || '').trim())) {
    console.error('Từ chối chạy trực tiếp. Đặt RESOLVE_FAILED_MIGRATIONS=AUTO_RECOVER_SQLITE trước khi chạy.');
    process.exit(2);
  }
  if (!String(process.env.DATABASE_URL || '').startsWith('file:')) {
    console.error('Script resolve-failed-migrations hiện chỉ hỗ trợ SQLite DATABASE_URL=file:...');
    process.exit(2);
  }
  try {
    const root = dirname(dirname(fileURLToPath(import.meta.url)));
    const { resolved } = await reconcileFailedMigrations({ root, env: process.env });
    if (resolved.length > 0) {
      console.log(`✅ Đã đối soát và gỡ kẹt ${resolved.length} migration: ${resolved.join(', ')}`);
    } else {
      console.log('ℹ️ Không có migration lỗi nào cần gỡ kẹt.');
    }
  } catch (error) {
    console.error('❌ Gỡ kẹt migration thất bại:', error?.message || error);
    process.exit(1);
  }
}
