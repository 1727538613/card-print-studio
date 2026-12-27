/**
 * Single source of truth for the print template and first-release guardrails.
 * All physical layout calculations stay in millimetres; exporters convert to
 * their own units so Word and PDF share the same geometry.
 */
export const PAGE = { widthMm: 210, heightMm: 297 } as const;

/** The historical fixed template, kept as the default layout and API contract. */
export const DEFAULT_PAGE_MARGIN = { xMm: 6.5, yMm: 12.5 } as const;
export const DEFAULT_LAYOUT_SETTINGS = { cardWidthMm: 63, cardHeightMm: 88, gapMm: 4 } as const;

export type LayoutSettings = {
  cardWidthMm: number;
  cardHeightMm: number;
  gapMm: number;
};

export const CARD_SIZE_PRESETS = [
  { id: "standard", label: "标准 63 × 88 mm", widthMm: 63, heightMm: 88 },
  { id: "small", label: "小号（游戏王）59×86mm", widthMm: 59, heightMm: 86 },
] as const;
export type CardSizePresetId = (typeof CARD_SIZE_PRESETS)[number]["id"];
export type CardSizeOption = CardSizePresetId | "custom";

export const LAYOUT_LIMITS = {
  minCardWidthMm: 30,
  maxCardWidthMm: 197,
  minCardHeightMm: 40,
  maxCardHeightMm: 272,
  minGapMm: 0,
  maxGapMm: 30,
} as const;

export const GRID = {
  cols: 3,
  rows: 3,
  slotWidthMm: 63,
  slotHeightMm: 88,
  gapMm: 4,
  leftMm: DEFAULT_PAGE_MARGIN.xMm,
  topMm: DEFAULT_PAGE_MARGIN.yMm,
} as const;

export const COPIES = { min: 1, max: 9, defaultValue: 4 } as const;
/** A historical uniform count, or one count per uploaded design. */
export type CopyCounts = number | readonly number[];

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

function resolveCopyCounts(designCount: number, copies: CopyCounts): number[] {
  if (typeof copies === "number") {
    if (!Number.isInteger(copies) || copies < COPIES.min || copies > COPIES.max) {
      throw new Error("份数必须是 1–9 的整数。");
    }
    return Array.from({ length: designCount }, () => copies);
  }
  if (copies.length !== designCount) {
    throw new Error("每张卡的打印份数数量必须与卡图数量一致。");
  }
  return copies.map((count) => {
    if (!Number.isInteger(count) || count < COPIES.min || count > COPIES.max) {
      throw new Error("每张卡的打印份数必须是 1–9 的整数。");
    }
    return count;
  });
}

export function totalCopyCount(copies: CopyCounts): number {
  return typeof copies === "number" ? copies : copies.reduce((sum, count) => sum + count, 0);
}

export function formatMillimetres(value: number): string {
  return Number(value.toFixed(2)).toString();
}

function assertValidLayout(settings: LayoutSettings): void {
  const { cardWidthMm, cardHeightMm, gapMm } = settings;
  if (![cardWidthMm, cardHeightMm, gapMm].every(Number.isFinite)) {
    throw new Error("卡牌尺寸和间距必须是有效数字。");
  }
  if (cardWidthMm < LAYOUT_LIMITS.minCardWidthMm || cardWidthMm > LAYOUT_LIMITS.maxCardWidthMm) {
    throw new Error(`卡牌宽度需在 ${LAYOUT_LIMITS.minCardWidthMm}–${LAYOUT_LIMITS.maxCardWidthMm} mm 之间。`);
  }
  if (cardHeightMm < LAYOUT_LIMITS.minCardHeightMm || cardHeightMm > LAYOUT_LIMITS.maxCardHeightMm) {
    throw new Error(`卡牌高度需在 ${LAYOUT_LIMITS.minCardHeightMm}–${LAYOUT_LIMITS.maxCardHeightMm} mm 之间。`);
  }
  if (gapMm < LAYOUT_LIMITS.minGapMm || gapMm > LAYOUT_LIMITS.maxGapMm) {
    throw new Error(`卡间距需在 ${LAYOUT_LIMITS.minGapMm}–${LAYOUT_LIMITS.maxGapMm} mm 之间。`);
  }
}

export type SheetGrid = {
  columns: number;
  rows: number;
  slotsPerPage: number;
  cardWidthMm: number;
  cardHeightMm: number;
  gapMm: number;
  /** Top-left of the centered grid of target card boxes. */
  leftMm: number;
  topMm: number;
  /** Width/height of the full grid block (excluding the paper's safety margin). */
  widthMm: number;
  heightMm: number;
};

/**
 * Derive how many target card boxes fit across/down A4 while reserving the
 * original safe margins (6.5mm left/right, 12.5mm top/bottom). The grid is
 * always centered; the default 63×88 boxes with a 4mm gap produce the exact
 * historical 3×3 layout at x=6.5/y=12.5.
 */
export function buildGrid(settings: LayoutSettings = DEFAULT_LAYOUT_SETTINGS): SheetGrid {
  assertValidLayout(settings);
  const { cardWidthMm, cardHeightMm, gapMm } = settings;
  const usableWidth = PAGE.widthMm - 2 * DEFAULT_PAGE_MARGIN.xMm;
  const usableHeight = PAGE.heightMm - 2 * DEFAULT_PAGE_MARGIN.yMm;
  // Small epsilon keeps an exact fit from falling to the previous count due
  // to floating point (for example decimal custom sizes or the 4mm default).
  const columns = Math.floor((usableWidth + gapMm) / (cardWidthMm + gapMm) + 1e-9);
  const rows = Math.floor((usableHeight + gapMm) / (cardHeightMm + gapMm) + 1e-9);
  if (columns < 1 || rows < 1) {
    throw new Error("当前卡牌尺寸放不进 A4 的可用区域，请调小尺寸或间距。");
  }
  const widthMm = columns * cardWidthMm + (columns - 1) * gapMm;
  const heightMm = rows * cardHeightMm + (rows - 1) * gapMm;
  return {
    columns,
    rows,
    slotsPerPage: columns * rows,
    cardWidthMm,
    cardHeightMm,
    gapMm,
    leftMm: (PAGE.widthMm - widthMm) / 2,
    topMm: (PAGE.heightMm - heightMm) / 2,
    widthMm,
    heightMm,
  };
}

/** Fit the whole card into the selected target box without cropping or distortion. */
export function fitCardInSlot(
  pixelWidth: number,
  pixelHeight: number,
  size: Pick<LayoutSettings, "cardWidthMm" | "cardHeightMm"> = DEFAULT_LAYOUT_SETTINGS,
) {
  if (pixelWidth <= 0 || pixelHeight <= 0) {
    throw new Error("Card dimensions must be positive.");
  }
  const scale = Math.min(
    size.cardWidthMm / pixelWidth,
    size.cardHeightMm / pixelHeight,
  );
  return { widthMm: pixelWidth * scale, heightMm: pixelHeight * scale };
}

/**
 * Lay out uploaded designs in upload order. Each design is repeated
 * consecutively by its own count (or a historical uniform number), row-major,
 * then flows onto more A4 pages.
 */
export function buildLayout(
  dimensions: ReadonlyArray<{ width: number; height: number }>,
  copies: CopyCounts,
  settings: LayoutSettings = DEFAULT_LAYOUT_SETTINGS,
): PageLayout[] {
  const counts = resolveCopyCounts(dimensions.length, copies);
  if (dimensions.length === 0) return [];
  const grid = buildGrid(settings);

  const sequence: Array<{ cardIndex: number; copyIndex: number }> = [];
  for (let cardIndex = 0; cardIndex < dimensions.length; cardIndex += 1) {
    for (let copyIndex = 1; copyIndex <= counts[cardIndex]; copyIndex += 1) {
      sequence.push({ cardIndex, copyIndex });
    }
  }

  const pages: PageLayout[] = [];
  const slotsPerPage = grid.slotsPerPage;
  for (let start = 0; start < sequence.length; start += slotsPerPage) {
    const pageIndex = pages.length;
    const placements: Placement[] = [];
    for (let offset = 0; offset < slotsPerPage && start + offset < sequence.length; offset += 1) {
      const flatIndex = start + offset;
      const { cardIndex, copyIndex } = sequence[flatIndex];
      const dims = dimensions[cardIndex];
      const size = fitCardInSlot(dims.width, dims.height, settings);
      const row = Math.floor(offset / grid.columns);
      const col = offset % grid.columns;
      placements.push({
        pageIndex,
        slotIndex: offset,
        cardIndex,
        copyIndex,
        xMm: grid.leftMm + col * (grid.cardWidthMm + grid.gapMm) + (grid.cardWidthMm - size.widthMm) / 2,
        yMm: grid.topMm + row * (grid.cardHeightMm + grid.gapMm) + (grid.cardHeightMm - size.heightMm) / 2,
        widthMm: size.widthMm,
        heightMm: size.heightMm,
      });
    }
    pages.push({ pageIndex, placements });
  }
  return pages;
}

export function pageCountFor(designCount: number, copies: CopyCounts, settings: LayoutSettings = DEFAULT_LAYOUT_SETTINGS): number {
  if (designCount <= 0) return 0;
  return Math.ceil(totalCopyCount(resolveCopyCounts(designCount, copies)) / buildGrid(settings).slotsPerPage);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10240 ? 0 : 1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

export function makeOutputBaseName(designCount: number, totalSheets: number, pages: number): string {
  return `卡图打印_A4_${designCount}款_${totalSheets}张_${pages}页`;
}
