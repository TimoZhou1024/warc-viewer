import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { pruneCache } from './storage';
import {
  clamp,
  errorText,
  sanitizeRequest,
  sanitizeFields,
  type Locale,
  type Task,
  type Event,
  type FieldMap,
  type Options,
  type ScanProgress,
  type AnalysisInfo,
} from './types';

const viewType = 'warcViewer.archive';
const archiveFilters = {
  WARC: ['warc', 'warc.gz', 'warc.wet', 'warc.wet.gz', 'warc.wat', 'warc.wat.gz', 'gz', 'wet', 'wat'],
};
const local = (uri: vscode.Uri) => {
  if (uri.scheme !== 'file' && !(uri.scheme === 'vscode-remote' && vscode.env.remoteName))
    throw new Error('WARC Viewer requires a file on the workspace host.');
  return uri.fsPath;
};
function locale(uri?: vscode.Uri): Locale {
  const config = vscode.workspace.getConfiguration('warcViewer', uri);
  const choice = config.get<string>('interfaceLanguage', 'auto');
  return (choice === 'auto' ? vscode.env.language : choice).toLowerCase().startsWith('zh')
    ? 'zh-CN'
    : 'en';
}
function webviewHtml(view: vscode.Webview, root: vscode.Uri, lang: Locale, test: boolean) {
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
    resource('dist', 'viewer.js') +
    '"></script></body></html>'
  );
}
function stopWorker(worker: Worker | undefined) {
  if (!worker) return;
  worker.postMessage({ type: 'close' });
  const timeout = setTimeout(() => void worker.terminate(), 2000);
  worker.once('exit', () => clearTimeout(timeout));
}

class ArchiveDocument implements vscode.CustomDocument {
  readonly disposables: vscode.Disposable[] = [];
  constructor(readonly uri: vscode.Uri) {}
  dispose() {
    for (const d of this.disposables.splice(0)) d.dispose();
  }
}
class Provider implements vscode.CustomReadonlyEditorProvider<ArchiveDocument> {
  readonly sample: vscode.Uri;
  readonly cacheDir: string;
  readonly testEvents = new vscode.EventEmitter<unknown>();
  constructor(readonly ctx: vscode.ExtensionContext) {
    this.sample = vscode.Uri.joinPath(ctx.extensionUri, 'samples', 'demo.warc.gz');
    this.cacheDir = join(ctx.globalStorageUri.fsPath, 'indexes');
  }
  openCustomDocument(uri: vscode.Uri) {
    local(uri);
    return new ArchiveDocument(uri);
  }
  resolveCustomEditor(doc: ArchiveDocument, panel: vscode.WebviewPanel): void {
    const file = local(doc.uri);
    const lang = locale(doc.uri);
    const t = (en: string, zh: string) => (lang === 'en' ? en : zh);
    const config = () => vscode.workspace.getConfiguration('warcViewer', doc.uri);
    const view = panel.webview;
    const root = this.ctx.extensionUri;
    const test = this.ctx.extensionMode === vscode.ExtensionMode.Test;
    view.options = {
      enableScripts: true,
      enableCommandUris: false,
      localResourceRoots: [vscode.Uri.joinPath(root, 'dist'), vscode.Uri.joinPath(root, 'media')],
    };
    let worker: Worker | undefined,
      ready = false,
      disposed = false,
      dialog = false;
    let previewInfo: { no: number; mime: string } | undefined;
    let progress: ScanProgress | undefined;
    let analysis: AnalysisInfo | null | undefined;
    const sample = file === this.sample.fsPath;
    let associated: string | undefined = sample
      ? vscode.Uri.joinPath(root, 'samples', 'demo.analysis.jsonl').fsPath
      : undefined;
    let pendingAssociation: string | undefined;
    let customFields: FieldMap | undefined;
    const configuredFields = () => sanitizeFields(config().get<FieldMap>('analysisFields', {}));
    const send = (
      event: Event | { type: 'init'; file: string; pageSize: number; sample: boolean; fields: FieldMap },
    ) => {
      if (!disposed && ready) void view.postMessage(event);
    };
    const post = (task: Task) => worker?.postMessage(task);
    const report = (error: unknown, action = 'host') =>
      send({ type: 'error', action, message: errorText(error) });
    const attach = (path: string) => {
      const fields =
        customFields ??
        (sample && path === vscode.Uri.joinPath(root, 'samples', 'demo.analysis.jsonl').fsPath
          ? {}
          : configuredFields());
      pendingAssociation = path;
      post({ type: 'attach', file: path, fields });
    };
    const start = (rebuild: boolean) => {
      stopWorker(worker);
      progress = undefined;
      analysis = undefined;
      const opts: Options = {
        file,
        cacheDir: config().get('cacheIndex', true) ? this.cacheDir : undefined,
        previewBytes: clamp(config().get('previewKiB'), 16, 4096, 512) * 1024,
        rebuild,
      };
      const current = (worker = new Worker(join(this.ctx.extensionPath, 'dist', 'worker.js'), {
        workerData: opts,
        execArgv: [],
      }));
      let failed = false;
      current.on('message', (event: Event) => {
        if (disposed || worker !== current) return;
        if (event.type === 'progress') progress = event.progress;
        if (event.type === 'analysis') {
          analysis = event.info;
          if (
            analysis &&
            !analysis.loading &&
            pendingAssociation &&
            basename(pendingAssociation) === analysis.file
          ) {
            associated = pendingAssociation;
            pendingAssociation = undefined;
          }
        }
        if (event.type === 'error' && event.action === 'attach') pendingAssociation = undefined;
        if (event.type === 'detail')
          previewInfo = { no: event.preview.row.no, mime: event.preview.row.mime };
        if (event.type === 'done')
          void vscode.window.showInformationMessage(
            event.action === 'save'
              ? t('Record saved.', '记录已保存。')
              : t('Exported ' + event.count + ' rows.', '已导出 ' + event.count + ' 行。'),
          );
        send(event);
      });
      current.on('error', (e) => {
        if (worker === current) {
          failed = true;
          report(e, 'worker');
        }
      });
      current.on('exit', (code) => {
        if (worker === current && !disposed && !failed)
          report(
            t('Archive worker stopped. Rebuild the index.', '解析进程已停止，请重新建索引。') +
              ' (' +
              code +
              ')',
            'worker',
          );
      });
      if (associated) attach(associated);
    };
    async function choose<T>(fn: () => Thenable<T>) {
      if (dialog) return;
      dialog = true;
      try {
        return await fn();
      } finally {
        dialog = false;
      }
    }
    const receive = view.onDidReceiveMessage(async (m) => {
      if (disposed || !m || typeof m.type !== 'string') return;
      try {
        const no = clamp(m.no, 1, Number.MAX_SAFE_INTEGER, 0);
        switch (m.type) {
          case 'host-test':
            if (test) this.testEvents.fire(m);
            break;
          case 'ready':
            ready = true;
            send({
              type: 'init',
              file: basename(file),
              pageSize: clamp(config().get('pageSize'), 10, 250, 50),
              sample,
              fields: customFields ?? (sample ? {} : configuredFields()),
            });
            if (!worker) start(false);
            else {
              if (progress) send({ type: 'progress', progress });
              if (analysis !== undefined) send({ type: 'analysis', info: analysis });
            }
            break;
          case 'page':
            post({ type: 'page', request: sanitizeRequest(m.request) });
            break;
          case 'detail':
            if (no) post({ type: 'detail', no, seq: clamp(m.seq, 0, 1e12, 0) });
            break;
          case 'pause':
          case 'resume':
            post({ type: m.type });
            break;
          case 'rebuild':
            start(true);
            break;
          case 'attach': {
            const files = await choose(() =>
              vscode.window.showOpenDialog({
                title: t('Attach analysis JSONL', '关联分析结果 JSONL'),
                canSelectMany: false,
                filters: { JSONL: ['jsonl', 'ndjson', 'jsonl.gz', 'ndjson.gz', 'gz'] },
              }),
            );
            if (!disposed && files?.[0]) attach(local(files[0]));
            break;
          }
          case 'detach':
            associated = pendingAssociation = undefined;
            post({ type: 'detach' });
            break;
          case 'mapFields':
            customFields = sanitizeFields(m.fields);
            if (pendingAssociation || associated) attach((pendingAssociation || associated)!);
            break;
          case 'settings':
            await vscode.commands.executeCommand(
              'workbench.action.openSettings',
              '@ext:' + this.ctx.extension.id + ' warcViewer.analysisFields',
            );
            break;
          case 'copy':
            if (typeof m.text === 'string' && m.text.length <= 5 * 1024 * 1024) {
              await vscode.env.clipboard.writeText(m.text);
              void view.postMessage({ type: 'copied' });
            }
            break;
          case 'save':
          case 'export': {
            const isIndex = m.type === 'export';
            if (!isIndex && !no) return;
            const mode = m.mode === 'record' ? 'record' : 'payload';
            const mime = previewInfo?.no === no ? previewInfo.mime : '';
            const suffix = mime.includes('html')
              ? 'html'
              : mime.includes('json')
                ? 'json'
                : mime.includes('xml')
                  ? 'xml'
                  : mime.startsWith('text/')
                    ? 'txt'
                    : 'bin';
            const name = isIndex
              ? 'warc-index.jsonl'
              : 'record-' + no + (mode === 'record' ? '.warc' : '.' + suffix);
            const target = await choose(() =>
              vscode.window.showSaveDialog({
                defaultUri: sample ? undefined : vscode.Uri.joinPath(doc.uri, '..', name),
                title: isIndex
                  ? t('Export filtered index', '导出筛选后的索引')
                  : t('Save ' + name, '保存 ' + name),
                filters: isIndex
                  ? { JSONL: ['jsonl'] }
                  : mode === 'record'
                    ? { WARC: ['warc'] }
                    : {
                        Payload: [...new Set([suffix, 'bin', 'html', 'txt', 'json', 'xml'])],
                        'All files': ['*'],
                      },
              }),
            );
            if (!disposed && target) {
              const path = local(target);
              if (isIndex)
                post({
                  type: 'export',
                  file: path,
                  filters: sanitizeRequest({ filters: m.filters }).filters,
                });
              else post({ type: 'save', file: path, no, mode });
              void view.postMessage({ type: 'saving' });
            }
            break;
          }
        }
      } catch (e) {
        report(e);
      }
    });
    const close = () => {
      if (disposed) return;
      disposed = true;
      receive.dispose();
      stopWorker(worker);
      worker = undefined;
    };
    doc.disposables.push(panel.onDidDispose(close), new vscode.Disposable(close));
    view.html = webviewHtml(view, root, lang, test);
  }
}
export function activate(context: vscode.ExtensionContext) {
  const provider = new Provider(context);
  const open = async (uri?: vscode.Uri) => {
    if (!uri)
      uri = (
        await vscode.window.showOpenDialog({
          canSelectMany: false,
          title: 'WARC Viewer',
          filters: archiveFilters,
        })
      )?.[0];
    if (uri) await vscode.commands.executeCommand('vscode.openWith', uri, viewType, { preview: false });
  };
  context.subscriptions.push(
    provider.testEvents,
    vscode.window.registerCustomEditorProvider(viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.commands.registerCommand('warcViewer.open', open),
    vscode.commands.registerCommand('warcViewer.sample', () => open(provider.sample)),
    vscode.commands.registerCommand('warcViewer.clearCache', async () => {
      const { removed, busy } = pruneCache(provider.cacheDir, true);
      const zh = locale() === 'zh-CN';
      await vscode.window.showInformationMessage(
        zh
          ? '已移除 ' + removed + ' 个索引。' + (busy ? '请关闭使用中的归档后重试。' : '')
          : 'Removed ' +
              removed +
              ' saved indexes.' +
              (busy ? ' Close active archives and try again.' : ''),
      );
    }),
  );
  if (context.extensionMode === vscode.ExtensionMode.Test)
    return { rendered: provider.testEvents.event };
}
