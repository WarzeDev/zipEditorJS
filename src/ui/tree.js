import { el, basename, dirname, formatBytes, isFolderPath, modKey } from '../util.js';
import { icon, kindIcon } from '../icons.js';
import { kindFromName, isSystemJunk } from '../file-types.js';

const DRAG_TYPE = 'application/x-zip-editor-paths';

/**
 * Explorer-style tree of the archive's folders and files.
 * Supports multi-select, keyboard navigation, filtering and drag-and-drop
 * (moving entries inside the archive, and dropping files from the OS).
 */
export class FileTree {
  /**
   * @param {object} hooks
   *   getArchive(), onOpen(path), onContextMenu(paths, x, y, targetFolder), onMove(paths, folder),
   *   onDropFiles(dataTransfer, folder), onSelectionChange(paths), onKeyAction(action, paths),
   *   isDirty(path)
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.expanded = new Set(['']);
    this.selection = new Set();
    this.anchor = null;
    this.focused = null;
    this.filter = '';
    this.hideJunk = true;
    this.rows = [];
    this.active = null;

    this.list = el('div.ze-tree', { role: 'tree', 'aria-label': 'Archive contents', 'aria-multiselectable': 'true', tabindex: 0 });
    this.empty = el('div.ze-tree-empty');
    this.element = el('div.ze-tree-wrap', {}, this.list, this.empty);

    this.list.addEventListener('click', (e) => this._onClick(e));
    this.list.addEventListener('dblclick', (e) => this._onDoubleClick(e));
    this.list.addEventListener('contextmenu', (e) => this._onContextMenu(e));
    this.list.addEventListener('keydown', (e) => this._onKeyDown(e));
    this.list.addEventListener('focus', () => {
      if (!this.focused && this.rows.length) this._focus(this.rows[0].path);
      else if (this.focused) this._rowFor(this.focused)?.focus();
    });
    this.element.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.ze-row')) return;
      e.preventDefault();
      this.setSelection([]);
      this.hooks.onContextMenu([], e.clientX, e.clientY, '');
    });
    this._setupDragAndDrop();
  }

  get archive() {
    return this.hooks.getArchive();
  }

  // ---------------------------------------------------------------- rendering

  render() {
    const archive = this.archive;
    this.list.replaceChildren();
    this.rows = [];
    if (!archive) return;

    const filter = this.filter.trim().toLowerCase();
    let visible = null;
    if (filter) {
      visible = new Set();
      for (const path of [...archive.files.keys(), ...archive.folders]) {
        if (!basename(path).toLowerCase().includes(filter) && !path.toLowerCase().includes(filter)) continue;
        if (this.hideJunk && isSystemJunk(path)) continue;
        visible.add(path);
        for (let p = dirname(path); p; p = dirname(p)) visible.add(p);
      }
    }

    const frag = document.createDocumentFragment();
    const walk = (folder, depth) => {
      const { folders, files } = archive.children(folder);
      for (const path of [...folders, ...files]) {
        if (this.hideJunk && isSystemJunk(path)) continue;
        if (visible && !visible.has(path)) continue;
        const isFolder = isFolderPath(path);
        const open = isFolder && (visible ? true : this.expanded.has(path));
        frag.append(this._renderRow(path, depth, isFolder, open, filter));
        this.rows.push({ path, depth });
        if (open) walk(path, depth + 1);
      }
    };
    walk('', 0);
    this.list.append(frag);

    if (!this.rows.length) {
      this.empty.textContent = filter ? `No files match “${this.filter}”.` : 'This archive is empty. Drop files here or use “Add files”.';
      this.empty.hidden = false;
    } else {
      this.empty.hidden = true;
    }

    // Drop selection entries that no longer exist.
    for (const path of [...this.selection]) if (!archive.has(path)) this.selection.delete(path);
    if (this.focused && !archive.has(this.focused)) this.focused = null;
    const focusRow = this.focused && this._rowFor(this.focused);
    if (focusRow) focusRow.tabIndex = 0;
  }

  _renderRow(path, depth, isFolder, open, filter) {
    const archive = this.archive;
    const name = basename(path);
    const entry = isFolder ? null : archive.getEntry(path);
    const kind = isFolder ? 'folder' : kindFromName(path);
    const selected = this.selection.has(path);
    const row = el('div.ze-row', {
      role: 'treeitem',
      tabindex: -1,
      draggable: 'true',
      'aria-level': depth + 1,
      'aria-selected': selected ? 'true' : 'false',
      'aria-expanded': isFolder ? String(open) : undefined,
      dataset: { path },
      style: { '--depth': depth },
      title: path,
    });
    if (selected) row.classList.add('ze-selected');
    if (path === this.active) row.classList.add('ze-active');
    if (isSystemJunk(path)) row.classList.add('ze-junk');

    row.append(
      isFolder ? el('span.ze-twisty', {}, icon('chevron', { size: 14 })) : el('span.ze-twisty'),
      el(`span.ze-row-icon.ze-kind-${kind}`, {}, icon(isFolder ? (open ? 'folder-open' : 'folder') : kindIcon(kind, path), { size: 16 })),
      el('span.ze-row-name', {}, highlight(name, filter)),
    );
    if (entry && entry.blob) row.append(el('span.ze-row-badge', { title: 'Added or changed since opening' }));
    if (this.hooks.isDirty && this.hooks.isDirty(path)) row.append(el('span.ze-row-dirty', { title: 'Unsaved changes' }, '●'));
    if (entry) row.append(el('span.ze-row-meta', {}, entry.size === null ? '' : formatBytes(entry.size)));
    if (isFolder && open) row.classList.add('ze-open');
    return row;
  }

  _rowFor(path) {
    return this.list.querySelector(`.ze-row[data-path="${CSS.escape(path)}"]`);
  }

  setActive(path) {
    this.active = path;
    this.list.querySelectorAll('.ze-active').forEach((r) => r.classList.remove('ze-active'));
    if (path) {
      for (let p = dirname(path); p; p = dirname(p)) this.expanded.add(p);
      const row = this._rowFor(path);
      if (row) row.classList.add('ze-active');
      else this.render();
    }
  }

  reveal(path) {
    for (let p = dirname(path); p; p = dirname(p)) this.expanded.add(p);
    this.render();
    this.setSelection([path]);
    this._focus(path, { scroll: true });
  }

  setFilter(value) {
    this.filter = value;
    this.render();
  }

  toggle(path, open = !this.expanded.has(path)) {
    if (open) this.expanded.add(path);
    else this.expanded.delete(path);
    this.render();
    this._focus(path);
  }

  expandAll() {
    for (const f of this.archive.folders) this.expanded.add(f);
    this.render();
  }

  collapseAll() {
    this.expanded = new Set(['']);
    this.render();
  }

  /** Apply a path rename map (old -> new) to expansion, selection and focus state. */
  remap(moved) {
    const map = (set) => new Set([...set].map((p) => moved.get(p) || p));
    this.expanded = map(this.expanded);
    this.selection = map(this.selection);
    if (this.focused) this.focused = moved.get(this.focused) || this.focused;
    if (this.anchor) this.anchor = moved.get(this.anchor) || this.anchor;
    if (this.active) this.active = moved.get(this.active) || this.active;
  }

  // ---------------------------------------------------------------- selection

  getSelection() {
    return [...this.selection];
  }

  setSelection(paths) {
    this.selection = new Set(paths);
    for (const row of this.list.children) {
      const on = this.selection.has(row.dataset.path);
      row.classList.toggle('ze-selected', on);
      row.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    this.hooks.onSelectionChange && this.hooks.onSelectionChange(this.getSelection());
  }

  selectAll() {
    this.setSelection(this.rows.map((r) => r.path));
  }

  _focus(path, { scroll = true } = {}) {
    this.focused = path;
    const prev = this.list.querySelector('.ze-row[tabindex="0"]');
    if (prev) prev.tabIndex = -1;
    const row = this._rowFor(path);
    if (!row) return;
    row.tabIndex = 0;
    row.focus({ preventScroll: !scroll });
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }

  _selectRange(to) {
    const paths = this.rows.map((r) => r.path);
    const a = paths.indexOf(this.anchor ?? to);
    const b = paths.indexOf(to);
    if (a === -1 || b === -1) return this.setSelection([to]);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    this.setSelection(paths.slice(lo, hi + 1));
  }

  // ---------------------------------------------------------------- events

  _onClick(e) {
    const row = e.target.closest('.ze-row');
    if (!row) return;
    const path = row.dataset.path;
    const isFolder = isFolderPath(path);
    if (e.shiftKey) {
      this._selectRange(path);
    } else if (modKey(e)) {
      const next = new Set(this.selection);
      next.has(path) ? next.delete(path) : next.add(path);
      this.setSelection([...next]);
      this.anchor = path;
    } else {
      this.setSelection([path]);
      this.anchor = path;
      if (isFolder) {
        this.toggle(path);
        return;
      }
      this.hooks.onOpen(path);
    }
    this._focus(path, { scroll: false });
  }

  _onDoubleClick(e) {
    const row = e.target.closest('.ze-row');
    if (row && !isFolderPath(row.dataset.path)) this.hooks.onOpen(row.dataset.path, { pin: true });
  }

  _onContextMenu(e) {
    const row = e.target.closest('.ze-row');
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    const path = row.dataset.path;
    if (!this.selection.has(path)) {
      this.setSelection([path]);
      this.anchor = path;
    }
    this._focus(path, { scroll: false });
    const target = isFolderPath(path) ? path : dirname(path);
    this.hooks.onContextMenu(this.getSelection(), e.clientX, e.clientY, target);
  }

  _onKeyDown(e) {
    if (!this.rows.length) return;
    const paths = this.rows.map((r) => r.path);
    let i = paths.indexOf(this.focused);
    const current = this.focused;
    const move = (next) => {
      const path = paths[Math.max(0, Math.min(paths.length - 1, next))];
      if (e.shiftKey) this._selectRange(path);
      else if (!modKey(e)) {
        this.setSelection([path]);
        this.anchor = path;
      }
      this._focus(path);
    };

    switch (e.key) {
      case 'ArrowDown': move(i + 1); break;
      case 'ArrowUp': move(i === -1 ? 0 : i - 1); break;
      case 'Home': move(0); break;
      case 'End': move(paths.length - 1); break;
      case 'PageDown': move(i + 15); break;
      case 'PageUp': move(i - 15); break;
      case 'ArrowRight':
        if (current && isFolderPath(current)) {
          if (!this.expanded.has(current) && !this.filter) this.toggle(current, true);
          else move(i + 1);
        }
        break;
      case 'ArrowLeft':
        if (current && isFolderPath(current) && this.expanded.has(current) && !this.filter) this.toggle(current, false);
        else if (current && dirname(current)) move(paths.indexOf(dirname(current)));
        break;
      case 'Enter':
        if (!current) return;
        if (isFolderPath(current)) this.toggle(current);
        else this.hooks.onOpen(current, { pin: true });
        break;
      case ' ':
        if (!current) return;
        if (modKey(e)) {
          const next = new Set(this.selection);
          next.has(current) ? next.delete(current) : next.add(current);
          this.setSelection([...next]);
        } else this.setSelection([current]);
        break;
      case 'F2':
        if (current) this.hooks.onKeyAction('rename', [current]);
        break;
      case 'Delete':
        if (this.selection.size) this.hooks.onKeyAction('delete', this.getSelection());
        break;
      case 'Backspace':
        if (modKey(e) && this.selection.size) this.hooks.onKeyAction('delete', this.getSelection());
        else return;
        break;
      case 'a':
        if (!modKey(e)) return;
        this.selectAll();
        break;
      case 'ContextMenu': {
        if (!current) return;
        const rect = this._rowFor(current).getBoundingClientRect();
        if (!this.selection.has(current)) this.setSelection([current]);
        this.hooks.onContextMenu(this.getSelection(), rect.left + 24, rect.bottom, isFolderPath(current) ? current : dirname(current));
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  _setupDragAndDrop() {
    let dragPaths = null;
    let overRow = null;
    const clearOver = () => {
      if (overRow) overRow.classList.remove('ze-drop-target');
      this.element.classList.remove('ze-drop-root');
      overRow = null;
    };
    const targetFolder = (e) => {
      const row = e.target.closest('.ze-row');
      if (!row) return { folder: '', row: null };
      const path = row.dataset.path;
      return isFolderPath(path) ? { folder: path, row } : { folder: dirname(path), row: dirname(path) ? this._rowFor(dirname(path)) : null };
    };

    this.list.addEventListener('dragstart', (e) => {
      const row = e.target.closest('.ze-row');
      if (!row) return;
      const path = row.dataset.path;
      if (!this.selection.has(path)) this.setSelection([path]);
      dragPaths = this.getSelection();
      e.dataTransfer.effectAllowed = 'copyMove';
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(dragPaths));
      e.dataTransfer.setData('text/plain', dragPaths.join('\n'));
    });
    this.list.addEventListener('dragend', () => {
      dragPaths = null;
      clearOver();
    });

    this.element.addEventListener('dragover', (e) => {
      const types = Array.from(e.dataTransfer.types);
      const internal = types.includes(DRAG_TYPE);
      if (!internal && !types.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      const { folder, row } = targetFolder(e);
      if (internal && dragPaths && dragPaths.some((p) => isFolderPath(p) && folder.startsWith(p))) {
        e.dataTransfer.dropEffect = 'none';
        clearOver();
        return;
      }
      e.dataTransfer.dropEffect = internal ? 'move' : 'copy';
      if (row !== overRow) {
        clearOver();
        overRow = row;
        if (row) row.classList.add('ze-drop-target');
      }
      if (!row) this.element.classList.add('ze-drop-root');
    });
    this.element.addEventListener('dragleave', (e) => {
      if (!this.element.contains(e.relatedTarget)) clearOver();
    });
    this.element.addEventListener('drop', (e) => {
      const types = Array.from(e.dataTransfer.types);
      if (!types.includes(DRAG_TYPE) && !types.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      const { folder } = targetFolder(e);
      clearOver();
      if (types.includes(DRAG_TYPE)) {
        const paths = JSON.parse(e.dataTransfer.getData(DRAG_TYPE) || '[]');
        if (paths.length) this.hooks.onMove(paths, folder);
      } else {
        this.hooks.onDropFiles(e.dataTransfer, folder);
      }
    });
  }
}

function highlight(name, filter) {
  if (!filter) return name;
  const i = name.toLowerCase().indexOf(filter);
  if (i === -1) return name;
  return [name.slice(0, i), el('mark', {}, name.slice(i, i + filter.length)), name.slice(i + filter.length)];
}
