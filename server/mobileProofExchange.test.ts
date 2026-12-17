import {describe,it,expect} from "vitest";
import {parseMobileProofExchange} from "./mobileProofExchange";
const valid={code:"A".repeat(43),nonce:"B".repeat(42)+"A",codeVerifier:"v".repeat(43),
  clientId:"axe-despacho-android",redirectUri:"https://app.example.test/mobile/oauth/callback",signature:"AA"};
describe("candidate exchange envelope",()=>{
  it("accepts precisely the six request fields",()=>expect(parseMobileProofExchange(valid)).toEqual(valid));
  it.each([null,[],{...valid,userId:1},{...valid,serverAuthorizesTeam:true},{...valid,publicKeySpki:"AA"},
    {...valid,code:"A".repeat(42)+"B"},{...valid,nonce:"bad"},{...valid,signature:"a="},
    {...valid,codeVerifier:"v".repeat(43)+"\n"},{...valid,clientId:"x".repeat(101)},
    {...valid,redirectUri:"x".repeat(513)}])("rejects invalid or untrusted envelope",raw=>{
      expect(()=>parseMobileProofExchange(raw)).toThrow();
  });
});
