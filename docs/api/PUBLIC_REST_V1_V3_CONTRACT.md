# AXE Dispatch — Contrato da API REST Pública (Trilhas V1 / V2 / V3)

> **Estado:** Opt-in / **GLOBAL NO_GO** produtivo.
> Nenhuma rota da API REST pública é habilitada automaticamente.
> - Trilha V1 (leitura): exige `AXE_PUBLIC_REST_V1_ENABLED=true` (padrão `false`, bloqueada em produção via `validateRuntimeEnv`).
> - Trilha V2 (mutações idempotentes): exige `AXE_PUBLIC_REST_V1_ENABLED=true` **e** `AXE_PUBLIC_REST_V2_MUTATIONS_ENABLED=true` (ambas padrão `false`, bloqueadas em produção).

## 1. Autenticação e Escopos (`R072`)

A API REST pública utiliza credenciais próprias em `Authorization: Bearer <token>` (emissor `axe-dispatch-public-rest`, audiência `axe-dispatch-public-v1`) com escopos explícitos e revogação por `jti`, separadas do roteador interno `/api/trpc`:

| Escopo | Endpoints |
|---|---|
| `openapi.read` | `GET /api/v1/openapi.json` |
| `incidents.read` | `GET /api/v1/incidents`, `GET /api/v1/incidents/:incidentId` |
| `field.read` | `GET /api/v1/field/assignments` |
| `field.transition` | `POST /api/v1/field/assignments/:incidentId/actions` (somente com V2 habilitada) |

Nunca inclua credenciais reais em exemplos, logs ou URLs. Origens cross-site sem gateway CORS homologado recebem `403 PUBLIC_REST_CROSS_ORIGIN_DENIED`.

## 2. Isolamento Multi-Tenant e Paginação

- Cabeçalho `x-organization-id`: inteiro positivo canônico (`^[1-9][0-9]*$`) obrigatório para contas multi-organização; para tokens Bearer escopados, o `tenantId` do token prevalece (nunca confiar em `organizationId`/`teamId` arbitrário enviado pelo cliente).
- Paginação limitada: `page >= 1`, `pageSize` entre `1` e `100` (ou `1..50` em `/api/v1/field/assignments`).
- Toda resposta de consulta inclui `apiVersion: "v1"`, `snapshotVersion` (hash determinístico do recorte/revisões) e `Cache-Control: no-store`.

## 3. Taxonomia de Erros

| HTTP | Código | Significado |
|---|---|---|
| `400` | `BAD_REQUEST` | Tenant não selecionado ou cabeçalho `x-organization-id` malformado |
| `401` | `UNAUTHORIZED` | Credencial ausente, expirada ou revogada |
| `403` | `FORBIDDEN` / `PUBLIC_REST_CROSS_ORIGIN_DENIED` | Escopo insuficiente, tenant/equipe não autorizados ou origem cross-site |
| `404` | `PUBLIC_REST_V1_DISABLED` / `NOT_FOUND` | API desabilitada no ambiente ou recurso inexistente no tenant |
| `405` | `METHOD_NOT_ALLOWED` | Método não permitido na trilha ativa (`Allow: GET` quando V2 desligada) |
| `409` | `CONFLICT` / `IDEMPOTENCY_KEY_CONFLICT` | Divergência de `expectedRevision`/`expectedStatus` ou reuso de `Idempotency-Key` com payload diferente |
| `422` | `INVALID_QUERY` / `INVALID_TRANSITION` | Parâmetros inválidos ou transição proibida pela matriz de estados |
| `429` | `PUBLIC_REST_RATE_LIMITED` | Limite de taxa excedido (respeitar cabeçalho `Retry-After`) |

## 4. Trilha V2 — Mutações Idempotentes (`POST /api/v1/field/assignments/:incidentId/actions`)

Requer:
- Cabeçalho `Idempotency-Key`: `16..128` caracteres (`^[A-Za-z0-9._:-]+$`).
- Corpo JSON estrito: `{ expectedStatus, expectedRevision, nextStatus, note }` (`note` com `3..1000` caracteres).

Regras de reconciliação (nunca replay cego de timeout):
1. Reenvio com o mesmo `Idempotency-Key` **e** payload idêntico retorna o recibo reconciliado (`replayed: true`) sem duplicar mutação.
2. Reenvio com o mesmo `Idempotency-Key` **e** payload diferente falha fechado com `409 IDEMPOTENCY_KEY_CONFLICT`.
3. Divergência de revisão ou situação atual retorna `409 CONFLICT` para o cliente recarregar o estado antes de tentar novamente.

## 5. Trilha V3 — Webhooks Assinados (HMAC-SHA256) e Antirreplay (`R076` / `R077`)

- Cabeçalhos obrigatórios: `X-AXE-Timestamp` (epoch em segundos), `X-AXE-Delivery-Id` (`16..128` chars) e `X-AXE-Signature` (`v1=<hmac-sha256-hex>`).
- Mensagem canônica assinada: `<timestamp>.<deliveryId>.<rawBody>`.
- Validação em tempo constante (`timingSafeEqual`), janela máxima padrão de `300s` e deduplicação por `deliveryId`.
- Retentativas controladas com backoff exponencial limitado (`computeControlledRetryDelayMs`) e logs sanitizados sem segredos ou PII (`sanitizeWebhookDeliveryLog`).

## 6. Versionamento e Depreciação (`R073`)

- O contrato OpenAPI 3.1.0 é versionado em `server/publicRestV1OpenApi.ts` e protegido pelo gate `assertOpenApiV1BackwardCompatible`.
- Remoção de paths, métodos, campos obrigatórios de resposta ou quebra de `x-api-version` falha automaticamente nos testes de contrato antes do merge.
