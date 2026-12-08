#!/usr/bin/env node
/**
 * 六页 IP 图文的「模拟执行器」（docs/36 S3）。
 *
 * 它不调用任何外部模型或生图服务，只为验证宿主侧的授权、确认、候选、重试与对账。
 * 真实适配器接入时必须换成宿主登记的受控实现，并沿用同一份输入/输出契约：
 *   input/manifest.json   -> 本次授权的材料、角色参考、单元清单、夹具
 *   output/outline.json   -> 六页大纲
 *   output/page-N.png     -> 第 N 页候选图
 *   output/page-N.txt     -> 第 N 页候选配文
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const phase = arg("phase", "outline");
const inputDir = arg("input");
const outputDir = arg("output");
const unitId = arg("unit");

if (!inputDir || !outputDir) {
  console.error("缺少 --input 或 --output");
  process.exit(2);
}

const manifestPath = path.join(inputDir, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const fixtures = manifest.fixtures ?? {};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------ PNG 编码 ------------------------------ */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** 生成纯色 + 顶部色带的 PNG，用于区分页码。 */
function makePng(width, height, [r, g, b], band) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0;
    const inBand = y < Math.floor(height * 0.18);
    for (let x = 0; x < width; x += 1) {
      const offset = rowStart + 1 + x * 3;
      if (inBand) {
        raw[offset] = band[0];
        raw[offset + 1] = band[1];
        raw[offset + 2] = band[2];
      } else {
        raw[offset] = r;
        raw[offset + 1] = g;
        raw[offset + 2] = b;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ------------------------------ 大纲 ------------------------------ */

const PAGE_TITLES = [
  "包装变小了吗",
  "看单价才对",
  "两个常见坑",
  "三秒算法",
  "避坑便签",
  "下次买之前",
];

if (phase === "outline") {
  const materials = manifest.materials ?? [];
  const topic = materials[0]?.title ?? "本次选材";
  const detail = (materials[0]?.excerpt ?? "").slice(0, 60);
  const pages = (manifest.units ?? []).map((unit, index) => ({
    index: index + 1,
    heading: PAGE_TITLES[index] ?? `第 ${index + 1} 页`,
    body: detail
      ? `围绕「${topic}」：${PAGE_TITLES[index] ?? "本页"}。素材要点：${detail}`
      : `围绕「${topic}」：${PAGE_TITLES[index] ?? "本页"}。`,
  }));
  fs.writeFileSync(path.join(outputDir, "outline.json"), JSON.stringify({ pages }, null, 2), "utf8");
  console.log(JSON.stringify({ ok: true, phase, pages: pages.length }));
  process.exit(0);
}

/* ------------------------------ 生成 ------------------------------ */

if (phase === "generate") {
  if (!unitId) {
    console.error("缺少 --unit");
    process.exit(2);
  }
  if ((fixtures.failUnits ?? []).includes(unitId)) {
    await sleep(120);
    console.error(`模拟失败：${unitId}`);
    process.exit(1);
  }
  if ((fixtures.hangUnits ?? []).includes(unitId)) {
    await sleep(600_000);
    process.exit(0);
  }

  const seq = Number(unitId.replace("page-", "")) || 1;
  const palette = [
    [244, 241, 234],
    [233, 246, 240],
    [244, 236, 231],
    [236, 240, 248],
    [247, 240, 246],
    [240, 243, 236],
  ];
  const band = [67, 56, 202];
  const png = makePng(720, 960, palette[(seq - 1) % palette.length], band);
  fs.writeFileSync(path.join(outputDir, `${unitId}.png`), png);
  fs.writeFileSync(
    path.join(outputDir, `${unitId}.txt`),
    `${PAGE_TITLES[seq - 1] ?? `第 ${seq} 页`}：把价格除以净含量，再乘 100，就能看出真实单价。`,
    "utf8",
  );
  console.log(JSON.stringify({ ok: true, phase, unit: unitId, bytes: png.length }));
  process.exit(0);
}

console.error(`未知阶段：${phase}`);
process.exit(2);
