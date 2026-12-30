import { describe, expect, it } from "vitest";
import { compileSafeFormPattern, matchesSafeFormPattern } from "./formPatternSafety";

describe("deterministic form pattern matcher", () => {
  it("preserves the approved subset without native dynamic RegExp construction", () => {
    const cases = [
      ["^[A-Z]{2}-[0-9]+$", "AB-123", true],
      ["^(yes|no)$", "yes", true],
      ["ABC", "xABCx", true],
      ["^[a\\]]+$", "a]", true],
      ["^a*(ab){2}$", "aaaabab", true],
      ["^\\d{4}-\\d{2}-\\d{2}$", "2026-12-30", true],
      ["^.{1,100000}$", "abc", true],
      ["^[A-Z]{2}-[0-9]+$", "ab-123", false],
    ] as const;

    for (const [pattern, value, expected] of cases) {
      expect(matchesSafeFormPattern(pattern, value)).toBe(expected);
    }
  });

  it("rejects backtracking-prone and unsupported constructs before matching", () => {
    for (const pattern of [
      "^(a+)+$",
      "^(a|aa)+$",
      "^(a|a?)+$",
      "^a*a*b$",
      "a+b",
      "^(a)\\1$",
      "^a{100001}$",
      "^a$|b+c",
    ]) {
      expect(compileSafeFormPattern(pattern)).toBeNull();
    }
  });

  it("fails closed on oversized inputs and bounded unanchored work", () => {
    expect(matchesSafeFormPattern("ABC", "x".repeat(100_001))).toBe(false);
    expect(matchesSafeFormPattern("A".repeat(500), "x".repeat(20_000))).toBe(false);
  });
});
