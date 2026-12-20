"use strict";
const assert = require("assert");
const M = require("./memory-core.js");
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log("✓", name); };
const msg = (id, role, text, ts) => ({id, role, text, ts});

// 分块：约200字切块、重叠、填充过滤、确定性 id
ok("分块与填充过滤", () => {
  const base = Date.now();
  const msgs = [];
  for (let i = 0; i < 10; i++)
    msgs.push(msg("m"+i, i%2?"you":"me", "今天阳台的薄荷又长高了一点，我给它浇了水，还拍了照片想给你看，真的特别有生命力呀。", base + i*60000));
  msgs.push(msg("filler", "me", "嗯嗯", base + 11*60000));
  msgs.push(msg("pic", "me", "", base + 12*60000));
  const chunks = M.chunkMessages(msgs, {nameMe:"七道", nameYou:"幽"});
  assert(chunks.length >= 2, "应切出多块");
  assert(chunks.every(c => c.chunkId.startsWith("online:")));
  assert(!chunks.some(c => c.msgIds.includes("filler") || c.msgIds.includes("pic")), "填充消息应被过滤");
  const again = M.chunkMessages(msgs, {nameMe:"七道", nameYou:"幽"});
  assert.deepStrictEqual(chunks.map(c=>c.chunkId), again.map(c=>c.chunkId), "chunkId 确定性");
  assert(chunks[0].embedText.includes("七道：") || chunks[0].embedText.includes("幽："));
});
ok("跨时段时间戳", () => {
  const t0 = new Date("2026-01-01T10:00:00").getTime();
  const chunks = M.chunkMessages([
    msg("a","me","上午说的话，关于薄荷和阳台的事情聊了很多很多，浇水施肥晒太阳都安排好了。", t0),
    msg("b","you","晚上接着聊，薄荷的事我还记得，明天继续给你看它长高了多少。", t0 + 10*3600000),
  ], {});
  assert(chunks[0].text.includes("[2026-01-01 20:00]"), "间隔>30分钟应插时间戳: " + chunks[0].text);
});

// salience
ok("salience 启发式", () => {
  const plain = M.salienceOf("好的知道了");
  const rich = M.salienceOf("我爱你！记得我们的纪念日是3月14日吗？那天你答应永远陪我，我哭了好久，真的好幸福！");
  assert(rich > plain && rich <= 1 && plain >= 0.25, `plain=${plain} rich=${rich}`);
});

// BM25
ok("BM25 双路", () => {
  const docs = ["阳台的薄荷长高了，我给薄荷浇水", "今天去超市买了牛奶和面包", "薄荷的叶子很香，摘一点泡茶"];
  const s = M.bm25Scores("薄荷浇水", docs);
  assert(s[0] > s[1] && s[2] > s[1], JSON.stringify(s));
  assert.strictEqual(M.bm25Scores("量子纠缠", docs).every(x=>x===0), true);
});

// 门槛校准
ok("门槛自动校准", () => {
  const few = M.calibrateGate([0.5, 0.6]);
  assert.strictEqual(few.gate, 0.4); assert.strictEqual(few.calibrated, false);
  const many = Array.from({length:60}, (_,i)=>0.55 + (i%7)*0.02);
  const cal = M.calibrateGate(many);
  assert(cal.calibrated && cal.gate > 0.4 && cal.gate <= 0.85, JSON.stringify(cal));
  const lowModel = M.calibrateGate(Array.from({length:60}, (_,i)=>0.1 + (i%5)*0.02));
  assert(lowModel.gate < cal.gate, "低分模型门槛应自动降低");
});

// 综合分 + 冷却
ok("综合分与冷却降权", () => {
  const now = Date.now();
  const ctx = {gate:0.5, sigma:0.08, irrelevant:0.35, query:"薄荷怎么样了", now, recentInjected:[]};
  const cand = {id:"c1", cos:0.75, bm25:3, salience:0.6, pinned:false, tsEnd:now-86400000, text:"薄荷长高了"};
  const a = M.combinedScore(cand, ctx);
  assert(a.passed && a.score > 0);
  const cooled = M.combinedScore(cand, {...ctx, recentInjected:["c1"]});
  assert(cooled.cooled && cooled.score < a.score, "最近注入应降权");
  const probe = M.combinedScore(cand, {...ctx, query:"还记得薄荷吗", recentInjected:["c1"]});
  assert(!probe.cooled, "探查句豁免冷却");
  const weak = M.combinedScore({...cand, cos:0.2, bm25:0.5}, ctx);
  assert(!weak.passed, "双路都弱应淘汰");
  const pinned = M.combinedScore({...cand, pinned:true}, {...ctx, recentInjected:["c1"]});
  assert(!pinned.cooled && pinned.score > a.score, "pinned 加分且免冷却");
});

// 向量编解码 + 容量遗忘
ok("向量 base64 与容量遗忘", () => {
  const v = M.normalizeVec([3,4,0]);
  const back = M.b64ToVec(M.vecToB64(v));
  assert(Math.abs(back[0]-0.6) < 1e-6 && Math.abs(back[1]-0.8) < 1e-6);
  const now = Date.now();
  const chunks = Array.from({length:3100}, (_,i)=>({
    chunkId:"c"+i, salience:0.3, surfaceCount:0, tsEnd:now-i*86400000,
    pinned:i===3099, validity:i<50?"superseded":"active"}));
  const remove = M.planCapacityCleanup(chunks, now);
  assert.strictEqual(remove.length, 400);
  assert(!remove.includes("c3099"), "pinned 永不删");
  assert(remove.slice(0,50).every(id=>Number(id.slice(1))<50), "superseded 优先删");
});

// 注入格式
ok("注入格式时间正序", () => {
  const now = Date.now();
  const out = M.formatInjection([
    {tsStart:now-86400000, sourceType:"online", text:"昨天的话"},
    {tsStart:now-30*86400000, sourceType:"online", text:"上个月的话"},
  ], now);
  assert(out.indexOf("上个月的话") < out.indexOf("昨天的话"));
  assert(out.includes("旧记忆召回") && out.includes("周"));
});

// 整轮切分：一轮来回不拆散，多气泡合并，轮边界切分
ok("整轮切分不拆来回", () => {
  const base = Date.now();
  const msgs = [
    msg("a1","me","今天阳台的薄荷又长高了一点，我浇了水。", base),
    msg("a2","me","还拍了照片想给你看。", base+1000),
    msg("b1","you","我看到了，真的特别有生命力。", base+2000),
    msg("b2","you","明天再给我看它长高多少。", base+3000),
    msg("a3","me","好，明天一早拍给你。", base+4000),
    msg("b3","you","我等着，记得多浇一点水。", base+5000),
  ];
  const chunks = M.chunkMessages(msgs, {nameMe:"七道", nameYou:"幽"});
  assert(chunks.every(c => c.speakers.length === 2), "每块都应含双方: " + JSON.stringify(chunks.map(c=>c.text)));
  assert(chunks.every(c => c.roundBased && c.roundCount >= 1));
  const allIds = chunks.flatMap(c => c.msgIds);
  assert.deepStrictEqual([...allIds].sort(), ["a1","a2","a3","b1","b2","b3"], "消息不重不漏");
  // 短轮打包：约200字内多轮一块
  const many = [];
  for (let i = 0; i < 6; i++) {
    many.push(msg("u"+i,"me","薄荷的事第"+i+"次说，浇水施肥都安排好了。", base+i*2000));
    many.push(msg("v"+i,"you","记下了，第"+i+"次也陪你看着它长。", base+i*2000+1000));
  }
  const packed = M.chunkMessages(many, {});
  assert(packed.length < 6 && packed.every(c => c.speakers.length === 2), "短轮应打包且不拆轮");
  assert(packed.some(c => c.roundCount > 1), "应有含多轮的碎片");
});
ok("超长单轮轮内切分标注续", () => {
  const base = Date.now();
  const longYou = "我慢慢说给你听。".repeat(60); // 约480字
  const chunks = M.chunkMessages([
    msg("u1","me","你慢慢说，我听着。", base),
    msg("v1","you", longYou, base+1000),
    msg("u2","me","听完了，记在心里了。", base+2000),
    msg("v2","you","那就好，晚安。", base+3000),
  ], {});
  assert(chunks.length >= 3, "超长轮应切多段");
  assert(chunks[0].text.includes("七道：") && chunks[0].text.includes("幽："), "首段含双方");
  assert(chunks.slice(1, -1).every(c => c.continued && c.text.startsWith("[续]")), "续段标注");
  assert.strictEqual(new Set(chunks.map(c=>c.chunkId)).size, chunks.length, "段 id 不重复");
  const last = chunks[chunks.length-1];
  assert(last.speakers.length === 2, "超长轮之后的新一轮完整");
});
ok("存量单方碎片合并迁移", () => {
  const base = Date.now();
  const legacy = [
    {chunkId:"online:a1:a1", sourceType:"online", text:"七道：前端的做梦功能，你想用底模还是副模型",
     msgIds:["a1"], tsStart:base, tsEnd:base, salience:0.49, pinned:true, surfaceCount:1, vec:"x", validity:"active", consolidated:false},
    {chunkId:"online:b1:b1", sourceType:"online", text:"幽：做梦用副模型就好，底模留着聊天",
     msgIds:["b1"], tsStart:base+60000, tsEnd:base+60000, salience:0.62, pinned:false, surfaceCount:2, vec:"y", validity:"active", consolidated:false},
    {chunkId:"online:old:old", sourceType:"online", text:"幽：已被取代的旧话",
     msgIds:["old"], tsStart:base+120000, tsEnd:base+120000, salience:0.9, validity:"superseded"},
    {chunkId:"imp:1", sourceType:"imported", text:"旧记忆一条", msgIds:[], tsStart:base, tsEnd:base, salience:0.6},
  ];
  const r = M.mergeLegacyChunks(legacy, {nameMe:"七道", nameYou:"幽"});
  assert(r.changed && r.added.length === 1, "应合并出一块");
  const m = r.added[0];
  assert(m.text.includes("七道：") && m.text.includes("幽："), "合并块含双方");
  assert.strictEqual(m.pinned, true, "钉选取或");
  assert.strictEqual(m.salience, 0.62, "显著度取较高");
  assert.strictEqual(m.surfaceCount, 3, "想起次数相加");
  assert.strictEqual(m.vec, "", "向量清空待重算");
  assert(r.removedIds.includes("online:a1:a1") && r.removedIds.includes("online:b1:b1"));
  assert(r.chunks.some(c => c.chunkId === "online:old:old"), "作废碎片不动");
  assert(r.chunks.some(c => c.chunkId === "imp:1"), "导入记忆不动");
  const again = M.mergeLegacyChunks(r.chunks, {nameMe:"七道", nameYou:"幽"});
  assert(!again.changed, "迁移幂等");
});
ok("召回注入整轮呈现", () => {
  const now = Date.now();
  const out = M.formatInjection([
    {tsStart:now-86400000, sourceType:"online", speakers:["me","you"],
     text:"七道：薄荷长高了\n幽：我看到了，很有生命力"},
  ], now);
  assert(out.includes("完整来回") && out.includes("七道：") && out.includes("幽："));
});

ok("永久事实门槛：琐事/临时/单次不收，长期稳定收", () => {
  assert(!M.factGate({text:"七道今晚吃了青椒鸡丁", category:"长期偏好"}).ok);
  assert(!M.factGate({text:"七道今天心情不错"}).ok);
  assert(!M.factGate({text:"七道刚买了新耳机"}).ok);
  assert(!M.factGate({text:"七道现在在看剧"}).ok);
  assert(!M.factGate({text:"七道喜欢吃火锅", category:"日常"}).ok, "类别白名单");
  assert(M.factGate({text:"七道不吃肥肉，偏好瘦肉", category:"禁忌"}).ok);
  assert(M.factGate({text:"七道的伴侣是幽", category:"关系"}).ok);
  assert(M.factGate({text:"七道决定长期练习显化", category:"长期目标"}).ok);
  assert(M.classifyFact("昨晚点了外卖").trivial);
  assert(!M.classifyFact("七道一直不喜欢肥肉").trivial);
  assert(M.factSimilarity("七道不吃肥肉偏好瘦肉", "七道不吃肥肉，偏好瘦肉") >= 0.8);
  assert(M.factSimilarity("七道不吃肥肉", "七道的伴侣是幽") < 0.8);
});


ok("v52 事实排序与疑似冲突：新者优先、导入不挤现有、只标记不抑制", () => {
  const facts = [
    {id:"old", ts:100, body:"幽愿意让助手直接读写记忆库用于系统层面的事"},
    {id:"new", ts:200, body:"幽不愿意让助手直接读写记忆库用于系统层面的事"},
    {id:"imp", ts:999, origin:"nuojiji", body:"导入的历史事实一条"},
    {id:"subj", ts:300, body:"七道不愿意让助手直接读写记忆库用于系统层面的事"},
    {id:"pref", ts:400, body:"七道喜欢吃辣的食物"},
  ];
  const r = M.rankFacts(facts, 20);
  assert.strictEqual(r.ranked[r.ranked.length-1].id, "imp", "导入事实不凭新时间挤掉现有");
  assert.ok(r.ranked.findIndex(f=>f.id==="new") < r.ranked.findIndex(f=>f.id==="old"), "新者优先");
  assert.ok(r.conflictIds.has("old") && r.conflictIds.has("new"), "仅差否定词标记冲突");
  assert.strictEqual(r.ranked.length, 5, "只标记不抑制供稿");
  assert.ok(!r.conflictIds.has("subj"), "主语不同不标记");
});

console.log(`\n全部 ${passed} 组测试通过`);
