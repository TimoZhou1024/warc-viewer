import { build } from 'esbuild';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
const binary = process.env.VSCODE_EXECUTABLE;
if (!binary || !existsSync(binary))
  throw new Error('Set VSCODE_EXECUTABLE to the full path of your VS Code executable.');
const dir = resolve('.test/host', randomUUID());
mkdirSync(dir, { recursive: true });
const root = resolve(process.env.WARC_TEST_EXTENSION || '.');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const test = join(dir, 'host.cjs');
await build({
  entryPoints: ['tests/host.ts'],
  platform: 'node',
  format: 'cjs',
  bundle: true,
  external: ['vscode'],
  outfile: test,
});
const args = [
  '--new-window',
  '--skip-welcome',
  '--skip-release-notes',
  '--disable-updates',
  '--disable-extensions',
  '--disable-telemetry',
  '--user-data-dir=' + join(dir, 'user-data'),
  '--extensions-dir=' + join(dir, 'extensions'),
  '--extensionDevelopmentPath=' + root,
  '--extensionTestsPath=' + test,
];
const env = {
  ...process.env,
  WARC_TEST_ID: pkg.publisher + '.' + pkg.name,
  WARC_TEST_OUTPUT: join(dir, 'result.json'),
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(binary, args, { env, windowsHide: true, stdio: 'inherit', timeout: 100000 });
const code = await new Promise((ok, fail) => {
  child.on('error', fail);
  child.on('close', ok);
});
if (!existsSync(env.WARC_TEST_OUTPUT) || code !== 0)
  throw new Error('VS Code host failed (' + code + '). Inspect logs under ' + dir);
console.log(readFileSync(env.WARC_TEST_OUTPUT, 'utf8'));
