import type { Db } from "@ws/db";
import { radarItems } from "@ws/db";
import { tool } from "ai";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { analyzeRadarItem, listRadarItems } from "../radar/index.js";

/**
 * 热点广场的 Agent 工具（混合式方案的「判断题」那一半）。
 *
 * 设计边界（刻意收窄）：
 *   - 只读：两个工具都不写库、不推进阶段、不需要人工审批；
 *   - 事实不由模型复述：平台/排名/采集时间/撞题结论一律由 `analyzeRadarItem`
 *     直接读库返回，模型只负责基于这些事实给出创作角度建议；
 *   - 落库路径不变：采纳角度只回填到前端抽屉的展示层，立项/送池仍走原来的
 *     `POST /api/radar/items/:id/launch` 与 `.../send`。
 */

/** 与 TopicAnalysisDrawer 的 DIRECTION_TEMPLATES 保持同一口径 */
const DIRECTION_IDS = ["civilian", "empathy", "rational"] as const;

export function createRadarTopicTools(db: Db, radarItemId: string) {
  const get_radar_item_context = tool({
    description:
      "读取当前热点条目的可核验事实：来源平台、排名、采集时间、原文链接、同事件的其他来源、已写过的相近选题（撞题检查）、已有 AI 评分与切入角度。只读，不写库。",
    inputSchema: z.object({}),
    execute: async () => {
      const analysis = analyzeRadarItem(db, radarItemId);
      if (!analysis) return { ok: false, error: "热点条目不存在或已被清理" };
      const row = db
        .select()
        .from(radarItems)
        .where(eq(radarItems.id, radarItemId))
        .get();
      return {
        ok: true,
        /** 这些字段请直接引用，不要改写、不要补充推测值 */
        verifiable: {
          title: row?.title ?? null,
          sourceName: analysis.source.name,
          rank: analysis.source.rank,
          fetchedAt: analysis.source.fetchedAt,
          url: analysis.source.url,
          heat: analysis.source.heat,
          mergedSources: analysis.source.mergedSources,
          /** 撞题检查：这些是库里真实存在的相近选题 */
          duplicates: analysis.duplicates,
          /** 已存在则直接沿用，不要重新发明 */
          existingAngles: analysis.angles,
          existingScore: analysis.score,
          existingScoreReason: analysis.scoreReason,
          summary: row?.summary ?? null,
          excerpt: row?.excerpt ?? null,
        },
        note: "采集时间为榜单同步批次时间，不代表原文发布时间；不得编造排名、时间或撞题结论。",
      };
    },
  });

  const suggest_topic_angles = tool({
    description:
      "基于 get_radar_item_context 返回的真实事实，给出 3 条可选创作角度，每个方向一条。只返回建议，不写库、不立项、不送池。",
    inputSchema: z.object({
      angles: z
        .array(
          z.object({
            direction: z.enum(DIRECTION_IDS).describe("civilian=普通人视角，empathy=情感共鸣，rational=理性观察"),
            angle: z.string().min(4).describe("一句话切入角度，具体到可下笔，不要空话"),
            why: z.string().min(4).describe("为什么这个角度适合该账号与该热点"),
          }),
        )
        .length(3)
        .describe("三个方向各一条"),
    }),
    // 纯建议、不落库，所以不打断用户去做审批
    needsApproval: false,
    execute: async ({ angles }) => ({
      ok: true,
      radarItemId,
      angles,
      note: "已生成角度建议。用户可在分析抽屉里一键采纳；立项与送池仍由用户自己点按钮完成。",
    }),
  });

  return { get_radar_item_context, suggest_topic_angles };
}

export type RadarTopicTools = ReturnType<typeof createRadarTopicTools>;

/**
 * 热点广场「浏览态」的只读工具。
 *
 * 背景：用户在热点广场问小助手「帮我从热榜挑选题」时，Agent 之前拿不到任何
 * 热榜数据源，只能回答「我看不到实时热榜」——而热榜就在同一屏上。
 * 这个工具把当前账号的热门条目如实读出来，让助手真能挑题。
 *
 * 边界：只读，不写库、不立项、不送池；只返回库里的真实条目，不编造。
 */
export function createRadarBrowseTools(db: Db, accountKey: string) {
  const list_radar_items = tool({
    description:
      "读取当前账号的热点榜单条目：标题、来源平台、排名、热度、AI 评分、原文链接。只读，不写库、不立项、不送选题池。回答「从热榜挑题」类问题时必须先调用它，不要凭空说看不到热榜。",
    inputSchema: z.object({
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("要读取的条数，默认 20"),
    }),
    needsApproval: false,
    execute: async ({ limit }) => {
      const n = limit ?? 20;
      const { items, threshold } = listRadarItems(db, {
        accountKey,
        limit: n,
        includeBelowThreshold: true,
      });
      if (items.length === 0) {
        return {
          ok: true,
          count: 0,
          items: [],
          note: "当前账号还没有抓取过热点。告诉用户去「热点广场」点一次「立即抓取」，约 40 秒就能抓完 21 个平台的今日热榜。",
        };
      }
      return {
        ok: true,
        count: items.length,
        threshold,
        /** 这些是库里真实存在的条目，请直接引用标题与来源，不要改写 */
        items: items.map((it) => ({
          title: it.title,
          sourceName: it.sourceName,
          rank: it.rank ?? null,
          heat: it.heat ?? null,
          /** AI 评分为 null 表示还没评估过 */
          score: it.score ?? null,
          url: it.url ?? null,
          summary: it.summary ?? null,
        })),
        note: "评分低于及格线的条目不推荐；若用户要全量可再调大 limit。",
      };
    },
  });

  return { list_radar_items };
}

export type RadarBrowseTools = ReturnType<typeof createRadarBrowseTools>;
