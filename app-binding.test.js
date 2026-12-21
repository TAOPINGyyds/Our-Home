"use strict";
/* 设置页绑定顺序回归：v45 前 bindOmbreSettings 在 layout 挂到页面前调用，
   $("#ombreUrl") 查不到直接返回，自动写回开关/重试/委托全没绑上——
   点开关只变外观，展开队列渲染按旧状态把开关打回关闭，点重试没反应。
   这里钉住顺序与兜底，防再犯。 */
const assert = require("assert");
const fs = require("fs");
const src = fs.readFileSync(__dirname + "/app.js", "utf8");
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log("✓", name); };

ok("bindOmbreSettings 在 layout 挂到页面之后调用", () => {
  const appendAt = src.indexOf("page.appendChild(layout)");
  const bindAt = src.indexOf("bindOmbreSettings();", appendAt);
  assert.ok(appendAt > 0, "找不到 page.appendChild(layout)");
  assert.ok(bindAt > appendAt, "bindOmbreSettings 必须在 layout 挂载后调用");
  // 挂载前不许再有一次调用（函数定义不算）
  const early = src.slice(0, appendAt).match(/^\s*bindOmbreSettings\(\);/m);
  assert.strictEqual(early, null, "layout 挂载前不许调用 bindOmbreSettings");
});

ok("委托兜底在 bindOmbreSettings 提前返回之前安装", () => {
  const fnAt = src.indexOf("function bindOmbreSettings()");
  const body = src.slice(fnAt, fnAt + 800);
  const delegationAt = body.indexOf("setupOmbreDelegation()");
  const earlyReturnAt = body.indexOf("if(!url) return;");
  assert.ok(delegationAt > 0 && earlyReturnAt > delegationAt,
    "setupOmbreDelegation 必须在 if(!url) return 之前");
});

ok("重试与开关处理都有明确反馈路径", () => {
  assert.ok(src.includes("正在发送待写回队列"), "重试点下立刻提示");
  assert.ok(src.includes("自动写回已开启"), "开关打开有提示");
  assert.ok(src.includes("S._ombreAutoAt = Date.now()"), "开关改动记时间防云端盖回");
});


ok("v50 原始上下文只记正常聊天：streamFromGateway fetch 前记录，图片理解不记", () => {
  const calls = [...src.matchAll(/recordContextLog\(/g)];
  assert.strictEqual(calls.length, 2, "一处调用 + 一处定义，不许再多");
  const streamAt = src.indexOf("async function streamFromGateway");
  const callAt = src.indexOf("recordContextLog(payload, beforeIdx");
  const fetchAt = src.indexOf('const resp = await fetch(url', streamAt);
  assert.ok(streamAt > 0 && callAt > streamAt && fetchAt > callAt,
    "记录必须在 streamFromGateway 内、fetch 之前");
  const visionAt = src.indexOf("async function describeLatestImage");
  const visionEnd = src.indexOf("async function replyFromYou", visionAt);
  assert.ok(!src.slice(visionAt, visionEnd).includes("recordContextLog("),
    "图片理解请求不许进查看器冒充聊天记录");
  assert.ok(src.includes('target ? "reroll" : toolDepth ? "tool" : "chat"'),
    "记录种类由 target/toolDepth 透传");
  assert.ok(src.includes("Promise.race([contextLogChain"),
    "打开查看器前等落盘链，刚失败也能看到记录");
});

ok("v50 上下文入序与锚点接线：historyForApi 排序副本、锚点进首块、版本一致", () => {
  const histAt = src.indexOf("function historyForApi");
  const hist = src.slice(histAt, histAt + 2600);
  assert.ok(hist.includes("ChatCore.sortContextMessages(beforeIdx == null ? messages"),
    "historyForApi 必须对 scope 副本排序");
  assert.ok(hist.includes("ChatCore.contextTimeAnchor(scope"),
    "时间锚点必须进背景首块");
  assert.ok(src.includes('const APP_VERSION = "v54"'), "APP_VERSION 须为 v54");
  const sw = fs.readFileSync(__dirname + "/sw.js", "utf8");
  assert.ok(sw.includes('const CACHE = "you-home-v54"'), "sw CACHE 须与 APP_VERSION 一致");
});

console.log(`app-binding: ${passed} 组通过`);

ok("v50 产物审查必须改：空闲无条件重排、查看器读出再脱敏、等待有上限", () => {
  assert.ok(src.includes("if(!sending){\n      const orderBefore"),
    "pullPushQueue 空闲时无条件重排，纠正发送中拉到的迟到消息");
  assert.ok(src.includes("r.payload = ChatCore.redactPayload(r.payload)"),
    "查看器读出存量记录后必须再脱敏");
  assert.ok(src.includes("Promise.race([contextLogChain, sleep(1500)])"),
    "打开查看器等待落盘链必须有上限，防无反馈挂住");
});

ok("v51 导出不假报：壳内不下载、取消停兜底、复制失败开弹层", () => {
  // jsdom 不可用：分层行为由 chat-core 纯函数单测覆盖，这里钉接线与文案。
  assert.strictEqual((src.match(/async function copyText\(/g) || []).length, 1,
    "copyText 只许一处定义");
  assert.strictEqual((src.match(/function downloadFile\(/g) || []).length, 1,
    "downloadFile 只许一处定义");
  assert.ok(src.includes("ChatCore.planExportRoute({chars, bytes, ...env, canShareFiles, canShareText})"),
    "shareOrDownload 必须走纯路由决策");
  assert.ok(src.includes('status:"download-triggered"') && src.includes("已开始下载"),
    "下载只能报已开始，不能报已导出/已保存");
  assert.ok(!src.includes("已通过系统分享导出") && !src.includes("已导出；若未见下载提示"),
    "旧假报文案必须删净");
  assert.ok(src.includes('status:"cancelled"') && src.includes("已取消分享"),
    "用户取消分享须区分并停止兜底");
  assert.ok(src.includes("openExportModal(name, value, type, opts)"),
    "复制失败/超大内容须进选择弹层");
  assert.ok(src.includes("exportInFlight"), "连点导出须有防重入");
  const bridge = fs.readFileSync(__dirname + "/native-bridge.js", "utf8");
  assert.ok(bridge.includes("P.Share.share") && bridge.includes("shareText"),
    "Capacitor 壳须暴露已打包的 Share 插件");
});

ok("v51 导出弹层安全：正文走 DOM value、关闭清 DOM、查看器可复制 Markdown", () => {
  assert.ok(src.includes("ta.value = value; // DOM 属性赋值，正文不进 innerHTML"),
    "导出正文禁止拼进 innerHTML");
  assert.ok(src.includes("clearExportModal()") && src.includes('$("#modalBody").replaceChildren()'),
    "关闭/替换弹层须清掉敏感正文");
  assert.ok(src.includes("data-ctx-copy-md") && src.includes('id="ctxCopyMdBtn"'),
    "原始上下文列表与详情都须有复制 Markdown");
  assert.ok(src.includes("copyExportText(fileName") && src.includes("onBack:()=>openDetail(r)"),
    "详情导出弹层须能返回详情");
  assert.ok(src.includes("splitExportText") && src.includes("逐段复制")
    && src.includes("原始上下文不进云同步"),
    "超大内容必须分段复制，且不能把浏览器导出说成无条件出路");
});

ok("v51 相邻导出同路由：备份/记忆/文本附件不静默失败", () => {
  for(const needle of ['shareOrDownload("you-home-backup.json"',
      'shareOrDownload("you-memory.json"', 'shareOrDownload("you-memory.md"',
      "return shareOrDownload(a.name", "return shareOrDownload(name || \"文件\""])
    assert.ok(src.includes(needle), "导出调用点须走统一路由：" + needle);
  assert.ok(src.includes("应用内无法直接保存这个附件"),
    "二进制附件在壳内须诚实提示，不能假报已保存");
  assert.ok(!src.includes('toast("已保存「"'), "附件下载不许假报已保存");
});

ok("v51 Ombre 防重复接线：发送前查 ledger、isError 不算成功、失败可见", () => {
  assert.ok(src.includes("pruneOmbreQueueAgainstLedger")
    && src.includes("candidateLedgerState(cand, ombreLedger)"),
    "载入/云合并/发送前都须按 ledger 清理队列");
  assert.ok(src.includes("found.isError") && src.includes("r.isError"),
    "MCP 工具 isError 不得当成发送成功");
  assert.ok(src.includes("已尝试") && src.includes("上次失败")
    && src.includes("ombreStatusText(ombreQueue, ombreStatus)"),
    "失败次数/原因与状态文案须与当前队列一致");
  assert.ok((src.match(/OC\.diaryCandidate\(v[,)]/g) || []).length >= 3,
    "手动保存、幽写日记、幽改日记都须走同一入队去重");
});

ok("v52 背景瘦身接线：MCP去重共用、能力独立块、日记去重、事实排序", () => {
  const src = fs.readFileSync(__dirname + "/app.js", "utf8");
  assert.ok(src.includes("ActionCore.dedupeMcpServers(mcpCandidates())"));
  assert.ok(src.includes("ChatCore.dedupeDiaryFeed(diary, OC.textOverlap).slice(0,3)"));
  assert.ok(src.includes("MC.rankFacts("));
  assert.ok(src.includes('const APP_VERSION = "v54"'));
  const act = fs.readFileSync(__dirname + "/action-core.js", "utf8");
  assert.ok(act.includes("【能力清单】"));
});
console.log("app-binding v52 测试全过");

ok("v53 连发待发接线：决策分发、outbox 隔离、整批只回一次", () => {
  assert.ok(src.includes("ChatCore.composerDecision("), "发送走统一决策");
  assert.ok(src.includes('decision === "flush") return flushOutbox()'), "空输入才整批发出");
  assert.ok(src.includes('kvSet("outbox", outbox)'), "待发独立存 kv，不进 messages 表");
  assert.ok(src.includes("moveOutboxToMessages(sent, remaining)"), "整批原子搬运");
  const flushAt = src.indexOf("async function flushOutbox()");
  const flushBody = src.slice(flushAt, flushAt + 1600);
  assert.strictEqual((flushBody.match(/replyFromYou\(\)/g) || []).length, 1,
    "整批只触发一次回复");
  assert.ok(flushBody.includes("if(flushing || sending || !outbox.length) return;"),
    "生成中/发出中防重复");
  assert.ok(src.includes('id="sendBadge"') === false, "徽标在 index.html 不在 app.js");
  assert.ok(src.includes("发送待发 "), "按钮文案含待发条数");
});

ok("v53 时间前缀修复接线：标注带 role、背景明令禁止、输出剥离", () => {
  assert.ok(src.includes("m.ts, m.role)"), "historyForApi 按 role 决定是否标注");
  assert.ok(src.includes("回复正文不要输出时间前缀"), "背景资料明令禁止模仿标注");
  assert.ok((src.match(/stripLeadingTimestamp/g) || []).length >= 2,
    "流式显示与最终正文都剥离");
});

ok("v54 上下文组装接线：文件首轮全文、最新句锚点、去假回复、能力前置", () => {
  assert.ok(src.includes("ChatCore.planHistoryAssembly(recent)"),
    "historyForApi 须走组装计划");
  assert.ok(src.includes("includeFiles: assembly.fileFull[i]"),
    "文件全文按计划带入，不再最近一份永带");
  assert.ok(!src.includes("lastFileIdx"), "旧 lastFileIdx 逻辑删净");
  assert.ok(src.includes("ChatCore.appendLatestAnchor(content)"),
    "最新本人消息加锚点");
  assert.ok(!src.includes("嗯，我都记着"), "假 assistant 回复删净");
  assert.ok(src.includes("[capabilityBlock, vaultBlock, ...blocks]"),
    "能力清单与私藏说明前置且稳定");
  assert.ok(src.includes("是背景资料，不是对话"), "背景块明确标注不是对话");
});
console.log("app-binding v54 测试全过");
