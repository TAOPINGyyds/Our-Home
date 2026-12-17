/* 后台保活纯逻辑：开关归一、静音音频生成、中断回复标记。
   网页应用没有前台服务权限，保活只能靠静音音频/Media Session/Wake Lock/画中画，
   效果因机型而异；被系统杀掉后靠状态恢复兜底。 */
(function (root) {
"use strict";

/* 保活开关归一：旧设置没有这些字段时默认全关，不擅自开启。 */
function normalizeKeepAlive(s) {
  s = s || {};
  return {
    audio: s.keepAliveAudio === true,
    wakeLock: s.keepAliveWakeLock === true,
    pip: s.keepAlivePip === true
  };
}

/* 生成近乎无声的 WAV（16-bit PCM 单声道）。
   振幅取最小可辨值，避免浏览器把纯静音当作无音频优化掉，
   人耳听不见。返回 Uint8Array，调用方转 Blob 循环播放。 */
function silentWavBytes(seconds, sampleRate) {
  seconds = Math.max(1, Math.min(10, Number(seconds) || 2));
  sampleRate = Math.max(4000, Math.min(48000, Number(sampleRate) || 8000));
  const frames = Math.floor(seconds * sampleRate);
  const bytes = new Uint8Array(44 + frames * 2);
  const view = new DataView(bytes.buffer);
  const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
  writeStr(0, "RIFF"); view.setUint32(4, 36 + frames * 2, true); writeStr(8, "WAVE");
  writeStr(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  writeStr(36, "data"); view.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i++) {
    // 极低振幅正弦（约 -90dB），听不见，但音频通道确实在工作
    const v = Math.round(Math.sin(2 * Math.PI * 60 * i / sampleRate) * 1);
    view.setInt16(44 + i * 2, v, true);
  }
  return bytes;
}

/* 被杀恢复：上次退出时仍标记 streaming 的回复视为中断。
   已生成的部分保留（text 或 partialText），标 interrupted 供界面提示重说；
   重说场景的 partialText 作为新版本追加，旧版不丢。
   返回处理条数；就地修改传入数组中的消息对象。 */
function markInterrupted(messages) {
  let count = 0;
  for (const m of messages || []) {
    if (!m || m.streaming !== true) continue;
    m.streaming = false;
    m.interrupted = true;
    count++;
    const partial = typeof m.partialText === "string" ? m.partialText.trim() : "";
    if (partial && Array.isArray(m.versions) && m.versions.length) {
      // 重说中途被杀：已生成部分存为新版本，当前版本切到它，旧版可切回
      m.versions.push({ text: m.partialText, ts: m.ts || Date.now(), interrupted: true });
      m.verIdx = m.versions.length - 1;
      m.text = m.partialText;
    } else if (!m.text && partial) {
      m.text = m.partialText;
    }
    delete m.partialText;
    if (!m.text) m.text = "";
  }
  return count;
}

/* 保活状态文案（书面化）：state = {audio:'on'|'blocked'|'off'|'unsupported',
   wakeLock:..., pip:...}，返回逐行说明数组。 */
function statusLines(state) {
  state = state || {};
  const line = (label, v, onText) => label + "：" + (
    v === "on" ? onText :
    v === "blocked" ? "已开启，等待点按恢复（浏览器限制自动播放）" :
    v === "unsupported" ? "当前浏览器不支持" : "未开启");
  return [
    line("静音音频", state.audio, "运行中，通知栏或锁屏应显示播放器"),
    line("屏幕唤醒锁", state.wakeLock, "运行中（仅前台有效）"),
    line("画中画", state.pip, "小窗已开启")
  ];
}

/* 原生通知判定：仅原生应用（APK）且应用切至后台时发送系统通知。
   前台已有应用内提示；网页版由通知推送负责，均不重复发送。 */
function shouldNativeNotify(env) {
  env = env || {};
  return env.isNative === true && env.hidden === true && env.enabled !== false;
}

/* 通知正文：压平空白并截断，避免长消息撑满通知栏。 */
function notifyBody(text, max) {
  const limit = Math.max(10, Number(max) || 120);
  const clean = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  return clean.length > limit ? clean.slice(0, limit) + "…" : clean;
}

/* 同批多条消息合并为一条通知正文，避免刷屏。 */
function batchNotifyBody(texts) {
  const list = (texts || []).map(t => String(t == null ? "" : t).trim()).filter(Boolean);
  if (!list.length) return "";
  if (list.length === 1) return notifyBody(list[0]);
  return notifyBody("共 " + list.length + " 条新消息：" + list[0]);
}

const api = { normalizeKeepAlive, silentWavBytes, markInterrupted, statusLines,
  shouldNativeNotify, notifyBody, batchNotifyBody };
if (typeof module !== "undefined" && module.exports) module.exports = api;
root.KeepAliveCore = api;
})(typeof window !== "undefined" ? window : globalThis);
