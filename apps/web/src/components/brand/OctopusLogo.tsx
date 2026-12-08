import { cn } from "@/lib/cn";

export interface OctopusLogoProps {
  /** 尺寸（像素），默认 28 */
  size?: number;
  /** 呈现形态：full(图标+字标), icon(仅图标), vertical(纵向堆叠) */
  variant?: "full" | "icon" | "vertical";
  /** 渲染模式：image(生图高质量PNG), svg(纯矢量几何), auto(按尺寸自动决策) */
  mode?: "image" | "svg" | "auto";
  /** 是否展示副标/Slogan */
  showSubtitle?: boolean;
  className?: string;
}

export function OctopusLogo({
  size = 28,
  variant = "full",
  mode = "image",
  showSubtitle = false,
  className,
}: OctopusLogoProps) {
  // 决定实际使用的渲染方式
  const actualMode = mode === "auto" ? (size < 20 ? "svg" : "image") : mode;

  // 1. 高清 AI 生图图像渲染
  const renderImage = () => (
    <div
      className="relative shrink-0 overflow-hidden rounded-lg shadow-sm border border-border/40 transition-transform"
      style={{ width: `${size}px`, height: `${size}px` }}
    >
      {/* 浅色主题下展示浅色极简版，深色主题下展示电光暗黑版 */}
      <img
        src="/octopus-logo-light.png"
        alt="Octopus Logo"
        className="h-full w-full object-cover dark:hidden"
      />
      <img
        src="/octopus-logo.png"
        alt="Octopus Logo"
        className="hidden h-full w-full object-cover dark:block"
      />
    </div>
  );

  // 2. 纯内联矢量 SVG 渲染
  const renderSvg = () => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0"
      aria-label="Octopus Icon"
    >
      <defs>
        <linearGradient id="octo-grad" x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#818CF8" />
          <stop offset="50%" stopColor="#4F46E5" />
          <stop offset="100%" stopColor="#312E81" />
        </linearGradient>
      </defs>
      <rect
        x="2.5"
        y="2.5"
        width="27"
        height="27"
        rx="7"
        stroke="url(#octo-grad)"
        strokeWidth="2.4"
      />
      <path
        d="M8 8C11 12 12 14 16 14C20 14 21 12 24 8"
        stroke="url(#octo-grad)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M8 24C11 20 12 18 16 18C20 18 21 20 24 24"
        stroke="url(#octo-grad)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M8 16H24"
        stroke="url(#octo-grad)"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeDasharray="2 3"
      />
      <circle cx="16" cy="16" r="3.2" fill="#818CF8" />
      <circle cx="16" cy="16" r="1.2" fill="#FFFFFF" />
    </svg>
  );

  const iconElement = actualMode === "image" ? renderImage() : renderSvg();

  if (variant === "icon") {
    return (
      <div className={cn("inline-flex items-center justify-center", className)}>
        {iconElement}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "inline-flex select-none transition-colors",
        variant === "vertical" ? "flex-col items-center gap-1.5" : "items-center gap-2.5",
        className
      )}
    >
      {iconElement}
      <div className={cn("flex flex-col leading-none", variant === "vertical" && "items-center")}>
        <div className="flex items-center gap-1.5">
          <span
            className="font-bold tracking-wider text-fg uppercase transition-colors"
            style={{ fontSize: `${Math.max(13, Math.round(size * 0.52))}px` }}
          >
            Octopus
          </span>
          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-primary uppercase">
            Suite
          </span>
        </div>
        {showSubtitle ? (
          <span className="mt-1 text-[10px] tracking-tight text-muted-foreground">
            Reach Further, Create Deeper.
          </span>
        ) : null}
      </div>
    </div>
  );
}
