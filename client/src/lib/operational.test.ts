import { describe, expect, it } from "vitest";
import { formatDateTime, formatDuration } from "./operational";

describe("Formatação de data e duração operacionais", () => {
  it("exibe ausência em vez de uma data inválida", () => {
    for (const invalid of ["sem data", new Date(NaN), "", null, undefined]) {
      expect(formatDateTime(invalid)).toBe("—");
    }
    const valid = new Date(2026, 11, 7, 15, 8);
    expect(formatDateTime(valid)).toBe(formatDateTime(valid.toISOString()));
    expect(formatDateTime(valid)).toContain("15:08");
  });

  it("não exibe números enganosos para uma duração inválida", () => {
    for (const invalid of [NaN, Infinity, -60, "60" as unknown as number, null, undefined]) {
      expect(formatDuration(invalid)).toBe("—");
    }
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(3660)).toBe("01:01");
  });
});
