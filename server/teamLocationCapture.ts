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
  const fields=[fix.latitude,fix.longitude,fix.accuracyMeters??null,
    fix.speedMetersPerSecond??null,fix.headingDegrees??null,fix.capturedAt.getTime()];
  if(fields.some(x=>x!==null&&!Number.isFinite(x)))throw new Error("Captura GPS inválida.");
  return createHash("sha256").update(JSON.stringify(fields),"utf8").digest("hex");
}
