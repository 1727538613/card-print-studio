import { apiOrigin, parseRemoteDeck, type ParsedDeck } from "./deck-import";

export class DeckRequestError extends Error {
  code: string;
  constructor(message: string, code = "REQUEST_FAILED") {
    super(message);
    this.name = "DeckRequestError";
    this.code = code;
  }
}

async function requestJson(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { accept: "application/json" } });
  } catch {
    throw new DeckRequestError("联网读取失败，请检查网络后重试；手动添加的图片仍只在本机处理。", "NETWORK");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new DeckRequestError("卡组服务返回了无法识别的响应，请稍后再试。", "BAD_RESPONSE");
  }
  if (!response.ok && payload && typeof payload === "object" && "error" in payload && typeof (payload as { error?: unknown }).error === "string") {
    throw new DeckRequestError((payload as { error: string }).error, "UPSTREAM");
  }
  return payload;
}

/** Own Netlify Function: resolves only an allowlisted public YGOPRODeck URL. */
export async function fetchRemoteDeck(url: string): Promise<ParsedDeck> {
  const endpoint = `${apiOrigin(window.location)}/.netlify/functions/ygo-deck?url=${encodeURIComponent(url)}`;
  const payload = await requestJson(endpoint);
  return parseRemoteDeck(payload, url);
}

export interface DeckImage {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  type: "jpg";
  code: string;
  language: "zh-CN";
  source: string;
}

async function decodedSize(blob: Blob): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    try { return { width: bitmap.width, height: bitmap.height }; }
    finally { bitmap.close(); }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("decode failed"));
      image.src = url;
    });
    return { width: image.naturalWidth, height: image.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Own Netlify Function: numeric passcode → public Simplified-Chinese CDN image. */
export async function fetchDeckCardImage(code: string): Promise<DeckImage> {
  let response: Response;
  try {
    response = await fetch(`${apiOrigin(window.location)}/.netlify/functions/ygo-card-image?code=${encodeURIComponent(code)}`);
  } catch {
    throw new DeckRequestError("卡图下载失败，请检查网络后重试。", "NETWORK");
  }
  if (!response.ok) {
    if (response.status === 404) throw new DeckRequestError("简中卡图暂未找到", "ZH_IMAGE_NOT_FOUND");
    throw new DeckRequestError("卡图服务暂时不可用，请稍后再试。", "IMAGE_ERROR");
  }
  const type = response.headers.get("content-type") || "";
  if (!type.startsWith("image/jpeg")) throw new DeckRequestError("卡图服务返回了无法识别的内容。", "IMAGE_ERROR");
  const blob = await response.blob();
  if (blob.size === 0 || blob.size > 5_000_000) throw new DeckRequestError("卡图文件大小异常。", "IMAGE_ERROR");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new DeckRequestError("卡图文件损坏。", "IMAGE_ERROR");
  let size: { width: number; height: number };
  try { size = await decodedSize(blob); }
  catch { throw new DeckRequestError("卡图无法解码。", "IMAGE_ERROR"); }
  if (size.width < 120 || size.height < 160) throw new DeckRequestError("卡图尺寸过小，无法用于打印。", "IMAGE_ERROR");
  return {
    bytes, width: size.width, height: size.height, type: "jpg", code,
    language: response.headers.get("x-card-language") === "zh-CN" ? "zh-CN" : "zh-CN",
    source: response.headers.get("x-card-source") || "moecube-ygopro-zh-CN",
  };
}
