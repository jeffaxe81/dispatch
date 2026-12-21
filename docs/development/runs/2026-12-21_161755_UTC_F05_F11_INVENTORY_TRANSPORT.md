# F05/F11/F20 — proteção de transporte HTTP Inventário
- UTC: 2026-12-21 16:17:55; branch única `integration/master-30-frentes`.
- Base Central `d42fb2b7658d2882bac1f713b8147f83ca2028dc`; commit funcional `df2ba7c0cdb9d27df4bf48db55dec5bf16192939`; Mobile HEAD `df1ccca637d2d94908c0bc2568c584bd203ae26b` preservado.
- Requisitos AXD-REQ-000004/000005/000006; DISPATCH-REAL-02.

## Evidências e causa
A rota de Inventário registrada em rootRouter usa assetInventoryClient. O cliente usava fetch padrão com redirecionamento automático, inclusive identidade nos cabeçalhos e POST de vínculo de ocorrência. Com dois servidores HTTP reais somente em 127.0.0.1, dados sintéticos: 302 GET alcançou outro servidor com cabeçalhos, 307 POST alcançou outro servidor com cabeçalhos e corpo. Um fetcher controlado que entregava cabeçalhos e ignorava abort no stream JSON deixou a chamada sem resultado após o limite configurado. Identificador '..' chegava ao fetcher porque encodeURIComponent não codifica os pontos; parser HTTP normaliza segmentos. Probe na base: 1 PASS positivo, 4 FAIL. Nenhum contato com provedor externo real, nenhum dado institucional.

## Implementação
- server/assetInventoryClient.ts: redirect manual em todas as chamadas, negar 3xx e respostas já redirecionadas; erro controlado request_failed não retryable; deadline único engloba cabeçalhos e JSON; cancelar timer e sinal no finally; rejeitar exatamente '.' e '..' antes de construir caminhos (mantidos identificadores escapados restantes).
- server/assetInventoryClient.test.ts: servidor local real para GET 302/POST 307 sem hits no redirecionamento e caso positivo direto; JSON bloqueado com deadline; dot segments nas três operações e ID válido com barra escapada.
- Teste local Node 24.24.0: probe com a versão corrigida 5/5 PASS, nenhum hit no destino; parse por stripTypeScriptTypes/SourceTextModule PASS nos dois arquivos. Não confundir transporte controlado com provedor institucional. Vitest e build real pendentes de conclusão do workflow.

## CI e gate
- [Qualidade 50844057101/job 156923493368](https://github.com/jeffaxe81/dispatch/actions/runs/50844057101/job/156923493368): segurança e TypeScript PASS; testes/build em execução/pendente. Runner PASS. Recuperação em execução. R7 opcional skipped.
- Não executar novamente a matriz Android e MySQL histórica sem necessidade; o candidato anterior foi homologado integralmente no seu escopo. Nenhuma alteração Mobile, main ou deploy. Gates externos Central 0/3, Mobile 0/4 e aceite/revisão pendentes. Produção NO_GO. Próxima ação: verificar os testes/build do SHA corretivo e revisar escopo de autorização do Inventário em lote separado, somente falhas comprovadas.


### 2026-12-21 16:21 UTC — conclusão do workflow corretivo
[Qualidade 50844057101/job 156923493368](https://github.com/jeffaxe81/dispatch/actions/runs/50844057101/job/156923493368) SUCCESS no SHA `df2ba7c0cdb9d27df4bf48db55dec5bf16192939`: 437/437 suítes e 4907/4907 testes (logs 16:19:58 UTC), incluindo 7/7 assetInventoryClient.test.ts; segurança, TypeScript, build, empacotamento Docker PASS. Recuperação isolada job 156923493840 e diagnóstico runner 156923493925 PASS; R7 opcional skipped. Homologado o escopo do cliente HTTP contra fixtures, não o provedor real. Sem repetição da matriz Android ou R004 aprovadas; gates externos e produção NO_GO. Próxima prioridade: revisão de autorização e escopo efetivo do Inventário, somente correções comprovadas.
