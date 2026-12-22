import { createDirectoryBrowser } from './directoryBrowser';
import { createChangesView } from './changesView';
import { RequestError, type FileReply, type ApiError } from './api';
import { createRightPane } from './rightPane';
import { createPreview } from './preview';
import { createRefreshScheduler } from './refresh';
import { createFileSearch } from './fileSearch';
import { createOutline } from './outline';
import { findMarkdownAnchor } from './markdownAnchor';
import { createContentDecoration } from './contentDecorate';
import { FileGitView, fileViewURL, type FileRevision, type FileView } from './fileGit';
import { iconSVG, setIcon } from './icons';
import './style.css';
import { createActivePane } from './activePane';
import { createSplitResize } from './splitResize';
import { drawMermaid } from './mermaid';
import { drawMath } from './math';
import { TreeView } from './tree';
import { effectiveTheme, initTheme } from './theme';
import { renderDiff, type ChangesReply, type DiffReply } from './diff';
import { comparisonURL, historyURL, type HistoryPage } from './history';
import { initContentSearch } from './contentSearch';
import { createSidebar } from './sidebar';
import { createRecentFiles } from './recentFiles';
import { createCommandPalette } from './commandPalette';
import { createReadingFocus } from './readingFocus';
import { setToolButton } from './toolButtons';
import { createPasteEditor } from './pasteEditor';
import { createContentWidth } from './contentWidth';
import { TabTitle } from './tabTitle';
import { ServerInfo } from './serverInfo';
import { createServerAvailability } from './serverAvailability';
import { createDiagramOverlay } from './diagramOverlay';
import { createShortcutHelp } from './shortcutHelp';
import { createTableOverlay } from './tableOverlay';
import { createPrintView, printFile } from './printView';
import { matchesShortcut, nextSidebarTab, shortcutText } from './shortcuts';
import { bindDropdownMenu } from './dropdownMenu';
import {
  buildNavigationTarget, classifyInAppLink, fileURL, isLineHash, isReviewing, pdfFileURL,
  selectedBase, selectedMode, selectedPath as selected, sidebarPanelForMode, type AppMode,
} from './navigation';
import { registerGlobalShortcuts } from './globalShortcuts';
import symbolLight from '../../logo/markport-symbol-light.svg';
import symbolDark from '../../logo/markport-symbol-dark.svg';
import favicon from '../../logo/markport-favicon.svg';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('app missing');
app.innerHTML = `<a class="skip-link" href="#content">Skip to content</a><header><button id="drawer-toggle" type="button" aria-label="Open file list">${iconSVG('menu')}</button><button id="sidebar-toggle" type="button" aria-label="Collapse sidebar" aria-expanded="true">${iconSVG('panelLeft')}</button><span class="brand" role="img" aria-label="markport"><img class="brand-symbol" src="${symbolLight}" alt=""></span><span id="root-name"></span><span id="connection" role="status" data-state="connecting"><span class="connection-label">Connecting…</span></span><div id="header-extras"><button id="theme-toggle" type="button"></button><button id="paste-toggle" type="button" aria-label="Paste Markdown" title="Paste Markdown">${iconSVG('clipboard')}</button></div><button id="header-more" type="button" aria-label="App settings" title="App settings" aria-expanded="false" aria-controls="header-extras">${iconSVG('settings')}</button><button id="reload" type="button" aria-label="Refresh" title="Refresh now"><span class="reload-icon" aria-hidden="true">${iconSVG('refresh')}</span></button></header><div class="layout"><aside id="sidebar"><div class="sidebar-tabs" role="tablist" aria-label="Sidebar views"><button id="files-tab" type="button" role="tab" aria-controls="files-panel">Files</button><button id="changes-tab" type="button" role="tab" aria-controls="changes-tree">Changes</button><button id="history-tab" type="button" role="tab" aria-controls="history-tree">History</button></div><div id="files-panel" role="tabpanel" aria-labelledby="files-tab"><form role="search" onsubmit="return false"><div class="files-search-heading"><label for="search">Search files</label><button id="collapse-all" type="button" aria-label="Collapse all folders" title="Collapse all folders" disabled>Collapse all</button></div><input id="search" type="search" placeholder="Path or file name, e.g. file.md:123"><span id="result-count"></span></form><nav id="tree" aria-label="File list"></nav></div><nav id="changes-tree" role="tabpanel" aria-labelledby="changes-tab" aria-label="Changed files" hidden></nav><nav id="history-tree" role="tabpanel" aria-labelledby="history-tab" aria-label="Commit history" hidden></nav></aside><div id="sidebar-resize" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" tabindex="0"></div><main id="main"><div id="connection-banner" hidden></div><div id="file-title" tabindex="-1"></div><div id="progress" hidden></div><div class="content-layout"><article id="content" tabindex="-1" aria-busy="false"></article><nav id="outline" aria-label="Table of contents" hidden></nav></div></main><div id="split-resize" aria-label="Resize file panes" hidden></div><section id="right-pane" aria-label="Right file" hidden><div id="right-title"><div id="right-path" class="breadcrumbs"></div><div class="right-actions"><span id="right-kind" class="kind-badge"></span><div id="right-views" class="view-segment" role="group" aria-label="Preview or Source"><button id="right-rendered" type="button" aria-pressed="true">Preview</button><button id="right-source" type="button" aria-pressed="false">Source</button></div><button id="right-interactive" type="button" hidden>Enable JavaScript</button><button id="right-copy" type="button" class="title-icon" aria-label="Copy path" title="Copy path">${iconSVG('copy')}</button><button id="right-contents" type="button" class="title-icon" aria-label="Contents" title="Contents" hidden>${iconSVG('list')}</button><button id="right-swap" type="button" class="title-icon" aria-label="Swap panes" title="Swap panes">${iconSVG('swap')}</button><button id="right-only" type="button" class="title-icon" aria-label="Show this file only" title="Show this file only">${iconSVG('maximize')}</button><button id="right-close" type="button" class="title-icon" aria-label="Close split view" title="Close split view">${iconSVG('close')}</button></div></div><article id="right-content" aria-busy="false"></article><nav id="right-outline" aria-label="Right table of contents" hidden></nav></section></div><div id="diagram-overlay" hidden><button type="button" id="overlay-close">Close ×</button><div id="overlay-content"></div></div>`;
const diagramOverlay = createDiagramOverlay();
const tableOverlay = createTableOverlay();
const printView = createPrintView();
const contentWidth = createContentWidth();
const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.createElement('link');
icon.rel = 'icon'; icon.type = 'image/svg+xml'; icon.href = favicon;
if (!icon.isConnected) document.head.append(icon);
function updateBrand(): void {
  const dark = effectiveTheme() === 'dark';
  document.querySelector<HTMLImageElement>('.brand-symbol')!.src = dark ? symbolDark : symbolLight;
}
const tree = document.querySelector<HTMLElement>('#tree')!;
const changesTree = document.querySelector<HTMLElement>('#changes-tree')!;
const historyTree = document.querySelector<HTMLElement>('#history-tree')!;
const filesPanel = document.querySelector<HTMLElement>('#files-panel')!;
const searchModes = document.createElement('div');
searchModes.className = 'search-modes view-segment';
searchModes.setAttribute('role', 'group');
searchModes.setAttribute('aria-label', 'Search mode');
searchModes.innerHTML = '<button type="button" id="search-mode-files">File names</button><button type="button" id="search-mode-contents">Contents</button>';
const filesSearchForm = filesPanel.querySelector('form')!;
const filesModeButton = searchModes.querySelector<HTMLButtonElement>('#search-mode-files')!;
const contentsModeButton = searchModes.querySelector<HTMLButtonElement>('#search-mode-contents')!;
filesModeButton.title = `Search file names (${shortcutText('search')})`;
contentsModeButton.title = `Search contents (${shortcutText('contentSearch')})`;
const contentSearch = document.createElement('section');
contentSearch.id = 'content-search';
const filesList = document.createElement('div');
filesList.id = 'files-list';
filesSearchForm.before(searchModes);
filesSearchForm.after(filesList, contentSearch);
filesList.append(tree);
const contentQuery = initContentSearch(contentSearch, (href) => {
  openSelectedFile(href, true);
  sidebarControls.closeDrawer();
});
function setSearchMode(mode: 'files' | 'contents'): void {
  const files = mode === 'files';
  filesModeButton.setAttribute('aria-pressed', String(files));
  contentsModeButton.setAttribute('aria-pressed', String(!files));
  filesSearchForm.hidden = filesList.hidden = !files;
  contentSearch.hidden = files;
}
filesModeButton.addEventListener('click', () => setSearchMode('files'));
contentsModeButton.addEventListener('click', () => setSearchMode('contents'));
setSearchMode('files');

const filesTab = document.querySelector<HTMLButtonElement>('#files-tab')!;
const changesTab = document.querySelector<HTMLButtonElement>('#changes-tab')!;
const historyTab = document.querySelector<HTMLButtonElement>('#history-tab')!;
const content = document.querySelector<HTMLElement>('#content')!;
const title = document.querySelector<HTMLElement>('#file-title')!;
const search = document.querySelector<HTMLInputElement>('#search')!;
const count = document.querySelector<HTMLElement>('#result-count')!;
const recentFiles = createRecentFiles(search, filesList, openSelectedFile);
const collapseAll = document.querySelector<HTMLButtonElement>('#collapse-all')!;
const connection = document.querySelector<HTMLElement>('#connection')!;
const banner = document.querySelector<HTMLElement>('#connection-banner')!;
const layout = document.querySelector<HTMLElement>('.layout')!;
const reload = document.querySelector<HTMLButtonElement>('#reload')!;
const helpToggle = document.createElement('button'); helpToggle.id = 'help-toggle'; helpToggle.type = 'button'; helpToggle.textContent = 'Keyboard shortcuts';
helpToggle.setAttribute('aria-label', `Keyboard shortcuts (${shortcutText('help')})`); helpToggle.title = `Keyboard shortcuts (${shortcutText('help')})`;
reload.before(helpToggle);
const shortcutHelp = createShortcutHelp(helpToggle);
const infoToggle = document.createElement('button'); infoToggle.id = 'server-info-toggle'; infoToggle.type = 'button';
infoToggle.setAttribute('aria-label', 'Server info'); infoToggle.title = `Server info (${shortcutText('serverInfo')})`; setIcon(infoToggle, 'info');
helpToggle.before(infoToggle);
const availabilityBanner = document.createElement('div');
availabilityBanner.className = 'availability-banner'; availabilityBanner.hidden = true;
const availabilityMessage = document.createElement('span'); availabilityMessage.setAttribute('role', 'status');
const showServers = document.createElement('button'); showServers.type = 'button'; showServers.textContent = 'Show last known servers';
const useServer = document.createElement('button'); useServer.type = 'button'; useServer.textContent = 'Use this server'; useServer.hidden = true;
availabilityBanner.append(availabilityMessage, showServers, useServer);
layout.before(availabilityBanner);
const availability = createServerAvailability((state) => {
  const active = document.activeElement;
  availabilityBanner.hidden = state === 'normal';
  useServer.hidden = state !== 'replaced';
  availabilityMessage.textContent = state === 'offline' ? 'Cannot reach this Markport.' :
    state === 'replaced' ? 'A different Markport is responding on this port.' : '';
  serverInfo.setSavedOnly(state !== 'normal');
  if ((state === 'normal' && active === showServers) || (useServer.hidden && active === useServer)) {
    (state === 'normal' ? headerMore : showServers).focus();
  }
  if (state !== 'offline') requestRefresh(false);
});
const serverInfo = new ServerInfo(infoToggle, { saved: () => availability.saved, onInfo: availability.store });
showServers.addEventListener('click', () => serverInfo.open(showServers));
useServer.addEventListener('click', availability.acceptReplacement);
const pasteToggle = document.querySelector<HTMLButtonElement>('#paste-toggle')!;
pasteToggle.title = `Paste Markdown (${shortcutText('pasteMode')})`;
const headerMore = document.querySelector<HTMLButtonElement>('#header-more')!;
const headerExtras = document.querySelector<HTMLElement>('#header-extras')!;
const tabTitleButton = document.createElement('button'); tabTitleButton.id = 'tab-title-toggle'; tabTitleButton.type = 'button';
tabTitleButton.textContent = 'Browser tab title';
headerMore.after(headerExtras);
headerMore.before(pasteToggle, reload);
headerExtras.setAttribute('role', 'group');
headerExtras.setAttribute('aria-label', 'App settings');
headerExtras.append(contentWidth.preference, tabTitleButton, infoToggle, helpToggle, recentFiles.preference);
const commandsToggle = document.createElement('button');
commandsToggle.type = 'button';
commandsToggle.textContent = 'Commands';
commandsToggle.title = `Commands (${shortcutText('commandPalette')})`;
headerExtras.append(commandsToggle);
const tabTitle = new TabTitle(tabTitleButton, (path, branch, rootId, ui) => {
  setThemeDefault(ui.theme);
  contentWidth.setDefault(ui.contentWidth);
  decoration.setDefaults(ui.wrapCode, ui.wrapTables);
  if (recentFiles.setRoot(rootId) && displayedMode === 'file' && displayedPath && displayedHTML) recentFiles.record(displayedPath);
  const label = document.querySelector<HTMLElement>('#root-name')!;
  if (!path) return;
  label.textContent = `${path}${branch ? ` · ${branch}` : ''}`;
  label.title = label.textContent;
  label.dataset.context = 'true';
});
void tabTitle.reload();
const main = document.querySelector<HTMLElement>('#main')!;
const rightPane = document.querySelector<HTMLElement>('#right-pane')!;
const rightTitle = document.querySelector<HTMLElement>('#right-title')!;
// The copy toolbar sticks below its pane title, which can wrap in split view.
const diffTitleObserver = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
  for (const { target } of entries) {
    target.parentElement?.style.setProperty('--diff-title-height', `${target.getBoundingClientRect().height}px`);
  }
}) : undefined;
diffTitleObserver?.observe(title, { box: 'border-box' });
diffTitleObserver?.observe(rightTitle, { box: 'border-box' });
const readingFocus = createReadingFocus(app, main, rightPane, () => activePane.current());
const activePane = createActivePane({ left: main, right: rightPane, leftTitle: title, rightTitle, onChange: () => { void syncSelectedFile(); } });
let fileSelectionVersion = 0;
const splitResize = createSplitResize({ container: layout, left: main, right: rightPane, handle: document.querySelector<HTMLElement>('#split-resize')!, storageKey: 'markport-file-split-ratio', horizontal: () => window.innerWidth > 700 });
const rightContent = document.querySelector<HTMLElement>('#right-content')!;
let lineRangeAnchor = 0;
let pendingLineJump = false;
let pendingMarkdownJump = false;
const progress = document.querySelector<HTMLElement>('#progress')!;
const outline = document.querySelector<HTMLElement>('#outline')!;
const sidebar = document.querySelector<HTMLElement>('#sidebar')!;
const drawerToggle = document.querySelector<HTMLButtonElement>('#drawer-toggle')!;
const sidebarToggle = document.querySelector<HTMLButtonElement>('#sidebar-toggle')!;
const sidebarControls = createSidebar(sidebar, drawerToggle, sidebarToggle);
const view = new TreeView(tree, search, count, collapseAll, selectedFile,
  (path) => { void directoryBrowser.openDirectory(path).catch(() => status('Refresh failed. Please try again.', 'error')); },
  (path, offset) => { void directoryBrowser.openDirectory(path, offset).catch(() => status('Refresh failed. Please try again.', 'error')); },
  (query) => onSearchChange(query));
let displayedPath = ''; let displayedHTML = ''; let displayedSource = false; let sourceMode = new URL(location.href).searchParams.get('source') === '1';
let displayedMode: AppMode = 'file'; let displayedReviewing = false; let lastFilePath = '';
let sidebarPanel: 'file' | 'changes' | 'history' = sidebarPanelForMode(selectedMode());
let keepTabFocus = false;
let keyboardTreePath = '';
const reviewScroll = new Map<string, number>();
function reviewScrollKey(url: URL): string {
  return JSON.stringify([selectedBase(url.href), selected(url.href), selectedMode(url.href), url.searchParams.get('source')]);
}
let rememberedBase = new URL(location.href).searchParams.get('base') ?? '';
let displayedTag = '';
let displayedTagCheckedAt = 0;
let rootName = '';
let pasteVersion = 0;
let refreshPastedPreview: (() => void) | undefined;
let pasteEditor: ReturnType<typeof createPasteEditor> | undefined;
let loadingTimer: ReturnType<typeof setTimeout> | undefined;
let updatedTimer: ReturnType<typeof setTimeout> | undefined;
let liveMode: 'watch' | 'poll' = 'poll';
let configDirty = true;
let gitChangesDirty = true;
let lastGitChangesBase = '';
const gitCache = new Map<string, { tag: string; value: unknown }>();
const fileSearch = createFileSearch({ getQuery: () => search.value, view });
const { loadSearchIndex, onSearchChange } = fileSearch;
const refresh = createRefreshScheduler({
  run: refreshLoop, interval: 3000,
  onVisible: () => { configDirty = true; gitChangesDirty = true; fileSearch.refreshIfStale(); availability.onVisible(); },
  onStreamError: availability.onSSEError,
  onStreamWatch: availability.onWatch,
  onIndexChange: () => { if (search.value.trim()) void loadSearchIndex(true); },
  onChange: (batch) => {
    if (batch.git || batch.overflow) configDirty = true;
    if (batch.git || batch.overflow || batch.paths.length > 0) gitChangesDirty = true;
    if (!batch.overflow && batch.paths.length > 0) view.markUpdated(batch.paths);
  },
  onModeChange: (mode) => {
    liveMode = mode;
    configDirty = true; gitChangesDirty = true;
    fileSearch.setMode(mode);
  },
});
const preview = createPreview({
  content, rightContent, selected: (pane) => pane === 'left' ? selected() : rightSelected(),
  navigate, openRight: (path) => openRight(path), requestRefresh, refreshRight: () => { void refreshRight(); },
  invalidate: () => { displayedHTML = ''; displayedTag = ''; rightController.invalidate(); },
  onInstance: () => { recentFiles.setRoot(''); gitCache.clear(); configDirty = true; gitChangesDirty = true; void tabTitle.reload(true); void serverInfo.reloadIfOpen(); },
});
const { syncPreviewInstance, createPreviewFrame, createPDFFrame, filePreviewKey } = preview;
const rightController = createRightPane({
  main, layout, rightPane, rightContent, closeDrawer: sidebarControls.closeDrawer, contentWidth, activePane, splitResize,
  selected, selectedMode, getSourceMode: () => sourceMode, setSourceMode: (value) => { sourceMode = value; },
  setSidebarPanel: (mode) => { sidebarPanel = mode; }, getRememberedBase: () => rememberedBase,
  getGit, saveScroll, requestRefresh, syncSelectedFile, preview,
  decorateContent: (root, path) => decorateContent(root, path),
  highlightCodeLines: (scroll, root, hash) => highlightCodeLines(scroll, root, hash),
  updateRightOutline: () => updateRightOutline(), downloadFile, openPDF,
  onFileOpened: recentFiles.record, toggleReadingFocus: readingFocus.toggle,
  printFile: (path, opener) => printView.open(printFile(path), opener),
});
const { rightSelected, openRight, refreshRight } = rightController;
const rightOutline = document.querySelector<HTMLElement>('#right-outline')!;
const rightContents = document.querySelector<HTMLButtonElement>('#right-contents')!;
const outlineController = createOutline({ content, outline, main, rightContent, rightOutline, rightContents });
const { updateOutline, updateRightOutline } = outlineController;
const decoration = createContentDecoration({
  content, rightContent, main, title, tableOverlay,
  getPath: () => displayedPath, getRightHash: () => rightController.lineHash,
  onLineStart: (line) => { if (!lineRangeAnchor) lineRangeAnchor = line; },
});
const { decorateContent, highlightCodeLines } = decoration;
const directoryBrowser = createDirectoryBrowser({
  view, getRevision: () => refresh.revision,
  syncPreviewInstance: (instance) => { availability.observeTreeInstance(instance); syncPreviewInstance(instance); },
  onRoot: (name) => { rootName = name || rootName; const label = document.querySelector<HTMLElement>('#root-name')!; if (!label.dataset.context) label.textContent = rootName; },
  onError: () => status('Refresh failed. Please try again.', 'error'),
});
const { ensureSelectedPath, loadOpenDirectories, refreshDirectories } = directoryBrowser;
const changesView = createChangesView({
  content, title, outline, main, changesTree, historyTree, changesTab,
  view, tabTitle, contentWidth, preview, printView, selected, selectedMode, selectedBase,
  getSourceMode: () => sourceMode, setSourceMode: (value) => { sourceMode = value; },
  getRememberedBase: () => rememberedBase, getRootName: () => rootName,
  getDisplayedHTML: () => displayedHTML, setDisplayedHTML: (html) => { displayedHTML = html; },
  getDisplayedPath: () => displayedPath, getDisplayedMode: () => displayedMode,
  showFiles: () => { sidebarPanel = 'file'; showSidebar(sidebarPanel); sidebarControls.open(); setSearchMode('files'); },
  selectFileView, selectReviewView, navigate, openRight, openPDF, downloadFile, requestRefresh, getGit,
  toggleReadingFocus: readingFocus.toggle,
});
const { showTitle, syncComparisonControls, diffNeighbor, markReviewedAndNext } = changesView;
let sidebarWidth = 280;
try {
  const savedWidth = Number(localStorage.getItem('markport-sidebar-width'));
  if (savedWidth >= 200 && savedWidth <= 480) sidebarWidth = savedWidth;
} catch { /* Storage may be unavailable. */ }
document.documentElement.style.setProperty('--sidebar-width', `${sidebarWidth}px`);

function selectedFile(): string { return activePane.current() === 'right' && rightSelected() ? rightSelected() : selected(); }
async function syncSelectedFile(): Promise<void> {
  const version = ++fileSelectionVersion; const path = selectedFile(); const current = refresh.revision;
  view.render();
  try {
    if (view.shouldLoadSelectedPath(path)) await ensureSelectedPath(path, current);
    if (version !== fileSelectionVersion || current !== refresh.revision || path !== selectedFile()) return;
    await loadOpenDirectories(current);
  } catch (error) {
    if (!(error instanceof RequestError && error.code === 'not_found') && version === fileSelectionVersion) status('Refresh failed. Please try again.', 'error');
  }
}
function openSelectedFile(href: string, keepTreeFocus = false): void {
  const url = new URL(href, location.href);
  const path = url.searchParams.get('path');
  if (activePane.current() === 'right' && rightSelected() && path) {
    const line = /^#L(\d+)$/.exec(url.hash);
    openRight(path, line ? Number(line[1]) : undefined, keepTreeFocus);
  } else { activePane.select('left'); navigate(href, keepTreeFocus); }
}
function downloadFile(path: string): void {
  const link = document.createElement('a');
  link.href = `/api/download?path=${encodeURIComponent(path)}`;
  link.download = path.split('/').at(-1) ?? path;
  document.body.append(link); link.click(); link.remove();
}
function openPDF(path: string): void { window.open(pdfFileURL(path), '_blank', 'noopener,noreferrer'); }
const leftFileGit = new FileGitView(content, 'left', getGit, (url) => navigate(url.href));
function selectFileView(mode: FileView): void {
  const url = fileViewURL(new URL(location.href), 'left', mode);
  url.searchParams.delete('review');
  if (mode === 'diff') {
    if (rememberedBase) url.searchParams.set('base', rememberedBase);
    else url.searchParams.delete('base');
  }
  if (sourceMode) url.searchParams.set('source', '1');
  navigate(url.href);
}
function selectReviewView(mode: 'diff' | 'current' | 'base'): void {
  const url = fileViewURL(new URL(location.href), 'left', 'file');
  url.searchParams.delete('review');
  if (mode === 'current') url.searchParams.set('review', '1');
  else url.searchParams.set('view', mode === 'diff' ? 'diff' : 'review-base');
  navigate(url.href);
}
function showSidebar(mode: 'file' | 'changes' | 'history'): void {
  filesPanel.hidden = mode !== 'file'; changesTree.hidden = mode !== 'changes'; historyTree.hidden = mode !== 'history';
  for (const [tab, value] of [[filesTab, 'file'], [changesTab, 'changes'], [historyTab, 'history']] as const) {
    tab.setAttribute('aria-selected', String(mode === value)); tab.tabIndex = mode === value ? 0 : -1;
  }
}
function focusSearch(mode: 'files' | 'contents'): void {
  readingFocus.close();
  headerMenu.close();
  sidebarPanel = 'file';
  showSidebar(sidebarPanel);
  sidebarControls.open();
  setSearchMode(mode);
  (mode === 'files' ? search : contentQuery).focus();
}
function saveScroll(markdownAnchorEntry?: string): void {
  const state = { ...history.state, scroll: main.scrollTop, rightScroll: rightPane.scrollTop };
  if (markdownAnchorEntry) state.markdownAnchorEntry = markdownAnchorEntry;
  history.replaceState(state, '', location.href);
}
function leftMarkdownAnchor(hash: string): HTMLElement | null {
  if (content.dataset.kind !== 'markdown' || displayedPath !== selected() || !['file', 'review-base'].includes(selectedMode()) || sourceMode) return null;
  return findMarkdownAnchor(content, hash);
}
function restoreMarkdownAnchorScroll(): void {
  const href = location.href; const state = history.state;
  if (state?.markdownAnchorEntry !== href) return;
  // Restore the scroll container after the browser finishes traversing history.
  requestAnimationFrame(() => {
    if (location.href !== href || displayedPath !== selected() || displayedMode !== selectedMode() || sourceMode) return;
    const anchor = leftMarkdownAnchor(location.hash);
    if (anchor) anchor.scrollIntoView();
    else if (typeof state.scroll === 'number') main.scrollTop = state.scroll;
  });
}
function navigate(url: string, keepTreeFocus = false): void {
  const target = buildNavigationTarget(url);
  if (selected(target.href) !== selected() || selectedMode(target.href) !== selectedMode()) readingFocus.close();
  keyboardTreePath = keepTreeFocus ? target.searchParams.get('path') ?? '' : '';
  if (target.href === location.href) {
    if (!keepTreeFocus) sidebarControls.closeDrawer();
    if (!highlightCodeLines(true)) leftMarkdownAnchor(target.hash)?.scrollIntoView();
    return;
  }
  pendingLineJump = isLineHash(target.hash);
  pendingMarkdownJump = Boolean(target.hash);
  if (isReviewing()) {
    if (reviewScroll.size >= 90) reviewScroll.delete(reviewScroll.keys().next().value!);
    reviewScroll.set(reviewScrollKey(new URL(location.href)), main.scrollTop);
  }
  const reviewTarget = isReviewing(target.href);
  if (target.searchParams.get('view') === 'changes' || reviewTarget) rememberedBase = selectedBase(target.href);
  saveScroll();
  pasteVersion++;
  lineRangeAnchor = 0;
  const scroll = reviewTarget ? reviewScroll.get(reviewScrollKey(target)) ?? 0 : 0;
  history.pushState({ scroll, rightScroll: rightPane.scrollTop }, '', target);
  sidebarPanel = sidebarPanelForMode(selectedMode());
  sourceMode = target.searchParams.get('source') === '1';
  if (!keepTreeFocus) sidebarControls.closeDrawer();
  requestRefresh();
}
const liveMessage = 'Live · auto-refresh on';
function status(message: string, state: 'ok' | 'connecting' | 'error'): void {
  if (connection.dataset.state === state && connection.title === message) return;
  connection.querySelector<HTMLElement>('.connection-label')!.textContent = message; connection.dataset.state = state; connection.title = message; connection.setAttribute('aria-label', message);
  banner.hidden = state === 'ok'; banner.replaceChildren();
  if (state !== 'ok') {
    banner.append(document.createTextNode(state === 'error' ? 'Refresh failed. Check the connection and files.' : 'Checking connection.'));
    if (state === 'error') { const button = document.createElement('button'); button.textContent = 'Refresh now'; button.addEventListener('click', manualRefresh); banner.append(button); }
  }
}
async function getFile(path: string, source: boolean): Promise<{ value: FileReply | null; tag?: string }> {
  const headers: Record<string, string> = {};
  if (path === displayedPath && source === displayedSource && displayedHTML && displayedTag && Date.now() - displayedTagCheckedAt < 60000) headers['If-None-Match'] = displayedTag;
  let response: Response;
  try { response = await fetch(`/api/file?path=${encodeURIComponent(path)}${source ? '&source=1' : ''}`, { cache: 'no-store', headers }); }
  catch { throw new RequestError('network', 'Cannot connect'); }
  if (response.status === 304) return { value: null };
  const body = await response.json() as FileReply & ApiError;
  if (!response.ok) throw new RequestError(body.error ?? 'network', body.message ?? `HTTP ${response.status}`);
  return { value: body, tag: response.headers?.get('ETag') ?? '' };
}
async function getGit<T>(url: string): Promise<T> {
  const cached = gitCache.get(url);
  const headers: Record<string, string> = {};
  if (cached?.tag) headers['If-None-Match'] = cached.tag;
  let response: Response;
  try { response = await fetch(url, { cache: 'no-store', headers }); }
  catch { throw new RequestError('network', 'Cannot connect'); }
  if (response.status === 304 && cached) return cached.value as T;
  const body = await response.json() as T & ApiError;
  if (!response.ok) throw new RequestError(body.error ?? 'network', body.message ?? `HTTP ${response.status}`);
  const tag = response.headers?.get('ETag') ?? '';
  if (tag) {
    if (gitCache.size >= 50) gitCache.clear();
    gitCache.set(url, { tag, value: body });
  } else {
    gitCache.delete(url);
  }
  return body;
}
function showEmpty(): void {
  const detailText = 'Select a file from the list, or press / to search.';
  if (content.querySelector('.empty-state p')?.textContent === detailText) return;
  content.replaceChildren(); const box = document.createElement('div'); box.className = 'empty-state';
  const heading = document.createElement('h2'); heading.textContent = 'Select a file';
  const detail = document.createElement('p'); detail.textContent = detailText;
  box.append(heading, detail); content.append(box); outline.hidden = true;
}
function showPaste(): void {
  pasteEditor?.dispose();
  tabTitle.setFallback('Pasted Markdown — markport');
  outline.hidden = true;
  pasteEditor = createPasteEditor({
    content, title, main,
    isActive: () => selectedMode() === 'paste',
    nextVersion: () => ++pasteVersion,
    version: () => pasteVersion,
    onPrint: (markdown, button) => printView.open(markdown, button),
    createWidthButton: contentWidth.createButton,
    onText: () => { outlineController.clear(); },
    onPreview: (preview, current) => {
      decorateContent(); updateOutline();
      void drawMermaid(preview, current); void drawMath(preview, current);
    },
  });
  refreshPastedPreview = pasteEditor.refresh;
}
function showError(error: unknown, path: string): void {
  displayedHTML = '';
  displayedTag = '';
  content.dataset.kind = 'error';
  if (activePane.current() === 'left') readingFocus.close();
  const code = error instanceof RequestError ? error.code : 'network';
  const comparison = (selectedMode() === 'changes' || selectedMode() === 'diff') && Boolean(selectedBase());
  const errorKey = JSON.stringify([path, code, error instanceof Error ? error.message : '']);
  if (content.querySelector('.file-error')?.getAttribute('data-error-key') === errorKey) return;
  const messages: Record<string, [string, string]> = {
    not_found: ['File not found', 'This file was deleted or moved.'],
    too_large: ['File too large', 'This file exceeds the size limit.'],
    invalid_asset: ['Cannot display image', 'The image could not be loaded. Check the file and try again.'],
    invalid_pdf: ['Cannot display PDF', 'This file is not a valid PDF.'],
    binary: ['Cannot display file', 'Binary files cannot be displayed.'],
    unreadable: ['Cannot read file', 'This file cannot be read.'],
    not_regular: ['Cannot read file', 'This file cannot be read.'],
    network: ['Cannot connect', 'Cannot connect to the server. Check that markport is running.'],
    no_change: ['No diff', 'This file has no changes since HEAD.'],
    git_unavailable: ['Cannot display Git diff', 'Check that Git is available for this repository.'],
    git_failure: ['Cannot load Git diff', 'Please try again.'],
  };
  const [heading, description] = comparison && code === 'not_found' ? ['Commit not found', 'Enter a commit from the current history and try again.']
    : comparison && code === 'no_change' ? ['No diff', 'This file has no changes since the selected commit.']
      : messages[code] ?? ['Cannot display file', 'Please try again.'];
  content.replaceChildren(); const box = document.createElement('div'); box.className = 'file-error'; box.dataset.errorKey = errorKey; box.setAttribute('role', 'alert');
  const icon = document.createElement('span'); icon.textContent = '⚠'; icon.setAttribute('aria-hidden', 'true');
  const h = document.createElement('h2'); h.textContent = heading; const p = document.createElement('p');
  const size = code === 'too_large' && error instanceof RequestError ? error.message.match(/(\d+ MiB) limit \(actual (\d+(?:\.\d+)? MiB)\)/) : undefined;
  p.textContent = size ? `This file exceeds the ${size[1]} limit (${size[2]}).` : description;
  const button = document.createElement('button'); button.type = 'button'; button.textContent = code === 'not_found' && !comparison ? 'Back to root' : 'Try again'; button.addEventListener('click', () => code === 'not_found' && !comparison ? navigate('/') : manualRefresh());
  box.append(icon, h, p, button); content.append(box); outline.hidden = true; showTitle(path, '', code === 'not_found', ['binary', 'too_large', 'invalid_asset', 'invalid_pdf'].includes(code));
}
function beginLoading(): void { content.setAttribute('aria-busy', 'true'); reload.disabled = true; clearTimeout(loadingTimer); loadingTimer = setTimeout(() => { progress.hidden = false; }, 200); }
function endLoading(): void { clearTimeout(loadingTimer); progress.hidden = true; reload.disabled = false; content.setAttribute('aria-busy', 'false'); }
function requestRefresh(foreground = true): void { refresh.request(foreground); }
function manualRefresh(): void {
  gitCache.clear(); configDirty = true; gitChangesDirty = true;
  void tabTitle.reload();
  void serverInfo.reloadIfOpen();
  displayedTag = ''; rightController.invalidateTag(); directoryBrowser.clearTags(); preview.reload(); requestRefresh();
  if (selectedMode() === 'paste') refreshPastedPreview?.();
  if (search.value.trim()) void loadSearchIndex(true);
}

async function refreshLoop({ revision: current, foreground }: { revision: number; foreground: boolean }): Promise<void> {
  if (!foreground || liveMode !== 'watch' || configDirty) {
    configDirty = false;
    void tabTitle.reload();
  }
  const path = selected(); const source = sourceMode; const mode = selectedMode(); const commitID = new URL(location.href).searchParams.get('commit') ?? ''; const base = selectedBase(); const knownHistoryHead = changesView.historyPage?.head; const preserveTabFocus = keepTabFocus; keepTabFocus = false;
  const reviewing = isReviewing();
  const comparing = mode === 'changes' || reviewing;
  if (comparing) rememberedBase = base;
  void refreshRight();
  showSidebar(sidebarPanel);
  syncComparisonControls();
  if (path !== displayedPath || mode !== displayedMode || reviewing !== displayedReviewing) displayedTag = '';
  if (foreground) { beginLoading(); }
  const treePromise = refreshDirectories(mode === 'changes' || mode === 'paste' || mode === 'history' ? '' : selectedFile(), current);
  const fetchFileChanges = !foreground || liveMode !== 'watch' || gitChangesDirty || rememberedBase !== lastGitChangesBase || !changesView.currentChanges;
  const gitPromise = comparing
    ? (gitChangesDirty = false, lastGitChangesBase = base, getGit<ChangesReply>(`/api/git/changes${base ? `?base=${encodeURIComponent(base)}` : ''}`))
    : ['file', 'file-history', 'blame'].includes(mode) && fetchFileChanges
      ? (gitChangesDirty = false, lastGitChangesBase = rememberedBase, getGit<ChangesReply>(`/api/git/changes${rememberedBase ? `?base=${encodeURIComponent(rememberedBase)}` : ''}`).catch(() => undefined))
      : Promise.resolve(undefined);
  const historyPromise = mode === 'history' ? getGit<HistoryPage>('/api/git/history') : Promise.resolve(undefined);
  const commitPromise = mode === 'history' && commitID ? changesView.getCommit(commitID, knownHistoryHead) : Promise.resolve(undefined);
  const historicalDiffPromise = mode === 'history' && commitID && path ? changesView.getHistoricalDiff(commitID, path, knownHistoryHead) : Promise.resolve(undefined);
  const filePromise = mode === 'diff' ? getGit<DiffReply>(`/api/git/diff?path=${encodeURIComponent(path)}${base ? `&base=${encodeURIComponent(base)}` : ''}`).then((value) => ({ value }), (error: unknown) => ({ error }))
    : mode === 'file' && path ? getFile(path, source).catch((error: unknown) => ({ error })) : Promise.resolve(null);
  const revisionPromise = mode === 'review-base' ? gitPromise.then(async (reply) => {
    const commit = reply?.commit || reply?.base;
    if (!commit || reply?.changes.find((change) => change.path === path)?.status === 'added') return undefined;
    const markdown = /\.(md|markdown)$/i.test(path);
    return getGit<FileRevision>(`/api/git/file-at?id=${encodeURIComponent(commit)}&path=${encodeURIComponent(path)}${markdown && !source ? '&preview=1' : ''}`);
  }) : Promise.resolve(undefined);
  try {
    const [, fileReply, changesReply, firstHistory, commitReply, historyDiffReply, revision] = await Promise.all([treePromise, filePromise, gitPromise, historyPromise, commitPromise, historicalDiffPromise, revisionPromise]);
    if (current !== refresh.revision || path !== selected() || mode !== selectedMode() || commitID !== (new URL(location.href).searchParams.get('commit') ?? '') || base !== selectedBase()) { refresh.retry(); return; }
    if (comparing && changesReply?.base && changesReply.base !== base) {
      const canonical = new URL(location.href); canonical.searchParams.set('base', changesReply.base);
      history.replaceState(history.state, '', canonical); rememberedBase = changesReply.base; syncComparisonControls();
    }
    if (mode === 'file' && !path && view.firstReadme()) { history.replaceState({ scroll: 0 }, '', fileURL(view.firstReadme()!)); refresh.retry(foreground, true); return; }
    const pathChanged = path !== displayedPath || mode !== displayedMode || reviewing !== displayedReviewing;
    if (mode !== 'paste' && pasteEditor) { pasteEditor.dispose(); pasteEditor = undefined; refreshPastedPreview = undefined; }
    if (pathChanged) { displayedHTML = ''; view.pruneInactive(); }
    displayedPath = path; displayedMode = mode; displayedReviewing = reviewing;
    if (path && mode !== 'history') lastFilePath = path;
    if (changesReply) changesView.acceptChanges(changesReply);
    if (firstHistory && changesView.mergeHistory(firstHistory, knownHistoryHead)) { refresh.retry(false, true); return; }
    const restoreViewScroll = (): void => {
      if (pathChanged) main.scrollTop = history.state?.scroll ?? 0;
    };
    if (mode === 'review-base') {
      const markdown = revision?.kind === 'text' && /\.(md|markdown)$/i.test(path);
      const key = JSON.stringify([revision?.id, revision?.kind, source]);
      if (displayedHTML !== key) {
        content.dataset.kind = markdown && !source ? 'markdown' : 'code';
        if (revision?.kind === 'text') {
          content.innerHTML = revision.html;
          decorateContent();
        } else {
          const message = document.createElement('p');
          message.className = 'hint';
          message.textContent = revision?.kind === 'binary' ? 'Preview unavailable for this binary file.' : 'This file does not exist at the comparison base.';
          content.replaceChildren(message);
        }
        displayedHTML = key;
        displayedSource = source;
        updateOutline();
        showTitle(path, markdown ? 'markdown' : 'code', false, false);
        void drawMermaid(content, () => selectedMode() === 'review-base' && displayedHTML === key && !sourceMode);
        void drawMath(content, () => selectedMode() === 'review-base' && displayedHTML === key && !sourceMode);
      }
      restoreViewScroll();
      if (pathChanged || pendingMarkdownJump || pendingLineJump) {
        if (!highlightCodeLines(true)) leftMarkdownAnchor(location.hash)?.scrollIntoView();
        pendingLineJump = pendingMarkdownJump = false;
      }
      status(liveMessage, 'ok');
      return;
    }
    restoreViewScroll();
    if (mode === 'history') {
      if (changesView.renderHistory(commitID, path, commitReply, historyDiffReply, pathChanged)) { refresh.retry(false, true); return; }
      status(liveMessage, 'ok'); return;
    }
    if (mode === 'file-history' || mode === 'blame') {
      outline.hidden = true;
      if (pathChanged || content.dataset.kind !== 'file-git') showTitle(path, mode === 'blame' ? 'Blame' : 'History');
      await leftFileGit.refresh(path);
      if (pathChanged && !reviewing && activePane.current() === 'left' && keyboardTreePath !== path) view.reveal(path);
      if (pathChanged && !preserveTabFocus && keyboardTreePath !== path && !filesPanel.querySelector('form:focus-within')) {
        activePane.withoutActivation(() => title.focus({ preventScroll: true }));
      }
      status(liveMessage, 'ok'); return;
    }
    leftFileGit.invalidate();
    if (mode === 'changes') {
      status(liveMessage, 'ok'); return;
    }
    if (mode === 'paste') {
      if (pathChanged || content.dataset.kind !== 'paste') showPaste();
      status(liveMessage, 'ok'); return;
    }
    if (!path) { if (pathChanged) showTitle(''); showEmpty(); status(liveMessage, 'ok'); return; }
    if (fileReply && 'error' in fileReply) {
      if (fileReply.error instanceof RequestError && fileReply.error.code === 'network') throw fileReply.error;
      showError(fileReply.error, path); status(liveMessage, 'ok'); return;
    }
    if (mode === 'diff' && fileReply && 'value' in fileReply) {
      const diff = fileReply.value as DiffReply;
      const displayKey = `${diff.kind}\n${diff.patch}`;
      if (displayedHTML !== displayKey) {
        content.dataset.kind = 'diff'; renderDiff(content, diff, true); displayedHTML = displayKey;
        outline.hidden = true; showTitle(path, 'diff');
        restoreViewScroll();
      }
      status(liveMessage, 'ok'); return;
    }
    if (fileReply && 'value' in fileReply) {
      const file = fileReply.value as FileReply | null;
      const jumpToAnchor = pathChanged || pendingMarkdownJump;
      pendingMarkdownJump = false;
      const jumpForFileFragment = (): boolean => {
        if (highlightCodeLines(pendingLineJump || pathChanged)) return true;
        const anchor = jumpToAnchor ? leftMarkdownAnchor(location.hash) : null;
        anchor?.scrollIntoView();
        return Boolean(anchor);
      };
      if (!file) { jumpForFileFragment(); pendingLineJump = false; status(liveMessage, 'ok'); return; }
      const displayKey = filePreviewKey(file, path);
      const changed = displayedHTML !== displayKey || displayedSource !== source;
      if (changed) {
        const oldScroll = main.scrollTop;
        content.dataset.kind = file.type === 'image' || file.type === 'pdf' ? file.type : source ? 'code' : file.type;
        if (file.type === 'pdf') {
          content.replaceChildren(createPDFFrame(file.previewUrl, path));
        } else if ('previewUrl' in file) {
          content.replaceChildren(createPreviewFrame(file.previewUrl, path, 'left'));
        } else if (file.type === 'image') {
          const img = document.createElement('img'); img.className = 'image-preview'; img.alt = path.split('/').at(-1) ?? path;
          img.addEventListener('error', () => { if (img.isConnected && selected() === path) { displayedHTML = ''; showError(new RequestError('invalid_asset', 'image load failed'), path); } });
          img.src = file.assetUrl; content.replaceChildren(img);
        } else { content.innerHTML = file.html; decorateContent(); }
        displayedHTML = displayKey; displayedSource = source;
        updateOutline(); showTitle(path, file.type);
        if (!pathChanged && current > 1) {
          title.classList.add('updated'); const note = document.createElement('span'); note.className = 'update-note'; note.textContent = 'Updated'; title.querySelector('.title-actions')?.prepend(note);
          clearTimeout(updatedTimer); updatedTimer = setTimeout(() => { title.classList.remove('updated'); note.remove(); }, 3500);
        }
        if (pathChanged) restoreViewScroll();
        else if (oldScroll > 0) main.scrollTop = oldScroll;
        void drawMermaid(content, () => path === selected() && source === sourceMode);
        void drawMath(content, () => selectedMode() === 'file' && path === selected() && !sourceMode);
      }
      // Only revalidate a document that made it through the entire refresh.
      displayedTag = 'tag' in fileReply ? fileReply.tag ?? '' : '';
      displayedTagCheckedAt = Date.now();
      if (pathChanged) recentFiles.record(path);
      if (!jumpForFileFragment() && pathChanged && location.hash && file.type !== 'html') {
        try { document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView(); } catch { /* Invalid fragment. */ }
      }
      pendingLineJump = false;
      if (pathChanged && !reviewing && activePane.current() === 'left' && keyboardTreePath !== path) view.reveal(path);
      if (pathChanged && !preserveTabFocus && keyboardTreePath !== path && !filesPanel.querySelector('form:focus-within')) {
        activePane.withoutActivation(() => title.focus({ preventScroll: true }));
      }
    }
    status(liveMessage, 'ok');
  } catch (error) {
    if (current !== refresh.revision) { refresh.retry(); return; }
    if (comparing && base !== (changesView.currentChanges?.base ?? '')) changesView.failComparison();
    if (foreground || path !== displayedPath || mode !== displayedMode || !(error instanceof RequestError && error.code === 'network')) showError(error, path);
    status('Refresh failed. Please try again.', 'error');
  } finally { if (foreground) { endLoading(); } }
}

tree.addEventListener('click', (event) => {
  const rightButton = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-right-path]');
  if (rightButton) { openRight(rightButton.dataset.rightPath!, rightButton.dataset.rightLine ? Number(rightButton.dataset.rightLine) : undefined, view.keyboardOpening || (event.detail === 0 && document.activeElement === rightButton)); return; }
  const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault(); openSelectedFile(link.href, view.keyboardOpening);
});
changesTree.addEventListener('click', (event) => {
  const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault(); navigate(link.href);
});
historyTree.addEventListener('click', (event) => {
  const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault(); navigate(link.href);
});
function selectSidebarTab(mode: 'file' | 'changes' | 'history'): void {
  const target = mode === 'file' ? lastFilePath ? fileURL(lastFilePath) : '/' : mode === 'changes' ? comparisonURL(rememberedBase) : historyURL();
  keepTabFocus = new URL(target, location.href).href !== location.href;
  sidebarPanel = mode; showSidebar(mode);
  if (mode === 'file') setSearchMode('files');
  navigate(target);
  sidebarControls.open();
  (mode === 'file' ? filesTab : mode === 'changes' ? changesTab : historyTab).focus();
}
filesTab.addEventListener('click', () => selectSidebarTab('file'));
changesTab.addEventListener('click', () => selectSidebarTab('changes'));
historyTab.addEventListener('click', () => selectSidebarTab('history'));
document.querySelector<HTMLElement>('.sidebar-tabs')!.addEventListener('keydown', (event) => {
  if (!matchesShortcut(event, 'tabSwitch') && !matchesShortcut(event, 'tabFirst') && !matchesShortcut(event, 'tabLast')) return;
  const current = document.activeElement === changesTab ? 'changes' : document.activeElement === historyTab ? 'history' : 'file';
  const mode = nextSidebarTab(current, event.key);
  if (!mode) return;
  event.preventDefault();
  selectSidebarTab(mode);
});
const headerMenuLifetime = new window.AbortController();
const headerMenu = bindDropdownMenu({
  button: headerMore,
  menu: headerExtras,
  isOpen: () => headerExtras.classList.contains('open'),
  setOpen: (open) => { headerExtras.classList.toggle('open', open); },
  allowOutsideDismiss: () => !document.querySelector('dialog[open]'),
  signal: headerMenuLifetime.signal,
});
function openSettings(): void {
  readingFocus.close();
  headerMenu.open();
}
function toggleSidebar(): void {
  readingFocus.close();
  sidebarControls.toggle();
}
function openTheme(): void {
  openSettings();
  document.querySelector<HTMLButtonElement>('#theme-toggle')!.click();
}
function openServerInfo(): void {
  openSettings();
  serverInfo.open();
}
function openShortcutHelp(): void {
  openSettings();
  shortcutHelp.open();
}
const showCommands = createCommandPalette(() => [
  { label: 'Search file names', run: () => focusSearch('files'), shortcut: shortcutText('search') },
  { label: 'Search file contents', run: () => focusSearch('contents'), shortcut: shortcutText('contentSearch') },
  { label: 'Open Paste Markdown', run: () => pasteToggle.click(), shortcut: shortcutText('pasteMode') },
  { label: 'Choose a theme', run: openTheme, shortcut: shortcutText('themeMenu') },
  { label: 'Change Markdown content width', run: () => { openSettings(); contentWidth.preference.querySelector('select')!.focus(); } },
  { label: 'Set browser tab title', run: () => { openSettings(); tabTitleButton.click(); } },
  { label: 'Show server info', run: openServerInfo, shortcut: shortcutText('serverInfo') },
  { label: 'Show keyboard shortcuts', run: openShortcutHelp, shortcut: shortcutText('help') },
  { label: 'Toggle file list', run: toggleSidebar, shortcut: shortcutText('sidebar') },
  { label: 'Refresh now', run: manualRefresh },
  { label: readingFocus.active() ? 'Exit focus mode' : 'Focus on Markdown', run: readingFocus.toggle, shortcut: shortcutText('readingFocus'),
    available: () => readingFocus.active() || readingFocus.available() },
  { label: 'Toggle Markdown Preview or Source', run: () => { readingFocus.close(); previewSwitch()?.click(); }, available: () => Boolean(previewSwitch()) },
  { label: 'Print Markdown / Save as PDF', run: () => printView.open(printFile(selected()), headerMore),
    available: () => activePane.current() === 'left' && selectedMode() === 'file' && content.dataset.kind === 'markdown' },
]);
function openCommands(): void {
  headerMenu.close(true);
  showCommands();
}
function previewSwitch(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(
    activePane.current() === 'right'
      ? '#right-views:not([hidden]) button[aria-pressed="false"]'
      : '#file-title .source-views button[aria-pressed="false"]',
  );
}
commandsToggle.addEventListener('click', openCommands);
contentWidth.preference.addEventListener('change', () => headerMenu.close(true));
pasteToggle.addEventListener('click', () => { headerMenu.close(false); navigate('/?view=paste'); });
function onContentClick(event: MouseEvent, pane: 'left' | 'right'): void {
  if (event.defaultPrevented) return;
  const target = event.target as HTMLElement;
  const lineLink = target.closest<HTMLAnchorElement>('.lnlinks, .wrapped-line-number');
  if (lineLink) {
    const number = Number(lineLink.hash.slice(2));
    if (Number.isSafeInteger(number) && number > 0) {
      event.preventDefault();
      if (pane === 'right') { rightController.selectLine(number); return; }
      const start = event.shiftKey && lineRangeAnchor ? Math.min(number, lineRangeAnchor) : number;
      const end = event.shiftKey && lineRangeAnchor ? Math.max(number, lineRangeAnchor) : number;
      if (!event.shiftKey) lineRangeAnchor = number;
      const url = new URL(location.href); url.hash = end > start ? `L${start}-L${end}` : `L${start}`;
      history.replaceState(history.state, '', url); highlightCodeLines(true);
    }
    return;
  }
  const action = target.closest<HTMLButtonElement>('[data-diagram-action]');
  if (action) {
    const diagram = action.closest<HTMLElement>('[data-mermaid]')!;
    if (action.dataset.diagramAction === 'source') {
      const image = diagram.querySelector<HTMLElement>('.diagram-image')!; const showing = image.hidden; image.hidden = !showing;
      let source = diagram.querySelector<HTMLElement>('.diagram-source');
      if (!source) { source = document.createElement('pre'); source.className = 'diagram-source'; source.textContent = diagram.dataset.source ?? ''; diagram.append(source); }
      source.hidden = showing; setToolButton(action, showing ? 'code' : 'diagram', showing ? 'Source' : 'Diagram');
    } else {
      const svg = diagram.querySelector<SVGSVGElement>('.diagram-image svg');
      if (svg) diagramOverlay.open(svg, action);
    }
    return;
  }
  const link = target.closest<HTMLAnchorElement>('a[href]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (!event.altKey && link.getAttribute('href')?.startsWith('#')) {
    const paneContent = pane === 'left' ? content : rightContent;
    const pastePreview = link.closest<HTMLElement>('.paste-preview');
    const anchor = findMarkdownAnchor(pastePreview ?? paneContent, link.hash);
    if (anchor) {
      event.preventDefault();
      if (pane === 'left' && !pastePreview && location.hash !== link.hash) {
        saveScroll(location.href);
        history.pushState({ ...history.state, markdownAnchorEntry: link.href }, '', link.href);
      }
      anchor.scrollIntoView();
      return;
    }
  }
  if (classifyInAppLink(link) !== 'navigate') return;
  event.preventDefault();
  const nextPath = new URL(link.href).searchParams.get('path');
  if (pane === 'right' && nextPath) { readingFocus.close(); openRight(nextPath); } else navigate(link.href);
}
content.addEventListener('click', (event) => onContentClick(event, 'left'));
rightContent.addEventListener('click', (event) => onContentClick(event, 'right'));
window.addEventListener('popstate', () => { readingFocus.close(); keyboardTreePath = ''; rightController.restoreScroll(); pasteVersion++; sidebarPanel = sidebarPanelForMode(selectedMode()); sourceMode = new URL(location.href).searchParams.get('source') === '1'; restoreMarkdownAnchorScroll(); requestRefresh(); void syncSelectedFile(); });
window.addEventListener('hashchange', () => { if (!highlightCodeLines(true)) leftMarkdownAnchor(location.hash)?.scrollIntoView(); });
const disposeGlobalShortcuts = registerGlobalShortcuts({
  main, rightPane, outline, pasteToggle, sidebarControls: { ...sidebarControls, toggle: toggleSidebar }, openTheme, openCommands,
  toggleReadingFocus: readingFocus.toggle, closeReadingFocus: readingFocus.close,
  activePane: () => activePane.current(),
  selected, selectedMode, selectedBase,
  onlyUnreviewed: () => changesView.onlyUnreviewed,
  diffNeighbor, markReviewedAndNext, navigate,
  focusSearch,
  cycleContentWidth: () => contentWidth.cycle(),
  openServerInfo, openShortcutHelp,
  closeOverlays: () => { diagramOverlay.close(); tableOverlay.close(); shortcutHelp.close(); },
});
reload.addEventListener('click', manualRefresh);
const resize = document.querySelector<HTMLElement>('#sidebar-resize')!;
function resizeSidebar(width: number): void {
  sidebarWidth = Math.max(200, Math.min(480, width));
  document.documentElement.style.setProperty('--sidebar-width', `${sidebarWidth}px`);
  try { localStorage.setItem('markport-sidebar-width', String(sidebarWidth)); } catch { /* Keep this tab's width. */ }
}
resize.addEventListener('pointerdown', (event) => { resize.setPointerCapture(event.pointerId); resize.classList.add('dragging'); });
resize.addEventListener('pointermove', (event) => { if (resize.hasPointerCapture(event.pointerId)) resizeSidebar(event.clientX); });
resize.addEventListener('pointerup', () => resize.classList.remove('dragging'));
resize.addEventListener('pointercancel', () => resize.classList.remove('dragging'));
resize.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  resizeSidebar(sidebarWidth + (event.key === 'ArrowRight' ? 10 : -10));
});
const setThemeDefault = initTheme(document.querySelector<HTMLButtonElement>('#theme-toggle')!, () => {
  updateBrand();
  const mode = selectedMode(); const path = selected(); const right = rightSelected();
  const updateOverlay = (): void => diagramOverlay.refresh();
  void drawMermaid(content, () => mode === selectedMode() && path === selected(), updateOverlay);
  void drawMermaid(rightContent, () => right === rightSelected(), updateOverlay);
}, () => headerMenu.close(true));
updateBrand();
status(liveMessage, 'ok');
requestRefresh();
availability.start();
window.addEventListener('pagehide', () => { diffTitleObserver?.disconnect(); disposeGlobalShortcuts(); sidebarControls.dispose(); headerMenuLifetime.abort(); view.dispose(); changesView.dispose(); rightController.dispose(); preview.dispose(); outlineController.dispose(); decoration.dispose(); contentWidth.dispose(); activePane.dispose(); splitResize.dispose(); printView.close(); pasteEditor?.dispose(); refresh.dispose(); fileSearch.dispose(); recentFiles.dispose(); tabTitle.dispose(); availability.dispose(); serverInfo.dispose(); });
