// End-to-end test: drives the real app in headless Chromium.
// Run with: npm test   (needs the "playwright" package and a Chromium build)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { chromium } from 'playwright';
import { startServer } from '../scripts/serve.mjs';

const require = createRequire(import.meta.url);
const JSZip = require('../vendor/jszip.min.js');
const SHOTS = process.env.SCREENSHOT_DIR || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/** A solid-colour RGBA PNG built by hand, so the test needs no image library. */
function png(width, height, [r, g, b, a]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set([r, g, b, a], y * (width * 4 + 1) + 1 + x * 4);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function fixture() {
  const nested = new JSZip();
  nested.file('inner/hello.txt', 'hi from inside');
  nested.file('inner/data.json', '{"a":1}');
  const zip = new JSZip();
  zip.file('docs/readme.md', '# Hello\n\nSome **bold** text.\n');
  zip.file('docs/notes.txt', 'line one\r\nline two\r\n');
  zip.file('docs/old.txt', 'delete me');
  zip.file('img.png', png(32, 32, [255, 0, 0, 255]));
  zip.file('data.bin', Buffer.from([0, 1, 2, 3, 0, 255, 254, 0, 7]));
  zip.file('nested.zip', await nested.generateAsync({ type: 'nodebuffer' }));
  zip.file('__MACOSX/._img.png', 'junk');
  zip.file('Makefile', 'all:\n\techo hi\n');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', comment: 'fixture comment' });
}

const server = await startServer(0);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1360, height: 860 } });
// Force the plain download path instead of the native save dialog.
await context.addInitScript(() => { delete window.showSaveFilePicker; });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
page.on('console', (msg) => msg.type() === 'error' && errors.push(`console: ${msg.text()}`));

const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const row = (path) => page.locator(`.ze-row[data-path="${path}"]`);
const step = async (name, fn) => {
  process.stdout.write(`• ${name} … `);
  await fn();
  console.log('ok');
};

try {
  await page.goto(base);

  await step('welcome screen', async () => {
    await page.getByRole('heading', { name: 'Open, edit and build zip files' }).waitFor();
    await shot('01-welcome');
  });

  await step('open archive', async () => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Open zip…' }).click();
    await (await chooser).setFiles({ name: 'fixture.zip', mimeType: 'application/zip', buffer: await fixture() });
    await row('docs/').waitFor();
    assert.equal(await row('__MACOSX/').count(), 0, 'system folder hidden by default');
    assert.match(await page.locator('.ze-sidebar-footer').textContent(), /8 files/);
  });

  await step('edit and save a text file', async () => {
    await row('docs/').click();
    await row('docs/readme.md').click();
    const ta = page.locator('textarea.ze-code');
    await ta.waitFor();
    assert.equal(await ta.inputValue(), '# Hello\n\nSome **bold** text.\n');
    await ta.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('Added line.');
    await page.locator('.ze-tab.ze-dirty').waitFor();
    await page.keyboard.press('Control+s');
    await page.locator('.ze-tab.ze-dirty').waitFor({ state: 'detached' });
    const saved = await page.evaluate(() => window.zipEditor.archive.getText('docs/readme.md'));
    assert.equal(saved, '# Hello\n\nSome **bold** text.\nAdded line.');
    await page.getByRole('button', { name: 'Preview' }).click();
    await page.locator('.ze-markdown h1', { hasText: 'Hello' }).waitFor();
    await shot('02-markdown');
  });

  await step('CRLF line endings survive editing', async () => {
    await row('docs/notes.txt').click();
    const ta = page.locator('textarea.ze-code');
    await page.waitForFunction(() => document.querySelector('.ze-panel:not([hidden]) textarea.ze-code')?.value === 'line one\nline two\n');
    await page.locator('.ze-panel:not([hidden]) textarea.ze-code').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('three');
    await page.keyboard.press('Control+s');
    await page.locator('.ze-tab.ze-dirty').waitFor({ state: 'detached' });
    const saved = await page.evaluate(() => window.zipEditor.archive.getText('docs/notes.txt'));
    assert.equal(saved, 'line one\r\nline two\r\nthree');
    void ta;
  });

  await step('find and replace', async () => {
    await page.keyboard.press('Control+f');
    await page.locator('.ze-panel:not([hidden]) .ze-find-bar input[type=search]').fill('line');
    await page.locator('.ze-panel:not([hidden]) .ze-find-bar input[aria-label="Replace with"]').fill('row');
    await page.locator('.ze-panel:not([hidden]) .ze-find-bar').getByRole('button', { name: 'All' }).click();
    assert.equal(await page.locator('.ze-panel:not([hidden]) textarea.ze-code').inputValue(), 'row one\nrow two\nthree');
    await page.keyboard.press('Control+s');
  });

  await step('paint on an image and save it', async () => {
    await row('img.png').click();
    const vp = page.locator('.ze-panel:not([hidden]) .ze-viewport');
    await vp.waitFor();
    await page.waitForTimeout(100);
    const box = await vp.boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.evaluate(() => {
      const input = document.querySelector('.ze-swatch-primary input');
      input.value = '#0000ff';
      input.dispatchEvent(new Event('input'));
    });
    await page.mouse.move(cx - 40, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 40, cy, { steps: 8 });
    await page.mouse.up();
    await page.locator('.ze-tab.ze-dirty').waitFor();
    await shot('03-image-editor');
    await page.keyboard.press('Control+s');
    await page.locator('.ze-tab.ze-dirty').waitFor({ state: 'detached' });
    const centre = await page.evaluate(async () => {
      const blob = await window.zipEditor.archive.getBlob('img.png');
      const bmp = await createImageBitmap(blob);
      const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
      c.drawImage(bmp, 0, 0);
      return [...c.getImageData(16, 16, 1, 1).data];
    });
    assert.deepEqual(centre, [0, 0, 255, 255], 'centre pixel painted blue');
  });

  await step('flood fill and undo', async () => {
    await page.keyboard.press('g');
    const vp = page.locator('.ze-panel:not([hidden]) .ze-viewport');
    const box = await vp.boundingBox();
    await page.evaluate(() => {
      const input = document.querySelector('.ze-swatch-primary input');
      input.value = '#00ff00';
      input.dispatchEvent(new Event('input'));
    });
    // Click near the top-left corner of the image (still red).
    const stage = await page.locator('.ze-panel:not([hidden]) .ze-stage').boundingBox();
    await page.mouse.click(stage.x + 4, stage.y + 4);
    await page.locator('.ze-tab.ze-dirty').waitFor();
    await page.keyboard.press('Control+z');
    await page.locator('.ze-tab.ze-dirty').waitFor({ state: 'detached' });
    void box;
  });

  await step('binary file opens in details, then hex', async () => {
    await row('data.bin').click();
    await page.locator('.ze-details-card').waitFor();
    await page.getByRole('button', { name: 'View as hex' }).click();
    await page.locator('.ze-hex-rows', { hasText: '00000000  00 01 02 03 00 FF FE 00 07' }).waitFor();
  });

  await step('extensionless text file is detected', async () => {
    await row('Makefile').click();
    await page.waitForFunction(() => document.querySelector('.ze-panel:not([hidden]) textarea.ze-code')?.value.startsWith('all:'));
  });

  await step('extract a nested zip', async () => {
    await row('nested.zip').click();
    await page.getByRole('button', { name: 'Extract here' }).click();
    await row('nested/inner/hello.txt').waitFor();
    await shot('04-nested');
  });

  await step('rename with F2', async () => {
    await row('docs/').click(); // collapse
    await row('docs/').click(); // expand
    await row('docs/notes.txt').click();
    await row('docs/notes.txt').focus();
    await page.keyboard.press('F2');
    const input = page.locator('dialog[open] input');
    await input.fill('renamed.txt');
    await page.keyboard.press('Enter');
    await row('docs/renamed.txt').waitFor();
    // The open tab follows the rename.
    await page.locator('.ze-tab', { hasText: 'renamed.txt' }).waitFor();
  });

  await step('delete with the Delete key', async () => {
    await row('docs/old.txt').click();
    await page.keyboard.press('Escape');
    await row('docs/old.txt').focus();
    await page.keyboard.press('Delete');
    await page.locator('dialog[open]').getByRole('button', { name: 'Delete' }).click();
    await row('docs/old.txt').waitFor({ state: 'detached' });
  });

  await step('create a folder and a file', async () => {
    await row('docs/').click();
    await page.keyboard.press('Alt+Shift+N');
    await page.locator('dialog[open] input').fill('assets');
    await page.keyboard.press('Enter');
    await row('docs/assets/').waitFor();
    await page.keyboard.press('Alt+n');
    await page.locator('dialog[open] input').fill('hello.json');
    await page.keyboard.press('Enter');
    await row('docs/assets/hello.json').waitFor();
    await page.locator('.ze-panel:not([hidden]) textarea.ze-code').fill('{"ok": true}');
    await page.keyboard.press('Control+s');
  });

  await step('move a file by drag and drop', async () => {
    await row('img.png').dragTo(row('docs/assets/'));
    await row('docs/assets/img.png').waitFor();
  });

  await step('filter the tree', async () => {
    await page.locator('.ze-filter').fill('hello');
    await row('nested/inner/hello.txt').waitFor();
    assert.equal(await row('data.bin').count(), 0);
    await shot('05-filter');
    await page.locator('.ze-filter').fill('');
  });

  await step('export and verify the zip', async () => {
    await page.getByRole('button', { name: 'Export zip' }).click();
    const dialog = page.locator('dialog[open]');
    await dialog.waitFor();
    await dialog.getByRole('checkbox').check();
    await shot('06-export');
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), 'fixture.zip');
    const zip = await JSZip.loadAsync(await (await file.createReadStream()).toArray().then(Buffer.concat));
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort();
    assert.deepEqual(names, [
      'Makefile', 'data.bin', 'docs/assets/hello.json', 'docs/assets/img.png', 'docs/readme.md', 'docs/renamed.txt',
      'nested.zip', 'nested/inner/data.json', 'nested/inner/hello.txt',
    ]);
    assert.equal(await zip.file('docs/renamed.txt').async('string'), 'row one\r\nrow two\r\nthree');
    assert.equal(await zip.file('docs/assets/hello.json').async('string'), '{"ok": true}');
    assert.equal(zip.comment, 'fixture comment');
    const bin = await zip.file('data.bin').async('uint8array');
    assert.deepEqual([...bin], [0, 1, 2, 3, 0, 255, 254, 0, 7]);
    assert.equal(await page.locator('.ze-archive-name.ze-modified').count(), 0, 'archive marked saved after export');
  });

  await step('dark theme and narrow layout render', async () => {
    await page.getByRole('button', { name: /^Theme/ }).click();
    await page.getByRole('button', { name: /^Theme/ }).click();
    await row('docs/readme.md').click();
    await page.waitForTimeout(250);
    await shot('07-dark');
    await page.setViewportSize({ width: 420, height: 800 });
    await page.waitForTimeout(150);
    assert.ok((await page.locator('.ze-main').boundingBox()).width > 400, 'main pane fills a narrow screen');
    await shot('08-mobile');
    await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    await page.waitForTimeout(300);
    await shot('09-mobile-sidebar');
    await row('Makefile').click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.ze.ze-sidebar-open').count(), 0, 'opening a file closes the drawer');
    await page.setViewportSize({ width: 1360, height: 860 });
  });

  await step('new empty archive from dropped files', async () => {
    await page.evaluate(() => window.zipEditor.archive.markSaved());
    await page.evaluate(() => window.zipEditor.create('blank.zip', { confirmDiscard: false }));
    await page.locator('.ze-tree-empty').waitFor();
    await page.evaluate(() => window.zipEditor.addFiles([{ path: 'a/b.txt', file: new File(['x'], 'b.txt') }], ''));
    await row('a/b.txt').waitFor();
  });

  assert.deepEqual(errors, [], 'no console errors');
  console.log('\nAll end-to-end checks passed.');
} catch (err) {
  await shot('failure');
  console.error('\nFAILED:', err);
  if (errors.length) console.error('Console errors:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
