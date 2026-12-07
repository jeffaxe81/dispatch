// Preconfigured storage helpers for Manus WebDev templates.
// Uploads use presigned URLs, while downloads remain behind the authorized
// /manus-storage/* proxy registered by server/_core/storageProxy.ts.
import { ENV } from "./_core/env";

function getForgeConfig() {
  const forgeUrl = ENV.forgeApiUrl;
  const forgeKey = ENV.forgeApiKey;
  if (!forgeUrl || !forgeKey) {
    throw new Error(
      "Storage config missing: set BUILT_IN_FORGE_API_URL and BUILT_IN_FORGE_API_KEY",
    );
  }
  const endpoint = new URL(forgeUrl);
  if (!["https:", "http:"].includes(endpoint.protocol) || endpoint.username || endpoint.password) throw new Error("Invalid storage endpoint");
  return { forgeUrl: forgeUrl.replace(/\/+$/, ""), forgeKey };
}

function assertStorageUrl(value: unknown): asserts value is string {
  if (typeof value !== "string") throw new Error("Invalid storage signed URL");
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid storage signed URL");
}

function normalizeKey(relKey: string): string {
  return relKey.replace(/^\/+/, "");
}

function storageProxyPath(key: string): string {
  return `/manus-storage/${key.split("/").map(encodeURIComponent).join("/")}`;
}

function appendHashSuffix(relKey: string): string {
  const hash = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const lastDot = relKey.lastIndexOf(".");
  if (lastDot <= relKey.lastIndexOf("/")) return `${relKey}_${hash}`;
  return `${relKey.slice(0, lastDot)}_${hash}${relKey.slice(lastDot)}`;
}

export async function storagePut(
  relKey: string,
  data: Buffer | Uint8Array | string,
  contentType = "application/octet-stream",
): Promise<{ key: string; url: string }> {
  return putAtKnownKey(appendHashSuffix(normalizeKey(relKey)), data, contentType);
}

/**
 * Persist the exact key BEFORE uploading any bytes. Only caller-generated,
 * collision-resistant incident evidence keys are accepted. Does not allow
 * arbitrary storage overwrites.
 */
export function isReservedIncidentEvidenceKey(key: string): boolean {
  return /^incident-evidence\/\d+\/\d+\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[A-Za-z0-9_-]{1,100}\.(jpg|png|webp|pdf)$/.test(key);
}

export async function storagePutReservedIncidentEvidence(
  key: string,
  data: Buffer | Uint8Array,
  contentType: string,
): Promise<{ key: string; url: string }> {
  if (!isReservedIncidentEvidenceKey(key))
    throw new Error("Invalid reserved incident evidence storage key.");
  const extensionByType: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "application/pdf": "pdf",
  };
  if (!extensionByType[contentType] || !key.endsWith(`.${extensionByType[contentType]}`))
    throw new Error("Reserved evidence extension does not match its content type.");
  return putAtKnownKey(key, data, contentType);
}

async function putAtKnownKey(
  key: string,
  data: Buffer | Uint8Array | string,
  contentType: string,
): Promise<{ key: string; url: string }> {
  const { forgeUrl, forgeKey } = getForgeConfig();
  const presignUrl = new URL("v1/storage/presign/put", forgeUrl + "/");
  presignUrl.searchParams.set("path", key);
  const presignResp = await fetch(presignUrl, {
    headers: { Authorization: `Bearer ${forgeKey}` },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!presignResp.ok) {
    throw new Error(`Storage presign failed (${presignResp.status})`);
  }

  const { url: uploadUrl } = (await presignResp.json()) as { url: string };
  assertStorageUrl(uploadUrl);

  const body =
    typeof data === "string"
      ? new Blob([data], { type: contentType })
      : new Blob([data as BlobPart], { type: contentType });
  const uploadResp = await fetch(uploadUrl, {
    method: "PUT",
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
    headers: { "Content-Type": contentType },
    body,
  });
  if (!uploadResp.ok) {
    throw new Error(`Storage upload failed (${uploadResp.status})`);
  }

  return { key, url: storageProxyPath(key) };
}

export async function storageGet(
  relKey: string,
): Promise<{ key: string; url: string }> {
  const key = normalizeKey(relKey);
  return { key, url: storageProxyPath(key) };
}

export async function storageGetSignedUrl(relKey: string): Promise<string> {
  const { forgeUrl, forgeKey } = getForgeConfig();
  const key = normalizeKey(relKey);
  const getUrl = new URL("v1/storage/presign/get", forgeUrl + "/");
  getUrl.searchParams.set("path", key);
  const response = await fetch(getUrl, {
    headers: { Authorization: `Bearer ${forgeKey}` },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Storage signed URL failed (${response.status})`);
  }
  const { url } = (await response.json()) as { url: string };
  assertStorageUrl(url);
  return url;
}
