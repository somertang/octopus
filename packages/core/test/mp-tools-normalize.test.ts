import { describe, expect, it } from "vitest";
import {
  normalizeBilibiliVideo,
  normalizeDouyinAweme,
  normalizeXhsNote,
} from "../src/integrations/mp-tools/normalize.js";

describe("normalizeXhsNote", () => {
  it("完整字段映射", () => {
    const w = normalizeXhsNote({
      note_id: "abc123",
      note_url: "https://www.xiaohongshu.com/explore/abc123",
      title: "标题",
      stats: { liked: "1.2万", collected: "800", comment: "90", share: "30" },
      publish_time: "2026-12-01",
      images: ["https://img/cover.jpg"],
    });
    expect(w.platformWorkId).toBe("abc123");
    expect(w.title).toBe("标题");
    expect(w.coverUrl).toBe("https://img/cover.jpg");
    expect(w.workUrl).toBe("https://www.xiaohongshu.com/explore/abc123");
    expect(w.likeCount).toBe("1.2万");
    expect(w.collectCount).toBe("800");
    expect(w.commentCount).toBe("90");
    expect(w.shareCount).toBe("30");
    expect(w.playCount).toBeNull();
  });

  it("缺字段不报错，返回 null / 空串", () => {
    const w = normalizeXhsNote({});
    expect(w.platformWorkId).toBe("");
    expect(w.title).toBeNull();
    expect(w.likeCount).toBeNull();
    expect(w.coverUrl).toBeNull();
  });

  it("cover 为空时回退 images[0]", () => {
    const w = normalizeXhsNote({ note_id: "n1", images: ["https://img/a.jpg"] });
    expect(w.coverUrl).toBe("https://img/a.jpg");
  });
});

describe("normalizeDouyinAweme", () => {
  it("完整字段映射", () => {
    const w = normalizeDouyinAweme({
      aweme_id: "7300000000000000001",
      desc: "视频描述",
      statistics: { digg_count: 1000, comment_count: 50, share_count: 20, play_count: 5000 },
      video: { cover: { url_list: ["https://img/cover.jpg"] } },
      create_time: 1733000000,
    });
    expect(w.platformWorkId).toBe("7300000000000000001");
    expect(w.workUrl).toBe("https://www.douyin.com/video/7300000000000000001");
    expect(w.title).toBe("视频描述");
    expect(w.coverUrl).toBe("https://img/cover.jpg");
    expect(w.likeCount).toBe("1000");
    expect(w.playCount).toBe("5000");
    expect(w.collectCount).toBeNull();
  });

  it("缺 statistics / video 返回 null", () => {
    const w = normalizeDouyinAweme({ aweme_id: "1" });
    expect(w.platformWorkId).toBe("1");
    expect(w.likeCount).toBeNull();
    expect(w.coverUrl).toBeNull();
  });
});

describe("normalizeBilibiliVideo", () => {
  it("完整字段映射（bvid 优先）", () => {
    const w = normalizeBilibiliVideo({
      bvid: "BV1xx",
      title: "视频标题",
      pic: "https://img/cover.jpg",
      created: 1733000000,
      stat: { view: 10000, like: 500, reply: 30, favorite: 100, share: 50 },
    });
    expect(w.platformWorkId).toBe("BV1xx");
    expect(w.workUrl).toBe("https://www.bilibili.com/video/BV1xx");
    expect(w.playCount).toBe("10000");
    expect(w.likeCount).toBe("500");
    expect(w.commentCount).toBe("30");
    expect(w.collectCount).toBe("100");
    expect(w.shareCount).toBe("50");
  });

  it("无 bvid 用 aid", () => {
    const w = normalizeBilibiliVideo({ aid: 123, title: "t" });
    expect(w.platformWorkId).toBe("123");
    expect(w.workUrl).toBeNull();
  });
});
