import { describe, expect, it } from "vitest";
import { encodeCsvCell, serializeCsvRows } from "./csvExport";

describe("F07 — exportação CSV segura para planilhas (#340)", () => {
  it.each([
    "=1+1",
    "+1+1",
    "-1+1",
    "@SOMA(1;2)",
    "  =1+1",
    "\t=1+1",
    "\r=1+1",
    "\n=1+1",
    "\uFEFF=1+1",
    "\u200B=1+1",
    "＝1+1",
    "＋1+1",
    "－1+1",
    "＠SOMA(1;2)",
    "\ttexto",
  ])("neutraliza a célula textual antes de citar: %j", value => {
    const expected = '"\x27' + value.replace(/"/g, '""') + '"';
    expect(encodeCsvCell(value)).toBe(expected);
    expect(encodeCsvCell(value, true)).toBe(expected);
  });

  it("não altera valores textuais comuns, números reais, nulos e datas", () => {
    expect(encodeCsvCell("Endereço São José")).toBe("Endereço São José");
    expect(encodeCsvCell("Descrição = referência")).toBe("Descrição = referência");
    expect(encodeCsvCell(-42)).toBe("-42");
    expect(encodeCsvCell("-42")).toBe('"\x27-42"');
    expect(encodeCsvCell(null)).toBe("");
    expect(encodeCsvCell(undefined, true)).toBe('""');
    const date = new Date("2026-12-31T08:00:00.000Z");
    expect(encodeCsvCell(date)).toBe(encodeCsvCell(date.toLocaleString("pt-BR")));
  });

  it("protege separador, aspas e quebras de linha, inclusive CR isolado", () => {
    expect(encodeCsvCell('Rua "A"; 12')).toBe('"Rua ""A""; 12"');
    expect(encodeCsvCell("linha 1\rlinha 2")).toBe('"linha 1\rlinha 2"');
    expect(encodeCsvCell("linha 1\nlinha 2")).toBe('"linha 1\nlinha 2"');
    expect(encodeCsvCell('=1+"a";b')).toBe('"\x27=1+""a"";b"');
  });

  it("mantém o delimitador, a ordem das colunas e os dois estilos existentes", () => {
    const rows = [["Código", "Endereço"], ["OCO-1", "=1+1"], ["OCO-2", "Rua A; 2"]];
    const copy = rows.map(row => [...row]);
    expect(serializeCsvRows(rows)).toBe('Código;Endereço\nOCO-1;"\x27=1+1"\nOCO-2;"Rua A; 2"');
    expect(serializeCsvRows(rows, true)).toBe('"Código";"Endereço"\n"OCO-1";"\x27=1+1"\n"OCO-2";"Rua A; 2"');
    expect(rows).toEqual(copy);
  });
});
