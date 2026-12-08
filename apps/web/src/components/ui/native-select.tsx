import type { ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/cn";

/**
 * 下拉选择的紧凑形态。
 *
 * 项目里多处用的是「一排按钮里塞一个小下拉」（批量出图范围、上传目标页码、
 * 排版参数等），原生 <select> 的样式在深色模式下跟周围控件对不齐，
 * Base UI 的复合 Select 又比这些场景需要的更重。
 *
 * 这里保留项目原本的视觉规格（h-8、12px 字号、圆角边框），
 * 但换成 shadcn Select 的触发器与浮层：
 *   - 浮层跟随系统深色模式、圆角、阴影统一；
 *   - 支持键盘导航（↑↓/Enter/Esc）与焦点管理；
 *   - 不再依赖原生 select 在不同平台上的差异。
 */
export function CompactSelect({
  value,
  onValueChange,
  items,
  ariaLabel,
  size = "md",
  className,
  disabled,
}: {
  value: string;
  onValueChange: (value: string) => void;
  /** 选项列表；value 为空字符串表示「未选中」 */
  items: Array<{ value: string; label: string }>;
  ariaLabel?: string;
  /** md：32px 高、12px 字号；xs：24px 高、10px 字号；full：占满容器、14px 字号 */
  size?: "md" | "xs" | "full";
  className?: string;
  disabled?: boolean;
}) {
  const xs = size === "xs";
  const full = size === "full";
  return (
    <Select value={value} onValueChange={(v) => onValueChange(v ?? "")} disabled={disabled}>
      <SelectTrigger
        size="sm"
        aria-label={ariaLabel}
        className={cn(
          xs
            ? "h-6 w-auto min-w-0 gap-0.5 rounded border border-border bg-bg px-1 text-[10px] text-fg"
            : full
              ? "mt-1 h-8 w-full min-w-0 gap-1 rounded border border-border bg-card px-2 text-sm text-fg"
              : "h-8 w-auto min-w-0 gap-1 rounded-lg border border-border bg-bg px-2 text-xs text-fg",
          "[&_svg]:size-3.5",
          className,
        )}
      >
        {/* 不加 children 时 Base UI 会渲染原始 value（如 "missing"），必须显式给 label */}
        <SelectValue>{items.find((it) => it.value === value)?.label ?? ""}</SelectValue>
      </SelectTrigger>
      <SelectContent className="text-xs">
        {items.map((it) => (
          <SelectItem key={it.value} value={it.value} className="text-xs">
            {it.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function CompactSelectOption({
  value,
  label,
}: {
  value: string;
  label: ReactNode;
}) {
  return (
    <SelectItem value={value} className="text-xs">
      {label}
    </SelectItem>
  );
}
