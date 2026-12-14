import { context } from 'esbuild';
const watch = process.argv.includes('--watch');
const tasks = [
  {
    entryPoints: ['src/extension.ts', 'src/worker.ts', 'src/jsonWorker.ts'],
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['vscode'],
  },
  {
    entryPoints: ['src/viewer.ts', 'src/jsonViewer.ts'],
    platform: 'browser',
    target: 'chrome128',
    format: 'iife',
  },
];
for (const task of tasks) {
  const job = await context({
    ...task,
    bundle: true,
    outdir: 'dist',
    sourcemap: watch ? 'linked' : false,
    logLevel: 'info',
    legalComments: 'eof',
  });
  if (watch) await job.watch();
  else {
    await job.rebuild();
    await job.dispose();
  }
}
