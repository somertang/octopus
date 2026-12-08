import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Activity,
  Bell,
  ChevronDown,
  ChevronUp,
  Coins,
  Cpu,
  Database,
  LoaderCircle,
  Radio,
  ShieldCheck,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import type { ModelCatalog, ModelPrices, TestConnectionResult } from "@ws/shared";
import { ModelCatalogPanel } from "@/components/ModelCatalogPanel";
import { CostControlPanel } from "@/components/gateway/CostControlPanel";
import { WechatSourceCard } from "@/components/WechatSourceCard";
import { ApifySourceCard } from "@/components/ApifySourceCard";
import { SearchSourceCard } from "@/components/SearchSourceCard";
import { MpToolsSourceCard } from "@/components/MpToolsSourceCard";
import { RadarSourcesCard } from "@/components/sources/RadarSourcesCard";
import { NotificationSettingsCard } from "@/components/settings/NotificationSettingsCard";
import { AgentRunStatsCard } from "@/components/settings/AgentRunStatsCard";
import { SystemDoctorAndScheduleCard } from "@/components/settings/SystemDoctorAndScheduleCard";
import { RemoteAccessAndWidgetCard } from "@/components/settings/RemoteAccessAndWidgetCard";
import { ResetWorkspaceCard } from "@/components/settings/ResetWorkspaceCard";
import { PlatformRulesCard } from "@/components/settings/PlatformRulesCard";
import { Badge, Button, Card, PageHeader, PageScroll } from "@/components/ui";
import { CheckField } from "@/components/ui/check-field";
import {
  readShowUnreleased,
  writeShowUnreleased,
} from "@/components/Sidebar";
import { api, type RadarSource } from "@/lib/api";
import {
  describeRequestFailure,
  modelTestFailureCode,
  isBackendUnavailable,
  isFrontendUnavailable,
  isApiRequestError,
  type ApiErrorCode,
} from "@/lib/request-error";
import { useWorkspace } from "@/state/workspace";
import { cn } from "@/lib/cn";

export type SettingsSection = "gateway" | "cost" | "sources" | "automation" | "system";

type SectionMeta = {
  id: SettingsSection;
  to: "/settings" | "/settings/cost" | "/settings/sources" | "/settings/automation" | "/settings/system";
  label: string;
  desc: string;
  icon: LucideIcon;
};

const SETTINGS_SECTIONS: SectionMeta[] = [
  {
    id: "gateway",
    to: "/settings",
    label: "模型与网关",
    desc: "连通状态、默认模型与网关目录",
    icon: Cpu,
  },
  {
    id: "cost",
    to: "/settings/cost",
    label: "费用与风控",
    desc: "模型参考单价与审批阈值",
    icon: Coins,
  },
  {
    id: "sources",
    to: "/settings/sources",
    label: "外部数据源",
    desc: "联网搜索、采集插件与热榜源",
    icon: Database,
  },
  {
    id: "automation",
    to: "/settings/automation",
    label: "通知与自动化",
    desc: "系统体检、自动调度与消息推送",
    icon: Bell,
  },
  {
    id: "system",
    to: "/settings/system",
    label: "系统与高级",
    desc: "远程访问、界面偏好与重置",
    icon: SlidersHorizontal,
  },
];

export function SettingsPage({
  section,
  tab,
}: {
  section?: SettingsSection;
  /** 向后兼容旧路由传参 */
  tab?: "gateway" | "sources";
}) {
  const activeSection: SettingsSection = section ?? tab ?? "gateway";
  const { settings, refreshSettings, account, currentPlatform } = useWorkspace();
  const [threshold, setThreshold] = useState(1);
  const [showUnreleased, setShowUnreleased] = useState(readShowUnreleased);
  const [prices, setPrices] = useState<ModelPrices>({});
  const [catalog, setCatalog] = useState<ModelCatalog>({
    gateways: [],
    models: [],
    defaults: {
      text: { gatewayId: null, modelKey: null },
      image: { gatewayId: null, modelKey: null },
      video: { gatewayId: null, modelKey: null },
      speech: { gatewayId: null, modelKey: null },
      transcription: { gatewayId: null, modelKey: null },
    },
  });
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [quickTesting, setQuickTesting] = useState(false);
  const [quickTestResult, setQuickTestResult] = useState<(
    TestConnectionResult & { code?: ApiErrorCode }
  ) | null>(null);


  // --- 热点采集源（03 §10.2 / §10.3）---
  const [radarSources, setRadarSources] = useState<RadarSource[]>([]);
  // 首帧即视为「未就绪」：避免请求未返回时先渲染「共 0 个」的空态误报
  const [sourcesLoading, setSourcesLoading] = useState(true);
  // 读取失败与「确实没有采集源」必须是两种界面：失败时给原因与重试入口
  const [sourcesError, setSourcesError] = useState<string | null>(null);

  const loadSources = async () => {
    setSourcesLoading(true);
    setSourcesError(null);
    try {
      const r = await api.radarSources();
      setRadarSources(r.sources);
    } catch (e) {
      setRadarSources([]);
      setSourcesError(e instanceof Error ? e.message : String(e));
    } finally {
      setSourcesLoading(false);
    }
  };

  useEffect(() => {
    if (!settings) return;
    setThreshold(settings.gateway.costApprovalThresholdUsd);
    setPrices(settings.gateway.modelPrices ?? {});
  }, [settings]);

  // 计算当前文本大类默认生效的模型和网关
  const currentTextModel = useMemo(() => {
    const def = catalog.defaults.text;
    return (
      (def.modelKey ? catalog.models.find((m) => m.key === def.modelKey) : undefined) ??
      (def.gatewayId
        ? catalog.models.find((m) => m.category === "text" && m.gatewayId === def.gatewayId)
        : undefined) ??
      catalog.models.find((m) => m.category === "text")
    );
  }, [catalog.defaults.text, catalog.models]);

  const currentGateway = useMemo(() => {
    const def = catalog.defaults.text;
    if (def.gatewayId) {
      return catalog.gateways.find((g) => g.id === def.gatewayId);
    }
    return catalog.gateways[0];
  }, [catalog.defaults.text, catalog.gateways]);

  const testDefaultModel = async () => {
    setQuickTesting(true);
    setQuickTestResult(null);
    try {
      const res = await api.testConnection();
      setQuickTestResult(res);
      if (res.ok) {
        toast.success(`默认文本模型连通成功 (${res.latencyMs}ms)`);
      } else {
        const code = modelTestFailureCode(res);
        setQuickTestResult({ ...res, code });
        toast.error(`上游模型测试失败：${res.message}`);
      }
    } catch (e) {
      const msg = describeRequestFailure(e);
      const backendDown = isBackendUnavailable(e);
      const frontendDown = isFrontendUnavailable(e);
      setQuickTestResult({
        ok: false,
        latencyMs: 0,
        message: msg,
        code: isApiRequestError(e) ? e.code : frontendDown ? "FRONTEND_UNAVAILABLE" : backendDown ? "BACKEND_UNAVAILABLE" : "INTERNAL_ERROR",
      });
      toast.error(
        frontendDown ? "前端服务不可达，未发出请求"
          : backendDown ? "后端服务不可达，未调用模型"
            : `模型测试异常：${msg}`,
      );
    } finally {
      setQuickTesting(false);
    }
  };

  useEffect(() => {
    if (activeSection !== "gateway" && activeSection !== "cost") return;
    void api
      .modelCatalog()
      .then((c) => setCatalog(c))
      .catch(() => {
        /* 目录读不到时由面板空态兜底 */
      })
      .finally(() => setCatalogLoaded(true));
  }, [activeSection]);

  useEffect(() => {
    if (activeSection !== "sources") return;
    void loadSources();
  }, [activeSection]);

  const activeMeta =
    SETTINGS_SECTIONS.find((s) => s.id === activeSection) ?? SETTINGS_SECTIONS[0];

  return (
    <PageScroll className="mx-auto max-w-[1720px] px-6 py-6 lg:px-8 lg:py-7">
      <PageHeader
        title="设置"
        sub={activeMeta?.desc}
        right={
          <Link
            to="/accounts"
            className="inline-flex h-8 items-center rounded-md border border-border bg-card px-3 text-xs font-medium text-fg transition-colors hover:bg-bg focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            工作区与账号管理 →
          </Link>
        }
      />

      {/* 窄视口（< lg）自动退化为顶部单行横向滚动二级导航 */}
      <nav
        aria-label="设置分区"
        className="no-scrollbar mb-5 flex gap-1.5 overflow-x-auto rounded-lg border border-border bg-card/60 p-1 lg:hidden"
      >
        {SETTINGS_SECTIONS.map((item) => {
          const Icon = item.icon;
          const isActive = item.id === activeSection;
          return (
            <Link
              key={item.id}
              to={item.to}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                isActive
                  ? "bg-primary/10 text-primary shadow-2xs"
                  : "text-muted-foreground hover:bg-bg hover:text-fg",
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* 宽屏（lg+）：左侧 210px 固定二级导航 + 右侧聚焦内容区 */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[210px_minmax(0,1fr)]">
        <aside className="hidden lg:block lg:sticky lg:top-0">
          <nav
            aria-label="设置分区导航"
            className="space-y-1 rounded-xl border border-border/80 bg-card/50 p-2"
          >
            {SETTINGS_SECTIONS.map((item) => {
              const Icon = item.icon;
              const isActive = item.id === activeSection;
              return (
                <Link
                  key={item.id}
                  to={item.to}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "group relative flex items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                    isActive
                      ? "bg-primary/10 text-primary shadow-2xs"
                      : "text-muted-foreground hover:bg-bg hover:text-fg",
                  )}
                >
                  {isActive ? (
                    <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-primary" />
                  ) : null}
                  <Icon
                    className={cn(
                      "mt-0.5 h-4 w-4 shrink-0",
                      isActive ? "text-primary" : "text-muted-foreground/80 group-hover:text-fg",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className={cn("text-xs leading-snug", isActive ? "font-semibold" : "font-medium")}>
                      {item.label}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {item.desc}
                    </div>
                  </div>
                </Link>
              );
            })}

            <div className="mt-2 border-t border-border/60 pt-2">
              <Link
                to="/accounts"
                className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-bg hover:text-fg focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">平台账号管理</span>
              </Link>
            </div>
          </nav>
        </aside>

        <section className="min-w-0 space-y-4">
          {activeSection === "gateway" ? (
            <>
              <ModelCatalogPanel catalog={catalog} loaded={catalogLoaded} onChange={setCatalog}>
                {/* 连通状态放在默认配置之后、网关目录之前。 */}
              <Card className="flex flex-wrap items-center justify-between gap-3 bg-card/60 py-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Activity className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-fg">服务连通看板</span>
                      {quickTesting ? (
                        <Badge className="bg-attention-subtle text-attention-strong">测试中…</Badge>
                      ) : quickTestResult?.ok ? (
                        <Badge className="bg-success-subtle text-success-strong">
                          正常 · {quickTestResult.latencyMs}ms
                        </Badge>
                      ) : quickTestResult && !quickTestResult.ok ? (
                        <Badge className="bg-destructive/15 text-destructive">
                          {quickTestResult.code === "FRONTEND_UNAVAILABLE"
                            ? "前端不可达"
                            : quickTestResult.code === "BACKEND_UNAVAILABLE"
                              ? "后端不可达"
                              : "上游测试失败"}
                        </Badge>
                      ) : (
                        <Badge className="bg-bg text-muted-foreground">未测试</Badge>
                      )}
                    </div>
                    {/* 分隔号用伪元素跟在上一项末尾：独立 span 换行时会跑到行首，违反中文避头尾 */}
                    <div className="mt-1 flex flex-wrap items-center gap-y-1 text-xs text-muted-foreground [&>span:not(:last-child)]:after:ml-2 [&>span:not(:last-child)]:after:text-border [&>span:not(:last-child)]:after:content-['·']">
                      <span>
                        默认文本模型：
                        <strong className="ml-1 font-mono text-fg">
                          {currentTextModel?.modelId ?? "未配置"}
                        </strong>
                      </span>
                      <span>
                        生效网关：
                        <span className="ml-1 font-medium text-fg">
                          {currentGateway?.name ?? "未配置"}
                        </span>
                      </span>
                      <span>
                        已接入 {catalog.gateways.length} 个网关 / {catalog.models.length} 个模型
                      </span>
                    </div>
                  </div>
                </div>

                {quickTestResult && !quickTestResult.ok ? (
                  <div
                    role="alert"
                    data-testid="model-test-error"
                    className="w-full rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                  >
                    {quickTestResult.message}
                    {quickTestResult.code === "FRONTEND_UNAVAILABLE" ? (
                      <span className="mt-1 block text-muted-foreground">
                        请求未到达工作台，请确认前端服务（5173）仍在运行、网络未被拦截后重试。
                      </span>
                    ) : quickTestResult.code === "BACKEND_UNAVAILABLE" ? (
                      <span className="mt-1 block text-muted-foreground">
                        请运行 <code>pnpm --filter @ws/server start</code>，待 8787 端口就绪后重试。
                      </span>
                    ) : null}
                  </div>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={quickTesting}
                  onClick={() => void testDefaultModel()}
                  className="h-8 text-xs"
                >
                  {quickTesting ? (
                    <>
                      <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      连通性测试中…
                    </>
                  ) : (
                    <>
                      <Radio className="mr-1.5 h-3.5 w-3.5 text-primary" />
                      测试默认模型
                    </>
                  )}
                </Button>
              </Card>
              </ModelCatalogPanel>
            </>
          ) : null}

          {activeSection === "cost" ? (
            <CostControlPanel
              catalog={catalog}
              initialPrices={prices}
              initialThreshold={threshold}
              defaultOpen
              onRefreshSettings={async () => {
                await refreshSettings();
              }}
            />
          ) : null}

          {activeSection === "sources" ? (
            <>
              {/* 轻配置外部源在宽屏采用多列紧凑网格：2 张卡两列并排，公众号工作区 3 张卡在超宽屏三列并排 */}
              <div
                className={cn(
                  "grid grid-cols-1 items-start gap-4 xl:grid-cols-2",
                  currentPlatform === "wechat_mp" ? "2xl:grid-cols-3" : "",
                )}
              >
                <SearchSourceCard />
                <MpToolsSourceCard />
                {/* 公众号抓取只服务公众号工作区，避免在小红书工作区露出公众号入口 */}
                {currentPlatform === "wechat_mp" ? <WechatSourceCard /> : null}
                <ApifySourceCard />
              </div>

              <RadarSourcesCard
                account={account}
                sources={radarSources}
                loading={sourcesLoading}
                error={sourcesError}
                onSourcesChange={setRadarSources}
                onReload={loadSources}
              />
            </>
          ) : null}

          {activeSection === "automation" ? (
            <>
              <SystemDoctorAndScheduleCard />
              <NotificationSettingsCard />
              <AgentRunStatsCard />
            </>
          ) : null}

          {activeSection === "system" ? (
            <>
              <RemoteAccessAndWidgetCard />

              {/* 堵点 3：重置后规则被清空会导致适配按钮永久灰显，给用户自助恢复入口 */}
              <PlatformRulesCard />

              {/* 轻量设置卡与技术运维工具在宽屏下两列并排，高危重置区保留全宽置底 */}
              <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
                {/* 未开放功能的显示开关：默认关；开启后侧栏恢复「爆款对标 / 低粉爆文 / 低粉爆图」 */}
                <Card className="space-y-2">
                  <div>
                    <div className="font-medium text-fg">未开放的功能</div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      有些入口还在开发中，默认不在侧栏显示。开启后可以在侧栏看到它们。
                    </p>
                  </div>
                  <CheckField
                    checked={showUnreleased}
                    onCheckedChange={(v) => setShowUnreleased(writeShowUnreleased(v))}
                    label="显示未开放的功能"
                    labelClassName="text-xs text-muted-foreground hover:text-fg"
                  />
                </Card>
              </div>

              <ResetWorkspaceCard />
            </>
          ) : null}
        </section>
      </div>
    </PageScroll>
  );
}
