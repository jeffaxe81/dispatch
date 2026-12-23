# F08 — Isolamento de leitura do dashboard e mapa

Data: 20/12/2026. Branch exclusiva: integration/master-30-frentes.

## Evidência consultada
[Relatório](runs/2026-12-20_F08_DASHBOARD_TEAM_READ_SCOPE.md). Central qualidade [50649941988](https://github.com/jeffaxe81/dispatch/actions/runs/50649941988) PASS, 4853/4853 testes, 436 suítes e build, recuperação e runner aprovados no SHA `455923f36c70f0d2ea3ab6e23592326e8b95d641`. Mobile Android [50649016978](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50649016978) APK e APIs 34/35/36 PASS, MySQL 8.4 real de laboratório, GPS e evidências do par conferidos; Mobile `9bc548c46fa0902734a3f7d08b170f8765581216`, Central runtime testado `e908a3bc66cdb3c6503d60670ed554c9350e499d`. R004 anterior 50648808570 PASS 35/35. Falha constatada por inspeção: dashboard e lista de equipes confiavam no papel legado e não aplicavam os limites dos grants dinâmicos da permissão consultada. Correção `73e9999e025669fd9bd06a0faa846800c20189ca`: escopo SQL antes dos agregados e leituras, unidade/equipe explícita, escopo vazio fail-closed e tenant corrente; regressão MySQL real adicionada para unidade, ausência de equipes, organização integral, movimentação de equipe e grant composto. Parse TypeScript local PASS; typecheck/build e execução R004 novos PENDING. Não houve reexecução manual de Android. A evidência anterior de Android permanece válida no par testado, não constitui aprovação do novo runtime Central. Gates externos Central 0/3, Mobile 0/4; produção NO-GO.

## Defeito e correção
- Antes: dashboard.summary e teams.list verificavam o código de permissão e apenas restringiam automaticamente o papel operacional legado agente. Supervisor com grant de unidade podia consultar equipes/posições e ocorrências de toda a empresa.
- Depois: resolução por getPermissionScope, restrições de unidade/equipe na condição SQL da linha atual, preservação de grants integrais válidos; SQL correlacionado para incidentes limita contagem, fila e cálculo de resposta ao escopo autorizado. Um grant sem equipe visível não vira acesso integral. A restrição histórica de veículo ao tenant continua aplicada.
- Regressão usa o rootRouter, usuários e dados sintéticos em banco dedicado MySQL 8.4, com duas organizações, unidades distintas, unidade vazia, ocorrências sem equipe e mudanças de equipe. Não executada localmente: dependências e MySQL não disponíveis no executor.

## Próximo gate
Consultar apenas novos workflows vinculados à correção, sem reexecutar APIs Android já homologadas. Confirmar evidência de integração do novo runtime antes de declarar um par final. Não liberar main/produção; gates reais não satisfeitos.
