import { ENV } from "./_core/env";

type StorageOperation = "upload" | "download";

function parseUrl(raw: unknown): URL {
  if (typeof raw !== "string" || !raw || /[\u0000-\u0020\u007f]/.test(raw))
    throw new Error("Invalid storage URL");
  try {
    return new URL(raw);
  } catch {
    // URL parse errors can contain the original signed URL.
    throw new Error("Invalid storage URL");
  }
}

function isIsolatedStorageSmoke(url: URL): boolean {
  return process.env.NODE_ENV === "test" &&
    process.env.SESSION_AUTH_MYSQL_SMOKE === "1" &&
    url.origin === "http://127.0.0.1:8765";
}

export function validatedForgeBaseUrl(): URL {
  const forge = parseUrl(ENV.forgeApiUrl);
  if (forge.username || forge.password || forge.search || forge.hash ||
      (forge.protocol !== "https:" && !isIsolatedStorageSmoke(forge)))
    throw new Error("Invalid Forge storage API URL");
  return forge;
}

/** A signed URL is not authorization to send bytes to an arbitrary host.
 * Permit only the configured Forge origin plus exact, operation-specific
 * HTTPS origins. Never implicitly trust a download-only origin for uploads.
 */
export function approvedStorageUrl(raw: unknown, operation: StorageOperation): URL {
  const target = parseUrl(raw);
  const forge = validatedForgeBaseUrl();
  const allowed = new Set([forge.origin]);
  const entries = operation === "upload"
    ? process.env.BUILT_IN_FORGE_UPLOAD_ORIGINS
    : process.env.BUILT_IN_FORGE_DOWNLOAD_ORIGINS;
  for (const entry of (entries ?? "").split(",").map(x => x.trim()).filter(Boolean)) {
    const candidate = parseUrl(entry);
    if (candidate.protocol !== "https:" || candidate.username || candidate.password ||
        candidate.pathname !== "/" || candidate.search || candidate.hash ||
        candidate.hostname.includes("*"))
      throw new Error("Invalid storage origin configuration");
    allowed.add(candidate.origin);
  }
  const isolatedLoopback = isIsolatedStorageSmoke(forge) && target.origin === forge.origin;
  if (target.username || target.password || target.hash ||
      (!isolatedLoopback && target.protocol !== "https:") || !allowed.has(target.origin))
    throw new Error("Unapproved storage " + operation + " origin");
  return target;
}
