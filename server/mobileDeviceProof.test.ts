import {createHash,generateKeyPairSync,randomBytes,sign} from "node:crypto";
import {describe,expect,it} from "vitest";
import {assertMobileDeviceProof,mobileDeviceFingerprint,mobileDeviceProofMessage} from "./mobileDeviceProof";
const pair=()=>generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const key=pair();
const publicKeySpki=key.publicKey.export({format:"der",type:"spki"}).toString("base64url");
const principal={userId:31,organizationId:44,teamId:55,deviceId:mobileDeviceFingerprint(publicKeySpki),
  userActive:true,role:"agente",serverAuthorizesOrganization:true,serverAuthorizesTeam:true};
const credential=randomBytes(32).toString("base64url");
const challenge=randomBytes(32).toString("base64url");
const proof={publicKeySpki,signature:sign("sha256",mobileDeviceProofMessage("pkce-exchange",credential,principal,challenge),key.privateKey).toString("base64url")};
describe("Android device proof contract",()=>{
  it("validates a P-256 signature for exactly the credential, purpose and scope",()=>{
    expect(()=>assertMobileDeviceProof("pkce-exchange",credential,principal,challenge,proof)).not.toThrow();
    expect(()=>assertMobileDeviceProof("session-rotate",credential,principal,"-",proof)).toThrow();
    expect(()=>assertMobileDeviceProof("pkce-exchange",randomBytes(32).toString("base64url"),principal,challenge,proof)).toThrow();
    expect(()=>assertMobileDeviceProof("pkce-exchange",credential,principal,"A".repeat(43),proof)).toThrow();
    for(const scope of [{teamId:56},{organizationId:45},{userId:32}])
      expect(()=>assertMobileDeviceProof("pkce-exchange",credential,{...principal,...scope},challenge,proof)).toThrow();
  });
  it("matches the public-only interoperability vector used by the Java harness",()=>{
    const spki="MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAELxdy3wdgr70uR1Rtrgt3iPYm4hxJJ70glArTc7sIfKKom4TsTy0jx9wHo8rtPU1kiP4_SLFGkm5STuVu475S8w";
    const deviceId=mobileDeviceFingerprint(spki);
    expect(deviceId).toBe("nJdCU6N6v0nAr3a02zOgNGVXoLUXvQDzq4GH9lYz_JQ");
    const vectorPrincipal={...principal,deviceId};
    const vector=mobileDeviceProofMessage("pkce-exchange","A".repeat(43),vectorPrincipal,"B".repeat(43));
    expect(createHash("sha256").update(vector).digest("hex")).toBe("c8440b7140a3deba8dd07b6117c06581123f5413cdf4c38df0d0e4fbb4dfa06b");
    expect(()=>assertMobileDeviceProof("pkce-exchange","A".repeat(43),vectorPrincipal,"B".repeat(43),{
      publicKeySpki:spki,signature:"MEUCIQDkE1LItO55Bxd4lnPRcPUVb6CRXu-ws1lWbqfxN7kMBgIgTJZn-LPCBPEFLroCMVPtSX7BVgDKOtcw4xPeAlzDA20"
    })).not.toThrow();
  });
  it("rejects substituted key, wrong curve, malformed or noncanonical encoding",()=>{
    const other=pair().publicKey.export({format:"der",type:"spki"}).toString("base64url");
    expect(()=>assertMobileDeviceProof("pkce-exchange",credential,principal,challenge,{...proof,publicKeySpki:other})).toThrow();
    const p384=generateKeyPairSync("ec",{namedCurve:"secp384r1"}).publicKey.export({format:"der",type:"spki"}).toString("base64url");
    expect(()=>mobileDeviceFingerprint(p384)).toThrow();
    for(const bad of ["",publicKeySpki+"=",publicKeySpki+"\n","x".repeat(999)])
      expect(()=>mobileDeviceFingerprint(bad)).toThrow();
    expect(()=>assertMobileDeviceProof("pkce-exchange",credential,principal,challenge,{...proof,signature:"AAAA"})).toThrow();
  });
});
