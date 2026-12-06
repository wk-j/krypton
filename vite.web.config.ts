import { resolve } from 'node:path';

import { defineConfig } from 'vite';

const repoRoot = import.meta.dirname;

// Spec 410: the Harness Web page. One entry, fixed names: krypton-web serves
// `/assets/web.js`, `/assets/web.css` and `/assets/chunks/<name>` from the copy
// of `dist/web/` Krypton extracts from its embedded frontend before spawning
// the proxy. Debug builds load `src/web/main.tsx` from the Vite dev server instead.
export default defineConfig({
  publicDir: false,
  build: {
    target: 'esnext',
    outDir: resolve(repoRoot, 'dist/web'),
    emptyOutDir: true,
    minify: !process.env.TAURI_DEBUG ? 'esbuild' : false,
    sourcemap: !!process.env.TAURI_DEBUG,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      input: { web: resolve(repoRoot, 'src/web/main.tsx') },
      output: {
        entryFileNames: 'web.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: (asset) => (asset.names.some((name) => name.endsWith('.css')) ? 'web.css' : 'chunks/[name]-[hash][extname]'),
      },
    },
  },
});
