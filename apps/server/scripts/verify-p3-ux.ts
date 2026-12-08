/**
 * P3 体验优化专项（源码断言，不读写生产库）。
 *
 * - 第 4 项：适配包导出结果带 packagedImages，界面提示图片数。
 * - 第 5 项：采集作品无 media 但有 coverUrl 时补一条封面媒体。
 * - 第 6 项：已下线的旧七步「回退入口 / 旧期次库」误导文案清零。
 *
 * 运行：cd apps/server && ./node_modules/.bin/tsx scripts/verify-p3-ux.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];
function check(name: string, ok: boolean, detail: unknown) {
  checks.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail ?? "ok") });
}

const repo = path.resolve(process.cwd(), "../..");
const read = (rel: string) => fs.readFileSync(path.join(repo, rel), "utf8");

/* ---- 第 4 项：适配包图片数 ---- */
check("P3-1 导出结果包含 packagedImages 字段", () => {
  const core = read("packages/core/src/adaptations.ts");
  assert.match(core, /packagedImages: string\[\];/);
  assert.match(core, /packagedImages: cached\.packagedImages/);
  assert.match(core, /packagedImages,\s*\n\s*};/);
  return "ok";
});

check("P3-2 前端导出提示显示图片数", () => {
  const api = read("apps/web/src/lib/api.ts");
  const panel = read("apps/web/src/components/AdaptationPanel.tsx");
  assert.match(api, /packagedImages\?: string\[\]/);
  assert.match(panel, /含 \$\{result\.packagedImages\.length\} 张图片/);
  assert.match(panel, /未包含图片/);
  return "ok";
});

/* ---- 第 5 项：封面媒体兜底 ---- */
check("P3-3 采集作品 coverUrl 兜底写入媒体表", () => {
  const src = read("packages/core/src/my-works.ts");
  assert.match(src, /media\.length === 0 && w\.coverUrl/);
  assert.match(src, /kind:\s*["']cover["']/);
  return "ok";
});

/* ---- 第 6 项：旧入口误导文案清零 ---- */
const legacyPhrases = [
  "回退到旧入口",
  "前往旧期次库",
  "回退至旧创作流程",
  "关闭新创作入口",
  "切回旧版内容期次库",
];
for (const file of [
  "apps/web/src/pages/WorkspaceSettingsPage.tsx",
  "apps/web/src/pages/ProjectDetailPage.tsx",
  "apps/web/src/pages/WorkEditorPage.tsx",
]) {
  check(`P3-4 ${path.basename(file)} 无旧入口误导文案`, () => {
    const src = read(file);
    const hits = legacyPhrases.filter((p) => src.includes(p));
    assert.deepEqual(hits, [], `仍含旧文案：${hits.join("、")}`);
    return "ok";
  });
}

check("P3-5 只读保全语义仍保留（开关本身未删除）", () => {
  const settings = read("apps/web/src/pages/WorkspaceSettingsPage.tsx");
  assert.match(settings, /暂停新创作（只读保全）/);
  assert.match(settings, /恢复新创作/);
  assert.match(settings, /space-entry-toggle/);
  return "ok";
});

const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ total: checks.length, failed: failed.length, checks }, null, 2));
process.exitCode = failed.length ? 1 : 0;
