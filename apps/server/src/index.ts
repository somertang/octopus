import { serve } from "@hono/node-server";
import { config as loadEnv } from "dotenv";
import { Hono } from "hono";
import { cors } from "hono/cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "@ws/db";
import { createApp } from "./app.js";
import { startRadarScheduler } from "./radar-scheduler.js";
import { startJobScheduler } from "./job-scheduler.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
loadEnv({ path: path.join(root, ".env") });

const host = process.env.SERVER_HOST ?? "127.0.0.1";
const port = Number(process.env.SERVER_PORT ?? "8787");

// 库路径统一由 @ws/db 解析（相对路径按仓库根，绝对路径直接使用），
// 避免服务端和迁移命令各算各的、落到两个不同的文件上。
const { db, sqlite } = createDb();
const app = createApp(db, { sqlite, repoRoot: root });

// wrap for CORS in case someone hits server directly
const rootApp = new Hono();
rootApp.use(
  "*",
  cors({
    origin: (origin) => {
      if (!origin) return "http://127.0.0.1:5173";
      if (
        origin === "http://127.0.0.1:5173" ||
        origin === "http://localhost:5173" ||
        origin.startsWith("chrome-extension://")
      ) {
        return origin;
      }
      return "http://127.0.0.1:5173";
    },
  }),
);
rootApp.route("/", app);

serve({ fetch: rootApp.fetch, hostname: host, port }, (info) => {
  console.log(`server listening on http://${host}:${info.port}`);
  startRadarScheduler(db);
  startJobScheduler(db);
});
