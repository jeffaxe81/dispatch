/**
 * CSV for human spreadsheet exports (semicolon separator).
 * The text prefix is applied only to the exported cell, never to stored data.
 * Quoting by itself does not prevent spreadsheet formula interpretation.
 */
export function encodeCsvCell(value: unknown, forceQuote = false): string {
  const text = value instanceof Date ? value.toLocaleString("pt-BR") : String(value ?? "");
  const requiresText = typeof value !== "number" && (
    /^[\t\r\n]/.test(text) || /^[\s\u200B\u2060]*[=+@\-＝＋－＠]/u.test(text)
  );
  const protectedText = requiresText ? "'" + text : text;
  if (!forceQuote && !requiresText && !/[;"\t\r\n]/.test(protectedText)) {
    return protectedText;
  }
  return '"' + protectedText.replace(/"/g, '""') + '"';
}

export function serializeCsvRows(
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
  forceQuote = false,
): string {
  return rows.map(row => row.map(value => encodeCsvCell(value, forceQuote)).join(";")).join("\n");
}
