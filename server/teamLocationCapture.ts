import {createHash} from "node:crypto";

/** Canonical lower-case RFC 4122 version 4. IDs are scoped to actor/team. */
export const GPS_CAPTURE_ID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$(?![\s\S])/;
type Capture={
  latitude:number;longitude:number;accuracyMeters?:number;speedMetersPerSecond?:number;
  headingDegrees?:number;capturedAt:Date;
};
/** Fingerprint the original millisecond timestamp and numeric measurements,
 * never emitted to audit or API responses. JSON array fixes field order.
 * Null optional fields are equivalent to omitted ones at the write boundary.
 */
export function gpsCapturePayloadHash(fix:Capture):string {
  if(!Number.isFinite(fix.latitude)||Math.abs(fix.latitude)>90||
    !Number.isFinite(fix.longitude)||Math.abs(fix.longitude)>180||
    !(fix.capturedAt instanceof Date)||!Number.isSafeInteger(fix.capturedAt.getTime())||
    fix.capturedAt.getTime()<0)throw new Error("Captura GPS inválida.");
  // Enforce the same measurement bounds at the persistence fingerprint boundary.
  const bounded=(value:number|undefined,max:number)=>value==null||
    (Number.isFinite(value)&&value>=0&&value<=max);
  if(!bounded(fix.accuracyMeters,10000)||!bounded(fix.speedMetersPerSecond,150)||
    !bounded(fix.headingDegrees,360))throw new Error("Captura GPS inválida.");
  const fields=[fix.latitude,fix.longitude,fix.accuracyMeters??null,
    fix.speedMetersPerSecond??null,fix.headingDegrees??null,fix.capturedAt.getTime()];
  if(fields.some(x=>x!==null&&!Number.isFinite(x)))throw new Error("Captura GPS inválida.");
  return createHash("sha256").update(JSON.stringify(fields),"utf8").digest("hex");
}

/** Only call after the transactional location write or exact idempotent replay.
 * Legacy callers without a capture ID retain the original acknowledgement. */
export function gpsCaptureAcknowledgement(captureId?:string){
  if(captureId===undefined)return {success:true as const};
  if(typeof captureId!=="string"||captureId.length!==36||!GPS_CAPTURE_ID_RE.test(captureId))
    throw new Error("Identificador de captura GPS inválido.");
  return {success:true as const,captureId};
}
