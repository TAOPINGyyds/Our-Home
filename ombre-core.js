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
const KIND_LABEL = { card: "提炼卡片", explicit: "显式记忆", diary: "日记", emotion: "高情绪时刻" };
const KIND_REASON = { card: "提炼卡片", explicit: "显式指令", diary: "日记保存", emotion: "高情绪时刻" };
/* 触发原因去重：合并多次后 reason 会变成「做梦提炼；摘要提炼；做梦提炼」，
   按 ；拆开逐项去重。旧队列条目显示时也走这里，不必改存量数据。 */
function dedupeReason(reason) {
  const parts = String(reason || "").split(/[；;]/).map(s => s.trim()).filter(Boolean);
  return [...new Set(parts)].join("；");
}
function makeCandidate(input) {
  const kind = input.kind || "card";
  const title = String(input.title || "").trim().slice(0, 60) || (KIND_LABEL[kind] || "记忆");
  const body = String(input.body || "").trim();
  if (!body) return null;
  const hash = hashText(kind + "\n" + title + "\n" + body);
  const bodyHash = hashText(body);
  const sourceKey = input.sourceKey || "";
  const sourceMark = `[来源:幽的新家·${KIND_LABEL[kind] || kind}·${hash.slice(0, 8)}`
    + (sourceKey ? `·${sourceKey}` : "") + `]`;
  return {
    id: "obq:" + hash, hash, kind, title, body,
    tags: [...new Set([...(input.tags || []), "幽的新家"])],
    tool: kind === "diary" ? "grow" : "hold",
    content: title + "\n" + body + "\n" + sourceMark,
    sourceMark, source: input.source || "", ts: input.ts || Date.now(),
    reason: dedupeReason(input.reason || KIND_REASON[kind] || "自动写回"),
    mergedCount: input.mergedCount || 1,
    attempts: input.attempts || 0, lastError: input.lastError || "",
    bodyHash, sourceKey,
    sourceKeys: [...new Set([sourceKey, ...(input.sourceKeys || [])].filter(Boolean))],
    componentHashes: [...new Set([hash, ...(input.componentHashes || [])].filter(Boolean))],
    components: Array.isArray(input.components) ? input.components : [],
    diaryId: input.diaryId || "", diaryDate: input.diaryDate || "",
    fullBodyHash: input.fullBodyHash || bodyHash,
    enqueuedAt: input.enqueuedAt || Date.now(),
    updatedAt: input.updatedAt || Date.now(),
    nextRetryAt: input.nextRetryAt || 0,
    unknownResult: !!input.unknownResult,
    blockedReason: input.blockedReason || "",
  };
}
/* 显式指令只认「记住 / 记下来 / 别忘了」三种明确说法；
   疑问句（「你别忘了吗」「记住吗？」）与探查句（「还记得吗」）不触发。
   指令在句首且带具体内容时，句尾的「好吗」不影响触发。 */
const REMEMBER_RE = /(?:请|千万|一定要?)?(?:记住|记下来|别忘了)/;
function explicitCandidate(userText, opts) {
  opts = opts || {};
  const t = String(userText || "").trim();
  if (!t || !REMEMBER_RE.test(t)) return null;
  const at = t.search(REMEMBER_RE);
  if (at > 2 && !/[，,。；;：:]/.test(t[at - 1] || "")) return null; // 转述句中的「记住」不算指令
  if (/(?:记住|记下来|别忘了)\s*(?:吗|么|？|\?)/.test(t)) return null;
  const isQuestion = /[？?]\s*$/.test(t) || /吗[。？?！!]*\s*$/.test(t);
  const directiveFirst = /^(?:请|千万|一定要?)?(?:记住|记下来|别忘了)[，,：:]/.test(t);
  if (isQuestion && !directiveFirst) return null;
  let content = t
    .replace(/^.*?(?:记住|记下来|别忘了)[，,：:\s]*/, "")
    .replace(/[。！!]+$/, "").trim();
  if (content.length < 2 || content === t) return null;
  return makeCandidate({
    kind: "explicit",
    title: content.slice(0, 36),
    body: content,
    tags: ["显式记忆"], source: "chat", ts: opts.ts, reason: "显式指令",
  });
}
const STRONG_EMOTION = ["我爱你", "爱你", "想你", "想念", "哭", "难过", "委屈", "害怕", "生气", "吵架", "和好",
  "对不起", "承诺", "约定", "永远", "一辈子", "纪念日", "生日", "第一次", "分开", "离开", "嫉妒", "吃醋",
  "心疼", "感动", "幸福", "孤独", "寂寞", "安心", "别走", "等你", "回来"];
function emotionHits(text) {
  const t = String(text || "");
  return STRONG_EMOTION.filter(w => t.includes(w));
}
function emotionScore(text) {
  const t = String(text || "");
  let s = emotionHits(t).length * 0.18;
  s += Math.min(0.1, (t.match(/[！!]/g) || []).length * 0.03);
  return Math.min(1, s);
}
/* 具体事件 / 人物 / 决定标记：纯语气与日常亲昵不触发写回 */
const CONCRETE_RE = /今天|昨天|明天|刚才|刚刚|那天|以后|将来|决定|答应|约定|承诺|第一次|生日|纪念日|搬家|回家|出门|见面|吵架|和好|分开|离开|回来|生病|医院|工作|学校|考试|结婚|在一起|分手|道歉|对不起|等你|别走|陪我|陪你|一起去|订了|买了|去了|哭了|\d{1,2}月\d{1,2}日|\d{4}年/;
function emotionCandidate(userText, replyText, opts) {
  opts = opts || {};
  const user = String(userText || ""), reply = String(replyText || "");
  const userHits = emotionHits(user);
  const replyOnlyHits = emotionHits(reply).filter(w => !userHits.includes(w));
  const hits = [...userHits, ...replyOnlyHits];
  // 幽的回复只作佐证（半权重），避免他复述亲昵话术就触发
  const score = Math.min(1, userHits.length * 0.18 + replyOnlyHits.length * 0.09
    + Math.min(0.06, ((user + reply).match(/[！!]/g) || []).length * 0.02));
  const threshold = opts.threshold == null ? 0.66 : opts.threshold;
  if (hits.length < 3 || score < threshold) return null;
  if (!CONCRETE_RE.test(user + reply)) return null;
  const substantive = (user + reply).replace(/[\s，。！？、；：…~～啊呀呢吧嘛哦嗯哈]+/g, "");
  if (substantive.length < 14) return null;
  const nameMe = opts.nameMe || "七道", nameYou = opts.nameYou || "幽";
  const excerpt = [
    userText ? nameMe + "：" + user.trim().slice(0, 140) : "",
    replyText ? nameYou + "：" + reply.trim().slice(0, 140) : "",
  ].filter(Boolean).join("\n");
  if (!excerpt) return null;
  return makeCandidate({
    kind: "emotion",
    title: "高情绪时刻 · " + String(userText || replyText).trim().slice(0, 28),
    body: excerpt, tags: ["高情绪时刻"], source: "chat", ts: opts.ts,
    reason: "高情绪时刻（" + hits.slice(0, 5).join("、") + "）",
  });
}
function cardCandidate(mem, opts) {
  opts = opts || {};
  if (!mem || !String(mem.body || "").trim()) return null;
  return makeCandidate({
    kind: "card", title: mem.title || "提炼卡片",
    body: String(mem.body).trim().slice(0, 1200),
    tags: mem.tags || [], source: mem.source || "dream", ts: opts.ts || mem.ts,
    sourceKey: mem.sourceKey || (mem.id ? "card:" + mem.id + ":" + hashText(String(mem.body).trim().slice(0, 1200)) : ""),
    reason: mem.origin === "dream" || (mem.source || "dream") === "dream" ? "做梦提炼" : "摘要提炼",
  });
}
function diaryCandidate(diary, opts) {
  opts = opts || {};
  if (!diary || !String(diary.body || "").trim()) return null;
  const body = String(diary.body).trim().slice(0, 4000);
  const diaryId = String(diary.id || diary.date || localDayKey(diary.ts || Date.now()));
  const diaryDate = String(diary.date || localDayKey(diary.ts || Date.now()));
  const previous = String(opts.previousBody || "").trim().slice(0, 4000);
  const isAppend = previous && body.length > previous.length && body.startsWith(previous);
  const sendBody = isAppend ? body.slice(previous.length).trim() : body;
  if (!sendBody) return null;
  return makeCandidate({
    kind: "diary",
    title: (diary.kind === "letter" ? "信 · " : "日记 · ") + (diary.title || "无题")
      + (isAppend ? "（续写增量）" : ""),
    body: sendBody,
    tags: [diary.kind === "letter" ? "信" : "日记"], source: "diary",
    ts: opts.ts || diary.updatedAt || diary.ts,
    reason: isAppend ? "日记续写增量" : "日记保存",
    sourceKey: "diary:" + diaryId,
    fullBodyHash: hashText(body),
    diaryId, diaryDate,
  });
}
/* 记账：哈希已发送/已判定重复，就不再发 */
function ledgerStatus(hash, ledger) {
  const row = (ledger || []).find(r => r.hash === hash);
  return row ? row.status : "";
}
function ledgerRowMatchesCandidate(row, cand) {
  if (!row || !cand) return false;
  const hashes = new Set([cand.hash, ...(cand.componentHashes || [])].filter(Boolean));
  if (hashes.has(row.hash)) return true;
  if ((row.componentHashes || []).some(h => hashes.has(h))) return true;
  const keys = new Set([cand.sourceKey, ...(cand.sourceKeys || [])].filter(Boolean));
  if (row.sourceKey && keys.has(row.sourceKey)) return true;
  if ((row.sourceKeys || []).some(k => keys.has(k))) return true;
  return false;
}
function candidateLedgerState(cand, ledger) {
  const rows = (ledger || []).filter(r =>
    ["sent", "skipped-duplicate", "dropped"].includes(r.status)
    && !(r.status === "dropped" && Number(cand && cand.enqueuedAt) > Number(r.ts || 0)));
  if (!cand) return { state: "none", sentHashes: [], sentSourceKeys: [] };
  const declaredComponents = cand.components || [];
  if (declaredComponents.length > 1) {
    const states = declaredComponents.map(c => candidateLedgerState(c, ledger).state);
    const done = states.filter(x => ["sent", "skipped-duplicate", "dropped"].includes(x)).length;
    if (done === states.length)
      return { state: "sent", sentHashes: declaredComponents.map(c=>c.hash), sentSourceKeys: [] };
    if (done > 0)
      return { state: "partial", sentHashes: declaredComponents.filter((c,i)=>
        ["sent","skipped-duplicate","dropped"].includes(states[i])).map(c=>c.hash),
        sentSourceKeys: [] };
  }
  const own = rows.find(r => r.hash === cand.hash
    || (cand.sourceKey && r.sourceKey === cand.sourceKey
      && r.fullBodyHash && cand.fullBodyHash && r.fullBodyHash === cand.fullBodyHash));
  if (own) return { state: own.status, row: own, sentHashes: [cand.hash],
    sentSourceKeys: cand.sourceKey ? [cand.sourceKey] : [] };
  const components = cand.components || [];
  const componentHashes = [...new Set([...(cand.componentHashes || []),
    ...components.map(c => c.hash)].filter(Boolean))].filter(h => h !== cand.hash);
  const sentHashes = componentHashes.filter(h => rows.some(r => r.hash === h
    || (r.componentHashes || []).includes(h)));
  const sourceKeys = [...new Set([...(cand.sourceKeys || []),
    ...components.map(c => c.sourceKey)].filter(Boolean))]
    .filter(k => k !== cand.sourceKey);
  const sentSourceKeys = sourceKeys.filter(k => rows.some(r => r.sourceKey === k
    || (r.sourceKeys || []).includes(k)));
  const totalParts = Math.max(componentHashes.length, sourceKeys.length);
  const sentParts = Math.max(sentHashes.length, sentSourceKeys.length);
  if (totalParts && sentParts >= totalParts)
    return { state: "sent", sentHashes, sentSourceKeys };
  if (sentParts)
    return { state: "partial", sentHashes, sentSourceKeys };
  const revisedDiary = cand.kind === "diary" && cand.sourceKey && rows.some(r =>
    r.status === "sent" && r.sourceKey === cand.sourceKey
    && r.fullBodyHash && cand.fullBodyHash && r.fullBodyHash !== cand.fullBodyHash
    && !/续写增量/.test(cand.reason || ""));
  return { state: revisedDiary ? "revised-diary" : "none", sentHashes, sentSourceKeys };
}
function unsentRemainder(cand, ledger) {
  const components = (cand && cand.components) || [];
  if (!components.length) return null;
  const unsent = components.filter(c =>
    candidateLedgerState(c, ledger).state === "none");
  if (!unsent.length) return null;
  if (unsent.length === components.length) return cand;
  return unsent.reduce((acc, c) => acc ? mergeCandidates(acc, c) : c, null);
}
function pruneQueueAgainstLedger(queue, ledger) {
  const kept = [], removed = [], blocked = [], remainders = [];
  const seen = new Set();
  for (const cand of queue || []) {
    if (cand && cand.id && seen.has(cand.id)) continue;
    if (cand && cand.id) seen.add(cand.id);
    if (cand && cand.forceSend) { kept.push(cand); continue; }
    const state = candidateLedgerState(cand, ledger);
    if (state.state === "revised-diary" && !cand.blockedReason) {
      kept.push({ ...cand,
        blockedReason: "旧版日记已写回 Ombre，修订版已暂停自动发送，避免整篇重复；确认后点「仍要发送」。" });
      continue;
    }
    if (["sent", "skipped-duplicate", "dropped"].includes(state.state)) {
      removed.push({ cand, state: state.state });
      continue;
    }
    if (state.state === "partial") {
      const remainder = unsentRemainder(cand, ledger);
      if (remainder && remainder.hash !== cand.hash) {
        kept.push(remainder);
        remainders.push({ from: cand, to: remainder });
      } else {
        const held = { ...cand,
          blockedReason: "合并条目中已有部分写回 Ombre，为防重复整条暂停发送；请展开核对后手动删除或保留。" };
        kept.push(held);
        blocked.push(held);
      }
      continue;
    }
    kept.push(cand);
  }
  return { queue: kept, removed, blocked, remainders };
}
function ombreStatusText(queue, status) {
  const text = String(status || "");
  if ((queue || []).length && /队列已清空|队列为空/.test(text))
    return `待写回 ${(queue || []).length} 条，尚未清空。`;
  return text;
}

/* ---------- 队列合并与每日限额 ----------
   同日提炼卡片合并为一条；同日日记只保留最新版；
   其余同日且内容近似的合并，正文并集保留，不丢内容。 */
function localDayKey(ts) {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0")
    + "-" + String(d.getDate()).padStart(2, "0");
}
const KIND_PRIORITY = { explicit: 4, diary: 3, card: 2, emotion: 1 };
function mergeCandidates(a, b) {
  if (!a) return b;
  if (!b) return a;
  const [keep, other] = (KIND_PRIORITY[a.kind] || 0) >= (KIND_PRIORITY[b.kind] || 0) ? [a, b] : [b, a];
  let body;
  if (a.kind === "diary" && b.kind === "diary") {
    const newest = (b.ts > a.ts || (b.ts === a.ts
      && (b.enqueuedAt || 0) >= (a.enqueuedAt || 0))) ? b : a;
    const older = newest === a ? b : a;
    // 全文未发送时又续写增量：合并成完整新版，不能只剩增量丢前半段。
    body = /续写增量/.test(newest.reason || "")
      ? (older.hash === newest.hash || older.body.endsWith(newest.body)
          ? older.body : older.body + newest.body)
      : newest.body;
  } else if (normalizeText(other.body).length >= 12
      && normalizeText(keep.body).includes(normalizeText(other.body))) {
    body = keep.body;
  } else if (normalizeText(keep.body).length >= 12
      && normalizeText(other.body).includes(normalizeText(keep.body))) {
    body = other.body;
  } else {
    body = keep.body + "\n" + other.body;
  }
  const reason = dedupeReason([a.reason || KIND_REASON[a.kind], b.reason || KIND_REASON[b.kind]].filter(Boolean).join("；"));
  const newestDiary = a.kind === "diary" && b.kind === "diary" ? (a.ts >= b.ts ? a : b) : null;
  const componentOf = c => (c.components && c.components.length) ? c.components : [{
    id: c.id, hash: c.hash, kind: c.kind, title: c.title, body: c.body,
    tags: c.tags || [], source: c.source || "", ts: c.ts,
    reason: c.reason || "", sourceKey: c.sourceKey || "",
    sourceKeys: c.sourceKeys || [], componentHashes: c.componentHashes || [c.hash],
    diaryId: c.diaryId || "", diaryDate: c.diaryDate || "",
    content: c.content || "", sourceMark: c.sourceMark || "",
    tool: c.tool || (c.kind === "diary" ? "grow" : "hold"),
    mergedCount: c.mergedCount || 1, attempts: c.attempts || 0,
    lastError: c.lastError || "", fullBodyHash: c.fullBodyHash || c.bodyHash || "",
    enqueuedAt: c.enqueuedAt || c.ts || 0, updatedAt: c.updatedAt || c.ts || 0,
    blockedReason: c.blockedReason || "", forceSend: !!c.forceSend,
    nextRetryAt: c.nextRetryAt || 0, unknownResult: !!c.unknownResult,
  }];
  return makeCandidate({
    kind: keep.kind,
    title: keep.kind === "card" && (a.kind === "card" && b.kind === "card")
      ? "提炼卡片 · " + localDayKey(Math.max(a.ts || 0, b.ts || 0)) : keep.title,
    body,
    tags: [...(a.tags || []), ...(b.tags || [])],
    source: keep.source, ts: Math.max(a.ts || 0, b.ts || 0),
    reason,
    mergedCount: (a.mergedCount || 1) + (b.mergedCount || 1),
    attempts: Math.max(a.attempts || 0, b.attempts || 0),
    lastError: a.lastError || b.lastError || "",
    sourceKey: newestDiary ? newestDiary.sourceKey || "" : "",
    sourceKeys: [...(a.sourceKeys || []), a.sourceKey, ...(b.sourceKeys || []), b.sourceKey].filter(Boolean),
    componentHashes: [...(a.componentHashes || [a.hash]), ...(b.componentHashes || [b.hash])],
    components: [...componentOf(a), ...componentOf(b)],
    diaryId: newestDiary ? newestDiary.diaryId || "" : "",
    diaryDate: newestDiary ? newestDiary.diaryDate || "" : "",
    fullBodyHash: newestDiary ? newestDiary.fullBodyHash || "" : "",
    enqueuedAt: Math.min(a.enqueuedAt || a.ts || Date.now(), b.enqueuedAt || b.ts || Date.now()),
    updatedAt: Date.now(),
  });
}
function shouldMerge(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.hash === b.hash) return true;
  if (a.blockedReason || b.blockedReason || a.forceSend || b.forceSend) return false;
  if ((a.body || "").length + (b.body || "").length + 1 > 4000) return false;
  if (a.kind === "diary")
    return !!(a.sourceKey && a.sourceKey === b.sourceKey);
  if (a.kind === "explicit" || a.kind === "emotion") return false;
  if (localDayKey(a.ts) !== localDayKey(b.ts)) return false;
  return a.kind === "card"
    || textOverlap(a.title + "\n" + a.body, b.title + "\n" + b.body) >= 0.42;
}
function mergeQueueCandidates(queue) {
  const out = [];
  let removed = 0;
  for (const cand of [...(queue || [])].sort((x, y) => (x.ts || 0) - (y.ts || 0))) {
    if (!cand || !cand.body) { removed++; continue; }
    const i = out.findIndex(q => shouldMerge(q, cand));
    if (i >= 0) { out[i] = mergeCandidates(out[i], cand); removed++; }
    else out.push(cand);
  }
  return { queue: out, removed };
}
function countSentToday(ledger, now) {
  const today = localDayKey(now || Date.now());
  return (ledger || []).filter(r => r.status === "sent" && !r.mergedInto && localDayKey(r.ts) === today).length;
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
  // 名字和地址都不带 ombre 时，按工具清单认：同时有 hold 与 breath_search 的就是 Ombre。
  // 否则只在 MCP 列表配过、联动区地址为空时两边认不出是同一份，重试会静默无反应。
  const names = (srv.tools || []).map(t => t && t.name);
  if (names.includes("hold") && names.includes("breath_search")) return true;
  const u = String(ombreUrl || "").trim();
  return !!(u && String(srv.url || "").trim() === u);
}
/* 写回开关与地址/令牌同属一份配置：联动区字段为准，MCP 条目上镜像一份，
   任一入口改动都同步，界面开关、状态提示与实际发送读同一份值。 */
const OMBRE_FLAG_KEYS = ["ombreAuto", "ombreWriteCards", "ombreWriteExplicit",
  "ombreWriteEmotion", "ombreWriteDiary"];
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
    // 写回开关只认联动区字段 S，条目上只是镜像，绝不反向覆盖：
    // 否则打开自动写回触发发送时，ombreServer() 从 MCP 条目同步会把
    // 条目上旧的 false 盖回来，开关随即自己关闭、文案说未开启。
    mirrorFlags();
  };
  const mirrorFlags = () => {
    if (!entry) return;
    for (const k of OMBRE_FLAG_KEYS)
      set(entry, k, k === "ombreAuto" ? !!S[k] : S[k] !== false);
  };
  const fromOmbre = () => { // 联动区 -> MCP 列表
    const url = String(S.ombreUrl || "").trim();
    if (!url) { mirrorFlags(); return; } // 地址只在 MCP 条目上时，开关镜像也要跟上
    if (!entry) {
      entry = { name: "Ombre", url, token: S.ombreToken || "",
        connType: S.ombreConnType || "httpStream", headers: S.ombreHeaders || "",
        tools: S.ombreTools || [] };
      S.mcpServers.push(entry); changed = true; mirrorFlags(); return;
    }
    set(entry, "url", url);
    if (S.ombreToken) set(entry, "token", S.ombreToken);
    set(entry, "connType", S.ombreConnType || "httpStream");
    set(entry, "headers", S.ombreHeaders || "");
    if (S.ombreTools.length) set(entry, "tools", S.ombreTools);
    else if (entry.tools && entry.tools.length) set(S, "ombreTools", entry.tools);
    mirrorFlags();
  };
  if (source === "mcp") fromEntry();
  else if (source === "ombre") fromOmbre();
  else { // load 迁移：开关以联动区字段为准（界面与发送都读它），条目镜像随后对齐
    const savedFlags = {};
    for (const k of OMBRE_FLAG_KEYS) savedFlags[k] = S[k];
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
    else for (const k of OMBRE_FLAG_KEYS)
      if (typeof savedFlags[k] === "boolean") set(S, k, savedFlags[k]);
    mirrorFlags();
  }
  return { changed, conflict, entry: entry || null };
}

const api = {
  isOmbreServer, findOmbreEntry, syncOmbreConfig,
  hashText, normalizeText, tokenSet, textOverlap, findNearDuplicate,
  KIND_LABEL, KIND_REASON, dedupeReason, makeCandidate, explicitCandidate, emotionScore, emotionHits,
  emotionCandidate, cardCandidate, diaryCandidate, ledgerStatus,
  candidateLedgerState, unsentRemainder, pruneQueueAgainstLedger, ombreStatusText,
  localDayKey, mergeCandidates, shouldMerge, mergeQueueCandidates,
  countSentToday,
  parseFrontmatter, parseTags, parseOmbreText, stripSecrets, buildOpenExport,
};
if (typeof module !== "undefined" && module.exports) module.exports = api;
root.OmbreCore = api;
})(typeof window !== "undefined" ? window : globalThis);
