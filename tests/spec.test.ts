import { describe, expect, it } from "vitest";
import {
  CARD_SIZE_PRESETS,
  COPIES,
  DEFAULT_LAYOUT_SETTINGS,
  GRID,
  LAYOUT_LIMITS,
  PAGE,
  buildGrid,
  buildLayout,
  clampCopies,
  fitCardInSlot,
  formatBytes,
  formatMillimetres,
  makeOutputBaseName,
  pageCountFor,
  totalCopyCount,
} from "../src/lib/spec";

const card471 = { width: 471, height: 656 };

describe("print template geometry", () => {
  it("is a centered A4 3×3 grid of 63×88 mm slots with 4 mm gaps", () => {
    expect(PAGE).toEqual({ widthMm: 210, heightMm: 297 });
    expect(GRID.cols * GRID.cols).toBe(9);
    expect(GRID.leftMm).toBeCloseTo((210 - (3 * 63 + 2 * 4)) / 2, 8);
    expect(GRID.topMm).toBeCloseTo((297 - (3 * 88 + 2 * 4)) / 2, 8);
  });

  it("fits a normal card by width without distortion", () => {
    const fitted = fitCardInSlot(471, 656);
    expect(fitted.widthMm).toBeCloseTo(63, 10);
    expect(fitted.heightMm).toBeCloseTo((63 * 656) / 471, 10);
    expect(fitted.heightMm).toBeLessThanOrEqual(88);
  });

  it("fits an unusually narrow card by height instead of overflowing its slot", () => {
    const fitted = fitCardInSlot(680, 1000); // ratio 0.68
    expect(fitted.heightMm).toBeCloseTo(88, 10);
    expect(fitted.widthMm).toBeCloseTo(59.84, 10);
    expect(fitted.widthMm).toBeLessThan(63);
  });
});

describe("batch copies and automatic pagination", () => {
  it("lays out one design once on page 1 centered in the first 63×88 slot", () => {
    const pages = buildLayout([card471], 1);
    expect(pages).toHaveLength(1);
    expect(pages[0].placements).toHaveLength(1);
    const p = pages[0].placements[0];
    expect(p.cardIndex).toBe(0);
    expect(p.copyIndex).toBe(1);
    expect(p.widthMm).toBeCloseTo(63, 10);
    expect(p.xMm).toBeCloseTo(6.5, 10);
    expect(p.yMm).toBeCloseTo(12.5 + (88 - p.heightMm) / 2, 10);
  });

  it("matches the reference print run: 12 designs × 4 copies = 48 cards on 6 A4 pages", () => {
    const cards = Array.from({ length: 12 }, () => card471);
    const pages = buildLayout(cards, 4);
    expect(pages.map((page) => page.placements.length)).toEqual([9, 9, 9, 9, 9, 3]);
    expect(pageCountFor(12, 4)).toBe(6);
    const placements = pages.flatMap((page) => page.placements);
    expect(placements).toHaveLength(48);
    for (let cardIndex = 0; cardIndex < 12; cardIndex += 1) {
      const copies = placements.filter((p) => p.cardIndex === cardIndex);
      expect(copies.map((p) => p.copyIndex)).toEqual([1, 2, 3, 4]);
    }
    // The last page contains copies 2–4 of the last design; copy 1 ends page 5.
    expect(pages[4].placements.at(-1)).toMatchObject({ cardIndex: 11, copyIndex: 1, slotIndex: 8 });
    expect(pages[5].placements.map((p) => p.copyIndex)).toEqual([2, 3, 4]);
    expect(pages[5].placements.map((p) => p.slotIndex)).toEqual([0, 1, 2]);
  });

  it("keeps every placement inside A4 and never overlaps another placement on its page", () => {
    const cards = Array.from({ length: 17 }, (_, index) => ({
      width: 471 + (index % 4) * 4,
      height: 655 + (index % 3) * 2,
    }));
    for (let copies = 1; copies <= 9; copies += 1) {
      const pages = buildLayout(cards, copies);
      expect(pages).toHaveLength(Math.ceil((17 * copies) / 9));
      expect(pages.flatMap((page) => page.placements)).toHaveLength(17 * copies);
      for (const page of pages) {
        for (const p of page.placements) {
          expect(p.xMm).toBeGreaterThanOrEqual(GRID.leftMm - 1e-8);
          expect(p.yMm).toBeGreaterThanOrEqual(GRID.topMm - 1e-8);
          expect(p.xMm + p.widthMm).toBeLessThanOrEqual(PAGE.widthMm - GRID.leftMm + 1e-8);
          expect(p.yMm + p.heightMm).toBeLessThanOrEqual(PAGE.heightMm - GRID.topMm + 1e-8);
          expect(p.widthMm).toBeLessThanOrEqual(63 + 1e-8);
          expect(p.heightMm).toBeLessThanOrEqual(88 + 1e-8);
        }
        for (let i = 0; i < page.placements.length; i += 1) {
          for (let j = i + 1; j < page.placements.length; j += 1) {
            const a = page.placements[i];
            const b = page.placements[j];
            const overlapX = Math.min(a.xMm + a.widthMm, b.xMm + b.widthMm) - Math.max(a.xMm, b.xMm);
            const overlapY = Math.min(a.yMm + a.heightMm, b.yMm + b.heightMm) - Math.max(a.yMm, b.yMm);
            expect(overlapX > 0 && overlapY > 0).toBe(false);
          }
        }
      }
    }
  });

  it("handles empty input and rejects invalid copies", () => {
    expect(buildLayout([], 4)).toEqual([]);
    expect(pageCountFor(0, 4)).toBe(0);
    expect(() => buildLayout([card471], 0)).toThrow();
    expect(() => buildLayout([card471], 10)).toThrow();
    expect(() => buildLayout([card471], 1.5)).toThrow();
  });

  it("clamps the setting to integer 1–9 and defaults to 4", () => {
    expect(COPIES.defaultValue).toBe(4);
    expect([Number.NaN, -3, 0, 1, 4, 9, 10, 88.6].map(clampCopies)).toEqual([4, 1, 1, 1, 4, 9, 9, 9]);
  });

  it("formats byte counts for guardrail messages", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(15 * 1024 * 1024)).toBe("15 MB");
    expect(formatBytes(60 * 1024 * 1024)).toBe("60 MB");
  });
});

describe("configurable card size and gap", () => {
  it("keeps the historical 3×3 default exactly", () => {
    expect(buildGrid()).toEqual({
      columns: 3,
      rows: 3,
      slotsPerPage: 9,
      cardWidthMm: 63,
      cardHeightMm: 88,
      gapMm: 4,
      leftMm: 6.5,
      topMm: 12.5,
      widthMm: 197,
      heightMm: 272,
    });
    expect(DEFAULT_LAYOUT_SETTINGS).toEqual({ cardWidthMm: 63, cardHeightMm: 88, gapMm: 4 });
    expect(CARD_SIZE_PRESETS.map((preset) => [preset.id, preset.widthMm, preset.heightMm])).toEqual([
      ["standard", 63, 88],
      ["small", 59, 86],
    ]);
  });

  it("recomputes columns, rows, page count and centered positions", () => {
    expect(buildGrid({ cardWidthMm: 59, cardHeightMm: 86, gapMm: 4 })).toMatchObject({
      columns: 3, rows: 3, slotsPerPage: 9, leftMm: 12.5, topMm: 15.5, widthMm: 185, heightMm: 266,
    });
    expect(buildGrid({ cardWidthMm: 70, cardHeightMm: 100, gapMm: 5 })).toMatchObject({
      columns: 2, rows: 2, slotsPerPage: 4, leftMm: 32.5, topMm: 46, widthMm: 145, heightMm: 205,
    });
    expect(buildGrid({ cardWidthMm: 46, cardHeightMm: 66, gapMm: 3 })).toMatchObject({
      columns: 4, rows: 3, slotsPerPage: 12, leftMm: 8.5, topMm: 46.5, widthMm: 193, heightMm: 204,
    });
    expect(buildGrid({ cardWidthMm: 30, cardHeightMm: 40, gapMm: 0 })).toMatchObject({
      columns: 6, rows: 6, slotsPerPage: 36, leftMm: 15, topMm: 28.5,
    });
  });

  it("lays out custom 46×66mm cards with 3mm gaps and reflows 16 copies onto pages of 12", () => {
    const settings = { cardWidthMm: 46, cardHeightMm: 66, gapMm: 3 };
    const cards = Array.from({ length: 4 }, () => ({ width: 460, height: 660 }));
    const pages = buildLayout(cards, 4, settings);
    expect(pages.map((page) => page.placements.length)).toEqual([12, 4]);
    expect(pageCountFor(4, 4, settings)).toBe(2);
    const first = pages[0].placements;
    for (let index = 0; index < first.length; index += 1) {
      const placement = first[index];
      const column = index % 4;
      const row = Math.floor(index / 4);
      expect(placement.widthMm).toBeCloseTo(46, 10);
      expect(placement.heightMm).toBeCloseTo(66, 10);
      expect(placement.xMm).toBeCloseTo(8.5 + column * (46 + 3), 10);
      expect(placement.yMm).toBeCloseTo(46.5 + row * (66 + 3), 10);
    }
    // Matching source ratios make the configured gap the actual edge gap.
    expect(first[1].xMm - (first[0].xMm + first[0].widthMm)).toBeCloseTo(3, 10);
    expect(first[4].yMm - (first[0].yMm + first[0].heightMm)).toBeCloseTo(3, 10);
  });

  it("keeps every combination in the allowed range inside A4 with no overlap", () => {
    const settingsList = [
      { cardWidthMm: 30, cardHeightMm: 40, gapMm: 0 },
      { cardWidthMm: 46, cardHeightMm: 66, gapMm: 3 },
      { cardWidthMm: 59, cardHeightMm: 86, gapMm: 8 },
      { cardWidthMm: 70, cardHeightMm: 100, gapMm: 5 },
      { cardWidthMm: 120, cardHeightMm: 160, gapMm: 10 },
      { cardWidthMm: 197, cardHeightMm: 272, gapMm: 30 },
      { cardWidthMm: 59.5, cardHeightMm: 87.5, gapMm: 2.5 },
    ];
    const cards = Array.from({ length: 6 }, (_, index) => ({ width: 471 + index * 9, height: 656 + index * 5 }));
    for (const settings of settingsList) {
      const grid = buildGrid(settings);
      const pages = buildLayout(cards, 4, settings);
      expect(pages.flatMap((page) => page.placements)).toHaveLength(24);
      expect(pages).toHaveLength(Math.ceil(24 / grid.slotsPerPage));
      expect(grid.leftMm).toBeCloseTo((PAGE.widthMm - grid.widthMm) / 2, 10);
      expect(grid.topMm).toBeCloseTo((PAGE.heightMm - grid.heightMm) / 2, 10);
      expect(grid.leftMm).toBeGreaterThanOrEqual(GRID.leftMm - 1e-8);
      expect(grid.topMm).toBeGreaterThanOrEqual(GRID.topMm - 1e-8);
      for (const page of pages) {
        for (const p of page.placements) {
          expect(p.xMm).toBeGreaterThanOrEqual(grid.leftMm - 1e-8);
          expect(p.yMm).toBeGreaterThanOrEqual(grid.topMm - 1e-8);
          expect(p.widthMm).toBeLessThanOrEqual(settings.cardWidthMm + 1e-8);
          expect(p.heightMm).toBeLessThanOrEqual(settings.cardHeightMm + 1e-8);
          expect(p.xMm + p.widthMm).toBeLessThanOrEqual(PAGE.widthMm - grid.leftMm + 1e-8);
          expect(p.yMm + p.heightMm).toBeLessThanOrEqual(PAGE.heightMm - grid.topMm + 1e-8);
        }
        for (let i = 0; i < page.placements.length; i += 1) {
          for (let j = i + 1; j < page.placements.length; j += 1) {
            const a = page.placements[i];
            const b = page.placements[j];
            const overlapX = Math.min(a.xMm + a.widthMm, b.xMm + b.widthMm) - Math.max(a.xMm, b.xMm);
            const overlapY = Math.min(a.yMm + a.heightMm, b.yMm + b.heightMm) - Math.max(a.yMm, b.yMm);
            expect(overlapX > 0.001 && overlapY > 0.001).toBe(false);
          }
        }
      }
    }
  });

  it("rejects dimensions or gaps outside the safe range", () => {
    expect(() => buildGrid({ cardWidthMm: LAYOUT_LIMITS.minCardWidthMm - 0.1, cardHeightMm: 88, gapMm: 4 })).toThrow();
    expect(() => buildGrid({ cardWidthMm: LAYOUT_LIMITS.maxCardWidthMm + 0.1, cardHeightMm: 88, gapMm: 4 })).toThrow();
    expect(() => buildGrid({ cardWidthMm: 63, cardHeightMm: LAYOUT_LIMITS.minCardHeightMm - 0.1, gapMm: 4 })).toThrow();
    expect(() => buildGrid({ cardWidthMm: 63, cardHeightMm: LAYOUT_LIMITS.maxCardHeightMm + 0.1, gapMm: 4 })).toThrow();
    expect(() => buildGrid({ cardWidthMm: 63, cardHeightMm: 88, gapMm: LAYOUT_LIMITS.maxGapMm + 0.1 })).toThrow();
    expect(() => buildGrid({ cardWidthMm: 63, cardHeightMm: 88, gapMm: -0.1 })).toThrow();
    expect(() => buildGrid({ cardWidthMm: Number.NaN, cardHeightMm: 88, gapMm: 4 })).toThrow();
    expect(formatMillimetres(63)).toBe("63");
    expect(formatMillimetres(63.5)).toBe("63.5");
    expect(formatMillimetres(4.25)).toBe("4.25");
  });
});

describe("per-card print counts", () => {
  it("prints each design its own count in upload order and paginates by the total", () => {
    const cards = Array.from({ length: 4 }, () => card471);
    const counts = [4, 1, 6, 9];
    const pages = buildLayout(cards, counts);
    expect(pages.map((page) => page.placements.length)).toEqual([9, 9, 2]);
    expect(pageCountFor(4, counts)).toBe(3);
    expect(totalCopyCount(counts)).toBe(20);
    const placements = pages.flatMap((page) => page.placements);
    expect(placements.map((p) => p.cardIndex)).toEqual([
      0, 0, 0, 0, 1, 2, 2, 2, 2,
      2, 2, 3, 3, 3, 3, 3, 3, 3,
      3, 3,
    ]);
    for (let cardIndex = 0; cardIndex < counts.length; cardIndex += 1) {
      const copies = placements.filter((p) => p.cardIndex === cardIndex);
      expect(copies.map((p) => p.copyIndex)).toEqual(Array.from({ length: counts[cardIndex] }, (_, i) => i + 1));
    }
  });

  it("uses per-card counts together with a custom grid", () => {
    const settings = { cardWidthMm: 46, cardHeightMm: 66, gapMm: 3 }; // 12 per page
    const cards = Array.from({ length: 3 }, () => card471);
    const counts = [1, 9, 3];
    const pages = buildLayout(cards, counts, settings);
    expect(pages.map((page) => page.placements.length)).toEqual([12, 1]);
    expect(pageCountFor(3, counts, settings)).toBe(2);
    expect(pages[1].placements[0]).toMatchObject({ cardIndex: 2, copyIndex: 3, slotIndex: 0 });
  });

  it("rejects missing, non-integer or out-of-range per-card counts", () => {
    const cards = Array.from({ length: 2 }, () => card471);
    expect(() => buildLayout(cards, [1])).toThrow(/数量必须与卡图数量一致/);
    expect(() => buildLayout(cards, [1, 0])).toThrow(/1–9/);
    expect(() => buildLayout(cards, [1, 10])).toThrow(/1–9/);
    expect(() => buildLayout(cards, [1, 2.5])).toThrow(/1–9/);
    expect(() => buildLayout(cards, [1, Number.NaN])).toThrow(/1–9/);
    expect(() => pageCountFor(2, [1, 10])).toThrow(/1–9/);
    expect(totalCopyCount(4)).toBe(4);
    expect(totalCopyCount([2, 5, 1])).toBe(8);
    expect(makeOutputBaseName(4, 18, 3)).toBe("卡图打印_A4_4款_18张_3页");
  });
});
