# Protocolo de rastreabilidade AXE Dispatch V1.0

Aplicável a Central e Mobile, exclusivamente em `integration/master-30-frentes`. Preservar main e produção.

## Registro obrigatório
- `docs/development/STATUS.md`: estado atual, metas PASS/FAIL/PENDING/BLOCKED, próximos passos.
- `docs/development/TRACEABILITY.md`: requisito, falha, correção, teste, commit e evidência.
- `docs/development/runs/`: relatórios por execução, data UTC, branch, SHA inicial/final, comandos, resultados, links de workflows e bloqueios.
- `docs/development/decisions/`: ADRs numerados, contexto, alternativas, decisão e consequências.
- `docs/development/HANDOFF.md`: instruções para retomada por outro agente, pendências e referências.

Antes de alterar código, ler os registros existentes e reconciliar com o Git remoto. Não repetir tarefas aprovadas. Não inventar resultados. Registrar testes não executados como PENDING ou BLOCKED. Publicar correções e evidências em commits rastreáveis. Referenciar o SHA da correção no commit documental subsequente; não tentar inserir o próprio SHA em seu conteúdo. Preservar histórico e atualizar o status sem apagar relatórios anteriores.

Nunca versionar tokens, credenciais, dados pessoais, coordenadas reais, dumps produtivos ou logs não sanitizados. Armazenar artefatos volumosos em armazenamento apropriado e registrar links e checksums.

## Prioridades atuais a reconciliar
MySQL 8.4 real; precisão GPS TIMESTAMP(3); Android API 34/35/36; integração Central/Mobile; conectividade e recuperação GPS autorizada; sessões e RBAC; concorrência e idempotência; regressão; builds; revisão de PRs; segurança; gate V1.0.

Referências iniciais: Mobile commit `214ea312fa0130f6fd8ccdd7db6a41c9689288e0`; workflows `50501197212` (Mobile Quality aprovado na última consulta) e `50501197238` (Android pendente na última consulta); Central migration `drizzle/0030_gps_millisecond_precision.sql`. Reconsultar antes de assumir status.
