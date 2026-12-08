import { describe, expect, it } from "vitest";
import type { ModelMessage } from "ai";
import { compactAndSanitizeMessages, createConvergencePrepareStep } from "../src/llm/router.js";

describe("compactAndSanitizeMessages（模型消息紧缩与清洗）", () => {
  it("普通对话保留，超长文本会被截断", () => {
    const longText = "a".repeat(5000);
    const msgs: ModelMessage[] = [
      { role: "user", content: longText },
      { role: "assistant", content: "你好！" },
    ];
    const res = compactAndSanitizeMessages(msgs, { maxTextChars: 100 });
    expect(res).toHaveLength(2);
    expect(res[0].role).toBe("user");
    expect((res[0].content as string).length).toBeLessThan(150);
    expect((res[0].content as string)).toContain("…(内容已精简)");
  });

  it("过滤未在 tools 中声明的历史非法工具调用与孤立结果（防止分镜阶段网关 400）", () => {
    const msgs: ModelMessage[] = [
      { role: "user", content: "请检索事实" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "正在搜索" },
          {
            type: "tool-call",
            toolCallId: "call_web_search_1",
            toolName: "web_search",
            args: { query: "热点" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call_web_search_1",
            toolName: "web_search",
            result: { results: [{ title: "热点内容" }] },
          },
        ],
      },
      { role: "user", content: "请生成分镜" },
    ];

    // 当前在分镜阶段，挂载的工具只有 propose_storyboard，没有 web_search
    const res = compactAndSanitizeMessages(msgs, {
      tools: { propose_storyboard: {} },
    });

    // web_search 的 tool-call 与 tool 消息应被剥离
    expect(res).toHaveLength(3);
    expect(res[0].role).toBe("user");
    expect(res[1].role).toBe("assistant");
    // assistant 只保留文本，不再有 tool-call
    const assistantParts = res[1].content as Array<{ type: string; text?: string }>;
    expect(assistantParts.every((p) => p.type !== "tool-call")).toBe(true);
    // 孤立的 tool message 应当被彻底移除
    expect(res.find((m) => m.role === "tool")).toBeUndefined();
    expect(res[2].role).toBe("user");
    expect(res[2].content).toBe("请生成分镜");
  });

  it("保留当前 tools 中合法且成对的 tool-call 与 tool-result", () => {
    const msgs: ModelMessage[] = [
      { role: "user", content: "请保存分镜" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call_sb_1",
            toolName: "propose_storyboard",
            args: { pages: [] },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call_sb_1",
            toolName: "propose_storyboard",
            result: { ok: true },
          },
        ],
      },
    ];

    const res = compactAndSanitizeMessages(msgs, {
      tools: { propose_storyboard: {} },
    });

    expect(res).toHaveLength(3);
    expect(res[1].role).toBe("assistant");
    expect(res[2].role).toBe("tool");
  });

  it("当 assistant 的 tool-call 全被过滤时，补充占位文本防止产生空消息", () => {
    const msgs: ModelMessage[] = [
      { role: "user", content: "请搜索" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call_old_tool",
            toolName: "old_tool",
            args: {},
          },
        ],
      },
    ];

    const res = compactAndSanitizeMessages(msgs, {
      tools: { other_tool: {} },
    });

    expect(res).toHaveLength(2);
    expect(res[1].role).toBe("assistant");
    const parts = res[1].content as Array<{ type: string; text?: string }>;
    expect(parts.length).toBeGreaterThan(0);
    expect(parts[0].type).toBe("text");
  });

  it("滑动窗口裁剪超长历史，且始终对齐到 user 消息开头", () => {
    const msgs: ModelMessage[] = [];
    for (let i = 0; i < 20; i++) {
      msgs.push({ role: "user", content: `用户问题 ${i}` });
      msgs.push({ role: "assistant", content: `助手回复 ${i}` });
    }
    const res = compactAndSanitizeMessages(msgs, { maxMessages: 6 });
    expect(res.length).toBeLessThanOrEqual(6);
    expect(res[0].role).toBe("user");
  });
});

describe("createConvergencePrepareStep（尾步强制收敛）", () => {
  const prepareStep = createConvergencePrepareStep({
    maxSteps: 14,
    terminalToolName: "propose_fact_pack",
    system: "基础指令",
  });

  it("在预算充裕的前序步骤中不干预工具列表", () => {
    expect(prepareStep({ stepNumber: 0, steps: [] })).toBeUndefined();
    expect(prepareStep({ stepNumber: 11, steps: [] })).toBeUndefined();
  });

  it("进入最后 2 步且尚未提交时，强制收窄为提交工具并注入收敛指令", () => {
    const out = prepareStep({
      stepNumber: 12,
      steps: [{ toolCalls: [{ toolName: "web_search" }] }],
    });
    expect(out?.activeTools).toEqual(["propose_fact_pack"]);
    expect(out?.system).toContain("立即停止继续检索或抓取");
    expect(out?.system).toContain("propose_fact_pack");
  });

  it("若前序步骤已经调用过提交工具，则不再干预收尾", () => {
    const out = prepareStep({
      stepNumber: 13,
      steps: [{ toolCalls: [{ toolName: "propose_fact_pack" }] }],
    });
    expect(out).toBeUndefined();
  });
});
