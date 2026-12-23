/**
 * Dormant native session MySQL adapter. All new/active sessions require an
 * already-approved device with matching identity/tenant/team scope.
 *
 * Lock order is registered-device -> session, matching revocation. There is
 * no public endpoint, and all authorization checks on a future operational
 * route must still be DB-backed and performed at the action boundary.
 */
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { getDb } from "./dbLegacy";
import { mobileSessions } from "./mobileSessionSchema";
import { mobileRegisteredDevices } from "./mobileDeviceRegistrySchema";
import { assertRegisteredMobileDevice } from "./mobileDeviceRegistry";
import { revokeRegisteredMobileDeviceHash } from "./mobileDeviceMySqlRegistry";
import type { MobileSessionRow } from "./mobileSessionService";
import type { MobileSessionRotationStore } from "./mobileBoundSessionService";
import { lockNativeSessionAuthorization } from "./mobileNativeAuthorizationBoundary";

async function requiredDatabase() {
  const db=await getDb();
  if(!db)throw new Error("Banco de sessões móveis indisponível.");
  return db;
}
function assertSessionDevice(device:typeof mobileRegisteredDevices.$inferSelect|undefined,
  row:MobileSessionRow):void {
  assertRegisteredMobileDevice(device,{
    deviceHash:row.deviceHash,
    userId:row.userId,
    organizationId:row.organizationId,
    teamId:row.teamId,
    issuedAtMs:row.issuedAtMs,
  });
}
export function createMySqlMobileSessionStore():MobileSessionRotationStore {
  return {
    async create(record:MobileSessionRow):Promise<void> {
      const db=await requiredDatabase();
      await db.transaction(async tx=>{
        const assertCurrent=await lockNativeSessionAuthorization(tx,record);
        // No session can be inserted after revocation commits, even if the
        // authorization code was spent just before the device was blocked.
        const device=(await tx.select().from(mobileRegisteredDevices)
          .where(eq(mobileRegisteredDevices.deviceHash,record.deviceHash))
          .limit(1).for("update"))[0];
        assertSessionDevice(device,record);
        const boundaryNow=Math.max(Date.now(),record.issuedAtMs);
        assertCurrent(boundaryNow);
        if(record.expiresAtMs<=boundaryNow)throw new Error("Sessão móvel expirada.");
        await tx.insert(mobileSessions).values(record);
      });
    },
    async readActive(sessionHash:string,now:number):Promise<MobileSessionRow|null> {
      const db=await requiredDatabase();
      return db.transaction(async tx=>{
        // Unlocked lookup reveals only the device hash to acquire locks in
        // consistent order. Never authorize from this initial hint row.
        const hint=(await tx.select().from(mobileSessions)
          .where(eq(mobileSessions.sessionHash,sessionHash))
          .limit(1))[0];
        if(!hint)return null;
        const assertCurrent=await lockNativeSessionAuthorization(tx,hint);
        const device=(await tx.select().from(mobileRegisteredDevices)
          .where(eq(mobileRegisteredDevices.deviceHash,hint.deviceHash))
          .limit(1).for("update"))[0];
        assertSessionDevice(device,hint);
        const row=(await tx.select().from(mobileSessions)
          .where(and(
            eq(mobileSessions.sessionHash,sessionHash),
            isNull(mobileSessions.revokedAtMs),
            gt(mobileSessions.expiresAtMs,now),
          )).limit(1).for("update"))[0];
        const boundaryNow=Math.max(Date.now(),now);
        assertCurrent(boundaryNow);
        if(!row || row.deviceHash!==hint.deviceHash || row.userId!==hint.userId ||
           row.organizationId!==hint.organizationId || row.teamId!==hint.teamId ||
           row.issuedAtMs>now || row.expiresAtMs<=boundaryNow)return null;
        assertSessionDevice(device,row);
        return row;
      });
    },
    async rotate(oldHash:string,replacement:MobileSessionRow,now:number):Promise<void> {
      // Defense in depth for direct repository callers: reject malformed
      // hashes and time values before acquiring any database locks.
      const validHash=(value:unknown):value is string=>typeof value==="string"&&/^[0-9a-f]{64}$/.test(value);
      if(!validHash(oldHash)||!validHash(replacement.sessionHash)||!validHash(replacement.deviceHash)||
         !Number.isSafeInteger(now)||now<=0||!Number.isSafeInteger(replacement.expiresAtMs)||
         replacement.expiresAtMs<=now||replacement.issuedAtMs!==now||
         replacement.revokedAtMs!==null||replacement.sessionHash===oldHash)
        throw new Error("Rotação móvel recusada.");
      const db=await requiredDatabase();
      await db.transaction(async tx=>{
        const assertCurrent=await lockNativeSessionAuthorization(tx,replacement);
        // All rotation, logout and device revocation contend on the same device row.
        const device=(await tx.select().from(mobileRegisteredDevices)
          .where(eq(mobileRegisteredDevices.deviceHash,replacement.deviceHash)).limit(1).for("update"))[0];
        assertSessionDevice(device,replacement);
        const old=(await tx.select().from(mobileSessions)
          .where(eq(mobileSessions.sessionHash,oldHash)).limit(1).for("update"))[0];
        const boundaryNow=Math.max(Date.now(),now);
        assertCurrent(boundaryNow);
        if(!old||old.revokedAtMs!==null||old.issuedAtMs>now||old.expiresAtMs<=boundaryNow||
           old.deviceHash!==replacement.deviceHash||old.userId!==replacement.userId||
           old.organizationId!==replacement.organizationId||old.teamId!==replacement.teamId||
           replacement.issuedAtMs!==now||replacement.expiresAtMs!==old.expiresAtMs||
           replacement.sessionHash===oldHash||replacement.revokedAtMs!==null)
          throw new Error("Rotação móvel recusada.");
        assertSessionDevice(device,old);
        const family=old.familyHash??old.sessionHash;
        await tx.update(mobileSessions).set({revokedAtMs:now,familyHash:family})
          .where(and(eq(mobileSessions.sessionHash,oldHash),isNull(mobileSessions.revokedAtMs)));
        // Insert and retirement commit or roll back together. Never extend absolute expiry.
        await tx.insert(mobileSessions).values({...replacement,familyHash:family});
      });
    },
    async revokeSession(sessionHash:string,now:number):Promise<void> {
      if(typeof sessionHash!=="string"||!/^[0-9a-f]{64}$/.test(sessionHash)||
         !Number.isSafeInteger(now)||now<=0)
        throw new Error("Revogação móvel recusada.");
      const db=await requiredDatabase();
      await db.transaction(async tx=>{
        const hint=(await tx.select().from(mobileSessions)
          .where(eq(mobileSessions.sessionHash,sessionHash)).limit(1))[0];
        if(!hint)return;
        const device=(await tx.select().from(mobileRegisteredDevices)
          .where(eq(mobileRegisteredDevices.deviceHash,hint.deviceHash)).limit(1).for("update"))[0];
        if(!device)return;
        const row=(await tx.select().from(mobileSessions)
          .where(eq(mobileSessions.sessionHash,sessionHash)).limit(1).for("update"))[0];
        if(!row||row.deviceHash!==hint.deviceHash)return;
        const family=row.familyHash??row.sessionHash;
        // A logout carrying a just-rotated handle revokes its successor, not
        // independent sessions on that same device. Retired rows are tombstones.
        await tx.update(mobileSessions).set({revokedAtMs:now}).where(and(
          eq(mobileSessions.deviceHash,row.deviceHash),
          or(eq(mobileSessions.sessionHash,family),eq(mobileSessions.familyHash,family)),
          isNull(mobileSessions.revokedAtMs)));
      });
    },
    async revokeDevice(deviceHash:string,now:number):Promise<void> {
      await revokeRegisteredMobileDeviceHash(deviceHash,now);
    },
  };
}
