/**
 * 宿主侧生图客户端（docs/36 S3 遗留 · 真实生图）
 *
 * 边界：
 * - 只由宿主调用；插件子进程拿不到网关地址和凭据。
 * - 复用「设置 → 模型目录」里已有的 image 类模型，不新增第二套凭据。
 * - 一次请求只生成一张图；超时按「结果未知」处理，由调用方决定是否进入待核对。
 */
import type { Db } from "@ws/db";
import { catalogModels, modelGateways } from "@ws/db";
import { eq } from "drizzle-orm";

/**
 * 上游生图网关错误可读化（与采集客户端 friendlyHttpError 同策略）。
 * 原实现把响应体 JSON 原文直接拼进 message，界面会显示
 * `生图网关返回 503：{"error":{"code":null,"message":"Google AI Studio: ..."}}`，
 * 英文原文 + JSON 外壳噪音大。这里提取 error.message/message/reason 等字段
 * （JSON.parse 自动解码 \uXXXX 转义），按状态码给中文阶段前缀。
 */
export function extractImageGatewayErrorMessage(text: string): string {
  const raw = text.trim();
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    // 常见结构：{"error":{"message":"...","code":...}} 或 {"error":"..."} 或 {"message":"..."}
    const errorField = parsed.error;
    if (errorField && typeof errorField === "object") {
      const inner = errorField as Record<string, unknown>;
      const nested = [inner.message, inner.detail, inner.reason]
        .find((v): v is string => typeof v === "string" && Boolean(v.trim()));
      if (nested) return nested.trim().slice(0, 200);
    }
    const flat = [parsed.error, parsed.message, parsed.detail, parsed.reason]
      .find((v): v is string => typeof v === "string" && Boolean(v.trim()));
    if (flat) return flat.trim().slice(0, 200);
  } catch {
    /* 非 JSON 响应体按纯文本处理 */
  }
  return raw.slice(0, 200);
}

export function friendlyImageGatewayError(status: number, text: string): string {
  const stage =
    status === 429
      ? "生图网关配额或限流"
      : status === 401 || status === 403
        ? "生图网关鉴权失败"
        : status === 404
          ? "生图模型或接口不存在"
          : status >= 500
            ? "生图网关暂时不可用"
            : `生图网关返回 HTTP ${status}`;
  const detail = extractImageGatewayErrorMessage(text);
  return detail ? `${stage}：${detail}` : `${stage}（未返回具体原因）`;
}

export interface ImageModelOption {
  key: string;
  gatewayId: string;
  gatewayName: string;
  modelId: string;
  displayName: string | null;
}

/** 可选的真实生图模型：模型目录里 category = image 且网关存在。 */
export function listImageModels(db: Db): ImageModelOption[] {
  return db
    .select({
      key: catalogModels.key,
      gatewayId: catalogModels.gatewayId,
      gatewayName: modelGateways.name,
      modelId: catalogModels.modelId,
      displayName: catalogModels.displayName,
    })
    .from(catalogModels)
    .innerJoin(modelGateways, eq(catalogModels.gatewayId, modelGateways.id))
    .where(eq(catalogModels.category, "image"))
    .all();
}

export function resolveImageModel(db: Db, preferredKey?: string | null): ImageModelOption {
  const all = listImageModels(db);
  if (all.length === 0) {
    throw new Error("未检测到 image 类模型：请先在「设置 → 模型目录」添加生图模型。");
  }
  if (!preferredKey) return all[0]!;
  const hit = all.find((m) => m.key === preferredKey);
  if (!hit) {
    throw new Error(`指定的生图模型不在模型目录中：${preferredKey}`);
  }
  return hit;
}

export interface GenerateImageInput {
  db: Db;
  modelKey: string;
  prompt: string;
  /**
   * 已由运行时从本次授权目录读取的角色参考图。
   * 网关接受单张 image data URL；实测（2026-12-06）`/images/generations` 与 `/images/edits`
   * 两种端点都能让参考图真正生效，跨页角色外观可保持一致，见 docs/43 §16。
   */
  referenceImage?: { mime: string; buffer: Buffer };
  /** 期望尺寸，形如 720x960；网关不支持时会忽略 */
  size?: string;
  timeoutMs?: number;
  /**
   * 幂等键（形如 runId:unitId:attemptNo）。
   * 当前网关未提供查询接口，也未声明支持幂等，因此宿主不能依赖它去重；
   * 但把键随请求下发是无成本的：一旦上游支持，同一单元的重复提交会被识别为同一笔。
   * 无论上游是否支持，结果未知时宿主都不自动重发（见 reconcileUnit）。
   */
  idempotencyKey?: string;
}

/** 适配已验证网关的单图 image 字段；限制 MIME，避免把非图片内容发往供应商。 */
export function referenceImageDataUrl(reference?: GenerateImageInput["referenceImage"]): string | undefined {
  if (!reference) return undefined;
  const mime = reference.mime.toLowerCase().split(";")[0]?.trim();
  if (!mime || !["image/png", "image/jpeg", "image/webp"].includes(mime)) {
    throw new Error(`不支持的角色参考图格式：${reference.mime}`);
  }
  if (reference.buffer.length === 0) throw new Error("角色参考图为空。");
  return `data:${mime};base64,${reference.buffer.toString("base64")}`;
}

export function buildImageGenerationBody(input: {
  model: string;
  prompt: string;
  size?: string;
  referenceImage?: GenerateImageInput["referenceImage"];
}) {
  const referenceDataUrl = referenceImageDataUrl(input.referenceImage);
  return {
    model: input.model,
    prompt: input.prompt,
    n: 1,
    ...(input.size ? { size: input.size } : {}),
    ...(referenceDataUrl ? { image: referenceDataUrl } : {}),
  };
}

export interface GeneratedImage {
  buffer: Buffer;
  mime: string;
  modelKey: string;
  elapsedMs: number;
  providerTaskId?: string;
}

export class ImageGenerationError extends Error {
  providerTaskId?: string;
  constructor(message: string, providerTaskId?: string) {
    super(message);
    this.providerTaskId = providerTaskId;
  }
}

function extractHeaderRequestId(headers: Headers): string | undefined {
  return (
    headers.get("x-request-id") ||
    headers.get("request-id") ||
    headers.get("x-magpie-rid") ||
    undefined
  );
}

function guessMimeFromBase64(head: string) {
  if (head.startsWith("iVBORw0KGgo")) return "image/png";
  if (head.startsWith("/9j/")) return "image/jpeg";
  if (head.startsWith("UklGR")) return "image/webp";
  return "application/octet-stream";
}

/**
 * 调用 OpenAI 兼容的 /images/generations。
 * 返回 b64_json 或 url 两种形态都支持；不在此处校验业务正确性，交给运行器统一 inspect。
 */
export async function generateImage(input: GenerateImageInput): Promise<GeneratedImage> {
  const model = resolveImageModel(input.db, input.modelKey);
  const gateway = input.db
    .select()
    .from(modelGateways)
    .where(eq(modelGateways.id, model.gatewayId))
    .get();
  if (!gateway) throw new Error(`生图网关不存在：${model.gatewayId}`);

  const base = gateway.baseUrl.replace(/\/+$/, "");
  const url = `${base}/images/generations`;
  const started = Date.now();
  const timeoutMs = input.timeoutMs ?? 180_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        ...(gateway.apiKey ? { Authorization: `Bearer ${gateway.apiKey}` } : {}),
        "Content-Type": "application/json",
        ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : {}),
      },
      body: JSON.stringify(
        buildImageGenerationBody({
          model: model.modelId,
          prompt: input.prompt,
          size: input.size,
          referenceImage: input.referenceImage,
        }),
      ),
      signal: controller.signal as unknown as RequestInit["signal"],
    });

    const text = await res.text();
    const safeText = gateway.apiKey ? text.split(gateway.apiKey).join("[REDACTED]") : text;
    const headerRequestId = extractHeaderRequestId(res.headers);
    if (!res.ok) {
      let bodyTaskId: string | undefined;
      try {
        const errObj = JSON.parse(text) as { id?: unknown; request_id?: unknown; task_id?: unknown };
        bodyTaskId =
          (typeof errObj.id === "string" && errObj.id) ||
          (typeof errObj.request_id === "string" && errObj.request_id) ||
          (typeof errObj.task_id === "string" && errObj.task_id) ||
          undefined;
      } catch {
        bodyTaskId = undefined;
      }
      throw new ImageGenerationError(
        friendlyImageGatewayError(res.status, safeText),
        bodyTaskId ?? headerRequestId,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ImageGenerationError(`生图网关返回了无法解析的响应：${safeText.slice(0, 120)}`, headerRequestId);
    }
    const obj = parsed as { id?: unknown; request_id?: unknown; task_id?: unknown; data?: Array<Record<string, unknown>> };
    const providerTaskId =
      (typeof obj.id === "string" && obj.id) ||
      (typeof obj.request_id === "string" && obj.request_id) ||
      (typeof obj.task_id === "string" && obj.task_id) ||
      headerRequestId;
    const data = obj.data;
    const first = data?.[0];
    if (!first) throw new ImageGenerationError("生图网关没有返回图片数据。", providerTaskId);

    let buffer: Buffer;
    let mime: string;
    if (typeof first.b64_json === "string") {
      buffer = Buffer.from(first.b64_json, "base64");
      mime =
        typeof first.mime_type === "string"
          ? first.mime_type
          : guessMimeFromBase64(first.b64_json.slice(0, 32));
    } else if (typeof first.url === "string") {
      const img = await fetch(first.url, {
        signal: controller.signal as unknown as RequestInit["signal"],
      });
      if (!img.ok) throw new Error(`下载生成图失败：${img.status}`);
      buffer = Buffer.from(await img.arrayBuffer());
      mime = img.headers.get("content-type") ?? "application/octet-stream";
    } else {
      throw new Error("生图网关返回的条目既没有 b64_json 也没有 url。");
    }

    if (buffer.length === 0) throw new Error("生成图为空。");
    return { buffer, mime, modelKey: model.key, elapsedMs: Date.now() - started, providerTaskId };
  } finally {
    clearTimeout(timer);
  }
}
