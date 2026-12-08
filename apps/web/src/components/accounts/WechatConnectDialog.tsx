import { useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Loader2, RefreshCw, Unplug } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge, Button, Input } from "@/components/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { api, type WechatConfigDto } from "@/lib/api";

/**
 * 公众号连接配置。
 *
 * 只服务于「把成稿推进草稿箱」；不做正式发布。
 * AppSecret 保存后不再回显，留空表示不修改。
 */
export function WechatConnectDialog({
  accountId,
  accountName,
  open,
  onOpenChange,
  onChanged,
}: {
  accountId: string;
  accountName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged?: (config: WechatConfigDto | null) => void;
}) {
  const [config, setConfig] = useState<WechatConfigDto | null>(null);
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    void api
      .wechatConfig(accountId)
      .then((res) => {
        const next = res.config ?? null;
        setConfig(next);
        setAppId(next?.appId ?? "");
        setAppSecret("");
      })
      .catch(() => setConfig(null))
      .finally(() => setLoading(false));
  }, [open, accountId]);

  async function save() {
    if (!appId.trim()) {
      toast.error("请填写 AppID");
      return;
    }
    setSaving(true);
    try {
      const res = await api.saveWechatConfig(accountId, {
        appId: appId.trim(),
        appSecret: appSecret.trim() || null,
      });
      if (!res.ok || !res.config) {
        toast.error(res.error ?? "保存失败");
        return;
      }
      setConfig(res.config);
      setAppSecret("");
      onChanged?.(res.config);
      toast.success("已保存，建议点一次「测试连接」确认权限");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    setTesting(true);
    try {
      const res = await api.testWechatConnection(accountId);
      if (res.config) {
        setConfig(res.config);
        onChanged?.(res.config);
      }
      if (res.ok) {
        toast.success(`连接正常，草稿箱现有 ${res.draftTotal ?? 0} 条草稿`);
      } else {
        const err = typeof res.error === "string" ? { message: res.error } : res.error;
        if (err && "egressIp" in err && err.egressIp) {
          toast.error(`出口 IP ${err.egressIp} 不在白名单，请到公众号后台添加后重试`);
        } else {
          toast.error(err?.message ?? "连接失败");
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "连接失败");
    } finally {
      setTesting(false);
    }
  }

  async function disconnect() {
    setSaving(true);
    try {
      const res = await api.clearWechatConfig(accountId);
      if (!res.ok) {
        toast.error(res.error ?? "断开失败");
        return;
      }
      setConfig(null);
      setAppId("");
      setAppSecret("");
      onChanged?.(null);
      toast.success("已断开公众号连接");
    } catch {
      toast.error("断开失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  }


  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>公众号连接 · {accountName}</DialogTitle>
          <DialogDescription>
            用于把成稿直接存进公众号草稿箱。只创建草稿，不会自动发表；AppSecret
            加密保存在本机，接口不会回显。
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在读取配置…
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-xl border border-border/70 bg-bg/60 p-3 text-xs">
              <div className="flex items-center gap-1.5 font-medium">
                {config?.status === "ok" ? (
                  <Badge tone="success">
                    <CheckCircle2 className="h-3 w-3" /> 已连接
                  </Badge>
                ) : config?.status === "error" ? (
                  <Badge tone="danger">上次连接失败</Badge>
                ) : (
                  <Badge tone="muted">未连接</Badge>
                )}
              </div>
              {config?.statusMessage ? (
                <div className="mt-1 text-muted-foreground">{config.statusMessage}</div>
              ) : null}
              {config?.lastEgressIp ? (
                <div className="mt-1.5 rounded-lg border border-attention/30 bg-attention-subtle/40 p-2 text-attention-strong">
                  出口 IP <span className="font-mono">{config.lastEgressIp}</span>{" "}
                  不在白名单。请到公众号后台「设置与开发 → 基本配置 → IP 白名单」添加后重试。
                  <a
                    href="https://mp.weixin.qq.com"
                    target="_blank"
                    rel="noreferrer"
                    className="ml-1 inline-flex items-center gap-0.5 underline"
                  >
                    去后台 <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wechat-app-id" className="text-xs font-medium text-fg">AppID</label>
              <Input
                id="wechat-app-id"
                value={appId}
                onChange={(e) => setAppId(e.target.value)}
                placeholder="wx 开头的 18 位字符"
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wechat-app-secret" className="text-xs font-medium text-fg">AppSecret</label>
              <Input
                id="wechat-app-secret"
                type="password"
                value={appSecret}
                onChange={(e) => setAppSecret(e.target.value)}
                placeholder={
                  config?.hasSecret ? "已保存，留空表示不修改" : "公众号后台「基本配置」里查看"
                }
                className="font-mono text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                只在本机加密保存；一旦泄露请立刻在公众号后台重置。
              </p>
            </div>
          </div>
        )}

        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          <div className="flex items-center gap-2">
            {config ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => setDisconnectOpen(true)}
              >
                <Unplug className="mr-1 h-3.5 w-3.5" />
                断开
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={testing || !config}
              onClick={() => void test()}
            >
              {testing ? (
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1 h-3.5 w-3.5" />
              )}
              测试连接
            </Button>
            <Button size="sm" variant="primary" disabled={saving} onClick={() => void save()}>
              {saving ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
              保存
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <ConfirmDialog
      open={disconnectOpen}
      title="确认断开公众号连接？"
      description={"断开后会清除已保存的 AppID 和 AppSecret。\nAppSecret 不会回显，重新连接需要重新填写，请确认已备份后再继续。"}
      confirmText="确认断开"
      destructive
      onConfirm={() => {
        setDisconnectOpen(false);
        void disconnect();
      }}
      onCancel={() => setDisconnectOpen(false)}
    />
    </>
  );
}
