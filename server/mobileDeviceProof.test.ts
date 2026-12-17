import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  deviceProofCodeHash, deviceProofMessage, issueDeviceProofChallenge,
  verifyAndConsumeDeviceProof, MOBILE_PROOF_TTL_MS,
  type DeviceProofChallenge, type DeviceProofStore, type DeviceProofScope,
} from "./mobileDeviceProof";

const NOW = 1_800_000_000_000;
const scope: DeviceProofScope = {
  deviceHash: "a".repeat(64), userId: 31, organizationId: 44, teamId: 55,
  codeHash: deviceProofCodeHash(randomBytes(32).toString("base64url")),
};
const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const other = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publicKeySpki = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
const approved = { publicKeySpki, registration: {
  deviceHash: scope.deviceHash, userId: scope.userId, organizationId: scope.organizationId,
  teamId: scope.teamId, registeredAtMs: NOW - 1000, revokedAtMs: null,
}};
function store() {
  const rows = new Map<string, DeviceProofChallenge>();
  const api: DeviceProofStore = {
    async put(row) { if (rows.has(row.nonce)) throw Error("duplicate"); rows.set(row.nonce, {...row}); },
    async take(nonce) { const row = rows.get(nonce); rows.delete(nonce); return row ?? null; },
  };
  return api;
}
async function fixture() {
  const api = store();
  const challenge = await issueDeviceProofChallenge(api, scope, NOW);
  const signature = sign("sha256", deviceProofMessage(challenge), pair.privateKey).toString("base64url");
  return { api, challenge, signature };
}
describe("offline device proof candidate", () => {
  it("accepts an enrolled P-256 signature once", async () => {
    const { api, challenge, signature } = await fixture();
    expect(challenge.expiresAtMs).toBe(NOW + MOBILE_PROOF_TTL_MS);
    await expect(verifyAndConsumeDeviceProof(api, challenge.nonce, signature, scope, approved, NOW + 1)).resolves.toBeUndefined();
    await expect(verifyAndConsumeDeviceProof(api, challenge.nonce, signature, scope, approved, NOW + 2)).rejects.toThrow(/não autorizada/);
  });
  it("rejects a different private key and burns the challenge", async () => {
    const { api, challenge, signature } = await fixture();
    const wrong = sign("sha256", deviceProofMessage(challenge), other.privateKey).toString("base64url");
    await expect(verifyAndConsumeDeviceProof(api, challenge.nonce, wrong, scope, approved, NOW + 1)).rejects.toThrow();
    await expect(verifyAndConsumeDeviceProof(api, challenge.nonce, signature, scope, approved, NOW + 2)).rejects.toThrow();
  });
  it.each([
    { userId: 99 }, { organizationId: 99 }, { teamId: 99 },
    { deviceHash: "b".repeat(64) }, { codeHash: "b".repeat(64) },
  ])("rejects changed identity or authorization-code scope %j", async (change) => {
    const { api, challenge, signature } = await fixture();
    await expect(verifyAndConsumeDeviceProof(api, challenge.nonce, signature, {...scope, ...change}, approved, NOW + 1)).rejects.toThrow();
  });
  it.each([NOW - 1, NOW + MOBILE_PROOF_TTL_MS])("rejects invalid timing %s", async (time) => {
    const { api, challenge, signature } = await fixture();
    await expect(verifyAndConsumeDeviceProof(api, challenge.nonce, signature, scope, approved, time)).rejects.toThrow();
  });
  it("rejects revoked device and alternate tenant in trusted enrollment", async () => {
    for (const registration of [
      {...approved.registration, revokedAtMs: NOW},
      {...approved.registration, organizationId: 99},
    ]) {
      const { api, challenge, signature } = await fixture();
      await expect(verifyAndConsumeDeviceProof(api, challenge.nonce, signature, scope, {...approved, registration}, NOW + 1)).rejects.toThrow();
    }
  });
  it("rejects wrong algorithm/curve even with a matching signature", async () => {
    const { api, challenge } = await fixture();
    const wrong = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
    const signature = sign("sha256", deviceProofMessage(challenge), wrong.privateKey).toString("base64url");
    const publicKeySpki = wrong.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
    await expect(verifyAndConsumeDeviceProof(api, challenge.nonce, signature, scope, {...approved, publicKeySpki}, NOW + 1)).rejects.toThrow();
  });
  it.each(["", "invalid!", "a".repeat(129)])("rejects malformed signature %s", async (bad) => {
    const { api, challenge } = await fixture();
    await expect(verifyAndConsumeDeviceProof(api, challenge.nonce, bad, scope, approved, NOW + 1)).rejects.toThrow();
  });
  it("accepts just one of 32 concurrent attempts against an atomic mock", async () => {
    const { api, challenge, signature } = await fixture();
    const outcomes = await Promise.allSettled(Array.from({length: 32}, () =>
      verifyAndConsumeDeviceProof(api, challenge.nonce, signature, scope, approved, NOW + 1)));
    expect(outcomes.filter(x => x.status === "fulfilled")).toHaveLength(1);
  });
  it("fails closed on store failure without disclosing its error", async () => {
    const { challenge, signature } = await fixture();
    const broken: DeviceProofStore = { async put() {}, async take() { throw Error("private store error"); } };
    await expect(verifyAndConsumeDeviceProof(broken, challenge.nonce, signature, scope, approved, NOW + 1)).rejects.toThrow("Prova de posse móvel não autorizada.");
  });
  it("uses fresh nonces and canonical message fields", async () => {
    const a = await fixture(), b = await fixture();
    expect(a.challenge.nonce).not.toBe(b.challenge.nonce);
    expect(deviceProofMessage(a.challenge).toString("utf8").split("\n")).toEqual([
      "AXE-DISPATCH-DEVICE-PROOF-V1", "code-exchange", a.challenge.nonce,
      scope.deviceHash, "31", "44", "55", scope.codeHash, String(NOW), String(NOW + 60_000),
    ]);
  });
});
