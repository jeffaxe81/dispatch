import { z } from "zod";
import { INCIDENT_PRIORITIES, INCIDENT_STATUSES } from "../shared/operations";

/**
 * Intervalo de abertura: [openedFrom, openedBefore).
 * Limites validados antes de consultar, contar e paginar registros.
 */
/** Guard deep SQL OFFSET until cursor-based pagination is available. */
export const MAX_INCIDENT_PAGE = 100_000;

export const incidentListInputSchema = z.object({
  page: z.number().int().min(1).max(MAX_INCIDENT_PAGE).default(1),
  pageSize: z.number().int().min(1).max(100).default(25),
  // Absent: unchanged legacy OFFSET. Null: start a frozen lab window.
  // Signed string: continue that exact window.
  cursor: z.string().min(1).max(160).nullable().optional(),
  search: z.string().trim().max(120).optional(),
  status: z.enum(INCIDENT_STATUSES).optional(),
  priority: z.enum(INCIDENT_PRIORITIES).optional(),
  sortOrder: z.enum(["priority", "oldest", "newest", "stage-oldest"]).optional(),
  teamId: z.number().int().positive().optional(),
  openedFrom: z.coerce.date().optional(),
  openedBefore: z.coerce.date().optional(),
}).refine(
  input => !input.openedFrom || !input.openedBefore || input.openedFrom < input.openedBefore,
  { path: ["openedBefore"], message: "O fim do período deve ser posterior ao início." },
).refine(
  input=>input.cursor===undefined||(input.page===1&&
    (input.sortOrder===undefined||input.sortOrder==="newest"||input.sortOrder==="oldest")),
  {path:["cursor"],message:"Cursor requer página 1 e ordem de abertura."},
);
