export function createReadingFocus(app: HTMLElement, left: HTMLElement, right: HTMLElement, getPane: () => 'left' | 'right') {
  const tools = document.createElement('div');
  tools.className = 'reading-focus-tools';
  tools.hidden = true;
  const contents = document.createElement('button');
  contents.type = 'button';
  contents.setAttribute('aria-expanded', 'false');
  contents.textContent = 'Contents';
  const exit = document.createElement('button');
  exit.type = 'button';
  exit.textContent = 'Exit focus mode';
  tools.append(contents, exit);
  app.append(tools);
  let state: { leftScroll: number; rightScroll: number; origin: HTMLElement | null; outline: HTMLElement } | undefined;
  function available(): boolean {
    return (getPane() === 'right' ? right : left).querySelector('article')?.dataset.kind === 'markdown';
  }
  const observer = new MutationObserver(() => {
    if (!state) return;
    if (!available()) { close(); return; }
    contents.hidden = state.outline.hidden;
    if (contents.hidden) {
      state.outline.classList.remove('focus-outline');
      contents.setAttribute('aria-expanded', 'false');
    }
  });
  function close(): boolean {
    if (!state) return false;
    observer.disconnect();
    const { leftScroll, rightScroll, origin, outline } = state;
    state = undefined;
    tools.hidden = true;
    outline.classList.remove('focus-outline');
    contents.setAttribute('aria-expanded', 'false');
    delete app.dataset.readingFocus;
    left.scrollTop = leftScroll;
    right.scrollTop = rightScroll;
    origin?.focus({ preventScroll: true });
    return true;
  }
  function toggle(): void {
    if (close() || !available()) return;
    const pane = getPane();
    const current = pane === 'right' ? right : left;
    const outline = current.querySelector<HTMLElement>('nav')!;
    observer.observe(outline, { attributeFilter: ['hidden'] });
    observer.observe(current.querySelector('article')!, { attributeFilter: ['data-kind'] });
    state = {
      leftScroll: left.scrollTop, rightScroll: right.scrollTop, outline,
      origin: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    };
    tools.hidden = false;
    contents.hidden = outline.hidden;
    contents.setAttribute('aria-controls', outline.id);
    app.dataset.readingFocus = pane;
    current.scrollTop = pane === 'left' ? state.leftScroll : state.rightScroll;
    exit.focus({ preventScroll: true });
  }
  contents.addEventListener('click', () => {
    const open = state?.outline.classList.toggle('focus-outline') ?? false;
    contents.setAttribute('aria-expanded', String(open));
    if (open) state?.outline.querySelector('a')?.focus();
  });
  app.addEventListener('click', (event) => {
    if (state && event.target instanceof Element && state.outline.contains(event.target) && event.target.closest('a')) {
      state.outline.classList.remove('focus-outline');
      contents.setAttribute('aria-expanded', 'false');
      contents.focus({ preventScroll: true });
    }
  });
  exit.addEventListener('click', () => close());
  return { toggle, close, available, active: () => Boolean(state) };
}
