# F08/F11 — integridade criptográfica de fotos privadas

- UTC: 2026-12-20_233215_UTC; requisitos AXD-REQ-000004/000005.
- Central branch `integration/master-30-frentes`; base `5b13c876915e16a70424045aa17269be414afd6c`; funcional `e781ef9fa808570f62b8a8e3f37b2c781d0be94d`.
- Mobile consultado: `9bc548c46fa0902734a3f7d08b170f8765581216`. Main Central `ce5c57c3675fea9e8962d17f3d5af7c5e96fe052`. Nenhum merge, deploy ou alteração no Mobile.

## Falha reproduzida e decisão

O download privado anterior validava tipo, limite e assinatura do arquivo, mas aceitava objeto substituído por outro de mesmo tamanho e assinatura. O probe HTTP real com dados sintéticos em loopback reproduziu a entrega da imagem modificada. A reserva durável existente não tinha tamanho/hash; confiar na hash calculada a partir do próprio objeto lido não resolveria a lacuna. A origem do digest deve ser os bytes de upload decodificados e autorizados pelo servidor.

## Correção

- Migration 0032 adiciona colunas nullable `content_sha256` e `byte_size` em `profile_photo_upload_attempts`, com schema e journal. Sem backfill especulativo, sem alteração dos dados de fotos legadas.
- Antes do PUT, registra SHA-256 e tamanho na reserva, e exige correspondência exata com chave e proprietário antes de publicar a referência.
- Leitura resolve a reserva por chave exata e proprietário. Aceita apenas reserva committed; nega ambiguidade e metadados parciais/invalidos. Fotos históricas sem reserva ou com ambas as colunas nulas de reserva antiga mantêm validação de MIME, assinatura e limite; não são declaradas criptograficamente verificadas. Não expõe hash ao navegador.
- Download de fotos novas verifica comprimento esperado e SHA-256 antes de entregar qualquer byte; revalidação final em MySQL com leitura bloqueante confirma a mesma reserva e metadados junto ao proprietário, referência e sessão. Proteção contra mudança de digest durante GET; sem lock em GET.
- Regressões unitárias e smoke contendo upload por escritor backend autenticado, substituição de mesmo tamanho/assinatura, metadado incompleto e alteração concorrente durante I/O. Nenhuma mudança nas rotas ou no contrato de cliente.

## Evidência local

Node 24.24.0 parse TS 8/8, journal JSON OK. HTTP nativo loopback 7/7: reprovação comprovada original (entrega de bytes substituídos); nova versão nega substituição, aceita conteúdo exato, nega truncamento/overrun streaming sem Content-Length, preserva caminho legado e nega metadado inválido antes do presign. Sem MySQL/Docker/dependências de Vitest locais; a suíte, typecheck e banco real serão verificados no CI. Dados sintéticos apenas.

## CI

- Qualidade anterior [50689823710](https://github.com/jeffaxe81/dispatch/actions/runs/50689823710): PASS integral confirmado, sem reexecução.
- Novos workflows automáticos do SHA funcional: [Qualidade 50695128632](https://github.com/jeffaxe81/dispatch/actions/runs/50695128632), [Sessões/Storage 50695128656](https://github.com/jeffaxe81/dispatch/actions/runs/50695128656), [R004 50695129438](https://github.com/jeffaxe81/dispatch/actions/runs/50695129438), [Turnos 50695128647](https://github.com/jeffaxe81/dispatch/actions/runs/50695128647), [Autenticação Mobile 50695128630](https://github.com/jeffaxe81/dispatch/actions/runs/50695128630). PENDING na primeira consulta; não são reexecuções manuais de homologações anteriores.

## Riscos residuais

Fotos antigas sem digest confiável continuam não verificadas criptograficamente; para elevar segurança, realizar substituição por upload confiável, sem reconstruir digest automaticamente do provedor. A tabela local e sua integridade continuam pressuposto de confiança; não protege caso o banco seja adulterado. Operador deve aplicar migration junto ao código em homologação; não publicar produção. Provedor institucional não testado. Próximo: confirmar resultados e corrigir falhas comprovadas; gate externo NO-GO.
