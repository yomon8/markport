import { createVimKeys, vimBlocked } from './vimNavigation';
import { matchesShortcut } from './shortcuts';
import { setIcon } from './icons';
export type Node = { name: string; path: string; type: 'directory' | 'file' };
export type Page = { entries: Node[]; offset: number; nextOffset: number | null; revision: string; root: string; readme?: string };
type Directory = { pages: Map<number, Node[]>; next: Map<number, number | null>; revision: string };
type SearchMatch = { path: string; rank: number; positions: number[]; ignored: boolean };
type SearchState = 'idle' | 'loading' | 'ready' | 'error';
const searchResultLimit = 100;
const ignoredPenalty = 1000;

const icons = {
  directory: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4h5l1.4 1.5h6.6v7.8H1.5z" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  markdown: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5h7l3 3v10H3zM10 1.5v3h3" fill="none" stroke="currentColor"/><path d="M5 8h6M5 10h5M5 12h4" stroke="currentColor"/></svg>',
  code: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5.5 4-4 4 4 4m5-8 4 4-4 4M9 2 7 14" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  image: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2" width="13" height="12" rx="1" fill="none" stroke="currentColor"/><circle cx="5" cy="5" r="1"/><path d="m2 12 4-4 2 2 2-2 4 4" fill="none" stroke="currentColor"/></svg>',
  pdf: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5h7l3 3v10H3zM10 1.5v3h3" fill="none" stroke="currentColor"/><path d="M5 8h6M5 10h5M5 12h4" fill="none" stroke="currentColor"/></svg>',
  other: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5h7l3 3v10H3zM10 1.5v3h3" fill="none" stroke="currentColor"/></svg>',
};
const storageKey = 'markport-open-folders-v2';
const collapsedSelectionKey = 'markport-collapsed-selection';
function savedFolders(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(storageKey) ?? '[]') as string[]); } catch { return new Set(); }
}
const opened = savedFolders();
const nameCollator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
function compareNames(a: string, b: string): number {
  const natural = nameCollator.compare(a, b);
  return natural || (a < b ? -1 : a > b ? 1 : 0);
}
type FileKind = 'markdown' | 'image' | 'pdf' | 'code' | 'other';
function fileKind(name: string): FileKind {
  if (/\.(md|markdown)$/i.test(name)) return 'markdown';
  if (/\.(png|jpe?g|gif|webp|svg)$/i.test(name)) return 'image';
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (/\.(py|go|[cm]?js|tsx?|rs|java|sh|css|html?|json|ya?ml)$/i.test(name)) return 'code';
  return 'other';
}
function icon(name: string, directory = false): string {
  return directory ? icons.directory : icons[fileKind(name)];
}
function score(path: string, query: string, ignored = false): { rank: number; positions: number[] } | null {
  const target = path.toLocaleLowerCase();
  const filenameStart = path.lastIndexOf('/') + 1;
  const find = (start: number): number[] | null => {
    const positions: number[] = []; let position = start;
    for (const char of query) {
      const found = target.indexOf(char, position);
      if (found < 0) return null;
      positions.push(found); position = found + 1;
    }
    return positions;
  };
  const filename = find(filenameStart);
  const positions = filename ?? find(0);
  if (!positions) return null;
  let points = filename ? 30 : 0;
  for (let index = 0; index < positions.length; index++) {
    const found = positions[index];
    points += index && found === positions[index - 1] + 1 ? 5 : 1;
    if (found === filenameStart || found === 0 || '/-_.'.includes(target[found - 1])) points += 6;
  }
  if (positions.at(-1)! - positions[0] + 1 === query.length) points += 15;
  return { rank: points - path.length / 100 - (ignored ? ignoredPenalty : 0), positions };
}
function better(a: SearchMatch, b: SearchMatch): boolean {
  return a.rank > b.rank || (a.rank === b.rank && compareNames(a.path, b.path) < 0);
}
export function searchMatches(paths: string[], query: string, ignoredPaths: ReadonlySet<string> = new Set()): { matches: SearchMatch[]; count: number } {
  const heap: SearchMatch[] = []; let count = 0;
  const siftUp = (start: number): void => {
    let child = start;
    while (child > 0) {
      const parent = Math.floor((child - 1) / 2);
      if (!better(heap[parent], heap[child])) break;
      [heap[parent], heap[child]] = [heap[child], heap[parent]]; child = parent;
    }
  };
  const siftDown = (): void => {
    let parent = 0;
    for (;;) {
      const left = parent * 2 + 1; if (left >= heap.length) break;
      const right = left + 1;
      const child = right < heap.length && better(heap[left], heap[right]) ? right : left;
      if (!better(heap[parent], heap[child])) break;
      [heap[parent], heap[child]] = [heap[child], heap[parent]]; parent = child;
    }
  };
  for (const path of paths) {
    const ignored = ignoredPaths.has(path);
    const result = score(path, query, ignored); if (!result) continue;
    count++;
    const candidate = { path, ...result, ignored };
    if (heap.length < searchResultLimit) { heap.push(candidate); siftUp(heap.length - 1); }
    else if (better(candidate, heap[0])) { heap[0] = candidate; siftDown(); }
  }
  return { matches: heap.sort((a, b) => better(a, b) ? -1 : better(b, a) ? 1 : 0), count };
}
function highlighted(label: string, positions: number[], offset: number): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const inside = positions.map((position) => position - offset).filter((found) => found >= 0 && found < label.length);
  let index = 0;
  for (let at = 0; at < inside.length;) {
    let end = at;
    while (end + 1 < inside.length && inside[end + 1] === inside[end] + 1) end++;
    fragment.append(document.createTextNode(label.slice(index, inside[at])));
    const mark = document.createElement('mark'); mark.textContent = label.slice(inside[at], inside[end] + 1); fragment.append(mark);
    index = inside[end] + 1; at = end + 1;
  }
  fragment.append(document.createTextNode(label.slice(index)));
  return fragment;
}
function fileLink(node: Node, selected: string, positions?: number[], line?: number, ignored = false, recentlyUpdated = false): DocumentFragment {
  const row = document.createDocumentFragment();
  const link = document.createElement('a');
  link.dataset.nodePath = node.path;
  link.href = `/?path=${encodeURIComponent(node.path)}`;
  const destination = line ? `${node.path}:${line}` : node.path;
  if (line) {
    if (/\.(md|markdown|html|htm)$/i.test(node.path)) link.href += '&source=1';
    link.href += `#L${line}`;
  }
  link.title = ignored ? `${destination} (ignored by Git)` : destination;
  link.setAttribute('aria-label', positions ? destination : node.name);
  if (ignored) link.dataset.ignored = 'true';
  if (recentlyUpdated) link.dataset.recentlyUpdated = 'true';
  link.className = `file file-${fileKind(node.name)}`;
  link.innerHTML = icon(node.name);
  const label = document.createElement('span'); label.className = 'node-label';
  const start = node.path.lastIndexOf('/') + 1;
  const extension = node.name.lastIndexOf('.');
  const boundary = extension > 0 ? extension : node.name.length;
  const name = document.createElement('span'); name.className = 'node-file-name';
  const stem = document.createElement('span'); stem.className = 'node-stem';
  stem.append(highlighted(node.name.slice(0, boundary), positions ?? [], start));
  const suffix = document.createElement('span'); suffix.className = 'node-suffix';
  suffix.append(highlighted(node.name.slice(boundary), positions ?? [], start + boundary));
  if (line) suffix.append(document.createTextNode(`:${line}`));
  name.append(stem, suffix); label.append(name);
  if (positions) {
    if (start) {
      const parent = document.createElement('span'); parent.className = 'node-parent-path'; parent.append(highlighted(node.path.slice(0, start - 1), positions, 0)); label.append(parent);
    }
  }
  link.append(label);
  if (node.path === selected) link.setAttribute('aria-current', 'page');
  const right = document.createElement('button'); right.type = 'button'; right.className = 'open-right'; right.dataset.rightPath = node.path;
  if (line) right.dataset.rightLine = String(line);
  right.title = `Open ${destination} on right`; right.setAttribute('aria-label', `Open ${destination} on right`); setIcon(right, 'panelRight');
  row.append(link, right); return row;
}
export class TreeView {
  private directories = new Map<string, Directory>();
  private readme = '';
  private loading = new Set<string>();
  private searchPaths: string[] = [];
  private ignoredPaths: ReadonlySet<string> = new Set();
  private searchState: SearchState = 'idle';
  private focusKey = '';
  private pendingPage: { path: string; offset: number; key: string } | null = null;
  keyboardOpening = false;
  private currentSelection: string;
  private collapsedSelection: string | null;
  private recentUpdates = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(private tree: HTMLElement, private search: HTMLInputElement, private count: HTMLElement, private collapseButton: HTMLButtonElement, private selected: () => string,
    private onOpen: (path: string) => void, private onPage: (path: string, offset: number) => void,
    private onSearch: (query: string) => void) {
    this.currentSelection = selected();
    try { this.collapsedSelection = sessionStorage.getItem(collapsedSelectionKey); } catch { this.collapsedSelection = null; }
    if (this.collapsedSelection !== this.currentSelection) this.clearCollapsedSelection();
    collapseButton.addEventListener('click', () => this.collapseAll());
    tree.addEventListener('focusin', (event) => {
      const row = this.rowFor(event.target);
      if (row) { this.focusKey = this.key(row); this.updateTabStops(row); }
    });
    tree.addEventListener('click', (event) => {
      const row = this.rowFor(event.target);
      if (!row) return;
      this.focusKey = this.key(row); this.updateTabStops(row);
      if (row.matches('button[data-dir]')) {
        this.pendingPage = { path: row.dataset.dir!, offset: Number(row.dataset.offset), key: this.key(row) };
        this.onPage(row.dataset.dir!, Number(row.dataset.offset));
      } else if (row.matches('summary')) {
        event.preventDefault(); this.toggleFolder(row);
      }
    }, true);
    search.addEventListener('input', () => { this.render(); this.onSearch(search.value.trim()); });
    search.addEventListener('keydown', (event) => {
      if (matchesShortcut(event, 'treeClear') && search.value) {
        event.preventDefault(); event.stopPropagation(); this.clearSearch(); return;
      }
      const rows = this.rows();
      if (matchesShortcut(event, 'treeNext') || matchesShortcut(event, 'treePrevious')) {
        event.preventDefault(); event.stopPropagation();
        this.focusRow(matchesShortcut(event, 'treeNext') ? rows[0] : rows.at(-1));
      } else if (matchesShortcut(event, 'treeOpen') && rows[0]) {
        event.preventDefault(); event.stopPropagation(); this.focusRow(rows[0]); this.activate(rows[0]);
      }
    });
    const vimKeys = createVimKeys();
    tree.addEventListener('focusin', vimKeys.reset);
    tree.addEventListener('focusout', vimKeys.reset);
    window.addEventListener('blur', vimKeys.reset);
    tree.addEventListener('keydown', (event) => {
      if (vimBlocked()) { vimKeys.reset(); return; }
      const action = vimKeys.read(event);
      if (action === 'pending') { event.preventDefault(); event.stopPropagation(); return; }
      const vimMatches = (id: Parameters<typeof matchesShortcut>[1]): boolean => {
        const aliases = { treeNext: 'down', treePrevious: 'up', treeExpand: 'right', treeCollapse: 'left', treeFirst: 'first', treeLast: 'last' };
        return matchesShortcut(event, id) || aliases[id as keyof typeof aliases] === action && action !== undefined;
      };
      if (vimMatches('treeClear') && search.value) {
        event.preventDefault(); event.stopPropagation(); this.clearSearch(); return;
      }
      const rows = this.rows(); const row = this.rowFor(event.target);
      if (!row) return;
      const index = rows.indexOf(row);
      let next: HTMLElement | undefined;
      if (vimMatches('treeNext')) next = rows[Math.min(rows.length - 1, index + 1)];
      else if (vimMatches('treePrevious')) next = rows[Math.max(0, index - 1)];
      else if (vimMatches('treeFirst')) next = rows[0];
      else if (vimMatches('treeLast')) next = rows.at(-1);
      else if (vimMatches('treeExpand')) {
        if (row.matches('summary')) {
          const details = row.parentElement as HTMLDetailsElement;
          if (!details.open) this.toggleFolder(row);
          else next = rows[index + 1] && details.contains(rows[index + 1]) ? rows[index + 1] : undefined;
        }
      } else if (vimMatches('treeCollapse')) {
        if (row.localName === 'summary' && (row.parentElement as HTMLDetailsElement).open) this.toggleFolder(row);
        else {
          const parent = row.localName === 'summary' ? row.parentElement?.parentElement : row.parentElement;
          next = parent?.closest('details')?.querySelector<HTMLElement>(':scope > summary') ?? undefined;
        }
      } else if (vimMatches('treeOpen')) {
        const target = event.target instanceof HTMLElement && event.target.matches('.open-right') ? event.target : row;
        this.activate(target);
      } else return;
      event.preventDefault(); event.stopPropagation();
      if (next) this.focusRow(next);
    });
  }
  private rows(): HTMLElement[] {
    return [...this.tree.querySelectorAll<HTMLElement>('summary, a[data-node-path], button[data-dir]')];
  }
  private rowFor(target: EventTarget | null): HTMLElement | undefined {
    if (!(target instanceof Element)) return undefined;
    const control = target.closest<HTMLElement>('summary, a[data-node-path], button[data-dir], .open-right');
    if (!control || !this.tree.contains(control)) return undefined;
    return control?.matches('.open-right') ? control.previousElementSibling as HTMLElement : control ?? undefined;
  }
  private key(row: HTMLElement): string {
    return JSON.stringify([row.tagName, row.dataset.nodePath ?? row.parentElement?.dataset.path ?? row.dataset.dir, row.dataset.offset]);
  }
  private path(row: HTMLElement): string { return row.dataset.nodePath ?? row.parentElement?.dataset.path ?? row.dataset.dir ?? ''; }
  private updateTabStops(current: HTMLElement | undefined): void {
    for (const row of this.rows()) {
      row.tabIndex = row === current ? 0 : -1;
      const right = row.nextElementSibling;
      if (right instanceof HTMLButtonElement && right.matches('.open-right')) right.tabIndex = row === current ? 0 : -1;
    }
  }
  private focusRow(row: HTMLElement | undefined): void {
    if (!row) return;
    this.focusKey = this.key(row); this.updateTabStops(row);
    row.focus({ preventScroll: true }); row.scrollIntoView?.({ block: 'nearest' });
  }
  private activate(row: HTMLElement): void {
    this.keyboardOpening = true;
    try { row.click(); } finally { this.keyboardOpening = false; }
  }
  private clearSearch(): void {
    this.search.value = ''; this.render(); this.onSearch(''); this.search.focus({ preventScroll: true });
  }
  private toggleFolder(summary: HTMLElement): void {
    const details = summary.parentElement as HTMLDetailsElement; const path = details.dataset.path!;
    this.focusKey = this.key(summary);
    if (details.open) {
      const selected = this.syncSelection();
      if (selected.startsWith(`${path}/`)) {
        // Preserve the other visible ancestors before suppressing automatic reveal.
        for (const folder of this.tree.querySelectorAll<HTMLDetailsElement>('details[open]')) opened.add(folder.dataset.path!);
        this.collapsedSelection = selected;
        try { sessionStorage.setItem(collapsedSelectionKey, selected); } catch { /* Storage may be unavailable. */ }
      }
      this.forget(path);
    } else {
      opened.add(path); this.render(); this.onOpen(path);
    }
    try { localStorage.setItem(storageKey, JSON.stringify([...opened])); } catch { /* Storage may be unavailable. */ }
  }
  private clearCollapsedSelection(): void {
    this.collapsedSelection = null;
    try { sessionStorage.removeItem(collapsedSelectionKey); } catch { /* Storage may be unavailable. */ }
  }
  private syncSelection(): string {
    const selected = this.selected();
    if (selected !== this.currentSelection) {
      this.currentSelection = selected;
      this.clearCollapsedSelection();
      if (selected) this.clearUpdated(selected);
    }
    return selected;
  }
  markUpdated(paths: string[], durationMs = 8000): void {
    for (const path of paths) {
      if (!path) continue;
      const previous = this.recentUpdates.get(path);
      if (previous !== undefined) clearTimeout(previous);
      this.recentUpdates.set(path, setTimeout(() => this.clearUpdated(path), durationMs));
      this.syncUpdatedAttribute(path, true);
    }
  }
  private clearUpdated(path: string): void {
    const timer = this.recentUpdates.get(path);
    if (timer !== undefined) clearTimeout(timer);
    if (this.recentUpdates.delete(path)) this.syncUpdatedAttribute(path, false);
  }
  private syncUpdatedAttribute(path: string, updated: boolean): void {
    for (const link of this.tree.querySelectorAll<HTMLAnchorElement>('a[data-node-path]')) {
      if (link.dataset.nodePath !== path) continue;
      if (updated) link.dataset.recentlyUpdated = 'true';
      else delete link.dataset.recentlyUpdated;
    }
  }
  dispose(): void {
    for (const timer of this.recentUpdates.values()) clearTimeout(timer);
    this.recentUpdates.clear();
  }
  shouldLoadSelectedPath(path: string): boolean { return Boolean(path) && this.syncSelection() === path && this.collapsedSelection !== path; }
  isActive(path: string): boolean {
    const selected = this.syncSelection();
    return opened.has(path) || (this.collapsedSelection !== selected && selected.startsWith(`${path}/`));
  }
  collapseAll(): void {
    if (this.search.value.trim()) return;
    const moveFocus = document.activeElement === this.collapseButton;
    const selected = this.syncSelection();
    opened.clear();
    this.collapsedSelection = selected || null;
    try {
      localStorage.setItem(storageKey, '[]');
      if (selected) sessionStorage.setItem(collapsedSelectionKey, selected);
      else sessionStorage.removeItem(collapsedSelectionKey);
    } catch { /* Storage may be unavailable. */ }
    for (const path of this.directories.keys()) if (path) this.directories.delete(path);
    this.render();
    if (moveFocus) this.search.focus({ preventScroll: true });
  }
  has(path: string): boolean { return this.directories.has(path); }
  forget(path: string): void {
    for (const key of this.directories.keys()) if (key === path || key.startsWith(`${path}/`)) this.directories.delete(key);
    for (const key of opened) if (key === path || key.startsWith(`${path}/`)) opened.delete(key);
    try { localStorage.setItem(storageKey, JSON.stringify([...opened])); } catch { /* Storage may be unavailable. */ }
    this.render();
  }
  unloadedOpenPaths(): string[] {
    return [...this.tree.querySelectorAll<HTMLDetailsElement>('details[open][data-path]')].map((element) => element.dataset.path!).filter((path) => !this.has(path) && !this.loading.has(path));
  }
  hasChild(dir: string, name: string): boolean { return this.nodes(dir).some((node) => node.name === name); }
  revision(path: string): string | undefined { return this.directories.get(path)?.revision; }
  offsets(path: string): number[] { return [...(this.directories.get(path)?.pages.keys() ?? [])].sort((a, b) => a - b); }
  nodes(path: string): Node[] {
    const directory = this.directories.get(path);
    return directory ? this.offsets(path).flatMap((offset) => directory.pages.get(offset) ?? []) : [];
  }
  setLoading(path: string, value: boolean): void {
    if (this.loading.has(path) === value) return;
    if (value) this.loading.add(path); else this.loading.delete(path);
    this.render();
  }
  setPage(path: string, page: Page): boolean {
    if (path && !this.isActive(path)) return false;
    const previous = this.directories.get(path);
    const changed = previous?.revision !== page.revision;
    if (previous && !changed && previous.pages.has(page.offset)) return false;
    if (previous && changed) for (const key of this.directories.keys()) if (key.startsWith(`${path}/`)) this.directories.delete(key);
    const directory: Directory = !previous || changed ? { pages: new Map(), next: new Map(), revision: page.revision } : previous;
    directory.pages.set(page.offset, page.entries);
    directory.next.set(page.offset, page.nextOffset);
    this.directories.set(path, directory);
    if (path === '') this.readme = page.readme ?? '';
    const pending = this.pendingPage; const focused = this.rowFor(document.activeElement);
    const moveFocus = pending?.path === path && pending.offset === page.offset
      && focused !== undefined && this.key(focused) === pending.key;
    this.render();
    if (pending?.path === path && pending.offset === page.offset) {
      this.pendingPage = null;
      if (moveFocus) this.focusRow(this.rows().find((row) => this.path(row) === page.entries[0]?.path));
    }
    return changed;
  }
  expandedPaths(): string[] {
    return [...this.directories.keys()].filter((path) => path === '' || this.isActive(path));
  }
  pruneInactive(): void {
    const active = new Set(this.expandedPaths());
    for (const key of this.directories.keys()) if (!active.has(key)) this.directories.delete(key);
    this.render();
  }
  firstReadme(): string | undefined { return this.readme || undefined; }
  setSearchIndex(paths: string[], state: SearchState, ignored: string[] = []): void {
    this.searchPaths = paths; this.ignoredPaths = new Set(ignored); this.searchState = state; this.render();
  }
  private allFiles(): Node[] { return [...this.directories.keys()].flatMap((path) => this.nodes(path)).filter((node) => node.type === 'file'); }
  fileCount(): number { return this.allFiles().length; }
  private appendNodes(parent: HTMLElement, path: string): void {
    const list = document.createElement('ul');
    const directory = this.directories.get(path);
    if (!directory) {
      if (this.loading.has(path)) { const item = document.createElement('li'); item.className = 'hint'; item.textContent = 'Loading…'; list.append(item); }
      parent.append(list); return;
    }
    for (const offset of this.offsets(path)) {
      if (offset > 0 && !directory.pages.has(offset - 200)) this.appendPageButton(list, path, offset - 200, 'Load previous items');
      for (const node of directory.pages.get(offset) ?? []) {
        const item = document.createElement('li');
        if (node.type === 'directory') {
          const details = document.createElement('details'); details.dataset.path = node.path;
          details.open = this.isActive(node.path);
          const summary = document.createElement('summary'); summary.title = node.path;
          summary.setAttribute('aria-expanded', String(details.open));
          summary.innerHTML = `<span class="chevron" aria-hidden="true">›</span>${icon(node.name, true)}`;
          const label = document.createElement('span'); label.className = 'node-label'; label.textContent = node.name; summary.append(label);
          details.append(summary);
          if (details.open) this.appendNodes(details, node.path);
          item.append(details);
        } else item.append(fileLink(node, this.selected(), undefined, undefined, false, this.recentUpdates.has(node.path)));
        list.append(item);
      }
      const next = directory.next.get(offset);
      if (next !== null && next !== undefined && !directory.pages.has(next)) this.appendPageButton(list, path, next, 'Load next items');
    }
    parent.append(list);
  }
  private appendPageButton(list: HTMLUListElement, path: string, offset: number, label: string): void {
    const item = document.createElement('li'); const button = document.createElement('button');
    button.type = 'button'; button.textContent = label; button.dataset.dir = path; button.dataset.offset = String(offset);
    item.append(button); list.append(item);
  }
  render(): void {
    const active = document.activeElement;
    const oldRows = this.rows(); const oldRow = this.rowFor(active);
    const restore = active instanceof HTMLElement && this.tree.contains(active);
    const oldIndex = oldRow ? oldRows.indexOf(oldRow) : 0;
    const oldPath = oldRow ? this.path(oldRow) : '';
    const rightFocused = active instanceof HTMLElement && active.matches('.open-right');
    this.renderContents();
    const rows = this.rows();
    let current = rows.find((row) => this.key(row) === this.focusKey);
    let parent = restore ? oldPath : this.selected();
    if (!current && !restore) current = rows.find((row) => row.matches('a[aria-current]'));
    while (!current && parent) {
      current = rows.find((row) => row.matches('summary') && this.path(row) === parent);
      parent = parent.includes('/') ? parent.slice(0, parent.lastIndexOf('/')) : '';
    }
    current ??= rows[Math.min(oldIndex, rows.length - 1)];
    this.updateTabStops(current);
    if (current && restore) this.focusKey = this.key(current);
    if (restore) {
      const right = current?.nextElementSibling;
      if (rightFocused && right instanceof HTMLButtonElement && right.matches('.open-right')) right.focus({ preventScroll: true });
      else if (current) current.focus({ preventScroll: true });
      else this.search.focus({ preventScroll: true });
    }
  }
  private renderContents(): void {
    const input = this.search.value.trim();
    const suffix = /^(.+):(\d+)$/.exec(input);
    const number = suffix ? Number(suffix[2]) : 0;
    const line = Number.isSafeInteger(number) && number > 0 ? number : undefined;
    const query = (line ? suffix![1] : input).toLocaleLowerCase();
    this.syncSelection();
    this.tree.replaceChildren();
    this.collapseButton.disabled = Boolean(query);
    if (query) {
      if (this.searchState !== 'ready') {
        this.count.textContent = this.searchState === 'error' ? 'Search unavailable' : 'Loading file names…';
        const hint = document.createElement('p'); hint.className = 'hint';
        hint.textContent = this.searchState === 'error' ? 'Could not load file names. Try again or refresh.' : 'Searching all files…';
        this.tree.append(hint); return;
      }
      const { matches, count } = searchMatches(this.searchPaths, query, this.ignoredPaths);
      this.count.textContent = count > searchResultLimit ? `Showing top ${searchResultLimit} of ${count} matches` : `${count} ${count === 1 ? 'match' : 'matches'}`;
      if (!count) { const empty = document.createElement('p'); empty.className = 'hint'; empty.textContent = 'No matching files.'; this.tree.append(empty); }
      else {
        const list = document.createElement('ul'); list.className = 'search-results';
        for (const { path, positions, ignored } of matches) {
          const item = document.createElement('li');
          item.append(fileLink({ name: path.split('/').at(-1)!, path, type: 'file' }, this.selected(), positions, line, ignored, this.recentUpdates.has(path))); list.append(item);
        }
        this.tree.append(list);
      }
    } else {
      this.count.textContent = '';
      if (this.has('') && !this.nodes('').length) { const empty = document.createElement('p'); empty.className = 'hint'; empty.textContent = 'No files to display (.git, node_modules, and .venv are excluded).'; this.tree.append(empty); }
      else this.appendNodes(this.tree, '');
      this.collapseButton.disabled = !this.tree.querySelector('details[open]');
    }
  }
  reveal(path: string): void {
    if (this.search.value) { this.search.value = ''; this.render(); this.onSearch(''); }
    const target = [...this.tree.querySelectorAll<HTMLAnchorElement>('a')].find((link) => new URL(link.href).searchParams.get('path') === path);
    target?.scrollIntoView?.({ block: 'nearest' });
  }
  revealDirectory(path: string): void {
    this.syncSelection();
    this.clearCollapsedSelection();
    if (this.search.value) { this.search.value = ''; this.onSearch(''); }
    let current = '';
    for (const part of path.split('/')) {
      current = current ? `${current}/${part}` : part;
      opened.add(current);
      if (!this.has(current)) this.onOpen(current);
    }
    try { localStorage.setItem(storageKey, JSON.stringify([...opened])); } catch { /* Storage may be unavailable. */ }
    this.render();
    const target = [...this.tree.querySelectorAll<HTMLDetailsElement>('details[data-path]')].find((details) => details.dataset.path === path);
    const summary = target?.querySelector<HTMLElement>(':scope > summary');
    summary?.scrollIntoView?.({ block: 'nearest' });
    summary?.focus({ preventScroll: true });
  }
}
