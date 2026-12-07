// Stand-alone app entry point used by index.html.
import { ZipEditor } from './zip-editor.js';

const editor = new ZipEditor(document.getElementById('app'), { standalone: true });
window.zipEditor = editor; // handy for debugging and for scripts embedding the page

// ?url=https://example.com/file.zip opens a remote archive (the server must allow CORS).
const params = new URLSearchParams(location.search);
const url = params.get('url');
if (url) {
  editor.open(url).catch((err) => editor.ui.alert({ title: 'Could not open the archive', message: err.message }));
}

// Installed as a PWA with a file handler: open files passed in by the operating system.
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async (params) => {
    const [handle] = params.files || [];
    if (handle) editor.openSafely(await handle.getFile());
  });
}
