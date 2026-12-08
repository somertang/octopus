import type { Db } from "@ws/db";
import {
  listAccounts,
  readAppSettings,
  routeFromCatalog,
  runRadar,
} from "@ws/core";

/**
 * 热点雷达定时采集（03 §10.2 默认频率：热榜每 2 小时、RSS 每天 08:00）。
 *
 * 不引入 cron 依赖：用一个最小调度器，
 * - 启动后先算「下一次整点间隔」再跑，避免服务刚启动就抓；
 * - 只在 RADAR_SCHEDULE=1 时启用，默认关闭，不影响日常开发；
 * - 每个账号按自己的开关和门槛决定是否跑。
 */

const DEFAULT_INTERVAL_HOURS = 2;

function logs(...args: unknown[]) {
  console.log("[radar-scheduler]", ...args);
}

export function startRadarScheduler(db: Db) {
  if (process.env.RADAR_SCHEDULE !== "1") {
    logs("未启用（设置 RADAR_SCHEDULE=1 开启）");
    return;
  }

  const intervalHours = Number(process.env.RADAR_INTERVAL_HOURS ?? DEFAULT_INTERVAL_HOURS);
  const intervalMs = Math.max(1, intervalHours) * 3600_000;

  const runOnce = async () => {
    const activeAccounts = listAccounts(db);
    for (const acct of activeAccounts) {
      try {
        const settings = readAppSettings(db);
        // 打分模型从模型目录解析（每个账号各自跑，网关密钥走目录）
        const scoreRoute = routeFromCatalog(db, "text", {
          legacyModelId: settings.gateway.routes.qc.primary,
          timeoutMs: settings.gateway.routes.qc.timeoutMs,
        });
        const r = await runRadar(db, {
          accountKey: acct.slug,
          gateway: scoreRoute.gateway,
          route: scoreRoute.route,
          score: true,
        });
        logs(
          `${acct.name}：抓取 ${r.fetched} → 合并 ${r.afterTopicDedup} → 过门槛 ${r.passed}` +
            (r.scoreFailures ? `（${r.scoreFailures} 条打分失败）` : ""),
        );
      } catch (err) {
        logs(`${acct.name} 失败：`, err instanceof Error ? err.message : String(err));
      }
    }
  };

  logs(`已启用，每 ${intervalHours} 小时跑一次`);
  // 启动 1 分钟后跑第一次，之后按间隔
  const kickoff = setTimeout(() => {
    void runOnce();
  }, 60_000);
  const timer = setInterval(() => {
    void runOnce();
  }, intervalMs);

  // 进程退出时清理，避免 tsx watch 重启后残留
  const stop = () => {
    clearTimeout(kickoff);
    clearInterval(timer);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
