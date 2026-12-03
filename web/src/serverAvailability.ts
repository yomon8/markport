import { readServerInfo, requestServerInfo, type InstanceInfo, type ServerInfoReply, type ServerInfoResponse } from './serverInfo';

export type Availability = 'normal' | 'offline' | 'replaced';

const discoveryInterval = 120_000;
const errorCooldown = 15_000;
const recoveryInterval = 10_000;
// Three misses spaced apart absorb brief disconnects. Keep each deadline above
// /api/info's local branch check and two-second discovery budget.
const missesUntilOffline = 3;
const retryInterval = 1_500;
const requestTimeout = 4_000;

export function createServerAvailability(onChange: (state: Availability) => void) {
  let state: Availability = 'normal';
  let original = '';
  let replacement = '';
  let observedDifferent = '';
  let saved: InstanceInfo[] | undefined;
  let savedSequence = 0;
  let misses = 0;
  let checking = false;
  let lastHealthResponse = -Infinity;
  let lastRequest = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Infinity;
  let active: AbortController | undefined;
  let refreshAfterProbe = false;
  let disposed = false;

  function setState(next: Availability): void {
    if (next === state) return;
    state = next;
    onChange(state);
  }
  function store(info: ServerInfoReply, sample: ServerInfoResponse): void {
    if (disposed || !sample.instance) return;
    original ||= sample.instance;
    if (sample.instance !== original || sample.sequence < savedSequence
      || info.instancesError !== undefined || !info.instances) return;
    saved = info.instances.filter((instance) => !instance.current);
    savedSequence = sample.sequence;
  }
  function clearTimer(): void {
    clearTimeout(timer); timer = undefined; due = Infinity;
  }
  function schedule(delay: number, visibleOnly = false): void {
    if (disposed || active || Date.now() + delay >= due) return;
    clearTimer();
    due = Date.now() + delay;
    timer = setTimeout(() => {
      clearTimer();
      if (!visibleOnly || !document.hidden) void probe();
    }, delay);
  }
  function scheduleNext(): void {
    if (state === 'offline') schedule(recoveryInterval);
    else if (misses) schedule(retryInterval);
    else if (checking) schedule(Math.max(0, lastHealthResponse + errorCooldown - Date.now()));
    else if (!document.hidden) schedule(discoveryInterval, true);
  }
  async function probe(): Promise<void> {
    if (disposed || active) return;
    const controller = new AbortController();
    active = controller;
    lastRequest = Date.now();
    const timeout = setTimeout(() => controller.abort(), requestTimeout);
    try {
      let sample: ServerInfoResponse;
      try {
        sample = await requestServerInfo(controller.signal);
      } catch {
        if (active !== controller || disposed) return;
        misses++;
        if (misses >= missesUntilOffline) setState('offline');
        return;
      }
      if (active !== controller || disposed) return;
      misses = 0;
      if (checking) lastHealthResponse = Date.now();
      checking = false;
      if (sample.response.ok && sample.instance) {
        original ||= sample.instance;
        replacement = sample.instance === original ? '' : sample.instance;
        if (sample.instance === observedDifferent) refreshAfterProbe = false;
        if (!refreshAfterProbe) observedDifferent = replacement;
        setState(replacement ? 'replaced' : 'normal');
      }
      try {
        const info = await readServerInfo(sample.response);
        if (active === controller && !controller.signal.aborted) store(info, sample);
      } catch { /* An HTTP response still proves the port responded. */ }
    } finally {
      clearTimeout(timeout);
      if (active === controller) {
        active = undefined;
        if (refreshAfterProbe) { refreshAfterProbe = false; schedule(0); }
        else scheduleNext();
      }
    }
  }
  function observeTreeInstance(instance: string): void {
    if (disposed || !instance) return;
    if (!original) original = instance;
    if (instance === original || instance === replacement || instance === observedDifferent) return;
    observedDifferent = instance;
    if (active) refreshAfterProbe = true;
    else schedule(0);
  }
  function onSSEError(): void {
    if (disposed || checking || misses || state === 'offline') return;
    checking = true;
    schedule(Math.max(0, lastHealthResponse + errorCooldown - Date.now()));
  }
  function onWatch(): void {
    if (disposed) return;
    if (checking || misses || state === 'offline' || Date.now() - lastRequest >= discoveryInterval) schedule(0);
  }
  function onVisible(): void {
    if (state === 'offline' || Date.now() - lastRequest >= discoveryInterval) schedule(0);
  }
  function acceptReplacement(): void {
    if (disposed || state !== 'replaced' || !replacement) return;
    active?.abort(); active = undefined;
    clearTimer();
    original = replacement;
    replacement = observedDifferent = '';
    saved = undefined; savedSequence = 0;
    misses = 0; checking = false; refreshAfterProbe = false;
    setState('normal');
    schedule(0);
  }

  return {
    start: () => { clearTimer(); void probe(); },
    onSSEError, onWatch, onVisible, observeTreeInstance, acceptReplacement,
    store,
    get state() { return state; },
    get saved() { return saved; },
    dispose: () => {
      disposed = true; clearTimer(); active?.abort(); active = undefined;
    },
  };
}
