import { describe, expect, it } from "vitest";
import { agentRuns, runMigrations } from "@ws/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getAgentRunStats,
  pruneAgentRuns,
  recordAgentRun,
} from "../src/llm/record.js";

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-agentrun-test-"));
  const { db } = runMigrations(path.join(dir, "app.db"));
  return { db };
}

describe("agent_runs 消耗记录与聚合", () => {
  it("写入 → 按能力/时间聚合 → 清理旧记录", () => {
    const { db } = makeDb();

    // 3 条今天的记录：两条有费用，一条费用未知
    recordAgentRun(db, {
      agent: "rewrite",
      stage: "draft",
      status: "done",
      modelId: "m1",
      inputTokens: 100,
      outputTokens: 200,
      costUsd: 0.0015,
      title: "改写 EP01",
    });
    recordAgentRun(db, {
      agent: "radar",
      stage: "score",
      status: "done",
      modelId: "m2",
      inputTokens: 500,
      outputTokens: 300,
      costUsd: null, // 无单价表 → 未知
    });
    recordAgentRun(db, {
      agent: "image",
      stage: "page-image",
      status: "done",
      modelId: "m3",
      costUsd: 0.02,
    });

    // 手动插入一条 100 天前的旧记录，验证 prune
    db.insert(agentRuns)
      .values({
        id: "run_old",
        agent: "hello",
        stage: "chat",
        status: "done",
        model: "m0",
        messages: "[]",
        usage: "{}",
        cost: 0,
        createdAt: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString(),
      })
      .run();

    const stats = getAgentRunStats(db);
    expect(stats.all.runs).toBe(4);
    expect(stats.today.runs).toBe(3); // 100 天前的不算今天
    expect(stats.last7d.runs).toBe(3);

    // token 聚合
    expect(stats.all.inputTokens).toBe(600);
    expect(stats.all.outputTokens).toBe(500);

    // 费用：rewrite 0.0015 + image 0.02 = 0.0215；radar 未知不计入
    expect(stats.all.costKnownRuns).toBe(2);
    expect(stats.all.costUsd).toBeCloseTo(0.0215, 5);

    // 按能力分组
    expect(stats.byAgent.length).toBe(4);
    const rewrite = stats.byAgent.find((r) => r.agent === "rewrite");
    expect(rewrite?.runs).toBe(1);
    expect(rewrite?.costKnownRuns).toBe(1);
    const radar = stats.byAgent.find((r) => r.agent === "radar");
    expect(radar?.costKnownRuns).toBe(0);
    expect(radar?.inputTokens).toBe(500);

    // 最近明细：4 条（旧记录也在），按 createdAt 倒序，最新在前
    expect(stats.recent.length).toBe(4);

    // 清理 90 天前 → 只删旧记录
    const pruned = pruneAgentRuns(db, 90);
    expect(pruned).toBe(1);
    expect(getAgentRunStats(db).all.runs).toBe(3);
  });
});
