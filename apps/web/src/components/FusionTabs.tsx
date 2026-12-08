import { Link } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";

export type FusionTab = {
  key: string;
  label: string;
  icon: LucideIcon;
  /** 该视图的规范路由（旧入口也指向这里，保证深链与高亮一致） */
  to: string;
  /** 可选计数：只展示真实拿到的数字，拿不到就不显示，避免假数据 */
  count?: number | null;
};

/**
 * 融合页的页内一级视图切换条。
 *
 * 设计取舍：只做「导航壳」，下方直接渲染各原子页面（它们自带 PageScroll），
 * 因此不需要给子页面加 embedded 开关，也不会出现双层滚动容器。
 */
export function FusionTabs({
  tabs,
  activeKey,
  className,
}: {
  tabs: FusionTab[];
  activeKey: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "shrink-0 border-b border-border/60 bg-bg/70 backdrop-blur supports-[backdrop-filter]:bg-bg/50",
        className,
      )}
    >
      <nav
        aria-label="视图切换"
        role="tablist"
        className="mx-auto flex max-w-[1720px] items-center gap-1 px-5 py-2 md:px-8"
      >
        {tabs.map((t) => {
          const active = t.key === activeKey;
          const Icon = t.icon;
          return (
            <Link
              key={t.key}
              to={t.to}
              role="tab"
              aria-selected={active}
              className={cn(
                "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
                active
                  ? "bg-primary/10 text-primary shadow-2xs"
                  : "text-muted-foreground hover:bg-bg hover:text-fg",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
              {typeof t.count === "number" ? (
                <span
                  className={cn(
                    "rounded px-1 text-[10px] tabular-nums",
                    active ? "bg-primary/15 text-primary" : "bg-border/50 text-muted-foreground",
                  )}
                >
                  {t.count}
                </span>
              ) : null}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
