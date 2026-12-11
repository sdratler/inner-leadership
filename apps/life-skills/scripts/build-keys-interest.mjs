import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// Build the executable even when the campaign is closed. Opening a reviewed
// campaign at runtime must never depend on a compiler in the runtime image.
const ciCheck = process.argv.includes('--ci-check');
if (!ciCheck || process.env.CI === 'true') {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const env = { ...process.env, CGO_ENABLED: '0', GOTOOLCHAIN: 'local', GOWORK: 'off', GOPROXY: 'off' };
  function go(args) {
    const result = spawnSync('go', args, { cwd: resolve(app, 'go/keysinterest'), stdio: 'inherit', env });
    if (result.error || result.status !== 0) {
      console.error('Sunday Keys requires a working Go build toolchain.');
      process.exit(1);
    }
  }
  if (ciCheck || process.argv.includes('--check')) {
    go(['test', '-count=1', './...']);
    go(['vet', './...']);
  }
  const output = resolve(app, 'bin', process.platform === 'win32' ? 'keys-interest.exe' : 'keys-interest');
  mkdirSync(dirname(output), { recursive: true });
  go(['build', '-trimpath', '-buildvcs=false', '-o', output, './cmd/keys-interest']);
  if (process.argv.includes('--check')) {
    const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1',
      'tests/unit/individual-trips-http.test.ts', 'tests/unit/sunday-keys-interest-store.test.ts'], {
      cwd: app, stdio: 'inherit', env: { ...process.env, LS_TEST_KEYS_GO_INTEGRATION: 'true' },
    });
    process.exitCode = result.status ?? 1;
  }
}
