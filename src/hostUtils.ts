import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { Worker } from 'node:worker_threads';
import type { Locale } from './types';
export const local = (uri: vscode.Uri) => {
  if (uri.scheme !== 'file' && !(uri.scheme === 'vscode-remote' && vscode.env.remoteName))
    throw new Error('WARC Viewer requires a file on the workspace host.');
  return uri.fsPath;
};
export function locale(uri?: vscode.Uri): Locale {
  const config = vscode.workspace.getConfiguration('warcViewer', uri);
  const choice = config.get<string>('interfaceLanguage', 'auto');
  return (choice === 'auto' ? vscode.env.language : choice).toLowerCase().startsWith('zh')
    ? 'zh-CN'
    : 'en';
}
export function webviewHtml(
  view: vscode.Webview,
  root: vscode.Uri,
  lang: Locale,
  test: boolean,
  script: 'viewer.js' | 'jsonViewer.js' = 'viewer.js',
) {
  const nonce = randomBytes(18).toString('hex');
  const resource = (...parts: string[]) =>
    view.asWebviewUri(vscode.Uri.joinPath(root, ...parts)).toString();
  return (
    '<!DOCTYPE html><html lang="' +
    lang +
    '"><head><meta charset="UTF-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src ' +
    view.cspSource +
    '; style-src ' +
    view.cspSource +
    "; script-src 'nonce-" +
    nonce +
    "'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';\">" +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>WARC Viewer</title>' +
    '<link rel="stylesheet" href="' +
    resource('media', 'viewer.css') +
    '"></head><body' +
    (test ? ' data-host-test="true"' : '') +
    '>' +
    '<div id="app"></div><script nonce="' +
    nonce +
    '" src="' +
    resource('dist', script) +
    '"></script></body></html>'
  );
}
export function stopWorker(worker: Worker | undefined) {
  if (!worker) return;
  worker.postMessage({ type: 'close' });
  const timeout = setTimeout(() => void worker.terminate(), 2000);
  worker.once('exit', () => clearTimeout(timeout));
}

export class ArchiveDocument implements vscode.CustomDocument {
  readonly disposables: vscode.Disposable[] = [];
  constructor(readonly uri: vscode.Uri) {}
  dispose() {
    for (const d of this.disposables.splice(0)) d.dispose();
  }
}
