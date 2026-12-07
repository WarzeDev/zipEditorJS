import { el } from '../util.js';

const BYTES_PER_ROW = 16;
const ROW_HEIGHT = 20;

/** Read-only, virtualised hex dump that copes with files of any size. */
export const hexViewer = {
  id: 'hex',
  label: 'Hex',
  icon: 'hex',
  accepts: () => true,
  async create(ctx) {
    const bytes = new Uint8Array(await (await ctx.getBlob()).arrayBuffer());
    return new HexView(bytes);
  },
};

class HexView {
  constructor(bytes) {
    this.bytes = bytes;
    this.rows = Math.max(1, Math.ceil(bytes.length / BYTES_PER_ROW));
    // Browsers cap element height (~33M px), so very large files scroll proportionally.
    this.height = Math.min(this.rows * ROW_HEIGHT, 15_000_000);
    this.spacer = el('div.ze-hex-spacer', { style: { height: `${this.height}px` } });
    this.content = el('pre.ze-hex-rows');
    this.scroller = el('div.ze-hex-scroll', { tabindex: 0, 'aria-label': 'Hex dump' }, this.spacer, this.content);
    this.header = el('div.ze-hex-header', {}, `Offset    ${[...Array(BYTES_PER_ROW).keys()].map((i) => i.toString(16).toUpperCase().padStart(2, '0')).join(' ')}  Text`);
    this.element = el('div.ze-hex-viewer', {}, this.header, this.scroller);
    this.statusText = `${bytes.length.toLocaleString()} bytes`;
    this.scroller.addEventListener('scroll', () => this.draw());
    this.observer = new ResizeObserver(() => this.draw());
    this.observer.observe(this.scroller);
  }

  draw() {
    const { scrollTop, clientHeight } = this.scroller;
    const count = Math.ceil(clientHeight / ROW_HEIGHT) + 2;
    const maxScroll = Math.max(1, this.height - clientHeight);
    const maxFirst = Math.max(0, this.rows - count + 2);
    const first = this.height === this.rows * ROW_HEIGHT
      ? Math.floor(scrollTop / ROW_HEIGHT)
      : Math.round((scrollTop / maxScroll) * maxFirst);
    const last = Math.min(this.rows, first + count);
    const bytes = this.bytes;
    let out = '';
    for (let r = first; r < last; r++) {
      const offset = r * BYTES_PER_ROW;
      let hex = '';
      let text = '';
      for (let i = 0; i < BYTES_PER_ROW; i++) {
        if (offset + i < bytes.length) {
          const b = bytes[offset + i];
          hex += b.toString(16).toUpperCase().padStart(2, '0') + ' ';
          text += b >= 32 && b < 127 ? String.fromCharCode(b) : '·';
        } else {
          hex += '   ';
        }
      }
      out += `${offset.toString(16).toUpperCase().padStart(8, '0')}  ${hex} ${text}\n`;
    }
    this.content.textContent = out;
    const top = this.height === this.rows * ROW_HEIGHT ? first * ROW_HEIGHT : scrollTop;
    this.content.style.transform = `translateY(${top}px)`;
  }

  destroy() {
    this.observer.disconnect();
  }
}
