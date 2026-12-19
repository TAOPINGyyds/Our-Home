/* Our-Home 小后端（Cloudflare Workers，与静态站同一项目）。
   未绑定 KV、未设置密码时优雅降级：静态站照常，/api/status 如实报告状态。
   密钥全部来自 Cloudflare 环境变量/密钥，代码内不含任何真实密钥：
     HOME_PASSWORD      访问密码（设置后整站需登录）
     HOME_KV            KV 命名空间绑定（同步/推送/私藏存储）
     VAPID_PUBLIC_KEY   Web Push 公钥（base64url 未压缩点）
     VAPID_PRIVATE_KEY  Web Push 私钥（base64url，P-256 私钥标量）
     VAPID_SUBJECT      可选，mailto: 或站点地址
     VAULT_KEY          私藏服务端加密密钥（任意长字符串） */
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlDecode = s => {
  s = String(s).replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
};
const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), {
  status, headers: { "content-type": "application/json; charset=utf-8", ...extra } });

async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function signSession(env) {
  const exp = Date.now() + 30 * 24 * 3600 * 1000;
  const payload = b64url(enc.encode(JSON.stringify({ exp })));
  const key = await hmacKey(sessionSecret(env));
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return payload + "." + b64url(sig);
}
const sessionSecret = env => env.HOME_SESSION_SECRET || ("our-home:" + (env.HOME_PASSWORD || ""));
async function authed(req, env) {
  if (!env.HOME_PASSWORD) return true;
  const cookie = req.headers.get("cookie") || "";
  const m = cookie.match(/home_session=([^;]+)/);
  if (!m) return false;
  const [payload, sig] = m[1].split(".");
  if (!payload || !sig) return false;
  try {
    const key = await hmacKey(sessionSecret(env));
    const ok = await crypto.subtle.verify("HMAC", key, b64urlDecode(sig), enc.encode(payload));
    if (!ok) return false;
    const { exp } = JSON.parse(dec.decode(b64urlDecode(payload)));
    return exp > Date.now();
  } catch { return false; }
}
function constTimeEqual(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}
const kv = env => env.HOME_KV || null;
async function kvGet(env, key, dflt) {
  const v = await kv(env).get(key, "json").catch(() => null);
  return v == null ? dflt : v;
}
const kvPut = (env, key, val) => kv(env).put(key, JSON.stringify(val));

function loginPage(error) {
  return new Response(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>我们的家</title><style>
body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#f7f1e5;color:#3d3226;
font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
@media(prefers-color-scheme:dark){body{background:#211a13;color:#e8dcc8}}
.card{width:min(88vw,340px);padding:32px 28px;border:1px solid #d8c9ae;border-radius:20px;background:rgba(255,255,255,.35)}
h1{font-size:22px;font-weight:600;margin:0 0 6px}p{font-size:13px;opacity:.75;margin:0 0 20px}
input{width:100%;box-sizing:border-box;padding:12px 14px;border:1px solid #cbb894;
border-radius:12px;font-size:16px;background:transparent;color:inherit}
button{width:100%;margin-top:14px;padding:12px;border:0;border-radius:12px;background:#a96f4c;color:#fff;font-size:15px}
.err{color:#b0452f;font-size:13px;margin-top:10px}</style></head><body>
<form class="card" method="post" action="/api/login">
<h1>我们的家</h1><p>请输入访问密码</p>
<input type="password" name="password" autocomplete="current-password" autofocus required>
<button type="submit">进入</button>
${error ? `<div class="err">密码不正确，请重试</div>` : ""}
</form></body></html>`, { status: error ? 401 : 200,
    headers: { "content-type": "text/html; charset=utf-8" } });
}

/* 私藏服务端加密：VAULT_KEY 派生 AES-GCM 密钥，密文存 KV，正文永不返回。 */
async function vaultCryptoKey(env) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(env.VAULT_KEY));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt"]);
}
async function vaultEncrypt(env, text) {
  const key = await vaultCryptoKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(text));
  return { iv: b64url(iv), cipher: b64url(cipher) };
}

/* Web Push（无正文）：仅 VAPID 签名唤醒，通知文案由 service worker 显示，
   消息正文留在云端队列，打开应用后拉取。 */
async function vapidJwt(env, audience) {
  const header = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = b64url(enc.encode(JSON.stringify({
    aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: env.VAPID_SUBJECT || "mailto:home@example.com" })));
  const unsigned = header + "." + payload;
  const d = b64urlDecode(env.VAPID_PRIVATE_KEY);
  const pub = b64urlDecode(env.VAPID_PUBLIC_KEY); // 0x04 || x(32) || y(32)
  const jwk = { kty: "EC", crv: "P-256",
    x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), d: b64url(d) };
  const key = await crypto.subtle.importKey("jwk", jwk,
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(unsigned));
  return unsigned + "." + b64url(sig);
}
async function sendPush(env, sub) {
  const url = new URL(sub.endpoint);
  const jwt = await vapidJwt(env, url.origin);
  const resp = await fetch(sub.endpoint, { method: "POST", headers: {
    TTL: "86400", Urgency: "normal",
    Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}` } });
  return resp.status;
}
async function runProactive(env) {
  if (!kv(env)) return { skipped: "no-kv" };
  const plan = await kvGet(env, "push:plan", null);
  if (!plan || !plan.enabled) return { skipped: "disabled" };
  const queue = plan.queue || [];
  const now = Date.now();
  const due = queue.filter(q => !q.sentAt && (!q.at || q.at <= now));
  if (!due.length) return { skipped: "none-due" };
  const subs = await kvGet(env, "push:subs", []);
  let pushed = 0;
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && subs.length) {
    const alive = [];
    for (const sub of subs) {
      try {
        const status = await sendPush(env, sub);
        if (status === 404 || status === 410) continue; // 订阅失效，清理
        alive.push(sub); if (status < 300) pushed++;
      } catch { alive.push(sub); }
    }
    if (alive.length !== subs.length) await kvPut(env, "push:subs", alive);
  }
  for (const q of due) q.sentAt = now;
  plan.queue = queue.slice(-50);
  await kvPut(env, "push:plan", plan);
  return { due: due.length, pushed };
}


/* 链接读取：服务端抓取公开网页正文，供幽阅读讨论。
   只允许 http/https 公开地址，拒绝本机/内网/云元数据地址（SSRF 防护）；
   重定向逐跳复检；超时与大小均设上限；提取标题与正文纯文本返回。
   防爬站点（如小红书）可能抓不到，如实返回失败原因，前端会告知幽不要猜测。 */
const FETCH_UA = "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";
function isPrivateHost(hostname){
  const h = String(hostname||"").toLowerCase().replace(/^\[|\]$/g,"");
  if(!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") ||
     h.endsWith(".internal") || h.endsWith(".lan") || h.endsWith(".home")) return true;
  if(h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") && h.includes(":") ||
     h.startsWith("fd") && h.includes(":")) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if(m){
    const [a,b] = [Number(m[1]), Number(m[2])];
    if(a===0 || a===10 || a===127 || a>=224) return true;
    if(a===172 && b>=16 && b<=31) return true;
    if(a===192 && b===168) return true;
    if(a===169 && b===254) return true;      // 云元数据
    if(a===100 && b>=64 && b<=127) return true;
    if(a===192 && b===0) return true;
    if(a===198 && (b===18 || b===19)) return true;
  }
  return false;
}
function checkFetchUrl(raw){
  let u;
  try{ u = new URL(String(raw||"")); }catch(_){ return {error:"链接格式不正确"}; }
  if(u.protocol !== "http:" && u.protocol !== "https:") return {error:"仅支持 http/https 链接"};
  if(u.username || u.password) return {error:"链接不得包含账号密码"};
  if(isPrivateHost(u.hostname)) return {error:"不读取本机或内网地址"};
  return {url:u};
}
const decodeEntities = t => String(t||"")
  .replace(/&#x([0-9a-fA-F]+);/g, (_,h)=>String.fromCodePoint(parseInt(h,16)))
  .replace(/&#(\d+);/g, (_,d)=>String.fromCodePoint(Number(d)))
  .replace(/&nbsp;/gi," ").replace(/&quot;/gi,'"').replace(/&apos;/gi,"'")
  .replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&amp;/gi,"&");
function cleanText(t){
  return decodeEntities(t).replace(/[ \t\u3000]+/g," ")
    .replace(/\n[ \t]+/g,"\n").replace(/\n{3,}/g,"\n\n").trim();
}
function metaContent(html, keys){
  for(const key of keys){
    const re = new RegExp("<meta[^>]+(?:property|name)=[\"']" + key +
      "[\"'][^>]*content=[\"']([^\"']*)[\"']", "i");
    const m = html.match(re) || html.match(new RegExp(
      "<meta[^>]+content=[\"']([^\"']*)[\"'][^>]*(?:property|name)=[\"']" + key + "[\"']", "i"));
    if(m && m[1].trim()) return cleanText(m[1]);
  }
  return "";
}
/* 部分站点（如小红书）正文藏在页面脚本的 JSON 里，尝试捞标题与正文字段 */
function scriptJsonText(html){
  const pick = field => {
    const re = new RegExp('"' + field + '"\\s*:\\s*"((?:\\\\.|[^"\\\\]){8,})"');
    const m = html.match(re);
    if(!m) return "";
    try{ return cleanText(JSON.parse('"' + m[1] + '"')); }catch(_){ return ""; }
  };
  const desc = pick("desc") || pick("articleBody") || pick("content");
  const title = pick("title") || pick("headline");
  return {title, text:desc};
}
function extractHtmlText(html){
  const src = String(html||"");
  let title = metaContent(src, ["og:title","twitter:title"]);
  if(!title){ const m = src.match(/<title[^>]*>([\s\S]*?)<\/title>/i); if(m) title = cleanText(m[1]); }
  const desc = metaContent(src, ["og:description","description","twitter:description"]);
  const fromScript = scriptJsonText(src);
  let body = src
    .replace(/<script[\s\S]*?<\/script>/gi," ")
    .replace(/<style[\s\S]*?<\/style>/gi," ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi," ")
    .replace(/<svg[\s\S]*?<\/svg>/gi," ")
    .replace(/<!--[\s\S]*?-->/g," ")
    .replace(/<(nav|header|footer|aside|form)[\s\S]*?<\/\1>/gi," ");
  const article = body.match(/<article[\s\S]*?<\/article>/i) ||
                  body.match(/<main[\s\S]*?<\/main>/i);
  if(article && article[0].length > 400) body = article[0];
  body = body
    .replace(/<br\s*\/?>/gi,"\n")
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr|blockquote)>/gi,"\n")
    .replace(/<[^>]+>/g," ");
  let text = cleanText(body);
  // 正文太短时用脚本 JSON / 摘要兜底（防爬站常见）
  if(text.length < 120 && fromScript.text.length > text.length) text = fromScript.text;
  if(text.length < 40 && desc) text = desc;
  if(!title && fromScript.title) title = fromScript.title;
  return {title: title.slice(0,200), text: text.slice(0,12000),
    truncated: text.length > 12000};
}
async function fetchUrlText(rawUrl){
  let check = checkFetchUrl(rawUrl);
  if(check.error) return {ok:false, error:check.error};
  let url = check.url;
  const ctl = new AbortController();
  const timer = setTimeout(()=>ctl.abort(), 8000);
  try{
    for(let hop=0; hop<=5; hop++){
      const resp = await fetch(url.toString(), {signal:ctl.signal, redirect:"manual",
        headers:{"user-agent":FETCH_UA,
          "accept":"text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
          "accept-language":"zh-CN,zh;q=0.9,en;q=0.6"}});
      if(resp.status >= 300 && resp.status < 400){
        const loc = resp.headers.get("location");
        if(!loc) return {ok:false, error:"站点跳转异常（" + resp.status + "）"};
        check = checkFetchUrl(new URL(loc, url).toString());
        if(check.error) return {ok:false, error:check.error};
        url = check.url; continue;
      }
      if(!resp.ok) return {ok:false, error:"站点返回 " + resp.status + "，可能需要登录或拒绝抓取"};
      const ct = (resp.headers.get("content-type")||"").toLowerCase();
      if(ct && !/text\/html|text\/plain|application\/xhtml|application\/json/.test(ct))
        return {ok:false, error:"链接不是网页文本（" + ct.split(";")[0] + "）"};
      const reader = resp.body && resp.body.getReader ? resp.body.getReader() : null;
      let raw = "";
      if(reader){
        const dec2 = new TextDecoder(); let bytes = 0;
        while(true){
          const {done, value} = await reader.read(); if(done) break;
          bytes += value.length;
          raw += dec2.decode(value, {stream:true});
          if(bytes > 1500000){ try{ await reader.cancel(); }catch(_){} break; }
        }
        raw += dec2.decode();
      }else raw = await resp.text();
      const isHtml = /<html|<!doctype|<body|<title/i.test(raw.slice(0,2000));
      const out = isHtml ? extractHtmlText(raw)
        : {title:"", text:cleanText(raw).slice(0,12000), truncated:raw.length>12000};
      if(!out.text || out.text.length < 20)
        return {ok:false, error:"未抓到正文，站点可能需要登录或有防爬限制"};
      return {ok:true, url:url.toString(), title:out.title, text:out.text, truncated:out.truncated};
    }
    return {ok:false, error:"跳转次数过多"};
  }catch(e){
    return {ok:false, error: e && e.name === "AbortError" ? "读取超时" : "无法连接该站点"};
  }finally{ clearTimeout(timer); }
}

async function handleApi(req, env, url) {
  const path = url.pathname;
  if (path === "/api/status") {
    return json({ backend: true, passwordSet: !!env.HOME_PASSWORD,
      kvBound: !!kv(env), vapidSet: !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
      vaultKeySet: !!env.VAULT_KEY, authed: await authed(req, env) });
  }
  if (path === "/api/login" && req.method === "POST") {
    if (!env.HOME_PASSWORD) return json({ ok: true, note: "未设置密码" });
    let password = "";
    const ct = req.headers.get("content-type") || "";
    if (ct.includes("application/json")) password = (await req.json().catch(() => ({}))).password || "";
    else password = (await req.formData().catch(() => new FormData())).get("password") || "";
    if (!constTimeEqual(password, env.HOME_PASSWORD)) {
      return ct.includes("application/json") ? json({ ok: false, error: "密码不正确" }, 401) : loginPage(true);
    }
    const cookie = `home_session=${await signSession(env)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 24 * 3600}`;
    if (ct.includes("application/json")) return json({ ok: true }, 200, { "set-cookie": cookie });
    return new Response(null, { status: 303, headers: { Location: "/", "set-cookie": cookie } });
  }
  if (!(await authed(req, env))) return json({ ok: false, error: "未登录" }, 401);
  if (path === "/api/fetch-url" && req.method === "POST") {
    const { url: target } = await req.json().catch(() => ({}));
    if (!target) return json({ ok: false, error: "缺少链接" }, 400);
    return json(await fetchUrlText(target));
  }
  if (path === "/api/logout" && req.method === "POST") {
    return json({ ok: true }, 200,
      { "set-cookie": "home_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0" });
  }
  if (!kv(env)) return json({ ok: false, error: "云端存储未绑定（HOME_KV），同步与推送暂不可用" }, 503);

  if (path === "/api/sync" && req.method === "GET") {
    return json({ ok: true, snapshot: await kvGet(env, "sync:snapshot", null) });
  }
  if (path === "/api/sync" && req.method === "PUT") {
    const body = await req.json().catch(() => null);
    if (!body || typeof body.data !== "object") return json({ ok: false, error: "数据格式不正确" }, 400);
    const snapshot = { updatedAt: Date.now(), deviceId: String(body.deviceId || ""), data: body.data };
    await kvPut(env, "sync:snapshot", snapshot);
    return json({ ok: true, updatedAt: snapshot.updatedAt });
  }
  if (path === "/api/push/subscribe" && req.method === "POST") {
    const sub = await req.json().catch(() => null);
    if (!sub || !sub.endpoint) return json({ ok: false, error: "订阅格式不正确" }, 400);
    const subs = await kvGet(env, "push:subs", []);
    if (!subs.some(s => s.endpoint === sub.endpoint)) subs.push(sub);
    await kvPut(env, "push:subs", subs.slice(-10));
    return json({ ok: true, count: subs.length });
  }
  if (path === "/api/push/plan" && req.method === "PUT") {
    const plan = await req.json().catch(() => null);
    if (!plan || typeof plan !== "object") return json({ ok: false, error: "计划格式不正确" }, 400);
    const old = await kvGet(env, "push:plan", { queue: [] });
    const byId = new Map((old.queue || []).map(q => [q.id, q]));
    for (const q of plan.queue || []) if (!byId.has(q.id)) byId.set(q.id, q);
    plan.queue = [...byId.values()].slice(-50);
    await kvPut(env, "push:plan", plan);
    return json({ ok: true, queued: plan.queue.filter(q => !q.sentAt).length });
  }
  if (path === "/api/push/queue" && req.method === "GET") {
    const plan = await kvGet(env, "push:plan", { queue: [] });
    const ready = (plan.queue || []).filter(q => q.sentAt && !q.deliveredAt);
    return json({ ok: true, messages: ready });
  }
  if (path === "/api/push/queue/ack" && req.method === "POST") {
    const { ids } = await req.json().catch(() => ({ ids: [] }));
    const plan = await kvGet(env, "push:plan", { queue: [] });
    for (const q of plan.queue || []) if ((ids || []).includes(q.id)) q.deliveredAt = Date.now();
    await kvPut(env, "push:plan", plan);
    return json({ ok: true });
  }
  if (path === "/api/vault" && req.method === "GET") {
    const items = await kvGet(env, "vault:items", []);
    return json({ ok: true, count: items.length, serverKey: !!env.VAULT_KEY });
  }
  if (path === "/api/vault" && req.method === "POST") {
    if (!env.VAULT_KEY) return json({ ok: false, error: "服务端私藏密钥未设置（VAULT_KEY）" }, 503);
    const { text } = await req.json().catch(() => ({}));
    if (!text) return json({ ok: false, error: "内容为空" }, 400);
    const items = await kvGet(env, "vault:items", []);
    items.push({ id: crypto.randomUUID(), ts: Date.now(), ...(await vaultEncrypt(env, String(text))) });
    await kvPut(env, "vault:items", items);
    return json({ ok: true, count: items.length });
  }
  if (path === "/api/vault" && req.method === "DELETE") {
    if (req.headers.get("x-confirm-delete") !== "yes")
      return json({ ok: false, error: "删除需确认" }, 400);
    await kv(env).delete("vault:items");
    return json({ ok: true, count: 0 });
  }
  return json({ ok: false, error: "接口不存在" }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await handleApi(req, env, url); }
      catch (e) { return json({ ok: false, error: "服务端错误" }, 500); }
    }
    if (env.HOME_PASSWORD && !(await authed(req, env))) {
      if (req.mode === "navigate" || (req.headers.get("accept") || "").includes("text/html"))
        return loginPage(false);
      return new Response("未登录", { status: 401 });
    }
    if (env.ASSETS) return env.ASSETS.fetch(req);
    return new Response("静态资源未绑定", { status: 503 });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runProactive(env).catch(() => {}));
  },
};
export { runProactive, handleApi, fetchUrlText, extractHtmlText, checkFetchUrl, isPrivateHost };
