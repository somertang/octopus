/**
 * docs/36 S2 隔离验收：同一项目下五种作品形式各自定稿与导出。
 *
 * 只使用临时数据库与临时导出目录，不读写 data/app.db，不触发外部采集或模型调用。
 * 运行：cd apps/server && ./node_modules/.bin/tsx scripts/verify-work-forms.ts
 */
import { runMigrations } from "@ws/db";
import { createApp } from "../src/app.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Check = { name: string; ok: boolean; detail: string };

const checks: Check[] = [];
function check(name: string, ok: boolean, detail: unknown) {
  checks.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
}

/** 1x1 透明 PNG，用于验证真实字节校验与打包复制。 */
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "octopus-s2-"));
  const prodDb = path.resolve(process.cwd(), "../../data/app.db");
  const prodMtimeBefore = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const { db, sqlite } = runMigrations(path.join(root, "app.db"));
  const app = createApp(db, { sqlite, repoRoot: process.cwd(), dataDir });

  const call = async (method: string, url: string, body?: unknown) => {
    const res = await app.request(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* 非 JSON 保留原文 */
    }
    return { status: res.status, json, text };
  };

  const created = await call("POST", "/api/projects", {
    title: "超市包装变小后，怎样比较价格",
    intent: "同一份选材交付五种作品",
  });
  const projectId = (created.json as { project?: { id?: string } })?.project?.id ?? "";
  check("B00 创建项目", created.status === 200 && !!projectId, projectId);

  /* ---------------- 1. 图文：上传 → 排序 → 定稿 → 导出 ---------------- */
  const uploadForm = new FormData();
  uploadForm.append("file", new File([PNG_BYTES], "pack.png", { type: "image/png" }));
  const uploadRes = await app.request(`/api/projects/${projectId}/assets`, {
    method: "POST",
    body: uploadForm,
  });
  const uploadJson = (await uploadRes.json()) as {
    asset?: { ref?: string; url?: string; sha256?: string };
    reused?: boolean;
  };
  const ref = uploadJson.asset?.ref ?? "";
  check("B01 图片上传成功并返回 asset: 引用", uploadRes.status === 200 && ref.startsWith("asset:"), uploadJson);

  const dedupeForm = new FormData();
  dedupeForm.append("file", new File([PNG_BYTES], "same.png", { type: "image/png" }));
  const dedupeRes = await app.request(`/api/projects/${projectId}/assets`, {
    method: "POST",
    body: dedupeForm,
  });
  check("B02 相同图片按 sha256 去重", ((await dedupeRes.json()) as { reused?: boolean }).reused === true, "reused");

  const fakeForm = new FormData();
  fakeForm.append("file", new File([Buffer.from("not an image")], "fake.png", { type: "image/png" }));
  const fakeRes = await app.request(`/api/projects/${projectId}/assets`, {
    method: "POST",
    body: fakeForm,
  });
  check("B03 伪造扩展名的文件被拒（400）", fakeRes.status === 400, await fakeRes.text());

  const assetUrl = uploadJson.asset?.url ?? "";
  const assetFetch = assetUrl ? await app.request(assetUrl) : null;
  check("B04 图片可按项目路径读回", assetFetch?.status === 200, assetFetch?.status);

  const crossAsset = assetUrl
    ? await app.request(assetUrl.replace(/workspace=[^&]+/, "workspace=ws_not_exist"))
    : null;
  check("B05 跨空间读图片被拒（404）", crossAsset?.status === 404, crossAsset?.status);

  async function newWork(form: string, title: string) {
    const r = await call("POST", `/api/projects/${projectId}/works`, { form, title });
    return (r.json as { work?: { id?: string } })?.work?.id ?? "";
  }

  const imageWorkId = await newWork("image_text", "两版包装怎么比");
  const emptyFinalize = await call("POST", `/api/works/${imageWorkId}/finalize`, { expectedRevision: 0 });
  check("B06 空图文定稿被拒（400）", emptyFinalize.status === 400, emptyFinalize.json);

  const imageBody = {
    schemaVersion: 1,
    items: [
      { id: "a", imageRef: ref, caption: "旧包装 500g" },
      { id: "b", imageRef: "", caption: "新包装 450g，标价更低" },
    ],
    copy: "只看总价会被包装改动带偏，先算每 100 克单价。",
  };
  const imageSaved = await call("PUT", `/api/works/${imageWorkId}/draft`, {
    title: "两版包装怎么比",
    body: imageBody,
    expectedRevision: 0,
  });
  const imageRev = (imageSaved.json as { work?: { draftRevision?: number } })?.work?.draftRevision ?? 0;
  const imageFinal = await call("POST", `/api/works/${imageWorkId}/finalize`, { expectedRevision: imageRev });
  const imageRevisionId =
    (imageFinal.json as { result?: { revisionId?: string } })?.result?.revisionId ?? "";
  check("B07 图文定稿成功", imageFinal.status === 200 && !!imageRevisionId, imageFinal.json);

  /* ---------------- 2. 长文 / 短文 / 视频 / 播客 ---------------- */
  const longWorkId = await newWork("longform", "看单价还是看售价");
  const shortWorkId = await newWork("shortform", "买之前先算单价");
  const videoWorkId = await newWork("video", "超市比价口播");
  const podcastWorkId = await newWork("podcast", "三分钟比价播客");

  const bodies: Array<[string, unknown]> = [
    [longWorkId, { schemaVersion: 1, markdown: "## 为什么看单价\n\n包装改小后单价反而上升。" }],
    [shortWorkId, { schemaVersion: 1, text: "价格除以净含量，再乘 100，就是每 100 克单价。" }],
    [
      videoWorkId,
      {
        schemaVersion: 1,
        shots: [
          { index: 0, visual: "货架全景", narration: "先别急着看促销牌。", materialRef: "A", todo: "" },
          { index: 1, visual: "两版包装并排", narration: "", materialRef: "B", todo: "缺特写，需补拍" },
        ],
      },
    ],
    [
      podcastWorkId,
      {
        schemaVersion: 1,
        segments: [
          { index: 0, speaker: "讲述者", text: "今天聊一个超市里的小陷阱。", note: "开头停顿两秒" },
          { index: 1, speaker: "讲述者", text: "把价格除以净含量，你就能看穿它。", note: "" },
        ],
      },
    ],
  ];

  const revisionIds: Record<string, string> = { [imageWorkId]: imageRevisionId };
  for (const [id, body] of bodies) {
    const saved = await call("PUT", `/api/works/${id}/draft`, {
      title: "标题",
      body,
      expectedRevision: 0,
    });
    const rev = (saved.json as { work?: { draftRevision?: number } })?.work?.draftRevision ?? -1;
    const final = await call("POST", `/api/works/${id}/finalize`, { expectedRevision: rev });
    revisionIds[id] = (final.json as { result?: { revisionId?: string } })?.result?.revisionId ?? "";
    check(`B08 定稿成功 · ${String((body as { schemaVersion: number }).schemaVersion)}`, final.status === 200, final.json);
  }

  /* ---------------- 3. 导出与解包 ---------------- */
  async function exportAndUnzip(workId: string, label: string) {
    const exp = await call("POST", `/api/works/${workId}/export`, {
      revisionId: revisionIds[workId],
    });
    const pkgId = (exp.json as { packageId?: string })?.packageId ?? "";
    const fileName = (exp.json as { fileName?: string })?.fileName ?? "";
    const dl = await app.request(`/api/works/${workId}/packages/${pkgId}/download`);
    const buf = Buffer.from(await dl.arrayBuffer());
    const zipPath = path.join(root, `${label}.zip`);
    fs.writeFileSync(zipPath, buf);
    const outDir = path.join(root, `unzip-${label}`);
    fs.mkdirSync(outDir, { recursive: true });
    execFileSync("unzip", ["-o", "-q", zipPath, "-d", outDir]);
    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8")) as {
      purpose: string;
      note: string;
      files: Array<{ path: string }>;
      pending: string[];
    };
    return { status: exp.status, fileName, outDir, manifest };
  }

  const image = await exportAndUnzip(imageWorkId, "image");
  const imageMd = fs.readFileSync(path.join(image.outDir, "body.md"), "utf8");
  const imageFiles = fs.readdirSync(path.join(image.outDir, "images"));
  check("B09 图文包包含图片文件", imageFiles.length === 1, imageFiles);
  check("B10 图文正文引用改写为包内路径", imageMd.includes("images/01-"), imageMd.slice(0, 200));
  check("B11 图文包用途为通用作品包", image.manifest.purpose === "general", image.manifest.purpose);

  const long = await exportAndUnzip(longWorkId, "long");
  check("B12 长文包可解包且含分节", fs.readFileSync(path.join(long.outDir, "body.md"), "utf8").includes("## 为什么看单价"), "body.md");

  const short = await exportAndUnzip(shortWorkId, "short");
  check("B13 短文包可解包", fs.readFileSync(path.join(short.outDir, "body.txt"), "utf8").includes("每 100 克"), "body.txt");

  const video = await exportAndUnzip(videoWorkId, "video");
  const videoMd = fs.readFileSync(path.join(video.outDir, "body.md"), "utf8");
  check("B14 视频导出为制作包", video.manifest.purpose === "production" && video.fileName.includes("制作包"), video.fileName);
  check("B15 视频标注无口播与待补拍", videoMd.includes("无口播") && video.manifest.pending.some((p) => p.includes("待补")), video.manifest.pending);
  check("B16 制作包声明不含成片", video.manifest.note.includes("不含成片"), video.manifest.note);

  const podcast = await exportAndUnzip(podcastWorkId, "podcast");
  const podcastMd = fs.readFileSync(path.join(podcast.outDir, "body.md"), "utf8");
  check("B17 播客导出为制作包且含说话人", podcast.manifest.purpose === "production" && podcastMd.includes("讲述者"), podcast.manifest.purpose);
  check("B18 播客把录制备注写进包", podcastMd.includes("录制备注"), podcastMd.slice(0, 200));

  /* ---------------- 4. 编辑一件不影响其余四件 ---------------- */
  const beforeOthers = await Promise.all(
    [longWorkId, shortWorkId, videoWorkId, podcastWorkId].map(async (id) => {
      const r = await call("GET", `/api/works/${id}`);
      const work = (r.json as { work?: { draftRevision: number; latestRevisionNo: number } }).work;
      return { id, draftRevision: work?.draftRevision, latestRevisionNo: work?.latestRevisionNo };
    }),
  );
  const imageReload = await call("GET", `/api/works/${imageWorkId}`);
  const imageRevNo = (imageReload.json as { work: { draftRevision: number } }).work.draftRevision;
  await call("PUT", `/api/works/${imageWorkId}/draft`, {
    title: "两版包装怎么比（改）",
    body: { ...imageBody, copy: "改写整组配文。" },
    expectedRevision: imageRevNo,
  });
  const afterOthers = await Promise.all(
    [longWorkId, shortWorkId, videoWorkId, podcastWorkId].map(async (id) => {
      const r = await call("GET", `/api/works/${id}`);
      const work = (r.json as { work?: { draftRevision: number; latestRevisionNo: number } }).work;
      return { id, draftRevision: work?.draftRevision, latestRevisionNo: work?.latestRevisionNo };
    }),
  );
  check(
    "B19 编辑一件不改其余四件",
    JSON.stringify(beforeOthers) === JSON.stringify(afterOthers),
    { beforeOthers, afterOthers },
  );

  const imageAfter = await call("GET", `/api/works/${imageWorkId}`);
  const imagePackages = (imageAfter.json as { work: { packages: Array<{ revisionNo: number }> } }).work.packages;
  check("B20 修改草稿不覆盖已定稿版本", imagePackages.length === 1, imagePackages);

  /* ---------------- 5. 复用与隔离 ---------------- */
  const reuse = await call("POST", `/api/works/${shortWorkId}/export`, { revisionId: revisionIds[shortWorkId] });
  check("B21 相同版本重复导出复用已有包", (reuse.json as { reused?: boolean })?.reused === true, reuse.json);

  const prodMtimeAfter = fs.existsSync(prodDb) ? fs.statSync(prodDb).mtimeMs : null;
  check("B22 隔离：生产库未被写入", prodMtimeBefore === prodMtimeAfter, { prodDb, tempRoot: root });

  const failed = checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ root, total: checks.length, failed: failed.length, checks }, null, 2));
  sqlite.close();
  process.exitCode = failed.length ? 1 : 0;
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
