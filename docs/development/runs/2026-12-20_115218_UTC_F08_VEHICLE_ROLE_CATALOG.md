# F08/F09 — autorização transacional no cadastro de veículos e catálogo RBAC

- UTC: 2026-12-20T11:52:18.917Z
- Branch exclusiva: `integration/master-30-frentes`
- SHA inicial: `8927aeb38b9479052d0cef7888c5c221aaff5b53`
- SHA funcional publicado e confirmado: `742ca09f249d927bc6052fbb57d73e0f4f9bfdf5`
- Mobile sem alterações neste lote. Main e produção preservadas; sem deploy, force push ou rerun manual de homologação aprovada.

## Falhas comprovadas e correções

1. createVehicle verificava vehicles.manage apenas nos roteadores, antes do writer; o writer validava tenant/equipe quando tenant explícito, mas não sessão, grant, escopo, equipe ativa e unidade. Agora ambos os roteadores fornecem sessão e snapshot; writer bloqueia ator, sessão e grants, preserva SELECT FOR SHARE da equipe e valida o alvo corrente/expiração antes do insert. Tenant explícito tem precedência; para rota legado sem tenant explícito, equipe com organização gera o vínculo vehicle_tenant_scopes a partir da equipe bloqueada. A listagem tenant utiliza esse vínculo; evita veículo associado à equipe mas invisível no tenant. Criação sem equipe e sem tenant permanece disponível para grant global/legado autorizado. Insert, vínculo e auditoria são atômicos.
2. createAccessRole e createAccessPermission exigiam Super Administrador e roles.create no roteador, sem revalidação transacional no catálogo global. Novo guard obrigatório bloqueia ator/sessão, verifica grant atual e condição de Super Administrador sob locks, revalida expiração antes da gravação; sem ampliar permissões. Teste de sessões MySQL usa administrador sintético autenticado separado, sem mudar o papel do agente original.
3. Regressões R004 positivas/negativas: veículo em tenant e legado com vínculo, tenant incompatível, grant de equipe que não autoriza veículo sem equipe ou de outra equipe, equipe e unidade inativas, sessão revogada e grant removido; catálogo com administrador autorizado, sessão revogada e demissão administrativa depois do snapshot. Negações deixam cadastro e auditoria inalterados; regressão anterior de rollback e transferência concorrente preservada.

## Evidências

| Validação | Resultado |
|---|---|
| [Qualidade anterior 50620174962](https://github.com/jeffaxe81/dispatch/actions/runs/50620174962) | PASS 4.840/4.840, 434/434 suítes, TypeScript, segurança, build e Docker; não reexecutada |
| Sintaxe dos seis TS alterados | PASS, Node 24 stripTypeScriptTypes + node --check |
| [R004 50621225794/job 156199115724](https://github.com/jeffaxe81/dispatch/actions/runs/50621225794/job/156199115724) | PASS 27/27 MySQL 8.4.13 real; duas novas regressões PASS, rollback e transferência concorrente preservados |
| [Sessões 50621225862/job 156199116454](https://github.com/jeffaxe81/dispatch/actions/runs/50621225862/job/156199116454) | PASS; logs de revogação concorrente, RBAC, falha de armazenamento, rollback, recuperação e isolamento |
| [Qualidade 50621225829](https://github.com/jeffaxe81/dispatch/actions/runs/50621225829) | TypeScript, segurança, testes locais, build, diagnóstico runner e imagem de recuperação PASS; empacotamento Docker PENDING na coleta |
| Android API 34/35/36 | Não reexecutado: homologação anterior preservada, sem mudança Mobile |

R004 confirmou AXD_LOST_ACK_NO_REPLAY_PASS, AXD_CLOSURE_FORM_PASS, AXD_FIELD_UI_CYCLE_PASS. Workflows do novo SHA por push automático; nenhum rerun de SHA aprovado.

## Handoff

Confirmar conclusão do workflow 50621225829. Revisar `administration.updateUser` / `updateOperationalUser` incluindo delegação, alteração de privilégio administrativo e revalidação de sessão/grant; corrigir somente lacunas comprovadas, sem ampliar escopo. Dispositivo físico, login institucional (manter laboratório) e gates externos continuam pendentes. Produção NO-GO.
