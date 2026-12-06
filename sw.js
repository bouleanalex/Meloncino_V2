/* Generated asset list is versioned by the content of the complete app. */
importScripts('./offline-assets.js');
const base = new URL('./',self.location.href);
const CACHE_PREFIX = 'meloncino-assets:' + base.pathname + ':';
const CACHE_NAME = CACHE_PREFIX + OFFLINE_CACHE;
const allowed = new Set(OFFLINE_ASSETS.map(path=>new URL(path,base).href));
self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(OFFLINE_ASSETS.map(path=>new Request(new URL(path,base),{cache:'reload'})));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    for (const key of await caches.keys()) if (key.startsWith(CACHE_PREFIX)&&key!==CACHE_NAME) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch',event=>{
  if (event.request.method!=='GET') return;
  const url = new URL(event.request.url);
  if (url.origin!==base.origin) return;
  const navigation = event.request.mode==='navigate' && url.pathname.startsWith(base.pathname);
  const key = navigation ? new URL('./index.html',base).href : url.href;
  if (!navigation&&!allowed.has(key)) return;
  event.respondWith((async()=>{
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(key);
    if (cached) return cached;
    return fetch(event.request);
  })());
});
self.addEventListener('message',event=>{
  if (event.data?.type!=='OFFLINE_STATUS') return;
  event.waitUntil((async()=>{
    const cache = await caches.open(CACHE_NAME);
    const keys = new Set((await cache.keys()).map(request=>request.url));
    const ready = [...allowed].every(url=>keys.has(url));
    event.ports[0]?.postMessage({ready,version:OFFLINE_CACHE});
  })());
});
