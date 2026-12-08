import http from "node:http";
import type { Plugin } from "vite";

export const BACKEND_UNAVAILABLE_BODY = JSON.stringify({
  ok: false,
  code: "BACKEND_UNAVAILABLE",
  stage: "local_backend",
  message: "Octopus 后端服务未启动或暂时不可达，请先启动后端服务再重试。本次请求尚未到达模型。",
});

function targetOf(target: string): URL {
  try {
    return new URL(target);
  } catch {
    throw new Error(`VITE_API_TARGET 不是合法 URL：${target}`);
  }
}

/** TCP 只读探测：后端停止时明确返回 503，不再由 Vite 生成空响应 500。 */
function canConnect(target: URL, timeoutMs = 700): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = http.request({
      hostname: target.hostname,
      port: target.port ? Number(target.port) : target.protocol === "https:" ? 443 : 80,
      method: "HEAD",
      path: "/api/health",
      timeout: timeoutMs,
    });
    const finish = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.once("response", (res) => {
      res.resume();
      finish(Boolean(res.statusCode && res.statusCode < 500));
    });
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.end();
  });
}

export function backendUnavailableProxy(target: string): Plugin {
  return {
    name: "octopus-backend-unavailable-proxy",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/api/")) {
          next();
          return;
        }
        let targetUrl: URL;
        try {
          targetUrl = targetOf(target);
        } catch (error) {
          res.statusCode = 503;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(JSON.stringify({
            ok: false,
            code: "BACKEND_UNAVAILABLE",
            stage: "proxy_configuration",
            message: error instanceof Error ? error.message : "代理目标配置无效",
          }));
          return;
        }
        void canConnect(targetUrl).then((available) => {
          if (available) {
            next();
            return;
          }
          server.config.logger.error(
            `[api-proxy] 后端不可达：${targetUrl.origin}/api/health；请求 ${req.method} ${req.url} 未转发`,
          );
          res.statusCode = 503;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(BACKEND_UNAVAILABLE_BODY);
        });
      });
    },
  };
}
