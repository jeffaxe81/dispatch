import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  HOMOLOGATION_MAX_VALIDITY_MS,
  HOMOLOGATION_PROFILES,
  HOMOLOGATION_ROUTE_PERMISSIONS,
  isBlockedAdminForHomologation,
  isReservedHomologationCode,
  validateHomologationRoleAssignment,
} from "../shared/homologationProfiles";
import {
  findUnmappedPermissions,
  LEAST_PRIVILEGE_BY_CODE,
  LEAST_PRIVILEGE_MATRIX,
} from "../shared/leastPrivilegeMatrix";
import { buildRbacGrantAuditPayload, buildRbacRevocationAuditPayload } from "./rbacGrantAudit";
import { assertRoleReactivationAllowed } from "./roleReactivationGuard";
import { parseTenantHeader } from "./tenantOperational";

const root = path.resolve(import.meta.dirname, "..");

describe("Lote 3 — Refinamentos P1 (#259): R005–R008, R010 e R015–R018", () => {
  describe("R005 — Matriz de menor privilégio por recurso", () => {
    it("mapeia 100% das permissões concedidas pelos perfis de homologação e rotas protegidas", () => {
      const profileCodes = HOMOLOGATION_PROFILES.flatMap(profile => profile.permissionCodes);
      const routeCodes = Object.values(HOMOLOGATION_ROUTE_PERMISSIONS).filter(
        (code): code is NonNullable<typeof code> => code !== null,
      );
      expect(findUnmappedPermissions([...profileCodes, ...routeCodes])).toEqual([]);
      for (const entry of LEAST_PRIVILEGE_MATRIX) {
        expect(entry.code).toBe(`${entry.resource}.${entry.action}`);
        expect(entry.endpoints.length).toBeGreaterThan(0);
        expect(entry.summary.length).toBeGreaterThan(15);
      }
      expect(LEAST_PRIVILEGE_BY_CODE.size).toBe(LEAST_PRIVILEGE_MATRIX.length);
    });

    it("detecta códigos de permissão não documentados na matriz", () => {
      expect(findUnmappedPermissions(["occurrences.view", "unknown.escape"])).toEqual(["unknown.escape"]);
    });
  });

  describe("R006 — Validade máxima de 14 dias para perfis QA", () => {
    const now = new Date("2026-12-31T12:00:00.000Z");

    it("aceita exatamente 14 dias no ambiente de homologação isolado", () => {
      const exact14Days = new Date(now.getTime() + HOMOLOGATION_MAX_VALIDITY_MS);
      expect(
        validateHomologationRoleAssignment(
          {
            code: "homolog_observador",
            stage: "homologation",
            enabled: "true",
            userIsBaseAdmin: false,
            organizationId: 10,
            expiresAt: exact14Days,
          },
          now,
        ),
      ).toBe(true);
    });

    it("rejeita 14 dias + 1 ms na concessão e na reativação", () => {
      const overLimit = new Date(now.getTime() + HOMOLOGATION_MAX_VALIDITY_MS + 1);
      expect(
        validateHomologationRoleAssignment(
          {
            code: "homolog_observador",
            stage: "homologation",
            enabled: "true",
            userIsBaseAdmin: false,
            organizationId: 10,
            expiresAt: overLimit,
          },
          now,
        ),
      ).toBe(false);

      expect(() =>
        assertRoleReactivationAllowed(
          {
            activate: true,
            roleCode: "homolog_observador",
            roleActive: true,
            defaultScope: "organizacao",
            organizationId: 10,
            organizationalUnitId: null,
            teamId: null,
            expiresAt: overLimit,
            userIsBaseAdmin: false,
            stage: "homologation",
            qaEnabled: "true",
          },
          now,
        ),
      ).toThrow(/Reativação QA não permitida/);
    });
  });

  describe("R007 — Administradores impedidos de receber perfis QA", () => {
    it("bloqueia admin de base, owner, administrador operacional e portador dinâmico de super_administrador/administrador", () => {
      expect(
        isBlockedAdminForHomologation({
          role: "admin",
          openId: "u-1",
          ownerOpenId: "owner-1",
          operationalRole: "operador",
        }),
      ).toBe(true);
      expect(
        isBlockedAdminForHomologation({
          role: "user",
          openId: "owner-1",
          ownerOpenId: "owner-1",
          operationalRole: "operador",
        }),
      ).toBe(true);
      expect(
        isBlockedAdminForHomologation({
          role: "user",
          openId: "u-2",
          ownerOpenId: "owner-1",
          operationalRole: "administrador",
        }),
      ).toBe(true);
      expect(
        isBlockedAdminForHomologation({
          role: "user",
          openId: "u-3",
          ownerOpenId: "owner-1",
          operationalRole: "operador",
          activeRoleCodes: ["super_administrador"],
        }),
      ).toBe(true);
      expect(
        isBlockedAdminForHomologation({
          role: "user",
          openId: "u-4",
          ownerOpenId: "owner-1",
          operationalRole: "operador",
          activeRoleCodes: ["ADMINISTRADOR"],
        }),
      ).toBe(true);
      expect(
        isBlockedAdminForHomologation({
          role: "user",
          openId: "u-5",
          ownerOpenId: "owner-1",
          operationalRole: "operador",
          activeRoleCodes: ["operador_regional"],
        }),
      ).toBe(false);
    });

    it("mantém a trava aplicada na concessão e na reativação em dbLegacy.ts", () => {
      const dbLegacy = fs.readFileSync(path.join(root, "server/dbLegacy.ts"), "utf8");
      const matches = dbLegacy.match(/isBlockedAdminForHomologation\(/g) ?? [];
      expect(matches.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("R008 — Prefixo reservado homolog_ protegido contra usurpação", () => {
    it("bloqueia variantes com maiúsculas ou espaços em papéis e permissões", () => {
      expect(isReservedHomologationCode("homolog_custom")).toBe(true);
      expect(isReservedHomologationCode("HOMOLOG_ADMIN")).toBe(true);
      expect(isReservedHomologationCode("  Homolog_Executor  ")).toBe(true);
      expect(isReservedHomologationCode("operador_custom")).toBe(false);
      expect(isReservedHomologationCode(null)).toBe(false);

      const dbLegacy = fs.readFileSync(path.join(root, "server/dbLegacy.ts"), "utf8");
      expect(dbLegacy).toContain("permissões com prefixo homolog_ não podem ser criadas manualmente");
      expect(dbLegacy).toContain("const normalizedCode = input.code.trim().toLowerCase()");
    });
  });

  describe("R010 — Auditoria estruturada de concessões e revogações RBAC", () => {
    it("registra ator, alvo, papel, organização, expiração e revogação sem credenciais", () => {
      const revokedAt = new Date("2026-12-31T15:00:00.000Z");
      const expiresAt = new Date("2027-01-10T15:00:00.000Z");

      const grant = buildRbacGrantAuditPayload({
        actorUserId: 1,
        targetUserId: 42,
        roleId: 9,
        roleCode: "operador_central",
        organizationId: 7,
        organizationalUnitId: 3,
        teamId: null,
        expiresAt,
        replacedAssignmentIds: [101],
        replacedRoleIds: [4],
        sessionsRevokedAt: revokedAt,
      });

      expect(grant.afterData).toEqual({
        actorUserId: 1,
        userId: 42,
        targetUserId: 42,
        roleId: 9,
        roleCode: "operador_central",
        organizationId: 7,
        organizationalUnitId: 3,
        teamId: null,
        expiresAt: expiresAt.toISOString(),
        sessionsRevoked: true,
        sessionsRevokedAt: revokedAt.toISOString(),
        singleActiveProfile: true,
      });
      expect(JSON.stringify(grant)).not.toMatch(/password|secret|token|cookie/i);

      const revocation = buildRbacRevocationAuditPayload({
        actorUserId: 1,
        targetUserId: 42,
        assignmentId: 205,
        roleId: 9,
        roleCode: "homolog_observador",
        organizationId: 7,
        organizationalUnitId: null,
        teamId: null,
        expiresAt,
        previousActive: true,
        nextActive: false,
        replacedAssignmentIds: [],
        sessionsRevokedAt: revokedAt,
      });

      expect(revocation.afterData.actorUserId).toBe(1);
      expect(revocation.afterData.targetUserId).toBe(42);
      expect(revocation.afterData.roleId).toBe(9);
      expect(revocation.afterData.roleCode).toBe("homolog_observador");
      expect(revocation.afterData.organizationId).toBe(7);
      expect(revocation.afterData.expiresAt).toBe(expiresAt.toISOString());
      expect(revocation.afterData.active).toBe(false);
      expect(revocation.afterData.revokedAt).toBe(revokedAt.toISOString());
      expect(revocation.afterData.sessionsRevoked).toBe(true);
    });
  });

  describe("R015–R018 — Coerência multi-tenant em seleção, equipes, viaturas e exportações", () => {
    it("recusa cabeçalhos x-organization-id ausentes/duplicados/inválidos e exige seleção explícita (R015)", () => {
      expect(parseTenantHeader({ headers: {} })).toBeNull();
      expect(parseTenantHeader({ headers: { "x-organization-id": "12" } })).toBe(12);
      expect(() => parseTenantHeader({ headers: { "x-organization-id": ["12", "13"] } })).toThrow(/duplicado/);
      expect(() => parseTenantHeader({ headers: { "x-organization-id": "0" } })).toThrow(/inválido/);
      expect(() => parseTenantHeader({ headers: { "x-organization-id": "012" } })).toThrow(/inválido/);
      expect(() => parseTenantHeader({ headers: { "x-organization-id": "-5" } })).toThrow(/inválido/);
    });

    it("mantém coerência de tenant em veículos, equipes e exportações no roteador operacional (R016/R017/R018)", () => {
      const routerSource = fs.readFileSync(path.join(root, "server/tenantAwareAppRouter.ts"), "utf8");
      const accessSource = fs.readFileSync(path.join(root, "server/accessControl.ts"), "utf8");
      const tenantSource = fs.readFileSync(path.join(root, "server/tenantOperational.ts"), "utf8");

      // R015 + R018: resolveAuthorizedTeamFilter receives activeOrganizationId and forwards it to assertTeamScope.
      expect(accessSource).toContain("activeOrganizationId?: number | null");
      expect(routerSource).toContain('resolveAuthorizedTeamFilter(ctx.user, input.teamId, "reports.view", tenantId)');
      expect(routerSource).toContain('resolveAuthorizedTeamFilter(ctx.user, input.teamId, "reports.export", tenantId)');
      expect(routerSource).toContain("auditOperationalReportExport({ actorUserId: ctx.user.id, format: input.format, tenantId, report })");

      // R016 + R017: vehicles.create validates input.teamId against tenantId and team scope; vehicles.list joins vehicleTenantScopes.
      expect(routerSource).toContain("await assertTeamTenant(tenantId, input.teamId)");
      expect(routerSource).toContain('await assertTeamScope(ctx.user, input.teamId, "vehicles.manage", tenantId)');
      expect(routerSource).toContain("await assertVehicleTenant(tenantId, input.vehicleId)");
      expect(tenantSource).toContain(".innerJoin(vehicleTenantScopes, eq(vehicleTenantScopes.vehicleId, vehicles.id))");
    });
  });
});
