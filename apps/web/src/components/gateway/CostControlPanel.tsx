import type { ModelCatalog, ModelPrices } from "@ws/shared";
import { COMMON_MODEL_PRICE_BENCHMARKS, matchPriceBenchmark } from "@ws/shared";
import {
  Banknote,
  Check,
  ChevronDown,
  ChevronUp,
  Coins,
  DollarSign,
  HelpCircle,
  LoaderCircle,
  Search,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Input } from "@/components/ui";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";


export interface CostControlPanelProps {
  catalog: ModelCatalog;
  initialPrices: ModelPrices;
  initialThreshold: number;
  onRefreshSettings: () => Promise<void> | void;
  /** 在独立「费用与风控」分区展示时默认展开，避免二次点击 */
  defaultOpen?: boolean;
}

/** 输入框里的空字符串 = 没填 = 未知单价 */
function toNum(v: string): number | undefined {
  const t = v.trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export function CostControlPanel({
  catalog,
  initialPrices,
  initialThreshold,
  onRefreshSettings,
  defaultOpen = false,
}: CostControlPanelProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [threshold, setThreshold] = useState(initialThreshold);
  const [prices, setPrices] = useState<ModelPrices>(initialPrices);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "missing" | "configured">("all");
  const [autoSaveStatus, setAutoSaveStatus] = useState<"idle" | "saving" | "saved">("idle");

  // 同步外部 props
  useMemo(() => {
    setPrices(initialPrices);
    setThreshold(initialThreshold);
  }, [initialPrices, initialThreshold]);

  /** 确定参与单价估算的模型集合 */
  const routedModels = useMemo(() => {
    const ids = new Set<string>();
    const addById = (modelId: string | undefined) => {
      if (modelId) ids.add(modelId);
    };

    // 1) 每个大类的默认模型
    for (const cat of ["text", "image", "video", "speech", "transcription"] as const) {
      const def = catalog.defaults[cat];
      const hit =
        (def.modelKey ? catalog.models.find((m) => m.key === def.modelKey) : undefined) ??
        (def.gatewayId
          ? catalog.models.find((m) => m.category === cat && m.gatewayId === def.gatewayId)
          : undefined) ??
        catalog.models.find((m) => m.category === cat);
      addById(hit?.modelId);
    }

    // 2) 图像类出图模型全部纳入计费
    for (const m of catalog.models) {
      if (m.category === "image") ids.add(m.modelId);
    }

    // 3) 已经填过单价的模型
    for (const [modelId, p] of Object.entries(prices)) {
      if (p.inputPerMTok != null || p.outputPerMTok != null || p.perImage != null) {
        ids.add(modelId);
      }
    }

    return [...ids].sort();
  }, [catalog.models, catalog.defaults, prices]);

  const imageModelSet = useMemo(() => {
    const set = new Set<string>();
    for (const m of catalog.models) {
      if (m.category === "image") set.add(m.modelId);
    }
    return set;
  }, [catalog.models]);

  // 计算配置比例
  const configuredCount = useMemo(() => {
    return routedModels.filter((m) => {
      const p = prices[m];
      return p && (p.inputPerMTok != null || p.outputPerMTok != null || p.perImage != null);
    }).length;
  }, [routedModels, prices]);

  // 过滤后的模型列表
  const filteredModels = useMemo(() => {
    return routedModels.filter((m) => {
      if (searchQuery && !m.toLowerCase().includes(searchQuery.toLowerCase())) {
        return false;
      }
      const p = prices[m];
      const hasConfig = p && (p.inputPerMTok != null || p.outputPerMTok != null || p.perImage != null);
      if (filterMode === "missing") return !hasConfig;
      if (filterMode === "configured") return hasConfig;
      return true;
    });
  }, [routedModels, searchQuery, filterMode, prices]);

  // 自动保存函数（防抖/失焦触发）
  const triggerAutoSave = async (nextPrices: ModelPrices, nextThreshold: number) => {
    setAutoSaveStatus("saving");
    try {
      await api.patchSettings({
        gateway: {
          costApprovalThresholdUsd: nextThreshold,
          modelPrices: nextPrices,
        },
      });
      await onRefreshSettings();
      setAutoSaveStatus("saved");
      setTimeout(() => setAutoSaveStatus("idle"), 2500);
    } catch (e) {
      setAutoSaveStatus("idle");
      toast.error(`自动保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handlePriceChange = (
    model: string,
    field: "inputPerMTok" | "outputPerMTok" | "perImage",
    val: string,
  ) => {
    const nextPrices = { ...(prices ?? {}) };
    const cur = { ...(nextPrices[model] ?? {}) };
    const num = toNum(val);
    if (num === undefined) {
      delete cur[field];
    } else {
      cur[field] = num;
    }
    nextPrices[model] = cur;
    setPrices(nextPrices);
  };

  const handlePriceBlur = () => {
    void triggerAutoSave(prices, threshold);
  };

  const handleThresholdBlur = () => {
    void triggerAutoSave(prices, threshold);
  };

  // 一键填充常用参考价
  const handleApplyPresets = async () => {
    let appliedCount = 0;
    const next = { ...prices };

    for (const m of routedModels) {
      // 按「模型名主干」匹配：跨网关前缀与 -sg/-preview 后缀不再漏配
      const hit = matchPriceBenchmark(m, COMMON_MODEL_PRICE_BENCHMARKS);
      if (!hit) continue;
      next[m] = {
        ...next[m],
        ...(hit.price.inputPerMTok != null ? { inputPerMTok: hit.price.inputPerMTok } : {}),
        ...(hit.price.outputPerMTok != null ? { outputPerMTok: hit.price.outputPerMTok } : {}),
        ...(hit.price.perImage != null ? { perImage: hit.price.perImage } : {}),
      };
      appliedCount++;
    }

    if (appliedCount === 0) {
      toast.info("当前列表中的模型未匹配到官方基准，可手动录入单价");
      return;
    }

    setPrices(next);
    await triggerAutoSave(next, threshold);
    toast.success(`已为 ${appliedCount} 个常用模型智能套用基准参考价`);
  };

  return (
    <Card className="transition-all duration-200">
      {/* 头部摘要栏（支持点击折叠/展开） */}
      <div
        className="flex cursor-pointer items-center justify-between py-1 select-none"
        onClick={() => setIsOpen((v) => !v)}
      >
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-attention-subtle text-attention-strong">
            <Coins className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-medium text-fg">费用与风控管理</span>
              <Badge
                className={cn(
                  "font-mono text-[11px]",
                  configuredCount >= routedModels.length
                    ? "bg-bg text-muted-foreground"
                    : "bg-attention-subtle text-attention-strong",
                )}
              >
                {configuredCount} / {routedModels.length} 已定价
              </Badge>
              <Badge className="bg-bg text-muted-foreground font-mono text-[11px]">
                阈值: ${threshold}
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              维护模型单价以精准核算每篇内容生成成本；设置单次操作审批红线。失焦即时保存。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {autoSaveStatus === "saving" ? (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              正在保存…
            </span>
          ) : autoSaveStatus === "saved" ? (
            <span className="flex items-center gap-1 text-xs text-success-foreground font-medium">
              <Check className="h-3.5 w-3.5" />
              已保存
            </span>
          ) : null}

          <div className="rounded-md p-1 text-muted-foreground hover:bg-bg hover:text-fg">
            {isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </div>
        </div>
      </div>

      {/* 展开内容区域 */}
      {isOpen ? (
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          {/* 风控审批阈值卡片 */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/80 bg-bg/50 p-3">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-primary" />
              <div className="text-xs">
                <span className="font-medium text-fg">单次操作风控审批阈值</span>
                <span className="ml-2 text-muted-foreground">
                  当单次任务预估费用超过此金额时，必须经过人工确认才继续执行。
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">$</span>
              <Input
                type="number"
                aria-label="单次操作风控审批阈值（美元）"
                min="0.1"
                step="0.5"
                value={threshold}
                onChange={(e) => setThreshold(Number(e.target.value) || 0)}
                onBlur={handleThresholdBlur}
                className="h-8 w-24 text-right font-mono text-xs"
              />
              <span className="text-xs text-muted-foreground">美元 / 次</span>
            </div>
          </div>

          {/* 表格操作过滤工具栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索模型名称…"
                  aria-label="搜索模型名称"
                  className="h-8 w-44 pl-8 text-xs"
                />
              </div>

              <div className="flex rounded-md border border-border bg-bg p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setFilterMode("all")}
                  className={cn(
                    "rounded px-2 py-0.5 transition",
                    filterMode === "all" ? "bg-card font-medium text-fg shadow-sm" : "text-muted-foreground hover:text-fg",
                  )}
                >
                  全部 ({routedModels.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode("missing")}
                  className={cn(
                    "rounded px-2 py-0.5 transition",
                    filterMode === "missing"
                      ? "bg-card font-medium text-fg shadow-sm"
                      : "text-muted-foreground hover:text-fg",
                  )}
                >
                  待补全 ({routedModels.length - configuredCount})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode("configured")}
                  className={cn(
                    "rounded px-2 py-0.5 transition",
                    filterMode === "configured"
                      ? "bg-card font-medium text-fg shadow-sm"
                      : "text-muted-foreground hover:text-fg",
                  )}
                >
                  已定价 ({configuredCount})
                </button>
              </div>
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleApplyPresets()}
              className="h-8 text-xs"
            >
              <Sparkles className="mr-1.5 h-3.5 w-3.5 text-primary" />
              套用常用模型参考价
            </Button>
          </div>

          {/* 单价明细表格 */}
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-bg/80 text-muted-foreground">
                <tr>
                  <th className="py-2.5 pl-3 font-medium">模型 ID</th>
                  <th className="py-2.5 pr-2 font-medium">
                    输入 / 百万 token <span className="font-normal text-[11px]">($/MTok)</span>
                  </th>
                  <th className="py-2.5 pr-2 font-medium">
                    输出 / 百万 token <span className="font-normal text-[11px]">($/MTok)</span>
                  </th>
                  <th className="py-2.5 pr-3 font-medium">
                    出图单张单价 <span className="font-normal text-[11px]">($/张)</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60 bg-card">
                {filteredModels.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-muted-foreground">
                      没有符合条件的模型
                    </td>
                  </tr>
                ) : (
                  filteredModels.map((m) => {
                    const p = prices[m] ?? {};
                    const isImage = imageModelSet.has(m);
                    return (
                      <tr key={m} className="transition-colors hover:bg-bg/40">
                        <td className="py-2 pl-3 font-mono text-xs text-fg">
                          <div className="flex items-center gap-1.5">
                            <span>{m}</span>
                            {isImage ? (
                              <Badge className="bg-primary/10 text-primary text-[10px] py-0 px-1">
                                图像类
                              </Badge>
                            ) : null}
                          </div>
                        </td>

                        {/* 输入单价 */}
                        <td className="py-2 pr-2">
                          <div className="relative w-28">
                            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground">
                              $
                            </span>
                            <Input
                              className="h-7 w-full pl-5 pr-1 font-mono text-xs"
                              inputMode="decimal"
                              placeholder="未知"
                              aria-label={`${m} 输入百万 token 单价`}
                              value={p.inputPerMTok ?? ""}
                              onChange={(e) =>
                                handlePriceChange(m, "inputPerMTok", e.target.value)
                              }
                              onBlur={handlePriceBlur}
                            />
                          </div>
                        </td>

                        {/* 输出单价 */}
                        <td className="py-2 pr-2">
                          <div className="relative w-28">
                            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground">
                              $
                            </span>
                            <Input
                              className="h-7 w-full pl-5 pr-1 font-mono text-xs"
                              inputMode="decimal"
                              placeholder="未知"
                              aria-label={`${m} 输出百万 token 单价`}
                              value={p.outputPerMTok ?? ""}
                              onChange={(e) =>
                                handlePriceChange(m, "outputPerMTok", e.target.value)
                              }
                              onBlur={handlePriceBlur}
                            />
                          </div>
                        </td>

                        {/* 图像按张单价 */}
                        <td className="py-2 pr-3">
                          {isImage ? (
                            <div className="relative w-28">
                              <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground">
                                $
                              </span>
                              <Input
                                className="h-7 w-full pl-5 pr-1 font-mono text-xs"
                                inputMode="decimal"
                                placeholder="未知"
                                aria-label={`${m} 出图单张单价`}
                                value={p.perImage ?? ""}
                                onChange={(e) =>
                                  handlePriceChange(m, "perImage", e.target.value)
                                }
                                onBlur={handlePriceBlur}
                              />
                            </div>
                          ) : (
                            <span className="pl-4 text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>💡 提示：输入框失焦后将自动触发保存，单价留空时计费按「未知」展示，不按 0 元计。</span>
            {autoSaveStatus === "saved" ? (
              <span className="text-success-foreground font-medium">✓ 已保存至系统配置</span>
            ) : null}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
