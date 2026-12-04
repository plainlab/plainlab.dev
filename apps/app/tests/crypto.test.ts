import { describe, expect, it } from "vitest";
import { randomToken, safeEqualString, sha256Hex, timingSafeEqual } from "../src/shared/crypto";

describe("tokens and comparison", () => {
  it("makes 256-bit URL-safe tokens", () => {
    const t = randomToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(t);
  });
  it("compares in constant time and by length", () => {
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(timingSafeEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
    expect(safeEqualString("abc", "abc")).toBe(true);
    expect(safeEqualString("abc", "")).toBe(false);
  });
  it("hashes with SHA-256", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
