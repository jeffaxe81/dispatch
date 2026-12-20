import type { Express } from "express";
import { assertCanReadIncident } from "../authorization";
import { assertOrganizationPermission, assertPermission, assertTeamScope } from "../accessControl";
import { parseTenantHeader, requireActiveTenant } from "../tenantOperational";
import { getStoredObjectAuthorization, getIncidentEvidenceDownloadDigest } from "../db";
import { readVerifiedEvidence } from "../verifiedEvidenceDownload";
import { storageGetSignedUrl } from "../storage";
import { authenticateLocalRequest } from "../localAuth";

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
          try {
            const bytes = await readVerifiedEvidence(key, { ...owner.evidence, digest });
            res.set("X-Content-Type-Options", "nosniff");
            res.set("Content-Security-Policy", "sandbox");
            res.attachment(owner.evidence.fileName);
            res.type(owner.evidence.contentType);
            res.set("Content-Length", String(bytes.length));
            // Use end rather than send: do not generate validators or 304s.
            res.status(200).end(req.method === "HEAD" ? undefined : bytes);
          } catch {
            console.warn("[StorageProxy] evidence download verification failed");
            res.status(502).send("Evidence download could not be verified");
          }
          return;
        }
      }
      const url = await storageGetSignedUrl(key);

      res.set("Cache-Control", "no-store");
      res.redirect(307, url);
    } catch {
      console.error("[StorageProxy] authorization or lookup failed");
      res.status(403).send("Storage object unavailable");
    }
  });
}
