import {
  BriefSchema,
  DraftSchema,
  FactPackSchema,
  SENSITIVE_CATEGORY_LABELS,
  StoryboardSchema,
  WECHAT_SENSITIVE_WORDS,
  XHS_SENSITIVE_WORDS,
  detectSensitive,
} from "@ws/shared";


export type QcItem = {
  id: string;
  severity: "error" | "warn" | "info";
  rule: string;
  message: string;
  passed: boolean;
};

export type QcResult = {
  passed: boolean;
  rulesetVersion: string;
  results: QcItem[];
};

/** 从资产 provenance 里取核字结果；没核过返回 null。 */
function readTextCheck(raw: string | null | undefined) {
  if (!raw) return null;
  try {
    const prov = JSON.parse(raw) as {
      textCheck?: {
        ok: boolean;
        issues?: Array<{ expected: string; actual: string; kind: string; detail: string }>;
        warnings?: Array<{ expected: string; actual: string; kind: string; detail: string }>;
      };
    };
    const c = prov.textCheck;
    if (!c || typeof c.ok !== "boolean") return null;
    return { ok: c.ok, issues: c.issues ?? [], warnings: c.warnings ?? [] };
  } catch {
    return null;
  }
}

const AI_TELLS = ["值得注意的是", "总而言之", "在当今社会", "不可否认"];
/** 站外导流类硬禁词：命中判 error，其余敏感词判 warn。 */
const HARD_BANNED = ["点击链接", "加微信", "vx", "公众号里", "关注公众号", "扫码", "二维码", "加群"];

export const PLATFORM_CONTENT_LIMITS = {
  xhs: { titleMax: 20, captionMax: 1000, tagsMax: 10 },
  wechat_mp: { titleMax: 64, captionMax: 50000, tagsMax: 10 },
} as const;

/**
 * 检测文本中的站外 URL 或常见短链（小红书硬禁、公众号预警）。
 */
export function detectExternalUrls(text: string): string[] {
  if (!text) return [];
  const hits = new Set<string>();
  const fullUrlRe = /https?:\/\/[^\s)"'<>，。！？、；：]+/gi;
  for (const m of text.matchAll(fullUrlRe)) {
    hits.add(m[0]);
  }
  const shortUrlRe =
    /(?:^|[\s(（【])((?:t\.cn|dwz\.cn|url\.cn|v\.douyin\.com|xhslink\.com)\/[A-Za-z0-9_-]+)/gi;
  for (const m of text.matchAll(shortUrlRe)) {
    if (m[1]) hits.add(m[1]);
  }
  return [...hits];
}

const DIVERSION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: "谐音微信号/加V导流",
    regex:
      /(?:加|\+|添加)\s*(?:[vV微薇威]\s*[信xX号🍓]?|wx|WX)|[vV微薇威]\s*[信xX号]\s*[:：]\s*[A-Za-z0-9_-]{4,}/,
  },
  {
    label: "私域暗号/评论区扣字引流",
    regex:
      /私\s*信\s*(?:我|领|发|拿|扣|回)|评\s*论\s*区\s*(?:扣|留|回)\s*[0-9a-zA-Z一二三四五六七八九]+|主\s*页\s*(?:置顶|简介|粉丝群)\s*(?:领|加|进|看)/,
  },
  {
    label: "疑似直留手机号",
    regex: /(?:^|[^\d])(1[3-9]\d[\s-]?\d{4}[\s-]?\d{4})(?:$|[^\d])/,
  },
];

/**
 * 检测谐音/变体私域导流话术与手机号（补充静态词表盲区）。
 */
export function detectDiversionPatterns(
  text: string,
): Array<{ label: string; match: string }> {
  if (!text) return [];
  const found: Array<{ label: string; match: string }> = [];
  for (const item of DIVERSION_PATTERNS) {
    const m = text.match(item.regex);
    if (m) {
      found.push({ label: item.label, match: (m[1] ?? m[0]).trim() });
    }
  }
  return found;
}

/**
 * 零依赖检测 MP4 视频是否具备 faststart（moov 原子位于 mdat 原子之前）。
 * 参考麦田 validate.mjs 8 行原生 MP4 头部扫描设计。
 */
export function checkMp4Faststart(buf: Buffer): {
  ok: boolean;
  moovOffset: number;
  mdatOffset: number;
  reason?: string;
} {
  let offset = 0;
  let moovOffset = -1;
  let mdatOffset = -1;

  while (offset + 8 <= buf.length) {
    const size32 = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    let boxSize = size32;

    if (size32 === 1) {
      if (offset + 16 > buf.length) break;
      boxSize = Number(buf.readBigUInt64BE(offset + 8));
    } else if (size32 === 0) {
      boxSize = buf.length - offset;
    }

    if (type === "moov" && moovOffset === -1) moovOffset = offset;
    if (type === "mdat" && mdatOffset === -1) mdatOffset = offset;

    if (boxSize < 8) break;
    offset += boxSize;
  }

  if (moovOffset === -1) {
    return {
      ok: false,
      moovOffset,
      mdatOffset,
      reason: "未检出 MP4 moov 元数据原子",
    };
  }
  if (mdatOffset !== -1 && moovOffset > mdatOffset) {
    return {
      ok: false,
      moovOffset,
      mdatOffset,
      reason: "MP4 moov 原子位于 mdat 之后（未开启 faststart，网页/移动端首帧加载慢）",
    };
  }
  return { ok: true, moovOffset, mdatOffset };
}

export interface TextComplianceInput {
  title?: string;
  summary?: string;
  body: string;
  platform?: string;
  constraints?: Record<string, unknown>;
}

export interface TextComplianceResult {
  passed: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * 复用全库禁词表、导流话术正则、外链检测与平台约束，为内容作品与适配稿提供统一合规自检。
 */
export function checkTextCompliance(input: TextComplianceInput): TextComplianceResult {
  const title = (input.title ?? "").trim();
  const summary = (input.summary ?? "").trim();
  const body = (input.body ?? "").trim();
  const platform = input.platform ?? "general";
  const isWechat = platform === "wechat_mp";
  const wordTable = isWechat ? WECHAT_SENSITIVE_WORDS : XHS_SENSITIVE_WORDS;
  const errors: string[] = [];
  const warnings: string[] = [];

  const titleHits = detectSensitive(title, ["general"], wordTable).hits;
  for (const hit of titleHits) {
    const isHard = HARD_BANNED.some((w) => w.toLowerCase() === hit.word.toLowerCase());
    if (isHard) {
      errors.push(`标题含站外导流/禁词「${hit.word}」`);
    } else {
      warnings.push(`标题含敏感词「${hit.word}」（${SENSITIVE_CATEGORY_LABELS[hit.category]}）`);
    }
  }

  const bodyText = [summary, body].filter(Boolean).join("\n");
  const bodyHits = detectSensitive(bodyText, ["general"], wordTable).hits;
  for (const hit of bodyHits) {
    const isHard = HARD_BANNED.some((w) => w.toLowerCase() === hit.word.toLowerCase());
    if (isHard) {
      errors.push(`正文含站外导流/禁词「${hit.word}」`);
    } else {
      warnings.push(`正文含敏感词「${hit.word}」（${SENSITIVE_CATEGORY_LABELS[hit.category]}）`);
    }
  }

  for (const div of detectDiversionPatterns(`${title}\n${bodyText}`)) {
    errors.push(`检出高危导流话术/联系方式（${div.label}：「${div.match}」）`);
  }

  const urls = detectExternalUrls(`${title}\n${bodyText}`);
  if (urls.length > 0 && !isWechat) {
    if (platform === "xhs") {
      errors.push(`小红书正文/标题不允许附带站外链接（${urls[0]}）`);
    } else {
      warnings.push(`含站外链接 ${urls[0]}，部分平台可能限流或截断`);
    }
  }

  for (const w of AI_TELLS) {
    if (bodyText.includes(w)) {
      warnings.push(`正文含偏 AI 腔表述「${w}」`);
    }
  }

  const constraints = input.constraints ?? {};
  const titleMax = typeof constraints.titleMaxChars === "number" ? constraints.titleMaxChars : 0;
  if (titleMax > 0 && title.length > titleMax) {
    errors.push(`标题超过平台上限（${title.length} / ${titleMax} 字）`);
  }
  const digestMax = typeof constraints.digestMaxChars === "number" ? constraints.digestMaxChars : 0;
  if (digestMax > 0 && summary.length > digestMax) {
    errors.push(`摘要超过平台上限（${summary.length} / ${digestMax} 字）`);
  }
  const contentMax = typeof constraints.contentMaxChars === "number" ? constraints.contentMaxChars : 0;
  if (contentMax > 0 && body.length > contentMax) {
    errors.push(`正文超过平台上限（${body.length} / ${contentMax} 字）`);
  }

  return {
    passed: errors.length === 0,
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)],
  };
}
