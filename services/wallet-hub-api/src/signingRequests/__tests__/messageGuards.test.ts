import { describe, expect, it } from "vitest";
import { decodeDisplayableUtf8 } from "../messageGuards.js";

const ascii = (s: string) => new TextEncoder().encode(s);

describe("decodeDisplayableUtf8", () => {
  it("returns printable text, keeping tab / LF / CR", () => {
    expect(decodeDisplayableUtf8(ascii("a\tb\nc\r\nd ✓"))).toBe("a\tb\nc\r\nd ✓");
  });

  it.each([
    ["NUL", "a\u0000b"],
    ["BEL", "a\u0007b"],
    ["ESC", "a\u001bb"],
  ])("returns null for text containing %s", (_label, text) => {
    expect(decodeDisplayableUtf8(ascii(text))).toBeNull();
  });

  it("returns null for invalid UTF-8", () => {
    expect(decodeDisplayableUtf8(Uint8Array.of(0xc3, 0x28))).toBeNull();
  });
});
