/* =========================================================
   2026 Christmas Party — Service Worker
   策略：
   1) 頁面導航（開 App）：network-first — 永遠先跟 GitHub 要最新的 index.html
   2) 其他同源靜態檔（icon、manifest）：stale-while-revalidate
   3) 跨來源（Firebase / gstatic）完全不攔截
   => 之後改 GitHub 上的 index.html，手機下次打開就是新版，不用再改版號
   ========================================================= */

// 快取名稱：平常不用改。只有想強制清空所有舊快取時，才把 v1 改成 v2
const CACHE_NAME = 'christmas-party-v1';

// install 時要先放進快取的基本檔案
const PRECACHE_FILES = ['./', './index.html', './manifest.json', './icon.png'];

// 網路請求最長等多久（毫秒），超過就先用舊快取，避免白畫面
const NETWORK_TIMEOUT = 4000;


/* ---------- 安裝：預先快取 + 立刻接手 ---------- */
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const scope = self.registration.scope;

    // 逐一抓取；任何一個失敗都不影響安裝
    await Promise.allSettled(
      PRECACHE_FILES.map(async (path) => {
        const url = new URL(path, scope).href;
        try {
          const res = await fetch(new Request(url, { cache: 'no-store' }));
          if (res && res.ok) await cache.put(url, res);
        } catch (err) {
          // 離線或單一檔案失敗：略過
        }
      })
    );

    // 新的 service worker 馬上進入 waiting → activating
    await self.skipWaiting();
  })());
});


/* ---------- 啟用：清掉舊版快取 + 立刻控制所有頁面 ---------- */
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key !== CACHE_NAME)   // 不屬於目前版本的快取全部刪掉
        .map((key) => caches.delete(key))
    );

    // 讓已開啟的頁面馬上由這個 service worker 控制
    await self.clients.claim();
  })());
});


/* ---------- 攔截請求 ---------- */
self.addEventListener('fetch', (event) => {
  const req = event.request;
  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }

  // 只處理 GET
  if (req.method !== 'GET') return;

  // 只處理同源（Firebase、gstatic 等跨來源請求直接放行，不碰）
  if (url.origin !== self.location.origin) return;

  // 不要快取 service-worker.js 本身，否則瀏覽器檢查不到新版本
  if (url.pathname.endsWith('/service-worker.js')) return;

  // 1) 開頁面：network-first
  if (req.mode === 'navigate') {
    event.respondWith(handleNavigate(req));
    return;
  }

  // 2) 其他靜態檔：stale-while-revalidate
  event.respondWith(staleWhileRevalidate(req));
});


/* ---------- 頁面導航（network-first） ---------- */
async function handleNavigate(req) {
  const cache = await caches.open(CACHE_NAME);
  const scope = self.registration.scope;
  const indexUrl = new URL('./index.html', scope).href;
  const rootUrl = new URL('./', scope).href;

  const fromCache = async () =>
    (await cache.match(indexUrl)) ||
    (await cache.match(rootUrl)) ||
    null;

  try {
    // cache: 'no-store' → 連 GitHub Pages 的 HTTP 快取一起繞過，確保拿到最新 HTML
    const res = await withTimeout(
      fetch(new Request(req.url, { cache: 'no-store', redirect: 'follow' })),
      NETWORK_TIMEOUT
    );

    if (res && res.ok) {
      // 順手把最新版存進快取，離線時才有得用
      cache.put(indexUrl, res.clone()).catch(() => {});
      return res;
    }

    // 網路有回應但失敗（例如 404 / 5xx）→ 有快取就用快取
    const cached = await fromCache();
    return cached || res;

  } catch (err) {
    // 離線或超時 → 退回快取的 index.html
    const cached = await fromCache();
    if (cached) return cached;

    return new Response(
      '<!DOCTYPE html><meta charset="utf-8"><h2 style="font-family:sans-serif;padding:24px">目前離線，且沒有可用的快取版本，請連上網路後再開一次。</h2>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}


/* ---------- 其他靜態檔（stale-while-revalidate） ---------- */
async function staleWhileRevalidate(req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req);

  const network = fetch(req)
    .then((res) => {
      if (res && res.ok) {
        cache.put(req, res.clone()).catch(() => {});
      }
      return res;
    })
    .catch(() => null);

  // 有快取就先回，同時在背景更新；沒有快取就等網路
  return cached || (await network) || Response.error();
}


/* ---------- 工具：替 fetch 加上等待上限 ---------- */
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}


/* ---------- 讓 index.html 可以請它立刻接手 ---------- */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
