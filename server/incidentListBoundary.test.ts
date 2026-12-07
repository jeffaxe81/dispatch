import { describe, expect, it } from "vitest";
import { incidentListInputSchema } from "./incidentListValidation";

describe("limites de abertura de ocorrências", () => {
  it.each([null, false, true, ["2026-12-01"], { value: "2026-12-01" }])(
    "recusa um limite que não representa uma data: %j",
    value => {
      expect(incidentListInputSchema.safeParse({ openedFrom: value }).success).toBe(false);
      expect(incidentListInputSchema.safeParse({ openedBefore: value }).success).toBe(false);
    },
  );

  it.each([new Date("2026-12-01T00:00:00.000Z"), "2026-12-01T00:00:00.000Z", Date.UTC(2026, 11, 1)])(
    "preserva os formatos de data usados antes da correção: %j",
    value => {
      const parsed = incidentListInputSchema.parse({ openedFrom: value });
      expect(parsed.openedFrom?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    },
  );
});
