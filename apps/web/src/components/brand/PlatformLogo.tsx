import { cn } from "@/lib/cn";

/**
 * 平台 Logo（用户提供的社媒平台 App 图标源文件，原样引用）。
 *
 * - 小红书：`/brand/xhs-logo.png`（粉底黑字 App 图标）
 * - 微信公众号：`/brand/wechat-logo.png`（绿底气泡 App 图标）
 * - 抖音：`/brand/douyin-logo.png`（黑底音符 App 图标）
 * - 今日头条：`/brand/toutiao-logo.png`（红底白字 App 图标）
 *
 * 均为 200×200 透明 PNG 源文件，<img> 原样引用，不拉伸、不改色、不加效果。
 * 来源明细见 `public/brand/SOURCES.md`。
 *
 * 「尚未确定平台」不是平台、无品牌 Logo，使用中性占位。
 */

/** 平台 → 官方 logo 文件（新增平台只需加一行） */
const LOGO_SRC: Record<string, string> = {
  xhs: "/brand/xhs-logo.png",
  wechat_mp: "/brand/wechat-logo.png",
  douyin: "/brand/douyin-logo.png",
  toutiao: "/brand/toutiao-logo.png",
  bilibili: "/brand/bilibili-logo.png",
};

export function PlatformLogo({
  platform,
  className,
}: {
  platform: string;
  className?: string;
}) {
  const src = LOGO_SRC[platform] ?? null;

  if (src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        draggable={false}
        className={cn("h-6 w-6 shrink-0", className)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted text-xs font-bold text-muted-foreground",
        className,
      )}
    >
      ?
    </span>
  );
}
