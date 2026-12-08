import { describe, expect, it } from "vitest";
import { PLATFORM_SPECS, getPlatformSpec } from "@ws/shared";

/**
 * 平台规格（PlatformSpec）可插拔性验证。
 * 背景：④ 平台适配器化把散落的平台差异收拢到一份 spec，
 * 新增平台 = 注册一个条目。这里锁定六个平台的规格与回退语义。
 */
describe("平台规格 PlatformSpec", () => {
  it("注册表含六个平台（含抖音、B站、今日头条示例）", () => {
    expect(Object.keys(PLATFORM_SPECS).sort()).toEqual([
      "bilibili",
      "douyin",
      "toutiao",
      "undecided",
      "wechat_mp",
      "xhs",
    ]);
  });

  it("小红书与公众号的既有口径不变", () => {
    expect(getPlatformSpec("xhs").label).toBe("小红书");
    expect(getPlatformSpec("xhs").textLimits).toEqual({ title: 20, body: 1000 });
    expect(getPlatformSpec("xhs").stages.length).toBe(7); // 无排版
    expect(getPlatformSpec("wechat_mp").label).toBe("公众号");
    expect(getPlatformSpec("wechat_mp").textLimits.title).toBe(64);
    expect(getPlatformSpec("wechat_mp").stages.length).toBe(8); // 含排版
  });

  it("抖音示例：注册即生效，无需改动其他代码", () => {
    const dy = getPlatformSpec("douyin");
    expect(dy.label).toBe("抖音");
    expect(dy.tagLabel).toBe("抖");
    expect(dy.textLimits).toEqual({ title: 55, body: 5000 });
    expect(dy.imageAspect.page).toBe("9/16");
    expect(dy.contentForm.longForm).toBe(false);
  });

  it("今日头条示例：注册即生效，看板为作品分析 / 粉丝概览", () => {
    const tt = getPlatformSpec("toutiao");
    expect(tt.label).toBe("今日头条");
    expect(tt.tagLabel).toBe("头");
    expect(tt.textLimits).toEqual({ title: 30, body: 10000 });
    expect(tt.dashboards.map((d) => d.key)).toEqual(["works", "fans"]);
    expect(tt.dashboards.every((d) => d.source === "cdp")).toBe(true);
  });

  it("未知 / 空 / 待定一律回退小红书（图文）口径", () => {
    expect(getPlatformSpec(null).id).toBe("xhs");
    expect(getPlatformSpec(undefined).id).toBe("xhs");
    expect(getPlatformSpec("unknown").id).toBe("xhs");
    expect(getPlatformSpec("undecided").id).toBe("undecided");
    expect(getPlatformSpec("undecided").contentForm.longForm).toBe(false);
  });

  it("内容形态文案", () => {
    expect(getPlatformSpec("xhs").contentForm.lengthLabel(6)).toBe("约 6 页高转化图文");
    expect(getPlatformSpec("xhs").contentForm.lengthLabel(null)).toBe("常规图文");
    expect(getPlatformSpec("wechat_mp").contentForm.lengthLabel(6)).toBe("公众号深度长文");
  });
});
