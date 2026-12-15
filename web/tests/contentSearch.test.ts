// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => { vi.resetModules(); localStorage.clear(); document.body.replaceChildren(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function mount() {
  const container = document.createElement('section'); document.body.append(container);
  const navigate = vi.fn();
  const { initContentSearch } = await import('../src/contentSearch');
  initContentSearch(container, navigate);
  return { container, navigate };
}
function input(container: HTMLElement, id: string, value: string): void {
  const field = container.querySelector<HTMLInputElement>(`#content-${id}`)!;
  field.value = value; field.dispatchEvent(new Event('input'));
}
const response = (body: object, ok = true) => ok
  ? new Response(JSON.stringify({ type: 'done', ...body }) + '\n')
  : Response.json(body, { status: 400 });

it('sends all options and navigates to a matching source line', async () => {
  const fetch = vi.fn().mockResolvedValue(response({
    matches: [{ path: 'docs/a.md', line: 3, before: 'before', text: 'match', after: 'after' }],
    filesScanned: 2, ignoredSkipped: 4,
  }));
  vi.stubGlobal('fetch', fetch);
  const { container, navigate } = await mount();
  input(container, 'query', 'bug-\\d+'); input(container, 'folder', 'docs');
  input(container, 'include', '*.md, docs/**'); input(container, 'exclude', '*.lock');
  for (const id of ['case', 'word', 'regex']) container.querySelector<HTMLButtonElement>(`#content-${id}`)!.click();
  container.querySelector<HTMLInputElement>('#content-ignored')!.click();
  container.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await vi.waitFor(() => expect(container.querySelector('.content-search-results a')).not.toBeNull());
  const params = new URL(fetch.mock.calls[0][0], location.href).searchParams;
  expect(Object.fromEntries(params)).toEqual({ q: 'bug-\\d+', folder: 'docs', stream: '1', case: '1', word: '1', regex: '1', ignored: '1', include: '*.md, docs/**', exclude: '*.lock' });
  expect(container.querySelector('[role=status]')?.textContent).toBe('1 match in 1 file. 4 ignored files skipped.');
  container.querySelector<HTMLAnchorElement>('.content-search-results a')!.click();
  expect(navigate).toHaveBeenCalledOnce();
  const target = new URL(navigate.mock.calls[0][0]);
  expect(target.searchParams.get('source')).toBe('1'); expect(target.hash).toBe('#L3');
});

it('persists and restores options with accessible toggle state', async () => {
  const { container } = await mount();
  container.querySelector<HTMLButtonElement>('#content-case')!.click();
  input(container, 'include', '*.go');
  const { container: restored } = await mount();
  expect(restored.querySelector('#content-case')?.getAttribute('aria-pressed')).toBe('true');
  expect(restored.querySelector('#content-word')?.getAttribute('aria-pressed')).toBe('false');
  expect(restored.querySelector<HTMLInputElement>('#content-include')?.value).toBe('*.go');
  expect(JSON.parse(localStorage.getItem('markport-content-search-options')!)).toMatchObject({ caseSensitive: true, include: '*.go' });
});

it('retains options in the tab when storage is unavailable', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('unavailable'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
  const { container } = await mount();
  container.querySelector<HTMLButtonElement>('#content-regex')!.click(); input(container, 'exclude', '*.log');
  const { container: restored } = await mount();
  expect(restored.querySelector('#content-regex')?.getAttribute('aria-pressed')).toBe('true');
  expect(restored.querySelector<HTMLInputElement>('#content-exclude')?.value).toBe('*.log');
});

it('displays invalid-query messages and restores the submit button', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ error: 'invalid_query', message: 'error parsing regexp: missing closing ]' }, false)));
  const { container } = await mount(); input(container, 'query', '[');
  container.querySelector<HTMLButtonElement>('#content-regex')!.click();
  container.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await vi.waitFor(() => expect(container.querySelector('[role=status]')?.textContent).toContain('missing closing ]'));
  expect(container.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(false);
});

it('highlights matching text safely with mark elements including multibyte characters', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
    matches: [
      { path: 'docs/a.md', line: 1, before: '', text: '😀 <b>Needle</b> end', after: '', matchStart: 5, matchEnd: 11 },
    ],
    filesScanned: 1, ignoredSkipped: 0,
  })));
  const { container } = await mount();
  input(container, 'query', 'needle');
  container.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await vi.waitFor(() => expect(container.querySelector('.match-line mark')).not.toBeNull());
  const line = container.querySelector('.match-line')!;
  expect(line.textContent).toBe('😀 <b>Needle</b> end');
  expect(line.querySelector('mark')?.textContent).toBe('Needle');
  expect(line.querySelector('b')).toBeNull();
});

const sample = { path: 'docs/猫.md', line: 1, before: '', text: '猫', after: '' };
const progress = { type: 'progress', filesScanned: 2001, ignoredSkipped: 0, bytesRead: 3000 };
const matches = { ...progress, type: 'matches', matches: [sample] };
const paused = { ...progress, type: 'paused', cursor: 'resume' };
const records = (...events: object[]) => events.map((event) => JSON.stringify(event) + '\n').join('');

it('shows progress and split UTF-8 records before completion, and retains results on cancellation', async () => {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
  const fetch = vi.fn().mockResolvedValue(new Response(stream));
  vi.stubGlobal('fetch', fetch);
  const { container } = await mount();
  input(container, 'query', '猫');
  container.querySelector('form')!.requestSubmit();
  const status = container.querySelector('[role=status]')!;
  const encoder = new TextEncoder();
  source.enqueue(encoder.encode(records(progress)));
  await vi.waitFor(() => expect(status.textContent).toContain('files scanned'));
  expect(status.textContent).not.toContain('No results');
  const bytes = encoder.encode(records(matches));
  const offset = bytes.indexOf(0xe7) + 1;
  source.enqueue(bytes.slice(0, offset));
  source.enqueue(bytes.slice(offset));
  await vi.waitFor(() => expect(container.querySelector('.match-line')?.textContent).toBe('猫'));
  container.querySelector<HTMLButtonElement>('#content-cancel')!.click();
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  source.enqueue(encoder.encode(records(matches, paused)));
  source.close();
  await vi.waitFor(() => expect(stream.locked).toBe(false));
  expect(status.textContent).toContain('partial');
  expect(container.querySelectorAll('a')).toHaveLength(1);
  expect(container.querySelector<HTMLButtonElement>('#content-continue')!.hidden).toBe(true);
});

it('appends pages in place and discards the cursor after filters change', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(records(matches, paused)))
    .mockResolvedValueOnce(new Response(records({ ...matches, matches: [{ ...sample, line: 2 }] }, paused)));
  vi.stubGlobal('fetch', fetch);
  const { container } = await mount();
  input(container, 'query', '猫');
  container.querySelector('form')!.requestSubmit();
  const more = container.querySelector<HTMLButtonElement>('#content-continue')!;
  await vi.waitFor(() => expect(more.hidden).toBe(false));
  const group = container.querySelector<HTMLDetailsElement>('.content-search-results details')!;
  group.open = false;
  more.click();
  await vi.waitFor(() => expect(more.hidden).toBe(false));
  expect(new URL(fetch.mock.calls[1][0], location.href).searchParams.get('cursor')).toBe('resume');
  expect(group.open).toBe(false);
  expect(group.querySelectorAll('a')).toHaveLength(2);
  expect(group.querySelector('summary')?.textContent).toBe('docs/猫.md (2)');
  container.querySelector<HTMLButtonElement>('#content-case')!.click();
  expect(more.hidden).toBe(true);
});

it.each([records(progress), records(matches, { type: 'error' })])('distinguishes an interrupted stream from completed results', async (body) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body)));
  const { container } = await mount();
  input(container, 'query', '猫');
  container.querySelector('form')!.requestSubmit();
  await vi.waitFor(() => expect(container.querySelector('[role=status]')?.textContent).toContain('incomplete'));
  expect(container.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(false);
});
