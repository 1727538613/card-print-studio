import { describe, expect, it } from "vitest";
import {
  COPIES,
  GRID,
  PAGE,
  buildLayout,
  clampCopies,
  fitCardInSlot,
  formatBytes,
  pageCountFor,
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
