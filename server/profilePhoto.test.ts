import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditLogs, userProfiles, users } from "../drizzle/schema";
import { localAuthSessions } from "../drizzle/localAuthSessionsSchema";

const mocks = vi.hoisted(() => ({ storagePut: vi.fn() }));

vi.mock("./storage", async importOriginal => ({
  ...(await importOriginal<typeof import("./storage")>()),
  storagePut: mocks.storagePut,
}));

import { decodeProfilePhotoBase64, setDbForTesting, uploadUserProfilePhoto } from "./db";

function validPngBase64() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
}

const actor = { id: 2, active: true, openId: "synthetic-admin", role: "admin" as const, operationalRole: "administrador" as const, teamId: null };
const session = { userId: 2, jti: "a".repeat(64), expiresAt: new Date(Date.now() + 60_000) };
const authorization = { session, expectedActor: { role: actor.role, operationalRole: actor.operationalRole, teamId: actor.teamId } };
const photo = { userId: 7, actorUserId: 2, fileName: "foto perfil.png", contentType: "image/png", dataBase64: validPngBase64() };

function createProfilePhotoHarness(options: { revoked?: boolean; missingTarget?: boolean } = {}) {
  const updates: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  let actorRead = false;
  const tx = {
    select: (projection: Record<string, unknown>) => ({
      from: (table: unknown) => {
        type Query = { innerJoin: () => Query; where: () => Query; orderBy: () => Query; limit: () => Query; for: () => Promise<unknown[]> };
        const query: Query = {
          innerJoin: () => query,
          where: () => query,
          orderBy: () => query,
          limit: () => query,
          for: async () => {
            if (table === users) {
              if ("active" in projection) { actorRead = true; return [actor]; }
              return actorRead ? (options.missingTarget ? [] : [{ id: 7 }]) : [{ id: 2 }, { id: 7 }];
            }
            if (table === localAuthSessions) return [{ userId: 2, expiresAt: session.expiresAt, revokedAt: options.revoked ? new Date() : null }];
            return [];
          },
        };
        return query;
      },
    }),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        if (table === userProfiles) return { onDuplicateKeyUpdate: async ({ set }: { set: Record<string, unknown> }) => { updates.push({ ...values, ...set }); } };
        if (table === auditLogs) { audits.push(values); return Promise.resolve(); }
        throw new Error("Tabela inesperada no teste de foto de perfil.");
      },
    }),
  };
  return { db: { transaction: async (callback: (transaction: typeof tx) => unknown) => callback(tx) }, updates, audits };
}

let originalNodeEnv: string | undefined;

beforeEach(() => {
  originalNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  mocks.storagePut.mockResolvedValue({ key: "profile-photos/7/novo-perfil.png", url: "/manus-storage/profile-photos/7/novo-perfil.png" });
});
afterEach(() => {
  setDbForTesting(null);
  process.env.NODE_ENV = originalNodeEnv;
  vi.clearAllMocks();
});

describe("foto de perfil", () => {
  it("aceita somente imagens declaradas e com assinatura compatível", () => {
    expect(decodeProfilePhotoBase64({ contentType: "image/png", dataBase64: validPngBase64() })).toMatchObject({ extension: "png" });
    expect(() => decodeProfilePhotoBase64({ contentType: "application/pdf", dataBase64: validPngBase64() })).toThrow("JPEG, PNG ou WEBP");
    expect(() => decodeProfilePhotoBase64({ contentType: "image/jpeg", dataBase64: validPngBase64() })).toThrow("não corresponde ao tipo declarado");
  });

  it("armazena a referência, sem bytes no banco, e registra a alteração em auditoria", async () => {
    const harness = createProfilePhotoHarness();
    setDbForTesting(harness.db as never);

    const result = await uploadUserProfilePhoto(photo, authorization);

    expect(mocks.storagePut).toHaveBeenCalledWith(expect.stringMatching(/^profile-photos\/7\//), expect.any(Buffer), "image/png", expect.any(AbortSignal));
    expect(result).toMatchObject({ contentType: "image/png", byteSize: 8, url: "/manus-storage/profile-photos/7/novo-perfil.png" });
    expect(harness.updates[0]).toMatchObject({ userId: 7, avatarStorageKey: "profile-photos/7/novo-perfil.png", avatarContentType: "image/png" });
    expect(harness.audits[0]).toMatchObject({ resourceType: "user", resourceId: 7, action: "profile_photo_updated", actorUserId: 2, afterData: expect.objectContaining({ hasProfilePhoto: true, byteSize: 8, storagePersisted: true }) });
  });
  it("recusa sessão revogada e usuário inexistente antes de gravar qualquer objeto", async () => {
    for (const options of [{ revoked: true }, { missingTarget: true }]) {
      const harness = createProfilePhotoHarness(options);
      setDbForTesting(harness.db as never);
      await expect(uploadUserProfilePhoto(photo, authorization)).rejects.toMatchObject({
        code: options.revoked ? "UNAUTHORIZED" : "NOT_FOUND",
      });
      expect(mocks.storagePut).not.toHaveBeenCalled();
      expect(harness.updates).toHaveLength(0);
      expect(harness.audits).toHaveLength(0);
    }
  });

  it("não persiste referência nem auditoria quando o storage falha", async () => {
    const harness = createProfilePhotoHarness();
    setDbForTesting(harness.db as never);
    mocks.storagePut.mockRejectedValueOnce(new Error("Synthetic storage failure"));
    await expect(uploadUserProfilePhoto(photo, authorization)).rejects.toThrow("Synthetic storage failure");
    expect(harness.updates).toHaveLength(0);
    expect(harness.audits).toHaveLength(0);
  });
});
