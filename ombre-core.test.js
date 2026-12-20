"use strict";
const assert = require("assert");
const O = require("./ombre-core.js");
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log("✓", name); };

ok("哈希确定性与区分度", () => {
  assert.strictEqual(O.hashText("薄荷"), O.hashText("薄荷"));
  assert.notStrictEqual(O.hashText("薄荷"), O.hashText("薄荷叶"));
  assert.strictEqual(O.hashText("x").length, 16);
});

ok("明确记住候选生成，探查句不误触发", () => {
  const c = O.explicitCandidate("记住，我阳台的薄荷每周三浇水");
  assert(c && c.kind === "explicit" && c.tool === "hold");
  assert(c.body.includes("薄荷每周三浇水"));
  assert(c.content.includes("[来源:幽的新家·显式记忆·"));
  assert.strictEqual(O.explicitCandidate("你还记得薄荷吗？"), null);
  assert.strictEqual(O.explicitCandidate("今天天气不错"), null);
  const c2 = O.explicitCandidate("别忘了我们的纪念日是三月十四日");
  assert(c2 && c2.body.includes("纪念日"));
});

ok("情绪时刻候选与门槛", () => {
  assert.strictEqual(O.emotionCandidate("今天吃了面条", "嗯，好吃吗"), null);
  const c = O.emotionCandidate("我好想你，刚才哭了，你别走", "我不走，我爱你，永远陪你");
  assert(c && c.kind === "emotion" && c.body.includes("七道：") && c.body.includes("幽："));
  assert(O.emotionScore("我爱你") > O.emotionScore("吃饭"));
});

ok("卡片/日记候选与工具分工", () => {
  const card = O.cardCandidate({ title: "薄荷", body: "阳台薄荷每周三浇水", tags: ["植物"] });
  assert(card.tool === "hold" && card.tags.includes("幽的新家"));
  const diary = O.diaryCandidate({ title: "晴天", body: "今天和幽聊了很久。", kind: "diary" });
  assert(diary.tool === "grow" && diary.title.startsWith("日记 · "));
  assert.strictEqual(O.cardCandidate({ title: "空", body: "  " }), null);
  // 同内容同哈希，记账能拦住重复发送
  const again = O.cardCandidate({ title: "薄荷", body: "阳台薄荷每周三浇水", tags: ["植物"] });
  assert.strictEqual(card.hash, again.hash);
  assert.strictEqual(O.ledgerStatus(card.hash, [{ hash: card.hash, status: "sent" }]), "sent");
  assert.strictEqual(O.ledgerStatus("nope", []), "");
});

ok("去重判断：近重复拦下、无关放行", () => {
  const existing = ["阳台的薄荷每周三浇水，七道很在意它长高", "超市买了牛奶和面包"];
  const dup = O.findNearDuplicate("阳台的薄荷每周三浇水，七道很在意", existing);
  assert(dup.dup && dup.score >= 0.62, JSON.stringify(dup));
  const fresh = O.findNearDuplicate("幽答应冬天一起去看雪，订了车票", existing);
  assert(!fresh.dup, JSON.stringify(fresh));
  assert(O.textOverlap("薄荷浇水", "薄荷浇水") > 0.9);
  assert.strictEqual(O.findNearDuplicate("任何", []).dup, false);
});

ok("Ombre 备份解析 md/json", () => {
  const md = O.parseOmbreText("mint.md",
    "---\ntitle: 阳台薄荷\ntags: [植物, 日常]\ndate: 2026-12-01\n---\n薄荷每周三浇水。");
  assert.strictEqual(md.length, 1);
  assert.strictEqual(md[0].title, "阳台薄荷");
  assert.deepStrictEqual(md[0].tags, ["植物", "日常"]);
  assert(md[0].readonly && md[0].hash);
  const json = O.parseOmbreText("backup.json", JSON.stringify({
    memories: [
      { title: "纪念日", content: "三月十四日", tags: ["重要"] },
      { name: "约定", text: "冬天看雪" },
    ],
  }));
  assert.strictEqual(json.length, 2);
  assert.strictEqual(json[1].title, "约定");
  const plain = O.parseOmbreText("note.txt", "# 一封信\n想你。");
  assert.strictEqual(plain[0].title, "一封信");
});

ok("开放导出不含钥匙与私藏，Markdown 分区齐全", () => {
  const { json, markdown } = O.buildOpenExport({
    messages: [{ id: "1", role: "me", text: "hi", ts: 1 }],
    memories: [
      { kind: "summary", title: "编年一", body: "摘要正文", ts: 2 },
      { kind: "fact", title: "事实一", body: "薄荷周三浇水", ts: 3 },
      { kind: "growth", title: "成长", body: "我更敢说想你了", ts: 4 },
    ],
    chunks: [{ chunkId: "c1", text: "七道：薄荷长高了", tsStart: 5, pinned: true }],
    diary: [{ title: "晴天", body: "日记正文", ts: 6 }],
    settings: { gatewayKey: "SECRET1", ombreToken: "SECRET2", mcpServers: [{ name: "Ombre", token: "SECRET3" }] },
    vault: [{ cipher: "SECRET4" }],
  }, "2026-12-17T00:00:00.000Z");
  const raw = JSON.stringify(json);
  for (const s of ["SECRET1", "SECRET2", "SECRET3", "SECRET4"]) assert(!raw.includes(s), s);
  assert.strictEqual(json.format, "open-memory-export");
  for (const head of ["记忆碎片", "记忆卡与编年", "事实与挂念", "成长轨迹", "日记"])
    assert(markdown.includes(head), head);
  assert(markdown.includes("薄荷长高了") && markdown.includes("我更敢说想你了"));
  assert(!markdown.includes("SECRET"));
});

ok("配置同步：只配了 MCP，联动区自动带出", () => {
  const S = { mcpServers: [{ name: "Ombre", url: "https://x.example/mcp", token: "t1",
    connType: "httpStream", headers: "X-A: 1", tools: [{ name: "hold" }] }],
    ombreUrl: "", ombreToken: "", ombreTools: [] };
  const r = O.syncOmbreConfig(S, "load");
  assert.strictEqual(S.ombreUrl, "https://x.example/mcp");
  assert.strictEqual(S.ombreToken, "t1");
  assert.strictEqual(S.ombreHeaders, "X-A: 1");
  assert.strictEqual(S.ombreTools[0].name, "hold");
  assert.strictEqual(r.conflict, false);
});

ok("配置同步：只配了联动区，MCP 列表自动出现 Ombre", () => {
  const S = { mcpServers: [], ombreUrl: "https://y.example/mcp", ombreToken: "t2",
    ombreConnType: "sse", ombreHeaders: "", ombreTools: [{ name: "breath" }] };
  O.syncOmbreConfig(S, "load");
  assert.strictEqual(S.mcpServers.length, 1);
  assert.strictEqual(S.mcpServers[0].name, "Ombre");
  assert.strictEqual(S.mcpServers[0].token, "t2");
  assert.strictEqual(S.mcpServers[0].connType, "sse");
  assert.strictEqual(S.mcpServers[0].tools[0].name, "breath");
});

ok("配置同步：两份冲突以 MCP 为准并报 conflict，不丢工具", () => {
  const S = { mcpServers: [{ name: "我的ombre", url: "https://new.example/mcp", token: "new" }],
    ombreUrl: "https://old.example/mcp", ombreToken: "old", ombreTools: [{ name: "grow" }] };
  const r = O.syncOmbreConfig(S, "load");
  assert.strictEqual(r.conflict, true);
  assert.strictEqual(S.ombreUrl, "https://new.example/mcp");
  assert.strictEqual(S.ombreToken, "new");
  assert.strictEqual(S.mcpServers[0].tools[0].name, "grow"); // 工具缓存互补不丢
});

ok("配置同步：任一处修改另一处跟随，地址含 ombre 也认", () => {
  const S = { mcpServers: [{ name: "记忆", url: "https://ombre.example/mcp", token: "a" }],
    ombreUrl: "", ombreToken: "", ombreTools: [] };
  assert(O.isOmbreServer(S.mcpServers[0], ""));
  O.syncOmbreConfig(S, "mcp");
  assert.strictEqual(S.ombreToken, "a");
  S.ombreUrl = "https://ombre2.example/mcp"; S.ombreToken = "b";
  O.syncOmbreConfig(S, "ombre");
  assert.strictEqual(S.mcpServers[0].url, "https://ombre2.example/mcp");
  assert.strictEqual(S.mcpServers[0].token, "b");
  assert.strictEqual(S.mcpServers.length, 1); // 不重复建
});

ok("显式指令收紧：疑问句与转述不触发", () => {
  assert.strictEqual(O.explicitCandidate("你别忘了吗？"), null);
  assert.strictEqual(O.explicitCandidate("记住吗？"), null);
  assert.strictEqual(O.explicitCandidate("你还记得薄荷吗？"), null);
  assert.strictEqual(O.explicitCandidate("他昨天说记住这件事来着"), null);
  assert.strictEqual(O.explicitCandidate("记一下薄荷周三浇水"), null); // 只认三种明确说法
  const c = O.explicitCandidate("记住，薄荷每周三浇水，好吗？");
  assert(c && c.body.includes("薄荷每周三浇水") && c.reason === "显式指令");
  assert(O.explicitCandidate("别忘了我们的纪念日是三月十四日"));
});

ok("高情绪门槛：日常亲昵不触发，具体事件才触发", () => {
  assert.strictEqual(O.emotionCandidate("我好想你，永远爱你！！！", "我也想你，爱你，永远陪你！！！"), null);
  assert.strictEqual(O.emotionCandidate("想你想你想你", "想你"), null);
  assert.strictEqual(O.emotionCandidate("呜呜呜好难过好委屈好害怕", "别哭"), null); // 无具体事件
  const c = O.emotionCandidate("我好想你，刚才哭了，你别走", "我不走，我爱你，永远陪你");
  assert(c && c.kind === "emotion" && c.reason.startsWith("高情绪时刻"));
});

ok("队列合并：同日卡片/同源日记合并，显式记忆不按近似合并", () => {
  const day = new Date(2026, 11, 17, 10, 0).getTime();
  const queue = [
    O.cardCandidate({ title: "卡一", body: "七道喜欢青椒鸡丁" }, { ts: day }),
    O.cardCandidate({ title: "卡二", body: "七道怕肥肉多的菜" }, { ts: day + 1000 }),
    O.cardCandidate({ title: "卡三", body: "幽答应冬天一起看雪" }, { ts: day + 2000 }),
    O.diaryCandidate({ title: "晴", body: "日记初版内容", kind: "diary" }, { ts: day }),
    O.diaryCandidate({ title: "晴", body: "日记修订版内容更完整", kind: "diary" }, { ts: day + 3000 }),
    O.explicitCandidate("记住，阳台薄荷每周三浇水", { ts: day }),
    O.explicitCandidate("记住，阳台薄荷每周三记得浇水", { ts: day + 4000 }),
    O.cardCandidate({ title: "次日卡", body: "第二天的提炼" }, { ts: day + 86400000 }),
  ];
  const { queue: merged, removed } = O.mergeQueueCandidates(queue);
  assert.strictEqual(merged.length, 5, JSON.stringify(merged.map(m => m.title)));
  assert.strictEqual(removed, 3);
  const cards = merged.find(m => m.kind === "card" && m.mergedCount === 3);
  assert(cards && cards.body.includes("青椒鸡丁") && cards.body.includes("看雪"));
  const diary = merged.find(m => m.kind === "diary");
  assert(diary.body.includes("修订版") && !diary.body.includes("初版"));
  assert(merged.find(m => m.kind === "explicit"));
});

ok("今日已写回计数：只数今日已发送", () => {
  const now = new Date(2026, 11, 17, 18, 0).getTime();
  const ledger = [
    { hash: "a", status: "sent", ts: now - 3600000 },
    { hash: "b", status: "sent", ts: now - 7200000 },
    { hash: "c", status: "skipped-duplicate", ts: now },
    { hash: "d", status: "sent", ts: now - 86400000 },
  ];
  assert.strictEqual(O.countSentToday(ledger, now), 2);
});

ok("Ombre 单一数据源：工具清单识别、开关镜像、联动区开关为准", () => {
  // 名字/地址都不带 ombre，只在 MCP 列表配过：按 hold+breath_search 认出并补齐联动区
  const S = { ombreUrl: "", ombreToken: "", ombreAuto: true, ombreWriteDiary: false,
    mcpServers: [{ name: "记忆", url: "https://x.example/mcp", token: "tk",
      tools: [{ name: "hold" }, { name: "breath_search" }] }] };
  const r = O.syncOmbreConfig(S, "load");
  assert.strictEqual(S.ombreUrl, "https://x.example/mcp");
  assert.strictEqual(S.ombreToken, "tk");
  assert.strictEqual(S.ombreAuto, true); // 开关以联动区为准，不被条目盖掉
  assert.strictEqual(r.entry.ombreAuto, true); // 镜像对齐
  assert.strictEqual(r.entry.ombreWriteDiary, false);
  // 联动区改开关 -> 条目镜像跟上
  S.ombreAuto = false; O.syncOmbreConfig(S, "ombre");
  assert.strictEqual(S.mcpServers[0].ombreAuto, false);
});


ok("回归：打开自动写回后从 MCP 条目同步，开关不被旧镜像盖回", () => {
  // 复现 v35：地址只配在 MCP 条目、条目镜像 ombreAuto=false，
  // 联动区打开开关 -> sync("ombre") -> 发送时 ombreServer sync("mcp")
  const S = { ombreUrl: "", ombreToken: "", ombreAuto: false,
    mcpServers: [{ name: "Ombre", url: "https://x.example/mcp", token: "tk", ombreAuto: false,
      tools: [{ name: "hold" }, { name: "breath_search" }] }] };
  S.ombreAuto = true; O.syncOmbreConfig(S, "ombre");
  assert.strictEqual(S.mcpServers[0].ombreAuto, true); // 地址为空也要镜像开关
  O.syncOmbreConfig(S, "mcp"); // ombreServer() 补齐地址走的路径
  assert.strictEqual(S.ombreAuto, true); // 不被条目旧值盖回
  assert.strictEqual(S.ombreUrl, "https://x.example/mcp");
  // 条目镜像被外部改成旧值时，同步也不反向覆盖联动区
  S.mcpServers[0].ombreAuto = false; O.syncOmbreConfig(S, "mcp");
  assert.strictEqual(S.ombreAuto, true);
  assert.strictEqual(S.mcpServers[0].ombreAuto, true); // 镜像被对齐回来
});

ok("触发原因去重：多次合并与旧条目显示都不重复", () => {
  assert.strictEqual(O.dedupeReason("做梦提炼；摘要提炼；做梦提炼；做梦提炼"), "做梦提炼；摘要提炼");
  const a = O.makeCandidate({ kind: "card", title: "甲", body: "正文甲".repeat(50), reason: "做梦提炼；摘要提炼", ts: 1000 });
  const b = O.makeCandidate({ kind: "card", title: "乙", body: "正文乙".repeat(50), reason: "做梦提炼", ts: 2000 });
  const m = O.mergeCandidates(a, b);
  assert.strictEqual(m.reason, "做梦提炼；摘要提炼");
  const m2 = O.mergeCandidates(m, b);
  assert.strictEqual(m2.reason, "做梦提炼；摘要提炼");
});

ok("队列条目数据完整：显示预览截断不影响正文与写回内容", () => {
  const long = "完整正文".repeat(200); // 800 字，远超 160 字预览
  const c = O.makeCandidate({ kind: "card", title: "长条目", body: long, reason: "做梦提炼" });
  assert.strictEqual(c.body, long);
  assert.ok(c.content.includes(long), "实际写回 Ombre 的 content 含全文");
  const merged = O.mergeCandidates(c, O.makeCandidate({ kind: "card", title: "另一条", body: "补充内容", reason: "摘要提炼" }));
  assert.ok(merged.body.includes(long) && merged.content.includes(long), "合并后仍含全文");
});


ok("v51 ledger 已 sent 的队列条目不发送，云合并复活也清掉", () => {
  const diary = {id:"diary-2026-12-17", date:"2026-12-17", title:"搬家日",
    body:"今天搬进新家。", ts:1000, updatedAt:1000};
  const cand = O.diaryCandidate(diary);
  const ledger = [{hash:cand.hash, status:"sent", title:cand.title, ts:2000,
    sourceKey:cand.sourceKey, fullBodyHash:cand.fullBodyHash, diaryId:cand.diaryId}];
  assert.strictEqual(O.candidateLedgerState(cand, ledger).state, "sent");
  const pruned = O.pruneQueueAgainstLedger([cand], ledger);
  assert.strictEqual(pruned.queue.length, 0);
  assert.strictEqual(pruned.removed.length, 1);
  // 同日记未改：sourceKey + fullBodyHash 稳定，即使标题变化也跳过
  const sameBody = O.diaryCandidate({...diary, title:"改名", updatedAt:3000});
  assert.strictEqual(sameBody.sourceKey, cand.sourceKey);
  assert.strictEqual(O.candidateLedgerState(sameBody, ledger).state, "sent");
  // 正文改了：识别修订版，不冒充未发送新日记
  const revised = O.diaryCandidate({...diary, body:"今天搬进新家，还补了一段。", updatedAt:4000});
  assert.strictEqual(O.candidateLedgerState(revised, ledger).state, "revised-diary");
});

ok("v51 合并成分已 sent 不重发已发送正文，只留未发送余项", () => {
  const a = O.makeCandidate({kind:"card", title:"甲", body:"甲正文".repeat(30), ts:1000});
  const b = O.makeCandidate({kind:"card", title:"乙", body:"乙正文".repeat(30), ts:2000});
  const merged = O.mergeCandidates(a, b);
  assert.ok(merged.componentHashes.includes(a.hash) && merged.componentHashes.includes(b.hash));
  const ledger = [{hash:a.hash, status:"sent", ts:3000}];
  assert.strictEqual(O.candidateLedgerState(merged, ledger).state, "partial");
  const pruned = O.pruneQueueAgainstLedger([merged], ledger);
  assert.strictEqual(pruned.queue.length, 1);
  assert.strictEqual(pruned.queue[0].hash, b.hash, "只保留未发送的乙");
  assert.ok(!pruned.queue[0].body.includes("甲正文"));
  const bothSent = O.pruneQueueAgainstLedger([merged],
    [{hash:a.hash, status:"sent"}, {hash:b.hash, status:"sent"}]);
  assert.strictEqual(bothSent.queue.length, 0);
  // 旧合并条目无 components：整条暂停，不冒险重发
  const legacy = {...merged, components:[]};
  const held = O.pruneQueueAgainstLedger([legacy], ledger);
  assert.strictEqual(held.queue.length, 1);
  assert.ok(held.queue[0].blockedReason.includes("暂停发送"));
});

ok("v51 状态文案随队列变化，有待写回绝不显示队列已清空", () => {
  assert.strictEqual(O.ombreStatusText([{id:"x"}], "最近一次写回成功 19:34。队列已清空。"),
    "待写回 1 条，尚未清空。");
  assert.strictEqual(O.ombreStatusText([], "队列已清空。"), "队列已清空。");
});


ok("v51 dropped 墓碑：删除后复活不发送，重新保存的新候选可入队", () => {
  const old = O.makeCandidate({kind:"explicit", title:"旧", body:"旧内容", enqueuedAt:1000});
  const ledger = [{hash:old.hash, status:"dropped", ts:2000}];
  assert.strictEqual(O.candidateLedgerState(old, ledger).state, "dropped");
  const fresh = O.makeCandidate({kind:"explicit", title:"旧", body:"旧内容", enqueuedAt:3000});
  assert.strictEqual(O.candidateLedgerState(fresh, ledger).state, "none");
  assert.strictEqual(O.countSentToday([{hash:"a", status:"sent", ts:Date.now()},
    {hash:"b", status:"sent", ts:Date.now(), mergedInto:"a"}]), 1);
});

ok("v51 合并不丢尾巴：同前缀独有尾巴与日记全文+增量都保留", () => {
  const prefix = "共同前缀".repeat(30);
  const a = O.makeCandidate({kind:"card", title:"甲", body:prefix, ts:1000});
  const b = O.makeCandidate({kind:"card", title:"乙", body:prefix + "独有尾巴", ts:2000});
  assert.ok(O.mergeCandidates(a, b).body.includes("独有尾巴"));
  const full = O.diaryCandidate({id:"diary-x", date:"2026-12-20", title:"晴", body:"前半段。", ts:1000});
  const delta = O.diaryCandidate({id:"diary-x", date:"2026-12-20", title:"晴",
    body:"前半段。后半段。", ts:1000, updatedAt:2000}, {previousBody:"前半段。"});
  assert.strictEqual(delta.body, "后半段。");
  assert.strictEqual(O.mergeCandidates(full, delta).body, "前半段。后半段。");
  const forced = {...full, forceSend:true};
  assert.strictEqual(O.pruneQueueAgainstLedger([forced],
    [{hash:full.hash, status:"sent"}]).queue.length, 1, "用户确认仍要发送时不被 prune 吞掉");
});


ok("v51 日记连续续写合并与成分计数不丢未发送增量", () => {
  const full = O.diaryCandidate({id:"diary-y", date:"2026-12-20", title:"晴", body:"前半。", ts:1000});
  const d1 = O.diaryCandidate({id:"diary-y", date:"2026-12-20", title:"晴",
    body:"前半。增量一。", ts:1000, updatedAt:2000}, {previousBody:"前半。"});
  const d2 = O.diaryCandidate({id:"diary-y", date:"2026-12-20", title:"晴",
    body:"前半。增量一。增量二。", ts:1000, updatedAt:3000},
    {previousBody:"前半。增量一。"});
  const merged = O.mergeCandidates(O.mergeCandidates(full, d1), d2);
  assert.strictEqual(merged.body, "前半。增量一。增量二。");
  const deltas = O.mergeCandidates(d1, d2);
  assert.strictEqual(deltas.body, "增量一。增量二。");
  const ledger = [{hash:d1.hash, status:"sent", ts:4000}];
  assert.strictEqual(O.candidateLedgerState(deltas, ledger).state, "partial");
  const pruned = O.pruneQueueAgainstLedger([deltas], ledger);
  assert.strictEqual(pruned.queue.length, 1);
  assert.strictEqual(pruned.queue[0].body, "增量二。");
  assert.strictEqual(O.shouldMerge({...d1, forceSend:true}, d2), false);
});

console.log(`\n全部 ${passed} 组测试通过`);
