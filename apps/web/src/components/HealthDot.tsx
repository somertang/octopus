import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { RefreshCw, Stethoscope } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useDismissOutside } from "@/lib/useDismissOutside";

type Report = Awaited<ReturnType<typeof api.systemDoctor>>["report"];

const DOT_CLASS: Record<Report["overall"], string> = {
  ok: "bg-success",
  warn: "bg-attention",
  error: "bg-danger",
};

const OVERALL_LABEL: Record<Report["overall"], string> = {
  ok: "系统正常",
  warn: "有待配置项",
  error: "系统异常",
};

/**
 * 顶栏健康状态灯（借鉴麦田每页顶部的四枚胶囊）。
 *
 * 为什么只查一次：doctor 会读配置、查数据库、看模型目录，放在布局层轮询
 * 等于让每个页面都背着一次体检。进入应用查一次 + 手动刷新足够回答
 * 「我是不是哪里没配」这个问题。
 *
 * 失败时不显示红灯：体检接口本身失败不等于系统异常，用灰点表示「没读到」，
 * 避免把一次网络抖动说成故障。
 */
export function HealthDot({
  align = "right",
  compact = false,
}: {
  /** 弹层对齐方向：顶栏用 right，左栏底部用 left（避免向左溢出视口） */
  align?: "left" | "right";
  /**
   * 侧栏折叠态：只保留状态圆点。
   * 之前文字用 `hidden lg:inline` 按视口断点显隐，与「侧栏是否折叠」无关——
   * 宽视口下把侧栏折叠后，文字仍会挤进 ~48px 的容器里逐字换行。
   */
  compact?: boolean;
} = {}) {
  const [report, setReport] = useState<Report | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const run = async () => {
    setLoading(true);
    try {
      const res = await api.systemDoctor();
      setReport(res.report);
    } catch {
      // 体检失败保持上一次结果；从没成功过则显示灰点
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void run();
  }, []);

  // 与侧栏空间下拉共用同一套外部点击判定：弹窗内容不算「外部」。
  // 当前面板内没有 Dialog，这里是防御性复用，避免将来加弹窗时重踩坑。
  useDismissOutside(boxRef, {
    enabled: open,
    onDismiss: () => setOpen(false),
  });

  const overall = report?.overall ?? null;
  const attention = report?.items.filter((i) => i.status !== "ok") ?? [];
  // 折叠态没有文字，把「有哪些待处理」放进 title / aria-label，避免只剩一枚无信息的圆点
  const statusLabel = overall ? OVERALL_LABEL[overall] : "尚未体检";
  const hoverLabel =
    compact && attention.length ? `${statusLabel}（${attention.length} 项待处理）` : statusLabel;

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`系统健康状态：${hoverLabel}`}
        aria-expanded={open}
        title={hoverLabel}
        className={cn(
          "flex h-8 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 text-xs transition-colors",
          open
            ? "border-border bg-card text-fg"
            : "border-transparent text-muted-foreground hover:border-border/70 hover:bg-card hover:text-fg",
        )}
      >
        <span
          className={cn(
            "h-2 w-2 shrink-0 rounded-full",
            overall ? DOT_CLASS[overall] : "bg-muted-foreground/40",
            overall === "error" && "animate-pulse",
          )}
        />
        {/* 显隐只看侧栏是否折叠，不再跟视口断点走：展开的侧栏宽度足够放下一行 */}
        <span className={cn("truncate", compact ? "hidden" : "block")}>
          {loading && !report ? "体检中…" : overall ? OVERALL_LABEL[overall] : "未体检"}
        </span>
      </button>

      {open ? (
        <div
          className={cn(
            "absolute top-full z-50 mt-1 w-[22rem] rounded-xl border border-border bg-card p-3 shadow-xl",
            align === "left" ? "left-0" : "right-0",
          )}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
              <Stethoscope className="h-3.5 w-3.5 text-primary" />
              系统健康
              {report ? (
                <span className="font-normal text-muted-foreground">
                  {attention.length ? `${attention.length} 项待处理` : "全部正常"}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => void run()}
              disabled={loading}
              aria-label="重新体检"
              className="flex h-6 items-center gap-1 rounded-md border border-border px-1.5 text-[11px] text-muted-foreground hover:bg-bg hover:text-fg disabled:opacity-60"
            >
              <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
              重查
            </button>
          </div>

          {report ? (
            <div className="max-h-72 space-y-1.5 overflow-y-auto">
              {report.items.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-border/60 bg-bg/40 px-2 py-1.5 text-[11px]"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        item.status === "ok"
                          ? "bg-success"
                          : item.status === "error"
                            ? "bg-danger"
                            : "bg-attention",
                      )}
                    />
                    <span className="font-medium text-fg">{item.name}</span>
                  </div>
                  <div className="mt-0.5 pl-3 text-muted-foreground">{item.detail}</div>
                  {item.suggestion ? (
                    <div className="mt-0.5 pl-3 text-attention-strong">建议：{item.suggestion}</div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              还没读到体检结果。点「重查」再试一次。
            </p>
          )}

          <div className="mt-2 flex items-center justify-between border-t border-border/60 pt-2 text-[11px]">
            <span className="text-muted-foreground">
              {report?.checkedAt
                ? `检查于 ${new Date(report.checkedAt).toLocaleTimeString("zh-CN", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}`
                : ""}
            </span>
            <Link
              to="/settings"
              onClick={() => setOpen(false)}
              className="text-primary hover:underline"
            >
              去设置 →
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
