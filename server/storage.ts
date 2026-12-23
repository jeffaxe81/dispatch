// Preconfigured storage helpers for Manus WebDev templates.
// Uploads use presigned URLs, while downloads remain behind the authorized
// /manus-storage/* proxy registered by server/_core/storageProxy.ts.
import { ENV } from "./_core/env";
import { approvedStorageUrl, validatedForgeBaseUrl } from "./storageOriginPolicy";

function getForgeConfig() {
  const forgeUrl = ENV.forgeApiUrl;
  const forgeKey = ENV.forgeApiKey;
  if (!forgeUrl || !forgeKey) {
    throw new Error(
      "Storage config missing: set BUILT_IN_FORGE_API_URL and BUILT_IN_FORGE_API_KEY",
    );
  }
  return { forgeUrl: validatedForgeBaseUrl().href.replace(/\/+$/, ""), forgeKey };
}

function normalizeKey(relKey: string): string {
  return relKey.replace(/^\/+/, "");
}

function appendHashSuffix(relKey: string): string {
  const hash = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const lastDot = relKey.lastIndexOf(".");
  if (lastDot === -1) return `${relKey}_${hash}`;
  return `${relKey.slice(0, lastDot)}_${hash}${relKey.slice(lastDot)}`;
}

export async function storagePut(
  relKey: string,
  data: Buffer | Uint8Array | string,
  contentType = "application/octet-stream",
  signal?: AbortSignal,
): Promise<{ key: string; url: string }> {
  return putAtKnownKey(appendHashSuffix(normalizeKey(relKey)), data, contentType, signal);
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

/** Use exactly the durable key reserved by the photo writer. Never overwrite
 * an arbitrary key; the UUID identifies one upload attempt. */
export async function storagePutReservedProfilePhoto(
  key: string, data: Buffer, contentType: string, signal: AbortSignal,
): Promise<{ key: string; url: string }> {
  const match = /^profile-photos\/\d+\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/.exec(key);
  const expected: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
  if (!match || match[1] !== expected[contentType]) throw new Error("Invalid reserved profile photo storage key.");
  return putAtKnownKey(key, data, contentType, signal);
}

/** Upload only a freshly reserved, immutable form-attachment key. */
export async function storagePutReservedFormAttachment(
  key: string, data: Buffer, contentType: string, signal: AbortSignal,
): Promise<{ key: string; url: string }> {
  if (!/^tenants\/[1-9]\d*\/forms\/submissions\/[1-9]\d*\/current\/[A-Za-z][A-Za-z0-9_]{0,119}\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[A-Za-z0-9._-]{1,120}$/.test(key) ||
      !["image/jpeg","image/png","image/webp","application/pdf"].includes(contentType))
    throw new Error("Invalid reserved form attachment storage key or MIME type.");
  return putAtKnownKey(key, data, contentType, signal);
}

async function putAtKnownKey(
  key: string,
  data: Buffer | Uint8Array | string,
  contentType: string,
  signal?: AbortSignal,
): Promise<{ key: string; url: string }> {
  const { forgeUrl, forgeKey } = getForgeConfig();
  const presignUrl = new URL("v1/storage/presign/put", forgeUrl + "/");
  presignUrl.searchParams.set("path", key);
  const presignResp = await fetch(presignUrl, {
    headers: { Authorization: `Bearer ${forgeKey}` },
    redirect: "error",
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  if (!presignResp.ok) {
    throw new Error(`Storage presign failed (${presignResp.status})`);
  }

  const payload = (await presignResp.json()) as { url?: unknown } | null;
  const uploadUrl = approvedStorageUrl(payload?.url, "upload").href;

  const body =
    typeof data === "string"
      ? new Blob([data], { type: contentType })
      : new Blob([data as BlobPart], { type: contentType });
  const uploadResp = await fetch(uploadUrl, {
    method: "PUT",
    redirect: "error",
    cache: "no-store",
    headers: { "Content-Type": contentType },
    body,
    ...(signal ? { signal } : {}),
  });
  if (!uploadResp.ok) {
    throw new Error(`Storage upload failed (${uploadResp.status})`);
  }

  return { key, url: `/manus-storage/${key}` };
}

export async function storageGet(
  relKey: string,
): Promise<{ key: string; url: string }> {
  const key = normalizeKey(relKey);
  return { key, url: `/manus-storage/${key}` };
}

export async function storageGetSignedUrl(relKey: string, signal?: AbortSignal): Promise<string> {
  const { forgeUrl, forgeKey } = getForgeConfig();
  const key = normalizeKey(relKey);
  const getUrl = new URL("v1/storage/presign/get", forgeUrl + "/");
  getUrl.searchParams.set("path", key);
  const response = await fetch(getUrl, {
    headers: { Authorization: `Bearer ${forgeKey}` },
    signal, redirect: "error", cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`Storage signed URL failed (${response.status})`);
  }
  const payload = (await response.json()) as { url?: unknown } | null;
  return approvedStorageUrl(payload?.url, "download").href;
}
