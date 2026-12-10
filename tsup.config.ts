import { defineConfig } from 'tsup';

const shared = {
  format: ['cjs', 'esm'] as const,
  dts: true,
  splitting: false,
  sourcemap: true,
  treeshake: false,
  external: ['react', 'react-dom'],
  minify: false,
};

export default defineConfig([
  {
    ...shared,
    // React entry: marked as a client module for Next.js App Router.
    entry: { index: 'src/index.ts' },
    clean: true,
    banner: { js: "'use client';" },
  },
  {
    ...shared,
    // Framework-agnostic entry: no 'use client', so server components can
    // import helpers like normalizePlans / hasRecurringSubscription directly.
    entry: { core: 'src/core/index.ts' },
    clean: false,
  },
]);
