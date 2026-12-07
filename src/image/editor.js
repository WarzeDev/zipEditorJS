import { el, clamp, modKey, basename, formatBytes, extname, settings } from '../util.js';
import { icon } from '../icons.js';
import { PanZoom } from './panzoom.js';
import { floodFill, adjustPixels, hexToRgb, rgbToHex } from './pixels.js';
import { EDITABLE_IMAGE_TYPES } from '../file-types.js';

const TOOLS = [
  { id: 'hand', label: 'Pan', icon: 'hand', key: 'H' },
  { id: 'pencil', label: 'Brush', icon: 'brush', key: 'B' },
  { id: 'eraser', label: 'Eraser', icon: 'eraser', key: 'E' },
  { id: 'eyedropper', label: 'Color picker', icon: 'pipette', key: 'I' },
  { id: 'fill', label: 'Fill', icon: 'bucket', key: 'G' },
  { id: 'select', label: 'Rectangle select', icon: 'select', key: 'M' },
];

const HISTORY_BYTES = 256 * 1024 * 1024;

/** Raster editor for PNG, JPEG and WebP files. */
export const imageEditorViewer = {
  id: 'image-edit',
  label: 'Image editor',
  icon: 'brush',
  accepts: (kind, path) => kind === 'image' && extname(path) in EDITABLE_IMAGE_TYPES,
  async create(ctx) {
    return new ImageEditor(ctx).init();
  },
};

class ImageEditor {
  constructor(ctx) {
    this.ctx = ctx;
    const saved = settings.get('imageTool', {});
    this.tool = 'pencil';
    this.size = saved.size ?? 4;
    this.opacity = saved.opacity ?? 1;
    this.tolerance = saved.tolerance ?? 32;
    this.primary = saved.primary ?? '#000000';
    this.secondary = saved.secondary ?? '#ffffff';
    this.selection = null;
    this.history = [];
    this.historyIndex = -1;
    this.savedIndex = 0;
    this.pointer = null;
  }

  async init() {
    const blob = await this.ctx.getBlob();
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      throw new Error('This image could not be decoded by your browser.');
    }
    this.mime = EDITABLE_IMAGE_TYPES[extname(this.ctx.path)] || 'image/png';
    this.originalSize = blob.size;

    this.canvas = el('canvas.ze-canvas');
    this.overlay = el('canvas.ze-canvas.ze-canvas-overlay');
    this.cursor = el('div.ze-brush-cursor', { hidden: true });
    this.selectionBox = el('div.ze-selection', { hidden: true });
    this.stage = el('div.ze-stage.ze-checker', {}, this.canvas, this.overlay, this.selectionBox, this.cursor);
    this.viewport = el('div.ze-viewport', { tabindex: 0, 'aria-label': `Image canvas for ${basename(this.ctx.path)}` }, this.stage);
    this.c = this.canvas.getContext('2d', { willReadFrequently: true });
    this.o = this.overlay.getContext('2d');

    this._resizeCanvas(bitmap.width, bitmap.height);
    this.c.drawImage(bitmap, 0, 0);
    bitmap.close && bitmap.close();

    this.zoomLabel = el('span');
    this.posLabel = el('span');
    this.sizeLabel = el('span');
    this.statusText = el('span', {}, this.sizeLabel, ' · ', this.zoomLabel, this.posLabel);

    this.pz = new PanZoom(this.viewport, this.stage, {
      canPan: () => this.tool === 'hand',
      onChange: (p) => {
        this.zoomLabel.textContent = `${Math.round(p.scale * 100)}%`;
      },
    });
    this.pz.setContentSize(this.canvas.width, this.canvas.height);

    this.element = el('div.ze-image-editor', {}, this._buildToolbox(), el('div.ze-image-main', {}, this._buildOptions(), this.viewport));
    this.tools = this._buildActions();
    this._bindPointer();
    this.setTool('pencil');
    this._pushHistory();
    this.savedIndex = this.historyIndex;
    this._updateHistoryButtons();
    requestAnimationFrame(() => this.pz.fit());
    return this;
  }

  // ------------------------------------------------------------------ UI

  _buildToolbox() {
    this.toolButtons = new Map();
    const box = el('div.ze-toolbox', { role: 'toolbar', 'aria-label': 'Drawing tools', 'aria-orientation': 'vertical' });
    for (const t of TOOLS) {
      const b = el('button.ze-tool', { type: 'button', title: `${t.label} (${t.key})`, 'aria-label': t.label, 'aria-pressed': 'false', onclick: () => this.setTool(t.id) }, icon(t.icon));
      this.toolButtons.set(t.id, b);
      box.append(b);
    }
    this.primaryInput = el('input', { type: 'color', value: this.primary, 'aria-label': 'Primary color (left click)' });
    this.secondaryInput = el('input', { type: 'color', value: this.secondary, 'aria-label': 'Secondary color (right click)' });
    this.primaryInput.addEventListener('input', () => this.setColor(this.primaryInput.value, false));
    this.secondaryInput.addEventListener('input', () => this.setColor(this.secondaryInput.value, true));
    box.append(
      el('div.ze-toolbox-sep'),
      el('div.ze-swatches', { title: 'Left click paints with the front color, right click with the back color' },
        el('label.ze-swatch.ze-swatch-primary', { title: 'Front color' }, this.primaryInput),
        el('label.ze-swatch.ze-swatch-secondary', { title: 'Back color' }, this.secondaryInput)),
      el('button.ze-tool.ze-tool-sm', { type: 'button', title: 'Swap colors (X)', 'aria-label': 'Swap colors', onclick: () => this.swapColors() }, icon('swap', { size: 14 })),
    );
    return box;
  }

  _buildOptions() {
    const range = (label, min, max, step, value, onInput, format) => {
      const out = el('output', {}, format(value));
      const input = el('input', { type: 'range', min, max, step, value, 'aria-label': label });
      input.addEventListener('input', () => {
        onInput(parseFloat(input.value));
        out.textContent = format(parseFloat(input.value));
      });
      return { node: el('label.ze-option', {}, el('span', {}, label), input, out), input, out };
    };
    this.sizeCtl = range('Size', 1, 200, 1, this.size, (v) => this.setSize(v, false), (v) => `${v}px`);
    this.opacityCtl = range('Opacity', 0.01, 1, 0.01, this.opacity, (v) => this.setOpacity(v, false), (v) => `${Math.round(v * 100)}%`);
    this.toleranceCtl = range('Tolerance', 0, 255, 1, this.tolerance, (v) => { this.tolerance = v; this._persist(); }, (v) => String(v));
    this.toolLabel = el('strong.ze-option-title');
    this.selectionInfo = el('span.ze-muted');
    return el('div.ze-options', {}, this.toolLabel, this.sizeCtl.node, this.opacityCtl.node, this.toleranceCtl.node, this.selectionInfo);
  }

  _buildActions() {
    this.undoBtn = el('button.ze-icon-btn', { type: 'button', title: 'Undo (Ctrl+Z)', onclick: () => this.undo() }, icon('undo', { size: 16 }));
    this.redoBtn = el('button.ze-icon-btn', { type: 'button', title: 'Redo (Ctrl+Shift+Z)', onclick: () => this.redo() }, icon('redo', { size: 16 }));
    const menuBtn = el('button.ze-tool-btn', { type: 'button', title: 'Image transforms' }, icon('layers', { size: 16 }), el('span', {}, 'Image'));
    menuBtn.addEventListener('click', () => {
      const r = menuBtn.getBoundingClientRect();
      this.ctx.ui.contextMenu(r.left, r.bottom + 4, [
        { label: 'Adjust colors…', icon: 'sliders', shortcut: 'Ctrl+U', action: () => this.openAdjust() },
        'separator',
        { label: 'Flip horizontal', icon: 'flip-h', action: () => this.flip(true) },
        { label: 'Flip vertical', icon: 'flip-v', action: () => this.flip(false) },
        { label: 'Rotate 90° right', icon: 'rotate-cw', action: () => this.rotate(1) },
        { label: 'Rotate 90° left', icon: 'rotate-ccw', action: () => this.rotate(-1) },
        'separator',
        { label: 'Resize image…', icon: 'resize', action: () => this.openResize() },
        { label: 'Crop to selection', icon: 'crop', disabled: !this.selection, action: () => this.crop() },
        'separator',
        { label: 'Select all', icon: 'select-all', shortcut: 'Ctrl+A', action: () => this.selectAll() },
        { label: 'Clear selection area', icon: 'eraser', shortcut: 'Del', disabled: !this.selection, action: () => this.clearSelection() },
        { label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', action: () => this.copy() },
      ]);
    });
    return [
      this.undoBtn,
      this.redoBtn,
      el('span.ze-tool-sep'),
      menuBtn,
      el('button.ze-tool-btn', { type: 'button', title: 'Adjust hue, saturation, brightness… (Ctrl+U)', onclick: () => this.openAdjust() }, icon('sliders', { size: 16 }), el('span', {}, 'Adjust')),
      el('span.ze-tool-sep'),
      el('button.ze-icon-btn', { type: 'button', title: 'Zoom out (-)', onclick: () => this.pz.zoomBy(1 / 1.25) }, icon('zoom-out', { size: 16 })),
      el('button.ze-icon-btn', { type: 'button', title: 'Zoom in (+)', onclick: () => this.pz.zoomBy(1.25) }, icon('zoom-in', { size: 16 })),
      el('button.ze-icon-btn', { type: 'button', title: 'Actual size (1)', onclick: () => this.pz.actualSize() }, el('span.ze-text-icon', {}, '1:1')),
      el('button.ze-icon-btn', { type: 'button', title: 'Fit to view (0)', onclick: () => this.pz.fit() }, icon('fit', { size: 16 })),
    ];
  }

  setTool(id) {
    this.tool = id;
    for (const [tid, b] of this.toolButtons) {
      b.classList.toggle('ze-active', tid === id);
      b.setAttribute('aria-pressed', String(tid === id));
    }
    const t = TOOLS.find((x) => x.id === id);
    this.toolLabel.textContent = t.label;
    this.sizeCtl.node.hidden = !(id === 'pencil' || id === 'eraser');
    this.opacityCtl.node.hidden = !(id === 'pencil' || id === 'eraser' || id === 'fill');
    this.toleranceCtl.node.hidden = id !== 'fill';
    this.viewport.dataset.tool = id;
    this.cursor.hidden = true;
  }

  setColor(value, secondary) {
    if (secondary) {
      this.secondary = value;
      this.secondaryInput.value = value;
    } else {
      this.primary = value;
      this.primaryInput.value = value;
    }
    this._persist();
  }

  swapColors() {
    const p = this.primary;
    this.setColor(this.secondary, false);
    this.setColor(p, true);
  }

  setSize(v, updateInput = true) {
    this.size = clamp(Math.round(v), 1, 200);
    if (updateInput) {
      this.sizeCtl.input.value = this.size;
      this.sizeCtl.out.textContent = `${this.size}px`;
    }
    this._updateCursorSize();
    this._persist();
  }

  setOpacity(v, updateInput = true) {
    this.opacity = clamp(v, 0.01, 1);
    if (updateInput) {
      this.opacityCtl.input.value = this.opacity;
      this.opacityCtl.out.textContent = `${Math.round(this.opacity * 100)}%`;
    }
    this._persist();
  }

  _persist() {
    settings.set('imageTool', { size: this.size, opacity: this.opacity, tolerance: this.tolerance, primary: this.primary, secondary: this.secondary });
  }

  _updateCursorSize() {
    this.cursor.style.width = `${this.size}px`;
    this.cursor.style.height = `${this.size}px`;
  }

  // ------------------------------------------------------------------ pointer

  _bindPointer() {
    const vp = this.viewport;
    vp.addEventListener('contextmenu', (e) => e.preventDefault());
    vp.addEventListener('pointerdown', (e) => {
      vp.focus({ preventScroll: true });
      if (this.pz.panning) {
        this._cancelStroke();
        return;
      }
      if (e.button !== 0 && e.button !== 2) return;
      if (this.pointer) return;
      e.preventDefault();
      vp.setPointerCapture(e.pointerId);
      const p = this.pz.toContent(e.clientX, e.clientY);
      this.pointer = { id: e.pointerId, secondary: e.button === 2, points: [p], start: p };
      this._toolDown(p);
    });
    vp.addEventListener('pointermove', (e) => {
      const p = this.pz.toContent(e.clientX, e.clientY);
      this._showCursor(p);
      if (!this.pointer || e.pointerId !== this.pointer.id || this.pz.panning) return;
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of events.length ? events : [e]) this.pointer.points.push(this.pz.toContent(ev.clientX, ev.clientY));
      this._toolMove(p);
    });
    const up = (e) => {
      if (!this.pointer || e.pointerId !== this.pointer.id) return;
      this._toolUp(this.pz.toContent(e.clientX, e.clientY));
      this.pointer = null;
    };
    vp.addEventListener('pointerup', up);
    vp.addEventListener('pointercancel', () => this._cancelStroke());
    vp.addEventListener('pointerleave', () => {
      this.cursor.hidden = true;
      this.posLabel.textContent = '';
    });
  }

  _showCursor(p) {
    const inside = p.x >= 0 && p.y >= 0 && p.x < this.canvas.width && p.y < this.canvas.height;
    this.posLabel.textContent = inside ? ` · ${Math.floor(p.x)}, ${Math.floor(p.y)}` : '';
    const brush = this.tool === 'pencil' || this.tool === 'eraser';
    this.cursor.hidden = !brush;
    if (brush) {
      this.cursor.style.left = `${p.x}px`;
      this.cursor.style.top = `${p.y}px`;
    }
  }

  _cancelStroke() {
    if (!this.pointer) return;
    this.pointer = null;
    this.o.clearRect(0, 0, this.overlay.width, this.overlay.height);
  }

  _color() {
    return this.pointer && this.pointer.secondary ? this.secondary : this.primary;
  }

  _toolDown(p) {
    switch (this.tool) {
      case 'pencil':
      case 'eraser':
        this._drawStroke();
        break;
      case 'eyedropper':
        this._pick(p);
        break;
      case 'fill':
        this._fill(p);
        break;
      case 'select':
        this._setSelection(null);
        break;
    }
  }

  _toolMove(p) {
    switch (this.tool) {
      case 'pencil':
      case 'eraser':
        this._drawStroke();
        break;
      case 'eyedropper':
        this._pick(p);
        break;
      case 'select': {
        const s = this.pointer.start;
        const x0 = clamp(Math.round(Math.min(s.x, p.x)), 0, this.canvas.width);
        const y0 = clamp(Math.round(Math.min(s.y, p.y)), 0, this.canvas.height);
        const x1 = clamp(Math.round(Math.max(s.x, p.x)), 0, this.canvas.width);
        const y1 = clamp(Math.round(Math.max(s.y, p.y)), 0, this.canvas.height);
        this._setSelection(x1 - x0 && y1 - y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null);
        break;
      }
    }
  }

  _toolUp() {
    if (this.tool === 'pencil' || this.tool === 'eraser') {
      const c = this.c;
      c.save();
      c.globalAlpha = this.opacity;
      if (this.tool === 'eraser') c.globalCompositeOperation = 'destination-out';
      c.drawImage(this.overlay, 0, 0);
      c.restore();
      this.o.clearRect(0, 0, this.overlay.width, this.overlay.height);
      this.overlay.style.opacity = '';
      this._pushHistory();
    }
  }

  /** Redraw the whole in-progress stroke on the overlay, so opacity stays even. */
  _drawStroke() {
    const o = this.o;
    const pts = this.pointer.points;
    o.clearRect(0, 0, this.overlay.width, this.overlay.height);
    o.save();
    this._clipToSelection(o);
    const eraser = this.tool === 'eraser';
    const paint = eraser ? this._eraserPattern() : this._color();
    o.fillStyle = paint;
    o.strokeStyle = paint;
    this.overlay.style.opacity = String(eraser ? 1 : this.opacity);
    if (this.size <= 1) {
      // Pixel-perfect 1px line for pixel art.
      let prev = null;
      for (const p of pts) {
        const q = { x: Math.floor(p.x), y: Math.floor(p.y) };
        if (prev) bresenham(prev, q, (x, y) => o.fillRect(x, y, 1, 1));
        else o.fillRect(q.x, q.y, 1, 1);
        prev = q;
      }
    } else {
      o.lineWidth = this.size;
      o.lineCap = 'round';
      o.lineJoin = 'round';
      o.beginPath();
      o.moveTo(pts[0].x, pts[0].y);
      if (pts.length === 1) o.lineTo(pts[0].x + 0.01, pts[0].y);
      for (let i = 1; i < pts.length; i++) o.lineTo(pts[i].x, pts[i].y);
      o.stroke();
    }
    o.restore();
  }

  _eraserPattern() {
    if (!this._pattern) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 8;
      const t = tile.getContext('2d');
      t.fillStyle = '#ffffff';
      t.fillRect(0, 0, 8, 8);
      t.fillStyle = '#cfcfcf';
      t.fillRect(0, 0, 4, 4);
      t.fillRect(4, 4, 4, 4);
      this._pattern = this.o.createPattern(tile, 'repeat');
    }
    return this._pattern;
  }

  _clipToSelection(ctx) {
    if (!this.selection) return;
    const s = this.selection;
    ctx.beginPath();
    ctx.rect(s.x, s.y, s.w, s.h);
    ctx.clip();
  }

  _pick(p) {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= this.canvas.width || y >= this.canvas.height) return;
    const [r, g, b, a] = this.c.getImageData(x, y, 1, 1).data;
    this.setColor(rgbToHex(r, g, b), this.pointer.secondary);
    if (a > 0) this.setOpacity(Math.max(0.01, a / 255));
  }

  _fill(p) {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const { width, height } = this.canvas;
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const s = this.selection;
    if (s && (x < s.x || y < s.y || x >= s.x + s.w || y >= s.y + s.h)) return;
    const image = this.c.getImageData(0, 0, width, height);
    const changed = floodFill(image, x, y, {
      color: [...hexToRgb(this._color()), Math.round(this.opacity * 255)],
      tolerance: this.tolerance,
      bounds: s || { x: 0, y: 0, w: width, h: height },
    });
    if (changed) {
      this.c.putImageData(image, 0, 0);
      this._pushHistory();
    }
  }

  // ------------------------------------------------------------------ selection

  _setSelection(sel) {
    this.selection = sel;
    const box = this.selectionBox;
    box.hidden = !sel;
    if (sel) {
      box.style.left = `${sel.x}px`;
      box.style.top = `${sel.y}px`;
      box.style.width = `${sel.w}px`;
      box.style.height = `${sel.h}px`;
      this.selectionInfo.textContent = `Selection ${sel.w} × ${sel.h} at ${sel.x}, ${sel.y}`;
    } else {
      this.selectionInfo.textContent = '';
    }
  }

  selectAll() {
    this._setSelection({ x: 0, y: 0, w: this.canvas.width, h: this.canvas.height });
  }

  clearSelection() {
    if (!this.selection) return;
    const s = this.selection;
    this.c.clearRect(s.x, s.y, s.w, s.h);
    this._pushHistory();
  }

  _regionCanvas() {
    const s = this.selection || { x: 0, y: 0, w: this.canvas.width, h: this.canvas.height };
    const out = document.createElement('canvas');
    out.width = s.w;
    out.height = s.h;
    out.getContext('2d').drawImage(this.canvas, s.x, s.y, s.w, s.h, 0, 0, s.w, s.h);
    return out;
  }

  async copy() {
    const canvas = this._regionCanvas();
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      this.ctx.ui.toast(this.selection ? 'Selection copied.' : 'Image copied.');
      return true;
    } catch {
      this.ctx.ui.toast('Your browser blocked copying images to the clipboard.', { type: 'error' });
      return false;
    }
  }

  async cut() {
    if (!this.selection) return;
    if (await this.copy()) this.clearSelection();
  }

  /** Paste an image from a paste event at the selection's corner (or the top-left). */
  async onPaste(e) {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (!item) return false;
    e.preventDefault();
    const bitmap = await createImageBitmap(item.getAsFile());
    const x = this.selection ? this.selection.x : 0;
    const y = this.selection ? this.selection.y : 0;
    this.c.drawImage(bitmap, x, y);
    const w = Math.min(bitmap.width, this.canvas.width - x);
    const h = Math.min(bitmap.height, this.canvas.height - y);
    if (bitmap.width > this.canvas.width || bitmap.height > this.canvas.height) {
      this.ctx.ui.toast(`The pasted image (${bitmap.width} × ${bitmap.height}) was cropped to the canvas.`);
    }
    bitmap.close && bitmap.close();
    this._setSelection(w > 0 && h > 0 ? { x, y, w, h } : null);
    this._pushHistory();
    return true;
  }

  // ------------------------------------------------------------------ transforms

  _resizeCanvas(w, h) {
    for (const c of [this.canvas, this.overlay]) {
      c.width = w;
      c.height = h;
    }
    this.stage.style.width = `${w}px`;
    this.stage.style.height = `${h}px`;
    if (this.pz) this.pz.setContentSize(w, h);
    if (this.sizeLabel) this.sizeLabel.textContent = `${w} × ${h} px`;
    if (this.selectionInfo) this._setSelection(null);
  }

  _replaceWith(canvas) {
    this._resizeCanvas(canvas.width, canvas.height);
    this.c.drawImage(canvas, 0, 0);
    this._pushHistory();
    this.pz.fit();
  }

  flip(horizontal) {
    const { width: w, height: h } = this.canvas;
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const o = out.getContext('2d');
    o.translate(horizontal ? w : 0, horizontal ? 0 : h);
    o.scale(horizontal ? -1 : 1, horizontal ? 1 : -1);
    o.drawImage(this.canvas, 0, 0);
    this.c.clearRect(0, 0, w, h);
    this.c.drawImage(out, 0, 0);
    this._pushHistory();
  }

  rotate(direction) {
    const { width: w, height: h } = this.canvas;
    const out = document.createElement('canvas');
    out.width = h;
    out.height = w;
    const o = out.getContext('2d');
    o.translate(h / 2, w / 2);
    o.rotate((direction * Math.PI) / 2);
    o.drawImage(this.canvas, -w / 2, -h / 2);
    this._replaceWith(out);
  }

  crop() {
    if (!this.selection) return;
    this._replaceWith(this._regionCanvas());
  }

  async openResize() {
    const { width, height } = this.canvas;
    const w = el('input.ze-input', { type: 'number', min: 1, max: 16384, value: width, required: true });
    const h = el('input.ze-input', { type: 'number', min: 1, max: 16384, value: height, required: true });
    const keep = el('input', { type: 'checkbox', checked: true });
    const smooth = el('select.ze-input', {}, el('option', { value: 'smooth' }, 'Smooth (photos)'), el('option', { value: 'pixel' }, 'Nearest neighbour (pixel art)'));
    if (width <= 128 && height <= 128) smooth.value = 'pixel';
    const ratio = width / height;
    w.addEventListener('input', () => keep.checked && (h.value = Math.max(1, Math.round(w.value / ratio))));
    h.addEventListener('input', () => keep.checked && (w.value = Math.max(1, Math.round(h.value * ratio))));
    const ok = await this.ctx.ui.modal({
      title: 'Resize image',
      body: el('div.ze-form-grid', {},
        el('label.ze-field', {}, el('span', {}, 'Width (px)'), w),
        el('label.ze-field', {}, el('span', {}, 'Height (px)'), h),
        el('label.ze-check', {}, keep, 'Keep aspect ratio'),
        el('label.ze-field', {}, el('span', {}, 'Resampling'), smooth)),
      buttons: [{ label: 'Cancel', value: false }, { label: 'Resize', value: true, primary: true }],
    });
    if (!ok) return;
    const nw = clamp(parseInt(w.value, 10) || width, 1, 16384);
    const nh = clamp(parseInt(h.value, 10) || height, 1, 16384);
    const out = document.createElement('canvas');
    out.width = nw;
    out.height = nh;
    const o = out.getContext('2d');
    o.imageSmoothingEnabled = smooth.value === 'smooth';
    o.imageSmoothingQuality = 'high';
    o.drawImage(this.canvas, 0, 0, nw, nh);
    this._replaceWith(out);
  }

  async openAdjust() {
    const s = this.selection || { x: 0, y: 0, w: this.canvas.width, h: this.canvas.height };
    const original = this.c.getImageData(s.x, s.y, s.w, s.h);
    const params = { hue: 0, saturation: 0, lightness: 0, brightness: 0, contrast: 0, invert: false, grayscale: false };
    let frame = 0;
    const render = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const copy = new ImageData(new Uint8ClampedArray(original.data), original.width, original.height);
        adjustPixels(copy, params);
        this.c.putImageData(copy, s.x, s.y);
      });
    };
    const slider = (key, label, min, max) => {
      const out = el('output', {}, '0');
      const input = el('input', { type: 'range', min, max, step: 1, value: 0 });
      input.addEventListener('input', () => {
        params[key] = parseFloat(input.value);
        out.textContent = input.value;
        render();
      });
      input.addEventListener('dblclick', () => {
        input.value = 0;
        input.dispatchEvent(new Event('input'));
      });
      return el('label.ze-slider-row', { title: 'Double-click to reset' }, el('span', {}, label), input, out);
    };
    const check = (key, label) => {
      const input = el('input', { type: 'checkbox' });
      input.addEventListener('change', () => {
        params[key] = input.checked;
        render();
      });
      return el('label.ze-check', {}, input, label);
    };
    const ok = await this.ctx.ui.modal({
      title: this.selection ? 'Adjust colors (selection)' : 'Adjust colors',
      body: el('div.ze-adjust', {},
        slider('hue', 'Hue', -180, 180),
        slider('saturation', 'Saturation', -100, 100),
        slider('lightness', 'Lightness', -100, 100),
        slider('brightness', 'Brightness', -100, 100),
        slider('contrast', 'Contrast', -100, 100),
        el('div.ze-check-row', {}, check('grayscale', 'Grayscale'), check('invert', 'Invert')),
        el('p.ze-muted', {}, 'Changes preview live on the canvas.')),
      buttons: [{ label: 'Cancel', value: false }, { label: 'Apply', value: true, primary: true }],
    });
    cancelAnimationFrame(frame);
    if (ok) {
      const copy = new ImageData(new Uint8ClampedArray(original.data), original.width, original.height);
      adjustPixels(copy, params);
      this.c.putImageData(copy, s.x, s.y);
      this._pushHistory();
    } else {
      this.c.putImageData(original, s.x, s.y);
    }
  }

  // ------------------------------------------------------------------ history

  _pushHistory() {
    const { width, height } = this.canvas;
    const snapshot = { width, height, data: this.c.getImageData(0, 0, width, height) };
    this.history.splice(this.historyIndex + 1);
    this.history.push(snapshot);
    this.historyIndex = this.history.length - 1;
    const limit = Math.max(4, Math.min(60, Math.floor(HISTORY_BYTES / (width * height * 4 || 1))));
    while (this.history.length > limit) {
      this.history.shift();
      this.historyIndex--;
      this.savedIndex--;
    }
    this._afterHistory();
  }

  _restore(index) {
    const snap = this.history[index];
    this.historyIndex = index;
    const sel = this.selection;
    if (snap.width !== this.canvas.width || snap.height !== this.canvas.height) {
      this._resizeCanvas(snap.width, snap.height);
      this.pz.fit();
    } else if (sel) {
      this._setSelection(sel);
    }
    this.c.putImageData(snap.data, 0, 0);
    this._afterHistory();
  }

  undo() {
    if (this.historyIndex > 0) this._restore(this.historyIndex - 1);
  }

  redo() {
    if (this.historyIndex < this.history.length - 1) this._restore(this.historyIndex + 1);
  }

  _afterHistory() {
    this._updateHistoryButtons();
    this.ctx.setDirty(this.historyIndex !== this.savedIndex);
  }

  _updateHistoryButtons() {
    if (!this.undoBtn) return;
    this.undoBtn.disabled = this.historyIndex <= 0;
    this.redoBtn.disabled = this.historyIndex >= this.history.length - 1;
  }

  // ------------------------------------------------------------------ viewer API

  async getBlob() {
    let source = this.canvas;
    if (this.mime === 'image/jpeg') {
      // JPEG has no alpha channel: flatten onto white instead of black.
      source = document.createElement('canvas');
      source.width = this.canvas.width;
      source.height = this.canvas.height;
      const s = source.getContext('2d');
      s.fillStyle = '#ffffff';
      s.fillRect(0, 0, source.width, source.height);
      s.drawImage(this.canvas, 0, 0);
    }
    const blob = await new Promise((resolve) => source.toBlob(resolve, this.mime, 0.92));
    if (!blob) throw new Error('The image could not be encoded.');
    if (blob.type !== this.mime) {
      this.ctx.ui.toast(`Your browser cannot write ${this.mime}; the file was saved as ${blob.type}.`, { type: 'info' });
    }
    return blob;
  }

  markSaved() {
    this.savedIndex = this.historyIndex;
    this.ctx.setDirty(false);
  }

  focus() {
    this.viewport.focus({ preventScroll: true });
  }

  /** Keyboard shortcuts while this tab is active. Returns true when handled. */
  onKey(e) {
    const k = e.key.toLowerCase();
    const mod = modKey(e);
    if (mod && k === 'z') {
      e.shiftKey ? this.redo() : this.undo();
      return true;
    }
    if (mod && k === 'y') return this.redo(), true;
    if (mod && k === 'a') return this.selectAll(), true;
    if (mod && k === 'd') return this._setSelection(null), true;
    if (mod && k === 'c') return this.copy(), true;
    if (mod && k === 'x') return this.cut(), true;
    if (mod && k === 'u') return this.openAdjust(), true;
    if (mod || e.altKey) return false;
    if (e.key === 'Escape') return this._setSelection(null), true;
    if (e.key === 'Delete' || e.key === 'Backspace') return this.clearSelection(), true;
    if (e.key === '[') return this.setSize(this.size - Math.max(1, Math.round(this.size * 0.15))), true;
    if (e.key === ']') return this.setSize(this.size + Math.max(1, Math.round(this.size * 0.15))), true;
    if (e.key === '+' || e.key === '=') return this.pz.zoomBy(1.25), true;
    if (e.key === '-') return this.pz.zoomBy(0.8), true;
    if (e.key === '0') return this.pz.fit(), true;
    if (e.key === '1') return this.pz.actualSize(), true;
    if (k === 'x') return this.swapColors(), true;
    if (e.key === ' ') {
      if (!e.repeat) {
        this.pz.spaceHeld = true;
        this.viewport.classList.add('ze-space');
        const release = (ev) => {
          if (ev.key !== ' ') return;
          this.pz.spaceHeld = false;
          this.viewport.classList.remove('ze-space');
          window.removeEventListener('keyup', release);
        };
        window.addEventListener('keyup', release);
      }
      return true;
    }
    const tool = TOOLS.find((t) => t.key.toLowerCase() === k || (k === 'p' && t.id === 'pencil'));
    if (tool) return this.setTool(tool.id), true;
    return false;
  }

  get description() {
    return `${this.canvas.width} × ${this.canvas.height} px · ${formatBytes(this.originalSize)}`;
  }

  destroy() {
    this.pz.destroy();
    this.history = [];
  }
}

function bresenham(a, b, plot) {
  let { x: x0, y: y0 } = a;
  const { x: x1, y: y1 } = b;
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    plot(x0, y0);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x0 += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y0 += sy;
    }
  }
}
