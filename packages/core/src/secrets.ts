import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 本地密钥存储（AES-256-GCM）。
 *
 * 只用于保存第三方平台凭据（当前是公众号 AppSecret）。密钥文件与数据库同在
 * data/ 下，权限 0600；密文格式 `v1:<iv>:<tag>:<cipher>`，全部 base64。
 *
 * 设计取舍：
 * - 不引入 KMS：本地单机工作台，目标只是「不明文落库、不回显、日志脱敏」。
 * - 密钥文件丢失意味着已存密文无法解密，需要重新录入 AppSecret；这是可接受代价。
 * - 环境变量 `WS_SECRET_KEY_FILE` 可覆盖路径，测试用它指向临时目录。
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../../..");

const VERSION = "v1";
const ALGO = "aes-256-gcm";

export function secretKeyPath(): string {
  return process.env.WS_SECRET_KEY_FILE ?? path.join(REPO_ROOT, "data", ".secret");
}

let cachedKey: Buffer | null = null;

function loadKey(): Buffer {
  if (cachedKey) return cachedKey;
  const file = secretKeyPath();
  try {
    const raw = fs.readFileSync(file, "utf8").trim();
    const buf = Buffer.from(raw, "base64");
    if (buf.length !== 32) {
      throw new Error(`密钥文件格式不正确（应为 32 字节 base64）：${file}`);
    }
    cachedKey = buf;
    return buf;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const buf = crypto.randomBytes(32);
    fs.writeFileSync(file, buf.toString("base64"), { mode: 0o600 });
    cachedKey = buf;
    return buf;
  }
}

export function encryptSecret(plain: string): string {
  const key = loadKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), enc.toString("base64")].join(":");
}

export function decryptSecret(payload: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error("凭据密文格式无法识别");
  }
  const [, ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error("凭据密文格式无法识别");
  }
  const key = loadKey();
  const decipher = crypto.createDecipheriv(ALGO, key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const dec = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final(),
  ]);
  return dec.toString("utf8");
}

/** 只给测试用：清掉进程内缓存，让新的 WS_SECRET_KEY_FILE 生效。 */
export function resetSecretKeyCache() {
  cachedKey = null;
}
