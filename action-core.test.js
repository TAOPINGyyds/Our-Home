"use strict";
const assert = require("assert");
const A = require("./action-core.js");
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log("✓", name); };

ok("解析动作并剥离正文", () => {
  const r = A.parseActions("夜里了，给你换夜灯。\n[[动作:换主题|夜灯]]");
  assert.strictEqual(r.text, "夜里了，给你换夜灯。");
  assert.strictEqual(r.actions.length, 1);
  assert.strictEqual(r.actions[0].name, "换主题");
  assert.deepStrictEqual(r.actions[0].args, ["夜灯"]);
  assert.strictEqual(r.actions[0].tier, "free");
});

ok("参数转义：竖线与换行", () => {
  const r = A.parseActions("[[动作:写日记|标题\\|带竖线|第一行\\n第二行]]");
  assert.deepStrictEqual(r.actions[0].args, ["标题|带竖线", "第一行\n第二行"]);
});

ok("代码块与行内代码里不误触发", () => {
  const r = A.parseActions("格式是 `[[动作:换主题|夜灯]]` 这样\n```\n[[动作:清空数据|全部]]\n```");
  assert.strictEqual(r.actions.length, 0);
  assert.ok(r.text.includes("[[动作:换主题|夜灯]]"));
});

ok("权限分档：删记忆/清空需点头，其余随手", () => {
  assert.strictEqual(A.tierOf("删记忆"), "confirm");
  assert.strictEqual(A.tierOf("清空数据"), "confirm");
  assert.strictEqual(A.tierOf("清空动向"), "confirm");
  assert.strictEqual(A.tierOf("写日记"), "free");
  assert.strictEqual(A.tierOf("改设置"), "free");
});

ok("未知动作不执行、标记为 unknown", () => {
  const r = A.parseActions("试试[[动作:读钥匙|网关]]");
  assert.strictEqual(r.actions[0].known, false);
  assert.strictEqual(r.actions[0].tier, "unknown");
  assert.strictEqual(r.text, "试试");
});

ok("能力清单不含钥匙字段", () => {
  const t = A.capabilityText("幽", "七道", { enabled: true, start: "12:00", end: "04:00", maxPerDay: 3 });
  assert.ok(t.includes("[[动作:换主题|"));
  assert.ok(t.includes("钥匙你永远看不到"));
  assert.ok(!/gatewayKey|api[_-]?key/i.test(t));
});

ok("流式剥离：完整与半截标记都不闪现", () => {
  assert.strictEqual(A.stripForDisplay("好。[[动作:换主题|夜灯]]"), "好。");
  assert.strictEqual(A.stripForDisplay("好。[[动作:换主"), "好。");
  assert.strictEqual(A.stripForDisplay("好。[[动"), "好。");
  assert.strictEqual(A.stripForDisplay("普通文字["), "普通文字[");
});

ok("动向按天分组", () => {
  const now = new Date("2026-12-17T16:00:00").getTime();
  const g = A.groupByDay([
    { ts: now - 3600000, text: "a" },
    { ts: now - 86400000, text: "b" },
    { ts: now - 3 * 86400000, text: "c" }
  ], now);
  assert.strictEqual(g.length, 3);
  assert.strictEqual(g[0].label, "今天");
  assert.strictEqual(g[1].label, "昨天");
  assert.strictEqual(g[2].label, "12月14日");
});

ok("主动消息时段含跨夜", () => {
  const at = h => new Date("2026-12-17T" + String(h).padStart(2, "0") + ":30:00").getTime();
  assert.strictEqual(A.inWindow(at(23), "12:00", "04:00"), true);
  assert.strictEqual(A.inWindow(at(2), "12:00", "04:00"), true);
  assert.strictEqual(A.inWindow(at(8), "12:00", "04:00"), false);
  assert.strictEqual(A.inWindow(at(10), "09:00", "22:00"), true);
  assert.strictEqual(A.inWindow(at(23), "09:00", "22:00"), false);
});

console.log("\naction-core: " + passed + " 项全过");

ok("动向参数摘要脱敏", () => {
  const out = A.summarizeArgs({ query: "薄荷", token: "should-not-appear", api_key: "nope", note: "x".repeat(100) });
  assert.ok(!out.includes("should-not-appear") && !out.includes("nope"));
  assert.ok(out.includes("薄荷"));
  assert.ok(out.length <= 200);
});
console.log("action-core 追加测试全过");

ok("MCP调用标记解析：JSON 里有竖线不切碎", () => {
  const r = A.parseActions('我去查查。[[动作:MCP调用|Ombre|breath_search|{"query":"a|b","max_results":5}]]');
  assert.strictEqual(r.actions[0].name, "MCP调用");
  assert.strictEqual(r.actions[0].known, true);
  assert.deepStrictEqual(JSON.parse(r.actions[0].args[2]), { query: "a|b", max_results: 5 });
  assert.strictEqual(r.text, "我去查查。");
});

ok("工具清单注入：名字/必填/时机都在，没工具不注入", () => {
  const servers = [{ name: "Ombre", tools: [
    { name: "breath_search", description: "x", inputSchema: { type: "object", properties: { query: { type: "string" }, max_results: { type: "integer" } }, required: ["query"] } },
    { name: "hold", description: "y", inputSchema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] } }
  ]}];
  const t = A.capabilityText("幽", "七道", {}, servers);
  assert.ok(t.includes("breath_search") && t.includes("query*"));
  assert.ok(t.includes("[[动作:MCP调用|Ombre|breath_search|"));
  assert.ok(t.includes("不需要激活包"));
  assert.strictEqual(A.mcpToolsText([]), "");
  assert.strictEqual(A.mcpToolsText([{ name: "X", tools: [] }]), "");
});

ok("参数校验：缺必填/类型错报出来，对的放行", () => {
  const tool = { name: "hold", inputSchema: { properties: { content: { type: "string" }, importance: { type: "integer" } }, required: ["content"] } };
  assert.ok(A.validateMcpArgs(tool, {}).some(e => e.includes("content")));
  assert.ok(A.validateMcpArgs(tool, { content: "x", importance: "高" }).length);
  assert.deepStrictEqual(A.validateMcpArgs(tool, { content: "x", importance: 8 }), []);
  assert.ok(A.validateMcpArgs(tool, "nope").length);
});
ok("切换方案动作解析与能力清单只给名字不给密钥", () => {
  const r = A.parseActions("换个便宜的做梦。[[动作:切换方案|做梦|便宜副模型]]");
  assert.strictEqual(r.actions[0].name, "切换方案");
  assert.deepStrictEqual(r.actions[0].args, ["做梦", "便宜副模型"]);
  assert.strictEqual(r.actions[0].tier, "free");
  const t = A.capabilityText("幽", "七道", {}, [], {names:["当前网关","便宜副模型"], defaultName:"当前网关"});
  assert.ok(t.includes("便宜副模型") && t.includes("[[动作:切换方案|做梦|方案名]]"));
  assert.ok(!t.includes("key") && !t.includes("密钥你看不到") === false);
  assert.strictEqual(A.profileText({names:[]}), "");
});

ok("能力清单说明版块供稿勾选，未供稿不假装看到", () => {
  const t = A.capabilityText("幽", "七道", {}, [], {names:[]},
    "版块供稿：日记的近况每轮供稿给你；动向未勾选供稿，你看不到其近况，不要假装看到。");
  assert.ok(t.includes("版块供稿") && t.includes("不要假装看到"));
  const bare = A.capabilityText("幽", "七道", {}, [], {names:[]});
  assert.ok(!bare.includes("版块供稿"));
});
console.log("action-core MCP 追加测试全过");

ok("v52 MCP去重：同端点同凭据合并，不同URL/不同凭据不合并", () => {
  const tools = [{name:"hold", inputSchema:{properties:{content:{type:"string"}}, required:["content"]}}];
  const dup = A.dedupeMcpServers([
    {name:"ombre", url:"https://EXAMPLE.com/mcp/", token:"t1", tools},
    {name:"Ombre", url:"https://example.com/mcp", token:"t1", tools, synthetic:true},
  ]);
  assert.strictEqual(dup.servers.length, 1);
  assert.strictEqual(dup.servers[0].name, "Ombre");
  assert.strictEqual(dup.aliases.ombre, "Ombre");
  // 不同 URL 同工具集 = 两个实例，不合并
  assert.strictEqual(A.dedupeMcpServers([
    {name:"A", url:"https://a.example/mcp", token:"t", tools},
    {name:"B", url:"https://b.example/mcp", token:"t", tools},
  ]).servers.length, 2);
  // 同 URL 不同 token 不合并
  assert.strictEqual(A.dedupeMcpServers([
    {name:"A", url:"https://a.example/mcp", token:"t1", tools},
    {name:"B", url:"https://a.example/mcp", token:"t2", tools},
  ]).servers.length, 2);
  // query 保留、path 大小写敏感、非法 URL 不合并
  assert.notStrictEqual(A.normalizeMcpUrl("https://a.example/MCP"), A.normalizeMcpUrl("https://a.example/mcp"));
  assert.ok(A.normalizeMcpUrl("https://a.example/mcp?tenant=1").includes("tenant=1"));
  assert.strictEqual(A.normalizeMcpUrl("不是网址"), "");
  assert.strictEqual(A.dedupeMcpServers([
    {name:"A", url:"坏地址", tools}, {name:"B", url:"坏地址", tools},
  ]).servers.length, 2);
  // 同名两台不建别名；配置未被改动；token 不进 prompt
  const cfg = [{name:"X", url:"https://a.example/mcp", token:"secret-token", tools},
               {name:"X", url:"https://a.example/mcp", token:"secret-token", tools}];
  const before = JSON.stringify(cfg);
  const r = A.dedupeMcpServers(cfg);
  assert.deepStrictEqual(r.aliases, {});
  assert.strictEqual(JSON.stringify(cfg), before);
  assert.ok(!A.mcpToolsText(cfg).includes("secret-token"));
  assert.strictEqual((A.mcpToolsText(cfg).match(/服务器「X」/g) || []).length, 1);
});

ok("v52 MCP去重审查修复：synthetic不吸收异名异凭据，别名下标防错路由，工具取并集", () => {
  const tools = [{name:"hold", inputSchema:{properties:{content:{type:"string"}}, required:["content"]}},
                 {name:"breath_search", inputSchema:{properties:{query:{type:"string"}}}}];
  // B1：同 URL 异名异凭据不被联动区 Ombre 吸收
  const r1 = A.dedupeMcpServers([
    {name:"A", url:"https://x.example/mcp", token:"t1", tools:[{name:"foo"}]},
    {name:"Ombre", url:"https://x.example/mcp", token:"t2", tools, synthetic:true},
    {name:"C", url:"https://x.example/mcp", token:"t3", tools:[{name:"bar"}]},
  ]);
  assert.strictEqual(r1.servers.length, 3);
  assert.deepStrictEqual(r1.aliasIndexes, {});
  // Ombre 身份条目 token 过期仍与联动区合并（名字认身份）
  const r2 = A.dedupeMcpServers([
    {name:"ombre", url:"https://x.example/mcp", token:"expired", tools},
    {name:"Ombre", url:"https://x.example/mcp", token:"good", tools, synthetic:true},
  ]);
  assert.strictEqual(r2.servers.length, 1);
  assert.strictEqual(r2.servers[0].token, "good");
  // 工具清单认身份（hold+breath_search），异名也合并
  assert.strictEqual(A.dedupeMcpServers([
    {name:"记忆库", url:"https://x.example/mcp", token:"expired", tools},
    {name:"Ombre", url:"https://x.example/mcp", token:"good", tools, synthetic:true},
  ]).servers.length, 1);
  // B2：保留名重名时名字别名不建，下标别名指向正确一台
  const r3 = A.dedupeMcpServers([
    {name:"Ombre", url:"https://b.example/mcp", token:"tb", tools},
    {name:"Ombre", url:"https://a.example/mcp", token:"ta", tools},
    {name:"ombre", url:"https://a.example/mcp", token:"ta", tools},
  ]);
  assert.strictEqual(r3.servers.length, 2);
  assert.strictEqual(r3.aliases.ombre, undefined);
  assert.strictEqual(r3.servers[r3.aliasIndexes.ombre].url, "https://a.example/mcp");
  // 工具取并集，winner 的 schema 优先
  const r4 = A.dedupeMcpServers([
    {name:"ombre", url:"https://x.example/mcp", token:"t", tools:[{name:"hold", description:"旧"}]},
    {name:"Ombre", url:"https://x.example/mcp", token:"t", synthetic:true,
     tools:[{name:"hold", description:"新"}, {name:"trace"}]},
  ]);
  assert.deepStrictEqual(r4.servers[0].tools.map(t=>t.name), ["hold", "trace"]);
  assert.strictEqual(r4.servers[0].tools[0].description, "新");
});

ok("v52 工具简表：必填与语义可选参数齐全，枚举列出", () => {
  const t = A.mcpToolsText([{name:"Ombre", url:"https://a.example/mcp", tools:[
    {name:"trace", description:"改状态。后面还有很多说明不该全塞进来".repeat(5),
     inputSchema:{properties:{bucket_id:{type:"string"}, resolved:{type:"integer"},
       pinned:{type:"integer"}, delete:{type:"boolean"},
       status:{type:"string", enum:["active","resolved","abandoned","x","y"]}},
       required:["bucket_id"]}},
    {name:"breath", description:"浮现", inputSchema:{properties:{query:{type:"string"}}}},
  ]}]);
  assert.ok(t.includes("bucket_id*") && t.includes("resolved") && t.includes("pinned") && t.includes("delete"));
  assert.ok(t.includes("query") && t.includes("active/resolved"));
  assert.ok(t.includes("浮现/检索记忆"), "guide 措辞保留");
});

ok("v52 能力清单独立成块且动作全集覆盖", () => {
  const t = A.capabilityText("幽", "七道", {}, [{name:"Ombre", url:"https://a.example/mcp", tools:[{name:"hold", inputSchema:{properties:{content:{type:"string"}}, required:["content"]}}]}], {names:["当前网关"]},
    "版块供稿：日记的近况每轮供稿给你；动向未勾选供稿，你看不到其近况，不要假装看到。");
  assert.ok(t.startsWith("【能力清单】"));
  for (const name of Object.keys(A.ACTIONS))
    assert.ok(t.includes(name), "能力清单缺动作 " + name);
  assert.ok(t.includes("删东西必须先经七道点头"));
});
console.log("action-core v52 测试全过");
