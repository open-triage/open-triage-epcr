/// <reference lib="webworker" />

declare const self: ServiceWorkerGlobalScope;
declare const __OPEN_TRIAGE_BUILD_SHA__: string;

const cacheName = `open-triage-shell-v5-${__OPEN_TRIAGE_BUILD_SHA__}`;
const appRoot = new URL("./", self.registration.scope).toString();
const appShell = [
  appRoot,
  new URL("manifest.webmanifest", appRoot).toString(),
];

function isApprovedStaticRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.toString() === appRoot || url.toString() === appShell[1]) return true;
  return url.pathname.includes("/_next/static/") &&
    ["script", "style", "font", "image"].includes(request.destination);
}

/** A native/package fallback can return HTML with status 200 for a missing chunk. */
function usableShellResponse(url: string, response: Response): boolean {
  if (!response.ok) return false;
  const pathname = new URL(url).pathname;
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (pathname.endsWith(".js")) return type === "application/javascript" || type === "text/javascript";
  if (pathname.endsWith(".css")) return type === "text/css";
  if (isShellImage(url)) return Boolean(type?.startsWith("image/"));
  return true;
}

function isShellImage(url: string): boolean {
  return /\.(?:png|jpe?g|webp|svg|ico)$/.test(new URL(url).pathname);
}

async function cacheStaticShell(): Promise<void> {
  const cache = await caches.open(cacheName);
  const rootResponse = await fetch(appRoot);
  if (!rootResponse.ok) throw new Error("Application shell could not be cached");
  const html = await rootResponse.clone().text();
  const linkedAssets = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map(([, value]) => new URL(value!, appRoot).toString())
    .filter((value) => new URL(value).origin === self.location.origin);
  await cache.put(appRoot, rootResponse);
  await Promise.all([...new Set([...appShell.slice(1), ...linkedAssets])].map(async (url) => {
    try {
      const response = await fetch(url);
      if (!usableShellResponse(url, response)) throw new Error("Application shell asset unavailable");
      await cache.put(url, response);
    } catch (error) {
      // Older installed APKs cannot transport newly added public icon paths.
      // Decorations must not prevent the shared application from starting.
      if (!isShellImage(url)) throw error;
    }
  }));
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheStaticShell().then(() => self.skipWaiting()).catch(async (error) => {
    await caches.delete(cacheName);
    throw error;
  }));
});

async function cleanIdleShells(): Promise<void> {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const blocked = await Promise.all(clients.map(client => new Promise<boolean>(resolve => {
    const channel = new MessageChannel();
    const finish = (value: boolean) => { clearTimeout(timer); channel.port1.close(); resolve(value); };
    const timer = setTimeout(() => finish(true), 1500);
    channel.port1.onmessage = event => finish(event.data?.blocked !== false);
    client.postMessage({ type: "UI_UPDATE_STATUS" }, [channel.port2]);
  })));
  // A page without the new status listener may still be editing. Retain its assets.
  if (blocked.some(Boolean)) return;
  const keys = await caches.keys();
  await Promise.all(keys.filter(key => key.startsWith("open-triage-shell-") && key !== cacheName).slice(0, -1).map(key => caches.delete(key)));
}

self.addEventListener("activate", event => { event.waitUntil(self.clients.claim().then(cleanIdleShells)); });
self.addEventListener("message", event => {
  if (event.origin !== self.location.origin) return;
  if (event.data?.type === "UI_UPDATE_IDLE") event.waitUntil(cleanIdleShells());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const requestUrl = new URL(event.request.url);
  if (requestUrl.pathname.startsWith("/api/") || requestUrl.pathname.endsWith(".json")) return;

  event.respondWith(fetch(event.request).then((response) => {
    if (!usableShellResponse(event.request.url, response) && (isApprovedStaticRequest(event.request) || event.request.mode === "navigate")) throw new Error("Application shell unavailable");
    if (response.ok && isApprovedStaticRequest(event.request)) {
      // Clone before returning: the browser can consume the body while CacheStorage opens.
      const cachedResponse = response.clone();
      event.waitUntil(caches.open(cacheName).then((cache) => cache.put(event.request, cachedResponse)));
    }
    return response;
  }).catch(async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(event.request)) ??
      (isApprovedStaticRequest(event.request) && requestUrl.pathname.includes("/_next/static/") ? await caches.match(event.request) : undefined) ??
      (event.request.mode === "navigate" ? await cache.match(appRoot) : undefined) ?? Response.error();
  }));
});

export {};
