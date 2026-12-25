import { describe, expect, it } from "vitest";
import {
  IMAGE_RULES,
  detectCardCrop,
  isReadyCardSize,
  readFormatFromBytes,
  templateCropBox,
  type RgbaImage,
} from "../src/lib/detect";

function syntheticPromo(width = 800, height = 640, silhouetteExpand = 0): RgbaImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const box = templateCropBox(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inside =
        x >= box.x - silhouetteExpand &&
        x < box.x + box.width + silhouetteExpand &&
        y >= box.y - silhouetteExpand &&
        y < box.y + box.height + silhouetteExpand;
      // Bright halo outside, dark card border inside: coherent steps on all sides.
      const value = inside ? 28 : 222;
      const offset = (y * width + x) * 4;
      rgba[offset] = value;
      rgba[offset + 1] = value;
      rgba[offset + 2] = value;
      rgba[offset + 3] = 255;
    }
  }
  return { width, height, data: rgba };
}

function noise(width: number, height: number, seed = 123456789): RgbaImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  let state = seed;
  for (let i = 0; i < rgba.length; i += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    rgba[i] = state & 255;
    rgba[i + 1] = (state >>> 8) & 255;
    rgba[i + 2] = (state >>> 16) & 255;
    rgba[i + 3] = 255;
  }
  return { width, height, data: rgba };
}

describe("input format sniffing", () => {
  it("recognizes JPEG, PNG and WebP by magic bytes, not by filename", () => {
    expect(readFormatFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
    expect(readFormatFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("png");
    expect(readFormatFromBytes(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe("webp");
  });

  it("rejects HEIC, GIF, PDF and short garbage", () => {
    const heic = new Uint8Array(12);
    heic.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    expect(readFormatFromBytes(heic)).toBeNull();
    expect(readFormatFromBytes(new TextEncoder().encode("GIF89a....."))).toBeNull();
    expect(readFormatFromBytes(new TextEncoder().encode("%PDF-1.7"))).toBeNull();
    expect(readFormatFromBytes(new Uint8Array([0xff]))).toBeNull();
  });
});

describe("already-card-shaped inputs", () => {
  it("accepts the aspect ratios of all five reference finished-card images", () => {
    const referenceSizes = [[486, 678], [475, 658], [479, 662], [471, 655], [478, 663]];
    for (const [w, h] of referenceSizes) expect(isReadyCardSize(w, h)).toBe(true);
  });
  it("rejects landscape posters, squares and extremely tall images", () => {
    expect(isReadyCardSize(1280, 1024)).toBe(false);
    expect(isReadyCardSize(1052, 842)).toBe(false);
    expect(isReadyCardSize(600, 600)).toBe(false);
    expect(IMAGE_RULES.readyAspectMin).toBe(0.68);
    expect(isReadyCardSize(680, 1000)).toBe(true);
    expect(isReadyCardSize(679, 1000)).toBe(false);
    expect(isReadyCardSize(750, 1000)).toBe(true);
    expect(isReadyCardSize(751, 1000)).toBe(false);
  });
});

describe("official promo automatic crop", () => {
  it("maps the normalized reveal template to the exact reference bounds", () => {
    expect(templateCropBox(1280, 1024)).toEqual({ x: 152, y: 151, width: 471, height: 656 });
    expect(templateCropBox(1052, 842)).toEqual({ x: 125, y: 124, width: 387, height: 540 });
  });

  it("finds the card without being told any per-image coordinates", () => {
    for (const [w, h] of [[1280, 1024], [1052, 842], [1024, 819], [960, 768], [800, 640]]) {
      const result = detectCardCrop(syntheticPromo(w, h));
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.kind).toBe("official-promo");
        expect(result.box).toEqual(templateCropBox(w, h));
        expect(result.confidence).toBeGreaterThan(50);
      }
    }
  });

  it("rejects blank, random-noise, portrait and non-official aspect images", () => {
    const blank = syntheticPromo();
    (blank.data as Uint8ClampedArray).fill(180);
    expect(detectCardCrop(blank)).toEqual({ ok: false, code: "no-confident-card" });
    expect(detectCardCrop(noise(800, 640))).toEqual({ ok: false, code: "no-confident-card" });
    for (let seed = 1; seed <= 12; seed += 1) {
      expect(detectCardCrop(noise(800, 640, seed)), `random noise seed ${seed}`).toEqual({ ok: false, code: "no-confident-card" });
    }
    expect(detectCardCrop(syntheticPromo(640, 800))).toEqual({ ok: false, code: "not-landscape" });
    expect(detectCardCrop(syntheticPromo(800, 500))).toEqual({ ok: false, code: "unsupported-aspect" });
  });

  it("rejects tiny inputs before attempting a low-confidence crop", () => {
    expect(detectCardCrop(syntheticPromo(320, 256))).toEqual({ ok: false, code: "no-confident-card" });
  });

  it("recognizes the same silhouette after resampling or halo spread shifts an edge by a few pixels", () => {
    // Regression for phone/messaging-size copies: a non-integer downscale can
    // move a weak pale border by 2–3 px from the rounded nominal location.
    for (const [width, height] of [[1080, 864], [1200, 960], [960, 768], [720, 576], [640, 512]]) {
      for (const expand of [1, 2, 3]) {
        const result = detectCardCrop(syntheticPromo(width, height, expand));
        expect(result.ok, `${width}×${height}, shifted ${expand}px`).toBe(true);
        if (result.ok) expect(result.box).toEqual(templateCropBox(width, height));
      }
    }
  });

  it("keeps the tolerance narrow and still rejects a boundary far from the official layout", () => {
    // A rectangle far from the normalized official silhouette must not match.
    expect(detectCardCrop(syntheticPromo(1080, 864, 8))).toEqual({ ok: false, code: "no-confident-card" });
  });
});
