# S03c.2b.2b.3a — concorrência de atribuição e alteração do administrador

Baseline #288: 3c2b40f99aa963b6127eea09506289e5ba027503; CI 11/11 PASS; WSL sincronizado.

## Entrega

Dois ensaios R004 com MySQL descartável, dados sintéticos e conexões independentes, usando a barreira de bloqueio real de usuários e a observação do segundo comando aguardando no servidor. Exercitam a atribuição delegada candidata em concorrência com a substituição do perfil do administrador executor por outro administrador independente.

- Substituição do perfil do executor primeiro: a atribuição subsequente deve ser recusada, com sessão e perfil do alvo e auditoria preservados.
- Atribuição delegada primeiro: deve concluir atomicamente; a substituição subsequente do perfil do executor deve concluir e revogar sua sessão, preservando a consistência da atribuição anteriormente autorizada.

Os testes verificam a ordem observada de bloqueio, resultado de cada transação, vínculo único ativo, sessões e contagem de auditoria. O novo CI ainda é necessário. Não há mudanças no código de produção, rotas, permissões, schema ou configuração.

## Limites e próximos passos

A cobertura é restrita a duas ordens de execução da atribuição candidata e substituição do perfil do executor. Não prova ausência geral de deadlocks, nem cobre ainda alterações concorrentes de catálogo, unidade, equipe, sessão ou ciclo de vida de vínculos. A política após desativação do último vínculo e a integração HTTP real continuam pendentes. Sem banco operacional, merge ou deploy. Produção NO-GO.
