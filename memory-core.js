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

/* 对话分块：累计约200字切块，块间尾部重叠≤2条约30字。
opts: {nameMe,nameYou,sourceType,targetChars} */
function chunkMessages(msgs, opts) {
opts = opts || {};
const target = opts.targetChars || 200;
const sourceType = opts.sourceType || "online";
const usable = (msgs || []).filter(m =>!isFillerMessage(m));
const chunks = [];
let cur = [], curChars = 0;
const flush = () => {
if (!cur.length) return;
chunks.push(makeChunk(cur, opts, sourceType));
// 尾部重叠：最后≤2条、合计约30字
const tail = [];
let tailChars = 0;
for (let i = cur.length - 1; i >= 0 && tail.length < 2; i--) {
const len = String(cur[i].text || "").length;
if (tail.length && tailChars + len > 60) break;
tail.unshift(cur[i]); tailChars += len;
if (tailChars >= 30) break;
}
cur = tail; curChars = tail.reduce((a,m)=>a+String(m.text||"").length,0);
};
for (const m of usable) {
const len = String(m.text || "").length;
if (cur.length && curChars + len > target && curChars >= 80) flush();
if (!cur.includes(m)) { cur.push(m); curChars += len;}
if (curChars >= target) flush();
}
// 收尾：只剩重叠尾巴时不重复成块
const last = chunks[chunks.length - 1];
if (cur.length &&!(last && cur.every(m => last.msgIds.includes(m.id)) && curChars < 80)) {
const c = makeChunk(cur, opts, sourceType);
if (!last || c.chunkId!== last.chunkId) chunks.push(c);
}
return chunks;
}
function makeChunk(msgs, opts, sourceType) {
const nameMe = opts.nameMe || "七道", nameYou = opts.nameYou || "幽";
const lines = [];
let prev = null;
for (const m of msgs) {
if (prev && (m.ts - prev.ts > 30*60*1000 ||!sameDay(m.ts, prev.ts)))
lines.push(`[${fmtStamp(m.ts)}]`);
lines.push(`${m.role === "me"? nameMe: nameYou}：${String(m.text||"").trim()}`);
prev = m;
}
const text = lines.join("\n");
const labels = extractLabels(text, msgs[0].ts);
const msgIdStart = msgs[0].id, msgIdEnd = msgs[msgs.length-1].id;
return {
chunkId: `${sourceType}:${msgIdStart}:${msgIdEnd}` + (opts.idSalt ? ":" + opts.idSalt : ""),
sourceType, text,
embedText: (labels.length? "关键词：" + labels.join("、") + "\n": "") + text,
labels, msgIds: msgs.map(m=>m.id), msgIdStart, msgIdEnd,
tsStart: msgs[0].ts, tsEnd: msgs[msgs.length-1].ts,
salience: salienceOf(text),
};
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
tm:"线下相处", call:"通话", group:"群聊", diary:"日记", consolidation:"梦境卡片"};
function formatInjection(selected, now) {
if (!selected.length) return "";
const sorted = [...selected].sort((a,b) => (a.tsStart||0) - (b.tsStart||0));
const head = "【依稀记起的片段】下面是你隐约想起的过去片段，是真实发生过的对话。把它们当作自己的记忆，用自己的话自然重述，细节可以模糊，核心别记错；注意每段的日期，不要把不同日子的事混成一天，也不要逐条复述或说“根据记忆”。";
const parts = sorted.map(c => {
const d = new Date(c.tsStart || c.tsEnd || now);
const week = "日一二三四五六"[d.getDay()];
const label = SOURCE_LABEL[c.sourceType] || c.sourceType || "聊天";
return `（${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日 周${week} ${periodOfDay(d.getTime())} · ${relativeTime(d.getTime(), now)} · ${label}）\n${String(c.text||"").slice(0,400)}`;
});
return head + "\n\n" + parts.join("\n\n");
}

const api = {clamp, isFillerMessage, salienceOf, chunkMessages, extractLabels,
tokenize, bm25Scores, median, calibrateGate, combinedScore, properNames,
PROBE_RE, cosineVec, normalizeVec, vecToB64, b64ToVec,
retentionScore, planCapacityCleanup, relativeTime, periodOfDay, formatInjection};
if (typeof module!== "undefined" && module.exports) module.exports = api;
root.MemCore = api;
})(typeof window!== "undefined"? window: globalThis);
