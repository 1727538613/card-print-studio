import { describe, expect, it } from "vitest";
// @ts-expect-error -- Netlify bundles this plain ESM function directly; keep declaration files out of the functions folder.
import deck, { parseDeckHtml } from "../netlify/functions/ygo-deck.mjs";
// @ts-expect-error -- same for the image function.
import image from "../netlify/functions/ygo-card-image.mjs";

const fixture = `<!doctype html><html><head><title>Blue eyes - YGOPRODeck</title></head><body>
<div class="deck-output" id="main_deck">
  <a class="ygodeckcard"><img data-card="89631139" data-cardname="Blue-Eyes White Dragon"></a>
  <a class="ygodeckcard"><img data-card="089631139" data-cardname="Blue-Eyes White Dragon"></a>
  <a class="ygodeckcard"><img data-card="97268402" data-cardname="Effect Veiler &amp; friends"></a>
</div>
<div class="deck-output" id="extra_deck">
  <a class="ygodeckcard"><img data-card="11443677" data-cardname="Blue-Eyes Tyrant Dragon"></a>
</div>
<div class="deck-output" id="side_deck">
  <a class="ygodeckcard"><img data-card="97268402" data-cardname="Effect Veiler"></a>
</div></body></html>`;

describe("own YGOPRODeck HTML parser", () => {
  it("isolates main/extra/side sections and aggregates repeated passcodes", () => {
    const parsed = parseDeckHtml(fixture);
    expect(parsed.title).toBe("Blue eyes");
    expect(parsed.main).toEqual([
      { code: "89631139", count: 2, name: "Blue-Eyes White Dragon" },
      { code: "97268402", count: 1, name: "Effect Veiler & friends" },
    ]);
    expect(parsed.extra).toEqual([{ code: "11443677", count: 1, name: "Blue-Eyes Tyrant Dragon" }]);
    expect(parsed.side).toEqual([{ code: "97268402", count: 1, name: "Effect Veiler" }]);
  });

  it("returns empty sections for a page without deck data, allowing the function to fail cleanly", () => {
    expect(parseDeckHtml("<html><title>No deck</title></html>")).toEqual({ title: "No deck", main: [], extra: [], side: [] });
  });
});

describe("our own functions reject out-of-contract requests before any network call", () => {
  it("deck resolver only accepts an https YGOPRODeck /deck/ page", async () => {
    for (const candidate of [
      "https://example.com/deck/abc",
      "http://ygoprodeck.com/deck/abc",
      "https://ygoprodeck.com/card/?search=89631139",
      "https://ygoprodeck.com/deck/../../secret",
      "https://user:pass@ygoprodeck.com/deck/abc",
    ]) {
      const response = await deck(new Request(`https://example.test/.netlify/functions/ygo-deck?url=${encodeURIComponent(candidate)}`));
      expect(response.status).toBe(400);
    }
    expect((await deck(new Request("https://example.test/.netlify/functions/ygo-deck", { method: "POST" }))).status).toBe(405);
  });

  it("image function only accepts a numeric passcode or leading-zero form", async () => {
    for (const code of ["abc", "../89631139", "1.2", "-5", "", "12345678901"]) {
      const response = await image(new Request(`https://example.test/.netlify/functions/ygo-card-image?code=${encodeURIComponent(code)}`));
      expect(response.status).toBe(400);
    }
    expect((await image(new Request("https://example.test/.netlify/functions/ygo-card-image", { method: "POST" }))).status).toBe(405);
  });
});
