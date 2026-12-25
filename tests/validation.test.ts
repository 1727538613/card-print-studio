import { describe, expect, it } from "vitest";
import { LIMITS } from "../src/lib/spec";
import {
  MAX_FILES_MESSAGE,
  MAX_TOTAL_MESSAGE,
  screenCandidates,
  type CandidateFile,
} from "../src/lib/validation";

const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const gif = new TextEncoder().encode("GIF89a......");

function file(name: string, size = 100_000, prefix: Uint8Array = jpg): CandidateFile {
  return { name, size, prefix };
}

describe("input guardrails", () => {
  it("accepts JPG/PNG/WebP and rejects an unsupported format immediately", () => {
    const result = screenCandidates([], [
      file("one.jpg", 100, jpg),
      file("two.png", 200, png),
      file("three.webp", 300, webp),
      file("anim.gif", 100, gif),
    ]);
    expect(result.accepted.map((x) => [x.candidate.name, x.format])).toEqual([
      ["one.jpg", "jpg"],
      ["two.png", "png"],
      ["three.webp", "webp"],
    ]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].name).toBe("anim.gif");
    expect(result.rejected[0].message).toContain("JPG、PNG 或 WebP");
  });

  it("checks content magic bytes even when the filename claims a supported extension", () => {
    const result = screenCandidates([], [file("renamed.jpg", 100, gif)]);
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected[0].message).toContain("暂不支持");
  });

  it("rejects a single file over 15 MiB but accepts exactly 15 MiB", () => {
    const result = screenCandidates([], [
      file("exact.jpg", LIMITS.maxFileBytes, jpg),
      file("too-big.jpg", LIMITS.maxFileBytes + 1, jpg),
    ]);
    expect(result.accepted.map((x) => x.candidate.name)).toEqual(["exact.jpg"]);
    expect(result.rejected[0].name).toBe("too-big.jpg");
    expect(result.rejected[0].message).toContain("超过 15 MB");
  });

  it("caps a batch at 20 images and reports the overflow without dropping accepted ones", () => {
    const existing = Array.from({ length: 19 }, () => 100_000);
    const result = screenCandidates(existing, [file("20.jpg"), file("21.jpg"), file("22.jpg")]);
    expect(result.accepted.map((x) => x.candidate.name)).toEqual(["20.jpg"]);
    expect(result.rejected).toHaveLength(2);
    expect(result.rejected.every((x) => x.message === MAX_FILES_MESSAGE)).toBe(true);
  });

  it("caps the whole batch at 60 MiB", () => {
    const result = screenCandidates([59 * 1024 * 1024], [
      file("fits.jpg", 1024 * 1024, jpg),
      file("over.jpg", 1, jpg),
    ]);
    expect(result.accepted.map((x) => x.candidate.name)).toEqual(["fits.jpg"]);
    expect(result.rejected).toEqual([{ name: "over.jpg", message: MAX_TOTAL_MESSAGE }]);
  });

  it("rejects empty files", () => {
    const result = screenCandidates([], [file("empty.jpg", 0, jpg)]);
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected[0].message).toContain("文件是空的");
  });
});
