/**
 * 「我的作品」路由：主页绑定、作品查询、翻页采集、文件夹管理。
 * 空间由前端显式传 workspaceId（来自 useWorkspace 的 currentSpace.id）。
 */

import type { Db } from "@ws/db";
import {
  bindHomepage,
  createWorkFolder,
  deleteWorkFolder,
  listWorkComments,
  listWorkFolders,
  listWorkMedia,
  listWorks,
  renameWorkFolder,
  syncMoreWorks,
  syncWorkComments,
} from "@ws/core";
import type { Hono } from "hono";
import { z } from "zod";

const BindProfileSchema = z.object({
  workspaceId: z.string().trim().min(1),
  url: z.string().trim().min(1),
});

const SyncMoreSchema = z.object({
  accountId: z.string().trim().min(1),
  cursor: z.number().int().nonnegative().optional(),
});

const CreateFolderSchema = z.object({
  workspaceId: z.string().trim().min(1),
  name: z.string().trim().min(1).max(40),
});

const RenameFolderSchema = z.object({
  name: z.string().trim().min(1).max(40),
});

export function mountMyWorksRoutes(app: Hono, db: Db) {
  // 绑定主页：解析 + 关联/裸建账号 + 拉首批 20 条作品
  app.post("/api/my-works/profiles", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = BindProfileSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "参数错误" }, 400);
    }
    const result = await bindHomepage(db, parsed.data);
    if (!result.ok) return c.json({ error: result.reason }, 400);
    return c.json(result);
  });

  // 翻页采集更多
  app.post("/api/my-works/profiles/more", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = SyncMoreSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "参数错误" }, 400);
    }
    const result = await syncMoreWorks(db, parsed.data.accountId, parsed.data.cursor);
    if (!result.ok) return c.json({ error: result.reason }, 400);
    return c.json(result);
  });

  // 作品列表（按账号 / 文件夹过滤）
  app.get("/api/my-works/works", (c) => {
    const workspaceId = c.req.query("workspaceId") ?? "";
    if (!workspaceId) return c.json({ error: "缺少 workspaceId" }, 400);
    const accountId = c.req.query("accountId") || undefined;
    const folderIdRaw = c.req.query("folderId");
    const folderId = folderIdRaw === "" ? null : folderIdRaw || undefined;
    const limit = Number(c.req.query("limit") || 100);
    const offset = Number(c.req.query("offset") || 0);
    return c.json(listWorks(db, { workspaceId, accountId, folderId, limit, offset }));
  });

  // 文件夹列表
  app.get("/api/my-works/folders", (c) => {
    const workspaceId = c.req.query("workspaceId") ?? "";
    if (!workspaceId) return c.json({ error: "缺少 workspaceId" }, 400);
    return c.json({ items: listWorkFolders(db, workspaceId) });
  });

  app.post("/api/my-works/folders", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = CreateFolderSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "参数错误" }, 400);
    return c.json({ folder: createWorkFolder(db, parsed.data.workspaceId, parsed.data.name) });
  });

  app.patch("/api/my-works/folders/:id", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = RenameFolderSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "参数错误" }, 400);
    const workspaceId = c.req.query("workspaceId");
    if (!workspaceId) return c.json({ error: "缺少 workspaceId" }, 400);
    try {
      return c.json({ folder: renameWorkFolder(db, c.req.param("id"), parsed.data.name, workspaceId) });
    } catch {
      return c.json({ error: "文件夹不存在" }, 404);
    }
  });

  app.delete("/api/my-works/folders/:id", (c) => {
    const workspaceId = c.req.query("workspaceId");
    if (!workspaceId) return c.json({ error: "缺少 workspaceId" }, 400);
    try {
      deleteWorkFolder(db, c.req.param("id"), workspaceId);
      return c.json({ ok: true });
    } catch {
      return c.json({ error: "文件夹不存在" }, 404);
    }
  });

  const requireSpace = (c: { req: { query: (key: string) => string | undefined } }) => {
    const workspaceId = c.req.query("workspaceId");
    if (!workspaceId) return null;
    return workspaceId;
  };

  /** 作品媒体（一条作品多图/视频） */
  app.get("/api/my-works/works/:id/media", (c) => {
    const workspaceId = requireSpace(c);
    if (!workspaceId) return c.json({ error: "缺少 workspaceId" }, 400);
    try {
      return c.json({ items: listWorkMedia(db, c.req.param("id"), workspaceId) });
    } catch {
      return c.json({ error: "作品不存在" }, 404);
    }
  });

  /** 作品评论（已入库） */
  app.get("/api/my-works/works/:id/comments", (c) => {
    const workspaceId = requireSpace(c);
    if (!workspaceId) return c.json({ error: "缺少 workspaceId" }, 400);
    try {
      return c.json({ items: listWorkComments(db, c.req.param("id"), workspaceId) });
    } catch {
      return c.json({ error: "作品不存在" }, 404);
    }
  });

  /** 按需拉取评论：当前仅抖音支持 */
  app.post("/api/my-works/works/:id/comments/sync", async (c) => {
    const workspaceId = requireSpace(c);
    if (!workspaceId) return c.json({ error: "缺少 workspaceId" }, 400);
    try {
      const result = await syncWorkComments(db, c.req.param("id"), workspaceId);
      return c.json(result);
    } catch {
      return c.json({ ok: false, added: 0, error: "作品不存在" }, 404);
    }
  });
}
