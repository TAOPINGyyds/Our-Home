"use strict";
/* 向量记忆核心纯函数：分块 / 显著度 / BM25 / 门槛校准 / 综合分 / 冷却 / 容量遗忘。
设计参数参考 Nuojiji 向量模式的公开分析结论，代码为本项目自写。 */
(function (root) {
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const FILLER = /^(嗯+|啊+|哦+|哈+|哈哈+|呵呵+|嘿嘿+|唔+|呃+|额+|好+|好的|行|ok|OK|嗯嗯|啊啊|哦哦|贴贴|抱抱|亲亲|摸摸|蹭蹭|🥺|😭|😂|❤️|♥|…|\.+|。+|！+|？+|~+|～+)$/i;

function isFillerMessage(m) {
if (!m || m.role === "system") return true; // 工具结果等系统行不进记忆
const t = String(m.text || "").trim();
if (!t) return true; // 纯图片/视频/贴图不进向量库
if (/^\[(贴图|表情|图片|视频|语音)\]$/.test(t)) return true;
if (FILLER.test(t.replace(/[\s，。！？~～…]+$/g, ""))) return true;
if (/^[\p{P}\p{S}\s]+$/u.test(t)) return true;
return false;
}

const EMOTION_WORDS = ["爱","喜欢","讨厌","害怕","难过","伤心","开心","高兴","幸福","想你","想念","生气","委屈","感动","哭","笑","疼","累","怕","慌","安心","温暖","孤独","寂寞","嫉妒","吃醋","心疼","抱歉","对不起","谢谢","重要","永远","一辈子","承诺","约定","纪念","生日","第一次","记得","别忘","梦","家","陪","等你","回来","离开","分开","和好","吵架","冷战"];
function salienceOf(text) {
const t = String(text || "");
let s = 0.25;
let emo = 0;
for (const w of EMOTION_WORDS) if (t.includes(w)) emo += 0.12;
s += Math.min(0.35, emo);
const nums = (t.match(/\d+(?:\.\d+)?/g) || []).length;
const eng = (t.match(/[A-Za-z]{2,}/g) || []).length;
s += Math.min(0.2, (nums + eng) * 0.05);
const punct = (t.match(/[？?！!]/g) || []).length;
s += Math.min(0.15, punct * 0.04);
s += Math.min(0.1, t.length / 2000);
return clamp(s, 0, 1);
}

function fmtStamp(ts) {
const d = new Date(ts);
const p = n => String(n).padStart(2, "0");
return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function sameDay(a, b) {
const x = new Date(a), y = new Date(b);
return x.getFullYear()===y.getFullYear() && x.getMonth()===y.getMonth() && x.getDate()===y.getDate();
}
function extractLabels(text, ts) {
const labels = new Set();
const d = new Date(ts);
labels.add(`${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日`);
for (const m of String(text).matchAll(/[A-Za-z][A-Za-z0-9_-]{1,}/g)) labels.add(m[0]);
for (const m of String(text).matchAll(/\d{1,4}(?:月\d{1,2}日|:\d{2}|岁|年|天|次|元|块)?/g)) labels.add(m[0]);
for (const w of EMOTION_WORDS) if (String(text).includes(w)) labels.add(w);
return [...labels].slice(0, 12);
}

/* 对话分块：以「轮」为单位。一轮 = 七道一条（连续多条合并）+ 幽一条回复
（多气泡合并为一条原文）；碎片可含连续多轮直到约 200 字，在轮边界切分，
不拆散一轮。单轮超长才在轮内切分并标注续。显著度按整块（整轮）计算。
opts: {nameMe,nameYou,sourceType,targetChars} */
function groupRounds(msgs) {
const rounds = [];
let cur = null;
const hasRole = (r, role) => r && r.some(m => m.role === role);
for (const m of msgs || []) {
if (!m || m.role === "system" || !String(m.text || "").trim()) continue;
if (m.role !== "me" && m.role !== "you") continue;
if (!cur) { cur = [m]; continue; }
// 七道新开口且上一轮已有幽的回复 → 新一轮；幽在完整一轮后主动开口 → 新一轮。
// 同一方连续消息（多气泡/连发）并入同一轮。
if ((m.role === "me" && hasRole(cur, "you")) ||
    (m.role === "you" && hasRole(cur, "you") && hasRole(cur, "me"))) {
rounds.push(cur); cur = [m];
} else cur.push(m);
}
if (cur) rounds.push(cur);
// 整轮都是填充语气才丢弃；轮内单条填充保留上下文
return rounds.filter(r => r.some(m => !isFillerMessage(m)));
}
const roundChars = r => r.reduce((a, m) => a + String(m.text || "").length + 4, 0);

/* 超长单轮在轮内切分：先按消息、再按句切，每段约 target 字，续段标注 */
function splitLongRound(round, target) {
const parts = [];
let cur = [], curChars = 0;
const pushPart = () => { if (cur.length) { parts.push(cur); cur = []; curChars = 0; } };
for (const m of round) {
const text = String(m.text || "").trim();
if (text.length <= target) {
if (cur.length && curChars + text.length + 4 > target) pushPart();
cur.push({...m, text}); curChars += text.length + 4;
continue;
}
// 单条消息本身超长：按句切，句子仍超长则硬切
const sentences = text.match(/[^。！？!?…\n]+[。！？!?…]*\n?/g) || [text];
let buf = "";
const flushBuf = () => {
while (buf) {
const space = target - curChars - 4;
if (space < 20) { pushPart(); continue; }
const take = buf.slice(0, space);
cur.push({...m, text: take, piece: true});
curChars += take.length + 4; buf = buf.slice(space);
if (buf) pushPart();
}
};
for (const sen of sentences) {
if (sen.length > target) {
flushBuf();
for (let i = 0; i < sen.length; i += target) {
if (cur.length) pushPart();
cur.push({...m, text: sen.slice(i, i + target), piece: true});
curChars = Math.min(target, sen.length - i) + 4;
if (curChars >= target) pushPart();
}
continue;
}
if (buf && buf.length + sen.length > target) flushBuf();
buf += sen;
}
flushBuf();
}
pushPart();
return parts.length ? parts : [round];
}

function chunkMessages(msgs, opts) {
opts = opts || {};
const target = opts.targetChars || 200;
const sourceType = opts.sourceType || "online";
const rounds = groupRounds(msgs);
const chunks = [];
let curRounds = [], curChars = 0;
const flush = () => {
if (!curRounds.length) return;
chunks.push(makeChunk(curRounds.flat(), opts, sourceType,
{roundCount: curRounds.length}));
curRounds = []; curChars = 0;
};
for (const round of rounds) {
const rc = roundChars(round);
if (rc > target) { // 单轮超长：轮内切分，续段标注
flush();
const parts = splitLongRound(round, target);
parts.forEach((part, i) => chunks.push(makeChunk(part, opts, sourceType,
{roundCount: 1, continued: i > 0, partIndex: i, partCount: parts.length})));
continue;
}
if (curRounds.length && curChars + rc > target) flush();
curRounds.push(round); curChars += rc;
}
flush();
return chunks;
}
function makeChunk(msgs, opts, sourceType, extra) {
extra = extra || {};
const nameMe = opts.nameMe || "七道", nameYou = opts.nameYou || "幽";
const lines = [];
if (extra.continued) lines.push("[续]");
let prev = null;
for (const m of msgs) {
if (prev && (m.ts - prev.ts > 30*60*1000 || !sameDay(m.ts, prev.ts)))
lines.push(`[${fmtStamp(m.ts)}]`);
const name = m.role === "me" ? nameMe : nameYou;
lines.push(`${name}${m.piece && extra.continued ? "（续）" : ""}：${String(m.text||"").trim()}`);
prev = m;
}
const text = lines.join("\n");
const labels = extractLabels(text, msgs[0].ts);
const msgIdStart = msgs[0].id, msgIdEnd = msgs[msgs.length-1].id;
const speakers = [...new Set(msgs.map(m => m.role))];
return {
chunkId: `${sourceType}:${msgIdStart}:${msgIdEnd}` +
(extra.partCount > 1 ? `:p${extra.partIndex + 1}` : "") +
(opts.idSalt ? ":" + opts.idSalt : ""),
sourceType, text,
embedText: (labels.length ? "关键词：" + labels.join("、") + "\n" : "") + text,
labels, msgIds: [...new Set(msgs.map(m => m.id))], msgIdStart, msgIdEnd,
tsStart: msgs[0].ts, tsEnd: msgs[msgs.length-1].ts,
salience: salienceOf(text),
roundBased: true, roundCount: extra.roundCount || 1,
speakers, continued: !!extra.continued,
};
}

/* ---------- 存量碎片迁移：相邻单方碎片合并为整轮 ----------
旧版按字数硬切，一轮来回常被拆成两张单方卡。迁移只处理未标记 roundBased、
未作废的 online 碎片；原文聊天记录不动。合并后向量清空待重算，
钉选取或、显著度取较高、想起次数相加。纯函数，失败由调用方回退。 */
function speakersOfChunkText(text, opts) {
opts = opts || {};
const nameMe = opts.nameMe || "七道", nameYou = opts.nameYou || "幽";
const found = new Set();
for (const line of String(text || "").split("\n")) {
if (line.startsWith(nameMe + "：") || line.startsWith(nameMe + "（续）：")) found.add("me");
else if (line.startsWith(nameYou + "：") || line.startsWith(nameYou + "（续）：")) found.add("you");
}
if (found.size) return [...found];
const generic = new Set();
for (const line of String(text || "").split("\n")) {
const m = line.match(/^([^：\n]{1,8})：/);
if (m && !line.startsWith("[")) generic.add(m[1]);
}
return [...generic].map((_, i) => "side" + i);
}
function mergeLegacyChunks(chunks, opts) {
opts = opts || {};
const maxChars = opts.maxMergeChars || 320;
const maxGap = opts.maxGapMs || 12 * 3600 * 1000;
const all = chunks || [];
const eligible = all.filter(c => c && !c.roundBased &&
c.validity !== "superseded" && (c.sourceType === "online" || !c.sourceType))
.sort((a, b) => (a.tsStart || 0) - (b.tsStart || 0));
const rest = all.filter(c => !eligible.includes(c));
if (!eligible.length) return {chunks: all, removedIds: [], added: [], changed: false};
// 子集去重：旧版重叠切分产生的碎片若被另一块完全包含，保留大块、合并元数据
const dropped = new Set();
for (const a of eligible) {
if (!a.msgIds || !a.msgIds.length) continue;
const host = eligible.find(b => b !== a && b.msgIds && b.msgIds.length > a.msgIds.length &&
a.msgIds.every(id => b.msgIds.includes(id)));
if (host) {
host.pinned = host.pinned || a.pinned;
host.salience = Math.max(host.salience || 0, a.salience || 0);
host.surfaceCount = Math.max(host.surfaceCount || 0, a.surfaceCount || 0);
dropped.add(a.chunkId);
}
}
const seq = eligible.filter(c => !dropped.has(c.chunkId));
const groups = [];
for (const c of seq) {
const g = groups[groups.length - 1];
const gSpeakers = g ? new Set(g.flatMap(x => speakersOfChunkText(x.text, opts))) : null;
const cSpeakers = speakersOfChunkText(c.text, opts);
const gChars = g ? g.reduce((a, x) => a + String(x.text || "").length, 0) : 0;
const disjoint = g && g.every(x => !(x.msgIds || []).some(id => (c.msgIds || []).includes(id)));
const gapOk = g && (c.tsStart || 0) - Math.max(...g.map(x => x.tsEnd || x.tsStart || 0)) <= maxGap;
const needMerge = g && (gSpeakers.size < 2 || cSpeakers.length < 2) &&
!(gSpeakers.size >= 2 && gChars >= 120);
if (g && disjoint && gapOk && needMerge &&
gChars + String(c.text || "").length <= maxChars) g.push(c);
else groups.push([c]);
}
const added = [], removedIds = [...dropped], kept = [];
for (const g of groups) {
if (g.length === 1) { kept.push(g[0]); continue; }
const seenLines = new Set(), lines = [];
for (const c of g) for (const line of String(c.text || "").split("\n")) {
if (!line.trim() || seenLines.has(line)) continue;
seenLines.add(line); lines.push(line);
}
const text = lines.join("\n");
const msgIds = [...new Set(g.flatMap(c => c.msgIds || []))];
const labels = extractLabels(text, g[0].tsStart || Date.now());
const merged = {
...g[0],
chunkId: `online:round:${msgIds[0] || g[0].chunkId}:${msgIds[msgIds.length - 1] || g[g.length-1].chunkId}:${msgIds.length}`,
text, labels,
embedText: (labels.length ? "关键词：" + labels.join("、") + "\n" : "") + text,
msgIds, msgIdStart: msgIds[0] || "", msgIdEnd: msgIds[msgIds.length - 1] || "",
tsStart: Math.min(...g.map(c => c.tsStart || Infinity)),
tsEnd: Math.max(...g.map(c => c.tsEnd || c.tsStart || 0)),
salience: Math.max(...g.map(c => c.salience || 0)),
pinned: g.some(c => c.pinned),
surfaceCount: g.reduce((a, c) => a + (c.surfaceCount || 0), 0),
lastSurfaced: Math.max(...g.map(c => c.lastSurfaced || 0)),
consolidated: g.every(c => c.consolidated),
createdAt: Math.min(...g.map(c => c.createdAt || Infinity)),
vec: "", dims: 0, model: "",
roundBased: true, roundCount: 1,
speakers: speakersOfChunkText(text, opts),
mergedFrom: g.map(c => c.chunkId),
};
added.push(merged);
removedIds.push(...g.map(c => c.chunkId));
}
return {chunks: [...rest, ...kept, ...added], removedIds, added,
changed: added.length > 0 || dropped.size > 0};
}

/* ---------- BM25（本地实现，中文二字片段分词） ---------- */
function tokenize(s) {
const t = String(s || "").toLowerCase();
const out = [];
for (const m of t.matchAll(/[a-z0-9]+/g)) out.push(m[0]);
const han = t.replace(/[^一-鿿]/g, "");
for (let i = 0; i < han.length - 1; i++) out.push(han.slice(i, i+2));
if (han.length === 1) out.push(han);
return out;
}
function bm25Scores(query, docs) {
const qTokens = [...new Set(tokenize(query))];
const docTokens = docs.map(d => tokenize(d));
const N = docs.length || 1;
const avgLen = docTokens.reduce((a,t)=>a+t.length,0) / N || 1;
const df = new Map();
for (const toks of docTokens) for (const t of new Set(toks)) df.set(t, (df.get(t)||0)+1);
const k1 = 1.5, b = 0.75;
return docTokens.map(toks => {
if (!toks.length ||!qTokens.length) return 0;
const tf = new Map();
for (const t of toks) tf.set(t, (tf.get(t)||0)+1);
let score = 0;
for (const q of qTokens) {
const f = tf.get(q) || 0; if (!f) continue;
const idf = Math.log(1 + (N - (df.get(q)||0) + 0.5) / ((df.get(q)||0) + 0.5));
score += idf * (f * (k1+1)) / (f + k1 * (1 - b + b * toks.length / avgLen));
}
return score;
});
}

/* ---------- 相似度门槛自动校准：中位数 + MAD ---------- */
function median(arr) {
const a = [...arr].sort((x,y)=>x-y), n = a.length;
if (!n) return 0;
return n % 2? a[(n-1)/2]: (a[n/2-1] + a[n/2]) / 2;
}
function calibrateGate(cosines) {
const prior = 0.4;
if (!cosines || cosines.length < 12)
return {gate: prior, sigma: 0.1, median: cosines && cosines.length? median(cosines): prior,
irrelevant: 0.25, calibrated: false, samples: (cosines||[]).length};
const med = median(cosines);
const mad = median(cosines.map(c => Math.abs(c - med)));
const sigma = Math.max(0.02, 1.4826 * mad);
const rawGate = clamp(med + 2.5 * sigma, 0.15, 0.85);
const w = Math.min(1, cosines.length / 60); // 样本越多越信校准值
const gate = rawGate * w + prior * (1 - w);
const irrelevant = (med + 0.5 * sigma) * w + 0.25 * (1 - w);
return {gate, sigma, median: med, irrelevant, calibrated: true, samples: cosines.length};
}

const PROBE_RE = /还记得|记不记得|上次|之前说过|以前说过|那次|当时|曾经|我说过|你说过/;
function properNames(query) {
const out = new Set();
for (const m of String(query||"").matchAll(/[A-Za-z][A-Za-z0-9_-]{1,}/g)) out.add(m[0].toLowerCase());
for (const m of String(query||"").matchAll(/「([^」]{2,12})」|"([^"]{2,12})"|《([^》]{2,12})》/g))
out.add((m[1]||m[2]||m[3]).toLowerCase());
return [...out];
}

/* 综合分：余弦过闸分 o 与 BM25 分 s 融合 + 专名/salience/pinned/新近度，冷却降权 */
function combinedScore(cand, ctx) {
const {cos, bm25, salience, pinned, tsEnd, lastSurfaced, id} = cand;
const {gate, sigma, irrelevant, query, now, recentInjected, cooldownEnabled, cooldownHours} = ctx;
let o = 0;
if (cos!= null && cos >= gate) o = Math.min(6, (cos - gate) / (sigma || 0.1) * 0.7);
let s = bm25 || 0;
const bm25Need = (cos!= null && cos < irrelevant)? 3.2: 2;
if (s < bm25Need) s = 0;
if (o <= 0 && s <= 0) return {score: 0, o, s, passed: false,
reason: cos == null? "BM25未过线": (cos < gate? "余弦未过门槛且BM25未过线": "未过线")};
let r = 0.7 * Math.max(o, s) + 0.3 * Math.min(o, s);
const names = properNames(query);
const textLow = String(cand.text || "").toLowerCase();
if (names.some(n => textLow.includes(n))) r += 0.6;
r += 0.5 * (salience || 0);
if (pinned) r += 1;
const days = Math.max(0, (now - (tsEnd || now)) / 86400000);
r += 0.6 * Math.exp(-days / 90);
let cooled = false;
const probe = PROBE_RE.test(query || "");
if (cooldownEnabled !== false && !probe &&!pinned) {
if ((recentInjected || []).includes(id)) { r *= 0.55; cooled = true;}
else if (lastSurfaced && now - lastSurfaced < (cooldownHours==null?2:cooldownHours)*3600*1000) { r *= 0.55; cooled = true;}
}
return {score: r, o, s, passed: true, cooled, reason: cooled? "冷却降权后入选": "入选"};
}

function cosineVec(a, b) {
let d = 0, na = 0, nb = 0;
const n = Math.min(a.length, b.length);
for (let i = 0; i < n; i++) { d += a[i]*b[i]; na += a[i]*a[i]; nb += b[i]*b[i];}
return d / (Math.sqrt(na*nb) || 1);
}
function normalizeVec(v) {
const norm = Math.sqrt(v.reduce((a,x)=>a+x*x,0)) || 1;
return v.map(x => x / norm);
}
function vecToB64(v) {
const f = new Float32Array(v);
const bytes = new Uint8Array(f.buffer);
let bin = "";
for (let i = 0; i < bytes.length; i += 8192)
bin += String.fromCharCode.apply(null, bytes.subarray(i, i+8192));
return btoa(bin);
}
function b64ToVec(b64) {
const bin = atob(b64);
const bytes = new Uint8Array(bin.length);
for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
return Array.from(new Float32Array(bytes.buffer));
}

/* 容量遗忘保留分 */
function retentionScore(chunk, now) {
if (chunk.pinned) return Infinity;
const days = Math.max(0, (now - (chunk.tsEnd || chunk.createdAt || now)) / 86400000);
let s = (chunk.salience || 0) + 0.15 * Math.min(chunk.surfaceCount || 0, 5)
+ 0.8 * Math.exp(-days / 180);
if (chunk.validity === "superseded") s -= 1000;
return s;
}
function planCapacityCleanup(chunks, now, limit, target) {
limit = limit || 3000; target = target || 2700;
if (chunks.length <= limit) return [];
const sorted = [...chunks].sort((a,b) => retentionScore(a, now) - retentionScore(b, now));
const remove = [];
for (const c of sorted) {
if (chunks.length - remove.length <= target) break;
if (c.pinned) continue;
remove.push(c.chunkId);
}
return remove;
}

function relativeTime(ts, now) {
const diff = now - ts, day = 86400000;
if (diff < 3600000) return "刚刚";
if (diff < day) return Math.max(1, Math.round(diff/3600000)) + "小时前";
if (diff < 2*day) return "昨天";
if (diff < 30*day) return Math.round(diff/day) + "天前";
if (diff < 365*day) return Math.round(diff/(30*day)) + "个月前";
return Math.round(diff/(365*day)) + "年前";
}
function periodOfDay(ts) {
const h = new Date(ts).getHours();
return h < 5? "深夜": h < 8? "清晨": h < 12? "上午": h < 14? "中午"
: h < 18? "下午": h < 22? "晚上": "夜里";
}
const SOURCE_LABEL = {online:"手机聊天", imported:"旧记忆", summary:"摘要",
tm:"线下相处", call:"通话", group:"群聊", diary:"日记", consolidation:"梦境卡片", nuojiji:"糯叽机导入"};
function formatInjection(selected, now) {
if (!selected.length) return "";
const sorted = [...selected].sort((a,b) => (a.tsStart||0) - (b.tsStart||0));
const head = "【旧记忆召回】下面是你隐约想起的过去片段，是真实发生过的旧对话，不是对方刚说的话，也不是当前话题。把它们当作自己的记忆，用自己的话自然重述，细节可以模糊，核心别记错；注意每段的日期，不要把不同日子的事混成一天，不要逐条复述或说“根据记忆”；与最近对话冲突时以最近对话为准。";
const parts = [];
let total = 0;
for (const c of sorted) {
const d = new Date(c.tsStart || c.tsEnd || now);
const week = "日一二三四五六"[d.getDay()];
const label = SOURCE_LABEL[c.sourceType] || c.sourceType || "聊天";
const whole = c.speakers && c.speakers.length >= 2 ? " · 完整来回" : "";
const part = `（${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日 周${week} ${periodOfDay(d.getTime())} · ${relativeTime(d.getTime(), now)} · ${label}${whole}）\n${String(c.text||"").slice(0,400)}`;
// 召回总量上限：别淹没最近对话原文
if (parts.length && total + part.length > 2400) break;
parts.push(part); total += part.length;
}
return head + "\n\n" + parts.join("\n\n");
}

/* 永久事实门槛：只收长期稳定信息。日常琐事（今晚吃了什么）、临时状态、
单次事件、与碎片重复的推理结论一律不收——碎片已记原文，主模型能自行推理，
事实层只留跨时间仍然成立、值得每轮提醒的硬信息。 */
const FACT_CATEGORIES = ["身份","关系","长期偏好","重要决定","禁忌","长期目标"];
const FACT_RULES = "永久事实只收长期稳定信息，类别限于：身份、关系、长期偏好、重要决定、禁忌、长期目标。"
+ "日常琐事一律不收（如今晚吃了什么、今天去了哪、刚买了什么）；临时状态不收（如现在累了、心情不好、正在做什么）；"
+ "单次事件不收（只发生过一次、过几天就不成立的事）；与记忆碎片原文重复、或只是把碎片内容换个说法推理一遍的结论不收——碎片已记原文，主模型能自行推理。"
+ "判断标准：这条信息三个月后还成立、还值得提醒吗？不确定就不收。宁缺毋滥，没有合格的就给空数组。";
const TRIVIA_TIME = /(今天|今晚|今早|今晨|昨晚|昨天|昨夜|刚才|刚刚|这会儿|现在|目前|此刻|一会儿|等下|等会儿|明天|明早|明晚|后天|本周|这周|这几天|最近几天)/;
const TRIVIA_ACT = /(吃了|喝了|点了|买了|去了|看了|玩了|睡了|醒了|洗了|做了|逛了|到了|回来了|出门|外卖|早餐|午餐|晚餐|夜宵|零食|奶茶|咖啡)/;
const TEMP_STATE = /(累了|困了|饿了|渴了|头疼|肚子疼|不舒服|心情不好|心情不错|开心|难过|生气|烦躁|焦虑|正在|在忙|没睡好|睡不着|刚醒|想睡|感冒|发烧)/;
const STABLE_MARK = /(喜欢|讨厌|不喜欢|偏好|习惯|一直|从来|总是|从不|过敏|忌口|不吃|不喝|禁忌|不要|不许|不能接受|决定|决心|目标|梦想|打算长期|生日|家人|父母|父亲|母亲|哥哥|弟弟|姐姐|妹妹|伴侣|恋人|朋友|职业|工作是|住在|老家|名字|称呼|信仰|显化|原则|底线|害怕|恐惧|向往|希望将来|以后想|长期)/;
function classifyFact(text) {
const t = String(text || "").trim();
if (!t) return {stable:false, trivial:true, reason:"空内容"};
const stable = STABLE_MARK.test(t);
if (TRIVIA_TIME.test(t) && TRIVIA_ACT.test(t) && !stable)
return {stable:false, trivial:true, reason:"日常琐事"};
if (TEMP_STATE.test(t) && !stable)
return {stable:false, trivial:true, reason:"临时状态"};
if (TRIVIA_ACT.test(t) && !stable && t.length <= 40)
return {stable:false, trivial:true, reason:"单次事件"};
if (TRIVIA_TIME.test(t) && !stable)
return {stable:false, trivial:true, reason:"时效性内容"};
return {stable, trivial:false, reason: stable ? "长期稳定" : "未见长期标记"};
}
/* 新事实入库门槛：类别必须在白名单内（模型给了类别时），且不得命中琐事规则。 */
function factGate(fact) {
const text = String((fact && (fact.text || fact.body)) || "").trim();
if (!text) return {ok:false, reason:"空内容"};
const cat = fact && fact.category ? String(fact.category).trim() : "";
if (cat && !FACT_CATEGORIES.includes(cat)) return {ok:false, reason:"类别不在长期白名单：" + cat};
const c = classifyFact(text);
if (c.trivial) return {ok:false, reason:c.reason};
return {ok:true, reason:c.reason};
}
function normFactText(t){ return String(t||"").replace(/[\s，。！？、；：,.!?;:""''「」『』（）()]/g,"").toLowerCase(); }
function factSimilarity(a, b) {
const x = normFactText(a), y = normFactText(b);
if (!x || !y) return 0;
if (x === y) return 1;
const grams = s => { const g = new Set(); for (let i=0;i<s.length-1;i++) g.add(s.slice(i,i+2)); return g; };
const gx = grams(x), gy = grams(y);
if (!gx.size || !gy.size) return 0;
let hit = 0; for (const g of gx) if (gy.has(g)) hit++;
return hit / Math.max(gx.size, gy.size);
}

/* v52：事实供稿排序与疑似冲突标记（只标记、不抑制、不删存量）。
   现有事实优先于导入事实，组内新者优先、同 ts 保持原序。
   冲突判定保守：两条仅差否定词（去掉否定后高度相似且长度接近）
   才标记，双方都带否定不标记，主语不同/互补偏好自然不标记。
   裁决走已有 superseded 机制。 */
const FACT_NEGATION = /(不愿意|不肯|不要|不许|不能|不可以|不会|不该|别|没|没有|拒绝|禁止)/g;
function rankFacts(facts, limit){
const list = (facts || []).filter(f => f && String(f.body || "").trim() && !f.superseded);
const isImported = f => f.importedFrom === "nuojiji" || f.origin === "nuojiji";
const ranked = list.map((f, i) => ({f, i})).sort((a, b) =>
(isImported(a.f) - isImported(b.f))
|| ((Number(b.f.ts) || 0) - (Number(a.f.ts) || 0)) || (a.i - b.i)).map(x => x.f);
const conflictIds = new Set();
const negCount = t => (String(t || "").match(FACT_NEGATION) || []).length;
for(let i = 0; i < ranked.length; i++) for(let j = i + 1; j < ranked.length; j++){
const a = ranked[i], b = ranked[j];
const na = negCount(a.body), nb = negCount(b.body);
if((na > 0) === (nb > 0)) continue;
const strip = t => String(t || "").replace(/不(愿意|可以|能够|应该)/g, "$1").replace(FACT_NEGATION, "");
if(Math.abs(normFactText(a.body).length - normFactText(b.body).length) > 8) continue;
if(normFactText(strip(a.body)).slice(0, 3) === normFactText(strip(b.body)).slice(0, 3)
&& factSimilarity(strip(a.body), strip(b.body)) >= 0.88){
conflictIds.add(a.id); conflictIds.add(b.id);
}
}
return {ranked: limit ? ranked.slice(0, limit) : ranked, conflictIds};
}

const api = {clamp, isFillerMessage, salienceOf, chunkMessages, groupRounds, speakersOfChunkText, mergeLegacyChunks, extractLabels,
tokenize, bm25Scores, median, calibrateGate, combinedScore, properNames,
PROBE_RE, cosineVec, normalizeVec, vecToB64, b64ToVec,
retentionScore, planCapacityCleanup, relativeTime, periodOfDay, formatInjection,
FACT_CATEGORIES, FACT_RULES, classifyFact, factGate, factSimilarity, rankFacts};
if (typeof module!== "undefined" && module.exports) module.exports = api;
root.MemCore = api;
})(typeof window!== "undefined"? window: globalThis);
