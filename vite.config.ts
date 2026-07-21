import { defineConfig } from 'vite';

/**
 * The npm (bundler) build: ESM, unminified — consumers' bundlers minify.
 * Types come from `tsc -p tsconfig.build.json`; the served IIFE build is
 * `vite.iife.config.ts`. `npm run build` runs all three.
 */
export default defineConfig({
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        lib: {
            entry: 'index.ts',
            formats: ['es'],
            fileName: () => 'index.js',
        },
        minify: false,
        sourcemap: true,
        target: 'es2020',
    },
});
