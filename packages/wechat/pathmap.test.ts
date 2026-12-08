import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadRssArticles, remapContainerPath } from "./src/source/articles.js";

/**
 * 容器路径重写。
 *
 * 背景：wechat-mp-tools 跑在 Docker 里时，rss_articles.json 的 path 是
 * 容器内路径 /app/data/articles_full/...，而工作台在宿主机读文件，
 * 那个路径不存在。必须在读取时重写。
 */

describe("remapContainerPath", () => {
  const remap = { from: "/app/data", to: "/host/deploy/docker/data" };

  it("容器路径被换成宿主机路径", () => {
    expect(remapContainerPath("/app/data/articles_full/账号/a.html", remap)).toBe(
      "/host/deploy/docker/data/articles_full/账号/a.html",
    );
  });

  it("前缀完全相等时也换", () => {
    expect(remapContainerPath("/app/data", remap)).toBe("/host/deploy/docker/data");
  });

  it("不匹配的路径原样返回", () => {
    expect(remapContainerPath("/other/path/a.html", remap)).toBe("/other/path/a.html");
  });

  it("相似但不同前缀不应误换", () => {
    // /app/database 不该被当成 /app/data 的子路径
    expect(remapContainerPath("/app/database/x", remap)).toBe("/app/database/x");
  });

  it("末尾斜杠不影响匹配", () => {
    expect(remapContainerPath("/app/data/x", { from: "/app/data/", to: "/h/d/" })).toBe("/h/d/x");
  });

  it("空值与无 remap 时原样返回", () => {
    expect(remapContainerPath("", remap)).toBe("");
    expect(remapContainerPath("/app/data/x", null)).toBe("/app/data/x");
  });
});

describe("loadRssArticles 应用路径重写", () => {
  it("容器内 path 被改写成宿主机 path", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-remap-"));
    fs.writeFileSync(
      path.join(dir, "rss_articles.json"),
      JSON.stringify({
        某号: [
          {
            title: "T",
            link: "l",
            update_time: 100,
            path: "/app/data/articles_full/某号/T",
          },
        ],
      }),
    );

    const r = loadRssArticles(dir, { remapPath: { from: "/app/data", to: dir } });
    expect(r.articles[0]!.localPath).toBe(path.join(dir, "articles_full/某号/T"));

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("不传 remapPath 时保留原始路径", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-remap-"));
    fs.writeFileSync(
      path.join(dir, "rss_articles.json"),
      JSON.stringify({
        某号: [{ title: "T", link: "l", path: "/app/data/articles_full/某号/T" }],
      }),
    );
    const r = loadRssArticles(dir);
    expect(r.articles[0]!.localPath).toBe("/app/data/articles_full/某号/T");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
