import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// Used by `make screenshots` to regenerate the images in docs/screenshots.
// Keep spawned servers independent of developer dotfiles.
process.env.XDG_CONFIG_HOME = join(tmpdir(), 'markport-config-' + randomUUID());

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/screenshots.e2e.ts',
  workers: 1,
  timeout: 30000,
  use: { browserName: 'chromium', headless: true },
});
