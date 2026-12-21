# F05/F08/F11 — autorização e isolamento do Inventário
- UTC 2026-12-21 16:44; branch exclusiva `integration/master-30-frentes`.
- Base Central `26b281fef1d1350f2c018d5f87a5f2c965fcf325`; commit funcional `658499b06663cd3023c74dae07e44ae6c3560eb6`; Mobile HEAD `df1ccca637d2d94908c0bc2568c584bd203ae26b` preservado.
- Requisitos AXD-REQ-000004/000005/000006; continuidade do relatório de transporte HTTP. Workflow anterior 50844057101 reconfirmado SUCCESS no SHA df2ba7c (sem reexecução manual).

## Causa e correção
- A rota agregava permissões e todos os vínculos de organização independentemente (sem selecionar empresa ativa). Uma permissão de leitura de outro tenant ou uma atribuição limitada podia autorizar a consulta do catálogo inteiro; quando não havia vínculo, o fallback de ambiente podia fornecer outro tenant.
- `server/assetInventoryRouter.ts` usa requireActiveTenant e assertOrganizationPermission para o escopo integral de leitura. Sem mapeamento seguro e sem tenant ativo, não usa ASSET_INVENTORY_TENANT_ID para conceder acesso.
- O vínculo antes aceitava qualquer código de ocorrência informado pelo cliente com occurrences.view; agora busca o código persistido pelo tenant via `server/tenantOperational.ts`, exige occurrences.edit para operador/admin ou occurrences.assign para despachador/supervisor no escopo da equipe/organização do recurso, aplica assertCanEditIncident (operador próprio em pré-despacho; agente negado) e encaminha a referência canônica.
- Nenhuma conexão com banco do Inventário, migration ou grant aplicado. O catálogo remoto não expõe filtro de equipe/unidade no contrato atual, logo os grants mais estreitos não habilitam pesquisa/detalhe tenant-wide.

## Evidências
- Node 24.24.0, probe isolado com código real da rota e autorização de edição, módulos sintéticos para fronteiras tRPC/Zod, contexto RBAC, SQL e cliente REST: base 2/10 PASS; correção 10/10 PASS. Falhas na base: fallback sem tenant, grant cruzado, grant estreito, ocorrência de outro tenant, ator somente leitura, operador não proprietário, supervisor com equipe incompatível, referência sem normalização; casos positivos e negativa agente preservados. É uma reprodução do fluxo de orquestração, não uma homologação de banco/provedor real.
- Parse TypeScript por stripTypeScriptTypes/SourceTextModule: 3/3 arquivos alterados PASS (não substitui typecheck).
- `server/assetInventoryRouter.test.ts`: 8 regressões Vitest com mocks das portas de autorização, banco e Inventário, incluindo negativas sem chamadas ao serviço.
- Commit e HEAD verificados por releitura do GitHub.
- CI push automático [Qualidade 50849418018](https://github.com/jeffaxe81/dispatch/actions/runs/50849418018) e [R004 50849417917](https://github.com/jeffaxe81/dispatch/actions/runs/50849417917), ainda IN_PROGRESS/QUEUED na coleta; diagnóstico runner PASS. A alteração em tenantOperational ativou R004; nenhuma reexecução manual dos aprovados.

## Limites e próxima ação
- Confirmar typecheck, testes Vitest, build/Docker e R004 no novo SHA. O SQL novo ainda não foi exercitado contra MySQL real por teste específico; o provedor institucional não foi consultado. A regra local é verificada antes da requisição remota, não há transação distribuída com o Inventário nem garantia de revogação concorrente após início do POST. O mapeamento de tenant externo distinto do ID da organização precisa ser explicitamente autorizado e homologado antes do uso externo.
- Gates externos e produção NO_GO. Main/Mobile/produção sem alterações.
