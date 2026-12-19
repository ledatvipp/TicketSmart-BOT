import { execSync } from 'node:child_process';
import process from 'node:process';

console.log('=== MULTI-ITERATION E2E SUITE STRESS HARNESS ===');
const ITERATIONS = 5;
const results = [];

for (let i = 1; i <= ITERATIONS; i++) {
  const start = performance.now();
  console.log(`\n[Iteration ${i}/${ITERATIONS}] Starting tests/e2e-suite-tiers-1-4.test.js ...`);
  try {
    const output = execSync('node --test tests/e2e-suite-tiers-1-4.test.js', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const duration = performance.now() - start;
    
    // Parse output for pass/fail counts
    const passMatch = output.match(/ℹ pass (\d+)/);
    const failMatch = output.match(/ℹ fail (\d+)/);
    const passCount = passMatch ? Number(passMatch[1]) : 0;
    const failCount = failMatch ? Number(failMatch[1]) : 0;

    console.log(`[Iteration ${i}] Result: PASS ${passCount}, FAIL ${failCount} (${duration.toFixed(1)}ms)`);
    results.push({ iteration: i, passCount, failCount, durationMs: duration, success: failCount === 0 && passCount === 40 });
  } catch (err) {
    console.error(`[Iteration ${i}] CRASHED:`, err.message);
    results.push({ iteration: i, error: err.message, success: false });
  }
}

console.log('\n=== REPEAT STRESS SUMMARY ===');
console.table(results);

const allSuccess = results.every(r => r.success);
if (!allSuccess) {
  console.error('❌ FLAKINESS DETECTED! At least one iteration failed.');
  process.exit(1);
} else {
  console.log('✅ 100% DETERMINISTIC: All', ITERATIONS, 'iterations passed with 40/40 tests (0% flakiness)!');
  process.exit(0);
}
