# F08/F09 — Proteção administrativa de foto de perfil e catálogo de integrações

UTC 2026-12-20T12:34:31.980Z. Repositório jeffaxe81/dispatch, branch `integration/master-30-frentes`, inicial `671d5f133d1a8dd9368b3d10132c4576730c4437`, funcional `13e0113cb7816cd282650706136995d46cc3d2a5`. Nenhum merge, deploy, force push ou reexecução manual de homologação aprovada.

## Falhas comprovadas pelo código e decisões

- Foto: upload executava storagePut antes de validar existência do usuário-alvo e sem autorização de escrita dentro da transação. Agora locks de ator/usuário-alvo, sessão e privilégios globais, check antes de qualquer I/O e após retorno, timeout de 15s propagado às duas requisições de storage. A referência e auditoria são atômicas no MySQL. Segue política Super Administrador + users.edit de updateUserProfileAccess; perfil inativo pode ser administrado por ator válido. Sem upload externo real em R004.
- Integrações: permissões verificadas somente no roteador, sem vínculo autenticado no writer. Catálogo é global no schema, portanto grant de organização/unidade/equipe não autoriza mutação global. Revalidação sob locks para create/update/delete de conexões, ativação da referência ALRT de homologação, create/delete de webhook e credencial placeholder, importação OpenAPI, geração de conector e teste simulado. A geração exige apidocs.test e integrations.manage. Leituras de alvos são bloqueantes e atuais; geração concorrente de operação serializa antes de verificar generatedConnectionId; não habilita delivery externo.
- O teste positivo foi executado com storage simulado; no MySQL real provadas as negativas, usuário inexistente e sessão revogada antes de storage. Se um upload externo for concluído mas o commit falhar, pode sobrar objeto privado sem referência; o proxy não deve autorizar objeto sem vínculo. Limpeza/reconciliação de fotos permanece PENDING; não introduzimos API de exclusão remota não comprovada.

## Evidências

| Workflow | Resultado |
|---|---|
| [50623955648](https://github.com/jeffaxe81/dispatch/actions/runs/50623955648) | Anterior PASS 4.841/4.841, 434 suítes, Docker PASS |
| [50625354488](https://github.com/jeffaxe81/dispatch/actions/runs/50625354488) | PASS 31/31 MySQL 8.4.13, job 156211973396; novo teste de catálogo global PASS: dois atores e conexões concorrentes, negações sem alterações e auditoria, revogação. Marcadores AXD_LOST_ACK_NO_REPLAY_PASS, AXD_CLOSURE_FORM_PASS, AXD_FIELD_UI_CYCLE_PASS. |
| [50625354521](https://github.com/jeffaxe81/dispatch/actions/runs/50625354521) | PASS sessões, revogação, replay, recuperação, rollback e proteção de evidências; job 156211974025 |
| [50625354515](https://github.com/jeffaxe81/dispatch/actions/runs/50625354515) | segurança, TypeScript, testes locais, build, runner e imagem de recuperação PASS; Docker in_progress; job 156211974449 |

Sintaxe: cinco arquivos TS transformados por Node 24 e node --check PASS. Regressão funcional: server/r004SessionRevocation.integration.test.ts. Testes sintéticos: server/profilePhoto.test.ts. Nenhuma chamada produtiva ou aprovação ALRT foi executada. Nenhum Android reexecutado.

## Pendências

Pré-aprovação ALRT ainda tem apenas assertIntegrationApprovalAdministrator no roteador; writer approveAlrtProductionReadiness não recebe sessão. Definir proteção global transacional sem ampliar privilégios; não executar aprovação externa. Revisar escopo de leitores globais do catálogo e escritores de workflows/confirmExternalIncidentReview. Login institucional não cadastrado, manter laboratório. Produção NO-GO.
