#!/usr/bin/env node
/**
 * 把 shadcn registry 的 registry-item.json 落地成本项目的组件文件。
 *
 * 之所以不用 `shadcn add`：本机到 ui.shadcn.com 的 CLI 请求会被中断
 * （curl 直连正常，pnpm dlx 走的是另一条链路）。registry 的 JSON 已拉到本地，
 * 这里直接做等价转换：
 *   1. registry 内部路径 ui/xxx.tsx -> src/components/ui/xxx.tsx
 *   2. import { cn } from "cn"        -> import { cn } from "@/lib/cn"
 *   3. import ... from "@/registry/base-nova/ui/x" -> "@/components/ui/x"
 *   4. <IconPlaceholder lucide="XIcon" .../> -> <XIcon .../>（取 lucide，去掉 Icon 后缀）
 *   5. 删掉 IconPlaceholder 的 import
 */
import fs from "node:fs";
import path from "node:path";

const SRC = process.argv[2];
const OUT = process.argv[3];
const NS = process.argv[4] ?? "ui";

if (!SRC || !OUT) {
  console.error("usage: land-registry.mjs <registryDir> <outDir> [namespace]");
  process.exit(1);
}

/** IconPlaceholder 的 lucide 名 -> lucide-react 导出名（去掉结尾的 Icon） */
function lucideName(lucide) {
  const bare = lucide.replace(/Icon$/, "");
  return bare
    .split(/(?=[A-Z])/)
    .map((s) => s[0].toUpperCase() + s.slice(1))
    .join("");
}

/** 收集文件里用到的所有 lucide 图标名 */
function collectIcons(content) {
  const names = new Set();
  const re = /<IconPlaceholder\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(content))) {
    const lm = /lucide="([^"]+)"/.exec(m[1]);
    if (lm) names.add(lucideName(lm[1]));
  }
  return [...names];
}

function transform(content, fileDir) {
  let out = content;

  // 1) IconPlaceholder -> 具体 lucide 图标
  const icons = collectIcons(out);
  out = out.replace(/<IconPlaceholder\b([^>]*?)\/?>/g, (_all, attrs) => {
    const lm = /lucide="([^"]+)"/.exec(attrs);
    if (!lm) return "";
    const cls = /className="([^"]*)"/.exec(attrs);
    const name = lucideName(lm[1]);
    const clsAttr = cls ? ` className="${cls[1]}"` : "";
    return `<${name}${clsAttr} />`;
  });

  // 2) 移除 IconPlaceholder 的 import
  out = out.replace(/^import\s+\{\s*IconPlaceholder\s*\}\s+from\s+["'][^"']+["'];?\n/gm, "");

  // 3) 路径重写
  out = out.replace(/from\s+["']cn["']/g, 'from "@/lib/cn"');
  out = out.replace(/from\s+["']@\/registry\/base-nova\/ui\/([^"']+)["']/g, 'from "@/components/ui/$1"');
  out = out.replace(/from\s+["']@\/registry\/base-nova\/([^"']+)["']/g, 'from "@/components/$1"');
  out = out.replace(/from\s+["']@\/app\/\(create\)\/components\/([^"']+)["']/g, 'from "@/components/$1"');

  // 4) 相对导入转绝对（registry 内部文件之间用 ./ 或 ../）
  out = out.replace(/from\s+["']\.\/([^"']+)["']/g, (_m, p) => `from "@/${NS}/${p.replace(/\.tsx$/, "")}"`);
  out = out.replace(/from\s+["']\.\.\/([^"']+)["']/g, (_m, p) => `from "@/${NS}/${p.replace(/\.tsx$/, "")}"`);

  // 5) 补 lucide-react 的 import
  if (icons.length) {
    const importLine = `import { ${icons.sort().join(", ")} } from "lucide-react"`;
    // 插到第一个 import 之前（registry 文件里 import 可能跨多行，
    // 插到「最后一个 import 后面」会落进 import 语句中间，把文件写坏）
    const lines = out.split("\n");
    let firstImport = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/^import\s/.test(lines[i])) {
        firstImport = i;
        break;
      }
    }
    if (firstImport >= 0) lines.splice(firstImport, 0, importLine);
    else lines.unshift(importLine);
    out = lines.join("\n");
  }

  return out;
}

fs.mkdirSync(OUT, { recursive: true });
let count = 0;
for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith(".json"))) {
  const item = JSON.parse(fs.readFileSync(path.join(SRC, f), "utf8"));
  for (const file of item.files ?? []) {
    if (!file.path) continue;
    const rel = file.path.replace(/^registry\/base-nova\//, "").replace(/^ui\//, "");
    const target = path.join(OUT, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, transform(file.content, path.dirname(rel)), "utf8");
    count++;
    console.log("landed:", rel);
  }
}
console.log(`total ${count} files`);
