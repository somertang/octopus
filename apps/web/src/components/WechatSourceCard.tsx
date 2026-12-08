/**
 * 设置 → 数据源 → 公众号抓取配置。
 *
 * 只配两个值：
 * - data 目录：工作台读文件用（这是数据主通道）
 * - 服务地址：触发抓取、查进度用（补交互）
 *
 * 刻意做成的形态：保存后立刻回读诊断，让人当场知道「配对了没有」，
 * 而不是等去了文章页才发现读不到。
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Input } from "@/components/ui";
import { api, type WechatSourceStatus } from "@/lib/api";

export function WechatSourceCard() {
  const [dataDir, setDataDir] = useState("");
  const [serviceUrl, setServiceUrl] = useState("");
  /** 管理密码：留空表示不修改；填写才覆盖 */
  const [adminPassword, setAdminPassword] = useState("");
  const [hasPwd, setHasPwd] = useState(false);
  const [status, setStatus] = useState<WechatSourceStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const s = await api.wechatSource();
      setStatus(s);
      setDataDir(s.dataDir ?? "");
      setServiceUrl(s.serviceUrl ?? "");
      setHasPwd(s.hasAdminPassword);
      return s;
    } catch {
      setStatus(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onSave = async () => {
    setBusy(true);
    try {
      // 只在填了密码时才提交，避免把已存的密码覆盖成空
      await api.saveWechatSource({
        dataDir,
        serviceUrl,
        ...(adminPassword ? { adminPassword } : {}),
      });
      setAdminPassword("");
      const s = await api.wechatSource();
      setStatus(s);
      toast.success("已保存");
      // 保存后立刻按新配置重新探测，把结果直接摆在眼前
      if (s.dataDirExists && s.diagnostics?.fileFound) {
        toast.success(`读到 ${s.diagnostics.articleCount} 篇文章`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onProbe = async () => {
    setBusy(true);
    try {
      const s = await api.wechatSource();
      setStatus(s);
      toast.success(s.hint);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold text-fg">公众号抓取（wechat-mp-tools）</span>
        {status ? (
          status.dataDirExists && status.diagnostics?.fileFound ? (
            <Badge tone="success">已接通</Badge>
          ) : status.dataDir ? (
            <Badge tone="attention">目录无效</Badge>
          ) : (
            <Badge tone="muted">未配置</Badge>
          )
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">
        Octopus 读取其已抓取产物；抓取与登录仍在 wechat-mp-tools 自己的界面里完成。
        两项都是本机路径，Octopus 不会冗余复制文章内容。
      </p>

      <div>
        <label htmlFor="wechat-data-dir" className="text-xs text-muted-foreground">
          数据目录（绝对路径）
        </label>
        <Input
          id="wechat-data-dir"
          value={dataDir}
          onChange={(e) => setDataDir(e.target.value)}
          placeholder="/Users/you/wechat-mp-tools/data"
          aria-describedby="wechat-data-dir-hint"
        />
        <div id="wechat-data-dir-hint" className="mt-1 text-xs text-muted-foreground">
          指向 wechat-mp-tools 的 <code className="rounded bg-bg px-1">data</code> 目录
        </div>
      </div>

      <div>
        <label htmlFor="wechat-service-url" className="text-xs text-muted-foreground">
          服务地址（可选）
        </label>
        <Input
          id="wechat-service-url"
          value={serviceUrl}
          onChange={(e) => setServiceUrl(e.target.value)}
          placeholder="http://127.0.0.1:5200"
          aria-describedby="wechat-service-url-hint"
        />
        <div id="wechat-service-url-hint" className="mt-1 text-xs text-muted-foreground">
          填了才能在 Octopus 触发抓取；不填也能浏览已抓到的文章
        </div>
      </div>

      <div>
        <label htmlFor="wechat-admin-pwd" className="text-xs text-muted-foreground">
          管理密码（可选）
        </label>
        <Input
          id="wechat-admin-pwd"
          type="password"
          value={adminPassword}
          onChange={(e) => setAdminPassword(e.target.value)}
          placeholder={hasPwd ? "已设置，留空表示不修改" : "容器的 ADMIN_PASSWORD"}
          aria-describedby="wechat-admin-pwd-hint"
          autoComplete="new-password"
        />
        <div id="wechat-admin-pwd-hint" className="mt-1 text-xs text-muted-foreground">
          容器设了 ADMIN_PASSWORD 时才需要填；不填只能读免密接口
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void onSave()}>
          {busy ? "保存中…" : "保存"}
        </Button>
        <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => void onProbe()}>
          重新探测
        </Button>
      </div>

      {status ? (
        <div className="space-y-1 rounded border border-border bg-bg/60 p-2 text-xs">
          <div className={status.dataDirExists ? "text-success" : "text-muted-foreground"}>{status.hint}</div>
          {status.diagnostics?.issues.length ? (
            <div className="text-attention-strong">
              结构提示：{status.diagnostics.issues.join("；")}
            </div>
          ) : null}
          {status.service ? (
            <div className={status.service.online ? "text-success" : "text-muted-foreground"}>
              抓取服务：{status.service.online ? "在线" : `离线（${status.service.reason}）`}
            </div>
          ) : (
            <div className="text-muted-foreground">抓取服务：未配置地址</div>
          )}
        </div>
      ) : null}
    </Card>
  );
}
