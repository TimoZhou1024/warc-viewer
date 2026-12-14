import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
mkdirSync('.test', { recursive: true });
await build({
  entryPoints: ['tests/core.ts', 'tests/worker.ts', 'tests/dataset.ts'],
  outdir: '.test',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: 'inline',
});
const result = spawnSync(
  process.execPath,
  [
    '--enable-source-maps',
    '--test',
    '--test-timeout=35000',
    '.test/core.js',
    '.test/worker.js',
    '.test/dataset.js',
  ],
  { stdio: 'inherit' },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
