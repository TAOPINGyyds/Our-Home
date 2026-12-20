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
  // _savedAt 保留：合并时按新旧判断，避免旧云端快照盖回本机新设置
  return out;
}
/* 合并云端设置到本机：较新的一份为准（_savedAt），密钥永远保留本机。
   本机较新时云端只补空缺，旧快照不得盖回刚改的模型等设置；
   无时间戳的旧快照视为最旧。 */
function mergeSettings(local, remote) {
  const out = { ...(local || {}) };
  if (!remote || typeof remote !== "object") return out;
  // 自动写回开关按它自己的改动时间判新旧，不随整份设置时间戳走：
  // 别的入口一次无关保存刷新的 _savedAt，不能把刚打开的开关盖回关闭。
  const localAutoAt = Number(out._ombreAutoAt) || 0;
  const remoteAutoAt = Number(remote._ombreAutoAt) || 0;
  const keepLocalAuto = localAutoAt >= remoteAutoAt && typeof out.ombreAuto === "boolean";
  const localNewer = (Number(out._savedAt) || 0) > (Number(remote._savedAt) || 0);
  const isEmpty = v => v == null || v === "" || (Array.isArray(v) && !v.length);
  if (localNewer) {
    for (const [k, v] of Object.entries(remote)) {
      if (SECRET_KEYS.includes(k) || k === "_savedAt" || isEmpty(v)) continue;
      if (k === "modelProfiles") {
        const ids = new Set((out.modelProfiles || []).map(p => p.id));
        out.modelProfiles = [...(out.modelProfiles || []),
          ...(v || []).filter(p => !ids.has(p.id)).map(p => ({ ...p, key: "" }))];
        continue;
      }
      if (k === "mcpServers") {
        const names = new Set((out.mcpServers || []).map(x => x.name));
        out.mcpServers = [...(out.mcpServers || []),
          ...(v || []).filter(x => !names.has(x.name)).map(x => ({ ...x, token: "", headers: "" }))];
        continue;
      }
      if (isEmpty(out[k])) out[k] = v;
    }
    if (!keepLocalAuto && typeof remote.ombreAuto === "boolean") {
      out.ombreAuto = remote.ombreAuto; out._ombreAutoAt = remoteAutoAt;
    }
    return out;
  }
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
      // 本机独有的服务器不能被云端旧快照删掉（Ombre 条目被删会让联动与 MCP 打架）
      for (const s of out.mcpServers) localByName.delete(s.name);
      out.mcpServers.push(...localByName.values());
      continue;
    }
    out[k] = v;
  }
  if (keepLocalAuto) { out.ombreAuto = local.ombreAuto; out._ombreAutoAt = localAutoAt; }
  out._savedAt = Math.max(Number(local && local._savedAt) || 0, Number(remote._savedAt) || 0) || out._savedAt;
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
  ["ombreLedger","hash"], ["ombreMirror","hash"], ["ombreQueue","id"], ["groupMessages","id"],
];
/* 合并整份快照（本机 + 云端），persona/memState 取较新。 */
function mergeSnapshot(local, remote) {
  const out = { ...(local || {}) };
  const stats = {};
  for (const [name, idKey] of COLLECTIONS) {
    const r = mergeById((local || {})[name], (remote || {})[name], idKey);
    out[name] = r.list; stats[name] = r;
  }
  // Ombre ledger 同 hash 冲突按状态优先级：sent 不能被旧 dropped/skipped 盖掉。
  const priority = {sent: 4, "skipped-duplicate": 3, dropped: 2};
  const ledgerMap = new Map();
  for (const row of [...((local || {}).ombreLedger || []), ...((remote || {}).ombreLedger || [])]) {
    if (!row || row.hash == null) continue;
    const cur = ledgerMap.get(String(row.hash));
    if (!cur || (priority[row.status] || 0) > (priority[cur.status] || 0)
      || ((priority[row.status] || 0) === (priority[cur.status] || 0) && stamp(row) >= stamp(cur)))
      ledgerMap.set(String(row.hash), row);
  }
  out.ombreLedger = [...ledgerMap.values()];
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
依据真实导出形态（type: nuojiji-memory，memory 内嵌 summaryHistory /
userFacts / growthTrail / growthChapters / stance 等历史层），也兼容
旧备份形态（factVectors / summaryEntries / facts 数组）。
分层原则，避免旧材料污染当前状态：
- 已合并进大摘要的子摘要只进召回碎片；大摘要只进编年卡片；独立摘要两边都进。
- 导入碎片一律 consolidated:true（已在糯叽机固化过），不触发做梦重固化。
- episodic / 琐事事实不进永久事实层，改作带日期标注的历史碎片保存。
- 成长轨迹按原日期导入；立场/画像/阶段总结/工作记忆只作历史卡片与碎片，
正文标注历史状态，绝不覆盖当前 persona。各历史版本数组与 dreamLog 不导入。
- 全部确定性 ID + sourceKey，同一文件重复导入实际新增为 0。
向量不迁移（模型维度不可靠），导入后本机重算。 */
function textHash(t) {
let h = 5381; const s = String(t || "");
for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
return h.toString(36);
}
function parseImportTs(v) {
if (v == null || v === "") return 0;
if (typeof v === "number" && Number.isFinite(v)) {
if (v > 1e12) return Math.round(v);
if (v > 1e9) return Math.round(v * 1000);
return 0;
}
const t = Date.parse(String(v));
return Number.isFinite(t) && t > 0? t: 0;
}
function importDayLabel(ts) {
if (!ts) return "日期不详";
try {
return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai",
year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date(ts));
} catch (_) { return new Date(ts).toISOString().slice(0, 10);}
}
/* 长文本按段落/句子拆到约 max 字一段，拼接不丢正文。 */
function splitImportText(text, max) {
const limit = max || 400;
const t = String(text || "").trim();
if (t.length <= limit) return t? [t]: [];
const parts = [];
let buf = "";
const push = s => { if (s.trim()) parts.push(s.trim());};
for (const para of t.split(/\n+/)) {
const sentences = para.match(/[^。！？!?；;]+[。！？!?；;]?/g) || [para];
for (const s of sentences) {
if ((buf + s).length > limit && buf) { push(buf); buf = "";}
if (s.length > limit) {
if (buf) { push(buf); buf = "";}
for (let i = 0; i < s.length; i += limit) push(s.slice(i, i + limit));
} else buf += s;
}
if (buf) { push(buf); buf = "";}
}
if (buf) push(buf);
return parts;
}
function collectArrays(data) {
const found = { chunks: [], summaries: [], facts: [], growth: [], chapters: []};
const seen = new Set();
const walk = (node, depth) => {
if (!node || typeof node!== "object" || depth > 6 || seen.has(node)) return;
seen.add(node);
if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return;}
for (const [k, v] of Object.entries(node)) {
if (!Array.isArray(v)) { walk(v, depth + 1); continue;}
if (/factVectors|chunks|vectorChunks/i.test(k)) found.chunks.push(...v);
else if (/summaryEntries|summaries|summaryHistory/i.test(k)) found.summaries.push(...v);
else if (/growthTrail/i.test(k)) found.growth.push(...v);
else if (/growthChapters/i.test(k)) found.chapters.push(...v);
else if (/^(userFacts|facts)$/i.test(k)) found.facts.push(...v);
else walk(v, depth + 1);
}
};
walk(data, 0);
return found;
}
/* 找到内嵌记忆本体（含历史层字段的那个对象）。 */
function findMemoryDoc(data) {
if (!data || typeof data!== "object") return null;
if (data.memory && typeof data.memory === "object") return data.memory;
const keys = ["summaryHistory", "userFacts", "growthTrail", "stance", "episodeSummary"];
if (keys.some(k => k in data)) return data;
return null;
}
const IMPORT_SALIENCE = { 1: 0.35, 2: 0.45, 3: 0.55, 4: 0.65, 5: 0.75};
function parseNuojiji(data, now, opts) {
const tsNow = now || Date.now();
const classifyFact = opts && typeof opts.classifyFact === "function"? opts.classifyFact: null;
const { chunks, summaries, facts, growth, chapters} = collectArrays(data);
const doc = findMemoryDoc(data) || {};
const outChunks = [], outCards = [], outFacts = [], outGrowth = [];
const seenKey = new Set();
const stats = { summaryChunks: 0, summaryCards: 0, archivedFacts: 0,
historyCards: 0, historyChunks: 0, dateMissing: 0, futureDates: 0};
const clampTs = t => {
if (!t) { stats.dateMissing++; return 0;}
if (t > tsNow + 86400000) { stats.futureDates++; return tsNow;}
return t;
};
const pushChunk = (text, extra) => {
const t = String(text || "").trim();
if (t.length < 2 || seenKey.has(extra.sourceKey)) return false;
seenKey.add(extra.sourceKey);
outChunks.push({ chunkId: "nuojiji-chunk-" + textHash(extra.sourceKey + "|" + t),
text: t, source: "Nuojiji 导入", sourceKey: extra.sourceKey,
ts: extra.ts || 0, tsStart: extra.ts || 0, tsEnd: extra.ts || 0,
salience: extra.salience, pinned: false, importance: extra.importance || 3,
validity: "active", consolidated: true, surfaceCount: 0, importedFrom: "nuojiji"});
return true;
};
for (const c of chunks) {
if (!c || typeof c!== "object" || c.validity === "superseded") continue;
const t = String(c.text || c.content || "").trim();
if (t.length < 8) continue;
pushChunk(t, { sourceKey: "chunk:" + (c.id!= null? c.id: textHash(t)),
ts: clampTs(parseImportTs(c.tsStart || c.createdAt || c.ts)),
salience: Math.min(0.75, Math.max(0.05, Number(c.salience) || 0.5))});
}
let latestSummaryTs = 0;
for (const s of summaries) {
if (!s || typeof s!== "object") continue;
const t = String(s.summary || s.content || s.text || "").trim();
if (t.length < 8) continue;
const fromTs = parseImportTs(s.dateRange && s.dateRange.start);
const toTs = parseImportTs(s.dateRange && s.dateRange.end);
const when = clampTs(parseImportTs(s.date) || toTs || parseImportTs(s.createdAt));
if (when > latestSummaryTs) latestSummaryTs = when;
const importance = Math.min(5, Math.max(1, Number(s.importance) || 3));
const sourceKey = "summary:" + (s.id!= null? s.id: textHash(t));
const isBig =!!s.isBigSummary;
const isMergedChild =!!s.mergedIntoBigSummary;
if (!isBig) {
let addedSeg = false;
splitImportText(t, 400).forEach((seg, i) => {
if (pushChunk(seg, { sourceKey: i ? sourceKey + ":seg" + i : sourceKey,
ts: when, importance, salience: IMPORT_SALIENCE[importance]})) addedSeg = true;
});
if (addedSeg) stats.summaryChunks++;
}
if (isBig || !isMergedChild) {
const cardKey = sourceKey + ":card";
if (!seenKey.has(cardKey)) {
seenKey.add(cardKey);
outCards.push({ id: "nuojiji-card-" + textHash(sourceKey + "|" + t),
kind: "summary", subtype: isBig? "big-summary": "summary",
title: t.slice(0, 40), body: t, ts: when,
fromTs: fromTs ? Math.min(fromTs, tsNow) : undefined,
toTs: toTs ? Math.min(toTs, tsNow) : undefined,
source: "Nuojiji 导入", sourceKey, tags: ["Nuojiji 导入"],
importance, importedFrom: "nuojiji",
childSourceKeys: Array.isArray(s.childSummaryIds)
? s.childSummaryIds.map(id => "summary:" + id): undefined});
stats.summaryCards++;
}
}
}
const factRows = [];
for (const f of facts) {
if (!f || typeof f!== "object") continue;
const t = String(f.content || f.text || "").trim();
if (t.length < 2) continue;
const when = clampTs(parseImportTs(f.createdAt) || parseImportTs(f.originAt)
|| parseImportTs(f.dateStr));
const sourceKey = "fact:" + textHash(t);
if (seenKey.has(sourceKey)) continue;
seenKey.add(sourceKey);
const episodic = f.kind === "episodic";
const trivial = classifyFact?!!classifyFact(t).trivial: false;
factRows.push({ t, when, sourceKey, episodic, trivial,
confidence: Math.min(1, Math.max(0, Number(f.confidence) || 0.65)),
pinned:false});
}
/* 批次内去重胜出顺序：日期新、confidence 高者优先。 */
factRows.sort((a, b) => (b.when - a.when) || (b.confidence - a.confidence));
for (const f of factRows) {
if (f.episodic || f.trivial) {
const label = "（糯叽机时期记录 · " + importDayLabel(f.when) + "）";
if (pushChunk(label + f.t, { sourceKey: f.sourceKey + ":archived",
ts: f.when, salience: 0.35, importance: 2})) stats.archivedFacts++;
} else {
outFacts.push({ id: "nuojiji-fact-" + textHash(f.sourceKey + "|" + f.t),
text: f.t, ts: f.when, confidence: f.confidence, pinned: f.pinned,
source: "Nuojiji 导入", sourceKey: f.sourceKey, importedFrom: "nuojiji"});
}
}
for (const g of growth) {
if (!g || typeof g!== "object") continue;
const t = String(g.text || "").trim();
if (t.length < 2) continue;
const sourceKey = "growth:" + (g.id!= null? g.id: textHash(t));
if (seenKey.has(sourceKey)) continue;
seenKey.add(sourceKey);
const tag = g.type === "self"? "自我": g.type === "relational"? "关系": String(g.type || "成长");
outGrowth.push({ id: "nuojiji-growth-" + textHash(sourceKey + "|" + t),
kind: "growth", title: t.slice(0, 40), body: t,
ts: clampTs(parseImportTs(g.createdAt)), tags: [tag, "Nuojiji 导入"],
source: "Nuojiji 导入", sourceKey, importance: 3, importedFrom: "nuojiji"});
}
for (const ch of chapters) {
if (!ch || typeof ch!== "object") continue;
const title = String(ch.title || "").trim();
const summary = String(ch.summary || "").trim();
const body = [title, summary].filter(Boolean).join("\n");
if (body.length < 2) continue;
const sourceKey = "growth-chapter:" + (ch.id!= null? ch.id: textHash(body));
if (seenKey.has(sourceKey)) continue;
seenKey.add(sourceKey);
outGrowth.push({ id: "nuojiji-growth-" + textHash(sourceKey + "|" + body),
kind: "growth", subtype: "chapter", title: title || body.slice(0, 40), body,
ts: clampTs(parseImportTs(ch.createdAt)), tags: ["成长章节", "Nuojiji 导入"],
source: "Nuojiji 导入", sourceKey, importance: 3, importedFrom: "nuojiji"});
}
const historyLayers = [
["stance", "立场", doc.stance && doc.stance.text, doc.stance && doc.stance.updatedAt],
["selfStance", "自我立场", doc.selfStance && doc.selfStance.text, doc.selfStance && doc.selfStance.updatedAt],
["portrait", "画像", doc.portrait && doc.portrait.text, doc.portrait && doc.portrait.updatedAt],
["episodeSummary", "阶段总结", doc.episodeSummary,
latestSummaryTs || parseImportTs(data && data.exportDate)],
["workingMemory", "工作记忆", doc.workingMemory && doc.workingMemory.text,
doc.workingMemory && (doc.workingMemory.updatedAt || doc.workingMemory.materialTs)],
];
for (const [key, label, rawText, rawTs] of historyLayers) {
const t = String(rawText || "").trim();
if (t.length < 2) continue;
const when = clampTs(parseImportTs(rawTs));
const day = importDayLabel(when);
const prefix = "（糯叽机时期历史状态 · " + label + " · " + day + "）这是 " + day + " 前后的历史记录，不是现在的状态。\n";
const sourceKey = "history:" + key;
const cardKey = sourceKey + ":card";
if (!seenKey.has(cardKey)) {
seenKey.add(cardKey);
outCards.push({ id: "nuojiji-card-" + textHash(sourceKey + "|" + t),
kind: "summary", subtype: "history", title: "历史状态 · " + label,
body: prefix + t, ts: when, source: "Nuojiji 导入", sourceKey,
tags: ["Nuojiji 导入", "历史状态"], importance: 3, importedFrom: "nuojiji"});
stats.historyCards++;
}
splitImportText(t, 400).forEach((seg, i) => {
if (pushChunk(prefix + seg, { sourceKey: sourceKey + ":chunk:" + i,
ts: when, salience: 0.35, importance: 2})) stats.historyChunks++;
});
}
const batchId = "nuojiji-batch-" + textHash([...seenKey].sort().join("|"));
for (const list of [outChunks, outCards, outFacts, outGrowth])
for (const item of list) item.importBatchId = batchId;
return { chunks: outChunks, cards: outCards, facts: outFacts, growth: outGrowth,
batchId, stats,
meta: { characterName: data && data.character && data.character.name || "",
userName: data && data.user && data.user.name || "",
exportDate: data && data.exportDate || "",
summaryCount: data && data.summaryCount, factCount: data && data.factCount },
total: outChunks.length + outCards.length + outFacts.length + outGrowth.length};
}
function normImportText(t) {
return String(t || "").replace(/[\s，。！？、；：,.!?;:""''「」『』（）()·…—-]/g, "").toLowerCase();
}
/* 导入预检：对照现有碎片/记忆算出真正要写入的集合与互斥计数。
不写库；app 只负责确认、事务写入与反馈。factSimilarity 由 app 注入复用。 */
function planNuojijiImport(existingChunks, existingMemories, parsed, opts) {
const similarity = opts && typeof opts.factSimilarity === "function"? opts.factSimilarity: null;
const chunkIds = new Set((existingChunks || []).map(c => c.chunkId));
const chunkKeys = new Set((existingChunks || []).map(c => c.sourceKey).filter(Boolean));
const chunkTexts = new Set((existingChunks || []).map(c => normImportText(c.text)));
const memIds = new Set((existingMemories || []).map(m => m.id));
const memKeys = new Set((existingMemories || []).map(m => m.sourceKey).filter(Boolean));
const memBodies = new Set((existingMemories || []).map(m => normImportText(m.body)));
const counts = { addedChunks: 0, addedCards: 0, addedFacts: 0, addedGrowth: 0,
archivedFacts: 0, skippedDuplicates: 0, skippedNearDupFacts: 0};
const chunksToAdd = [];
for (const c of parsed.chunks || []) {
if (chunkIds.has(c.chunkId) || chunkKeys.has(c.sourceKey)
|| chunkTexts.has(normImportText(c.text))) { counts.skippedDuplicates++; continue;}
chunkIds.add(c.chunkId); chunkKeys.add(c.sourceKey);
chunkTexts.add(normImportText(c.text));
chunksToAdd.push(c); counts.addedChunks++;
if (String(c.sourceKey || "").endsWith(":archived")) counts.archivedFacts++;
}
const memoriesToAdd = [];
const acceptMemory = (m, bucket) => {
if (memIds.has(m.id) || memKeys.has(m.sourceKey)
|| memBodies.has(normImportText(m.body))) { counts.skippedDuplicates++; return false;}
memIds.add(m.id); memKeys.add(m.sourceKey);
memBodies.add(normImportText(m.body));
memoriesToAdd.push(m); counts[bucket]++;
return true;
};
for (const card of parsed.cards || []) acceptMemory(card, "addedCards");
const factPool = (existingMemories || [])
.filter(m => (m.kind || "imported") === "fact" &&!m.superseded)
.map(m => String(m.body || ""));
for (const f of parsed.facts || []) {
if (memIds.has(f.id) || memKeys.has(f.sourceKey)) { counts.skippedDuplicates++; continue; }
const nearDup = similarity
? factPool.some(body => similarity(body, f.text) >= 0.8)
: factPool.some(body => normImportText(body) === normImportText(f.text));
if (nearDup) { counts.skippedNearDupFacts++; continue;}
const m = { id: f.id, kind: "fact", origin: "nuojiji", timeless: true,
title: f.text.slice(0, 40), body: f.text, confidence: f.confidence,
pinned: f.pinned, tags: ["Nuojiji 导入"], ts: f.ts, importance: 4,
source: "Nuojiji 导入", sourceKey: f.sourceKey,
importedFrom: "nuojiji", importBatchId: f.importBatchId};
if (acceptMemory(m, "addedFacts")) factPool.push(f.text);
}
for (const g of parsed.growth || []) acceptMemory(g, "addedGrowth");
return { chunksToAdd, memoriesToAdd, counts, batchId: parsed.batchId};
}
/* 新记忆按 ts 倒序稳定合并；同 ts 时现有记录在前，保留其相对顺序。 */
function mergeImportedMemories(existing, additions) {
const tagged = [
...(existing || []).map((m, i) => ({ m, rank: 0, i})),
...(additions || []).map((m, i) => ({ m, rank: 1, i})),
];
tagged.sort((a, b) => ((Number(b.m.ts) || 0) - (Number(a.m.ts) || 0))
|| (a.rank - b.rank) || (a.i - b.i));
return tagged.map(x => x.m);
}
/* 每轮注入名额：现有记录优先，导入的历史记录只填剩余名额。 */
function prioritizeExisting(items, limit) {
const list = items || [];
const isImported = m => m && (m.importedFrom === "nuojiji" || m.origin === "nuojiji");
return [...list.filter(m =>!isImported(m)),...list.filter(isImported)]
.slice(0, limit);
}

const api = { SECRET_KEYS, sanitizeSettings, mergeSettings, mergeById, mergeSnapshot,
  buildSnapshot, parseNuojiji, planNuojijiImport, mergeImportedMemories,
  prioritizeExisting, splitImportText, textHash, COLLECTIONS };
if (typeof module !== "undefined" && module.exports) module.exports = api;
root.CloudCore = api;
})(typeof window !== "undefined" ? window : globalThis);
