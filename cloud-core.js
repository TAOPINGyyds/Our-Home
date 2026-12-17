"use strict";
/* 云同步纯逻辑：设置脱敏、快照合并、Nuojiji 记忆导入解析。
   同步数据不含密钥与私藏正文；合并按 id 与更新时间，冲突保留较新。 */
(function (root) {

const SECRET_KEYS = ["gatewayKey","embedKey","ttsKey","videoKey","ombreToken","ombreHeaders"];
function sanitizeSettings(S) {
  const out = { ...(S || {}) };
  for (const k of SECRET_KEYS) out[k] = "";
  out.modelProfiles = (out.modelProfiles || []).map(p => ({ ...p, key: "" }));
  out.mcpServers = (out.mcpServers || []).map(s => ({ ...s, token: "", headers: "" }));
  delete out._savedAt;
  return out;
}
/* 合并云端设置到本机：云端非空值覆盖，密钥永远保留本机。 */
function mergeSettings(local, remote) {
  const out = { ...(local || {}) };
  if (!remote || typeof remote !== "object") return out;
  for (const [k, v] of Object.entries(remote)) {
    if (SECRET_KEYS.includes(k)) continue;
    if (v === "" || v == null) continue;
    if (k === "modelProfiles") {
      const localById = new Map((out.modelProfiles || []).map(p => [p.id, p]));
      out.modelProfiles = (v || []).map(p => ({ ...p, key: (localById.get(p.id) || {}).key || "" }));
      for (const p of out.modelProfiles) localById.delete(p.id);
      out.modelProfiles.push(...localById.values());
      continue;
    }
    if (k === "mcpServers") {
      const localByName = new Map((out.mcpServers || []).map(s => [s.name, s]));
      out.mcpServers = (v || []).map(s => { const l = localByName.get(s.name) || {};
        return { ...s, token: l.token || "", headers: l.headers || "" }; });
      continue;
    }
    out[k] = v;
  }
  return out;
}

const stamp = x => Number(x && (x.updatedAt || x.ts || x.createdAt)) || 0;
/* 按 id 合并两组记录，冲突保留较新；返回 {list, added, updated, conflicts} */
function mergeById(local, remote, idKey) {
  const key = idKey || "id";
  const map = new Map();
  for (const x of local || []) if (x && x[key] != null) map.set(String(x[key]), x);
  let added = 0, updated = 0, conflicts = 0;
  for (const x of remote || []) {
    if (!x || x[key] == null) continue;
    const id = String(x[key]), cur = map.get(id);
    if (!cur) { map.set(id, x); added++; continue; }
    if (JSON.stringify(cur) === JSON.stringify(x)) continue;
    conflicts++;
    if (stamp(x) >= stamp(cur)) { map.set(id, x); updated++; }
  }
  return { list: [...map.values()], added, updated, conflicts };
}
const COLLECTIONS = [
  ["messages","id"], ["memories","id"], ["diary","id"], ["chunks","chunkId"],
  ["dreamLogs","id"], ["activity","id"], ["reminders","id"],
  ["ombreLedger","hash"], ["ombreMirror","hash"], ["groupMessages","id"],
];
/* 合并整份快照（本机 + 云端），persona/memState 取较新。 */
function mergeSnapshot(local, remote) {
  const out = { ...(local || {}) };
  const stats = {};
  for (const [name, idKey] of COLLECTIONS) {
    const r = mergeById((local || {})[name], (remote || {})[name], idKey);
    out[name] = r.list; stats[name] = r;
  }
  for (const name of ["persona","memState"]) {
    const l = (local || {})[name], r = (remote || {})[name];
    out[name] = stamp(r) > stamp(l) ? r : (l || r || {});
  }
  out.settings = mergeSettings((local || {}).settings, (remote || {}).settings);
  return { data: out, stats };
}
function buildSnapshot(state) {
  const data = {};
  for (const [name] of COLLECTIONS) data[name] = state[name] || [];
  data.persona = state.persona || {};
  data.memState = state.memState || {};
  data.settings = sanitizeSettings(state.settings);
  return data;
}

/* ---------- Nuojiji 记忆导入 ----------
   依据 APK 静态分析：其记忆宫殿支持整角色记忆 JSON 导入导出（覆盖式），
   备份为明文 JSON（分表快照）。可识别的形态：
   - 碎片 factVectors / chunks：{text, salience, pinned, tsStart, validity}
   - 摘要 summaryEntries / summaries：{summary, date, importance, keywords}
   - 事实 userFacts / facts：{content, confidence, pinned}
   - 记忆本体 memory 文档内嵌 episodeSummary/userFacts/stance
   导入只取文本层，向量不搬（模型维度不可靠），导入后本机重算。 */
function textHash(t) {
  let h = 5381; const s = String(t || "");
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
function collectArrays(data) {
  const found = { chunks: [], summaries: [], facts: [] };
  const seen = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 6 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return; }
    for (const [k, v] of Object.entries(node)) {
      if (!Array.isArray(v)) { walk(v, depth + 1); continue; }
      if (/factVectors|chunks|vectorChunks/i.test(k)) found.chunks.push(...v);
      else if (/summaryEntries|summaries|summaryHistory/i.test(k)) found.summaries.push(...v);
      else if (/userFacts|facts/i.test(k)) found.facts.push(...v);
      else walk(v, depth + 1);
    }
  };
  walk(data, 0);
  return found;
}
function parseNuojiji(data, now) {
  const ts = now || Date.now();
  const { chunks, summaries, facts } = collectArrays(data);
  const outChunks = [], outCards = [], outFacts = [];
  const seenText = new Set();
  const pushChunk = (text, extra) => {
    const t = String(text || "").trim();
    if (t.length < 8) return;
    const h = textHash(t);
    if (seenText.has(h)) return;
    seenText.add(h);
    outChunks.push({ chunkId: "nuojiji-" + h, text: t, source: "Nuojiji 导入",
      ts: extra.ts || ts, salience: extra.salience, pinned: !!extra.pinned,
      validity: "active", consolidated: false, surfaceCount: 0, importedFrom: "nuojiji" });
  };
  for (const c of chunks) {
    if (!c || typeof c !== "object") continue;
    if (c.validity === "superseded") continue;
    pushChunk(c.text || c.content, {
      ts: Number(c.tsStart || c.createdAt || c.ts) || ts,
      salience: Math.min(1, Math.max(0.05, Number(c.salience) || 0.5)),
      pinned: c.pinned });
  }
  for (const s of summaries) {
    if (!s || typeof s !== "object") continue;
    const t = String(s.summary || s.content || s.text || "").trim();
    if (t.length < 8) continue;
    const h = textHash(t);
    if (seenText.has("card" + h)) continue;
    seenText.add("card" + h);
    const when = Date.parse(s.date || s.dateRange || "") || Number(s.createdAt) || ts;
    outCards.push({ id: "nuojiji-card-" + h, title: t.slice(0, 40), body: t,
      ts: when, source: "Nuojiji 导入", kind: "summary",
      importance: Number(s.importance) || 3, importedFrom: "nuojiji" });
    pushChunk(t, { ts: when, salience: 0.6, pinned: Number(s.importance) >= 5 });
  }
  for (const f of facts) {
    if (!f || typeof f !== "object") continue;
    const t = String(f.content || f.text || "").trim();
    if (t.length < 2) continue;
    const h = textHash(t);
    if (seenText.has("fact" + h)) continue;
    seenText.add("fact" + h);
    outFacts.push({ id: "nuojiji-fact-" + h, text: t, ts,
      confidence: Math.min(1, Math.max(0, Number(f.confidence) || 0.65)),
      pinned: !!f.pinned, source: "Nuojiji 导入", importedFrom: "nuojiji" });
  }
  return { chunks: outChunks, cards: outCards, facts: outFacts,
    total: outChunks.length + outCards.length + outFacts.length };
}

const api = { SECRET_KEYS, sanitizeSettings, mergeSettings, mergeById, mergeSnapshot,
  buildSnapshot, parseNuojiji, textHash, COLLECTIONS };
if (typeof module !== "undefined" && module.exports) module.exports = api;
root.CloudCore = api;
})(typeof window !== "undefined" ? window : globalThis);
