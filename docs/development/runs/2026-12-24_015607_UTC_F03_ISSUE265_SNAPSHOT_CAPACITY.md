# F03 / #265 — Capacidade do paginador de ocorrências

Data: 23/12/2026 BRT / 24/12/2026 UTC. Central branch `integration/master-30-frentes`; baseline `cb23443dc38efbc74cd693ad248a43bd66462fd7`. Mobile preservado em `8646a4f5a6c6de267981eee03536755d2ee3f1a9`.

## Evidência do lote anterior

[Qualidade 51485768801 / job 159109121856](https://github.com/jeffaxe81/dispatch/actions/runs/51485768801/job/159109121856) SUCCESS no SHA `380817d3536ea800ec0713f2a18a2ad447cba7c7`. Logs: 447/447 arquivos, 5062/5062 testes, incluindo incidentSnapshotPager.test.ts 9/9, build e imagem Docker aprovados. Diagnóstico do runner e homologação isolada da imagem de recuperação SUCCESS. Job de proposta de dependências SKIPPED (não contabilizado como aprovado).

## Falhas reproduzidas

- Consultas que já retornaram a página final mantinham todos os slots até 120s; no limite de 64 snapshots, uma nova consulta falhava mesmo com um slot concluído.
- Uma consulta pode iniciar antes do vencimento dos 64 snapshots existentes, mas executar SQL/autorizações depois dele. A coleta anterior à leitura não liberava os snapshots expirados nesse intervalo, causando recusa da nova consulta.

## Correção e validação

- `42067156d3b10940da40fe1b9ec630c2764cb37f`: marca conclusão somente após retorno de página final válido; mantém retry enquanto houver capacidade. Recoleta vencidos no momento de admissão; quando cheio, libera somente um snapshot concluído. Se todos estão ativos, mantém negativa e limite de 64. Não muda TTL, escopo, assinatura, limites de tamanho, ordem ou autorização. Um cursor concluído poderá expirar antecipadamente sob pressão.
- `4b2f5acbe07d5e95f0f7d69390e257997da98233`: três regressões no Vitest: reaproveitamento de concluído protegendo 63 ativos; negativa quando todos ativos; vencimento durante seleção assíncrona.
- Teste local: Node v24.24.0 com TypeScript nativo e adaptação dos dois imports (Vitest para node:test, extensão .ts). Antes: 10/12 PASS, 2 FAIL. Depois: **12/12 PASS**. Comando `node --test pager_capacity_probe/incidentSnapshotPager.test.ts`. A CI integral e homologação MySQL real não são substituídas pelo teste isolado.
- Nova [Qualidade 51486829439](https://github.com/jeffaxe81/dispatch/actions/runs/51486829439) QUEUED na coleta.
- Mobile [Qualidade 51485123793](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51485123793) SUCCESS. [Android 51485123716](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51485123716): APK debug SUCCESS; API 34/35 IN_PROGRESS; API 36 QUEUED na coleta. Nenhuma mudança Mobile para preservar a matriz.
- Main Central `288f6addecc72296ebfc802a0d4dafbdeade29b5`; main Mobile `e1cc3738fbe33140b11e629238a812491c754f5f`; sem merge/deploy.

## Próxima etapa e limites

Confirmar CI do lote, concluir emuladores e homologação de rede/integração #253/#265/#266. Persistência distribuída de snapshots não implementada neste lote; store continua por processo, feature flag preservada e aceitação de capacidade real pendente. Manter autorização, testes físicos/institucionais, HTTPS externo e retenção LGPD como gates independentes. **NO_GO produção**.
