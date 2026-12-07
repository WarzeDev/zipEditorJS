import { loadJSZip } from './jszip.js';
import { mimeType, isSystemJunk } from './file-types.js';
import { basename, dirname, isFolderPath, normalizePath } from './util.js';

/**
 * In-memory model of a zip archive.
 *
 * Files keep a reference to their compressed source inside the original zip
 * until they are read or replaced, so opening large archives is cheap.
 * Folder paths end with "/"; the root folder is "".
 *
 * Fires a "change" event ({ detail: { type, paths } }) after every mutation.
 */
export class Archive extends EventTarget {
  constructor(name = 'archive.zip') {
    super();
    this.name = name;
    this.comment = '';
    /** @type {Map<string, FileEntry>} */
    this.files = new Map();
    /** Every folder, explicit or implied by a file path. */
    this.folders = new Set();
    /** folder path -> Set of direct child paths */
    this.childIndex = new Map([['', new Set()]]);
    this.modified = false;
    this.warnings = [];
  }

  // ------------------------------------------------------------ loading

  static async load(input, name) {
    const JSZip = await loadJSZip();
    let zip;
    try {
      zip = await JSZip.loadAsync(input, { createFolders: false });
    } catch (err) {
      const message = String(err && err.message || err);
      if (/encrypt/i.test(message)) throw new Error('This archive is password-protected. Encrypted zip files are not supported.');
      if (/end of central directory|corrupted|signature/i.test(message)) throw new Error('This is not a valid zip file, or it is damaged.');
      throw new Error(message);
    }

    const archive = new Archive(name || (input && input.name) || 'archive.zip');
    archive.comment = zip.comment || '';
    let unsafe = 0;

    zip.forEach((rawPath, obj) => {
      const folder = obj.dir || rawPath.endsWith('/');
      let path = normalizePath(rawPath, { folder });
      if (path === null) {
        // Strip "..", "." and empty segments instead of dropping the entry entirely.
        const parts = rawPath.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..');
        if (!parts.length) return;
        path = parts.join('/') + (folder ? '/' : '');
        unsafe++;
      }
      if (folder) {
        archive._ensureFolder(path);
        return;
      }
      archive._insertFile(path, {
        source: obj,
        blob: null,
        date: obj.date instanceof Date ? obj.date : new Date(),
        comment: obj.comment || '',
        unixPermissions: obj.unixPermissions ?? null,
        dosPermissions: obj.dosPermissions ?? null,
        size: obj._data && typeof obj._data.uncompressedSize === 'number' ? obj._data.uncompressedSize : null,
        compressedSize: obj._data && typeof obj._data.compressedSize === 'number' ? obj._data.compressedSize : null,
      });
    });

    if (unsafe) archive.warnings.push(`${unsafe} entr${unsafe === 1 ? 'y had an unsafe path and was' : 'ies had unsafe paths and were'} moved inside the archive root.`);
    return archive;
  }

  // ------------------------------------------------------------ queries

  has(path) {
    return isFolderPath(path) ? this.folders.has(path) : this.files.has(path);
  }

  /** True if a file or folder with this name already exists (either form). */
  exists(path) {
    const bare = path.replace(/\/$/, '');
    return this.files.has(bare) || this.folders.has(bare + '/');
  }

  getEntry(path) {
    return this.files.get(path) || null;
  }

  /** Direct children of a folder: { folders: [...], files: [...] }, both sorted. */
  children(folder = '') {
    const set = this.childIndex.get(folder);
    const folders = [];
    const files = [];
    if (set) for (const path of set) (isFolderPath(path) ? folders : files).push(path);
    const cmp = (a, b) => basename(a).localeCompare(basename(b), undefined, { numeric: true, sensitivity: 'base' });
    return { folders: folders.sort(cmp), files: files.sort(cmp) };
  }

  /** All file paths inside a folder, recursively. */
  filesUnder(folder) {
    if (!folder) return [...this.files.keys()];
    return [...this.files.keys()].filter((p) => p.startsWith(folder));
  }

  foldersUnder(folder) {
    return [...this.folders].filter((p) => p.startsWith(folder));
  }

  stats() {
    let size = 0;
    let compressed = 0;
    let compressedKnown = true;
    for (const entry of this.files.values()) {
      size += entry.size || 0;
      if (entry.compressedSize === null) compressedKnown = false;
      else compressed += entry.compressedSize;
    }
    return {
      files: this.files.size,
      folders: this.folders.size,
      size,
      compressed: compressedKnown ? compressed : null,
    };
  }

  // ------------------------------------------------------------ reading

  async getBlob(path) {
    const entry = this.files.get(path);
    if (!entry) throw new Error(`No such file: ${path}`);
    if (entry.blob) return entry.blob;
    const data = await entry.source.async('uint8array');
    entry.size = data.byteLength;
    return new Blob([data], { type: mimeType(path) });
  }

  async getBytes(path) {
    return new Uint8Array(await (await this.getBlob(path)).arrayBuffer());
  }

  async getText(path) {
    return (await this.getBlob(path)).text();
  }

  // ------------------------------------------------------------ mutations

  /**
   * Add or replace a file. `data` may be a Blob/File, string, ArrayBuffer or typed array.
   * Returns the stored path.
   */
  addFile(path, data, { date = new Date(), overwrite = true } = {}) {
    const clean = normalizePath(path);
    if (!clean) throw new Error(`Invalid file path: ${path}`);
    if (this.folders.has(clean + '/')) throw new Error(`A folder named "${basename(clean)}" already exists here.`);
    if (!overwrite && this.files.has(clean)) throw new Error(`"${clean}" already exists.`);
    const blob = toBlob(data, clean);
    const existing = this.files.get(clean);
    this._insertFile(clean, {
      source: null,
      blob,
      date,
      comment: existing ? existing.comment : '',
      unixPermissions: existing ? existing.unixPermissions : null,
      dosPermissions: existing ? existing.dosPermissions : null,
      size: blob.size,
      compressedSize: null,
    });
    this._changed(existing ? 'update' : 'add', [clean]);
    return clean;
  }

  /** Replace the contents of an existing file, keeping its metadata. */
  setFileData(path, data) {
    const entry = this.files.get(path);
    if (!entry) throw new Error(`No such file: ${path}`);
    entry.blob = toBlob(data, path);
    entry.source = null;
    entry.size = entry.blob.size;
    entry.compressedSize = null;
    entry.date = new Date();
    this._changed('update', [path]);
  }

  addFolder(path) {
    const clean = normalizePath(path, { folder: true });
    if (!clean) throw new Error(`Invalid folder path: ${path}`);
    if (this.files.has(clean.slice(0, -1))) throw new Error(`A file named "${basename(clean)}" already exists here.`);
    if (this.folders.has(clean)) return clean;
    this._ensureFolder(clean);
    this._changed('add', [clean]);
    return clean;
  }

  /** Remove files and/or folders (folders recursively). Returns the removed paths. */
  remove(paths) {
    const removed = [];
    for (const path of paths) {
      if (isFolderPath(path)) {
        if (!this.folders.has(path)) continue;
        for (const file of this.filesUnder(path)) {
          this._deleteFile(file);
          removed.push(file);
        }
        for (const folder of this.foldersUnder(path).sort((a, b) => b.length - a.length)) {
          this._deleteFolder(folder);
          removed.push(folder);
        }
      } else if (this.files.has(path)) {
        this._deleteFile(path);
        removed.push(path);
      }
    }
    if (removed.length) this._changed('remove', removed);
    return removed;
  }

  /**
   * Rename or move a file or folder. `to` is the full new path.
   * Returns a Map of old path -> new path for everything that moved.
   */
  move(from, to) {
    const folder = isFolderPath(from);
    const target = normalizePath(to, { folder });
    if (!target) throw new Error('Invalid destination.');
    if (target === from) return new Map();
    if (folder && target.startsWith(from)) throw new Error('A folder cannot be moved into itself.');
    if (this.exists(target)) throw new Error(`"${basename(target)}" already exists in that folder.`);

    const moved = new Map();
    if (folder) {
      if (!this.folders.has(from)) throw new Error(`No such folder: ${from}`);
      const files = this.filesUnder(from);
      const folders = this.foldersUnder(from);
      for (const f of folders) moved.set(f, target + f.slice(from.length));
      for (const f of files) moved.set(f, target + f.slice(from.length));
      const entries = files.map((f) => [f, this.files.get(f)]);
      for (const f of files) this._deleteFile(f);
      for (const f of folders.sort((a, b) => b.length - a.length)) this._deleteFolder(f);
      for (const f of folders) this._ensureFolder(moved.get(f));
      for (const [f, entry] of entries) this._insertFile(moved.get(f), entry);
    } else {
      const entry = this.files.get(from);
      if (!entry) throw new Error(`No such file: ${from}`);
      this._deleteFile(from);
      this._insertFile(target, entry);
      moved.set(from, target);
    }
    this._changed('move', [...moved.keys()], moved);
    return moved;
  }

  /** Copy a file or folder to a new path. */
  async copy(from, to) {
    const folder = isFolderPath(from);
    const target = normalizePath(to, { folder });
    if (!target) throw new Error('Invalid destination.');
    if (this.exists(target)) throw new Error(`"${basename(target)}" already exists.`);
    const pairs = folder
      ? this.filesUnder(from).map((f) => [f, target + f.slice(from.length)])
      : [[from, target]];
    if (folder) {
      for (const f of this.foldersUnder(from)) this._ensureFolder(target + f.slice(from.length));
    }
    for (const [src, dst] of pairs) {
      const entry = this.files.get(src);
      const blob = await this.getBlob(src);
      this._insertFile(dst, { ...entry, source: null, blob, compressedSize: null, size: blob.size });
    }
    this._changed('add', [target]);
    return target;
  }

  setComment(comment) {
    this.comment = comment || '';
    this._changed('meta', []);
  }

  rename(name) {
    this.name = name;
    this._changed('meta', []);
  }

  removeSystemJunk() {
    const junk = [...this.files.keys(), ...this.folders].filter(isSystemJunk);
    // Remove top-most folders first; their contents go with them.
    const roots = junk.filter((p) => !junk.some((q) => q !== p && isFolderPath(q) && p.startsWith(q)));
    return this.remove(roots);
  }

  // ------------------------------------------------------------ export

  /**
   * Build a zip Blob.
   * options.paths      only include these files/folders (and their contents)
   * options.stripPrefix remove this folder prefix from every path (for exporting a sub-folder)
   * options.compression 'DEFLATE' | 'STORE'
   * options.level      1-9
   * options.excludeJunk skip __MACOSX, .DS_Store etc.
   * options.onProgress (percent, currentFile) => void
   */
  async toBlob(options = {}) {
    const {
      paths = null,
      stripPrefix = '',
      compression = 'DEFLATE',
      level = 6,
      excludeJunk = false,
      comment = this.comment,
      onProgress,
    } = options;
    const JSZip = await loadJSZip();
    const zip = new JSZip();

    const includes = (path) => {
      if (excludeJunk && isSystemJunk(path)) return false;
      if (!paths) return true;
      return paths.some((p) => p === path || (isFolderPath(p) && path.startsWith(p)));
    };
    const outPath = (path) => (stripPrefix && path.startsWith(stripPrefix) ? path.slice(stripPrefix.length) : path);

    for (const folder of [...this.folders].sort()) {
      if (!includes(folder)) continue;
      const out = outPath(folder);
      if (out) zip.folder(out);
    }
    for (const [path, entry] of this.files) {
      if (!includes(path)) continue;
      const out = outPath(path);
      if (!out) continue;
      zip.file(out, entry.blob || entry.source.async('uint8array'), {
        date: entry.date,
        comment: entry.comment || undefined,
        unixPermissions: entry.unixPermissions ?? undefined,
        dosPermissions: entry.dosPermissions ?? undefined,
        createFolders: false,
      });
    }

    return zip.generateAsync(
      {
        type: 'blob',
        mimeType: 'application/zip',
        compression,
        compressionOptions: compression === 'DEFLATE' ? { level } : undefined,
        comment: comment || undefined,
        platform: 'UNIX',
        streamFiles: false,
      },
      onProgress ? (meta) => onProgress(meta.percent, meta.currentFile) : undefined,
    );
  }

  markSaved() {
    this.modified = false;
    this._changed('saved', []);
  }

  // ------------------------------------------------------------ internals

  _insertFile(path, entry) {
    entry.path = path;
    this.files.set(path, entry);
    const parent = dirname(path);
    this._ensureFolder(parent);
    this.childIndex.get(parent).add(path);
  }

  _deleteFile(path) {
    this.files.delete(path);
    const set = this.childIndex.get(dirname(path));
    if (set) set.delete(path);
  }

  _ensureFolder(path) {
    if (path === '' || this.folders.has(path)) {
      if (!this.childIndex.has(path)) this.childIndex.set(path, new Set());
      return;
    }
    const parent = dirname(path);
    this._ensureFolder(parent);
    this.folders.add(path);
    this.childIndex.set(path, new Set());
    this.childIndex.get(parent).add(path);
  }

  _deleteFolder(path) {
    this.folders.delete(path);
    this.childIndex.delete(path);
    const set = this.childIndex.get(dirname(path));
    if (set) set.delete(path);
  }

  /**
   * Run several mutations and emit a single "batch" change event at the end.
   * `fn` may be async.
   */
  async batch(fn) {
    this._batchDepth = (this._batchDepth || 0) + 1;
    try {
      return await fn();
    } finally {
      this._batchDepth--;
      if (this._batchDepth === 0 && this._pending) {
        const { paths, moved } = this._pending;
        this._pending = null;
        this.dispatchEvent(new CustomEvent('change', { detail: { type: 'batch', paths: [...paths], moved } }));
      }
    }
  }

  _changed(type, paths, moved) {
    if (type !== 'saved') this.modified = true;
    if (this._batchDepth) {
      this._pending = this._pending || { paths: new Set(), moved: new Map() };
      for (const p of paths) this._pending.paths.add(p);
      if (moved) {
        // Chain renames: a -> b followed by b -> c becomes a -> c.
        for (const [from, to] of moved) {
          let origin = from;
          for (const [o, t] of this._pending.moved) if (t === from) origin = o;
          this._pending.moved.set(origin, to);
        }
      }
      return;
    }
    this.dispatchEvent(new CustomEvent('change', { detail: { type, paths, moved } }));
  }
}

function toBlob(data, path) {
  if (data instanceof Blob) {
    return data.type ? data : new Blob([data], { type: mimeType(path) });
  }
  return new Blob([data ?? ''], { type: mimeType(path) });
}

/**
 * @typedef {object} FileEntry
 * @property {string} path
 * @property {object|null} source   JSZip object for untouched files
 * @property {Blob|null} blob       current contents once added or edited
 * @property {Date} date
 * @property {string} comment
 * @property {number|null} unixPermissions
 * @property {number|null} dosPermissions
 * @property {number|null} size
 * @property {number|null} compressedSize  only known for untouched files
 */
