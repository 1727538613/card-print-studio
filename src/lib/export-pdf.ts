import { PDFDocument, type PDFImage } from "pdf-lib";
import {
  DEFAULT_LAYOUT_SETTINGS,
  PAGE,
  PT_PER_MM,
  buildGrid,
  buildLayout,
  formatMillimetres,
  type CopyCounts,
  type LayoutSettings,
  type SourceImage,
} from "./spec";

/**
 * Build A4 pages at exact millimetre sizes. Each unique card is embedded once
 * and reused for its repeated copies. PDF has no flowing content: every draw
 * is explicit, so page count can never grow because of a paragraph or font.
 */
export async function generatePdf(
  cards: readonly SourceImage[],
  copies: CopyCounts,
  settings: LayoutSettings = DEFAULT_LAYOUT_SETTINGS,
): Promise<{ blob: Blob; pageCount: number }> {
  const grid = buildGrid(settings);
  const layout = buildLayout(cards, copies, settings);
  if (cards.length === 0 || layout.length === 0) throw new Error("没有可排版的卡图。");

  const pdf = await PDFDocument.create();
  pdf.setTitle("Card print sheet");
  pdf.setAuthor("Card Print Assistant");
  pdf.setCreator("Card Print Assistant · local browser export");
  pdf.setSubject(
    `A4 card print template · ${grid.columns}×${grid.rows} · ${formatMillimetres(settings.cardWidthMm)}×${formatMillimetres(settings.cardHeightMm)} mm · gap ${formatMillimetres(settings.gapMm)} mm`,
  );

  const embedded: PDFImage[] = [];
  for (const card of cards) {
    embedded.push(card.type === "jpg" ? await pdf.embedJpg(card.data) : await pdf.embedPng(card.data));
  }

  const pageWidth = PAGE.widthMm * PT_PER_MM;
  const pageHeight = PAGE.heightMm * PT_PER_MM;
  for (const page of layout) {
    const pdfPage = pdf.addPage([pageWidth, pageHeight]);
    for (const placement of page.placements) {
      pdfPage.drawImage(embedded[placement.cardIndex], {
        x: placement.xMm * PT_PER_MM,
        // PDF origin is bottom-left; layout positions are measured from the top.
        y: pageHeight - (placement.yMm + placement.heightMm) * PT_PER_MM,
        width: placement.widthMm * PT_PER_MM,
        height: placement.heightMm * PT_PER_MM,
      });
    }
  }

  const bytes = await pdf.save({ useObjectStreams: false });
  return { blob: new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), pageCount: layout.length };
}
