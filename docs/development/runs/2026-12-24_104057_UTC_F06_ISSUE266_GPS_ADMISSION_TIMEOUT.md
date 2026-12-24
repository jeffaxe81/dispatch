# F06 / Central #266 — espera limitada na admissão GPS

- Data UTC: 2026-12-24_104057.
- Branch: integration/master-30-frentes.
- Baseline: 32ab84c1a2cdfc0e9d9039aa58ff3c0fb28abdbc.
- Correção: 874a5d1b50a6a3496443f3ba6b7e7b5ec1fad78b.

## Falha e correção
A reserva de quota distribuída era aguardada sem deadline HTTP: mesmo com 128 esperas limitadas, uma promessa de banco não resolvida mantinha requisições pendentes indefinidamente. O teste local de timeout reproduziu a falha (erro GPS admission hung, saída 1). Agora as esperas anexadas são liberadas com 503 após 5 segundos; mantém-se no máximo uma operação DB pendente, e novas requisições recebem 503 enquanto ela não se resolver. Uma concessão tardia é descartada e não reembolsada. Mantidos limites, janela monotônica e backoff; não houve alterações de schema, retenção, Mobile ou gate operacional. O valor de cinco segundos é uma escolha conservadora de implementação, a validar sob carga em homologação. Não se promete cancelar uma query MySQL pendente.

## Evidências
- Node v24.24.0: fontes da branch materializadas localmente, apenas ajuste de extensão de import para execução nativa TS; reserva MySQL simulada por promises. Comando `node --test gps266/timeout.test.mjs`. Antes: 1 FAIL de 1; depois: 4 PASS de 4 (timeout e recuperação sem reserva concorrente; grant parcial/renovação; 128 concorrentes/64 operações; falha e grant expirado). Teste Vitest correspondente publicado. A suíte Vitest integral, MySQL 8.4 e build não foram executados localmente.
- [Qualidade 51567750269](https://github.com/jeffaxe81/dispatch/actions/runs/51567750269) queued na coleta; ainda não declarar verde.

## Pendências e bloqueios
Retenção de coordenadas e recibos depende de política institucional aprovada; evitar exclusão automática ou redução da proteção anti-replay. Homologação externa e física, autenticação oficial e segurança/aceite continuam abertas. Nginx opcional e atualizador do MySQL ficam para versão posterior conforme decisão do mantenedor. NO_GO; sem merge/deploy.
