// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import * as clipboard from '../src/clipboard';
import { gitStatusIndicator, renderChanges, renderDiff, reviewButton, summarizeChanges, type Change, type ChangesReply } from '../src/diff';

const changes: Change[] = [
  { path: 'a.md', status: 'modified', revision: 'a1', added: 3, deleted: 1 },
  { path: 'docs/b.md', status: 'added', revision: 'b1', added: 10, deleted: 0 },
  { path: 'c.png', status: 'modified', revision: 'c1', added: null, deleted: null },
];
const reply: ChangesReply = { available: true, rootId: 'r', changes };
const render = (compact: boolean, reviewed: string[] = []): HTMLElement => {
  const target = document.createElement('div');
  renderChanges(target, reply, (change) => reviewed.includes(change.path), () => {}, false, () => {}, false, () => {}, new Set(), () => {}, compact);
  return target;
};

describe('changes overview', () => {
  it('ignores queued folder toggles from a replaced changes tree', () => {
    const target = document.createElement('div'); document.body.append(target);
    const toggleFolder = vi.fn();
    renderChanges(target, reply, () => false, () => {}, false, () => {}, true, () => {}, new Set(), toggleFolder);
    const folder = target.querySelector('details')!;
    folder.open = false; folder.dispatchEvent(new Event('toggle'));
    expect(toggleFolder).toHaveBeenLastCalledWith('docs', false);
    toggleFolder.mockClear(); target.replaceChildren();
    folder.open = true; folder.dispatchEvent(new Event('toggle'));
    expect(toggleFolder).not.toHaveBeenCalled(); target.remove();
  });

  it.each([false, true])('preserves two status columns in tree and flat lists (compact=%s)', (compact) => {
    const codes = ['M ', ' M', 'MM', 'A ', 'AM', 'AD', ' D', 'D ', '??', 'UU', 'AU', 'DU', 'DD', 'UA', 'UD', 'AA', ' T'];
    const stagedReply: ChangesReply = { ...reply, base: 'abc1234', changes: codes.map((code, index) => ({ ...changes[0], path: `docs/${index}.md`, gitStatuses: [code] })) };
    for (const tree of [false, true]) {
      const target = document.createElement('div');
      renderChanges(target, stagedReply, () => false, () => {}, false, () => {}, tree, () => {}, new Set(), () => {}, compact);
      expect([...target.querySelectorAll('.git-status')].map((badge) => badge.textContent).sort()).toEqual([...codes].sort());
      expect(target.querySelector('.git-status')?.getAttribute('title')).toContain('regardless of comparison base');
      expect(target.querySelector('.change-status, .change-staging')).toBeNull();
      expect(target.querySelector('a')?.href).toContain('base=abc1234');
    }
  });

  it('colors columns independently and explains clean, conflict and multiple statuses', () => {
    const mixed = gitStatusIndicator({ ...changes[0], gitStatuses: ['MM'] });
    expect(mixed.querySelector('.git-status-index')?.textContent).toBe('M');
    expect(mixed.querySelector('.git-status-worktree')?.textContent).toBe('M');
    expect(mixed.getAttribute('aria-label')).toContain('Staged: Modified; unstaged: Modified');
    const untracked = gitStatusIndicator({ ...changes[0], gitStatuses: ['??'] });
    expect(untracked.querySelectorAll('.git-status-worktree')).toHaveLength(2);
    const clean = gitStatusIndicator({ ...changes[0], gitStatuses: [] });
    expect(clean.textContent).toBe('  ');
    expect(clean.getAttribute('aria-label')).toContain('No local changes. Compared with base: Modified');
    const conflict = gitStatusIndicator({ ...changes[0], gitStatuses: ['DU'] });
    expect(conflict.getAttribute('aria-label')).toContain('Conflict (DU): deleted by us');
    const multiple = gitStatusIndicator({ ...changes[0], gitStatuses: ['D ', '??'] });
    expect([...multiple.querySelectorAll('.git-status-code')].map((pair) => pair.textContent)).toEqual(['D ', '??']);
    expect(multiple.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  });

  it('explains an empty combined diff', () => {
    const target = document.createElement('div');
    renderDiff(target, { path: 'a.md', kind: 'text', patch: '' });
    expect(target.textContent).toBe('No net changes against the comparison base.');
    expect(target.querySelector('.diff-frame')).toBeNull();
  });
  it('totals files, lines and reviewed files, treating binary files as zero lines', () => {
    expect(summarizeChanges(changes, (change) => change.path === 'a.md')).toEqual({ files: 3, added: 13, deleted: 1, reviewed: 1 });
  });

  it('shows a summary and progress bar in the main view only', () => {
    const body = render(false, ['a.md']);
    expect(body.querySelector('.change-summary strong')?.textContent).toBe('3 files changed');
    expect(body.querySelector('.change-summary .change-lines')?.textContent).toBe('+13 −1');
    const bar = body.querySelector<HTMLElement>('.review-progress')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('1'); expect(bar.getAttribute('aria-valuemax')).toBe('3');
    expect(render(true).querySelector('.change-summary')).toBeNull();
  });

  it('labels the review button in the main view and keeps the sidebar icon-only', () => {
    expect(render(false).querySelector('.review-toggle')?.textContent).toBe('Mark reviewed');
    expect(render(false, ['a.md']).querySelector('.review-toggle')?.textContent).toBe('Reviewed');
    const compact = render(true).querySelector<HTMLButtonElement>('.review-toggle')!;
    expect(compact.textContent).toBe(''); expect(compact.title).toBe('Mark reviewed');
    expect(reviewButton(changes[0], false, () => {}).textContent).toBe('');
  });

  it('highlights inline word and character changes safely and falls back on long or completely different lines', () => {
    const target = document.createElement('div');
    const longPrefix = 'x'.repeat(2100);
    renderDiff(target, {
      path: 'a.md',
      kind: 'text',
      patch: [
        '@@ -1,4 +1,4 @@',
        '-const value = oldName + <script>1</script>;',
        '+const value = newName + <script>2</script>;',
        '-これは古い文章です。',
        '+これは新しい文章です。',
        '-alpha',
        '+beta',
        `-${longPrefix}old`,
        `+${longPrefix}new`,
      ].join('\n'),
    });
    expect(target.querySelector('script')).toBeNull();
    const deletedRows = [...target.querySelectorAll('.diff-deleted .diff-code')];
    const addedRows = [...target.querySelectorAll('.diff-added .diff-code')];
    expect([...deletedRows[0].querySelectorAll('.diff-inline-del')].map((el) => el.textContent)).toEqual(['oldName', '1']);
    expect([...addedRows[0].querySelectorAll('.diff-inline-add')].map((el) => el.textContent)).toEqual(['newName', '2']);
    expect(deletedRows[0].textContent).toBe('-const value = oldName + <script>1</script>;');
    expect([...deletedRows[1].querySelectorAll('.diff-inline-del')].map((el) => el.textContent)).toEqual(['古']);
    expect([...addedRows[1].querySelectorAll('.diff-inline-add')].map((el) => el.textContent)).toEqual(['新し']);
    // Completely different line and >2000 char line fall back without inline spans.
    expect(deletedRows[2].querySelector('.diff-inline-del')).toBeNull();
    expect(addedRows[2].querySelector('.diff-inline-add')).toBeNull();
    expect(deletedRows[3].querySelector('.diff-inline-del')).toBeNull();
    expect(addedRows[3].querySelector('.diff-inline-add')).toBeNull();
  });
});

describe('diff line references', () => {
  const patch = [
    '--- a/file.txt',
    '+++ b/file.txt',
    '@@ -8,4 +10,3 @@',
    ' leading context',
    '--- old content beginning with dashes',
    '-second deleted line',
    '+++ new content beginning with pluses',
    ' trailing context',
    '@@ -29 +30 @@',
    '-old',
    '+new',
    '\\ No newline at end of file',
  ].join('\n');

  it('copies single lines and reversed ranges using the working file numbers', () => {
    const copyText = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
    try {
      const target = document.createElement('div');
      const path = 'docs/手順 file.txt';
      renderDiff(target, { path, kind: 'text', patch }, true);
      const lines = [...target.querySelectorAll<HTMLButtonElement>('.diff-line-button')];
      const copy = target.querySelector<HTMLButtonElement>('[aria-label="Copy line reference"]')!;
      expect(lines.map((button) => button.textContent)).toEqual(['10', '11', '12', '30']);
      expect(target.querySelectorAll('.diff-deleted').length).toBe(3);
      expect(copy.hidden).toBe(true);

      lines[3].click();
      copy.click();
      expect(copyText).toHaveBeenLastCalledWith(`${path}#L30`);
      lines[0].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
      expect(target.querySelectorAll('.diff-line-selected')).toHaveLength(4);
      expect(target.querySelectorAll('.diff-deleted.diff-line-selected, .diff-hunk.diff-line-selected')).toHaveLength(0);
      copy.click();
      expect(copyText).toHaveBeenLastCalledWith(`${path}#L10-30`);

      lines[2].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
      copy.click();
      expect(copyText).toHaveBeenLastCalledWith(`${path}#L12-30`);
      lines[1].click();
      expect(target.querySelectorAll('.diff-line-selected')).toHaveLength(1);
      copy.click();
      expect(copyText).toHaveBeenLastCalledWith(`${path}#L11`);
      copy.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(target.querySelectorAll('.diff-line-selected')).toHaveLength(0);
      expect(copy.hidden).toBe(true);
    } finally {
      copyText.mockRestore();
    }
  });

  it('only offers selection for working diffs with current line numbers', () => {
    const target = document.createElement('div');
    renderDiff(target, { path: 'history.txt', kind: 'text', patch });
    expect(target.querySelector('.diff-line-toolbar, .diff-line-button')).toBeNull();
    renderDiff(target, { path: 'deleted.txt', kind: 'text', patch: '@@ -1 +0,0 @@\n-deleted' }, true);
    expect(target.querySelector('.diff-line-toolbar, .diff-line-button')).toBeNull();
    expect(target.querySelector('.diff-deleted .diff-number')?.textContent).toBe('1');
    for (const kind of ['binary', 'text'] as const) {
      renderDiff(target, { path: 'file.txt', kind, patch: '' }, true);
      expect(target.querySelector('.diff-line-toolbar, .diff-line-button')).toBeNull();
    }
  });
});
