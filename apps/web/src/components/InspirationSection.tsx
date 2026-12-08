import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button, Card } from "@/components/ui";
import { api, type RadarItem } from "@/lib/api";
import { useWorkspace } from "@/state/workspace";

/** 选题页的灵感区：展示高分热点，可送回选题池，不生成内容。 */
export function InspirationSection({ onSent }: { onSent?: () => void }) {
  const { account } = useWorkspace();
  const [radarTop, setRadarTop] = useState<RadarItem[]>([]);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    void api
      .radarItems(account, { limit: 3 })
      .then((r) => setRadarTop(r.items.slice(0, 3)))
      .catch(() => setRadarTop([]))
      .finally(() => setLoading(false));
  }, [account]);

  const onSend = async (item: RadarItem) => {
    setSendingId(item.id);
    try {
      const r = await api.sendRadarItem(item.id);
      toast.success(r.created ? "已送进选题池（备用）" : "这个热点已在选题池里");
      const fresh = await api.radarItems(account, { limit: 3 });
      setRadarTop(fresh.items.slice(0, 3));
      onSent?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSendingId(null);
    }
  };

  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between">
        <div>
          <h2 className="text-sm font-semibold">找灵感</h2>
          <p className="text-xs text-muted-foreground">今天 AI 评分 ≥6.5 的热点，可直接送进选题池</p>
        </div>
        <Link
          to="/topics/radar"
          className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-fg hover:border-primary/40 hover:text-primary focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          查看全部热点 →
        </Link>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Card key={i} className="h-24 animate-pulse bg-card/40">
              {null}
            </Card>
          ))}
        </div>
      ) : radarTop.length === 0 ? (
        <Card className="space-y-1 text-sm text-muted-foreground">
          <div>还没有今天的热点。</div>
          <div className="text-xs">
            到「热点广场」点一次「立即抓取」，约 40 秒抓完 21 个平台的今日热榜（免费，不用模型）。
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {radarTop.map((r) => (
            <Card key={r.id} className="flex flex-col gap-1.5 p-3">
              <div className="flex items-baseline gap-2">
                <span className="text-sm font-semibold tabular-nums">
                  {r.score != null ? r.score.toFixed(1) : "—"}
                </span>
                <span className="text-xs text-muted-foreground">{r.sourceName}</span>
                {r.rank != null ? (
                  <span className="text-xs text-muted-foreground">#{r.rank}</span>
                ) : null}
              </div>
              <a
                href={r.url ?? "#"}
                target="_blank"
                rel="noreferrer"
                className="line-clamp-2 text-sm font-medium leading-snug hover:underline outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 rounded-sm"
                title={r.title}
              >
                {r.title}
              </a>
              {r.angles[0] ? (
                <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                  角度：{r.angles[0]}
                </p>
              ) : null}
              <div className="mt-auto flex items-center gap-2 pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={sendingId === r.id || r.status === "sent" || r.status === "launched"}
                  onClick={() => void onSend(r)}
                >
                  {r.status === "sent" ? "已在池" : sendingId === r.id ? "送出中…" : "送选题池"}
                </Button>
                <Link to="/topics/radar" className="text-xs text-muted-foreground hover:text-fg">
                  分析选题
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}
