/**
 * F281 / #266 — aggregate-only SQL preview for an authorized, isolated lab.
 * No connection, execution, deletion, policy default or runtime registration.
 * Run on one consistent read-only snapshot with the MySQL session in UTC.
 * All counts are inventory, NOT authorization or eligibility for deletion.
 */
export function buildGpsRetentionPreview(organizationId, cutoff) {
  if (!Number.isInteger(organizationId) || organizationId < 1 || organizationId > 2147483647) {
    throw new Error("A positive historical organization ID is required.");
  }
  // MySQL TIMESTAMP(3) range; reject implicit/coerced cutoffs and retain milliseconds.
  const ms = cutoff instanceof Date ? cutoff.getTime() : NaN;
  if (!Number.isFinite(ms) || ms < 1000 || ms > 2147483647000) {
    throw new Error("An explicit UTC cutoff in the MySQL TIMESTAMP range is required.");
  }
  const utc = cutoff.toISOString().slice(0, 23).replace("T", " ");
  return {
    points: {
      // Current teams.organization_id must not reattribute historical captures.
      // NULL/zero capture scope is deliberately omitted, not assigned to a tenant.
      sql: `SELECT COUNT(*) AS total,
        COUNT(CASE WHEN captured_at < ? AND received_at < ? THEN 1 END) AS older,
        COUNT(CASE WHEN captured_at < ? AND received_at < ?
          AND (capture_id IS NOT NULL OR capture_payload_hash IS NOT NULL) THEN 1 END) AS older_with_capture_identity,
        COUNT(CASE WHEN captured_at < ? AND received_at < ?
          AND capture_id IS NULL AND capture_payload_hash IS NULL THEN 1 END) AS older_without_capture_identity
        FROM team_locations WHERE capture_scope_org_id = ?`,
      params: [utc, utc, utc, utc, utc, utc, organizationId],
    },
    receipts: {
      // There is no per-receipt timestamp. Keep every receipt and every stream's
      // latest sequence; session deletion also cascades to these receipts.
      sql: `SELECT COALESCE(SUM(receipt_count), 0) AS receipts, COUNT(*) AS streams
        FROM (SELECT COUNT(*) AS receipt_count
          FROM team_location_sequence_receipts WHERE organization_id = ?
          GROUP BY session_hash, organization_id, team_id) AS receipt_streams`,
      params: [organizationId],
    },
    map: {
      // This count concerns the map's CURRENT team ownership, not capture history.
      sql: `SELECT COUNT(*) AS teams, COUNT(last_location_at) AS teams_with_watermark
        FROM teams WHERE organization_id = ?`,
      params: [organizationId],
    },
  };
}
