/**
 * Dormant candidate adapter. Device -> authorization code -> proof lock order.
 * No HTTP endpoint or approved public-key repository is connected.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "./dbLegacy";
import { mobileRegisteredDevices } from "./mobileDeviceRegistrySchema";
import { mobileAuthorizationCodes } from "./mobileAuthorizationCodeSchema";
import { mobileDeviceProofChallenges } from "./mobileDeviceProofSchema";
import { assertRegisteredMobileDevice } from "./mobileDeviceRegistry";
import { deviceProofMessage, type DeviceProofChallenge, type DeviceProofStore } from "./mobileDeviceProof";

function hashNonce(nonce: string): string {
  if (typeof nonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(nonce) ||
      Buffer.from(nonce,"base64url").toString("base64url") !== nonce) deny();
  return createHash("sha256").update(nonce,"ascii").digest("hex");
}
function deny(): never { throw Error("Armazenamento de prova móvel não autorizado."); }
async function database() { const db=await getDb(); if(!db)deny(); return db; }
type ProofScope = Omit<DeviceProofChallenge,"nonce">;
function assertCode(code: typeof mobileAuthorizationCodes.$inferSelect | undefined,
  scope: ProofScope, now: number): void {
  if (!code || code.codeHash !== scope.codeHash || code.deviceHash !== scope.deviceHash ||
      code.userId !== scope.userId || code.organizationId !== scope.organizationId ||
      code.teamId !== scope.teamId || code.consumedAtMs !== null || code.revokedAtMs !== null ||
      code.issuedAtMs > scope.issuedAtMs || code.expiresAtMs <= now ||
      scope.expiresAtMs > code.expiresAtMs) deny();
}
export function createMySqlDeviceProofStore(): DeviceProofStore {
  return {
    async put(challenge) {
      deviceProofMessage(challenge);
      const {nonce,...scope}=challenge;
      const nonceHash=hashNonce(nonce);
      const db=await database();
      await db.transaction(async tx=>{
        const device=(await tx.select().from(mobileRegisteredDevices)
          .where(eq(mobileRegisteredDevices.deviceHash,scope.deviceHash)).limit(1).for("update"))[0];
        assertRegisteredMobileDevice(device,scope);
        const code=(await tx.select().from(mobileAuthorizationCodes)
          .where(eq(mobileAuthorizationCodes.codeHash,scope.codeHash)).limit(1).for("update"))[0];
        assertCode(code,scope,scope.issuedAtMs);
        await tx.insert(mobileDeviceProofChallenges).values({...scope,nonceHash,consumedAtMs:null});
      });
    },
    async take(nonce,now) {
      if(!Number.isSafeInteger(now)||now<=0)deny();
      const nonceHash=hashNonce(nonce);
      const db=await database();
      return db.transaction(async tx=>{
        const hint=(await tx.select().from(mobileDeviceProofChallenges)
          .where(eq(mobileDeviceProofChallenges.nonceHash,nonceHash)).limit(1))[0];
        if(!hint)return null;
        const device=(await tx.select().from(mobileRegisteredDevices)
          .where(eq(mobileRegisteredDevices.deviceHash,hint.deviceHash)).limit(1).for("update"))[0];
        assertRegisteredMobileDevice(device,hint);
        const code=(await tx.select().from(mobileAuthorizationCodes)
          .where(eq(mobileAuthorizationCodes.codeHash,hint.codeHash)).limit(1).for("update"))[0];
        const row=(await tx.select().from(mobileDeviceProofChallenges)
          .where(eq(mobileDeviceProofChallenges.nonceHash,nonceHash)).limit(1).for("update"))[0];
        if(!row || row.deviceHash!==hint.deviceHash || row.codeHash!==hint.codeHash ||
          row.consumedAtMs!==null || row.expiresAtMs<=now || row.issuedAtMs>now)return null;
        assertRegisteredMobileDevice(device,row);
        assertCode(code,row,now);
        const {nonceHash: _hash,consumedAtMs: _consumed,...scope}=row;
        const challenge={...scope,nonce};
        deviceProofMessage(challenge);
        await tx.update(mobileDeviceProofChallenges).set({consumedAtMs:now})
          .where(eq(mobileDeviceProofChallenges.nonceHash,nonceHash));
        return challenge;
      });
    },
  };
}
