/**
 * 设置 → 数据源 → 联网搜索配置（Tavily / Firecrawl + Keenable 免密兜底）。
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Input } from "@/components/ui";
import { CompactSelect } from "@/components/ui/native-select";
import { api, type SearchConfigDto, type SearchTestResult } from "@/lib/api";

export function SearchSourceCard() {
  const [cfg, setCfg] = useState<SearchConfigDto | null>(null);
  const [provider, setProvider] = useState<SearchConfigDto["provider"]>("auto");
  const [tavilyKey, setTavilyKey] = useState("");
  const [firecrawlKey, setFirecrawlKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testRes, setTestRes] = useState<SearchTestResult | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await api.searchSource();
      setCfg(r);
      setProvider(r.provider);
    } catch {
      setCfg(null);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onSave = async () => {
    setBusy(true);
    try {
      const r = await api.saveSearchSource({
        provider,
        ...(tavilyKey.trim() ? { tavilyKey: tavilyKey.trim() } : {}),
        ...(firecrawlKey.trim() ? { firecrawlKey: firecrawlKey.trim() } : {}),
      });
      setCfg(r);
      setTavilyKey("");
      setFirecrawlKey("");
      toast.success(`已保存联网搜索配置（当前模式：${r.activeMode}）`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onTest = async () => {
    setTesting(true);
    setTestRes(null);
    try {
      const r = await api.testSearchSource({
        provider,
        ...(tavilyKey.trim() ? { tavilyKey: tavilyKey.trim() } : {}),
        ...(firecrawlKey.trim() ? { firecrawlKey: firecrawlKey.trim() } : {}),
      });
      setTestRes(r);
      if (r.ok) {
        toast.success(`联网搜索连通成功（${r.provider}，返回 ${r.results.length} 条）`);
      } else {
        toast.error(`联网搜索测试失败：${r.error ?? "未知错误"}`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setTesting(false);
    }
  };

  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-fg">联网搜索与网页抽取（素材阶段 Agent 工具）</span>
          <Badge tone={cfg?.hasTavilyKey || cfg?.hasFirecrawlKey ? "success" : "acct"}>
            {cfg?.hasTavilyKey || cfg?.hasFirecrawlKey ? "已配专属 Key" : "免密兜底可用"}
          </Badge>
        </div>
        {cfg ? <span className="text-xs text-muted-foreground">{cfg.activeMode}</span> : null}
      </div>

      <p className="text-xs text-muted-foreground">
        小助手在「素材」阶段整理素材时，会优先使用已配置的 Tavily / Firecrawl 检索最新事实与网页正文；
        未配置 Key 或主通道失败时，自动降级到 Keenable 免密公开端点，开箱即用。
      </p>

      {/* 宽屏下本卡片置于 2~3 列网格内，优先通道文案较长需占满整行；两项 API Key 在 sm+ 下并排两列 */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="search-provider" className="mb-1 block text-xs text-muted-foreground">
            优先通道
          </label>
          <CompactSelect
            ariaLabel="联网搜索优先通道"
            size="full"
            className="mt-0 h-9 rounded-md bg-card text-sm"
            value={provider}
            onValueChange={(v) => setProvider(v as SearchConfigDto["provider"])}
            items={[
              { value: "auto", label: "自动（Tavily → Firecrawl → Keenable）" },
              { value: "tavily", label: "Tavily 优先" },
              { value: "firecrawl", label: "Firecrawl 优先" },
              { value: "keenable", label: "仅用 Keenable 免密" },
            ]}
          />
        </div>

        <div>
          <label htmlFor="tavily-key" className="text-xs text-muted-foreground block mb-1">
            Tavily API Key（可选）
          </label>
          <Input
            id="tavily-key"
            type="password"
            value={tavilyKey}
            onChange={(e) => setTavilyKey(e.target.value)}
            placeholder={
              cfg?.hasTavilyKey ? `已配置 (${cfg.tavilyPreview})，留空不改` : "tvly-..."
            }
            autoComplete="new-password"
          />
        </div>

        <div>
          <label htmlFor="firecrawl-key" className="text-xs text-muted-foreground block mb-1">
            Firecrawl API Key（可选）
          </label>
          <Input
            id="firecrawl-key"
            type="password"
            value={firecrawlKey}
            onChange={(e) => setFirecrawlKey(e.target.value)}
            placeholder={
              cfg?.hasFirecrawlKey ? `已配置 (${cfg.firecrawlPreview})，留空不改` : "fc-..."
            }
            autoComplete="new-password"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void onSave()}>
          {busy ? "保存中…" : "保存搜索配置"}
        </Button>
        <Button size="sm" variant="outline" disabled={testing} onClick={() => void onTest()}>
          {testing ? "测试中…" : "测试联网搜索"}
        </Button>
      </div>

      {testRes ? (
        <div
          className={`rounded-lg border p-2.5 text-xs space-y-1 ${
            testRes.ok
              ? "border-success/30 bg-success/10 text-success"
              : "border-danger/30 bg-danger/10 text-danger"
          }`}
        >
          <div className="font-medium">
            {testRes.ok
              ? `连通成功 · 通道：${testRes.provider}${testRes.fallbackUsed ? "（已自动降级）" : ""} · 返回 ${testRes.results.length} 条`
              : `测试失败：${testRes.error ?? "未知错误"}`}
          </div>
          {testRes.results.slice(0, 2).map((r, i) => (
            <div key={i} className="text-fg/80 truncate">
              {i + 1}. {r.title} ({r.url})
            </div>
          ))}
        </div>
      ) : null}
    </Card>
  );
}
