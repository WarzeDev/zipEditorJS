import { textViewer } from './text.js';
import { hexViewer } from './hex.js';
import { imageViewer, audioViewer, videoViewer, pdfViewer, fontViewer } from './media.js';
import { detailsViewer, archiveViewer } from './details.js';
import { imageEditorViewer } from '../image/editor.js';

/** Viewers in order of preference. The first one that accepts a file is its default. */
export const VIEWERS = [
  imageEditorViewer,
  imageViewer,
  textViewer,
  audioViewer,
  videoViewer,
  pdfViewer,
  fontViewer,
  archiveViewer,
  detailsViewer,
  hexViewer,
];

export function viewerById(id) {
  return VIEWERS.find((v) => v.id === id) || null;
}

/** Viewers that can show a file of this kind, default first. */
export function viewersFor(kind, path) {
  const list = VIEWERS.filter((v) => !['details', 'hex', 'text'].includes(v.id) && v.accepts(kind, path));
  if (kind === 'text') list.unshift(textViewer);
  else if (!list.length) list.push(detailsViewer);
  // Anything that is not obviously media can still be opened as text (SVG is text too).
  if (kind !== 'text' && (['binary', 'unknown', 'archive', 'pdf'].includes(kind) || /\.svg$/i.test(path))) list.push(textViewer);
  list.push(hexViewer);
  if (!list.includes(detailsViewer)) list.push(detailsViewer);
  return list;
}
