# AXE Despacho V1.0 — checkpoint de encerramento da rodada F06

Data: 22/12/2026 BRT (23/12 UTC). Desenvolvimento pausado a pedido do responsável; retomada futura a partir dos SHAs registrados. **NO_GO**. Não houve merge, deploy nem mudança de gate.

## Evidências e baselines
- Central funcional `85c52e86035e6e7dcd797417fd3bb19d598fdb94`: [qualidade 51210392484](https://github.com/jeffaxe81/dispatch/actions/runs/51210392484) 5.041/5.041; [R004 51210392576](https://github.com/jeffaxe81/dispatch/actions/runs/51210392576) 37/37 MySQL 8.4.13, rollback comprovado. `794728d` documental.
- Mobile `baaab293ff2e2113e0087667755ba408473bf910`: [qualidade 51217388682](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51217388682) 3.812/3.812 e Chromium real. `542171b` documental.
- [Android 51217050322](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51217050322) candidato `42a3804`: APK e APIs 34, 35, 36 passaram 4/4. [Android 51217388650](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51217388650) em `baaab293`: tentativa anterior job 158203835628 falhou no Maven Central HTTP 429 (dependências Gradle, sem falha funcional comprovada); nova tentativa job 158205804708 em andamento na coleta. Não desabilitar validação nem modificar dependências por falha externa.
- Branch isolada `test/f06-pwa-gps-https-20261222`: [8f6492c](https://github.com/jeffaxe81/dispatch/commit/8f6492c8a3c005e88189c324609c150444d6a8b6) teste; [9af04ee](https://github.com/jeffaxe81/dispatch/commit/9af04eeff93dd5b205b4a2e93aba6d6e501dc2c1) workflow. [CI 51219330656/job 158205176607](https://github.com/jeffaxe81/dispatch/actions/runs/51219330656/job/158205176607) SUCCESS, 1/1 alvo (37 anteriores deliberadamente não selecionados), MySQL 8.4.13. Log `AXD_PWA_GPS_HTTPS_SEQUENCE_PASS` e `AXD_F06_PWA_HTTPS_PAIR_PASS central=9af04eeff93dd5b205b4a2e93aba6d6e501dc2c1 mobile=baaab293ff2e2113e0087667755ba408473bf910`.
- HTTPS local com pin SPKI do certificado descartável, login Cookie Secure/HttpOnly/SameSite=Lax, aceite/início, captura sintética no hook real, sequência após reload, mesmo dispositivo lógico, UUID/hash/recibos/escopo e replay HTTPS exato sem duplicação. Não é teste de aparelho físico, GPS nativo ou HTTPS institucional. Central oficial avançou em paralelo para Motor; não atribuir a prova ao HEAD concorrente.
- Registros [#266](https://github.com/jeffaxe81/dispatch/issues/266#issuecomment-7975099126), [#253](https://github.com/jeffaxe81/dispatch/issues/253#issuecomment-7975099397).

## Checklist dos 43 pontos acompanhados

Legenda: [x] correção/validação de laboratório comprovada; [~] parcial ou contornada; [ ] pendente. Todos os seis issues continuam abertos.

### Mobile #4 — autenticação (3/6)
- [x] Contrato PKCE
- [x] Proteção de credenciais em laboratório
- [x] Bloqueio de login nativo não homologado
- [~] Autenticação integrada à Central (nativa)
- [ ] Homologação física
- [ ] Login nativo operacional

### Mobile #5 — GPS (5/7)
- [x] Serviço de laboratório
- [x] Controle de permissões
- [x] Bloqueio de transmissões indevidas
- [x] Controle de precisão
- [x] Duplicidade
- [~] Recuperação após interrupção (evidência em emuladores, físico pendente)
- [ ] Tela bloqueada operacional

### Mobile #32 — acessibilidade (3/5)
- [x] Seleção acessível
- [x] Avisos de estado
- [x] Correções estruturais
- [ ] TalkBack
- [ ] Usabilidade física

### Central #253 — integração (5/6)
- [x] Rota de seleção
- [x] Autorização
- [x] Bloqueio sem sessão
- [x] Bloqueio de atribuições desatualizadas
- [x] Integração HTTPS PWA/GPS do par de laboratório aprovado nesta rodada
- [ ] Homologação definitiva externa/institucional e do par oficial atualizado

### Central #265 — paginação (5/8)
- [x] Ordenação
- [x] Snapshot
- [x] Proteção de cursor
- [x] Validação tenant/equipe
- [x] Cursor expirado bloqueado
- [~] Reinício da paginação (contorno documentado, cliente ainda não migrado)
- [ ] Adoção definitiva Mobile
- [ ] Persistência multi-instância

### Central #266 — GPS duplicado (9/11)
- [x] UUID
- [x] Idempotência persistente
- [x] Sequência Central
- [x] Sequência Mobile
- [x] Concorrência
- [x] Rollback MySQL
- [x] Reenvio sem duplicação
- [x] Trava de falha de armazenamento
- [x] Regressões
- [~] Retenção/rate limit
- [ ] Homologação operacional

**30 corrigidos/validados em escopo de laboratório, 4 parciais, 9 pendentes (30 de 43, 69,8% do checklist; não é percentual global de prontidão).**

## Retomada
1. Consultar CI Android 51217388650 da baseline `baaab293`, confirmar APK e 3/3 emuladores; tratar 429 apenas como problema externo se persistir, sem flexibilizar gate.
2. Preservar evidências F06. Avaliar o delta do HEAD oficial para pareamento exato, sem repetir correções aprovadas ou misturar Motor.
3. Priorizar somente lacunas comprovadas: retenção/rate limit GPS, adoção de paginação pelo Mobile, contornos seguros e testes de homologação independentes.
4. Manter físico, autenticação institucional, GPS operacional e distribuição autorizada bloqueados até aceite.
5. Não realizar merge/deploy ou reabrir a rodada automaticamente. Aguardar novo pedido de retomada explícita.
