import { describe, expect, it } from "vitest";
import { accounts, runMigrations } from "@ws/db";
import { seedWork } from "./helpers/work-facts.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildUtmTrackedUrl,
  getConversionOverview,
  importConversionsCsv,
  recordConversionDaily,
  upsertContentCampaign,
  writeConversionShopConfig,
} from "../src/infra/conversions.js";
import { recordContentMetric } from "../src/infra/metrics.js";

let seeded: any;
function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-m9-conv-"));
  const { db, sqlite } = runMigrations(path.join(dir, "app.db"));
  db.insert(accounts)
    .values([{ id: "acct_xhs", slug: "xhs", name: "省钱先避坑", platform: "xhs", workspaceId: "ws_default" }])
    .onConflictDoNothing()
    .run();
  const w1 = seedWork(db, { title: "洗衣液配方实测", adaptation: true });
  const w2 = seedWork(db, { title: "厨房纸巾横评", adaptation: true });
  seeded = { w1, w2 };
  return { db, sqlite, w1: seeded.w1, w2: seeded.w2 };
}

describe("M9 商业转化归因（UTM Campaign / 店铺防串库 / ROI 看板）", () => {
  it("自动生成标准 UTM 追踪链接（utm_campaign=<account>-<code>）", () => {
    const res = buildUtmTrackedUrl({
      targetUrl: "https://course.example.com/buy?id=10",
      accountSlug: "xhs",
      contentCode: "EP01",
      platform: "xhs",
    });
    expect(res.campaignKey).toBe("xhs-EP01");
    expect(res.trackedUrl).toBe(
      "https://course.example.com/buy?id=10&utm_source=xhs&utm_medium=social&utm_campaign=xhs-EP01",
    );
  });

  it("店铺名强绑定防串库校验：店铺名不匹配时拒绝写入单期与日快照", () => {
    const { db, sqlite } = makeDb();
    writeConversionShopConfig(db, "xhs", {
      expectedShopName: "省钱先避坑严选店",
      defaultLandingUrl: "https://shop.example.com/course",
    });

    expect(() =>
      upsertContentCampaign(db, {
        contentCode: seeded.w1.work.id,
        shopName: "隔壁美妆小鹅通店",
        orders: 5,
        grossYuan: 495,
      }),
    ).toThrow(/店铺身份校验失败（防串库拦截）/);

    expect(() =>
      recordConversionDaily(db, {
        accountKey: "xhs",
        day: "2026-11-28",
        shopName: "隔壁美妆小鹅通店",
        orders: 3,
        grossYuan: 297,
      }),
    ).toThrow(/店铺身份校验失败（防串库拦截）/);

    // 店铺名匹配时正常落库
    const okCamp = upsertContentCampaign(db, {
      contentCode: seeded.w1.work.id,
      shopName: "省钱先避坑严选店",
      clicks: 320,
      leads: 45,
      orders: 10,
      grossYuan: 990,
      refundYuan: 99,
    });
    expect(okCamp.netAmountCents).toBe(89100);
    sqlite.close();
  });

  it("联合 M1 曝光数据计算净收入、千次阅读净收入（RPM）、转化率与 CSV 导入", () => {
    const { db, sqlite } = makeDb();
    recordContentMetric(db, {
      contentCode: seeded.w1.work.id,
      platform: "xhs",
      accountId: "acct_xhs",
      day: "2026-11-28",
      views: 10000,
      likes: 500,
    });
    recordContentMetric(db, {
      contentCode: seeded.w2.work.id,
      platform: "xhs",
      accountId: "acct_xhs",
      day: "2026-11-28",
      views: 5000,
      likes: 200,
    });

    const csv = [
      "utm_campaign,点击,线索,订单,成交额,退款额,落地页",
      `work:${seeded.w1.work.id},400,50,10,1000,100,https://shop.example.com/ep01`,
      `work:${seeded.w2.work.id},150,20,5,500,0,https://shop.example.com/ep02`,
    ].join("\n");

    const imp = importConversionsCsv(db, { csv });
    expect(imp.imported).toBe(2);
    expect(imp.failed).toHaveLength(0);

    const overview = getConversionOverview(db, { accountKey: "xhs" });
    expect(overview.summary.totalOrders).toBe(15);
    expect(overview.summary.grossYuan).toBe(1500);
    expect(overview.summary.refundYuan).toBe(100);
    expect(overview.summary.netYuan).toBe(1400);
    // 总阅读 15000，净收入 1400 元 => RPM = (1400 / 15000) * 1000 = 93.33 元
    expect(overview.summary.rpmYuan).toBe(93.33);
    expect(overview.campaigns[0]?.code).toBe(seeded.w1.work.id);
    expect(overview.campaigns[0]?.rpmYuan).toBe(90);
    sqlite.close();
  });
});
