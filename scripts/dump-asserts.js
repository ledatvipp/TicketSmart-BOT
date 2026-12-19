import fs from 'node:fs';

const content = fs.readFileSync('tests/e2e-suite-tiers-1-4.test.js', 'utf8');
const lines = content.split('\n');

let currentTest = '';
const report = [];

lines.forEach((line, idx) => {
  const lineNum = idx + 1;
  const tm = line.match(/test\(['"`](.*?)['"`]/);
  if (tm) currentTest = tm[1];
  if (line.includes('assert.')) {
    report.push({ test: currentTest, lineNum, code: line.trim() });
  }
});

fs.writeFileSync('scripts/asserts.json', JSON.stringify(report, null, 2), 'utf8');
console.log('Saved', report.length, 'assertions to scripts/asserts.json');
