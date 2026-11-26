import { fileURLToPath } from 'node:url';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
export const outputRoot = fileURLToPath(new URL('../dist/', import.meta.url));
export const siteFiles = [
  'index.html',
  'style.css',
  'app.js',
  'data.js',
  'metadata.js',
  'issuer.js',
  'issuer-cbor.js',
  'favicon.svg',
  'terrain.webp',
];
