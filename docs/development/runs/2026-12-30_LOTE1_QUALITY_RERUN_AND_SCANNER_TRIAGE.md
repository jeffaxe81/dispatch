# Lote 1 — qualidade reexecutada e triagem dos scanners (30/12/2026)

## Resultado verificável

- Branch: `integration/master-30-frentes`.
- Commit funcional avaliado: `d7489c4f0fdc1101fa732a71dee090403efa63d7`.
- Workflow de qualidade: `52736365810`.
- O job `Instalação, testes e build` foi reexecutado somente porque a tentativa anterior havia sido cancelada.
- Reexecução: SUCCESS. Instalação congelada, manifestos, segurança, TypeScript, testes locais, auditorias de evidências, proteção offline, prévia somente leitura F281, build e empacotamento Docker concluíram SUCCESS.
- Homologação da imagem de recuperação: SUCCESS, job `163227577781`.
- R004 MySQL, forms MySQL, SLA e outbox do mesmo SHA: SUCCESS nas execuções já registradas. Não repetidos.

## Scanners

O workflow `52736365967` continua FAILURE por achados, sem erro técnico do executor:

- Gitleaks: 12 `generic-api-key`, todos localizados em commits históricos. Nenhuma rotação externa foi comprovada nesta sessão; não reescrever histórico nem marcar como resolvido.
- Checkov: 3 achados de política (`CKV_DOCKER_7` e 2 `CKV_GHA_7`). Permanecem para decisão/revisão de política, sem supressão.
- Semgrep: 1.561 achados, sendo 6 classificados como segurança. Os seis são: guard explícito de `RegExp` em `shared/formPatternSafety.ts`, quatro observações de queries em proxies de testes MySQL e um WebSocket propositalmente inválido em fixture de segurança. Não há, nesta execução, evidência de entrada externa alcançando uma rota operacional vulnerável. Os demais achados são correctness/best-practice/i18n e não foram alterados neste lote.

## Decisão

Nenhum novo patch de runtime foi aplicado nesta rodada. A correção de padrões de formulário permanece tecnicamente verde; o Lote 1 segue NO_GO global por retenção/LGPD, rotação e decisão dos achados históricos, compatibilidade de legado, aceite físico/institucional/operacional e pela divergência da branch de integração em relação à `main`.

`main` permanece preservada em `ce9ca9d705e424c2a6b791b35a5b1c2e84e0113a`; não houve merge adicional nem deploy.
