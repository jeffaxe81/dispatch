# #253 — aceite técnico de integração HTTPS em laboratório

22/12/2026 BRT (23/12 UTC). **NO_GO de produção mantido.** Central `d03803e59373c94beeb4b4b8765d43a9bb79986c`; Mobile `d059ca98ac8188461c3a4c79355e77185ab77004`; harness de teste `bdf87ae9518ceb75b13c06a2d4e729cb9dcac2ab`. Branch isolada `test/253-tenant-pwa-https-20261222`; sem mudança funcional, migration de produção, merge ou deploy.

## Evidência oficial

[CI 51226308956 / job 158228452228](https://github.com/jeffaxe81/dispatch/actions/runs/51226308956/job/158228452228) SUCCESS, **1/1 arquivo; 1/1 cenário PASS**, 23/12 02:17 UTC. Marcadores reais nos logs: AXD_PWA_TENANT_REVOCATION_HTTPS_PASS e AXD_TENANT_HTTPS_PAIR_PASS central=d03803e59373c94beeb4b4b8765d43a9bb79986c mobile=d059ca98ac8188461c3a4c79355e77185ab77004 harness=bdf87ae9518ceb75b13c06a2d4e729cb9dcac2ab. Chrome real, MySQL 8.4 descartável com schema inicialmente vazio, raiz TLS efêmera confiável, verificação de certificado não confiável negado, cookies Secure/HttpOnly/SameSite=Lax, PWA e rootRouter oficiais no mesmo origin, apenas dados sintéticos.

## Cobertura cumulativa da issue
- [x] Composição real do rootRouter: não duplicar tenant.selection; login, auth.me, tenant.selection, access.me, incidents.list.
- [x] Cenário anterior [F06 HTTPS](https://github.com/jeffaxe81/dispatch/actions/runs/51219330656) e [replay manual](https://github.com/jeffaxe81/dispatch/actions/runs/51219419250) aprovados no par histórico; preservados, não repetidos.
- [x] Seleção multiempresa para administrador sintético (duas organizações autorizadas; seleção explícita de cada tenant) e agente comum com uma organização/equipe.
- [x] HTTP 403 ao consultar tenant cruzado com cookie válido; HTTP 401 e auth.me nulo para sessão antiga após troca real de equipe e organização via updateOperationalUser, com sessão administrativa sintética autorizada e trilha de auditoria.
- [x] Revogação durante consulta da PWA: resposta HTTP 200 real de A capturada e com entrega retardada; consultas irmãs retomadas depois da revogação retornam 401; UI limpa ocorrências anteriores, desabilita ações e não restaura dados ao tentar liberar resposta antiga (abortada ou descartada), nenhuma mutação de ocorrências/GPS. Não confundir com prova de revogação no meio de uma execução SQL de servidor: o teste retarda entrega da resposta já produzida.
- [x] Novo login após troca mostra somente equipe B, tenant A negado, cookie antigo negado também em B; logout invalida novo cookie.
- [x] Expiração de JWT persistido e recusas de autorização anteriores: [R004 51224636144/job 158222801683](https://github.com/jeffaxe81/dispatch/actions/runs/51224636144/job/158222801683) 37/37 PASS; teste checks PWA real rootRouter login, tenant scope, revoked reconnect and GPS denial aprovado no SHA Central 9ba9081. Comparação 9ba9081→d03803e: 0 arquivos alterados (merge commit). Não somar como testes do novo harness.
- [x] Sem necessidade de correções funcionais: cenário direcionado passou na primeira execução; alteração apenas em fixture/workflow. Log sanitizado sem credenciais ou coordenadas reais.
- [ ] Aceite independente de segurança e homologação institucional externa/física, distribuição operacional e gates do APK/GPS nativo, não realizados.

Conclusão: lacuna técnica HTTPS automatizada da #253 coberta no par oficial consolidado. Não afirmar aceite institucional, produção autorizada ou ausência de todas as falhas de outros lotes. Issue aberta somente para aceite externo/independente quando exigido. Não repetir provas aprovadas sem regressão comprovada.
