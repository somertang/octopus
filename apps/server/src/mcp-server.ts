import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { topics, createDb, contentWorks, contentWorkPackages, workPublications, workMetricDaily, workCampaigns } from "@ws/db";
import { and, desc, eq } from "drizzle-orm";
import { listAccounts, listProjects, getWork, listWorkPublications, getWorkMetrics, listWorkCampaigns, resolveAccountOrNull } from "@ws/core";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/**
 * Octopus 工作台只读 MCP 服务（H①）。
 *
 * 让外部 Agent（Claude Code / Codex 等）读取工作台数据，但不给任何写权限：
 * - list_accounts：账号清单
 * - list_topics：按账号/状态查选题
 * - list_projects / get_work / list_work_packages：读新模型项目、作品与交付包
 *
 * 与 /api/chat 的 agent 工具刻意分开：这里不暴露立项、送选题池、
 * 导出、发布等写操作，避免外部 Agent 越权修改工作台。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const dataDir = path.join(root, "data");

const { db } = createDb();
const server = new McpServer({ name: "octopus-workbench", version: "0.1.0" });

function text(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function parseJson(raw: string | undefined | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

server.registerTool(
  "list_accounts",
  {
    title: "列出账号",
    description: "列出 Octopus 工作台的全部账号（只读）。",
    inputSchema: {},
  },
  async () =>
    text(
      listAccounts(db).map((acct) => ({
        slug: acct.slug,
        name: acct.name,
        platform: acct.platform,
        status: acct.status,
      })),
    ),
);

server.registerTool(
  "list_topics",
  {
    title: "查选题",
    description: "按账号 / 状态查询选题池（只读），默认返回最近 20 条。",
    inputSchema: {
      account: z.string().optional().describe("账号 slug，如 xhs / gzh"),
      status: z.string().optional().describe("选题状态，如 inbox / reserve"),
      limit: z.number().int().min(1).max(100).optional().describe("返回条数，默认 20"),
    },
  },
  async ({ account, status, limit }) => {
    const acct = account ? resolveAccountOrNull(db, account) : null;
    const conditions = [];
    if (acct) conditions.push(eq(topics.accountId, acct.id));
    if (status) conditions.push(eq(topics.status, status));
    const rows = db
      .select()
      .from(topics)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(topics.updatedAt))
      .limit(limit ?? 20)
      .all();
    return text(
      rows.map((row) => ({
        id: row.id,
        title: row.title,
        angle: row.angle,
        status: row.status,
        plannedDate: row.plannedDate,
        score: row.score,
      })),
    );
  },
);

server.registerTool(
  "list_projects",
  { title: "列内容项目", description: "列出内容项目及其作品（只读）。", inputSchema: {} },
  async () => text(listProjects(db, "ws_default")),
);

server.registerTool(
  "get_work",
  { title: "读作品", description: "按作品 ID 读取草稿、定稿版本与交付包（只读）。", inputSchema: { workId: z.string() } },
  async ({ workId }) => text(getWork(db, workId, "ws_default")),
);

server.registerTool(
  "list_work_packages",
  { title: "查作品交付包", description: "列出作品的全部交付包登记（只读）。", inputSchema: { workId: z.string() } },
  async ({ workId }) => {
    const work = db.select().from(contentWorks).where(eq(contentWorks.id, workId)).get();
    if (!work) return { content: [{ type: "text" as const, text: `作品不存在：${workId}` }], isError: true };
    return text(db.select().from(contentWorkPackages).where(eq(contentWorkPackages.workId, workId)).all());
  },
);

server.registerTool(
  "list_work_publications",
  { title: "查发布记录", description: "列出作品发布实例（只读）。", inputSchema: { workId: z.string() } },
  async ({ workId }) => text(listWorkPublications(db, "ws_default", workId)),
);

server.registerTool(
  "get_work_metrics",
  { title: "查作品指标", description: "读取作品按日与采样指标（只读）。", inputSchema: { workId: z.string() } },
  async ({ workId }) => text(getWorkMetrics(db, "ws_default", workId)),
);

server.registerTool(
  "list_work_campaigns",
  { title: "查商业归因", description: "读取作品 Campaign（只读）。", inputSchema: { workId: z.string() } },
  async ({ workId }) => text(listWorkCampaigns(db, "ws_default", workId)),
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("[octopus-mcp] ready（只读模式）");
