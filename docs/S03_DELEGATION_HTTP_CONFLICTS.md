# S03c.2b.2b.3c.2a — consolidação HTTP de conflitos e compatibilidade

Baseline #292: 04418fc95a69394f9c734efb743746b4b39d4eaf, CI 11/11 PASS, checkout WSL sincronizado.

## Entrega candidata

O ensaio R004 HTTP usa exclusivamente MySQL 8.4 descartável e processos loopback. Acrescenta:

- Bloqueio real da linha do usuário alvo por conexão independente, mantido até o timeout InnoDB da requisição. Espera HTTP 409 e código CONFLICT, sem alteração dos vínculos, auditoria ou sessões. O cliente de teste permite tempo de resposta maior que o timeout do banco.
- Falha real no INSERT final de auditoria, por CHECK temporário limitado ao esquema de teste e aos novos identificadores. Espera HTTP 500 com mensagem genérica, sem o nome do CHECK na resposta, e rollback de vínculo, auditoria e revogação. O CHECK é removido em finally.
- Nova requisição explícita após liberação e rollback, seguida dos testes de ciclo de vida e recuperação global existentes.
- Configuração de opt-in incompatível em processo isolado: ambas as mutações devem retornar 403, sem fallback.
- Processo sem opt-in: atribuição e reativação global autorizadas preservam os contratos de resposta existentes.

Nenhuma mudança adicional no runtime, API ou schema. Novo CI pendente.

## Limites

Timeout real não é prova de tratamento de todos os deadlocks. A classificação de deadlock tem cobertura unitária anterior; este ensaio não força deadlock real. Não é validação visual ou de usabilidade do frontend, nem comprova configuração uniforme de ambientes reais. Inventário de impacto, outras mutações administrativas, compatibilidade de recuperação e aceite institucional permanecem pendentes. Sem merge ou deploy. Produção NO-GO.
