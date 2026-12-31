/**
 * Local deck-code parsers. They never fetch anything: full YDK text, standard
 * ydke:// codes and the URL-embedded YGO-DA v1 deck format are decoded here.
 // Shared card limits are imported only from the layout spec.
 */
import { COPIES } from "./spec";

export type DeckSection = "main" | "extra" | "side";
export interface DeckCard {
  code: string;
  count: number;
  name?: string;
}
export interface ParsedDeck {
  source: "ydk" | "ydke" | "ygo-da" | "url";
  title?: string;
  main: DeckCard[];
  extra: DeckCard[];
  side: DeckCard[];
}
export interface ImportCard {
  key: string;
  section: DeckSection;
  code: string;
  count: number;
  name?: string;
}

export const DECK_IMPORT_LIMITS = {
  maxDistinctCards: 60,
  maxCopiesPerCard: COPIES.max,
  mainMax: 100,
  extraMax: 30,
  sideMax: 30,
} as const;

/** On GitHub Pages the functions live on our Netlify production origin, not a public proxy. */
export const PUBLIC_FUNCTION_ORIGIN = "https://glittering-vacherin-904db7.netlify.app";

export function apiOrigin(locationLike: { hostname: string }): string {
  return locationLike.hostname === "1727538613.github.io" ? PUBLIC_FUNCTION_ORIGIN : "";
}

/** Canonical decimal Yu-Gi-Oh! passcode; leading zeroes are presentation only. */
export function canonicalCardCode(value: string | number): string | null {
  const raw = String(value).trim();
  if (!/^\d+$/.test(raw)) return null;
  const numeric = Number(raw);
  if (!Number.isSafeInteger(numeric) || numeric <= 0 || numeric > 4_294_967_295) return null;
  return String(numeric);
}

function addTo(rows: Map<string, DeckCard>, code: string, name?: string): void {
  const existing = rows.get(code);
  if (existing) existing.count += 1;
  else rows.set(code, { code, count: 1, ...(name ? { name } : {}) });
}

function result(source: ParsedDeck["source"], maps: [Map<string, DeckCard>, Map<string, DeckCard>, Map<string, DeckCard>], title?: string): ParsedDeck {
  const [main, extra, side] = maps.map((map) => [...map.values()]);
  if (main.length + extra.length + side.length === 0) throw new Error("没有解析到卡片密码，请检查卡组内容。");
  if (main.reduce((n, c) => n + c.count, 0) > DECK_IMPORT_LIMITS.mainMax
    || extra.reduce((n, c) => n + c.count, 0) > DECK_IMPORT_LIMITS.extraMax
    || side.reduce((n, c) => n + c.count, 0) > DECK_IMPORT_LIMITS.sideMax) throw new Error("卡组张数超出可导入范围，请检查内容是否选错。");
  return { source, main, extra, side, ...(title ? { title } : {}) };
}

/** YDK text and common `.ydk` files: #main / #extra / !side, one passcode per card. */
export function parseYdkText(input: string): ParsedDeck {
  const text = input.replace(/^\uFEFF/, "");
  let section: DeckSection = "main";
  const maps: [Map<string, DeckCard>, Map<string, DeckCard>, Map<string, DeckCard>] = [new Map(), new Map(), new Map()];
  const index: Record<DeckSection, number> = { main: 0, extra: 1, side: 2 };
  let sawMarker = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const marker = line.toLowerCase();
    if (marker === "#main") { section = "main"; sawMarker = true; continue; }
    if (marker === "#extra") { section = "extra"; sawMarker = true; continue; }
    if (marker === "!side") { section = "side"; sawMarker = true; continue; }
    if (line.startsWith("#") || line.startsWith("!")) continue;
    if (!/^\d+$/.test(line)) continue;
    const code = canonicalCardCode(line);
    if (!code) throw new Error(`卡片密码“${line}”超出游戏王卡密范围，请检查卡组。`);
    addTo(maps[index[section]], code);
  }
  if (!sawMarker && [...maps[0].values()].length === 0) throw new Error("未找到 #main、#extra、!side 或数字卡片密码。");
  return result("ydk", maps);
}

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new Error("卡组码不是有效的 Base64URL 数据。");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Standard ydke://base64!base64!base64 (uint32 little-endian passcodes). */
export function parseYdkeCode(input: string): ParsedDeck {
  const trimmed = input.trim();
  if (!/^ydke:\/\//i.test(trimmed)) throw new Error("这不是 ydke:// 卡组码。");
  const parts = trimmed.slice("ydke://".length).split("!");
  // Some deck builders append a final "!" (empty trailing segment); accept it.
  while (parts.length > 3 && parts[parts.length - 1] === "") parts.pop();
  while (parts.length < 3) parts.push("");
  if (parts.length !== 3) throw new Error("ydke 卡组码应包含主卡组!额外卡组!副卡组三段。");
  const maps: [Map<string, DeckCard>, Map<string, DeckCard>, Map<string, DeckCard>] = [new Map(), new Map(), new Map()];
  parts.forEach((part, partIndex) => {
    if (!part) return;
    const bytes = decodeBase64Url(part);
    if (bytes.length % 4 !== 0) throw new Error("ydke 卡组码段长度不正确。");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 0; offset < bytes.length; offset += 4) {
      const code = canonicalCardCode(view.getUint32(offset, true));
      if (!code) throw new Error("ydke 卡组码中包含无效卡片密码。");
      addTo(maps[partIndex], code);
    }
  });
  return result("ydke", maps);
}

/** YGO-DA v1 deck URL / ygo://deck?ygotype=deck&v=1&d=...; protocol is local only. */
export function parseYgoDaInput(input: string): ParsedDeck {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("这不是有效的卡组链接。");
  }
  if (url.searchParams.get("ygotype") !== "deck" || url.searchParams.get("v") !== "1") throw new Error("只支持 YGO-DA v1 的 ygotype=deck 卡组链接。");
  const encoded = url.searchParams.get("d");
  if (!encoded) throw new Error("链接里没有卡组数据（缺少 d 参数）。");
  const bytes = decodeBase64Url(encoded);
  let bits = "";
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
  if (bits.length < 16) throw new Error("YGO-DA 卡组数据太短。");
  const mainKinds = parseInt(bits.slice(0, 8), 2);
  const extraKinds = parseInt(bits.slice(8, 12), 2);
  const sideKinds = parseInt(bits.slice(12, 16), 2);
  const maps: [Map<string, DeckCard>, Map<string, DeckCard>, Map<string, DeckCard>] = [new Map(), new Map(), new Map()];
  let cursor = 16;
  for (let part = 0; part < 3; part += 1) {
    const kinds = [mainKinds, extraKinds, sideKinds][part];
    for (let i = 0; i < kinds; i += 1) {
      if (cursor + 29 > bits.length) throw new Error("YGO-DA 卡组数据不完整。");
      const group = bits.slice(cursor, cursor + 29);
      cursor += 29;
      const count = parseInt(group.slice(0, 2), 2);
      const code = canonicalCardCode(parseInt(group.slice(2), 2));
      if (!code || count < 1) throw new Error("YGO-DA 卡组数据包含无效卡片。");
      for (let copy = 0; copy < count; copy += 1) addTo(maps[part], code);
    }
  }
  return result("ygo-da", maps, url.searchParams.get("name") || undefined);
}

export function getDeckUrl(input: string): string | null {
  const match = input.match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return null;
  try {
    const url = new URL(match[0]);
    return url.searchParams.get("ygotype") === "deck" ? null : url.toString();
  } catch {
    return null;
  }
}

/** Canonical entry point for local text: multi-line YDK, ydke, YGO-DA URL. */
export function parseLocalDeck(input: string): ParsedDeck {
  const text = input.trim();
  if (!text) throw new Error("请先粘贴卡组链接、ydke 卡组码或 YDK 文本。");
  if (/^ydke:\/\//i.test(text)) return parseYdkeCode(text);
  if (/^https?:\/\//i.test(text) && !/[?&]ygotype=deck(?:&|$)/i.test(text)) {
    throw new Error("暂不支持这个网页链接。请用 https://ygoprodeck.com/deck/… 的公开卡组链接，或粘贴本地 YDK／ydke／YGO-DA 卡组码。");
  }
  if (/^https?:\/\//i.test(text) || /^ygo:\/\//i.test(text)) {
    const parsed = parseYgoDaInput(text);
    return { ...parsed, source: "ygo-da" };
  }
  return parseYdkText(text);
}

export function remoteDeckUrl(input: string): string | null {
  const candidate = getDeckUrl(input);
  if (!candidate) return null;
  const url = new URL(candidate);
  if (url.protocol !== "https:" || !["ygoprodeck.com", "www.ygoprodeck.com"].includes(url.hostname)) return null;
  if (!/^\/deck\/[A-Za-z0-9][A-Za-z0-9_-]{0,150}$/.test(url.pathname)) return null;
  return `https://ygoprodeck.com${url.pathname}`;
}

export function parseRemoteDeck(payload: unknown, url: string): ParsedDeck {
  if (!payload || typeof payload !== "object") throw new Error("卡组服务返回了无法识别的数据。");
  const data = payload as { ok?: boolean; error?: string; title?: string; main?: unknown; extra?: unknown; side?: unknown };
  if (!data.ok) throw new Error(data.error || "卡组页面解析失败。");
  const maps: [Map<string, DeckCard>, Map<string, DeckCard>, Map<string, DeckCard>] = [new Map(), new Map(), new Map()];
  for (const [index, key] of ["main", "extra", "side"].entries()) {
    const rawRows = data[key as "main" | "extra" | "side"];
    if (!Array.isArray(rawRows)) throw new Error("卡组服务返回的数据不完整。");
    for (const row of rawRows) {
      if (!row || typeof row !== "object") continue;
      const { code: rawCode, count, name } = row as { code?: unknown; count?: unknown; name?: unknown };
      const code = canonicalCardCode(String(rawCode ?? ""));
      if (!code || !Number.isInteger(count) || Number(count) < 1 || Number(count) > 100) throw new Error("卡组服务返回了无效卡片数量。");
      maps[index].set(code, { code, count: Number(count), ...(typeof name === "string" && name ? { name: name.slice(0, 160) } : {}) });
    }
  }
  if (maps[0].size + maps[1].size + maps[2].size === 0) throw new Error("这个卡组里没有可用卡片。");
  return { source: "url", title: data.title || "", main: [...maps[0].values()], extra: [...maps[1].values()], side: [...maps[2].values()], ...(url ? {} : {}) };
}

/** Main + Extra only; Side is shown in preview but not printed by default. */
export function cardsForImport(deck: ParsedDeck): ImportCard[] {
  const rows: ImportCard[] = [];
  for (const section of ["main", "extra"] as const) {
    for (const card of deck[section]) {
      if (card.count > DECK_IMPORT_LIMITS.maxCopiesPerCard) throw new Error(`卡片 ${card.code} 有 ${card.count} 份，超过当前排版单卡最多 ${DECK_IMPORT_LIMITS.maxCopiesPerCard} 份的上限。`);
      rows.push({ key: `${section}-${card.code}`, section, ...card });
    }
  }
  if (rows.length === 0) throw new Error("主卡组和额外卡组里没有可导入的卡片。");
  if (rows.length > DECK_IMPORT_LIMITS.maxDistinctCards) throw new Error(`主卡组与额外卡组共有 ${rows.length} 种不同卡，超过本次导入上限 ${DECK_IMPORT_LIMITS.maxDistinctCards} 种。`);
  return rows;
}

export function deckCounts(deck: ParsedDeck): { main: number; extra: number; side: number; distinct: number } {
  return {
    main: deck.main.reduce((sum, card) => sum + card.count, 0),
    extra: deck.extra.reduce((sum, card) => sum + card.count, 0),
    side: deck.side.reduce((sum, card) => sum + card.count, 0),
    distinct: deck.main.length + deck.extra.length,
  };
}
