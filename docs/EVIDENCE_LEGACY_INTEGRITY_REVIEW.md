# Revisão de evidências históricas — integração

A página administrativa de conciliação possui a consulta `settings.evidenceIntegrityReview`,
exclusiva ao Super Administrador, paginada por ID, com até 50 referências por requisição.
A consulta usa uma transação de leitura e retorna somente IDs, classificação e necessidade de revisão.

- Digest histórico consistente: evento e auditoria concordam; **não** atesta que os bytes atuais do provedor são íntegros.
- Legada sem digest: ambos os registros históricos não contêm SHA-256.
- Histórico incompleto, duplicado ou divergente: investigação necessária.

Nenhuma consulta altera a auditoria, gera digest a partir de um objeto atual, contata o provedor,
emite URL, exclui objetos ou libera download. A verificação no proxy continua fail-closed.
Para recuperação manual, conservar o registro original e a prova independente de origem (por exemplo,
backup imutável contemporâneo ao upload). Não usar o hash do arquivo atual como prova retroativa.
A decisão de incorporar novas evidências de proveniência requer procedimento aprovado separado.

## Homologação isolada
O teste de sessão MySQL usa o ID do serviço efêmero de CI, valida imagem, porta e banco,
para o contêiner com transação aberta, comprova falha de autenticação/escrita, religa,
valida rollback e confirma uma única transição explícita CAS. Não usa credenciais de produção.
