# S03c.2b.2b.3b.1 — continuidade da autorização por perfil gerenciado

Baseline #289: 0d7eca8ddc92a3aad176d2e7efee2746b46b25f0. CI 11/11 PASS e WSL sincronizado.

## Política candidata

Para contas comuns com histórico de atribuição RBAC persistido, a ausência de perfil ativo e válido não restaura a autorização operacional legada. Contas sem histórico mantêm a compatibilidade existente. Administradores base e proprietário configurado preservam o fluxo administrativo de recuperação, sem alterar as restrições preexistentes de QA e expiração.

A política integra a reconciliação do contexto autenticado, a resolução de permissões e a seleção de empresas; o guard de aprovação de integrações também respeita a ausência de perfil válido. A autenticação de credenciais permanece separada: pode emitir cookie, mas o contexto operacional recusa a sessão enquanto não houver perfil válido. A recuperação por atribuição administrativa existente revoga as sessões anteriores e permite novo acesso com perfil válido.

## Homologação

Testes unitários da política e extensão do R004 PWA em dois processos HTTP independentes e MySQL descartável: desativação do último vínculo, ausência de permissões e tenants, nova autenticação sem acesso protegido, atribuição de recuperação e novo login válido. CI deste SHA pendente.

## Limites

Mudança candidata de comportamento para contas comuns historicamente vinculadas, incluindo vínculos inativos ou perfis desativados; requer inventário de impacto e aceite antes de implantação. Histórico deriva dos registros de atribuição preservados; exclusão física em cascata ou remoção do histórico não constitui marcador durável de conta gerenciada. Não altera a emissão de cookie no login, nem cria migração ou novo estado de conta. Não afirma cobertura universal de APIs, autorizações externas ou clientes nativos. Ainda faltam concorrência de catálogo/escopo, política de recuperação global, integração dos endpoints de delegação e validação funcional real. Sem merge/deploy. Produção NO-GO.
