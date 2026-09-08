#!/usr/bin/env node
import { readdir } from 'fs/promises';
import { join } from 'path';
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

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
if (result.error) {
  console.error(`❌ Không chạy được Node test runner: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
