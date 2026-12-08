/**
 * 设置 → 数据源 → 本地采集服务（wechat-mp-tools）配置。
 *
 * 服务「我的作品」的小红书 / 抖音 / B站主页解析与作品采集；
 * 与公众号抓取共用同一底层服务（默认 :5200）。
 * 保存后立刻回读探测，把「配对了没有」当场摆在眼前。
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Input } from "@/components/ui";
import { Switch } from "@/components/ui/switch";
import { api, type MpToolsStatus } from "@/lib/api";

export function MpToolsSourceCard() {
  const [status, setStatus] = useState<MpToolsStatus | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const s = await api.mpToolsStatus();
      setStatus(s);
      setBaseUrl(s.baseUrl);
      setEnabled(s.enabled);
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onProbe = async () => {
    setBusy(true);
    try {
      const s = await api.mpToolsStatus();
      setStatus(s);
      if (s.status.online) toast.success(`已连通（${s.status.latencyMs ?? "–"}ms）`);
      else toast.error(`未连通：${s.status.reason ?? "未知"}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onSave = async () => {
    setBusy(true);
    try {
      const s = await api.saveMpToolsConfig({ baseUrl: baseUrl.trim(), enabled });
      setStatus(s);
      if (s.enabled && s.status.online) toast.success("已保存并连通");
      else if (!s.enabled) toast.success("已保存（采集已停用）");
      else toast.error(`已保存，但未连通：${s.status.reason ?? "未知"}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const online = status?.status.online;

  return (
    <Card className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold text-fg">本地采集服务（wechat-mp-tools）</span>
        {loading ? null : online ? (
          <Badge tone="success">
            已连通{status?.status.latencyMs != null ? ` · ${status.status.latencyMs}ms` : ""}
          </Badge>
        ) : status ? (
          <Badge tone={status.enabled ? "attention" : "muted"}>
            {status.enabled ? "未连通" : "已停用"}
          </Badge>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">
        服务「我的作品」的小红书 / 抖音 / B站主页解析与作品采集；与公众号抓取共用同一底层服务。
      </p>

      <div className="space-y-1.5">
        <label htmlFor="mp-tools-base-url" className="text-xs font-medium text-fg">服务地址</label>
        <Input
          id="mp-tools-base-url"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="http://localhost:5200"
        />
      </div>

      <label className="flex items-center justify-between gap-3 text-xs">
        <span className="font-medium text-fg">启用采集</span>
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => setEnabled(Boolean(checked))}
          size="sm"
        />
      </label>

      {status && !online && status.enabled ? (
        <p className="rounded-md border border-attention/40 bg-attention-subtle px-3 py-2 text-xs text-attention-strong">
          未连通：{status.status.reason ?? "未知"}。请先启动 wechat-mp-tools（python app.py，默认端口 5200）。
        </p>
      ) : null}

      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={onProbe} disabled={busy}>
          测试连通
        </Button>
        <Button size="sm" variant="primary" onClick={onSave} disabled={busy}>
          保存
        </Button>
      </div>
    </Card>
  );
}
