import { describe, expect, it } from "vitest";
import { detectCardCrop, type CropBox, type RgbaImage } from "../src/lib/detect";
import {
  alignScreenshotBoxToPixels,
  findCenteredPosterCard,
  findCenteredFramedScreenshotCard,
  findEdgeSpanningScreenshotCard,
  findPortraitScreenshotCard,
  hasSupportedCardOutline,
  tightenSoftHaloBoxToPixels,
} from "../src/lib/portrait-detect";

type Palette = "dark-card-on-pastel" | "bright-card-on-purple";

function setPixel(rgba: Uint8ClampedArray, width: number, x: number, y: number, r: number, g: number, b: number): void {
  const offset = (y * width + x) * 4;
  rgba[offset] = r;
  rgba[offset + 1] = g;
  rgba[offset + 2] = b;
  rgba[offset + 3] = 255;
}

/**
 * Synthetic portrait screenshot: a textured pastel / dark gradient background
 * and one complete, richly patterned upright card at the requested position.
 * Every pixel here is generated in code; no real card artwork is stored.
 */
function syntheticScreenshot(
  width: number,
  height: number,
  boxes: ReadonlyArray<CropBox>,
  palette: Palette = "dark-card-on-pastel",
): RgbaImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const wave = Math.round(10 * Math.sin((x + y * 0.45) * 0.045));
      let r: number;
      let g: number;
      let b: number;
      if (palette === "dark-card-on-pastel") {
        r = 158 + Math.round((y / height) * 24) + wave;
        g = 207 + Math.round((x / width) * 14) + wave;
        b = 233 + Math.round((y / height) * 10);
      } else {
        r = 63 + Math.round((y / height) * 35) + wave;
        g = 45 + Math.round((x / width) * 16);
        b = 92 + Math.round((y / height) * 48) + wave;
      }
      setPixel(rgba, width, x, y, r, g, b);
    }
  }
  for (const box of boxes) {
    for (let y = Math.max(0, box.y); y < Math.min(height, box.y + box.height); y += 1) {
      for (let x = Math.max(0, box.x); x < Math.min(width, box.x + box.width); x += 1) {
        const localX = x - box.x;
        const localY = y - box.y;
        const onCard = x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height;
        if (!onCard) continue;
        const border = localX < 7 || localY < 7 || localX >= box.width - 7 || localY >= box.height - 7;
        const cell = (Math.floor(localX / 11) + Math.floor(localY / 13)) % 2;
        if (palette === "dark-card-on-pastel") {
          if (border) setPixel(rgba, width, x, y, 38, 24, 47);
          else if (cell === 0) setPixel(rgba, width, x, y, 92 + (localX % 29), 35 + (localY % 41), 67);
          else setPixel(rgba, width, x, y, 27 + (localX % 23), 88 + (localY % 37), 103);
        } else {
          if (border) setPixel(rgba, width, x, y, 248, 218, 92);
          else if (cell === 0) setPixel(rgba, width, x, y, 233, 223, 179 - (localY % 35));
          else setPixel(rgba, width, x, y, 140 + (localX % 31), 165 + (localY % 27), 190);
        }
      }
    }
  }
  return { width, height, data: rgba };
}

describe("portrait screenshot card finder", () => {
  it("finds a card at arbitrary positions instead of using a fixed template", () => {
    const cases = [
      { width: 480, height: 900, box: { x: 24, y: 130, width: 280, height: 400 } },
      { width: 420, height: 760, box: { x: 144, y: 360, width: 260, height: 380 } },
      { width: 540, height: 800, box: { x: 510 - 286, y: 42, width: 286, height: 410 } },
    ];
    for (const { width, height, box } of cases) {
      const image = syntheticScreenshot(width, height, [box]);
      const found = findPortraitScreenshotCard(image);
      expect(found, `card at ${box.x},${box.y}`).not.toBeNull();
      expect(found?.box).toEqual(box);
      const detected = detectCardCrop(image);
      expect(detected.ok).toBe(true);
      if (detected.ok) {
        expect(detected.kind).toBe("portrait-screenshot");
        expect(detected.box).toEqual(box);
      }
      // Deterministic clustering: the same pixels always yield the same crop.
      expect(findPortraitScreenshotCard(image)).toEqual(found);
    }
  }, 15_000);

  it("handles a bright card on a dark purple background as well as a dark card on pastel", () => {
    const box = { x: 62, y: 118, width: 314, height: 445 };
    const image = syntheticScreenshot(492, 704, [box], "bright-card-on-purple");
    const detected = detectCardCrop(image);
    expect(detected.ok).toBe(true);
    if (detected.ok) expect(detected.box).toEqual(box);
  }, 15_000);

  it("finds a card in a landscape screenshot as well as in a portrait one", () => {
    const box = { x: 340, y: 78, width: 280, height: 392 };
    const detected = detectCardCrop(syntheticScreenshot(960, 600, [box]));
    expect(detected.ok).toBe(true);
    if (detected.ok) {
      expect(detected.kind).toBe("portrait-screenshot");
      expect(detected.box).toEqual(box);
    }
  }, 15_000);

  it("snaps a vivid inner region outward to include its dark card frame", () => {
    const width = 480;
    const height = 820;
    const outer = { x: 70, y: 150, width: 300, height: 420 };
    const frame = 18;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let r = 2;
        let g = 2;
        let b = 3;
        const inOuter = x >= outer.x && x < outer.x + outer.width && y >= outer.y && y < outer.y + outer.height;
        if (inOuter) {
          const inArt = x >= outer.x + frame && x < outer.x + outer.width - frame && y >= outer.y + frame && y < outer.y + outer.height - frame;
          if (inArt) {
            const cell = (Math.floor((x - outer.x) / 17) + Math.floor((y - outer.y) / 19)) % 2;
            r = cell === 0 ? 244 - (x % 19) : 34 + (y % 21);
            g = cell === 0 ? 204 + (y % 27) : 72;
            b = cell === 0 ? 92 : 128 - (x % 23);
          } else {
            // Deliberately too close to the black gallery background for the
            // colour-distance foreground mask to include it.
            r = 11; g = 11; b = 13;
          }
        }
        setPixel(rgba, width, x, y, r, g, b);
      }
    }
    const found = findPortraitScreenshotCard({ width, height, data: rgba });
    expect(found?.box).toEqual(outer);
  }, 15_000);

  it("finds a full-bleed card when its side edges touch the screenshot border", () => {
    const width = 400;
    const height = 760;
    const top = 120;
    const cardHeight = 560;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (y >= top && y < top + cardHeight) {
          const cell = (Math.floor(x / 21) + Math.floor((y - top) / 23)) % 2;
          setPixel(rgba, width, x, y, cell === 0 ? 248 - (x % 19) : 32 + (x % 23), cell === 0 ? 216 + (y % 21) : 72, cell === 0 ? 95 : 128 - (y % 23));
        } else {
          setPixel(rgba, width, x, y, 0, 0, 0);
        }
      }
    }
    const image = { width, height, data: rgba };
    expect(findEdgeSpanningScreenshotCard(image)?.box).toEqual({ x: 0, y: top, width, height: cardHeight });
    const detected = detectCardCrop(image);
    expect(detected.ok).toBe(true);
    if (detected.ok) expect(detected.box).toEqual({ x: 0, y: top, width, height: cardHeight });
  }, 15_000);

  it("keeps a full-width metallic bezel when the colour model sees only the vivid centre", () => {
    const width = 480;
    const height = 820;
    const outer = { x: 0, y: 74, width, height: 674 };
    const thickness = 16;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (y < outer.y || y >= outer.y + outer.height) {
          setPixel(rgba, width, x, y, 4, 5, 7);
        } else if (x < thickness || x >= width - thickness || y < outer.y + thickness || y >= outer.y + outer.height - thickness) {
          setPixel(rgba, width, x, y, 74, 78, 84);
        } else {
          const cell = (Math.floor(x / 17) + Math.floor(y / 19)) % 2;
          setPixel(rgba, width, x, y, cell === 0 ? 232 - (x % 19) : 42 + (y % 23), cell === 0 ? 173 + (y % 29) : 92, cell === 0 ? 84 : 151 - (x % 31));
        }
      }
    }
    const image = { width, height, data: rgba };
    expect(findEdgeSpanningScreenshotCard(image)?.box).toEqual(outer);
    const found = findPortraitScreenshotCard(image);
    // The colour component stops at the richer x=16…463 centre; the spanning
    // outer bezel is larger and closer to card proportions, so it must win.
    expect(found?.box).toEqual(outer);
  }, 15_000);

  it("finds a centered metallic bezel on a cluttered dark game screen", () => {
    const width = 360;
    const height = 640;
    const outer = { x: 56, y: 133, width: 248, height: 362 };
    const frame = 8;
    const groove = 2;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        // Dark game UI with unrelated bright stripes/icons. These must not be
        // mistaken for the card frame or pull its bezel outward.
        let r = 15 + (x % 5);
        let g = 18 + (y % 3);
        let b = 26 + ((x + y) % 4);
        if ((y >= 38 && y <= 43 && x > 42 && x < 300) || (x >= 16 && x <= 20 && y > 120 && y < 520)) {
          r = 68; g = 83; b = 101;
        }
        const insideOuter = x >= outer.x && x < outer.x + outer.width && y >= outer.y && y < outer.y + outer.height;
        if (insideOuter) {
          const depth = Math.min(x - outer.x, outer.x + outer.width - 1 - x, y - outer.y, outer.y + outer.height - 1 - y);
          if (depth < frame) {
            r = 112; g = 119; b = 133;
          } else if (depth < frame + groove) {
            r = 22; g = 18; b = 32;
          } else {
            const cell = (Math.floor((x - outer.x) / 13) + Math.floor((y - outer.y) / 17)) % 2;
            r = cell === 0 ? 228 - (x % 23) : 41 + (y % 29);
            g = cell === 0 ? 184 + (y % 31) : 88;
            b = cell === 0 ? 100 : 177 - (x % 27);
          }
        } else if (y >= outer.y + outer.height + 12 && y <= outer.y + outer.height + 13 && x >= outer.x && x < outer.x + outer.width) {
          // A detached thin UI stripe lies within the outward search radius.
          r = 92; g = 85; b = 80;
        }
        setPixel(rgba, width, x, y, r, g, b);
      }
    }
    const image = { width, height, data: rgba };
    expect(findCenteredFramedScreenshotCard(image)?.box).toEqual(outer);
  }, 15_000);

  it("keeps a full-width card with a dark border instead of rejecting dark side strips", () => {
    const width = 480;
    const height = 900;
    const outer = { x: 0, y: 104, width, height: 700 };
    const frame = 15;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const t = y / (height - 1);
        let r = 228 - t * 34;
        let g = 224 - t * 12;
        let b = 203 + t * 22;
        const inside = x >= outer.x && x < outer.x + outer.width && y >= outer.y && y < outer.y + outer.height;
        if (inside) {
          const nearEdge = x < frame || x >= width - frame || y < outer.y + frame || y >= outer.y + outer.height - frame;
          if (nearEdge) {
            r = 18; g = 12; b = 12;
          } else {
            const cell = (Math.floor(x / 18) + Math.floor(y / 23)) % 2;
            r = cell === 0 ? 235 - (x % 27) : 37 + (y % 31);
            g = cell === 0 ? 205 - (y % 29) : 92 + (x % 23);
            b = cell === 0 ? 85 : 174 - (y % 37);
          }
        }
        setPixel(rgba, width, x, y, r, g, b);
      }
    }
    const image = { width, height, data: rgba };
    // The sides are black card border, not bright background. A true
    // full-width edge is still visible at top/bottom on both side margins.
    expect(findEdgeSpanningScreenshotCard(image)?.box).toEqual(outer);
    expect(findPortraitScreenshotCard(image)?.box).toEqual(outer);
  }, 15_000);

  it("rejects stacked bright UI rows whose outer rectangle imitates a card", () => {
    const width = 360;
    const height = 640;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const rowColors = [[49, 82, 118], [105, 72, 118], [48, 114, 111], [143, 110, 65], [80, 64, 112]];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const t = y / height;
        setPixel(rgba, width, x, y, 9 + t * 21, 13 + t * 11, 24 + t * 26);
      }
    }
    for (let i = 0; i < 5; i += 1) {
      const top = 40 + i * 92;
      for (let y = top; y < top + 69; y += 1) {
        for (let x = 19; x < 341; x += 1) {
          const color = rowColors[i];
          let r = color[0], g = color[1], b = color[2];
          const dx = x - 52, dy = y - (top + 34);
          if (dx * dx + dy * dy < 21 * 21) { r = 226; g = 193; b = 139; }
          if (x >= 88 && x < 320 && y >= top + 17 && y < top + 29) { r = 224; g = 210; b = 190; }
          if (x >= 88 && x < 270 && y >= top + 40 && y < top + 46) { r = 225; g = 190; b = 157; }
          setPixel(rgba, width, x, y, r, g, b);
        }
      }
    }
    // Five filled rounded rows have strong top/bottom lines and bright side
    // bands. The gaps leave only ~78% side-edge coverage: not one rectangle.
    expect(findCenteredFramedScreenshotCard({ width, height, data: rgba })).toBeNull();
    expect(findPortraitScreenshotCard({ width, height, data: rgba })).toBeNull();
  }, 15_000);

  it("centered-frame fallback rejects the union of overlapping cards", () => {
    const image = syntheticScreenshot(480, 800, [
      { x: 70, y: 130, width: 230, height: 325 },
      { x: 240, y: 200, width: 230, height: 325 },
      { x: 40, y: 430, width: 230, height: 325 },
    ]);
    expect(findCenteredFramedScreenshotCard(image)).toBeNull();
  }, 15_000);

  it("rejects a colour-mask mountain formed by overlapping cards, but keeps a clean card outline", () => {
    const merged = syntheticScreenshot(480, 800, [
      { x: 70, y: 130, width: 230, height: 325 },
      { x: 240, y: 200, width: 230, height: 325 },
      { x: 40, y: 430, width: 230, height: 325 },
    ]);
    const rough = findPortraitScreenshotCard(merged);
    expect(rough).not.toBeNull();
    expect(hasSupportedCardOutline(merged, rough!.box)).toBe(false);
    const clean = syntheticScreenshot(480, 800, [{ x: 120, y: 180, width: 250, height: 350 }]);
    const found = findPortraitScreenshotCard(clean);
    expect(found).not.toBeNull();
    expect(hasSupportedCardOutline(clean, found!.box)).toBe(true);
  }, 15_000);

  it("recovers a small complete card near the side with the null-only clean-border retry", () => {
    const expected = { x: 12, y: 345, width: 142, height: 198 };
    const image = syntheticScreenshot(720, 1280, [expected]);
    expect(findPortraitScreenshotCard(image)?.box).toEqual(expected);
  }, 15_000);

  it("finds one centered rounded card on a landscape promo poster using RGB-vector side evidence", () => {
    const expected = { x: 382, y: 173, width: 514, height: 717 };
    const image = syntheticScreenshot(1280, 1024, [expected]);
    expect(findCenteredPosterCard(image)?.box).toEqual(expected);
    const detected = detectCardCrop(image);
    expect(detected.ok).toBe(true);
    if (detected.ok) {
      expect(detected.box).toEqual(expected);
      expect(detected.kind).toBe("portrait-screenshot");
    }
  }, 15_000);

  it("recovers the complete outer card on a near-square decorated canvas", () => {
    const expected = { x: 75, y: 38, width: 514, height: 717 };
    const image = syntheticScreenshot(685, 780, [expected]);
    expect(findCenteredPosterCard(image)?.box).toEqual(expected);
    const detected = detectCardCrop(image);
    expect(detected.ok).toBe(true);
    if (detected.ok) expect(detected.box).toEqual(expected);
  }, 15_000);

  it("snaps a rounded screenshot box to the exact original border pixels", () => {
    const width = 600;
    const height = 900;
    const card = { x: 60, y: 120, width: 400, height: 560 };
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let value = 40;
        const right = card.x + card.width;
        const bottom = card.y + card.height;
        if (x >= card.x && x < right && y >= card.y && y < bottom) {
          const depth = Math.min(x - card.x, right - 1 - x, y - card.y, bottom - 1 - y);
          // A bright outer rim surrounds a sharper dark decorative line. The
          // outer silhouette must win even though the inner line is stronger.
          value = depth < 7 || depth >= 10 ? 225 : 5;
        }
        setPixel(rgba, width, x, y, value, value, value);
      }
    }
    const rounded = { x: 56, y: 116, width: 411, height: 568 };
    const aligned = alignScreenshotBoxToPixels({ width, height, data: rgba }, rounded);
    expect(aligned).toEqual(card);
    // Filling the outer rim to the image edge must not snap to interior art.
    const fullBleed = alignScreenshotBoxToPixels({ width, height, data: rgba }, { ...card, x: 0, width });
    expect(fullBleed.x).toBe(0);
    expect(fullBleed.width).toBe(width);
  });

  it("keeps an already exact border even when a nearby UI stripe is stronger", () => {
    const width = 320;
    const height = 480;
    const card = { x: 52, y: 84, width: 216, height: 302 };
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let value = 30;
        if (x >= card.x && x < card.x + card.width && y >= card.y && y < card.y + card.height) value = 200;
        if (y === card.y + card.height + 8 || y === card.y + card.height + 9) value = 245;
        setPixel(rgba, width, x, y, value, value, value);
      }
    }
    // The mapped box is already on the real edge. A brighter full-width UI
    // stripe eight pixels below must not pull the bottom outward.
    expect(alignScreenshotBoxToPixels({ width, height, data: rgba }, card)).toEqual(card);
  });

  it("trims only the faint tail of a soft glow at half border brightness", () => {
    const width = 360;
    const height = 500;
    const actual = { x: 70, y: 100, width: 240, height: 336 };
    const approximate = { x: 62, y: 92, width: 256, height: 352 };
    const rgba = new Uint8ClampedArray(width * height * 4);
    const values = new Uint8ClampedArray(width * height);
    values.fill(50);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const insideY = y >= actual.y && y < actual.y + actual.height;
        const insideX = x >= actual.x && x < actual.x + actual.width;
        if (insideX && insideY) {
          values[y * width + x] = 230;
        } else if (insideY && x >= approximate.x && x < approximate.x + approximate.width) {
          // A smooth eight-pixel glow ramp: 20 luma per step, reaching the
          // 230 plateau exactly at the observed bright boundary.
          const step = x < actual.x ? x - approximate.x : approximate.x + approximate.width - 1 - x;
          values[y * width + x] = 70 + step * 20;
        } else if (insideX && y >= approximate.y && y < approximate.y + approximate.height) {
          const step = y < actual.y ? y - approximate.y : approximate.y + approximate.height - 1 - y;
          values[y * width + x] = 70 + step * 20;
        } else if (
          (x >= 20 && x <= 24 && y >= approximate.y && y < approximate.y + approximate.height)
          || (y >= 20 && y <= 24 && x >= approximate.x && x < approximate.x + approximate.width)
        ) {
          // Sharp UI ornaments lie outside the near-edge softness test. They
          // must not be mistaken for a crisp card border or bias the baseline.
          values[y * width + x] = 180;
        }
      }
    }
    for (let pixel = 0, offset = 0; pixel < values.length; pixel += 1, offset += 4) {
      setPixel(rgba, width, pixel % width, Math.floor(pixel / width), values[pixel], values[pixel], values[pixel]);
    }
    // With a 50 background, 230 plateau and 20/step ramp, half height is 140:
    // four steps inside each coarse side. It keeps the bright rim and removes
    // only the lower half of the glow tail.
    expect(tightenSoftHaloBoxToPixels({ width, height, data: rgba }, approximate))
      .toEqual({ x: 66, y: 96, width: 248, height: 344 });
  });

  it("snaps a coloured shadow halo inward to the sharp RGB card edge", () => {
    const width = 360;
    const height = 500;
    const actual = { x: 80, y: 100, width: 200, height: 280 };
    const approximate = { x: 56, y: 76, width: 248, height: 328 };
    const rgba = new Uint8ClampedArray(width * height * 4);
    const backdrop = [218, 205, 186];
    const shadow = [50, 52, 60];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const insideApprox = x >= approximate.x && x < approximate.x + approximate.width && y >= approximate.y && y < approximate.y + approximate.height;
        const insideActual = x >= actual.x && x < actual.x + actual.width && y >= actual.y && y < actual.y + actual.height;
        let r = backdrop[0], g = backdrop[1], b = backdrop[2];
        if (insideActual) {
          const border = Math.min(x - actual.x, actual.x + actual.width - 1 - x, y - actual.y, actual.y + actual.height - 1 - y) < 7;
          if (border) { r = 245; g = 209; b = 102; }
          else {
            const cell = (Math.floor(x / 19) + Math.floor(y / 21)) % 2;
            r = cell ? 189 : 42; g = cell ? 83 : 131; b = cell ? 98 : 177;
          }
        } else if (insideApprox) {
          // Soft dark drop-shadow ramp: boundary contrast is tiny near the coarse
          // box and becomes much sharper at the opaque card's RGB edge inside.
          const depth = Math.min(
            x - approximate.x, approximate.x + approximate.width - 1 - x,
            y - approximate.y, approximate.y + approximate.height - 1 - y,
          );
          const maxDepth = 24;
          const t = Math.min(1, (depth + 1) / maxDepth);
          r = Math.round(backdrop[0] + (shadow[0] - backdrop[0]) * t);
          g = Math.round(backdrop[1] + (shadow[1] - backdrop[1]) * t);
          b = Math.round(backdrop[2] + (shadow[2] - backdrop[2]) * t);
        }
        setPixel(rgba, width, x, y, r, g, b);
      }
    }
    expect(tightenSoftHaloBoxToPixels({ width, height, data: rgba }, approximate)).toEqual(actual);
  });

  it("never trims a full-bleed box inward from the screenshot edge", () => {
    const width = 240;
    const height = 336;
    const actual = { x: 0, y: 0, width, height };
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const cell = (Math.floor(x / 19) + Math.floor(y / 23)) % 2;
        setPixel(rgba, width, x, y, cell ? 233 : 38, cell ? 179 : 118, cell ? 77 : 155);
      }
    }
    expect(tightenSoftHaloBoxToPixels({ width, height, data: rgba }, actual)).toEqual(actual);
  });

  it("rejects a flat coloured panel with card-like proportions", () => {
    const width = 420;
    const height = 760;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const inPanel = x >= 80 && x < 80 + 270 && y >= 190 && y < 190 + 380;
        const value = inPanel ? 58 : 202;
        const offset = (y * width + x) * 4;
        rgba.set([value, value + (inPanel ? 5 : -12), value + (inPanel ? 9 : 5), 255], offset);
      }
    }
    expect(findPortraitScreenshotCard({ width, height, data: rgba })).toBeNull();
    expect(detectCardCrop({ width, height, data: rgba }).ok).toBe(false);
  });

  it("rejects two competing full-card candidates instead of picking one at random", () => {
    const image = syntheticScreenshot(860, 900, [
      { x: 52, y: 235, width: 280, height: 400 },
      { x: 436, y: 252, width: 280, height: 400 },
    ]);
    expect(findPortraitScreenshotCard(image)).toBeNull();
  }, 15_000);

  it("rejects clipped cards and shapes with non-card proportions", () => {
    const clipped = syntheticScreenshot(480, 900, [{ x: 320, y: 140, width: 280, height: 400 }]);
    expect(findPortraitScreenshotCard(clipped)).toBeNull();
    const wide = syntheticScreenshot(640, 900, [{ x: 30, y: 220, width: 570, height: 310 }]);
    expect(findPortraitScreenshotCard(wide)).toBeNull();
    const tall = syntheticScreenshot(640, 900, [{ x: 150, y: 80, width: 230, height: 700 }]);
    expect(findPortraitScreenshotCard(tall)).toBeNull();
  }, 15_000);

  it("rejects random noise portrait images", () => {
    const width = 360;
    const height = 640;
    const rgba = new Uint8ClampedArray(width * height * 4);
    let state = 987654321;
    for (let i = 0; i < rgba.length; i += 4) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      rgba[i] = state & 255;
      rgba[i + 1] = (state >>> 8) & 255;
      rgba[i + 2] = (state >>> 16) & 255;
      rgba[i + 3] = 255;
    }
    expect(findPortraitScreenshotCard({ width, height, data: rgba })).toBeNull();
  }, 15_000);

  it("does not attempt generic portrait detection on landscape or tiny images", () => {
    const box = { x: 60, y: 100, width: 300, height: 430 };
    const image = syntheticScreenshot(492, 704, [box]);
    expect(findPortraitScreenshotCard({ width: image.height, height: image.width, data: new Uint8ClampedArray(image.height * image.width * 4).fill(128) })).toBeNull();
    expect(findPortraitScreenshotCard({ width: 200, height: 310, data: new Uint8ClampedArray(200 * 310 * 4).fill(128) })).toBeNull();
  });
});
