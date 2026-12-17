/* 离线打开界面、看本地记录。只缓存界面本身，不缓存任何聊天数据到云端。 */
const CACHE = "you-home-v8";
const SHELL = ["./", "index.html", "style.css", "app.js", "memory-core.js", "ombre-core.js", "chat-core.js", "manifest.webmanifest",
               "icons/icon-192.png", "icons/icon-512.png"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))));
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;           // 聊天请求直接走网络
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;        // 网关/MCP/TTS 不拦截
  e.respondWith(
    caches.match(e.request).then(hit => hit || fetch(e.request).then(resp => {
      const copy = resp.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return resp;
    }).catch(() => caches.match("index.html")))
  );
});
