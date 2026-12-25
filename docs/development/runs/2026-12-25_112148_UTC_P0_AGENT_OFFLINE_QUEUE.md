# P0 fila offline do agente web (#320), lote 1

Branch integration/master-30-frentes. Inicial `fe10869ddc21d2c0b5e17faae88a24b827e209e8`, funcional `c9ae5354b5b625a4404096fc07f982d299d314dc`.

## Entrega
Mudança de situação (iniciar, pausar, retomar, concluir) pode ser guardada sem conexão: uma por ocorrência, máximo 10, sessionStorage por usuário/empresa/equipe, TTL 15 min, removida no logout. Envio somente manual, após revalidar atribuições, com expectedStatus e expectedStatusRevision originais. Sem replay automático (mutações com networkMode always e retry false).

## Resultados locais (Node 22.24.0; projeto pede >=24)
- pnpm test:unit: PASS 451 arquivos, 5088 testes.
- pnpm check: PASS. pnpm build: PASS.

## PENDING
CI, MySQL 8.4 (R004), navegador real com rede instável. Aceite/recusa de despacho, evidências, GPS offline e Mobile fora deste lote. Recarregar a página sem conexão não é suportado. Produção NO-GO.
