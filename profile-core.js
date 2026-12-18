"use strict";
/* 副模型方案纯逻辑：方案增删改、旧配置迁移、各用途解析、引用回退、导出脱敏。
   方案 = {id,name,url,key,model,format:"openai"|"anthropic",kind:"chat"|"embed",source?}
   用途选择 S.profileUse = {dream,summary,growth,embed,chat}，取值：
     ""          辅助用途=默认副模型；聊天=现有网关；向量=现有向量接口
     "__main__"  明确使用主模型（仅辅助用途）
     方案 id     使用该方案
   密钥只存本机设置，导出与动向一律不带。 */
(function (root) {

const PLACES = ["dream", "summary", "growth", "embed", "chat", "vision"];
const PLACE_LABEL = { dream: "做梦", summary: "摘要辅助", growth: "成长轨迹", embed: "向量接口", chat: "聊天", vision: "图片理解" };

function normProfile(p, uidFn) {
  if (!p || typeof p !== "object") return null;
  return {
    id: String(p.id || (uidFn ? uidFn() : "p" + Math.random().toString(36).slice(2, 9))),
    name: String(p.name || "未命名方案").slice(0, 40),
    url: String(p.url || "").trim(),
    key: String(p.key || ""),
    model: String(p.model || "").trim(),
    format: p.format === "anthropic" ? "anthropic" : "openai",
    kind: p.kind === "embed" ? "embed" : "chat",
    ...(p.source ? { source: String(p.source) } : {})
  };
}
function profilesOf(S) {
  if (!Array.isArray(S.modelProfiles)) S.modelProfiles = [];
  return S.modelProfiles;
}
function useOf(S) {
  if (!S.profileUse || typeof S.profileUse !== "object") S.profileUse = {};
  for (const k of PLACES) if (typeof S.profileUse[k] !== "string") S.profileUse[k] = "";
  return S.profileUse;
}
/* 旧配置迁移：已配网关且尚无方案时，生成「当前网关」方案并设为默认副模型，
   辅助调用行为与迁移前一致。已有该方案时以网关字段为准同步（网关设置仍是源头）。
   返回是否改动了设置。 */
function ensureGatewayProfile(S, uidFn) {
  const list = profilesOf(S); useOf(S);
  let changed = false;
  const gw = list.find(p => p.source === "gateway");
  if (gw) {
    // 网关字段是唯一数据源，方案只是镜像；聊天指向镜像等于用网关设置，
    // 归一为 ""，避免两份状态互相覆盖（选了新模型却仍按旧副本调用）。
    if (useOf(S).chat === gw.id) { S.profileUse.chat = ""; changed = true; }
    const sync = { url: S.gatewayUrl || "", key: S.gatewayKey || "", model: S.model || "", format: S.format || "openai" };
    for (const [k, v] of Object.entries(sync)) if (gw[k] !== v) { gw[k] = v; changed = true; }
    return changed;
  }
  if (!S.gatewayUrl) return false;
  if (list.length) return false; // 已有自建方案，不再自动生成，避免多出一份
  const p = normProfile({ id: "gateway-current", name: "当前网关", url: S.gatewayUrl,
    key: S.gatewayKey, model: S.model, format: S.format, kind: "chat", source: "gateway" }, uidFn);
  list.push(p);
  if (!S.defaultProfileId) S.defaultProfileId = p.id;
  return true;
}
function mainConfig(S, aux) {
  return { url: S.gatewayUrl || "", key: S.gatewayKey || "",
    model: (aux && S.memModel) || S.model || "", format: S.format || "openai",
    name: "当前网关", via: "main" };
}
function fromProfile(p, via) {
  return { url: p.url || "", key: p.key || "", model: p.model || "",
    format: p.format || "openai", name: p.name, via, profileId: p.id };
}
/* 「当前网关」方案是网关字段的镜像，解析时直接读网关字段，
   镜像副本新旧不影响实际调用、顶部状态与各用途。 */
function cfgForProfile(S, p, via, aux) {
  if (p && p.source === "gateway")
    return { ...mainConfig(S, aux), name: p.name || "当前网关", via, profileId: p.id };
  return fromProfile(p, via);
}
/* 解析某用途实际使用的接口配置。选了方案就用方案，未选按规则回退，绝不静默换模型：
   方案 id 失效（被删等）时回退默认/主模型并在 via 标注 stale，调用方应提示。 */
function resolveUse(S, place) {
  const list = profilesOf(S), use = useOf(S);
  const sel = use[place] || "";
  const byId = id => list.find(p => p.id === id) || null;
  if (place === "embed") {
    if (sel) { const p = byId(sel); if (p) return fromProfile(p, "profile"); }
    return { url: S.embedUrl || "", key: S.embedKey || "", model: S.embedModel || "",
      format: "openai", name: "现有向量接口", via: sel ? "stale" : "embed-fields" };
  }
  if (place === "vision") {
// 未选方案 = 主模型直读图片，不回退默认副模型，避免悄悄换模型读图
if (sel && sel!== "__main__") { const p = byId(sel); if (p) return cfgForProfile(S, p, "profile", false);}
return { url: "", key: "", model: "", format: "openai", name: "主模型直读", via: sel && sel!== "__main__"? "stale": "none"};
}
if (place === "chat") {
    if (sel) { const p = byId(sel); if (p) return cfgForProfile(S, p, "profile", false); }
    const m = mainConfig(S, false); if (sel) m.via = "stale";
    return m;
  }
  // 辅助用途：做梦 / 摘要 / 成长
  if (sel === "__main__") return mainConfig(S, true);
  if (sel) { const p = byId(sel); if (p) return cfgForProfile(S, p, "profile", true); }
  if (S.defaultProfileId) {
    const d = byId(S.defaultProfileId);
    if (d) return cfgForProfile(S, d, "default", true);
  }
  const m = mainConfig(S, true); if (sel) m.via = "stale";
  return m;
}
/* 删除方案：清掉所有引用（回退默认/主模型），默认副模型被删则清空。返回被清的用途。 */
function deleteProfile(S, id) {
  const list = profilesOf(S), use = useOf(S);
  const idx = list.findIndex(p => p.id === id);
  if (idx < 0) return null;
  const [removed] = list.splice(idx, 1);
  const cleared = [];
  for (const k of PLACES) if (use[k] === id) { use[k] = ""; cleared.push(k); }
  let wasDefault = false;
  if (S.defaultProfileId === id) { S.defaultProfileId = ""; wasDefault = true; }
  return { removed, cleared, wasDefault };
}
function duplicateProfile(S, id, uidFn) {
  const src = profilesOf(S).find(p => p.id === id);
  if (!src) return null;
  const copy = normProfile({ ...src, id: uidFn ? uidFn() : undefined,
    name: (src.name + " 副本").slice(0, 40), source: undefined }, uidFn);
  delete copy.source;
  profilesOf(S).push(copy);
  return copy;
}
function findByName(S, name) {
  const n = String(name || "").trim();
  if (!n) return null;
  return profilesOf(S).find(p => p.name === n)
    || profilesOf(S).find(p => p.name.toLowerCase() === n.toLowerCase()) || null;
}
/* 导出脱敏：方案保留名称/地址/模型，密钥清空。 */
function stripProfileKeys(list) {
  return (list || []).map(p => ({ ...p, key: "" }));
}

const api = { PLACES, PLACE_LABEL, normProfile, profilesOf, useOf, ensureGatewayProfile,
  resolveUse, deleteProfile, duplicateProfile, findByName, stripProfileKeys };
if (typeof module !== "undefined" && module.exports) module.exports = api;
root.ProfileCore = api;
})(typeof window !== "undefined" ? window : globalThis);
