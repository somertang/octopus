import { describe, expect, it, afterEach } from "vitest";
import path from "node:path";
import { resolveDbPath } from "@ws/db";

/**
 * 回归：迁移命令和服务端必须指向同一个库文件。
 *
 * 之前 `resolveDbPath` 以 process.cwd() 为基准，
 * 跑 `pnpm --filter @ws/db migrate` 时 cwd 是 packages/db，
 * 库被建到 packages/db/data/app.db，而服务端读根目录那份，
 * 于是「迁移成功但表不存在」。
 */

const REPO_ROOT = path.resolve(__dirname, "../../..");
const originalDbPath = process.env.DATABASE_PATH;

afterEach(() => {
  if (originalDbPath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = originalDbPath;
});

describe("数据库路径解析", () => {
  it("不传参数时落在仓库根的 data/app.db，与 cwd 无关", () => {
    delete process.env.DATABASE_PATH;
    const original = process.cwd();
    try {
      // 模拟从任意子目录调用（比如 pnpm 把 cwd 切到 packages/db）
      process.chdir(path.join(REPO_ROOT, "packages/db"));
      expect(resolveDbPath()).toBe(path.join(REPO_ROOT, "data/app.db"));

      process.chdir(path.join(REPO_ROOT, "apps/server"));
      expect(resolveDbPath()).toBe(path.join(REPO_ROOT, "data/app.db"));
    } finally {
      process.chdir(original);
    }
  });

  it("DATABASE_PATH 是相对路径时按仓库根解析", () => {
    process.env.DATABASE_PATH = "tmp/test-run/app.db";
    expect(resolveDbPath()).toBe(path.join(REPO_ROOT, "tmp/test-run/app.db"));
  });

  it("DATABASE_PATH 是绝对路径时原样使用", () => {
    const abs = "/tmp/ws-absolute/app.db";
    process.env.DATABASE_PATH = abs;
    expect(resolveDbPath()).toBe(abs);
  });

  it("显式传入的路径尊重 cwd 语义（测试用临时目录）", () => {
    delete process.env.DATABASE_PATH;
    const explicit = "/tmp/ws-explicit/app.db";
    expect(resolveDbPath(explicit)).toBe(explicit);
  });
});
