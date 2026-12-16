// Tandem's service worker. It exists so the browser offers "Install app", and to
// show a clear page when the Tandem server cannot be reached. It caches nothing:
// everything Tandem shows is live, and a stale copy of a server's state would mislead.
const OFFLINE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tandem</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#14161a;color:#e8e8ea;text-align:center;padding:24px;box-sizing:border-box}
b{display:block;font-size:20px;margin-bottom:6px}button{margin-top:16px;font:inherit;padding:8px 18px;border-radius:999px;border:0;background:#FF7E3C;color:#111;cursor:pointer}</style>
<div><b>Tandem is out of reach</b>This device cannot reach the Tandem server right now. Check that you are on the same network (or VPN) as it.<br><button onclick="location.reload()">Try again</button></div>`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  // only page loads: API calls, terminals and files always go straight to the network
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
