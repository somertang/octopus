import { useState } from "react";
import { Check, ChevronDown, Circle, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/cn";

export type TraceStep = {
  id: string;
  label: string;
  status: "done" | "current" | "pending" | "warn";
};

/**
 * 执行轨迹总览。
 *
 * 面板宽度有限，这里保留原来的「单行摘要 + 点击展开」形态，
 * 只把每一行的图标与配色对齐到本项目的主题变量。
 * 具体的工具调用明细在消息流里由 ai-elements/tool-call 负责展开。
 */
export function Trace({ steps }: { steps: TraceStep[] }) {
  const [open, setOpen] = useState(false);
  const doneCount = steps.filter((s) => s.status === "done").length;
  const latest = steps[steps.length - 1];

  return (
    <div className="rounded-lg border border-border/80 bg-card/70 px-2.5 py-1.5 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left cursor-pointer"
      >
        <span className="truncate text-muted-foreground">
          执行记录（{doneCount}/{steps.length}）
          {latest ? ` · ${latest.label}` : ""}
        </span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
            open ? "rotate-180" : "",
          )}
        />
      </button>
      {/* overscroll-contain：滚到底不把滚动链传给消息区 */}
      {open ? (
        <ol className="mt-2 max-h-36 space-y-1.5 overflow-y-auto overscroll-contain border-t border-border/60 pt-2">
          {steps.map((s) => (
            <li key={s.id} className="flex items-start gap-2">
              {s.status === "done" ? (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
              ) : s.status === "warn" ? (
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-attention" />
              ) : (
                <Circle
                  className={cn(
                    "mt-0.5 h-3.5 w-3.5 shrink-0",
                    s.status === "current" ? "text-acct-text" : "text-muted-foreground",
                  )}
                />
              )}
              <span className={cn(s.status === "pending" && "text-muted-foreground")}>{s.label}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
