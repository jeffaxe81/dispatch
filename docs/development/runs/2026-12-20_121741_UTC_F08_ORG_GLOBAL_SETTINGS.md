# F08/F09 — organizações, unidades e configurações globais

Coleta UTC: 2026-12-20T12:17:41.774Z. Repositório jeffaxe81/dispatch; branch `integration/master-30-frentes`. Commit funcional `5913ad615272f0f9f16f04853725ae7819f49cef`; correção de teste `03e42b5a4f0c326dba1911e5454967e3716d3ce4`. Sem alterações em main, deploy, force push ou homologação manual repetida.

## Falhas comprovadas e correções

- Rotas de organização/unidade autorizavam antes da transação; agora lock de sessão, ator e grants correntes de system.configure, exigindo grant global para criar organização e grant integral da organização ao editar a hierarquia (não grant de unidade/equipe).
- Unidade podia aceitar pai inexistente/de outra empresa/inativo e concorrência podia criar ciclo; atualização e criação serializadas por lock da organização, mapa de unidades correntes bloqueado e ancestralidade verificada; unicidade de código por organização conforme schema.
- Inicialização anterior verificava existência fora da transação; verificação sob repeatable read e lock do intervalo; regressão comprova recusa de nova inicialização após existência, não corrida entre duas primeiras inicializações.
- Configuração geral do mapa, reset e instalação QA revalidam Super Administrador e sessão na transação; reset/QA aceitam chamadas internas legadas de fixture/bootstrap, rotas HTTP fornecem contexto obrigatório; nenhuma execução destrutiva produtiva. Teste de reset validou negações sem mutação, não executou reset destrutivo. Instalação QA permanece condicionada a ambiente isolado, sem novo teste positivo nesta R004.

## Evidências remotas

| Workflow | SHA/resultado |
|---|---|
| [50622381264](https://github.com/jeffaxe81/dispatch/actions/runs/50622381264) | Anterior PASS 4.840/4.840, 434/434 suítes, Docker |
| [50623475794](https://github.com/jeffaxe81/dispatch/actions/runs/50623475794) | Funcional PASS 30/30 em MySQL 8.4.13; AXD_LOST_ACK_NO_REPLAY_PASS, AXD_CLOSURE_FORM_PASS, AXD_FIELD_UI_CYCLE_PASS |
| [50623475770](https://github.com/jeffaxe81/dispatch/actions/runs/50623475770) | Funcional PASS: sessões, recuperação, rollback, revogação |
| [50623475785](https://github.com/jeffaxe81/dispatch/actions/runs/50623475785) | Funcional: segurança/TypeScript PASS; testes locais FAIL 4.840 PASS + 1 FAIL, 433/434 suítes; solutionReset.test.ts esperava session sem kind. |
| [50623955648](https://github.com/jeffaxe81/dispatch/actions/runs/50623955648) | Commit corretivo apenas de teste, qualidade em andamento na coleta. |

O erro de teste foi corrigido com assert exato de session.kind, userId, jti, expiresAt e expectedActor. Não houve redução da proteção nem nova alteração funcional. Etapas observadas do workflow corretivo:
- Homologação isolada da imagem de recuperação: in_progress; Set up job: success; Obter candidato exato: success; Compilar e verificar recuperação sem serviços externos: in_progress; Post Obter candidato exato: pending
- Diagnóstico do runner de integração: success; Set up job: success; Confirmar inicialização sem checkout ou dependências: success; Complete job: success
- Instalação, testes e build: in_progress; Set up job: success; Obter código: success; Preparar Node.js: success; Habilitar Corepack: success; Instalar dependências congeladas: success; Verificar integridade dos manifestos: success; Verificar segurança: success; Verificar TypeScript: success; Executar testes locais: in_progress; Verificar pendências de homologação (somente leitura): pending; Auditar evidências por fase — desenvolvimento somente: pending; Testar proteção offline da homologação externa: pending; Gerar build: pending; Validar empacotamento Docker: pending; Post Preparar Node.js: pending; Post Obter código: pending
- Gerar proposta de dependências R7: skipped

## Pendências

Confirmar conclusão do workflow corretivo antes de declarar qualidade PASS. Investigar somente novas falhas comprovadas nas operações administrativas (foto/perfil, integrações e configuração de workflows), sem repetir os testes Android aprovados. Login Android institucional externo pendente de cadastro oficial, manter laboratório. Sem autorização de produção (NO-GO).
