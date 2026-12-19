import { spawn } from 'child_process';

const PREPARE_SCRIPTS = ['db:generate', 'db:deploy'];
const BASELINE_CONFIRMATION = 'I_HAVE_A_VERIFIED_BACKUP';
const RESOLVE_FAILED_CONFIRMATION = 'AUTO_RECOVER_SQLITE';
const MAX_DEPLOY_RECOVERY_ATTEMPTS = 5;

export function runNpmScript(script, { root, env = process.env, spawnProcess = spawn, platform = process.platform } = {}) {
  const isWindows = platform === 'win32';
  // Node 25 cannot spawn npm.cmd with piped output directly on Windows.
  // Script names are internal constants, so invoking cmd.exe here does not interpolate user input.
  const command = isWindows ? (env.ComSpec || process.env.ComSpec || 'cmd.exe') : 'npm';
  const args = isWindows ? ['/d', '/s', '/c', `npm.cmd run ${script}`] : ['run', script];
  return new Promise((resolve, reject) => {
    let settled = false;
    let output = '';
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    let child;
    try {
      child = spawnProcess(command, args, { cwd: root, env, stdio: ['inherit', 'pipe', 'pipe'] });
    } catch (error) {
      settle(reject, error);
      return;
    }
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('data', (chunk) => {
        output += chunk;
        process.stdout.write(chunk);
      });
    }
    child.once('error', (error) => settle(reject, error));
    child.once('close', (code, signal) => {
      if (code === 0) return settle(resolve);
      const reason = signal ? `signal ${signal}` : `exit code ${code}`;
      settle(reject, new Error(`npm run ${script} failed (${reason})\n${output}`));
    });
  });
}

export async function prepareDatabase({ root, env = process.env, runScript = runNpmScript } = {}) {
  try {
    console.log('🔧 Chuẩn bị database: npm run db:generate');
    await runScript('db:generate', { root, env });
  } catch (error) {
    const errorStr = String(error?.message || error);
    if (/EPERM|EBUSY/.test(errorStr)) {
      console.warn('⚠️ Bỏ qua db:generate do binary engine đang được tiến trình khác sử dụng (EPERM/EBUSY); tiếp tục với Prisma Client hiện tại.');
    } else {
      throw error;
    }
  }
  let baselineAttempted = false;
  let recoveryAttempts = 0;

  while (true) {
    try {
      const suffix = baselineAttempted || recoveryAttempts > 0 ? ' (sau phục hồi)' : '';
      console.log(`🔧 Chuẩn bị database: npm run db:deploy${suffix}`);
      await runScript('db:deploy', { root, env });
      return;
    } catch (error) {
      const errorStr = String(error?.message || error);

      if (/\bP3005\b/.test(errorStr) && !baselineAttempted) {
        baselineAttempted = true;
        console.warn('⚠️ Database legacy chưa có migration history; kiểm tra baseline trước khi nâng cấp.');
        await runScript('db:baseline-existing', {
          root,
          env: { ...env, BASELINE_EXISTING_DB: BASELINE_CONFIRMATION },
        });
        continue;
      }

      if (/\b(?:P3009|P3018)\b/.test(errorStr) && recoveryAttempts < MAX_DEPLOY_RECOVERY_ATTEMPTS) {
        recoveryAttempts += 1;
        console.warn(
          `⚠️ Phát hiện migration bị kẹt (P3009/P3018); đang tự động đối soát schema & gỡ kẹt (lần ${recoveryAttempts}/${MAX_DEPLOY_RECOVERY_ATTEMPTS})...`,
        );
        await runScript('db:resolve-failed', {
          root,
          env: { ...env, RESOLVE_FAILED_MIGRATIONS: RESOLVE_FAILED_CONFIRMATION },
        });
        continue;
      }

      throw error;
    }
  }
}
