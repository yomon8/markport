// Sandboxed documents have an opaque origin. Keep each store private to this
// document so page initialization can use Web Storage without parent access.
(() => {
  function createStorage() {
    const values = Object.create(null);
    const api = {
      get length() { return Object.keys(values).length; },
      key(index) { return Object.keys(values)[index >>> 0] ?? null; },
      getItem(key) { return values[String(key)] ?? null; },
      setItem(key, value) { values[String(key)] = String(value); },
      removeItem(key) { delete values[String(key)]; },
      clear() { for (const key of Object.keys(values)) delete values[key]; },
    };
    return new Proxy(values, {
      get(target, key) { return key in api ? api[key] : target[key]; },
      set(target, key, value) {
        target[key] = String(value);
        return true;
      },
    });
  }

  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, { value: createStorage(), configurable: true, enumerable: true });
  }

  // The sandbox blocks even method="dialog". Emulate that local action only.
  function submitDialog(button, event) {
    const form = button.form;
    const dialog = form?.closest('dialog[open]');
    if (!dialog || (button.hasAttribute('formmethod') ? button.formMethod : form.method) !== 'dialog') return;
    event.preventDefault();
    if (!form.noValidate && !button.formNoValidate && !form.reportValidity()) return;
    const submit = new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button });
    if (form.dispatchEvent(submit)) dialog.close(button.value);
  }

  function handleClick(event) {
    if (event.defaultPrevented || event.button !== 0 || !(event.target instanceof Element)) return;
    const button = event.target.closest('button, input');
    if (button?.type === 'submit') return submitDialog(button, event);

    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href]');
    if (!link) return;
    const url = new URL(link.href);
    // Keep query and fragment navigation inside the current preview.
    if (url.origin === location.origin && url.pathname === location.pathname) return;
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      event.preventDefault();
      parent.postMessage({ markportPreviewLink: url.href }, '*');
    }
  }

  // Let the page register its own click handlers first.
  window.addEventListener('DOMContentLoaded', () => window.addEventListener('click', handleClick));
})();
