# #266 — preservar a cobrança de requisições GPS em conflitos e rollback

- Baseline: `518d7f83f4fb5cfa424d51237a77dadb621d2d55`, branch `integration/master-30-frentes`, árvore inicial limpa, refs remotas conferidas.
- Main inicial: `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`.
- [Qualidade 52233195102](https://github.com/jeffaxe81/dispatch/actions/runs/52233195102) no baseline: SUCCESS, 453 arquivos e 5133/5133 testes.
- AXD-REQ-000003 / #266. Estado global **NO_GO**.

## Falha comprovada e causa

`teamLocationSequence.ts` define orçamento independente de requisições, inclusive conflitos/retries. O commit `c8cad5d` evitou deadlock por transação aninhada ao mover o contador para dentro da transação de gravação em `recordTeamLocation`. Porém, quando a sequência é conflitante ou uma escrita/auditoria falha, o rollback desfaz também a admissão. Um ator autorizado pode provocar falhas repetidas sem consumir seu orçamento de requisições, mesmo com a quota de escrita e admissão global ainda ativas.

RED local no serviço real com conexão transacional simulada: 3/6 falhas. Duas são reprodução do contador em zero após conflito autorizado e falha de auditoria; a terceira demonstra a proteção exigida na nova separação de transações (revogação entre admissão e escrita), não uma falha de sessão concorrente no desenho anterior.

## Correção limitada

Em `server/dbLegacy.ts`, duas transações sequenciais, sem transação aninhada: (1) autorização completa sob locks + cobrança, commit independente; (2) nova autorização completa, comparação da ocorrência/atribuição/organização admitida, persistência atômica original (recibo, histórico, posição, auditoria). Nenhum agente sem posse no momento da admissão consome quota. Revogação/redistribuição no intervalo impede a escrita. Nenhum payload, contrato, schema, limiar de 250m, quota numérica ou política de retenção alterado. Uma transação adicional por chamada é um custo a medir no gate de carga ainda aberto.

## Evidências

- `server/gpsRequestQuotaRollback.test.ts`: 8/8 PASS (serviço e regras reais; SQL transacional simulado, não MySQL real). Conflito, rollback, ausência de posse, revogação, redistribuição, último slot, saturação e sucesso.
- Vitest focado: 5 arquivos, 20/20 PASS (inclui cronologia, precisão, auditoria/segurança, posse).
- TypeScript: `tsc --noEmit` PASS após alteração do runtime; `git diff --check` PASS.
- `server/r004SessionRevocation.integration.test.ts`: adicionadas assertions para cobrança após CHECK de auditoria falhar, conflito consumir o último slot, resposta 429 no segundo processo e estado GPS intacto; marcador `AXD_GPS_REQUEST_QUOTA_ROLLBACK_PASS`. Execução MySQL 8.4 real nesta versão PENDING na coleta, ambiente local sem mysqld/Docker disponível; CI automática a confirmar. Não atribuir PASS MySQL ao mock.
- Nenhuma reexecução manual de homologação aprovada. CI do candidato alterado necessária pela mudança funcional, não repetição gratuita.

## Limitações / próximos gates

#266 OPEN até CI do SHA corretivo, política autorizada de retenção/LGPD, contrato legado, carga/WAF, dispositivo físico e aceite institucional e operacional independente. #273 permanece OPEN e adiada sem código IA. #297 permanece OPEN; atualizar evidência F06/F11 somente após CI real do candidato. Sem merge, deploy, migration, expurgo ou alteração de produção. **NO_GO**.
