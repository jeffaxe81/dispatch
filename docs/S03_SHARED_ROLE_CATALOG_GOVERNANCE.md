# S03c.2a — governança do catálogo compartilhado

Baseline: PR #283, SHA 3acbabaae659a5ec016090ed2d28a0b41642253d, 11/11 CI PASS.

## Política candidata

O catálogo de perfis e permissões não possui coluna de propriedade organizacional. A criação de permissões, criação de perfis e edição de perfis, inclusive nome/descrição, passam a exigir a guarda existente de Super Administrador além da permissão específica já exigida (roles.create ou roles.edit). A guarda mantém a semântica existente de administrador de base, proprietário configurado e atribuição super_administrador global canônica. A conta deve estar ativa. A leitura do catálogo não é alterada.

A política é deliberadamente conservadora para o catálogo compartilhado; administradores organizacionais que hoje editam o catálogo podem perder essa capacidade. Revisar os fluxos administrativos e a interface com o responsável pelo produto antes de merge. Não se presume aprovação dessa mudança de negócio. O teste R004 usa o rootRouter real com contexto sintético e banco descartável: administrador organizacional com permissões nominais não altera catálogo, administrador global com permissões pode fazê-lo, identidade global sem permissão efetiva é rejeitada. Não é teste de HTTP real nem de navegador.

## Limites e sequência

Atribuição e reativação de perfis, criação de contas, alterações de usuários e credenciais não são modificadas nesta entrega. A delegação organizacional completa exige contrato de escopo e permissões do ator, alvo, perfil e equipe, além de validação transacional e interface. A guarda de catálogo atual é no roteador, não prova de serialização contra mudança simultânea do ator. Nenhuma alteração de schema ou execução operacional.

S03c.2b: revisão e contrato de delegação de atribuições e administração de usuários, com testes próprios. CI do novo candidato pendente. Sem merge/deploy; produção NO-GO.
