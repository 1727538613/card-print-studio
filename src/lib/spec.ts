/**
 * Single source of truth for the print template and first-release guardrails.
 * All physical layout calculations stay in millimetres; exporters convert to
 * their own units so Word and PDF share the same geometry.
 */
export const PAGE = { widthMm: 210, heightMm: 297 } as const;

export const GRID = {
  cols: 3,
  rows: 3,
  slotWidthMm: 63,
  slotHeightMm: 88,
  gapMm: 4,
  leftMm: 6.5,
  topMm: 12.5,
} as const;

export const COPIES = { min: 1, max: 9, defaultValue: 4 } as const;

export const LIMITS = {
  maxFiles: 20,
  maxFileBytes: 15 * 1024 * 1024,
  maxBatchBytes: 60 * 1024 * 1024,
} as const;

export const ACCEPTED_FORMATS = ["jpg", "png", "webp"] as const;
export type InputFormat = (typeof ACCEPTED_FORMATS)[number];
export type ExportImageType = "jpg" | "png";

export const FORMAT_LABEL: Record<InputFormat, string> = {
  jpg: "JPG",
  png: "PNG",
  webp: "WebP",
};

export const UNSUPPORTED_FORMAT_MESSAGE =
  "暂不支持这种格式，请换成 JPG、PNG 或 WebP 图片。";

export const REJECTED_CARD_MESSAGE = "未识别到完整卡片，请先裁好再上传";

export type SourceImage = {
  /** Stable identity used by React keys / anchors, not sent anywhere. */
  id: string;
  name: string;
  width: number;
  height: number;
  /** jpg/png bytes sent to Word/PDF. WebP inputs are converted to PNG. */
  type: ExportImageType;
  data: Uint8Array;
  sourceFormat: InputFormat;
  wasCropped: boolean;
};

export type Placement = {
  pageIndex: number;
  slotIndex: number;
  cardIndex: number;
  copyIndex: number;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
};

export type PageLayout = {
  pageIndex: number;
  placements: Placement[];
};

export const EMU_PER_MM = 36_000;
export const PT_PER_MM = 72 / 25.4;

export function clampCopies(value: number): number {
  if (!Number.isFinite(value)) return COPIES.defaultValue;
  return Math.min(COPIES.max, Math.max(COPIES.min, Math.round(value)));
}

/** Fit the whole card into the slot without cropping or distorting it. */
export function fitCardInSlot(pixelWidth: number, pixelHeight: number) {
  if (pixelWidth <= 0 || pixelHeight <= 0) {
    throw new Error("Card dimensions must be positive.");
  }
  const scale = Math.min(
    GRID.slotWidthMm / pixelWidth,
    GRID.slotHeightMm / pixelHeight,
  );
  return { widthMm: pixelWidth * scale, heightMm: pixelHeight * scale };
}

/**
 * Lay out uploaded designs in upload order. Each design is repeated
 * consecutively `copies` times, row-major, then flows onto more A4 pages.
 */
export function buildLayout(
  dimensions: ReadonlyArray<{ width: number; height: number }>,
  copies: number,
): PageLayout[] {
  if (!Number.isInteger(copies) || copies < COPIES.min || copies > COPIES.max) {
    throw new Error("份数必须是 1–9 的整数。");
  }
  if (dimensions.length === 0) return [];

  const sequence: Array<{ cardIndex: number; copyIndex: number }> = [];
  for (let cardIndex = 0; cardIndex < dimensions.length; cardIndex += 1) {
    for (let copyIndex = 1; copyIndex <= copies; copyIndex += 1) {
      sequence.push({ cardIndex, copyIndex });
    }
  }

  const pages: PageLayout[] = [];
  const slotsPerPage = GRID.cols * GRID.rows;
  for (let start = 0; start < sequence.length; start += slotsPerPage) {
    const pageIndex = pages.length;
    const placements: Placement[] = [];
    for (let offset = 0; offset < slotsPerPage && start + offset < sequence.length; offset += 1) {
      const flatIndex = start + offset;
      const { cardIndex, copyIndex } = sequence[flatIndex];
      const dims = dimensions[cardIndex];
      const size = fitCardInSlot(dims.width, dims.height);
      const row = Math.floor(offset / GRID.cols);
      const col = offset % GRID.cols;
      placements.push({
        pageIndex,
        slotIndex: offset,
        cardIndex,
        copyIndex,
        xMm: GRID.leftMm + col * (GRID.slotWidthMm + GRID.gapMm) + (GRID.slotWidthMm - size.widthMm) / 2,
        yMm: GRID.topMm + row * (GRID.slotHeightMm + GRID.gapMm) + (GRID.slotHeightMm - size.heightMm) / 2,
        widthMm: size.widthMm,
        heightMm: size.heightMm,
      });
    }
    pages.push({ pageIndex, placements });
  }
  return pages;
}

export function pageCountFor(designCount: number, copies: number): number {
  if (designCount <= 0) return 0;
  return Math.ceil((designCount * copies) / (GRID.cols * GRID.rows));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10240 ? 0 : 1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

export function makeOutputBaseName(designCount: number, copies: number, pages: number): string {
  return `卡图打印_A4_${designCount}款x${copies}份_${pages}页`;
}
