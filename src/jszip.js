// Loads the vendored JSZip build once. A page that already includes JSZip
// (window.JSZip) is used as-is, so hosts can supply their own copy.

let loading = null;

export function loadJSZip() {
  if (globalThis.JSZip) return Promise.resolve(globalThis.JSZip);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('../vendor/jszip.min.js', import.meta.url).href;
      script.onload = () => (globalThis.JSZip ? resolve(globalThis.JSZip) : reject(new Error('JSZip failed to initialise')));
      script.onerror = () => {
        loading = null;
        reject(new Error('Could not load JSZip'));
      };
      document.head.append(script);
    });
  }
  return loading;
}
