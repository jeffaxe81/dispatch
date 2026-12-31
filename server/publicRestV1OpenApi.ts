/**
 * Issue #254 — Especificação OpenAPI 3.1.0 versionada da API REST pública v1
 * (somente leitura, opt-in via AXE_PUBLIC_REST_V1_ENABLED=true, sem ativação automática).
 */
export const PUBLIC_REST_V1_API_VERSION = "v1" as const;
export const PUBLIC_REST_V1_SPEC_VERSION = "1.0.0-draft" as const;

export function buildPublicRestV1OpenApiDocument(options?: {
  serverUrl?: string;
  includeV2Mutations?: boolean;
}) {
  const serverUrl = options?.serverUrl ?? "https://api.example.invalid";
  const includeV2Mutations = Boolean(options?.includeV2Mutations);
  const paths: Record<string, unknown> = {
      "/api/v1/openapi.json": {
        get: {
          operationId: "getPublicRestV1OpenApi",
          tags: ["Contrato"],
          summary: "Obter especificação OpenAPI 3.1.0 versionada da API REST v1",
          responses: {
            "200": { description: "Documento OpenAPI 3.1.0 versionado (sem segredos)" },
            "401": { description: "Sessão ausente, expirada ou revogada" },
            "403": { description: "Escopo insuficiente ou origem cross-site recusada" },
            "404": { description: "API REST pública v1 desabilitada neste ambiente" },
            "429": { description: "Limite temporário de requisições excedido" },
          },
        },
      },
      "/api/v1/incidents": {
        get: {
          operationId: "listTenantIncidentsV1",
          tags: ["Ocorrencias"],
          summary: "Listar ocorrências autorizadas no tenant ativo com paginação e versão de snapshot",
          parameters: [
            { name: "x-organization-id", in: "header", required: false, schema: { type: "string", pattern: "^[1-9][0-9]*$" } },
            { name: "page", in: "query", required: false, schema: { type: "integer", minimum: 1, default: 1 } },
            { name: "pageSize", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
            { name: "status", in: "query", required: false, schema: { type: "string" } },
            { name: "priority", in: "query", required: false, schema: { type: "string", enum: ["baixa", "media", "alta", "critica"] } },
            { name: "teamId", in: "query", required: false, schema: { type: "integer", minimum: 1 } },
          ],
          responses: {
            "200": {
              description: "Página de ocorrências autorizadas no tenant com versão de snapshot",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["apiVersion", "snapshotVersion", "generatedAt", "tenantId", "pagination", "items"],
                    properties: {
                      apiVersion: { type: "string", const: "v1" },
                      snapshotVersion: { type: "string" },
                      generatedAt: { type: "string", format: "date-time" },
                      tenantId: { type: "integer", minimum: 1 },
                      pagination: { $ref: "#/components/schemas/Pagination" },
                      items: { type: "array", items: { $ref: "#/components/schemas/IncidentSummary" } },
                    },
                  },
                },
              },
            },
            "400": { description: "Empresa ativa não selecionada ou cabeçalho x-organization-id inválido" },
            "401": { description: "Sessão inválida ou revogada" },
            "403": { description: "Tenant, equipe ou permissão não autorizada" },
            "404": { description: "API REST pública v1 desabilitada" },
            "422": { description: "Parâmetros de consulta inválidos" },
            "429": { description: "Limite temporário de requisições excedido" },
          },
        },
      },
      "/api/v1/incidents/{incidentId}": {
        get: {
          operationId: "getTenantIncidentByIdV1",
          tags: ["Ocorrencias"],
          summary: "Consultar detalhes sanitizados de uma ocorrência no tenant autorizado",
          parameters: [
            { name: "incidentId", in: "path", required: true, schema: { type: "integer", minimum: 1 } },
            { name: "x-organization-id", in: "header", required: false, schema: { type: "string", pattern: "^[1-9][0-9]*$" } },
          ],
          responses: {
            "200": {
              description: "Ocorrência autorizada com versão de snapshot",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["apiVersion", "snapshotVersion", "generatedAt", "tenantId", "item"],
                    properties: {
                      apiVersion: { type: "string", const: "v1" },
                      snapshotVersion: { type: "string" },
                      generatedAt: { type: "string", format: "date-time" },
                      tenantId: { type: "integer", minimum: 1 },
                      item: { $ref: "#/components/schemas/IncidentSummary" },
                    },
                  },
                },
              },
            },
            "400": { description: "Tenant ativo obrigatório para usuário multi-organização" },
            "401": { description: "Sessão inválida ou revogada" },
            "403": { description: "Sem permissão ou fora do escopo da equipe/tenant" },
            "404": { description: "Ocorrência não encontrada no tenant ou API desabilitada" },
            "422": { description: "Identificador de ocorrência inválido" },
            "429": { description: "Limite temporário de requisições excedido" },
          },
        },
      },
      "/api/v1/field/assignments": {
        get: {
          operationId: "listAuthorizedFieldAssignmentsV1",
          tags: ["Campo"],
          summary: "Listar somente despachos autorizados ao agente e equipe autenticados",
          parameters: [
            { name: "cursor", in: "query", required: false, schema: { type: "string", maxLength: 256 } },
            { name: "pageSize", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 50, default: 25 } },
          ],
          responses: {
            "200": {
              description: "Página de atribuições de campo autorizadas com versão de snapshot",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["apiVersion", "snapshotVersion", "nextCursor", "items"],
                    properties: {
                      apiVersion: { type: "string", const: "v1" },
                      snapshotVersion: { type: "string" },
                      nextCursor: { type: ["string", "null"] },
                      items: { type: "array", items: { $ref: "#/components/schemas/FieldAssignment" } },
                    },
                  },
                },
              },
            },
            "401": { description: "Sessão inválida ou revogada" },
            "403": { description: "Escopo insuficiente ou agente sem equipe autorizada" },
            "404": { description: "API REST pública v1 desabilitada" },
            "409": { description: "Cursor expirado ou incompatível com o escopo atual" },
            "422": { description: "Parâmetros inválidos" },
            "429": { description: "Limite temporário de requisições excedido" },
          },
        },
      },
  };

  if (includeV2Mutations) {
    paths["/api/v1/field/assignments/{incidentId}/actions"] = {
      post: {
        operationId: "transitionAuthorizedFieldAssignmentV2",
        tags: ["Campo"],
        summary: "Executar transição auditada e idempotente de ocorrência de campo (V2 opt-in)",
        description:
          "Exige Idempotency-Key (16..128 chars), expectedStatus, expectedRevision, nextStatus e note. " +
          "Reenvios idênticos retornam recibo reconciliado sem replay cego; conflito de payload ou revisão retorna 409.",
        parameters: [
          { name: "incidentId", in: "path", required: true, schema: { type: "integer", minimum: 1 } },
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string", minLength: 16, maxLength: 128, pattern: "^[A-Za-z0-9._:-]+$" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                required: ["expectedStatus", "expectedRevision", "nextStatus", "note"],
                properties: {
                  expectedStatus: { type: "string" },
                  expectedRevision: { type: "integer", minimum: 1 },
                  nextStatus: { type: "string" },
                  note: { type: "string", minLength: 3, maxLength: 1000 },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Transição confirmada ou reconciliada com nova revisão" },
          "401": { description: "Credencial ausente, expirada ou revogada" },
          "403": { description: "Escopo field.transition ou tenant/equipe não autorizado" },
          "404": { description: "API desabilitada ou ocorrência não encontrada no tenant" },
          "405": { description: "Trilha V2 de mutações não habilitada" },
          "409": { description: "Revisão/status divergente ou conflito de Idempotency-Key" },
          "422": { description: "Transição não permitida ou payload inválido" },
          "429": { description: "Limite temporário de requisições excedido" },
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: includeV2Mutations
        ? "AXE Dispatch — API REST Pública v1/v2 (Opt-In)"
        : "AXE Dispatch — API REST Pública v1 (Somente Leitura / Opt-In)",
      version: PUBLIC_REST_V1_SPEC_VERSION,
      description:
        "Contrato REST v1/v2 com autenticação própria escopada, isolamento multi-tenant, paginação, versão de snapshot e idempotência reconciliável. " +
        "Desabilitado por padrão (AXE_PUBLIC_REST_V1_ENABLED !== 'true'); sem ativação automática e em estado GLOBAL NO_GO até homologação independente.",
    },
    "x-api-version": PUBLIC_REST_V1_API_VERSION,
    "x-implementation-status": includeV2Mutations ? "v2-idempotent-mutations-opt-in-no-go" : "v1-readonly-opt-in-no-go",
    "x-auto-activation": false,
    "x-release-status": "NO_GO",
    "x-authorization-policy": "require-authenticated-tenant-and-team-scoped-access",
    servers: [
      {
        url: serverUrl,
        description: "Endereço de exemplo não resolvível — configurar somente em ambiente homologado com TLS e gateway aprovado.",
      },
    ],
    tags: [
      { name: "Contrato", description: "Descoberta versionada da especificação OpenAPI v1" },
      { name: "Ocorrencias", description: "Consulta read-only multi-tenant de ocorrências com paginação e versão de snapshot" },
      { name: "Campo", description: "Consulta e ações de campo mediante autorização e idempotência" },
    ],
    security: [{ BearerAuth: [] }, { SessionCookieAuth: [] }],
    paths,
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description: "Token escopado próprio da API REST pública (emissor axe-dispatch-public-rest; sem segredos embutidos).",
        },
        SessionCookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "app_session_id",
          description: "Sessão local autenticada com revogação persistente por JTI.",
        },
      },
      schemas: {
        Pagination: {
          type: "object",
          additionalProperties: false,
          required: ["page", "pageSize", "total", "hasNextPage"],
          properties: {
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
            total: { type: "integer", minimum: 0 },
            hasNextPage: { type: "boolean" },
          },
        },
        IncidentSummary: {
          type: "object",
          additionalProperties: false,
          required: ["id", "code", "category", "status", "priority", "statusRevision", "teamCode", "createdAt"],
          properties: {
            id: { type: "integer", minimum: 1 },
            code: { type: "string", maxLength: 120 },
            category: { type: "string", maxLength: 160 },
            status: { type: "string" },
            priority: { type: "string", enum: ["baixa", "media", "alta", "critica"] },
            statusRevision: { type: "integer", minimum: 0 },
            teamCode: { type: ["string", "null"] },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        FieldAssignment: {
          type: "object",
          additionalProperties: false,
          required: ["id", "code", "status", "priority", "statusRevision"],
          properties: {
            id: { type: "integer", minimum: 1 },
            code: { type: "string", maxLength: 120 },
            status: { type: "string" },
            priority: { type: "string", enum: ["baixa", "media", "alta", "critica"] },
            statusRevision: { type: "integer", minimum: 0 },
          },
        },
      },
    },
  };
}

/**
 * R073 — Gate determinístico de compatibilidade retroativa do contrato OpenAPI v1.
 * Falha antes do merge se qualquer path, método, esquema ou campo obrigatório for removido
 * ou se a versão principal x-api-version divergir.
 */
export function assertOpenApiV1BackwardCompatible(
  baseline: ReturnType<typeof buildPublicRestV1OpenApiDocument>,
  candidate: Record<string, unknown>,
): void {
  if (candidate.openapi !== baseline.openapi) {
    throw new Error(`Versão OpenAPI incompatível: esperado ${baseline.openapi}, recebido ${String(candidate.openapi)}.`);
  }
  if (candidate["x-api-version"] !== baseline["x-api-version"]) {
    throw new Error(`Quebra de versão principal da API: esperado ${baseline["x-api-version"]}.`);
  }
  const candidatePaths = (candidate.paths ?? {}) as Record<string, Record<string, unknown>>;
  for (const [pathKey, pathItem] of Object.entries(baseline.paths)) {
    const targetPath = candidatePaths[pathKey];
    if (!targetPath || typeof targetPath !== "object") {
      throw new Error(`Quebra de contrato OpenAPI: path removido (${pathKey}).`);
    }
    for (const method of Object.keys(pathItem as Record<string, unknown>)) {
      if (!(method in targetPath)) {
        throw new Error(`Quebra de contrato OpenAPI: método removido (${method.toUpperCase()} ${pathKey}).`);
      }
    }
  }
  const baselineSchemas = baseline.components.schemas as Record<string, { required?: readonly string[] }>;
  const candidateSchemas = ((candidate.components as Record<string, unknown> | undefined)?.schemas ?? {}) as Record<
    string,
    { required?: readonly string[] }
  >;
  for (const [schemaName, schemaDef] of Object.entries(baselineSchemas)) {
    const targetSchema = candidateSchemas[schemaName];
    if (!targetSchema) {
      throw new Error(`Quebra de contrato OpenAPI: schema removido (${schemaName}).`);
    }
    const targetRequired = new Set(targetSchema.required ?? []);
    for (const field of schemaDef.required ?? []) {
      if (!targetRequired.has(field)) {
        throw new Error(`Quebra de contrato OpenAPI: campo obrigatório removido (${schemaName}.${field}).`);
      }
    }
  }
}
