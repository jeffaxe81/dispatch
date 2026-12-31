/**
 * Issue #254 — Especificação OpenAPI 3.1.0 versionada da API REST pública v1
 * (somente leitura, opt-in via AXE_PUBLIC_REST_V1_ENABLED=true, sem ativação automática).
 */
export const PUBLIC_REST_V1_API_VERSION = "v1" as const;
export const PUBLIC_REST_V1_SPEC_VERSION = "1.0.0-draft" as const;

export function buildPublicRestV1OpenApiDocument(options?: { serverUrl?: string }) {
  const serverUrl = options?.serverUrl ?? "https://api.example.invalid";
  return {
    openapi: "3.1.0",
    info: {
      title: "AXE Dispatch — API REST Pública v1 (Somente Leitura / Opt-In)",
      version: PUBLIC_REST_V1_SPEC_VERSION,
      description:
        "Contrato REST v1 read-only com autenticação obrigatória, escopo multi-tenant, paginação e versão de snapshot. " +
        "Desabilitado por padrão (AXE_PUBLIC_REST_V1_ENABLED !== 'true'); sem ativação automática e em estado GLOBAL NO_GO até homologação independente.",
    },
    "x-api-version": PUBLIC_REST_V1_API_VERSION,
    "x-implementation-status": "v1-readonly-opt-in-no-go",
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
      { name: "Campo", description: "Consulta read-only de despachos autorizados ao agente e equipe" },
    ],
    security: [{ BearerAuth: [] }, { SessionCookieAuth: [] }],
    paths: {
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
    },
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description: "Token OIDC/OAuth2 ou credencial emitida por gateway homologado (sem segredos embutidos).",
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
