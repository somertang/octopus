import type { ModelRoute } from "@ws/shared";
import { pickModel, shouldFailover, withTimeout, type GatewayConfig } from "./gateway.js";

/** 参考图：角色定妆照或画风锚点。网关要求 data: URL 形式（裸 base64 会被拒）。 */
export type ReferenceImage = {
  mime: string;
  bytes: Buffer;
};

export type GenerateImageResult = {
  bytes: Buffer;
  mime: string;
  /** 请求的尺寸；实际尺寸以返回图片为准（见 01 §4.5 网关实测） */
  requestedSize: string;
  modelId: string;
  usedFallback: boolean;
  /** 网关在 b64_json 之外附带的模型说明文字，原样返回供日志排查 */
  note?: string;
  latencyMs: number;
};

type ImagesApiResponse = {
  data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
  error?: { message?: string } | string;
};

function extFromMime(mime: string): string {
  if (mime.includes("png")) return ".png";
  if (mime.includes("webp")) return ".webp";
  return ".jpg";
}

/**
 * 调 OpenAI 兼容网关的 /images/generations 生图。
 * 依据 01 §4.5 实测：返回 b64_json（JPEG），尺寸可能和请求不同，以返回为准。
 */
export async function generateImageViaGateway(
  cfg: GatewayConfig,
  opts: {
    route: ModelRoute;
    prompt: string;
    /**
     * 例如 "1152x1536"；不传用 design 规范推荐值。
     * ★不要再用 768x1024：它低于规范的最低交付分辨率 1086x1448。
     */
    size?: string;
    preferFallback?: boolean;
    /**
     * 参考图（角色定妆照 / 画风锚点）。
     * 网关只接受一张，取数组首项；传法为 `image: "data:<mime>;base64,<...>"`。
     */
    references?: ReferenceImage[];
  },
): Promise<GenerateImageResult> {
  const started = Date.now();
  // design 规范 canvas_specs.recommended_resolution；最低交付线是 1086x1448
  const size = opts.size ?? "1152x1536";

  const sizeMatch = size.match(/^(\d+)x(\d+)$/i);
  if (!sizeMatch) {
    throw new Error(`非法的尺寸格式：${size}，应为 WxH`);
  }
  const [, wRaw = "", hRaw = ""] = sizeMatch;
  const w = parseInt(wRaw, 10);
  const h = parseInt(hRaw, 10);
  if (w % 16 !== 0 || h % 16 !== 0) {
    throw new Error(`尺寸非法：宽（${w}）和高（${h}）必须是 16 的整数倍。建议改为：${Math.round(w / 16) * 16}x${Math.round(h / 16) * 16}`);
  }
  if (w * h > 2048 * 2048) {
    throw new Error(`尺寸超限：宽和高的乘积最大支持 2048x2048。`);
  }

  const url = `${cfg.baseUrl.replace(/\/$/, "")}/images/generations`;

  // 网关的 image 字段是单数，且要求 data: URL（实测裸 base64 返回 400
  // 「an image is a data: or http(s) URL」）。多于一张时只取首项，
  // 与 design 规范「reference_images[0] = 角色定妆照」的优先级一致。
  const dataUrl = opts.references?.[0]
    ? `data:${opts.references[0].mime};base64,${opts.references[0].bytes.toString("base64")}`
    : null;

  const call = async (preferFallback: boolean) => {
    const resolved = pickModel("image", opts.route, preferFallback);
    const res = await withTimeout(
      fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: resolved.modelId,
          prompt: opts.prompt,
          n: 1,
          size,
          response_format: "b64_json",
          ...(dataUrl ? { image: dataUrl } : {}),
        }),
      }),
      resolved.timeoutMs,
      "生图",
    );

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(`生图失败 HTTP ${res.status}：${text.slice(0, 300)}`);
      (err as { statusCode?: number }).statusCode = res.status;
      throw err;
    }
    const json = (await res.json()) as ImagesApiResponse;
    const item = json.data?.[0];
    if (!item) {
      const msg =
        typeof json.error === "string" ? json.error : json.error?.message ?? "网关没有返回图片";
      throw new Error(`生图失败：${msg}`);
    }
    if (item.b64_json) {
      return {
        resolved,
        bytes: Buffer.from(item.b64_json, "base64"),
        mime: "image/jpeg",
        note: item.revised_prompt,
      };
    }
    if (item.url) {
      const img = await fetch(item.url);
      if (!img.ok) throw new Error(`下载生成的图片失败 HTTP ${img.status}`);
      const mime = img.headers.get("content-type") ?? "image/jpeg";
      return {
        resolved,
        bytes: Buffer.from(await img.arrayBuffer()),
        mime,
        note: item.revised_prompt,
      };
    }
    throw new Error("生图失败：返回里既没有 b64_json 也没有 url");
  };

  const wantFallbackFirst = Boolean(opts.preferFallback && opts.route.fallback);
  let first;
  try {
    first = await call(wantFallbackFirst);
  } catch (err) {
    // 主模型失败且配了备用模型 → 换一次
    if (!wantFallbackFirst && opts.route.fallback && shouldFailover(err)) {
      const second = await call(true);
      return {
        bytes: second.bytes,
        mime: second.mime,
        requestedSize: size,
        modelId: second.resolved.modelId,
        usedFallback: true,
        note: second.note,
        latencyMs: Date.now() - started,
      };
    }
    throw err;
  }

  return {
    bytes: first.bytes,
    mime: first.mime,
    requestedSize: size,
    modelId: first.resolved.modelId,
    usedFallback: first.resolved.usedFallback,
    note: first.note,
    latencyMs: Date.now() - started,
  };
}

export { extFromMime };
