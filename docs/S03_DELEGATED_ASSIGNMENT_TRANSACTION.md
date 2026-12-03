# S03c.2b.2b.1 — integração candidata da atribuição delegada

Baseline #286 eab696c344c34d1538e21d74bc53c9227d426c13, CI 11/11 PASS.

## Entrega

A função interna assignUserRoleWithDelegation recebe a identidade de sessão de origem autenticada e utiliza a mesma transação de assignUserRoleInternal. Confere a correspondência do ator com a identidade. A avaliação é feita novamente por leituras atuais com bloqueios FOR UPDATE, não por decisão obtida da revisão read-only anterior. Bloqueia primeiro as contas do ator e alvo ordenadas por ID, depois sessão, vínculos, catálogo e relações necessárias à avaliação. A atribuição utiliza a lógica existente de substituição exclusiva do perfil, validação de relações, revogação de sessões do alvo e auditoria no mesmo commit. Erros propagam e abortam a transação.

O adaptador de revisão read-only permanece disponível e não adquire esses bloqueios. A nova entrada é exclusivamente interna, sem conexão com rotas ou UI. A função assignUserRole legada mantém a assinatura e o comportamento existentes.

## Validação candidata

A fixture R004 MySQL descartável exercita recusa por sessão revogada, ator divergente e empresa incompatível, verifica ausência de alterações, força falha no INSERT final da auditoria e verifica rollback, e realiza uma atribuição válida com revogação de sessão do alvo, preservação da sessão do ator e auditoria. Testes ainda pendentes no novo SHA; o CI anterior não comprova esta entrega.

## Limites e próximos passos

Somente a atribuição está integrada ao caminho candidato de escrita. Reativação e desativação, rotas administrativas, pré-cadastro e credenciais ainda não usam a nova política. Não se considera completa a coordenação concorrente com todas as mutações legadas; são necessários ensaios com conexões simultâneas (mudança de ator, perfil, permissão, equipe, sessão e tratamento de deadlock), validação funcional da política e revisão de compatibilidade antes de ativação. A política candidata continua conservadora, incluindo roles.assign explícito e ausência de fallback legado. A identidade precisa vir de autenticação server-side; a função não verifica assinatura JWT. Nenhuma migração, execução operacional, merge ou deploy. Produção NO-GO.
