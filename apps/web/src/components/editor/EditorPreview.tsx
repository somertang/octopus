import { useMemo, useState } from "react";

/**
 * 小红书笔记预览（对标 Reditor 的「笔记预览」）。
 *
 * 两种形态（Reditor 的单选切换）：
 * - 笔记页：创作者信息条 + 标题 + 正文 + 话题 + 底部操作条
 * - 发现页：瀑布流卡片 + 点赞数（突出视觉吸引力）
 */
export type PreviewMode = "note" | "feed";

function paragraphsOf(body: string): string[] {
  return body
    .trim()
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function EditorPreview({
  title,
  body,
  tags,
}: {
  title: string;
  body: string;
  tags: string[];
}) {
  const [mode, setMode] = useState<PreviewMode>("note");
  const paras = useMemo(() => paragraphsOf(body), [body]);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        {(
          [
            ["note", "笔记页"],
            ["feed", "发现页"],
          ] as const
        ).map(([m, label]) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            className={`rounded-md border px-2 py-1 text-[11px] transition-colors ${
              mode === m
                ? "border-primary bg-primary/10 font-semibold text-fg"
                : "border-border bg-bg/60 text-muted-foreground hover:text-fg"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "note" ? (
        <div className="rounded-2xl border border-border bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between border-b border-border/40 pb-2">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-tr from-rose-500 to-amber-400 text-[10px] font-bold text-white">
                我
              </div>
              <div>
                <div className="text-xs font-semibold leading-none text-fg">
                  我的账号
                </div>
                <div className="mt-0.5 text-[10px] text-muted-foreground">
                  关注 1.2w · 笔记精选
                </div>
              </div>
            </div>
            <span className="rounded-full border border-rose-500/20 bg-rose-500/10 px-2 py-0.5 text-[10px] font-medium text-rose-500">
              + 关注
            </span>
          </div>

          {title ? (
            <h3 className="pt-2 text-sm font-bold leading-snug tracking-tight text-fg">
              {title}
            </h3>
          ) : null}

          <div className="space-y-2 pt-1.5 text-xs leading-relaxed text-fg/90">
            {paras.length > 0 ? (
              paras.map((p, i) => {
                const heading = p.match(/^#{1,3}\s+(.+)$/);
                if (heading) {
                  return (
                    <div key={i} className="pt-1 text-xs font-bold text-fg">
                      {heading[1]}
                    </div>
                  );
                }
                return (
                  <p key={i} className="whitespace-pre-line leading-relaxed">
                    {p}
                  </p>
                );
              })
            ) : (
              <p className="italic text-muted-foreground/60">正文内容为空…</p>
            )}
          </div>

          {tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {tags.map((t) => (
                <span key={t} className="text-[11px] font-medium text-primary">
                  {t.startsWith("#") ? t : `#${t}`}
                </span>
              ))}
            </div>
          ) : null}

          <div className="mt-2 flex items-center justify-between border-t border-border/50 pt-2 text-[11px] text-muted-foreground">
            <span className="truncate rounded-full border border-border/60 bg-card/80 px-3 py-1">
              说点什么...
            </span>
            <div className="flex items-center gap-2.5 text-xs font-semibold">
              <span className="flex items-center gap-0.5 text-rose-500">❤ 2.4k</span>
              <span className="flex items-center gap-0.5 text-amber-500">★ 1.1k</span>
              <span>💬 320</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-border bg-card p-3 shadow-xs">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-fg">发现页</span>
            <span className="text-[10px] text-muted-foreground">模拟信息流</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="space-y-1">
                <div className="flex aspect-3/4 items-center justify-center rounded-lg bg-gradient-to-br from-rose-200/70 to-amber-200/70 text-2xl">
                  {i % 2 === 0 ? "🌸" : "☕"}
                </div>
                <div className="line-clamp-1 text-[11px] font-semibold text-fg">
                  {i === 0 ? title || "笔记标题预览" : "其他笔记标题"}
                </div>
                <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>小红薯</span>
                  <span>❤ {1200 + i * 337}</span>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-2 border-t border-border/50 pt-1.5 text-[10px] text-muted-foreground">
            发现页为模拟效果，仅供视觉参考，不含真实推荐数据。
          </div>
        </div>
      )}
    </div>
  );
}
