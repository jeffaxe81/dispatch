import { describe, expect, it } from "vitest";
import { validateFormAnswers } from "../shared/forms";

function accepts(type: "date" | "date_time", answer: string) {
  const schema = {
    schemaVersion: 1,
    title: "Registro",
    fields: [{ id: "date", key: "registeredAt", label: "Data", type }],
  };
  return validateFormAnswers(schema, { registeredAt: answer }).success;
}

describe("validação de datas de formulário", () => {
  it.each(["0099-12-31", "0004-02-29", "2000-02-29"])("aceita a data ISO %s", value => {
    expect(accepts("date", value)).toBe(true);
  });

  it.each(["0100-02-29", "2026-02-29", "2026-04-31"])("rejeita o dia inexistente %s", value => {
    expect(accepts("date", value)).toBe(false);
  });

  it.each(["2024-02-29T23:59", "2024-02-29T23:59:01.5Z", "2024-02-29T12:30:45-03:00", "2024-02-29T12:30+0300"])("aceita data/hora %s", value => {
    expect(accepts("date_time", value)).toBe(true);
  });

  it.each(["2026-02-29T12:00Z", "2026-04-31T12:00", "2026-12-07T24:00Z", "2026-12-07T12:00:60Z", "2026-12-07T12:00+12:60"])("rejeita data/hora %s", value => {
    expect(accepts("date_time", value)).toBe(false);
  });
});
