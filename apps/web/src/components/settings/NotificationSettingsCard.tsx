import { useEffect, useState } from "react";
import { Bell, Send } from "lucide-react";
import { toast } from "sonner";
import { Badge, Button, Card } from "@/components/ui";
import { CheckField } from "@/components/ui/check-field";
import { api } from "@/lib/api";

type NotificationCfg = Awaited<ReturnType<typeof api.notificationConfig>>["config"];

export function NotificationSettingsCard() {
  const [cfg, setCfg] = useState<NotificationCfg | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<"wecom" | "feishu" | null>(null);

  useEffect(() => {
    api
      .notificationConfig()
      .then((res) => setCfg(res.config))
      .catch(() => {});
  }, []);

  if (!cfg) return null;

  async function save(next: NotificationCfg) {
    setSaving(true);
    try {
      const res = await api.saveNotificationConfig(next);
      setCfg(res.config);
      toast.success("通知配置已保存");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function runTest(channel: "wecom" | "feishu") {
    if (!cfg) return;
    setTesting(channel);
    try {
      const webhook = channel === "wecom" ? cfg.wecomWebhook : cfg.feishuWebhook;
      const res = await api.testNotification(channel, webhook);
      const reloaded = await api.notificationConfig();
      setCfg(reloaded.config);
      if (res.ok) {
        toast.success(
          `${channel === "wecom" ? "企业微信" : "飞书"}测试消息已发送${
            res.result.fallbackText ? "（已降级纯文本）" : ""
          }`,
        );
      } else {
        toast.error(res.result.error ?? "发送失败");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "测试失败");
    } finally {
      setTesting(null);
    }
  }

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Bell className="h-4 w-4 text-primary" />
          <div className="font-medium text-fg">消息通知中心（企业微信 + 飞书双支持）</div>
          <Badge tone={cfg.enabled ? "success" : "muted"}>
            {cfg.enabled ? "已开启" : "未开启"}
          </Badge>
        </div>
        <CheckField
          checked={cfg.enabled}
          onCheckedChange={(enabled) => setCfg({ ...cfg, enabled })}
          label="启用推送"
          labelClassName="text-xs text-muted-foreground"
        />
      </div>
      <p className="text-xs text-muted-foreground">
        在任务进入「待确认」、标记「已发布」、发生异常或生成周报时自动推送分色卡片（卡片失败自动降级纯文本）。
      </p>

      <div className="space-y-3">
        <div>
          <label htmlFor="notify-wecom-webhook" className="mb-1 block text-xs text-muted-foreground">企业微信群机器人 Webhook</label>
          <div className="flex gap-2">
            <input
              id="notify-wecom-webhook"
              type="url"
              placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
              className="flex-1 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg"
              value={cfg.wecomWebhook}
              onChange={(e) => setCfg({ ...cfg, wecomWebhook: e.target.value })}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!cfg.wecomWebhook.trim() || testing !== null}
              onClick={() => void runTest("wecom")}
            >
              <Send className="mr-1 h-3.5 w-3.5" />
              {testing === "wecom" ? "发送中…" : "测试企微"}
            </Button>
          </div>
        </div>

        <div>
          <label htmlFor="notify-feishu-webhook" className="mb-1 block text-xs text-muted-foreground">飞书群机器人 Webhook</label>
          <div className="flex gap-2">
            <input
              id="notify-feishu-webhook"
              type="url"
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
              className="flex-1 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-fg"
              value={cfg.feishuWebhook}
              onChange={(e) => setCfg({ ...cfg, feishuWebhook: e.target.value })}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!cfg.feishuWebhook.trim() || testing !== null}
              onClick={() => void runTest("feishu")}
            >
              <Send className="mr-1 h-3.5 w-3.5" />
              {testing === "feishu" ? "发送中…" : "测试飞书"}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap gap-4 pt-1">
          <CheckField
            checked={cfg.events.awaitingConfirm}
            onCheckedChange={(v) =>
              setCfg({ ...cfg, events: { ...cfg.events, awaitingConfirm: v } })
            }
            label="待确认节点提醒"
            labelClassName="text-xs text-muted-foreground"
          />
          <CheckField
            checked={cfg.events.published}
            onCheckedChange={(v) => setCfg({ ...cfg, events: { ...cfg.events, published: v } })}
            label="发布完成通知"
            labelClassName="text-xs text-muted-foreground"
          />
          <CheckField
            checked={cfg.events.error}
            onCheckedChange={(v) => setCfg({ ...cfg, events: { ...cfg.events, error: v } })}
            label="任务异常告警"
            labelClassName="text-xs text-muted-foreground"
          />
          <CheckField
            checked={cfg.events.digest}
            onCheckedChange={(v) => setCfg({ ...cfg, events: { ...cfg.events, digest: v } })}
            label="复盘与周报推送"
            labelClassName="text-xs text-muted-foreground"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <div className="text-xs text-muted-foreground">
          {cfg.lastTest
            ? `最近测试（${cfg.lastTest.channel === "wecom" ? "企微" : "飞书"}）：${
                cfg.lastTest.ok ? "✅" : "❌"
              } ${cfg.lastTest.message}`
            : "尚未测试发送"}
        </div>
        <Button size="sm" disabled={saving} onClick={() => void save(cfg)}>
          {saving ? "保存中…" : "保存通知设置"}
        </Button>
      </div>
    </Card>
  );
}
