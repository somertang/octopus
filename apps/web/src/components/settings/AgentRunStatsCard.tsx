import { useEffect, useState } from "react";
import { Activity } from "lucide-react";
import { Badge, Card } from "@/components/ui";
import { api, type AgentRunStatsDto } from "@/lib/api";

const AGENT_LABELS: Record<string, string> = {
  hello: "章鱼小助手",
  "xhs-pipeline": "小红书流水线",
  "wechat-pipeline": "公众号流水线",
  rewrite: "去 AI 味改写",
  vision: "视觉核字",
  image: "图片生成",
  cover: "封面生成",
  radar: "热点雷达评分",
  extension: "插件（文章结构/对话）",
};

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtCost(n: number): string {
  return `$${n.toFixed(4)}`;
}

export function AgentRunStatsCard() {
  const [stats, setStats] = useState<AgentRunStatsDto | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api
      .agentRunStats()
      .then((res) => setStats(res.stats))
      .catch(() => setFailed(true));
  }, []);

  if (failed) return null;
  if (!stats) {
    return (
      <Card className="space-y-3">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-primary" />
          <div className="font-medium text-fg">Agent 运行消耗</div>
        </div>
        <p className="text-xs text-muted-foreground">加载中…</p>
      </Card>
    );
  }

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-primary" />
          <div className="font-medium text-fg">Agent 运行消耗</div>
          <Badge tone="muted">90 天自动清理</Badge>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        创作流水线、章鱼小助手、插件与雷达评分的真实 token 用量与估算费用。费用按「模型与网关」里的单价表估算，无单价的记为未知。
      </p>

      <div className="grid grid-cols-3 gap-3">
        {(["今日", "近 7 天", "全部"] as const).map((label, i) => {
          const agg = i === 0 ? stats.today : i === 1 ? stats.last7d : stats.all;
          return (
            <div key={label} className="rounded-lg border border-border p-3">
              <div className="text-xs text-muted-foreground">{label}</div>
              <div className="mt-1 text-lg font-semibold text-fg">{agg.runs} 次</div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {fmtTokens(agg.inputTokens + agg.outputTokens)} token
              </div>
              <div className="text-xs text-muted-foreground">
                {agg.costKnownRuns > 0 ? fmtCost(agg.costUsd) : "费用未知"}
                {agg.costKnownRuns > 0 && agg.runs > agg.costKnownRuns ? "（部分未知）" : ""}
              </div>
            </div>
          );
        })}
      </div>

      {stats.byAgent.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-fg">按能力分组</div>
          {stats.byAgent.map((row) => (
            <div
              key={row.agent}
              className="flex items-center justify-between gap-3 rounded-md bg-bg px-3 py-2 text-xs"
            >
              <span className="truncate text-fg">{AGENT_LABELS[row.agent] ?? row.agent}</span>
              <span className="shrink-0 text-muted-foreground">
                {row.runs} 次 · {fmtTokens(row.inputTokens + row.outputTokens)} token
                {row.costKnownRuns > 0 ? ` · ${fmtCost(row.costUsd)}` : " · 费用未知"}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {stats.recent.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-fg">最近记录</div>
          {stats.recent.slice(0, 8).map((r) => (
            <div
              key={r.id}
              className="flex items-center justify-between gap-3 rounded-md bg-bg px-3 py-1.5 text-xs"
            >
              <span className="truncate text-fg">
                {AGENT_LABELS[r.agent] ?? r.agent}
                {r.stage ? ` · ${r.stage}` : ""}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {r.status === "failed" ? "失败 " : ""}
                {r.inputTokens != null
                  ? `${fmtTokens(r.inputTokens + (r.outputTokens ?? 0))} token`
                  : "—"}
                {r.costUsd != null ? ` · ${fmtCost(r.costUsd)}` : ""}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          暂无运行记录——完成一次创作、评分或插件对话后这里会有数据。
        </p>
      )}
    </Card>
  );
}
