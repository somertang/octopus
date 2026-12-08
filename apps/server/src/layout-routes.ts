/**
 * 公众号排版路由（M3 / 01 §2.3 排版阶段）。
 *
 * 三个关注点：
 * 1. `/render` 支持 `persist=false`：参数面板每拖一次都渲染，但只有点「保存」才落库，
 *    否则一晚上能存出几十个 layout_html 版本。
 * 2. 主题参数按账号存（settings 表），公众号和小红书各用各的。
 * 3. 返回 `audit`，前端能把「是否真的全内联」直接显示给用户看。
 */

import type { Db, Sqlite } from "@ws/db";
import {
  availableThemes,
  deleteLayoutTheme,
  findTheme,
  readAppSettings,
  readLayoutTheme,
  renderTempLayout,
  saveLayoutThemeAs,
  writeLayoutTheme,
} from "@ws/core";
import { AccountKeySchema } from "@ws/shared";
import type { Hono } from "hono";
import { z } from "zod";

function redact(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]");
}

const ThemePatch = z.object({
  baseId: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  primary: z.string().optional(),
  text: z.string().optional(),
  muted: z.string().optional(),
  background: z.string().optional(),
  surface: z.string().optional(),
  border: z.string().optional(),
  fontSize: z.number().optional(),
  lineHeight: z.number().optional(),
  paragraphGap: z.number().optional(),
  sidePadding: z.number().optional(),
  emphasis: z.enum(["bold-color", "underline-color", "marker"]).optional(),
  headingStyle: z.enum(["left-bar", "centered-rule", "numbered"]).optional(),
  quoteStyle: z.enum(["left-border", "card"]).optional(),
  indentFirstLine: z.boolean().optional(),
});

export function mountLayoutRoutes(app: Hono, db: Db, _sqlite: Sqlite) {
  // 当前账号的主题状态：生效主题 + 自定义 + 预设
  app.get("/api/layout/theme", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const accountKey = key.success ? key.data : "gzh";
    return c.json(readLayoutTheme(db, accountKey));
  });

  // 保存主题参数（面板改动）
  app.put("/api/layout/theme", async (c) => {
    const body = z
      .object({ account: AccountKeySchema, theme: ThemePatch })
      .parse(await c.req.json().catch(() => ({})));
    try {
      return c.json(writeLayoutTheme(db, body.account, body.theme));
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  // 另存为命名主题
  app.post("/api/layout/theme/save-as", async (c) => {
    const body = z
      .object({ account: AccountKeySchema, name: z.string().min(1) })
      .parse(await c.req.json().catch(() => ({})));
    try {
      return c.json(saveLayoutThemeAs(db, body.account, body.name));
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.delete("/api/layout/theme/:id", (c) => {
    const key = AccountKeySchema.safeParse(c.req.query("account"));
    const accountKey = key.success ? key.data : "gzh";
    try {
      return c.json(deleteLayoutTheme(db, accountKey, c.req.param("id")));
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  /** 切到某个已有主题：把它的字段写进当前主题。 */
  app.post("/api/layout/theme/apply", async (c) => {
    const body = z
      .object({ account: AccountKeySchema, themeId: z.string().min(1) })
      .parse(await c.req.json().catch(() => ({})));
    const theme = findTheme(db, body.account, body.themeId);
    if (!theme) return c.json({ error: `主题 ${body.themeId} 不存在` }, 404);
    return c.json(writeLayoutTheme(db, body.account, theme));
  });

  /** 临时排版：粘贴任意正文，不落库；只返回 HTML 与体检结果 */
  app.post("/api/layout/temp/render", async (c) => {
    const body = z
      .object({
        markdown: z.string().min(1),
        account: AccountKeySchema.optional(),
        theme: ThemePatch.optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    try {
      const accountKey = body.account ?? readAppSettings(db).lastAccount;
      const result = renderTempLayout(db, {
        markdown: body.markdown,
        accountKey,
        theme: body.theme,
      });
      return c.json(result);
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });
}
