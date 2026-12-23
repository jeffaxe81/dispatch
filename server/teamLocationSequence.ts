import {createHash} from "node:crypto";
import {GPS_CAPTURE_ID_RE} from "./teamLocationCapture";

export const GPS_SEQUENCE_DEVICE_ID_RE=/^[A-Za-z0-9_-]{16,128}$(?![\s\S])/;
export const GPS_MAX_SEQUENCE=2147483647;
// Generous storage-write ceiling per authenticated actor, shared across sessions,
// devices and teams. Exact authorized replays do not consume this allowance.
export const GPS_WRITE_WINDOW_SECONDS=60;
export const GPS_MAX_WRITES_PER_WINDOW=120;
// Independent request budget: even exact retries/conflicts consume admission.
// A fixed window starts with the first request; storage keeps its rolling quota.
export const GPS_REQUEST_WINDOW_SECONDS=60;
export const GPS_MAX_REQUESTS_PER_WINDOW=240;
export type LocationSequence={sequence:number;deviceHash:string;captureId:string};
export type LocationReceipt={sequence:number;deviceHash:string;captureId:string;payloadHash:string};

/** The session is trusted from the authenticated cookie. The client identifier
 * only labels that session's device stream; it does not attest device possession. */
export function parseLocationSequence(input:{sequence?:number;deviceId?:string;captureId?:string}):LocationSequence|null{
  if(input.sequence===undefined&&input.deviceId===undefined)return null;
  if(!Number.isSafeInteger(input.sequence)||input.sequence!<1||input.sequence!>GPS_MAX_SEQUENCE||
    typeof input.deviceId!=="string"||!GPS_SEQUENCE_DEVICE_ID_RE.test(input.deviceId)||
    typeof input.captureId!=="string"||!GPS_CAPTURE_ID_RE.test(input.captureId))throw Error("Sequência GPS inválida.");
  return {sequence:input.sequence!,deviceHash:createHash("sha256").update(input.deviceId,"ascii").digest("hex"),captureId:input.captureId};
}

/** Called after authentication and under the session/team locks. An exact
 * retry can acknowledge an older committed sequence without advancing state.
 * A client cannot reset the stream by changing deviceId or omitting sequence. */
export function decideLocationSequence(input:LocationSequence|null,payloadHash:string|null,
  latest:LocationReceipt|undefined,existing:LocationReceipt|undefined):"write"|"replay"|"conflict"{
  if(!input)return latest?"conflict":"write";
  if(!payloadHash)return "conflict";
  if(latest&&latest.deviceHash!==input.deviceHash)return "conflict";
  if(existing)return existing.deviceHash===input.deviceHash&&existing.sequence===input.sequence&&
    existing.captureId===input.captureId&&existing.payloadHash===payloadHash?"replay":"conflict";
  if(latest&&input.sequence<=latest.sequence)return "conflict";
  return "write";
}
