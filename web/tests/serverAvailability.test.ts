// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest';
import { createServerAvailability, type Availability } from '../src/serverAvailability';
import { readServerInfo, requestServerInfo } from '../src/serverInfo';

const original = 'a'.repeat(32);
const replacement = 'b'.repeat(32);
const current = { rootPath: '/self', version: 'dev', url: 'http://127.0.0.1:3000/', current: true };
const other = { rootPath: '/other', version: 'dev', url: 'http://127.0.0.1:3001/', current: false };
const newer = { ...other, rootPath: '/newer' };
const reply = (id = original, instances = [current, other], instancesError?: string) => new Response(JSON.stringify({
  rootPath: '/self', workingDirectory: '/', version: 'dev', instances, instancesError,
}), { headers: { 'X-Markport-Instance': id } });

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
let monitor: ReturnType<typeof createServerAvailability>;
let onChange: Mock<(state: Availability) => void>;
const fetchInfo = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  fetchInfo.mockReset();
  vi.stubGlobal('fetch', fetchInfo);
  onChange = vi.fn();
  monitor = createServerAvailability(onChange);
});
afterEach(() => { monitor.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('loads only periodically during healthy watch and preserves the last valid list', async () => {
  fetchInfo.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply(original, [current], 'Discovery failed'))
    .mockResolvedValueOnce(reply(original, [current]));
  monitor.start(); await tick();
  expect(monitor.saved).toEqual([other]);
  monitor.onWatch(); await tick(119_999);
  expect(fetchInfo).toHaveBeenCalledTimes(1);
  await tick(1); expect(monitor.saved).toEqual([other]);
  await tick(120_000); expect(monitor.saved).toEqual([]);
  expect(fetchInfo).toHaveBeenCalledTimes(3);
  expect(onChange).not.toHaveBeenCalled();
});

it('coalesces SSE errors and does not count HTTP errors or malformed JSON as misses', async () => {
  fetchInfo.mockResolvedValueOnce(reply())
    .mockRejectedValueOnce(new TypeError('transient'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response('not JSON'));
  monitor.start(); await tick();
  monitor.onSSEError(); monitor.onSSEError(); await tick();
  expect(fetchInfo).toHaveBeenCalledTimes(2);
  monitor.onSSEError(); await tick(1_500);
  expect(fetchInfo).toHaveBeenCalledTimes(3);
  monitor.onSSEError(); monitor.onSSEError(); await tick(14_999);
  expect(fetchInfo).toHaveBeenCalledTimes(3);
  await tick(1); expect(fetchInfo).toHaveBeenCalledTimes(4);
  expect(monitor.state).toBe('normal');
  expect(monitor.saved).toEqual([other]);
});

it('reports offline after three network failures and recovers when the same server responds', async () => {
  fetchInfo.mockResolvedValueOnce(reply()).mockRejectedValue(new TypeError('offline'));
  monitor.start(); await tick();
  monitor.onSSEError(); await tick(); await tick(2_999);
  expect(monitor.state).toBe('normal');
  await tick(1);
  expect(monitor.state).toBe('offline');
  expect(monitor.saved).toEqual([other]);
  fetchInfo.mockResolvedValueOnce(reply(original, [newer]));
  await tick(9_999); expect(monitor.state).toBe('offline');
  await tick(1);
  expect(onChange.mock.calls).toEqual([['offline'], ['normal']]);
  expect(monitor.saved).toEqual([newer]);
});

it('bounds unanswered requests and stops pending work on disposal', async () => {
  const signals: AbortSignal[] = [];
  fetchInfo.mockImplementation((_input, opts) => new Promise((_resolve, reject) => {
    const signal = opts!.signal!;
    signals.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  monitor.start(); monitor.onSSEError();
  await tick(14_999); expect(monitor.state).toBe('normal');
  await tick(1); expect(monitor.state).toBe('offline');
  expect(signals).toHaveLength(3);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  monitor.onWatch(); await tick(); expect(signals).toHaveLength(4);
  monitor.dispose(); await tick(120_000);
  expect(signals).toHaveLength(4); expect(signals[3].aborted).toBe(true);
});

it('requires a different valid instance header and keeps the original list until acknowledgment', async () => {
  fetchInfo.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply('', [newer]))
    .mockResolvedValueOnce(reply(replacement, [newer]))
    .mockResolvedValueOnce(reply(replacement, [newer]));
  monitor.start(); await tick();
  monitor.onSSEError(); await tick();
  expect(monitor.state).toBe('normal'); expect(monitor.saved).toEqual([other]);
  monitor.observeTreeInstance(replacement); await tick();
  expect(monitor.state).toBe('replaced'); expect(monitor.saved).toEqual([other]);
  monitor.acceptReplacement();
  expect(monitor.state).toBe('normal'); expect(monitor.saved).toBeUndefined();
  await tick();
  expect(monitor.saved).toEqual([newer]);
  expect(onChange.mock.calls).toEqual([['replaced'], ['normal']]);
});

it('uses the startup tree header if discovery fails before the server is replaced', async () => {
  fetchInfo.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(reply(replacement, [newer]));
  monitor.observeTreeInstance(original);
  monitor.start(); await tick(1_500);
  expect(monitor.state).toBe('replaced'); expect(monitor.saved).toBeUndefined();
});

it('does not overwrite a newer foreground discovery with an older background result', async () => {
  let finish!: (response: Response) => void;
  fetchInfo.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce(reply(original, [newer]));
  monitor.start();
  const sample = await requestServerInfo(new AbortController().signal);
  monitor.store(await readServerInfo(sample.response), sample);
  finish(reply()); await tick();
  expect(monitor.saved).toEqual([newer]);
});
