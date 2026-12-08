/**
 * UI/UX 高+中严重度修复专项（源码断言，不读写生产库、不调用外部服务）。
 * 覆盖四组修复的关键可验证点：危险操作确认、键盘可达、错误态、焦点语义。
 * 运行：cd apps/server && ./node_modules/.bin/tsx scripts/verify-ux-a11y.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];
/** 函数式断言：回调抛错记为失败，避免值式调用导致断言根本不执行的假绿。 */
function check(name: string, fn: () => unknown) {
  try {
    const detail = fn();
    checks.push({ name, ok: true, detail: typeof detail === "string" ? detail : JSON.stringify(detail ?? "ok") });
  } catch (error) {
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
}
const repo = path.resolve(process.cwd(), "../..");
const read = (rel: string) => fs.readFileSync(path.join(repo, rel), "utf8");
const has = (src: string, re: RegExp) => re.test(src);

/* 高：危险操作确认 */
check("H1 删除模型加二次确认", () => {
  const s = read("apps/web/src/components/ModelCatalogPanel.tsx");
  assert.ok(has(s, /ConfirmDialog/));
  assert.ok(has(s, /删除模型/));
  return "ok";
});
check("H2 解绑公众号加二次确认与错误处理", () => {
  const s = read("apps/web/src/components/accounts/WechatConnectDialog.tsx");
  assert.ok(has(s, /disconnectOpen/));
  assert.ok(has(s, /ConfirmDialog/));
  assert.ok(has(s, /catch/));
  return "ok";
});
check("H3 删除博主改为键盘可达的真按钮", () => {
  const s = read("apps/web/src/pages/ReferenceLibraryPage.tsx");
  assert.ok(has(s, /aria-label=\{`删除博主 \$\{b\.nickname\}`\}/));
  assert.ok(has(s, /role="button"[\s\S]{0,120}tabIndex=\{0\}/));
  // 不再用 <span onClick> 作为删除博主的唯一入口
  assert.ok(!has(s, /<span[\s\S]{0,60}onClick[\s\S]{0,200}Trash2/));
  return "ok";
});
check("H4 读存档改为 Dialog（焦点/Esc/焦点回位）", () => {
  const s = read("apps/web/src/pages/WechatArticlesPage.tsx");
  assert.ok(has(s, /from "@\/components\/ui\/dialog"/));
  assert.ok(has(s, /<Dialog[\s\S]{0,200}<DialogContent/));
  assert.ok(!has(s, /fixed inset-0 z-50[\s\S]{0,80}bg-black\/40/));
  return "ok";
});
check("H5 方向卡片键盘可达", () => {
  const s = read("apps/web/src/components/TopicAnalysisDrawer.tsx");
  assert.ok(has(s, /role="radio"/));
  assert.ok(has(s, /aria-checked=\{selected\}/));
  assert.ok(has(s, /e\.key === "Enter" \|\| e\.key === " "/));
  return "ok";
});
check("H6 复制失败不再恒报成功", () => {
  const s = read("apps/web/src/components/agent/AgentPanel.tsx");
  assert.ok(has(s, /await navigator\.clipboard\.writeText\(text\)/));
  assert.ok(has(s, /复制失败，请检查浏览器剪贴板权限/));
  return "ok";
});
check("H7 送选题不再恒报成功", () => {
  const s = read("apps/web/src/components/TopicAnalysisDrawer.tsx");
  assert.ok(has(s, /已提交送池请求，请到选题池确认结果/));
  assert.ok(!has(s, /toast\.success\("已按选定方向送进选题池"\)/));
  return "ok";
});

/* 中：错误态 / 反馈 / 可访问性 */
check("M1 加载失败不再误报空态（多页面持久错误态）", () => {
  for (const f of [
    "apps/web/src/components/MyWorksView.tsx",
    "apps/web/src/pages/WorkspaceSettingsPage.tsx",
    "apps/web/src/pages/InspirationLibraryPage.tsx",
    "apps/web/src/pages/SkillsPage.tsx",
    "apps/web/src/pages/WechatArticlesPage.tsx",
  ]) {
    const s = read(f);
    assert.ok(has(s, /[Ll]oadError|[Aa]rticlesError|[Ss]tatusError|worksError/), `${f} 缺错误态`);
    assert.ok(has(s, /role="alert"/), `${f} 缺 role=alert`);
  }
  return "ok";
});
check("M2 错误状态用 role=alert 而非 status", () => {
  const s = read("apps/web/src/pages/SettingsPage.tsx");
  assert.ok(has(s, /role="alert"/));
  return "ok";
});
check("M3 按钮仅请求中禁用（一题多号）", () => {
  const s = read("apps/web/src/pages/TopicsPage.tsx");
  assert.ok(has(s, /disabled=\{multiBusy\}/));
  assert.ok(!has(s, /disabled=\{multiBusy \|\| multiSelected\.size/));
  return "ok";
});
check("M4 图标按钮补 aria-label（AgentPanel 三处）", () => {
  const s = read("apps/web/src/components/agent/AgentPanel.tsx");
  assert.ok(has(s, /aria-label="清空当前会话并开启新对话"/));
  assert.ok(has(s, /aria-label="关闭章鱼小助手"/));
  assert.ok(has(s, /aria-label=\{agentWide \? "还原为浮窗" : "全屏"\}/));
  return "ok";
});
check("M5 网关密钥按钮焦点环恢复", () => {
  const s = read("apps/web/src/components/gateway/GatewayDialog.tsx");
  assert.ok(has(s, /aria-label=\{showKey \? "隐藏密钥" : "显示密钥"\}/));
  // 允许 outline-none，但同一元素必须有 ring 作为可见替代（skill 判据：focus ring 不可无替代移除）
  const outlineLines = s.split("\n").filter((l) => l.includes("focus-visible:outline-none"));
  for (const line of outlineLines) {
    assert.ok(/focus-visible:ring/.test(line), `移除 outline 未加 ring 替代：${line.trim()}`);
  }
  return "ok";
});
check("M6 审批并发防重与会话恢复禁用发送", () => {
  const a = read("apps/web/src/components/agent/AgentPanel.tsx");
  assert.ok(has(a, /approvalBusy/));
  assert.ok(has(a, /busy=\{approvalBusy \|\| busy\}/));
  assert.ok(has(a, /canSend=\{sessionReady &&/));
  assert.ok(has(a, /disabled=\{!sessionReady\}/));
  const d = read("apps/web/src/components/agent/AgentDialog.tsx");
  assert.ok(has(d, /e\.key === "Escape"\) setAgentOpen\(false\)/));
  return "ok";
});
check("M7 label 与表单控件关联（多文件）", () => {
  for (const f of [
    "apps/web/src/components/accounts/AccountConfigDialogs.tsx",
    "apps/web/src/pages/ReferenceLibraryPage.tsx",
  ]) {
    const s = read(f);
    assert.ok(has(s, /htmlFor=/), `${f} 缺 htmlFor`);
  }
  // 搜索框无可见 label，用 aria-label 提供可访问名称（合法替代）
  const wa = read("apps/web/src/pages/WechatArticlesPage.tsx");
  assert.ok(has(wa, /aria-label="搜索公众号文章"/));
  return "ok";
});
check("M8 无 href=\"#\" 空链接", () => {
  const s = read("apps/web/src/pages/WechatArticlesPage.tsx");
  assert.ok(!has(s, /href=\{a\.link \|\| "#"\}/));
  return "ok";
});

/* 低：弹窗一致性 / 外链图兜底 / 焦点环 / 控件可访问名称 */
check("L1 全站无原生 window.confirm（WorkspaceSettingsPage 改为 useConfirm）", () => {
  const ws = read("apps/web/src/pages/WorkspaceSettingsPage.tsx");
  assert.ok(!has(ws, /window\.confirm\s*\(/), "WorkspaceSettingsPage 仍含 window.confirm");
  assert.ok(has(ws, /useConfirm/), "WorkspaceSettingsPage 未接入 useConfirm");
  return "ok";
});
check("L2 监控页外链封面防 403 且失败降级（不裂图）", () => {
  const m = read("apps/web/src/pages/MonitorPage.tsx");
  assert.ok(has(m, /referrerPolicy="no-referrer"/));
  assert.ok(has(m, /onError=\{/));
  const r = read("apps/web/src/pages/ReferenceLibraryPage.tsx");
  assert.ok(has(r, /BloggerAvatar[\s\S]{0,400}referrerPolicy="no-referrer"/));
  return "ok";
});
check("L3 规则错误提示具备 role=alert", () => {
  const s = read("apps/web/src/components/settings/PlatformRulesCard.tsx");
  assert.ok(has(s, /role="alert"[\s\S]{0,120}读取失败/));
  return "ok";
});
check("L4 自定义输入控件保留可见焦点环", () => {
  for (const f of [
    "apps/web/src/components/editor/EditorToolPanel.tsx",
    "apps/web/src/pages/ReferenceLibraryPage.tsx",
    "apps/web/src/pages/MpFormatPage.tsx",
    "apps/web/src/pages/SkillsPage.tsx",
    "apps/web/src/pages/WechatArticlesPage.tsx",
  ]) {
    const s = read(f);
    assert.ok(has(s, /focus-visible:ring/), `${f} 缺 focus-visible:ring`);
  }
  return "ok";
});
check("L5 雷达与作品筛选图标按钮补齐 aria-label", () => {
  const r = read("apps/web/src/pages/RadarPanel.tsx");
  assert.ok(has(r, /aria-label="忽略（今天不再显示）"/));
  assert.ok(has(r, /aria-pressed=\{item\.starred\}/));
  const mw = read("apps/web/src/components/MyWorksView.tsx");
  assert.ok(has(mw, /aria-label=\{`筛选账号 \$\{a\.name\}/));
  return "ok";
});

const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
process.exitCode = failed.length ? 1 : 0;
