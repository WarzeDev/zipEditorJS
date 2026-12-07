import { el, extname, settings, modKey } from '../util.js';
import { icon } from '../icons.js';
import { renderMarkdown } from './markdown.js';

const LARGE_TEXT = 15 * 1024 * 1024;

/** Decode bytes, remembering BOM, encoding and line endings so saving round-trips. */
export function decodeText(bytes) {
  let encoding = 'utf-8';
  let bom = false;
  let offset = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    bom = true;
    offset = 3;
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = 'utf-16le';
    bom = true;
    offset = 2;
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = 'utf-16be';
    bom = true;
    offset = 2;
  }
  let text;
  let lossy = false;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes.subarray(offset));
  } catch {
    // Not valid UTF-8: fall back to Windows-1252 so every byte maps to a character.
    encoding = 'windows-1252';
    text = new TextDecoder(encoding).decode(bytes.subarray(offset));
    lossy = true;
  }
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/(?<!\r)\n/g) || []).length;
  return { text, encoding, bom, eol: crlf > lf ? '\r\n' : '\n', lossy };
}

export function encodeText(text, { encoding, bom, eol }) {
  const body = eol === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text;
  if (encoding === 'utf-16le' || encoding === 'utf-16be') {
    const le = encoding === 'utf-16le';
    const out = new Uint8Array((body.length + (bom ? 1 : 0)) * 2);
    const view = new DataView(out.buffer);
    let o = 0;
    if (bom) {
      view.setUint16(0, 0xfeff, le);
      o = 2;
    }
    for (let i = 0; i < body.length; i++, o += 2) view.setUint16(o, body.charCodeAt(i), le);
    return out;
  }
  if (encoding === 'windows-1252') {
    // Re-encode characters that exist in windows-1252; anything else becomes UTF-8.
    const table = cp1252Table();
    const out = new Uint8Array(body.length);
    for (let i = 0; i < body.length; i++) {
      const b = table.get(body.charCodeAt(i));
      if (b === undefined) return new TextEncoder().encode(body);
      out[i] = b;
    }
    return out;
  }
  const encoded = new TextEncoder().encode(body);
  if (!bom) return encoded;
  const out = new Uint8Array(encoded.length + 3);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(encoded, 3);
  return out;
}

let cp1252;
function cp1252Table() {
  if (cp1252) return cp1252;
  cp1252 = new Map();
  const decoder = new TextDecoder('windows-1252');
  for (let b = 0; b < 256; b++) cp1252.set(decoder.decode(new Uint8Array([b])).charCodeAt(0), b);
  return cp1252;
}

const PREVIEWABLE = new Set(['md', 'markdown', 'mdx', 'html', 'htm', 'xhtml', 'svg']);

export const textViewer = {
  id: 'text',
  label: 'Text',
  icon: 'file-text',
  accepts: (kind) => kind === 'text',
  async create(ctx) {
    return new TextEditor(ctx).init();
  },
};

class TextEditor {
  constructor(ctx) {
    this.ctx = ctx;
    this.wrap = settings.get('wordWrap', false);
    this.mode = 'edit';
  }

  async init() {
    const { ctx } = this;
    const blob = await ctx.getBlob();
    if (blob.size > LARGE_TEXT && !ctx.force) {
      const proceed = await ctx.ui.confirm({
        title: 'Large file',
        message: `This file is ${(blob.size / 1048576).toFixed(1)} MB. Editing very large text files can make the page slow. Open it anyway?`,
        confirmLabel: 'Open anyway',
      });
      if (!proceed) throw new Error('cancelled');
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    this.format = decodeText(bytes);
    this.original = this.format.text.replace(/\r\n/g, '\n');

    this.textarea = el('textarea.ze-code', {
      spellcheck: false,
      autocapitalize: 'off',
      autocomplete: 'off',
      'aria-label': `Contents of ${ctx.path}`,
      wrap: 'off',
    });
    this.textarea.value = this.original;
    this.original = this.textarea.value; // the textarea normalises stray CRs
    this.gutter = el('pre.ze-gutter', { 'aria-hidden': 'true' });
    this.editorPane = el('div.ze-code-wrap', {}, this.gutter, this.textarea);
    this.preview = el('div.ze-preview', { hidden: true });
    this.findBar = this._buildFindBar();
    this.status = el('span');
    this.element = el('div.ze-text-viewer', {}, this.findBar, this.editorPane, this.preview);

    const ext = extname(ctx.path);
    this.tools = [
      PREVIEWABLE.has(ext) ? el('button.ze-tool-btn', { type: 'button', title: 'Toggle preview', onclick: () => this.togglePreview() }, icon('eye', { size: 16 }), el('span', {}, 'Preview')) : null,
      el('button.ze-tool-btn', { type: 'button', title: 'Find and replace (Ctrl+F)', onclick: () => this.openFind() }, icon('search', { size: 16 }), el('span', {}, 'Find')),
      this.wrapButton = el('button.ze-tool-btn', { type: 'button', title: 'Toggle word wrap (Alt+Z)', 'aria-pressed': String(this.wrap), onclick: () => this.setWrap(!this.wrap) }, icon('wrap', { size: 16 }), el('span', {}, 'Wrap')),
    ].filter(Boolean);

    this.textarea.addEventListener('input', () => {
      this._updateGutter();
      this.ctx.setDirty(this.textarea.value !== this.original);
      this._updateStatus();
    });
    this.textarea.addEventListener('scroll', () => {
      this.gutter.scrollTop = this.textarea.scrollTop;
    });
    for (const type of ['keyup', 'click', 'select']) this.textarea.addEventListener(type, () => this._updateStatus());
    this.textarea.addEventListener('keydown', (e) => this._onKeyDown(e));

    this.setWrap(this.wrap);
    this._updateGutter(true);
    this._updateStatus();
    if (this.format.lossy) {
      ctx.ui.toast('This file is not valid UTF-8 and was opened as Windows-1252.', { type: 'info' });
    }
    return this;
  }

  get statusText() {
    return this.status;
  }

  focus() {
    if (this.mode === 'edit') this.textarea.focus({ preventScroll: true });
  }

  async getBlob() {
    const text = this.textarea.value;
    const bytes = encodeText(text, this.format);
    return new Blob([bytes], { type: this.ctx.mimeType });
  }

  /** Called after the editor stores the file. */
  markSaved() {
    this.original = this.textarea.value;
    this.ctx.setDirty(false);
  }

  setWrap(on) {
    this.wrap = on;
    settings.set('wordWrap', on);
    this.textarea.setAttribute('wrap', on ? 'soft' : 'off');
    this.editorPane.classList.toggle('ze-wrap', on);
    this.wrapButton.setAttribute('aria-pressed', String(on));
  }

  togglePreview() {
    this.mode = this.mode === 'edit' ? 'preview' : 'edit';
    const previewing = this.mode === 'preview';
    this.editorPane.hidden = previewing;
    this.preview.hidden = !previewing;
    if (previewing) this._renderPreview();
    else this.focus();
  }

  _renderPreview() {
    const ext = extname(this.ctx.path);
    const text = this.textarea.value;
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    this.previewUrl = null;
    if (ext === 'svg') {
      this.previewUrl = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
      this.preview.replaceChildren(el('div.ze-checker.ze-preview-image', {}, el('img', { src: this.previewUrl, alt: 'SVG preview' })));
    } else if (ext === 'html' || ext === 'htm' || ext === 'xhtml') {
      // Sandboxed without scripts: the page cannot run code or reach the editor.
      this.preview.replaceChildren(el('iframe.ze-frame', { sandbox: '', srcdoc: text, title: 'HTML preview', referrerpolicy: 'no-referrer' }));
    } else {
      const article = el('article.ze-markdown');
      article.innerHTML = renderMarkdown(text);
      this.preview.replaceChildren(article);
    }
  }

  _updateGutter(force = false) {
    if (this.wrap) return;
    const value = this.textarea.value;
    let lines = 1;
    for (let i = value.indexOf('\n'); i !== -1; i = value.indexOf('\n', i + 1)) lines++;
    if (!force && lines === this.lineCount) return;
    this.lineCount = lines;
    let out = '';
    for (let i = 1; i <= lines; i++) out += i + '\n';
    this.gutter.textContent = out;
    this.gutter.style.width = `${String(lines).length + 2}ch`;
    this.gutter.scrollTop = this.textarea.scrollTop;
  }

  _updateStatus() {
    const ta = this.textarea;
    const before = ta.value.slice(0, ta.selectionStart);
    const line = before.split('\n').length;
    const col = ta.selectionStart - before.lastIndexOf('\n');
    const selected = ta.selectionEnd - ta.selectionStart;
    const enc = { 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', 'windows-1252': 'Windows-1252' }[this.format.encoding];
    this.status.textContent = `Ln ${line}, Col ${col}${selected ? ` (${selected} selected)` : ''} · ${enc}${this.format.bom ? ' BOM' : ''} · ${this.format.eol === '\r\n' ? 'CRLF' : 'LF'}`;
  }

  // ---------------------------------------------------------------- editing helpers

  _insert(text) {
    const ta = this.textarea;
    // execCommand keeps the browser's native undo stack intact.
    if (!document.execCommand || !document.execCommand('insertText', false, text)) {
      ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input'));
    }
  }

  _onKeyDown(e) {
    const ta = this.textarea;
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: end, value } = ta;
      const multiline = value.slice(s, end).includes('\n');
      if (!multiline && !e.shiftKey) {
        this._insert('\t');
        return;
      }
      // Indent or outdent every selected line.
      const lineStart = value.lastIndexOf('\n', s - 1) + 1;
      const block = value.slice(lineStart, end);
      const changed = e.shiftKey
        ? block.replace(/^(\t| {1,4})/gm, '')
        : block.replace(/^/gm, '\t');
      ta.setSelectionRange(lineStart, end);
      this._insert(changed);
      ta.setSelectionRange(lineStart, lineStart + changed.length);
    } else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const { selectionStart: s, value } = ta;
      const lineStart = value.lastIndexOf('\n', s - 1) + 1;
      const indent = value.slice(lineStart, s).match(/^[\t ]*/)[0];
      if (indent) {
        e.preventDefault();
        this._insert('\n' + indent);
      }
    } else if (modKey(e) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      this.openFind();
    } else if ((e.key === 'F3') || (modKey(e) && e.key.toLowerCase() === 'g')) {
      e.preventDefault();
      this.findNext(e.shiftKey ? -1 : 1);
    } else if (e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      this.setWrap(!this.wrap);
    } else if (e.key === 'Escape' && !this.findBar.hidden) {
      this.closeFind();
    }
  }

  // ---------------------------------------------------------------- find & replace

  _buildFindBar() {
    this.findInput = el('input.ze-input.ze-input-sm', { type: 'search', placeholder: 'Find', 'aria-label': 'Find', spellcheck: false });
    this.replaceInput = el('input.ze-input.ze-input-sm', { type: 'text', placeholder: 'Replace', 'aria-label': 'Replace with', spellcheck: false });
    this.caseToggle = el('input', { type: 'checkbox', 'aria-label': 'Match case' });
    this.findCount = el('span.ze-find-count');
    const bar = el('div.ze-find-bar', { hidden: true, role: 'search' },
      this.findInput,
      this.findCount,
      el('label.ze-check', { title: 'Match case' }, this.caseToggle, 'Aa'),
      el('button.ze-icon-btn', { type: 'button', title: 'Previous match (Shift+Enter)', onclick: () => this.findNext(-1) }, icon('chevron', { size: 16 })),
      el('button.ze-icon-btn.ze-flip', { type: 'button', title: 'Next match (Enter)', onclick: () => this.findNext(1) }, icon('chevron', { size: 16 })),
      this.replaceInput,
      el('button.ze-btn.ze-btn-sm', { type: 'button', onclick: () => this.replaceOne() }, 'Replace'),
      el('button.ze-btn.ze-btn-sm', { type: 'button', onclick: () => this.replaceAll() }, 'All'),
      el('button.ze-icon-btn', { type: 'button', title: 'Close (Esc)', onclick: () => this.closeFind() }, icon('x', { size: 16 })),
    );
    const onKey = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.target === this.replaceInput) this.replaceOne();
        else this.findNext(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFind();
      }
    };
    this.findInput.addEventListener('keydown', onKey);
    this.replaceInput.addEventListener('keydown', onKey);
    this.findInput.addEventListener('input', () => this._countMatches());
    this.caseToggle.addEventListener('change', () => this._countMatches());
    return bar;
  }

  openFind() {
    if (this.mode !== 'edit') this.togglePreview();
    this.findBar.hidden = false;
    const ta = this.textarea;
    const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    if (selected && !selected.includes('\n')) this.findInput.value = selected;
    this.findInput.focus();
    this.findInput.select();
    this._countMatches();
  }

  closeFind() {
    this.findBar.hidden = true;
    this.textarea.focus();
  }

  _matches() {
    const needle = this.findInput.value;
    if (!needle) return [];
    const cs = this.caseToggle.checked;
    const hay = cs ? this.textarea.value : this.textarea.value.toLowerCase();
    const n = cs ? needle : needle.toLowerCase();
    const out = [];
    for (let i = hay.indexOf(n); i !== -1 && out.length < 100000; i = hay.indexOf(n, i + n.length)) out.push(i);
    return out;
  }

  _countMatches(current = -1) {
    const count = this._matches().length;
    this.findCount.textContent = this.findInput.value ? (count ? `${current >= 0 ? current + 1 + ' of ' : ''}${count}` : 'No results') : '';
  }

  findNext(direction = 1) {
    const matches = this._matches();
    if (!matches.length) {
      this._countMatches();
      return;
    }
    const ta = this.textarea;
    const from = direction > 0 ? ta.selectionEnd : ta.selectionStart;
    let index = direction > 0 ? matches.findIndex((m) => m >= from) : matches.findLastIndex((m) => m < from);
    if (index === -1) index = direction > 0 ? 0 : matches.length - 1;
    this._select(matches[index], matches[index] + this.findInput.value.length);
    this._countMatches(index);
  }

  _select(start, end) {
    const ta = this.textarea;
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(start, end);
    const line = ta.value.slice(0, start).split('\n').length - 1;
    const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 20;
    const target = line * lineHeight - ta.clientHeight / 3;
    if (!this.wrap) ta.scrollTop = Math.max(0, target);
    this._updateStatus();
  }

  replaceOne() {
    const ta = this.textarea;
    const needle = this.findInput.value;
    if (!needle) return;
    const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    const same = this.caseToggle.checked ? selected === needle : selected.toLowerCase() === needle.toLowerCase();
    if (same) {
      ta.focus({ preventScroll: true });
      this._insert(this.replaceInput.value);
    }
    this.findNext(1);
  }

  replaceAll() {
    const needle = this.findInput.value;
    if (!needle) return;
    const matches = this._matches();
    if (!matches.length) return;
    const ta = this.textarea;
    const value = ta.value;
    let out = '';
    let last = 0;
    for (const m of matches) {
      out += value.slice(last, m) + this.replaceInput.value;
      last = m + needle.length;
    }
    out += value.slice(last);
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(0, value.length);
    this._insert(out);
    ta.setSelectionRange(0, 0);
    this.ctx.ui.toast(`Replaced ${matches.length} occurrence${matches.length === 1 ? '' : 's'}.`);
    this._countMatches();
  }

  destroy() {
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
  }
}
