import { describe, expect, it } from "vitest";
import { shouldFailover } from "../src/llm/gateway.js";

/**
 * 锁定「什么时候值得换模型」的判定。
 *
 * 背景：模型级 failover 此前在目录模式下不可达（route 不带 fallback），
 * 放开后这条判定就成了切换是否发生的唯一闸门——判错一个关键词，
 * 要么网关挂了不切（用户体验为"直接报错"），要么把 404 这种确定性错误
 * 也当成可重试，白白多打一次请求。
 */
describe("shouldFailover", () => {
  it("连接层失败（地址写错/端口不通）值得换模型", () => {
    // AI SDK 对连接错误的重试耗尽后，消息形如：
    // "Failed after 3 attempts. Last error: AI_APICallError: Cannot connect to API: bad port"
    expect(
      shouldFailover(
        new Error(
          "Failed after 3 attempts. Last error: AI_APICallError: Cannot connect to API: bad port",
        ),
      ),
    ).toBe(true);
    expect(shouldFailover(new Error("fetch failed"))).toBe(true);
    expect(shouldFailover(new Error("connect ECONNREFUSED 127.0.0.1:1"))).toBe(true);
  });

  it("5xx / 429 值得换模型", () => {
    expect(shouldFailover(Object.assign(new Error("boom"), { statusCode: 500 }))).toBe(true);
    expect(shouldFailover(Object.assign(new Error("slow down"), { statusCode: 429 }))).toBe(true);
  });

  it("4xx 确定性错误不换：换模型也救不回来", () => {
    expect(shouldFailover(Object.assign(new Error("not found"), { statusCode: 404 }))).toBe(false);
    expect(shouldFailover(Object.assign(new Error("bad request"), { statusCode: 400 }))).toBe(false);
  });

  it("空错误不换", () => {
    expect(shouldFailover(null)).toBe(false);
    expect(shouldFailover(undefined)).toBe(false);
  });
});
