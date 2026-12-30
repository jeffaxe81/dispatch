-- Reconcile main's incident_assignments.claimed_by_user_id (0038) into
-- incidents.responsible_agent_id and incidents.ownership_claim_required.
-- Fail-closed contract:
-- 1. Active incidents ('aceita', 'em_atendimento', 'pausada') with a single
--    unambiguous latest 'aceita' assignment carrying a valid claimed_by_user_id
--    preserve that owner (responsible_agent_id = claimed_by_user_id,
--    ownership_claim_required = false).
-- 2. Active incidents with missing, non-'aceita' latest, revoked (NULL claim),
--    or ambiguous (>1 'aceita') assignments NEVER silently select an agent:
--    responsible_agent_id stays NULL and ownership_claim_required becomes true.
-- 3. Historical/terminal and pre-acceptance incidents are untouched; historical
--    incident_assignments.claimed_by_user_id remains preserved for audit.
UPDATE `incidents` AS `i`
LEFT JOIN (
  SELECT
    `ranked`.`incident_id`,
    `ranked`.`team_id`,
    `ranked`.`assignment_status` AS `latest_status`,
    `stats`.`accepted_count`,
    `u`.`id` AS `valid_user_id`
  FROM (
    SELECT
      `id`,
      `incident_id`,
      `team_id`,
      `assignment_status`,
      `claimed_by_user_id`,
      ROW_NUMBER() OVER (
        PARTITION BY `incident_id`, `team_id`
        ORDER BY `created_at` DESC, `id` DESC
      ) AS `rn`
    FROM `incident_assignments`
  ) AS `ranked`
  INNER JOIN (
    SELECT
      `incident_id`,
      `team_id`,
      SUM(CASE WHEN `assignment_status` = 'aceita' THEN 1 ELSE 0 END) AS `accepted_count`
    FROM `incident_assignments`
    GROUP BY `incident_id`, `team_id`
  ) AS `stats`
    ON `stats`.`incident_id` = `ranked`.`incident_id`
   AND `stats`.`team_id` = `ranked`.`team_id`
  LEFT JOIN `users` AS `u`
    ON `u`.`id` = `ranked`.`claimed_by_user_id`
  WHERE `ranked`.`rn` = 1
) AS `reconciled`
  ON `reconciled`.`incident_id` = `i`.`id`
 AND `reconciled`.`team_id` = `i`.`assigned_team_id`
SET
  `i`.`responsible_agent_id` = CASE
    WHEN `i`.`assigned_team_id` IS NOT NULL
     AND `reconciled`.`latest_status` = 'aceita'
     AND `reconciled`.`accepted_count` = 1
     AND `reconciled`.`valid_user_id` IS NOT NULL
    THEN `reconciled`.`valid_user_id`
    ELSE NULL
  END,
  `i`.`ownership_claim_required` = CASE
    WHEN `i`.`assigned_team_id` IS NOT NULL
     AND `reconciled`.`latest_status` = 'aceita'
     AND `reconciled`.`accepted_count` = 1
     AND `reconciled`.`valid_user_id` IS NOT NULL
    THEN false
    ELSE true
  END
WHERE `i`.`incident_status` IN ('aceita', 'em_atendimento', 'pausada')
  AND `i`.`responsible_agent_id` IS NULL;
