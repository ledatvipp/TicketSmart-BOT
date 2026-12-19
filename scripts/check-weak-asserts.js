import fs from 'node:fs';

const asserts = JSON.parse(fs.readFileSync('scripts/asserts.json', 'utf8'));

console.log('Total assertions:', asserts.length);

const potentiallyWeak = [];
for (const a of asserts) {
  // Check for weak patterns
  if (
    a.code.includes('|| true') ||
    a.code.includes('true ||') ||
    a.code.includes('assert.ok(true)') ||
    a.code.includes('assert.equal(true, true)') ||
    a.code.includes('assert.strictEqual(true, true)') ||
    a.code.includes('assert.ok(1)') ||
    a.code.includes('assert.equal(1, 1)')
  ) {
    potentiallyWeak.push({ type: 'TAUTOLOGY', ...a });
  }

  // Check if asserting on a hardcoded variable declared right above without testing actual functions
  if (a.code.includes('Number.isFinite') || a.code.includes('Number.isNaN')) {
    potentiallyWeak.push({ type: 'HARDCODED_MATH_CHECK', ...a });
  }
}

console.log('Potentially weak / suspicious assertions:', potentiallyWeak.length);
if (potentiallyWeak.length > 0) {
  console.log(JSON.stringify(potentiallyWeak, null, 2));
}
