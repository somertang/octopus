import { memo } from "react";
import { Streamdown } from "streamdown";
import { cn } from "@/lib/cn";

/**
 * Agent 回复的 Markdown 渲染。
 *
 * 用 Streamdown 而不是 react-markdown：Streamdown 专为「边流边渲染」设计，
 * 未闭合的 Markdown 语法（流式输出中途的 `**加粗`、`## 标题）不会闪烁或报错。
 *
 * 代码块交给 Shiki 高亮（Streamdown 内置），但自媒体场景极少出现代码，
 * 所以关掉行号和复制按钮，保持面板干净。
 */
export const Markdown = memo(function Markdown({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        // 正文排版：与 01 §9.2 的 14px 正文、1.6 行高保持一致
        "text-sm leading-relaxed text-fg",
        // 标题
        "[&_h1]:mt-3 [&_h1]:mb-1.5 [&_h1]:text-base [&_h1]:font-semibold",
        "[&_h2]:mt-3 [&_h2]:mb-1.5 [&_h2]:text-[15px] [&_h2]:font-semibold",
        "[&_h3]:mt-2.5 [&_h3]:mb-1 [&_h3]:text-sm [&_h3]:font-semibold",
        // 列表
        "[&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5",
        "[&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5",
        "[&_li]:my-0.5 [&_li]:marker:text-muted-foreground",
        // 引用与分隔线
        "[&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
        "[&_hr]:my-3 [&_hr]:border-border",
        // 行内代码与代码块
        "[&_code]:rounded [&_code]:bg-border/70 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px]",
        "[&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:border-border [&_pre]:bg-bg [&_pre]:p-2.5",
        "[&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-[12px]",
        // 表格与链接
        "[&_table]:my-2 [&_table]:w-full [&_table]:text-[12px]",
        "[&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold",
        "[&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1",
        "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2",
        "[&_strong]:font-semibold",
        "[&_p]:my-1.5",
        className,
      )}
    >
      <Streamdown
        parseIncompleteMarkdown
        // 自媒体场景不需要代码块工具条
        components={{
          code: ({ children, ...props }) => (
            <code className="font-mono" {...props}>
              {children}
            </code>
          ),
        }}
      >
        {children}
      </Streamdown>
    </div>
  );
});
