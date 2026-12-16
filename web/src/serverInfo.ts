import { editingShortcutTarget, matchesShortcut } from './shortcuts';
import { createToolHelpButton } from './toolButtons';
import { confirmRestart, isRestartID, normalizeRestartCode, readRestartCode, requestRestart, RestartRequestError, saveRestartCode, type RestartManagement } from './serverRestart';

export type InstanceInfo = { rootPath: string; version: string; url: string; current: boolean; pid?: number; branch?: string; unavailableReason?: string; restartId?: string };
export type ServerInfoReply = { rootPath: string; workingDirectory: string; version: string; pid?: number; instances?: InstanceInfo[]; instancesError?: string; management?: RestartManagement };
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
  const candidate = 'management' in info ? info.management : undefined;
  const management: RestartManagement | undefined = candidate && typeof candidate === 'object' && 'id' in candidate && isRestartID(candidate.id)
    && 'access' in candidate && (candidate.access === 'local' || candidate.access === 'code')
    ? { id: candidate.id, access: candidate.access } : undefined;
  return { rootPath: info.rootPath, workingDirectory: info.workingDirectory, version: info.version, pid, instances, instancesError, management };
}

function isPID(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isInstance(value: unknown): value is InstanceInfo {
  if (!value || typeof value !== 'object' || !('rootPath' in value) || typeof value.rootPath !== 'string'
    || !('version' in value) || typeof value.version !== 'string' || !('current' in value) || typeof value.current !== 'boolean'
    || !('url' in value) || typeof value.url !== 'string'
    || ('pid' in value && !isPID(value.pid))
    || ('restartId' in value && !isRestartID(value.restartId))
    || ('branch' in value && typeof value.branch !== 'string')
    || ('unavailableReason' in value && typeof value.unavailableReason !== 'string')) return false;
  if (value.url === '') return 'unavailableReason' in value && typeof value.unavailableReason === 'string';
  try {
    const url = new URL(value.url);
    return url.protocol === 'http:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
      && (url.hostname === 'localhost' || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname));
  } catch { return false; }
}

type SwitchOffer = { instance: InstanceInfo; target: string; version: string };
type SwitchOutcome = 'succeeded' | 'failed' | 'unknown' | 'notStarted';

function switchDescription({ instance, version }: SwitchOffer): string {
  const address = instance.url || (instance.pid ? `PID ${instance.pid}` : '');
  return [instance.rootPath, address, `${instance.version} → ${version}`, instance.current ? 'Current' : ''].filter(Boolean).join(' · ');
}

export class ServerInfo {
  private readonly dialog = document.createElement('dialog');
  private readonly details = document.createElement('dl');
  private readonly message = document.createElement('p');
  private readonly retry = document.createElement('button');
  private readonly restartNotice = document.createElement('p');
  private readonly restartReload = document.createElement('button');
  private readonly switchResults = document.createElement('ul');
  private readonly managementForm = document.createElement('form');
  private readonly codeInput = document.createElement('input');
  private readonly unlock = document.createElement('button');
  private readonly managementStatus = document.createElement('p');
  private readonly switchPanel = document.createElement('section');
  private readonly switchHeading = document.createElement('h3');
  private readonly switchSummary = document.createElement('p');
  private readonly switchTargets = document.createElement('ol');
  private readonly switchNote = document.createElement('p');
  private readonly confirmSwitch = document.createElement('button');
  private readonly cancelSwitch = document.createElement('button');
  private readonly switchAll = document.createElement('button');
  private readonly offers = new Map<string, SwitchOffer>();
  private readonly offerSlots = new Map<string, HTMLSpanElement>();
  private management: RestartManagement | undefined;
  private managementCode: string | undefined;
  private pendingSwitch: { offers: SwitchOffer[]; trigger: HTMLButtonElement } | undefined;
  private offersChecked = false;
  private offerController: AbortController | undefined;
  private restartController: AbortController | undefined;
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
    this.restartNotice.setAttribute('role', 'status'); this.restartNotice.hidden = true; this.restartNotice.tabIndex = -1;
    this.switchResults.className = 'server-info-switch-list'; this.switchResults.hidden = true;
    this.switchResults.setAttribute('aria-label', 'Switch results');
    this.initManagement();
    this.restartReload.type = 'button'; this.restartReload.textContent = 'Reload to use new version'; this.restartReload.hidden = true;
    this.restartReload.addEventListener('click', () => location.reload());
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
    this.filter.addEventListener('input', () => { this.dismissSwitch(); this.renderInstances(); });
    this.servers.append(this.serversHeading, this.switchAll, this.filterLabel, this.filter, this.listMessage, this.filterStatus, this.list);
    const actions = document.createElement('div'); actions.className = 'server-info-actions'; actions.append(this.refresh, this.retry, this.restartReload, close);
    this.dialog.append(heading, this.message, this.details, this.managementForm, this.managementStatus, this.switchPanel, this.servers, this.restartNotice, this.switchResults, actions); document.body.append(this.dialog);
    this.dialog.addEventListener('focusin', (event) => {
      this.focusVersion++;
      if (event.target instanceof HTMLAnchorElement && this.list.contains(event.target)) this.select(event.target);
    });
    this.dialog.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.defaultPrevented) return;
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
    this.dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      if (this.pendingSwitch) this.dismissSwitch(true);
      else this.closeDialog();
    });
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
    this.managementForm.hidden = true; this.managementStatus.hidden = true;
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
      void this.checkInstalledVersions();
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

  dispose(): void {
    this.disposed = true; this.cancel(); this.restartController?.abort();
  }

  private closeDialog(): void {
    this.dialog.close();
    // Restore focus before another keyboard shortcut can target the hidden input.
    this.cancel(); this.restoreFocus();
  }

  private restoreFocus(): void {
    (this.opener.isConnected && !this.opener.closest('[hidden]') ? this.opener : this.button).focus();
  }

  private cancel(): void {
    this.request++; this.controller?.abort(); this.controller = undefined;
    this.offerController?.abort(); this.offerController = undefined;
    this.offers.clear(); this.offersChecked = false; this.updateSwitchActions(); this.dismissSwitch();
    this.codeInput.value = ''; this.codeInput.disabled = false; this.unlock.disabled = false;
  }

  private showSaved(): void {
    const active = document.activeElement;
    const refocus = active === this.retry || active === this.refresh || active === this.filter || this.list.contains(active);
    this.cancel();
    this.details.replaceChildren();
    this.managementForm.hidden = true; this.managementStatus.hidden = true;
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
    if (info.management?.id !== this.management?.id) {
      this.managementCode = info.management?.access === 'code' ? readRestartCode(info.management.id) : undefined;
    }
    this.management = info.management;
    this.managementStatus.hidden = true;
    this.managementForm.hidden = this.management?.access !== 'code' || !!this.managementCode;
    this.renderInstances(selectedURL);
  }

  private renderInstances(selectedURL?: string): void {
    this.list.replaceChildren();
    this.reachabilityLabels.clear(); this.offerSlots.clear();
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
      if (!this.savedOnly && instance.restartId && this.canManage()) {
        const slot = document.createElement('span'); slot.className = 'server-info-version-offer'; slot.hidden = true;
        this.offerSlots.set(instance.restartId, slot);
        row.append(slot);
        this.renderOffer(instance.restartId);
      }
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

  private setRestartNotice(message: string): void {
    this.restartNotice.hidden = !message;
    this.restartNotice.textContent = message;
  }

  private initManagement(): void {
    this.managementForm.className = 'server-info-management-form'; this.managementForm.hidden = true;
    const label = document.createElement('label');
    this.codeInput.id = 'server-info-management-code'; label.htmlFor = this.codeInput.id; label.textContent = 'Server management code';
    const help = createToolHelpButton('Server management code help',
      'Run markport --lan --manage-servers on the server you want to manage from. Enter the code printed in that terminal.');
    const caption = document.createElement('span'); caption.className = 'server-info-management-caption';
    caption.append(label, help);
    this.codeInput.type = 'password'; this.codeInput.autocomplete = 'off'; this.codeInput.spellcheck = false;
    this.codeInput.required = true;
    this.unlock.type = 'submit'; this.unlock.textContent = 'Unlock';
    this.managementForm.append(caption, this.codeInput, this.unlock);
    this.managementForm.addEventListener('submit', (event) => {
      event.preventDefault(); void this.unlockManagement();
    });
    this.managementStatus.setAttribute('role', 'status'); this.managementStatus.hidden = true;

    this.switchPanel.className = 'server-info-confirm-switch'; this.switchPanel.hidden = true;
    this.switchHeading.id = 'server-info-switch-heading';
    this.switchPanel.setAttribute('aria-labelledby', this.switchHeading.id);
    this.switchTargets.className = 'server-info-switch-list';
    this.cancelSwitch.type = 'button'; this.cancelSwitch.textContent = 'Cancel';
    this.cancelSwitch.addEventListener('click', () => this.dismissSwitch(true));
    this.confirmSwitch.type = 'button'; this.confirmSwitch.textContent = 'Restart and switch';
    this.confirmSwitch.addEventListener('click', () => {
      const offers = this.pendingSwitch?.offers;
      if (!offers) return;
      if (offers.length > 1) void this.restartAll(offers);
      else void this.restartInstance(offers[0]);
    });
    const controls = document.createElement('div'); controls.className = 'server-info-actions';
    controls.append(this.cancelSwitch, this.confirmSwitch);
    this.switchPanel.append(this.switchHeading, this.switchSummary, this.switchTargets, this.switchNote, controls);

    this.switchAll.type = 'button'; this.switchAll.className = 'server-info-switch-all'; this.switchAll.hidden = true;
    this.switchAll.addEventListener('click', () => {
      const offers = (this.instances ?? []).flatMap(({ restartId }) => {
        const offer = restartId ? this.offers.get(restartId) : undefined;
        return offer ? [offer] : [];
      });
      offers.sort((a, b) => Number(a.instance.current) - Number(b.instance.current));
      this.showSwitch(offers, this.switchAll);
    });
  }

  private setManagementStatus(message: string): void {
    this.managementStatus.hidden = !message;
    this.managementStatus.textContent = message;
  }

  private canManage(): boolean {
    return this.management?.access === 'local' || (this.management?.access === 'code' && !!this.managementCode);
  }

  private async unlockManagement(): Promise<void> {
    const management = this.management;
    if (management?.access !== 'code' || this.unlock.disabled || !this.controller || this.savedOnly) return;
    const code = normalizeRestartCode(this.codeInput.value);
    if (!code) {
      this.setManagementStatus('Enter the management code shown in the Markport terminal.');
      this.codeInput.focus();
      return;
    }
    const { signal } = this.controller;
    this.unlock.disabled = true; this.codeInput.disabled = true;
    try {
      const reply = await requestRestart(code, { action: 'authorize' }, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
      if (signal.aborted || this.management !== management) return;
      if (reply.state !== 'authorized') throw new Error('Invalid authorization response');
      this.managementCode = code;
      saveRestartCode(management.id, code);
      this.codeInput.value = '';
      this.refresh.focus();
      this.managementForm.hidden = true;
      this.renderInstances(this.selectedURL);
      void this.checkInstalledVersions();
    } catch (error) {
      if (signal.aborted) return;
      this.setManagementStatus(error instanceof RestartRequestError && error.denied
        ? 'That management code did not match. Check the Markport terminal.' : 'Could not unlock server management.');
    } finally {
      if (!signal.aborted) {
        this.unlock.disabled = false; this.codeInput.disabled = false;
        if (!this.managementForm.hidden) this.codeInput.focus();
      }
    }
  }

  private async checkInstalledVersions(): Promise<void> {
    const management = this.management;
    if (!management || !this.canManage() || this.savedOnly) return;
    const entries = this.instances?.flatMap((instance) => instance.restartId ? [{ instance, target: instance.restartId }] : []) ?? [];
    if (!entries.length) return;
    this.offerController?.abort();
    const controller = new AbortController(); this.offerController = controller;
    const signal = controller.signal;
    const code = management.access === 'code' ? this.managementCode : undefined;
    this.offersChecked = false; this.updateSwitchActions();
    this.setManagementStatus('Checking installed versions…');
    let index = 0; let failures = 0; let denied = false;
    const worker = async (): Promise<void> => {
      while (!signal.aborted && !denied && index < entries.length) {
        const entry = entries[index++];
        try {
          const reply = await requestRestart(code, { action: 'check', target: entry.target },
            AbortSignal.any([signal, AbortSignal.timeout(16_000)]));
          if (signal.aborted) return;
          if (reply.state === 'available' && reply.current === entry.instance.version && reply.installed) {
            this.offers.set(entry.target, { ...entry, version: reply.installed });
            this.renderOffer(entry.target);
          } else if (reply.state !== 'unavailable') failures++;
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof RestartRequestError && error.denied) denied = true;
          else failures++;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(entries.length, 4) }, worker));
    if (signal.aborted) return;
    if (denied && management.access === 'code') {
      this.forgetManagementCode(management, code);
      this.setManagementStatus('Enter the current code from the Markport terminal.');
    } else if (denied || failures) {
      this.setManagementStatus('Some installed versions could not be checked. Use Refresh to try again.');
    } else {
      this.setManagementStatus(this.offers.size ? '' : 'No newer installed versions found.');
    }
    this.offersChecked = !denied;
    this.updateSwitchActions();
  }

  private forgetManagementCode(management: RestartManagement, code: string | undefined): void {
    if (this.management?.id !== management.id || this.managementCode !== code) return;
    this.managementCode = undefined; saveRestartCode(management.id);
    this.offerController?.abort();
    this.offers.clear(); this.offersChecked = false; this.updateSwitchActions(); this.dismissSwitch();
    if (this.savedOnly || !this.dialog.open) return;
    this.managementForm.hidden = false;
    this.renderInstances(this.selectedURL);
  }

  private renderOffer(target: string): void {
    const slot = this.offerSlots.get(target);
    const offer = this.offers.get(target);
    if (!slot || !offer || !this.canManage()) return;
    const versions = document.createElement('span'); versions.className = 'server-info-version-pair';
    versions.textContent = `${offer.instance.version} → ${offer.version}`;
    const action = document.createElement('button');
    action.type = 'button'; action.className = 'server-info-restart'; action.textContent = 'Switch version…';
    action.disabled = this.switchInProgress();
    action.addEventListener('click', () => this.showSwitch([offer], action));
    slot.hidden = false; slot.replaceChildren(versions, action);
  }

  private switchInProgress(): boolean {
    return !!this.restartController || !this.restartReload.hidden;
  }

  private updateSwitchActions(): void {
    const disabled = this.switchInProgress();
    this.switchAll.hidden = this.savedOnly || !this.canManage() || !this.offersChecked || this.offers.size < 2;
    this.switchAll.textContent = `Switch all (${this.offers.size})…`;
    this.switchAll.disabled = disabled;
    for (const button of this.list.querySelectorAll<HTMLButtonElement>('.server-info-restart')) button.disabled = disabled;
  }

  private showSwitch(offers: SwitchOffer[], trigger: HTMLButtonElement): void {
    if (trigger.disabled || trigger.hidden || !offers.length) return;
    this.pendingSwitch = { offers, trigger };
    const all = offers.length > 1;
    const { instance, version } = offers[0];
    this.switchHeading.textContent = all ? 'Switch all versions' : 'Switch version';
    this.confirmSwitch.textContent = all ? 'Restart and switch all' : 'Restart and switch';
    this.switchSummary.textContent = all ? `${offers.length} servers will be restarted at their existing URLs.`
      : `${instance.rootPath} — ${instance.version} → ${version}`;
    this.switchTargets.hidden = !all;
    this.switchTargets.replaceChildren(...(all ? offers.map((offer) => {
      const row = document.createElement('li'); row.textContent = switchDescription(offer); return row;
    }) : []));
    if (all) {
      const currentNote = offers.some((offer) => offer.instance.current) ? 'Current will restart last and briefly disconnect this tab. ' : '';
      this.switchNote.textContent = currentNote + 'Keep this tab open until switching is complete.';
    } else {
      this.switchNote.textContent = instance.current
        ? 'Markport will restart at the same URL. This tab will briefly lose its connection.'
        : 'Markport will restart at the same URL.';
    }
    this.switchPanel.hidden = false;
    this.cancelSwitch.focus();
  }

  private dismissSwitch(restoreFocus = false): void {
    const trigger = this.pendingSwitch?.trigger;
    this.pendingSwitch = undefined;
    this.switchPanel.hidden = true;
    if (restoreFocus) (trigger?.isConnected ? trigger : this.filter).focus();
  }

  private async restartInstance(offer: SwitchOffer): Promise<void> {
    const management = this.management;
    if (!management || !this.canManage() || this.savedOnly || this.switchInProgress()) return;
    const code = management.access === 'code' ? this.managementCode : undefined;
    const controller = new AbortController(); this.restartController = controller;
    this.updateSwitchActions();
    this.dismissSwitch();
    this.switchResults.hidden = true; this.switchResults.replaceChildren();
    const { instance, target, version } = offer;
    this.setRestartNotice(`Restarting Markport for ${instance.rootPath}…`);
    this.restartNotice.focus();
    try {
      const result = await confirmRestart(code, target, version, controller.signal);
      if (this.disposed) return;
      if (result.state === 'succeeded' && result.installed === version) {
        this.setRestartNotice(`Markport for ${instance.rootPath} is now running ${result.installed}.`);
        if (instance.current) {
          this.restartReload.hidden = false;
          if (this.dialog.open) this.restartReload.focus();
        } else {
          await this.reloadIfOpen();
        }
      } else {
        this.setRestartNotice(result.message ?? 'Could not verify the restart. Check Server info or the Markport terminal.');
        await this.reloadIfOpen();
      }
    } catch (error) {
      if (this.disposed) return;
      if (error instanceof RestartRequestError && error.denied && management.access === 'code') {
        this.forgetManagementCode(management, code);
      }
      this.setRestartNotice(error instanceof RestartRequestError ? error.message : 'Could not verify the restart.');
    } finally {
      this.restartController = undefined;
      this.updateSwitchActions();
    }
  }

  private async restartAll(offers: SwitchOffer[]): Promise<void> {
    const management = this.management;
    if (!management || !this.canManage() || this.savedOnly || this.switchInProgress()) return;
    const code = management.access === 'code' ? this.managementCode : undefined;
    const controller = new AbortController(); this.restartController = controller;
    const { signal } = controller;
    this.updateSwitchActions();
    this.dismissSwitch();

    const rows = offers.map((offer) => {
      const row = document.createElement('li');
      const status = document.createElement('span');
      status.className = 'server-info-instance-details'; status.textContent = 'Waiting…';
      row.append(switchDescription(offer), status);
      return { row, status };
    });
    this.switchResults.replaceChildren(...rows.map(({ row }) => row));
    this.switchResults.hidden = false;
    const counts: Record<SwitchOutcome, number> = { succeeded: 0, failed: 0, unknown: 0, notStarted: 0 };
    let currentSwitched = false;
    let denied = false;
    try {
      for (const [index, { instance, target, version }] of offers.entries()) {
        if (signal.aborted) return;
        const { status } = rows[index];
        if (denied) {
          status.textContent = 'Not started';
          counts.notStarted++;
          continue;
        }
        this.setRestartNotice(`Switching versions (${index}/${offers.length})`);
        if (index === 0) this.restartNotice.focus();
        status.textContent = 'Restarting…';
        try {
          const result = await confirmRestart(code, target, version, signal);
          if (signal.aborted) return;
          if (result.state === 'succeeded' && result.installed === version) {
            status.textContent = `Switched to ${version}`;
            counts.succeeded++;
            if (instance.current) currentSwitched = true;
          } else if (result.state === 'failed') {
            status.textContent = result.message ? `Failed. ${result.message}` : 'Failed';
            counts.failed++;
          } else {
            status.textContent = result.message || 'Could not verify the restart.';
            counts.unknown++;
          }
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof RestartRequestError && error.denied) {
            denied = true;
            if (management.access === 'code') this.forgetManagementCode(management, code);
            status.textContent = error.outcomeUnknown ? `${error.message} Could not verify the restart.` : error.message;
            counts[error.outcomeUnknown ? 'unknown' : 'failed']++;
          } else {
            status.textContent = 'Could not verify the restart.';
            counts.unknown++;
          }
        }
      }
      this.setRestartNotice(`Switch finished. ${counts.succeeded} succeeded, ${counts.failed} failed, ${counts.unknown} unverified, ${counts.notStarted} not started.`);
      if (currentSwitched) {
        this.restartReload.hidden = false;
        if (this.dialog.open) this.restartReload.focus();
      } else {
        await this.reloadIfOpen();
      }
    } finally {
      this.restartController = undefined;
      this.updateSwitchActions();
    }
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
