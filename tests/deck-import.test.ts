import { describe, expect, it } from "vitest";
import {
  canonicalCardCode,
  cardsForImport,
  deckCounts,
  apiOrigin,
  parseLocalDeck,
  parseRemoteDeck,
  parseYdkText,
  parseYdkeCode,
  parseYgoDaInput,
  PUBLIC_FUNCTION_ORIGIN,
  remoteDeckUrl,
} from "../src/lib/deck-import";

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function packYdke(codes: string[]): string {
  const bytes = new Uint8Array(codes.length * 4);
  const view = new DataView(bytes.buffer);
  codes.forEach((code, index) => view.setUint32(index * 4, Number(code), true));
  return b64url(bytes);
}

function encodeYgoDa(sections: Array<Array<[code: number, count: number]>>): string {
  const kinds = sections.map((rows) => rows.length);
  let bits = kinds[0].toString(2).padStart(8, "0") + kinds[1].toString(2).padStart(4, "0") + kinds[2].toString(2).padStart(4, "0");
  for (const rows of sections) for (const [code, count] of rows) bits += count.toString(2).padStart(2, "0") + code.toString(2).padStart(27, "0");
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
  const bytes = new Uint8Array(bits.length / 8);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return b64url(bytes);
}

describe("local deck code parsers", () => {
  it("aggregates YDK sections, strips leading zeroes and ignores comments/blank lines", () => {
    const deck = parseYdkText("#created by test\n#main\n89631139\n00089631139\n97268402\n#extra\n11443677\n#extra\n11443677\n!side\n97268402\n");
    expect(deck.main).toEqual([{ code: "89631139", count: 2 }, { code: "97268402", count: 1 }]);
    expect(deck.extra).toEqual([{ code: "11443677", count: 2 }]);
    expect(deck.side).toEqual([{ code: "97268402", count: 1 }]);
    expect(deckCounts(deck)).toEqual({ main: 3, extra: 2, side: 1, distinct: 3 });
    expect(parseYdkText("89631139\n89631139\n97268402").main).toEqual([
      { code: "89631139", count: 2 }, { code: "97268402", count: 1 },
    ]);
  });

  it("decodes standard ydke:// little-endian card codes and keeps duplicate counts", () => {
    const main = ["89631139", "89631139", "97268402"];
    const extra = ["11443677"];
    const deck = parseYdkeCode(`ydke://${packYdke(main)}!${packYdke(extra)}!!`);
    expect(deck.main).toEqual([{ code: "89631139", count: 2 }, { code: "97268402", count: 1 }]);
    expect(deck.extra).toEqual([{ code: "11443677", count: 1 }]);
    expect(deck.side).toEqual([]);
    expect(parseLocalDeck(`  ydke://${packYdke(main)}!${packYdke(extra)}!! `).source).toBe("ydke");
  });

  it("decodes YGO-DA v1 URL-embedded decks, using two-bit counts and 27-bit passcodes", () => {
    const d = encodeYgoDa([[[89631139, 3], [97268402, 2]], [[11443677, 1]], [[4179849, 1]]]);
    const url = `http://deck.ourygo.top?ygotype=deck&v=1&name=BlueEyes&d=${d}`;
    const deck = parseYgoDaInput(url);
    expect(deck.source).toBe("ygo-da");
    expect(deck.title).toBe("BlueEyes");
    expect(deck.main).toEqual([{ code: "89631139", count: 3 }, { code: "97268402", count: 2 }]);
    expect(deck.extra).toEqual([{ code: "11443677", count: 1 }]);
    expect(deck.side).toEqual([{ code: "4179849", count: 1 }]);
    expect(parseLocalDeck(url).main[0]).toEqual({ code: "89631139", count: 3 });
  });

  it("rejects malformed card codes, sections and shortened data", () => {
    expect(canonicalCardCode("00089631139")).toBe("89631139");
    expect(canonicalCardCode("0")).toBeNull();
    expect(canonicalCardCode("abc")).toBeNull();
    expect(() => parseYdkText("not a deck")).toThrow(/未找到/);
    expect(() => parseYdkeCode("ydke://garbage!x!y")).toThrow();
    expect(() => parseYdkeCode("ydke://AAAA!AAAA!AAAA!AAAA")).toThrow(/三段/);
    const mainOnly = parseYdkeCode(`ydke://${packYdke(["89631139"])}`);
    expect(mainOnly.main).toEqual([{ code: "89631139", count: 1 }]);
    expect(mainOnly.extra).toEqual([]); // main-only deck code is valid
    expect(() => parseYgoDaInput("http://example.com/?ygotype=room&v=1&d=AAAA")).toThrow();
    expect(() => parseLocalDeck("   ")).toThrow(/请先粘贴/);
  });

  it("imports main + extra with their copy counts, excludes side, and enforces UI copy limits", () => {
    const deck = parseYdkText("#main\n89631139\n89631139\n89631139\n#extra\n11443677\n!side\n97268402\n");
    expect(cardsForImport(deck)).toEqual([
      { key: "main-89631139", section: "main", code: "89631139", count: 3 },
      { key: "extra-11443677", section: "extra", code: "11443677", count: 1 },
    ]);
    const tooMany = parseYdkText(`#main\n${Array.from({ length: 10 }, () => "89631139").join("\n")}`);
    expect(() => cardsForImport(tooMany)).toThrow(/超过当前排版单卡最多 9 份/);
  });

  it("validates remote Deck JSON and only returns official-looking https deck URLs", () => {
    expect(remoteDeckUrl("粘贴：https://ygoprodeck.com/deck/blue-eyes-728858")).toBe("https://ygoprodeck.com/deck/blue-eyes-728858");
    expect(remoteDeckUrl("http://ygoprodeck.com/deck/blue-eyes-728858")).toBeNull();
    expect(remoteDeckUrl("https://example.com/deck/abc")).toBeNull();
    expect(remoteDeckUrl("https://ygoprodeck.com/deck/../../etc")).toBeNull();
    const parsed = parseRemoteDeck({
      ok: true, title: "Blue eyes", main: [{ code: "89631139", count: 3, name: "Blue-Eyes White Dragon" }],
      extra: [{ code: "11443677", count: 1, name: "Blue-Eyes Tyrant Dragon" }], side: [],
    }, "https://ygoprodeck.com/deck/example");
    expect(cardsForImport(parsed)).toHaveLength(2);
    expect(parsed.source).toBe("url");
    expect(() => parseRemoteDeck({ ok: false, error: "没有卡组" }, "x")).toThrow(/没有卡组/);
    expect(() => parseRemoteDeck({ ok: true, main: [{ code: "0", count: 1 }], extra: [], side: [] }, "x")).toThrow(/无效卡片/);
  });

  it("routes browser requests to our own same-origin Netlify Function; Pages uses our Netlify app", () => {
    expect(apiOrigin({ hostname: "127.0.0.1" })).toBe("");
    expect(apiOrigin({ hostname: "glittering-vacherin-904db7.netlify.app" })).toBe("");
    expect(apiOrigin({ hostname: "1727538613.github.io" })).toBe(PUBLIC_FUNCTION_ORIGIN);
    expect(PUBLIC_FUNCTION_ORIGIN).toBe("https://glittering-vacherin-904db7.netlify.app");
  });
});
