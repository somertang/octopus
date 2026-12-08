import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Input } from "@/components/ui";
import { api, type ApifyConfigDto } from "@/lib/api";

export function ApifySourceCard() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [config, setConfig] = useState<ApifyConfigDto | null>(null);

  // 表单状态
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const load = () => {
    setLoading(true);
    api
      .apifyConfig()
      .then((cfg) => {
        setConfig(cfg);
      })
      .catch((err) => {
        toast.error("加载 Apify 凭据失败: " + (err instanceof Error ? err.message : String(err)));
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const onTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testApify(token || undefined);
      if (res.ok) {
        setTestResult({ ok: true, msg: `Token 验证成功，已连接账户: ${res.username || "authenticated"}` });
        toast.success(`Apify 账户连接成功 (${res.username})`);
      } else {
        setTestResult({ ok: false, msg: `验证失败: ${res.error || "未知错误"}` });
        toast.error(`Apify 验证失败: ${res.error}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestResult({ ok: false, msg: `网络请求失败: ${msg}` });
      toast.error("Apify 连通测试失败");
    } finally {
      setTesting(false);
    }
  };

  const onSave = async () => {
    if (!token.trim() && !config?.hasToken) {
      toast.error("请先填入 Apify API Token");
      return;
    }
    setSaving(true);
    try {
      await api.saveApifyConfig({
        token: token.trim() || undefined,
      });
      toast.success("Apify 凭据已保存");
      setToken("");
      load();
    } catch (err) {
      toast.error("保存失败: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-fg">海外社媒采集通道授权 (Twitter & Reddit · Apify)</span>
            <Badge tone={config?.hasToken ? "success" : "muted"}>
              {config?.hasToken ? "已配置 Token" : "未配置 Token"}
            </Badge>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            借助 Apify 托管采集海外高反爬社交媒体。每月免费 $5 额度可抓约 20,000 条推文。
          </div>
        </div>
      </div>

      <div className="space-y-3.5 border-t border-border/60 pt-3">
        {/* Token 输入与连通测试 */}
        <div>
          <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
            <label htmlFor="apify-token" className="font-medium text-fg">
              Apify API Token (全局通道凭据)
            </label>
            <a
              href="https://console.apify.com/account/integrations"
              target="_blank"
              rel="noreferrer"
              className="text-primary hover:underline outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 rounded-sm"
            >
              获取免费 Token ↗
            </a>
          </div>
          <div className="flex flex-wrap gap-2">
            <Input
              id="apify-token"
              type={showToken ? "text" : "password"}
              placeholder={config?.hasToken ? `已配置 (${config.tokenPreview})，留空表示不修改` : "apify_api_..."}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className="min-w-[180px] flex-1 font-mono text-xs"
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowToken((v) => !v)}
              className="shrink-0 text-xs"
            >
              {showToken ? "隐藏" : "显示"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={testing || (!token && !config?.hasToken)}
              onClick={() => void onTest()}
              className="shrink-0 text-xs"
            >
              {testing ? "测试中…" : "测试连接"}
            </Button>
          </div>
          {testResult ? (
            <div
              className={`mt-1.5 rounded-lg border px-2.5 py-1.5 text-xs ${
                testResult.ok
                  ? "border-success/30 bg-success/10 text-success"
                  : "border-danger/30 bg-danger/10 text-danger"
              }`}
            >
              {testResult.msg}
            </div>
          ) : null}
        </div>

        {/* 职责与架构指引卡片 */}
        <div className="rounded-lg bg-bg/70 border border-border/80 p-3 text-xs text-muted-foreground space-y-1">
          <div className="font-medium text-fg flex items-center gap-1.5">
            <span>💡 数据源管理说明</span>
          </div>
          <p className="leading-relaxed">
            此处的 API Token 为工作台提供海外社媒通道授权。具体要追踪的 <b>Twitter 博主 / 搜索关键词</b> 与 <b>Reddit 目标社区</b>，已统一收拢在下方<b>「选题灵感与热点采集源」</b>列表中，支持按赛道自由添加、独立编辑、设置抓取上限与一键启停。
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
          <span className="text-xs text-muted-foreground">
            单次限额与按需触发，安全保护您的免费计算额度。
          </span>
          <Button size="sm" onClick={() => void onSave()} disabled={saving || loading}>
            {saving ? "保存中…" : "保存凭证"}
          </Button>
        </div>
      </div>
    </Card>
  );
}
