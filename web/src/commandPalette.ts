export type Command = { label: string; run: () => void; shortcut?: string; available?: () => boolean };

export function createCommandPalette(commands: () => Command[]) {
  const dialog = document.createElement('dialog');
  dialog.id = 'command-palette';
  dialog.innerHTML = '<div class="palette-heading"><label for="command-query">Commands</label><button type="button" aria-label="Close commands">×</button></div><input type="search" id="command-query" placeholder="Search commands" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="command-options" aria-autocomplete="list"><p role="status"></p><ul id="command-options" role="listbox" aria-label="Matching commands"></ul>';
  dialog.setAttribute('aria-labelledby', 'command-query-label');
  dialog.querySelector('label')!.id = 'command-query-label';
  const input = dialog.querySelector('input')!;
  const list = dialog.querySelector('ul')!;
  const empty = dialog.querySelector('p')!;
  let opener: HTMLElement | undefined;
  let next: Command | undefined;
  let selected = 0;
  let visible: Command[] = [];

  function select(index: number): void {
    if (!visible.length) { input.removeAttribute('aria-activedescendant'); return; }
    selected = (index + visible.length) % visible.length;
    const buttons = list.querySelectorAll('button');
    buttons.forEach((button, position) => button.setAttribute('aria-selected', String(position === selected)));
    input.setAttribute('aria-activedescendant', buttons[selected].id);
    buttons[selected].scrollIntoView({ block: 'nearest' });
  }
  function execute(command: Command): void {
    next = command;
    dialog.close();
  }
  function paint(): void {
    const terms = input.value.toLowerCase().trim().split(/\s+/);
    visible = commands().filter((command) => (command.available?.() ?? true) && terms.every((term) => command.label.toLowerCase().includes(term)));
    empty.textContent = visible.length ? '' : 'No matching commands.';
    list.replaceChildren(...visible.map((command, index) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      item.setAttribute('role', 'presentation');
      button.type = 'button';
      button.id = `command-option-${index}`;
      button.setAttribute('role', 'option');
      button.tabIndex = -1;
      button.textContent = command.label;
      if (command.shortcut) {
        const keys = document.createElement('kbd');
        keys.textContent = command.shortcut;
        button.append(keys);
      }
      button.addEventListener('click', () => execute(command));
      item.append(button);
      return item;
    }));
    select(0);
  }
  dialog.addEventListener('keydown', (event) => {
    if (event.target !== input || event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      select(selected + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter' && visible[selected]) {
      event.preventDefault();
      execute(visible[selected]);
    }
  });
  input.addEventListener('input', paint);
  dialog.querySelector('button')!.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    opener?.focus({ preventScroll: true });
    const command = next;
    next = undefined;
    command?.run();
  });
  document.body.append(dialog);
  return () => {
    if (dialog.open) return;
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    input.value = '';
    dialog.showModal();
    paint();
    input.focus();
  };
}
