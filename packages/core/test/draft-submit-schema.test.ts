import { describe, expect, it } from "vitest";
import { DraftSchema, DraftSubmitSchema } from "@ws/shared";

/**
 * P6：成稿话题标签强制 ≥ 2。
 * - DraftSubmitSchema 用于 Agent 的 propose_draft，强制 2 个以上非空标签；
 * - DraftSchema 保持宽松，用于读取历史成稿，避免旧数据解析失败。
 */
describe("P6 成稿标签强制", () => {
  it("DraftSubmitSchema 拒绝空标签", () => {
    expect(() =>
      DraftSubmitSchema.parse({ noteTitle: "标题", caption: "正文", tags: [] }),
    ).toThrow();
  });

  it("DraftSubmitSchema 拒绝少于 2 个标签", () => {
    expect(() =>
      DraftSubmitSchema.parse({ noteTitle: "标题", caption: "正文", tags: ["省钱"] }),
    ).toThrow();
  });

  it("DraftSubmitSchema 拒绝空字符串标签", () => {
    expect(() =>
      DraftSubmitSchema.parse({ noteTitle: "标题", caption: "正文", tags: ["省钱", ""] }),
    ).toThrow();
  });

  it("DraftSubmitSchema 接受 2 个及以上非空标签", () => {
    const r = DraftSubmitSchema.parse({
      noteTitle: "标题",
      caption: "正文",
      tags: ["超市避坑", "临期食品"],
    });
    expect(r.tags).toEqual(["超市避坑", "临期食品"]);
  });

  it("DraftSchema 宽松版仍接受缺失/空标签，兼容历史数据", () => {
    const noTags = DraftSchema.parse({ noteTitle: "标题", caption: "正文" });
    expect(noTags.tags).toEqual([]);
    const emptyTags = DraftSchema.parse({ noteTitle: "标题", caption: "正文", tags: [] });
    expect(emptyTags.tags).toEqual([]);
  });
});
