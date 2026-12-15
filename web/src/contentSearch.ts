type Match = { path: string; line: number; before: string; text: string; after: string; matchStart?: number; matchEnd?: number };
type SearchReply = { matches: Match[]; filesScanned: number; bytesRead: number; ignoredSkipped: number; limit?: 'files' | 'entries' | 'bytes' | 'matches' | 'timeout' };

type SearchOptions = { caseSensitive: boolean; wholeWord: boolean; regex: boolean; include: string; exclude: string; ignored: boolean };
const storageKey = 'markport-content-search-options';
const defaultOptions: SearchOptions = { caseSensitive: false, wholeWord: false, regex: false, include: '', exclude: '', ignored: false };
let memoryOptions = { ...defaultOptions };

function loadOptions(): SearchOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}') as Partial<SearchOptions> | null;
    const options = { ...defaultOptions };
    if (saved && typeof saved === 'object') {
      for (const key of ['caseSensitive', 'wholeWord', 'regex', 'ignored'] as const) if (typeof saved[key] === 'boolean') options[key] = saved[key];
      for (const key of ['include', 'exclude'] as const) if (typeof saved[key] === 'string') options[key] = saved[key];
    }
    return options;
  } catch { return { ...memoryOptions }; }
}

function renderMatchText(target: HTMLElement, text: string, start?: number, end?: number): void {
  const chars = [...text];
  if (typeof start === 'number' && typeof end === 'number' && Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= chars.length) {
    if (start > 0) target.append(document.createTextNode(chars.slice(0, start).join('')));
    const mark = document.createElement('mark');
    mark.textContent = chars.slice(start, end).join('');
    target.append(mark);
    if (end < chars.length) target.append(document.createTextNode(chars.slice(end).join('')));
    return;
  }
  target.textContent = text;
}

export function initContentSearch(container: HTMLElement, navigate: (url: string) => void): HTMLInputElement {
  const form = document.createElement('form');
  form.className = 'content-search-form';
  form.innerHTML = '<label for="content-query">Text to find</label><div class="content-query-row"><input id="content-query" type="search" required maxlength="200" placeholder="Text to find"><div class="content-search-toggles" role="group" aria-label="Search options"><button type="button" class="tool-icon" id="content-case" aria-label="Match case" title="Match case">Aa</button><button type="button" class="tool-icon" id="content-word" aria-label="Match whole word" title="Match whole word">ab</button><button type="button" class="tool-icon" id="content-regex" aria-label="Use regular expression" title="Use regular expression">.*</button></div></div><details class="content-search-filters"><summary>Filters</summary><div class="content-search-filter-fields"><label for="content-folder">Folder</label><input id="content-folder" type="text" placeholder="Root (or path/to/folder)"><label for="content-include">Files to include</label><input id="content-include" type="text" placeholder="*.md, docs/**"><label for="content-exclude">Files to exclude</label><input id="content-exclude" type="text" placeholder="*.md, docs/**"><label class="content-search-ignored"><input id="content-ignored" type="checkbox">Include ignored files</label></div></details><div class="content-search-actions"><button type="submit">Search</button><button type="button" id="content-cancel" hidden>Cancel</button></div>';
  const query = form.querySelector<HTMLInputElement>('#content-query')!;
  const folder = form.querySelector<HTMLInputElement>('#content-folder')!;
  const cancel = form.querySelector<HTMLButtonElement>('#content-cancel')!;
  const filters = form.querySelector<HTMLDetailsElement>('.content-search-filters')!;
  const filterSummary = filters.querySelector('summary')!;
  const options = loadOptions();
  const include = form.querySelector<HTMLInputElement>('#content-include')!;
  const exclude = form.querySelector<HTMLInputElement>('#content-exclude')!;
  const ignored = form.querySelector<HTMLInputElement>('#content-ignored')!;
  include.value = options.include; exclude.value = options.exclude; ignored.checked = options.ignored;
  function updateFilterCount(): void {
    const count = [folder.value.trim(), include.value.trim(), exclude.value.trim(), ignored.checked].filter(Boolean).length;
    filterSummary.textContent = count ? `Filters (${count})` : 'Filters';
  }
  updateFilterCount();
  folder.addEventListener('input', updateFilterCount);
  function saveOptions(): void {
    updateFilterCount();
    options.include = include.value; options.exclude = exclude.value; options.ignored = ignored.checked;
    memoryOptions = { ...options };
    try { localStorage.setItem(storageKey, JSON.stringify(options)); } catch { /* Keep this tab's options in memory. */ }
  }
  for (const [key, id] of [['caseSensitive', 'content-case'], ['wholeWord', 'content-word'], ['regex', 'content-regex']] as const) {
    const button = form.querySelector<HTMLButtonElement>(`#${id}`)!;
    button.setAttribute('aria-pressed', String(options[key]));
    button.addEventListener('click', () => { options[key] = !options[key]; button.setAttribute('aria-pressed', String(options[key])); saveOptions(); });
  }
  include.addEventListener('input', saveOptions); exclude.addEventListener('input', saveOptions); ignored.addEventListener('change', saveOptions);
  const status = document.createElement('p'); status.className = 'content-search-status'; status.setAttribute('role', 'status');
  const results = document.createElement('nav'); results.className = 'content-search-results'; results.setAttribute('aria-label', 'Content search results');
  container.append(form, status, results);
  let request: AbortController | undefined;
  let version = 0;

  function finish(current: number): void {
    if (current !== version) return;
    request = undefined;
    cancel.hidden = true;
    form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = false;
  }
  cancel.addEventListener('click', () => {
    version++;
    request?.abort(); request = undefined;
    cancel.hidden = true;
    form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = false;
    status.textContent = 'Search canceled.';
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const term = query.value.trim();
    if (!term) return;
    request?.abort();
    const controller = new AbortController(); request = controller;
    const current = ++version;
    results.replaceChildren();
    results.scrollTop = 0;
    container.scrollTop = 0;
    status.textContent = 'Searching…';
    cancel.hidden = false;
    form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = true;
    const params = new URLSearchParams({ q: term, folder: folder.value.trim() });
    saveOptions();
    if (options.caseSensitive) params.set('case', '1');
    if (options.wholeWord) params.set('word', '1');
    if (options.regex) params.set('regex', '1');
    if (options.ignored) params.set('ignored', '1');
    if (options.include.trim()) params.set('include', options.include.trim());
    if (options.exclude.trim()) params.set('exclude', options.exclude.trim());
    void fetch(`/api/content-search?${params}`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        const body = await response.json() as SearchReply & { error?: string; message?: string };
        if (!response.ok) throw new Error(body.error === 'invalid_query' ? body.message ?? 'Invalid search query.' : body.error === 'invalid_path' ? 'Enter a valid folder path inside the browsing root.' : body.error === 'not_found' ? 'Folder not found.' : 'Search failed. Please try again.');
        return body;
      })
      .then((body) => {
        if (current !== version) return;
        const count = body.matches.length;
        const limit = body.limit === 'timeout' ? ' Search timed out; results are partial.' : body.limit ? ` Partial results: ${body.limit === 'matches' ? 'match' : body.limit === 'files' ? 'file' : body.limit === 'entries' ? 'directory entry' : 'read size'} limit reached.` : '';
        const byPath = new Map<string, Match[]>();
        for (const match of body.matches) {
          const matches = byPath.get(match.path);
          if (matches) matches.push(match);
          else byPath.set(match.path, [match]);
        }
        status.textContent = count
          ? `${count} ${count === 1 ? 'match' : 'matches'} in ${byPath.size} ${byPath.size === 1 ? 'file' : 'files'}.${limit}`
          : `No results (${body.filesScanned} scanned).${limit}`;
        if (body.ignoredSkipped > 0) status.textContent += ` ${body.ignoredSkipped} ignored ${body.ignoredSkipped === 1 ? 'file' : 'files'} skipped.`;
        for (const [path, matches] of byPath) {
          const group = document.createElement('details');
          group.open = true;
          const heading = document.createElement('summary');
          const name = document.createElement('b');
          name.textContent = path;
          heading.append(name, document.createTextNode(` (${matches.length})`));
          const list = document.createElement('ul');
          for (const match of matches) {
            const item = document.createElement('li');
            const link = document.createElement('a');
            const params = new URLSearchParams({ path: match.path });
            if (/\.(md|markdown|html|htm)$/i.test(match.path)) params.set('source', '1');
            link.href = `/?${params}#L${match.line}`;
            link.addEventListener('click', (event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              results.querySelector('[aria-current]')?.removeAttribute('aria-current');
              link.setAttribute('aria-current', 'location');
              navigate(link.href);
            });
            link.setAttribute('aria-label', `${match.path}:${match.line} — ${match.text}`);
            const line = document.createElement('strong'); line.textContent = `Line ${match.line}`;
            const before = document.createElement('span'); before.textContent = match.before;
            const text = document.createElement('span'); text.className = 'match-line';
            renderMatchText(text, match.text, match.matchStart, match.matchEnd);
            const after = document.createElement('span'); after.textContent = match.after;
            link.append(line, before, text, after); item.append(link); list.append(item);
          }
          group.append(heading, list);
          results.append(group);
        }
        // Short screens may need to scroll past the expanded filters.
        if (container.scrollHeight > container.clientHeight) container.scrollTop = container.scrollHeight;
      })
      .catch((error: unknown) => {
        if (current !== version) return;
        status.textContent = error instanceof Error ? error.message : 'Search failed. Please try again.';
      })
      .finally(() => finish(current));
  });
  return query;
}
