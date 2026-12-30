import { detectCardCrop, isReadyCardSize, type CropBox } from "./detect";
import { readBlobBytes } from "./blob-bytes";
import { alignScreenshotBoxToPixels, hasSupportedCardOutline, tightenSoftHaloBoxToPixels } from "./portrait-detect";
import {
  REJECTED_CARD_MESSAGE,
  type ExportImageType,
  type InputFormat,
  type SourceImage,
} from "./spec";

export type ProcessedCard =
  | {
      ok: true;
      kind: "ready" | "cropped";
      card: SourceImage;
      /** Object URL for the card that will actually be used in the prints. */
      previewUrl: string;
      sourceWidth: number;
      sourceHeight: number;
      box?: CropBox;
    }
  | { ok: false; message: string };

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("image-decode-failed"));
    image.src = url;
  });
}

async function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("canvas-encode-failed");
  return readBlobBytes(blob);
}

function browserCanvas(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: false });
  if (!context) throw new Error("canvas-unavailable");
  return { canvas, context };
}

/**
 * Decode locally, decide whether the image is already a finished card or a
 * poster containing a card, and return bytes ready for the exporters.
 * No File/Blob is ever sent to a server by this function.
 */
export async function processImageFile(
  file: File,
  format: InputFormat,
  id: string,
  originalPreviewUrl: string,
): Promise<ProcessedCard> {
  let image: HTMLImageElement;
  try {
    image = await loadImageElement(originalPreviewUrl);
  } catch {
    return { ok: false, message: "无法读取这张图片，文件可能已损坏，请换一张。" };
  }
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  if (sourceWidth <= 0 || sourceHeight <= 0) {
    return { ok: false, message: "无法读取这张图片，文件可能已损坏，请换一张。" };
  }

  if (isReadyCardSize(sourceWidth, sourceHeight)) {
    try {
      let bytes: Uint8Array;
      let type: ExportImageType;
      let finalPreviewUrl = originalPreviewUrl;
      if (format === "webp") {
        // Word's image API accepts PNG/JPEG, not WebP. Convert the finished
        // card losslessly to PNG in the browser; dimensions stay identical.
        const { canvas, context } = browserCanvas(sourceWidth, sourceHeight);
        context.drawImage(image, 0, 0);
        bytes = await canvasToPng(canvas);
        type = "png";
        finalPreviewUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
      } else {
        bytes = await readBlobBytes(file);
        type = format;
      }
      return {
        ok: true,
        kind: "ready",
        previewUrl: finalPreviewUrl,
        sourceWidth,
        sourceHeight,
        card: {
          id,
          name: file.name,
          width: sourceWidth,
          height: sourceHeight,
          type,
          data: bytes,
          sourceFormat: format,
          wasCropped: false,
        },
      };
    } catch {
      return { ok: false, message: "这张图片无法在本机完成转换，请换一张 JPG、PNG 或 WebP 图片。" };
    }
  }

  let box: CropBox;
  try {
    // Keep the reference-size canvas exact. For very large posters or tall
    // phone screenshots, analyze a proportionally reduced copy (longest side
    // capped at 1280), then map the detected bounds back to full resolution.
    const analysisScale = Math.min(1, 1280 / Math.max(sourceWidth, sourceHeight));
    const aw = Math.max(1, Math.round(sourceWidth * analysisScale));
    const ah = Math.max(1, Math.round(sourceHeight * analysisScale));
    const { context } = browserCanvas(aw, ah);
    context.drawImage(image, 0, 0, sourceWidth, sourceHeight, 0, 0, aw, ah);
    const pixels = context.getImageData(0, 0, aw, ah);
    const detected = detectCardCrop({ width: aw, height: ah, data: pixels.data });
    if (!detected.ok) return { ok: false, message: REJECTED_CARD_MESSAGE };
    const inverseX = sourceWidth / aw;
    const inverseY = sourceHeight / ah;
    if (detected.kind === "portrait-screenshot") {
      // Screenshot boxes are refined sub-pixel outlines at analysis size.
      // Round their outer edges outward so the full-resolution crop keeps the
      // anti-aliased outermost row/column instead of dropping it to rounding.
      const x = Math.max(0, Math.floor(detected.box.x * inverseX));
      const y = Math.max(0, Math.floor(detected.box.y * inverseY));
      const right = Math.min(sourceWidth, Math.ceil((detected.box.x + detected.box.width) * inverseX));
      const bottom = Math.min(sourceHeight, Math.ceil((detected.box.y + detected.box.height) * inverseY));
      box = { x, y, width: right - x, height: bottom - y };
      if (sourceWidth * sourceHeight <= 12_000_000) {
        try {
          const full = browserCanvas(sourceWidth, sourceHeight);
          full.context.drawImage(image, 0, 0);
          const fullPixels = full.context.getImageData(0, 0, sourceWidth, sourceHeight);
          const fullImage = { width: sourceWidth, height: sourceHeight, data: fullPixels.data };
          if (analysisScale < 1) box = alignScreenshotBoxToPixels(fullImage, box);
          box = tightenSoftHaloBoxToPixels(fullImage, box);
          if (!hasSupportedCardOutline(fullImage, box)) return { ok: false, message: REJECTED_CARD_MESSAGE };
        } catch {
          // If a very large screenshot cannot be read at full resolution, the
          // validated analysis-size mapping above is still a safe crop.
        }
      }
    } else {
      box = {
        x: Math.max(0, Math.round(detected.box.x * inverseX)),
        y: Math.max(0, Math.round(detected.box.y * inverseY)),
        width: 0,
        height: 0,
      };
      box.width = Math.min(sourceWidth - box.x, Math.round(detected.box.width * inverseX));
      box.height = Math.min(sourceHeight - box.y, Math.round(detected.box.height * inverseY));
    }
  } catch {
    return { ok: false, message: REJECTED_CARD_MESSAGE };
  }

  try {
    const { canvas, context } = browserCanvas(box.width, box.height);
    context.imageSmoothingEnabled = false;
    context.drawImage(image, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
    const bytes = await canvasToPng(canvas);
    const finalPreviewUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
    return {
      ok: true,
      kind: "cropped",
      previewUrl: finalPreviewUrl,
      sourceWidth,
      sourceHeight,
      box,
      card: {
        id,
        name: file.name,
        width: box.width,
        height: box.height,
        type: "png",
        data: bytes,
        sourceFormat: format,
        wasCropped: true,
      },
    };
  } catch {
    return { ok: false, message: "卡片已定位，但本机无法保存裁出的图片，请换一张或降低图片尺寸。" };
  }
}
