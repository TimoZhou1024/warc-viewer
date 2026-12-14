import type { Preview } from './types';
import { t, el, btn, press, blank, icon, num, sourceView, reader, label } from './ui';
import { lineDiff } from './diff';

export type Tab = 'compare' | 'payload' | 'warc' | 'http';
export interface Preferences {
  tab: Tab;
  wrap: boolean;
  sync: boolean;
  middle: boolean;
  diff: boolean;
  rendered: boolean;
}
export const defaults: Preferences = {
  tab: 'compare',
  wrap: true,
  sync: false,
  middle: true,
  diff: true,
  rendered: false,
};
type Commands = {
  copy: (value: string) => void;
  save: (mode: 'record' | 'payload', no: number) => void;
  attach: () => void;
  toggle: () => void;
  persist: () => void;
  expanded: () => boolean;
};
export class Inspector {
  readonly root = el('section', 'inspector');
  readonly toolbar = el('div', 'detail-tools');
  readonly content = el('div', 'detail-body');
  private current?: Preview;
  private attached = false;
  private scrolling: HTMLElement[] = [];
  private activeScroll?: HTMLElement;
  private positions = new Map<string, number>();
  private menu = el('div', 'menu');
  constructor(
    readonly prefs: Preferences,
    readonly actions: Commands,
  ) {
    label(this.root, t('details'));
    this.root.append(this.toolbar, this.content);
    this.content.append(blank(t('choose')));
    document.addEventListener('pointerdown', (e) => {
      if (!this.menu.parentElement?.contains(e.target as Node)) this.menu.hidden = true;
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.menu.hidden = true;
    });
  }
  reset(message: string) {
    this.current = undefined;
    this.toolbar.replaceChildren();
    this.content.replaceChildren(blank(message));
    this.positions.clear();
    this.scrolling = [];
  }
  display(data: Preview, linked: boolean) {
    if (data.row.no !== this.current?.row.no) this.positions.clear();
    this.current = data;
    this.attached = linked;
    this.render();
  }
  update() {
    if (this.current) this.render(true);
  }
  private rerender() {
    this.actions.persist();
    this.render(true);
  }
  private toggle(key: keyof Omit<Preferences, 'tab'>) {
    this.prefs[key] = !this.prefs[key];
    this.rerender();
  }
  private copyButton(getContents: () => string) {
    return btn(t('copy'), () => this.actions.copy(getContents()), 'copy');
  }
  private attachScroll(node: HTMLElement, key: string) {
    node.dataset.key = key;
    this.scrolling.push(node);
    node.addEventListener('scroll', () => {
      if (!this.prefs.sync || (this.activeScroll && this.activeScroll !== node)) return;
      const available = node.scrollHeight - node.clientHeight;
      if (available < 1) return;
      this.activeScroll = node;
      const ratio = node.scrollTop / available;
      for (const target of this.scrolling)
        if (target !== node) target.scrollTop = ratio * (target.scrollHeight - target.clientHeight);
      requestAnimationFrame(() => {
        this.activeScroll = undefined;
      });
    });
  }
  private render(keep = false) {
    if (!this.current) return;
    if (keep)
      for (const scroller of this.scrolling)
        this.positions.set(scroller.dataset.key!, scroller.scrollTop);
    const { row, http, warc, payload, analysis, encoding, warning, clipped, binary } = this.current;
    const p = this.prefs;
    this.activeScroll = undefined;
    this.scrolling = [];
    this.toolbar.replaceChildren();
    this.content.replaceChildren();
    this.root.classList.toggle('nowrap', !p.wrap);
    const tabs = el('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    label(tabs, t('details'));
    for (const key of ['compare', 'payload', 'warc', 'http'] as const) {
      const tab = btn(
        t(key),
        () => {
          p.tab = key;
          this.rerender();
        },
        undefined,
        false,
        'tab',
      );
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(p.tab === key));
      tab.classList.toggle('active', p.tab === key);
      tabs.append(tab);
    }
    this.toolbar.append(tabs);
    const tools = el('div', 'actions');
    if (p.tab === 'compare') {
      if (analysis) {
        const middle = press(
          btn(t('middle'), () => this.toggle('middle'), 'columns'),
          p.middle,
        );
        const diff = press(
          btn(t('changes'), () => this.toggle('diff'), 'diff', true, 'control'),
          p.diff,
        );
        diff.disabled = !p.middle || analysis.apo === null || analysis.clean === null;
        diff.title = t('diffTip');
        tools.append(middle, diff);
      }
      tools.append(
        press(
          btn(t('sync'), () => this.toggle('sync'), 'sync', true, 'control'),
          p.sync,
        ),
      );
    }
    tools.append(
      press(
        btn(t('wrap'), () => this.toggle('wrap'), 'wrap'),
        p.wrap,
      ),
    );
    const copy = btn(t('copyUrl'), () => this.actions.copy(row.url), 'link');
    copy.disabled = !row.url;
    tools.append(copy);
    const dropdown = el('div', 'dropdown');
    this.menu = el('div', 'menu');
    this.menu.hidden = true;
    const save = btn(
      t('save'),
      () => {
        this.menu.hidden = !this.menu.hidden;
      },
      'download',
    );
    const choose = (mode: 'record' | 'payload') => {
      this.menu.hidden = true;
      this.actions.save(mode, row.no);
    };
    this.menu.append(
      btn(t('saveBody'), () => choose('payload'), 'doc', true),
      btn(t('saveRecord'), () => choose('record'), 'logo', true),
    );
    dropdown.append(save, this.menu);
    tools.append(
      dropdown,
      btn(
        t(this.actions.expanded() ? 'minimize' : 'maximize'),
        this.actions.toggle,
        this.actions.expanded() ? 'collapse' : 'expand',
      ),
    );
    this.toolbar.append(tools);
    if (this.actions.expanded()) {
      const title = el('div', 'full-url');
      title.append(el('b', 'mono', '#' + row.no), el('span', '', row.url || row.rid));
      this.content.append(title);
    }
    if (clipped || warning || row.truncated || analysis?.clipped) {
      const alerts = [
        row.truncated ? t('truncated') + ' · ' + row.truncated : '',
        warning,
        clipped ? t('clipped') : '',
        analysis?.clipped ? t('analysisClipped') : '',
      ].filter(Boolean);
      const warn = el('div', 'notice');
      warn.append(icon('warning'), el('span', '', alerts.join('  ·  ')));
      warn.title = alerts.join('\n');
      this.content.append(warn);
    }
    const html =
      !binary && (/html/i.test(row.mime) || /^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(payload));
    const makeSource = () => {
      const rendered = html && p.rendered && p.tab === 'compare' && this.attached;
      const panel = this.pane('source', '', rendered ? 'reader' : 'code');
      if (html && this.attached && p.tab === 'compare') {
        const segment = el('div', 'segment');
        const setReader = (on: boolean) => {
          p.rendered = on;
          this.rerender();
        };
        const read = press(
          btn(t('reader'), () => setReader(true)),
          rendered,
        );
        read.title = t('offline');
        segment.append(
          press(
            btn('HTML', () => setReader(false)),
            !rendered,
          ),
          read,
        );
        panel.head.append(segment);
      } else panel.head.append(el('b', 'pane-name', binary ? t('binary') : html ? 'HTML' : t('raw')));
      const extra = el('span', 'pane-note mono', encoding.toUpperCase());
      extra.title = row.mime;
      panel.head.append(
        extra,
        this.copyButton(() => (rendered ? panel.scroll.innerText : payload)),
      );
      panel.scroll.append(
        !payload ? blank(t('noPayload')) : rendered ? reader(payload) : sourceView(payload, html),
      );
      return panel.pane;
    };
    const grid = el('div', 'panes');
    if (p.tab === 'warc' || p.tab === 'http') {
      const text = p.tab === 'warc' ? warc : http;
      const panel = this.pane(p.tab, t(p.tab), 'doc');
      panel.head.append(
        el('span', 'pane-note mono', '#' + num(row.no)),
        this.copyButton(() => text),
      );
      const pre = el('pre', 'headers');
      for (const [i, line] of text.split(/\r?\n/).entries()) {
        const colon = line.indexOf(':');
        if (!i || colon < 0) pre.append(el('span', 'first-line', line));
        else pre.append(el('span', 'field-name', line.slice(0, colon + 1)), line.slice(colon + 1));
        pre.append('\n');
      }
      panel.scroll.append(text ? pre : blank(t('noHTTP')));
      grid.append(panel.pane);
    } else if (p.tab === 'payload') {
      grid.append(makeSource());
    } else if (analysis) {
      const stats = el('div', 'metrics');
      const metric = (name: string, v: string, cls = '') => {
        const item = el('span', 'metric ' + cls);
        item.append(el('span', '', name), el('b', '', v || '—'));
        item.title = name + ' · ' + (v || '—');
        stats.append(item);
      };
      metric(t('quality'), analysis.quality, 'quality');
      metric(t('dup'), analysis.duplicate);
      metric(
        t('tokens'),
        /^\d{1,12}$/.test(analysis.tokens) ? num(Number(analysis.tokens)) : analysis.tokens,
      );
      metric(
        t('reason'),
        analysis.reason.replace(/\n/g, ' · '),
        'reason' + (analysis.reason ? ' flagged' : ''),
      );
      const match = el('span', 'match mono', analysis.match + ' · L' + num(analysis.line));
      match.title = t('atLine') + ' ' + analysis.line + ' · ' + t('why');
      stats.append(match);
      this.content.append(stats);
      const showChanges = p.middle && p.diff && analysis.apo != null && analysis.clean != null;
      const diff = showChanges ? lineDiff(analysis.apo!, analysis.clean!) : undefined;
      grid.append(makeSource());
      for (const key of (p.middle ? ['apo', 'clean'] : ['clean']) as ('apo' | 'clean')[]) {
        const value = analysis[key];
        const panel = this.pane(key, t(key), key === 'apo' ? 'doc' : 'check');
        const marks = key === 'apo' ? diff?.removed : diff?.added;
        const note = el('span', 'pane-note');
        if (showChanges && !diff) note.append(el('span', '', t('largeDiff')));
        else if (marks?.size)
          note.append(
            el('span', key === 'apo' ? 'minus' : 'plus', (key === 'apo' ? '−' : '+') + marks.size),
          );
        panel.head.append(
          note,
          this.copyButton(() => value ?? ''),
        );
        if (value == null || !value)
          panel.scroll.append(blank(t(value == null ? 'notProvided' : 'emptyText')));
        else {
          const text = el('div', 'prose');
          if (marks?.size) {
            const lines = value.split(/\r?\n/);
            for (const [i, line] of lines.entries()) {
              if (marks.has(i)) text.append(el('mark', key === 'apo' ? 'removed' : 'added', line));
              else text.append(line);
              if (i + 1 < lines.length) text.append('\n');
            }
          } else text.textContent = value;
          panel.scroll.append(text);
        }
        grid.append(panel.pane);
      }
    } else {
      grid.append(makeSource());
      if (!this.attached && html) {
        const panel = this.pane('reader', t('reader'), 'reader');
        panel.head.title = t('offline');
        panel.head.append(
          el('span', 'pane-note'),
          this.copyButton(() => panel.scroll.innerText),
        );
        panel.scroll.append(reader(payload));
        grid.append(panel.pane);
      }
      if (this.attached || !html) {
        const panel = this.pane('analysis', t('result'), 'link');
        const empty = blank(
          t(this.attached ? 'noMatch' : 'noSaved'),
          'link',
          t(this.attached ? 'noMatchHelp' : 'attachHelp'),
        );
        empty.append(
          btn(t(this.attached ? 'replace' : 'open'), this.actions.attach, 'open', true, 'primary'),
        );
        panel.scroll.append(empty);
        grid.append(panel.pane);
      }
    }
    grid.classList.toggle('multi', grid.childElementCount > 1);
    this.content.append(grid);
    for (const scroller of this.scrolling)
      scroller.scrollTop = this.positions.get(scroller.dataset.key!) ?? 0;
  }
  private pane(key: string, title: string, ico: 'code' | 'doc' | 'reader' | 'check' | 'link') {
    const pane = el('section', 'pane pane-' + key);
    const head = el('div', 'pane-head');
    head.append(icon(ico));
    if (title) head.append(el('b', 'pane-name', title));
    const scroll = el('div', 'scroll');
    scroll.tabIndex = 0;
    label(scroll, title || t('source'));
    this.attachScroll(scroll, key);
    pane.append(head, scroll);
    return { pane, head, scroll };
  }
}
