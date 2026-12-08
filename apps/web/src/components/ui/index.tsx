/**
 * UI 组件统一出口（shadcn/ui 迁移的兼容层）。
 *
 * 背景：仓库原先只有 `components/ui.tsx`（手写原子组件）。迁移到 shadcn/ui 后，
 * 官方约定组件放在 `components/ui/<name>.tsx`，与本文件路径冲突。
 *
 * 处理方式：
 *   - 底层组件由 shadcn CLI / registry 生成，放在同目录的独立文件里；
 *   - 本文件仍是全站唯一出口，对外保留原有的业务 props
 *     （Button 的 variant="primary"、Badge 的 tone、Button 的 size="sm" 等），
 *     让 20 个引用文件无需改动即可继续工作；
 *   - 需要 shadcn 原始 API 的地方，直接从 `@/components/ui/<name>` 引入。
 *
 * 命名约定：
 *   - `Button` 等常用组件同时导出两种形态：
 *     - 业务形态（默认导出语义）：保持老 props，视觉沿用本项目设计规范；
 *     - shadcn 形态：`buttonVariants` 等底层工厂函数，需要自定义 variant 时用。
 */
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from "react";
import { cn } from "@/lib/cn";
import {
  Button as ShadcnButton,
  buttonVariants,
} from "./button";
import {
  Card as ShadcnCard,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./card";
import { Badge as ShadcnBadge } from "./badge";
import { Input as ShadcnInput } from "./input";
import { Skeleton } from "./skeleton";

export { buttonVariants };
export {
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
  Skeleton,
};

/**
 * 按钮。
 *
 * 保留原有业务 API：
 *   variant: default | primary | ghost | danger | outline
 *   size:    sm（26px 高）| md（32px 高）
 *
 * 03 §9.2 规定按钮 32px、小按钮 26px，所以这里的尺寸不走 shadcn 默认的
 * h-8/h-7，而是显式写死高度，保证迁移前后视觉一致。
 *
 * 变体映射的关键：必须把 variant 传给 <ShadcnButton>，不能只把变体样式
 * 拼进 className。shadcn 的 Button 内部按自己的 variant 生成整组类
 * （bg-primary / text-primary-foreground 等），如果只传 className，
 * 它仍会按默认的 default 变体渲染，白字 text-primary-foreground 就会
 * 残留在 outline / ghost 按钮上——outline 变体在 buttonVariants 里本来
 * 就没有文字色（靠继承），没有对手类可覆盖，结果是浅色底压白字，
 * 对比度只有 1.07，文字完全看不见。
 */
export function Button({
  className,
  variant = "default",
  size = "md",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "default" | "primary" | "ghost" | "danger" | "outline";
  size?: "sm" | "md" | "icon-sm";
}) {
  // 项目变体 -> shadcn 变体
  const shadcnVariant =
    variant === "primary"
      ? "default"
      : variant === "outline"
        ? "outline"
        : variant === "ghost"
          ? "ghost"
          : variant === "danger"
            ? "destructive"
            : // default：深底浅字，shadcn 没有等价变体，借 secondary 再覆盖
              "secondary";

  return (
    <ShadcnButton
      variant={shadcnVariant}
      className={cn(
        // 尺寸按本项目规范写死，不跟 shadcn 的 size 变体
        size === "sm"
          ? "h-[26px] gap-1 px-2 text-xs"
          : size === "icon-sm"
            ? // 纯图标按钮：方形 28px，图标 14px
              "size-7 gap-0 p-0 [&_svg:not([class*='size-'])]:size-3.5"
            : "h-8 gap-1.5 px-3 text-sm",
        // 各变体的配色沿用本项目设计规范（迁移前的 ui.tsx），
        // 不完全依赖 shadcn 默认值——shadcn 的语义色与本项目不完全一致。
        variant === "default" && "bg-fg text-bg hover:bg-fg hover:underline",
        // primary 的前景色跟随 --primary-foreground：浅色模式下它是白字，
        // 深色模式下主色是亮靛蓝（#818cf8），白字压上去只有 2.98:1 看不清，
        // 此时需要近黑字（对比度约 9:1）。迁移前硬编码 text-white 时同样有问题。
        variant === "primary" && "bg-primary text-primary-foreground hover:bg-primary hover:underline",
        variant === "outline" && "border-border bg-card text-fg hover:bg-bg",
        variant === "ghost" && "bg-transparent text-fg hover:bg-border/60",
        variant === "danger" && "bg-destructive text-destructive-foreground hover:bg-destructive dark:bg-destructive dark:hover:bg-destructive hover:underline disabled:opacity-100 disabled:border-dashed disabled:border-current",
        // 圆角按 03 §9.2 校准回 6px（shadcn 默认 rounded-lg 是 8px）。
        // shadcn 组件内部把 rounded-lg 写在 cva 的基类里，twMerge 覆盖不赢，
        // 这里用 Tailwind v4 的重要修饰符强制生效。
        "rounded-md!",
        className,
      )}
      {...props}
    />
  );
}

/**
 * 卡片。
 *
 * shadcn 的 Card 用 ring-1 ring-foreground/10 代替边框，本项目用的是
 * 明确的 border-border，这里保留原来的边框观感（8px 圆角、1px 边框）。
 */
export function Card({
  className,
  children,
  id,
}: {
  className?: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <ShadcnCard
      id={id}
      className={cn(
        // shadcn Card 的圆角/内边距/gap 写在组件内部（rounded-xl + --card-spacing），
        // 用重要修饰符强制覆盖回本项目规范：8px 圆角、16px 内边距、无 gap
        "rounded-lg! border border-border bg-card p-4! text-card-foreground ring-0 gap-0!",
        className,
      )}
    >
      {children}
    </ShadcnCard>
  );
}

/**
 * 徽标。
 *
 * 老 API 是 tone（muted | acct | attention | success | danger），
 * 这里映射到 shadcn Badge 的 variant + 色调类名。
 */
export function Badge({
  children,
  tone = "muted",
  className,
}: {
  children: ReactNode;
  tone?: "muted" | "acct" | "attention" | "success" | "danger";
  className?: string;
}) {
  return (
    <ShadcnBadge
      variant="secondary"
      className={cn(
        // shadcn Badge 默认 h-5 会把多行文字压扁，这里改回自适应高度
        "h-auto rounded-full px-2 py-0.5 text-xs font-medium",
        tone === "muted" && "bg-border/70 text-muted-foreground",
        tone === "acct" && "bg-acct-soft text-acct-text",
        tone === "attention" && "bg-attention-subtle text-attention-strong",
        tone === "success" && "bg-success/15 text-success",
        tone === "danger" && "bg-danger/15 text-danger",
        className,
      )}
    >
      {children}
    </ShadcnBadge>
  );
}

/** 输入框。保留 h-9 高度与 focus 边框行为。 */
export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <ShadcnInput
      className={cn(
        "h-9 w-full rounded-md border border-border bg-card px-3 text-sm focus-visible:border-primary",
        className,
      )}
      {...props}
    />
  );
}

/**
 * 下拉选择。
 *
 * 刻意保留原生 <select>：shadcn 的 Select 是 Base UI 复合组件（Trigger/Content/Item），
 * 与现有 2 处 `Select` 用法（直接渲染 <option>）不兼容。
 * 迁移到复合组件时由 Batch 3 单独改造这两处调用方。
 */
export function Select({
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        // 原生 select 没有自带 focus ring，需要自己画（与 shadcn 组件一致）。
        // 全局兜底焦点规则已降层到 @layer base，优先级低于 utilities，
        // 这里用 utilities 层的 focus-visible:ring-* 才能稳定生效。
        "h-9 rounded-md border border-border bg-card px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export function PageHeader({
  title,
  sub,
  right,
}: {
  title: string;
  sub?: string;
  right?: ReactNode;
}) {
  return (
    // 窄视口下右侧按钮组会挤压副标题（曾把账号信息压到 178px、断成三行）。
    // 这里给左侧留最小可读宽度，放不下时让右侧整体换行，而不是继续压缩文字。
    <div className="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className="min-w-0 flex-[1_1_16rem] [overflow-wrap:anywhere]">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {/* text-balance：中文副标题换行时均衡各行长度，避免最后一行只剩一个字 */}
        {sub ? <p className="mt-1 text-balance text-sm text-muted-foreground">{sub}</p> : null}
      </div>
      {right ? <div className="min-w-0 max-w-full flex flex-wrap items-center gap-2 [&>.flex]:max-w-full [&>.flex]:flex-wrap [&_button]:max-w-full [&_button]:h-auto [&_button]:min-h-7 [&_button]:whitespace-normal">{right}</div> : null}
    </div>
  );
}

/**
 * 普通页面的统一滚动容器。
 *
 * 全站滚动策略（自上而下只允许一个纵向滚动容器）：
 *   AppLayout 的内容区 overflow-hidden 不滚 → 页面容器占满剩余高度 → 页面自己滚。
 *
 * 之所以不让 AppLayout 直接滚：那样每页都得在内部再套一层 overflow:auto，
 * 于是外层多出一截几十像素的幽灵滚动条（footer 撑出来的），
 * 内层才是真正在滚的内容——这就是「同一页面两个垂直滚动条」的成因。
 *
 * 用法：把页面根节点的 <div className="px-8 py-7"> 换成 <PageScroll className="px-8 py-7">。
 */
export function PageScroll({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("page-scroll h-full min-h-0 min-w-0 overflow-auto", className)}>
      {children}
    </div>
  );
}

/**
 * 表格骨架屏：加载时先占住行高，避免内容突然出现造成的布局跳动。
 * 只在加载超过一瞬时才看得见——本地应用通常一闪而过，但慢的时候体验差别很大。
 */
export function TableSkeleton({
  rows = 6,
  cols = 4,
}: {
  rows?: number;
  cols?: number;
}) {
  return (
    <div aria-hidden className="animate-pulse">
      <div className="flex gap-4 border-b border-border bg-bg px-4 py-2">
        {Array.from({ length: cols }).map((_, i) => (
          <div
            key={i}
            className="h-3 flex-1 rounded bg-border"
            style={{ maxWidth: i === 0 ? "40%" : "18%" }}
          />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex gap-4 border-b border-border px-4 py-3 last:border-0">
          {Array.from({ length: cols }).map((_, c) => (
            <div
              key={c}
              className="h-3 flex-1 rounded bg-border/70"
              style={{
                maxWidth: c === 0 ? "55%" : "18%",
                // 每行宽度略有差异，看起来更像真实内容而不是条纹
                opacity: 1 - (r % 3) * 0.15,
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * 卡片网格骨架屏：加载时提供匹配卡片看板形态的平滑占位，消除 CLS 抖动。
 */
export function CardGridSkeleton({
  count = 6,
  className,
}: {
  count?: number;
  className?: string;
}) {
  return (
    <div
      aria-hidden
      className={cn(
        "grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 animate-pulse",
        className,
      )}
    >
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-lg border border-border bg-card p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="h-4 w-16 rounded-full bg-border" />
            <div className="h-4 w-12 rounded-full bg-border/80" />
          </div>
          <div className="space-y-1.5">
            <div className="h-4 w-4/5 rounded bg-border" />
            <div className="h-3 w-3/5 rounded bg-border/60" />
          </div>
          <div className="h-8 rounded bg-border/40" />
          <div className="flex items-center justify-between border-t border-border/60 pt-2">
            <div className="h-4 w-20 rounded bg-border/60" />
            <div className="h-6 w-14 rounded bg-border" />
          </div>
        </div>
      ))}
    </div>
  );
}
