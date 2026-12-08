import { describe, expect, it } from "vitest";
import { accounts, runMigrations } from "@ws/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTopic } from "../src/kernel/topics.js";

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-trace-test-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
  db.insert(accounts)
    .values({ id: "acct_xhs", slug: "xhs", name: "省钱先避坑", platform: "xhs" })
    .onConflictDoNothing()
    .run();
  return { db, sqlite };
}

describe("C② 爆款拆解可追溯字段落库", () => {
  it("score / source_evidence / method 写入 topics.score", () => {
    const { db } = makeDb();
    const topic = createTopic(db, {
      account: "xhs",
      title: "羽绒服怎么买才不亏",
      angle: "价格对比",
      score: 8,
      sourceEvidence: "原文第 2 段提到 399 元卖断货",
      method: "reference_decompose",
    });

    const parsed = JSON.parse(topic.score) as Record<string, unknown>;
    expect(parsed.total).toBe(8);
    expect(parsed.source_evidence).toBe("原文第 2 段提到 399 元卖断货");
    expect(parsed.method).toBe("reference_decompose");
  });

  it("不传追溯字段时保持默认 {}", () => {
    const { db } = makeDb();
    const topic = createTopic(db, { account: "xhs", title: "手动选题" });
    expect(topic.score).toBe("{}");
  });

  it("空白的 source_evidence 不落空串", () => {
    const { db } = makeDb();
    const topic = createTopic(db, {
      account: "xhs",
      title: "空白依据",
      sourceEvidence: "   ",
    });
    const parsed = JSON.parse(topic.score) as Record<string, unknown>;
    expect(parsed.source_evidence).toBeUndefined();
  });
});
