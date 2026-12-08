import { describe, expect, it } from "vitest";
import { StoryboardSchema } from "@ws/shared";

/**
 * P0-2：分镜页必须能标注「出场角色」与「可画场景」，
 * 否则 Agent 想画 IP 角色也无处安放（EP37 六页零人物的结构性原因）。
 */

const basePage = {
  page: "1",
  title: "封面",
  onImageText: "不饿肚子也能减肥",
};

describe("StoryboardPageSchema 角色与场景字段", () => {
  it("旧分镜（无 characters / scene）仍能解析，不破坏存量数据", () => {
    const parsed = StoryboardSchema.parse({
      pages: [{ ...basePage, composition: "大字标题 + 一碗麻辣烫俯拍" }],
    });
    expect(parsed.pages).toHaveLength(1);
    expect(parsed.pages[0]?.page).toBe("1");
  });

  it("接受 wife / husband / none 三种角色", () => {
    const parsed = StoryboardSchema.parse({
      pages: [
        {
          ...basePage,
          characters: ["wife", "husband"],
          scene: "两人并排站在麻辣烫摊前，老婆抬手指向价签",
        },
      ],
    });
    expect(parsed.pages[0]?.characters).toEqual(["wife", "husband"]);
    expect(parsed.pages[0]?.scene).toContain("麻辣烫摊");
  });

  it("拒绝未定义的角色名，防止 Agent 乱写导致生图对接失败", () => {
    const r = StoryboardSchema.safeParse({
      pages: [{ ...basePage, characters: ["cat"] }],
    });
    expect(r.success).toBe(false);
  });

  it("纯信息页可标 none", () => {
    const parsed = StoryboardSchema.parse({
      pages: [{ ...basePage, characters: ["none"] }],
    });
    expect(parsed.pages[0]?.characters).toEqual(["none"]);
  });
});
