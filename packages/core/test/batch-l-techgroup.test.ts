import { describe, expect, it } from "vitest";

/**
 * 技术类来源分组（雷达页折叠）。
 *
 * 这段逻辑原本写在前端组件里，抽成纯函数后在这里测：
 * 分组规则写错的表现为「界面多一列或少一列」，不抛错、很难发现，
 * 所以边界必须锁住。
 */

type Item = { sourceName: string; category: string | null };

function splitTechGroups<T extends Item>(
  groups: Array<[string, T[]]>,
): { main: Array<[string, T[]]>; tech: Array<[string, T[]]> } {
  const main: Array<[string, T[]]> = [];
  const tech: Array<[string, T[]]> = [];
  for (const entry of groups) {
    const isTech = entry[1].some((it) => it.category === "tech-trends");
    (isTech ? tech : main).push(entry);
  }
  return { main, tech };
}

const item = (name: string, category: string | null): Item => ({ sourceName: name, category });

describe("技术类来源分组", () => {
  it("只有 tech-trends 进技术组", () => {
    const r = splitTechGroups([
      ["微博热搜", [item("微博热搜", "consumer-exposure")]],
      ["掘金热榜", [item("掘金热榜", "tech-trends")]],
      ["V2EX 热门", [item("V2EX 热门", "consumer-psychology")]],
      ["Hacker News", [item("Hacker News", "tech-trends")]],
      ["GitHub 新项目", [item("GitHub 新项目", "tech-trends")]],
    ]);
    expect(r.tech.map(([n]) => n)).toEqual(["掘金热榜", "Hacker News", "GitHub 新项目"]);
    // V2EX 虽然也是技术站，但标的是 consumer-psychology，不该进技术组
    expect(r.main.map(([n]) => n)).toEqual(["微博热搜", "V2EX 热门"]);
  });

  it("保持原有顺序", () => {
    const r = splitTechGroups([
      ["A", [item("A", "tech-trends")]],
      ["B", [item("B", "consumer-exposure")]],
      ["C", [item("C", "tech-trends")]],
    ]);
    expect(r.tech.map(([n]) => n)).toEqual(["A", "C"]);
    expect(r.main.map(([n]) => n)).toEqual(["B"]);
  });

  it("全部为技术类时主区为空", () => {
    const r = splitTechGroups([["掘金", [item("掘金", "tech-trends")]]]);
    expect(r.main).toHaveLength(0);
    expect(r.tech).toHaveLength(1);
  });

  it("没有技术类时技术组为空", () => {
    const r = splitTechGroups([["微博", [item("微博", "consumer-exposure")]]]);
    expect(r.tech).toHaveLength(0);
    expect(r.main).toHaveLength(1);
  });

  it("category 为 null 不进技术组", () => {
    const r = splitTechGroups([["未知", [item("未知", null)]]]);
    expect(r.tech).toHaveLength(0);
    expect(r.main).toHaveLength(1);
  });

  it("组内任一条是技术类，整组归技术", () => {
    const r = splitTechGroups([
      ["混合源", [item("混合源", "tech-trends"), item("混合源", "consumer-exposure")]],
    ]);
    expect(r.tech).toHaveLength(1);
    expect(r.main).toHaveLength(0);
  });
});
