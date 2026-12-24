const storageKey = 'markport-server-management-code';
const idPattern = /^[a-f0-9]{32}$/;
const codePattern = /^[a-f0-9]{16}$/;

export type RestartManagement = { id: string; access: 'local' | 'code' };
type RestartRequest =
  | { action: 'authorize' }
  | { action: 'check' | 'stop'; target: string }
  | { action: 'start'; target: string; version: string; operation: string }
  | { action: 'status'; operation: string };
type RestartReply = { state: string; current?: string; installed?: string; message?: string };

export function isRestartID(value: unknown): value is string {
  return typeof value === 'string' && idPattern.test(value);
}

export function normalizeRestartCode(value: string): string | undefined {
  const code = value.trim().replaceAll('-', '').toLowerCase();
  return codePattern.test(code) ? code : undefined;
}

export function readRestartCode(id: string): string | undefined {
  try {
    const record = sessionStorage.getItem(storageKey);
    if (record?.startsWith(id + '.')) return normalizeRestartCode(record.slice(id.length + 1));
  } catch { /* Storage may be disabled. */ }
  return undefined;
}

export function saveRestartCode(id: string, code?: string): void {
  try {
    if (code) sessionStorage.setItem(storageKey, id + '.' + code);
    else if (readRestartCode(id)) sessionStorage.removeItem(storageKey);
  } catch { /* The code can still be used in this page. */ }
}

export class RestartRequestError extends Error {
  constructor(message: string, readonly denied: boolean, readonly outcomeUnknown = false) { super(message); }
}

export async function requestRestart(code: string | undefined, request: RestartRequest, signal: AbortSignal): Promise<RestartReply> {
  const response = await fetch('/api/server-restart', {
    method: 'POST', cache: 'no-store', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', ...(code ? { 'X-Markport-Control': code } : {}) },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    const denied = response.status === 403;
    throw new RestartRequestError(denied ? 'Server management was not authorized.' : 'Cannot contact the Markport launcher.', denied);
  }
  const reply: unknown = await response.json();
  if (!reply || typeof reply !== 'object' || !('state' in reply) || typeof reply.state !== 'string') {
    throw new Error('Invalid restart response.');
  }
  return {
    state: reply.state,
    current: 'current' in reply && typeof reply.current === 'string' ? reply.current : undefined,
    installed: 'installed' in reply && typeof reply.installed === 'string' ? reply.installed : undefined,
    message: 'message' in reply && typeof reply.message === 'string' ? reply.message : undefined,
  };
}

export async function confirmRestart(code: string | undefined, target: string, version: string, signal: AbortSignal): Promise<RestartReply> {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const operation = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  try {
    const result = await requestRestart(code, { action: 'start', target, operation, version },
      AbortSignal.any([signal, AbortSignal.timeout(16_000)]));
    if (result.state !== 'pending') return result;
  } catch (error) {
    if (error instanceof RestartRequestError || signal.aborted) throw error;
    // The Current worker may have closed its connection before delivering the
    // response. Check the preallocated operation ID without sending start again.
  }
  const until = performance.now() + 65_000;
  while (!signal.aborted && performance.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (signal.aborted) break;
    try {
      const result = await requestRestart(code, { action: 'status', operation }, AbortSignal.any([signal, AbortSignal.timeout(2_000)]));
      if (result.state !== 'pending' && result.state !== 'unknown') return result;
    } catch (error) {
      if (error instanceof RestartRequestError && error.denied) {
        throw new RestartRequestError(error.message, true, true);
      }
      // A Current handoff can temporarily make the HTTP endpoint unavailable.
    }
  }
  return { state: 'unknown', message: 'Could not verify the restart. Check Server info or the Markport terminal.' };
}
