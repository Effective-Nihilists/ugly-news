import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import {
  audioWorkletsPlugin,
  dataSourcePlugin,
  staticAssetsPlugin,
} from 'ugly-app/vite';

export default defineConfig({
  plugins: [
    dataSourcePlugin(),
    staticAssetsPlugin(),
    audioWorkletsPlugin(),
    // React Compiler: memoizes components and hooks at build time. Requires
    // React 19. Opt a component out with a 'use no memo' directive.
    react({ babel: { plugins: ['babel-plugin-react-compiler'] } }),
  ],
  root: 'client',
  base: process.env.VITE_CDN_BASE || '/',
  build: {
    outDir: '../dist/client',
    emptyOutDir: true,
  },
});
