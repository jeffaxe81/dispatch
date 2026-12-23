# F06 — GPS: cota de admissão distribuída (#266)

Data: 2026-12-23 UTC. Branch: `integration/master-30-frentes`.
SHA inicial: `cb2e6d2a522da5616eb61d0c4d851d73f0b0da41`. SHA código: `d77d7956f6c38eb499ec1c045d792345f457122d`.

## Falha comprovada e implementação
O guard anterior limitava apenas por processo: escalar a Central multiplicava o orçamento pré-autenticação. A nova reserva MySQL é uma linha singleton por banco compartilhado, transação curta com lock exclusivo e relógio do banco. A cota de 24.000 por janela de 60 segundos é uma escolha conservadora inicial, não dimensionamento produtivo aprovado. Concessões de 64 ou mais conforme custo do batch evitam consulta por solicitação; um único refill em voo, até 128 esperas e prazo monotônico contado antes da chamada ao banco. Concessões não utilizadas são perdidas deliberadamente (inclusive crash/commit com resposta perdida); 429 para contenção, 503 e backoff curto em erro DB. Não persiste IP, payload, cookies ou coordenadas. Guard local, limite por ator e guarda de gravações continuam. Não substitui proxy/WAF, nem garante disponibilidade de GPS durante ataque distribuído ou saturação deliberada. Requer todas as réplicas executando o guard, migração 0037 aplicada e um MySQL comum. Não aplicar em produção nesta execução.

## Evidências
- Parse dos oito arquivos TS locais: PASS (Node 24). Assert direto de lease, concessão parcial, concorrência, expiração e falha DB: PASS.
- Testes versionados: quatro Vitest de admissão; R004 disputa real entre duas sondas HTTP independentes pela última operação (401/429), saturação subsequente, auth.me não afetado, renovação após janela. 
- R004 push [51301521291](https://github.com/jeffaxe81/dispatch/actions/runs/51301521291): 38/38 PASS, marcador AXD_GPS_CLUSTER_INGRESS_PASS, candidato Central=d77d7956f6c38eb499ec1c045d792345f457122d Mobile=aef497e7bf2eb2db9301a8e0ae8c673163755c6b; PR [51301530252](https://github.com/jeffaxe81/dispatch/actions/runs/51301530252): 38/38 PASS, MySQL 8.4.13.
- Qualidade push: TypeScript e segurança SUCCESS, testes/build/Docker PENDING na coleta. Qualidade PR PENDING. Lote anterior confirmado integralmente 13/13.
- Workflows no SHA:
  - GIS visual homologation (pull_request) [51301530391](https://github.com/jeffaxe81/dispatch/actions/runs/51301530391): SUCCESS
  - NEO external compatibility (pull_request) [51301530177](https://github.com/jeffaxe81/dispatch/actions/runs/51301530177): SUCCESS
  - Qualidade (pull_request) [51301530342](https://github.com/jeffaxe81/dispatch/actions/runs/51301530342): PENDING
  - R004 MySQL isolated homologation (pull_request) [51301530252](https://github.com/jeffaxe81/dispatch/actions/runs/51301530252): SUCCESS
  - Tenant audit MySQL homologation (pull_request) [51301530202](https://github.com/jeffaxe81/dispatch/actions/runs/51301530202): SUCCESS
  - Integration outbox MySQL homologation (pull_request) [51301530218](https://github.com/jeffaxe81/dispatch/actions/runs/51301530218): SUCCESS
  - Shift handoff MySQL homologation (pull_request) [51301530268](https://github.com/jeffaxe81/dispatch/actions/runs/51301530268): SUCCESS
  - SLA MySQL homologation (pull_request) [51301530246](https://github.com/jeffaxe81/dispatch/actions/runs/51301530246): SUCCESS
  - Local auth session MySQL 8.4 smoke (isolated) (pull_request) [51301530293](https://github.com/jeffaxe81/dispatch/actions/runs/51301530293): SUCCESS
  - Native mobile auth MySQL 8.4 smoke (isolated) (pull_request) [51301530573](https://github.com/jeffaxe81/dispatch/actions/runs/51301530573): SUCCESS
  - NEO workspace visual homologation (pull_request) [51301530200](https://github.com/jeffaxe81/dispatch/actions/runs/51301530200): SUCCESS
  - Qualidade (push) [51301521466](https://github.com/jeffaxe81/dispatch/actions/runs/51301521466): PENDING
  - Local auth session MySQL 8.4 smoke (isolated) (push) [51301521243](https://github.com/jeffaxe81/dispatch/actions/runs/51301521243): SUCCESS
  - Forms submission concurrency MySQL 8.4 (isolated) (push) [51301521227](https://github.com/jeffaxe81/dispatch/actions/runs/51301521227): SUCCESS
  - Native mobile auth MySQL 8.4 smoke (isolated) (push) [51301521361](https://github.com/jeffaxe81/dispatch/actions/runs/51301521361): SUCCESS
  - Work shift MySQL 8.4 homologation (isolated) (push) [51301521463](https://github.com/jeffaxe81/dispatch/actions/runs/51301521463): SUCCESS
  - R004 MySQL isolated homologation (push) [51301521291](https://github.com/jeffaxe81/dispatch/actions/runs/51301521291): SUCCESS

## Gate / pendências
Sem alteração Mobile, main, WSL, produção ou dados produtivos. NO_GO. Confirmar Qualidade; sizing real do limite, proteção de borda, retenção autorizada, identidade de dispositivo/institucional e aceite em campo permanecem abertos.
