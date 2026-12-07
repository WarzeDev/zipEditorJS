import { basename, extname } from './util.js';

// Every file in an archive gets a "kind" that decides its icon and default viewer.
//   text | image | audio | video | pdf | font | archive | binary

const TEXT_EXT = new Set(`
  txt text md markdown mdx rst adoc asciidoc org tex bib log csv tsv psv
  json jsonc json5 jsonl ndjson geojson webmanifest har ipynb
  xml xsd xsl xslt svg html htm xhtml vue svelte astro hbs handlebars mustache ejs pug jade njk liquid twig
  css scss sass less styl stylus pcss
  js mjs cjs jsx ts mts cts tsx coffee litcoffee
  yml yaml toml ini cfg conf config properties env editorconfig gitattributes gitignore gitmodules npmrc nvmrc
  prettierrc eslintrc babelrc browserslistrc dockerignore
  py pyw pyi rb php phtml pl pm lua r jl go rs java kt kts scala groovy gradle sc clj cljs edn
  c h cc cpp cxx hh hpp hxx ino m mm swift dart cs fs fsx vb vbs zig nim v d cr ex exs erl hrl hs elm ml mli
  sh bash zsh fish ksh ps1 psm1 psd1 bat cmd
  sql graphql gql prisma proto thrift
  mcmeta mcfunction lang nbt.json
  srt vtt ass ssa sub
  diff patch
  plist strings resx xaml csproj vbproj fsproj sln props targets nuspec
  tf tfvars hcl nix cmake mk mak make dockerfile containerfile
  lock sum mod
  gltf obj mtl ply stl.txt
  rtf
`.split(/\s+/).filter(Boolean));

const TEXT_NAMES = new Set([
  'makefile', 'dockerfile', 'containerfile', 'license', 'licence', 'copying', 'readme', 'changelog', 'authors',
  'contributors', 'notice', 'todo', 'gemfile', 'rakefile', 'procfile', 'vagrantfile', 'jenkinsfile', 'brewfile',
  'podfile', 'cartfile', 'manifest.mf', 'codeowners', '.gitignore', '.gitattributes', '.editorconfig', '.env',
  '.npmrc', '.nvmrc', '.prettierrc', '.eslintrc', '.babelrc', '.htaccess', '.bashrc', '.zshrc', '.profile',
]);

const IMAGE_EXT = {
  png: 'image/png', apng: 'image/apng', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', pjpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', cur: 'image/x-icon',
  svg: 'image/svg+xml',
};

/** Formats the canvas can re-encode without losing anything important. */
export const EDITABLE_IMAGE_TYPES = {
  png: 'image/png', apng: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', webp: 'image/webp',
};

const AUDIO_EXT = {
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  m4a: 'audio/mp4', aac: 'audio/aac', weba: 'audio/webm', mid: 'audio/midi', midi: 'audio/midi',
};

const VIDEO_EXT = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', mkv: 'video/x-matroska',
};

const FONT_EXT = { ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2' };

/** Formats that are zip files underneath and can be browsed. */
const ARCHIVE_EXT = new Set([
  'zip', 'jar', 'war', 'ear', 'apk', 'aar', 'xpi', 'crx', 'vsix', 'nupkg', 'whl', 'egg', 'ipa', 'appx', 'msix',
  'docx', 'xlsx', 'pptx', 'docm', 'xlsm', 'pptm', 'odt', 'ods', 'odp', 'odg', 'epub', 'kmz', 'sketch', 'mcpack',
  'mcworld', 'mcaddon', 'mctemplate', 'mrpack', 'pk3', 'pk4', 'cbz', 'xd', 'usdz', 'sb3', '3mf', 'ora', 'kra',
]);

const MIME_EXTRA = {
  pdf: 'application/pdf', json: 'application/json', html: 'text/html', htm: 'text/html', css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript', xml: 'application/xml', txt: 'text/plain', md: 'text/markdown',
  csv: 'text/csv', zip: 'application/zip', wasm: 'application/wasm',
};

export function mimeType(path) {
  const ext = extname(path);
  return IMAGE_EXT[ext] || AUDIO_EXT[ext] || VIDEO_EXT[ext] || FONT_EXT[ext] || MIME_EXTRA[ext] ||
    (isTextName(path) ? 'text/plain' : 'application/octet-stream');
}

function isTextName(path) {
  const name = basename(path).toLowerCase();
  return TEXT_EXT.has(extname(path)) || TEXT_NAMES.has(name) || TEXT_NAMES.has(name.replace(/\.[^.]*$/, ''));
}

/** Kind from the file name alone. "unknown" means the content has to be sniffed. */
export function kindFromName(path) {
  const ext = extname(path);
  if (ext in IMAGE_EXT) return 'image';
  if (ext in AUDIO_EXT) return 'audio';
  if (ext in VIDEO_EXT) return 'video';
  if (ext in FONT_EXT) return 'font';
  if (ext === 'pdf') return 'pdf';
  if (ARCHIVE_EXT.has(ext)) return 'archive';
  if (isTextName(path)) return 'text';
  return 'unknown';
}

/** Detect a kind from the first bytes of a file. */
export function kindFromBytes(bytes) {
  const b = bytes;
  const starts = (...sig) => sig.every((v, i) => b[i] === v);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image';
  if (starts(0xff, 0xd8, 0xff)) return 'image';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image';
  if (starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image';
  if (starts(0x25, 0x50, 0x44, 0x46)) return 'pdf';
  if (starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06)) return 'archive';
  if (starts(0x49, 0x44, 0x33) || starts(0xff, 0xfb) || starts(0x4f, 0x67, 0x67, 0x53) || starts(0x66, 0x4c, 0x61, 0x43)) return 'audio';
  if (starts(0x77, 0x4f, 0x46, 0x46) || starts(0x77, 0x4f, 0x46, 0x32)) return 'font';
  return looksLikeText(bytes) ? 'text' : 'binary';
}

/** Heuristic: no NUL bytes, few control characters and valid UTF-8 (or a UTF-16 BOM). */
export function looksLikeText(bytes) {
  if (bytes.length === 0) return true;
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return true;
  let control = 0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 0) return false;
    if (c < 8 || (c > 13 && c < 32 && c !== 27)) control++;
  }
  if (control / bytes.length > 0.02) return false;
  try {
    // A multi-byte character may be cut at the end of the sample; ignore the last 3 bytes.
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, Math.max(0, bytes.length - 3)));
    return true;
  } catch {
    return false;
  }
}

export const KIND_LABELS = {
  text: 'Text', image: 'Image', audio: 'Audio', video: 'Video', pdf: 'PDF', font: 'Font',
  archive: 'Archive', binary: 'Binary', unknown: 'File', folder: 'Folder',
};

/** Hidden OS metadata that most people never want inside an archive. */
export function isSystemJunk(path) {
  const name = basename(path);
  return path.startsWith('__MACOSX/') || path.includes('/__MACOSX/') || name === '.DS_Store' ||
    name === 'Thumbs.db' || name === 'desktop.ini' || name.startsWith('._');
}
