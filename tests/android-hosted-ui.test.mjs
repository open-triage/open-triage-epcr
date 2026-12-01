import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { hostedUiMiddleware, verifyHostedUi } from '../scripts/android/hosted-ui-server.mjs';

test('the actual Android fixture asset server serves linked icons and fails preflight for missing assets', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'android-hosted-ui-'));
  let server;
  try {
    await mkdir(join(directory, 'icons'));
    await mkdir(join(directory, '_next/static'), { recursive: true });
    await writeFile(join(directory, 'index.html'), '<html><head><link rel="icon" href="/favicon.ico"><link rel="icon" href="/favicon.svg"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><script src="/_next/static/app.js"></script></head></html>');
    await writeFile(join(directory, 'sw.js'), 'const cache="open-triage-shell-v5-fixture";');
    await writeFile(join(directory, '_next/static/app.js'), '/* public fixture */');
    for (const asset of ['manifest.webmanifest', 'favicon.ico', 'favicon.svg', 'apple-touch-icon.png',
      'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png']) {
      await copyFile(new URL(`../apps/web/public/${asset}`, import.meta.url), join(directory, asset));
    }
    await verifyHostedUi(directory);
    const serve = hostedUiMiddleware(directory, () => 2);
    server = createServer((request, response) => serve(request, response, () => response.writeHead(404).end()));
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    assert.match(await (await fetch(origin)).text(), /data-synthetic-web-deployment="2"/);
    assert.match(await (await fetch(`${origin}/sw.js`)).text(), /open-triage-shell-v5-fixture2-/);
    for (const path of ['/api/reports', '/icons/unknown.png', '/private.svg']) assert.equal((await fetch(origin + path)).status, 404);
    assert.equal((await fetch(`${origin}/favicon.ico`, { method: 'POST' })).status, 404);
    // This is the CI failure: favicon.ico existed on disk but the fixture route returned 404.
    await rm(join(directory, 'favicon.ico'));
    await assert.rejects(verifyHostedUi(directory), /favicon\.ico: HTTP 404/);
    await copyFile(new URL('../apps/web/public/favicon.ico', import.meta.url), join(directory, 'favicon.ico'));
    await rm(join(directory, 'icons/icon-512.png'));
    await assert.rejects(verifyHostedUi(directory), /icon-512\.png: HTTP 404/);
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await rm(directory, { recursive: true, force: true });
  }
});
