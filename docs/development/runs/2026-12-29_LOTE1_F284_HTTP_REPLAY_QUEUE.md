# Lote 1 — F284: replay HTTP após perda de ACK, integração no ensaio R004

Data: 2026-12-29 BRT. Branch exclusiva integration/master-30-frentes. Base Central 2966a7f864b4510b0afca60b147f21936035e70f. Mobile 33414e4b41fd172080fbfcfff4c176faef42ac19, sem alteração. D8–D11 aprovadas somente em laboratório.

## Reconciliação
Qualidade [52423633604](https://github.com/jeffaxe81/dispatch/actions/runs/52423633604) SUCCESS; scanners [52423633540](https://github.com/jeffaxe81/dispatch/actions/runs/52423633540) FAILURE, não reclassificados como verde. Mobile qualidade 51716270489 e Android 51716270463 SUCCESS no SHA anterior.

## Correção residual comprovada
Os dois routers aplicavam revisão esperada antes da consulta do recibo. Após commit e perda da resposta, a mesma requisição era rejeitada com 409 mesmo com UUID/descritor idênticos. CAS deve ser aplicado apenas em comando novo dentro da transação, após reautorização e consulta do recibo. Removida apenas a pré-checagem de revisão da rota durável; legado intacto. Permissão de conclusão alinhada à fronteira transacional (occurrences.close). Equipe, tenant, sessão e autorização sob lock permanecem obrigatórios.

A limpeza de logout existente ignorava as duas chaves da fila F284; agora as remove em ambos os storages sem apagar preferências alheias. Instância anterior não pode reutilizar fila removida. Falhas totais de storage e vinculação ao epoch de autenticação real continuam gates de integração.

## Evidências
- 13/13 testes puros do protocolo/rollback (execução Node 24, adaptação temporária dos imports Vitest a node:test; não é MySQL).
- Checagem local independente de limpeza de logout em dois storages, ambas as rotas e ordenação de recibo/CAS: PASS. git diff --check PASS.
- R004 expandido para usar o módulo real da fila PWA com descriptor, HTTP concorrente entre instâncias, perda de ACK, reabertura/revalidação e reenvio manual do UUID original; valida ACK e remove fila; novo UUID stale continua 409, replay antigo retorna ACK original e sessão revogada 401. CI MySQL e Vitest completas PENDING no novo SHA; não executadas localmente por dependências/Docker indisponíveis.
- Não é integração com a UI real; não ativa novo fluxo em produção, não conecta Android, não realiza homologação física/institucional/operacional. Próximo: confirmar R004 e qualidade; integração segura de sessão/escopo no cliente real e Mobile exclusivamente laboratório. Nenhum expurgo. #266/#297 abertas, #273 sem gateway IA. GLOBAL NO_GO. Sem merge/deploy.
