import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy, KeyRound, RefreshCw, ShieldCheck, Smartphone } from "lucide-react";
import { Badge, Button, Card } from "@/components/ui";
import { CheckField } from "@/components/ui/check-field";
import { api } from "@/lib/api";
import { useWorkspace } from "@/state/workspace";

type RemoteStatus = Awaited<ReturnType<typeof api.remoteAuthStatus>>["status"];
type WidgetState = Awaited<ReturnType<typeof api.widgetConfig>>;

export function RemoteAccessAndWidgetCard() {
  const { account } = useWorkspace();
  const [authStatus, setAuthStatus] = useState<RemoteStatus | null>(null);
  const [authenticated, setAuthenticated] = useState(true);
  const [passcodeInput, setPasscodeInput] = useState("");
  const [savingAuth, setSavingAuth] = useState(false);

  // 登录/验证码验证区
  const [loginSecret, setLoginSecret] = useState("");
  const [loginMode, setLoginMode] = useState<"passcode" | "otp">("passcode");
  const [sendingOtp, setSendingOtp] = useState(false);

  // M7: iOS Scriptable 小组件
  const [widgetData, setWidgetData] = useState<WidgetState | null>(null);
  const [baseUrlInput, setBaseUrlInput] = useState("http://127.0.0.1:8787");
  const [savingWidget, setSavingWidget] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [aRes, wRes] = await Promise.all([
        api.remoteAuthStatus(),
        api.widgetConfig(account).catch(() => null),
      ]);
      setAuthStatus(aRes.status);
      setAuthenticated(aRes.authenticated);
      if (wRes) {
        setWidgetData(wRes);
        setBaseUrlInput(wRes.config.baseUrl);
      }
    } catch {
      // ignore
    }
  }, [account]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveAuth = async (patch: {
    enabled?: boolean;
    passcode?: string;
    allowWebhookOtp?: boolean;
  }) => {
    setSavingAuth(true);
    try {
      const res = await api.saveRemoteAuthConfig(patch);
      setAuthStatus(res.status);
      setPasscodeInput("");
      toast.success("远程安全访问设置已更新");
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSavingAuth(false);
    }
  };

  const handleSendOtp = async () => {
    setSendingOtp(true);
    try {
      const res = await api.requestRemoteOtp();
      setLoginMode("otp");
      toast.success(`6 位验证码已发送至 ${res.deliveredChannels} 个通知通道（5 分钟有效）`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "验证码发送失败");
    } finally {
      setSendingOtp(false);
    }
  };

  const handleLogin = async () => {
    if (!loginSecret.trim()) return;
    try {
      await api.remoteLogin({ mode: loginMode, secret: loginSecret.trim() });
      setLoginSecret("");
      toast.success("远程访问验证通过（30 天有效）");
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "验证未通过");
    }
  };

  const handleRevokeSessions = async () => {
    try {
      await api.remoteLogout();
      toast.success("已吊销全部远程会话");
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    }
  };

  const handleSaveWidget = async (patch: {
    enabled?: boolean;
    baseUrl?: string;
    rotateToken?: boolean;
  }) => {
    setSavingWidget(true);
    try {
      const res = await api.saveWidgetConfig({ ...patch, account });
      setWidgetData((prev) =>
        prev ? { ...prev, config: res.config, loaderCode: res.loaderCode } : null,
      );
      setBaseUrlInput(res.config.baseUrl);
      toast.success(patch.rotateToken ? "已轮换只读 widgetToken" : "iOS 小组件配置已保存");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSavingWidget(false);
    }
  };

  const copyLoader = async () => {
    if (!widgetData?.loaderCode) return;
    await navigator.clipboard.writeText(widgetData.loaderCode);
    toast.success("已复制 iOS Scriptable 自动更新 Loader 代码");
  };

  return (
    <div className="grid grid-cols-1 items-start gap-4 2xl:grid-cols-2">
      {/* M6: 远程安全访问卡片 */}
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            <span className="font-medium text-fg">远程安全访问（M6 · 仅手动开启开关时生效）</span>
            {authStatus?.enabled ? (
              <Badge className="bg-emerald-500/15 text-emerald-600">鉴权已开启</Badge>
            ) : (
              <Badge className="bg-bg text-muted-foreground">默认关闭（本机免登）</Badge>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              Cloudflare 隧道：
              {authStatus?.cloudflaredAvailable ? "本机已装 cloudflared" : "未检测到 cloudflared"}
            </span>
            <span>·</span>
            <span>活跃会话：{authStatus?.activeSessionsCount ?? 0}</span>
          </div>
        </div>

        <p className="text-xs text-muted-foreground">
          默认关闭以保持本机零打扰。当你需要通过局域网或 Cloudflare 隧道在手机端远程操作工作台时，可手动开启此开关：支持固定访问口令或企业微信/飞书 6 位动态验证码（5 次试错自动作废，会话 30 天有效，内置 CSRF Origin 保护）。
        </p>

        {authStatus ? (
          <div className="space-y-3 border-t border-border pt-3">
            <div className="flex flex-wrap items-center gap-6">
              <CheckField
                checked={authStatus.enabled}
                onCheckedChange={(v) => void handleSaveAuth({ enabled: v })}
                label="开启远程访问鉴权（仅手动开启后拦截 API 请求）"
                labelClassName="text-xs text-fg font-medium"
              />
              <CheckField
                checked={authStatus.allowWebhookOtp}
                onCheckedChange={(v) => void handleSaveAuth({ allowWebhookOtp: v })}
                label="允许企微/飞书 6 位动态验证码登录"
                labelClassName="text-xs text-muted-foreground"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <input
                  type="password"
                  aria-label="设置远程访问口令"
                  placeholder={
                    authStatus.hasPasscode
                      ? "已设置访问口令（输入新口令可覆盖）"
                      : "设置远程访问口令（至少 4 位）"
                  }
                  className="min-w-[160px] flex-1 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 shrink-0 text-xs"
                  disabled={savingAuth || passcodeInput.trim().length < 4}
                  onClick={() => void handleSaveAuth({ passcode: passcodeInput.trim() })}
                >
                  <KeyRound className="mr-1 h-3.5 w-3.5" />
                  保存口令
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  disabled={sendingOtp || !authStatus.allowWebhookOtp}
                  onClick={() => void handleSendOtp()}
                >
                  {sendingOtp ? "发送中…" : "发送企微/飞书 6 位验证码"}
                </Button>
                {authStatus.activeSessionsCount > 0 ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs"
                    onClick={() => void handleRevokeSessions()}
                  >
                    吊销所有会话 ({authStatus.activeSessionsCount})
                  </Button>
                ) : null}
              </div>
            </div>

            {!authenticated ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
                <span className="font-medium text-amber-600">当前会话未验证：</span>
                <select
                  aria-label="登录验证方式"
                  className="rounded border border-border bg-bg px-2 py-1 text-xs"
                  value={loginMode}
                  onChange={(e) => setLoginMode(e.target.value as "passcode" | "otp")}
                >
                  <option value="passcode">访问口令</option>
                  <option value="otp">6 位动态验证码</option>
                </select>
                <input
                  type="password"
                  aria-label={loginMode === "otp" ? "输入 6 位动态验证码" : "输入远程访问口令"}
                  placeholder={loginMode === "otp" ? "输入 6 位验证码" : "输入访问口令"}
                  className="rounded border border-border bg-bg px-2 py-1 text-xs"
                  value={loginSecret}
                  onChange={(e) => setLoginSecret(e.target.value)}
                />
                <Button size="sm" className="h-7 text-xs" onClick={() => void handleLogin()}>
                  验证并登录
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Card>

      {/* M7: iOS Scriptable 只读数据小组件卡片 */}
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-primary" />
            <span className="font-medium text-fg">iOS Scriptable 桌面只读小组件（M7）</span>
            {widgetData?.config.enabled ? (
              <Badge className="bg-emerald-500/15 text-emerald-600">只读 Token 就绪</Badge>
            ) : (
              <Badge className="bg-bg text-muted-foreground">已停用</Badge>
            )}
          </div>
          {widgetData?.preview ? (
            <div className="text-xs text-muted-foreground">
              预览：{widgetData.preview.account.name} · 粉丝{" "}
              {widgetData.preview.followers.total ?? "–"} · 待确认{" "}
              {widgetData.preview.tasks.awaitingConfirm}
            </div>
          ) : null}
        </div>

        <p className="text-xs text-muted-foreground">
          使用独立只读 <code className="rounded bg-bg px-1 font-mono">widgetToken</code>{" "}
          向手机桌面输出总粉丝、7 日涨粉、最新一期曝光与「等你确认」任务数（绝不暴露后台写权限）。在 iOS App「Scriptable」中新建脚本并粘贴下方 24 行自动更新 Loader 即可。
        </p>

        {widgetData ? (
          <div className="space-y-3 border-t border-border pt-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CheckField
                checked={widgetData.config.enabled}
                onCheckedChange={(v) => void handleSaveWidget({ enabled: v })}
                label="启用只读小组件接口 (/api/widget)"
                labelClassName="text-xs text-fg"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  disabled={savingWidget}
                  onClick={() => void handleSaveWidget({ rotateToken: true })}
                >
                  <RefreshCw className="mr-1 h-3.5 w-3.5" />
                  重置只读 Token
                </Button>
                <Button size="sm" className="h-8 text-xs" onClick={() => void copyLoader()}>
                  <Copy className="mr-1 h-3.5 w-3.5" />
                  一键复制 Scriptable Loader
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <label htmlFor="widget-base-url" className="shrink-0 text-xs text-muted-foreground">手机可达服务地址：</label>
              <input
                id="widget-base-url"
                placeholder="如 http://192.168.1.10:8787 或 https://xxx.trycloudflare.com"
                className="min-w-[160px] flex-1 rounded-md border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-fg"
                value={baseUrlInput}
                onChange={(e) => setBaseUrlInput(e.target.value)}
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 shrink-0 text-xs"
                disabled={savingWidget || !baseUrlInput.trim()}
                onClick={() => void handleSaveWidget({ baseUrl: baseUrlInput.trim() })}
              >
                更新地址
              </Button>
            </div>

            <pre className="max-h-40 overflow-auto rounded-md bg-bg p-2.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
              {widgetData.loaderCode}
            </pre>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
