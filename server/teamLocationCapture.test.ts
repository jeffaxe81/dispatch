import {describe,expect,it} from "vitest";
import {GPS_CAPTURE_ID_RE,gpsCapturePayloadHash} from "./teamLocationCapture";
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
});
