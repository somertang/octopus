/**
 * 外部数据源路由：对接 wechat-mp-tools。
 *
 * 架构选择（已与产品确认）：
 * - **数据主通道是读文件**：直接读 `wechat-mp-tools/data/rss_articles.json`
 * - **HTTP 只补交互**：触发抓取、查进度、探活
 *
 * 为什么不全部走 HTTP：抓取停掉时，已抓到的文章仍应能看。
 * 为什么不全部读文件：抓取是服务端产出的，工作台无法自己产生新文章。
 *
 * 安全边界：只允许读 `data/articles_full` 下的产物，
 * 绝不暴露 `accounts.json`、`app_settings.json` 这类含凭据的文件。
 */

import fs from "node:fs";
import path from "node:path";
import { settings, type Db } from "@ws/db";
import {
  readSearchConfig,
  readSearchConfigDto,
  stripHtmlToText,
  testSearchConnection,
  writeSearchConfig,
  type ResearchToolDeps,
} from "@ws/core";
import {
  collectLatest,
  collectStatus,
  groupByAccount,
  isAllowedArticlePath,
  loadRssArticles,
  remapContainerPath,
  resolveArticleFile,
  probeService,
} from "@ws/wechat";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";

const KEY_DIR = "source.wechat.dataDir";
const KEY_SERVICE = "source.wechat.serviceUrl";
const KEY_PASSWORD = "source.wechat.adminPassword";
/** 容器内路径前缀（一般固定 /app/data，不需要用户填） */
const CONTAINER_DATA_ROOT = "/app/data";

function redact(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]");
}

function getSetting(db: Db, key: string): string {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? "";
}

/** 从 settings 表读配置；没配就用环境变量兜底。 */
function readConfig(db: Db) {
  return {
    dataDir: getSetting(db, KEY_DIR) || process.env.WECHAT_MP_TOOLS_DATA_DIR || "",
    serviceUrl: getSetting(db, KEY_SERVICE) || process.env.WECHAT_MP_TOOLS_URL || "",
    // 密码只从设置表读，不回显给前端（GET 时单独处理）
    adminPassword: getSetting(db, KEY_PASSWORD) || process.env.WECHAT_MP_TOOLS_PASSWORD || "",
  };
}

function writeSetting(db: Db, key: string, value: string) {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run();
}

/**
 * 构造供流水线 Agent 使用的本地公众号文章库只读检索回调。
 * 严格复用 @ws/wechat 的白名单校验，绝不暴露凭据文件。
 */
export function createWechatResearchDeps(db: Db): ResearchToolDeps {
  return {
    searchWechatArticles: async ({ query, account, limit = 8 }) => {
      const { dataDir } = readConfig(db);
      if (!dataDir || !fs.existsSync(dataDir)) {
        return {
          total: 0,
          items: [],
          hint: "未配置 wechat-mp-tools 数据目录，请先在「设置 → 数据源」配置",
        };
      }
      const loaded = loadRssArticles(dataDir, {
        remapPath: { from: CONTAINER_DATA_ROOT, to: dataDir },
      });
      const q = (query ?? "").trim().toLowerCase();
      const acct = (account ?? "").trim().toLowerCase();
      const matched = loaded.articles.filter((a) => {
        if (acct && !a.account.toLowerCase().includes(acct)) return false;
        if (!q) return true;
        return (
          a.title.toLowerCase().includes(q) ||
          a.digest.toLowerCase().includes(q) ||
          a.account.toLowerCase().includes(q)
        );
      });
      return {
        total: matched.length,
        items: matched.slice(0, Math.min(Math.max(limit, 1), 20)).map((a) => ({
          account: a.account,
          title: a.title,
          digest: a.digest,
          link: a.link,
          updateTime: a.updateTime,
          localPath: a.localPath,
        })),
        hint: loaded.diagnostics.fileFound
          ? undefined
          : "未找到 rss_articles.json，请先在 wechat-mp-tools 抓取文章",
      };
    },
    readWechatArticle: async ({ localPath }) => {
      const { dataDir } = readConfig(db);
      if (!dataDir || !fs.existsSync(dataDir)) {
        return { ok: false, error: "未配置 wechat-mp-tools 数据目录" };
      }
      const target = remapContainerPath(localPath, {
        from: CONTAINER_DATA_ROOT,
        to: dataDir,
      });
      if (!isAllowedArticlePath(dataDir, target)) {
        return { ok: false, error: "路径不在允许读取的 articles_full 目录内" };
      }
      const file = resolveArticleFile(target);
      if (!file || !isAllowedArticlePath(dataDir, file)) {
        return { ok: false, error: "未找到可读的离线文章文件" };
      }
      const ext = path.extname(file).toLowerCase();
      if (ext !== ".html" && ext !== ".htm" && ext !== ".md") {
        return { ok: false, error: "该文件不是文本/HTML 文章" };
      }
      const raw = fs.readFileSync(file, "utf8");
      const text = ext === ".md" ? raw.slice(0, 6000) : stripHtmlToText(raw, 6000);
      return {
        ok: true,
        title: path.basename(path.dirname(file)),
        text,
      };
    },
  };
}

export function mountSourceRoutes(app: Hono, db: Db) {
  /** 联网搜索配置（Tavily / Firecrawl + Keenable 免密兜底） */
  app.get("/api/source/search", (c) => {
    return c.json(readSearchConfigDto(db));
  });

  app.put("/api/source/search", async (c) => {
    const body = z
      .object({
        provider: z.enum(["auto", "tavily", "firecrawl", "keenable"]).optional(),
        tavilyKey: z.string().optional(),
        firecrawlKey: z.string().optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    try {
      writeSearchConfig(db, body);
      return c.json({ ok: true, ...readSearchConfigDto(db) });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  app.post("/api/source/search/test", async (c) => {
    const body = z
      .object({
        provider: z.enum(["auto", "tavily", "firecrawl", "keenable"]).optional(),
        tavilyKey: z.string().optional(),
        firecrawlKey: z.string().optional(),
        query: z.string().optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    const saved = readSearchConfig(db);
    const cfg = {
      provider: body.provider ?? saved.provider,
      tavilyKey: body.tavilyKey !== undefined && body.tavilyKey.trim() ? body.tavilyKey.trim() : saved.tavilyKey,
      firecrawlKey:
        body.firecrawlKey !== undefined && body.firecrawlKey.trim()
          ? body.firecrawlKey.trim()
          : saved.firecrawlKey,
    };
    const res = await testSearchConnection(cfg, body.query);
    return c.json(res);
  });
  /** 当前配置 + 连通性诊断 */
  app.get("/api/source/wechat", async (c) => {
    const { dataDir, serviceUrl, adminPassword } = readConfig(db);

    const dirExists = Boolean(dataDir) && fs.existsSync(dataDir);
    // 容器抓取时 path 记录的是 /app/data/...，宿主机读不到，需要重写
    const loaded = dirExists
      ? loadRssArticles(dataDir, {
          remapPath: { from: CONTAINER_DATA_ROOT, to: dataDir },
        })
      : null;
    const service = serviceUrl
      ? await probeService({ baseUrl: serviceUrl, adminPassword })
      : null;

    return c.json({
      dataDir: dataDir || null,
      dataDirExists: dirExists,
      serviceUrl: serviceUrl || null,
      /** 只告知是否已配置密码，绝不回显密码本身 */
      hasAdminPassword: Boolean(adminPassword),
      service,
      diagnostics: loaded?.diagnostics ?? null,
      /** 给 UI 的直白提示 */
      hint: !dataDir
        ? "还没配置 wechat-mp-tools 的数据目录。到设置页填写，例如 …/wechat-mp-tools/data"
        : !dirExists
          ? `目录不存在：${dataDir}`
          : !loaded?.diagnostics.fileFound
            ? "目录在，但没找到 rss_articles.json。先在 wechat-mp-tools 里跑一次抓取。"
            : `已读到 ${loaded.diagnostics.articleCount} 篇文章（${loaded.diagnostics.accountCount} 个公众号）`,
    });
  });

  /** 保存配置 */
  app.put("/api/source/wechat", async (c) => {
    const body = z
      .object({
        dataDir: z.string().optional(),
        serviceUrl: z.string().optional(),
        adminPassword: z.string().optional(),
      })
      .parse(await c.req.json().catch(() => ({})));

    try {
      if (body.dataDir !== undefined) writeSetting(db, KEY_DIR, body.dataDir.trim());
      if (body.serviceUrl !== undefined) writeSetting(db, KEY_SERVICE, body.serviceUrl.trim());
      if (body.adminPassword !== undefined) writeSetting(db, KEY_PASSWORD, body.adminPassword);
      const cfg = readConfig(db);
      // 不回传密码
      return c.json({ ok: true, dataDir: cfg.dataDir, serviceUrl: cfg.serviceUrl });
    } catch (err) {
      return c.json({ error: redact(err) }, 400);
    }
  });

  /** 文章列表（支持按账号过滤、分页） */
  app.get("/api/source/wechat/articles", (c) => {
    const { dataDir } = readConfig(db);
    if (!dataDir || !fs.existsSync(dataDir)) {
      return c.json({ items: [], total: 0, accounts: [], error: "数据目录未配置或不存在" });
    }

    const loaded = loadRssArticles(dataDir, {
      remapPath: { from: CONTAINER_DATA_ROOT, to: dataDir },
    });
    const account = c.req.query("account") ?? "";
    const limit = Math.min(Number(c.req.query("limit") ?? "50") || 50, 500);
    const offset = Math.max(Number(c.req.query("offset") ?? "0") || 0, 0);

    const filtered = account
      ? loaded.articles.filter((a) => a.account === account)
      : loaded.articles;

    const groups = groupByAccount(loaded.articles);
    const accounts = [...groups.entries()]
      .map(([name, list]) => ({ name, count: list.length, latest: list[0]?.updateTime ?? 0 }))
      .sort((a, b) => b.count - a.count);

    return c.json({
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      accounts,
      diagnostics: loaded.diagnostics,
    });
  });

  /** 只读文件：仅允许 articles_full 下的产物 */
  app.get("/api/source/wechat/file", (c) => {
    const { dataDir } = readConfig(db);
    const raw = c.req.query("path") ?? "";
    if (!dataDir || !raw) return c.json({ error: "缺少参数" }, 400);

    // 兼容两种情况：前端传的是宿主机路径（已重写）或容器路径（未重写）
    const target = remapContainerPath(raw, { from: CONTAINER_DATA_ROOT, to: dataDir });

    if (!isAllowedArticlePath(dataDir, target)) {
      // 不透露为什么被拒，避免被用来探测路径
      return c.json({ error: "forbidden" }, 403);
    }

    try {
      // 原项目按「账号/标题/」存成目录，这里解析出真正的 html 文件
      const file = resolveArticleFile(target);
      if (!file) return c.json({ error: "目录里没有可读的 html" }, 404);

      // 解析后再验一次：防止目录内软链指向外部
      if (!isAllowedArticlePath(dataDir, file)) {
        return c.json({ error: "forbidden" }, 403);
      }

      const ext = path.extname(file).toLowerCase();
      const type =
        ext === ".html" || ext === ".htm"
          ? "text/html; charset=utf-8"
          : ext === ".md"
            ? "text/markdown; charset=utf-8"
            : ext === ".png"
              ? "image/png"
              : ext === ".webp"
                ? "image/webp"
                : "image/jpeg";
      return new Response(fs.readFileSync(file), { headers: { "Content-Type": type } });
    } catch (err) {
      return c.json({ error: redact(err) }, 500);
    }
  });

  /** 触发抓取（需要 wechat-mp-tools 服务在跑） */
  app.post("/api/source/wechat/collect", async (c) => {
    const { serviceUrl, adminPassword } = readConfig(db);
    if (!serviceUrl) return c.json({ error: "未配置 wechat-mp-tools 服务地址" }, 400);

    const body = z
      .object({
        fakeid: z.string().min(1),
        accountName: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .parse(await c.req.json().catch(() => ({})));

    const r = await collectLatest(
      { baseUrl: serviceUrl, adminPassword },
      { fakeid: body.fakeid, accountName: body.accountName, limit: body.limit },
    );
    if (!r.ok) return c.json({ error: r.reason }, 502);
    return c.json({ ok: true, taskId: r.taskId });
  });

  /** 查抓取进度 */
  app.get("/api/source/wechat/collect/:taskId", async (c) => {
    const { serviceUrl, adminPassword } = readConfig(db);
    if (!serviceUrl) return c.json({ error: "未配置服务地址" }, 400);

    const r = await collectStatus(
      { baseUrl: serviceUrl, adminPassword },
      c.req.param("taskId"),
    );
    if (!r.ok) return c.json({ error: r.reason }, 502);
    return c.json(r.data);
  });
}
