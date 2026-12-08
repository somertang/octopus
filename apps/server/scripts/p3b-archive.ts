#!/usr/bin/env node
/**
 * P3b-3 离线历史归档 / 显式桥接 / 保守回填 / 对账工具。
 * 不删除旧表，不按标题关联，不调用外部服务。
 *
 * 用法：
 *   tsx scripts/p3b-archive.ts archive   --db /path/copy.db --out report.json
 *   tsx scripts/p3b-archive.ts bridge    --db /path/copy.db --mapping mapping.json --out bridge-report.json
 *   tsx scripts/p3b-archive.ts backfill  --db /path/copy.db --mapping mapping.json --out backfill-report.json
 *   tsx scripts/p3b-archive.ts reconcile --db /path/copy.db --out reconcile-report.json
 *
 * mapping.json: [{ "legacyContentId":"...", "projectId":"...", "workId":"...", "revisionId":"...", "matchMethod":"manual", "evidence":"..." }]
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const requireDb = createRequire(path.resolve(process.cwd(), "../../packages/db/package.json"));
const Database = requireDb("better-sqlite3") as any;

type Mode = "archive" | "bridge" | "backfill" | "reconcile";
type Mapping = { legacyContentId: string; projectId?: string; workId?: string; revisionId?: string; matchMethod?: string; evidence?: string };
type Database = any;
type Report = { mode: Mode; database: string; startedAt: string; finishedAt: string; ok: boolean; counts: Record<string, number>; unresolved: unknown[]; conflicts: unknown[]; errors: string[]; missingLegacyTables?: string[]; digest?: string; comparisons?: unknown[] };

const RETIRED_TABLES = ["contents", "artifacts", "content_publications", "publish_records", "metric_snapshots", "content_metrics", "content_metric_samples", "content_campaigns", "reviews", "qc_reports", "content_variants"];
const LEGACY_TABLES = [...RETIRED_TABLES, "materials", "conversion_daily", "reference_items", "radar_items", "topic_targets", "assets", "works", "work_media"];
const args = process.argv.slice(2);
const mode = args[0] as Mode;
if (!["archive", "bridge", "backfill", "reconcile"].includes(mode)) throw new Error("模式必须为 archive / bridge / backfill / reconcile");
function arg(name: string, required = true): string | undefined {
  const i = args.indexOf(`--${name}`);
  const value = i >= 0 ? args[i + 1] : undefined;
  if (required && (!value || value.startsWith("--"))) throw new Error(`缺少 --${name}`);
  return value;
}
const dbPath = path.resolve(arg("db")!);
const outPath = path.resolve(arg("out")!);
const mappingPath = arg("mapping", false);
const repoRoot = path.resolve(process.cwd(), "../..");
const productionPath = path.join(repoRoot, "data", "app.db");
if (dbPath === productionPath && mode !== "archive" && mode !== "reconcile") {
  throw new Error("拒绝直接回填生产库；请先在隔离副本执行并对账。");
}
if (!fs.existsSync(dbPath)) throw new Error(`数据库不存在：${dbPath}`);
fs.mkdirSync(path.dirname(outPath), { recursive: true });

const report: Report = { mode, database: dbPath, startedAt: new Date().toISOString(), finishedAt: "", ok: false, counts: {}, unresolved: [], conflicts: [], errors: [] };
const count = (key: string, n = 1) => { report.counts[key] = (report.counts[key] ?? 0) + n; };
const sha = (value: unknown) => crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const id = (kind: string, legacyId: string) => `p3b_${kind}_${sha(legacyId).slice(0, 24)}`;
function tableExists(db: Database, name: string) { return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)); }
function rows(db: Database, name: string): any[] { return tableExists(db, name) ? db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all() : []; }
function save() { report.finishedAt = new Date().toISOString(); fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n"); }
function fail(error: unknown) { report.errors.push(error instanceof Error ? error.message : String(error)); report.ok = false; save(); console.error(JSON.stringify(report, null, 2)); process.exit(1); }

type ResolvedLink = { projectId: string; workId: string; revisionId?: string; matchMethod: string; evidence: string };

/** 独立对账：按旧 ID 追溯，并逐行比较指标数值、Campaign 金额与 UTM。 */
function reconcileRows(db: Database, resolved: Map<string, ResolvedLink>) {
  for (const table of ["content_publications", "publish_records", "content_metrics", "content_metric_samples", "content_campaigns"] as const) {
    let source = rows(db, table).filter((r) => resolved.has(r.content_id));
    if (table === "publish_records") {
      const covered = new Set(rows(db, "content_publications").filter((r) => resolved.has(r.content_id)).map((r) => `${r.content_id}:${r.platform}`));
      const before = source.length;
      source = source.filter((r) => !covered.has(`${r.content_id}:${r.platform}`));
      count("publishRecordsCoveredByPublications", before - source.length);
    }
    const targetTable = table === "content_publications" || table === "publish_records" ? "work_publications" : table === "content_metrics" ? "work_metric_daily" : table === "content_metric_samples" ? "work_metric_samples" : "work_campaigns";
    const sourceIds = new Set(source.map((r) => table === "publish_records" ? `publish_record:${r.id}` : r.id));
    const resolvedWorkIds = new Set(source.map((r) => resolved.get(r.content_id)!.workId));
    const targets = rows(db, targetTable).filter((r) => sourceIds.has(r.legacy_id) || (table === "content_metric_samples" && resolvedWorkIds.has(r.work_id)));
    const targetIds = new Set(targets.map((r) => r.legacy_id));
    const missing = [...sourceIds].filter((key) => {
      if (targetIds.has(key)) return false;
      if (table !== "content_metric_samples") return true;
      const sample = source.find((r) => r.id === key)!;
      const link = resolved.get(sample.content_id)!;
      return !targets.some((r) => r.work_id === link.workId && r.platform === sample.platform && r.ts === sample.ts);
    });
    if (missing.length) report.errors.push(`${table} 对账仍缺 ${missing.length} 行：${missing.slice(0, 5).join(",")}`);
    const numeric = ["views", "likes", "comments", "favorites", "shares", "clicks", "leads", "orders", "gross_amount_cents", "refund_amount_cents", "net_amount_cents"];
    for (const sourceRow of source) {
      const key = table === "publish_records" ? `publish_record:${sourceRow.id}` : sourceRow.id;
      const target = targets.find((r) => r.legacy_id === key) ?? (table === "content_metric_samples" ? targets.find((r) => r.work_id === resolved.get(sourceRow.content_id)?.workId && r.platform === sourceRow.platform && r.ts === sourceRow.ts) : undefined);
      if (!target) continue;
      for (const field of numeric) {
        if (sourceRow[field] != null && Number(sourceRow[field]) !== Number(target[field])) report.errors.push(`${table}:${sourceRow.id} ${field} 不一致：${sourceRow[field]} != ${target[field]}`);
      }
      if (table === "content_campaigns" && (sourceRow.campaign_key !== target.campaign_key || sourceRow.target_url !== target.target_url || sourceRow.tracked_url !== target.tracked_url)) report.errors.push(`${table}:${sourceRow.id} UTM/URL 不一致`);
    }
    (report.comparisons ??= []).push({ table, sourceRows: source.length, targetRows: targets.length, missing: missing.length });
    count(`reconciled:${table}`, targets.length);
  }
}

let db: Database;
try {
  db = new Database(dbPath, { readonly: mode === "archive" || mode === "reconcile" });
  db.pragma("foreign_keys = ON");
  report.missingLegacyTables = RETIRED_TABLES.filter((table) => !tableExists(db, table));
  if ((mode === "bridge" || mode === "backfill") && report.missingLegacyTables.length) {
    throw new Error(`旧表已退役，禁止 ${mode}；缺失表：${report.missingLegacyTables.join(",")}`);
  }
  const integrity = db.pragma("integrity_check", { simple: true });
  if (integrity !== "ok") throw new Error(`完整性检查失败：${integrity}`);
  if (mode === "archive" || mode === "reconcile") {
    const snapshot: Record<string, unknown> = {};
    for (const table of LEGACY_TABLES) {
      const data = rows(db, table);
      snapshot[table] = data;
      count(`source:${table}`, data.length);
    }
    report.digest = sha(snapshot);
    if (mode === "archive") {
      const archivePath = outPath.replace(/\.json$/i, "") + ".snapshot.json";
      fs.writeFileSync(archivePath, JSON.stringify({ version: 1, createdAt: report.startedAt, source: dbPath, digest: report.digest, tables: snapshot }, null, 2) + "\n");
      count("archiveFiles", 1);
    }
    if (mode === "reconcile") {
      const resolved = new Map<string, ResolvedLink>();
      const grouped = new Map<string, any[]>();
      for (const link of rows(db, "legacy_content_links")) {
        if (!link.legacy_content_id || link.match_method === "unresolved" || !link.work_id) continue;
        const list = grouped.get(link.legacy_content_id) ?? []; list.push(link); grouped.set(link.legacy_content_id, list);
      }
      for (const [legacyId, links] of grouped) {
        if (links.length !== 1) { report.unresolved.push({ legacyContentId: legacyId, reason: "multiple_links" }); continue; }
        const link = links[0];
        const work = db.prepare("SELECT * FROM content_works WHERE id=?").get(link.work_id);
        const project = work ? db.prepare("SELECT * FROM content_projects WHERE id=?").get(work.project_id) : null;
        const revisions = work ? db.prepare("SELECT * FROM content_work_revisions WHERE work_id=?").all(work.id) : [];
        if (!work || !project || (link.project_id && link.project_id !== project.id) || revisions.length !== 1) { report.unresolved.push({ legacyContentId: legacyId, reason: "invalid_or_ambiguous_link" }); continue; }
        resolved.set(legacyId, { projectId: project.id, workId: work.id, revisionId: revisions[0].id, matchMethod: link.match_method, evidence: link.evidence });
      }
      for (const row of rows(db, "contents")) if (!resolved.has(row.id)) { report.unresolved.push({ legacyContentId: row.id, reason: "no_reliable_bridge" }); count("unresolvedContents"); }
      if (report.missingLegacyTables!.length) report.errors.push(`旧表已退役，无法证明历史对账完整；缺失表：${report.missingLegacyTables!.join(",")}`);
      reconcileRows(db, resolved);
      const resolvedWorkIds = new Set([...resolved.values()].map((r) => r.workId));
      const sourceMetricRows = rows(db, "content_metrics").filter((r) => resolved.has(r.content_id));
      const targetMetricRows = rows(db, "work_metric_daily").filter((r) => resolvedWorkIds.has(r.work_id));
      const sourceCampaignRows = rows(db, "content_campaigns").filter((r) => resolved.has(r.content_id));
      const targetCampaignRows = rows(db, "work_campaigns").filter((r) => resolvedWorkIds.has(r.work_id));
      const sum = (list: any[], field: string) => list.reduce((total, row) => total + Number(row[field] ?? 0), 0);
      const totals = {
        metricRows: { source: sourceMetricRows.length, target: targetMetricRows.length },
        views: { source: sum(sourceMetricRows, "views"), target: sum(targetMetricRows, "views") },
        interactions: { source: sum(sourceMetricRows, "likes") + sum(sourceMetricRows, "comments") + sum(sourceMetricRows, "favorites") + sum(sourceMetricRows, "shares"), target: sum(targetMetricRows, "likes") + sum(targetMetricRows, "comments") + sum(targetMetricRows, "favorites") + sum(targetMetricRows, "shares") },
        campaignRows: { source: sourceCampaignRows.length, target: targetCampaignRows.length },
        grossAmountCents: { source: sum(sourceCampaignRows, "gross_amount_cents"), target: sum(targetCampaignRows, "gross_amount_cents") },
        refundAmountCents: { source: sum(sourceCampaignRows, "refund_amount_cents"), target: sum(targetCampaignRows, "refund_amount_cents") },
        netAmountCents: { source: sum(sourceCampaignRows, "net_amount_cents"), target: sum(targetCampaignRows, "net_amount_cents") },
      };
      (report as any).totals = totals;
      for (const [field, values] of Object.entries(totals)) {
        if (typeof values === "object" && values.source !== values.target) report.errors.push(`汇总对账不一致 ${field}: ${values.source} != ${values.target}`);
      }
    }
    report.ok = report.errors.length === 0; save(); console.log(JSON.stringify(report, null, 2)); db.close();
    if (!report.ok) process.exit(1);
  } else {
    const mapping: Mapping[] = mappingPath ? JSON.parse(fs.readFileSync(mappingPath, "utf8")) : [];
    if (!Array.isArray(mapping)) throw new Error("mapping.json 必须是数组");
    const linkById = new Map<string, Mapping>();
    for (const item of mapping) {
      if (!item?.legacyContentId || !(item.workId || item.projectId)) throw new Error("mapping 项缺少 legacyContentId 或 workId/projectId");
      if (!["manual", "explicit", "external_id", "reference_link"].includes(item.matchMethod ?? "manual")) throw new Error(`禁止的桥接方式：${item.matchMethod}`);
      if (linkById.has(item.legacyContentId)) throw new Error(`mapping 中 legacyContentId 重复：${item.legacyContentId}`);
      linkById.set(item.legacyContentId, item);
    }
    const links = rows(db, "legacy_content_links");
    const validLinks = new Map<string, any>();
    for (const row of links) {
      if (!row.legacy_content_id || row.match_method === "unresolved" || !row.work_id) continue;
      if (validLinks.has(row.legacy_content_id)) {
        report.unresolved.push({ legacyContentId: row.legacy_content_id, reason: "multiple_links" }); continue;
      }
      validLinks.set(row.legacy_content_id, row);
      linkById.set(row.legacy_content_id, { legacyContentId: row.legacy_content_id, projectId: row.project_id ?? undefined, workId: row.work_id, revisionId: undefined, matchMethod: row.match_method, evidence: row.evidence });
    }
    // 自动桥接只接受新旧关联同时存在且互相指向的记录。
    for (const table of ["reference_items", "radar_items"]) {
      for (const row of rows(db, table)) {
        const legacyId = table === "reference_items" ? row.launched_content_id : row.content_id;
        const projectId = table === "reference_items" ? row.launched_project_id : row.project_id;
        if (!legacyId || !projectId || validLinks.has(legacyId)) continue;
        const legacyContent = db.prepare("SELECT account_id FROM contents WHERE id=?").get(legacyId);
        const works = db.prepare("SELECT id, project_id, workspace_id FROM content_works WHERE project_id=?").all(projectId);
        if (legacyContent && works.length === 1) {
          const legacyAccount = db.prepare("SELECT workspace_id FROM accounts WHERE id=?").get(legacyContent.account_id);
          if (legacyAccount && legacyAccount.workspace_id !== works[0].workspace_id) {
            report.unresolved.push({ legacyContentId: legacyId, reason: "auto_link_workspace_mismatch", source: table }); continue;
          }
        }
        if (works.length !== 1) { report.unresolved.push({ legacyContentId: legacyId, reason: "project_work_not_unique", source: table }); continue; }
        const item: Mapping = { legacyContentId: legacyId, projectId, workId: works[0].id, matchMethod: "reference_link", evidence: `${table}:${row.id}` };
        linkById.set(legacyId, item);
        if (mode === "bridge") {
          db.prepare("INSERT INTO legacy_content_links (id,legacy_content_id,project_id,work_id,match_method,evidence) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING")
            .run(id("link", legacyId), legacyId, projectId, works[0].id, "reference_link", item.evidence!);
          count("autoLinks");
        }
      }
    }
    const resolved = new Map<string, { projectId: string; workId: string; revisionId?: string; matchMethod: string; evidence: string }>();
    for (const [legacyId, item] of linkById) {
      const content = db.prepare("SELECT * FROM contents WHERE id=?").get(legacyId);
      if (!content) { report.unresolved.push({ legacyContentId: legacyId, reason: "legacy_content_missing" }); continue; }
      const workRows = item.workId ? db.prepare("SELECT * FROM content_works WHERE id=?").all(item.workId) : db.prepare("SELECT * FROM content_works WHERE project_id=?").all(item.projectId!);
      if (workRows.length !== 1) { report.unresolved.push({ legacyContentId: legacyId, reason: "work_not_unique" }); continue; }
      const work = workRows[0];
      const project = db.prepare("SELECT * FROM content_projects WHERE id=?").get(work.project_id);
      if (!project || (item.projectId && item.projectId !== work.project_id)) { report.unresolved.push({ legacyContentId: legacyId, reason: "project_mismatch" }); continue; }
      const revisions = db.prepare("SELECT * FROM content_work_revisions WHERE work_id=? ORDER BY revision_no").all(work.id);
      const revision = item.revisionId ? revisions.find((r) => r.id === item.revisionId) : revisions.length === 1 ? revisions[0] : undefined;
      if (!revision && mode === "backfill") { report.unresolved.push({ legacyContentId: legacyId, reason: "revision_not_unique", revisionIds: revisions.map((r) => r.id) }); continue; }
      const entry = { projectId: project.id, workId: work.id, revisionId: revision?.id, matchMethod: item.matchMethod ?? "manual", evidence: item.evidence ?? "mapping.json" };
      resolved.set(legacyId, entry); count("resolved");
      if (mode === "bridge") {
        db.prepare("INSERT INTO legacy_content_links (id,legacy_content_id,project_id,work_id,match_method,evidence) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id,work_id=excluded.work_id,match_method=excluded.match_method,evidence=excluded.evidence")
          .run(id("link", legacyId), legacyId, project.id, work.id, entry.matchMethod, entry.evidence);
        count("links");
      }
    }
    for (const row of rows(db, "contents")) if (!resolved.has(row.id)) { report.unresolved.push({ legacyContentId: row.id, reason: "no_reliable_bridge" }); count("unresolvedContents"); }

    if (mode === "backfill") {
      db.transaction(() => {
        for (const [legacyId, link] of resolved) {
          const content = db.prepare("SELECT * FROM contents WHERE id=?").get(legacyId);
          const work = db.prepare("SELECT * FROM content_works WHERE id=?").get(link.workId);
          const revision = db.prepare("SELECT * FROM content_work_revisions WHERE id=?").get(link.revisionId!);
          const account = db.prepare("SELECT * FROM accounts WHERE id=?").get(content.account_id);
          if (!account || account.workspace_id !== work.workspace_id) { report.conflicts.push({ legacyContentId: legacyId, reason: "account_workspace_mismatch" }); continue; }
          const pubs = db.prepare("SELECT * FROM content_publications WHERE content_id=? ORDER BY platform,created_at").all(legacyId);
          const pubByPlatform = new Map<string, any>();
          for (const pub of pubs) {
            if (pubByPlatform.has(pub.platform)) { report.unresolved.push({ legacyContentId: legacyId, publicationId: pub.id, reason: "multiple_legacy_publications_same_platform" }); continue; }
            pubByPlatform.set(pub.platform, pub);
          }
          for (const record of db.prepare("SELECT * FROM publish_records WHERE content_id=?").all(legacyId)) {
            if (pubByPlatform.has(record.platform)) continue;
            pubByPlatform.set(record.platform, { ...record, id: `publish_record:${record.id}`, state: "published", content_type: "legacy", platform_media_id: null, snapshot_json: null, screenshot_path: null, detail: "由 publish_records 保守回填" });
          }
          for (const pub of pubByPlatform.values()) {
            if (account.platform !== pub.platform) { report.conflicts.push({ legacyContentId: legacyId, publicationId: pub.id, reason: "platform_mismatch" }); continue; }
            const publicationId = id("pub", pub.id);
            db.prepare(`INSERT INTO work_publications (id,workspace_id,work_id,revision_id,account_id,platform,content_type,state,planned_at,published_at,published_title,url,platform_media_id,snapshot_json,screenshot_path,detail,idempotency_key,legacy_id,legacy_source,created_at,updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
              .run(publicationId, work.workspace_id, work.id, revision.id, account.id, pub.platform, pub.content_type ?? "legacy", pub.state, pub.planned_at, pub.published_at, pub.published_title, pub.url, pub.platform_media_id, pub.snapshot_json ?? "{}", pub.screenshot_path, pub.detail, `legacy:${pub.id}`, pub.id, String(pub.id).startsWith("publish_record:") ? "publish_records" : "content_publications", pub.created_at, pub.updated_at);
            count("publications");
            db.prepare("INSERT INTO work_publication_events (id,publication_id,to_state,event_type,detail,payload_json,created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING")
              .run(id("pev", pub.id), publicationId, pub.state, "legacy_import", "P3b-3 历史发布回填", JSON.stringify({ legacyContentId: legacyId, legacyPublicationId: pub.id }), pub.created_at);
            count("publicationEvents");
          }
          const publicationFor = (platform: string) => { const old = pubByPlatform.get(platform); return old ? id("pub", old.id) : null; };
          for (const metric of db.prepare("SELECT * FROM content_metrics WHERE content_id=?").all(legacyId)) {
            const publicationId = publicationFor(metric.platform);
            const scopeKey = publicationId ? `publication:${publicationId}` : `work:${work.id}`;
            db.prepare(`INSERT INTO work_metric_daily (id,workspace_id,work_id,publication_id,account_id,platform,scope_key,day,views,likes,comments,favorites,shares,extra,source,collected_at,legacy_id,legacy_source,created_at,updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
              .run(id("wmd", metric.id), work.workspace_id, work.id, publicationId, metric.account_id, metric.platform, scopeKey, metric.day, metric.views, metric.likes, metric.comments, metric.favorites, metric.shares, metric.extra, metric.source, metric.collected_at, metric.id, "content_metrics", metric.created_at, metric.updated_at);
            count("metricDaily");
          }
          for (const sample of db.prepare("SELECT * FROM content_metric_samples WHERE content_id=?").all(legacyId)) {
            const publicationId = publicationFor(sample.platform);
            const scopeKey = publicationId ? `publication:${publicationId}` : `work:${work.id}`;
            db.prepare(`INSERT INTO work_metric_samples (id,workspace_id,work_id,publication_id,account_id,platform,scope_key,ts,views,likes,comments,favorites,shares,created_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
              .run(id("wms", sample.id), work.workspace_id, work.id, publicationId, content.account_id, sample.platform, scopeKey, sample.ts, sample.views, sample.likes, sample.comments, sample.favorites, sample.shares, sample.created_at);
            count("metricSamples");
          }
          for (const campaign of db.prepare("SELECT * FROM content_campaigns WHERE content_id=?").all(legacyId)) {
            const conflict = db.prepare("SELECT work_id FROM work_campaigns WHERE campaign_key=?").get(campaign.campaign_key);
            if (conflict && conflict.work_id !== work.id) { report.conflicts.push({ legacyContentId: legacyId, campaignId: campaign.id, reason: "campaign_key_conflict", existingWorkId: conflict.work_id }); continue; }
            db.prepare(`INSERT INTO work_campaigns (id,workspace_id,work_id,account_id,platform,campaign_key,target_url,tracked_url,shop_name,clicks,leads,orders,gross_amount_cents,refund_amount_cents,net_amount_cents,source,legacy_id,legacy_source,created_at,updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
              .run(id("wcamp", campaign.id), work.workspace_id, work.id, campaign.account_id, campaign.platform ?? account.platform, campaign.campaign_key, campaign.target_url, campaign.tracked_url, campaign.shop_name, campaign.clicks, campaign.leads, campaign.orders, campaign.gross_amount_cents, campaign.refund_amount_cents, campaign.net_amount_cents, campaign.source, campaign.id, "content_campaigns", campaign.created_at, campaign.updated_at);
            count("campaigns");
          }
        }
      })();
      // 回填后即时对账。
      reconcileRows(db, resolved);
      const resolvedWorkIds = new Set([...resolved.values()].map((r) => r.workId));
      const sourceMetricRows = rows(db, "content_metrics").filter((r) => resolved.has(r.content_id));
      const targetMetricRows = rows(db, "work_metric_daily").filter((r) => resolvedWorkIds.has(r.work_id));
      const sourceCampaignRows = rows(db, "content_campaigns").filter((r) => resolved.has(r.content_id));
      const targetCampaignRows = rows(db, "work_campaigns").filter((r) => resolvedWorkIds.has(r.work_id));
      const sum = (list: any[], field: string) => list.reduce((total, row) => total + Number(row[field] ?? 0), 0);
      const totals = {
        metricRows: { source: sourceMetricRows.length, target: targetMetricRows.length },
        views: { source: sum(sourceMetricRows, "views"), target: sum(targetMetricRows, "views") },
        interactions: { source: sum(sourceMetricRows, "likes") + sum(sourceMetricRows, "comments") + sum(sourceMetricRows, "favorites") + sum(sourceMetricRows, "shares"), target: sum(targetMetricRows, "likes") + sum(targetMetricRows, "comments") + sum(targetMetricRows, "favorites") + sum(targetMetricRows, "shares") },
        campaignRows: { source: sourceCampaignRows.length, target: targetCampaignRows.length },
        grossAmountCents: { source: sum(sourceCampaignRows, "gross_amount_cents"), target: sum(targetCampaignRows, "gross_amount_cents") },
        refundAmountCents: { source: sum(sourceCampaignRows, "refund_amount_cents"), target: sum(targetCampaignRows, "refund_amount_cents") },
        netAmountCents: { source: sum(sourceCampaignRows, "net_amount_cents"), target: sum(targetCampaignRows, "net_amount_cents") },
      };
      (report as any).totals = totals;
      for (const [field, values] of Object.entries(totals)) {
        if (typeof values === "object" && values.source !== values.target) report.errors.push(`汇总对账不一致 ${field}: ${values.source} != ${values.target}`);
      }
    }
    report.ok = report.errors.length === 0;
    save(); console.log(JSON.stringify(report, null, 2)); db.close();
    if (!report.ok) process.exit(1);
  }
} catch (error) { fail(error); }
