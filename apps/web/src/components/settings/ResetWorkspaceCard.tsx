import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Button, Card } from "@/components/ui";
import { api } from "@/lib/api";

/**
 * P8：清空重置工作台（保留模型配置与数据源配置）。
 * 危险操作：需输入「重置工作台」二次确认。
 */
export function ResetWorkspaceCard() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const doReset = async () => {
    if (text.trim() !== "重置工作台") {
      toast.error("请输入「重置工作台」四个字确认");
      return;
    }
    setBusy(true);
    try {
      const res = await api.resetWorkspace(text.trim());
      toast.success(`已清空 ${res.totalRows} 行业务数据，工作台已重置`);
      setOpen(false);
      setText("");
      // 重置后刷新整页，回到干净的首屏
      setTimeout(() => window.location.assign("/"), 400);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "重置失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="border-danger/40">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 rounded-md bg-danger/10 p-2 text-danger">
          <AlertTriangle className="size-4" />
        </div>
        <div className="flex-1">
          <h3 className="text-sm font-medium text-foreground">清空重置工作台</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            清空所有账号、内容、选题、素材、IP 形象、会话与产物，并清理 assets / exports / imports
            目录。<strong className="text-foreground">模型配置与数据源配置会保留。</strong>
            此操作不可撤销。
          </p>

          {open ? (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="输入「重置工作台」以确认"
                aria-label="输入重置确认文字"
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-danger/40 sm:max-w-xs"
                disabled={busy}
                autoFocus
              />
              <div className="flex gap-2">
                <Button
                  variant="danger"
                  size="sm"
                  className="whitespace-nowrap"
                  onClick={doReset}
                  disabled={busy || text.trim() !== "重置工作台"}
                >
                  {busy ? "正在重置…" : "确认清空重置"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="whitespace-nowrap"
                  onClick={() => {
                    setOpen(false);
                    setText("");
                  }}
                  disabled={busy}
                >
                  取消
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="outline"
              size="sm"
              className="mt-3 border-danger/40 text-danger hover:bg-danger/10"
              onClick={() => setOpen(true)}
            >
              重置工作台…
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
