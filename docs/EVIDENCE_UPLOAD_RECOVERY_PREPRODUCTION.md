# Conciliação de evidências — S02.3c (pré-produção)

O painel em /administracao/conciliacao-evidencias é somente leitura e requer Super Administrador. A procedure settings.evidenceRecovery exige usuário ativo e autorização de Super Administrador no servidor; a interface não consulta a fila sem autorização.

A consulta usa paginação de 1 a 10.000 e 1 a 100 registros por página. Linhas e total são lidos em uma transação de leitura com isolamento repeatable read. Ordenação por updated_at e attempt_id. Filtros: todas as pendências, cleanup_required, reserved com mais de 15 minutos e committed sem referência no banco. Uma referência existente é sinalizada mesmo que o registro de reserva esteja pendente.

Não retornar chave privada, URL assinada, bytes do objeto ou credenciais. A presença ou ausência de referência no banco não prova a existência do arquivo remoto. Nenhuma chamada ao provedor ou alteração de estado é realizada pela consulta. Não há operação de limpeza física.

A homologação de laboratório do SHA d688ce79 (PR #277) passou nos 11 workflows. Este candidato adiciona consulta, interface e testes próprios; requer nova homologação CI, revisão visual autenticada e aceite operacional. O teste HTTP usa exclusivamente storage descartável em loopback e MySQL isolado; verifica também filtros, paginação, ausência de chaves e ausência de efeitos colaterais.

A migração 0026 permanece aditiva e não foi aplicada em produção. O contrato de retenção e exclusão do Forge real, concorrência adicional em exclusões legadas e rollback operacional são pendências. Não mesclar, implantar ou habilitar limpeza sem autorização.
