import { fileURL } from './navigation';

export function createRecentFiles(search: HTMLInputElement, host: HTMLElement, navigate: (url: string) => void) {
  const panel = document.createElement('section');
  panel.className = 'recent-files';
  panel.setAttribute('aria-label', 'Recent files');
  panel.hidden = true;
  const heading = document.createElement('div');
  heading.className = 'recent-files-heading';
  const label = document.createElement('strong');
  label.textContent = 'Recent files';
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Clear';
  clear.setAttribute('aria-label', 'Clear recent files');
  const list = document.createElement('ul');
  heading.append(label, clear);
  panel.append(heading, list);
  host.prepend(panel);

  const preference = document.createElement('button');
  preference.type = 'button';
  preference.textContent = 'Remember recent files';
  const indicator = document.createElement('span');
  indicator.setAttribute('aria-hidden', 'true');
  preference.append(indicator);
  let root = '';
  let history: string[] = [];
  let version = 0;
  let enabled = true;
  let focused = false;
  let memoryOnly = false;

  function key(): string { return `markport-recent-files:${root}`; }
  function read(): void {
    if (!root || memoryOnly) return;
    try {
      const stored = JSON.parse(localStorage.getItem(key()) ?? '{}') as { enabled?: boolean; paths?: unknown[] };
      enabled = stored.enabled !== false;
      history = enabled && Array.isArray(stored.paths) ? stored.paths.filter((path): path is string => typeof path === 'string').slice(0, 10) : [];
    } catch { /* Keep the in-memory history when storage is unavailable. */ }
  }
  function save(): void {
    if (!root) return;
    try {
      localStorage.setItem(key(), JSON.stringify({ enabled, paths: history }));
      memoryOnly = false;
    } catch { memoryOnly = true; }
  }

  async function show(): Promise<void> {
    const request = ++version;
    panel.hidden = true;
    if (!focused || search.value || !enabled || !root || !history.length) return;
    const candidates = history.slice();
    const available = await Promise.all(candidates.map(async (path) => {
      try {
        const result = await fetch(`/api/file?path=${encodeURIComponent(path)}`, { method: 'HEAD', cache: 'no-store' });
        return { path, visible: result.ok, missing: result.status === 404 };
      } catch { return { path, visible: false, missing: false }; }
    }));
    if (request !== version || !focused || search.value || !enabled) return;
    const missing = available.filter((entry) => entry.missing).map((entry) => entry.path);
    if (missing.length) {
      read();
      history = history.filter((path) => !missing.includes(path));
      save();
    }
    list.replaceChildren(...available.filter((entry) => entry.visible).map(({ path }) => {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = fileURL(path);
      link.textContent = path;
      link.title = path;
      link.addEventListener('click', (event) => {
        if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(link.href);
      });
      item.append(link);
      return item;
    }));
    panel.hidden = !list.children.length;
    if (!panel.hidden) host.scrollTop = 0;
  }

  function syncPreference(): void {
    preference.disabled = !root;
    preference.setAttribute('aria-pressed', String(enabled));
    indicator.textContent = enabled ? 'On' : 'Off';
  }
  preference.addEventListener('click', () => {
    read();
    enabled = !enabled;
    if (!enabled) history = [];
    save();
    syncPreference();
    void show();
  });
  clear.addEventListener('click', () => { read(); history = []; save(); search.focus(); void show(); });
  search.addEventListener('focus', () => { focused = true; read(); void show(); });
  search.addEventListener('input', () => { focused = true; void show(); });
  function dismiss(hide = true): void {
    focused = false;
    version++;
    if (hide) panel.hidden = true;
  }
  // Removing the panel on pointer-down would move the tree before click fires.
  host.addEventListener('click', (event) => {
    if (event.target instanceof Node && !panel.contains(event.target)) dismiss();
  });
  for (const element of [search, host]) {
    element.addEventListener('focusout', (event) => {
      const target = event.relatedTarget;
      if (target === search || (target instanceof Node && panel.contains(target))) return;
      dismiss(!(target instanceof Node && host.contains(target)));
    });
  }
  function storageChanged(event: StorageEvent): void {
    if (!root || (event.key !== null && event.key !== key())) return;
    read();
    syncPreference();
    void show();
  }
  window.addEventListener('storage', storageChanged);
  syncPreference();
  return {
    preference,
    dispose: () => { dismiss(); window.removeEventListener('storage', storageChanged); },
    setRoot(id: string): boolean {
      if (root === id) return false;
      root = id; history = []; enabled = true; memoryOnly = false;
      read(); syncPreference(); void show();
      return true;
    },
    record(path: string): void {
      if (!root) return;
      read();
      if (!enabled || !path || history[0] === path) return;
      history = [path, ...history.filter((entry) => entry !== path)].slice(0, 10);
      save();
      if (!panel.contains(document.activeElement)) void show();
    },
  };
}
