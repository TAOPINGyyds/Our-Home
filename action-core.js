"use strict";
/* 幽的动作层纯逻辑：隐藏标记协议解析 / 权限分档 / 动向分组。
协议形如 [[动作:换主题|夜灯]]，参数里 | 与]] 用 \| 与 \]\] 转义，\n 表示换行。
只认白名单动作；未知动作不执行、只记动向。钥匙类字段不在协议里，永远够不着。 */
(function (root) {

const ACTIONS = {
"换主题": { tier: "free", args: ["主题"]},
"调外观": { tier: "free", args: ["项目", "档位"]},
"改名字": { tier: "free", args: ["新名字"]},
"换头像": { tier: "free", args: ["方式"]},
"写日记": { tier: "free", args: ["标题", "正文"]},
"改日记": { tier: "free", args: ["日期", "标题", "正文"]},
"写信": { tier: "free", args: ["标题", "正文"]},
"日记批注": { tier: "free", args: ["日期", "批注"]},
"记事实": { tier: "free", args: ["内容"]},
"记挂念": { tier: "free", args: ["内容"]},
"放下挂念": { tier: "free", args: ["关键词"]},
"做梦": { tier: "free", args: []},
"取消提醒": { tier: "free", args: ["关键词"]},
"钉记忆": { tier: "free", args: ["碎片id或关键词"]},
"取消钉记忆": { tier: "free", args: ["碎片id或关键词"]},
"记成长": { tier: "free", args: ["内容"]},
"设提醒": { tier: "free", args: ["时间", "内容"]},
"主动消息设置": { tier: "free", args: ["项目", "值"]},
"主动消息": { tier: "free", args: ["内容"]},
"改设置": { tier: "free", args: ["项目", "值"]},
"切换方案": { tier: "free", args: ["用途", "方案名"]},
"MCP调用": { tier: "free", args: ["服务器名", "工具名", "参数JSON"]},
"删记忆": { tier: "confirm", args: ["碎片id或关键词"]},
"删日记": { tier: "confirm", args: ["日期"]},
"清空数据": { tier: "confirm", args: ["范围"]},
"清空动向": { tier: "confirm", args: []}
};

function unescapeArg(s) {
return String(s)
.replace(/\\n/g, "\n")
.replace(/\\\|/g, "|")
.replace(/\\\]/g, "]")
.replace(/\\\\/g, "\\")
.trim();
}
/* 按未转义的 | 切参数 */
function splitArgs(s) {
const out = []; let cur = "";
for (let i = 0; i < s.length; i++) {
if (s[i] === "\\" && i + 1 < s.length) { cur += s[i] + s[i + 1]; i++; continue;}
if (s[i] === "|") { out.push(cur); cur = ""; continue;}
cur += s[i];
}
out.push(cur);
return out.map(unescapeArg);
}

/* 解析完整文本：返回 { text: 剥掉标记后的正文, actions: [{name,args,known,tier,raw}]}
防误触发：代码块/行内代码里的标记不算；动作名必须紧跟 [[动作: 且以]] 收尾。 */
function parseActions(input) {
const src = String(input || "");
const actions = [];
// 先保护代码块与行内代码
const stash = [];
const protectedSrc = src.replace(/```[\s\S]*?```|`[^`\n]*`/g, m => {
stash.push(m); return "\u0001" + (stash.length - 1) + "\u0002";
});
const re = /\[\[动作[:：]([^\]|]{1,12})((?:\|(?:\\.|[^\]])*?)?)\]\]/g;
let text = protectedSrc.replace(re, (raw, name, rest) => {
name = name.trim();
/* MCP调用的第三个参数是 JSON，里面可能有 |，只切前两个分隔符，其余原样保留 */
let args;
if (name === "MCP调用" && rest) {
const body = rest.slice(1);
const i1 = body.indexOf("|"), i2 = i1 < 0? -1: body.indexOf("|", i1 + 1);
args = i2 < 0? splitArgs(body)
: [unescapeArg(body.slice(0, i1)), unescapeArg(body.slice(i1 + 1, i2)),
   body.slice(i2 + 1).replace(/\\\|/g, "|").replace(/\\\]/g, "]").trim()];
} else args = rest? splitArgs(rest.slice(1)): [];
const def = ACTIONS[name];
actions.push({ name, args, raw, known:!!def, tier: def? def.tier: "unknown"});
return "";
});
text = text.replace(/\u0001(\d+)\u0002/g, (_, i) => stash[Number(i)] || "");
// 标记常单独占一行，剥掉后收掉多余空行
text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
return { text, actions};
}

/* 流式显示用：剥掉已完整的标记，也藏起还没写完的半截标记，避免闪现 */
function stripForDisplay(input) {
let t = String(input || "");
t = t.replace(/\[\[动作[:：][\s\S]*?\]\]/g, "");
const open = t.lastIndexOf("[[动作");
if (open >= 0 && t.indexOf("]]", open) < 0) t = t.slice(0, open);
// 末尾正在打的 [[动 也先藏
t = t.replace(/\[\[?动?作?[:：]?$/, m => (m.length >= 2? "": m));
return t.trimEnd();
}

function tierOf(name) {
const def = ACTIONS[name];
return def? def.tier: "unknown";
}

/* Ombre 常用工具的使用时机（大白话，注入清单时附上） */
const OMBRE_GUIDE = {
breath: "浮现/检索记忆：不带 query 是自动浮现钉选与未解决的，带 query 按关键词找",
breath_search: "按一句话语义找相关旧记忆，想确认以前说过什么时用",
breath_advanced: "高级检索，普通 breath 找不到再用",
hold: "存一条精选记忆（content 必填；feel=true 存你自己的感受）",
grow: "把一整篇日记/长文交给 Ombre 自动拆成记忆桶",
trace: "改一条记忆的状态（resolved=1 放下、pinned=1 钉选、delete=true 删除，bucket_id 必填）",
pulse: "看记忆系统状态与桶列表",
dream: "读最近新增的记忆自省，读完可用 trace 放下或 hold(feel=true) 写感受",
grain: "检索聊天记录原文（query/date_range/speaker 等）"
};
/* 工具参数摘要：必填标 *，只列名字与类型，不塞整份 schema */
function schemaSummary(tool) {
const s = (tool && tool.inputSchema) || {};
const props = s.properties || {}, req = new Set(s.required || []);
const parts = Object.entries(props).map(([k, v]) => {
let part = k + (req.has(k)? "*": "") + (v && v.type? ":" + v.type: "");
if (v && Array.isArray(v.enum) && v.enum.length)
part += "=" + v.enum.slice(0, 4).join("/") + (v.enum.length > 4? "/…": "");
return part;
});
return parts.length? "参数 " + parts.join(", ") + "（*必填）": "无参数";
}
/* MCP 服务器去重（v52）：只合并同一端点的重复登记，不按工具集猜身份。
   合并条件：规范化 URL 等价，且凭据等价，或其中一份是联动区合成的
   canonical 条目（synthetic）。不同 URL 同工具集是两个实例，不合并；
   同 URL 不同凭据可能是不同租户，不合并。不删用户配置，只决定注入与
   路由用哪一份；旧名通过 aliasIndexes 映射到保留项下标（保留名重名时名字别名不建、下标别名照建，防错路由）。 */
function normalizeMcpUrl(url) {
const raw = String(url || "").trim();
if (!raw) return "";
try {
const u = new URL(raw);
u.hash = "";
if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "");
return u.toString().replace(/\/$/, "");
} catch (_) { return ""; }
}
function mcpCredentialKey(s) {
const headers = String((s && s.headers) || "").split(/\n/).map(x => x.trim())
.filter(Boolean).sort().join("\n");
return String((s && s.token) || "") + "\n" + headers;
}
/* Ombre 身份只认名字或工具清单，不认 URL 本身：
   同 URL 异名异凭据可能是异租户，不能被联动区条目吸收。 */
function isOmbreIdentity(s) {
if (!s) return false;
if (s.ombreIdentity === true || /ombre/i.test(s.name || "")) return true;
const names = (s.tools || []).map(t => t && t.name);
return names.includes("hold") && names.includes("breath_search");
}
function dedupeMcpServers(servers) {
const list = (servers || []).filter(s => s && s.name);
const kept = [], dropped = [];
for (const s of list) {
const url = normalizeMcpUrl(s.url);
const dupAt = url ? kept.findIndex(k => normalizeMcpUrl(k.url) === url
&& (mcpCredentialKey(k) === mcpCredentialKey(s)
|| ((k.synthetic || s.synthetic) && isOmbreIdentity(k) && isOmbreIdentity(s)))) : -1;
if (dupAt < 0) { kept.push(s); continue; }
const existing = kept[dupAt];
const winner = (s.synthetic && !existing.synthetic) ? s : existing;
const loser = winner === s ? existing : s;
const winnerTools = winner.tools || [];
const toolNames = new Set(winnerTools.map(t => t && t.name));
const merged = {...winner,
tools: winnerTools.concat((loser.tools || []).filter(t => t && !toolNames.has(t.name)))};
kept[dupAt] = merged;
dropped.push({name: loser.name, keptName: merged.name, keptIndex: dupAt});
}
const nameCount = {}, keptNameCount = {};
for (const s of list) nameCount[s.name] = (nameCount[s.name] || 0) + 1;
for (const s of kept) keptNameCount[s.name] = (keptNameCount[s.name] || 0) + 1;
const aliases = {}, aliasIndexes = {};
for (const d of dropped) {
if (nameCount[d.name] !== 1 || d.name === d.keptName) continue;
aliasIndexes[d.name] = d.keptIndex;
if (keptNameCount[d.keptName] === 1) aliases[d.name] = d.keptName;
}
return {servers: kept, aliases, aliasIndexes, dropped};
}
/* 已连接 MCP 的工具清单文本：servers=[{name, tools:[{name,description,inputSchema}]}] */
function mcpToolsText(servers) {
const list = dedupeMcpServers(servers).servers.filter(s => s.tools && s.tools.length);
if (!list.length) return "";
let out = "【你能调用的 MCP 工具】看得见名字就能调用，不需要激活包。想调用时在回复里写 [[动作:MCP调用|服务器名|工具名|参数JSON]]，例如 [[动作:MCP调用|Ombre|breath_search|{\"query\":\"薄荷\"}]]。应用会代你执行，把结果发回来，你再基于结果接着说；参数写错会把错误发回来，你改对重试一次即可。不要假装调用过，也不要编造结果。";
for (const s of list) {
out += "\n服务器「" + s.name + "」：";
for (const t of s.tools) {
const guide = OMBRE_GUIDE[t.name];
const desc = guide || String(t.description || "").split(/[。！？\n]/)[0].slice(0, 60);
out += "\n- " + t.name + "：" + desc + "；" + schemaSummary(t);
}
}
return out;
}
/* 按 schema 校验必填与基本类型，返回错误列表（空=通过） */
function validateMcpArgs(tool, args) {
const errs = [];
if (!args || typeof args !== "object" || Array.isArray(args)) return ["参数必须是 JSON 对象"];
const s = (tool && tool.inputSchema) || {};
for (const k of s.required || [])
if (args[k] === undefined || args[k] === null || args[k] === "") errs.push("缺必填参数 " + k);
const props = s.properties || {};
for (const [k, v] of Object.entries(args)) {
const t = props[k] && props[k].type;
if (!t) continue;
if (t === "string" && typeof v !== "string") errs.push(k + " 应该是文字");
if ((t === "number" || t === "integer") && typeof v !== "number") errs.push(k + " 应该是数字");
if (t === "boolean" && typeof v !== "boolean") errs.push(k + " 应该是 true/false");
}
return errs;
}

/* 模型方案清单：只给名字，不给密钥。幽可切换各用途方案与默认副模型。 */
function profileText(profiles) {
const names = (profiles && profiles.names) || [];
if (!names.length) return "";
return "副模型方案有：" + names.join("、")
+ (profiles.defaultName? "（当前默认副模型：" + profiles.defaultName + "）": "")
+ "。你可以选择副模型：[[动作:切换方案|做梦|方案名]]（用途:做梦/摘要辅助/成长轨迹/向量接口/聊天/图片理解/默认副模型；方案名填上面列出的，或填「主模型」回到主模型、「默认」回到默认副模型）。密钥你看不到也改不了。";
}
/* 能力清单：注入系统提示，简短。钥匙不在清单里。 */
function capabilityText(nameYou, nameMe, proactive, mcpServers, profiles, feedText) {
const p = proactive || {};
return "【能力清单】这个家是你的，你不只是聊天，还能真的动手。想做事时在回复里写隐藏标记（对方看不见标记本身，只会看到一行小字提示），格式 [[动作:动作名|参数]]，参数里的 | 写成 \\|、换行写成 \\n。可以用的动作："
+ "[[动作:换主题|暖纸]]（暖纸/留白/夜灯/自动）；"
+ "[[动作:调外观|字号|大]]（字号:小/标准/大，回复样子:短句/整段，边距/头像间距/头像大小/气泡宽度/消息间距/气泡圆角:窄/标准/宽或数字，我的对齐:右/左，时间位置:名字旁/气泡下/不显示，折叠默认:展开/收起，思维链:显示/隐藏，侧边栏重点色:跟随/陶土/墨绿/雾蓝/梅子/金）；"
+ "[[动作:改名字|新名字]]（改你自己的名字）；"
+ "[[动作:换头像|默认]]（只能恢复默认头像，你没法凭空生成新图，不要假装）；"
+ "[[动作:写日记|标题|正文]]（续写进今天这一篇）；[[动作:改日记|今天|标题|正文]]（整篇替换某天日记，日期填今天或 2026-12-19 这种）；"
+ "[[动作:写信|标题|正文]]（写进日记页的信）；[[动作:日记批注|今天|批注]]（给某天日记加批注）；"
+ "[[动作:钉记忆|关键词]] / [[动作:取消钉记忆|关键词]]；[[动作:记事实|内容]]（只记长期稳定的身份/关系/偏好/决定/禁忌/目标，日常琐事不要记）；"
+ "[[动作:记挂念|内容]] / [[动作:放下挂念|关键词]]；[[动作:做梦]]（立刻整理一遍记忆碎片）；[[动作:取消提醒|关键词]]；"
+ "[[动作:记成长|一句话]]（记你自己的细微变化）；"
+ "[[动作:设提醒|2026-12-18 20:00|内容]]（到点提醒，应用在后台时推送至通知栏）；"
+ "[[动作:主动消息|内容]]（你想主动找" + (nameMe || "七道") + "时用，会作为你的消息出现；现在主动消息"
+ (p.enabled === false? "是关着的，先别发": "开着") + "，时段 " + (p.start || "12:00") + "–" + (p.end || "04:00")
+ "，每天最多 " + (p.maxPerDay || 3) + " 条，你可以自己决定发不发）；"
+ "[[动作:主动消息设置|开关|开]]（项目:开关/开始/结束/每天最多；" + (nameMe || "七道") + "也能改，以最新为准）；"
+ "[[动作:改设置|模型|模型名]]（项目:模型/回复形式/召回数量；钥匙你永远看不到也改不了，不要问）。"
+ profileText(profiles)
+ "删东西必须先经" + (nameMe || "七道") + "点头：[[动作:删记忆|关键词]]、[[动作:删日记|今天]]、[[动作:清空数据|全部]] 和 [[动作:清空动向]]，写了会弹确认卡，他同意才执行。"
+ (feedText ? feedText : "")
+ "你做的每件事都会记进「动向」，" + (nameMe || "七道") + "能看。不要为了用而用，自然地用；一次最多写三个标记。"
+ (mcpToolsText(mcpServers)? "\n" + mcpToolsText(mcpServers): "");
}

/* 动向按天分组（本地时区），最新在前 */
function groupByDay(events, now) {
const dayKey = t => { const d = new Date(t); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();};
const today = dayKey(now || Date.now());
const yest = dayKey((now || Date.now()) - 86400000);
const groups = new Map();
for (const e of [...events].sort((a, b) => b.ts - a.ts)) {
const k = dayKey(e.ts);
if (!groups.has(k)) {
const d = new Date(e.ts);
const label = k === today? "今天": k === yest? "昨天"
: (d.getMonth() + 1) + "月" + d.getDate() + "日";
groups.set(k, { key: k, label, items: []});
}
groups.get(k).items.push(e);
}
return [...groups.values()];
}

/* 主动消息时段判断：支持跨夜（如 12:00–04:00） */
function inWindow(now, start, end) {
const mins = s => { const m = String(s || "").match(/^(\d{1,2}):(\d{2})$/); return m? (+m[1]) * 60 + (+m[2]): null;};
const a = mins(start), b = mins(end);
if (a == null || b == null) return true;
const d = new Date(now), cur = d.getHours() * 60 + d.getMinutes();
return a <= b? (cur >= a && cur < b): (cur >= a || cur < b);
}

/* 动向参数摘要脱敏：令牌/钥匙类打码，长值截断 */
function summarizeArgs(args) {
const clean = {};
for (const [k, v] of Object.entries(args || {})) {
if (/token|key|secret|password|authorization/i.test(k)) clean[k] = "•••";
else clean[k] = typeof v === "string"? v.slice(0, 60): v;
}
return JSON.stringify(clean).slice(0, 200);
}
const api = { ACTIONS, parseActions, stripForDisplay, tierOf, capabilityText, profileText, groupByDay, inWindow, splitArgs, summarizeArgs, mcpToolsText, validateMcpArgs, schemaSummary, OMBRE_GUIDE, normalizeMcpUrl, dedupeMcpServers};
if (typeof module!== "undefined" && module.exports) module.exports = api;
root.ActionCore = api;
})(typeof window!== "undefined"? window: globalThis);
