import { tool } from "ai";
import { z } from "zod";

/**
 * 账户页「IP 形象」引导专用工具。
 * 只提交草案供用户确认，不写库——真正创建由前端在用户点确认后调用
 * POST /api/ip-characters，避免对话直接产生数据。
 */
const propose_ip_character = tool({
  description:
    "提交一个 IP 形象草案供用户确认。仅在账户页「形象」引导创建时使用；提交后不要声称已经创建。",
  inputSchema: z.object({
    name: z.string().min(1).describe("IP 形象的称呼，例如：妻子（小柔）"),
    description: z
      .string()
      .min(1)
      .describe("外貌与设定：发型、体型、服装、标志性道具等，用于生图保持形象一致"),
    styleNotes: z.string().optional().describe("画风约束或禁止项，可选"),
  }),
  // 与流水线其它 propose_* 一致：必须由用户点确认卡才会真正落库
  needsApproval: true,
  execute: async (input) => ({ ok: true, ...input }),
});

/** 账户页发起对话时挂载的工具集（与内容流水线无关） */
export function createIpCharacterTools() {
  return { propose_ip_character };
}
