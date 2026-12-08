/**
 * 热点广场（对标宇宙第一工作台热点广场）。
 *
 * 顶层页面容器，保持与工作台全局一致的呼吸感与大屏适配。
 */

import { PageScroll } from "@/components/ui";
import { RadarPanel } from "./RadarPanel";

export function RadarPage({ onCount }: { onCount?: (n: number) => void }) {
  return (
    <PageScroll className="px-5 py-5 md:px-8 md:py-6 max-w-[1720px] mx-auto">
      <RadarPanel onCount={onCount} />
    </PageScroll>
  );
}
