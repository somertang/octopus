import { assets, ipCharacters, type Db } from "@ws/db";
import {
  CreateIpCharacterInputSchema,
  UpdateIpCharacterInputSchema,
  type AccountKey,
  type CreateIpCharacterInput,
  type IpCharacterAssetRef,
  type IpCharacterDto,
  type UpdateIpCharacterInput,
} from "@ws/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { resolveAccount } from "./accounts.js";
import { normalizeAssetRelativePath } from "./kernel/assets.js";
import { workspaceIdForAccount } from "./specs.js";

function parseRefIds(raw: string): string[] {
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  } catch {
    return [];
  }
}

function assertCharacterAssetRefs(db: Db, workspaceId: string, refAssetIds: string[]) {
  for (const assetId of refAssetIds) {
    const asset = db.select().from(assets).where(eq(assets.id, assetId)).get();
    if (!asset || (asset.workspaceId && asset.workspaceId !== workspaceId)) {
      throw new Error("参考图不存在或不属于当前工作空间");
    }
  }
}

function toIpCharacterDto(
  db: Db,
  row: typeof ipCharacters.$inferSelect,
): IpCharacterDto {
  const refIds = parseRefIds(row.refAssetIds);
  const refAssets: IpCharacterAssetRef[] = [];
  for (const assetId of refIds) {
    const a = db.select().from(assets).where(eq(assets.id, assetId)).get();
    if (!a || (a.workspaceId && a.workspaceId !== row.workspaceId)) continue;
    refAssets.push({
      id: a.id,
      path: normalizeAssetRelativePath(a.path),
      page: a.page ?? null,
      contentCode: null,
    });
  }

  return {
    id: row.id,
    accountId: row.accountId ?? null,
    workspaceId: row.workspaceId,
    name: row.name,
    roleTag: row.roleTag ?? null,
    description: row.description ?? null,
    refAssetIds: refIds,
    refAssets,
    styleNotes: row.styleNotes ?? null,
    active: Boolean(row.active),
    sortOrder: row.sortOrder ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listIpCharacters(
  db: Db,
  opts?: { accountKey?: AccountKey | null; workspaceId?: string | null } | AccountKey,
): IpCharacterDto[] {
  const accountKey = typeof opts === "string" ? opts : opts?.accountKey;
  const explicitWorkspaceId = typeof opts === "string" ? null : opts?.workspaceId;
  const acct = accountKey ? resolveAccount(db, accountKey) : null;
  const workspaceId =
    explicitWorkspaceId ?? (acct ? workspaceIdForAccount(db, acct.id) : null);
  if (!workspaceId) return [];
  const rows = db
    .select()
    .from(ipCharacters)
    .where(eq(ipCharacters.workspaceId, workspaceId))
    .orderBy(asc(ipCharacters.sortOrder), asc(ipCharacters.createdAt))
    .all();
  return rows.map((r) => toIpCharacterDto(db, r));
}

export function createIpCharacter(
  db: Db,
  rawInput: CreateIpCharacterInput,
): IpCharacterDto {
  const input = CreateIpCharacterInputSchema.parse(rawInput);
  const acct = input.account ? resolveAccount(db, input.account) : null;
  const workspaceId =
    input.workspaceId ?? (acct ? workspaceIdForAccount(db, acct.id) : null);
  if (!workspaceId) throw new Error("必须指定账号或工作空间");
  const existing = db
    .select()
    .from(ipCharacters)
    .where(eq(ipCharacters.workspaceId, workspaceId))
    .all();
  const maxOrder = existing.reduce((m, r) => Math.max(m, r.sortOrder ?? 0), 0);
  assertCharacterAssetRefs(db, workspaceId, input.refAssetIds ?? []);

  const now = new Date().toISOString();
  const id = `char_${crypto.randomUUID().slice(0, 10)}`;
  db.insert(ipCharacters)
    .values({
      id,
      workspaceId,
      accountId: acct?.id ?? null,
      name: input.name.trim(),
      roleTag: input.roleTag?.trim() || null,
      description: input.description?.trim() || null,
      refAssetIds: JSON.stringify(input.refAssetIds ?? []),
      styleNotes: input.styleNotes?.trim() || null,
      active: input.active ?? true,
      sortOrder: maxOrder + 10,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const row = db.select().from(ipCharacters).where(eq(ipCharacters.id, id)).get()!;
  return toIpCharacterDto(db, row);
}

export function updateIpCharacter(
  db: Db,
  id: string,
  rawInput: UpdateIpCharacterInput,
  workspaceId?: string,
): IpCharacterDto {
  const input = UpdateIpCharacterInputSchema.parse(rawInput);
  const existing = db.select().from(ipCharacters).where(eq(ipCharacters.id, id)).get();
  if (!existing) throw new Error("IP 角色不存在");
  if (workspaceId && existing.workspaceId !== workspaceId) throw new Error("IP 角色不属于当前空间");
  if (input.refAssetIds) assertCharacterAssetRefs(db, existing.workspaceId, input.refAssetIds);

  const now = new Date().toISOString();
  db.update(ipCharacters)
    .set({
      name: input.name !== undefined ? input.name.trim() : existing.name,
      roleTag:
        input.roleTag === undefined ? existing.roleTag : input.roleTag?.trim() || null,
      description:
        input.description === undefined
          ? existing.description
          : input.description?.trim() || null,
      refAssetIds:
        input.refAssetIds === undefined
          ? existing.refAssetIds
          : JSON.stringify(input.refAssetIds),
      styleNotes:
        input.styleNotes === undefined
          ? existing.styleNotes
          : input.styleNotes?.trim() || null,
      active: input.active ?? existing.active,
      updatedAt: now,
    })
    .where(eq(ipCharacters.id, id))
    .run();

  const updated = db.select().from(ipCharacters).where(eq(ipCharacters.id, id)).get()!;
  return toIpCharacterDto(db, updated);
}

export function setIpCharacterActive(
  db: Db,
  id: string,
  active: boolean,
  workspaceId?: string,
): IpCharacterDto {
  return updateIpCharacter(db, id, { active }, workspaceId);
}

export function deleteIpCharacter(db: Db, id: string, workspaceId?: string): { deletedId: string } {
  const existing = db.select().from(ipCharacters).where(eq(ipCharacters.id, id)).get();
  if (!existing) throw new Error("IP 角色不存在");
  if (workspaceId && existing.workspaceId !== workspaceId) throw new Error("IP 角色不属于当前空间");
  db.delete(ipCharacters).where(eq(ipCharacters.id, id)).run();
  return { deletedId: id };
}

export function reorderIpCharacters(
  db: Db,
  accountKey: AccountKey,
  orderedIds: string[],
): IpCharacterDto[] {
  const acct = resolveAccount(db, accountKey);
  const workspaceId = workspaceIdForAccount(db, acct.id);
  const rows = db
    .select()
    .from(ipCharacters)
    .where(eq(ipCharacters.workspaceId, workspaceId))
    .all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const now = new Date().toISOString();
  let order = 10;

  for (const id of orderedIds) {
    if (!byId.has(id) || seen.has(id)) continue;
    seen.add(id);
    db.update(ipCharacters)
      .set({ sortOrder: order, updatedAt: now })
      .where(eq(ipCharacters.id, id))
      .run();
    order += 10;
  }

  for (const row of rows.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))) {
    if (seen.has(row.id)) continue;
    db.update(ipCharacters)
      .set({ sortOrder: order, updatedAt: now })
      .where(eq(ipCharacters.id, row.id))
      .run();
    order += 10;
  }

  return listIpCharacters(db, acct.slug);
}

/** 列出指定账号下可用于选作 IP 参考图的图片资产（最近上传/生成的图排前面）。 */
export function listAccountImageAssets(
  db: Db,
  accountKey: AccountKey,
  limit = 60,
): IpCharacterAssetRef[] {
  const acct = resolveAccount(db, accountKey);
  const workspaceId = workspaceIdForAccount(db, acct.id);
  const rows = db
    .select()
    .from(assets)
    .where(and(eq(assets.accountId, acct.id), eq(assets.workspaceId, workspaceId)))
    .orderBy(desc(assets.selected), desc(assets.createdAt))
    .all()
    .filter((a) => a.kind === "image" || a.kind === "ip_ref")
    .slice(0, limit);

  return rows.map((r) => ({
    id: r.id,
    path: normalizeAssetRelativePath(r.path),
    page: r.page ?? null,
    contentCode: null,
  }));
}
