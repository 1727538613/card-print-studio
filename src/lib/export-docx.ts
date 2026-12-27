import {
  Document,
  HorizontalPositionRelativeFrom,
  ImageRun,
  LineRuleType,
  Packer,
  PageOrientation,
  Paragraph,
  VerticalPositionRelativeFrom,
} from "docx";
import {
  DEFAULT_LAYOUT_SETTINGS,
  EMU_PER_MM,
  PAGE,
  buildLayout,
  buildGrid,
  formatMillimetres,
  type CopyCounts,
  type LayoutSettings,
  type SourceImage,
} from "./spec";

const PX_PER_MM = 96 / 25.4;

/**
 * Build a fresh editable Word document from the built-in print template.
 * Floating pictures are positioned relative to the page. The same image
 * bytes are reused by every copy (docx writes a reused image only once).
 */
export async function generateDocx(
  cards: readonly SourceImage[],
  copies: CopyCounts,
  settings: LayoutSettings = DEFAULT_LAYOUT_SETTINGS,
): Promise<{ blob: Blob; pageCount: number }> {
  const grid = buildGrid(settings);
  const pages = buildLayout(cards, copies, settings);
  if (cards.length === 0 || pages.length === 0) throw new Error("没有可排版的卡图。");
  const totalSheets = pages.reduce((sum, page) => sum + page.placements.length, 0);

  const children = pages.map((page, pageIndex) => {
    const pictures = page.placements.map((placement) => {
      const card = cards[placement.cardIndex];
      const extent = {
        width: placement.widthMm * PX_PER_MM,
        height: placement.heightMm * PX_PER_MM,
      };
      return new ImageRun({
        type: card.type,
        data: card.data,
        transformation: extent,
        floating: {
          horizontalPosition: {
            relative: HorizontalPositionRelativeFrom.PAGE,
            offset: Math.round(placement.xMm * EMU_PER_MM),
          },
          verticalPosition: {
            relative: VerticalPositionRelativeFrom.PAGE,
            offset: Math.round(placement.yMm * EMU_PER_MM),
          },
          allowOverlap: false,
          behindDocument: false,
          lockAnchor: true,
          zIndex: placement.slotIndex + 1,
        },
        altText: {
          name: `卡图 ${placement.cardIndex + 1} · 第 ${placement.copyIndex} 份`,
          title: `卡图 ${placement.cardIndex + 1}`,
          description: `A4 打印稿中的第 ${placement.slotIndex + 1} 格卡图，第 ${placement.copyIndex} 份。`,
        },
      });
    });
    return new Paragraph({
      pageBreakBefore: pageIndex > 0,
      spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT },
      children: pictures,
    });
  });

  const doc = new Document({
    creator: "Card Print Assistant",
    title: "卡图打印稿",
    description: `A4 竖版 · ${grid.columns}×${grid.rows} · 卡位 ${formatMillimetres(settings.cardWidthMm)}×${formatMillimetres(settings.cardHeightMm)} mm · 间距 ${formatMillimetres(settings.gapMm)} mm · 共 ${totalSheets} 张`,
    styles: {
      default: {
        document: {
          run: { font: "Microsoft YaHei", size: 18 },
          paragraph: { spacing: { before: 0, after: 0 } },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: Math.round((PAGE.widthMm / 25.4) * 1440),
              height: Math.round((PAGE.heightMm / 25.4) * 1440),
              orientation: PageOrientation.PORTRAIT,
            },
            margin: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0, gutter: 0 },
          },
        },
        children,
      },
    ],
  });
  const blob = await Packer.toBlob(doc);
  return { blob, pageCount: pages.length };
}
