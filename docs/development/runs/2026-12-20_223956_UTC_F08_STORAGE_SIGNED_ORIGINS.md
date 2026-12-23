# F08/F11 — origens e redirecionamentos de armazenamento assinado

- UTC: 2026-12-20_223956_UTC
- Requisito: AXD-REQ-000004 / AXD-REQ-000005
- Central: `integration/master-30-frentes`; base `ebfc0ada3315de75ec7e1d66ac033e75161792b0`; correção `bbe00e6a80418f6e99206fea46dd86f788209ca5`.
- Mobile (somente consulta): `9bc548c46fa0902734a3f7d08b170f8765581216`. Main Central permaneceu `ce5c57c3675fea9e8962d17f3d5af7c5e96fe052`. Nenhum merge ou deploy.

## Falha comprovada

Em `server/storage.ts`, presign PUT seguia redirecionamentos, aceitava qualquer `url` da resposta e PUT seguia redirecionamentos. Reproduzido localmente com dois servidores HTTP estritamente em loopback e bytes sintéticos: versão anterior enviou o conteúdo a uma origem não autorizada e seguiu 307 para um segundo destino. Signed GET já proibia redirect na chamada de presign, mas retornava a URL sem validação central; o ramo público autorizado do proxy poderia emitir 307 com a URL retornada.

## Correção

- Política compartilhada em `server/storageOriginPolicy.ts`: origens HTTPS exatas, sem userinfo, fragmento ou wildcard; Forge HTTPS permitido implicitamente, origens adicionais separadas por operação. HTTP apenas para o loopback específico do smoke MySQL isolado sob NODE_ENV=test e SESSION_AUTH_MYSQL_SMOKE=1.
- `server/storage.ts`: validação do endpoint Forge antes de enviar a credencial, validação de URL assinada antes do PUT/retorno GET, redirect:error em presign/PUT, cache:no-store; omite corpo de erro do provedor. PUT não recebe credencial Forge. Chave e URL interna preservadas.
- `server/verifiedEvidenceDownload.ts`: reutiliza política inclusive no consumidor verificado; não altera autorização pós-I/O nem hashing de evidências.
- `.env.example`: nova variável `BUILT_IN_FORGE_UPLOAD_ORIGINS`, origens exatas separadas por vírgula. Se provedor de objetos utiliza origem diferente de Forge, operador deve permitir explicitamente a origem de upload no ambiente de homologação; allowlist de download não concede upload. Não foi alterado ambiente produtivo.
- `server/storage.test.ts`: regressões negativas e positivas; workflow MySQL também monitora alterações futuras na política.

## Evidência local

Node 24.24.0: parse TypeScript (stripTypeScriptTypes e SourceTextModule) 4/4 PASS. Probe isolado com fetch nativo e servidores HTTP efêmeros locais (sem MySQL, sem provedor real), resultado 10/10 PASS: reprodução original de destino não autorizado e 307; negativas novas de evidência, foto, GET assinado, 307 de presign e PUT; controle positivo loopback; separação das listas/HTTPS/porta/credenciais/fragmento; negativa HTTP em produção. Probe finaliza/cancela servidores; nenhum dado real. Novos testes Vitest foram versionados, não executados localmente por ausência de dependências; typecheck, suíte integral e MySQL 8.4 aguardam CI.

## GitHub Actions

- Qualidade anterior [50680871162](https://github.com/jeffaxe81/dispatch/actions/runs/50680871162) confirmada PASS integral; não reexecutada.
- [Qualidade 50689823710](https://github.com/jeffaxe81/dispatch/actions/runs/50689823710), job 156414246577: IN_PROGRESS; runner 156414246272 PASS. Recuperação 156414246557 IN_PROGRESS.
- [Sessões/Storage 50689823709](https://github.com/jeffaxe81/dispatch/actions/runs/50689823709), job 156414246468: IN_PROGRESS (MySQL em inicialização).
- Sem novo gatilho manual ou workflow de deploy. Confirmar resultado pelo SHA funcional.

## Riscos residuais / próximo passo

PENDING: homologação CI do novo SHA e configuração/validação do provedor institucional real. A origem permitida continua sendo uma relação de confiança: não é pin de DNS ou prova de integridade criptográfica; logo público ainda pode redirecionar para destino de download autorizado. Fotos não têm digest imutável, portanto a integridade criptográfica continua pendente e deve ser avaliada com migração e compatibilidade legada separadas. Não alterar main/produção. Gate V1.0 NO-GO externo.
