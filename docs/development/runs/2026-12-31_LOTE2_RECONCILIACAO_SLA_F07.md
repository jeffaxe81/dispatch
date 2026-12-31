# Lote 2 — reconciliação e melhorias residuais SLA/F07 (31/12/2026)

## Baselines e escopo
- Central main `a147e976477225bcaa8d185b8fc300caddfce72e`; Mobile main `6c8d5e0a4291432562894172803f896f0e401774` (não alterado).
- PR #331, branch de release isolada `release/lote2-candidate`, candidato anterior `9e55ffeb540492a3c87bbdc79210c02baa58a8d7`; ancestral comum `7936c7647e59109e770f1ccefeec3319862d8bbe`.
- A main divergiu apenas nos dois arquivos de cobertura F07. Commit de reconciliação `d8c0bc290e702c27166c595e2003b49828b9a2a2` com ambos os pais; comparação main → reconciliação: 33 arquivos, 0 commits atrás; comparação candidato anterior → reconciliação: 2 arquivos F07, sem alteração do diferencial original.
- Não reimplementar a base já existente. #130/#133: correções específicas abaixo. #259/#240/#253/#326: preservar diferencial original, sem expansão de escopo.

## Lacunas demonstradas e correções
1. **#130/#133 — UI SLA:** atualização manual antes acionava apenas o list, deixando contadores agregados sem atualização, inclusive com intervalo automático desativado. Estado de carregamento ignorava snapshot; erro podia manter métricas antigas como atuais. Atualizar ambos no mesmo acionamento (`Promise.all`), bloquear enquanto qualquer consulta estiver em execução e exibir estado de indisponibilidade/carregamento do snapshot, sem mascarar falha. Sem alteração do RBAC ou do escopo do tenant.
2. **#133 — precisão de indicadores:** adaptador MySQL convertia métricas inválidas/ausentes em zero (inclusive null, vazio, boolean e valores fora da faixa segura). SQL agora limita atraso futuro a zero explicitamente (`GREATEST`); somente valores inteiros não negativos válidos são aceitos, inclusive decimais textuais de escala zero do driver; demais falham de forma explícita. Agregações vazias continuam retornando zero explícito por COALESCE. Sem migração, alteração de permissões ou escrita no banco.
3. **F07:** adicionar apenas `release/lote2-candidate` aos refs explícitos do workflow push e ao teste de contrato; preservar os refs anteriores, regras, imagens pinadas, checkout sem credenciais, isolamento e resultados brutos. Não antecipar aceite dos scanners.

## Testes executados
- Verificação local direcionada usando cópia isolada de uma árvore Central de referência, sobreposta com os arquivos dos 33 diffs e dependências de teste consultados no SHA candidato, o contrato F07 da main e as alterações propostas; dependências Vitest disponíveis localmente. **Não é checkout integral do SHA remoto**, nem homologação MySQL real.
- RED com regressões novas e produção anterior aos fixes: 14 FAIL / 11 PASS em 4 arquivos.
- GREEN com fixes: 25/25 PASS em 4 arquivos (widget runtime 4, adaptador MySQL 13, read model 6, contrato F07 2).
- Comando: `vitest run --config vitest.config.ts client/src/workspace/widgets/SlaAlertsWidget.runtime.test.tsx server/workflow/workflowSlaOperationalReadMySql.test.ts server/workflow/workflowSlaOperationalReadModel.test.ts server/v1SecurityScannersConfig.test.ts`.
- CI oficial da PR e scanners do SHA final: PENDING até execução comprovada. CI prévia do candidato original não substitui a nova validação.

## Governança
PR #331 permanece draft. Somente atualizar o ref candidato com fast-forward e lease; preservar main, branch de integração, histórico, Mobile e produção. Sem deploy, novo grant, migrations ou fechamento de issues. Aceite F07 anterior é condicionado aos SHAs do Lote 1; achados do Lote 2 exigem avaliação própria. **GLOBAL NO_GO** até homologações independentes, física, institucional e operacional.