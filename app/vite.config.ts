import { defineConfig } from 'vite';

export default defineConfig({
    base: './', // works from any sub-path, e.g. https://<user>.github.io/<repo>/
    build: { target: 'es2022' }, // top-level await in main.ts
});
