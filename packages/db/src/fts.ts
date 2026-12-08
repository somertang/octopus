import type { Sqlite } from "./client.js";
import * as tables from "./schema.js";

/** Ensure FTS5 trigram index exists (not managed by Drizzle). */
export function ensureFts(sqlite: Sqlite) {
  sqlite.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_docs_v2 USING fts5(
      entity_type UNINDEXED,
      entity_id UNINDEXED,
      account_id UNINDEXED,
      workspace_id UNINDEXED,
      title,
      body,
      tokenize = 'trigram'
    );
  `);
}

export type FtsDoc = {
  entityType: string;
  entityId: string;
  accountId: string | null;
  workspaceId?: string | null;
  title: string;
  body: string;
};

export function clearFts(sqlite: Sqlite) {
  ensureFts(sqlite);
  sqlite.exec("DELETE FROM fts_docs_v2");
}

export function upsertFtsDoc(sqlite: Sqlite, doc: FtsDoc) {
  ensureFts(sqlite);
  sqlite
    .prepare(
      `DELETE FROM fts_docs_v2 WHERE entity_type = ? AND entity_id = ?`,
    )
    .run(doc.entityType, doc.entityId);
  sqlite
    .prepare(
      `INSERT INTO fts_docs_v2 (entity_type, entity_id, account_id, workspace_id, title, body)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      doc.entityType,
      doc.entityId,
      doc.accountId ?? "",
      doc.workspaceId ?? "",
      doc.title,
      doc.body.slice(0, 200_000),
    );
}

export function searchFts(
  sqlite: Sqlite,
  query: string,
  opts?: { accountId?: string | null; workspaceId?: string | null; limit?: number },
) {
  ensureFts(sqlite);
  const limit = opts?.limit ?? 40;
  const q = query.trim();
  if (!q) return [];
  const phrase = `"${q.replace(/"/g, '""')}"`;
  const where = ["fts_docs_v2 MATCH ?"];
  const params: unknown[] = [phrase];
  if (opts?.workspaceId) { where.push("workspace_id = ?"); params.push(opts.workspaceId); }
  if (opts?.accountId) { where.push("account_id = ?"); params.push(opts.accountId); }
  params.push(limit);
  return sqlite.prepare(
    `SELECT entity_type AS entityType, entity_id AS entityId, account_id AS accountId,
            workspace_id AS workspaceId, title, snippet(fts_docs_v2, 5, '「', '」', '…', 32) AS snippet
     FROM fts_docs_v2 WHERE ${where.join(" AND ")} LIMIT ?`,
  ).all(...params) as Array<{ entityType: string; entityId: string; accountId: string; workspaceId: string; title: string; snippet: string }>;
}


/** P3b：从新模型重建全文索引；项目可无账号，workspace_id 强制参与查询。 */
export function rebuildWorkFts(db: { select: (...args: any[]) => any }, sqlite: Sqlite) {
  clearFts(sqlite);
  const { contentProjects, contentWorks, platformAdaptations, topics, specs } = tables;
  for (const row of db.select().from(contentProjects).all()) {
    upsertFtsDoc(sqlite, { entityType: "project", entityId: row.id, accountId: null, workspaceId: row.workspaceId, title: row.title, body: `${row.title}\n${row.intent ?? ""}` });
  }
  for (const row of db.select().from(contentWorks).all()) {
    upsertFtsDoc(sqlite, { entityType: "work", entityId: row.id, accountId: null, workspaceId: row.workspaceId, title: row.title, body: `${row.title}\n${row.draftBody}` });
  }
  for (const row of db.select().from(platformAdaptations).all()) {
    upsertFtsDoc(sqlite, { entityType: "adaptation", entityId: row.id, accountId: row.accountId, workspaceId: row.workspaceId, title: row.title, body: row.body });
  }
  for (const row of db.select().from(topics).all()) {
    upsertFtsDoc(sqlite, { entityType: "topic", entityId: row.id, accountId: row.accountId, workspaceId: row.workspaceId, title: row.title, body: `${row.title}\n${row.angle ?? ""}` });
  }
  for (const row of db.select().from(specs).all()) {
    upsertFtsDoc(sqlite, { entityType: "spec", entityId: row.id, accountId: row.accountId, workspaceId: row.workspaceId, title: `${row.kind} v${row.version}`, body: row.body });
  }
}
