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

function lumaPlane(image: PortraitImage): Float32Array {
  const { width, height, data } = image;
  const luminance = new Float32Array(width * height);
  for (let pixel = 0, offset = 0; pixel < luminance.length; pixel += 1, offset += 4) {
    luminance[pixel] = 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
  }
  return luminance;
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
export function findPortraitScreenshotCard(image: PortraitImage): PortraitMatch | null {
  const { width, height, data } = image;
  if (width < PORTRAIT_RULES.minImageWidth || height < PORTRAIT_RULES.minImageHeight) return null;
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
  if (winners.length === 0) return findEdgeSpanningScreenshotCard(image);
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
    box: refineScreenshotBox(image, representative.box),
    confidence: Math.round(representative.fill * 1000) / 10,
  };
}
