import { Archive } from './archive.js';
import { kindFromName, kindFromBytes, mimeType, isSystemJunk, KIND_LABELS } from './file-types.js';
import { icon, kindIcon } from './icons.js';
import { UI } from './ui/dialogs.js';
import { FileTree } from './ui/tree.js';
import { viewersFor, viewerById } from './viewers/index.js';
import {
  el, basename, dirname, extname, formatBytes, isFolderPath, uniqueName, validateName, saveBlob, pickFiles,
  filesFromDataTransfer, isEditableTarget, modKey, shortcutLabel, settings, clamp, normalizePath,
} from './util.js';

/**
 * A complete zip editor mounted into `container`.
 *
 *   const editor = new ZipEditor(document.getElementById('app'));
 *   await editor.open(fileOrBlobOrUrl);
 *   const blob = await editor.toBlob();
 *
 * Events (addEventListener): "open", "change", "export", "close".
 */
export class ZipEditor extends EventTarget {
  /**
   * @param {HTMLElement} container
   * @param {object} [options]
   * @param {'auto'|'light'|'dark'} [options.theme]  initial theme (default: saved choice or "auto")
   * @param {boolean} [options.standalone]  manage document.title and warn before leaving the page
   */
  constructor(container, options = {}) {
    super();
    this.container = container;
    this.options = options;
    this.archive = null;
    this.tabs = [];
    this.activeTab = null;
    this._disposers = [];

    this._buildLayout();
    this.ui = new UI(this.root);
    this.tree = new FileTree({
      getArchive: () => this.archive,
      onOpen: (path) => this.openFile(path),
      onContextMenu: (paths, x, y, folder) => this._treeMenu(paths, x, y, folder),
      onMove: (paths, folder) => this.moveInto(paths, folder),
      onDropFiles: (dt, folder) => this.handleDrop(dt, folder),
      onKeyAction: (action, paths) => (action === 'rename' ? this.rename(paths[0]) : this.remove(paths)),
      isDirty: (path) => this.tabs.some((t) => t.path === path && t.dirty),
    });
    this.treeHost.append(this.tree.element);
    this.tree.hideJunk = settings.get('hideJunk', true);

    this.setTheme(options.theme || settings.get('theme', 'auto'));
    this._bindGlobalEvents();
    this._renderAll();
  }

  // =================================================================== layout

  _buildLayout() {
    const btn = (iconName, label, onclick, extra = {}) =>
      el(`button.ze-btn${extra.primary ? '.ze-btn-primary' : ''}${extra.compact ? '.ze-btn-compact' : ''}`, { type: 'button', title: extra.title || label, onclick }, icon(iconName, { size: 16 }), el('span.ze-btn-label', {}, label));
    const iconBtn = (iconName, label, onclick) => el('button.ze-icon-btn', { type: 'button', title: label, 'aria-label': label, onclick }, icon(iconName));

    this.nameButton = el('button.ze-archive-name', { type: 'button', title: 'Rename archive', onclick: () => this.renameArchive() });
    this.themeButton = iconBtn('monitor', 'Theme', () => this.cycleTheme());
    this.sidebarButton = iconBtn('sidebar', 'Toggle sidebar', () => this.toggleSidebar());

    this.archiveActions = el('div.ze-top-actions', {},
      btn('upload', 'Add files', () => this.addFilesDialog(), { title: 'Add files to the selected folder' }),
      btn('file-plus', 'New file', () => this.newFile(), { compact: true, title: 'New file (Alt+N)' }),
      btn('folder-plus', 'New folder', () => this.newFolder(), { compact: true, title: 'New folder (Alt+Shift+N)' }),
      iconBtn('more', 'More actions', (e) => this._moreMenu(e.currentTarget)),
      btn('download', 'Export zip', () => this.exportDialog(), { primary: true, title: `Export zip (${shortcutLabel('Mod+Shift+S')})` }),
    );

    this.topbar = el('header.ze-topbar', {},
      this.sidebarButton,
      el('div.ze-brand', {}, icon('logo', { size: 22 }), el('span', {}, 'zip', el('b', {}, 'Editor'))),
      this.nameButton,
      el('div.ze-spacer'),
      el('div.ze-top-file', {},
        btn('archive-plus', 'New', () => this.createDialog(), { compact: true, title: 'New empty archive' }),
        btn('folder-open', 'Open', () => this.openDialog(), { compact: true, title: `Open a zip file (${shortcutLabel('Mod+O')})` })),
      this.archiveActions,
      iconBtn('keyboard', 'Keyboard shortcuts (?)', () => this.showShortcuts()),
      this.themeButton,
    );

    this.filterInput = el('input.ze-input.ze-filter', { type: 'search', placeholder: 'Filter files…', 'aria-label': 'Filter files', spellcheck: false });
    this.filterInput.addEventListener('input', () => this.tree.setFilter(this.filterInput.value));
    this.filterInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.tree.list.focus();
      } else if (e.key === 'Escape' && this.filterInput.value) {
        e.stopPropagation();
        this.filterInput.value = '';
        this.tree.setFilter('');
      }
    });
    this.treeHost = el('div.ze-tree-host');
    this.sidebarStats = el('div.ze-sidebar-footer');
    this.sidebar = el('aside.ze-sidebar', { 'aria-label': 'Files' },
      el('div.ze-sidebar-head', {}, this.filterInput),
      this.treeHost,
      this.sidebarStats);
    this.resizer = el('div.ze-resizer', { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize sidebar', tabindex: 0 });

    this.tabBar = el('div.ze-tabs', { role: 'tablist', 'aria-label': 'Open files' });
    this.viewerBar = el('div.ze-viewer-bar');
    this.panelHost = el('div.ze-panels');
    this.statusLeft = el('div.ze-status-left');
    this.statusRight = el('div.ze-status-right');
    this.statusbar = el('footer.ze-statusbar', {}, this.statusLeft, this.statusRight);
    this.emptyState = el('div.ze-empty-state');
    this.main = el('main.ze-main', {}, this.tabBar, this.viewerBar, this.panelHost, this.emptyState, this.statusbar);
    this.welcome = this._buildWelcome();
    this.dropOverlay = el('div.ze-drop-overlay', { hidden: true }, el('div', {}, icon('upload', { size: 40 }), el('p', {}, 'Drop to add')));

    this.body = el('div.ze-body', {}, this.sidebar, this.resizer, this.main, this.welcome);
    this.root = el('div.ze', { tabindex: -1 }, this.topbar, this.body, this.dropOverlay);
    this.container.append(this.root);

    this.sidebarWidth = settings.get('sidebarWidth', 300);
    this.root.style.setProperty('--ze-sidebar-width', `${this.sidebarWidth}px`);
    if (settings.get('sidebarCollapsed', false)) this.root.classList.add('ze-sidebar-collapsed');
    this._bindResizer();
  }

  _buildWelcome() {
    const feature = (iconName, title, text) => el('li', {}, icon(iconName, { size: 20 }), el('div', {}, el('strong', {}, title), el('span', {}, text)));
    return el('section.ze-welcome', {},
      el('div.ze-welcome-inner', {},
        el('div.ze-welcome-logo', {}, icon('logo', { size: 44 })),
        el('h1', {}, 'Open, edit and build zip files'),
        el('p.ze-lead', {}, 'Everything runs in your browser. Your files are never uploaded.'),
        el('div.ze-dropzone', {
          tabindex: 0,
          role: 'button',
          onclick: () => this.openDialog(),
          onkeydown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), this.openDialog()),
        },
        icon('upload', { size: 32 }),
        el('strong', {}, 'Drop a zip file here, or click to choose one'),
        el('span.ze-muted', {}, 'Also works with .jar, .docx, .xlsx, .epub, .apk and other zip-based formats. Drop ordinary files to start a new archive.')),
        el('div.ze-welcome-actions', {},
          el('button.ze-btn.ze-btn-primary.ze-btn-lg', { type: 'button', onclick: () => this.openDialog() }, icon('folder-open', { size: 18 }), 'Open zip…'),
          el('button.ze-btn.ze-btn-lg', { type: 'button', onclick: () => this.createDialog() }, icon('archive-plus', { size: 18 }), 'New empty zip')),
        el('ul.ze-features', {},
          feature('search', 'Browse and search', 'Folder tree, filtering, drag and drop to move or add files.'),
          feature('file-code', 'Edit text and code', 'Line numbers, find and replace, Markdown and HTML preview.'),
          feature('brush', 'Edit images', 'Brush, fill, selection, color adjustments, resize, crop and rotate.'),
          feature('video', 'Preview anything', 'Images, audio, video, PDF, fonts, nested archives and a hex viewer.'),
          feature('download', 'Export your way', 'Choose compression, strip system files, export single files or folders.'),
          feature('keyboard', 'Keyboard friendly', 'Shortcuts for everything. Press ? to see them.')),
      ));
  }

  _bindResizer() {
    let start = null;
    this.resizer.addEventListener('pointerdown', (e) => {
      start = { x: e.clientX, width: this.sidebar.getBoundingClientRect().width };
      this.resizer.setPointerCapture(e.pointerId);
      this.root.classList.add('ze-resizing');
    });
    this.resizer.addEventListener('pointermove', (e) => {
      if (!start) return;
      this._setSidebarWidth(start.width + e.clientX - start.x);
    });
    const end = () => {
      if (!start) return;
      start = null;
      this.root.classList.remove('ze-resizing');
      settings.set('sidebarWidth', this.sidebarWidth);
    };
    this.resizer.addEventListener('pointerup', end);
    this.resizer.addEventListener('pointercancel', end);
    this.resizer.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      this._setSidebarWidth(this.sidebarWidth + (e.key === 'ArrowLeft' ? -20 : 20));
      settings.set('sidebarWidth', this.sidebarWidth);
    });
  }

  _setSidebarWidth(width) {
    this.sidebarWidth = clamp(Math.round(width), 180, Math.max(200, this.root.clientWidth * 0.6));
    this.root.style.setProperty('--ze-sidebar-width', `${this.sidebarWidth}px`);
  }

  toggleSidebar(force) {
    const narrow = this.root.clientWidth < 760;
    if (narrow) {
      this.root.classList.toggle('ze-sidebar-open', force);
    } else {
      const collapsed = this.root.classList.toggle('ze-sidebar-collapsed', force === undefined ? undefined : !force);
      settings.set('sidebarCollapsed', collapsed);
    }
  }

  // =================================================================== theme

  setTheme(theme) {
    this.theme = theme;
    settings.set('theme', theme);
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      this.root.dataset.theme = theme === 'auto' ? (media.matches ? 'dark' : 'light') : theme;
    };
    apply();
    if (!this._themeListener) {
      this._themeListener = () => this.theme === 'auto' && apply();
      media.addEventListener('change', this._themeListener);
      this._disposers.push(() => media.removeEventListener('change', this._themeListener));
    }
    const label = { auto: 'Theme: follow system', light: 'Theme: light', dark: 'Theme: dark' }[theme];
    this.themeButton.replaceChildren(icon({ auto: 'monitor', light: 'sun', dark: 'moon' }[theme]));
    this.themeButton.title = label;
    this.themeButton.setAttribute('aria-label', label);
  }

  cycleTheme() {
    const order = ['auto', 'light', 'dark'];
    this.setTheme(order[(order.indexOf(this.theme) + 1) % order.length]);
  }

  // =================================================================== archive lifecycle

  /**
   * Open an archive. `source` may be a File, Blob, ArrayBuffer, typed array or URL string.
   * Returns false if the user cancelled (unsaved changes) and throws on invalid input.
   */
  async open(source, name, { confirmDiscard = true } = {}) {
    if (confirmDiscard && !(await this._confirmDiscard())) return false;
    const progress = this.ui.progress('Opening archive…');
    progress.update(10, typeof source === 'string' ? 'Downloading…' : 'Reading…');
    try {
      let data = source;
      if (typeof source === 'string') {
        const res = await fetch(source);
        if (!res.ok) throw new Error(`Could not download the archive (${res.status}).`);
        data = await res.blob();
        name = name || decodeURIComponent(new URL(source, location.href).pathname.split('/').pop() || '') || 'archive.zip';
      }
      progress.update(50, 'Reading the zip directory…');
      const archive = await Archive.load(data, name || (source && source.name) || 'archive.zip');
      this._setArchive(archive);
      for (const warning of archive.warnings) this.ui.toast(warning, { type: 'info', timeout: 8000 });
      this.dispatchEvent(new CustomEvent('open', { detail: { archive } }));
      return true;
    } finally {
      progress.close();
    }
  }

  /** Start a new, empty archive. */
  async create(name = 'untitled.zip', { confirmDiscard = true } = {}) {
    if (confirmDiscard && !(await this._confirmDiscard())) return false;
    this._setArchive(new Archive(name));
    this.dispatchEvent(new CustomEvent('open', { detail: { archive: this.archive } }));
    return true;
  }

  /** Close the current archive (asks first if there are unsaved changes). */
  async close() {
    if (!(await this._confirmDiscard())) return false;
    this._setArchive(null);
    this.dispatchEvent(new CustomEvent('close'));
    return true;
  }

  getArchive() {
    return this.archive;
  }

  /** Build the zip as a Blob, applying unsaved editor changes first if `applyOpenChanges` is set. */
  async toBlob(options = {}) {
    if (!this.archive) throw new Error('No archive is open.');
    if (options.applyOpenChanges) await this.saveAll();
    return this.archive.toBlob(options);
  }

  get hasUnsavedChanges() {
    return !!this.archive && (this.archive.modified || this.tabs.some((t) => t.dirty));
  }

  _setArchive(archive) {
    for (const tab of [...this.tabs]) this._destroyTab(tab);
    this.tabs = [];
    this.activeTab = null;
    if (this.archive) this.archive.removeEventListener('change', this._onArchiveChange);
    this.archive = archive;
    this.tree.expanded = new Set(['']);
    this.tree.selection.clear();
    this.tree.filter = '';
    this.filterInput.value = '';
    if (archive) {
      this._onArchiveChange = (e) => this._handleArchiveChange(e.detail);
      archive.addEventListener('change', this._onArchiveChange);
      // Expand a single top-level folder automatically; most zips wrap everything in one.
      const { folders, files } = archive.children('');
      if (folders.length === 1 && files.length === 0) this.tree.expanded.add(folders[0]);
    }
    this._renderAll();
  }

  async _confirmDiscard() {
    if (!this.hasUnsavedChanges) return true;
    return this.ui.confirm({
      title: 'Discard changes?',
      message: `“${this.archive.name}” has changes that have not been exported. Continue and lose them?`,
      confirmLabel: 'Discard changes',
      danger: true,
    });
  }

  _handleArchiveChange({ type, paths, moved }) {
    if (moved && moved.size) {
      this.tree.remap(moved);
      for (const tab of this.tabs) {
        const next = moved.get(tab.path);
        if (next) this._retitleTab(tab, next);
      }
    }
    for (const tab of [...this.tabs]) {
      if (!this.archive.files.has(tab.path)) {
        this._destroyTab(tab);
        continue;
      }
      // Reload clean tabs whose file was replaced from outside the tab.
      if ((type === 'update' || type === 'batch') && paths.includes(tab.path) && !tab.dirty && !tab.saving) {
        this._loadViewer(tab, tab.viewerId);
      }
    }
    this._scheduleRender();
    this.dispatchEvent(new CustomEvent('change', { detail: { type, paths } }));
  }

  _scheduleRender() {
    if (this._renderQueued) return;
    this._renderQueued = true;
    requestAnimationFrame(() => {
      this._renderQueued = false;
      this._renderAll();
    });
  }

  _renderAll() {
    const has = !!this.archive;
    this.root.classList.toggle('ze-no-archive', !has);
    this.archiveActions.hidden = !has;
    this.nameButton.hidden = !has;
    this.welcome.hidden = has;
    if (has) {
      this.nameButton.replaceChildren(icon('archive', { size: 16 }), el('span', {}, this.archive.name));
      this.nameButton.classList.toggle('ze-modified', this.hasUnsavedChanges);
      const s = this.archive.stats();
      const text = `${s.files.toLocaleString()} file${s.files === 1 ? '' : 's'} · ${s.folders.toLocaleString()} folder${s.folders === 1 ? '' : 's'} · ${formatBytes(s.size)}`;
      this.sidebarStats.textContent = text;
      this.statusRight.textContent = s.compressed !== null && s.files ? `${formatBytes(s.compressed)} compressed` : '';
    }
    this.tree.render();
    this.tree.setActive(this.activeTab ? this.activeTab.path : null);
    this._renderTabs();
    this._renderViewerBar();
    if (this.options.standalone) {
      document.title = has ? `${this.hasUnsavedChanges ? '● ' : ''}${this.archive.name} — zipEditor` : 'zipEditor — edit zip files in your browser';
    }
  }

  // =================================================================== tabs & viewers

  /** Open a file from the archive in a tab. `viewerId` forces a specific viewer. */
  async openFile(path, { viewerId } = {}) {
    if (!this.archive || !this.archive.files.has(path)) return;
    if (this.root.classList.contains('ze-sidebar-open')) this.toggleSidebar(false);
    let tab = this.tabs.find((t) => t.path === path);
    if (tab) {
      this.activate(tab);
      if (viewerId && viewerId !== tab.viewerId) await this.switchViewer(tab, viewerId);
      return tab;
    }
    const kind = await this._detectKind(path);
    const viewers = viewersFor(kind, path);
    const viewer = (viewerId && viewerById(viewerId)) || viewers[0];
    tab = {
      path,
      kind,
      viewerId: viewer.id,
      dirty: false,
      instance: null,
      panel: el('div.ze-panel', { role: 'tabpanel' }),
    };
    this.tabs.push(tab);
    this.panelHost.append(tab.panel);
    this.activate(tab);
    await this._loadViewer(tab, viewer.id);
    return tab;
  }

  async _detectKind(path) {
    const entry = this.archive.getEntry(path);
    if (entry.kind) return entry.kind;
    let kind = kindFromName(path);
    if (kind === 'unknown') {
      try {
        const blob = await this.archive.getBlob(path);
        kind = kindFromBytes(new Uint8Array(await blob.slice(0, 4096).arrayBuffer()));
      } catch {
        kind = 'binary';
      }
    }
    entry.kind = kind;
    return kind;
  }

  async _loadViewer(tab, viewerId) {
    const viewer = viewerById(viewerId);
    if (tab.instance) {
      tab.instance.destroy && tab.instance.destroy();
      tab.instance = null;
    }
    tab.viewerId = viewer.id;
    tab.dirty = false;
    const token = (tab.loadToken = Symbol('load'));
    tab.panel.replaceChildren(el('div.ze-center', {}, el('div.ze-spinner', { role: 'status', 'aria-label': 'Loading' })));
    this._renderViewerBar();

    const ctx = this._contextFor(tab);
    try {
      const instance = await viewer.create(ctx);
      if (tab.loadToken !== token || !this.tabs.includes(tab)) {
        instance.destroy && instance.destroy();
        return;
      }
      tab.instance = instance;
      tab.panel.replaceChildren(instance.element);
      if (this.activeTab === tab) {
        this._renderViewerBar();
        requestAnimationFrame(() => instance.focus && instance.focus());
      }
    } catch (err) {
      if (tab.loadToken !== token) return;
      if (err && err.message === 'cancelled') {
        this._destroyTab(tab);
        this._renderAll();
        return;
      }
      tab.panel.replaceChildren(this._errorPanel(tab, err));
      this._renderViewerBar();
    }
  }

  _errorPanel(tab, err) {
    return el('div.ze-center', {}, el('div.ze-error-card', {},
      icon('alert', { size: 36 }),
      el('h2', {}, 'This file could not be shown'),
      el('p', {}, err && err.message ? err.message : String(err)),
      el('div.ze-details-actions', {},
        el('button.ze-btn', { type: 'button', onclick: () => this.switchViewer(tab, 'hex') }, icon('hex', { size: 16 }), 'View as hex'),
        el('button.ze-btn', { type: 'button', onclick: () => this.switchViewer(tab, 'text') }, icon('file-text', { size: 16 }), 'Open as text'),
        el('button.ze-btn', { type: 'button', onclick: () => this.downloadFile(tab.path) }, icon('download', { size: 16 }), 'Download'))));
  }

  _contextFor(tab) {
    const editor = this;
    return {
      get path() { return tab.path; },
      get entry() { return editor.archive.getEntry(tab.path); },
      get kind() { return tab.kind; },
      get mimeType() { return mimeType(tab.path); },
      archive: this.archive,
      ui: this.ui,
      getBlob: () => this.archive.getBlob(tab.path),
      setDirty: (dirty) => this._setDirty(tab, dirty),
      actions: {
        openWith: (id) => this.switchViewer(tab, id),
        download: () => this.downloadFile(tab.path),
        replace: () => this.replaceFile(tab.path),
        extractArchive: (inner) => this.extractArchive(tab.path, inner),
        openArchive: (blob, name) => this.open(new File([blob], name), name),
      },
    };
  }

  async switchViewer(tab, viewerId) {
    if (tab.dirty && !(await this._confirmCloseTab(tab, 'switching viewers'))) {
      this._renderViewerBar();
      return;
    }
    await this._loadViewer(tab, viewerId);
  }

  activate(tab) {
    this.activeTab = tab;
    for (const t of this.tabs) t.panel.hidden = t !== tab;
    this.tree.setActive(tab ? tab.path : null);
    this._renderTabs();
    this._renderViewerBar();
    if (tab && tab.instance && tab.instance.focus) requestAnimationFrame(() => tab.instance.focus());
  }

  async closeTab(tab) {
    if (tab.dirty && !(await this._confirmCloseTab(tab, 'closing'))) return false;
    const index = this.tabs.indexOf(tab);
    this._destroyTab(tab);
    if (!this.activeTab && this.tabs.length) this.activate(this.tabs[Math.min(index, this.tabs.length - 1)]);
    this._renderAll();
    return true;
  }

  async _confirmCloseTab(tab, verb) {
    const choice = await this.ui.choose({
      title: 'Unsaved changes',
      message: `Save your changes to “${basename(tab.path)}” before ${verb}?`,
      choices: [
        { label: 'Cancel', value: 'cancel' },
        { label: 'Discard', value: 'discard', danger: true },
        { label: 'Save', value: 'save', primary: true },
      ],
    });
    if (choice === 'save') return this.saveTab(tab);
    return choice === 'discard';
  }

  _destroyTab(tab) {
    tab.loadToken = null;
    if (tab.instance && tab.instance.destroy) tab.instance.destroy();
    tab.panel.remove();
    this.tabs = this.tabs.filter((t) => t !== tab);
    if (this.activeTab === tab) this.activeTab = null;
  }

  _retitleTab(tab, path) {
    tab.path = path;
  }

  _setDirty(tab, dirty) {
    if (tab.dirty === dirty) return;
    tab.dirty = dirty;
    this._renderTabs();
    this._renderViewerBar();
    this.nameButton.classList.toggle('ze-modified', this.hasUnsavedChanges);
    const row = this.tree._rowFor(tab.path);
    if (row) this.tree.render();
  }

  /** Write a tab's changes into the archive. */
  async saveTab(tab = this.activeTab) {
    if (!tab || !tab.instance || !tab.instance.getBlob) return false;
    if (!tab.dirty) return true;
    try {
      tab.saving = true;
      const blob = await tab.instance.getBlob();
      this.archive.setFileData(tab.path, blob);
      tab.instance.markSaved && tab.instance.markSaved();
      this._setDirty(tab, false);
      return true;
    } catch (err) {
      this.ui.toast(`Could not save: ${err.message}`, { type: 'error' });
      return false;
    } finally {
      tab.saving = false;
    }
  }

  async saveAll() {
    for (const tab of this.tabs) if (tab.dirty) await this.saveTab(tab);
  }

  _renderTabs() {
    this.tabBar.replaceChildren();
    this.tabBar.hidden = !this.tabs.length;
    for (const tab of this.tabs) {
      const active = tab === this.activeTab;
      const close = el('button.ze-tab-close', {
        type: 'button',
        title: tab.dirty ? 'Unsaved changes — close' : 'Close (Alt+W)',
        'aria-label': `Close ${basename(tab.path)}`,
        tabindex: -1,
        onclick: (e) => {
          e.stopPropagation();
          this.closeTab(tab);
        },
      }, tab.dirty ? el('span.ze-dot') : icon('x', { size: 14 }));
      const node = el(`div.ze-tab${active ? '.ze-active' : ''}${tab.dirty ? '.ze-dirty' : ''}`, {
        role: 'tab',
        tabindex: active ? 0 : -1,
        'aria-selected': String(active),
        title: tab.path,
        onclick: () => this.activate(tab),
        onauxclick: (e) => e.button === 1 && this.closeTab(tab),
        onkeydown: (e) => {
          const i = this.tabs.indexOf(tab);
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            const next = this.tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + this.tabs.length) % this.tabs.length];
            this.activate(next);
            this.tabBar.children[this.tabs.indexOf(next)].focus();
          } else if (e.key === 'Delete') this.closeTab(tab);
        },
      }, el(`span.ze-kind-${tab.kind}`, {}, icon(kindIcon(tab.kind, tab.path), { size: 14 })), el('span.ze-tab-name', {}, basename(tab.path)), close);
      this.tabBar.append(node);
      if (active) requestAnimationFrame(() => node.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    }
  }

  _renderViewerBar() {
    const tab = this.activeTab;
    this.viewerBar.replaceChildren();
    this.viewerBar.hidden = !tab;
    this.statusLeft.replaceChildren();
    this.emptyState.hidden = !this.archive || !!tab;
    if (!tab) {
      if (this.archive) this._renderEmptyState();
      return;
    }

    const crumbs = el('nav.ze-crumbs', { 'aria-label': 'File location' });
    const parts = tab.path.split('/');
    parts.forEach((part, i) => {
      const folder = parts.slice(0, i + 1).join('/') + '/';
      const last = i === parts.length - 1;
      crumbs.append(last
        ? el('span.ze-crumb.ze-crumb-current', {}, part)
        : el('button.ze-crumb', { type: 'button', onclick: () => this.tree.reveal(folder) }, part));
      if (!last) crumbs.append(el('span.ze-crumb-sep', { 'aria-hidden': 'true' }, '/'));
    });

    const options = viewersFor(tab.kind, tab.path);
    const select = el('select.ze-select', { 'aria-label': 'Open with', title: 'Open with' },
      options.map((v) => el('option', { value: v.id, selected: v.id === tab.viewerId }, v.label)));
    select.value = tab.viewerId;
    select.addEventListener('change', () => this.switchViewer(tab, select.value));

    const instance = tab.instance;
    const editable = instance && typeof instance.getBlob === 'function';
    this.viewerBar.append(
      crumbs,
      el('div.ze-viewer-tools', {}, ...(instance && instance.tools ? instance.tools : [])),
      el('div.ze-viewer-actions', {},
        select,
        editable ? el('button.ze-btn.ze-btn-sm.ze-btn-primary', {
          type: 'button',
          disabled: !tab.dirty,
          title: `Save changes into the archive (${shortcutLabel('Mod+S')})`,
          onclick: () => this.saveTab(tab),
        }, icon('save', { size: 15 }), el('span.ze-btn-label', {}, 'Save')) : null,
        el('button.ze-icon-btn', { type: 'button', title: 'Download this file', 'aria-label': 'Download this file', onclick: () => this.downloadFile(tab.path) }, icon('download', { size: 16 })),
      ),
    );
    const status = instance && instance.statusText;
    if (status) this.statusLeft.append(status instanceof Node ? status : String(status));
    this.statusLeft.prepend(el('span.ze-status-kind', {}, KIND_LABELS[tab.kind] || 'File'), tab.dirty ? el('span.ze-status-dirty', {}, 'Unsaved') : '');
  }

  _renderEmptyState() {
    const s = this.archive.stats();
    this.emptyState.replaceChildren(el('div.ze-empty-card', {},
      icon('archive', { size: 40 }),
      el('h2', {}, this.archive.name),
      el('p.ze-muted', {}, s.files ? 'Select a file in the sidebar to view or edit it.' : 'This archive is empty. Add some files to get started.'),
      el('div.ze-details-actions', {},
        el('button.ze-btn', { type: 'button', onclick: () => this.addFilesDialog() }, icon('upload', { size: 16 }), 'Add files'),
        el('button.ze-btn', { type: 'button', onclick: () => this.addFolderDialog() }, icon('folder-plus', { size: 16 }), 'Add a folder'),
        el('button.ze-btn', { type: 'button', onclick: () => this.newFile() }, icon('file-plus', { size: 16 }), 'New file')),
      el('p.ze-muted.ze-small', {}, 'Tip: drag files from your computer anywhere onto this window.')));
  }

  // =================================================================== file operations

  /** Folder that new items go into: the selected folder, or the parent of the selected file. */
  _targetFolder() {
    const sel = this.tree.getSelection();
    if (sel.length === 1) return isFolderPath(sel[0]) ? sel[0] : dirname(sel[0]);
    if (this.activeTab) return dirname(this.activeTab.path);
    return '';
  }

  async newFile(folder = this._targetFolder()) {
    if (!this.archive) return;
    const name = await this.ui.prompt({
      title: 'New file',
      label: folder ? `Name (in ${folder})` : 'Name',
      value: 'untitled.txt',
      selectStem: true,
      confirmLabel: 'Create',
      validate: (v) => validateName(v) || (this.archive.exists(folder + v) ? 'Something with that name already exists here.' : null),
    });
    if (name === null) return;
    const path = this.archive.addFile(folder + name, '', { overwrite: false });
    this.tree.reveal(path);
    await this.openFile(path);
  }

  async newFolder(folder = this._targetFolder()) {
    if (!this.archive) return;
    const name = await this.ui.prompt({
      title: 'New folder',
      label: folder ? `Name (in ${folder})` : 'Name',
      value: 'New folder',
      confirmLabel: 'Create',
      validate: (v) => validateName(v) || (this.archive.exists(folder + v) ? 'Something with that name already exists here.' : null),
    });
    if (name === null) return;
    const path = this.archive.addFolder(folder + name);
    this.tree.expanded.add(path);
    this.tree.reveal(path);
  }

  async addFilesDialog(folder = this._targetFolder()) {
    if (!this.archive) return;
    const files = await pickFiles({ multiple: true });
    if (files.length) await this.addFiles(files.map((file) => ({ path: file.name, file })), folder);
  }

  async addFolderDialog(folder = this._targetFolder()) {
    if (!this.archive) return;
    const files = await pickFiles({ directory: true });
    if (files.length) await this.addFiles(files.map((file) => ({ path: file.webkitRelativePath || file.name, file })), folder);
  }

  /**
   * Add [{ path, file }] under `folder`. Entries with file === null are folders.
   * Asks once how to handle name conflicts.
   */
  async addFiles(items, folder = '') {
    if (!this.archive) await this.create('untitled.zip', { confirmDiscard: false });
    const archive = this.archive;
    const conflicts = items.filter((i) => i.file && archive.files.has(normalizePath(folder + i.path)));
    let policy = 'replace';
    if (conflicts.length) {
      policy = await this.ui.choose({
        title: conflicts.length === 1 ? 'File already exists' : `${conflicts.length} files already exist`,
        message: conflicts.length === 1
          ? `“${normalizePath(folder + conflicts[0].path)}” already exists. What do you want to do?`
          : 'Some of the files you are adding already exist in the archive. What do you want to do?',
        choices: [
          { label: 'Cancel', value: null },
          { label: 'Skip', value: 'skip' },
          { label: 'Keep both', value: 'rename' },
          { label: 'Replace', value: 'replace', primary: true },
        ],
      });
      if (!policy) return;
    }
    let added = 0;
    let lastPath = null;
    await archive.batch(async () => {
      for (const { path, file } of items) {
        let target = normalizePath(folder + path, { folder: !file });
        if (!target) continue;
        if (!file) {
          if (!archive.files.has(target.slice(0, -1))) archive.addFolder(target);
          continue;
        }
        if (archive.folders.has(target + '/')) target = uniqueName(target, (p) => archive.exists(p));
        if (archive.files.has(target)) {
          if (policy === 'skip') continue;
          if (policy === 'rename') target = uniqueName(target, (p) => archive.exists(p));
        }
        lastPath = archive.addFile(target, file, { date: file.lastModified ? new Date(file.lastModified) : new Date() });
        added++;
      }
    });
    if (lastPath) this.tree.reveal(lastPath);
    if (added) this.ui.toast(`Added ${added} file${added === 1 ? '' : 's'}.`, { type: 'success' });
  }

  async handleDrop(dataTransfer, folder = this._targetFolder()) {
    const items = await filesFromDataTransfer(dataTransfer);
    if (!items.length) return;
    const onlyZip = items.length === 1 && items[0].file && /\.(zip|jar|apk|docx|xlsx|pptx|odt|ods|odp|epub|mrpack|mcpack|mcworld|cbz|xpi|whl|nupkg|vsix)$/i.test(items[0].path);
    if (!this.archive) {
      if (onlyZip) {
        await this.openSafely(items[0].file);
      } else {
        await this.create('untitled.zip', { confirmDiscard: false });
        await this.addFiles(items, '');
      }
      return;
    }
    if (onlyZip) {
      const choice = await this.ui.choose({
        title: 'Zip file dropped',
        message: `Open “${items[0].path}” as the archive, or add it as a file to “${this.archive.name}”?`,
        choices: [
          { label: 'Cancel', value: null },
          { label: 'Add as file', value: 'add' },
          { label: 'Open it', value: 'open', primary: true },
        ],
      });
      if (choice === 'open') return this.openSafely(items[0].file);
      if (choice !== 'add') return;
    }
    await this.addFiles(items, folder);
  }

  async openSafely(file, name) {
    try {
      await this.open(file, name);
    } catch (err) {
      this.ui.alert({ title: 'Could not open the archive', message: err.message });
    }
  }

  async openDialog() {
    const [file] = await pickFiles({ multiple: false, accept: '.zip,.jar,.war,.apk,.aar,.xpi,.crx,.vsix,.nupkg,.whl,.docx,.xlsx,.pptx,.odt,.ods,.odp,.epub,.cbz,.mrpack,.mcpack,.mcworld,.mcaddon,.kmz,.ipa,.3mf,.sb3,application/zip' });
    if (file) await this.openSafely(file);
  }

  async createDialog() {
    if (!(await this._confirmDiscard())) return;
    const name = await this.ui.prompt({
      title: 'New archive',
      label: 'File name',
      value: 'untitled.zip',
      selectStem: true,
      confirmLabel: 'Create',
      validate: validateName,
    });
    if (name !== null) await this.create(/\.[^.]+$/.test(name) ? name : `${name}.zip`, { confirmDiscard: false });
  }

  async renameArchive() {
    if (!this.archive) return;
    const name = await this.ui.prompt({ title: 'Rename archive', label: 'File name', value: this.archive.name, selectStem: true, confirmLabel: 'Rename', validate: validateName });
    if (name !== null) this.archive.rename(/\.[^.]+$/.test(name) ? name : `${name}.zip`);
  }

  async rename(path) {
    if (!this.archive || !path) return;
    const folder = isFolderPath(path);
    const parent = dirname(path);
    const current = basename(path);
    const name = await this.ui.prompt({
      title: folder ? 'Rename folder' : 'Rename file',
      label: 'New name',
      value: current,
      selectStem: !folder,
      confirmLabel: 'Rename',
      validate: (v) => validateName(v) || (v !== current && this.archive.exists(parent + v) ? 'Something with that name already exists here.' : null),
    });
    if (name === null || name === current) return;
    try {
      const moved = this.archive.move(path, parent + name + (folder ? '/' : ''));
      const target = moved.get(path);
      if (target) {
        const entry = this.archive.getEntry(target);
        if (entry) entry.kind = undefined;
        this.tree.reveal(target);
      }
    } catch (err) {
      this.ui.toast(err.message, { type: 'error' });
    }
  }

  async remove(paths) {
    if (!this.archive || !paths.length) return;
    // Drop paths already covered by a selected parent folder.
    const roots = paths.filter((p) => !paths.some((q) => q !== p && isFolderPath(q) && p.startsWith(q)));
    const files = roots.reduce((n, p) => n + (isFolderPath(p) ? this.archive.filesUnder(p).length : 1), 0);
    const what = roots.length === 1 ? `“${basename(roots[0])}”${isFolderPath(roots[0]) ? ` and its ${files} file${files === 1 ? '' : 's'}` : ''}` : `${roots.length} items (${files} file${files === 1 ? '' : 's'})`;
    const ok = await this.ui.confirm({ title: 'Delete', message: `Delete ${what} from the archive?`, confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    this.archive.remove(roots);
    this.ui.toast(`Deleted ${what}.`);
  }

  async duplicate(path) {
    const target = uniqueName(path.replace(/\/$/, '') + (isFolderPath(path) ? '/' : ''), (p) => this.archive.exists(p));
    try {
      await this.archive.copy(path, target);
      this.tree.reveal(target);
    } catch (err) {
      this.ui.toast(err.message, { type: 'error' });
    }
  }

  moveInto(paths, folder) {
    const roots = paths.filter((p) => !paths.some((q) => q !== p && isFolderPath(q) && p.startsWith(q)));
    const errors = [];
    let last = null;
    this.archive.batch(() => {
      for (const path of roots) {
        if (dirname(path) === folder) continue;
        if (isFolderPath(path) && folder.startsWith(path)) continue;
        try {
          const moved = this.archive.move(path, folder + basename(path) + (isFolderPath(path) ? '/' : ''));
          last = moved.get(path) || last;
        } catch (err) {
          errors.push(err.message);
        }
      }
    }).then(() => {
      if (folder) this.tree.expanded.add(folder);
      if (last) this.tree.reveal(last);
      if (errors.length) this.ui.toast(errors[0], { type: 'error' });
    });
  }

  async replaceFile(path) {
    const [file] = await pickFiles({ multiple: false });
    if (!file) return;
    const tab = this.tabs.find((t) => t.path === path);
    if (tab && tab.dirty) this._setDirty(tab, false);
    this.archive.setFileData(path, file);
    const entry = this.archive.getEntry(path);
    if (entry) entry.kind = undefined;
    this.ui.toast(`Replaced “${basename(path)}”.`, { type: 'success' });
  }

  async downloadFile(path) {
    const tab = this.tabs.find((t) => t.path === path);
    try {
      const blob = tab && tab.dirty && tab.instance.getBlob ? await tab.instance.getBlob() : await this.archive.getBlob(path);
      await saveBlob(blob, basename(path));
    } catch (err) {
      this.ui.toast(`Download failed: ${err.message}`, { type: 'error' });
    }
  }

  async extractArchive(path, inner) {
    const stem = basename(path).replace(/\.[^.]+$/, '') || 'extracted';
    const target = uniqueName(dirname(path) + stem + '/', (p) => this.archive.exists(p));
    const progress = this.ui.progress('Extracting…');
    try {
      const files = [...inner.files.keys()];
      await this.archive.batch(async () => {
        this.archive.addFolder(target);
        for (const f of inner.folders) this.archive.addFolder(target + f);
        for (let i = 0; i < files.length; i++) {
          const blob = await inner.getBlob(files[i]);
          this.archive.addFile(target + files[i], blob, { date: inner.getEntry(files[i]).date });
          if (i % 20 === 0) progress.update((i / files.length) * 100, files[i]);
        }
      });
      // Small extractions are shown fully expanded.
      if (files.length <= 200) for (const f of this.archive.foldersUnder(target)) this.tree.expanded.add(f);
      else this.tree.expanded.add(target);
      this.tree.reveal(target);
      this.ui.toast(`Extracted ${files.length} files into “${target}”.`, { type: 'success' });
    } catch (err) {
      this.ui.toast(`Extraction failed: ${err.message}`, { type: 'error' });
    } finally {
      progress.close();
    }
  }

  async exportSelection(paths) {
    const roots = paths.filter((p) => !paths.some((q) => q !== p && isFolderPath(q) && p.startsWith(q)));
    if (!roots.length) return;
    // Paths in the new zip are relative to the deepest folder shared by everything selected.
    let prefix = dirname(roots[0]);
    while (prefix && !roots.every((p) => p.startsWith(prefix))) prefix = dirname(prefix);
    const single = roots.length === 1 && isFolderPath(roots[0]);
    const name = single ? `${basename(roots[0])}.zip` : `${this.archive.name.replace(/\.[^.]+$/, '')}-selection.zip`;
    const progress = this.ui.progress('Building zip…');
    try {
      await this.saveAll();
      const blob = await this.archive.toBlob({
        paths: roots,
        stripPrefix: single ? roots[0] : prefix,
        ...this._exportSettings(),
        onProgress: (p, file) => progress.update(p, file || ''),
      });
      progress.close();
      await saveBlob(blob, name, { description: 'Zip archive', accept: { 'application/zip': ['.zip'] } });
    } catch (err) {
      progress.close();
      this.ui.toast(`Export failed: ${err.message}`, { type: 'error' });
    }
  }

  async copyPath(path) {
    try {
      await navigator.clipboard.writeText(path);
      this.ui.toast('Path copied.');
    } catch {
      this.ui.toast('Could not access the clipboard.', { type: 'error' });
    }
  }

  async cleanJunk() {
    const junk = [...this.archive.files.keys(), ...this.archive.folders].filter(isSystemJunk);
    if (!junk.length) {
      this.ui.toast('No system files found (__MACOSX, .DS_Store, Thumbs.db…).');
      return;
    }
    const ok = await this.ui.confirm({
      title: 'Remove system files',
      message: `Remove ${junk.length} hidden system item${junk.length === 1 ? '' : 's'} (__MACOSX folders, .DS_Store, Thumbs.db, desktop.ini, ._ resource forks)?`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) {
      const removed = this.archive.removeSystemJunk();
      this.ui.toast(`Removed ${removed.length} item${removed.length === 1 ? '' : 's'}.`, { type: 'success' });
    }
  }

  async editComment() {
    const textarea = el('textarea.ze-input', { rows: 5, value: this.archive.comment, spellcheck: false });
    textarea.value = this.archive.comment;
    const ok = await this.ui.modal({
      title: 'Archive comment',
      body: el('label.ze-field', {}, el('span', {}, 'Stored in the zip file and shown by some zip tools.'), textarea),
      buttons: [{ label: 'Cancel', value: false }, { label: 'Save', value: true, primary: true }],
    });
    if (ok) this.archive.setComment(textarea.value);
  }

  async showProperties(path) {
    const folder = isFolderPath(path);
    const rows = [['Path', path]];
    if (folder) {
      const files = this.archive.filesUnder(path);
      const size = files.reduce((n, f) => n + (this.archive.getEntry(f).size || 0), 0);
      rows.push(['Contains', `${files.length} files, ${this.archive.foldersUnder(path).length - 1} folders`], ['Total size', formatBytes(size)]);
    } else {
      const e = this.archive.getEntry(path);
      const kind = await this._detectKind(path);
      rows.push(
        ['Type', `${KIND_LABELS[kind]} (${mimeType(path)})`],
        ['Size', e.size === null ? 'Unknown' : `${formatBytes(e.size)} (${e.size.toLocaleString()} bytes)`],
        ['Compressed', e.compressedSize === null ? 'Recompressed on export' : formatBytes(e.compressedSize)],
        ['Modified', e.date.toLocaleString()],
        ['Status', e.blob ? 'Added or changed in this session' : 'Unchanged'],
      );
      if (e.unixPermissions) rows.push(['Unix permissions', (e.unixPermissions & 0o7777).toString(8).padStart(4, '0')]);
      if (e.comment) rows.push(['Comment', e.comment]);
    }
    this.ui.alert({ title: basename(path), message: el('dl.ze-info', {}, rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])) });
  }

  // =================================================================== export

  _exportSettings() {
    const s = settings.get('export', {});
    return { compression: s.compression || 'DEFLATE', level: s.level || 6, excludeJunk: s.excludeJunk ?? false };
  }

  /** Show the export dialog and download the archive. */
  async exportDialog() {
    if (!this.archive) return;
    const dirty = this.tabs.filter((t) => t.dirty);
    if (dirty.length) {
      const choice = await this.ui.choose({
        title: 'Unsaved changes',
        message: `${dirty.length} open file${dirty.length === 1 ? ' has' : 's have'} unsaved changes. Include them in the export?`,
        choices: [
          { label: 'Cancel', value: null },
          { label: 'Export without them', value: 'skip' },
          { label: 'Save and export', value: 'save', primary: true },
        ],
      });
      if (!choice) return;
      if (choice === 'save') await this.saveAll();
    }

    const prefs = this._exportSettings();
    const name = el('input.ze-input', { type: 'text', value: this.archive.name, spellcheck: false, required: true });
    const compression = el('select.ze-input', {},
      el('option', { value: 'DEFLATE' }, 'Deflate (smaller file)'),
      el('option', { value: 'STORE' }, 'Store (no compression, fastest)'));
    compression.value = prefs.compression;
    const level = el('input', { type: 'range', min: 1, max: 9, step: 1, value: prefs.level });
    const levelOut = el('output', {}, String(prefs.level));
    const levelRow = el('label.ze-slider-row', {}, el('span', {}, 'Level'), level, levelOut);
    level.addEventListener('input', () => (levelOut.textContent = level.value));
    const syncLevel = () => (levelRow.hidden = compression.value !== 'DEFLATE');
    compression.addEventListener('change', syncLevel);
    syncLevel();
    const junkCount = [...this.archive.files.keys()].filter(isSystemJunk).length;
    const excludeJunk = el('input', { type: 'checkbox', checked: prefs.excludeJunk });
    const comment = el('textarea.ze-input', { rows: 2, placeholder: 'Optional', spellcheck: false });
    comment.value = this.archive.comment;
    const s = this.archive.stats();

    const ok = await this.ui.modal({
      title: 'Export zip',
      body: el('div.ze-form-grid', {},
        el('label.ze-field', {}, el('span', {}, 'File name'), name),
        el('label.ze-field', {}, el('span', {}, 'Compression'), compression),
        levelRow,
        el('label.ze-check', {}, excludeJunk, `Leave out system files (__MACOSX, .DS_Store, Thumbs.db)${junkCount ? ` — ${junkCount} found` : ''}`),
        el('label.ze-field', {}, el('span', {}, 'Archive comment'), comment),
        el('p.ze-muted', {}, `${s.files.toLocaleString()} files · ${formatBytes(s.size)} before compression`)),
      buttons: [{ label: 'Cancel', value: false }, { label: 'Export', value: true, primary: true }],
      onSubmit: (v) => !v || !validateName(name.value),
    });
    if (!ok) return;

    const options = { compression: compression.value, level: parseInt(level.value, 10), excludeJunk: excludeJunk.checked };
    settings.set('export', options);
    const filename = /\.[^.]+$/.test(name.value) ? name.value : `${name.value}.zip`;
    if (filename !== this.archive.name) this.archive.rename(filename);
    if (comment.value !== this.archive.comment) this.archive.setComment(comment.value);
    await this.exportZip({ ...options, filename });
  }

  /** Build and download the zip without showing the options dialog. */
  async exportZip({ filename = this.archive.name, ...options } = {}) {
    const progress = this.ui.progress('Building zip…');
    let blob;
    try {
      blob = await this.archive.toBlob({ ...this._exportSettings(), ...options, onProgress: (p, f) => progress.update(p, f || '') });
    } catch (err) {
      progress.close();
      this.ui.alert({ title: 'Export failed', message: err.message });
      return null;
    }
    progress.close();
    const saved = await saveBlob(blob, filename, { description: 'Zip archive', accept: { 'application/zip': ['.' + (extname(filename) || 'zip')] } });
    if (saved) {
      this.archive.markSaved();
      this.ui.toast(`Exported ${filename} (${formatBytes(blob.size)}).`, { type: 'success' });
      this.dispatchEvent(new CustomEvent('export', { detail: { blob, filename } }));
    }
    return blob;
  }

  // =================================================================== menus

  _treeMenu(paths, x, y, folder) {
    if (!this.archive) return;
    const single = paths.length === 1 ? paths[0] : null;
    const isFolder = single && isFolderPath(single);
    const isFile = single && !isFolder;
    const kindViewers = isFile ? viewersFor(this.archive.getEntry(single).kind || kindFromName(single), single) : [];
    this.ui.contextMenu(x, y, [
      isFile ? { label: 'Open', icon: 'eye', action: () => this.openFile(single) } : null,
      ...(isFile ? kindViewers.slice(1).map((v) => ({ label: `Open as ${v.label.toLowerCase()}`, icon: v.icon, action: () => this.openFile(single, { viewerId: v.id }) })) : []),
      isFile ? 'separator' : null,
      { label: 'New file…', icon: 'file-plus', action: () => this.newFile(folder) },
      { label: 'New folder…', icon: 'folder-plus', action: () => this.newFolder(folder) },
      { label: 'Add files here…', icon: 'upload', action: () => this.addFilesDialog(folder) },
      { label: 'Add a folder here…', icon: 'folder-plus', action: () => this.addFolderDialog(folder) },
      paths.length ? 'separator' : null,
      single ? { label: 'Rename…', icon: 'rename', shortcut: 'F2', action: () => this.rename(single) } : null,
      single ? { label: 'Duplicate', icon: 'copy', action: () => this.duplicate(single) } : null,
      isFile ? { label: 'Replace with file…', icon: 'replace', action: () => this.replaceFile(single) } : null,
      isFile ? { label: 'Download', icon: 'download', action: () => this.downloadFile(single) } : null,
      paths.length && !isFile ? { label: isFolder ? 'Download folder as zip' : 'Download selection as zip', icon: 'archive', action: () => this.exportSelection(paths) } : null,
      single ? { label: 'Copy path', icon: 'copy', action: () => this.copyPath(single) } : null,
      single ? { label: 'Properties', icon: 'info', action: () => this.showProperties(single) } : null,
      paths.length ? 'separator' : null,
      paths.length ? { label: paths.length > 1 ? `Delete ${paths.length} items` : 'Delete', icon: 'trash', shortcut: 'Del', danger: true, action: () => this.remove(paths) } : null,
    ].filter((item, i, list) => item && !(item === 'separator' && (i === 0 || list[i - 1] === 'separator' || list[i - 1] === null))));
  }

  _moreMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    this.ui.contextMenu(r.left, r.bottom + 4, [
      { label: 'Add a folder…', icon: 'folder-plus', action: () => this.addFolderDialog() },
      { label: 'Export without dialog', icon: 'download', action: () => this.exportZip() },
      'separator',
      { label: 'Expand all folders', icon: 'chevron-down', action: () => this.tree.expandAll() },
      { label: 'Collapse all folders', icon: 'chevron', action: () => this.tree.collapseAll() },
      {
        label: this.tree.hideJunk ? 'Show system files' : 'Hide system files',
        icon: 'eye',
        action: () => {
          this.tree.hideJunk = !this.tree.hideJunk;
          settings.set('hideJunk', this.tree.hideJunk);
          this.tree.render();
        },
      },
      { label: 'Remove system files…', icon: 'broom', action: () => this.cleanJunk() },
      { label: 'Archive comment…', icon: 'file-text', action: () => this.editComment() },
      { label: 'Rename archive…', icon: 'rename', action: () => this.renameArchive() },
      'separator',
      { label: 'Close archive', icon: 'x', action: () => this.close() },
    ]);
  }

  showShortcuts() {
    const rows = [
      ['Mod+O', 'Open a zip file'],
      ['Mod+S', 'Save the current file into the archive'],
      ['Mod+Shift+S', 'Export the zip'],
      ['Mod+K', 'Filter files'],
      ['Alt+N', 'New file'],
      ['Alt+Shift+N', 'New folder'],
      ['Alt+W', 'Close tab'],
      ['Alt+1…9', 'Go to tab'],
      ['F2 / Delete', 'Rename / delete in the file tree'],
      ['Mod+F', 'Find and replace (text)'],
      ['Alt+Z', 'Toggle word wrap (text)'],
      ['B E I G M H', 'Brush, eraser, picker, fill, select, pan (image)'],
      ['[ ]', 'Brush size (image)'],
      ['X', 'Swap colors (image)'],
      ['Space + drag', 'Pan (image)'],
      ['Mod+Z / Mod+Shift+Z', 'Undo / redo (image)'],
      ['Mod+A / Esc', 'Select all / deselect (image)'],
      ['Mod+C / Mod+V', 'Copy / paste (image)'],
      ['Mod+U', 'Adjust colors (image)'],
      ['0 / 1', 'Fit / actual size (image)'],
    ];
    this.ui.alert({
      title: 'Keyboard shortcuts',
      message: el('table.ze-shortcuts', {}, el('tbody', {}, rows.map(([k, d]) => el('tr', {}, el('td', {}, ...k.split(' / ').flatMap((part, i) => [i ? ' / ' : '', el('kbd', {}, shortcutLabel(part))])), el('td', {}, d))))),
    });
  }

  // =================================================================== global events

  _bindGlobalEvents() {
    const on = (target, type, handler, opts) => {
      target.addEventListener(type, handler, opts);
      this._disposers.push(() => target.removeEventListener(type, handler, opts));
    };

    on(document, 'keydown', (e) => this._onKeyDown(e));
    on(document, 'paste', (e) => this._onPaste(e));

    // Drag files from the OS anywhere onto the editor.
    let depth = 0;
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
    on(this.root, 'dragenter', (e) => {
      if (!hasFiles(e)) return;
      depth++;
      this.dropOverlay.hidden = false;
      this.dropOverlay.querySelector('p').textContent = this.archive ? `Drop to add to ${this.archive.name}` : 'Drop a zip to open it, or files to start a new archive';
    });
    on(this.root, 'dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) this.dropOverlay.hidden = true;
    });
    on(this.root, 'dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    on(this.root, 'drop', (e) => {
      depth = 0;
      this.dropOverlay.hidden = true;
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.handleDrop(e.dataTransfer, this.archive ? '' : '');
    });
    // The tree handles its own drops (it knows the target folder); hide the overlay then too.
    on(this.sidebar, 'drop', () => {
      depth = 0;
      this.dropOverlay.hidden = true;
    }, true);

    if (this.options.standalone) {
      on(window, 'beforeunload', (e) => {
        if (this.hasUnsavedChanges) {
          e.preventDefault();
          e.returnValue = '';
        }
      });
    }
    const ro = new ResizeObserver(() => this.root.classList.toggle('ze-narrow', this.root.clientWidth < 760));
    ro.observe(this.root);
    this._disposers.push(() => ro.disconnect());
  }

  _ownsEvent(e) {
    const t = e.target;
    return this.root.contains(t) || t === document.body || t === document.documentElement;
  }

  _onKeyDown(e) {
    if (!this._ownsEvent(e) || this.root.querySelector('dialog[open]')) return;
    const mod = modKey(e);
    const key = e.key.toLowerCase();
    const editable = isEditableTarget(e.target);
    const tab = this.activeTab;

    if (mod && key === 'o' && !e.shiftKey) {
      e.preventDefault();
      this.openDialog();
      return;
    }
    if (mod && key === 's') {
      e.preventDefault();
      if (!this.archive) return;
      if (e.shiftKey || !tab || !tab.dirty) this.exportDialog();
      else this.saveTab(tab);
      return;
    }
    if (mod && (key === 'k' || key === 'p') && this.archive) {
      e.preventDefault();
      if (this.root.classList.contains('ze-narrow')) this.toggleSidebar(true);
      this.filterInput.focus();
      this.filterInput.select();
      return;
    }
    if (e.altKey && !mod && this.archive) {
      if (e.code === 'KeyN') {
        e.preventDefault();
        e.shiftKey ? this.newFolder() : this.newFile();
        return;
      }
      if (e.code === 'KeyW' && tab) {
        e.preventDefault();
        this.closeTab(tab);
        return;
      }
      const digit = /^Digit([1-9])$/.exec(e.code);
      if (digit && this.tabs.length) {
        e.preventDefault();
        this.activate(this.tabs[Math.min(this.tabs.length, Number(digit[1])) - 1]);
        return;
      }
    }

    // Viewer-specific shortcuts (image editor) when focus is not in a text field.
    const inViewer = tab && tab.panel.contains(e.target);
    if (tab && tab.instance && tab.instance.onKey && !editable && (inViewer || e.target === document.body || e.target === this.root)) {
      if (tab.instance.onKey(e)) {
        e.preventDefault();
        return;
      }
    }

    if (!editable && e.key === '?' && !mod) {
      e.preventDefault();
      this.showShortcuts();
    }
  }

  async _onPaste(e) {
    if (!this._ownsEvent(e) || isEditableTarget(e.target) || this.root.querySelector('dialog[open]')) return;
    const tab = this.activeTab;
    if (tab && tab.instance && tab.instance.onPaste && tab.panel.contains(e.target) && (await tab.instance.onPaste(e))) return;
    const files = Array.from(e.clipboardData?.files || []);
    if (files.length && this.archive) {
      e.preventDefault();
      await this.addFiles(files.map((file) => ({ path: file.name === 'image.png' ? `pasted-${Date.now()}.png` : file.name, file })), this._targetFolder());
    }
  }

  /** Remove the editor from the page and release resources. */
  destroy() {
    for (const tab of [...this.tabs]) this._destroyTab(tab);
    for (const dispose of this._disposers) dispose();
    this.root.remove();
  }
}

export function createZipEditor(container, options) {
  return new ZipEditor(container, options);
}
