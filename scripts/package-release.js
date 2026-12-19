#!/usr/bin/env node
import { cp, mkdir, readFile, readdir, rm, stat } from 'fs/promises';
import { basename, join, relative, resolve } from 'path';
import { spawnSync } from 'child_process';
import { pathToFileURL, fileURLToPath } from 'url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const OUT_ROOT = join(ROOT, 'dist-release');
const APP_DIR_NAME = 'discord-smart-ticket-system';
const APP_DIR = join(OUT_ROOT, APP_DIR_NAME);
const ZIP_NAME = `${APP_DIR_NAME}-v${packageJson.version}.zip`;
const ZIP_PATH = join(OUT_ROOT, ZIP_NAME);

export function normalized(path) {
  return path.replaceAll('\\', '/').replace(/^\.\//, '');
}

export function forbiddenReleasePath(path) {
  if (!path || typeof path !== 'string') return false;
  const p = normalized(path);
  const name = basename(p);
  if (!p) return false;

  const pLower = p.toLowerCase();
  const nameLower = name.toLowerCase();

  // 1. Environment and secret files (.env* except .env.example, .env-local, .env.production, etc.)
  if (nameLower !== '.env.example' && (
    nameLower.startsWith('.env') ||
    /\.env$/i.test(nameLower) ||
    /\.env[._\-]/i.test(nameLower)
  )) {
    return true;
  }

  // 2. Teamwork / agent metadata directory and contents (case-insensitive)
  if (
    pLower === '.agents' ||
    pLower.startsWith('.agents/') ||
    pLower.includes('/.agents/') ||
    pLower.endsWith('/.agents') ||
    nameLower === '.agents'
  ) {
    return true;
  }

  // 3. Heavy non-runtime directories: plans/ (~25-36 MB) and License/ (~15-189 MB)
  if (
    pLower === 'plans' ||
    pLower.startsWith('plans/') ||
    pLower.includes('/plans/') ||
    pLower === 'license' ||
    pLower.startsWith('license/') ||
    pLower.includes('/license/')
  ) {
    return true;
  }

  // 4. Version control, build artifacts and module caches
  if (pLower === '.git' || pLower.startsWith('.git/') || nameLower === '.git') return true;
  if (pLower === 'dist-release' || pLower.startsWith('dist-release/')) return true;
  if (pLower === 'node_modules' || pLower.startsWith('node_modules/') || pLower.includes('/node_modules/') || nameLower === 'node_modules') return true;
  if (pLower === 'src/generated' || pLower.startsWith('src/generated/')) return true;
  if (pLower === 'src/web/dist' || pLower.startsWith('src/web/dist/')) return true;

  // 5. Runtime state, uploads, logs, transcripts, backups directories
  if (['uploads', 'logs', 'transcripts', 'backups'].some((dir) => pLower === dir || pLower.startsWith(`${dir}/`))) {
    return true;
  }

  // 6. Database files (.db, .db-journal, .db-wal, .db-shm, .sqlite*, case-insensitive anywhere in tree)
  if (
    nameLower.endsWith('.db') ||
    /\.db-(?:journal|wal|shm|[a-z0-9_-]+)$/i.test(nameLower) ||
    /\.(?:sqlite|sqlite3)(?:-(?:journal|wal|shm))?$/i.test(nameLower)
  ) {
    return true;
  }

  // 7. Archives and compressed packages (.zip, .tar, .gz, .tgz, .7z, etc.)
  if (/\.(?:zip|tar|gz|tgz|bz2|xz|7z|rar)$/i.test(nameLower)) {
    return true;
  }

  // 8. Coredump files (core, core.<pid>, core.*, .dmp)
  if (nameLower === 'core' || (
    /^core(?:\..+)?$/i.test(nameLower) && !/\.(?:js|mjs|cjs|ts|json|md|vue|html|css|ya?ml)$/i.test(nameLower)
  ) || /\.dmp$/i.test(nameLower)) {
    return true;
  }

  // 9. Legacy backups, temporary files, logs, and OS metadata
  if (/\.(?:bak|old|orig|swp|swo)$/i.test(nameLower) || nameLower.includes('.pre-') || nameLower.endsWith('~')) return true;
  if (/\.tmp\d*$/i.test(nameLower) || nameLower.includes('.tmp')) return true;
  if (/\.log$/i.test(nameLower) || nameLower === '.ds_store' || nameLower === 'thumbs.db') return true;

  return false;
}

async function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function safeCleanDir(dirPath, options = {}) {
  const maxAttempts = options.maxAttempts ?? 8;
  const initialDelayMs = options.initialDelayMs ?? 250;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await rm(dirPath, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 150,
      });
      return;
    } catch (err) {
      const isLockError = err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'ENOTEMPTY';
      if (!isLockError || attempt === maxAttempts) {
        throw err;
      }
      const waitTime = initialDelayMs * Math.pow(1.5, attempt - 1);
      console.warn(`[package-release] Thư mục đang bị khóa (${err.code}), đang thử lại dọn dẹp (${attempt}/${maxAttempts}) sau ${Math.round(waitTime)}ms...`);
      await delay(waitTime);
    }
  }
}

async function copyTree(sourceDir, targetDir, rel = '') {
  await mkdir(targetDir, { recursive: true });
  for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
    const childRel = normalized(join(rel, entry.name));
    if (forbiddenReleasePath(childRel)) continue;
    const source = join(sourceDir, entry.name);
    const target = join(targetDir, entry.name);
    if (entry.isDirectory()) await copyTree(source, target, childRel);
    else if (entry.isFile()) await cp(source, target, { force: true });
  }
}

async function walkFiles(root, rel = '', out = []) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const childRel = normalized(join(rel, entry.name));
    const full = join(root, entry.name);
    if (entry.isDirectory()) await walkFiles(full, childRel, out);
    else if (entry.isFile()) out.push(childRel);
  }
  return out;
}

async function validateRelease() {
  const files = await walkFiles(APP_DIR);
  const forbidden = files.filter(forbiddenReleasePath);
  if (forbidden.length) throw new Error(`Release chứa runtime/secret artifact: ${forbidden.join(', ')}`);

  const required = [
    'package.json',
    'package-lock.json',
    '.env.example',
    'README.md',
    'SECURITY.md',
    'CHANGELOG_v7.3.5_LEVELUP.md',
    'CHANGELOG_v7.3.4_HARDENING.md',
    'index.js',
    'prisma/schema.prisma',
    'scripts/run-unit-tests.js',
    'tests/policy.test.js',
  ];
  const missing = [];
  for (const file of required) {
    try {
      const info = await stat(join(APP_DIR, file));
      if (!info.isFile()) missing.push(file);
    } catch {
      missing.push(file);
    }
  }
  if (missing.length) throw new Error(`Release thiếu file bắt buộc: ${missing.join(', ')}`);
  if (!files.some((file) => /^prisma\/migrations\/[^/]+\/migration\.sql$/.test(file))) {
    throw new Error('Release thiếu Prisma migrations');
  }
  return files;
}

async function createZip() {
  // 1. Settling delay: Cho hệ điều hành Windows giải phóng file handle / I/O locks trước khi đóng gói
  await delay(1000);

  const maxRetries = 5;
  const initialDelayMs = 500;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      if (process.platform === 'win32') {
        // Đảm bảo tệp zip đích không tồn tại trước khi nén để tránh xung đột với ZipFile::CreateFromDirectory
        await rm(ZIP_PATH, { force: true }).catch(() => {});

        const escapedSource = APP_DIR.replaceAll("'", "''");
        const escapedZip = ZIP_PATH.replaceAll("'", "''");

        // Sử dụng .NET System.IO.Compression.ZipFile để tăng tốc và tránh lỗi khóa tệp của Compress-Archive
        const command = [
          `$ErrorActionPreference = 'Stop'`,
          `Add-Type -AssemblyName System.IO.Compression.FileSystem`,
          `if (Test-Path -LiteralPath '${escapedZip}') { Remove-Item -LiteralPath '${escapedZip}' -Force }`,
          `[System.IO.Compression.ZipFile]::CreateFromDirectory('${escapedSource}', '${escapedZip}', [System.IO.Compression.CompressionLevel]::Optimal, $true)`,
        ].join('; ');

        const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], {
          encoding: 'utf8',
        });

        if (result.status !== 0) {
          const detail = (result.stderr || result.stdout || result.error?.message || `Exit code ${result.status}`).trim();
          throw new Error(`.NET ZipFile thất bại (exit ${result.status}): ${detail}`);
        }

        // Xác thực tệp zip đã thực sự được tạo trên đĩa
        await stat(ZIP_PATH);
        return;
      } else {
        // Unix / macOS fallback
        const result = spawnSync('zip', ['-qr', ZIP_NAME, APP_DIR_NAME], {
          cwd: OUT_ROOT,
          encoding: 'utf8',
        });

        if (result.error?.code === 'ENOENT') {
          throw new Error('Không tìm thấy lệnh zip; hãy cài zip hoặc chạy package release trên Windows PowerShell');
        }
        if (result.status !== 0) {
          const detail = (result.stderr || result.stdout || result.error?.message || `Exit code ${result.status}`).trim();
          throw new Error(`zip thất bại (exit ${result.status}): ${detail}`);
        }

        await stat(ZIP_PATH);
        return;
      }
    } catch (err) {
      if (attempt === maxRetries) {
        throw new Error(`[package-release] Đóng gói zip thất bại sau ${maxRetries} lần thử: ${err.message}`);
      }
      const waitTime = initialDelayMs * Math.pow(2, attempt - 1);
      console.warn(`[package-release] Gặp lỗi khóa tệp hoặc I/O (${attempt}/${maxRetries}), đang thử lại sau ${Math.round(waitTime)}ms... Chi tiết: ${err.message}`);
      await delay(waitTime);
    }
  }
}

export async function buildRelease() {
  await safeCleanDir(OUT_ROOT);
  await mkdir(OUT_ROOT, { recursive: true });
  await copyTree(ROOT, APP_DIR);
  const files = await validateRelease();
  await createZip();
  const size = (await stat(ZIP_PATH)).size;
  console.log(`✅ Release sạch: ${files.length} files`);
  console.log(`✅ ${relative(ROOT, ZIP_PATH)} (${(size / 1024 / 1024).toFixed(2)} MB)`);
  return { files, size, zipPath: ZIP_PATH };
}

export const isDirectExecution = Boolean(
  process.argv[1] && (
    import.meta.url === pathToFileURL(process.argv[1]).href ||
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href ||
    import.meta.url.toLowerCase() === pathToFileURL(resolve(process.argv[1])).href.toLowerCase()
  )
);

if (isDirectExecution) {
  await buildRelease();
}
