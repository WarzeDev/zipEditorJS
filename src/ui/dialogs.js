import { el } from '../util.js';
import { icon } from '../icons.js';

// Promise-based modal dialogs built on <dialog>, plus toasts and a context menu.
// Everything is mounted inside the editor root so styles stay scoped.

export class UI {
  constructor(root) {
    this.root = root;
    this.toasts = el('div.ze-toasts', { role: 'status', 'aria-live': 'polite' });
    root.append(this.toasts);
    this.menu = null;
    this._closeMenu = this.closeMenu.bind(this);
  }

  /**
   * Generic modal. `body` is a node or string. Buttons: [{ label, value, primary, danger }].
   * Resolves to the clicked button's value, or null when dismissed.
   * `onSubmit(value)` may return false to keep the dialog open (e.g. failed validation).
   */
  modal({ title, body, buttons = [{ label: 'OK', value: true, primary: true }], onSubmit, wide = false, initialFocus }) {
    return new Promise((resolve) => {
      const form = el('form.ze-dialog-form', { method: 'dialog' });
      const dialog = el(`dialog.ze-dialog${wide ? '.ze-dialog-wide' : ''}`, { 'aria-label': title });
      const close = el('button.ze-icon-btn.ze-dialog-close', { type: 'button', title: 'Close', 'aria-label': 'Close' }, icon('x'));
      const footer = el('div.ze-dialog-actions');
      for (const b of buttons) {
        footer.append(el(`button.ze-btn${b.primary ? '.ze-btn-primary' : ''}${b.danger ? '.ze-btn-danger' : ''}`, {
          type: b.primary ? 'submit' : 'button',
          value: String(b.value),
          dataset: { idx: buttons.indexOf(b) },
          onclick: b.primary ? undefined : () => finish(b.value),
        }, b.label));
      }
      form.append(
        el('header.ze-dialog-header', {}, el('h2', {}, title), close),
        el('div.ze-dialog-body', {}, body),
        footer,
      );
      dialog.append(form);
      this.root.append(dialog);

      let done = false;
      const finish = async (value) => {
        if (done) return;
        if (value !== null && onSubmit) {
          const ok = await onSubmit(value);
          if (ok === false) return;
        }
        done = true;
        dialog.close();
        dialog.remove();
        resolve(value);
      };
      const primary = buttons.find((b) => b.primary);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        finish(primary ? primary.value : true);
      });
      close.addEventListener('click', () => finish(null));
      dialog.addEventListener('cancel', (e) => {
        e.preventDefault();
        finish(null);
      });
      dialog.showModal();
      const focusTarget = initialFocus ? dialog.querySelector(initialFocus) : dialog.querySelector('input, select, textarea, .ze-btn-primary');
      if (focusTarget) {
        focusTarget.focus();
        if (focusTarget.select && focusTarget.dataset.selectStem !== undefined) {
          const v = focusTarget.value;
          const dot = v.lastIndexOf('.');
          focusTarget.setSelectionRange(0, dot > 0 ? dot : v.length);
        } else if (focusTarget.select) focusTarget.select();
      }
    });
  }

  async confirm({ title, message, confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false }) {
    const result = await this.modal({
      title,
      body: el('p', {}, message),
      buttons: [
        { label: cancelLabel, value: false },
        { label: confirmLabel, value: true, primary: true, danger },
      ],
    });
    return result === true;
  }

  /** Three-way choice. Resolves to one of the values or null. */
  choose({ title, message, choices }) {
    return this.modal({ title, body: el('p', {}, message), buttons: choices });
  }

  /** Text prompt. `validate(value)` returns an error string or null. */
  async prompt({ title, label, value = '', placeholder = '', confirmLabel = 'OK', validate, selectStem = false }) {
    const input = el('input.ze-input', { type: 'text', value, placeholder, spellcheck: false, autocomplete: 'off', required: true });
    if (selectStem) input.dataset.selectStem = '';
    const error = el('p.ze-field-error', { role: 'alert' });
    input.addEventListener('input', () => (error.textContent = ''));
    const result = await this.modal({
      title,
      body: el('label.ze-field', {}, el('span', {}, label), input, error),
      buttons: [
        { label: 'Cancel', value: false },
        { label: confirmLabel, value: true, primary: true },
      ],
      onSubmit: (v) => {
        if (!v) return true;
        const message = validate ? validate(input.value) : null;
        if (message) {
          error.textContent = message;
          input.focus();
          return false;
        }
        return true;
      },
    });
    return result === true ? input.value : null;
  }

  alert({ title, message }) {
    return this.modal({ title, body: typeof message === 'string' ? el('p', {}, message) : message });
  }

  toast(message, { type = 'info', timeout = 3500, action } = {}) {
    const node = el(`div.ze-toast.ze-toast-${type}`, {},
      icon(type === 'error' ? 'alert' : type === 'success' ? 'check' : 'info'),
      el('span', {}, message),
    );
    if (action) node.append(el('button.ze-link', { type: 'button', onclick: () => { action.run(); remove(); } }, action.label));
    const remove = () => {
      node.classList.add('ze-toast-out');
      setTimeout(() => node.remove(), 200);
    };
    node.addEventListener('click', (e) => e.target === node && remove());
    while (this.toasts.children.length >= 3) this.toasts.firstElementChild.remove();
    this.toasts.append(node);
    if (timeout) setTimeout(remove, timeout);
    return remove;
  }

  /** Progress overlay; returns { update(percent, text), close() }. */
  progress(title) {
    const bar = el('div.ze-progress-bar');
    const text = el('p.ze-progress-text');
    const overlay = el('div.ze-overlay', { role: 'progressbar', 'aria-label': title },
      el('div.ze-progress-card', {}, el('h2', {}, title), el('div.ze-progress', {}, bar), text));
    this.root.append(overlay);
    return {
      update(percent, label = '') {
        bar.style.width = `${Math.max(0, Math.min(100, percent)).toFixed(1)}%`;
        overlay.setAttribute('aria-valuenow', Math.round(percent));
        text.textContent = label;
      },
      close() {
        overlay.remove();
      },
    };
  }

  /**
   * Context menu at (x, y). items: [{ label, icon, shortcut, action, disabled, danger } | 'separator']
   */
  contextMenu(x, y, items) {
    this.closeMenu();
    const menu = el('div.ze-menu', { role: 'menu', tabindex: -1 });
    for (const item of items) {
      if (item === 'separator') {
        menu.append(el('div.ze-menu-sep', { role: 'separator' }));
        continue;
      }
      if (!item || item.hidden) continue;
      menu.append(el(`button.ze-menu-item${item.danger ? '.ze-danger' : ''}`, {
        type: 'button',
        role: 'menuitem',
        disabled: item.disabled,
        onclick: () => {
          this.closeMenu();
          item.action();
        },
      }, item.icon ? icon(item.icon, { size: 16 }) : el('span.ze-menu-spacer'), el('span', {}, item.label),
      item.shortcut ? el('kbd', {}, item.shortcut) : null));
    }
    this.root.append(menu);
    const rootRect = this.root.getBoundingClientRect();
    const rect = menu.getBoundingClientRect();
    const left = Math.min(x, rootRect.right - rect.width - 4) - rootRect.left;
    const top = Math.min(y, rootRect.bottom - rect.height - 4) - rootRect.top;
    menu.style.left = `${Math.max(4, left)}px`;
    menu.style.top = `${Math.max(4, top)}px`;
    this.menu = menu;

    const buttons = () => [...menu.querySelectorAll('.ze-menu-item:not([disabled])')];
    menu.addEventListener('keydown', (e) => {
      const list = buttons();
      const i = list.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') list[(i + 1) % list.length].focus();
      else if (e.key === 'ArrowUp') list[(i - 1 + list.length) % list.length].focus();
      else if (e.key === 'Escape') this.closeMenu();
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    (buttons()[0] || menu).focus();
    setTimeout(() => {
      document.addEventListener('pointerdown', this._closeMenu, { capture: true });
      window.addEventListener('blur', this._closeMenu);
      window.addEventListener('resize', this._closeMenu);
    });
  }

  closeMenu(event) {
    if (!this.menu) return;
    if (event && event.type === 'pointerdown' && this.menu.contains(event.target)) return;
    this.menu.remove();
    this.menu = null;
    document.removeEventListener('pointerdown', this._closeMenu, { capture: true });
    window.removeEventListener('blur', this._closeMenu);
    window.removeEventListener('resize', this._closeMenu);
  }
}
