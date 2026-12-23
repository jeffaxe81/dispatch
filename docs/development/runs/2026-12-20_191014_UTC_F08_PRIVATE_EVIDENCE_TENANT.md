# F08 — autorização de download de evidências

Execução `2026-12-20_191014_UTC`, branch `integration/master-30-frentes`. Central base `7cde34f68890b6a749cf49f8f68831a41723195f`, correção `010e2df2b720667454578675d23068406ac311da`. Mobile `9bc548c46fa0902734a3f7d08b170f8765581216` preservado.

## Evidência e causa
O proxy Express verificava occurrences.view e, se havia equipe atual, assertTeamScope sem tenant. getStoredObjectAuthorization não retornava o vínculo explícito da empresa da ocorrência. Assim a leitura não aplicava a fronteira organizacional e o grant limitado podia alcançar ocorrência sem equipe. Descoberta por inspeção; não foi feito acesso real a dados de usuários.

## Correção
Vincular objeto ao tenant persistido com left join; falhar fechado se o vínculo não existir. Validar o tenant proprietário ativo e autorizado com requireActiveTenant, respeitar eventual seletor da requisição e usar assertTeamScope com tenant ou assertOrganizationPermission nas ocorrências não atribuídas. Preservar a verificação de hash e o fluxo de foto própria. A checagem é anterior ao I/O de storage; revalidação de autorização após I/O e o grant no limite de escrita de evidência permanecem temas separados para revisão.

## Arquivos e testes
- server/dbLegacy.ts
- server/_core/storageProxy.ts
- server/storageProxy.test.ts
- scripts/security/storage-http-mysql-smoke.ts
- Node 24.24.0: stripTypeScriptTypes + vm.SourceTextModule, PARSE_PASS 4/4; comparação remota confirmou arquivos integrais. Não há MySQL/Docker no executor local.
- Vitest e smoke CI exigidos, não substituir por mocks ou inferir aprovação.


## 2026-12-20 · F08 — download privado de evidências e tenant proprietário
[Relatório](runs/2026-12-20_191014_UTC_F08_PRIVATE_EVIDENCE_TENANT.md). AXD-REQ-000004. Homologação anterior [Qualidade 50658387931/job 156315447645](https://github.com/jeffaxe81/dispatch/actions/runs/50658387931/job/156315447645) PASS 4.853/4.853, 436/436 suítes, TypeScript, segurança, build Docker e recuperação. Central funcional `010e2df2b720667454578675d23068406ac311da`: proxy de evidências não verificava tenant proprietário e dispensava escopo integral em ocorrências sem equipe. Correção: obter organização pelo vínculo incident_tenant_scopes; negar referência sem vínculo, empresa inativa/fora do escopo, cabeçalho contraditório, equipe transferida e grant restrito de leitura sem equipe. Links de download sem header continuam válidos quando titular autorizado, foto de perfil inalterada. Três testes unitários novos e smoke HTTP/MySQL ampliado com duas empresas, alteração de vínculo, escopo de equipe e escopo integral. Parse TypeScript 4/4 PASS local; Vitest e MySQL real PENDING na coleta. CI novo: [Qualidade 50667659773](https://github.com/jeffaxe81/dispatch/actions/runs/50667659773), [Sessões e Storage 50667659796](https://github.com/jeffaxe81/dispatch/actions/runs/50667659796), [R004 50667659798](https://github.com/jeffaxe81/dispatch/actions/runs/50667659798). Confirmar resultados antes de nova alteração funcional. Mobile preservado, Android anterior não repetido, gates externos NO-GO.


Commit documental apenas usa skip ci para não interromper as execuções do SHA funcional. Não altera configuração de CI, guardas ou autorização produtiva.
