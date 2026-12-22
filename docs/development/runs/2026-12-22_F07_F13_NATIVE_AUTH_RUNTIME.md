# F07/F13 — aproveitamento seletivo do PR #305

- Data: 2026-12-22 UTC; branch `integration/master-30-frentes`; base `120e8c85d3b29fd2c70cd0c93b00a61a3d57825c`.
- [PR #305](https://github.com/jeffaxe81/dispatch/pull/305) encerrado sem merge. Contrato Android vigente `AxeNativePkceAttempt.Registration` aceita 1–128 caracteres. Preservado limite existente; não reintroduzir 100 nem workflows antigos.
- Falha comprovada no contrato de laboratório: RegExp.test convertia valores em texto, enquanto funções criptográficas podiam lançar ou aceitar tipos incompatíveis. Incluídos guard de tipo e correspondência integral em PKCE/verificação, state, clientId, callback, code e deviceId.
- Probe isolado Node 24.24.0: base 13 PASS / 11 FAIL; candidato 24 PASS / 0 FAIL (incluindo controles positivos e 128 caracteres). Dados sintéticos. Arquivos modificados: server/mobileAuthContract.ts e server/mobileAuthContract.test.ts; quatro grupos Vitest adicionados, suíte integral ainda não executada nesta coleta.
- SHA funcional confirmado remotamente: `e7dc34e8ecc46f91e46fb80fcfaaa25877ddd288`. Workflows ainda não retornaram resultados para o SHA na primeira consulta: PENDING. Sem repetição manual dos testes já aprovados.
- Sem ativar login institucional, mudar Mobile, main ou produção. Gate externo NO_GO. Próximo: verificar resultado CI deste SHA; depois revisar apenas lacunas de comportamento relevantes à V1.0 no PR #47 preservado. Não postergar bloqueios de segurança/integridade para produção.
