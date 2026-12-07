import { clamp } from '../util.js';

/**
 * Pan and zoom for a "stage" element inside a "viewport".
 * Wheel zooms around the pointer, middle-drag / Space+drag / two-finger touch pans,
 * pinch zooms. `canPan(event)` lets the owner decide when a primary drag pans.
 */
export class PanZoom {
  constructor(viewport, stage, { onChange, canPan } = {}) {
    this.viewport = viewport;
    this.stage = stage;
    this.onChange = onChange || (() => {});
    this.canPan = canPan || (() => true);
    this.x = 0;
    this.y = 0;
    this.scale = 1;
    this.width = 1;
    this.height = 1;
    this.spaceHeld = false;
    this.pointers = new Map();
    this.min = 0.02;
    this.max = 64;

    stage.style.transformOrigin = '0 0';
    viewport.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    viewport.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    viewport.addEventListener('pointermove', (e) => this._onPointerMove(e));
    viewport.addEventListener('pointerup', (e) => this._onPointerUp(e));
    viewport.addEventListener('pointercancel', (e) => this._onPointerUp(e));
    viewport.addEventListener('auxclick', (e) => e.button === 1 && e.preventDefault());
    this._resize = new ResizeObserver(() => {
      if (this.autoFit) this.fit();
    });
    this._resize.observe(viewport);
  }

  setContentSize(width, height) {
    this.width = width;
    this.height = height;
  }

  /** Fit the content inside the viewport (never upscaling beyond `maxScale`). */
  fit(maxScale = 8) {
    const vw = this.viewport.clientWidth;
    const vh = this.viewport.clientHeight;
    if (!vw || !vh) return;
    const pad = 32;
    const scale = clamp(Math.min((vw - pad) / this.width, (vh - pad) / this.height), this.min, maxScale);
    this.scale = scale;
    this.x = (vw - this.width * scale) / 2;
    this.y = (vh - this.height * scale) / 2;
    this.autoFit = true;
    this.apply();
  }

  actualSize() {
    this.setScale(1);
  }

  setScale(scale, clientX, clientY) {
    const rect = this.viewport.getBoundingClientRect();
    const cx = clientX === undefined ? rect.width / 2 : clientX - rect.left;
    const cy = clientY === undefined ? rect.height / 2 : clientY - rect.top;
    const next = clamp(scale, this.min, this.max);
    // Keep the point under the cursor fixed.
    this.x = cx - ((cx - this.x) * next) / this.scale;
    this.y = cy - ((cy - this.y) * next) / this.scale;
    this.scale = next;
    this.autoFit = false;
    this.apply();
  }

  zoomBy(factor, clientX, clientY) {
    this.setScale(this.scale * factor, clientX, clientY);
  }

  apply() {
    this.stage.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.scale})`;
    this.stage.classList.toggle('ze-pixelated', this.scale >= 2);
    // Lets outlines and cursors inside the stage stay 1 screen pixel wide at any zoom.
    this.stage.style.setProperty('--ze-inv-scale', String(1 / this.scale));
    this.onChange(this);
  }

  /** Convert a client coordinate to content pixels. */
  toContent(clientX, clientY) {
    const rect = this.viewport.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.x) / this.scale,
      y: (clientY - rect.top - this.y) / this.scale,
    };
  }

  isPanGesture(e) {
    return e.button === 1 || (e.button === 0 && (this.spaceHeld || this.canPan(e))) || this.pointers.size > 1;
  }

  _onWheel(e) {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      // Pinch on trackpads arrives as ctrl+wheel with small deltas.
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015) * (e.deltaMode === 1 ? 20 : 1));
      this.zoomBy(factor, e.clientX, e.clientY);
    } else {
      this.x -= e.deltaX;
      this.autoFit = false;
      this.apply();
    }
  }

  _onPointerDown(e) {
    if (e.pointerType === 'touch') this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!this.isPanGesture(e)) return;
    e.preventDefault();
    e.stopPropagation();
    this.viewport.setPointerCapture(e.pointerId);
    this.panning = { id: e.pointerId, x: e.clientX, y: e.clientY, pinch: this._pinchState() };
    this.viewport.classList.add('ze-panning');
  }

  _onPointerMove(e) {
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!this.panning) return;
    e.preventDefault();
    e.stopPropagation();
    const pinch = this._pinchState();
    if (pinch && this.panning.pinch) {
      const factor = pinch.distance / this.panning.pinch.distance;
      this.x += pinch.cx - this.panning.pinch.cx;
      this.y += pinch.cy - this.panning.pinch.cy;
      this.panning.pinch = pinch;
      this.setScale(this.scale * factor, pinch.cx, pinch.cy);
      return;
    }
    if (e.pointerId !== this.panning.id) return;
    this.x += e.clientX - this.panning.x;
    this.y += e.clientY - this.panning.y;
    this.panning.x = e.clientX;
    this.panning.y = e.clientY;
    this.autoFit = false;
    this.apply();
  }

  _onPointerUp(e) {
    this.pointers.delete(e.pointerId);
    if (this.panning && (e.pointerId === this.panning.id || this.pointers.size < 2)) {
      if (this.pointers.size === 0 || e.pointerId === this.panning.id) {
        this.panning = null;
        this.viewport.classList.remove('ze-panning');
      }
    }
  }

  _pinchState() {
    if (this.pointers.size < 2) return null;
    const [a, b] = [...this.pointers.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  }

  destroy() {
    this._resize.disconnect();
  }
}
