import { accounts, contentProjects, contentWorks, pluginRuns, workspaces, type Db } from "@ws/db";
import {
  CreateWorkspaceInputSchema,
  UpdateWorkspaceInputSchema,
  type AccountDto,
  type CreateWorkspaceInput,
  type UpdateWorkspaceInput,
  type WorkspaceDto,
} from "@ws/shared";
import { and, eq, isNull } from "drizzle-orm";
import crypto from "node:crypto";
import { listAccounts, pendingCountForAccounts } from "./accounts.js";

/**
 * 创作空间（Space）：第一层工作区容器。
 *
 * 与旧的「工作区页签（workspace_tabs）」区分：
 * - Space 代表一个创作者 IP / 品牌 / 赛道，同空间内多平台账号共享热点、参考库、选题池与通用规范；
 * - workspace_tabs 是「1 账号 = 1 页签」的旧壳层，正在被前端移除。
 * 表名沿用 `workspaces`，API 层用 `/api/spaces` 以免与 `/api/workspaces/tabs` 混淆。
 */
export const DEFAULT_WORKSPACE_ID = "ws_default";
const DEFAULT_WORKSPACE_SLUG = "main";

function now() {
  return new Date().toISOString();
}

function slugify(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return base || `space-${crypto.randomUUID().slice(0, 6)}`;
}

function uniqueSlug(db: Db, desired: string): string {
  const existing = new Set(db.select().from(workspaces).all().map((w) => w.slug));
  if (!existing.has(desired)) return desired;
  for (let i = 2; i < 100; i++) {
    const candidate = `${desired}-${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${desired}-${crypto.randomUUID().slice(0, 4)}`;
}

/**
 * 保证至少有一个空间，并把尚未归属任何空间的账号收拢到默认主空间。
 * 幂等：每次读取前调用即可，不会产生重复空间。
 */
export function ensureDefaultWorkspace(db: Db): void {
  const first = db.select().from(workspaces).all()[0];
  if (!first) {
    const ts = now();
    db.insert(workspaces)
      .values({
        id: DEFAULT_WORKSPACE_ID,
        slug: DEFAULT_WORKSPACE_SLUG,
        name: "主创作空间",
        description: "跨平台共享热点、参考库、选题池与创作规范",
        color: null,
        sortOrder: 0,
        lastPath: "/today",
        createdAt: ts,
        updatedAt: ts,
      })
      .onConflictDoNothing()
      .run();
  }
  const targetId = db.select().from(workspaces).all()[0]?.id ?? DEFAULT_WORKSPACE_ID;
  db.update(accounts)
    .set({ workspaceId: targetId })
    .where(isNull(accounts.workspaceId))
    .run();
}

/** 空间级待确认：新模型待处理任务，空间共享插件运行只计一次。 */
function pendingCountFor(db: Db, accountIds: string[], workspaceId: string): number {
  return pendingCountForAccounts(db, accountIds, workspaceId);
}

function parseStyleRefIds(raw: string): string[] {
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  } catch {
    return [];
  }
}

function toWorkspaceDto(
  row: typeof workspaces.$inferSelect,
  spaceAccounts: AccountDto[],
  pendingCount: number,
): WorkspaceDto {
  return {
    id: row.id,
    styleRefAssetIds: parseStyleRefIds(row.styleRefAssetIds),
    slug: row.slug,
    name: row.name,
    description: row.description ?? null,
    color: row.color ?? null,
    sortOrder: row.sortOrder,
    lastPath: row.lastPath || "/today",
    accounts: spaceAccounts,
    pendingCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listWorkspaces(db: Db): WorkspaceDto[] {
  ensureDefaultWorkspace(db);
  const rows = db
    .select()
    .from(workspaces)
    .all()
    .sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.createdAt.localeCompare(b.createdAt);
    });
  const allAccounts = listAccounts(db, { includeInactive: true });
  return rows.map((row) => {
    const spaceAccounts = allAccounts.filter((a) => a.workspaceId === row.id);
    return toWorkspaceDto(
      row,
      spaceAccounts,
      pendingCountFor(
        db,
        spaceAccounts.map((a) => a.id),
        row.id,
      ),
    );
  });
}

export function getWorkspace(db: Db, keyOrId: string): WorkspaceDto | null {
  ensureDefaultWorkspace(db);
  const row = db
    .select()
    .from(workspaces)
    .all()
    .find((w) => w.id === keyOrId || w.slug === keyOrId);
  if (!row) return null;
  const spaceAccounts = listAccounts(db, { includeInactive: true }).filter(
    (a) => a.workspaceId === row.id,
  );
  return toWorkspaceDto(
    row,
    spaceAccounts,
    pendingCountFor(db, spaceAccounts.map((a) => a.id), row.id),
  );
}

export function createWorkspace(db: Db, rawInput: CreateWorkspaceInput): WorkspaceDto {
  const input = CreateWorkspaceInputSchema.parse(rawInput);
  ensureDefaultWorkspace(db);
  const ts = now();
  const id = `ws_${crypto.randomUUID().slice(0, 8)}`;
  const maxOrder = db.select().from(workspaces).all().reduce((m, w) => Math.max(m, w.sortOrder), -1);
  db.insert(workspaces)
    .values({
      id,
      slug: uniqueSlug(db, slugify(input.name)),
      name: input.name.trim(),
      description: input.description?.trim() || null,
      color: input.color?.trim() || null,
      sortOrder: maxOrder + 1,
      lastPath: "/today",
      createdAt: ts,
      updatedAt: ts,
    })
    .run();
  return getWorkspace(db, id)!;
}

export function updateWorkspace(
  db: Db,
  id: string,
  rawInput: UpdateWorkspaceInput,
): WorkspaceDto {
  const input = UpdateWorkspaceInputSchema.parse(rawInput);
  const existing = db.select().from(workspaces).where(eq(workspaces.id, id)).get();
  if (!existing) throw new Error("空间不存在");
  db.update(workspaces)
    .set({
      name: input.name?.trim() || existing.name,
      description:
        input.description === undefined
          ? existing.description
          : input.description?.trim() || null,
      color:
        input.color === undefined ? existing.color : input.color?.trim() || null,
      lastPath: input.lastPath?.trim() || existing.lastPath,
      updatedAt: now(),
    })
    .where(eq(workspaces.id, id))
    .run();
  return getWorkspace(db, id)!;
}

/**
 * 删除空间：先把空间内账号迁到默认主空间，再删除空间本身。
 * 默认空间不允许删除（它是账号的兜底归属）。
 */
export function deleteWorkspace(db: Db, id: string): { movedAccounts: number } {
  ensureDefaultWorkspace(db);
  const existing = db.select().from(workspaces).where(eq(workspaces.id, id)).get();
  if (!existing) throw new Error("空间不存在");
  if (existing.id === DEFAULT_WORKSPACE_ID) {
    throw new Error("默认主空间不能删除");
  }
  const runningRuns = db
    .select({ id: pluginRuns.id })
    .from(pluginRuns)
    .where(and(eq(pluginRuns.workspaceId, id), eq(pluginRuns.status, "running")))
    .all();
  if (runningRuns.length > 0) {
    throw new Error(`该空间还有 ${runningRuns.length} 个运行中的插件任务，请先取消或等待结束后再删除。`);
  }
  const projects = db
    .select({ id: contentProjects.id })
    .from(contentProjects)
    .where(eq(contentProjects.workspaceId, id))
    .all();
  const works = db
    .select({ id: contentWorks.id })
    .from(contentWorks)
    .where(eq(contentWorks.workspaceId, id))
    .all();
  if (projects.length > 0 || works.length > 0) {
    throw new Error(
      `该空间下仍有 ${projects.length} 个内容项目和 ${works.length} 件作品，为保全版本与附件，不允许直接删除空间。`,
    );
  }
  const fallback =
    db.select().from(workspaces).all().find((w) => w.id !== id)?.id ?? null;
  if (!fallback) throw new Error("至少需要保留一个空间");
  const moved = db
    .update(accounts)
    .set({ workspaceId: fallback, updatedAt: now() })
    .where(eq(accounts.workspaceId, id))
    .run();
  db.delete(workspaces).where(eq(workspaces.id, id)).run();
  return { movedAccounts: moved.changes };
}

/** 给定账号，返回其所属空间 id（便于前端按账号自动定位空间）。 */
export function resolveWorkspaceIdForAccount(db: Db, accountId: string): string | null {
  const row = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!row) return null;
  return row.workspaceId ?? listWorkspaces(db)[0]?.id ?? null;
}

/** 空间内按平台取第一个可用账号（供跨平台单点工具自动定位）。 */
export function pickSpaceAccount(
  db: Db,
  workspaceId: string,
  platform: "xhs" | "wechat_mp" | "undecided",
  opts?: { includeInactive?: boolean },
): AccountDto | null {
  const pool = listAccounts(db, { includeInactive: opts?.includeInactive ?? false }).filter(
    (a) => a.workspaceId === workspaceId,
  );
  return pool.find((a) => a.platform === platform) ?? null;
}
