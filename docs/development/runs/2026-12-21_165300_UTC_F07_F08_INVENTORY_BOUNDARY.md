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
