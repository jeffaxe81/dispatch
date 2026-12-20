# ALRT — concorrência de reservas no receptor

- Base Central: `ab894d7765d5a7bd3577630442d43846a174e575`; branch `integration/master-30-frentes`.
- Requisito: AXD-REQ-000004.
- Falha comprovada por inspeção: `GET_LOCK` e `RELEASE_LOCK` via pool não garantiam a mesma sessão física; aquisição reentrante permitia duas reservas no mesmo limite e a liberação podia ocorrer em outra sessão.
- Correção: checkout exclusivo da conexão antes da aquisição; consultas de contagem, reserva e retenção autocommit na conexão; validação do retorno de liberação; descarte da sessão se não houver confirmação. Janela fechada-aberta e timestamp explícito da reserva.
- Teste R004: oito chamadas distribuídas em dois pools de capacidade 1, limite global 1, uma reserva, sete negativas, liberação do lock e admissão na próxima janela. Teste de sintaxe Node local PASS; execução MySQL 8.4 e qualidade do novo candidato PENDING.
- Qualidade anterior: [50634288742](https://github.com/jeffaxe81/dispatch/actions/runs/50634288742) PASS (4848/4848 testes, 435/435 suites).
- Android anterior: [50631640979](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/50631640979), APK/API35/API36 PASS; reexecução exclusiva do job API34 chegou a `GPS_RELAUNCH_UNSTABLE` (job 156263756549) FAIL, investigação PENDING.
- Sem alterações em main ou produção; gate V1.0 NO-GO.
