import { describe, expect, it } from "vitest";
import { hashPassword, PBKDF2_ITERATIONS, randomToken, safeEqualString, sha256Hex, timingSafeEqual, verifyPassword } from "../src/shared/crypto";

describe("passwords", () => {
  it("hashes with PBKDF2-SHA256, 100,000 iterations and a random salt", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a).toMatch(new RegExp(`^pbkdf2-sha256\\$${PBKDF2_ITERATIONS}\\$[A-Za-z0-9+/=]{24}\\$[A-Za-z0-9+/=]{44}$`));
    expect(a).not.toBe(b);
  });
  it("verifies the right password and rejects others", async () => {
    const h = await hashPassword("correct horse battery", 1000);
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("correct horse batterY", h)).toBe(false);
    expect(await verifyPassword("", h)).toBe(false);
  });
  it("rejects malformed or tampered hashes", async () => {
    const h = await hashPassword("pw-1234567", 1000);
    const [s, i, salt, hash] = h.split("$");
    for (const bad of ["", "x", `${s}$${i}$${salt}`, `md5$${i}$${salt}$${hash}`, `${s}$0$${salt}$${hash}`, `${s}$999999999$${salt}$${hash}`, `${s}$${i}$${salt}$${hash}$x`, `${s}$${i}$${salt}$!!!`, `${s}$${i}$${salt}$${"A".repeat(44)}`])
      expect(await verifyPassword("pw-1234567", bad)).toBe(false);
  });
});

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
