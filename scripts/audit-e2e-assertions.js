import fs from 'node:fs';
import path from 'node:path';

const filePath = path.resolve('tests/e2e-suite-tiers-1-4.test.js');
const content = fs.readFileSync(filePath, 'utf8');
const lines = content.split('\n');

const testMatches = [];
let currentTest = null;

lines.forEach((line, index) => {
  const lineNum = index + 1;
  const testMatch = line.match(/test\(['"`](.*?)['"`]/);
  if (testMatch) {
    if (currentTest) {
      testMatches.push(currentTest);
    }
    currentTest = {
      title: testMatch[1],
      lineStart: lineNum,
      assertions: [],
      tautologies: [],
    };
  }

  if (currentTest) {
    const assertMatch = line.match(/assert\.(ok|equal|deepEqual|strictEqual|rejects|throws|match)\((.*)\)/);
    if (assertMatch) {
      const type = assertMatch[1];
      const args = assertMatch[2].trim();
      currentTest.assertions.push({ lineNum, type, args, code: line.trim() });

      // Check tautologies
      if (args === 'true' || args === 'true, true' || args === '1 === 1' || args === '1, 1') {
        currentTest.tautologies.push({ lineNum, issue: 'Tautological literal assertion: ' + args });
      }
      if (/assert\.ok\(\s*true\s*[,)]/.test(line)) {
        currentTest.tautologies.push({ lineNum, issue: 'assert.ok(true)' });
      }
    }
  }
});

if (currentTest) {
  testMatches.push(currentTest);
}

console.log('--- TEST ASSERTION AUDIT REPORT ---');
console.log('Total tests parsed:', testMatches.length);

let totalAssertions = 0;
let testsWithoutAssertions = 0;
let totalTautologies = 0;

testMatches.forEach((t, i) => {
  totalAssertions += t.assertions.length;
  if (t.assertions.length === 0) {
    testsWithoutAssertions++;
    console.warn(`WARNING: Test #${i + 1} "${t.title}" at line ${t.lineStart} has 0 assertions!`);
  }
  if (t.tautologies.length > 0) {
    totalTautologies += t.tautologies.length;
    console.error(`ERROR: Tautology found in "${t.title}":`, t.tautologies);
  }
});

console.log('Total assertions across suite:', totalAssertions);
console.log('Tests with 0 assertions:', testsWithoutAssertions);
console.log('Total detected tautologies:', totalTautologies);
console.log('Average assertions per test:', (totalAssertions / testMatches.length).toFixed(2));

// Breakdown by tier
const tiers = {
  'Tier 1': testMatches.filter(t => t.title.startsWith('T1.')),
  'Tier 2': testMatches.filter(t => t.title.startsWith('T2.')),
  'Tier 3': testMatches.filter(t => /^\d+\.\d+/.test(t.title) && !t.title.startsWith('4.')),
  'Tier 4': testMatches.filter(t => t.title.startsWith('4.')),
};

for (const [tierName, tests] of Object.entries(tiers)) {
  const count = tests.reduce((acc, t) => acc + t.assertions.length, 0);
  console.log(`${tierName}: ${tests.length} tests, ${count} assertions (avg ${(count / tests.length).toFixed(2)})`);
}
