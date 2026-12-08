/** P3b 新事实模型 HTTP 接口：发布实例、指标与 Campaign。 */
import type { Db, Sqlite } from "@ws/db";
import type { Hono } from "hono";
import { z } from "zod";
import {
  createPublication,
  getWorkPublication,
  getWorkMetrics,
  listWorkPublications,
  listWorkCampaigns,
  recordWorkMetric,
  recordWorkMetricSample,
  transitionPublication,
  upsertWorkCampaign,
  WorkFactsError,
  PUBLICATION_STATES,
  type PublicationState,
} from "@ws/core";

const Workspace = z.string().min(1).max(64);
const Id = z.string().min(1).max(128);
const MetricFields = {
  views: z.number().int().nullable().optional(),
  likes: z.number().int().nullable().optional(),
  comments: z.number().int().nullable().optional(),
  favorites: z.number().int().nullable().optional(),
  shares: z.number().int().nullable().optional(),
};

function workspaceOf(c: { req: { query: (key: string) => string | undefined }; reqJson?: unknown }) {
  return c.req.query("workspace") ?? "ws_default";
}

export function mountWorkFactRoutes(app: Hono, db: Db, _sqlite: Sqlite) {
  const guard = (fn: () => Response) => {
    try { return fn(); } catch (err) {
      if (err instanceof WorkFactsError) {
        const status = err.code === "not_found" ? 404 : err.code === "forbidden" ? 403 : err.code === "conflict" ? 409 : 400;
        return Response.json({ error: err.message, code: err.code }, { status });
      }
      return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
    }
  };
  const body = async (c: { req: { json: () => Promise<unknown> } }) => await c.req.json();
  const space = (c: { req: { query: (key: string) => string | undefined } }) => Workspace.parse(c.req.query("workspace") ?? "ws_default");
  const resolveSpace = (c: { req: { query: (key: string) => string | undefined } }, input: { workspaceId?: string }) => {
    const fromQuery = space(c);
    if (input.workspaceId && input.workspaceId !== fromQuery) throw new WorkFactsError("forbidden", "请求体与 URL 的工作空间不一致。");
    return fromQuery;
  };

  app.get("/api/publications", (c) => guard(() => Response.json({ publications: listWorkPublications(db, space(c), c.req.query("workId") ?? undefined) })));
  app.post("/api/publications", async (c) => {
    const raw = await body(c);
    return guard(() => {
      const input = z.object({
        workspaceId: Workspace.optional(), workId: Id, revisionId: Id, adaptationId: Id.nullable().optional(),
        accountId: Id, platform: z.string().min(1), contentType: z.string().min(1), plannedAt: z.string().nullable().optional(), idempotencyKey: z.string().optional(),
      }).parse(raw);
      return Response.json(createPublication(db, { ...input, workspaceId: resolveSpace(c, input) }));
    });
  });

  app.get("/api/publications/:id", (c) => guard(() => Response.json(getWorkPublication(db, c.req.param("id"), space(c)))));

  app.post("/api/publications/:id/transition", async (c) => {
    const raw = await body(c);
    return guard(() => {
      const input = z.object({
        toState: z.enum(PUBLICATION_STATES as unknown as [PublicationState, ...PublicationState[]]), force: z.boolean().optional(),
        detail: z.string().optional(), url: z.string().optional(), externalId: z.string().optional(),
        publishedTitle: z.string().optional(), publishedAt: z.string().nullable().optional(),
      }).parse(raw);
      return Response.json(transitionPublication(db, { id: c.req.param("id"), workspaceId: space(c), ...input }));
    });
  });

  app.get("/api/works/:workId/metrics", (c) => guard(() => Response.json(getWorkMetrics(db, space(c), c.req.param("workId")))));
  app.post("/api/works/:workId/metrics", async (c) => {
    const raw = await body(c);
    return guard(() => {
      const input = z.object({
        workspaceId: Workspace.optional(), platform: z.string().min(1), accountId: Id.nullable().optional(),
        publicationId: Id.nullable().optional(), adaptationId: Id.nullable().optional(), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        collectedAt: z.string().optional(), source: z.string().optional(), extra: z.record(z.string(), z.unknown()).optional(), ...MetricFields,
      }).parse(raw);
      return Response.json({ metric: recordWorkMetric(db, { ...input, workspaceId: resolveSpace(c, input), workId: c.req.param("workId") }) });
    });
  });
  app.post("/api/works/:workId/metric-samples", async (c) => {
    const raw = await body(c);
    return guard(() => {
      const input = z.object({
        workspaceId: Workspace.optional(), platform: z.string().min(1), accountId: Id.nullable().optional(),
        publicationId: Id.nullable().optional(), adaptationId: Id.nullable().optional(), ts: z.string().min(1), ...MetricFields,
      }).parse(raw);
      return Response.json({ sample: recordWorkMetricSample(db, { ...input, workspaceId: resolveSpace(c, input), workId: c.req.param("workId") }) });
    });
  });

  app.get("/api/works/:workId/campaigns", (c) => guard(() => Response.json({ campaigns: listWorkCampaigns(db, space(c), c.req.param("workId")) })));
  app.post("/api/works/:workId/campaigns", async (c) => {
    const raw = await body(c);
    return guard(() => {
      const input = z.object({
        workspaceId: Workspace.optional(), accountId: Id, platform: z.string().min(1), campaignKey: z.string().min(1),
        targetUrl: z.string().url(), trackedUrl: z.string().url(), shopName: z.string().nullable().optional(), source: z.string().optional(),
        clicks: z.number().int().nonnegative().optional(), leads: z.number().int().nonnegative().optional(), orders: z.number().int().nonnegative().optional(),
        grossAmountCents: z.number().int().nonnegative().optional(), refundAmountCents: z.number().int().nonnegative().optional(),
      }).parse(raw);
      return Response.json({ campaign: upsertWorkCampaign(db, { ...input, workspaceId: resolveSpace(c, input), workId: c.req.param("workId") }) });
    });
  });
}
