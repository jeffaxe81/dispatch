/** Server-only mapping. A token may belong to exactly one authorized Dispatch tenant. */
export function parseAssetInventoryCredentials(raw: string): ReadonlyMap<string, string> {
  const invalid = () => new Error("Invalid ASSET_INVENTORY_CLIENTS_JSON configuration");
  let entries: unknown;
  try { entries = JSON.parse(raw); } catch { throw invalid(); }
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > 100) throw invalid();
  const credentials = new Map<string, string>();
  const tokens = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
      Object.keys(entry).length !== 2 || !Object.hasOwn(entry, "tenantId") || !Object.hasOwn(entry, "token") ||
      typeof entry.tenantId !== "string" || !/^[1-9][0-9]{0,15}$/.test(entry.tenantId) ||
      typeof entry.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(entry.token) ||
      credentials.has(entry.tenantId) || tokens.has(entry.token)) throw invalid();
    credentials.set(entry.tenantId, entry.token);
    tokens.add(entry.token);
  }
  return credentials;
}

/** Credentials must not be sent over a remote plaintext transport. */
export function assetInventoryBaseUrl(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Invalid ASSET_INVENTORY_BASE_URL configuration"); }
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))) ||
      !url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Invalid ASSET_INVENTORY_BASE_URL configuration");
  }
  return url.origin;
}
