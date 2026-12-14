import * as vscode from 'vscode';
import { Worker } from 'node:worker_threads';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';
import { ArchiveDocument, local, locale, stopWorker, webviewHtml } from './hostUtils';
import { clamp, errorText, sanitizeFields, type FieldMap } from './types';
import {
  cleanJsonRequest,
  type JsonEvent,
  type JsonOptions,
  type JsonProgress,
  type JsonTask,
} from './jsonTypes';

const viewType = 'warcViewer.jsonl';
export const isDataset = (uri: vscode.Uri) => /\.(?:jsonl|ndjson)(?:\.gz)?$/i.test(uri.path);
const datasetFilters = { JSONL: ['jsonl', 'ndjson', 'jsonl.gz', 'ndjson.gz', 'gz'] };
class JsonEditor implements vscode.CustomReadonlyEditorProvider<ArchiveDocument> {
  readonly sample: vscode.Uri;
  constructor(
    readonly ctx: vscode.ExtensionContext,
    readonly testEvents: vscode.EventEmitter<unknown>,
  ) {
    this.sample = vscode.Uri.joinPath(ctx.extensionUri, 'samples', 'demo.jsonl.gz');
  }
  openCustomDocument(uri: vscode.Uri) {
    local(uri);
    if (!isDataset(uri)) throw Error('Choose a .jsonl, .jsonl.gz, .ndjson or .ndjson.gz file.');
    return new ArchiveDocument(uri);
  }
  resolveCustomEditor(doc: ArchiveDocument, panel: vscode.WebviewPanel) {
    const lang = locale(doc.uri);
    const t = (en: string, zh: string) => (lang === 'en' ? en : zh);
    const root = this.ctx.extensionUri,
      file = local(doc.uri),
      view = panel.webview;
    const config = vscode.workspace.getConfiguration('warcViewer', doc.uri);
    const sample = file === this.sample.fsPath;
    const test = this.ctx.extensionMode === vscode.ExtensionMode.Test;
    view.options = {
      enableScripts: true,
      enableCommandUris: false,
      localResourceRoots: [vscode.Uri.joinPath(root, 'dist'), vscode.Uri.joinPath(root, 'media')],
    };
    let closed = false,
      busy = false;
    let worker: Worker | undefined, progress: JsonProgress | undefined;
    let fields = sample ? {} : sanitizeFields(config.get<FieldMap>('analysisFields', {}));
    const send = (
      event:
        | JsonEvent
        | { type: 'init'; file: string; sample: boolean; pageSize: number; fields: FieldMap }
        | { type: 'copied' | 'saving' | 'reset' },
    ) => {
      if (!closed) void view.postMessage(event);
    };
    const post = (task: JsonTask) => worker?.postMessage(task);
    const report = (e: unknown, action = 'host') =>
      send({ type: 'error', action, message: errorText(e) });
    const start = () => {
      stopWorker(worker);
      progress = undefined;
      const opts: JsonOptions = {
        file,
        fields,
        previewBytes: clamp(config.get('previewKiB'), 16, 4096, 512) * 1024,
      };
      const current = (worker = new Worker(join(this.ctx.extensionPath, 'dist', 'jsonWorker.js'), {
        workerData: opts,
        execArgv: [],
      }));
      let failed = false;
      current.on('message', (e: JsonEvent) => {
        if (closed || current !== worker) return;
        if (e.type === 'progress') progress = e.progress;
        if (
          e.type === 'done' ||
          e.type === 'cancelled' ||
          (e.type === 'error' && (e.action === 'export' || e.action === 'save'))
        )
          busy = false;
        if (e.type === 'done')
          void vscode.window.showInformationMessage(
            e.action === 'export'
              ? t('Exported ' + e.count + ' JSONL rows.', '已导出 ' + e.count + ' 条 JSONL 记录。')
              : t('JSON record saved.', '已保存 JSON 记录。'),
          );
        send(e);
      });
      current.on('error', (e) => {
        if (current !== worker || closed) return;
        busy = false;
        failed = true;
        report(e, 'worker');
      });
      current.on('exit', (code) => {
        if (current === worker && !closed && !failed) {
          busy = false;
          report(
            t('JSONL worker stopped. Rebuild the index.', 'JSONL 解析进程停止，请重新建索引。') +
              ' (' +
              code +
              ')',
            'worker',
          );
        }
      });
    };
    const receive = view.onDidReceiveMessage(async (m) => {
      if (closed || !m || typeof m.type !== 'string') return;
      try {
        const no = clamp(m.no, 1, Number.MAX_SAFE_INTEGER, 0);
        switch (m.type) {
          case 'ready':
            send({
              type: 'init',
              file: basename(file),
              pageSize: clamp(config.get('pageSize'), 10, 250, 50),
              sample,
              fields,
            });
            if (!worker) start();
            else if (progress) send({ type: 'progress', progress });
            break;
          case 'page':
            post({ type: 'page', request: cleanJsonRequest(m.request) });
            break;
          case 'detail':
            if (no)
              post({
                type: 'detail',
                no,
                seq: clamp(m.seq, 0, 1e12, 0),
                textKey: typeof m.textKey === 'string' ? m.textKey.slice(0, 1024) : '',
              });
            break;
          case 'pause':
          case 'resume':
          case 'cancelExport':
            post({ type: m.type });
            break;
          case 'mapFields':
          case 'rebuild':
            if (busy) break;
            if (m.type === 'mapFields') fields = sanitizeFields(m.fields);
            send({ type: 'reset' });
            start();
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
              send({ type: 'copied' });
            }
            break;
          case 'host-test':
            if (test) this.testEvents.fire(m);
            break;
          case 'save':
          case 'export': {
            if (busy) break;
            const all = m.type === 'export';
            if (!all && !no) break;
            const gzip = all && m.gzip === true;
            const name = all
              ? basename(file).replace(/\.(?:jsonl|ndjson)(?:\.gz)?$/i, '') +
                '.filtered.jsonl' +
                (gzip ? '.gz' : '')
              : 'record-' + no + '.json';
            busy = true;
            const base = sample
              ? (vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(homedir()))
              : vscode.Uri.joinPath(doc.uri, '..');
            const uri = await vscode.window.showSaveDialog({
              title: all
                ? t('Export matching JSONL rows', '导出匹配的 JSONL 记录')
                : t('Save full JSON record', '保存完整 JSON 记录'),
              defaultUri: base ? vscode.Uri.joinPath(base, name) : undefined,
              filters: all
                ? gzip
                  ? { 'JSONL.GZ': ['gz'] }
                  : { JSONL: ['jsonl', 'ndjson'] }
                : { JSON: ['json'] },
            });
            if (closed) return;
            if (!uri) {
              busy = false;
              send({ type: 'cancelled' });
              return;
            }
            const path = local(uri);
            if (all && gzip !== /\.gz$/i.test(path))
              throw Error(
                t('Use the selected format’s file extension.', '请使用所选导出格式对应的文件后缀。'),
              );
            send({ type: 'saving' });
            if (all)
              post({
                type: 'export',
                file: path,
                filters: cleanJsonRequest({ filters: m.filters }).filters,
              });
            else post({ type: 'save', file: path, no });
            break;
          }
        }
      } catch (e) {
        if (m.type === 'save' || m.type === 'export') busy = false;
        report(e, m.type);
      }
    });
    const close = () => {
      if (closed) return;
      closed = true;
      receive.dispose();
      stopWorker(worker);
      worker = undefined;
    };
    doc.disposables.push(panel.onDidDispose(close), new vscode.Disposable(close));
    view.html = webviewHtml(view, root, lang, test, 'jsonViewer.js');
  }
}
export function registerJsonViewer(ctx: vscode.ExtensionContext, events: vscode.EventEmitter<unknown>) {
  const provider = new JsonEditor(ctx, events);
  const open = async (uri?: vscode.Uri) => {
    if (!uri)
      uri = (
        await vscode.window.showOpenDialog({
          canSelectMany: false,
          title: locale() === 'zh-CN' ? '打开 JSONL 数据集' : 'Open JSONL Dataset',
          filters: datasetFilters,
        })
      )?.[0];
    if (!uri) return;
    if (!isDataset(uri)) {
      void vscode.window.showWarningMessage(
        locale(uri) === 'zh-CN'
          ? '请选择 .jsonl、.ndjson 或对应的 .gz 文件。'
          : 'Choose a .jsonl, .ndjson, .jsonl.gz or .ndjson.gz file.',
      );
      return;
    }
    await vscode.commands.executeCommand('vscode.openWith', uri, viewType, { preview: false });
  };
  ctx.subscriptions.push(
    vscode.window.registerCustomEditorProvider(viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.commands.registerCommand('warcViewer.openJsonl', open),
    vscode.commands.registerCommand('warcViewer.sampleJsonl', () => open(provider.sample)),
  );
  return open;
}
