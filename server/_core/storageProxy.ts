import type { Express } from "express";
import { assertCanReadIncident } from "../authorization";
import { assertOrganizationPermission, assertPermission, assertTeamScope } from "../accessControl";
import { parseTenantHeader, requireActiveTenant } from "../tenantOperational";
import { getStoredObjectAuthorization, getIncidentEvidenceDownloadDigest, revalidateIncidentEvidenceDownload, revalidateProfilePhotoDownload } from "../db";
import { readVerifiedEvidence, readPrivateProfilePhoto, isPrivateProfilePhotoContentType } from "../verifiedEvidenceDownload";
import { storageGetSignedUrl } from "../storage";
import { authenticateLocalRequest, requireOperationalSessionIdentity } from "../localAuth";
import { TRPCError } from "@trpc/server";

const PUBLIC_STORAGE_KEYS = new Set(["axe-sistemas-viking-mark_2bb3ebce.png"]);

export function isPublicStorageKey(key: string) {
  return PUBLIC_STORAGE_KEYS.has(key);
}

export function registerStorageProxy(app: Express) {
  app.get("/manus-storage/*", async (req, res) => {
    const key = (req.params as Record<string, string>)[0]?.replace(/^\/+/, "");
    if (!key || key.includes("..") || key.includes("\\")) {
      res.status(400).send("Missing storage key");
      return;
    }

    try {
      if (!isPublicStorageKey(key)) {
        res.set("Cache-Control", "no-store");
        const user = await authenticateLocalRequest(req).catch(() => null);
        if (!user) {
          res.status(401).send("Authentication required");
          return;
        }
        const owner = await getStoredObjectAuthorization(key);
        if (!owner) {
          res.status(404).send("Storage object not found");
          return;
        }
        if (owner.kind === "profile_photo") {
          if (owner.ownerUserId !== user.id) {
            res.status(403).send("Storage object unavailable");
            return;
          }
          if (!isPrivateProfilePhotoContentType(owner.contentType)) {
            res.status(409).send("Profile photo metadata unavailable");
            return;
          }
          const session = await requireOperationalSessionIdentity(req,user.id);
          let bytes:Buffer;
          try {
            bytes = await readPrivateProfilePhoto(key,owner.contentType,owner.integrity.expected);
          } catch {
            console.warn("[StorageProxy] profile photo download verification failed");
            res.status(502).send("Profile photo download could not be verified");
            return;
          }
          await revalidateProfilePhotoDownload({storageKey:key,session,
            profile:{ownerUserId:owner.ownerUserId,contentType:owner.contentType,updatedAt:owner.updatedAt,integrity:owner.integrity}});
          // Inline for existing <img> clients; never issue a private redirect
          // or disclose headers/bytes before the final authorization.
          res.set("X-Content-Type-Options","nosniff");
          res.set("Content-Security-Policy","sandbox");
          res.type(owner.contentType);
          res.set("Content-Length",String(bytes.length));
          res.status(200).end(req.method==="HEAD"?undefined:bytes);
          return;
        } else {
          // Downloads opened as browser links may not carry a tenant header.
          // Resolve the owning tenant from the committed incident, validate
          // membership/active status, and reject a contradictory selector.
          const selectedTenant = parseTenantHeader(req);
          if (selectedTenant !== null && selectedTenant !== owner.organizationId) {
            res.status(403).send("Storage object unavailable");
            return;
          }
          const tenantId = await requireActiveTenant(user, { headers: { "x-organization-id": String(owner.organizationId) } });
          await assertPermission(user, "occurrences.view");
          if (owner.incident.assignedTeamId) {
            await assertTeamScope(user, owner.incident.assignedTeamId, "occurrences.view", tenantId);
          } else {
            await assertOrganizationPermission(user, "occurrences.view", tenantId);
          }
          assertCanReadIncident(user, owner.incident);
          // The client receives only the exact bytes we have hashed, never
          // a second provider GET via a redirect (which could serve other bytes).
          res.set("Cache-Control", "no-store");
          const digest = await getIncidentEvidenceDownloadDigest(owner.evidence);
          if (!digest) {
            res.status(409).send("Evidence integrity metadata unavailable");
            return;
          }
          const session = await requireOperationalSessionIdentity(req,user.id);
          let bytes: Buffer;
          try {
            bytes = await readVerifiedEvidence(key, { ...owner.evidence, digest });
          } catch {
            console.warn("[StorageProxy] evidence download verification failed");
            res.status(502).send("Evidence download could not be verified");
            return;
          }
          // The session, grants, tenant, reference and integrity metadata may
          // have changed while the presign/GET was in flight. Do not send even
          // the attachment headers until the final DB authorization succeeds.
          const unchanged = await revalidateIncidentEvidenceDownload({
            storageKey:key, session, actorUserId:user.id, organizationId:owner.organizationId,
            evidence:owner.evidence, digest,
          });
          if (!unchanged) {
            res.status(409).send("Evidence integrity metadata unavailable");
            return;
          }
          res.set("X-Content-Type-Options", "nosniff");
          res.set("Content-Security-Policy", "sandbox");
          res.attachment(owner.evidence.fileName);
          res.type(owner.evidence.contentType);
          res.set("Content-Length", String(bytes.length));
          // Use end rather than send: do not generate validators or 304s.
          res.status(200).end(req.method === "HEAD" ? undefined : bytes);
          return;
        }
      }
      const url = await storageGetSignedUrl(key);

      res.set("Cache-Control", "no-store");
      res.redirect(307, url);
    } catch (error) {
      console.error("[StorageProxy] authorization or lookup failed");
      if (error instanceof TRPCError && error.code === "UNAUTHORIZED") {
        res.status(401).send("Authentication required");
        return;
      }
      res.status(403).send("Storage object unavailable");
    }
  });
}
