# zipEditorJS

Open, browse, edit and export zip files entirely in the browser. Nothing is uploaded: every file stays on the user's device.

## Features

- **Any zip-based format:** `.zip`, `.jar`, `.apk`, `.docx`/`.xlsx`/`.pptx`, `.odt`, `.epub`, `.mrpack`, `.mcpack` and more.
- **File tree:** folders, sizes, filtering, multi-select, keyboard navigation, and drag and drop to move entries or add files and folders from your computer.
- **File operations:** new file, new folder, rename, duplicate, replace, delete, copy path, properties, and download of a file, a folder or a selection as its own zip.
- **Text and code editor:** line numbers, find and replace, auto-indent, word wrap. Encoding (UTF-8, UTF-16, BOM) and line endings (LF/CRLF) are kept as they were. Markdown, HTML and SVG have a preview.
- **Image editor** (PNG, JPEG, WebP):
  - Tools: brush with a pixel-perfect 1 px mode, eraser, colour picker, flood fill with tolerance, rectangle selection.
  - Copy, cut and paste.
  - Hue, saturation, lightness, brightness and contrast, plus grayscale and invert.
  - Flip, rotate, resize and crop.
  - Undo and redo.
- **Viewers:** GIF, SVG, ICO, BMP and AVIF images with pan and zoom, plus audio, video, PDF, fonts, nested archives (with "Extract here") and a hex viewer for anything else.
- **Export:** Deflate (level 1–9) or Store, an option to leave out `__MACOSX`/`.DS_Store`/`Thumbs.db`, and an archive comment. File dates and Unix permissions are kept.
- **Comfort:**
  - Tabs with unsaved-change tracking and a warning before you leave the page.
  - Light and dark themes that follow the system setting.
  - Works on phones and tablets.
  - Shortcuts for everything (press <kbd>?</kbd> to see them).

## Run it

There is no build step. Serve the folder with any static web server and open it:

```sh
npm start          # node scripts/serve.mjs 8080, then open http://127.0.0.1:8080/
```

Opening `index.html` straight from disk (`file://`) will not work, because browsers block ES modules there.

`index.html?url=https://example.com/archive.zip` opens a remote archive, as long as that server allows cross-origin requests.

## Embed it in your own page

```html
<link rel="stylesheet" href="zipEditor/styles/zip-editor.css">
<div id="editor" style="height: 600px"></div>

<script type="module">
  import { ZipEditor } from './zipEditor/src/zip-editor.js';

  const editor = new ZipEditor(document.getElementById('editor'), { theme: 'auto' });

  // Open a File, Blob, ArrayBuffer, Uint8Array or URL...
  await editor.open('/files/example.zip');
  // ...or start from scratch.
  // await editor.create('new.zip');

  editor.addEventListener('change', () => console.log('archive changed'));
  editor.addEventListener('export', (e) => console.log('exported', e.detail.filename));

  // Read the result back, for example to upload it to your server.
  const blob = await editor.toBlob({ applyOpenChanges: true, compression: 'DEFLATE', level: 6 });
</script>
```

| API | Description |
| --- | --- |
| `new ZipEditor(container, { theme, standalone })` | Mounts the editor. `theme` is `'auto'`, `'light'` or `'dark'`. `standalone: true` also manages `document.title` and warns before the page is closed. |
| `open(source, name?)` | Opens an archive from a `File`, `Blob`, `ArrayBuffer`, typed array or URL. |
| `create(name?)` | Starts an empty archive. |
| `close()` | Closes the current archive. |
| `toBlob(options?)` | Builds the zip. Options: `compression`, `level`, `excludeJunk`, `paths`, `applyOpenChanges`. |
| `exportZip(options?)` / `exportDialog()` | Downloads the zip, with or without the options dialog. |
| `addFiles([{ path, file }], folder?)` | Adds files programmatically. |
| `getArchive()` | Returns the underlying `Archive` model (`files`, `folders`, `getBlob`, `addFile`, `move`, `remove`, …). |
| `hasUnsavedChanges` | `true` if anything changed since the archive was opened or last exported. |
| `destroy()` | Removes the editor and its listeners. |

Events: `open`, `change`, `export`, `close`.

All styles are scoped under `.ze`, so the editor does not affect the rest of your page. [JSZip](https://stuk.github.io/jszip/) is bundled in `vendor/` and loaded on demand. If the page already defines `window.JSZip`, that copy is used instead.

## Project layout

```
index.html               stand-alone app
src/zip-editor.js        ZipEditor: layout, tabs, file operations, export
src/archive.js           Archive: in-memory zip model (lazy reads, moves, export)
src/file-types.js        file kind detection by name and content
src/ui/                  dialogs, toasts, context menus, file tree
src/viewers/             text, hex, media, PDF, font, archive and details viewers
src/image/               image editor, pan/zoom, pixel operations
styles/zip-editor.css    all styles (light and dark)
vendor/jszip.min.js      JSZip 3.10.2 (MIT or GPLv3)
tests/e2e.mjs            end-to-end test in headless Chromium
```

## Tests

```sh
npm install   # installs Playwright
npx playwright install chromium
npm test
```

The test opens a generated archive and works through the main features: text and image editing, find and replace, hex view, nested-archive extraction, rename, delete, drag and drop, filtering, export, and the dark and mobile layouts. It then checks the exported zip byte for byte. Set `SCREENSHOT_DIR=some/folder` to save screenshots along the way.

<p align="center">
	<img src="https://s.warze.org/paddingleft3.png" style="display: inline-block;"><a href="https://twitter.warze.org" style="text-decoration: none;"><img src="https://s.warze.org/x3.png" alt="Leonhard Tissen on X/Twitter" style="display: inline-block;"/></a><a href="https://youtube.warze.org" style="text-decoration: none;"><img src="https://s.warze.org/youtube3.png" alt="Leonhard Tissen on YouTube" style="display: inline-block;"/></a><a href="https://linkedin.warze.org" style="text-decoration: none;"><img src="https://s.warze.org/linkedin3.png" alt="Leonhard Tissen on LinkedIn" style="display: inline-block;"/></a><a href="https://github.warze.org" style="text-decoration: none;"><img src="https://s.warze.org/github3.png" alt="Leonhard Tissen on GitHub" style="display: inline-block;"/></a><a href="https://gitlab.warze.org" style="text-decoration: none;"><img src="https://s.warze.org/gitlab3.png" alt="Leonhard Tissen on GitLab" style="display: inline-block;"/></a><img src="https://s.warze.org/paddingright2.png">
</p>
