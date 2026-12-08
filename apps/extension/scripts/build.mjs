// Octopus 采集助手构建脚本：esbuild 打包 background / content / popup + 复制静态资源。
// 全部 bundle 为 IIFE（classic script），避免 MV3 Service Worker 与 content script 的模块作用域问题。
import { build, context } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const watch = process.argv.includes("--watch");
const root = path.resolve(import.meta.dirname, "..");
const src = path.join(root, "src");
const dist = path.join(root, "dist");

const entries = [
  { in: "background/index.ts", out: "background.js" },
  { in: "content/xhs-bridge.ts", out: "content/xhs-bridge.js" },
  { in: "content/page-observer.ts", out: "content/page-observer.js" },
  { in: "popup/popup.ts", out: "popup/popup.js" },
];

function copyStatic() {
  mkdirSync(path.join(dist, "popup"), { recursive: true });
  mkdirSync(path.join(dist, "content"), { recursive: true });
  // 版本号以 package.json 为唯一真相源，构建时自动注入 manifest，避免双处维护
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(path.join(src, "manifest.json"), "utf8"));
  manifest.version = pkg.version;
  writeFileSync(path.join(dist, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  cpSync(path.join(src, "popup/popup.html"), path.join(dist, "popup/popup.html"));
  cpSync(path.join(src, "popup/popup.css"), path.join(dist, "popup/popup.css"));
  cpSync(path.join(src, "icons"), path.join(dist, "icons"), { recursive: true });
}

const common = {
  bundle: true,
  minify: false,
  sourcemap: false,
  format: "iife",
  target: "es2022",
  logLevel: "info",
};

rmSync(dist, { recursive: true, force: true });
copyStatic();

if (watch) {
  const ctxs = await Promise.all(
    entries.map((e) =>
      context({
        ...common,
        entryPoints: [path.join(src, e.in)],
        outfile: path.join(dist, e.out),
      }),
    ),
  );
  await Promise.all(ctxs.map((c) => c.watch()));
  console.log("[extension] watching for changes…");
} else {
  await Promise.all(
    entries.map((e) =>
      build({
        ...common,
        entryPoints: [path.join(src, e.in)],
        outfile: path.join(dist, e.out),
      }),
    ),
  );
  console.log(`[extension] build done → ${dist}`);
}
