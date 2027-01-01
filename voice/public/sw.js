// Keeps the app itself on the phone so it opens in airplane mode.
// The AI models are stored separately, by the RunAnywhere SDK.
// The three placeholders are filled in by vite.config.js.
const SHELL = __SHELL__;
const SHELL_CACHE = 'shell-__BUILD__';
const ENGINE_CACHE = 'engines-__SDK__';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name !== SHELL_CACHE && name !== ENGINE_CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith(request.mode === 'navigate' ? page(request) : file(event));
});

// Newest page when online, saved page when not.
async function page(request) {
  try {
    const response = await fetch(request);
    if (response.ok) return response;
  } catch { /* offline */ }
  return (await caches.match('/')) ?? Response.error();
}

async function file(event) {
  const { request } = event;
  // Some servers send "Vary: Origin", which would otherwise hide files saved during install.
  const saved = await caches.match(request, { ignoreSearch: true, ignoreVary: true });
  if (saved) return saved;
  const response = await fetch(request);
  if (response.status === 200 && new URL(request.url).pathname.startsWith('/assets/')) {
    // Save a copy in the background, so a slow save never holds up the page.
    const copy = response.clone();
    event.waitUntil(caches.open(ENGINE_CACHE).then((cache) => cache.put(request, copy)));
  }
  return response;
}
