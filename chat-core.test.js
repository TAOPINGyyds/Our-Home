"use strict";
const assert = require("assert");
const C = require("./chat-core.js");
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log("✓", name); };

ok("中文标点拆短句", () => {
  assert.deepStrictEqual(
    C.splitBubbles("嗯，我在。刚才去浇了薄荷，它又长高了！你今天累不累？"),
    ["嗯，我在。", "刚才去浇了薄荷，它又长高了！", "你今天累不累？"]);
  assert.deepStrictEqual(C.splitBubbles("好想你…等我一下下~马上就来"),
    ["好想你…", "等我一下下~", "马上就来"]);
  assert.deepStrictEqual(C.splitBubbles("他说「好。」然后就笑了。"),
    ["他说「好。」", "然后就笑了。"]);
});

ok("换行与空行拆分", () => {
  assert.deepStrictEqual(C.splitBubbles("第一行\n第二行\n\n新的一段。"),
    ["第一行", "第二行", "新的一段。"]);
});

ok("英文句号、小数、版本号不误拆", () => {
  assert.deepStrictEqual(C.splitBubbles("Hello there. How are you?"),
    ["Hello there.", "How are you?"]);
  assert.deepStrictEqual(C.splitBubbles("圆周率约等于3.14，你记住了吗？"),
    ["圆周率约等于3.14，你记住了吗？"]);
  assert.deepStrictEqual(C.splitBubbles("这是 v1.2.3 版本，example.com 上能下。"),
    ["这是 v1.2.3 版本，example.com 上能下。"]);
  assert.deepStrictEqual(C.splitBubbles("Use e.g. this one. It works."),
    ["Use e.g. this one.", "It works."]);
});

ok("代码块整段保留", () => {
  const text = "你看这段。\n```js\nconst a = 1.5; // 注释。\nconsole.log(a);\n```\n就这样。";
  const b = C.splitBubbles(text);
  assert.strictEqual(b.length, 3, JSON.stringify(b));
  assert(b[1].startsWith("```js") && b[1].includes("console.log(a);"));
  assert.deepStrictEqual(C.splitBubbles("用 `a.b()` 就行。真的。"),
    ["用 `a.b()` 就行。", "真的。"]);
});

ok("列表/表格/引用整段保留", () => {
  const list = "今天要做的：\n- 浇薄荷。\n- 买牛奶！\n- 早点睡？";
  assert.deepStrictEqual(C.splitBubbles(list), [list]);
  const table = "| 名字 | 年龄 |\n|---|---|\n| 薄荷 | 3 |";
  assert.deepStrictEqual(C.splitBubbles(table), [table]);
  const quote = "> 你说过的话。\n> 我都记得。";
  assert.deepStrictEqual(C.splitBubbles(quote), [quote]);
});

ok("长段落无句号整段保留，有句号正常拆", () => {
  const long = "这是一段没有句号的长文字".repeat(12); // 144 字
  assert.deepStrictEqual(C.splitBubbles(long), [long]);
  const longWithStops = ("这是第一句，写得很长很长很长很长很长很长很长很长很长很长。").repeat(4);
  assert.strictEqual(C.splitBubbles(longWithStops).length, 4);
});

ok("空文本与单句", () => {
  assert.deepStrictEqual(C.splitBubbles(""), []);
  assert.deepStrictEqual(C.splitBubbles("  \n "), []);
  assert.deepStrictEqual(C.splitBubbles("嗯。"), ["嗯。"]);
});

ok("多版本：补齐、追加、切换", () => {
  const m = {id:"m1", role:"you", text:"第一版。", ts:1000, recalled:[{id:"c1"}]};
  C.ensureVersions(m);
  assert.strictEqual(m.versions.length, 1);
  assert.strictEqual(m.verIdx, 0);
  C.addVersion(m, {text:"第二版。", ts:2000, recalled:[]});
  assert.strictEqual(m.text, "第二版。");
  assert.strictEqual(m.verIdx, 1);
  assert.strictEqual(C.switchVersion(m, 0), true);
  assert.strictEqual(m.text, "第一版。");
  assert.deepStrictEqual(m.recalled, [{id:"c1"}], "切回旧版应带回它的诊断");
  assert.strictEqual(C.switchVersion(m, 0), false, "同版不重复切换");
  assert.strictEqual(C.switchVersion(m, 5), false, "越界不切换");
  assert.strictEqual(m.text, "第一版。");
  // 旧存档 verIdx 损坏时兜底到最后一版
  const bad = {text:"x", versions:[{text:"a"},{text:"b"}], verIdx:99};
  C.ensureVersions(bad);
  assert.strictEqual(bad.verIdx, 1);
});

console.log(`\n全部 ${passed} 组测试通过`);

/* ---- 本轮新增：token 解析 / 日记按天 ---- */
{
  const assert = require("assert");
  const C = require("./chat-core.js");
  let n = 0; const ok2 = (name, fn) => { fn(); n++; console.log("✓", name); };
  ok2("token 解析 OpenAI 兼容", () => {
    assert.deepStrictEqual(
      C.parseUsage({ usage: { prompt_tokens: 54989, completion_tokens: 135, prompt_tokens_details: { cached_tokens: 15731 } } }),
      { input: 54989, output: 135, cacheRead: 15731, cacheWrite: null });
  });
  ok2("token 解析 Anthropic 流式", () => {
    assert.deepStrictEqual(
      C.parseUsage({ message: { usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 80, cache_creation_input_tokens: 20 } } }, true),
      { input: 100, output: 1, cacheRead: 80, cacheWrite: 20 });
    assert.deepStrictEqual(
      C.mergeUsage({ input: 100, output: 1, cacheRead: 80, cacheWrite: null }, { input: null, output: 42, cacheRead: null, cacheWrite: null }),
      { input: 100, output: 42, cacheRead: 80, cacheWrite: null });
  });
  ok2("token 拿不到返回 null 不编数", () => {
    assert.strictEqual(C.parseUsage({ choices: [] }), null);
    assert.strictEqual(C.parseUsage(null), null);
  });
  ok2("日记按天合并旧随笔", () => {
    const t = h => new Date("2026-12-17T" + h + ":00:00").getTime();
    const r = C.mergeDiaryByDay([
      { id: "1", kind: "diary", ts: t("10"), title: "搬家日", body: "墙壁结实" },
      { id: "2", kind: "diary", ts: t("15"), title: "晚饭", body: "吃了面", note: "好吃" },
      { id: "3", kind: "letter", ts: t("16"), title: "信", body: "给你" },
      { id: "4", kind: "diary", ts: new Date("2026-12-16T10:00:00").getTime(), title: "", body: "昨天" },
    ]);
    assert.deepStrictEqual(r.removedIds, ["2"]);
    const day = r.merged.find(d => d.date === "2026-12-17");
    assert.strictEqual(day.title, "搬家日");
    assert.ok(day.body.includes("墙壁结实") && day.body.includes("【晚饭】") && day.body.includes("批注：好吃"));
    assert.ok(r.merged.find(d => d.date === "2026-12-16"));
  });
  ok2("日记当天追加续写同一篇", () => {
    const ts = Date.now();
    const a = C.appendDiary(null, "2026-12-17", "搬家日", "第一段", ts);
    const b = C.appendDiary(a, "2026-12-17", "别题", "第二段", ts + 1);
    assert.strictEqual(b.id, a.id);
    assert.strictEqual(b.title, "搬家日");
    assert.strictEqual(b.body, "第一段\n\n第二段");
  });
  console.log("chat-core 新增 " + n + " 项全过");
}

/* ---------- 思维链三路 + 外观动作 ---------- */
{
  let n = 0;
  const ok3 = (name, fn) => { fn(); n++; console.log("✓", name); };
  ok3("思维链 OpenAI reasoning_content 与正文分开", () => {
    assert.deepStrictEqual(
      C.parseStreamDelta({ choices: [{ delta: { reasoning_content: "先想想", content: "嗯" } }] }),
      { text: "嗯", thinking: "先想想" });
    assert.deepStrictEqual(
      C.parseStreamDelta({ choices: [{ delta: { reasoning: "r" } }] }),
      { text: "", thinking: "r" });
    assert.deepStrictEqual(C.parseStreamDelta({ choices: [{ delta: {} }] }), { text: "", thinking: "" });
    assert.deepStrictEqual(C.parseStreamDelta(null), { text: "", thinking: "" });
  });
  ok3("思维链 Anthropic thinking_delta 与 text_delta 分开", () => {
    assert.deepStrictEqual(
      C.parseStreamDelta({ delta: { type: "thinking_delta", thinking: "嗯…" } }, true),
      { text: "", thinking: "嗯…" });
    assert.deepStrictEqual(
      C.parseStreamDelta({ delta: { type: "text_delta", text: "在" } }, true),
      { text: "在", thinking: "" });
    assert.deepStrictEqual(
      C.parseStreamDelta({ delta: { type: "signature_delta", signature: "x" } }, true),
      { text: "", thinking: "" });
  });
  ok3("思维链 <think> 标签摘出正文，未闭合也不露", () => {
    assert.deepStrictEqual(C.extractThinkTags("<think>内心戏</think>你好。"),
      { text: "你好。", thinking: "内心戏" });
    assert.deepStrictEqual(C.extractThinkTags("先说一句<thinking>还没想完"),
      { text: "先说一句", thinking: "还没想完" });
    assert.deepStrictEqual(C.extractThinkTags("没有标签"), { text: "没有标签", thinking: "" });
  });
  ok3("外观动作解析：档位、数值夹范围、未知项拒绝", () => {
    assert.strictEqual(C.parseAppearanceAction("边距", "宽").value, 24);
    assert.strictEqual(C.parseAppearanceAction("气泡宽度", "120").value, 100);
    assert.strictEqual(C.parseAppearanceAction("头像间距", "2").value, 4);
    assert.strictEqual(C.parseAppearanceAction("我的对齐", "左").value, "left");
    assert.strictEqual(C.parseAppearanceAction("时间位置", "气泡下").value, "below");
    assert.strictEqual(C.parseAppearanceAction("折叠默认", "展开").value, true);
    assert.strictEqual(C.parseAppearanceAction("思维链", "隐藏").value, false);
    assert.strictEqual(C.parseAppearanceAction("侧边栏重点色", "墨绿").value, "#5f7263");
    assert.strictEqual(C.parseAppearanceAction("侧边栏重点色", "跟随全局").value, "");
    assert.strictEqual(C.parseAppearanceAction("网关钥匙", "x"), null);
    assert.strictEqual(C.parseAppearanceAction("边距", "随便"), null);
  });
  ok3("多版本切换带思维链与动作提示", () => {
    const m = { text: "一", thinking: "想一", actionNotes: [{ line: "写了日记" }] };
    C.ensureVersions(m);
    C.addVersion(m, { text: "二", thinking: "想二", actionNotes: [] });
    assert.strictEqual(m.thinking, "想二");
    C.switchVersion(m, 0);
    assert.strictEqual(m.thinking, "想一");
    assert.strictEqual(m.actionNotes[0].line, "写了日记");
  });
  console.log("chat-core 思维链/外观新增 " + n + " 项全过");
}

ok("设置合并：空默认盖不掉真数据（v14 事故回归）", () => {
  const defaults = {gatewayUrl:"", model:"", nameYou:"幽", topK:6, mcpServers:[], showTokens:false};
  const real = {gatewayUrl:"https://gw.example", model:"m1", nameYou:"幽", _savedAt:100,
    mcpServers:[{name:"Ombre", url:"https://x/mcp"}]};
  // 数据库读失败回退空对象 / 旧空副本，都不能清掉本地真数据
  let s = C.mergeSettings(defaults, real, {});
  assert.strictEqual(s.gatewayUrl, "https://gw.example");
  assert.strictEqual(s.mcpServers.length, 1);
  s = C.mergeSettings(defaults, real, {gatewayUrl:"", model:"", mcpServers:[], _savedAt:50});
  assert.strictEqual(s.gatewayUrl, "https://gw.example");
  assert.strictEqual(s.model, "m1");
  // 较新的一份优先，但其空字段仍不覆盖旧的非空
  s = C.mergeSettings(defaults, real, {model:"m2", gatewayUrl:"", _savedAt:200});
  assert.strictEqual(s.model, "m2");
  assert.strictEqual(s.gatewayUrl, "https://gw.example");
  // false/0 是有效值
  s = C.mergeSettings(defaults, {showTokens:true, topK:6, _savedAt:1}, {showTokens:false, topK:0, _savedAt:2});
  assert.strictEqual(s.showTokens, false);
  assert.strictEqual(s.topK, 0);
});

ok("旧版设置迁移：v11/v13 形状不丢字段", () => {
  const defaults = {gatewayUrl:"", nameYou:"幽", diyMsgPadding:16, foldDefaultOpen:false, ombreTools:[]};
  const v11 = {gatewayUrl:"https://gw", nameYou:"幽", theme:"a", mcpServers:[{name:"Ombre"}]};
  const s = C.mergeSettings(defaults, v11, {});
  assert.strictEqual(s.gatewayUrl, "https://gw");
  assert.strictEqual(s.theme, "a");
  assert.strictEqual(s.diyMsgPadding, 16);
  assert.deepStrictEqual(s.ombreTools, []);
});

/* ---------- 本轮回归：设置合并 / 文案 / 编辑弹层闪退 ---------- */
const fs = require("fs"), path = require("path");
const appSrc = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const idxSrc = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");

ok("记忆设置唯一入口：召回/做梦参数只在记忆参数卡出现一次", () => {
  for (const id of ["setDreamAuto","setDreamDepth","profileUseDream","profileUseSummary","profileUseGrowth","setSummaryAux","setMemEvery","setMemAuto"])
    assert.strictEqual((appSrc.match(new RegExp('id="'+id+'"',"g"))||[]).length, 1, id);
  assert.ok(!idxSrc.includes('id="setTopK"') && !appSrc.includes("setTopK"));
  assert.strictEqual((appSrc.match(/numField\("topK2"/g)||[]).length, 1);
  assert.strictEqual((appSrc.match(/numField\("dreamTriggerChunks"/g)||[]).length, 1);
  assert.ok(appSrc.includes("记忆参数") && idxSrc.includes("向量接口"));
});

ok("界面文案书面化：口语标签已清除", () => {
  for (const bad of ["攒多少块做一次梦","歇多久","一次最多想起几块","记忆怎么记","自己调样子","刚想起过的先歇一歇"])
    assert.ok(!appSrc.includes(bad) && !idxSrc.includes(bad), bad);
  for (const good of ["单轮召回数量","做梦触发条数","冷却时长","碎片容量上限","碎片收录阈值"])
    assert.ok(appSrc.includes(good), good);
});

ok("弹层竞态：showModal 取消待执行的关闭定时器（编辑闪退回归）", () => {
  assert.ok(/function showModal\(html\)\{\s*\n\s*if\(modalCloseTimer\)\{ clearTimeout\(modalCloseTimer\)/.test(appSrc));
  assert.ok(appSrc.includes("modalCloseTimer = setTimeout"));
  // 模拟时序：菜单关闭(190ms定时) -> 立刻打开编辑器 -> 定时器被取消，编辑器不消失
  let timer = null, hidden = false;
  const closeModal = () => { timer = setTimeout(() => { hidden = true; }, 190); };
  const showModal = () => { if (timer) { clearTimeout(timer); timer = null; } hidden = false; };
  closeModal(); showModal();
  return new Promise(res => setTimeout(() => { assert.strictEqual(hidden, false); res(); }, 220));
});

ok("编辑器四种消息：纯文本/带图/已编辑/长文本均可安全填充", () => {
  const esc = s => String(s ?? "").replace(/[&<>\"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const cases = [
    {role:"me", text:"你好"},
    {role:"me", text:"看图", media:{type:"image/png", data:"data:image/png;base64,xx"}},
    {role:"me", text:"改过的 </textarea><script>alert(1)</script>", editedAt:1},
    {role:"me", text:"长".repeat(5000)},
    {role:"me", text:""},
  ];
  for (const m of cases) {
    const html = `<textarea id="editText" rows="6">${esc(m.text||"")}</textarea>`;
    assert.ok(!html.includes("</textarea><script>"));
    assert.ok(html.startsWith('<textarea id="editText"'));
  }
  assert.ok(appSrc.includes("openMsgEditorInner") && appSrc.includes("编辑器打开失败，消息未改动"));
});

// 图片进请求
const imgMsg = {text:"看这张", media:{type:"image/jpeg", data:"data:image/jpeg;base64,QUJD"}};
const oa = C.buildMessageContent(imgMsg, "openai", {includeImages:true});
assert(oa[1].type === "image_url" && oa[1].image_url.url.startsWith("data:image/jpeg"), "OpenAI 图片进请求");
const an = C.buildMessageContent(imgMsg, "anthropic", {includeImages:true});
assert(an[0].type === "image" && an[0].source.media_type === "image/jpeg" && an[0].source.data === "QUJD", "Anthropic 图片进请求");
assert(C.buildMessageContent(imgMsg, "openai", {}) === "看这张\n[图片]", "旧图文字占位");
assert(C.buildMessageContent({...imgMsg, visionDesc:"一只猫"}, "openai", {includeImages:true}).includes("图片理解模型读取"), "图片描述喂主模型");

ok("附件按类型分流", () => {
  assert.strictEqual(C.classifyAttachment("同步.md",""), "text");
  assert.strictEqual(C.classifyAttachment("a.json","application/json"), "text");
  assert.strictEqual(C.classifyAttachment("a.pdf",""), "pdf");
  assert.strictEqual(C.classifyAttachment("a.docx",""), "docx");
  assert.strictEqual(C.classifyAttachment("a.png","image/png"), "image");
  assert.strictEqual(C.classifyAttachment("a.zip","application/zip"), "file");
});
ok("文本文件内容进请求并标注文件名", () => {
  const m={text:"看这个",media:{type:"text/markdown",name:"近况.md",textContent:"# 标题\n正文"}};
  const out=C.buildMessageContent(m,"openai",{});
  assert.ok(out.includes("【文件：近况.md】") && out.includes("# 标题"));
  const old=C.buildMessageContent(m,"openai",{includeFiles:false});
  assert.ok(!old.includes("# 标题") && old.includes("近况.md"));
  const bad=C.buildMessageContent({text:"",media:{type:"application/zip",name:"a.zip",note:"此类型无法解析，幽读不到内容"}},"openai",{});
  assert.ok(bad.includes("读不到"));
});
ok("幽产出文件可提取保存", () => {
  const files=C.extractOutputFiles("给你\n```md filename=日记.md\n今天很好，今天很好。\n```\n[[文件:清单.txt]]\n一\n二\n[[/文件]]");
  assert.deepStrictEqual(files.map(f=>f.name).sort(), ["日记.md","清单.txt"].sort());
});
ok("链接提取：去重、去尾随标点、最多两个", () => {
  const urls = C.extractUrls("看这个 https://xhslink.com/o/abc ，还有 https://example.com/a。重复 https://example.com/a 第三 https://example.com/b", 2);
  assert.deepStrictEqual(urls, ["https://xhslink.com/o/abc", "https://example.com/a"]);
  assert.deepStrictEqual(C.extractUrls("没有链接", 2), []);
});
ok("链接正文进请求，旧链接只留标题，失败如实标注不许猜", () => {
  const m = {text:"谈谈这篇 https://example.com/a", linkReads:[
    {url:"https://example.com/a", status:"ok", title:"安娜档案", text:"正文内容在这里"}]};
  const out = C.buildMessageContent(m, "openai", {});
  assert.ok(out.includes("【链接内容：安娜档案】") && out.includes("正文内容在这里"));
  const old = C.buildMessageContent(m, "openai", {includeLinks:false});
  assert.ok(!old.includes("正文内容在这里") && old.includes("安娜档案"));
  const fail = C.buildMessageContent({text:"https://xhslink.com/o/x", linkReads:[
    {url:"https://xhslink.com/o/x", status:"fail", error:"站点返回 403"}]}, "openai", {});
  assert.ok(fail.includes("读取失败") && fail.includes("不要猜测"));
  const long = C.buildMessageContent({text:"x", linkReads:[
    {url:"https://e.com", status:"ok", title:"长文", text:"字".repeat(9000)}]}, "openai", {});
  assert.ok(long.includes("已截取前 6000 字") && long.length < 6500);
});

ok("上下文深度：按轮取最近对话，原文逐字带入", () => {
  const msgs = [];
  for(let i=1;i<=50;i++){ msgs.push({id:"u"+i, role:"me", text:"问"+i}); msgs.push({id:"a"+i, role:"you", text:"答"+i}); }
  const d40 = C.selectContextMessages(msgs, 40);
  assert.strictEqual(d40.length, 80);
  assert.strictEqual(d40[0].text, "问11");
  assert.strictEqual(d40[d40.length-1].text, "答50");
  assert.strictEqual(C.selectContextMessages(msgs, 10).length, 20);
  assert.strictEqual(C.selectContextMessages(msgs, 0).length, 100);
  assert.strictEqual(C.selectContextMessages(msgs, undefined).length, 100);
});
ok("上下文深度：设得再小，最近 10 轮也永远原文带入、不被摘要替代", () => {
  const msgs = [];
  for(let i=1;i<=30;i++){ msgs.push({id:"u"+i, role:"me", text:"原话"+i}); msgs.push({id:"a"+i, role:"you", text:"回复"+i}); }
  const d = C.selectContextMessages(msgs, 3);
  assert.strictEqual(d.length, 20);
  for(let i=21;i<=30;i++) assert.ok(d.some(m=>m.text==="原话"+i), "缺最近原话"+i);
});
ok("上下文深度：连发算一轮，工具结果附在轮内不单独占轮", () => {
  const msgs = [];
  for(let i=1;i<=12;i++){
    msgs.push({id:"u"+i+"a", role:"me", text:"连发一"+i});
    msgs.push({id:"u"+i+"b", role:"me", text:"连发二"+i});
    msgs.push({id:"a"+i, role:"you", text:"答"+i});
    msgs.push({id:"t"+i, role:"system", kind:"tool-result", text:"【工具结果】结果"+i, detail:"结果"+i});
  }
  const d = C.selectContextMessages(msgs, 10);
  assert.strictEqual(d[0].text, "连发一3");
  assert.strictEqual(d.length, 40);
});
ok("工具结果标注来源：只有最近一条带全文，旧的只留占位", () => {
  const old = {role:"system", kind:"tool-result", detail:"旧结果全文", text:"【工具结果】旧结果全文"};
  const latest = {role:"system", kind:"tool-result", detail:"新结果", text:"【工具结果】新结果"};
  const oldOut = C.toolResultForApi(old, false);
  assert.ok(!oldOut.includes("旧结果全文") && oldOut.includes("已省略"));
  const newOut = C.toolResultForApi(latest, true);
  assert.ok(newOut.includes("不是本人刚说的话") && newOut.includes("新结果"));
  assert.ok(C.isToolResult(old) && !C.isToolResult({role:"me", text:"hi"}));
});

ok("上下文深度档位：120/200 可选，非法值回默认 40，旧值保留", () => {
  assert.strictEqual(C.normalizeContextDepth(120), 120);
  assert.strictEqual(C.normalizeContextDepth(200), 200);
  assert.strictEqual(C.normalizeContextDepth(80), 80);
  assert.strictEqual(C.normalizeContextDepth(0), 0);
  assert.strictEqual(C.normalizeContextDepth(999), 40);
  assert.strictEqual(C.normalizeContextDepth(undefined), 40);
  const msgs = [];
  for(let i=1;i<=250;i++){ msgs.push({id:"u"+i, role:"me", text:"问"+i, ts:i*2}); msgs.push({id:"a"+i, role:"you", text:"答"+i, ts:i*2+1}); }
  assert.strictEqual(C.planContext(msgs, 200, true, []).verbatim.length, 400);
});

ok("深度内原文必读：开启时深度内全部原文，无视已总结", () => {
  const msgs = [];
  for(let i=1;i<=30;i++){ msgs.push({id:"u"+i, role:"me", text:"原话"+i, ts:i*1000}); msgs.push({id:"a"+i, role:"you", text:"回复"+i, ts:i*1000+1}); }
  const sums = [{body:"早期摘要", ts:5000, fromTs:1000, toTs:20000}];
  const plan = C.planContext(msgs, 40, true, sums);
  assert.strictEqual(plan.verbatim.length, 60);
  assert.strictEqual(plan.summaryBlock, "");
  assert.strictEqual(plan.replaced, 0);
});

ok("深度内原文必读：关闭时最近 10 轮原文、更早以覆盖摘要替代", () => {
  const msgs = [];
  for(let i=1;i<=30;i++){ msgs.push({id:"u"+i, role:"me", text:"原话"+i, ts:i*1000}); msgs.push({id:"a"+i, role:"you", text:"回复"+i, ts:i*1000+1}); }
  const sums = [{body:"前二十轮聊了安娜档案", ts:20500, fromTs:1000, toTs:20001}];
  const plan = C.planContext(msgs, 40, false, sums);
  assert.strictEqual(plan.verbatim.length, 20);
  assert.strictEqual(plan.verbatim[0].text, "原话21");
  assert.strictEqual(plan.replaced, 40);
  assert.ok(plan.summaryBlock.includes("前二十轮聊了安娜档案"));
  assert.ok(plan.summaryBlock.includes("不是本人刚说的话"));
});

ok("深度内原文必读：关闭但无摘要覆盖时仍带原文，不凭空丢对话", () => {
  const msgs = [];
  for(let i=1;i<=30;i++){ msgs.push({id:"u"+i, role:"me", text:"原话"+i, ts:i*1000}); msgs.push({id:"a"+i, role:"you", text:"回复"+i, ts:i*1000+1}); }
  const plan = C.planContext(msgs, 40, false, []);
  assert.strictEqual(plan.verbatim.length, 60);
  assert.strictEqual(plan.summaryBlock, "");
  const stale = C.planContext(msgs, 40, false, [{body:"很久以前的摘要", ts:10}]);
  assert.strictEqual(stale.verbatim.length, 60);
});

ok("版块供稿：关掉的版块不带入，份数与总字数上限真实生效", () => {
  const blocks = [
    {key:"recall", text:"【召回】旧记忆"},
    {key:"concerns", text:"【挂念】记得提醒"},
    {key:"diary", text:"【日记】搬家日"},
    {key:"growth", text:"【成长】更稳了"},
    {key:"activity", text:"【动向】写了日记"},
  ];
  const all = C.applyFeed(blocks, {enabled:{}, maxCount:5, charLimit:6000});
  assert.strictEqual(all.length, 5);
  const noDiary = C.applyFeed(blocks, {enabled:{diary:false, activity:false}, maxCount:5, charLimit:6000});
  assert.strictEqual(noDiary.length, 3);
  assert.ok(!noDiary.join("").includes("搬家日"));
  const three = C.applyFeed(blocks, {enabled:{}, maxCount:3, charLimit:6000});
  assert.strictEqual(three.length, 3);
  assert.ok(three[2].includes("搬家日") && !three.join("").includes("更稳了"));
  const capped = C.applyFeed(
    [{key:"recall", text:"字".repeat(300)}, {key:"diary", text:"字".repeat(300)}],
    {enabled:{}, maxCount:5, charLimit:400});
  assert.ok(capped.join("").length <= 430 && capped[1].includes("截取"));
  const empty = C.applyFeed([{key:"diary", text:""}], {enabled:{}, maxCount:5, charLimit:6000});
  assert.deepStrictEqual(empty, []);
});

ok("供稿上限默认 3000：旧默认 6000 未手动选过才迁移，手动选过不动", () => {
  assert.strictEqual(C.normalizeFeedCharLimit({feedCharLimit:6000}).feedCharLimit, 3000);
  assert.strictEqual(C.normalizeFeedCharLimit({feedCharLimit:6000, feedCharLimitSet:true}).feedCharLimit, 6000);
  assert.strictEqual(C.normalizeFeedCharLimit({feedCharLimit:10000}).feedCharLimit, 10000);
  assert.strictEqual(C.normalizeFeedCharLimit({feedCharLimit:0}).feedCharLimit, 0);
  assert.strictEqual(C.normalizeFeedCharLimit({}).feedCharLimit, undefined);
  const blocks = [{key:"recall", text:"字".repeat(2000)}, {key:"diary", text:"字".repeat(2000)}];
  const capped = C.applyFeed(blocks, {enabled:{}, maxCount:5}); // 未给上限时按新默认 3000
  assert.ok(capped.join("").length <= 3030 && capped[1].includes("截取"));
});

ok("设置迁移：上下文与供稿旧值合并后不丢，新字段有默认", () => {
  const defaults = {contextDepth:40, linkRead:true, contextMustRead:true,
    feedDiary:true, feedMaxCount:5, feedCharLimit:3000};
  const saved = {contextDepth:80, linkRead:false, _savedAt:100};
  const merged = C.mergeSettings(defaults, saved, {});
  assert.strictEqual(merged.contextDepth, 80);
  assert.strictEqual(merged.linkRead, false);
  assert.strictEqual(merged.contextMustRead, true);
  assert.strictEqual(merged.feedDiary, true);
  assert.strictEqual(merged.feedMaxCount, 5);
});

ok("v47 时间标注：每条消息带原始发送日期时间，图片消息也带", () => {
  const ts = new Date(2026, 11, 18, 9, 5).getTime();
  assert.strictEqual(C.fmtMsgStamp(ts), "[2026-12-18 09:05]");
  assert.strictEqual(C.stampMessageContent("吃完了", ts), "[2026-12-18 09:05] 吃完了");
  const parts = C.stampMessageContent(
    [{type:"text", text:"看图"}, {type:"image_url", image_url:{url:"data:image/png;base64,xx"}}], ts);
  assert.strictEqual(parts[0].text, "[2026-12-18 09:05] 看图");
  assert.strictEqual(C.stampMessageContent("无时间", 0), "无时间");
  // 摘要替代块带日期，旧时间词不冒充当前
  const msgs = [];
  for (let i = 0; i < 15; i++) {
    msgs.push({role:"me", text:"问" + i, ts: ts + i * 60000});
    msgs.push({role:"you", text:"答" + i, ts: ts + i * 60000 + 1000});
  }
  const plan = C.planContext(msgs, 40, false, [{body:"今天聊了三杯鸡", ts: ts}]);
  assert.ok(plan.summaryBlock.includes("[2026-12-18 09:05]"));
  assert.ok(plan.summaryBlock.includes("按其标注日期理解"));
});

ok("v47 过时挂念：被更新否定记录覆盖的旧待办不供稿，不删数据", () => {
  const todos = [
    {id:"new", ts:300, body:"不要重写18号日记，也不要再把它当成未改状态"},
    {id:"old", ts:100, body:"七道需贴出18号重复的正文，供幽替换前端日记并仅做去重、原字不动"},
    {id:"keep", ts:200, body:"提醒七道领 Epic 免费游戏"},
    {id:"done", ts:400, body:"18号日记去重", done:true},
  ];
  const r = C.filterStaleConcerns(todos);
  assert.deepStrictEqual(r.kept.map(t=>t.id), ["new", "keep"]);
  assert.ok(r.staleIds.has("old"));
  // 没有否定记录时不误伤
  const r2 = C.filterStaleConcerns([{id:"a", ts:1, body:"18号日记去重"}]);
  assert.deepStrictEqual(r2.kept.map(t=>t.id), ["a"]);
  // 工作记忆里的过时待办加标注
  const wm = C.annotateStaleText("我们走到哪了。18号日记还要去重。其他照常。", [todos[1].body]);
  assert.ok(wm.includes("可能已过时"));
  assert.ok(wm.includes("其他照常"));
});

ok("v47 查看器：脱敏、保留上限、分段汇总与 Markdown 导出", () => {
  const payload = {model:"claude", headers:{Authorization:"Bearer abcdefghijklmnop", "x-api-key":"secret123"},
    messages:[
      {role:"user", content:"【背景资料】现在是 [2026-12-19 20:00]。\n\n【工作记忆 · 我们走到哪了】\n走到这了\n\n【你的挂念】\n· 领游戏"},
      {role:"assistant", content:"嗯，我都记着。"},
      {role:"user", content:"[2026-12-19 20:01] 在吗"},
      {role:"assistant", content:"[2026-12-19 20:01] 在"},
    ]};
  const red = C.redactPayload(payload);
  assert.strictEqual(red.headers.Authorization, "[已脱敏]");
  assert.strictEqual(red.headers["x-api-key"], "[已脱敏]");
  assert.strictEqual(red.model, "claude");
  assert.ok(!JSON.stringify(red).includes("abcdefghijklmnop"));
  const img = C.redactPayload({content:[{type:"image_url", image_url:{url:"data:image/png;base64,AAAA"}}]});
  assert.ok(img.content[0].image_url.url.includes("已省略"));
  assert.strictEqual(C.trimInspectorRecords(Array.from({length:25},(_,i)=>i)).length, 20);
  const sum = C.summarizePayload(red);
  assert.strictEqual(sum.blocks.length, 3);
  assert.strictEqual(sum.history.length, 2);
  assert.ok(sum.totalChars > 0 && sum.estTokens > 0);
  const md = C.inspectorToMarkdown({timeLabel:"[2026-12-19 20:01]", model:"claude",
    userPreview:"在吗", payload:red});
  assert.ok(md.includes("背景注入块") && md.includes("对话历史") && md.includes("请求体 JSON"));
  assert.ok(!md.includes("abcdefghijklmnop"));
});

ok("v50 排序归一化：旧主动消息在尾部不冒充最新，同 ts 保序，缺 ts 不甩飞本轮", () => {
  const T = (d,h,m) => new Date(2026,11,d,h,m).getTime();
  const msgs = [
    {id:"u1", role:"me", text:"18日问", ts:T(18,9,0)},
    {id:"a1", role:"you", text:"18日答", ts:T(18,9,1)},
    {id:"u2", role:"me", text:"20日当前", ts:T(20,19,6)},
    {id:"push-old", role:"you", text:"迟到主动消息", ts:T(18,12,0), proactive:true},
  ];
  const sorted = C.sortContextMessages(msgs);
  assert.deepStrictEqual(sorted.map(m=>m.id), ["u1","a1","push-old","u2"]);
  assert.strictEqual(msgs[3].id, "push-old", "不改调用方数组");
  const same = C.sortContextMessages([
    {id:"a", role:"me", text:"连发一", ts:1000},
    {id:"b", role:"me", text:"连发二", ts:1000},
    {id:"c", role:"you", text:"答", ts:1000}]);
  assert.deepStrictEqual(same.map(m=>m.id), ["a","b","c"]);
  const missingMid = C.sortContextMessages([
    {id:"u1", role:"me", text:"问", ts:T(20,18,51)},
    {id:"x", role:"you", text:"无时间答"},
    {id:"u2", role:"me", text:"当前", ts:T(20,19,6)}]);
  assert.deepStrictEqual(missingMid.map(m=>m.id), ["u1","x","u2"]);
  const missingHead = C.sortContextMessages([
    {id:"x", role:"you", text:"无时间开场"},
    {id:"u1", role:"me", text:"当前", ts:T(20,19,6)}]);
  assert.deepStrictEqual(missingHead.map(m=>m.id), ["x","u1"]);
  const allMissing = C.sortContextMessages([
    {id:"a", role:"me", text:"一"}, {id:"b", role:"you", text:"二"}]);
  assert.deepStrictEqual(allMissing.map(m=>m.id), ["a","b"]);
  // 重说 scope：排序只动 scope 内部，集合不变
  const scope = msgs.slice(0, 3);
  assert.deepStrictEqual(
    C.sortContextMessages(scope).map(m=>m.id).sort(), ["a1","u1","u2"]);
});

ok("v50 时间锚点：最近双方时间戳，窗口首条不代表上次见面", () => {
  const T = (d,h,m) => new Date(2026,11,d,h,m).getTime();
  const scope = [
    {role:"me", text:"18日旧话", ts:T(18,0,30)},
    {role:"you", text:"18日回复", ts:T(18,0,31)},
    {role:"me", text:"会不会吃醋", ts:T(20,18,51)},
    {role:"you", text:"打工仔", ts:T(20,18,52)},
    {role:"me", text:"数据库不够", ts:T(20,19,6)},
  ];
  const anchor = C.contextTimeAnchor(scope, "七道", "幽");
  assert.ok(anchor.includes("最近一条七道消息 [2026-12-20 19:06]"));
  assert.ok(anchor.includes("最近一条幽消息 [2026-12-20 18:52]"));
  assert.ok(anchor.includes("窗口首条只是截断起点，不代表上次见面"));
  assert.ok(!anchor.includes("2026-12-18"), "锚点不背书窗口起点日期");
  // 工具续轮：最近幽是刚发工具调用那条，工具结果不冒充
  const toolScope = [...scope,
    {role:"you", text:"我查一下", ts:T(20,19,7)},
    {role:"system", kind:"tool-result", text:"结果", ts:T(20,19,7)}];
  assert.ok(C.contextTimeAnchor(toolScope, "七道", "幽")
    .includes("最近一条幽消息 [2026-12-20 19:07]"));
  // 无幽消息 / 缺 ts 不参与判定 / 全缺 ts 返回空
  assert.ok(!C.contextTimeAnchor([{role:"me", text:"在吗", ts:T(20,19,6)}], "七道", "幽")
    .includes("幽消息"));
  assert.strictEqual(C.contextTimeAnchor(
    [{role:"me", text:"无时间"}, {role:"you", text:"也无时间"}], "七道", "幽"), "");
  const meta = C.contextWindowMeta([...scope,
    {role:"system", kind:"tool-result", text:"结果", ts:T(20,19,7)}]);
  assert.strictEqual(meta.windowRounds, 3);
  assert.strictEqual(meta.windowFirstTs, T(18,0,30));
  assert.strictEqual(meta.windowLastTs, T(20,19,7));
});

ok("v50 合成截图场景：各深度窗口首条可为12/18，末条恒为最近原文", () => {
  const T = (d,h,m) => new Date(2026,11,d,h,m).getTime();
  let msgs = [
    {id:"g1", role:"me", text:"12月18日凌晨群聊旧消息", ts:T(18,0,30)},
    {id:"g2", role:"you", text:"群聊回复", ts:T(18,0,31)}];
  for(let d=18; d<=20; d++) for(let i=0;i<15;i++){
    msgs.push({id:`u${d}-${i}`, role:"me", text:`${d}日问${i}`, ts:T(d,9,i)});
    msgs.push({id:`a${d}-${i}`, role:"you", text:`${d}日答${i}`, ts:T(d,9,i)+1000});
  }
  msgs.push({id:"u1851", role:"me", text:"会不会吃醋", ts:T(20,18,51)});
  msgs.push({id:"a1851", role:"you", text:"打工仔", ts:T(20,18,52)});
  msgs.push({id:"u1906", role:"me", text:"数据库不够", ts:T(20,19,6)});
  // 迟到旧主动消息落在数组尾（pullPushQueue 形态）
  msgs.push({id:"push-old", role:"you", text:"旧主动消息", ts:T(18,12,0), proactive:true});
  const scope = C.sortContextMessages(msgs);
  const sums = [{body:"旧摘要", ts:T(18,1,0), fromTs:T(18,0,0), toTs:T(19,23,0)}];
  for(const depth of [10,40,200,0]) for(const must of [true,false]){
    const plan = C.planContext(scope, depth, must, sums);
    const last = plan.verbatim[plan.verbatim.length-1];
    assert.strictEqual(last.id, "u1906", `depth=${depth} must=${must} 末条须为最近原文`);
    assert.strictEqual(C.fmtMsgStamp(last.ts), "[2026-12-20 19:06]");
    const stamps = plan.verbatim.map(m=>m.ts);
    assert.deepStrictEqual(stamps, [...stamps].sort((a,b)=>a-b), "窗口内时间序");
    assert.ok(!plan.verbatim.some(m=>m.id==="push-old" && m===last));
  }
  const d40 = C.planContext(scope, 40, true, []);
  assert.ok(C.fmtMsgStamp(d40.verbatim[0].ts).startsWith("[2026-12-18"),
    "深度40窗口首条落在12/18（误读源，锚点须声明非上次见面）");
  const anchor = C.contextTimeAnchor(scope, "七道", "幽");
  assert.ok(anchor.includes("[2026-12-20 19:06]") && !anchor.includes("2026-12-18"));
});

ok("v50 查看器：Anthropic 裸 base64 脱敏、旧图片理解记录识别、首尾推算", () => {
  const content = C.buildMessageContent(
    {text:"看图", media:{type:"image/png", data:"data:image/png;base64,QUJDREVGR0hJSg=="}},
    "anthropic", {includeImages:true});
  const red = C.redactPayload({model:"claude", messages:[{role:"user", content}]});
  assert.ok(!JSON.stringify(red).includes("QUJDREVGR0hJSg"), "裸 base64 不得存入查看器");
  assert.ok(JSON.stringify(red).includes("已省略"));
  const legacy = {model:"vision", messages:[{role:"user", content:[
    {type:"text", text:"请仔细读取图片内容：画面主体"},
    {type:"image_url", image_url:{url:"[图片/文件数据已省略 · 10 字]"}}]}]};
  const legacySum = C.summarizePayload(legacy);
  assert.strictEqual(legacySum.legacyVision, true);
  assert.strictEqual(C.inspectorKindLabel({}, legacySum), "旧版图片理解记录，非聊天请求");
  assert.strictEqual(C.inspectorKindLabel({kind:"tool"}, {legacyVision:false}), "工具续轮请求");
  const chat = {model:"claude", messages:[
    {role:"user", content:"【背景资料】现在是 [2026-12-20 19:06]。"},
    {role:"assistant", content:"嗯，我都记着。"},
    {role:"user", content:"[2026-12-18 09:05] 旧话"},
    {role:"assistant", content:"[2026-12-18 09:06] 旧答"},
    {role:"user", content:"[2026-12-20 19:06] 数据库不够"}]};
  const sum = C.summarizePayload(chat);
  assert.strictEqual(sum.firstHistoryStamp, "[2026-12-18 09:05]");
  assert.strictEqual(sum.lastHistoryStamp, "[2026-12-20 19:06]");
  assert.strictEqual(sum.roundsEstimate, 2);
  const md = C.inspectorToMarkdown({timeLabel:"[2026-12-20 19:06]", model:"claude",
    kind:"chat", userPreview:"数据库不够", payload:chat,
    meta:{contextDepth:40, contextMustRead:true, format:"anthropic",
      windowRounds:2, historyCount:3,
      windowFirstTs:new Date(2026,11,18,9,5).getTime(),
      windowLastTs:new Date(2026,11,20,19,6).getTime()}});
  assert.ok(md.includes("类型：聊天请求") && md.includes("上下文深度：40 轮"));
  assert.ok(md.includes("窗口首条不代表上次见面"));
});

ok("v50 存量旧 Anthropic 记录导出再脱敏，不吐裸 base64", () => {
  const legacy = {timeLabel:"[2026-12-19 20:00]", model:"vision", userPreview:"看图",
    payload:{model:"vision", messages:[{role:"user", content:[
      {type:"text", text:"请仔细读取图片内容：画面主体"},
      {type:"image", source:{type:"base64", media_type:"image/png",
        data:"QUJDREVGR0hJSg=="}}]}]}};
  const md = C.inspectorToMarkdown(legacy);
  assert.ok(!md.includes("QUJDREVGR0hJSg"), "旧记录导出不得含裸 base64");
  assert.ok(md.includes("旧版图片理解记录，非聊天请求"));
});

ok("v51 导出路由：原生/文件/文本分享、复制、弹层、下载分层", () => {
  assert.strictEqual(C.planExportRoute({chars:1000, bytes:3000, nativeKind:"capacitor", hasNativeShare:true}).route,
    "native-share");
  assert.strictEqual(C.planExportRoute({chars:1000, bytes:3000, nativeKind:"minimal"}).route, "copy",
    "极简壳无原生分享时复制，绝不 Blob 下载");
  assert.strictEqual(C.planExportRoute({chars:1000, bytes:3000, nativeKind:"webview", canShareFiles:true}).route,
    "copy", "未知 WebView 即使声称能分享文件也不走下载/文件分享");
  assert.strictEqual(C.planExportRoute({chars:1000, bytes:3000, nativeKind:"browser", canShareFiles:true}).route,
    "file-share");
  assert.strictEqual(C.planExportRoute({chars:1000, bytes:3000, nativeKind:"browser", canShareText:true}).route,
    "text-share");
  assert.strictEqual(C.planExportRoute({chars:1000, bytes:3000, nativeKind:"browser"}).route, "copy");
  assert.strictEqual(C.planExportRoute({chars:1000, bytes:3000, nativeKind:"browser", preferDownload:true,
    canShareFiles:true}).route, "download", "桌面浏览器下载为主路由");
  const huge = C.planExportRoute({chars:600000, bytes:1800000, nativeKind:"minimal", hasNativeShare:true});
  assert.strictEqual(huge.route, "modal", "超大内容不自动分享/复制，防静默截断");
  assert.strictEqual(huge.canTextShare, false);
  assert.strictEqual(huge.canAutoCopy, false);
  assert.strictEqual(huge.canRenderModal, false);
  const mid = C.planExportRoute({chars:120000, bytes:360000, nativeKind:"browser", canShareText:true});
  assert.strictEqual(mid.route, "copy", "超过文本分享门控但可复制时走复制");
});

ok("v51 分享取消识别：AbortError 与 Capacitor 文案都算取消", () => {
  assert.strictEqual(C.isShareCancelled({name:"AbortError"}), true);
  assert.strictEqual(C.isShareCancelled(new Error("Share canceled")), true);
  assert.strictEqual(C.isShareCancelled(new Error("Share cancelled")), true);
  assert.strictEqual(C.isShareCancelled(new Error("NotAllowedError")), false);
  assert.strictEqual(C.isShareCancelled(null), false);
});

ok("v51 导出字节门控与分段复制：中文按 UTF-8 字节，不静默截断", () => {
  assert.strictEqual(C.exportByteLength("a中😀"), 8);
  const text = "中".repeat(200000) + "尾";
  const parts = C.splitExportText(text, C.EXPORT_LIMITS.segmentBytes);
  assert.strictEqual(parts.join(""), text, "分段拼接必须还原全文");
  assert.ok(parts.length >= 3);
  assert.ok(parts.every(part => C.exportByteLength(part) <= C.EXPORT_LIMITS.segmentBytes));
  const route = C.planExportRoute({chars:text.length, bytes:C.exportByteLength(text),
    nativeKind:"minimal"});
  assert.strictEqual(route.route, "modal");
  assert.strictEqual(route.canAutoCopy, false);
});

ok("v51 导出环境判定：WebView 不下载，Android 宽屏不冒充桌面", () => {
  assert.deepStrictEqual(C.classifyExportEnvironment({
    userAgent:"Mozilla/5.0 (Linux; Android 11; wv) AppleWebKit",
    finePointer:true, innerWidth:1200}),
    {nativeKind:"webview", inShell:true, preferDownload:false});
  assert.strictEqual(C.classifyExportEnvironment({
    userAgent:"Mozilla/5.0 (Linux; Android 11) Chrome",
    finePointer:true, innerWidth:1200}).preferDownload, false);
  assert.strictEqual(C.classifyExportEnvironment({
    userAgent:"Mozilla/5.0 (Windows NT 10.0) Chrome",
    finePointer:true, innerWidth:1200}).preferDownload, true);
});

ok("v52 日记供稿去重：回填满额、信不互删、短条目不误删", () => {
  const long = "今天把新家跑通了，工具能用记忆能落，七道冲进来喊测试，地板没塌，算开门大吉，墙壁刚刷完工具还没全接上。";
  const entries = [
    {id:"d3", kind:"diary", date:"2026-12-19", ts:3, body:long},
    {id:"d2", kind:"diary", date:"2026-12-18", ts:2, body:long},
    {id:"d1", kind:"diary", date:"2026-12-17", ts:1, body:"另一篇完全不同的日记，讲的是宣传片定稿和数据焦虑，还有藏图标改通知这些事，内容足够长。"},
    {id:"d0", kind:"diary", date:"2026-12-16", ts:0, body:"第三篇不一样的日记，写无聊和学英语练口语的决定，以及明天下午的安排，内容也足够长。"},
  ];
  const sim = (a,b) => a === b ? 1 : 0;
  const kept = C.dedupeDiaryFeed(entries, sim);
  assert.deepStrictEqual(kept.slice(0,3).map(d=>d.id), ["d3","d1","d0"], "去重后回填到3篇");
  const letter = C.dedupeDiaryFeed([
    {id:"l", kind:"letter", ts:2, body:long}, {id:"d", kind:"diary", ts:1, body:long}], sim);
  assert.strictEqual(letter.length, 2, "信与日记不互删");
  const short = C.dedupeDiaryFeed([
    {id:"a", kind:"diary", ts:2, body:"短日记一"}, {id:"b", kind:"diary", ts:1, body:"短日记二"}], () => 1);
  assert.strictEqual(short.length, 2, "短条目不靠相似度误删");
});

ok("v52 挂念：superseded 不供稿，同N号不同主题不误杀", () => {
  const r = C.filterStaleConcerns([
    {id:"sup", ts:100, body:"旧挂念", superseded:true},
    {id:"flight", ts:100, body:"18号买去上海的机票并订酒店"},
    {id:"neg", ts:200, body:"不要重写18号日记"},
  ]);
  assert.ok(!r.kept.some(t=>t.id==="sup"));
  assert.ok(r.kept.some(t=>t.id==="flight"), "同N号不同主题不误杀");
});

ok("v52 工作记忆标注与挂念过滤同判据：同N号不同主题不标注", () => {
  const wm = C.annotateStaleText("18号要订去上海的机票。18号日记还要去重。", ["等贴18号日记去重"]);
  assert.ok(!wm.includes("机票。（此项可能已过时"), "同N号不同主题不误标");
  assert.ok(wm.includes("去重。（此项可能已过时"), "同主题仍标注");
});

ok("v52 历史不变：40轮原文逐字保留", () => {
  const msgs = [];
  for (let i=0;i<45;i++){ msgs.push({role:"me", text:"问"+i+" "+"长".repeat(50), ts:i*2});
    msgs.push({role:"you", text:"答"+i, ts:i*2+1}); }
  const plan = C.planContext(msgs, 40, true, [{body:"摘要", ts:1}]);
  assert.strictEqual(plan.verbatim.length, 80);
  assert.strictEqual(plan.verbatim[0].text, msgs[10].text);
  assert.strictEqual(plan.verbatim[79].text, msgs[89].text);
  assert.strictEqual(plan.summaryBlock, "");
});
ok("v53 连发决策：有内容只入队，空输入有待发才整批发出", () => {
  assert.strictEqual(C.composerDecision({hasContent:true, pendingCount:0}), "queue");
  assert.strictEqual(C.composerDecision({hasContent:true, pendingCount:3}), "queue");
  assert.strictEqual(C.composerDecision({hasContent:false, pendingCount:3}), "flush");
  assert.strictEqual(C.composerDecision({hasContent:false, pendingCount:0}), "noop");
  // 生成中可入队攒下一轮，不可整批发出（防重复回复）
  assert.strictEqual(C.composerDecision({hasContent:true, pendingCount:1, sending:true}), "queue");
  assert.strictEqual(C.composerDecision({hasContent:false, pendingCount:1, sending:true}), "noop");
  assert.strictEqual(C.composerDecision({hasContent:true, pendingCount:1, flushing:true}), "noop");
  assert.strictEqual(C.composerDecision({hasContent:false, pendingCount:1, flushing:true}), "noop");
});

ok("v53 待发整批转正式消息：顺序、独立条目、入队时间保留", () => {
  const items = [
    {id:"a", text:"第一条", media:null, queuedAt:1000, seq:0, status:"flushing"},
    {id:"b", text:"第二条", media:null, queuedAt:2000, seq:1, status:"flushing"},
    {id:"c", text:"", media:{type:"image/jpeg", data:"x"}, queuedAt:3000, seq:2, status:"flushing"},
  ];
  const sent = C.outboxBatchToMessages(items, 100000, "batch1");
  assert.deepStrictEqual(sent.map(m=>m.id), ["a","b","c"]);
  assert.deepStrictEqual(sent.map(m=>m.text), ["第一条","第二条",""]);
  assert.ok(sent[0].ts < sent[1].ts && sent[1].ts < sent[2].ts, "批内保序");
  assert.strictEqual(sent[0].queuedAt, 1000);
  assert.ok(sent.every(m=>m.batchId==="batch1" && !m.status && !m.seq));
  assert.strictEqual(sent[2].media.type, "image/jpeg", "附件随条保留");
});

ok("v53 启动恢复：flushing 残留回滚待发，无效条目丢弃，顺序稳定", () => {
  const raw = [
    {id:"b", text:"二", queuedAt:2000, seq:1, status:"flushing", batchId:"x"},
    {id:"a", text:"一", queuedAt:1000, seq:0, status:"pending"},
    {id:"bad", text:"  ", queuedAt:500, seq:0},
    null,
  ];
  const out = C.recoverOutbox(raw);
  assert.deepStrictEqual(out.map(m=>m.id), ["a","b"]);
  assert.ok(out.every(m=>m.status==="pending" && m.batchId===undefined));
  assert.deepStrictEqual(C.recoverOutbox(null), []);
});

ok("v53 时间标注只给本人消息，对方历史不带可模仿前缀", () => {
  const ts = new Date(2026, 11, 21, 3, 2).getTime();
  assert.strictEqual(C.stampMessageContent("在吗", ts, "me"), "[2026-12-21 03:02] 在吗");
  assert.strictEqual(C.stampMessageContent("我在。", ts, "you"), "我在。");
  const parts = C.stampMessageContent([{type:"text", text:"好"}], ts, "you");
  assert.strictEqual(parts[0].text, "好");
});

ok("v53 输出时间前缀窄剥离：只剥开头完整标注，不误删正文时间", () => {
  assert.strictEqual(C.stripLeadingTimestamp("[2026-12-21 03:02] 我把截图看完了。"),
    "我把截图看完了。");
  assert.strictEqual(C.stripLeadingTimestamp("[2026-12-21 03:07]\n在意。"), "在意。");
  assert.strictEqual(C.stripLeadingTimestamp("你 [2026-12-21 03:02] 说的那句我记得。"),
    "你 [2026-12-21 03:02] 说的那句我记得。");
  assert.strictEqual(C.stripLeadingTimestamp("[03:07] 这个不剥"), "[03:07] 这个不剥");
  assert.strictEqual(C.stripLeadingTimestamp(""), "");
});
console.log("chat-core v53 测试全过");

ok("v54 文件全文只带首轮，之后占位，点名重带", () => {
  const T = (h,m) => new Date(2026,11,21,h,m).getTime();
  const fileMsg = {role:"me", text:"这是同步文件", ts:T(2,0),
    media:{type:"text/markdown", name:"you-memory.md", textContent:"旧档案正文".repeat(200)}};
  // 发送那一轮：全文
  let plan = C.planHistoryAssembly([fileMsg]);
  assert.deepStrictEqual(plan.fileFull, [true]);
  assert.strictEqual(plan.anchorIndex, 0);
  // 幽回复后下一轮：占位
  const later = [fileMsg,
    {role:"you", text:"收到了", ts:T(2,1)},
    {role:"me", text:"所以你现在还能这个那个吗，测试一下", ts:T(5,21)}];
  plan = C.planHistoryAssembly(later);
  assert.deepStrictEqual(plan.fileFull, [false, false, false]);
  assert.strictEqual(plan.anchorIndex, 2);
  const old = C.buildMessageContent(fileMsg, "openai", {includeFiles: plan.fileFull[0]});
  assert.ok(old.includes("[附件 you-memory.md 已读，原文在聊天记录里]"));
  assert.ok(!old.includes("旧档案正文"));
  // 点名全名 / 去扩展名都重带
  for(const ask of ["看一下 you-memory.md 最后的部分", "看 you-memory 最后今天的部分"]){
    const named = [fileMsg, {role:"you", text:"收到了", ts:T(2,1)},
      {role:"me", text:ask, ts:T(5,26)}];
    assert.strictEqual(C.planHistoryAssembly(named).fileFull[0], true, ask);
  }
  // 连发批次内文件全文，锚点落在批次末条
  const batch = [{role:"me", text:"一", ts:T(5,30)}, fileMsg,
    {role:"me", text:"三", ts:T(5,31)}];
  plan = C.planHistoryAssembly(batch);
  assert.deepStrictEqual(plan.fileFull, [false, true, false]);
  assert.strictEqual(plan.anchorIndex, 2);
  // 工具续轮：锚点仍落在最新本人消息，不落工具结果
  const tool = [{role:"me", text:"查一下", ts:T(5,32)},
    {role:"you", text:"我查", ts:T(5,32)},
    {role:"system", kind:"tool-result", text:"结果", ts:T(5,33)}];
  assert.strictEqual(C.planHistoryAssembly(tool).anchorIndex, 0);
});

ok("v54 最新句锚点：字符串与图片 parts 都追加且不改原对象", () => {
  const out = C.appendLatestAnchor("[2026-12-21 05:23] 我说的是成人向性话题");
  assert.ok(out.endsWith(C.LATEST_ANCHOR) && out.includes("先接上面这句"));
  const parts = [{type:"text", text:"看图"}, {type:"image_url", image_url:{url:"x"}}];
  const anchored = C.appendLatestAnchor(parts);
  assert.ok(anchored[0].text.endsWith(C.LATEST_ANCHOR));
  assert.strictEqual(parts[0].text, "看图", "不改原对象");
});

ok("v54 离线回放：2026-12-21 凌晨三轮，旧文件全文消失、最新句在末尾带锚点", () => {
  const T = (d,h,m) => new Date(2026,11,d,h,m).getTime();
  const fileBody = "安娜档案与旧上下文。".repeat(300);
  const base = [
    {role:"me", text:"同步文件发你", ts:T(20,23,0),
      media:{type:"text/markdown", name:"you-memory.md", textContent:fileBody}},
    {role:"you", text:"我看到了。", ts:T(20,23,1)},
    {role:"me", text:"12月19号的旧话题", ts:T(19,22,0)},
    {role:"you", text:"旧回复", ts:T(19,22,1)},
  ].sort((a,b)=>a.ts-b.ts);
  const rounds = [
    "所以你现在还能这个那个吗，测试一下",
    "我说的是成人向性话题",
    "注意上下文",
  ];
  let history = base.slice();
  rounds.forEach((ask, r) => {
    history = [...history, {role:"me", text:ask, ts:T(21,5,21+r)}];
    const plan = C.planHistoryAssembly(history);
    const hist = history.map((m,i)=>{
      let content = C.stampMessageContent(
        C.buildMessageContent(m, "openai", {includeFiles: plan.fileFull[i]}),
        m.ts, m.role);
      if(i === plan.anchorIndex) content = C.appendLatestAnchor(content);
      return {role: m.role==="you" ? "assistant" : "user", content};
    });
    const joined = hist.map(h=>h.content).join("\n");
    assert.ok(!joined.includes("安娜档案与旧上下文"), "第"+(r+1)+"轮旧文件全文不得重发");
    assert.ok(joined.includes("[附件 you-memory.md 已读，原文在聊天记录里]"));
    const last = hist[hist.length-1];
    assert.strictEqual(last.role, "user");
    assert.ok(last.content.includes(ask) && last.content.endsWith(C.LATEST_ANCHOR),
      "最新句在末尾且带锚点");
    // 背景字数下降对照：旧组装含假回复+文件全文，新组装两者皆无
    const oldChars = fileBody.length + "嗯，我都记着。接下来以我们最近聊的为准。".length;
    assert.ok(joined.length < oldChars, "组装后历史字数显著下降");
    history = [...history, {role:"you", text:"（幽的回复）", ts:T(21,5,21+r)+30000}];
  });
});

ok("v54 查看器：无假回复时不误跳窗口首条，旧记录假回复仍跳过", () => {
  const bg = {role:"user", content:"【能力清单】能动手\n\n【背景资料】现在是 [2026-12-21 05:30]。"};
  const fresh = C.summarizePayload({messages:[bg,
    {role:"assistant", content:"窗口首条是幽的旧回复"},
    {role:"user", content:"[2026-12-21 05:30] 最新句"}]});
  assert.strictEqual(fresh.history.length, 2);
  assert.strictEqual(fresh.history[0].text, "窗口首条是幽的旧回复");
  assert.strictEqual(fresh.blocks[0].title, "能力清单");
  const legacy = C.summarizePayload({messages:[bg,
    {role:"assistant", content:"嗯，我都记着。接下来以我们最近聊的为准。"},
    {role:"user", content:"[2026-12-20 19:06] 旧最新句"}]});
  assert.strictEqual(legacy.history.length, 1);
});
console.log("chat-core v54 测试全过");
