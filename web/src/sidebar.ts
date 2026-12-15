import { shortcutText } from './shortcuts';

export function createSidebar(sidebar: HTMLElement, drawerToggle: HTMLButtonElement, desktopToggle: HTMLButtonElement) {
  const narrow = matchMedia('(max-width: 700px)');
  const lifetime = new AbortController();
  const backdrop = document.createElement('div');
  backdrop.id = 'sidebar-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');
  sidebar.before(backdrop);
  let collapsed = false;
  let drawerOpen = false;

  function sync(): void {
    const open = narrow.matches && drawerOpen;
    sidebar.classList.toggle('collapsed', !narrow.matches && collapsed);
    sidebar.classList.toggle('open', open);
    sidebar.inert = narrow.matches ? !open : collapsed;
    backdrop.hidden = !open;
    for (const [button, expanded, label] of [
      [drawerToggle, open, open ? 'Close file list' : 'Open file list'],
      [desktopToggle, !collapsed, collapsed ? 'Expand sidebar' : 'Collapse sidebar'],
    ] as const) {
      button.setAttribute('aria-controls', sidebar.id);
      button.setAttribute('aria-expanded', String(expanded));
      button.setAttribute('aria-label', label);
      button.title = `${label} (${shortcutText('sidebar')})`;
    }
  }

  function open(): void {
    if (narrow.matches) drawerOpen = true;
    else collapsed = false;
    sync();
  }

  function closeDrawer(restoreFocus = false): boolean {
    if (!drawerOpen) return false;
    if (narrow.matches && (restoreFocus || sidebar.contains(document.activeElement))) {
      drawerToggle.focus({ preventScroll: true });
    }
    drawerOpen = false;
    sync();
    return true;
  }

  function toggle(): void {
    if (narrow.matches) {
      if (drawerOpen) closeDrawer(true);
      else open();
    } else {
      if (!collapsed && sidebar.contains(document.activeElement)) desktopToggle.focus();
      collapsed = !collapsed;
      sync();
    }
  }

  const options = { signal: lifetime.signal };
  drawerToggle.addEventListener('click', toggle, options);
  desktopToggle.addEventListener('click', toggle, options);
  backdrop.addEventListener('click', () => closeDrawer(true), options);
  narrow.addEventListener('change', () => {
    const sidebarFocused = sidebar.contains(document.activeElement);
    drawerOpen = false;
    if (sidebarFocused && (narrow.matches || collapsed)) {
      (narrow.matches ? drawerToggle : desktopToggle).focus();
    }
    sync();
  }, options);
  sync();
  return { open, closeDrawer, toggle, dispose: () => lifetime.abort() };
}
