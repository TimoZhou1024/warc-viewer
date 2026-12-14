import { readFileSync, writeFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import vsce from '@vscode/vsce';

const id = process.argv[2];
if (!id || !/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(id) || id.toLowerCase() === 'warc-viewer-dev') {
  throw new Error(
    'Supply your real Marketplace publisher ID. Example usage: npm run release -- YOUR-PUBLISHER-ID',
  );
}
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const destination = resolve(
  process.argv[3] || id + '.' + manifest.name + '-' + manifest.version + '.vsix',
);
if (!destination.toLowerCase().endsWith('.vsix'))
  throw new Error('Choose an output path ending in .vsix');
const stageRoot = resolve('.test');
mkdirSync(stageRoot, { recursive: true });
const stage = mkdtempSync(join(stageRoot, 'release-'));
const includes = [
  'README.md',
  'LICENSE.txt',
  'CHANGELOG.md',
  'package.nls.json',
  'package.nls.zh-cn.json',
  'media/icon.png',
  'media/viewer.css',
  'dist/extension.js',
  'dist/viewer.js',
  'dist/worker.js',
  'dist/jsonWorker.js',
  'dist/jsonViewer.js',
  'samples/demo.jsonl.gz',
  'samples/demo.warc.gz',
  'samples/demo.analysis.jsonl',
];
try {
  manifest.publisher = id;
  for (const k of ['scripts', 'devDependencies', 'prettier', 'private']) delete manifest[k];
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  copyFileSync('.vscodeignore', join(stage, '.vscodeignore'));
  for (const file of includes) {
    mkdirSync(join(stage, dirname(file)), { recursive: true });
    copyFileSync(file, join(stage, file));
  }
  mkdirSync(dirname(destination), { recursive: true });
  await vsce.createVSIX({
    cwd: stage,
    packagePath: destination,
    dependencies: false,
    allowMissingRepository: true,
  });
  const hash = createHash('sha256').update(readFileSync(destination)).digest('hex');
  console.log('Publisher-bound VSIX created locally. No upload performed.');
  console.log(destination);
  console.log('SHA-256 ' + hash);
} finally {
  rmSync(stage, { recursive: true, force: true, maxRetries: 4 });
}
