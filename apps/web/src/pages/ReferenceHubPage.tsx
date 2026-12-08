import { useState } from "react";
import { BookmarkCheck, Package } from "lucide-react";
import { FusionTabs } from "@/components/FusionTabs";
import { ReferenceLibraryPage } from "./ReferenceLibraryPage";
import { WechatArticlesPage } from "./WechatArticlesPage";

/**
 * 「参考与素材库」融合页。
 *
 * 原「参考库」(/references：插件/手动收录的小红书、知乎、公众号、网页) 与
 * 「公众号文章」(/resources/wechat-articles：wechat-mp-tools 本地抓取存档) 同属外部参考素材，
 * 合并为页内双 Tab，两个旧 URL 均保持可用；本空间内跨平台共享。
 */
export function ReferenceHubPage({
  view,
}: {
  view: "captured" | "wechat";
}) {
  /** 两个子视图的条目数：由子页面加载完数据后上报，拿不到就不显示。 */
  const [counts, setCounts] = useState<{ captured?: number; wechat?: number }>({});

  return (
    <div className="flex h-full min-h-0 flex-col">
      <FusionTabs
        activeKey={view}
        tabs={[
          {
            key: "captured",
            label: "采集参考库",
            icon: BookmarkCheck,
            to: "/references",
            count: counts.captured,
          },
          {
            key: "wechat",
            label: "公众号本地抓取库",
            icon: Package,
            to: "/resources/wechat-articles",
            count: counts.wechat,
          },
        ]}
      />
      <div className="min-h-0 flex-1">
        {view === "captured" ? (
          <ReferenceLibraryPage
            onCount={(n) => setCounts((c) => (c.captured === n ? c : { ...c, captured: n }))}
          />
        ) : (
          <WechatArticlesPage
            onCount={(n) => setCounts((c) => (c.wechat === n ? c : { ...c, wechat: n }))}
          />
        )}
      </div>
    </div>
  );
}
