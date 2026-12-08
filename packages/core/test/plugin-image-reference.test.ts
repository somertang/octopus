import { describe, expect, it } from "vitest";
import { buildImageGenerationBody, referenceImageDataUrl } from "../src/plugins/image-generation.js";

describe("six-page plugin reference image request", () => {
  it("encodes the authorized reference as a data URL in the generation body", () => {
    const bytes = Buffer.from("authorized-character-image");
    const body = buildImageGenerationBody({
      model: "image-model",
      prompt: "keep the character identity consistent",
      size: "720x960",
      referenceImage: { mime: "image/jpeg", buffer: bytes },
    });

    expect(body.image).toBe(`data:image/jpeg;base64,${bytes.toString("base64")}`);
    expect(body.model).toBe("image-model");
    expect(body.prompt).toContain("character identity");
    expect(body.n).toBe(1);
  });

  it("omits the reference field when no reference was explicitly selected", () => {
    const body = buildImageGenerationBody({ model: "image-model", prompt: "a neutral infographic" });
    expect(body).not.toHaveProperty("image");
  });

  it("normalizes MIME parameters and rejects non-image or empty input", () => {
    expect(referenceImageDataUrl({ mime: "IMAGE/PNG; charset=binary", buffer: Buffer.from([1]) }))
      .toBe("data:image/png;base64,AQ==");
    expect(() => referenceImageDataUrl({ mime: "text/plain", buffer: Buffer.from("x") }))
      .toThrow("不支持的角色参考图格式");
    expect(() => referenceImageDataUrl({ mime: "image/png", buffer: Buffer.alloc(0) }))
      .toThrow("角色参考图为空");
  });
});
