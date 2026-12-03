# S03c.2b.2b.3c.1 — integração HTTP controlada da delegação

Baseline #291: 126503832d2c4033e33c8cb0daaf71252e1f3e29, CI 11/11 PASS e WSL sincronizado.

## Ativação candidata

As rotas existentes access.assignRole e access.setAssignmentActive mantêm o contrato de entrada e resposta. A delegação transacional só é selecionada quando AXE_DELEGATION_HOMOLOGATION_ENABLED=true, AXE_RUNTIME_ENV=homologation e AXE_DEPLOYMENT_STAGE=homologation. Sem opt-in, o comportamento legado permanece. Flag inválida ou ativação fora desses rótulos bloqueia as duas operações, sem fallback. Os rótulos de ambiente não substituem isolamento real da infraestrutura.

O caminho habilitado mantém a verificação de roles.assign, deriva a identidade da sessão do cookie autenticado e reavalia sessão, ator, alvo, vínculo, catálogo e escopo na transação. A operação de ciclo de vida resolve o alvo como uma dica de leitura e confirma novamente a titularidade sob bloqueio. Negativas tipadas retornam FORBIDDEN; falhas de identidade retornam UNAUTHORIZED; deadlock ou lock timeout reconhecido retorna CONFLICT sem retry automático. Outras falhas retornam erro genérico sem detalhes SQL.

A recuperação de usuário comum sem perfil válido permanece possível por administrador global com permissão dinâmica explícita roles.assign, conforme contrato. Administradores que dependem apenas de fallback legado não possuem essa autorização no modo habilitado. Não alterar flags em ambiente operacional para contornar negativa.

## Homologação

R004 em MySQL descartável, dois processos HTTP com opt-in explícito e tokens sintéticos, exercitando as rotas reais: ausência de sessão, falta de permissão, atribuição fora da empresa, alvo de outra empresa, alteração de vínculo alheio, CSRF, atribuição autorizada, reativação exclusiva, desativação, revogação entre processos, recuperação global e rejeição de token revogado. Testes unitários do gate e da classificação de erro concorrente. CI pendente.

## Limites

O opt-in cobre apenas as duas mutações; demais rotas administrativas (pré-cadastro, credenciais e alteração de contas) precisam de revisão própria. Não há validação visual do frontend, configuração de compose, ativação em produção, prova geral de ausência de deadlock ou ensaio HTTP de erro concorrente. A compatibilidade de perfis existentes, inventário de impacto, persistência de histórico RBAC e recuperação global devem ser aceitos antes da habilitação real. Ambientes devem manter configuração uniforme entre instâncias. Nenhuma migração, merge ou deploy. Produção NO-GO.
