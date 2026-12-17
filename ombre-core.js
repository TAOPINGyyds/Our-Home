"use strict";
/* Ombre 联动桥纯函数：候选生成 / 去重判断 / 哈希记账 / 备份解析 / 开放导出。
分工：Ombre 管精选长期（钉选、情感桶、脱水、衰减），本应用管原文现场
（逐字向量碎片、近期对话、成长轨迹、私藏）。原文碎片永不整块上传，
只有提炼卡、明确“记住”、情绪时刻、日记才成为写回候选。 */
(function (root) {

/* ---------- 哈希（cyrb53 双路，确定性，够做本地记账） ---------- */
function hashText(str) {
  const s = String(str || "");
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}
const normalizeText = s => String(s || "").toLowerCase().replace(/[\s，。！？、；：「」『』《》“”‘’·…—\-_=+*#>]+/g, "");

/* ---------- 文本重叠（中文二字片段 + 英数词） ---------- */
function tokenSet(s) {
  const t = String(s || "").toLowerCase();
  const out = new Set();
  for (const m of t.matchAll(/[a-z0-9]+/g)) out.add(m[0]);
  const han = t.replace(/[^一-鿿]/g, "");
  for (let i = 0; i < han.length - 1; i++) out.add(han.slice(i, i + 2));
  if (han.length === 1) out.add(han);
  return out;
}
function textOverlap(a, b) {
  const A = tokenSet(a), B = tokenSet(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const jaccard = inter / (A.size + B.size - inter);
  const containment = inter / Math.min(A.size, B.size);
  return Math.max(jaccard, containment * 0.9);
}
/* 近重复判断：规范化包含，或重叠度过线。existing 为字符串数组。 */
function findNearDuplicate(candidateText, existingTexts, threshold) {
  const th = threshold == null ? 0.62 : threshold;
  const cand = normalizeText(candidateText);
  let best = { dup: false, score: 0, matched: "" };
  for (const ex of existingTexts || []) {
    const e = normalizeText(ex);
    if (!e) continue;
    let score = textOverlap(candidateText, ex);
    if (cand.length >= 12 && e.length >= 12 && (e.includes(cand.slice(0, 60)) || cand.includes(e.slice(0, 60))))
      score = Math.max(score, 0.95);
    if (score > best.score) best = { dup: score >= th, score, matched: String(ex).slice(0, 80) };
  }
  return best;
}

/* ---------- 写回候选 ---------- */
const KIND_LABEL = { card: "提炼卡", explicit: "明确记住", diary: "日记", emotion: "情绪时刻" };
function makeCandidate(input) {
  const kind = input.kind || "card";
  const title = String(input.title || "").trim().slice(0, 60) || (KIND_LABEL[kind] || "记忆");
  const body = String(input.body || "").trim();
  if (!body) return null;
  const hash = hashText(kind + "\n" + title + "\n" + body);
  const sourceMark = `[来源:幽的新家·${KIND_LABEL[kind] || kind}·${hash.slice(0, 8)}]`;
  return {
    id: "obq:" + hash, hash, kind, title, body,
    tags: [...new Set([...(input.tags || []), "幽的新家"])],
    tool: kind === "diary" ? "grow" : "hold",
    content: title + "\n" + body + "\n" + sourceMark,
    sourceMark, source: input.source || "", ts: input.ts || Date.now(),
    attempts: 0, lastError: "",
  };
}
const REMEMBER_RE = /(?:请|要|千万|一定)?(?:记住|记下来|记一下|别忘了|别忘记|不要忘|别忘)/;
const PROBE_ONLY_RE = /还记得|记不记得|记得吗|记得不/;
function explicitCandidate(userText, opts) {
  opts = opts || {};
  const t = String(userText || "").trim();
  if (!t || !REMEMBER_RE.test(t)) return null;
  // 纯探查句（“你还记得吗”）不是指令；但“记住…，还记得吗”仍算指令
  const withoutProbe = t.replace(/你?还记得吗|记不记得|记得吗/g, "");
  if (!REMEMBER_RE.test(withoutProbe)) return null;
  if (PROBE_ONLY_RE.test(t) && t.length < 12) return null;
  let content = t
    .replace(/^.*?(?:记住|记下来|记一下|别忘了|别忘记|不要忘|别忘)[，,：:\s]*/, "")
    .replace(/[。！!]+$/, "").trim();
  if (content.length < 2) content = t;
  return makeCandidate({
    kind: "explicit",
    title: content.slice(0, 36),
    body: content,
    tags: ["明确记住"], source: "chat", ts: opts.ts,
  });
}
const STRONG_EMOTION = ["我爱你", "爱你", "想你", "想念", "哭", "难过", "委屈", "害怕", "生气", "吵架", "和好",
  "对不起", "承诺", "约定", "永远", "一辈子", "纪念日", "生日", "第一次", "分开", "离开", "嫉妒", "吃醋",
  "心疼", "感动", "幸福", "孤独", "寂寞", "安心", "别走", "等你", "回来"];
function emotionScore(text) {
  const t = String(text || "");
  let s = 0;
  for (const w of STRONG_EMOTION) if (t.includes(w)) s += 0.22;
  s += Math.min(0.2, (t.match(/[！!]/g) || []).length * 0.05);
  return Math.min(1, s);
}
function emotionCandidate(userText, replyText, opts) {
  opts = opts || {};
  const score = Math.max(emotionScore(userText), emotionScore(replyText) * 0.9);
  const threshold = opts.threshold == null ? 0.5 : opts.threshold;
  if (score < threshold) return null;
  const nameMe = opts.nameMe || "七道", nameYou = opts.nameYou || "幽";
  const excerpt = [
    userText ? nameMe + "：" + String(userText).trim().slice(0, 140) : "",
    replyText ? nameYou + "：" + String(replyText).trim().slice(0, 140) : "",
  ].filter(Boolean).join("\n");
  if (!excerpt) return null;
  return makeCandidate({
    kind: "emotion",
    title: "情绪时刻 · " + String(userText || replyText).trim().slice(0, 28),
    body: excerpt, tags: ["情绪时刻"], source: "chat", ts: opts.ts,
  });
}
function cardCandidate(mem, opts) {
  opts = opts || {};
  if (!mem || !String(mem.body || "").trim()) return null;
  return makeCandidate({
    kind: "card", title: mem.title || "记忆卡",
    body: String(mem.body).trim().slice(0, 1200),
    tags: mem.tags || [], source: mem.source || "dream", ts: opts.ts || mem.ts,
  });
}
function diaryCandidate(diary, opts) {
  opts = opts || {};
  if (!diary || !String(diary.body || "").trim()) return null;
  return makeCandidate({
    kind: "diary",
    title: (diary.kind === "letter" ? "信 · " : "日记 · ") + (diary.title || "无题"),
    body: String(diary.body).trim().slice(0, 4000),
    tags: [diary.kind === "letter" ? "信" : "日记"], source: "diary",
    ts: opts.ts || diary.ts,
  });
}
/* 记账：哈希已发送/已判定重复，就不再发 */
function ledgerStatus(hash, ledger) {
  const row = (ledger || []).find(r => r.hash === hash);
  return row ? row.status : "";
}

/* ---------- Ombre 备份解析（镜像只读） ---------- */
function parseFrontmatter(raw) {
  const m = String(raw || "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: String(raw || "") };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+)\s*:\s*(.*)$/);
    if (kv) meta[kv[1].toLowerCase()] = kv[2].trim();
  }
  return { meta, body: m[2] };
}
function parseTags(v) {
  if (Array.isArray(v)) return v.map(String).map(s => s.trim()).filter(Boolean);
  if (!v) return [];
  return String(v).replace(/^\[|\]$/g, "").split(/[,，]/)
    .map(s => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}
function mirrorItem(title, body, tags, sourceFile, ts) {
  const cleanBody = String(body || "").trim();
  const cleanTitle = String(title || "").trim() || cleanBody.slice(0, 36) || "无题";
  if (!cleanBody && !cleanTitle) return null;
  return {
    hash: hashText(cleanTitle + "\n" + cleanBody),
    title: cleanTitle.slice(0, 80),
    summary: cleanBody.replace(/\s+/g, " ").slice(0, 220),
    body: cleanBody.slice(0, 4000),
    tags: parseTags(tags), sourceFile: sourceFile || "",
    ts: ts || 0, readonly: true,
  };
}
function parseOmbreText(filename, text) {
  const name = String(filename || "");
  if (/\.json$/i.test(name) || /^\s*[[{]/.test(String(text || ""))) {
    try {
      const data = JSON.parse(text);
      const rows = Array.isArray(data) ? data
        : (data.memories || data.buckets || data.items || data.notes || [data]);
      const out = [];
      for (const r of rows) {
        if (!r || typeof r !== "object") continue;
        const item = mirrorItem(
          r.title || r.name || r.summary,
          r.body || r.content || r.text || r.memory || r.summary || "",
          r.tags || r.labels, name,
          Date.parse(r.ts || r.created_at || r.createdAt || r.date || "") || 0);
        if (item) out.push(item);
      }
      if (out.length) return out;
    } catch (_) { /* 落到纯文本解析 */ }
  }
  const { meta, body } = parseFrontmatter(text);
  const heading = body.match(/^#\s+(.+)$/m);
  const item = mirrorItem(
    meta.title || meta.name || (heading && heading[1]) || name.replace(/\.(md|markdown|txt)$/i, ""),
    body.replace(/^#\s+.+$/m, "").trim(),
    meta.tags || meta.labels, name,
    Date.parse(meta.date || meta.created || meta.ts || "") || 0);
  return item ? [item] : [];
}

/* ---------- 开放导出：JSON 全量 + Markdown 人读版（不含钥匙/私藏） ---------- */
const SECRET_KEYS = ["gatewayKey", "ttsKey", "videoKey", "embedKey", "ombreToken", "token", "vault", "vaultKey"];
function stripSecrets(obj) {
  if (Array.isArray(obj)) return obj.map(stripSecrets);
  if (obj && typeof obj === "object") {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (SECRET_KEYS.includes(k)) continue;
      out[k] = stripSecrets(v);
    }
    return out;
  }
  return obj;
}
function buildOpenExport(data, exportedAt) {
  const d = data || {};
  const memories = d.memories || [], chunks = d.chunks || [], diary = d.diary || [];
  const byKind = k => memories.filter(m => (m.kind || "imported") === k);
  const json = stripSecrets({
    app: "you-home", format: "open-memory-export", version: 2,
    exportedAt: exportedAt || new Date().toISOString(),
    note: "开放格式：任何工具都能读。不含钥匙，不含私藏正文。",
    messages: d.messages || [], memories, diary, chunks,
    dreamLogs: d.dreamLogs || [], persona: d.persona || {},
    memState: d.memState || {}, ombreLedger: d.ombreLedger || [],
    ombreMirror: d.ombreMirror || [], settings: d.settings || {},
  });
  const fmtDay = ts => ts ? new Date(ts).toISOString().slice(0, 16).replace("T", " ") : "";
  const lines = ["# 幽的记忆导出", "", "导出时间：" + json.exportedAt,
    "这是开放格式，数据随时能带走。不含钥匙，不含私藏正文。", ""];
  const section = (title, items, render) => {
    lines.push("## " + title + "（" + items.length + "）", "");
    if (!items.length) lines.push("（暂无）", "");
    for (const it of items) lines.push(...render(it), "");
  };
  section("记忆碎片（原文）", chunks, c => [
    "### " + (fmtDay(c.tsStart) || "碎片") + (c.pinned ? " · 置顶" : ""),
    String(c.text || "")]);
  section("记忆卡与编年", [...byKind("summary")], m => [
    "### " + (m.title || "摘要") + " · " + fmtDay(m.ts), String(m.body || "")]);
  section("事实与挂念", memories.filter(m => ["fact", "todo", "insight"].includes(m.kind || "")),
    m => ["### " + (m.title || "事实") + " · " + fmtDay(m.ts), String(m.body || "")]);
  section("成长轨迹", byKind("growth"), m => [
    "- " + fmtDay(m.ts) + " " + String(m.body || m.title || "")]);
  section("日记", diary, x => [
    "### " + (x.title || "无题") + " · " + fmtDay(x.ts), String(x.body || "")]);
  section("Ombre 镜像（只读副本）", d.ombreMirror || [], m => [
    "### " + (m.title || "镜像"), String(m.body || m.summary || "")]);
  return { json, markdown: lines.join("\n") };
}

/* ---------- MCP 配置与 Ombre 联动共用一份 ----------
   MCP 列表里的 Ombre 服务器和联动区的地址/令牌/连接类型/请求头
   是同一份配置的两个入口，任一处改、另一处跟着变，用户只配一次。
   source: "mcp"（刚改了 MCP 列表）/ "ombre"（刚改了联动区）/
           "load"（启动迁移：只有一份有值就补齐另一份；
                    两份都有且不一致，以 MCP 那份为准并报 conflict） */
function isOmbreServer(srv, ombreUrl) {
  if (!srv) return false;
  if (/ombre/i.test(srv.name || "")) return true;
  if (/ombre/i.test(srv.url || "")) return true;
  const u = String(ombreUrl || "").trim();
  return !!(u && String(srv.url || "").trim() === u);
}
function findOmbreEntry(settings) {
  const list = (settings && settings.mcpServers) || [];
  return list.find(s => isOmbreServer(s, settings.ombreUrl)) || null;
}
function syncOmbreConfig(settings, source) {
  const S = settings || {};
  if (!Array.isArray(S.mcpServers)) S.mcpServers = [];
  if (!Array.isArray(S.ombreTools)) S.ombreTools = [];
  let entry = findOmbreEntry(S);
  let changed = false, conflict = false;
  const set = (obj, k, v) => { if (obj[k] !== v) { obj[k] = v; changed = true; } };
  const fromEntry = () => { // MCP 列表 -> 联动区
    if (!entry) return;
    if (entry.url) set(S, "ombreUrl", String(entry.url).trim());
    if (entry.token) set(S, "ombreToken", entry.token);
    set(S, "ombreConnType", entry.connType || "httpStream");
    set(S, "ombreHeaders", entry.headers || "");
    if (entry.tools && entry.tools.length) set(S, "ombreTools", entry.tools);
    else if (S.ombreTools.length && entry.url === S.ombreUrl) set(entry, "tools", S.ombreTools);
  };
  const fromOmbre = () => { // 联动区 -> MCP 列表
    const url = String(S.ombreUrl || "").trim();
    if (!url) return;
    if (!entry) {
      entry = { name: "Ombre", url, token: S.ombreToken || "",
        connType: S.ombreConnType || "httpStream", headers: S.ombreHeaders || "",
        tools: S.ombreTools || [] };
      S.mcpServers.push(entry); changed = true; return;
    }
    set(entry, "url", url);
    if (S.ombreToken) set(entry, "token", S.ombreToken);
    set(entry, "connType", S.ombreConnType || "httpStream");
    set(entry, "headers", S.ombreHeaders || "");
    if (S.ombreTools.length) set(entry, "tools", S.ombreTools);
    else if (entry.tools && entry.tools.length) set(S, "ombreTools", entry.tools);
  };
  if (source === "mcp") fromEntry();
  else if (source === "ombre") fromOmbre();
  else { // load 迁移
    const hasOmbre = !!String(S.ombreUrl || "").trim();
    if (entry && hasOmbre) {
      const urlDiff = String(entry.url || "").trim() !== String(S.ombreUrl).trim();
      const tokenDiff = !!(entry.token && S.ombreToken && entry.token !== S.ombreToken);
      if (urlDiff || tokenDiff) conflict = true; // 以 MCP 那份为准
      fromEntry();
      if (!entry.token && S.ombreToken) set(entry, "token", S.ombreToken);
    } else if (entry) fromEntry();
    else if (hasOmbre) fromOmbre();
    if (S.writebackMcp && S.ombreUrl) set(S, "ombreAuto", true);
  }
  return { changed, conflict, entry: entry || null };
}

const api = {
  isOmbreServer, findOmbreEntry, syncOmbreConfig,
  hashText, normalizeText, tokenSet, textOverlap, findNearDuplicate,
  KIND_LABEL, makeCandidate, explicitCandidate, emotionScore, emotionCandidate,
  cardCandidate, diaryCandidate, ledgerStatus,
  parseFrontmatter, parseTags, parseOmbreText, stripSecrets, buildOpenExport,
};
if (typeof module !== "undefined" && module.exports) module.exports = api;
root.OmbreCore = api;
})(typeof window !== "undefined" ? window : globalThis);
