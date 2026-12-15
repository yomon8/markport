export function fileLabel(path: string): HTMLElement {
  const name = path.split('/').at(-1) ?? path;
  const label = document.createElement('strong');
  label.className = 'current-filename';
  label.title = path;
  label.dataset.fullPath = path;
  label.tabIndex = 0;
  const extension = name.lastIndexOf('.');
  const boundary = extension > 0 ? extension : name.length;
  const stem = document.createElement('span');
  stem.className = 'node-stem';
  stem.textContent = name.slice(0, boundary);
  const suffix = document.createElement('span');
  suffix.className = 'node-suffix';
  suffix.textContent = name.slice(boundary);
  label.append(stem, suffix);
  return label;
}
