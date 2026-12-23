import {describe,expect,it} from "vitest";
import {decideLocationSequence,parseLocationSequence} from "./teamLocationSequence";
const captureId="b52453cb-98ca-44ca-8e7e-a6de1aa7c041";
const deviceId="synthetic_device_001";
const hash="a".repeat(64);
const initial=parseLocationSequence({deviceId,captureId,sequence:7})!;
const latest={...initial,payloadHash:hash};
const fresh={...initial,sequence:9,captureId:"b52453cb-98ca-44ca-8e7e-a6de1aa7c042"};
describe("persistent GPS sequence policy",()=>{
  it("leaves unsequenced legacy sessions intact but rejects partial or invalid inputs",()=>{
    expect(parseLocationSequence({captureId})).toBeNull();
    for(const patch of [{sequence:0},{sequence:1.5},{sequence:2147483648},{sequence:NaN},
      {deviceId:undefined},{captureId:undefined},{deviceId:deviceId+"\n"},{captureId:"bad"}]){
      expect(()=>parseLocationSequence({deviceId,captureId,sequence:7,...patch})).toThrow();
    }
    expect(initial.deviceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(initial.deviceHash).not.toBe(deviceId);
  });
  it("permits gaps but refuses lower or equal sequence numbers and device swapping",()=>{
    expect(decideLocationSequence(fresh,hash,latest,undefined)).toBe("write");
    expect(decideLocationSequence({...fresh,sequence:6},hash,latest,undefined)).toBe("conflict");
    expect(decideLocationSequence({...fresh,sequence:7},hash,latest,undefined)).toBe("conflict");
    expect(decideLocationSequence({...fresh,deviceHash:"b".repeat(64)},hash,latest,undefined)).toBe("conflict");
  });
  it("acknowledges a committed older sequence only for identical UUID, device and fingerprint",()=>{
    const newer={...fresh,payloadHash:hash};
    expect(decideLocationSequence(initial,hash,newer,latest)).toBe("replay");
    expect(decideLocationSequence(initial,"b".repeat(64),newer,latest)).toBe("conflict");
    expect(decideLocationSequence({...initial,sequence:8},hash,newer,latest)).toBe("conflict");
    expect(decideLocationSequence({...initial,captureId:fresh.captureId},hash,newer,latest)).toBe("conflict");
  });
  it("rejects downgrade and allows a fresh authorized scope",()=>{
    expect(decideLocationSequence(null,null,latest,undefined)).toBe("conflict");
    expect(decideLocationSequence(null,null,undefined,undefined)).toBe("write");
    expect(decideLocationSequence(initial,hash,undefined,undefined)).toBe("write");
  });
});
