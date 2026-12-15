type Binding = { key: string; mod?: boolean; shift?: boolean; ctrl?: boolean };
export type ShortcutId = 'pasteMode' | 'themeMenu' | 'contentWidth' | 'pasteView' | 'pasteEscape' | 'pasteIndent' | 'pasteUnindent' | 'serverInfo' | 'serverNext' | 'serverPrevious' | 'serverOpen' | 'search' | 'contentSearch' | 'readingFocus' | 'commandPalette' | 'sidebar' | 'help' | 'close' | 'nextChange' | 'previousChange' | 'reviewNext' | 'treeTab' | 'treeExpand' | 'treeCollapse' | 'treeNext' | 'treePrevious' | 'treeFirst' | 'treeLast' | 'treeOpen' | 'treeClear' | 'tabSwitch' | 'tabFirst' | 'tabLast' | 'vimScroll' | 'vimHalfDown' | 'vimHalfUp' | 'vimEdges' | 'vimTree';
type Shortcut = { id: ShortcutId; description: string; group: string; bindings: Binding[] };

export const shortcuts: Shortcut[] = [
  { id: 'vimScroll', description: 'Scroll active reading pane down / up (40px)', group: 'Vim navigation', bindings: [{ key: 'j' }, { key: 'k' }] },
  { id: 'vimHalfDown', description: 'Scroll active reading pane down half a page', group: 'Vim navigation', bindings: [{ key: 'd', ctrl: true }] },
  { id: 'vimHalfUp', description: 'Scroll active reading pane up half a page', group: 'Vim navigation', bindings: [{ key: 'u', ctrl: true }] },
  { id: 'vimEdges', description: 'First / last position in reading pane or focused file tree', group: 'Vim navigation', bindings: [{ key: 'gg' }, { key: 'G', shift: true }] },
  { id: 'vimTree', description: 'Focused file tree: collapse / next / previous / expand; Enter opens', group: 'Vim navigation', bindings: [{ key: 'h' }, { key: 'j' }, { key: 'k' }, { key: 'l' }] },
  { id: 'pasteMode', description: 'Open Paste Markdown', group: 'General', bindings: [{ key: 'M', shift: true }] },
  { id: 'themeMenu', description: 'Choose a theme', group: 'General', bindings: [{ key: 'T', shift: true }] },
  { id: 'pasteView', description: 'Switch Text and Rendered views', group: 'Paste Markdown', bindings: [{ key: 'Enter', mod: true }] },
  { id: 'pasteEscape', description: 'Leave the editor; Tab moves focus normally', group: 'Paste Markdown', bindings: [{ key: 'Escape' }] },
  { id: 'pasteIndent', description: 'Indent selected lines (2 spaces)', group: 'Paste Markdown', bindings: [{ key: 'Tab' }] },
  { id: 'pasteUnindent', description: 'Unindent selected lines', group: 'Paste Markdown', bindings: [{ key: 'Tab', shift: true }] },
  { id: 'contentWidth', description: 'Cycle content width: Full → Standard → Wide → Full', group: 'General', bindings: [{ key: 'W', shift: true }] },
  { id: 'search', description: 'Search files', group: 'General', bindings: [{ key: '/' }, { key: 'k', mod: true }] },
  { id: 'contentSearch', description: 'Search file contents', group: 'General', bindings: [{ key: 'f', mod: true, shift: true }] },
  { id: 'readingFocus', description: 'Toggle Markdown focus mode', group: 'General', bindings: [{ key: 'f' }] },
  { id: 'commandPalette', description: 'Open command palette', group: 'General', bindings: [{ key: 'p', mod: true, shift: true }] },
  { id: 'sidebar', description: 'Toggle file list', group: 'General', bindings: [{ key: 'b', mod: true }] },
  { id: 'serverInfo', description: 'Open server info', group: 'General', bindings: [{ key: 'i', mod: true }] },
  { id: 'help', description: 'Show keyboard shortcuts', group: 'General', bindings: [{ key: '?' }] },
  { id: 'close', description: 'Close a dialog or menu', group: 'General', bindings: [{ key: 'Escape' }] },
  { id: 'nextChange', description: 'Next changed file', group: 'Git review', bindings: [{ key: 'n' }] },
  { id: 'previousChange', description: 'Previous changed file', group: 'Git review', bindings: [{ key: 'p' }] },
  { id: 'reviewNext', description: 'Mark reviewed and open next unreviewed', group: 'Git review', bindings: [{ key: 'r' }] },
  { id: 'serverNext', description: 'Next running server, also while filtering', group: 'Server info', bindings: [{ key: 'ArrowDown' }] },
  { id: 'serverPrevious', description: 'Previous running server, also while filtering', group: 'Server info', bindings: [{ key: 'ArrowUp' }] },
  { id: 'serverOpen', description: 'Open selected server in the same tab', group: 'Server info', bindings: [{ key: 'Enter' }] },
  { id: 'treeTab', description: 'Enter or leave the tree; reach Open on right for the current file', group: 'File tree', bindings: [{ key: 'Tab' }, { key: 'Tab', shift: true }] },
  { id: 'treeExpand', description: 'Expand folder or move to first child', group: 'File tree', bindings: [{ key: 'ArrowRight' }] },
  { id: 'treeCollapse', description: 'Collapse folder or move to parent', group: 'File tree', bindings: [{ key: 'ArrowLeft' }] },
  { id: 'treeNext', description: 'Next file or folder', group: 'File tree', bindings: [{ key: 'ArrowDown' }] },
  { id: 'treePrevious', description: 'Previous file or folder', group: 'File tree', bindings: [{ key: 'ArrowUp' }] },
  { id: 'treeFirst', description: 'First file or folder', group: 'File tree', bindings: [{ key: 'Home' }] },
  { id: 'treeLast', description: 'Last file or folder', group: 'File tree', bindings: [{ key: 'End' }] },
  { id: 'treeOpen', description: 'Open file, toggle folder, or load more items', group: 'File tree', bindings: [{ key: 'Enter' }] },
  { id: 'treeClear', description: 'Clear file search and return to the search field', group: 'File tree', bindings: [{ key: 'Escape' }] },
  { id: 'tabSwitch', description: 'Switch Files, Changes, and History tabs', group: 'Sidebar tabs', bindings: [{ key: 'ArrowLeft' }, { key: 'ArrowRight' }] },
  { id: 'tabFirst', description: 'Select Files tab', group: 'Sidebar tabs', bindings: [{ key: 'Home' }] },
  { id: 'tabLast', description: 'Select History tab', group: 'Sidebar tabs', bindings: [{ key: 'End' }] },
];

export function onMac(): boolean { return /Mac|iPhone|iPad/.test(navigator.platform); }

export function shortcutText(id: ShortcutId): string {
  const shortcut = shortcuts.find((entry) => entry.id === id)!;
  const names: Record<string, string> = { ArrowDown: '↓', ArrowUp: '↑', ArrowLeft: '←', ArrowRight: '→', Escape: 'Esc' };
  return shortcut.bindings.map((binding) => {
    const key = names[binding.key] ?? (binding.mod && binding.key.length === 1 ? binding.key.toUpperCase() : binding.key);
    return `${binding.ctrl ? 'Ctrl+' : binding.mod ? (onMac() ? '⌘' : 'Ctrl+') : ''}${binding.shift && binding.key !== 'G' ? 'Shift+' : ''}${key}`;
  }).join(' or ');
}

export function matchesShortcut(event: KeyboardEvent, id: ShortcutId): boolean {
  if (event.isComposing || event.keyCode === 229 || event.altKey) return false;
  const shortcut = shortcuts.find((entry) => entry.id === id)!;
  return shortcut.bindings.some((binding) => {
    if (binding.ctrl) return event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === binding.key;
    if (binding.mod ? !(event.ctrlKey || event.metaKey) : event.ctrlKey || event.metaKey) return false;
    if (binding.key !== '?' && event.shiftKey !== Boolean(binding.shift)) return false;
    return event.key.toLowerCase() === binding.key.toLowerCase();
  });
}

export function editingShortcutTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [contenteditable]') !== null);
}

export type SidebarTab = 'file' | 'changes' | 'history';
const sidebarTabs: readonly SidebarTab[] = ['file', 'changes', 'history'];
export function nextSidebarTab(current: SidebarTab, key: string): SidebarTab | undefined {
  if (key === 'Home') return 'file';
  if (key === 'End') return 'history';
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const index = sidebarTabs.indexOf(current);
    return sidebarTabs[(index + (key === 'ArrowLeft' ? sidebarTabs.length - 1 : 1)) % sidebarTabs.length];
  }
  return undefined;
}
