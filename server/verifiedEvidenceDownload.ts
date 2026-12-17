import { createHash } from "node:crypto";
import { ENV } from "./_core/env";
import { storageGetSignedUrl } from "./storage";

const MAX_BYTES = 8 * 1024 * 1024;
const types = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

export function approvedEvidenceDownloadUrl(raw: string): URL {
  const target = new URL(raw);
  const forge = new URL(ENV.forgeApiUrl);
  // The provider can return a different object-store origin. Operators must
  // explicitly allow that exact HTTPS origin; no wildcards or redirects.
  const allowed = new Set([forge.origin]);
  for (const entry of (process.env.BUILT_IN_FORGE_DOWNLOAD_ORIGINS ?? "").split(",").map(x => x.trim()).filter(Boolean)) {
    const candidate = new URL(entry);
    if (candidate.protocol !== "https:" || candidate.username || candidate.password ||
      candidate.pathname !== "/" || candidate.search || candidate.hash)
      throw new Error("Invalid storage download origin");
    allowed.add(candidate.origin);
  }
  const isolatedLoopback = process.env.NODE_ENV === "test" &&
    process.env.SESSION_AUTH_MYSQL_SMOKE === "1" &&
    forge.origin === "http://127.0.0.1:8765" && target.origin === forge.origin;
  if (target.username || target.password || target.hash ||
    (!isolatedLoopback && target.protocol !== "https:") || !allowed.has(target.origin))
    throw new Error("Unapproved storage download origin");
  return target;
}

export async function readVerifiedEvidence(key: string, ref: { byteSize: number; contentType: string; digest: string }): Promise<Buffer> {
  if (!Number.isSafeInteger(ref.byteSize) || ref.byteSize <= 0 || ref.byteSize > MAX_BYTES ||
      !types.has(ref.contentType) || !/^[a-f0-9]{64}$/.test(ref.digest))
    throw new Error("Invalid evidence verification metadata");
  const signal = AbortSignal.timeout(15_000);
  const url = approvedEvidenceDownloadUrl(await storageGetSignedUrl(key, signal));
  const response = await fetch(url, { method: "GET", redirect: "error", signal,
    headers: { "Accept-Encoding": "identity" }, cache: "no-store" });
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Storage response missing");
  try {
    const length = response.headers.get("content-length");
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (response.status !== 200 || type !== ref.contentType ||
        (length !== null && length !== String(ref.byteSize)) ||
        (response.headers.get("content-encoding") ?? "identity").toLowerCase() !== "identity")
      throw new Error("Unexpected evidence response");
    const hash = createHash("sha256");
    const bytes = Buffer.alloc(ref.byteSize);
    let offset = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (part.value.byteLength > ref.byteSize - offset) throw new Error("Evidence larger than expected");
      bytes.set(part.value, offset);
      offset += part.value.byteLength;
      hash.update(part.value);
    }
    if (offset !== ref.byteSize || hash.digest("hex") !== ref.digest)
      throw new Error("Evidence integrity mismatch");
    return bytes;
  } finally {
    // Cancel incomplete reads, including oversized responses, without logging
    // any presigned credentials or returning unverified bytes.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
