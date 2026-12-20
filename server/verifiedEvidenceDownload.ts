import { createHash } from "node:crypto";
import { approvedStorageUrl } from "./storageOriginPolicy";
import { storageGetSignedUrl } from "./storage";

const MAX_BYTES = 8 * 1024 * 1024;
const types = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

export function approvedEvidenceDownloadUrl(raw: string): URL {
  return approvedStorageUrl(raw, "download");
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

const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const photoTypes = ["image/jpeg","image/png","image/webp"] as const;
type PrivatePhotoType = typeof photoTypes[number];

export function isPrivateProfilePhotoContentType(value: unknown): value is PrivatePhotoType {
  return typeof value === "string" && photoTypes.some(type=>type===value);
}

function matchesPhotoSignature(type:PrivatePhotoType,bytes:Buffer):boolean {
  if (type === "image/jpeg") return bytes.length>=3 && bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff;
  if (type === "image/png") return bytes.length>=8 && bytes.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  return bytes.length>=12 && bytes.subarray(0,4).equals(Buffer.from("RIFF")) && bytes.subarray(8,12).equals(Buffer.from("WEBP"));
}

/** New uploads have an expected digest and length from their durable
 * reservation. Historical photos without either value keep MIME/signature/
 * size checks; never derive a trusted digest from the provider.
 */
export async function readPrivateProfilePhoto(
  key: string, contentType: PrivatePhotoType,
  integrity: { digest: string; byteSize: number } | null = null,
): Promise<Buffer> {
  if (!isPrivateProfilePhotoContentType(contentType) ||
      (integrity !== null && (!/^[a-f0-9]{64}$/.test(integrity.digest) ||
        !Number.isSafeInteger(integrity.byteSize) || integrity.byteSize <= 0 ||
        integrity.byteSize > MAX_PHOTO_BYTES))) throw new Error("Invalid photo metadata");
  const signal=AbortSignal.timeout(15_000);
  const url=approvedEvidenceDownloadUrl(await storageGetSignedUrl(key,signal));
  const response=await fetch(url,{method:"GET",redirect:"error",signal,
    headers:{"Accept-Encoding":"identity"},cache:"no-store"});
  const reader=response.body?.getReader();
  if (!reader) throw new Error("Storage response missing");
  try {
    const length=response.headers.get("content-length");
    const declared=length===null?null:Number(length);
    const expected=integrity?.byteSize??declared;
    const type=response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (response.status!==200 || type!==contentType ||
        (length!==null && (!/^[1-9][0-9]*$/.test(length) || !Number.isSafeInteger(declared) ||
          declared===null || declared>MAX_PHOTO_BYTES || (integrity!==null && declared!==integrity.byteSize))) ||
        (response.headers.get("content-encoding")??"identity").toLowerCase()!=="identity")
      throw new Error("Unexpected photo response");
    const buffer=Buffer.alloc(expected??MAX_PHOTO_BYTES);
    let size=0;
    while (true) {
      const part=await reader.read();
      if (part.done) break;
      if (part.value.byteLength>buffer.length-size) throw new Error("Photo larger than allowed");
      buffer.set(part.value,size);
      size+=part.value.byteLength;
    }
    const bytes=buffer.subarray(0,size);
    if ((expected!==null && size!==expected) || !matchesPhotoSignature(contentType,bytes))
      throw new Error("Invalid photo bytes");
    if (integrity !== null && createHash("sha256").update(bytes).digest("hex") !== integrity.digest)
      throw new Error("Photo integrity mismatch");
    return bytes;
  } finally {
    void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}
