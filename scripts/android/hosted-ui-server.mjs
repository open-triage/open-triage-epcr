import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { verifyWebShell } from '../verify-web-shell.mjs';

const documents = new Set(['/', '/enroll/', '/review-call/', '/admin-preview/']);
const publicAssets = new Set(['/sw.js', '/manifest.webmanifest', '/favicon.ico', '/favicon.svg', '/apple-touch-icon.png',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png']);
const contentTypes = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** Use the same public asset server for fixture APIs and their pre-emulator check. */
export function hostedUiMiddleware(directory, deployment = () => 1) {
  return (request, response, next) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (request.method !== 'GET' || path.includes('..') || path.includes('%') ||
        !(documents.has(path) || publicAssets.has(path) || path.startsWith('/_next/static/'))) return next();
    const asset = documents.has(path) ? `${path}index.html` : path;
    void readFile(join(directory, asset)).then(bytes => {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Content-Type', contentTypes[extname(asset)] ?? 'application/octet-stream');
      if (asset.endsWith('.html')) bytes = bytes.toString().replace('<html', `<html data-synthetic-web-deployment="${deployment()}"`);
      if (asset === '/sw.js') bytes = bytes.toString().replace('open-triage-shell-v5-', `open-triage-shell-v5-fixture${deployment()}-`);
      response.end(bytes);
    }).catch(() => { response.writeHead(404).end(); });
  };
}

export async function verifyHostedUi(directory) {
  const serve = hostedUiMiddleware(directory);
  const server = createServer((request, response) => serve(request, response, () => response.writeHead(404).end()));
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await verifyWebShell(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
