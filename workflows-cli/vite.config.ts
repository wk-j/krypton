import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [{
    name: 'include-license',
    closeBundle(): void {
      copyFileSync(
        fileURLToPath(new URL('../LICENSE', import.meta.url)),
        fileURLToPath(new URL('./dist/LICENSE', import.meta.url)),
      );
    },
  }],
  build: {
    target: 'node22',
    minify: false,
    lib: {
      entry: fileURLToPath(new URL('./src/cli.ts', import.meta.url)),
      formats: ['es'],
      fileName: (): string => 'cli.mjs',
    },
    rollupOptions: {
      external: [/^node:/],
      output: { banner: '#!/usr/bin/env node' },
    },
  },
});
