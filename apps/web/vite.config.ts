import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vite";
import { backendUnavailableProxy } from "./vite-proxy-error";

export default defineConfig({
  plugins: [react(), tailwindcss(), backendUnavailableProxy(process.env.VITE_API_TARGET ?? "http://127.0.0.1:8787")],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        /**
         * 把体积大的第三方库拆出来：
         * 这些库版本很少变，单独成块后浏览器能长期缓存，
         * 改业务代码时用户不用重新下载几 MB。
         */
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          // echarts 主体与 zrender 绘制层拆开：合在一起会超过 600KB 告警线
          if (id.includes("zrender")) return "vendor-zrender";
          if (id.includes("echarts") || id.includes("parse5")) {
            return "vendor-echarts";
          }
          // 只匹配真正的 react / react-dom。
          // 注意不能写 id.includes("/react/")——那会把 @base-ui/react 也算进来，
          // 让 300+ 个 Base UI 模块混进 react 块，把块撑到 600KB 告警线以上。
          if (id.includes("/react-dom/") || /node_modules\/react\//.test(id)) {
            return "vendor-react";
          }
          if (id.includes("@tanstack")) return "vendor-router";
          // AI SDK 及其间接依赖（swr、seroval、@vercel/oidc）
          if (
            id.includes("@ai-sdk") ||
            id.includes("/ai@") ||
            id.includes("/swr@") ||
            id.includes("seroval") ||
            id.includes("@vercel/oidc")
          ) {
            return "vendor-ai";
          }
          if (id.includes("lucide")) return "vendor-icons";
          // dnd-kit 拖拽库：单独成块，避免把 react 块撑过 600KB 告警线
          if (id.includes("@dnd-kit")) return "vendor-dnd";
          // Base UI 原语库及其浮动定位依赖（shadcn 的底座），单独成块避免撑大 vendor
          if (id.includes("@base-ui") || id.includes("@floating-ui")) return "vendor-baseui";
          // zod 由 AI SDK 间接引入（前端并不直接使用），单独成块避免撑大 vendor
          if (id.includes("/zod/") || id.includes("zod@")) return "vendor-zod";
          // Markdown 渲染链（Streamdown + Shiki 高亮 + micromark 解析器）体量大且很少变动，
          // 单独成块：主包不会因为它变大，浏览器也能长期缓存这一块。
          if (
            id.includes("shiki") ||
            id.includes("@shikijs") ||
            id.includes("streamdown") ||
            id.includes("remark") ||
            id.includes("rehype") ||
            id.includes("mdast") ||
            id.includes("micromark") ||
            id.includes("hast") ||
            id.includes("unified") ||
            id.includes("property-information") ||
            id.includes("entities") ||
            id.includes("vfile")
          ) {
            return "vendor-markdown";
          }
          return "vendor";
        },
      },
    },
    // 本地应用不追求首屏极限；分包后单块仍在 500KB 上下，把告警线放到 600KB
    chunkSizeWarningLimit: 600,
  },
});
