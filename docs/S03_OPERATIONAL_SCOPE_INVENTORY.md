# S03b — inventário de escopos operacionais

Baseline S03a: PR #281, 03085fa851ceb772159bb57aa935f5794de98a81, CI 11/11 PASS.

O módulo interno readOperationalScopeInventory recebe conexão Drizzle explícita e lê ocorrências e viaturas no mesmo snapshot repeatable read, read only. Cada domínio usa paginação por ID, lotes de até 500 e limite de até 10.000 registros por domínio. Retorno agregado: scanned, complete e contagens por motivo. Não retorna registros, IDs, placas, descrições ou dados pessoais.

Classifica ausência de associação canônica à empresa, organização ausente, equipe ausente ou sem empresa, divergência de empresa da equipe e, nas ocorrências, viatura ausente, sem associação canônica ou de outra empresa. Ocorrências e viaturas sem equipe atribuída são permitidas. Uma classificação primária por registro, não todos os problemas simultaneamente. Se complete=false o inventário é parcial.

A consulta avalia relações atuais, não reconstrói histórico, não verifica status ativo de entidades, não exige que a viatura histórica permaneça na mesma equipe e não determina autorização efetiva. Não inventa propriedade a partir de equipe ou usuário. Sem CLI, endpoint, correção automática ou alterações de schema.

Testes unitários e R004 MySQL descartável verificam vínculos válidos, divergências, ausência de escopo, limites e ausência de alterações. CI do novo SHA pendente. Nenhum banco operacional consultado. S03c: governança administrativa, com revisão e homologação separadas. Sem merge ou deploy; produção NO-GO.
