import { diffURL, type Change } from './diff';
import type { AppMode } from './navigation';
import { editingShortcutTarget, matchesShortcut } from './shortcuts';
import { createVimKeys, scrollVim, vimBlocked } from './vimNavigation';

type GlobalShortcutDeps = {
  main: HTMLElement;
  rightPane: HTMLElement;
  outline: HTMLElement;
  sidebarControls: { toggle: () => void; closeDrawer: (restoreFocus?: boolean) => boolean };
  pasteToggle: HTMLButtonElement;
  openTheme: () => void;
  openCommands: () => void;
  toggleReadingFocus: () => void;
  closeReadingFocus: () => boolean;
  activePane: () => 'left' | 'right';
  selected: () => string;
  selectedMode: () => AppMode;
  selectedBase: () => string;
  onlyUnreviewed: () => boolean;
  diffNeighbor: (path: string, direction: -1 | 1, unreviewedOnly: boolean) => Change | undefined;
  markReviewedAndNext: () => void;
  navigate: (url: string) => void;
  focusSearch: (mode: 'files' | 'contents') => void;
  cycleContentWidth: () => void;
  openServerInfo: () => void;
  openShortcutHelp: () => void;
  closeOverlays: () => void;
};

export function registerGlobalShortcuts(deps: GlobalShortcutDeps): () => void {
  const lifetime = new window.AbortController();
  const { signal } = lifetime;
  const vimKeys = createVimKeys();
  document.addEventListener('focusin', vimKeys.reset, { signal });
  window.addEventListener('blur', vimKeys.reset, { signal });
  window.addEventListener('popstate', vimKeys.reset, { signal });

  window.addEventListener('keydown', (event) => {
    const target = event.target;
    if (deps.selectedMode() === 'paste' || vimBlocked() || (target instanceof Element && target.closest('#sidebar, #sidebar-resize, #split-resize'))) {
      vimKeys.reset();
    } else if (scrollVim(deps.activePane() === 'right' ? deps.rightPane : deps.main, vimKeys.read(event))) {
      event.preventDefault();
      return;
    }
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (document.querySelector('dialog[open]')) return;
    if (matchesShortcut(event, 'close') && (deps.closeReadingFocus() || deps.sidebarControls.closeDrawer(true))) {
      event.preventDefault();
      return;
    }
    const editing = editingShortcutTarget(event.target);
    const inSearch = event.target instanceof HTMLElement && Boolean(event.target.closest('#files-panel form'));
    if ((!editing || inSearch) && (matchesShortcut(event, 'contentSearch') || ((event.ctrlKey || event.metaKey) && matchesShortcut(event, 'search')))) {
      event.preventDefault();
      deps.focusSearch(matchesShortcut(event, 'contentSearch') ? 'contents' : 'files');
      return;
    }
    if (matchesShortcut(event, 'commandPalette')) {
      event.preventDefault();
      if (!event.repeat) deps.openCommands();
      return;
    }
    if (editing) return;
    if (matchesShortcut(event, 'readingFocus') && !event.repeat) {
      deps.toggleReadingFocus();
      return;
    }

    if (matchesShortcut(event, 'pasteMode') || matchesShortcut(event, 'themeMenu')) {
      if (event.repeat || document.querySelector('dialog[open]')) return;
      if ([...document.querySelectorAll<HTMLElement>('[role="menu"]')].some((menu) => menu.getClientRects().length > 0)) return;
      event.preventDefault();
      if (matchesShortcut(event, 'pasteMode')) {
        if (deps.selectedMode() !== 'paste') deps.pasteToggle.click();
      } else {
        deps.openTheme();
      }
      return;
    }

    if (matchesShortcut(event, 'contentWidth')) {
      if (event.repeat || window.innerWidth <= 700 || document.querySelector('dialog[open]')) return;
      if ([...document.querySelectorAll<HTMLElement>('[role="menu"]')].some((menu) => menu.getClientRects().length > 0)) return;
      if (![...document.querySelectorAll<HTMLButtonElement>('.content-width-toggle')].some((button) => !button.hidden && button.getClientRects().length > 0)) return;
      event.preventDefault();
      deps.cycleContentWidth();
      return;
    }

    if (deps.selectedMode() === 'diff' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (matchesShortcut(event, 'nextChange') || matchesShortcut(event, 'previousChange')) {
        const next = deps.diffNeighbor(deps.selected(), matchesShortcut(event, 'nextChange') ? 1 : -1, deps.onlyUnreviewed());
        if (next) {
          event.preventDefault();
          deps.navigate(diffURL(next.path, deps.selectedBase()));
        }
        return;
      }
      if (matchesShortcut(event, 'reviewNext')) {
        event.preventDefault();
        deps.markReviewedAndNext();
        return;
      }
    }

    if (matchesShortcut(event, 'search')) {
      event.preventDefault();
      deps.focusSearch('files');
    }
    if (matchesShortcut(event, 'sidebar')) {
      event.preventDefault();
      deps.sidebarControls.toggle();
    }
    if (matchesShortcut(event, 'serverInfo')) {
      event.preventDefault();
      deps.openServerInfo();
    }
    if (matchesShortcut(event, 'help')) {
      event.preventDefault();
      deps.openShortcutHelp();
    }
    if (matchesShortcut(event, 'close')) {
      deps.outline.classList.remove('open');
      deps.closeOverlays();
    }
  }, { signal });

  return () => lifetime.abort();
}
