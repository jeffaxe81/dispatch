import { createHash } from "node:crypto";

/** Exact existing F284 gate, shared by the scope read and durable write. */
export function isIncidentDurableLabEnabled(env: Record<string,string|undefined>): boolean {
  if (env.NODE_ENV !== "test" || env.AXE_RUNTIME_ENV !== "homologation" || env.AXE_R004_MYSQL_TESTS !== "true") return false;
  const labUrl = env.AXE_R004_MYSQL_TEST_DATABASE_URL;
  try {
    const url = new URL(labUrl ?? "");
    return url.protocol === "mysql:" && url.hostname === "127.0.0.1"
      && url.pathname === "/dispatch_r004_homologation" && url.username === "r004_test"
      && Boolean(url.password) && !url.search && !url.hash && env.DATABASE_URL === labUrl;
  } catch { return false; }
}

export type DurableSessionScope = { actorUserId:number; organizationId:number; teamId:number };
export const DURABLE_SESSION_EPOCH_RE = /^[a-f0-9]{64}$/;
const positive = (value:number) => Number.isSafeInteger(value) && value>0 && value<=2147483647;

/** Domain-separated, non-credential equality marker. Never return the JTI,
 * JWT, registry session hash or other authentication material. A valid marker
 * grants no authority; the write transaction still authenticates under lock.
 */
export function durableSessionEpoch(session:{userId:number;jti:string},scope:DurableSessionScope):string {
  if (!positive(scope.actorUserId)||!positive(scope.organizationId)||!positive(scope.teamId)
      ||session.userId!==scope.actorUserId||typeof session.jti!=="string"||!DURABLE_SESSION_EPOCH_RE.test(session.jti))
    throw new Error("Escopo de sessão durável inválido.");
  return createHash("sha256").update(JSON.stringify([
    "axe-dispatch:F284:client-epoch:v1",session.jti,scope.actorUserId,scope.organizationId,scope.teamId,
  ])).digest("hex");
}
