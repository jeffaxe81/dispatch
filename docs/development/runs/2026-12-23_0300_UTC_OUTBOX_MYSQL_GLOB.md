# Workflow Integration outbox MySQL — arquivo de jornada incluído por engano

- Falha: run 51228678246: o glob incluía server/workShiftOperations.mysql-homologation.ts, que tem config, banco e workflow próprios (erro ao resolver @shared/const).
- Correção: exclusão desse arquivo em vitest.integration-outbox-mysql.config.ts. Nenhuma mudança de produto.
- Local: os 4 arquivos esperados listados; tsc do ensaio e check PASS. Execução MySQL real: ver workflow disparado após o commit.
- Produção NO_GO.

## Resultado
SHA a4619cc: outbox MySQL PASS (51231511697 e 51231518493); Qualidade e demais workflows disparados no SHA: PASS. Aceite institucional e produção seguem PENDING/NO_GO.
