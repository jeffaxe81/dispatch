# F03 — Issue Central #265 — invalidação do cursor após falha de continuação

Registro: 23/12/2026 (BRT); 24/12/2026 (UTC). Branch: `integration/master-30-frentes`.

## Escopo e reprodução

Baseline da Central: `d9b422e1436fabbf596843348563a6c1a62a639d`.
Após reconhecer o cursor de uma consulta autorizada e o escopo correspondente, o paginador podia deixar o snapshot reutilizável quando a leitura de linhas ou a segunda autorização falhava. A reautorização pode lançar um erro de revogação de acesso; não se deve permitir a retomada do cursor falho.

Reprodução local em Node 24, executando TypeScript com node:test e adaptação exclusivamente dos imports do Vitest: 7/9 aprovados, 2/9 reprovados (rejeição da reutilização ausente).

## Correções

- `601445bc9ae7571fb200b8baa581078ef0781136`: invalidar a continuação correspondente se leitura ou reautorização lançar erro, preservando o erro original. Não invalidar snapshots de terceiros em caso de cursor adulterado ou escopo divergente.
- `380817d3536ea800ec0713f2a18a2ad447cba7c7`: testes de regressão da falha de leitura e da revogação/erro na reautorização, com verificação de cursor inválido e nova consulta válida.

## Validação

- Reexecução local do arquivo de testes: **9/9 PASS**, inclusive 2 novas regressões. Execução adaptada ao node:test não substitui a CI Vitest integral.
- Central: [Qualidade 51485768801](https://github.com/jeffaxe81/dispatch/actions/runs/51485768801), em andamento na coleta, SHA `380817d3536ea800ec0713f2a18a2ad447cba7c7`.
- Mobile: [Mobile quality 51485123793](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51485123793) SUCCESS; [Android APK 51485123716](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51485123716) PENDING na coleta, sem novo push funcional Mobile para preservar a matriz.
- Main Central `288f6addecc72296ebfc802a0d4dafbdeade29b5` e main Mobile `e1cc3738fbe33140b11e629238a812491c754f5f` verificadas e preservadas.

## Limites / próximo checkpoint

#265: correções de código e regressões locais concluídas neste lote; CI e homologação ponta a ponta/multi-instância permanecem distintas.
#253: nenhuma nova falha comprovada neste lote; não repetir correções já registradas.
#266: proteção de taxa já documentada; não alterar política de retenção sem definição autorizada, nem declarar homologação de capacidade sem evidência real.
Aguardam-se a CI da Central, a matriz Android, os testes físicos/institucionais e as condições HTTPS externas. Sem merge, sem deploy. **NO_GO produção**.
