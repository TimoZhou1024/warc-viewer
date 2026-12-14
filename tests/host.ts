import * as vscode from 'vscode';
import { writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { join } from 'node:path';
interface Rendered {
  dataset?: boolean;
  valid?: boolean;
  fields?: number;
  line?: number;
  panes: number;
  rows: number;
  matched: boolean;
  hasSource: boolean;
  styled: boolean;
}
export async function run() {
  const ext = vscode.extensions.getExtension<{ rendered: vscode.Event<Rendered> }>(
    process.env.WARC_TEST_ID!,
  );
  assert.ok(ext, 'Extension was not discovered');
  const api = await ext.activate();
  const reports: Rendered[] = [];
  async function expectRender(command: () => Thenable<unknown>, matched: boolean | 'jsonl') {
    let timer: ReturnType<typeof setTimeout>;
    let subscription: vscode.Disposable;
    const ready = new Promise<Rendered>((yes, no) => {
      timer = setTimeout(
        () => no(new Error('Timed out waiting for the editor. ' + JSON.stringify(reports))),
        23000,
      );
      subscription = api.rendered((value) => {
        reports.push(value);
        if (matched === 'jsonl' ? value.dataset : value.matched === matched) yes(value);
      });
    });
    try {
      await command();
      const drawn = await ready;
      assert.equal(drawn.hasSource, true);
      assert.equal(drawn.styled, true);
      assert.ok(drawn.rows > 0);
      if (matched === 'jsonl') {
        assert.ok(drawn.valid);
        assert.equal(drawn.line, 1);
        assert.ok((drawn.fields ?? 0) > 0);
      } else assert.equal(drawn.panes, matched ? 3 : 2);
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
      assert.ok(tab?.input instanceof vscode.TabInputCustom);
      assert.equal(tab.input.viewType, matched === 'jsonl' ? 'warcViewer.jsonl' : 'warcViewer.archive');
    } finally {
      clearTimeout(timer!);
      subscription!.dispose();
    }
  }
  await expectRender(() => vscode.commands.executeCommand('warcViewer.sample'), true);
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  const dir = join(process.env.WARC_TEST_OUTPUT!, '..');
  const file = join(dir, 'trial.warc.gz');
  const sample = await vscode.workspace.fs.readFile(
    vscode.Uri.joinPath(ext.extensionUri, 'samples', 'demo.warc.gz'),
  );
  writeFileSync(file, sample);
  await expectRender(() => vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file)), false);
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  await expectRender(() => vscode.commands.executeCommand('warcViewer.sampleJsonl'), 'jsonl');
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  const dataset = await vscode.workspace.fs.readFile(
    vscode.Uri.joinPath(ext.extensionUri, 'samples', 'demo.jsonl.gz'),
  );
  for (const suffix of ['.jsonl', '.ndjson', '.jsonl.gz', '.ndjson.gz']) {
    const testFile = vscode.Uri.file(join(dir, 'trial' + suffix));
    writeFileSync(testFile.fsPath, suffix.endsWith('.gz') ? dataset : gunzipSync(dataset));
    if (suffix === '.jsonl') {
      await vscode.commands.executeCommand('vscode.open', testFile);
      const active = vscode.window.tabGroups.activeTabGroup.activeTab;
      assert.ok(
        !(
          active?.input instanceof vscode.TabInputCustom && active.input.viewType === 'warcViewer.jsonl'
        ),
        'JSONL must remain opt-in',
      );
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    }
    await expectRender(() => vscode.commands.executeCommand('warcViewer.openJsonl', testFile), 'jsonl');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    if (suffix === '.jsonl.gz') {
      // This only runs in the isolated user-data directory created by scripts/host.mjs.
      const config = vscode.workspace.getConfiguration('workbench');
      const before = config.inspect<Record<string, string>>('editorAssociations')?.globalValue;
      try {
        await config.update(
          'editorAssociations',
          { ...before, '*.jsonl.gz': 'warcViewer.jsonl' },
          vscode.ConfigurationTarget.Global,
        );
        await expectRender(() => vscode.commands.executeCommand('vscode.open', testFile), 'jsonl');
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      } finally {
        await config.update('editorAssociations', before, vscode.ConfigurationTarget.Global);
      }
    }
  }
  writeFileSync(
    process.env.WARC_TEST_OUTPUT!,
    JSON.stringify(
      { version: vscode.version, node: process.versions.node, extension: ext.id, reports },
      null,
      2,
    ),
  );
}
