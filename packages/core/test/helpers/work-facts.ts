import type { Db } from "@ws/db";
import { contentProjects, contentWorks, platformAdaptations, workPublications } from "@ws/db";
import { createProject, createWork, finalizeWork, saveWorkDraft, upsertPlatformRule, createAdaptation, confirmAdaptation } from "../../src/index.js";

export function seedWork(db: Db, opts: { id?: string; accountId?: string; title?: string; publishedAt?: string; adaptation?: boolean } = {}) {
  const accountId = opts.accountId ?? "acct_xhs";
  const project = createProject(db, { workspaceId: "ws_default", title: opts.title ?? "测试项目" });
  const work = createWork(db, { projectId: project.id, workspaceId: "ws_default", form: "longform", title: opts.title ?? "测试作品" });
  saveWorkDraft(db, { workId: work.id, workspaceId: "ws_default", title: work.title, body: { schemaVersion: 1, markdown: "# 正文" }, expectedRevision: 0 });
  const { revisionId } = finalizeWork(db, { workId: work.id, workspaceId: "ws_default", expectedRevision: 1 });
  let adaptationId: string | undefined;
  if (opts.adaptation) {
    const rule = upsertPlatformRule(db, { platform: accountId === "acct_gzh" ? "wechat_mp" : "xhs", contentType: "test", version: "test", status: "verified" });
    const adaptation = createAdaptation(db, { workspaceId: "ws_default", workId: work.id, revisionId, ruleId: rule.id, accountId });
    confirmAdaptation(db, adaptation.adaptation.id, "ws_default");
    adaptationId = adaptation.adaptation.id;
  }
  if (opts.publishedAt) {
    db.insert(workPublications).values({ id: `wpub_${work.id}`, workspaceId: "ws_default", workId: work.id, revisionId, adaptationId: adaptationId ?? null, accountId, platform: accountId === "acct_gzh" ? "wechat_mp" : "xhs", contentType: "test", state: "published", publishedAt: opts.publishedAt, idempotencyKey: `pub:${work.id}` }).run();
  }
  return { project, work, revisionId, adaptationId };
}
