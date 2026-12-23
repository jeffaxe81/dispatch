import { confirmExternalIncidentReview, type GlobalUserAdministrationAuthorization } from "./db";

/** Compatibility facade: the persistence operation owns both review approval
 * and tenant attachment in the same authorized transaction. */
export function confirmExternalIncidentReviewForTenant(input: {
  tenantId: number;
  reviewId: number;
  actorUserId: number;
}, authorization: GlobalUserAdministrationAuthorization) {
  return confirmExternalIncidentReview({
    reviewId: input.reviewId,
    actorUserId: input.actorUserId,
    organizationId: input.tenantId,
  }, authorization);
}
