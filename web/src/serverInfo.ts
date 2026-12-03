import { editingShortcutTarget, matchesShortcut } from './shortcuts';

export type InstanceInfo = { rootPath: string; version: string; url: string; current: boolean; pid?: number; branch?: string; unavailableReason?: string };
export type ServerInfoReply = { rootPath: string; workingDirectory: string; version: string; pid?: number; instances?: InstanceInfo[]; instancesError?: string };
export type ServerInfoResponse = { response: Response; sequence: number; instance: string };

let sequence = 0;

export async function requestServerInfo(signal: AbortSignal): Promise<ServerInfoResponse> {
  const order = ++sequence;
  const response = await fetch('/api/info', { cache: 'no-store', signal });
  const header = response.headers?.get('X-Markport-Instance') ?? '';
  return { response, sequence: order, instance: /^[a-f0-9]{32}$/.test(header) ? header : '' };
}

export async function readServerInfo(response: Response): Promise<ServerInfoReply> {
  if (!response.ok) throw new Error('Cannot load server info');
  const info: unknown = await response.json();
  if (!info || typeof info !== 'object' || !('rootPath' in info) || !('workingDirectory' in info) || !('version' in info)
    || typeof info.rootPath !== 'string' || typeof info.workingDirectory !== 'string' || typeof info.version !== 'string') {
    throw new Error('Invalid server info');
  }
  const instances = 'instances' in info && Array.isArray(info.instances) && info.instances.every(isInstance) ? info.instances : undefined;
  const instancesError = 'instancesError' in info && typeof info.instancesError === 'string' ? info.instancesError : undefined;
  const pid = 'pid' in info && isPID(info.pid) ? info.pid : undefined;
  return { rootPath: info.rootPath, workingDirectory: info.workingDirectory, version: info.version, pid, instances, instancesError };
}

function isPID(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isInstance(value: unknown): value is InstanceInfo {
  if (!value || typeof value !== 'object' || !('rootPath' in value) || typeof value.rootPath !== 'string'
    || !('version' in value) || typeof value.version !== 'string' || !('current' in value) || typeof value.current !== 'boolean'
    || !('url' in value) || typeof value.url !== 'string'
    || ('pid' in value && !isPID(value.pid))
    || ('branch' in value && typeof value.branch !== 'string')
    || ('unavailableReason' in value && typeof value.unavailableReason !== 'string')) return false;
  if (value.url === '') return 'unavailableReason' in value && typeof value.unavailableReason === 'string';
  try {
    const url = new URL(value.url);
    return url.protocol === 'http:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
      && (url.hostname === 'localhost' || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname));
  } catch { return false; }
}

export class ServerInfo {
  private readonly dialog = document.createElement('dialog');
  private readonly details = document.createElement('dl');
  private readonly message = document.createElement('p');
  private readonly retry = document.createElement('button');
  private readonly close = document.createElement('button');
  private readonly refresh = document.createElement('button');
  private readonly servers = document.createElement('section');
  private readonly serversHeading = document.createElement('h3');
  private readonly list = document.createElement('ul');
  private readonly listMessage = document.createElement('p');
  private readonly filterLabel = document.createElement('label');
  private readonly filter = document.createElement('input');
  private readonly filterStatus = document.createElement('p');
  private readonly reachability = new Map<string, string>();
  private readonly reachabilityLabels = new Map<string, HTMLSpanElement[]>();
  private instances: InstanceInfo[] | undefined;
  private savedOnly = false;
  private opener: HTMLElement;
  private selectedURL: string | undefined;
  private focusVersion = 0;
  private request = 0;
  private disposed = false;
  private controller: AbortController | undefined;

  constructor(private readonly button: HTMLButtonElement, private readonly options?: {
    saved: () => InstanceInfo[] | undefined;
    onInfo: (info: ServerInfoReply, response: ServerInfoResponse) => void;
  }) {
    this.opener = button;
    this.dialog.id = 'server-info-dialog'; this.dialog.setAttribute('aria-labelledby', 'server-info-heading');
    const heading = document.createElement('h2'); heading.id = 'server-info-heading'; heading.textContent = 'Server info';
    this.message.setAttribute('role', 'status');
    this.retry.type = 'button'; this.retry.textContent = 'Retry'; this.retry.hidden = true;
    this.retry.addEventListener('click', () => { void this.reloadIfOpen(); });
    const close = this.close; close.type = 'button'; close.textContent = 'Close';
    close.addEventListener('click', () => this.closeDialog());
    this.refresh.type = 'button'; this.refresh.textContent = 'Refresh'; this.refresh.hidden = true;
    this.refresh.addEventListener('click', () => {
      if (this.savedOnly) this.checkResponses();
      else void this.reloadIfOpen();
    });
    this.serversHeading.id = 'server-info-servers-heading'; this.serversHeading.textContent = 'Running Markport servers';
    this.servers.className = 'server-info-servers'; this.servers.setAttribute('aria-labelledby', this.serversHeading.id);
    this.listMessage.setAttribute('role', 'status');
    this.filterLabel.htmlFor = 'server-info-filter';
    this.filter.id = this.filterLabel.htmlFor; this.filter.type = 'search'; this.filter.autocomplete = 'off';
    this.list.id = 'server-info-list'; this.filter.setAttribute('aria-controls', this.list.id);
    this.filterStatus.id = 'server-info-filter-status'; this.filterStatus.setAttribute('role', 'status');
    this.filter.setAttribute('aria-describedby', this.filterStatus.id);
    this.filter.addEventListener('input', () => this.renderInstances());
    this.servers.append(this.serversHeading, this.filterLabel, this.filter, this.listMessage, this.filterStatus, this.list);
    const actions = document.createElement('div'); actions.className = 'server-info-actions'; actions.append(this.refresh, this.retry, close);
    this.dialog.append(heading, this.message, this.details, this.servers, actions); document.body.append(this.dialog);
    this.dialog.addEventListener('focusin', (event) => {
      this.focusVersion++;
      if (event.target instanceof HTMLAnchorElement && this.list.contains(event.target)) this.select(event.target);
    });
    this.dialog.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.target === this.filter) {
        if (matchesShortcut(event, 'close')) {
          event.preventDefault(); this.closeDialog(); return;
        }
        const links = [...this.list.querySelectorAll('a')];
        if (matchesShortcut(event, 'serverOpen') && this.selectedURL) {
          event.preventDefault(); links.find((link) => link.href === this.selectedURL)?.click();
        } else if (links.length && (matchesShortcut(event, 'serverNext') || matchesShortcut(event, 'serverPrevious'))) {
          event.preventDefault();
          const index = links.findIndex((link) => link.href === this.selectedURL);
          const next = Math.max(0, Math.min(links.length - 1, index + (matchesShortcut(event, 'serverNext') ? 1 : -1)));
          this.select(links[next]); links[next].scrollIntoView?.({ block: 'nearest' });
        }
        return;
      }
      if (editingShortcutTarget(event.target)) return;
      const down = matchesShortcut(event, 'serverNext');
      if (!down && !matchesShortcut(event, 'serverPrevious')) return;
      const links = [...this.list.querySelectorAll('a')];
      if (!links.length) return;
      event.preventDefault();
      const index = links.findIndex((link) => link === document.activeElement);
      const next = index < 0 ? (down ? 0 : links.length - 1) : Math.max(0, Math.min(links.length - 1, index + (down ? 1 : -1)));
      links[next].focus();
    });
    this.dialog.addEventListener('cancel', (event) => { event.preventDefault(); this.closeDialog(); });
    this.dialog.addEventListener('close', () => {
      // A queued close event may arrive after the dialog has already reopened.
      if (!this.dialog.open) { this.cancel(); this.restoreFocus(); }
    });
    button.addEventListener('click', () => this.open());
  }

  open(opener: HTMLElement = this.button): void {
    if (this.disposed || this.dialog.open) return;
    this.opener = opener;
    this.filter.value = ''; this.selectedURL = undefined;
    this.dialog.showModal();
    if (this.savedOnly) this.showSaved();
    else void this.reloadIfOpen();
    (this.filter.disabled ? this.close : this.filter).focus();
  }

  setSavedOnly(savedOnly: boolean): void {
    if (this.savedOnly === savedOnly) return;
    this.savedOnly = savedOnly;
    if (!this.dialog.open || this.disposed) return;
    if (savedOnly) this.showSaved();
    else {
      this.filter.disabled = false;
      this.refresh.textContent = 'Refresh';
      void this.reloadIfOpen();
    }
  }

  async reloadIfOpen(): Promise<void> {
    if (this.disposed || !this.dialog.open || this.savedOnly) return;
    this.filterLabel.textContent = 'Filter by directory, branch, or PID';
    this.filter.disabled = false;
    this.refresh.textContent = 'Refresh';
    this.serversHeading.textContent = 'Running Markport servers';
    this.reachability.clear(); this.reachabilityLabels.clear();
    const active = document.activeElement;
    const selectedURL = active instanceof HTMLAnchorElement && this.list.contains(active) ? active.href : undefined;
    const selection = selectedURL ?? this.selectedURL;
    const query = this.filter.value;
    const action = active === this.refresh ? this.refresh : active === this.retry ? this.retry : undefined;
    if (selectedURL || action) this.close.focus();
    const focusVersion = this.focusVersion;
    this.cancel();
    const request = this.request;
    const controller = new AbortController(); this.controller = controller;
    this.details.replaceChildren(); this.list.replaceChildren(); this.instances = undefined; this.selectedURL = undefined; this.listMessage.textContent = ''; this.filterStatus.textContent = ''; this.refresh.hidden = true; this.retry.hidden = true; this.message.textContent = 'Loading server info…';
    try {
      const sample = await requestServerInfo(controller.signal);
      const info = await readServerInfo(sample.response);
      if (this.disposed || !this.dialog.open || request !== this.request) return;
      this.options?.onInfo(info, sample);
      this.render(info, query === this.filter.value ? selection : undefined);
      this.refresh.hidden = false;
      this.message.textContent = '';
      if (focusVersion === this.focusVersion && document.activeElement === this.close) {
        const links = [...this.list.querySelectorAll('a')];
        if (selectedURL) (links.find((link) => link.href === selectedURL) ?? links[0] ?? this.close).focus();
        else if (action && !action.hidden) action.focus();
      }
    } catch {
      if (this.disposed || !this.dialog.open || request !== this.request) return;
      this.message.textContent = 'Cannot load server info. Please try again.'; this.retry.hidden = false;
    }
  }

  dispose(): void { this.disposed = true; this.cancel(); }

  private closeDialog(): void {
    this.dialog.close();
    // Restore focus before another keyboard shortcut can target the hidden input.
    this.cancel(); this.restoreFocus();
  }

  private restoreFocus(): void {
    (this.opener.isConnected && !this.opener.closest('[hidden]') ? this.opener : this.button).focus();
  }

  private cancel(): void { this.request++; this.controller?.abort(); this.controller = undefined; }

  private showSaved(): void {
    const active = document.activeElement;
    const refocus = active === this.retry || active === this.refresh || active === this.filter || this.list.contains(active);
    this.cancel();
    this.details.replaceChildren();
    this.reachability.clear();
    this.instances = this.options?.saved();
    this.serversHeading.textContent = 'Last known Markport servers';
    this.filterLabel.textContent = 'Filter by directory or branch';
    this.message.textContent = 'Showing the last known Markport servers.';
    this.listMessage.textContent = this.instances === undefined ? 'No server list was saved. Run markport --list-servers to find running servers.'
      : this.instances.length === 0 ? 'No other Markport servers were listed.' : '';
    this.filter.disabled = !this.instances?.length;
    this.retry.hidden = true;
    this.refresh.textContent = 'Check responses';
    this.refresh.hidden = !this.instances?.some((instance) => instance.url);
    this.renderInstances(this.selectedURL);
    if (refocus) (this.filter.disabled ? this.close : this.filter).focus();
    this.checkResponses();
  }

  private checkResponses(): void {
    this.cancel();
    const urls = [...new Set(this.instances?.flatMap(({ url }) => url ? [url] : []))];
    if (!urls.length) return;
    const controller = new AbortController(); this.controller = controller;
    for (const url of urls) this.setReachability(url, 'Checking response…');
    let next = 0;
    const worker = async (): Promise<void> => {
      while (!controller.signal.aborted && next < urls.length) {
        const url = urls[next++];
        let message = 'No response';
        try {
          await fetch(url, { mode: 'no-cors', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3_000)]) });
          message = 'Responded (not verified as Markport)';
        } catch { /* Opaque responses prove reachability only; errors do not prove the server is down. */ }
        if (!controller.signal.aborted) this.setReachability(url, message);
      }
    };
    for (let i = 0; i < Math.min(urls.length, 4); i++) void worker();
  }

  private setReachability(url: string, message: string): void {
    this.reachability.set(url, message);
    for (const label of this.reachabilityLabels.get(url) ?? []) label.textContent = message;
  }

  private render(info: ServerInfoReply, selectedURL?: string): void {
    const fields = [
      ['Browsing directory', info.rootPath],
      ['Working directory at startup', info.workingDirectory],
      ['Markport version', info.version],
      ['Connection URL', location.origin],
    ];
    if (info.pid !== undefined) fields.push(['Process ID (PID)', String(info.pid)]);
    for (const [label, value] of fields) {
      const term = document.createElement('dt'); term.textContent = label;
      const description = document.createElement('dd'); description.textContent = value;
      this.details.append(term, description);
    }
    this.servers.hidden = false;
    this.listMessage.textContent = info.instancesError ?? (info.instances ? '' : 'Server discovery is unavailable.');
    this.retry.hidden = !info.instancesError;
    this.instances = info.instances;
    this.renderInstances(selectedURL);
  }

  private renderInstances(selectedURL?: string): void {
    this.list.replaceChildren();
    this.reachabilityLabels.clear();
    const query = this.filter.value.trim().toLowerCase();
    for (const instance of this.instances ?? []) {
      const pid = !this.savedOnly && instance.pid !== undefined ? String(instance.pid) : '';
      if (![instance.rootPath, instance.branch ?? '', pid].some((value) => value.toLowerCase().includes(query))) continue;
      const row = document.createElement('li');
      const name = document.createElement(instance.url ? 'a' : 'span'); name.textContent = instance.rootPath;
      if (name instanceof HTMLAnchorElement) name.href = instance.url;
      const details = document.createElement('span'); details.className = 'server-info-instance-details';
      details.textContent = [
        instance.url || instance.unavailableReason,
        instance.version,
        instance.branch ? `Git ${instance.branch}` : '',
        pid ? `PID ${pid}` : '',
        instance.current ? 'Current' : '',
      ].filter(Boolean).join(' · ');
      row.append(name, details);
      if (this.savedOnly && instance.url) {
        const label = document.createElement('span');
        label.className = 'server-info-instance-details';
        label.textContent = this.reachability.get(instance.url) ?? '';
        const labels = this.reachabilityLabels.get(instance.url) ?? [];
        labels.push(label); this.reachabilityLabels.set(instance.url, labels);
        row.append(label);
      }
      this.list.append(row);
    }
    const links = [...this.list.querySelectorAll('a')];
    this.select(links.find((link) => link.href === selectedURL) ?? links[0]);
  }

  private select(link?: HTMLAnchorElement): void {
    this.selectedURL = link?.href;
    for (const item of this.list.querySelectorAll('a')) {
      item.classList.toggle('server-info-selected', item === link);
      if (item === link) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    }
    this.filterStatus.textContent = link ? `Selected: ${link.textContent}. ↑ / ↓ to select, Enter to open.`
      : this.instances && (!this.savedOnly || this.instances.length) ? (this.list.children.length ? 'No available server links.' : 'No matching servers.') : '';
  }
}
