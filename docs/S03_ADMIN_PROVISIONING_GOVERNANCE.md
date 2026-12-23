# S03c.1 — governança do pré-cadastro administrativo

Baseline S03b: PR #282, SHA 5d26265ff68b7be7a52d7bcd39580186cfa90157, CI 11/11 PASS.

## Consistência da atribuição inicial

O pré-cadastro manual de usuários aplica as mesmas validações estruturais de escopo e relações organizacionais da atribuição e reativação de perfis (S02.4b). A validação é executada antes da inserção de usuário, perfil, vínculo RBAC e auditoria, na mesma transação; uma combinação incompatível é rejeitada integralmente. A função compartilhada usa bloqueios de unidade e equipe. Escopos compostos válidos e equipe sem organização explícita continuam permitidos.

O teste R004 usa organizações, unidade, equipe e perfil sintéticos em MySQL descartável. Verifica rejeição de unidade ou equipe pertencente a outra empresa, preservação de contagens de usuários/perfis/vínculos/auditoria, criação válida e preservação de sessão de terceiro.

## Limites

Esta entrega não modifica a matriz de permissões, a promoção do papel operacional para papel de base, nem a autorização do ator de operações administrativas. A equipe operacional do usuário e o escopo da atribuição são campos distintos; a relação entre ambos deve ser tratada em contrato explícito posterior. O desenho de delegação entre administração global e organizacional, alterações de catálogo e proteção de credenciais requer revisão integrada das rotas e casos legados (S03c.2). Não se presume aprovação desse contrato por testes estruturais.

Sem endpoint novo, migração, execução no banco operacional, merge ou deploy. CI do novo SHA pendente. Produção NO-GO.
