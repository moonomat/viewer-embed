import { defineConfig } from 'vite';

/**
 * The script-tag build: a single minified IIFE that registers
 * <moonomat-viewer> on load. Moonomat serves it as
 * https://moonomat.com/embed/v1.js (evergreen within the major version).
 *
 * Runs as a second pass after the ESM build, so `emptyOutDir: false`.
 */
export default defineConfig({
    build: {
        outDir: 'dist',
        emptyOutDir: false,
        lib: {
            entry: 'index.ts',
            name: 'MoonomatEmbed',
            formats: ['iife'],
            fileName: () => 'embed.js',
        },
        minify: 'esbuild',
        sourcemap: false,
        target: 'es2020',
    },
});
