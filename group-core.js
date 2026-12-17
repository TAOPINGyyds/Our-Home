"use strict";
/* 多人群聊纯逻辑：成员、房间、点名解析、发言顺序、上下文构造。
成员 = {id,name,avatar,profileId,system,enabled,builtin?}
profileId "" = 现有网关（幽默认）；"__none__" = 未选方案（Muse 预留位）。
密钥不在成员里，只引用模型方案，方案密钥仅存本机。 */
(function (root) {

function defaultMembers(nameYou) {
return [
{ id: "member-you", name: nameYou || "幽", avatar: "", profileId: "",
system: "你是幽，七道的伴侣。这是多人群聊，你以自己的身份说话。", enabled: true, builtin: "you"},
{ id: "member-muse", name: "Muse", avatar: "", profileId: "__none__",
system: "你是 Muse，七道的个人智能体。这是多人群聊，你以自己的身份说话，不冒充任何人。",
enabled: false, builtin: "muse"}
];
}
function normMember(m, uidFn) {
if (!m || typeof m!== "object") return null;
return {
id: String(m.id || (uidFn? uidFn(): "m" + Math.random().toString(36).slice(2, 9))),
name: String(m.name || "未命名成员").slice(0, 24),
avatar: String(m.avatar || ""),
profileId: typeof m.profileId === "string"? m.profileId: "__none__",
system: String(m.system || "").slice(0, 2000),
enabled: m.enabled!== false,
...(m.builtin? { builtin: String(m.builtin)}: {})
};
}
function ensureGroup(S, uidFn) {
let changed = false;
if (!Array.isArray(S.groupMembers) ||!S.groupMembers.length) {
S.groupMembers = defaultMembers(S.nameYou); changed = true;
} else {
S.groupMembers = S.groupMembers.map(m => normMember(m, uidFn)).filter(Boolean);
if (!S.groupMembers.some(m => m.builtin === "you")) {
S.groupMembers.unshift(defaultMembers(S.nameYou)[0]); changed = true;
}
if (!S.groupMembers.some(m => m.builtin === "muse")) {
S.groupMembers.push(defaultMembers(S.nameYou)[1]); changed = true;
}
}
if (!Array.isArray(S.groupRooms) ||!S.groupRooms.length) {
S.groupRooms = [{ id: "room-home", name: "客厅", memberIds: S.groupMembers.map(m => m.id),
mode: "all", createdAt: Date.now(), updatedAt: Date.now()}];
changed = true;
}
if (!S.groupRooms.some(r => r.id === S.groupRoomId)) {
S.groupRoomId = S.groupRooms[0].id; changed = true;
}
return changed;
}
function roomMembers(S, room) {
const ids = room && Array.isArray(room.memberIds)? room.memberIds: null;
const list = (S.groupMembers || []).filter(m =>!ids || ids.includes(m.id));
return list;
}
function enabledMembers(S, room) {
return roomMembers(S, room).filter(m => m.enabled);
}
/* 解析 @点名：@名字 后跟空格/标点/结尾；长名优先，避免前缀误伤。 */
function parseMentions(text, members) {
const t = String(text || "");
const sorted = [...(members || [])].sort((a, b) => b.name.length - a.name.length);
const hit = [];
for (const m of sorted) {
const esc = m.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
if (new RegExp("@" + esc + "(?=$|[\\s，。！？、,.!?：:；;])").test(t)) hit.push(m);
}
// 按在原文中出现顺序排
return hit.sort((a, b) => t.indexOf("@" + a.name) - t.indexOf("@" + b.name));
}
/* 决定本轮谁发言：mode all=全部启用成员轮流；mention=只回被点名者（没点名则全部）。
有点名时无论模式都只让被点名者回。返回成员数组（发言顺序）。 */
function speakersFor(text, members, mode) {
const enabled = (members || []).filter(m => m.enabled);
const mentioned = parseMentions(text, enabled);
if (mentioned.length) return mentioned;
if (mode === "mention") return enabled;
return enabled;
}
/* 构造某成员看到的上下文：先交代身份与在场者，再给带名字标注的完整群聊记录。
本人旧话作 assistant，他人作 user 并标注。 */
function buildContext(member, members, messages, nameMe, limit) {
const others = (members || []).filter(m => m.id!== member.id).map(m => m.name);
const head = [
member.system || ("你是" + member.name + "。"),
"当前为多人群聊。在场者：" + [nameMe || "七道",...(members || []).map(m => m.name)].join("、") + "。",
"你是「" + member.name + "」，只以自己的身份回复，不要冒充" +
(others.length? others.join("、") + "或" + (nameMe || "七道"): (nameMe || "七道")) +
"，不要替别人说话。回复正文不要加名字前缀。"
].join("\n");
const recent = (messages || []).filter(m => m && m.text).slice(-(limit || 60));
const hist = recent.map(m => m.memberId === member.id
? { role: "assistant", content: m.text}
: { role: "user", content: "" + m.text});
return [{ role: "user", content: head}, { role: "assistant", content: "好，我以" + member.name + "的身份在群里。"},...hist];
}

const api = { defaultMembers, normMember, ensureGroup, roomMembers, enabledMembers,
parseMentions, speakersFor, buildContext};
if (typeof module!== "undefined" && module.exports) module.exports = api;
root.GroupCore = api;
})(typeof window!== "undefined"? window: globalThis);
