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
  EMU_PER_MM,
  GRID,
  PAGE,
  buildLayout,
  fitCardInSlot,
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
  copies: number,
): Promise<{ blob: Blob; pageCount: number }> {
  const pages = buildLayout(cards, copies);
  if (cards.length === 0 || pages.length === 0) throw new Error("没有可排版的卡图。");

  const children = pages.map((page, pageIndex) => {
    const pictures = page.placements.map((placement) => {
      const card = cards[placement.cardIndex];
      // Use the same fitted millimetre values as the PDF exporter. Conversion
      // to pixel units is only how docx expresses DrawingML extents.
      const fitted = fitCardInSlot(card.width, card.height);
      const extent = {
        width: fitted.widthMm * PX_PER_MM,
        height: fitted.heightMm * PX_PER_MM,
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
          description: `A4 内置模板中的第 ${placement.slotIndex + 1} 格卡图，第 ${placement.copyIndex} 份。`,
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
    description: `A4 竖版 · 3×3 · 卡位 ${GRID.slotWidthMm}×${GRID.slotHeightMm} mm · 每款 ${copies} 份`,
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
