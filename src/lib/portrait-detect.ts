/**
 * Best-effort card finder for portrait screenshots.
 *
 * A screenshot may contain one upright, complete card at any position: a guide
 * screenshot with titles and captions, a phone gallery image, a close-up with
 * a glow around the card, and so on. This detector does not know any fixed
 * template coordinates. It learns the dominant colours around the screenshot
 * border, separates large foreground objects from that background, and keeps
 * only a compact, portrait-card-shaped component with real artwork inside.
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
  /** Rounded glow / slight perspective can move the outer silhouette a little. */
  cardAspectMin: 0.66,
  cardAspectMax: 0.78,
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

function collectBorderOffsets(width: number, height: number): number[] {
  const thickness = Math.max(
    PORTRAIT_RULES.borderMinPixels,
    Math.round(Math.min(width, height) * PORTRAIT_RULES.borderFraction),
  );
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

/**
 * Find one complete upright card inside a portrait screenshot, or return null.
 * Coordinates are in the same pixel space as the supplied image.
 */
export function findPortraitScreenshotCard(image: PortraitImage): PortraitMatch | null {
  const { width, height, data } = image;
  if (width < PORTRAIT_RULES.minImageWidth || height < PORTRAIT_RULES.minImageHeight) return null;
  if (height <= width) return null;
  if (data.length < width * height * 4) return null;
  const border = collectBorderOffsets(width, height);
  if (border.length < 64) return null;
  const winners: BoxCandidate[] = [];
  for (const seed of PORTRAIT_RULES.seeds) {
    const centres = learnBorderColours(data, border, seed);
    const candidates = candidatesForRestart(image, centres);
    if (candidates.length === 0) continue;
    // Largest valid component of one restart; ambiguity made it abstain above.
    winners.push(candidates[0]);
  }
  // At least two independently seeded colour models must agree on the object.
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
  return {
    box: representative.box,
    confidence: Math.round(representative.fill * 1000) / 10,
  };
}
