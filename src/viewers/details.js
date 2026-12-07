import { el, basename, formatBytes, formatDate } from '../util.js';
import { icon } from '../icons.js';
import { Archive } from '../archive.js';
import { KIND_LABELS } from '../file-types.js';

function infoTable(rows) {
  return el('dl.ze-info', {}, rows.filter(Boolean).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));
}

/** Fallback for binary files: metadata plus ways to open or download. */
export const detailsViewer = {
  id: 'details',
  label: 'Details',
  icon: 'info',
  accepts: () => true,
  async create(ctx) {
    const entry = ctx.entry;
    const kind = ctx.kind;
    const ratio = entry.size && entry.compressedSize !== null ? `${Math.max(0, 100 - (entry.compressedSize / entry.size) * 100).toFixed(1)}% saved` : null;
    const card = el('div.ze-details-card', {},
      el('div.ze-details-icon', {}, icon(kind === 'binary' ? 'binary' : 'file', { size: 48 })),
      el('h2', {}, basename(ctx.path)),
      infoTable([
        ['Path', ctx.path],
        ['Type', `${KIND_LABELS[kind] || 'File'} (${ctx.mimeType})`],
        ['Size', entry.size === null ? 'Unknown' : `${formatBytes(entry.size)} (${entry.size.toLocaleString()} bytes)`],
        entry.compressedSize !== null ? ['Compressed', `${formatBytes(entry.compressedSize)}${ratio ? ` · ${ratio}` : ''}`] : null,
        ['Modified', formatDate(entry.date)],
        entry.comment ? ['Comment', entry.comment] : null,
      ]),
      el('p.ze-muted', {}, 'There is no built-in preview for this file type.'),
      el('div.ze-details-actions', {},
        el('button.ze-btn', { type: 'button', onclick: () => ctx.actions.openWith('hex') }, icon('hex', { size: 16 }), 'View as hex'),
        el('button.ze-btn', { type: 'button', onclick: () => ctx.actions.openWith('text') }, icon('file-text', { size: 16 }), 'Open as text'),
        el('button.ze-btn', { type: 'button', onclick: () => ctx.actions.download() }, icon('download', { size: 16 }), 'Download'),
        el('button.ze-btn', { type: 'button', onclick: () => ctx.actions.replace() }, icon('replace', { size: 16 }), 'Replace…'),
      ),
    );
    return { element: el('div.ze-center.ze-scroll', {}, card), statusText: formatBytes(entry.size) };
  },
};

/** Lists a nested archive (zip, jar, docx, epub…) and can extract it in place. */
export const archiveViewer = {
  id: 'archive',
  label: 'Archive',
  icon: 'archive',
  accepts: (kind) => kind === 'archive',
  async create(ctx) {
    const blob = await ctx.getBlob();
    let inner;
    try {
      inner = await Archive.load(blob, basename(ctx.path));
    } catch (err) {
      throw new Error(`Could not read this archive: ${err.message}`);
    }
    const stats = inner.stats();
    const paths = [...inner.files.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const shown = paths.slice(0, 2000);
    const table = el('table.ze-table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'Name'), el('th.ze-num', {}, 'Size'), el('th', {}, 'Modified'))),
      el('tbody', {}, shown.map((p) => {
        const e = inner.getEntry(p);
        return el('tr', {}, el('td', { title: p }, p), el('td.ze-num', {}, formatBytes(e.size)), el('td', {}, formatDate(e.date)));
      })),
    );
    return {
      element: el('div.ze-archive-viewer.ze-scroll', {},
        el('div.ze-archive-head', {},
          el('div', {}, el('h2', {}, basename(ctx.path)), el('p.ze-muted', {}, `${plural(stats.files, 'file')} · ${plural(stats.folders, 'folder')} · ${formatBytes(stats.size)} uncompressed`)),
          el('div.ze-details-actions', {},
            el('button.ze-btn.ze-btn-primary', { type: 'button', onclick: () => ctx.actions.extractArchive(inner) }, icon('extract', { size: 16 }), 'Extract here'),
            el('button.ze-btn', { type: 'button', onclick: () => ctx.actions.openArchive(blob, basename(ctx.path)) }, icon('folder-open', { size: 16 }), 'Open as main archive'),
          ),
        ),
        table,
        paths.length > shown.length ? el('p.ze-muted', {}, `…and ${(paths.length - shown.length).toLocaleString()} more`) : null,
      ),
      statusText: `${plural(stats.files, 'file')} · ${formatBytes(blob.size)}`,
    };
  },
};

const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
