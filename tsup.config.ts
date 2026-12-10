import { readFileSync, writeFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

/**
 * One build for both entries with code splitting, so the root entry and
 * `/core` share a chunk and therefore one PaymentError class (two builds
 * with `splitting: false` gave each entry its own copy, and `instanceof`
 * failed across them).
 *
 * esbuild's `banner` would put 'use client' on the shared chunk and on
 * `/core` too, which would stop server components from calling the core
 * helpers. So the directive is prepended to the React entry files only,
 * after the build. It goes on the first line without a newline, so the
 * source map line numbers stay valid.
 */
const CLIENT_ENTRY_FILES = ['dist/index.js', 'dist/index.mjs'];
const DIRECTIVE = "'use client';";

export default defineConfig({
  entry: { index: 'src/index.ts', core: 'src/core/index.ts' },
  format: ['cjs', 'esm'],
  dts: true,
  splitting: true,
  sourcemap: true,
  treeshake: false,
  clean: true,
  external: ['react', 'react-dom'],
  minify: false,
  async onSuccess() {
    for (const file of CLIENT_ENTRY_FILES) {
      const code = readFileSync(file, 'utf8');
      if (!code.startsWith(DIRECTIVE)) writeFileSync(file, DIRECTIVE + code);
    }
  },
});
