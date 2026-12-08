/**
 * 公众号连接与草稿箱路由。
 *
 * 设计边界：
 * 1. 只创建/更新草稿，绝不调用 freepublish（正式发布）。
 * 2. AppSecret 只进不出：保存后接口只返回 hasSecret。
 * 3. 连接测试走只读接口（draft/batchget），不产生任何草稿。
 */

import type { Db } from "@ws/db";
import {
  clearWechatConfig,
  getWechatConfig,
  pushWechatDraft,
  saveWechatConfig,
  testWechatConnection,
  WechatMpError,
} from "@ws/core";
import type { Hono } from "hono";
import { z } from "zod";

function redact(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]");
}

/** AppSecret 出现在 URL/日志里的兜底遮挡（32 位字母数字） */
function maskSecretLike(text: string): string {
  return text.replace(/\b[A-Za-z0-9]{32}\b/g, "[redacted]");
}

async function detectEgressIp(): Promise<string | null> {
  const sources = ["https://api.ipify.org?format=json", "https://ifconfig.me/all.json"];
  for (const url of sources) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      const json = (await res.json()) as { ip?: string };
      if (json.ip) return json.ip;
    } catch {
      /* 换下一个源 */
    }
  }
  return null;
}

const SaveConfigBody = z.object({
  appId: z.string().trim().min(1, "AppID 不能为空").max(64),
  /** 留空表示沿用已保存的 AppSecret */
  appSecret: z.string().trim().max(128).nullable().optional(),
});

export function mountWechatRoutes(app: Hono, db: Db) {
  app.get("/api/accounts/:id/wechat", (c) => {
    try {
      const config = getWechatConfig(db, c.req.param("id"));
      return c.json({ ok: true, config });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.put("/api/accounts/:id/wechat", async (c) => {
    try {
      const body = SaveConfigBody.parse(await c.req.json().catch(() => ({})));
      const config = saveWechatConfig(db, c.req.param("id"), body);
      return c.json({ ok: true, config });
    } catch (err) {
      return c.json({ ok: false, error: maskSecretLike(redact(err)) }, 400);
    }
  });

  app.delete("/api/accounts/:id/wechat", (c) => {
    try {
      clearWechatConfig(db, c.req.param("id"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.post("/api/accounts/:id/wechat/test", async (c) => {
    try {
      const result = await testWechatConnection(db, c.req.param("id"));
      return c.json(result);
    } catch (err) {
      return c.json({ ok: false, error: maskSecretLike(redact(err)) }, 400);
    }
  });

  app.post("/api/adaptations/:adaptationId/publish/wechat-draft", async (c) => {
    try {
      const result = await pushWechatDraft(db, c.req.param("adaptationId"));
      return c.json(result);
    } catch (err) {
      if (err instanceof WechatMpError) {
        return c.json(
          {
            ok: false,
            error: {
              code: err.code,
              message: maskSecretLike(err.message),
              egressIp: err.egressIp,
              errcode: err.errcode,
            },
          },
          400,
        );
      }
      return c.json({ ok: false, error: maskSecretLike(redact(err)) }, 400);
    }
  });

  app.get("/api/system/egress-ip", async (c) => {
    const ip = await detectEgressIp();
    return c.json({ ok: Boolean(ip), ip });
  });
}
