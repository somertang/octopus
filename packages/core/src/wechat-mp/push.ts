import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assets, contentProjects, contentWorks, platformAdaptations, workPublications, type Db } from "@ws/db";
import { and, asc, desc, eq } from "drizzle-orm";
import { acquireLease, releaseLease } from "../infra/task-lease.js";
import { markdownToHtml } from "../projects.js";
import { transitionPublication } from "../work-facts.js";
import { resolveAccountById } from "../accounts.js";
import { workspaceIdForAccount } from "../specs.js";
import { getWechatCredentials } from "./account.js";
import {
  WechatMpError,
  addDraft,
  getAccessToken,
  updateDraft,
  uploadContentImage,
  uploadPermanentImage,
  type DraftArticle,
} from "./client.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../../../..");

export type PushDraftResult = {
  ok: true;
  platform: "wechat_mp";
  mediaId: string;
  /** created=新建草稿；updated=原地更新已有草稿 */
  action: "created" | "updated";
  title: string;
  /** 正文中被替换为微信域名的图片数 */
  uploadedImages: number;
  warnings: string[];
};

function resolveLocalAsset(src: string): string | null {
  const clean = src.trim();
  if (!clean) return null;
  if (/^https?:\/\//i.test(clean)) return null;
  if (path.isAbsolute(clean) && fs.existsSync(clean)) return clean;
  const rel = clean.replace(/^\/+/, "");
  const candidates = [path.join(REPO_ROOT, rel), path.join(REPO_ROOT, "data", rel)];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

/** 把 HTML 里的本地图片上传到微信，返回替换后的 HTML */
async function rewriteImages(
  html: string,
  accessToken: string,
): Promise<{ html: string; uploaded: number; warnings: string[] }> {
  const warnings: string[] = [];
  let uploaded = 0;
  const srcs = new Set<string>();
  const re = /<img[^>]+src="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) srcs.add(m[1]!);

  let out = html;
  for (const src of srcs) {
    if (/^https:\/\/mmbiz\.qpic\.cn\//i.test(src)) continue;
    const local = resolveLocalAsset(src);
    if (!local) {
      if (/^https?:\/\//i.test(src)) {
        warnings.push(`外链图片不会被公众号接受，已保留原地址：${src.slice(0, 80)}`);
      } else {
        warnings.push(`找不到本地图片文件，已跳过：${src.slice(0, 80)}`);
      }
      continue;
    }
    try {
      const buf = fs.readFileSync(local);
      const url = await uploadContentImage(accessToken, buf, path.basename(local));
      out = out.split(`src="${src}"`).join(`src="${url}"`);
      uploaded += 1;
    } catch (err) {
      warnings.push(`图片上传失败（${path.basename(local)}）：${(err as Error).message}`);
    }
  }
  return { html: out, uploaded, warnings };
}

function pickCover(db: Db, adaptationId: string): { path: string; warning?: string } | null {
  const adaptation = db.select().from(platformAdaptations).where(eq(platformAdaptations.id, adaptationId)).get();
  if (!adaptation) return null;
  let refs: unknown = [];
  try { refs = JSON.parse(adaptation.mediaRefs); } catch { /* ignore */ }
  const ref = Array.isArray(refs) ? refs.find((x) => typeof x === "string" && x.startsWith("asset:")) : null;
  if (typeof ref !== "string") return null;
  const match = /^asset:([a-f0-9]{64}\.(?:png|jpg|webp))$/.exec(ref);
  if (!match) return null;
  const project = db.select().from(contentProjects).where(eq(contentProjects.id, db.select().from(contentWorks).where(eq(contentWorks.id, adaptation.workId)).get()!.projectId)).get();
  if (!project) return null;
  return { path: path.join(REPO_ROOT, "data", "project-assets", project.id, match[1]!) };
}

function buildDigest(plain: string): string {
  const compact = plain.replace(/\s+/g, " ").trim();
  // 微信摘要限 64 字节；中文按 3 字节算，留足余量
  return compact.slice(0, 18);
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 把一期内容推送到公众号草稿箱。
 *
 * - 首次：draft/add，记录 media_id
 * - 再次：draft/update 原地更新，不产生副本
 * - 只创建/更新草稿，绝不调用发布接口
 */
export async function pushWechatDraft(
  db: Db,
  adaptationId: string,
  opts: { accountId?: string } = {},
): Promise<PushDraftResult> {
  const adaptation = db.select().from(platformAdaptations).where(eq(platformAdaptations.id, adaptationId)).get();
  if (!adaptation) throw new Error(`找不到适配稿：${adaptationId}`);
  if (adaptation.status !== "confirmed") throw new Error("只有已确认的适配稿可以推送公众号草稿");
  const work = db.select().from(contentWorks).where(eq(contentWorks.id, adaptation.workId)).get();
  if (!work) throw new Error("找不到适配稿所属作品");
  const accountId = opts.accountId ?? adaptation.accountId;
  if (!accountId || accountId !== adaptation.accountId) throw new Error("只能推送到适配稿选择的公众号账号");
  const acct = resolveAccountById(db, accountId);
  if (!acct || acct.platform !== "wechat_mp" || workspaceIdForAccount(db, accountId) !== adaptation.workspaceId) throw new Error("该适配稿不属于当前空间的公众号账号");
  const creds = getWechatCredentials(db, accountId);
  if (!creds) throw new Error("还没有配置公众号 AppID / AppSecret");
  const title = adaptation.title.trim();
  const titleChars = [...title].length;
  if (titleChars > 64) throw new Error(`标题 ${titleChars} 字，超过公众号 64 字上限`);
  const leaseKey = `wechat-draft:${adaptation.id}:${accountId}`;
  const owner = `pid-${process.pid}:${crypto.randomUUID()}`;
  const lease = acquireLease(db, { taskKey: leaseKey, owner, ttlMs: 10 * 60_000 });
  if (!lease.acquired) throw new Error("该公众号草稿正在推送，请稍后重试。");
  try {
  const html = markdownToHtml(adaptation.body);
  const token = await getAccessToken(creds.appId, creds.appSecret);
  const { html: rewritten, uploaded, warnings } = await rewriteImages(html, token);
  const cover = pickCover(db, adaptation.id);
  if (!cover) throw new Error("还没有封面图：公众号草稿必须设置封面，请在适配稿中选择项目图片");
  if (cover.warning) warnings.push(cover.warning);
  const coverLocal = resolveLocalAsset(cover.path);
  if (!coverLocal) throw new Error(`封面文件不存在：${cover.path}`);
  const coverBuf = fs.readFileSync(coverLocal);
  const thumbMediaId = await uploadPermanentImage(token, coverBuf, path.basename(coverLocal));
  const article: DraftArticle = { title, digest: buildDigest(stripHtml(rewritten)), content: rewritten, thumbMediaId };
  const existingPub = db.select().from(workPublications).where(and(eq(workPublications.adaptationId, adaptation.id), eq(workPublications.accountId, accountId))).orderBy(desc(workPublications.createdAt)).get();
  const previousMediaId = existingPub?.platformMediaId ?? null;
  let mediaId: string;
  let action: "created" | "updated";
  if (previousMediaId) {
    try { await updateDraft(token, previousMediaId, article); mediaId = previousMediaId; action = "updated"; }
    catch (err) {
      if (err instanceof WechatMpError && (err.errcode === 40007 || err.errcode === 40006)) {
        mediaId = await addDraft(token, article); action = "created"; warnings.push("原草稿已被删除，已重新创建一条");
      } else throw err;
    }
  } else { mediaId = await addDraft(token, article); action = "created"; }
  let publicationId = existingPub?.id;
  if (publicationId) {
    transitionPublication(db, { id: publicationId, workspaceId: adaptation.workspaceId, toState: "awaiting_user", force: true, detail: action === "created" ? "已存入公众号草稿箱" : "已更新公众号草稿" });
    db.update(workPublications).set({ platformMediaId: mediaId, updatedAt: new Date().toISOString() }).where(eq(workPublications.id, publicationId)).run();
  } else {
    const { createPublication } = await import("../work-facts.js");
    const created = createPublication(db, { workspaceId: adaptation.workspaceId, workId: adaptation.workId, revisionId: adaptation.revisionId, adaptationId: adaptation.id, accountId, platform: "wechat_mp", contentType: adaptation.contentType, idempotencyKey: `wechat:${adaptation.id}:${accountId}` });
    publicationId = created.publication.id;
    transitionPublication(db, { id: publicationId, workspaceId: adaptation.workspaceId, toState: "awaiting_user", force: true, detail: "已存入公众号草稿箱" });
    db.update(workPublications).set({ platformMediaId: mediaId, updatedAt: new Date().toISOString() }).where(eq(workPublications.id, publicationId)).run();
  }

  return {
    ok: true,
    platform: "wechat_mp",
    mediaId,
    action,
    title,
    uploadedImages: uploaded,
    warnings,
  };
  } finally {
    releaseLease(db, leaseKey, owner);
  }
}
