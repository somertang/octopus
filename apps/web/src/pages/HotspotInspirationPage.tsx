import { useState } from "react";
import { Flame, Sparkles } from "lucide-react";
import { FusionTabs } from "@/components/FusionTabs";
import { InspirationLibraryPage } from "./InspirationLibraryPage";
import { RadarPage } from "./RadarPage";

/**
 * 「热点与灵感」融合页。
 *
 * 原「热点广场」(/topics/radar) 与「选题灵感库」(/inspiration/library) 读的是同一张
 * `radar_items` 表：前者是 20 个平台的原始热榜视图，后者是按心理钩子提炼的成品选题视图。
 * 合并为页内双 Tab 后，用户在一个入口完成「扫热榜 → 挑钩子 → 立项」，两个旧 URL 均保持可用。
 */
export function HotspotInspirationPage({
  view,
}: {
  view: "radar" | "inspiration";
}) {
  /**
   * 两个子视图的条目数：由子页面加载完数据后上报。
   * 只挂载当前视图，所以切过去的那一个才会有数字——拿不到就不显示，避免假计数。
   */
  const [counts, setCounts] = useState<{ radar?: number; inspiration?: number }>({});

  return (
    <div className="flex h-full min-h-0 flex-col">
      <FusionTabs
        activeKey={view}
        tabs={[
          {
            key: "radar",
            label: "全网热榜",
            icon: Flame,
            to: "/topics/radar",
            count: counts.radar,
          },
          {
            key: "inspiration",
            label: "AI 灵感钩子",
            icon: Sparkles,
            to: "/inspiration/library",
            count: counts.inspiration,
          },
        ]}
      />
      <div className="min-h-0 flex-1">
        {view === "radar" ? (
          <RadarPage onCount={(n) => setCounts((c) => (c.radar === n ? c : { ...c, radar: n }))} />
        ) : (
          <InspirationLibraryPage
            onCount={(n) => setCounts((c) => (c.inspiration === n ? c : { ...c, inspiration: n }))}
          />
        )}
      </div>
    </div>
  );
}
