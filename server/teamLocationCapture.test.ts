import {describe,expect,it} from "vitest";
import {GPS_CAPTURE_ID_RE,gpsCapturePayloadHash,gpsCaptureAcknowledgement} from "./teamLocationCapture";
describe("capture identity contract",()=>{
  const point={latitude:-27.3,longitude:-48.6,accuracyMeters:10,capturedAt:new Date(1800000000321)};
  it("accepts canonical v4 ID only",()=>{
    expect(GPS_CAPTURE_ID_RE.test("b52453cb-98ca-44ca-8e7e-a6de1aa7c041")).toBe(true);
    for(const id of ["B52453CB-98CA-44CA-8E7E-A6DE1AA7C041","b52453cb-98ca-14ca-8e7e-a6de1aa7c041","bad","b52453cb-98ca-44ca-8e7e-a6de1aa7c041\n"])
      expect(GPS_CAPTURE_ID_RE.test(id)).toBe(false);
  });
  it("retains milliseconds and detects changed measurements",()=>{
    expect(gpsCapturePayloadHash({...point})).toBe(gpsCapturePayloadHash(point));
    expect(gpsCapturePayloadHash({...point,capturedAt:new Date(point.capturedAt.getTime()+1)})).not.toBe(gpsCapturePayloadHash(point));
    expect(gpsCapturePayloadHash({...point,latitude:point.latitude+0.000000001})).not.toBe(gpsCapturePayloadHash(point));
    expect(()=>gpsCapturePayloadHash({...point,latitude:NaN})).toThrow();
  });
  it("rejects malformed required measurements before hashing",()=>{
    for(const patch of [
      {latitude:null}, {longitude:null}, {latitude:90.01}, {longitude:-180.01},
      {capturedAt:new Date(-1)}, {capturedAt:new Date(NaN)}, {capturedAt:null},
    ]){
      expect(()=>gpsCapturePayloadHash({...point,...patch} as typeof point)).toThrow(/Captura GPS inválida/);
    }
    expect(()=>gpsCapturePayloadHash({...point,latitude:90,longitude:-180})).not.toThrow();
  });
  it("rejects out-of-range optional measurements at the fingerprint boundary",()=>{
    for(const patch of [{accuracyMeters:-1},{accuracyMeters:10001},{speedMetersPerSecond:-1},
      {speedMetersPerSecond:151},{headingDegrees:-1},{headingDegrees:361},{headingDegrees:Infinity}]){
      expect(()=>gpsCapturePayloadHash({...point,...patch})).toThrow(/Captura GPS inválida/);
    }
    expect(()=>gpsCapturePayloadHash({...point,accuracyMeters:10000,speedMetersPerSecond:150,headingDegrees:360})).not.toThrow();
  });
  it("acknowledges the exact original UUID while preserving legacy clients",()=>{
    const captureId="b52453cb-98ca-44ca-8e7e-a6de1aa7c041";
    expect(gpsCaptureAcknowledgement(captureId)).toEqual({success:true,captureId});
    expect(gpsCaptureAcknowledgement()).toEqual({success:true});
    expect(()=>gpsCaptureAcknowledgement(captureId+"\n")).toThrow();
  });
});
