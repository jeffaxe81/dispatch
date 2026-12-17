import { describe,it,expect } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { canonicalMobilePublicKey } from "./mobileDeviceKeyRegistry";
const key=generateKeyPairSync("ec",{namedCurve:"prime256v1"}).publicKey.export({type:"spki",format:"der"}).toString("base64url");
describe("candidate approved mobile key format",()=>{
  it("accepts canonical P-256 public key and hashes deterministically",()=>{
    const result=canonicalMobilePublicKey(key);
    expect(result.publicKeySpki).toBe(key);
    expect(result.keyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(canonicalMobilePublicKey(key)).toEqual(result);
  });
  it.each(["", "abc", key+"=",key+"\n","A".repeat(257)])("rejects malformed public key",value=>{
    expect(()=>canonicalMobilePublicKey(value)).toThrow();
  });
  it("rejects other curve and private-key material",()=>{
    const other=generateKeyPairSync("ec",{namedCurve:"secp384r1"});
    expect(()=>canonicalMobilePublicKey(other.publicKey.export({type:"spki",format:"der"}).toString("base64url"))).toThrow();
    const privateKey=generateKeyPairSync("ec",{namedCurve:"prime256v1"}).privateKey;
    expect(()=>canonicalMobilePublicKey(privateKey.export({type:"pkcs8",format:"der"}).toString("base64url"))).toThrow();
  });
});
