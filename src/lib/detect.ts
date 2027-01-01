import type { InputFormat } from "./spec";
import { findCenteredPosterCard, findPortraitScreenshotCard } from "./portrait-detect";

/**
 * Card detection.
 *
 * Three input kinds are supported:
 *  1. Already card-shaped portrait images — used as a whole card, untouched.
 *  2. The upright, rounded card embedded in a publisher's landscape promo —
 *     the old fixed reveal template first, then a generic centered RGB-outline
 *     fallback for other game publishers' colorful poster layouts.
 *  3. A complete, upright card at any position inside a portrait screenshot —
 *     found by the background-colour/component recognizer in portrait-detect.
 *
 * The second recognizer does not use per-image coordinates. It measures
 * coherent colour transitions along the four edges of the normalized reveal
 * layout, after checking the poster's aspect ratio. Each side searches a tiny
 * tolerance band around its expected position: pale borders on white/yellow
 * cards have a weak outer step, and saving through a phone or messaging app
 * can spread that step over a neighbouring pixel after non-integer resizing.
 * A photo or unrelated screenshot that merely happens to have a similar shape
 * fails those checks and is rejected. We prefer a visible rejection over a
 * plausible bad crop.
 */

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA, row-major, same layout as Canvas ImageData. */
  data: ArrayLike<number>;
}

export interface CropBox {
  /** Left pixel, inclusive. */
  x: number;
  /** Top pixel, inclusive. */
  y: number;
  width: number;
  height: number;
}

export type DetectResult =
  | {
      ok: true;
      box: CropBox;
      kind: "official-promo" | "portrait-screenshot";
      confidence: number;
    }
  | {
      ok: false;
      code: "not-landscape" | "unsupported-aspect" | "no-confident-card";
    };

export const IMAGE_RULES = {
  readyAspectMin: 0.68,
  readyAspectMax: 0.75,
  /** Official promo canvases are 1280×1024, or a proportional downscale. */
  posterAspect: 1280 / 1024,
  posterAspectTolerance: 0.03,
  /** Fractions of the normalized 1280×1024 reveal template. */
  template: {
    left: 152 / 1280,
    rightExclusive: 623 / 1280,
    top: 151 / 1024,
    bottomExclusive: 807 / 1024,
  },
  cornerOmissionFraction: 0.06,
  minConfidence: 4.5,
  minSideMean: 1.5,
  minCoherence: 0.72,
} as const;

/** True when the image itself already fills a standard trading-card shape. */
export function isReadyCardSize(width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false;
  const aspect = width / height;
  return aspect >= IMAGE_RULES.readyAspectMin && aspect <= IMAGE_RULES.readyAspectMax;
}

export function readFormatFromBytes(bytes: Uint8Array): InputFormat | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "jpg";
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= png.length && png.every((byte, index) => bytes[index] === byte)) {
    return "png";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

interface SideStats {
  /** Signed mean luminance step along the side. */
  mean: number;
  /** Absolute mean: how strong is the coherent edge? */
  magnitude: number;
  /** |sum of steps| / sum of absolute steps. Random texture cancels out. */
  coherence: number;
}

/**
 * Crop bounds for the official promo layout at a given canvas size.
 * Returned box is right/bottom-exclusive.
 */
export function templateCropBox(width: number, height: number): CropBox {
  const x0 = Math.round(width * IMAGE_RULES.template.left);
  const x1 = Math.round(width * IMAGE_RULES.template.rightExclusive);
  const y0 = Math.round(height * IMAGE_RULES.template.top);
  const y1 = Math.round(height * IMAGE_RULES.template.bottomExclusive);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function detectOfficialTemplate(image: RgbaImage): DetectResult {
  const { width, height, data } = image;
  if (width < 640 || height < 480) return { ok: false, code: "no-confident-card" };
  if (width <= height) return { ok: false, code: "not-landscape" };
  const aspect = width / height;
  if (Math.abs(aspect - IMAGE_RULES.posterAspect) > IMAGE_RULES.posterAspectTolerance) {
    return { ok: false, code: "unsupported-aspect" };
  }
  if (data.length < width * height * 4) return { ok: false, code: "no-confident-card" };

  const box = templateCropBox(width, height);
  const { x: x0, y: y0, width: bw, height: bh } = box;
  if (x0 < 2 || y0 < 2 || x0 + bw >= width || y0 + bh >= height) {
    return { ok: false, code: "no-confident-card" };
  }
  const lum = new Float32Array(width * height);
  for (let pixel = 0, offset = 0; pixel < lum.length; pixel += 1, offset += 4) {
    lum[pixel] = 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
  }

  const my = Math.max(2, Math.round(IMAGE_RULES.cornerOmissionFraction * bh));
  const mx = Math.max(2, Math.round(IMAGE_RULES.cornerOmissionFraction * bw));
  const startY = y0 + my;
  const endY = y0 + bh - my;
  const startX = x0 + mx;
  const endX = x0 + bw - mx;

  // The boundaries are the pixel pairs just outside/inside the rounded card.
  // Accumulate outside-minus-inside luminance steps directly, avoiding large
  // intermediate gradient arrays on memory-constrained phones.
  function verticalBoundary(insideX: number, outsideX: number): SideStats {
    let sum = 0;
    let abs = 0;
    for (let y = startY; y < endY; y += 1) {
      const row = y * width;
      const step = lum[row + outsideX] - lum[row + insideX];
      sum += step;
      abs += Math.abs(step);
    }
    const count = endY - startY;
    return { mean: sum / count, magnitude: Math.abs(sum) / count, coherence: abs === 0 ? 0 : Math.abs(sum) / abs };
  }
  function horizontalBoundary(insideY: number, outsideY: number): SideStats {
    let sum = 0;
    let abs = 0;
    const insideRow = insideY * width;
    const outsideRow = outsideY * width;
    for (let x = startX; x < endX; x += 1) {
      const step = lum[outsideRow + x] - lum[insideRow + x];
      sum += step;
      abs += Math.abs(step);
    }
    const count = endX - startX;
    return { mean: sum / count, magnitude: Math.abs(sum) / count, coherence: abs === 0 ? 0 : Math.abs(sum) / abs };
  }

  // At the 1280-pixel reference width the real silhouette of some pale-bordered
  // cards sits up to three pixels inside the normalized nominal edge. Keep a
  // resolution-proportional tolerance, and prefer the closest-to-nominal
  // position on ties. The returned crop box stays the validated template box.
  const searchRadius = Math.max(3, Math.round(width / 400));
  function bestBoundaryAt(sample: (offset: number) => SideStats): SideStats {
    let best = sample(0);
    let bestQuality = best.magnitude * best.coherence;
    for (let distance = 1; distance <= searchRadius; distance += 1) {
      for (const offset of [-distance, distance]) {
        const candidate = sample(offset);
        const quality = candidate.magnitude * candidate.coherence;
        if (quality > bestQuality + 1e-9) {
          best = candidate;
          bestQuality = quality;
        }
      }
    }
    return best;
  }
  const sides = [
    bestBoundaryAt((offset) => verticalBoundary(x0 + offset, x0 + offset - 1)),
    bestBoundaryAt((offset) => verticalBoundary(x0 + bw - 1 + offset, x0 + bw + offset)),
    bestBoundaryAt((offset) => horizontalBoundary(y0 + offset, y0 + offset - 1)),
    bestBoundaryAt((offset) => horizontalBoundary(y0 + bh - 1 + offset, y0 + bh + offset)),
  ];
  const confidence = Math.pow(
    sides.reduce((product, side) => product * Math.max(side.magnitude, 1e-6), 1),
    1 / 4,
  );
  const minMagnitude = Math.min(...sides.map((side) => side.magnitude));
  const minCoherence = Math.min(...sides.map((side) => side.coherence));
  if (
    confidence < IMAGE_RULES.minConfidence ||
    minMagnitude < IMAGE_RULES.minSideMean ||
    minCoherence < IMAGE_RULES.minCoherence
  ) {
    return { ok: false, code: "no-confident-card" };
  }
  return { ok: true, box, kind: "official-promo", confidence: Math.round(confidence * 10) / 10 };
}

/**
 * Detect a card to print. A ready card never reaches this function (the
 * browser processor uses its bytes directly). Landscape posters use the
 * strict official-template recognizer; portrait screenshots fall back to the
 * generalized finder that learns the local background and locates one
 * compact card-shaped object at any position.
 */
export function detectCardCrop(image: RgbaImage): DetectResult {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0) return { ok: false, code: "no-confident-card" };
  if (data.length < width * height * 4) return { ok: false, code: "no-confident-card" };
  const aspect = width / height;
  const looksLikeOfficialPoster =
    width > height && Math.abs(aspect - IMAGE_RULES.posterAspect) <= IMAGE_RULES.posterAspectTolerance;
  if (width >= 640 && height >= 480 && looksLikeOfficialPoster) {
    const official = detectOfficialTemplate(image);
    if (official.ok) return official;
    const centered = findCenteredPosterCard(image);
    if (centered) return { ok: true, box: centered.box, kind: "portrait-screenshot", confidence: centered.confidence };
    return official;
  }
  const found = findPortraitScreenshotCard(image);
  if (found) {
    // A near-square decorated canvas can have an inner high-contrast content
    // box (precisely card-shaped) that the colour-mask / luma detectors accept
    // before seeing the complete outer card. Retry the same validated RGB
    // silhouette search used for promo posters and prefer it only when it
    // contains the old box and recovers a meaningfully larger complete card.
    if (width < height && width / height >= 0.8) {
      const outer = findCenteredPosterCard(image);
      const contains = outer
        && outer.box.x <= found.box.x && outer.box.y <= found.box.y
        && outer.box.x + outer.box.width >= found.box.x + found.box.width
        && outer.box.y + outer.box.height >= found.box.y + found.box.height;
      const areaGain = outer ? (outer.box.width * outer.box.height) / (found.box.width * found.box.height) : 1;
      if (outer && contains && areaGain >= 1.03) {
        return { ok: true, box: outer.box, kind: "portrait-screenshot", confidence: outer.confidence };
      }
    }
    return {
      ok: true,
      box: found.box,
      kind: "portrait-screenshot",
      confidence: found.confidence,
    };
  }
  if (width < 640 || height < 480) return { ok: false, code: "no-confident-card" };
  if (width <= height) return { ok: false, code: "not-landscape" };
  if (Math.abs(aspect - IMAGE_RULES.posterAspect) > IMAGE_RULES.posterAspectTolerance) {
    return { ok: false, code: "unsupported-aspect" };
  }
  return { ok: false, code: "no-confident-card" };
}
