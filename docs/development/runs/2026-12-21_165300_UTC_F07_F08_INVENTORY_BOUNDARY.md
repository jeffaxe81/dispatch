# F07/F08/F09 — sessão e autorização durante I/O do Inventário
- UTC 2026-12-21 16:53; branch `integration/master-30-frentes`; base Central `1e22e8d811472b67c4b8695f428b68f8f8008d22`; correção `ab50fb3695d38a228aa734b5c1bf15b54d07cda4`.
- Continuidade do requisito AXD-REQ-000004/000005/000006 e relatório de escopo do Inventário. Não repetir homologações antigas manualmente.

## Falhas reproduzidas
O código anterior fazia apenas autorização preliminar. Com portas sintéticas (tRPC, RBAC/SQL e cliente HTTP), a rota retornava busca após revogação durante I/O, enviava GET de localização após revogação no primeiro GET, devolvia detalhe após revogação no segundo GET, encaminhava POST com revogação após lookup, retornava resposta de POST após revogação e prosseguia sem sessão atual. Base 2/8 PASS (dois positivos); alteração 8/8 PASS (seis negativas e dois positivos). Não afirmar que o probe simulou um banco real.

## Alterações
- `server/assetInventoryAuthorization.ts`: transação local curta com locks de ator, sessão, grants vigentes e recursos; exige tenant ativo, escopo de leitura integral, grant de escrita adequado à equipe/empresa, ocorrência persistida, edição permitida e unidades válidas. Revalida expiração ao final.
- `server/assetInventoryRouter.ts`: a mesma fronteira antes do envio e depois de I/O; detalhe revalida entre as consultas; sem retry automático do POST. A transação termina antes de qualquer I/O externo.
- `server/assetInventoryRouter.test.ts`: seis regressões Vitest adicionais; preserva oito existentes. `server/r004SessionRevocation.integration.test.ts`: caso MySQL real para lookup por código/tenant, transferência do scope, transição de estado, retirada de grants e revogação de sessão.
- Node 24 parse TS 4/4 dos arquivos alterados; probe controlado 8/8. CI automático: [Qualidade 50851219478](https://github.com/jeffaxe81/dispatch/actions/runs/50851219478) e [R004 50851219306](https://github.com/jeffaxe81/dispatch/actions/runs/50851219306), inicialmente queued. Não confundir parse com typecheck ou teste SQL.

## Limitação
Locks nunca abrangem chamada HTTP: ainda existe intervalo entre o commit da autorização local e o envio remoto. Revogar durante POST pode ocultar resposta sem desfazer comando já efetivado. Não há transação distribuída; idempotência do provedor continua dependente do seu contrato. Mapeamento e provedor institucionais reais, validação externa e aceite permanecem NO_GO. Main e Mobile não modificadas.

### Homologação final do candidato ab50fb3 — 2026-12-21
- [Qualidade 50851219478/job 156948474723](https://github.com/jeffaxe81/dispatch/actions/runs/50851219478/job/156948474723) SUCCESS integral: 438/438 suítes, 4921/4921 testes; assetInventoryRouter.test.ts 14/14 (seis novas regressões). Segurança, TypeScript, build, Docker, recuperação isolada 156948474949 e runner 156948474142 PASS; R7 opcional skipped.
- [R004 50851219306/job 156948473516](https://github.com/jeffaxe81/dispatch/actions/runs/50851219306/job/156948473516) SUCCESS: 37/37 testes no MySQL 8.4 descartável; log AXD_INVENTORY_LOCAL_BOUNDARY_PASS confirma caso novo com lookup SQL por código e empresa, estado, escopo, retirada de grants e revogação de sessão. Marcadores AXD_LOST_ACK_NO_REPLAY_PASS, AXD_CLOSURE_FORM_PASS, AXD_FIELD_UI_CYCLE_PASS e AXD_PWA_CANDIDATE_PAIR_PASS central=ab50fb3695d38a228aa734b5c1bf15b54d07cda4 mobile=9bc548c46fa0902734a3f7d08b170f8765581216. Ambas execuções ligadas ao SHA exato.
- Main Central ce5c57c3675fea9e8962d17f3d5af7c5e96fe052, branch Mobile df1ccca637d2d94908c0bc2568c584bd203ae26b e main Mobile b7da2d921fe19f2851d2684a9bc34f169a4b09fe reconfirmadas inalteradas. Sem deploy; NO_GO externo. Não repetir aprovados. Próxima análise: correspondência entre identidade de tenant/ativo da resposta remota e solicitação; idempotência de múltiplos vínculos e compatibilidade institucional apenas com contrato/evidência. Limite: não há atomicidade distribuída nem cancelamento garantido de POST já enviado.
