// Builds the webview React app into media/webview.js + media/webview.css.
// `npm run dev:webview` serves webview/dev.html, a browser harness with a mocked VS Code API.
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'webview',
  plugins: [react()],
  server: { fs: { allow: ['..'] } },
  build: {
    outDir: '../media',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 1600, // React + CodeMirror, loaded from disk by the webview
    cssCodeSplit: false, // emit media/webview.css; otherwise the IIFE injects a <style> tag that the CSP blocks
    rollupOptions: {
      input: fileURLToPath(new URL('webview/src/main.tsx', import.meta.url)),
      // A classic script with fixed names, so the extension can reference it from its own HTML.
      output: { format: 'iife', entryFileNames: 'webview.js', assetFileNames: 'webview[extname]', inlineDynamicImports: true },
    },
  },
});
