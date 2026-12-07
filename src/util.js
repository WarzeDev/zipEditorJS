// Small, dependency-free helpers shared across the editor.

/**
 * Create a DOM element.
 * el('button.primary', { onclick, title: 'Hi' }, 'Label', childNode)
 */
export function el(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const node = document.createElement(name || 'div');
  if (classes.length) node.className = classes.join(' ');
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className += (node.className ? ' ' : '') + value;
    else if (key === 'style' && typeof value === 'object') {
      for (const [prop, v] of Object.entries(value)) {
        if (prop.startsWith('--')) node.style.setProperty(prop, v);
        else node.style[prop] = v;
      }
    }
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key in node && typeof value !== 'string') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(node, child);
    else node.append(child instanceof Node ? child : String(child));
  }
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(value < 10 ? 2 : value < 100 ? 1 : 0)} ${units[i]}`;
}

export function formatDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

// ---------------------------------------------------------------- paths
// Archive paths never start with "/" and folders always end with "/".

/** Normalise a user-supplied path. Returns null if it is unsafe or empty. */
export function normalizePath(input, { folder = false } = {}) {
  if (typeof input !== 'string') return null;
  const parts = [];
  for (const part of input.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') return null; // never allow escaping the archive root
    parts.push(part);
  }
  if (!parts.length) return null;
  return parts.join('/') + (folder ? '/' : '');
}

export const isFolderPath = (path) => path.endsWith('/');

export function basename(path) {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

/** Parent folder path ("a/b/" for "a/b/c.txt"), or "" for the root. */
export function dirname(path) {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  const i = trimmed.lastIndexOf('/');
  return i === -1 ? '' : trimmed.slice(0, i + 1);
}

export function extname(path) {
  const name = basename(path);
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i + 1).toLowerCase();
}

export function joinPath(folder, name) {
  return (folder || '') + name;
}

/** "file.txt" -> "file (2).txt" until `exists` returns false. */
export function uniqueName(path, exists) {
  if (!exists(path)) return path;
  const folder = isFolderPath(path);
  const dir = dirname(path);
  const name = basename(path);
  const dot = folder ? -1 : name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n++) {
    const candidate = `${dir}${stem} (${n})${ext}${folder ? '/' : ''}`;
    if (!exists(candidate)) return candidate;
  }
}

export function validateName(name) {
  if (!name || !name.trim()) return 'Name cannot be empty.';
  if (name.includes('/') || name.includes('\\')) return 'Name cannot contain slashes.';
  if (name === '.' || name === '..') return 'That name is reserved.';
  return null;
}

// ---------------------------------------------------------------- misc

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename, style: { display: 'none' } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Save with the File System Access API when available, else a plain download. */
export async function saveBlob(blob, filename, { description = 'File', accept } = {}) {
  if (typeof window.showSaveFilePicker === 'function' && window.self === window.top) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: accept ? [{ description, accept }] : undefined,
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return true;
    } catch (err) {
      if (err && err.name === 'AbortError') return false;
      // Fall through to a normal download on any other failure.
    }
  }
  downloadBlob(blob, filename);
  return true;
}

export function pickFiles({ multiple = true, accept, directory = false } = {}) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', multiple, accept, style: { display: 'none' } });
    if (directory) input.webkitdirectory = true;
    let settled = false;
    input.addEventListener('change', () => {
      settled = true;
      resolve(Array.from(input.files || []));
      input.remove();
    });
    input.addEventListener('cancel', () => {
      if (!settled) resolve([]);
      input.remove();
    });
    document.body.append(input);
    input.click();
  });
}

/**
 * Collect files from a drop event, walking dropped folders.
 * Resolves to [{ path, file }] where path is relative to the drop.
 */
export async function filesFromDataTransfer(dataTransfer) {
  const items = Array.from(dataTransfer.items || []);
  const entries = items
    .filter((item) => item.kind === 'file')
    .map((item) => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : null));

  if (!entries.length || entries.some((e) => !e)) {
    return Array.from(dataTransfer.files || []).map((file) => ({ path: file.name, file }));
  }

  const result = [];
  const walk = async (entry, prefix) => {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      result.push({ path: prefix + entry.name, file });
    } else if (entry.isDirectory) {
      result.push({ path: prefix + entry.name + '/', file: null });
      const reader = entry.createReader();
      // readEntries returns results in batches; keep reading until empty.
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const child of batch) await walk(child, prefix + entry.name + '/');
      }
    }
  };
  for (const entry of entries) await walk(entry, '');
  return result;
}

export function debounce(fn, wait) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** True for Ctrl on Windows/Linux and Cmd on macOS. */
export const modKey = (event) => (isMac ? event.metaKey : event.ctrlKey);

export const shortcutLabel = (keys) => keys.replace('Mod', isMac ? '⌘' : 'Ctrl');

export function isEditableTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return target.isContentEditable || tag === 'TEXTAREA' || (tag === 'INPUT' && !['range', 'checkbox', 'radio', 'color', 'button'].includes(target.type)) || tag === 'SELECT';
}

const store = (() => {
  try {
    const key = '__ze_test__';
    localStorage.setItem(key, key);
    localStorage.removeItem(key);
    return localStorage;
  } catch {
    return null;
  }
})();

export const settings = {
  get(key, fallback) {
    if (!store) return fallback;
    try {
      const raw = store.getItem(`zipEditor.${key}`);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    if (!store) return;
    try {
      store.setItem(`zipEditor.${key}`, JSON.stringify(value));
    } catch {
      /* storage full or unavailable */
    }
  },
};
