import { el, basename, formatBytes } from '../util.js';
import { icon } from '../icons.js';
import { PanZoom } from '../image/panzoom.js';

/** Revokes object URLs when the viewer is destroyed. */
function urlFor(blob, urls) {
  const url = URL.createObjectURL(blob);
  urls.push(url);
  return url;
}

function zoomTools(pz) {
  return [
    el('button.ze-icon-btn', { type: 'button', title: 'Zoom out', onclick: () => pz.zoomBy(1 / 1.25) }, icon('zoom-out', { size: 16 })),
    el('button.ze-icon-btn', { type: 'button', title: 'Zoom in', onclick: () => pz.zoomBy(1.25) }, icon('zoom-in', { size: 16 })),
    el('button.ze-icon-btn', { type: 'button', title: 'Actual size (1:1)', onclick: () => pz.actualSize() }, el('span.ze-text-icon', {}, '1:1')),
    el('button.ze-icon-btn', { type: 'button', title: 'Fit to view', onclick: () => pz.fit() }, icon('fit', { size: 16 })),
  ];
}

/** View-only image viewer for formats the canvas cannot write back (GIF, SVG, ICO, BMP, AVIF…). */
export const imageViewer = {
  id: 'image-view',
  label: 'Image',
  icon: 'image',
  accepts: (kind) => kind === 'image',
  async create(ctx) {
    const urls = [];
    const blob = await ctx.getBlob();
    const img = el('img.ze-image', { alt: basename(ctx.path), draggable: false, src: urlFor(blob, urls) });
    try {
      await img.decode();
    } catch {
      throw new Error('This image could not be decoded by your browser.');
    }
    const stage = el('div.ze-stage.ze-checker', {}, img);
    const viewport = el('div.ze-viewport.ze-viewport-pan', {}, stage);
    const zoomLabel = el('span');
    const pz = new PanZoom(viewport, stage, { onChange: (p) => (zoomLabel.textContent = `${Math.round(p.scale * 100)}%`) });
    const w = img.naturalWidth || 300;
    const h = img.naturalHeight || 150;
    stage.style.width = `${w}px`;
    stage.style.height = `${h}px`;
    pz.setContentSize(w, h);
    requestAnimationFrame(() => pz.fit(1));
    const status = el('span', {}, `${w} × ${h} px · ${formatBytes(blob.size)} · `, zoomLabel);
    return {
      element: el('div.ze-image-viewer', {}, viewport),
      tools: zoomTools(pz),
      statusText: status,
      destroy() {
        pz.destroy();
        urls.forEach(URL.revokeObjectURL);
      },
    };
  },
};

export const audioViewer = {
  id: 'audio',
  label: 'Audio',
  icon: 'audio',
  accepts: (kind) => kind === 'audio',
  async create(ctx) {
    const urls = [];
    const blob = await ctx.getBlob();
    const audio = el('audio', { controls: true, preload: 'metadata', src: urlFor(blob, urls) });
    const error = el('p.ze-muted', { hidden: true }, 'Your browser cannot play this audio format. You can still download it.');
    audio.addEventListener('error', () => (error.hidden = false));
    const status = el('span', {}, formatBytes(blob.size));
    audio.addEventListener('loadedmetadata', () => {
      status.textContent = `${formatDuration(audio.duration)} · ${formatBytes(blob.size)}`;
    });
    return {
      element: el('div.ze-center.ze-media-viewer', {}, el('div.ze-media-card', {}, el('div.ze-media-art', {}, icon('audio', { size: 56 })), el('p.ze-media-title', {}, basename(ctx.path)), audio, error)),
      statusText: status,
      destroy() {
        audio.pause();
        audio.removeAttribute('src');
        urls.forEach(URL.revokeObjectURL);
      },
    };
  },
};

export const videoViewer = {
  id: 'video',
  label: 'Video',
  icon: 'video',
  accepts: (kind) => kind === 'video',
  async create(ctx) {
    const urls = [];
    const blob = await ctx.getBlob();
    const video = el('video.ze-video', { controls: true, preload: 'metadata', playsInline: true, src: urlFor(blob, urls) });
    const error = el('p.ze-muted', { hidden: true }, 'Your browser cannot play this video format. You can still download it.');
    video.addEventListener('error', () => (error.hidden = false));
    const status = el('span', {}, formatBytes(blob.size));
    video.addEventListener('loadedmetadata', () => {
      status.textContent = `${video.videoWidth} × ${video.videoHeight} · ${formatDuration(video.duration)} · ${formatBytes(blob.size)}`;
    });
    return {
      element: el('div.ze-center.ze-media-viewer', {}, video, error),
      statusText: status,
      destroy() {
        video.pause();
        video.removeAttribute('src');
        urls.forEach(URL.revokeObjectURL);
      },
    };
  },
};

export const pdfViewer = {
  id: 'pdf',
  label: 'PDF',
  icon: 'pdf',
  accepts: (kind) => kind === 'pdf',
  async create(ctx) {
    const urls = [];
    const blob = await ctx.getBlob();
    const url = urlFor(new Blob([blob], { type: 'application/pdf' }), urls);
    const frame = el('iframe.ze-frame', { src: url, title: `PDF: ${basename(ctx.path)}` });
    return {
      element: el('div.ze-pdf-viewer', {}, frame),
      tools: [el('a.ze-tool-btn', { href: url, target: '_blank', rel: 'noopener', title: 'Open in a new browser tab' }, icon('external', { size: 16 }), el('span', {}, 'New tab'))],
      statusText: formatBytes(blob.size),
      destroy: () => urls.forEach(URL.revokeObjectURL),
    };
  },
};

let fontCounter = 0;

export const fontViewer = {
  id: 'font',
  label: 'Font',
  icon: 'font',
  accepts: (kind) => kind === 'font',
  async create(ctx) {
    const blob = await ctx.getBlob();
    const family = `ze-font-preview-${++fontCounter}`;
    const face = new FontFace(family, await blob.arrayBuffer());
    try {
      await face.load();
    } catch {
      throw new Error('This font could not be loaded by your browser.');
    }
    document.fonts.add(face);
    const sample = el('div.ze-font-sample', { contentEditable: 'true', spellcheck: false, style: { fontFamily: `"${family}", system-ui` } },
      'The quick brown fox jumps over the lazy dog');
    const sizes = el('div.ze-font-sizes', { style: { fontFamily: `"${family}", system-ui` } },
      ...[12, 16, 24, 36, 48, 72].map((size) => el('div', {}, el('span.ze-font-size-label', {}, `${size}px`), el('span', { style: { fontSize: `${size}px` } }, 'Sphinx of black quartz, judge my vow'))));
    const glyphs = el('div.ze-font-glyphs', { style: { fontFamily: `"${family}", system-ui` } },
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 !@#$%^&*()[]{}<>?/\\|+-=_.,:;\'"`~ äöüß éèêç ñ ø å');
    return {
      element: el('div.ze-font-viewer', {}, el('p.ze-muted', {}, 'Click the sample text to type your own.'), sample, glyphs, sizes),
      statusText: `${face.family === family ? basename(ctx.path) : face.family} · ${formatBytes(blob.size)}`,
      destroy() {
        document.fonts.delete(face);
      },
    };
  },
};

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
