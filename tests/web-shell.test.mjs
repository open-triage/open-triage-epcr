import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { verifyWebShell } from "../scripts/verify-web-shell.mjs";

test("the HTTP shell check rejects MIME failures that prevent Android startup", async () => {
  let invalid;
  let missing;
  const paths = [];
  const server = createServer((request, response) => {
    const path = request.url;
    paths.push(path);
    if (path === missing) { response.writeHead(404).end(); return; }
    const type = path === invalid ? "application/octet-stream" : {
      "/": "text/html", "/sw.js": "application/javascript", "/manifest.webmanifest": "application/manifest+json",
      "/_next/static/app.js": "text/javascript", "/_next/static/app.css": "text/css",
      "/favicon.ico": "image/x-icon", "/favicon.svg": "image/svg+xml", "/apple-touch-icon.png": "image/png",
      "/icons/icon-192.png": "image/png", "/icons/icon-512.png": "image/png", "/icons/icon-maskable-512.png": "image/png",
    }[path];
    response.setHeader("Content-Type", type);
    response.end(path === "/" ? '<script src="/_next/static/app.js"></script><link href="/_next/static/app.css"><link rel="icon" href="/favicon.ico"><link rel="icon" href="/favicon.svg"><link rel="apple-touch-icon" href="/apple-touch-icon.png">'
      : path === "/manifest.webmanifest" ? JSON.stringify({ icons: ["icon-192.png", "icon-512.png", "icon-maskable-512.png"].map(name => ({ src: `icons/${name}` })) }) : 'fixture');
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await verifyWebShell(origin);
    const assets = ["/sw.js", "/manifest.webmanifest", "/_next/static/app.js", "/_next/static/app.css", "/favicon.ico", "/favicon.svg", "/apple-touch-icon.png",
      "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png"];
    assert.deepEqual(new Set(paths), new Set(["/", ...assets]));
    for (invalid of assets) {
      await assert.rejects(verifyWebShell(origin), /Invalid public UI resource.*application\/octet-stream/);
    }
    invalid = undefined;
    for (missing of assets) await assert.rejects(verifyWebShell(origin), /Invalid public UI resource.*HTTP 404/);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
