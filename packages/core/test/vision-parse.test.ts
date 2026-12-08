import { describe, expect, it } from "vitest";
import { extractJsonObject } from "../src/llm/vision.js";

/**
 * P1-4：本地网关不支持 structured outputs，核字只能走 generateText + 自行解析。
 * 这里锁住解析的容错行为，避免模型输出格式一变就整条核字链断掉。
 */

describe("extractJsonObject", () => {
  it("解析裸 JSON", () => {
    const obj = extractJsonObject('{"readable":true,"summary":"一致"}') as {
      summary: string;
    };
    expect(obj.summary).toBe("一致");
  });

  it("容忍 ```json 代码块包裹", () => {
    const text = '```json\n{"readable":false,"summary":"缺字"}\n```';
    expect((extractJsonObject(text) as { summary: string }).summary).toBe("缺字");
  });

  it("容忍 JSON 前后夹带解释文字", () => {
    const text = '核对结果如下：\n{"readable":true,"summary":"通过"}\n以上。';
    expect((extractJsonObject(text) as { summary: string }).summary).toBe("通过");
  });

  it("没有 JSON 时抛出可读错误", () => {
    expect(() => extractJsonObject("图上文字是「一块玉米」")).toThrow(/没有返回 JSON/);
  });

  it("JSON 语法错误时抛出可读错误", () => {
    expect(() => extractJsonObject("{readable: true}")).toThrow(/无法解析/);
  });
});
