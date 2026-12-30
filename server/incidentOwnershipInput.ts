import { z } from "zod";
import { TRPCError } from "@trpc/server";
import type { IncidentStatus, OperationalRole } from "../shared/operations";

const common = {
  incidentId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  expectedStatusRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  reason: z.string().trim().min(3).max(1000),
};
export const incidentOwnershipInput = z.discriminatedUnion("action", [
  z.object({ ...common, action: z.literal("claim") }).strict(),
  z.object({ ...common, action: z.literal("release") }).strict(),
  z.object({ ...common, action: z.literal("redistribute"), targetAgentId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict(),
]);
export type IncidentOwnershipInput = z.infer<typeof incidentOwnershipInput>;
export const ownershipPermission = (action: IncidentOwnershipInput["action"]) =>
  action === "redistribute" ? "dispatch.create" : "occurrences.transition";

export function assertOwnershipRole(role: OperationalRole, action: IncidentOwnershipInput["action"]) {
  if (action === "redistribute" ? !["supervisor", "administrador"].includes(role) : role !== "agente")
    throw new TRPCError({ code: "FORBIDDEN", message: "Perfil sem permissão para alterar a posse." });
}

/** Call under the incident lock, only after current actor, tenant and team authorization. */
export function decideIncidentOwnership(input: IncidentOwnershipInput, actorId: number,
  incident: { status: IncidentStatus; responsibleAgentId: number | null }) {
  if (!["aceita", "em_atendimento", "pausada"].includes(incident.status))
    throw new TRPCError({ code: "CONFLICT", message: "A situação atual não permite alterar a posse." });
  if (input.action === "claim") {
    if (incident.responsibleAgentId !== null) throw new TRPCError({ code: "CONFLICT", message: "O atendimento já possui um responsável." });
    return { responsibleAgentId: actorId, ownershipClaimRequired: false, action: "ownership_claimed" };
  }
  if (input.action === "release") {
    if (incident.responsibleAgentId !== actorId) throw new TRPCError({ code: "FORBIDDEN", message: "Somente o responsável atual pode devolver o atendimento." });
    return { responsibleAgentId: null, ownershipClaimRequired: true, action: "ownership_released" };
  }
  if (incident.responsibleAgentId === input.targetAgentId) throw new TRPCError({ code: "CONFLICT", message: "O agente indicado já é o responsável atual." });
  return { responsibleAgentId: input.targetAgentId, ownershipClaimRequired: false, action: "ownership_redistributed" };
}
