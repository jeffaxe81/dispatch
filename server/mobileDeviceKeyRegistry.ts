/** Candidate public key enrollment, without any HTTP or self-service path. */
import { createHash, createPublicKey } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "./dbLegacy";
import { mobileRegisteredDevices } from "./mobileDeviceRegistrySchema";
import { mobileDeviceKeys } from "./mobileDeviceKeySchema";
import { assertRegisteredMobileDevice, type MobileDeviceScope } from "./mobileDeviceRegistry";
import type { ApprovedDeviceProofKey } from "./mobileDeviceProof";

function deny(): never { throw Error("Chave de dispositivo não autorizada."); }
export function canonicalMobilePublicKey(value: string): {publicKeySpki:string;keyHash:string} {
  try {
    if(typeof value!=="string" || value.length>256 || !/^[A-Za-z0-9_-]+$/.test(value))deny();
    const bytes=Buffer.from(value,"base64url");
    if(bytes.toString("base64url")!==value)deny();
    const key=createPublicKey({key:bytes,format:"der",type:"spki"});
    if(key.asymmetricKeyType!=="ec" || key.asymmetricKeyDetails?.namedCurve!=="prime256v1")deny();
    const canonical=key.export({type:"spki",format:"der"});
    if(!canonical.equals(bytes))deny();
    return {publicKeySpki:value,keyHash:createHash("sha256").update(canonical).digest("hex")};
  } catch { deny(); }
}
async function database(){const db=await getDb();if(!db)deny();return db;}

/** For privileged administrative provisioning only, after out-of-band approval.
 * Immutable enrollment: replacing a key requires revoking the old device and
 * registering a new identity. No public enrollment route is provided.
 */
export async function enrollApprovedMobileKey(scope:MobileDeviceScope,publicKeySpki:string):Promise<void>{
  const key=canonicalMobilePublicKey(publicKeySpki);
  const db=await database();
  await db.transaction(async tx=>{
    const device=(await tx.select().from(mobileRegisteredDevices)
      .where(eq(mobileRegisteredDevices.deviceHash,scope.deviceHash)).limit(1).for("update"))[0];
    assertRegisteredMobileDevice(device,scope);
    await tx.insert(mobileDeviceKeys).values({deviceHash:scope.deviceHash,...key,enrolledAtMs:scope.issuedAtMs});
  });
}

/** Load only the server-enrolled key and current registered device. The caller
 * must still bind verification and session creation transactionally before use.
 */
export async function loadApprovedMobileKey(scope:MobileDeviceScope):Promise<ApprovedDeviceProofKey>{
  const db=await database();
  return db.transaction(async tx=>{
    const device=(await tx.select().from(mobileRegisteredDevices)
      .where(eq(mobileRegisteredDevices.deviceHash,scope.deviceHash)).limit(1).for("update"))[0];
    assertRegisteredMobileDevice(device,scope);
    const key=(await tx.select().from(mobileDeviceKeys)
      .where(eq(mobileDeviceKeys.deviceHash,scope.deviceHash)).limit(1).for("update"))[0];
    if(!device || !key || key.enrolledAtMs<device.registeredAtMs ||
       key.enrolledAtMs>scope.issuedAtMs)deny();
    if(canonicalMobilePublicKey(key.publicKeySpki).keyHash!==key.keyHash)deny();
    return {registration:device,publicKeySpki:key.publicKeySpki};
  });
}
