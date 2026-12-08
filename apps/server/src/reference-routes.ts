import fs from "node:fs";
import path from "node:path";
import type { Db } from "@ws/db";
import {
  captureBloggerWithNotes,
  captureReferenceItem,
  chatWithArticle,
  convertReferenceToTopic,
  deleteReferenceBlogger,
  deleteReferenceItem,
  generateArticleOverview,
  getExtensionStatus,
  getReferenceItemDetail,
  launchContentFromReference,
  listReferenceBloggers,
  listReferenceItems,
  updateReferenceItem,
} from "@ws/core";
import type { Hono } from "hono";
import { z } from "zod";

function redact(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]");
}

const MediaItemSchema = z.object({
  url: z.string().min(1),
  localPath: z.string().nullable().optional(),
  width: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  type: z.enum(["image", "video"]).optional(),
});

const CommentItemSchema = z.object({
  id: z.string().optional(),
  author: z.string().optional(),
  content: z.string().min(1),
  likes: z.number().nullable().optional(),
  createdAt: z.string().nullable().optional(),
  subComments: z
    .array(
      z.object({
        author: z.string().optional(),
        content: z.string().min(1),
        likes: z.number().nullable().optional(),
      }),
    )
    .optional(),
});

const BloggerPayloadSchema = z.object({
  platform: z.string().optional(),
  externalUserId: z.string().min(1),
  nickname: z.string().min(1),
  handle: z.string().nullable().optional(),
  avatarUrl: z.string().nullable().optional(),
  bio: z.string().nullable().optional(),
  homepageUrl: z.string().min(1),
  followersCount: z.union([z.number(), z.string()]).nullable().optional(),
  likesCount: z.union([z.number(), z.string()]).nullable().optional(),
  notesCount: z.union([z.number(), z.string()]).nullable().optional(),
  tags: z.array(z.string()).optional(),
  note: z.string().nullable().optional(),
});

const CaptureItemPayloadSchema = z.object({
  kind: z
    .enum([
      "xhs_note",
      "zhihu_answer",
      "zhihu_article",
      "wechat_article",
      "web_article",
      "selection",
    ])
    .optional(),
  platform: z.enum(["xhs", "zhihu", "wechat_mp", "web"]).optional(),
  externalId: z.string().nullable().optional(),
  sourceUrl: z.string().min(1),
  title: z.string().min(1),
  authorName: z.string().nullable().optional(),
  authorHandle: z.string().nullable().optional(),
  authorExternalId: z.string().nullable().optional(),
  authorAvatarUrl: z.string().nullable().optional(),
  authorHomepageUrl: z.string().nullable().optional(),
  excerpt: z.string().nullable().optional(),
  contentMd: z.string().nullable().optional(),
  coverUrl: z.string().nullable().optional(),
  media: z.array(MediaItemSchema).optional(),
  stats: z
    .object({
      views: z.union([z.number(), z.string()]).nullable().optional(),
      likes: z.union([z.number(), z.string()]).nullable().optional(),
      favorites: z.union([z.number(), z.string()]).nullable().optional(),
      comments: z.union([z.number(), z.string()]).nullable().optional(),
      shares: z.union([z.number(), z.string()]).nullable().optional(),
    })
    .optional(),
  comments: z.array(CommentItemSchema).optional(),
  tags: z.array(z.string()).optional(),
  analysis: z
    .object({
      userNotes: z.string().optional(),
      hook: z.string().optional(),
      structure: z.string().optional(),
      borrowAngle: z.string().optional(),
    })
    .optional(),
  publishedAt: z.string().nullable().optional(),
  starred: z.boolean().optional(),
  blogger: BloggerPayloadSchema.nullable().optional(),
});

export function mountReferenceRoutes(
  app: Hono,
  db: Db,
  opts: { dataDir: string; repoRoot: string },
) {
  const { dataDir, repoRoot } = opts;

  // 为 /api/extension/* 提供针对 Chrome Extension 的 CORS 预检与响应头支持
  app.use("/api/extension/*", async (c, next) => {
    const origin = c.req.header("origin") ?? "*";
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    c.header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-WS-Remote-Token");
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204);
    }
    return next();
  });

  // ---------------- 6.1 Chrome 插件通信接口 (/api/extension/*) ----------------

  app.get("/api/extension/status", (c) => {
    try {
      const account = c.req.query("account");
      const url = c.req.query("url");
      const status = getExtensionStatus(db, { account, url });
      const extDistPath = path.join(repoRoot, "apps/extension/dist");
      return c.json({
        ...status,
        extensionDistPath: extDistPath,
        extensionBuilt: fs.existsSync(path.join(extDistPath, "manifest.json")),
      });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.post("/api/extension/capture/item", async (c) => {
    try {
      const body = z
        .object({
          account: z.string().optional(),
          downloadCover: z.boolean().optional(),
          item: CaptureItemPayloadSchema,
        })
        .parse(await c.req.json());

      const res = await captureReferenceItem(db, {
        account: body.account,
        item: body.item,
        downloadCover: body.downloadCover ?? true,
        dataDir,
      });

      return c.json({
        ok: true,
        entryId: res.entry.id,
        entry: res.entry,
        duplicate: res.duplicate,
        updated: res.updated,
        bloggerId: res.bloggerId,
      });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.post("/api/extension/capture/blogger", async (c) => {
    try {
      const body = z
        .object({
          account: z.string().optional(),
          downloadCover: z.boolean().optional(),
          blogger: BloggerPayloadSchema,
          notes: z.array(CaptureItemPayloadSchema).optional(),
        })
        .parse(await c.req.json());

      const res = await captureBloggerWithNotes(db, {
        account: body.account,
        blogger: body.blogger,
        notes: body.notes,
        downloadCover: body.downloadCover ?? true,
        dataDir,
      });

      return c.json({
        ok: true,
        bloggerId: res.blogger.id,
        blogger: res.blogger,
        created: res.created,
        notesImported: res.notesImported,
        notesUpdated: res.notesUpdated,
      });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  // 对标 YouMind（附件 4）：AI 生成当前文章总览 + 三层树状结构
  app.post("/api/extension/overview", async (c) => {
    try {
      const body = z
        .object({
          title: z.string().min(1),
          contentMd: z.string().optional().default(""),
          authorName: z.string().nullable().optional(),
          sourceUrl: z.string().nullable().optional(),
          forceRefresh: z.boolean().optional(),
        })
        .parse(await c.req.json());

      const res = await generateArticleOverview(db, body);
      return c.json(res);
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  // 对标 YouMind（附件 3 / 4）：右侧浮层面板内直接围绕当前文章与 Octopus AI 对话
  app.post("/api/extension/chat", async (c) => {
    try {
      const body = z
        .object({
          title: z.string().min(1),
          contentMd: z.string().optional().default(""),
          sourceUrl: z.string().nullable().optional(),
          messages: z
            .array(
              z.object({
                role: z.enum(["user", "assistant"]),
                content: z.string().min(1),
              }),
            )
            .min(1),
        })
        .parse(await c.req.json());

      const res = await chatWithArticle(db, body);
      return c.json(res);
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  // ---------------- 6.2 前端参考库管理与联动接口 (/api/references/*) ----------------

  app.get("/api/references", (c) => {
    try {
      const account = c.req.query("account");
      const platform = c.req.query("platform");
      const kind = c.req.query("kind");
      const bloggerId = c.req.query("bloggerId");
      const tag = c.req.query("tag");
      const starred = c.req.query("starred") === "1" || c.req.query("starred") === "true";
      const q = c.req.query("q");
      const sortRaw = c.req.query("sort");
      const sort =
        sortRaw === "likes_desc" ||
        sortRaw === "favorites_desc" ||
        sortRaw === "published_desc"
          ? sortRaw
          : "captured_desc";

      const res = listReferenceItems(db, {
        account,
        workspaceId: c.req.query("workspace") || null,
        platform,
        kind,
        bloggerId,
        tag,
        starred: starred ? true : undefined,
        q,
        sort,
      });
      return c.json({ ok: true, ...res });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.get("/api/references/bloggers", (c) => {
    try {
      const account = c.req.query("account");
      const bloggers = listReferenceBloggers(
        db,
        account,
        c.req.query("workspace") || null,
      );
      return c.json({ ok: true, bloggers });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.delete("/api/references/bloggers/:id", (c) => {
    try {
      const deleteNotes = c.req.query("deleteNotes") === "1";
      const workspace = c.req.query("workspace");
      if (!workspace) return c.json({ ok: false, error: "缺少工作空间" }, 400);
      deleteReferenceBlogger(db, c.req.param("id"), { deleteNotes, dataDir, workspaceId: workspace });
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.get("/api/references/cover/:id", async (c) => {
    const workspace = c.req.query("workspace");
    if (!workspace) return c.json({ error: "缺少工作空间" }, 400);
    const item = getReferenceItemDetail(db, c.req.param("id"), workspace);
    if (!item) return c.json({ error: "not found" }, 404);

    if (item.localCoverPath) {
      const abs = path.join(dataDir, "assets", item.localCoverPath);
      if (fs.existsSync(abs)) {
        const ext = path.extname(abs).toLowerCase();
        const mime =
          ext === ".webp"
            ? "image/webp"
            : ext === ".png"
              ? "image/png"
              : "image/jpeg";
        return new Response(fs.readFileSync(abs), {
          headers: {
            "Content-Type": mime,
            "Cache-Control": "public, max-age=86400",
          },
        });
      }
    }

    if (item.coverUrl && /^https?:\/\//i.test(item.coverUrl)) {
      return c.redirect(item.coverUrl, 302);
    }
    return c.json({ error: "no cover" }, 404);
  });

  app.get("/api/references/:id", (c) => {
    const workspace = c.req.query("workspace");
    if (!workspace) return c.json({ ok: false, error: "缺少工作空间" }, 400);
    const item = getReferenceItemDetail(db, c.req.param("id"), workspace);
    if (!item) return c.json({ ok: false, error: "未找到该参考条目" }, 404);
    return c.json({ ok: true, item });
  });

  app.patch("/api/references/:id", async (c) => {
    const workspace = c.req.query("workspace");
    if (!workspace) return c.json({ ok: false, error: "缺少工作空间" }, 400);
    try {
      const body = z
        .object({
          title: z.string().optional(),
          contentMd: z.string().optional(),
          tags: z.array(z.string()).optional(),
          starred: z.boolean().optional(),
          analysis: z
            .object({
              userNotes: z.string().optional(),
              hook: z.string().optional(),
              structure: z.string().optional(),
              borrowAngle: z.string().optional(),
            })
            .optional(),
        })
        .parse(await c.req.json());

      const item = updateReferenceItem(db, c.req.param("id"), body, workspace);
      return c.json({ ok: true, item });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.delete("/api/references/:id", (c) => {
    try {
      const workspace = c.req.query("workspace");
      if (!workspace) return c.json({ ok: false, error: "缺少工作空间" }, 400);
      deleteReferenceItem(db, c.req.param("id"), dataDir, workspace);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.post("/api/references/:id/to-topic", async (c) => {
    try {
      const body = z
        .object({
          title: z.string().optional(),
          angle: z.string().optional(),
          plannedDate: z.string().nullable().optional(),
          forceNew: z.boolean().optional(),
        })
        .parse(await c.req.json().catch(() => ({})));

      const res = convertReferenceToTopic(db, c.req.param("id"), body);
      return c.json({ ok: true, ...res });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });

  app.post("/api/references/:id/launch", async (c) => {
    try {
      const body = z
        .object({
          title: z.string().optional(),
          angle: z.string().optional(),
        })
        .parse(await c.req.json().catch(() => ({})));

      const res = launchContentFromReference(db, c.req.param("id"), body);
      return c.json({ ok: true, ...res });
    } catch (err) {
      return c.json({ ok: false, error: redact(err) }, 400);
    }
  });


}
