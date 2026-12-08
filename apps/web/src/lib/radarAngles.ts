/**
 * 从会话消息里提取「小助手角度建议」。
 *
 * 为什么单独抽出来：建议可能由两个地方产生——
 *   1. AgentPanel 正在运行时（流式消息里就有）；
 *   2. 用户关掉浮窗、重新打开抽屉时（此时 AgentPanel 已卸载，内存态拿不到，
 *      只能从 /api/chat/session 拉历史消息再解析）。
 * 两条路径必须用同一套解析规则，否则会出现「刚才明明生成了，现在却看不到」。
 */

export type RadarAngleSuggestion = {
  itemId: string;
  angles: Array<{ direction: string; angle: string; why: string }>;
};

const TOOL_NAME = "suggest_topic_angles";

/** 兼容流式对象与持久化 JSON 字符串两种 output 形态 */
function readOutput(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * 倒序扫描，取最近一次成功的 suggest_topic_angles。
 *
 * 倒序而不是只看最后一条：同一轮里常有「先报错再重试成功」，
 * 失败那条会排在后面，只扫末条就会漏掉真正成功的结果。
 */
export function extractLatestAngleSuggestion(
  messages: unknown[],
  wantItemId?: string,
): RadarAngleSuggestion | null {
  for (let mi = messages.length - 1; mi >= 0; mi--) {
    const msg = messages[mi] as { role?: string; parts?: unknown[] };
    if (msg?.role !== "assistant") continue;
    const parts = msg.parts ?? [];
    for (let pi = parts.length - 1; pi >= 0; pi--) {
      const part = parts[pi] as {
        type?: string;
        state?: string;
        output?: unknown;
      };
      if (typeof part?.type !== "string" || !part.type.startsWith("tool-")) continue;
      if (part.type.slice(5) !== TOOL_NAME) continue;
      // 只有真正拿到结果才算；approval-requested / output-error 一律跳过
      if (part.state !== "output-available") continue;
      const out = readOutput(part.output) as
        | {
            ok?: boolean;
            radarItemId?: string;
            angles?: Array<{ direction: string; angle: string; why: string }>;
          }
        | null;
      if (!out?.ok || !out.radarItemId || !Array.isArray(out.angles) || out.angles.length === 0) {
        continue;
      }
      if (wantItemId && out.radarItemId !== wantItemId) continue;
      return { itemId: out.radarItemId, angles: out.angles };
    }
  }
  return null;
}
