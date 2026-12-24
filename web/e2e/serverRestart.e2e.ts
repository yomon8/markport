import { openAppSettings } from './uiHelpers';
import { expect, test } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const oldVersion = 'v1.2.3';
const newVersion = 'v1.2.4';
const binary = process.platform === 'win32' ? 'markport.exe' : 'markport';
const workingDir = resolve('..');
let temp: string;
const processes: ChildProcess[] = [];

async function launch(path: string, root: string, manage: boolean, lanAddress?: string, extra: string[] = [], configHome = join(temp, 'empty')): Promise<{ url: string; code: string }> {
  const cache = join(temp, 'cache');
  const args = [root, ...extra, '--auto-port', '--title', 'Restart test', ...(lanAddress ? ['--lan'] : []), ...(manage ? ['--manage-servers'] : [])];
  const server = spawn(path, args, {
    env: { ...process.env, XDG_CONFIG_HOME: configHome, XDG_CACHE_HOME: cache, HOME: cache, LOCALAPPDATA: cache },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  processes.push(server);
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: server.stdout });
    let url = '';
    const timeout = setTimeout(() => finish(new Error('Markport did not announce startup')), 10_000);
    const finish = (error: Error): void => {
      clearTimeout(timeout); lines.close(); reject(error);
    };
    const ready = (code: string): void => { clearTimeout(timeout); lines.close(); resolve({ url, code }); };
    server.once('error', finish);
    server.once('exit', () => finish(new Error('Markport exited before startup completed')));
    lines.on('line', (line) => {
      if (line.startsWith('http://')) {
        const address = new URL(line);
        if (lanAddress) address.hostname = lanAddress;
        url = address.href;
        if (!lanAddress || !manage) ready('');
      }
      const prefix = 'Server management code: ';
      if (url && line.startsWith(prefix)) ready(line.slice(prefix.length));
    });
  });
}

async function replaceInstalled(path: string, newer: string): Promise<void> {
  const staged = path + '.staged';
  await copyFile(newer, staged);
  await rename(path, path + '.previous');
  await rename(staged, path);
}

test.beforeAll(async () => {
  test.setTimeout(90_000);
  temp = await mkdtemp(join(tmpdir(), 'markport-restart-e2e-'));
  for (const version of [oldVersion, newVersion, 'dev']) {
    await mkdir(join(temp, version));
    const ldflags = version === 'dev' ? [] : ['-ldflags', `-X github.com/markport/markport/internal/cli.Version=${version}`];
    execFileSync('go', ['build', ...ldflags,
      '-o', join(temp, version, binary), './cmd/markport'], { cwd: workingDir, timeout: 40_000 });
  }
});

test.afterEach(async () => {
  await Promise.all(processes.splice(0).map(async (server) => {
    if (server.exitCode !== null || server.signalCode !== null) return;
    const stopped = new Promise((done) => server.once('exit', done));
    server.kill('SIGTERM'); await stopped;
  }));
});

test.afterAll(async () => {
  if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 5 });
});

test('stops only the selected dev server without requiring a target opt-in', async ({ page, request }) => {
  const manager = join(temp, 'stop-manager');
  const target = join(temp, 'stop-target');
  await mkdir(manager); await mkdir(target);
  const current = await launch(join(temp, oldVersion, binary), manager, true);
  const other = await launch(join(temp, 'dev', binary), target, false);
  const targetLauncher = processes[1];
  const initial = await (await request.get(other.url + 'api/info')).json() as { pid: number; instances: { stopId?: string }[] };
  expect(initial.instances.every((instance) => !instance.stopId)).toBe(true);
  await page.goto(current.url);
  await openAppSettings(page);
  await page.getByRole('button', { name: 'Server info' }).click();
  const info = page.getByRole('dialog', { name: 'Server info' });
  const stop = info.getByRole('button', { name: 'Stop…' });
  await expect(stop).toHaveCount(1);
  await stop.click();
  const panel = info.getByRole('region', { name: 'Stop this server?' });
  await expect(panel).toContainText(target);
  await expect(panel).toContainText(other.url);
  await expect(panel).toContainText(`PID ${initial.pid}`);
  await expect(panel.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(stop).toBeFocused();
  expect((await request.get(other.url + 'api/info')).ok()).toBe(true);
  await stop.click();
  await panel.getByRole('button', { name: 'Stop server' }).click();
  await expect(info.getByText(`Stopped Markport for ${target}.`)).toBeVisible();
  await expect(info.getByRole('listitem')).toHaveCount(1);
  await expect(info.getByRole('listitem')).toContainText('Current');
  await expect.poll(() => targetLauncher.exitCode).toBe(0);
  await expect(request.get(other.url + 'api/info')).rejects.toThrow();
  expect((await request.get(current.url + 'api/info')).ok()).toBe(true);
});

test('switches another server and Current with an installed version through the normal URL', async ({ page, request }) => {
  const roots = ['current-notes', 'other-notes'];
  const fixtures = await Promise.all(roots.map(async (name) => {
    const root = join(temp, name);
    const install = join(temp, name + '-install');
    await mkdir(root); await mkdir(install);
    await writeFile(join(root, 'README.md'), '# Restart fixture\n');
    const path = join(install, binary);
    await copyFile(join(temp, oldVersion, binary), path);
    const config = join(install, 'config.toml');
    await writeFile(config, '[ui]\ntheme="nord"');
    return { root, path, config };
  }));
  // Finish copying all executables before any child processes can inherit writable handles.
  const servers = await Promise.all(fixtures.map(async ({ root, path, config }, index) => {
    const started = await launch(path, root, index === 0, undefined, ['--config', config]);
    await writeFile(config, '[ui]\ntheme="light"');
    return { ...started, path };
  }));
  const [current, other] = servers;
  const initial = (await (await request.get(other.url + 'api/info')).json()) as { pid: number; management?: unknown };
  expect(initial.management).toBeUndefined();
  const action = 'Switch version…';

  await page.goto(current.url + '?path=README.md');
  await openAppSettings(page);
  await page.getByRole('button', { name: 'Server info' }).click();
  const info = page.getByRole('dialog', { name: 'Server info' });
  await expect(info.getByText(oldVersion, { exact: true })).toBeVisible();
  await expect(info.getByText('No newer installed versions found.')).toBeVisible();
  await expect(info.getByRole('button', { name: action })).toHaveCount(0);
  await expect(info.getByLabel('Server management code', { exact: true })).not.toBeVisible();

  const otherRow = info.getByRole('listitem').filter({ hasText: 'other-notes' });
  const refresh = info.getByRole('button', { name: 'Refresh', exact: true });
  await replaceInstalled(other.path, join(temp, newVersion, binary));
  await refresh.click();
  const otherAction = otherRow.getByRole('button', { name: action });
  await expect(otherRow.getByText(`${oldVersion} → ${newVersion}`, { exact: true })).toBeVisible();
  await expect(info.getByRole('button', { name: action })).toHaveCount(1);
  await otherAction.click();
  const panel = info.getByRole('region', { name: 'Switch version' });
  await expect(panel).toContainText('other-notes');
  await expect(panel).not.toContainText('briefly lose');
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(otherAction).toBeFocused();
  await otherAction.click();
  await panel.getByRole('button', { name: 'Restart and switch' }).click();
  await expect(info.getByText('is now running ' + newVersion, { exact: false })).toBeVisible();
  await expect(otherRow).toContainText(newVersion);
  const updated = (await (await request.get(other.url + 'api/info')).json()) as { pid: number; version: string };
  expect(updated.pid).not.toBe(initial.pid);
  expect(updated.version).toBe(newVersion);

  await replaceInstalled(current.path, join(temp, newVersion, binary));
  await refresh.click();
  const currentRow = info.getByRole('listitem').filter({ hasText: 'current-notes' });
  await currentRow.getByRole('button', { name: action }).click();
  await expect(panel).toContainText('This tab will briefly lose its connection.');
  await panel.getByRole('button', { name: 'Restart and switch' }).click();
  await expect(info.getByText('is now running ' + newVersion, { exact: false })).toBeVisible();
  const reload = info.getByRole('button', { name: 'Reload to use new version' });
  await expect(reload).toBeFocused();
  await reload.click();
  await expect(page).toHaveURL(current.url + '?path=README.md');
  await expect(page.locator('#content h1')).toHaveText('Restart fixture');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'nord');
  await openAppSettings(page);
  await page.getByRole('button', { name: 'Server info' }).click();
  await expect(info.getByText(newVersion, { exact: true })).toBeVisible();
  await expect(info.getByText('No newer installed versions found.')).toBeVisible();
});

test('switches all eligible servers, including filtered rows, with Current last', async ({ page, request }) => {
  const names = ['batch-current', 'batch-first', 'batch-second', 'batch-up-to-date', 'batch-dev'];
  const fixtures = await Promise.all(names.map(async (name, index) => {
    const root = join(temp, name);
    const install = join(temp, name + '-install');
    await mkdir(root); await mkdir(install);
    await writeFile(join(root, 'README.md'), `# ${name}\n`);
    const path = join(install, binary);
    const version = index < 3 ? oldVersion : index === 3 ? newVersion : 'dev';
    await copyFile(join(temp, version, binary), path);
    return { path, root, version };
  }));
  const servers = await Promise.all(fixtures.map(async (fixture, index) => ({
    ...fixture, ...await launch(fixture.path, fixture.root, index === 0),
  })));
  const [current] = servers;
  await Promise.all(servers.slice(0, 3).map(({ path }) => replaceInstalled(path, join(temp, newVersion, binary))));

  const initial = await (await request.get(current.url + 'api/info')).json() as {
    instances: { rootPath: string; restartId?: string }[];
  };
  const starts: string[] = [];
  page.on('request', (req) => {
    if (new URL(req.url()).pathname !== '/api/server-restart') return;
    const body = req.postDataJSON() as { action: string; target: string };
    if (body.action === 'start') starts.push(body.target);
  });
  const currentPage = current.url + '?path=README.md';
  await page.goto(currentPage);
  await openAppSettings(page);
  await page.getByRole('button', { name: 'Server info' }).click();
  const info = page.getByRole('dialog', { name: 'Server info' });
  await info.getByRole('searchbox').fill('batch-first');
  const all = info.getByRole('button', { name: 'Switch all (3)…' });
  await all.click();
  const confirmation = info.getByRole('region', { name: 'Switch all versions' });
  const targets = confirmation.getByRole('listitem');
  await expect(targets).toHaveCount(3);
  await expect(targets.nth(0)).toContainText('batch-first');
  await expect(targets.nth(1)).toContainText('batch-second');
  await expect(targets.nth(2)).toContainText('Current');
  await confirmation.getByRole('button', { name: 'Restart and switch all' }).click();
  await expect(info.getByText('3 succeeded, 0 failed', { exact: false })).toBeVisible();
  await expect(info.getByRole('list', { name: 'Switch results' }).getByText('Switched to ' + newVersion)).toHaveCount(3);
  expect(starts).toEqual([servers[1], servers[2], current].map(({ root }) =>
    initial.instances.find(({ rootPath }) => rootPath === root)?.restartId));

  for (const [index, server] of servers.entries()) {
    const updated = await request.get(server.url + 'api/info');
    expect(updated.ok()).toBe(true);
    expect(await updated.json()).toMatchObject({ rootPath: server.root, version: index < 3 ? newVersion : server.version });
  }
  await info.getByRole('button', { name: 'Reload to use new version' }).click();
  await expect(page).toHaveURL(currentPage);
  await expect(page.locator('#content h1')).toHaveText('batch-current');
});

test('the normal LAN URL requires the terminal code once in the browser tab', async ({ page }) => {
  const ip = Object.values(networkInterfaces()).flat().find((entry) => entry?.family === 'IPv4' && !entry.internal)?.address;
  test.skip(!ip, 'A non-loopback IPv4 interface is required');
  const root = join(temp, 'lan-notes');
  const install = join(temp, 'lan-install');
  await mkdir(root); await mkdir(install);
  const path = join(install, binary);
  await copyFile(join(temp, oldVersion, binary), path);
  const { url, code } = await launch(path, root, true, ip);
  await replaceInstalled(path, join(temp, newVersion, binary));

  await page.goto(url);
  await openAppSettings(page);
  await page.getByRole('button', { name: 'Server info' }).click();
  const info = page.getByRole('dialog', { name: 'Server info' });
  const current = info.getByRole('listitem').filter({ hasText: 'lan-notes' });
  const action = current.getByRole('button', { name: 'Switch version…' });
  const input = info.getByLabel('Server management code', { exact: true });
  const unlock = info.getByRole('button', { name: 'Unlock' });
  await expect(info.getByText(oldVersion, { exact: true })).toBeVisible();
  await expect(action).toHaveCount(0);
  const help = info.getByRole('button', { name: 'Server management code help' });
  const tip = info.getByRole('tooltip');
  await help.hover();
  await expect(tip).toContainText('markport --lan --manage-servers');
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);
  await help.focus();
  await expect(tip).toBeVisible();
  await help.press('Escape');
  await expect(tip).toHaveCount(0);
  await expect(info).toBeVisible();
  await help.press('Enter');
  await expect(tip).toBeVisible();
  await input.fill((code.startsWith('0') ? '1' : '0') + code.slice(1));
  await unlock.click();
  await expect(info.getByText('That management code did not match.', { exact: false })).toBeVisible();
  await expect(action).toHaveCount(0);
  await input.fill(code);
  await unlock.click();
  await expect(action).toBeVisible();
  await expect(page).toHaveURL(url);
  await info.getByRole('button', { name: 'Close', exact: true }).click();
  await openAppSettings(page);
  await page.getByRole('button', { name: 'Server info' }).click();
  await expect(input).not.toBeVisible();
  await action.click();
  await info.getByRole('button', { name: 'Restart and switch' }).click();
  await expect(info.getByText('is now running ' + newVersion, { exact: false })).toBeVisible();
  await info.getByRole('button', { name: 'Reload to use new version' }).click();
  await expect(page).toHaveURL(url);
  await openAppSettings(page);
  await page.getByRole('button', { name: 'Server info' }).click();
  await expect(info.getByText(newVersion, { exact: true })).toBeVisible();
  await expect(input).not.toBeVisible();
});

test('a dev server with --lan and --manage-servers can switch a stable server', async ({ page }) => {
  const ip = Object.values(networkInterfaces()).flat().find((entry) => entry?.family === 'IPv4' && !entry.internal)?.address;
  test.skip(!ip, 'A non-loopback IPv4 interface is required');
  const root = join(temp, 'dev-manager');
  const target = join(temp, 'dev-managed-target');
  const install = join(temp, 'dev-managed-install');
  await mkdir(root); await mkdir(target); await mkdir(install);

  const targetPath = join(install, binary);
  await copyFile(join(temp, oldVersion, binary), targetPath);
  await launch(targetPath, target, false, ip);
  await replaceInstalled(targetPath, join(temp, newVersion, binary));

  const { url, code } = await launch(join(temp, 'dev', binary), root, true, ip);
  await page.goto(url);
  await openAppSettings(page);
  await page.getByRole('button', { name: 'Server info' }).click();
  const info = page.getByRole('dialog', { name: 'Server info' });
  await expect(info.getByText('dev', { exact: true })).toBeVisible();
  await info.getByLabel('Server management code', { exact: true }).fill(code);
  await info.getByRole('button', { name: 'Unlock' }).click();

  const targetRow = info.getByRole('listitem').filter({ hasText: 'dev-managed-target' });
  const currentRow = info.getByRole('listitem').filter({ hasText: 'dev-manager' });
  const switchVersion = 'Switch version…';
  await expect(targetRow.getByText(`${oldVersion} → ${newVersion}`, { exact: true })).toBeVisible();
  await expect(currentRow.getByRole('button', { name: switchVersion })).toHaveCount(0);
  await targetRow.getByRole('button', { name: switchVersion }).click();
  await info.getByRole('button', { name: 'Restart and switch' }).click();
  await expect(info.getByText('is now running ' + newVersion, { exact: false })).toBeVisible();
  await expect(info.getByText('dev', { exact: true })).toBeVisible();
  await targetRow.getByRole('button', { name: 'Stop…' }).click();
  await info.getByRole('button', { name: 'Stop server' }).click();
  await expect(info.getByText(`Stopped Markport for ${target}.`)).toBeVisible();
  await expect(targetRow).toHaveCount(0);
});

test('user config sets UI defaults without persisting them and can be skipped', async ({ page, request }) => {
  const root = join(temp, 'configured');
  const base = join(temp, 'settings');
  await mkdir(root);
  await mkdir(join(base, 'markport'), { recursive: true });
  await writeFile(join(base, 'markport', 'config.toml'), '[ui]\ntheme="nord"\ncontent_width="wide"\nwrap_code=true\nwrap_tables=true');
  await writeFile(join(root, 'README.md'), '# Notes\n\n    example\n\n| A |\n|---|\n| B |');
  const path = join(temp, 'dev', binary);
  const { url } = await launch(path, root, false, undefined, [], base);
  await page.goto(url + '?path=README.md');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'nord');
  await expect(page.locator('html')).toHaveAttribute('data-content-width', 'wide');
  await expect(page.locator('.code-wrap-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.table-wrap-toggle')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => localStorage.getItem('markport-theme'))).toBeNull();
  await page.locator('.code-wrap-toggle').click();
  await page.reload();
  await expect(page.locator('.code-wrap-toggle')).toHaveAttribute('aria-pressed', 'false');
  const skipped = await launch(path, root, false, undefined, ['--no-config'], base);
  expect(await (await request.get(skipped.url + 'api/config')).json()).not.toHaveProperty('ui');
});
