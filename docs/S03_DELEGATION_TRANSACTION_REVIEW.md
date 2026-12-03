# S03c.2b.2a — revisão transacional da delegação

Baseline #285: 6c3573ea15be514c67debdb4038e635c7e2d3a70, CI 11/11 PASS e checkout WSL limpo confirmado pelo operador.

## Entrega

administrativeDelegationReview.ts implementa um adaptador interno para avaliar o contrato candidato usando conexão Drizzle explícita, em snapshot repeatable read / read only. Obtém ator e alvo, sessão persistida (hash, identidade, validade e revogação), perfil e permissões ativos, escopo organizacional, unidade/equipe e estado/titularidade do vínculo histórico solicitado. Não aceita flags de escopo verificadas ou permissões do cliente. A identidade deve vir de autenticação previamente verificada pelo servidor. O módulo não valida assinatura JWT por conta própria.

Decisões retornam apenas os códigos de revisão/recusa do contrato. Limite conservador de um vínculo ativo por usuário, 500 permissões ativas por perfil; nenhum fallback para wildcard legado ou delegação por perfil QA. Relações organizacionais explícitas devem estar ativas. Para reativar exige vínculo inativo e não expirado; para desativar exige vínculo ativo. Atribuição verifica validade solicitada. A conta global sem roles.assign explícito também não recebe aprovação de revisão neste candidato, divergindo potencialmente de fluxos legados.

## Validação

Novo teste R004 com MySQL descartável e fixtures sintéticas: decisão para mesma organização, outra organização, escopo inválido, perfil administrativo, atribuição histórica do alvo e de terceiro, sessão revogada e preservação de vínculos/sessões/auditoria. CI ainda pendente.

## Limites

Esta transação é somente leitura. Não há bloqueios de escrita, reserva de decisão, persistência, endpoint ou integração com rotas. Uma decisão positiva é apenas revisão de um snapshot e pode ficar desatualizada; nunca deve ser reutilizada como autorização de escrita. A próxima entrega deve validar a política funcional e integrar verificações contemporâneas à sessão e à própria transação que modifica atribuições, com estratégia de bloqueios e regressão. O contrato não abrange pré-cadastro, credenciais, propriedade de equipe operacional ou todos os efeitos de alterações concorrentes no catálogo. Nenhum banco operacional consultado.

Sem merge, migração ou deploy. Produção NO-GO.
