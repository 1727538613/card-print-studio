/**
 * Best-effort card finder for portrait screenshots.
 *
 * A screenshot may contain one upright, complete card at any position and in
 * either orientation: a guide screenshot with titles and captions, a phone
 * gallery image, a close-up with a glow around the card, a landscape game
 * screenshot, and so on. This detector does not know any fixed template
 * coordinates. It learns the dominant colours around the screenshot border,
 * separates large foreground objects from that background, and keeps only a
 * compact card-shaped component with real artwork inside. A boundary snap then
 * recovers dark frames, bright metallic rims or edge-touching cards that a
 * colour threshold alone can miss.
 *
 * It is deliberately conservative: if several objects compete, if the shape
 * is not close to a trading-card ratio, if it is clipped by an image edge, or
 * if the interior is flat UI rather than card-like artwork, it returns null.
 * The caller shows the normal visible rejection instead of guessing a crop.
 */

export interface PortraitImage {
  width: number;
  height: number;
  /** RGBA, row-major, same layout as Canvas ImageData. */
  data: ArrayLike<number>;
}

export interface PortraitBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PortraitMatch {
  box: PortraitBox;
  /**
   * Heuristic foreground fill percentage for diagnostics, not a probability.
   * UI code only relies on a match being present.
   */
  confidence: number;
}

export const PORTRAIT_RULES = {
  /** Small images do not have enough pixels for both outline and artwork. */
  minImageWidth: 240,
  minImageHeight: 320,
  /** Clamp only for tiny cards; the card must still be a useful share of width. */
  minCardWidth: 120,
  minCardWidthFraction: 0.18,
  minCardHeight: 160,
  /** Standard trading-card proportion; screenshots should stay close to it. */
  cardAspectMin: 0.66,
  cardAspectMax: 0.75,
  preferredAspect: 0.715,
  /** Avoid clipping: a complete card needs a small margin on every side. */
  edgeInset: 2,
  /** The component's area divided by its bounding rectangle. */
  minFill: 0.42,
  /** A flat coloured panel is not a card, even if its proportions match. */
  minInteriorLumaStdDev: 14,
  minInteriorGradient: 1.6,
  /** Background colour model sampled from this fraction around the border. */
  borderFraction: 0.02,
  borderMinPixels: 8,
  clusters: 12,
  iterations: 20,
  /** Euclidean RGB distance from the nearest background colour. */
  foregroundDistance: 25,
  /** Independent deterministic restarts; agreement is required across two. */
  seeds: [1, 2, 3, 4] as readonly number[],
  /** Refinement: snap an interior shortcut to the outer card frame. */
  refineMaxOutFraction: 0.08,
  refineMinEdgeMean: 3,
  refineMinCoherence: 0.8,
  refineMinAspectGain: 0.001,
  refineGoodAspectTolerance: 0.005,
  /** A card on a soft outer glow has no sharp line; tighten at half-height. */
  softHaloMaxGradient: 24,
  /** If the coarse boundary is this soft, snap inward to the first hard RGB edge. */
  softHaloSnapBoundaryMax: 18,
  softHaloSnapMinEdge: 18,
  softHaloSnapMaxLuma: 12,
  softHaloSnapRadiusFraction: 0.2,
  /** A colour-mask silhouette must have reasonably continuous straight sides. */
  edgeSupportMinStep: 3,
  edgeSupportMinAverage: 0.8,
  /**
   * A true full-width card has the same top/bottom transition at both side
   * margins. A central UI banner leaves the side margins unchanged.
   */
  spanningMinSideEdge: 4,
  spanningMinSideEdgeRatio: 0.15,
  /** Rounded corners still change the side pixels just inside vs outside. */
  spanningMinCornerContrast: 20,
  /** Rectangular bright-frame fallback for dense game screenshots. */
  framedPeakMinScore: 12,
  framedMinCoherence: 0.65,
  framedMinEdgeScore: 8,
  framedMinGeomean: 24,
  framedSupportStep: 6,
  framedMinEdgeCoverage: 0.85,
  /** Nearby decorative outlines can score marginally higher; use a mild
   * standard-proportion prior only to resolve such near-ties. */
  framedAspectPenalty: 8,
  framedMaxCenterOffsetFraction: 0.12,
  framedExpandFraction: 0.1,
  framedExpandMinRatio: 0.45,
  framedExpandBandDepth: 8,
  framedExpandMinContrast: 15,
  framedExpandMinSupportDepths: 5,
  /** Centered rounded cards in landscape promos from other game publishers. */
  posterRgbMinLineScore: 30,
  posterRgbMinLineCoherence: 0.75,
  posterRgbMinSideMagnitude: 20,
  posterRgbMinSideCoherence: 0.72,
  posterRgbMinLocalizationRatio: 2.5,
  posterRgbCenterToleranceFraction: 0.08,
} as const;

interface BoxCandidate {
  box: PortraitBox;
  area: number;
  fill: number;
}

/** Small deterministic PRNG so a screenshot always produces the same crop. */
function mulberry32(seed: number): () => number {
  let value = seed | 0;
  return () => {
    value = (value + 0x6d2b79f5) | 0;
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function collectBorderOffsets(width: number, height: number, maxThickness = Number.POSITIVE_INFINITY): number[] {
  const thickness = Math.min(maxThickness, Math.max(
    PORTRAIT_RULES.borderMinPixels,
    Math.round(Math.min(width, height) * PORTRAIT_RULES.borderFraction),
  ));
  const offsets: number[] = [];
  for (let y = 0; y < thickness; y += 1) {
    for (let x = 0; x < width; x += 1) offsets.push((y * width + x) * 4);
  }
  for (let y = height - thickness; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) offsets.push((y * width + x) * 4);
  }
  for (let y = thickness; y < height - thickness; y += 1) {
    for (let x = 0; x < thickness; x += 1) offsets.push((y * width + x) * 4);
    for (let x = width - thickness; x < width; x += 1) offsets.push((y * width + x) * 4);
  }
  return offsets;
}

/** Deterministic k-means over a subsample of border pixels. */
function learnBorderColours(data: ArrayLike<number>, border: readonly number[], seed: number): Float32Array {
  const count = border.length;
  const clusters = PORTRAIT_RULES.clusters;
  const samples = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    const offset = border[index];
    samples[index * 3] = data[offset];
    samples[index * 3 + 1] = data[offset + 1];
    samples[index * 3 + 2] = data[offset + 2];
  }
  const random = mulberry32(seed);
  const centres = new Float32Array(clusters * 3);
  for (let cluster = 0; cluster < clusters; cluster += 1) {
    const offset = border[Math.floor(random() * count)];
    centres[cluster * 3] = data[offset];
    centres[cluster * 3 + 1] = data[offset + 1];
    centres[cluster * 3 + 2] = data[offset + 2];
  }
  const owners = new Uint8Array(count);
  for (let iteration = 0; iteration < PORTRAIT_RULES.iterations; iteration += 1) {
    let moved = 0;
    for (let index = 0; index < count; index += 1) {
      const r = samples[index * 3];
      const g = samples[index * 3 + 1];
      const b = samples[index * 3 + 2];
      let bestDistance = Number.POSITIVE_INFINITY;
      let best = 0;
      for (let cluster = 0; cluster < clusters; cluster += 1) {
        const dr = r - centres[cluster * 3];
        const dg = g - centres[cluster * 3 + 1];
        const db = b - centres[cluster * 3 + 2];
        const distance = dr * dr + dg * dg + db * db;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = cluster;
        }
      }
      if (owners[index] !== best) {
        owners[index] = best;
        moved += 1;
      }
    }
    const sums = new Float64Array(clusters * 3);
    const sizes = new Uint32Array(clusters);
    for (let index = 0; index < count; index += 1) {
      const cluster = owners[index];
      sums[cluster * 3] += samples[index * 3];
      sums[cluster * 3 + 1] += samples[index * 3 + 1];
      sums[cluster * 3 + 2] += samples[index * 3 + 2];
      sizes[cluster] += 1;
    }
    for (let cluster = 0; cluster < clusters; cluster += 1) {
      if (sizes[cluster] === 0) continue;
      centres[cluster * 3] = sums[cluster * 3] / sizes[cluster];
      centres[cluster * 3 + 1] = sums[cluster * 3 + 1] / sizes[cluster];
      centres[cluster * 3 + 2] = sums[cluster * 3 + 2] / sizes[cluster];
    }
    if (moved === 0) break;
  }
  return centres;
}

function nearestBackgroundDistance(data: ArrayLike<number>, width: number, height: number, centres: Float32Array): Float32Array {
  const clusters = centres.length / 3;
  const distances = new Float32Array(width * height);
  for (let pixel = 0, offset = 0; pixel < distances.length; pixel += 1, offset += 4) {
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    let best = Number.POSITIVE_INFINITY;
    for (let cluster = 0; cluster < clusters; cluster += 1) {
      const dr = r - centres[cluster * 3];
      const dg = g - centres[cluster * 3 + 1];
      const db = b - centres[cluster * 3 + 2];
      const distance = dr * dr + dg * dg + db * db;
      if (distance < best) best = distance;
    }
    distances[pixel] = best;
  }
  return distances;
}

function interiorLooksLikeArtwork(
  image: PortraitImage,
  box: PortraitBox,
): boolean {
  const insetX = Math.max(3, Math.round(box.width * 0.08));
  const insetY = Math.max(3, Math.round(box.height * 0.08));
  const startX = box.x + insetX;
  const endX = box.x + box.width - insetX;
  const startY = box.y + insetY;
  const endY = box.y + box.height - insetY;
  const columns = endX - startX;
  const rows = endY - startY;
  if (columns < 8 || rows < 8) return false;
  const luminance = new Float32Array(columns * rows);
  let sum = 0;
  let sumSquares = 0;
  for (let y = 0; y < rows; y += 1) {
    let offset = ((startY + y) * image.width + startX) * 4;
    for (let x = 0; x < columns; x += 1) {
      const luma = 0.2126 * image.data[offset] + 0.7152 * image.data[offset + 1] + 0.0722 * image.data[offset + 2];
      luminance[y * columns + x] = luma;
      sum += luma;
      sumSquares += luma * luma;
      offset += 4;
    }
  }
  const count = columns * rows;
  const mean = sum / count;
  const variance = Math.max(0, sumSquares / count - mean * mean);
  if (Math.sqrt(variance) < PORTRAIT_RULES.minInteriorLumaStdDev) return false;
  let gradient = 0;
  let transitions = 0;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const value = luminance[y * columns + x];
      if (x > 0) {
        gradient += Math.abs(value - luminance[y * columns + x - 1]);
        transitions += 1;
      }
      if (y > 0) {
        gradient += Math.abs(value - luminance[(y - 1) * columns + x]);
        transitions += 1;
      }
    }
  }
  return gradient / transitions >= PORTRAIT_RULES.minInteriorGradient;
}

/**
 * Find one large, upright rounded card centered on a landscape promo poster
 * or a near-square decorated card canvas.
 * Luminance polarity is deliberately not assumed: many non-Yu-Gi-Oh promo
 * layouts place a red/multicolour card on a bright teal graphic background, so
 * one side can become brighter while another becomes darker. The silhouette
 * is instead recognized by a coherent RGB-vector step on all four sides,
 * confined to the card's own span (a decorative background stripe continues
 * outside it and is rejected). Among valid nested outlines the outermost one
 * wins, so inner artwork / metallic sub-frames cannot beat the full card.
 */
export function findCenteredPosterCard(image: PortraitImage): PortraitMatch | null {
  const { width, height, data } = image;
  if (width < 640 || height < 480 || data.length < width * height * 4) return null;
  const rowScore = new Float32Array(height);
  const rowCoherence = new Float32Array(height);
  const colScore = new Float32Array(width);
  const colCoherence = new Float32Array(width);
  const bandX0 = Math.round(width * 0.3);
  const bandX1 = Math.round(width * 0.7);
  const bandY0 = Math.round(height * 0.3);
  const bandY1 = Math.round(height * 0.7);
  if (bandX1 - bandX0 < 32 || bandY1 - bandY0 < 32) return null;
  for (let y = 1; y < height; y += 1) {
    let sr = 0; let sg = 0; let sb = 0; let absolute = 0;
    for (let x = bandX0; x < bandX1; x += 1) {
      const offset = (y * width + x) * 4;
      const previous = offset - width * 4;
      const dr = data[offset] - data[previous];
      const dg = data[offset + 1] - data[previous + 1];
      const db = data[offset + 2] - data[previous + 2];
      sr += dr; sg += dg; sb += db;
      absolute += Math.sqrt(dr * dr + dg * dg + db * db);
    }
    const count = bandX1 - bandX0;
    const magnitude = Math.sqrt(sr * sr + sg * sg + sb * sb) / count;
    const coherence = absolute > 0 ? Math.sqrt(sr * sr + sg * sg + sb * sb) / absolute : 0;
    rowCoherence[y] = coherence;
    rowScore[y] = magnitude * coherence;
  }
  for (let x = 1; x < width; x += 1) {
    let sr = 0; let sg = 0; let sb = 0; let absolute = 0;
    for (let y = bandY0; y < bandY1; y += 1) {
      const offset = (y * width + x) * 4;
      const previous = offset - 4;
      const dr = data[offset] - data[previous];
      const dg = data[offset + 1] - data[previous + 1];
      const db = data[offset + 2] - data[previous + 2];
      sr += dr; sg += dg; sb += db;
      absolute += Math.sqrt(dr * dr + dg * dg + db * db);
    }
    const count = bandY1 - bandY0;
    const magnitude = Math.sqrt(sr * sr + sg * sg + sb * sb) / count;
    const coherence = absolute > 0 ? Math.sqrt(sr * sr + sg * sg + sb * sb) / absolute : 0;
    colCoherence[x] = coherence;
    colScore[x] = magnitude * coherence;
  }
  const peaksOf = (scores: Float32Array, coherence: Float32Array, limit: number): number[] => {
    const peaks: number[] = [];
    for (let index = 2; index < scores.length - 2; index += 1) {
      const score = scores[index];
      if (score < PORTRAIT_RULES.posterRgbMinLineScore || coherence[index] < PORTRAIT_RULES.posterRgbMinLineCoherence) continue;
      let localMaximum = true;
      for (let near = index - 2; near <= index + 2; near += 1) if (scores[near] > score) localMaximum = false;
      if (localMaximum) peaks.push(index);
    }
    return peaks.sort((a, b) => scores[b] - scores[a]).slice(0, limit);
  };
  const rowPeaks = peaksOf(rowScore, rowCoherence, 24);
  const colPeaks = peaksOf(colScore, colCoherence, 24);
  if (rowPeaks.length < 2 || colPeaks.length < 2) return null;
  interface SideEvidence { magnitude: number; coherence: number; absolute: number }
  const horizontalSide = (boundary: number, start: number, end: number): SideEvidence => {
    let sr = 0; let sg = 0; let sb = 0; let absolute = 0;
    for (let x = start; x < end; x += 1) {
      const inside = (boundary * width + x) * 4;
      const outside = ((boundary - 1) * width + x) * 4;
      const dr = data[inside] - data[outside];
      const dg = data[inside + 1] - data[outside + 1];
      const db = data[inside + 2] - data[outside + 2];
      sr += dr; sg += dg; sb += db;
      absolute += Math.sqrt(dr * dr + dg * dg + db * db);
    }
    const count = Math.max(1, end - start);
    const magnitude = Math.sqrt(sr * sr + sg * sg + sb * sb) / count;
    return { magnitude, coherence: absolute > 0 ? Math.sqrt(sr * sr + sg * sg + sb * sb) / absolute : 0, absolute: absolute / count };
  };
  const verticalSide = (boundary: number, start: number, end: number): SideEvidence => {
    let sr = 0; let sg = 0; let sb = 0; let absolute = 0;
    for (let y = start; y < end; y += 1) {
      const inside = (y * width + boundary) * 4;
      const outside = inside - 4;
      const dr = data[inside] - data[outside];
      const dg = data[inside + 1] - data[outside + 1];
      const db = data[inside + 2] - data[outside + 2];
      sr += dr; sg += dg; sb += db;
      absolute += Math.sqrt(dr * dr + dg * dg + db * db);
    }
    const count = Math.max(1, end - start);
    const magnitude = Math.sqrt(sr * sr + sg * sg + sb * sb) / count;
    return { magnitude, coherence: absolute > 0 ? Math.sqrt(sr * sr + sg * sg + sb * sb) / absolute : 0, absolute: absolute / count };
  };
  /** Mean per-pixel RGB step just beyond both ends of the candidate side. */
  const horizontalFlank = (boundary: number, cardStart: number, cardEnd: number): number => {
    const reach = Math.round((cardEnd - cardStart) * 0.2);
    const low = Math.max(Math.round(width * 0.03), cardStart - reach);
    const high = Math.min(Math.round(width * 0.97), cardEnd + reach);
    let total = 0; let count = 0;
    for (let x = low; x < high; x += 1) {
      if (x >= cardStart && x < cardEnd) continue;
      const inside = (boundary * width + x) * 4;
      const outside = ((boundary - 1) * width + x) * 4;
      const dr = data[inside] - data[outside];
      const dg = data[inside + 1] - data[outside + 1];
      const db = data[inside + 2] - data[outside + 2];
      total += Math.sqrt(dr * dr + dg * dg + db * db);
      count += 1;
    }
    return count > 0 ? total / count : 0;
  };
  const verticalFlank = (boundary: number, cardStart: number, cardEnd: number): number => {
    const reach = Math.round((cardEnd - cardStart) * 0.2);
    const low = Math.max(Math.round(height * 0.03), cardStart - reach);
    const high = Math.min(Math.round(height * 0.97), cardEnd + reach);
    let total = 0; let count = 0;
    for (let y = low; y < high; y += 1) {
      if (y >= cardStart && y < cardEnd) continue;
      const inside = (y * width + boundary) * 4;
      const outside = inside - 4;
      const dr = data[inside] - data[outside];
      const dg = data[inside + 1] - data[outside + 1];
      const db = data[inside + 2] - data[outside + 2];
      total += Math.sqrt(dr * dr + dg * dg + db * db);
      count += 1;
    }
    return count > 0 ? total / count : 0;
  };
  let best: { box: PortraitBox; area: number; score: number } | null = null;
  for (const top of rowPeaks) {
    for (const bottom of rowPeaks) {
      const boxHeight = bottom - top;
      if (bottom <= top || boxHeight < height * 0.4 || boxHeight > height * 0.97) continue;
      for (const left of colPeaks) {
        for (const right of colPeaks) {
          const boxWidth = right - left;
          if (right <= left || boxWidth < width * 0.25 || boxWidth > width * 0.85) continue;
          const aspect = boxWidth / boxHeight;
          if (aspect < PORTRAIT_RULES.cardAspectMin || aspect > PORTRAIT_RULES.cardAspectMax) continue;
          if (Math.abs((left + right) / 2 - width / 2) > width * PORTRAIT_RULES.posterRgbCenterToleranceFraction) continue;
          if (Math.abs((top + bottom) / 2 - height / 2) > height * PORTRAIT_RULES.posterRgbCenterToleranceFraction) continue;
          const marginX = Math.max(4, Math.round(boxWidth * 0.08));
          const marginY = Math.max(4, Math.round(boxHeight * 0.08));
          const topSide = horizontalSide(top, left + marginX, right - marginX);
          const bottomSide = horizontalSide(bottom, left + marginX, right - marginX);
          const leftSide = verticalSide(left, top + marginY, bottom - marginY);
          const rightSide = verticalSide(right, top + marginY, bottom - marginY);
          const sides = [topSide, bottomSide, leftSide, rightSide];
          if (sides.some((side) => side.magnitude < PORTRAIT_RULES.posterRgbMinSideMagnitude || side.coherence < PORTRAIT_RULES.posterRgbMinSideCoherence)) continue;
          const flanks = [
            horizontalFlank(top, left, right),
            horizontalFlank(bottom, left, right),
            verticalFlank(left, top, bottom),
            verticalFlank(right, top, bottom),
          ];
          if (sides.some((side, index) => side.absolute < flanks[index] * PORTRAIT_RULES.posterRgbMinLocalizationRatio)) continue;
          const box = { x: left, y: top, width: boxWidth, height: boxHeight };
          if (!interiorLooksLikeArtwork(image, box)) continue;
          const geometric = Math.pow(sides.reduce((product, side) => product * Math.max(side.magnitude, 1e-6), 1), 0.25);
          const score = geometric / (1 + PORTRAIT_RULES.framedAspectPenalty * Math.abs(aspect - PORTRAIT_RULES.preferredAspect));
          const area = boxWidth * boxHeight;
          if (!best || area > best.area || (area === best.area && score > best.score)) best = { box, area, score };
        }
      }
    }
  }
  return best ? { box: best.box, confidence: Math.round(best.score) } : null;
}

function candidateFromComponent(
  image: PortraitImage,
  area: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): BoxCandidate | null {
  const width = x1 - x0 + 1;
  const height = y1 - y0 + 1;
  const inset = PORTRAIT_RULES.edgeInset;
  if (x0 < inset || y0 < inset || x1 >= image.width - inset || y1 >= image.height - inset) return null;
  const minWidth = Math.max(PORTRAIT_RULES.minCardWidth, Math.round(image.width * PORTRAIT_RULES.minCardWidthFraction));
  if (width < minWidth || height < PORTRAIT_RULES.minCardHeight) return null;
  const aspect = width / height;
  if (aspect < PORTRAIT_RULES.cardAspectMin || aspect > PORTRAIT_RULES.cardAspectMax) return null;
  const fill = area / (width * height);
  if (fill < PORTRAIT_RULES.minFill) return null;
  const box = { x: x0, y: y0, width, height };
  if (!interiorLooksLikeArtwork(image, box)) return null;
  return { box, area, fill };
}

/**
 * Return the largest valid candidate for one colour model. If two sizeable
 * candidates compete, the screenshot is ambiguous and this restart abstains.
 */
function candidatesForRestart(image: PortraitImage, centres: Float32Array): BoxCandidate[] {
  const { width, height, data } = image;
  const distances = nearestBackgroundDistance(data, width, height, centres);
  const foreground = new Uint8Array(width * height);
  const thresholdSquared = PORTRAIT_RULES.foregroundDistance ** 2;
  for (let pixel = 0; pixel < foreground.length; pixel += 1) {
    if (distances[pixel] > thresholdSquared) foreground[pixel] = 1;
  }
  const seen = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  const minComponentArea = Math.max(3000, Math.round(width * height * 0.006));
  let candidates: BoxCandidate[] = [];
  for (let start = 0; start < foreground.length; start += 1) {
    if (foreground[start] === 0 || seen[start] === 1) continue;
    let top = 0;
    stack[top] = start;
    top += 1;
    seen[start] = 1;
    let area = 0;
    let x0 = width;
    let x1 = 0;
    let y0 = height;
    let y1 = 0;
    while (top > 0) {
      top -= 1;
      const pixel = stack[top];
      const x = pixel % width;
      const y = (pixel - x) / width;
      area += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0) {
        const next = pixel - 1;
        if (foreground[next] === 1 && seen[next] === 0) {
          seen[next] = 1;
          stack[top] = next;
          top += 1;
        }
      }
      if (x < width - 1) {
        const next = pixel + 1;
        if (foreground[next] === 1 && seen[next] === 0) {
          seen[next] = 1;
          stack[top] = next;
          top += 1;
        }
      }
      if (y > 0) {
        const next = pixel - width;
        if (foreground[next] === 1 && seen[next] === 0) {
          seen[next] = 1;
          stack[top] = next;
          top += 1;
        }
      }
      if (y < height - 1) {
        const next = pixel + width;
        if (foreground[next] === 1 && seen[next] === 0) {
          seen[next] = 1;
          stack[top] = next;
          top += 1;
        }
      }
    }
    if (area < minComponentArea) continue;
    const candidate = candidateFromComponent(image, area, x0, y0, x1, y1);
    if (candidate) candidates.push(candidate);
  }
  candidates.sort((a, b) => b.area - a.area);
  if (candidates.length === 0) return [];
  candidates = candidates.filter((candidate) => candidate.area >= candidates[0].area * 0.55);
  return candidates.length === 1 ? candidates : [];
}

function intersectionOverUnion(a: PortraitBox, b: PortraitBox): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return 0;
  const intersection = (right - left) * (bottom - top);
  const union = a.width * a.height + b.width * b.height - intersection;
  return union > 0 ? intersection / union : 0;
}

function lumaPlane(image: PortraitImage): Float32Array {
  const { width, height, data } = image;
  const luminance = new Float32Array(width * height);
  for (let pixel = 0, offset = 0; pixel < luminance.length; pixel += 1, offset += 4) {
    luminance[pixel] = 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
  }
  return luminance;
}

/**
 * Final safety check for a colour-mask silhouette: one card has a mostly
 * continuous straight outline on every side. The bounding box of several
 * overlapping cards has real edges only along segments (where their different
 * silhouettes happen to align), with gaps elsewhere. Transparent official
 * renders keep their existing alpha-outline path and are not judged by this
 * opaque-screenshot rule.
 */
export function hasSupportedCardOutline(image: PortraitImage, box: PortraitBox): boolean {
  const { width, height, data } = image;
  for (let pixel = 3; pixel < data.length; pixel += 4) {
    if (data[pixel] < 250) return true;
  }
  if (box.width < 32 || box.height < 32) return false;
  const luminance = lumaPlane(image);
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const marginX = Math.max(4, Math.round(box.width * 0.08));
  const marginY = Math.max(4, Math.round(box.height * 0.08));
  if (right - marginX <= box.x + marginX || bottom - marginY <= box.y + marginY) return false;
  const coverageAlong = (boundary: number, start: number, end: number, horizontal: boolean): number => {
    let supported = 0;
    let count = 0;
    for (let t = start; t < end; t += 1) {
      const step = horizontal
        ? luminance[boundary * width + t] - luminance[(boundary - 1) * width + t]
        : luminance[t * width + boundary] - luminance[t * width + boundary - 1];
      if (Math.abs(step) >= PORTRAIT_RULES.edgeSupportMinStep) supported += 1;
      count += 1;
    }
    return count > 0 ? supported / count : 1;
  };
  const sides = [
    box.y <= 0 ? 1 : coverageAlong(box.y, box.x + marginX, right - marginX, true),
    bottom >= height ? 1 : coverageAlong(bottom, box.x + marginX, right - marginX, true),
    box.x <= 0 ? 1 : coverageAlong(box.x, box.y + marginY, bottom - marginY, false),
    right >= width ? 1 : coverageAlong(right, box.y + marginY, bottom - marginY, false),
  ];
  return sides.reduce((sum, value) => sum + value, 0) / sides.length >= PORTRAIT_RULES.edgeSupportMinAverage;
}

/**
 * Fine alignment on the original-resolution pixels after a downscaled
 * screenshot was analysed. Analysis is deliberately performed at <=1280px,
 * but rounding one analysis boundary back to a 1920/1080 or 1080×2400 source
 * can leave a 1–5px margin (or trim it). Search a narrow window around each
 * mapped side for the actual high-contrast outline. The threshold is relative
 * to the strongest line in that window, and the outermost qualifying line is
 * used so an inner decorative frame cannot beat the true outer border.
 */
export function alignScreenshotBoxToPixels(image: PortraitImage, approximate: PortraitBox): PortraitBox {
  const { width, height } = image;
  if (width < 32 || height < 32 || approximate.width < 32 || approximate.height < 32) return approximate;
  const luminance = lumaPlane(image);
  const right = approximate.x + approximate.width;
  const bottom = approximate.y + approximate.height;
  const marginX = Math.max(4, Math.round(approximate.width * 0.055));
  const marginY = Math.max(4, Math.round(approximate.height * 0.055));
  const rowStart = Math.max(0, approximate.y + marginY);
  const rowEnd = Math.min(height, bottom - marginY);
  const colStart = Math.max(0, approximate.x + marginX);
  const colEnd = Math.min(width, right - marginX);
  if (rowEnd - rowStart < 16 || colEnd - colStart < 16) return approximate;
  const vertical = (boundary: number) => {
    let sum = 0;
    for (let y = rowStart; y < rowEnd; y += 1) {
      const row = y * width;
      sum += Math.abs(luminance[row + boundary] - luminance[row + boundary - 1]);
    }
    return sum / (rowEnd - rowStart);
  };
  const horizontal = (boundary: number) => {
    let sum = 0;
    const lower = boundary * width;
    const upper = (boundary - 1) * width;
    for (let x = colStart; x < colEnd; x += 1) sum += Math.abs(luminance[lower + x] - luminance[upper + x]);
    return sum / (colEnd - colStart);
  };
  const radiusX = Math.max(6, Math.round(approximate.width * 0.035));
  const radiusY = Math.max(6, Math.round(approximate.height * 0.032));
  const choose = (
    center: number,
    radius: number,
    limit: number,
    score: (boundary: number) => number,
    direction: -1 | 1,
  ): number => {
    // A full-bleed card legitimately touches the image border. There is no
    // silhouette line to find there, so never snap that side to interior art.
    if (center <= 0 || center >= limit) return center;
    const values: Array<{ boundary: number; score: number }> = [];
    let maximum = 0;
    for (let boundary = Math.max(1, center - radius); boundary <= Math.min(limit - 1, center + radius); boundary += 1) {
      const value = score(boundary);
      values.push({ boundary, score: value });
      if (value > maximum) maximum = value;
    }
    if (maximum < 4) return center;
    // Require at least half the strongest line in the window. Then keep the
    // outermost such line: outer silhouette, not an inner art border.
    const qualifying = values.filter(({ score: value }) => value >= Math.max(4, maximum * 0.5));
    if (qualifying.length === 0) return center;
    // The analysis-size mapping can already land on a strong line. Keep that
    // pixel-accurate side instead of being pulled to a nearby UI stripe on
    // the same side (for example the bright border of a game panel behind it).
    if (qualifying.some(({ boundary }) => boundary === center)) return center;
    qualifying.sort((a, b) => a.boundary - b.boundary);
    return direction < 0 ? qualifying[0].boundary : qualifying[qualifying.length - 1].boundary;
  };
  const left = choose(approximate.x, radiusX, width, vertical, -1);
  const rightEdge = choose(right, radiusX, width, vertical, 1);
  const top = choose(approximate.y, radiusY, height, horizontal, -1);
  const bottomEdge = choose(bottom, radiusY, height, horizontal, 1);
  const box = { x: left, y: top, width: rightEdge - left, height: bottomEdge - top };
  if (box.width < 32 || box.height < 32) return approximate;
  const aspect = box.width / box.height;
  if (aspect < PORTRAIT_RULES.cardAspectMin || aspect > PORTRAIT_RULES.cardAspectMax) return approximate;
  return box;
}

/**
 * Tighten a card whose edge is a broad white glow instead of a crisp outline.
 * The colour component includes the low-opacity tail of that glow, leaving a
 * dark halo inside the crop. All four sides must be soft: if any side has a
 * sharp line (>24 mean gradient) it is a normal outlined card and is left to
 * the crisp alignment above. For a soft card, find baseline (outside) and
 * plateau (inside rim brightness) averaged along the straight part of each
 * side, then move each edge inward to the half-height crossing. That removes
 * only the faint outer tail and keeps the whole bright card border.
 */
export function tightenSoftHaloBoxToPixels(image: PortraitImage, approximate: PortraitBox): PortraitBox {
  const { width, height } = image;
  if (width < 64 || height < 64) return approximate;
  const luminance = lumaPlane(image);
  const right = approximate.x + approximate.width;
  const bottom = approximate.y + approximate.height;
  const profiles = sideProfiles(luminance, width, height, approximate);
  // A colour-model component can include an antialiased shadow or coloured
  // halo whose outer boundary is almost flat. In that case the true card edge
  // is a much sharper RGB step *inside* the coarse box. Luma alone can miss
  // it when brightness is similar (dark shadow over a dark border), so use
  // the mean colour-vector step along the straight part of each side.
  let hasTransparency = false;
  for (let pixel = 3; pixel < image.data.length; pixel += 4) {
    if (image.data[pixel] < 250) { hasTransparency = true; break; }
  }
  // Transparent official renders (e.g. Hearthstone's ornate silhouettes) are
  // already cut out by alpha; keep the existing alpha-silhouette path.
  if (!hasTransparency) {
    const marginX = Math.max(4, Math.round(approximate.width * 0.06));
    const marginY = Math.max(4, Math.round(approximate.height * 0.06));
    const rgbEdge = (side: "left" | "right" | "top" | "bottom", boundary: number): number => {
      let dr = 0, dg = 0, db = 0, count = 0;
      if (side === "top" || side === "bottom") {
        if (boundary <= 0 || boundary >= height) return 0;
        for (let x = approximate.x + marginX; x < right - marginX; x += 1) {
          const a = (boundary * width + x) * 4;
          const b = ((boundary - 1) * width + x) * 4;
          dr += image.data[a] - image.data[b];
          dg += image.data[a + 1] - image.data[b + 1];
          db += image.data[a + 2] - image.data[b + 2];
          count += 1;
        }
      } else {
        if (boundary <= 0 || boundary >= width) return 0;
        for (let y = approximate.y + marginY; y < bottom - marginY; y += 1) {
          const a = (y * width + boundary) * 4;
          const b = (y * width + boundary - 1) * 4;
          dr += image.data[a] - image.data[b];
          dg += image.data[a + 1] - image.data[b + 1];
          db += image.data[a + 2] - image.data[b + 2];
          count += 1;
        }
      }
      return count > 0 ? Math.hypot(dr / count, dg / count, db / count) : 0;
    };
    const snap = (side: "left" | "right" | "top" | "bottom", current: number, radius: number, extent: number): number => {
      // A rectangle that already touches the screenshot border has a real
      // hard edge outside the pixel grid; never trim a full-bleed card to an
      // inner decorative print frame.
      if (current <= 0 || current >= extent) return current;
      // Only a genuinely soft outer tail is eligible for an inward snap. A
      // crisp luma border must be preserved even if browser/color-space
      // rounding makes its small RGB vector change look borderline.
      const lumaProfile = side === "top" || side === "bottom" ? profiles.horizontal : profiles.vertical;
      if (lumaProfile[current] > PORTRAIT_RULES.softHaloSnapMaxLuma) return current;
      if (rgbEdge(side, current) >= PORTRAIT_RULES.softHaloSnapBoundaryMax) return current;
      const direction = side === "left" || side === "top" ? 1 : -1;
      const steps = Math.max(1, Math.round((side === "left" || side === "right" ? approximate.width : approximate.height) * PORTRAIT_RULES.softHaloSnapRadiusFraction));
      for (let step = 1; step <= Math.min(radius, steps); step += 1) {
        const k = current + direction * step;
        if (k <= 0 || k >= extent) break;
        if (rgbEdge(side, k) >= PORTRAIT_RULES.softHaloSnapMinEdge) return k;
      }
      return current;
    };
    // `radius` bounds both directions; the larger radius covers taller cards.
    const nextLeft = snap("left", approximate.x, approximate.width, width);
    const nextRight = snap("right", right, approximate.width, width);
    const nextTop = snap("top", approximate.y, approximate.height, height);
    const nextBottom = snap("bottom", bottom, approximate.height, height);
    if (nextLeft !== approximate.x || nextRight !== right || nextTop !== approximate.y || nextBottom !== bottom) {
      const snapped = { x: nextLeft, y: nextTop, width: nextRight - nextLeft, height: nextBottom - nextTop };
      const snappedAspect = snapped.width / snapped.height;
      if (snapped.width >= 32 && snapped.height >= 32
        && snappedAspect >= PORTRAIT_RULES.cardAspectMin && snappedAspect <= PORTRAIT_RULES.cardAspectMax) return snapped;
    }
  }
  // Detect softness only very near the candidate boundary. Background UI
  // ornaments further away can have sharp gradients but are not the card edge.
  const nearX = Math.max(8, Math.round(approximate.width * 0.035));
  const nearY = Math.max(8, Math.round(approximate.height * 0.03));
  const strongest = (profile: Float32Array, center: number, radius: number) => {
    let maximum = 0;
    for (let k = Math.max(1, center - radius); k <= Math.min(profile.length - 2, center + radius); k += 1) {
      if (profile[k] > maximum) maximum = profile[k];
    }
    return maximum;
  };
  if (
    Math.max(
      strongest(profiles.vertical, approximate.x, nearX),
      strongest(profiles.vertical, right, nearX),
      strongest(profiles.horizontal, approximate.y, nearY),
      strongest(profiles.horizontal, bottom, nearY),
    ) > PORTRAIT_RULES.softHaloMaxGradient
  ) {
    return approximate;
  }
  const marginX = Math.max(3, Math.round(approximate.width * 0.06));
  const marginY = Math.max(3, Math.round(approximate.height * 0.06));
  const rowStart = approximate.y + marginY;
  const rowEnd = bottom - marginY;
  const columnStart = approximate.x + marginX;
  const columnEnd = right - marginX;
  const column = new Float32Array(width);
  const row = new Float32Array(height);
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let y = rowStart; y < rowEnd; y += 1) sum += luminance[y * width + x];
    column[x] = sum / Math.max(1, rowEnd - rowStart);
  }
  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    for (let x = columnStart; x < columnEnd; x += 1) sum += luminance[y * width + x];
    row[y] = sum / Math.max(1, columnEnd - columnStart);
  }
  const radiusX = Math.max(8, Math.round(approximate.width * 0.05));
  const radiusY = Math.max(8, Math.round(approximate.height * 0.05));
  // For left/top, inside pixels are at boundary index k; for right/bottom
  // they are at k-1. Baseline is the median of the outer half of the broad
  // search window, so a few unrelated bright UI rows cannot bias it. Plateau
  // is the brightest averaged line on the inner side (the white card rim).
  const tighten = (
    values: Float32Array,
    center: number,
    radius: number,
    scanRadius: number,
    outsideFirst: boolean,
  ): number | null => {
    const lo = Math.max(1, center - radius);
    const hi = Math.min(values.length - 2, center + radius);
    const scanLo = Math.max(lo, center - scanRadius);
    const scanHi = Math.min(hi, center + scanRadius);
    if (hi - lo < 8) return null;
    let plateau = 0;
    const insideAt = (k: number) => (outsideFirst ? values[k] : values[k - 1]);
    const outsideAt = (k: number) => (outsideFirst ? values[k - 1] : values[k]);
    const background: number[] = [];
    if (outsideFirst) {
      for (let i = lo; i < center; i += 1) background.push(values[i]);
      for (let k = lo + 1; k <= hi; k += 1) plateau = Math.max(plateau, insideAt(k));
    } else {
      for (let i = center + 1; i <= hi; i += 1) background.push(values[i]);
      for (let k = hi; k >= lo; k -= 1) plateau = Math.max(plateau, insideAt(k));
    }
    if (background.length < 4) return null;
    background.sort((a, b) => a - b);
    const middleIndex = Math.floor(background.length / 2);
    const baseline = background.length % 2 === 0
      ? (background[middleIndex - 1] + background[middleIndex]) / 2
      : background[middleIndex];
    const middle = (baseline + plateau) / 2;
    if (plateau - baseline < 24) return null;
    if (outsideFirst) {
      for (let k = scanLo; k <= scanHi; k += 1) {
        if (insideAt(k) >= middle && outsideAt(k) < middle) return k;
      }
    } else {
      for (let k = scanHi; k >= scanLo; k -= 1) {
        if (insideAt(k) >= middle && outsideAt(k) < middle) return k;
      }
    }
    return null;
  };
  const left = tighten(column, approximate.x, radiusX, nearX, true);
  const top = tighten(row, approximate.y, radiusY, nearY, true);
  const rightEdge = tighten(column, right, radiusX, nearX, false);
  const bottomEdge = tighten(row, bottom, radiusY, nearY, false);
  if (left === null || top === null || rightEdge === null || bottomEdge === null) return approximate;
  if (left < approximate.x || top < approximate.y || rightEdge > right || bottomEdge > bottom) return approximate;
  const widthNew = rightEdge - left;
  const heightNew = bottomEdge - top;
  if (widthNew < 32 || heightNew < 32) return approximate;
  const aspect = widthNew / heightNew;
  if (aspect < PORTRAIT_RULES.cardAspectMin || aspect > PORTRAIT_RULES.cardAspectMax) return approximate;
  return { x: left, y: top, width: widthNew, height: heightNew };
}

interface SideProfiles {
  /** Boundary index x means the step between columns x-1 and x. */
  vertical: Float32Array;
  /** Boundary index y means the step between rows y-1 and y. */
  horizontal: Float32Array;
  /** Signed mean of the same steps; sign consistency guards against texture. */
  verticalSigned: Float32Array;
  horizontalSigned: Float32Array;
}

/**
 * Mean |luminance step| along each possible vertical/horizontal boundary of
 * a box. Values are averaged over the central 88% of the side, excluding the
 * rounded corners where no straight silhouette exists.
 */
function sideProfiles(luminance: Float32Array, width: number, height: number, box: PortraitBox): SideProfiles {
  const vertical = new Float32Array(width + 1);
  const horizontal = new Float32Array(height + 1);
  const verticalSigned = new Float32Array(width + 1);
  const horizontalSigned = new Float32Array(height + 1);
  const marginX = Math.max(3, Math.round(box.width * 0.06));
  const marginY = Math.max(3, Math.round(box.height * 0.06));
  const rowStart = box.y + marginY;
  const rowEnd = box.y + box.height - marginY;
  const columnStart = box.x + marginX;
  const columnEnd = box.x + box.width - marginX;
  for (let y = rowStart; y < rowEnd; y += 1) {
    const row = y * width;
    for (let x = 1; x < width; x += 1) {
      const step = luminance[row + x] - luminance[row + x - 1];
      vertical[x] += Math.abs(step);
      verticalSigned[x] += step;
    }
  }
  for (let x = columnStart; x < columnEnd; x += 1) {
    for (let y = 1; y < height; y += 1) {
      const step = luminance[y * width + x] - luminance[(y - 1) * width + x];
      horizontal[y] += Math.abs(step);
      horizontalSigned[y] += step;
    }
  }
  const verticalCount = Math.max(1, rowEnd - rowStart);
  for (let x = 0; x <= width; x += 1) {
    vertical[x] /= verticalCount;
    verticalSigned[x] /= verticalCount;
  }
  const horizontalCount = Math.max(1, columnEnd - columnStart);
  for (let y = 0; y <= height; y += 1) {
    horizontal[y] /= horizontalCount;
    horizontalSigned[y] /= horizontalCount;
  }
  return { vertical, horizontal, verticalSigned, horizontalSigned };
}

/** Local maxima of the one-dimensional boundary profile in [lo, hi]. */
function profilePeaks(profile: Float32Array, lo: number, hi: number, minimum = 0.8): number[] {
  const peaks: number[] = [];
  const start = Math.max(1, lo);
  const end = Math.min(profile.length - 2, hi);
  for (let index = start; index <= end; index += 1) {
    let localMaximum = 0;
    for (let near = Math.max(1, index - 2); near <= Math.min(profile.length - 2, index + 2); near += 1) {
      if (profile[near] > localMaximum) localMaximum = profile[near];
    }
    if (profile[index] >= minimum && profile[index] >= localMaximum) peaks.push(index);
  }
  return peaks;
}

function meanBorderLuminance(luminance: Float32Array, width: number, height: number): number {
  const band = Math.max(2, Math.round(Math.min(width, height) * 0.01));
  let sum = 0;
  let count = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x < band || x >= width - band || y < band || y >= height - band) {
        sum += luminance[y * width + x];
        count += 1;
      }
    }
  }
  return count > 0 ? sum / count : 0;
}

function stripMeanLuminance(
  luminance: Float32Array,
  width: number,
  xStart: number,
  xEnd: number,
  yStart: number,
  yEnd: number,
): number {
  let sum = 0;
  let count = 0;
  for (let y = Math.max(0, yStart); y < Math.min(Math.round(yEnd), luminance.length / width); y += 1) {
    for (let x = Math.max(0, xStart); x < Math.min(Math.round(xEnd), width); x += 1) {
      sum += luminance[y * width + x];
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * The colour-component box often stops at the vivid artwork inside a card:
 * a black frame on a black gallery background, or a silver rim close to UI
 * white, is not separable by the global background colours. Snap each side to
 * the enclosing outline using local luminance gradients:
 *  - each side takes its outermost qualifying straight edge before the 8%
 *    search window ends, which jumps over a dark or metallic border to the
 *    real silhouette instead of stopping on a vivid inner frame;
 *  - a card flush with the screenshot edge extends onto that edge;
 *  - the snapped rectangle is kept only if it is closer to the canonical
 *    trading-card proportion than the raw box. This protects already-exact
 *    crops and soft-glow cards from being pushed into their background.
 */
function refineScreenshotBox(image: PortraitImage, coarse: PortraitBox): PortraitBox {
  const { width, height } = image;
  const luminance = lumaPlane(image);
  const { vertical, horizontal, verticalSigned, horizontalSigned } = sideProfiles(luminance, width, height, coarse);
  const maxOutX = Math.max(6, Math.round(coarse.width * PORTRAIT_RULES.refineMaxOutFraction));
  const maxOutY = Math.max(6, Math.round(coarse.height * PORTRAIT_RULES.refineMaxOutFraction));
  const tolerance = 1;
  const minEdge = PORTRAIT_RULES.refineMinEdgeMean;
  const right = coarse.x + coarse.width;
  const bottom = coarse.y + coarse.height;
  const coherent = (absolute: Float32Array, signed: Float32Array, index: number) =>
    absolute[index] > 0 && Math.abs(signed[index]) / absolute[index] >= PORTRAIT_RULES.refineMinCoherence;
  const leftPeaks = profilePeaks(vertical, coarse.x - maxOutX, coarse.x + tolerance)
    .filter((index) => vertical[index] >= minEdge && coherent(vertical, verticalSigned, index));
  const rightPeaks = profilePeaks(vertical, right - tolerance, right + maxOutX)
    .filter((index) => vertical[index] >= minEdge && coherent(vertical, verticalSigned, index));
  const topPeaks = profilePeaks(horizontal, coarse.y - maxOutY, coarse.y + tolerance)
    .filter((index) => horizontal[index] >= minEdge && coherent(horizontal, horizontalSigned, index));
  const bottomPeaks = profilePeaks(horizontal, bottom - tolerance, bottom + maxOutY)
    .filter((index) => horizontal[index] >= minEdge && coherent(horizontal, horizontalSigned, index));
  let leftEdge = coarse.x;
  let rightEdge = right;
  let topEdge = coarse.y;
  let bottomEdge = bottom;
  let leftFound = leftPeaks.length > 0;
  let rightFound = rightPeaks.length > 0;
  let topFound = topPeaks.length > 0;
  let bottomFound = bottomPeaks.length > 0;
  // profilePeaks is ascending. The smallest qualifying left/top boundary and
  // the largest qualifying right/bottom boundary are the outermost silhouette
  // lines still inside the bounded search window.
  if (leftFound) leftEdge = leftPeaks[0];
  if (topFound) topEdge = topPeaks[0];
  if (rightPeaks.length > 0) {
    rightEdge = rightPeaks[rightPeaks.length - 1];
  }
  if (bottomPeaks.length > 0) {
    bottomEdge = bottomPeaks[bottomPeaks.length - 1];
  }
  // A full-bleed card can touch either or both side edges. Only consider an
  // image edge when no vertical boundary was found in the search window and
  // the edge strip differs enough from the average screenshot border colour
  // to be foreground (protects ordinary screenshots with empty side margins).
  const borderMean = meanBorderLuminance(luminance, width, height);
  const differsFromBorder = (value: number) => Math.abs(value - borderMean) > Math.max(24, borderMean * 0.25);
  const rowLo = coarse.y + Math.max(3, Math.round(coarse.height * 0.06));
  const rowHi = bottom - Math.max(3, Math.round(coarse.height * 0.06));
  const colLo = coarse.x + Math.max(3, Math.round(coarse.width * 0.06));
  const colHi = right - Math.max(3, Math.round(coarse.width * 0.06));
  if (!leftFound && coarse.x - maxOutX <= 0) {
    const edgeMean = stripMeanLuminance(luminance, width, 0, Math.min(4, coarse.x), rowLo, rowHi);
    if (differsFromBorder(edgeMean)) leftEdge = 0;
  }
  if (!rightFound && right + maxOutX >= width) {
    const edgeMean = stripMeanLuminance(luminance, width, Math.max(right, width - 4), width, rowLo, rowHi);
    if (differsFromBorder(edgeMean)) rightEdge = width;
  }
  if (!topFound && coarse.y - maxOutY <= 0) {
    const edgeMean = stripMeanLuminance(luminance, width, colLo, colHi, 0, Math.min(4, coarse.y));
    if (differsFromBorder(edgeMean)) topEdge = 0;
  }
  if (!bottomFound && bottom + maxOutY >= height) {
    const edgeMean = stripMeanLuminance(luminance, width, colLo, colHi, Math.max(bottom, height - 4), height);
    if (differsFromBorder(edgeMean)) bottomEdge = height;
  }
  const refinedWidth = rightEdge - leftEdge;
  const refinedHeight = bottomEdge - topEdge;
  if (refinedWidth < PORTRAIT_RULES.minCardWidth || refinedHeight < PORTRAIT_RULES.minCardHeight) return coarse;
  // A moved side must be a straight, consistently directed edge. Decorative
  // patterned backgrounds (e.g. a purple UI frame around a glowing card) can
  // offer strong gradient peaks in arbitrary directions; those are not a card
  // silhouette and must never pull an already-good box outward.
  const isConsistent = (absolute: number, signed: number) =>
    absolute === 0 || Math.abs(signed) / absolute >= PORTRAIT_RULES.refineMinCoherence;
  if (leftEdge !== coarse.x && leftEdge > 0 && !isConsistent(vertical[leftEdge], verticalSigned[leftEdge])) return coarse;
  if (rightEdge !== right && rightEdge < width && !isConsistent(vertical[rightEdge], verticalSigned[rightEdge])) return coarse;
  if (topEdge !== coarse.y && topEdge > 0 && !isConsistent(horizontal[topEdge], horizontalSigned[topEdge])) return coarse;
  if (bottomEdge !== bottom && bottomEdge < height && !isConsistent(horizontal[bottomEdge], horizontalSigned[bottomEdge])) return coarse;
  const refinedAspect = refinedWidth / refinedHeight;
  if (refinedAspect < PORTRAIT_RULES.cardAspectMin || refinedAspect > PORTRAIT_RULES.cardAspectMax) return coarse;
  const coarseAspect = coarse.width / coarse.height;
  const coarseDistance = Math.abs(coarseAspect - PORTRAIT_RULES.preferredAspect);
  const refinedDistance = Math.abs(refinedAspect - PORTRAIT_RULES.preferredAspect);
  const improvedEnough = refinedDistance < coarseDistance - PORTRAIT_RULES.refineMinAspectGain;
  const alreadyCardProportion = refinedDistance <= PORTRAIT_RULES.refineGoodAspectTolerance;
  if (!improvedEnough && !alreadyCardProportion) return coarse;
  const refined = { x: leftEdge, y: topEdge, width: refinedWidth, height: refinedHeight };
  return interiorLooksLikeArtwork(image, refined) ? refined : coarse;
}

/**
 * Fallback for a bright, metallic-bezelled card displayed over a dense game
 * UI. The colour model cannot split it from the panel/icons around it; a
 * brightness mask merges the card with other highlights. The card itself is
 * still an axis-aligned rectangle whose four sides are long, coherent
 * luminance steps. Find strong row/column gradient lines, pair them into a
 * centered card-proportioned rectangle, then grow from the vivid inner frame
 * to the outer silver bevel (but not to detached UI stripes beyond it).
 */
export function findCenteredFramedScreenshotCard(image: PortraitImage): PortraitMatch | null {
  const { width, height } = image;
  if (height <= width || width < PORTRAIT_RULES.minImageWidth || height < PORTRAIT_RULES.minImageHeight) return null;
  const luminance = lumaPlane(image);
  const rowStride = width + 1;
  const colStride = height + 1;

  // Prefix sums make the many rectangle candidates cheap to score:
  // rowSigned/rowAbs: horizontal sums of vertical pixel steps for each y;
  // colSigned/colAbs: vertical sums of horizontal pixel steps for each x.
  const rowSigned = new Float32Array(height * rowStride);
  const rowAbs = new Float32Array(height * rowStride);
  const rowSupport = new Uint16Array(height * rowStride);
  for (let y = 1; y < height; y += 1) {
    const prefix = y * rowStride;
    let sum = 0;
    let absolute = 0;
    let support = 0;
    for (let x = 0; x < width; x += 1) {
      const step = luminance[y * width + x] - luminance[(y - 1) * width + x];
      sum += step;
      absolute += Math.abs(step);
      if (Math.abs(step) >= PORTRAIT_RULES.framedSupportStep) support += 1;
      rowSigned[prefix + x + 1] = sum;
      rowAbs[prefix + x + 1] = absolute;
      rowSupport[prefix + x + 1] = support;
    }
  }
  const colSigned = new Float32Array((width + 1) * colStride);
  const colAbs = new Float32Array((width + 1) * colStride);
  const colSupport = new Uint16Array((width + 1) * colStride);
  for (let x = 1; x < width; x += 1) {
    const prefix = x * colStride;
    let sum = 0;
    let absolute = 0;
    let support = 0;
    for (let y = 0; y < height; y += 1) {
      const step = luminance[y * width + x] - luminance[y * width + x - 1];
      sum += step;
      absolute += Math.abs(step);
      if (Math.abs(step) >= PORTRAIT_RULES.framedSupportStep) support += 1;
      colSigned[prefix + y + 1] = sum;
      colAbs[prefix + y + 1] = absolute;
      colSupport[prefix + y + 1] = support;
    }
  }

  const rowScore = new Float32Array(height);
  const rowCoherence = new Float32Array(height);
  const rowLo = Math.round(width * 0.25);
  const rowHi = Math.round(width * 0.75);
  for (let y = 1; y < height; y += 1) {
    const prefix = y * rowStride;
    const signed = (rowSigned[prefix + rowHi] - rowSigned[prefix + rowLo]) / (rowHi - rowLo);
    const absolute = (rowAbs[prefix + rowHi] - rowAbs[prefix + rowLo]) / (rowHi - rowLo);
    rowScore[y] = Math.abs(signed);
    rowCoherence[y] = absolute > 0 ? Math.abs(signed) / absolute : 0;
  }
  const colScore = new Float32Array(width);
  const colCoherence = new Float32Array(width);
  const colLo = Math.round(height * 0.24);
  const colHi = Math.round(height * 0.86);
  for (let x = 1; x < width; x += 1) {
    const prefix = x * colStride;
    const signed = (colSigned[prefix + colHi] - colSigned[prefix + colLo]) / (colHi - colLo);
    const absolute = (colAbs[prefix + colHi] - colAbs[prefix + colLo]) / (colHi - colLo);
    colScore[x] = Math.abs(signed);
    colCoherence[x] = absolute > 0 ? Math.abs(signed) / absolute : 0;
  }
  const peaksOf = (scores: Float32Array, coherence: Float32Array, limit: number): number[] => {
    const peaks: number[] = [];
    for (let index = 2; index < scores.length - 2; index += 1) {
      const score = scores[index];
      if (score < PORTRAIT_RULES.framedPeakMinScore || coherence[index] < PORTRAIT_RULES.framedMinCoherence) continue;
      let localMaximum = true;
      for (let near = index - 2; near <= index + 2; near += 1) {
        if (scores[near] > score) localMaximum = false;
      }
      if (localMaximum) peaks.push(index);
    }
    return peaks.sort((a, b) => scores[b] - scores[a]).slice(0, limit);
  };
  const rowPeaks = peaksOf(rowScore, rowCoherence, 40);
  const colPeaks = peaksOf(colScore, colCoherence, 16);
  if (rowPeaks.length < 2 || colPeaks.length < 2) return null;

  const rowEdge = (boundary: number, start: number, end: number) => {
    const prefix = boundary * rowStride;
    const count = end - start;
    const signed = (rowSigned[prefix + end] - rowSigned[prefix + start]) / count;
    const absolute = (rowAbs[prefix + end] - rowAbs[prefix + start]) / count;
    const support = (rowSupport[prefix + end] - rowSupport[prefix + start]) / count;
    return { signed, coherence: absolute > 0 ? Math.abs(signed) / absolute : 0, coverage: support };
  };
  const colEdge = (boundary: number, start: number, end: number) => {
    const prefix = boundary * colStride;
    const count = end - start;
    const signed = (colSigned[prefix + end] - colSigned[prefix + start]) / count;
    const absolute = (colAbs[prefix + end] - colAbs[prefix + start]) / count;
    const support = (colSupport[prefix + end] - colSupport[prefix + start]) / count;
    return { signed, coherence: absolute > 0 ? Math.abs(signed) / absolute : 0, coverage: support };
  };

  let best: { box: PortraitBox; score: number; polarity: number } | null = null;
  for (const top of rowPeaks) {
    for (const bottom of rowPeaks) {
      if (bottom <= top) continue;
      const boxHeight = bottom - top;
      if (boxHeight < PORTRAIT_RULES.minCardHeight) continue;
      for (const left of colPeaks) {
        for (const right of colPeaks) {
          if (right <= left) continue;
          const boxWidth = right - left;
          if (boxWidth < PORTRAIT_RULES.minCardWidth) continue;
          const aspect = boxWidth / boxHeight;
          if (aspect < PORTRAIT_RULES.cardAspectMin || aspect > PORTRAIT_RULES.cardAspectMax) continue;
          if (Math.abs((left + right) / 2 - width / 2) > width * PORTRAIT_RULES.framedMaxCenterOffsetFraction) continue;
          const marginX = Math.max(4, Math.round(boxWidth * 0.08));
          const marginY = Math.max(4, Math.round(boxHeight * 0.08));
          const topEdge = rowEdge(top, left + marginX, right - marginX);
          const bottomEdge = rowEdge(bottom, left + marginX, right - marginX);
          const leftEdge = colEdge(left, top + marginY, bottom - marginY);
          const rightEdge = colEdge(right, top + marginY, bottom - marginY);
          const polarity = Math.sign(topEdge.signed);
          if (polarity === 0) continue;
          // Entering a uniformly brighter (or darker) rectangle: top and left
          // have one sign, bottom and right have the opposite sign.
          if (Math.sign(leftEdge.signed) !== polarity || Math.sign(bottomEdge.signed) !== -polarity || Math.sign(rightEdge.signed) !== -polarity) continue;
          const scores = [topEdge, bottomEdge, leftEdge, rightEdge].map((edge) => Math.abs(edge.signed));
          if (Math.min(...scores) < PORTRAIT_RULES.framedMinEdgeScore) continue;
          if (Math.min(topEdge.coherence, bottomEdge.coherence, leftEdge.coherence, rightEdge.coherence) < PORTRAIT_RULES.framedMinCoherence) continue;
          // A real card edge continues along the whole straight side. The
          // bounding box of several cards or stacked UI panels only has
          // strong edges on segments and gaps elsewhere.
          if (Math.min(topEdge.coverage, bottomEdge.coverage, leftEdge.coverage, rightEdge.coverage) < PORTRAIT_RULES.framedMinEdgeCoverage) continue;
          const geo = Math.pow(scores[0] * scores[1] * scores[2] * scores[3], 0.25);
          const adjustedGeo = geo / (1 + PORTRAIT_RULES.framedAspectPenalty * Math.abs(aspect - PORTRAIT_RULES.preferredAspect));
          const box = { x: left, y: top, width: boxWidth, height: boxHeight };
          if (geo < PORTRAIT_RULES.framedMinGeomean || !interiorLooksLikeArtwork(image, box) || (best && adjustedGeo <= best.score)) continue;
          best = { box, score: adjustedGeo, polarity };
        }
      }
    }
  }
  if (!best) return null;

  // The strongest rectangle often stops at the vivid inner frame. Look only
  // outward for a thicker, uniformly lit bezel line; reject detached bright
  // stripes whose inside is mostly dark gap rather than the border itself.
  const profiles = sideProfiles(luminance, width, height, best.box);
  const original = best.box;
  const right = original.x + original.width;
  const bottom = original.y + original.height;
  const radiusX = Math.max(6, Math.round(original.width * PORTRAIT_RULES.framedExpandFraction));
  const radiusY = Math.max(6, Math.round(original.height * PORTRAIT_RULES.framedExpandFraction));
  const marginX = Math.max(4, Math.round(original.width * 0.06));
  const marginY = Math.max(4, Math.round(original.height * 0.06));
  const band = (side: "left" | "right" | "top" | "bottom", boundary: number): boolean => {
    let supportingDepths = 0;
    for (let depth = 0; depth < PORTRAIT_RULES.framedExpandBandDepth; depth += 1) {
      let inside = 0;
      let outside = 0;
      let count = 0;
      if (side === "left" || side === "right") {
        const insideX = side === "left" ? boundary + depth : boundary - 1 - depth;
        const outsideX = side === "left" ? boundary - 1 - depth : boundary + depth;
        if (insideX < 0 || insideX >= width || outsideX < 0 || outsideX >= width) continue;
        for (let y = original.y + marginY; y < bottom - marginY; y += 1) {
          inside += luminance[y * width + insideX];
          outside += luminance[y * width + outsideX];
          count += 1;
        }
      } else {
        const insideY = side === "top" ? boundary + depth : boundary - 1 - depth;
        const outsideY = side === "top" ? boundary - 1 - depth : boundary + depth;
        if (insideY < 0 || insideY >= height || outsideY < 0 || outsideY >= height) continue;
        for (let x = original.x + marginX; x < right - marginX; x += 1) {
          inside += luminance[insideY * width + x];
          outside += luminance[outsideY * width + x];
          count += 1;
        }
      }
      if (count > 0 && ((inside - outside) / count) * best!.polarity >= PORTRAIT_RULES.framedExpandMinContrast) supportingDepths += 1;
    }
    // A real bright bevel remains brighter for several pixels inward. A thin
    // detached outline contributes only one or two bright rows/columns; past
    // it the inside and outside are the same panel background and do not add
    // enough supporting depths.
    return supportingDepths >= PORTRAIT_RULES.framedExpandMinSupportDepths;
  };
  const outwardPeak = (
    side: "left" | "right" | "top" | "bottom",
    profile: Float32Array,
    signedProfile: Float32Array,
    current: number,
    radius: number,
    limit: number,
  ): number | null => {
    const currentScore = Math.abs(signedProfile[current]);
    const peaks = side === "left" || side === "top"
      ? profilePeaks(profile, Math.max(1, current - radius), current - 1)
      : profilePeaks(profile, current + 1, Math.min(limit - 1, current + radius));
    const candidates = peaks.filter((index) => {
      if (profile[index] <= 0) return false;
      const score = Math.abs(signedProfile[index]);
      const coherence = score / profile[index];
      return score >= Math.max(PORTRAIT_RULES.framedMinEdgeScore, currentScore * PORTRAIT_RULES.framedExpandMinRatio)
        && coherence >= PORTRAIT_RULES.framedMinCoherence
        && band(side, index);
    });
    if (candidates.length === 0) return null;
    return side === "left" || side === "top" ? candidates[0] : candidates[candidates.length - 1];
  };
  const left = outwardPeak("left", profiles.vertical, profiles.verticalSigned, original.x, radiusX, width) ?? original.x;
  const rightEdge = outwardPeak("right", profiles.vertical, profiles.verticalSigned, right, radiusX, width) ?? right;
  const top = outwardPeak("top", profiles.horizontal, profiles.horizontalSigned, original.y, radiusY, height) ?? original.y;
  const bottomEdge = outwardPeak("bottom", profiles.horizontal, profiles.horizontalSigned, bottom, radiusY, height) ?? bottom;
  const expanded = { x: left, y: top, width: rightEdge - left, height: bottomEdge - top };
  const expandedAspect = expanded.width / expanded.height;
  const validExpanded = expanded.width >= PORTRAIT_RULES.minCardWidth
    && expanded.height >= PORTRAIT_RULES.minCardHeight
    && expandedAspect >= PORTRAIT_RULES.cardAspectMin
    && expandedAspect <= PORTRAIT_RULES.cardAspectMax
    && interiorLooksLikeArtwork(image, expanded);
  const box = validExpanded ? expanded : original;
  return { box, confidence: Math.round(Math.min(100, best.score)) };
}

/**
 * Fallback for a card that fills the full screenshot width (common when a card
 * is shown nearly screen-wide in a gallery). In that case both side margins
 * are the card itself, so the border-colour model has no pure background to
 * learn from. The top and bottom outlines are still straight, high-contrast
 * horizontal lines across almost the whole width. Pair coherent opposite-sign
 * top/bottom transitions whose distance gives a card proportion, then require
 * rich artwork in between. It is used only when the colour model found no
 * candidate at all.
 */
export function findEdgeSpanningScreenshotCard(image: PortraitImage): PortraitMatch | null {
  const { width, height } = image;
  if (height <= width) return null;
  const luminance = lumaPlane(image);
  const margin = Math.round(width * 0.02);
  const profile = new Float32Array(height + 1);
  const signed = new Float32Array(height + 1);
  const coherence = new Float32Array(height + 1);
  const span = width - margin * 2;
  if (span < 32) return null;
  for (let y = 1; y < height; y += 1) {
    let sum = 0;
    let absolute = 0;
    for (let x = margin; x < width - margin; x += 1) {
      const step = luminance[y * width + x] - luminance[(y - 1) * width + x];
      sum += step;
      absolute += Math.abs(step);
    }
    signed[y] = sum / span;
    coherence[y] = absolute === 0 ? 0 : Math.abs(sum) / absolute;
    profile[y] = absolute / span;
  }
  const candidates: number[] = [];
  for (let y = 1; y < height; y += 1) {
    let localMaximum = 0;
    for (let near = Math.max(1, y - 2); near <= Math.min(height - 1, y + 2); near += 1) {
      if (profile[near] > localMaximum) localMaximum = profile[near];
    }
    if (profile[y] >= 8 && profile[y] >= localMaximum && coherence[y] >= 0.7) candidates.push(y);
  }
  let best: { box: PortraitBox; score: number } | null = null;
  for (const top of candidates) {
    for (const bottom of candidates) {
      if (bottom <= top) continue;
      const boxHeight = bottom - top;
      const aspect = width / boxHeight;
      if (aspect < PORTRAIT_RULES.cardAspectMin || aspect > PORTRAIT_RULES.cardAspectMax) continue;
      // Enter the card and leave it: the two horizontal transitions must have
      // opposite sign, otherwise this is just a stripe inside an object.
      if (signed[top] * signed[bottom] >= 0) continue;
      // A full-width card has the same top/bottom transition right out at
      // both side margins. A full-width panel/banner in a game UI often has
      // a strong central edge but leaves those side margins unchanged.
      // Checking the *step* also allows a card with a black border, whereas
      // requiring bright side strips would wrongly throw those away.
      const sideBand = Math.max(3, Math.round(width * 0.02));
      const sideStep = (boundary: number): number | null => {
        if (boundary <= 0 || boundary >= height) return null;
        let left = 0;
        let right = 0;
        let count = 0;
        for (let x = 1; x < width - 1 && x <= sideBand; x += 1) {
          left += luminance[boundary * width + x] - luminance[(boundary - 1) * width + x];
          right += luminance[boundary * width + width - 1 - x] - luminance[(boundary - 1) * width + width - 1 - x];
          count += 1;
        }
        if (count === 0) return null;
        const meanLeft = left / count;
        const meanRight = right / count;
        const floor = Math.max(PORTRAIT_RULES.spanningMinSideEdge, Math.abs(signed[boundary]) * PORTRAIT_RULES.spanningMinSideEdgeRatio);
        return Math.sign(signed[boundary]) * meanLeft >= floor && Math.sign(signed[boundary]) * meanRight >= floor ? (meanLeft + meanRight) / 2 : null;
      };
      const topSideStep = sideStep(top);
      const bottomSideStep = sideStep(bottom);
      let sideEdgesAgree = topSideStep !== null && bottomSideStep !== null && topSideStep * bottomSideStep < 0;
      if (!sideEdgesAgree && topSideStep === null && bottomSideStep === null) {
        // Rounded official cards can have transparent top corners, so their
        // very first/last transition does not reach the outside columns.
        // Then the side strips just inside the transition still differ from
        // the rows just outside it, whatever their brightness. Full-width
        // title/UI bars leave those same side strips unchanged.
        const offset = Math.max(4, Math.round(boxHeight * 0.015));
        const thickness = Math.max(2, Math.round(boxHeight * 0.006));
        const sideRowsMean = (start: number, end: number): number | null => {
          if (start < 0 || end > height || end <= start) return null;
          let sum = 0;
          let count = 0;
          for (let y = start; y < end; y += 1) {
            for (let inset = 0; inset < sideBand; inset += 1) {
              sum += luminance[y * width + inset] + luminance[y * width + width - 1 - inset];
              count += 1;
            }
          }
          return sum / Math.max(1, count);
        };
        const topInside = sideRowsMean(top + offset, top + offset + thickness);
        const topOutside = sideRowsMean(top - offset - thickness, top - offset);
        const bottomInside = sideRowsMean(bottom - offset - thickness, bottom - offset);
        const bottomOutside = sideRowsMean(bottom + offset, bottom + offset + thickness);
        const cornerContrast = topInside !== null && topOutside !== null && bottomInside !== null && bottomOutside !== null
          ? Math.min(Math.abs(topInside - topOutside), Math.abs(bottomInside - bottomOutside))
          : 0;
        sideEdgesAgree = cornerContrast >= PORTRAIT_RULES.spanningMinCornerContrast;
      }
      if (!sideEdgesAgree) continue;
      if (!interiorLooksLikeArtwork(image, { x: 0, y: top, width, height: boxHeight })) continue;
      const score = Math.sqrt(profile[top] * profile[bottom]) * Math.min(coherence[top], coherence[bottom]);
      if (!best || score > best.score) best = { box: { x: 0, y: top, width, height: boxHeight }, score };
    }
  }
  return best ? { box: best.box, confidence: Math.round(Math.min(100, best.score)) } : null;
}

/**
 * Find one complete upright card inside a screenshot (portrait or landscape),
 * or return null. Coordinates use the same pixel space as the supplied image.
 * The historical function name is kept because callers and saved diagnostics
 * already import it; the implementation is no longer portrait-only.
 */
function findPortraitWithBorder(image: PortraitImage, border: readonly number[]): PortraitMatch | null {
  const { width, height, data } = image;
  if (width < PORTRAIT_RULES.minImageWidth || height < PORTRAIT_RULES.minImageHeight) return null;
  if (data.length < width * height * 4) return null;
  if (border.length < 64) return null;
  const winners: BoxCandidate[] = [];
  for (const seed of PORTRAIT_RULES.seeds) {
    const centres = learnBorderColours(data, border, seed);
    const candidates = candidatesForRestart(image, centres);
    if (candidates.length === 0) continue;
    // Largest valid component of one restart; ambiguity made it abstain above.
    winners.push(candidates[0]);
  }
  const spanning = findEdgeSpanningScreenshotCard(image);
  // At least two independently seeded colour models must agree on the object.
  if (winners.length === 0) return spanning ?? findCenteredFramedScreenshotCard(image);
  if (winners.length < 2) return null;
  let bestCluster: BoxCandidate[] = [];
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const candidate of winners) {
    const cluster = winners.filter((other) => intersectionOverUnion(candidate.box, other.box) >= 0.55);
    const score = cluster.reduce((total, other) => total + intersectionOverUnion(candidate.box, other.box), 0);
    if (cluster.length > bestCluster.length || (cluster.length === bestCluster.length && score > bestScore)) {
      bestCluster = cluster;
      bestScore = score;
    }
  }
  if (bestCluster.length < 2) return null;
  bestCluster.sort((a, b) => a.area - b.area);
  const representative = bestCluster[Math.floor(bestCluster.length / 2)];
  const refinedBox = refineScreenshotBox(image, representative.box);
  // A bright metallic border can make the dominant colour component stop at
  // the vivid inner frame. For edge-spanning cards the top/bottom pair is the
  // more complete silhouette; prefer it when it contains the inner result and
  // its proportions are clearly closer to a standard card.
  if (spanning) {
    const outer = spanning.box;
    const contains = refinedBox.x >= outer.x
      && refinedBox.y >= outer.y
      && refinedBox.x + refinedBox.width <= outer.x + outer.width
      && refinedBox.y + refinedBox.height <= outer.y + outer.height;
    const areaGain = (outer.width * outer.height) / Math.max(1, refinedBox.width * refinedBox.height);
    const outerAspect = outer.width / outer.height;
    const refinedAspect = refinedBox.width / refinedBox.height;
    const outerDistance = Math.abs(outerAspect - PORTRAIT_RULES.preferredAspect);
    const refinedDistance = Math.abs(refinedAspect - PORTRAIT_RULES.preferredAspect);
    if (contains && areaGain >= 1.03 && outerDistance < refinedDistance - PORTRAIT_RULES.refineMinAspectGain) return spanning;
  }
  return {
    box: refinedBox,
    confidence: Math.round(representative.fill * 1000) / 10,
  };
}

/**
 * Normal detection uses the documented border sample. Only if that yields no
 * result at all, retry once with a very thin outer ring: a small card almost
 * touching the screenshot side can contaminate the wider border sample with
 * its own dark frame and teach the colour model that the card is background.
 * The normal path is never changed by this retry, so its confident matches
 * (including soft-shadow cases) keep exactly the established behaviour.
 */
export function findPortraitScreenshotCard(image: PortraitImage): PortraitMatch | null {
  const { width, height, data } = image;
  if (width < PORTRAIT_RULES.minImageWidth || height < PORTRAIT_RULES.minImageHeight) return null;
  if (data.length < width * height * 4) return null;
  const border = collectBorderOffsets(width, height);
  if (border.length < 64) return null;
  const normal = findPortraitWithBorder(image, border);
  if (normal) return normal;
  const thinOuterRing = collectBorderOffsets(width, height, 4);
  if (thinOuterRing.length < 64 || thinOuterRing.length === border.length) return null;
  return findPortraitWithBorder(image, thinOuterRing);
}
