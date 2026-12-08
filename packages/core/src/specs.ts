import { accounts, specs, workspaces, type Db, type Sqlite } from "@ws/db";
import {
  CreateAccountSpecInputSchema,
  SPEC_KIND_META,
  UpdateAccountSpecInputSchema,
  defaultSpecTitle,
  inferSpecGroup,
  type AccountKey,
  type AccountSpecDto,
  type CreateAccountSpecInput,
  type UpdateAccountSpecInput,
} from "@ws/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { resolveAccount } from "./accounts.js";

/** 仅用于热点雷达打分/补背景的画像 kind，不混入内容创作 Agent 的 system prompt 配额。 */
const RADAR_ONLY_SPEC_KINDS = new Set(["radar_score", "radar_enrich"]);
/** 参考资料只供人查阅，绝不注入 Agent 上下文（可能含大段对标账号语料索引）。 */
const CONTEXT_EXCLUDED_KINDS = new Set([...RADAR_ONLY_SPEC_KINDS, "reference"]);

export function accountIdForKey(db: Db, key: AccountKey) {
  return resolveAccount(db, key).id;
}

/**
 * 账号所属工作空间。L1.3 起配置与期号统一挂在空间层，
 * 账号只作为历史来源与读取入口。未归属账号回落到排序最靠前的空间。
 */
export function workspaceIdForAccount(db: Db, accountId: string): string {
  const row = db
    .select({ workspaceId: accounts.workspaceId })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .get();
  if (row?.workspaceId) return row.workspaceId;
  const fallback = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .orderBy(asc(workspaces.sortOrder))
    .get();
  if (!fallback) throw new Error("没有可用的工作空间");
  return fallback.id;
}

function toSpecDto(row: typeof specs.$inferSelect): AccountSpecDto {
  const title = row.title?.trim() || defaultSpecTitle(row.kind);
  return {
    id: row.id,
    accountId: row.accountId ?? null,
    workspaceId: row.workspaceId,
    scope: "workspace",
    kind: row.kind,
    specGroup: inferSpecGroup(row.kind, row.specGroup),
    title,
    version: row.version,
    active: Boolean(row.active),
    archived: Boolean(row.archived),
    sortOrder: row.sortOrder ?? 0,
    body: row.body,
    bodyPreview: row.body.slice(0, 400),
    updatedAt: row.updatedAt,
    createdAt: row.createdAt,
  };
}

/**
 * 为老数据一次性归一化 sortOrder（当全为 0 且存在多条时，按内置优先级赋予稳定序号）。
 */
function ensureSpecsSortOrder(db: Db, workspaceId: string) {
  const rows = db
    .select()
    .from(specs)
    .where(eq(specs.workspaceId, workspaceId))
    .all();
  if (rows.length <= 1 || !rows.every((r) => (r.sortOrder ?? 0) === 0)) {
    return;
  }
  const ordered = [...rows].sort((a, b) => {
    const aa = a.active ? 0 : 1;
    const ab = b.active ? 0 : 1;
    if (aa !== ab) return aa - ab;
    const rank = (g: string) => (g === "profile" ? 0 : g === "spec" ? 1 : 2);
    const ga = rank(inferSpecGroup(a.kind, a.specGroup));
    const gb = rank(inferSpecGroup(b.kind, b.specGroup));
    if (ga !== gb) return ga - gb;
    const oa = SPEC_KIND_META[a.kind]?.defaultOrder ?? 99;
    const ob = SPEC_KIND_META[b.kind]?.defaultOrder ?? 99;
    if (oa !== ob) return oa - ob;
    return a.kind.localeCompare(b.kind) || b.version - a.version;
  });
  ordered.forEach((row, idx) => {
    db.update(specs)
      .set({ sortOrder: (idx + 1) * 10 })
      .where(eq(specs.id, row.id))
      .run();
  });
}

function syncSpecFts(sqlite: Sqlite | undefined, row: typeof specs.$inferSelect) {
  if (!sqlite) return;
  try {
    sqlite
      .prepare(`DELETE FROM fts_docs WHERE entity_type = 'spec' AND entity_id = ?`)
      .run(row.id);
    if (!row.archived) {
      const title = row.title?.trim() || defaultSpecTitle(row.kind);
      sqlite
        .prepare(
          `INSERT INTO fts_docs (entity_type, entity_id, account_id, title, body)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          "spec",
          row.id,
          row.accountId,
          `${title} (${row.kind} v${row.version})`,
          row.body.slice(0, 200_000),
        );
    }
  } catch {
    /* 若测试库尚未初始化 fts_docs 则跳过 */
  }
}

function removeSpecFts(sqlite: Sqlite | undefined, specId: string) {
  if (!sqlite) return;
  try {
    sqlite
      .prepare(`DELETE FROM fts_docs WHERE entity_type = 'spec' AND entity_id = ?`)
      .run(specId);
  } catch {
    /* ignore */
  }
}

/** 列出工作空间的规范与画像配置，按 sortOrder 升序排列。 */
export function listAccountSpecs(
  db: Db,
  opts?: {
    accountKey?: AccountKey | null;
    /** 直接指定工作空间（设置页使用）；账号与空间都缺省时返回空列表 */
    workspaceId?: string | null;
    includeArchived?: boolean;
    /** @deprecated 空间级后同空间配置全部可见，保留字段仅为兼容旧调用 */
    includeWorkspace?: boolean;
  },
): AccountSpecDto[] {
  const accountId = opts?.accountKey ? resolveAccount(db, opts.accountKey).id : null;
  const workspaceId =
    opts?.workspaceId ?? (accountId ? workspaceIdForAccount(db, accountId) : null);
  if (!workspaceId) return [];
  ensureSpecsSortOrder(db, workspaceId);
  const keep = (r: typeof specs.$inferSelect) =>
    opts?.includeArchived ? true : !r.archived;
  const rows = db
    .select()
    .from(specs)
    .where(eq(specs.workspaceId, workspaceId))
    .orderBy(asc(specs.sortOrder), desc(specs.active), asc(specs.kind), desc(specs.version))
    .all()
    .filter(keep);

  return rows.map(toSpecDto);
}

/** 获取指定账号、指定 kind 当前启用且排序最靠前的一条配置正文（供雷达打分/补背景等下游调用）。 */
export function getActiveSpecBodyByKind(
  db: Db,
  accountKey: AccountKey,
  kind: string,
): { id: string; title: string; body: string; version: number } | null {
  const acct = resolveAccount(db, accountKey);
  const workspaceId = workspaceIdForAccount(db, acct.id);
  const rows = db
    .select()
    .from(specs)
    .where(and(eq(specs.workspaceId, workspaceId), eq(specs.kind, kind), eq(specs.active, true)))
    .orderBy(asc(specs.sortOrder), desc(specs.version), desc(specs.updatedAt))
    .all()
    .filter((r) => !r.archived);
  const hit = rows[0];
  if (!hit) return null;
  return {
    id: hit.id,
    title: hit.title?.trim() || defaultSpecTitle(hit.kind),
    body: hit.body,
    version: hit.version,
  };
}

export function createAccountSpec(
  db: Db,
  rawInput: CreateAccountSpecInput,
  sqlite?: Sqlite,
): AccountSpecDto {
  const input = CreateAccountSpecInputSchema.parse(rawInput);
  const acct = input.account ? resolveAccount(db, input.account) : null;
  const workspaceId =
    input.workspaceId ?? (acct ? workspaceIdForAccount(db, acct.id) : null);
  if (!workspaceId) throw new Error("必须指定账号或工作空间");
  ensureSpecsSortOrder(db, workspaceId);
  const existing = db
    .select()
    .from(specs)
    .where(eq(specs.workspaceId, workspaceId))
    .all();

  const maxOrder = existing.reduce((m, r) => Math.max(m, r.sortOrder ?? 0), 0);
  const maxVersion = existing
    .filter((r) => r.kind === input.kind)
    .reduce((m, r) => Math.max(m, r.version), 0);

  const now = new Date().toISOString();
  const id = `spec_${crypto.randomUUID().slice(0, 10)}`;
  const specGroup = inferSpecGroup(input.kind, input.specGroup);

  db.insert(specs)
    .values({
      id,
      workspaceId,
      accountId: acct?.id ?? null,
      scope: "workspace",
      kind: input.kind,
      title: input.title.trim(),
      specGroup,
      version: maxVersion + 1,
      body: input.body.trim(),
      active: input.active ?? true,
      archived: false,
      sortOrder: maxOrder + 10,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const created = db.select().from(specs).where(eq(specs.id, id)).get()!;
  syncSpecFts(sqlite, created);
  return toSpecDto(created);
}

export function updateAccountSpec(
  db: Db,
  id: string,
  rawInput: UpdateAccountSpecInput,
  sqlite?: Sqlite,
  workspaceId?: string,
): AccountSpecDto {
  const input = UpdateAccountSpecInputSchema.parse(rawInput);
  const existing = db.select().from(specs).where(eq(specs.id, id)).get();
  if (!existing) throw new Error("配置项不存在");
  if (workspaceId && existing.workspaceId !== workspaceId) throw new Error("配置项不属于当前空间");

  const nextKind = input.kind?.trim() ?? existing.kind;
  const nextGroup = inferSpecGroup(
    nextKind,
    input.specGroup !== undefined ? input.specGroup : existing.specGroup,
  );
  const nextTitle =
    input.title !== undefined
      ? input.title.trim()
      : existing.title?.trim() || defaultSpecTitle(nextKind);
  const nextBody = input.body !== undefined ? input.body.trim() : existing.body;
  const bodyChanged = input.body !== undefined && nextBody !== existing.body;
  const now = new Date().toISOString();

  db.update(specs)
    .set({
      scope: input.scope ?? existing.scope,
      kind: nextKind,
      specGroup: nextGroup,
      title: nextTitle,
      body: nextBody,
      version: bodyChanged ? existing.version + 1 : existing.version,
      active: input.active ?? existing.active,
      archived: input.archived ?? existing.archived,
      updatedAt: now,
    })
    .where(eq(specs.id, id))
    .run();

  const updated = db.select().from(specs).where(eq(specs.id, id)).get()!;
  syncSpecFts(sqlite, updated);
  return toSpecDto(updated);
}

export function setAccountSpecActive(
  db: Db,
  id: string,
  active: boolean,
  sqlite?: Sqlite,
  workspaceId?: string,
): AccountSpecDto {
  return updateAccountSpec(db, id, { active }, sqlite, workspaceId);
}

export function deleteAccountSpec(
  db: Db,
  id: string,
  sqlite?: Sqlite,
  workspaceId?: string,
): { deletedId: string } {
  const existing = db.select().from(specs).where(eq(specs.id, id)).get();
  if (!existing) throw new Error("配置项不存在");
  if (workspaceId && existing.workspaceId !== workspaceId) throw new Error("配置项不属于当前空间");
  db.delete(specs).where(eq(specs.id, id)).run();
  removeSpecFts(sqlite, id);
  return { deletedId: id };
}

export function reorderAccountSpecs(
  db: Db,
  accountKey: AccountKey,
  orderedIds: string[],
): AccountSpecDto[] {
  const acct = resolveAccount(db, accountKey);
  const workspaceId = workspaceIdForAccount(db, acct.id);
  const rows = db.select().from(specs).where(eq(specs.workspaceId, workspaceId)).all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const now = new Date().toISOString();
  let order = 10;

  for (const id of orderedIds) {
    if (!byId.has(id) || seen.has(id)) continue;
    seen.add(id);
    db.update(specs)
      .set({ sortOrder: order, updatedAt: now })
      .where(eq(specs.id, id))
      .run();
    order += 10;
  }

  for (const row of rows.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))) {
    if (seen.has(row.id)) continue;
    db.update(specs)
      .set({ sortOrder: order, updatedAt: now })
      .where(eq(specs.id, row.id))
      .run();
    order += 10;
  }

  return listAccountSpecs(db, { accountKey: acct.slug });
}

/** Active profile + copywriting + specs for Agent system prompt (ordered by sortOrder). */
export function loadActiveSpecContext(
  db: Db,
  accountKey: AccountKey,
  maxChars = 12_000,
): string {
  const acct = resolveAccount(db, accountKey);
  const workspaceId = workspaceIdForAccount(db, acct.id);
  ensureSpecsSortOrder(db, workspaceId);
  /*
   * L1.3：配置归属工作空间，同空间内全部平台账号共享同一套上下文。
   * 同一 kind 只注入版本最高的一条，避免上下文里出现互相矛盾的版本。
   */
  const candidates = db
    .select()
    .from(specs)
    .where(and(eq(specs.workspaceId, workspaceId), eq(specs.active, true)))
    .all()
    .filter((r) => !r.archived && !CONTEXT_EXCLUDED_KINDS.has(r.kind));

  const byKind = new Map<string, (typeof candidates)[number]>();
  for (const r of candidates) {
    const prev = byKind.get(r.kind);
    if (!prev) {
      byKind.set(r.kind, r);
      continue;
    }
    if (r.version > prev.version) {
      byKind.set(r.kind, r);
    }
  }
  const rows = [...byKind.values()];

  const preferred = ["profile", "copywriting", "design", "ops", "positioning"];
  const ordered = [...rows].sort((a, b) => {
    const sa = a.sortOrder ?? 0;
    const sb = b.sortOrder ?? 0;
    if (sa !== sb) return sa - sb;
    const ia = preferred.indexOf(a.kind);
    const ib = preferred.indexOf(b.kind);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const chunks: string[] = [];
  let used = 0;
  for (const row of ordered) {
    const label = row.title?.trim() ? `${row.title.trim()}（${row.kind}）` : row.kind;
    const header = `### ${label} v${row.version}`;
    const remain = maxChars - used - header.length - 2;
    if (remain <= 100) break;
    const body =
      row.body.length > remain
        ? `${row.body.slice(0, remain)}\n…(截断)`
        : row.body;
    chunks.push(`${header}\n${body}`);
    used += header.length + body.length + 2;
  }

  if (!chunks.length) {
    return `（${acct.name} 尚无启用的规范或画像；可在「平台账号」页新增或启用。）`;
  }
  return chunks.join("\n\n");
}
