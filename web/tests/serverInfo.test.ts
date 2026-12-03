// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerInfo } from '../src/serverInfo';

const info = { rootPath: '/notes/作業 <script> & "quoted"', workingDirectory: '/work', version: 'dev' };
const response = (body: unknown = info, ok = true) => ({ ok, json: async () => body }) as Response;
const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); };
let controller: ServerInfo;
let button: HTMLButtonElement;
const dialog = () => document.querySelector<HTMLDialogElement>('#server-info-dialog')!;
const click = (text: string) => [...dialog().querySelectorAll('button')].find((item) => item.textContent === text)!.click();

beforeEach(() => {
  document.body.replaceChildren();
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')); } });
  button = document.createElement('button'); document.body.append(button); controller = new ServerInfo(button);
});
afterEach(() => { controller.dispose(); vi.unstubAllGlobals(); });

describe('server info', () => {
  it('loads on demand and displays paths as text with the browser connection URL', async () => {
    const fetch = vi.fn(async () => response()); vi.stubGlobal('fetch', fetch);
    expect(fetch).not.toHaveBeenCalled();
    button.click(); expect(dialog().textContent).toContain('Loading server info'); await flush();
    expect([...dialog().querySelectorAll('dd')].map((item) => item.textContent)).toEqual([info.rootPath, info.workingDirectory, info.version, location.origin]);
    expect(dialog().querySelector('script')).toBeNull();
    expect(fetch).toHaveBeenCalledWith('/api/info', expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }));
    click('Close'); expect(dialog().open).toBe(false); expect(document.activeElement).toBe(button);
    button.click(); await flush(); expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('shows the saved list in the same dialog, with response checks and same-tab keyboard navigation', async () => {
    const live = { rootPath: '/live', version: 'dev', url: 'http://127.0.0.1:4000/', current: false };
    const silent = { ...live, rootPath: '/silent', url: 'http://127.0.0.1:5000/' };
    const privateServer = { ...live, rootPath: '/private', url: '', unavailableReason: 'Local access only' };
    controller.dispose(); dialog().remove();
    controller = new ServerInfo(button, { saved: () => [live, silent, privateServer], onInfo: vi.fn() });
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(response(null, false))
      .mockRejectedValueOnce(new TypeError('No response'))
      .mockResolvedValue(response());
    vi.stubGlobal('fetch', fetch);
    controller.open(); await flush();
    controller.setSavedOnly(true); await flush();
    const links = [...dialog().querySelectorAll('a')];
    expect(links.map((link) => link.href)).toEqual([live.url, silent.url]);
    expect(links[0].closest('li')?.textContent).toContain('Responded (not verified as Markport)');
    expect(links[1].closest('li')?.textContent).toContain('No response');
    expect(dialog().textContent).toContain('Local access only');
    expect(fetch).toHaveBeenCalledWith(live.url, expect.objectContaining({ mode: 'no-cors', cache: 'no-store' }));
    const filter = dialog().querySelector('input')!;
    expect(document.activeElement).toBe(filter);
    filter.value = 'live'; filter.dispatchEvent(new Event('input'));
    const link = dialog().querySelector('a')!;
    const navigate = vi.fn((event: Event) => event.preventDefault());
    link.addEventListener('click', navigate);
    filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(navigate).toHaveBeenCalledOnce(); expect(link.hasAttribute('target')).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(3);
    controller.setSavedOnly(false); await flush();
    expect(dialog().querySelector('dd')?.textContent).toBe(info.rootPath);
    expect(filter.value).toBe('live');
  });

  it('offers CLI discovery with no snapshot and restores focus to the notification opener', () => {
    const trigger = document.createElement('button'); document.body.append(trigger);
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    controller.setSavedOnly(true); controller.open(trigger);
    expect(dialog().textContent).toContain('markport --list-servers');
    expect(fetch).not.toHaveBeenCalled();
    click('Close'); expect(document.activeElement).toBe(trigger);
  });

  it.each(['network', 'http', 'invalid'])('retries after a %s failure', async (failure) => {
    const fetch = vi.fn();
    if (failure === 'network') fetch.mockRejectedValueOnce(new Error('offline'));
    else fetch.mockResolvedValueOnce(failure === 'http' ? response({}, false) : response({ version: 'dev' }));
    fetch.mockResolvedValue(response()); vi.stubGlobal('fetch', fetch);
    button.click(); await flush(); expect(dialog().textContent).toContain('Cannot load server info'); expect(dialog().querySelectorAll('dd')).toHaveLength(0);
    click('Retry'); await flush(); expect(dialog().querySelectorAll('dd')).toHaveLength(4);
  });

  it('ignores delayed responses after closing or reopening', async () => {
    let resolve!: (value: Response) => void;
    const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; })).mockResolvedValue(response({ ...info, rootPath: '/new' }));
    vi.stubGlobal('fetch', fetch);
    button.click(); click('Close'); button.click(); await flush();
    resolve(response()); await flush(); expect(dialog().querySelector('dd')?.textContent).toBe('/new');
    expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
  });

  it('clears stale data when the server changes and does not fetch when closed', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response()).mockResolvedValue(response({ ...info, rootPath: '/new', version: 'v1.2.3' }));
    vi.stubGlobal('fetch', fetch);
    button.click(); await flush();
    const loading = controller.reloadIfOpen(); expect(dialog().querySelectorAll('dd')).toHaveLength(0); await loading;
    expect(dialog().querySelector('dd')?.textContent).toBe('/new'); expect(dialog().textContent).toContain('v1.2.3');
    click('Close'); await controller.reloadIfOpen(); expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('ignores a delayed response after disposal', async () => {
    let resolve!: (value: Response) => void;
    vi.stubGlobal('fetch', () => new Promise<Response>((done) => { resolve = done; }));
    button.click(); controller.dispose(); resolve(response()); await flush();
    expect(dialog().querySelectorAll('dd')).toHaveLength(0);
  });

  it('renders server links safely and refreshes the list on demand', async () => {
    const first = { rootPath: '/notes/<script>', version: 'v1.0.0', url: 'http://127.0.0.1:4000/', current: false, branch: 'feature/<script>' };
    const current = { rootPath: '/work', version: 'dev', url: 'http://127.0.0.1:3000/', current: true, branch: 'detached @ abc1234' };
    const local = { rootPath: '/private', version: 'dev', url: '', current: false, unavailableReason: 'Local access only' };
    const fetch = vi.fn().mockResolvedValueOnce(response({ ...info, instances: [current, first, local] }))
      .mockResolvedValue(response({ ...info, instances: [current] }));
    vi.stubGlobal('fetch', fetch);
    button.click(); await flush();
    const section = dialog().querySelector('section')!;
    const links = [...section.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([current.url, first.url]);
    expect(links[1].textContent).toBe(first.rootPath);
    expect(links[1].hasAttribute('target')).toBe(false);
    expect(section.querySelector('script')).toBeNull();
    expect([...section.querySelectorAll('.server-info-instance-details')].map((item) => item.textContent)).toEqual([
      `${current.url} · dev · Git detached @ abc1234 · Current`,
      `${first.url} · v1.0.0 · Git feature/<script>`,
      'Local access only · dev',
    ]);
    click('Refresh'); await flush();
    expect(section.querySelectorAll('li')).toHaveLength(1); expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps current server details and links when discovery partly fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response({ ...info,
      instances: [{ rootPath: '/self', version: 'dev', url: 'http://127.0.0.1:3000/', current: true }],
      instancesError: 'Cannot load the complete server list. Please try again.',
    })).mockResolvedValue(response({ ...info, instances: [] })));
    button.click(); await flush();
    expect(dialog().querySelectorAll('dd')).toHaveLength(4);
    expect(dialog().textContent).toContain('Cannot load the complete server list');
    expect(dialog().querySelector('section a')).not.toBeNull();
    click('Retry'); await flush(); expect(dialog().textContent).not.toContain('Cannot load the complete server list');
  });

  it.each(['javascript:alert(1)', 'https://evil.example/', 'http://user:password@127.0.0.1:3000/', 'http://127.0.0.1:3000/?path=bad'])('rejects an unsafe instance link %s without hiding current details', async (url) => {
    vi.stubGlobal('fetch', async () => response({ ...info, instances: [{ rootPath: '/bad', version: 'dev', url, current: false }] }));
    button.click(); await flush();
    expect(dialog().querySelectorAll('dd')).toHaveLength(4);
    expect(dialog().querySelector('section a')).toBeNull();
    expect(dialog().textContent).toContain('Server discovery is unavailable');
  });

  const current = { rootPath: '/self', version: 'dev', url: 'http://127.0.0.1:3000/', current: true };
  const other = { rootPath: '/other', version: 'dev', url: 'http://127.0.0.1:4000/', current: false };
  const press = (key: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    document.activeElement!.dispatchEvent(event);
    return event;
  };

  it('selects links with arrows, skips unavailable servers and stops at the ends', async () => {
    vi.stubGlobal('fetch', async () => response({ ...info, instances: [current,
      { ...other, url: '', unavailableReason: 'Local access only' }, other] }));
    controller.open(); await flush();
    const links = [...dialog().querySelectorAll('a')];
    expect(document.activeElement).toBe(dialog().querySelector('input'));
    links[0].focus();
    expect(press('ArrowUp').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(links[0]);
    press('ArrowDown'); expect(document.activeElement).toBe(links[1]);
    press('ArrowDown'); expect(document.activeElement).toBe(links[1]);
    press('ArrowUp'); expect(document.activeElement).toBe(links[0]);
    const close = dialog().querySelector<HTMLButtonElement>('.server-info-actions button:last-child')!;
    close.focus(); press('ArrowUp'); expect(document.activeElement).toBe(links[1]);
    close.focus(); press('ArrowDown'); expect(document.activeElement).toBe(links[0]);
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) {
      expect(press('ArrowDown', options).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(links[0]);
    }
  });

  it('does not replace a focus choice made while the initial request is pending', async () => {
    let resolve!: (value: Response) => void;
    vi.stubGlobal('fetch', () => new Promise<Response>((done) => { resolve = done; }));
    controller.open();
    dialog().tabIndex = -1; dialog().focus();
    const close = dialog().querySelector<HTMLButtonElement>('.server-info-actions button:last-child')!;
    close.focus();
    resolve(response({ ...info, instances: [current] })); await flush();
    expect(document.activeElement).toBe(close);
  });

  it('restores the selected URL on refresh, then falls back to the first link or Close', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response({ ...info, instances: [current, other] }))
      .mockResolvedValueOnce(response({ ...info, instances: [other, current] }))
      .mockResolvedValueOnce(response({ ...info, instances: [current] }))
      .mockResolvedValueOnce(response({ ...info, instances: [] }))
      .mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetch);
    controller.open(); await flush(); dialog().querySelector('a')!.focus(); press('ArrowDown');
    await controller.reloadIfOpen(); expect((document.activeElement as HTMLAnchorElement).href).toBe(other.url);
    await controller.reloadIfOpen(); expect((document.activeElement as HTMLAnchorElement).href).toBe(current.url);
    await controller.reloadIfOpen(); expect(document.activeElement?.textContent).toBe('Close');
    expect(press('ArrowDown').defaultPrevented).toBe(false);
    await controller.reloadIfOpen(); expect(document.activeElement?.textContent).toBe('Close');
    expect(press('ArrowUp').defaultPrevented).toBe(false);
  });

  it('preserves Refresh focus and leaves text editing alone', async () => {
    vi.stubGlobal('fetch', async () => response({ ...info, instances: [current, other] }));
    controller.open(); await flush();
    const refresh = [...dialog().querySelectorAll('button')].find((item) => item.textContent === 'Refresh')!;
    refresh.focus(); await controller.reloadIfOpen(); expect(document.activeElement).toBe(refresh);
    const input = document.createElement('input'); dialog().append(input); input.focus();
    expect(press('ArrowDown').defaultPrevented).toBe(false); expect(document.activeElement).toBe(input);
  });

  const filter = () => dialog().querySelector<HTMLInputElement>('#server-info-filter')!;
  const type = (value: string) => { filter().value = value; filter().dispatchEvent(new Event('input')); };

  it.each(['Escape', 'Close', 'cancel'])('reopens before the queued close event after %s without losing focus or aborting the new request', async (action) => {
    Object.defineProperty(dialog(), 'close', { value: () => { dialog().open = false; } });
    let resolve!: (value: Response) => void;
    const fetch = vi.fn().mockResolvedValueOnce(response({ ...info, instances: [current, other] }))
      .mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }));
    vi.stubGlobal('fetch', fetch);
    controller.open(); await flush(); type('other');
    if (action === 'Escape') press('Escape');
    else if (action === 'Close') click('Close');
    else dialog().dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(dialog().open).toBe(false);
    expect(document.activeElement).toBe(button);
    expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
    controller.open();
    dialog().dispatchEvent(new Event('close'));
    expect(document.activeElement).toBe(filter());
    expect((fetch.mock.calls[1][1] as RequestInit).signal?.aborted).toBe(false);
    resolve(response({ ...info, instances: [current, other] })); await flush();
    expect(filter().value).toBe('');
    expect(dialog().querySelectorAll('a')).toHaveLength(2);
    expect(document.activeElement).toBe(filter());
  });

  it('filters directory paths locally and resets the query on reopening', async () => {
    const fetch = vi.fn(async () => response({ ...info, instances: [current, other,
      { ...other, rootPath: '/Work/作業 <script>', url: '', unavailableReason: 'Local access only' }] }));
    vi.stubGlobal('fetch', fetch);
    controller.open(); await flush();
    expect(document.activeElement).toBe(filter());
    type('  WORK/作業  ');
    expect(dialog().querySelectorAll('li')).toHaveLength(1);
    expect(dialog().querySelector('li')?.textContent).toContain('/Work/作業 <script>');
    expect(dialog().querySelector('script')).toBeNull();
    expect(dialog().querySelector('a')).toBeNull();
    type('127.0.0.1'); expect(dialog().textContent).toContain('No matching servers.');
    type('dev'); expect(dialog().querySelectorAll('li')).toHaveLength(0);
    type(''); expect(dialog().querySelectorAll('li')).toHaveLength(3);
    expect(fetch).toHaveBeenCalledTimes(1);
    type('other'); click('Close'); controller.open(); await flush();
    expect(filter().value).toBe(''); expect(dialog().querySelectorAll('li')).toHaveLength(3);
  });

  it('selects filtered links without moving focus and opens only on non-IME Enter', async () => {
    vi.stubGlobal('fetch', async () => response({ ...info, instances: [current,
      { ...other, rootPath: '/unavailable', url: '', unavailableReason: 'Local access only' }, other] }));
    controller.open(); await flush();
    const links = [...dialog().querySelectorAll('a')];
    const selected = () => dialog().querySelector('a[aria-current="true"]');
    expect(selected()).toBe(links[0]);
    press('ArrowUp'); expect(selected()).toBe(links[0]);
    press('ArrowDown'); expect(selected()).toBe(links[1]);
    press('ArrowDown'); expect(selected()).toBe(links[1]);
    expect(document.activeElement).toBe(filter());
    const clickLink = vi.fn((event: Event) => event.preventDefault()); links[1].addEventListener('click', clickLink);
    for (const options of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
      expect(press('Enter', options).defaultPrevented).toBe(false);
      expect(press('ArrowUp', options).defaultPrevented).toBe(false);
      expect(selected()).toBe(links[1]);
    }
    expect(clickLink).not.toHaveBeenCalled();
    expect(press('Enter').defaultPrevented).toBe(true); expect(clickLink).toHaveBeenCalledTimes(1);
    type('self'); expect(selected()?.textContent).toBe('/self');
    type('missing'); expect(selected()).toBeNull(); expect(press('Enter').defaultPrevented).toBe(false);
  });

  it('accepts typing before loading and reapplies it through refresh and retry', async () => {
    let resolve!: (value: Response) => void;
    const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }))
      .mockResolvedValue(response({ ...info, instances: [current, other] }));
    vi.stubGlobal('fetch', fetch);
    controller.open(); type('OTHER');
    expect(press('Enter').defaultPrevented).toBe(false);
    resolve(response({ ...info, instances: [current, other] })); await flush();
    expect(document.activeElement).toBe(filter()); expect(dialog().querySelectorAll('li')).toHaveLength(1);
    await controller.reloadIfOpen(); expect(filter().value).toBe('OTHER');
    expect(document.activeElement).toBe(filter()); expect(dialog().querySelector('a')?.textContent).toBe('/other');
    fetch.mockRejectedValueOnce(new Error('offline'));
    await controller.reloadIfOpen(); expect(dialog().querySelector('a')).toBeNull();
    expect(press('Enter').defaultPrevented).toBe(false);
    click('Retry'); await flush(); expect(filter().value).toBe('OTHER');
    expect(dialog().querySelector('a')?.textContent).toBe('/other');
  });

  it('retains the selected URL across refresh while focus stays in the input', async () => {
    const fetch = vi.fn().mockResolvedValue(response({ ...info, instances: [current, other] }));
    vi.stubGlobal('fetch', fetch);
    controller.open(); await flush(); press('ArrowDown');
    await controller.reloadIfOpen();
    expect(dialog().querySelector('a[aria-current="true"]')?.textContent).toBe('/other');
    expect(document.activeElement).toBe(filter());
    fetch.mockResolvedValue(response({ ...info, instances: [current] })); await controller.reloadIfOpen();
    expect(dialog().querySelector('a[aria-current="true"]')?.textContent).toBe('/self');
  });

  it('uses edits made during refresh and does not steal focus on completion', async () => {
    let resolve!: (value: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response({ ...info, instances: [current, other] }))
      .mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; })));
    controller.open(); await flush(); press('ArrowDown');
    const loading = controller.reloadIfOpen(); type('self');
    const close = [...dialog().querySelectorAll('button')].find((item) => item.textContent === 'Close')!;
    close.focus();
    resolve(response({ ...info, instances: [current, other] })); await loading;
    expect(filter().value).toBe('self');
    expect(dialog().querySelectorAll('a')).toHaveLength(1);
    expect(dialog().querySelector('a[aria-current="true"]')?.textContent).toBe('/self');
    expect(document.activeElement).toBe(close);
    filter().focus(); press('Escape'); expect(dialog().open).toBe(false);
  });

});
