type Match = { path: string; line: number; before: string; text: string; after: string; matchStart?: number; matchEnd?: number };
type SearchEvent = {
  type: 'progress' | 'matches' | 'paused' | 'done' | 'error';
  matches?: Match[];
  filesScanned: number;
  bytesRead: number;
  ignoredSkipped: number;
  cursor?: string;
};

const incomplete = 'Search interrupted. Results may be incomplete.';

// Fetch chunks may split a JSON record or even a single UTF-8 character.
async function readSearchStream(response: Response, onEvent: (event: SearchEvent) => void): Promise<void> {
  if (!response.ok) {
    const body = await response.json() as { error?: string; message?: string };
    switch (body.error) {
      case 'invalid_query': throw new Error(body.message ?? 'Invalid search query.');
      case 'invalid_path': throw new Error('Enter a valid folder path inside the browsing root.');
      case 'not_found': throw new Error('Folder not found.');
      case 'invalid_cursor': throw new Error('Cannot continue this search. Start a new search.');
      default: throw new Error('Search failed. Please try again.');
    }
  }
  if (!response.body) throw new Error(incomplete);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error(incomplete);
      const records = (pending + value).split('\n');
      pending = records.pop()!;
      for (const record of records) {
        const event = JSON.parse(record) as SearchEvent;
        if (event.type === 'error' || (event.type === 'paused' && !event.cursor)) throw new Error(incomplete);
        onEvent(event);
        if (event.type === 'done' || event.type === 'paused') return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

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
  form.innerHTML = '<label for="content-query">Text to find</label><div class="content-query-row"><input id="content-query" type="search" required maxlength="200" placeholder="Text to find"><div class="content-search-toggles" role="group" aria-label="Search options"><button type="button" class="tool-icon" id="content-case" aria-label="Match case" title="Match case">Aa</button><button type="button" class="tool-icon" id="content-word" aria-label="Match whole word" title="Match whole word">ab</button><button type="button" class="tool-icon" id="content-regex" aria-label="Use regular expression" title="Use regular expression">.*</button></div></div><details class="content-search-filters"><summary>Filters</summary><div class="content-search-filter-fields"><label for="content-folder">Folder</label><input id="content-folder" type="text" placeholder="Root (or path/to/folder)"><label for="content-include">Files to include</label><input id="content-include" type="text" placeholder="*.md, docs/**"><label for="content-exclude">Files to exclude</label><input id="content-exclude" type="text" placeholder="*.md, docs/**"><label class="content-search-ignored"><input id="content-ignored" type="checkbox">Include ignored files</label></div></details><div class="content-search-actions"><button type="submit">Search</button><button type="button" id="content-cancel" hidden>Cancel</button><button type="button" id="content-continue" hidden>Continue search</button></div>';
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
    button.addEventListener('click', () => { options[key] = !options[key]; button.setAttribute('aria-pressed', String(options[key])); saveOptions(); invalidate(); });
  }
  include.addEventListener('input', saveOptions); exclude.addEventListener('input', saveOptions); ignored.addEventListener('change', saveOptions);
  const status = document.createElement('p'); status.className = 'content-search-status'; status.setAttribute('role', 'status');
  const results = document.createElement('nav'); results.className = 'content-search-results'; results.setAttribute('aria-label', 'Content search results');
  container.append(form, status, results);
  const more = form.querySelector<HTMLButtonElement>('#content-continue')!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const groups = new Map<string, { count: Text; list: HTMLUListElement }>();
  let request: AbortController | undefined;
  let cursor = '';
  let count = 0;

  function setRequest(controller?: AbortController): void {
    request = controller;
    cancel.hidden = !request;
    submit.disabled = Boolean(request);
    more.hidden = !cursor || Boolean(request);
  }
  function invalidate(): void {
    if (!request && !cursor) return;
    cursor = '';
    request?.abort();
    setRequest();
    status.textContent = count ? 'Search stopped. Results are partial.' : 'Search canceled.';
  }
  cancel.addEventListener('click', invalidate);
  form.addEventListener('input', invalidate);

  function appendMatches(matches: Match[]): void {
    const first = count === 0;
    for (const match of matches) {
      const path = match.path;
      let group = groups.get(path);
      if (!group) {
        const details = document.createElement('details');
        details.open = true;
        const heading = document.createElement('summary');
        const name = document.createElement('b');
        name.textContent = path;
        group = { count: document.createTextNode(''), list: document.createElement('ul') };
        heading.append(name, group.count);
        details.append(heading, group.list);
        results.append(details);
        groups.set(path, group);
      }
      const { list } = group;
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
      group.count.data = ` (${list.childElementCount})`;
      count++;
    }
    // Reveal the first result on short screens, then preserve the user's scroll.
    if (first && container.scrollHeight > container.clientHeight) container.scrollTop = container.scrollHeight;
  }

  function update(event: SearchEvent): void {
    if (event.matches?.length) appendMatches(event.matches);
    const summary = `${count} ${count === 1 ? 'match' : 'matches'} in ${groups.size} ${groups.size === 1 ? 'file' : 'files'}.`;
    const scanned = `${event.filesScanned.toLocaleString()} ${event.filesScanned === 1 ? 'file' : 'files'} scanned.`;
    if (event.type === 'done') {
      status.textContent = count ? summary : `No results (${event.filesScanned} scanned).`;
    } else if (event.type === 'paused') {
      cursor = event.cursor!;
      status.textContent = `Paused. ${summary} ${scanned}`;
    } else {
      status.textContent = `Searching… ${scanned}${count ? ' ' + summary : ''}`;
    }
    if (event.ignoredSkipped > 0) status.textContent += ` ${event.ignoredSkipped} ignored ${event.ignoredSkipped === 1 ? 'file' : 'files'} skipped.`;
  }

  async function search(resume: boolean): Promise<void> {
    const term = query.value.trim();
    if (!term || request || (resume && !cursor)) return;
    const params = new URLSearchParams({ q: term, folder: folder.value.trim(), stream: '1' });
    if (resume) {
      params.set('cursor', cursor);
    } else {
      groups.clear();
      count = 0;
      results.replaceChildren();
      results.scrollTop = 0;
      container.scrollTop = 0;
    }
    cursor = '';
    const controller = new AbortController();
    setRequest(controller);
    status.textContent = 'Searching…';
    saveOptions();
    if (options.caseSensitive) params.set('case', '1');
    if (options.wholeWord) params.set('word', '1');
    if (options.regex) params.set('regex', '1');
    if (options.ignored) params.set('ignored', '1');
    if (options.include.trim()) params.set('include', options.include.trim());
    if (options.exclude.trim()) params.set('exclude', options.exclude.trim());
    try {
      const response = await fetch(`/api/content-search?${params}`, { cache: 'no-store', signal: controller.signal });
      await readSearchStream(response, (event) => {
        if (controller === request) update(event);
      });
    } catch (error) {
      if (controller !== request) return;
      status.textContent = error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError) ? error.message : incomplete;
    } finally {
      if (controller === request) setRequest();
    }
  }

  more.addEventListener('click', () => { void search(true); });
  form.addEventListener('submit', (event) => { event.preventDefault(); void search(false); });
  return query;
}
