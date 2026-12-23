# S03c.2b.2b.3b.2 — concorrência de catálogo e escopo

Baseline #290: f7681c0edd55490256a728dc11d71321d376a729, CI 11/11 PASS, checkout WSL sincronizado.

## Entrega candidata

Três ensaios R004, com MySQL 8.4 descartável, dados sintéticos, conexões independentes e observação de bloqueio no servidor:

- Atualização da matriz do perfil do administrador executor remove roles.assign antes da atribuição delegada. Espera-se recusa, revogação da sessão do executor pela atualização do catálogo e preservação do perfil, sessão e auditoria do alvo. Uma nova sessão válida do executor também deve ser recusada por falta da permissão.
- Atribuição delegada antes da mesma atualização do catálogo. Espera-se conclusão de ambas as transações na ordem observada, vínculo ativo exclusivo, auditoria e revogação das sessões correspondentes.
- Desativação da equipe solicitada antes da atribuição delegada. Uma mutação direta exclusivamente de fixture mantém a linha da equipe bloqueada; a revisão concorrente deve aguardar e recusar a equipe inativa, preservando vínculos, sessões e auditoria. O cenário não testa uma API operacional de gestão de equipes.

A revisão somente leitura inicial comprova que cada fixture seria autorizada antes da alteração. Os dois ensaios anteriores de substituição do perfil do administrador permanecem. Nenhuma alteração adicional de runtime, API ou schema neste incremento. Novo CI pendente.

## Limites

Cobertura delimitada a três novas sequências; não prova ausência geral de deadlocks, revogação universal após mudanças de escopo, nem consistência de todas as alterações de catálogo para novos assignees concorrentes. Permanecem pendentes outros cenários de catálogo e escopo, inventário de impacto do RBAC gerenciado, recuperação global, integração HTTP de delegação e aceite funcional. Nenhum banco operacional, merge ou deploy. Produção NO-GO.
