/* 离线打开界面、看本地记录。只缓存界面本身，不缓存任何聊天数据到云端。
   界面文件网络优先：有网就拿最新版，没网才用缓存，避免旧界面被缓存钉死。 */
const CACHE = "you-home-v29";
const SHELL = ["./", "index.html", "style.css", "app.js", "memory-core.js", "ombre-core.js", "chat-core.js", "action-core.js", "profile-core.js", "cloud-core.js", "keepalive-core.js", "group-core.js", "native-bridge.js", "manifest.webmanifest",
               "icons/icon-192.png", "icons/icon-512.png", "icon.svg"];

async function cacheShell() {
  const cache = await caches.open(CACHE);
  // 逐个抓、绕开 HTTP 缓存；某个文件不存在（如不同部署的图标）不拖垮整次安装。
  await Promise.allSettled(SHELL.map(async path => {
    const resp = await fetch(new Request(path, { cache: "reload" }));
    if (resp.ok) await cache.put(path, resp);
  }));
}

self.addEventListener("install", e => {
  e.waitUntil(cacheShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", e => {
  if (e.data && e.data.type === "SKIP_WAITING") self.skipWaiting();
});

function isShellRequest(request, url) {
  if (request.mode === "navigate") return true;
  return /\.(?:html|css|js|json|webmanifest)$/i.test(url.pathname) || url.pathname.endsWith("/");
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    // reload 绕开浏览器 HTTP 缓存，确保拿到刚发布的界面文件。
    const resp = await fetch(new Request(request, { cache: "reload" }));
    if (resp.ok) await cache.put(request, resp.clone()).catch(() => {});
    return resp;
  } catch (err) {
    const hit = await caches.match(request, { ignoreSearch: true });
    if (hit) return hit;
    if (request.mode === "navigate") {
      const index = await caches.match("index.html", { ignoreSearch: true });
      if (index) return index;
    }
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request, { ignoreSearch: true });
  const refresh = fetch(request).then(resp => {
    if (resp.ok) cache.put(request, resp.clone()).catch(() => {});
    return resp;
  });
  if (hit) {
    refresh.catch(() => {});
    return hit;
  }
  return refresh;
}

self.addEventListener("push", e => {
  // 推送不携带正文：只唤醒并提示，打开应用后消息自动进入聊天。
  e.waitUntil(self.registration.showNotification("我们的家", {
    body: "幽有话想说", icon: "icons/icon-192.png", badge: "icons/icon-192.png",
    tag: "our-home-proactive" }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({type: "window", includeUncontrolled: true}).then(list => {
    for (const c of list) if ("focus" in c) return c.focus();
    return clients.openWindow("./");
  }));
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;           // 聊天请求直接走网络
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;        // 网关/MCP/TTS 不拦截
  if (url.pathname.startsWith("/api/")) return;      // 小后端接口不缓存
  e.respondWith(isShellRequest(e.request, url) ? networkFirst(e.request) : cacheFirst(e.request));
});
