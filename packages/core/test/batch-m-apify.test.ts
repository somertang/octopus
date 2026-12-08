import { describe, expect, it, vi, afterEach } from "vitest";
import {
  fetchTwitterViaApify,
  fetchRedditViaApify,
  testApifyToken,
} from "../src/radar/apify.js";
import { fetchOneSource } from "../src/radar/fetchers.js";

describe("Apify 托管采集层", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("未传 Token 时抛出明确凭证缺失错误", async () => {
    await expect(
      fetchTwitterViaApify({ token: "", users: ["paulg"] }),
    ).rejects.toThrow("缺少 Apify API Token");

    await expect(
      fetchRedditViaApify({ token: "", subreddits: ["solopreneur"] }),
    ).rejects.toThrow("缺少 Apify API Token");
  });

  it("未配置任何用户或关键词时抛出明确错误", async () => {
    await expect(
      fetchTwitterViaApify({ token: "apify_sec_test", users: [], keywords: [] }),
    ).rejects.toThrow("未配置任何监控用户或关键词");
  });

  it("fetchOneSource 在未配置 Token 时优雅降级为 failure，不让整轮抓取中断", async () => {
    const res = await fetchOneSource({
      kind: "twitter",
      name: "Twitter 出海",
      limit: 5,
    });
    expect(res.status).toBe("failure");
    expect(res.error).toContain("未配置 Apify API Token");
    expect(res.items).toEqual([]);

    const resReddit = await fetchOneSource({
      kind: "reddit",
      name: "Reddit 社区",
      limit: 5,
    });
    expect(resReddit.status).toBe("failure");
    expect(resReddit.error).toContain("未配置 Apify API Token");
  });

  it("通过 Mock 模拟 Apify 完整采集与推文数据映射 (Twitter)", async () => {
    const mockRunId = "run_123456";
    const mockDatasetId = "dataset_789";

    globalThis.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      // 1. 启动任务
      if (url.includes("/acts/") && url.includes("/runs")) {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: () =>
            Promise.resolve({
              data: {
                id: mockRunId,
                defaultDatasetId: mockDatasetId,
                status: "RUNNING",
              },
            }),
        });
      }
      // 2. 轮询状态
      if (url.includes(`/actor-runs/${mockRunId}`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              data: { status: "SUCCEEDED" },
            }),
        });
      }
      // 3. 拉取数据集
      if (url.includes(`/datasets/${mockDatasetId}/items`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              {
                id_str: "189000000001",
                full_text:
                  "AI is changing the distribution of software fundamentally. Focus on durable advantages &amp; deep workflows.",
                favorite_count: 1420,
                retweet_count: 280,
                reply_count: 45,
                user: {
                  name: "Paul Graham",
                  screen_name: "paulg",
                },
              },
            ]),
        });
      }
      return Promise.reject(new Error(`Unhandled mock url: ${url}`));
    }) as unknown as typeof fetch;

    const items = await fetchTwitterViaApify({
      token: "apify_token_mock",
      users: ["paulg"],
      limit: 5,
    });

    expect(items.length).toBe(1);
    const item = items[0]!;
    expect(item.sourceId).toBe("twitter:189000000001");
    expect(item.title).toContain("@paulg: AI is changing the distribution");
    expect(item.title).not.toContain("&amp;");
    expect(item.url).toBe("https://x.com/paulg/status/189000000001");
    expect(item.heat).toBe("♥ 1420 · 🔁 280");
    expect(item.excerpt).toContain("Paul Graham (@paulg)");
    expect(item.excerpt).toContain("1420 赞 · 280 转发");
  });

  it("通过 Mock 模拟 Reddit 采集与数据映射", async () => {
    const mockRunId = "run_reddit_11";
    const mockDatasetId = "dataset_reddit_22";

    globalThis.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/runs")) {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: () =>
            Promise.resolve({
              data: { id: mockRunId, defaultDatasetId: mockDatasetId },
            }),
        });
      }
      if (url.includes(`/actor-runs/${mockRunId}`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ data: { status: "SUCCEEDED" } }),
        });
      }
      if (url.includes(`/datasets/${mockDatasetId}/items`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              {
                id: "post_solopreneur_99",
                title: "How I built a $10k/mo Micro-SaaS with Claude Code",
                subreddit: "solopreneur",
                author: "indie_builder",
                upVotes: 320,
                numberOfComments: 88,
                url: "https://reddit.com/r/solopreneur/comments/xxx",
                text: "Here is the exact architecture and tech stack...",
              },
            ]),
        });
      }
      return Promise.reject(new Error(`Unhandled mock url: ${url}`));
    }) as unknown as typeof fetch;

    const items = await fetchRedditViaApify({
      token: "apify_token_mock",
      subreddits: ["solopreneur"],
      limit: 5,
    });

    expect(items.length).toBe(1);
    const item = items[0]!;
    expect(item.sourceId).toBe("reddit:post_solopreneur_99");
    expect(item.title).toBe("[r/solopreneur] How I built a $10k/mo Micro-SaaS with Claude Code");
    expect(item.heat).toBe("▲ 320 · 💬 88");
    expect(item.excerpt).toContain("社区: r/solopreneur");
  });

  it("testApifyToken 能准确解析成功状态与 401 失败", async () => {
    globalThis.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("token=valid_token")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ data: { username: "semon_creator" } }),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 401,
      });
    }) as unknown as typeof fetch;

    const resValid = await testApifyToken("valid_token");
    expect(resValid.ok).toBe(true);
    expect(resValid.username).toBe("semon_creator");

    const resInvalid = await testApifyToken("wrong_token");
    expect(resInvalid.ok).toBe(false);
    expect(resInvalid.error).toContain("401");
  });
});
