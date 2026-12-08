import { Button } from "@/components/ui";
import type { Suggestion } from "./suggestions";

/**
 * 一行可横向滚动的建议胶囊。
 * 参照 shadcn AI Elements 的 Suggestion：outline 按钮、横向滚动、点击即发送。
 *
 * 与参考实现的差异（均为适配本项目）：
 * - 用项目已有的 .no-scrollbar 代替 scrollbar-none；
 * - 不加 scroll-fade-x 渐隐（项目没有这个工具类，且建议通常 3-5 条，
 *   overflow-x-auto 已足够，不为一个渐隐效果引入额外 mask CSS）。
 */
export function SuggestionRow({
  suggestions,
  onPick,
  disabled,
  ariaLabel = "建议提问",
}: {
  suggestions: Suggestion[];
  onPick: (s: Suggestion) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  if (suggestions.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="no-scrollbar flex gap-1.5 overflow-x-auto overscroll-x-contain pb-0.5"
    >
      {suggestions.map((item) => (
        <Button
          key={item.label}
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => onPick(item)}
          title={item.prompt}
          className="shrink-0 rounded-full text-[11px] font-normal"
        >
          {item.label}
        </Button>
      ))}
    </div>
  );
}
