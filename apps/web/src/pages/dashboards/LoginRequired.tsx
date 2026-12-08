import { useState } from "react";
import { Button, Card } from "@/components/ui";

/** 检测失败信息可能来自后端，统一中文化，避免直出 JSON / HTTP 状态码 */
function formatCheckError(raw: string): string {
  const text = raw.trim().replace(/^HTTP\s*\d{3}\s*[:：]\s*/i, "").trim();
  if (!text || text === "[object Object]" || text.startsWith("{") || text.startsWith("[")) {
    return "检测服务暂时不可用，请稍后重试";
  }
  return text;
}

/**
 * 未登录引导卡片：未登录时不展示看板数据，显示「请先登录 XXX 后台」按钮，
 * 点击后在专用 Chrome 弹出对应平台后台登录页；登录完成后可刷新重新检测。
 */
export function LoginRequired({
  platformLabel,
  opening,
  openError,
  checkError,
  onOpenLogin,
  onRefresh,
}: {
  platformLabel: string;
  opening: boolean;
  openError: string | null;
  checkError: string | null;
  onOpenLogin: () => void;
  onRefresh: () => void | Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <Card className="space-y-3 py-10 text-center">
      <div className="text-sm font-medium">请先登录{platformLabel}后台</div>
      <p className="mx-auto max-w-md text-xs text-muted-foreground">
        数据看板镜像{platformLabel}创作者后台，需要先在专用 Chrome 中登录，octopus 才能只读采集运营数据。
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
        <Button size="sm" onClick={onOpenLogin} disabled={opening}>
          {opening ? "正在打开登录页…" : `请先登录 ${platformLabel} 后台`}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={refreshing || opening} aria-busy={refreshing}>
          {refreshing ? "正在检测登录态…" : "已完成登录，刷新"}
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        点击后会在本机弹出专用 Chrome 窗口，请扫码 / 验证码登录后回到本页点「已完成登录，刷新」。
      </p>
      {openError ? <p className="text-xs text-danger">{openError}</p> : null}
      {checkError ? (
        <div role="alert" className="rounded-md border border-danger/40 bg-danger/5 px-3 py-2 text-left text-xs text-danger">
          <p className="font-medium">登录态检测未完成：{formatCheckError(checkError)}</p>
          <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-muted-foreground">
            <li>确认专用 Chrome 中的后台登录仍有效，必要时重新扫码登录。</li>
            <li>回到本页点击「已完成登录，刷新」；若反复失败，请稍后再试。</li>
          </ol>
        </div>
      ) : null}
    </Card>
  );
}
