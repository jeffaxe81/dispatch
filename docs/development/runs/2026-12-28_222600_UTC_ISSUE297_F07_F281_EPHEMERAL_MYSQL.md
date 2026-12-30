# #297 F07 — credencial efêmera no laboratório F281

- Data UTC: 2026-12-28. Central `integration/master-30-frentes`.
- Baseline `e59bae103a1eeee20ff2d358cedd15e108bcd7ea`; correção `b785adb1a7cc35b93cbb5ed09b987f9b83f772b9`.
- Main observada `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`; Mobile integração `33414e4b41fd172080fbfcfff4c176faef42ac19` e main `e1cc3738fbe33140b11e629238a812491c754f5f` não alterados nesta execução.
- Escopo exclusivo: novo sinal histórico do Gitleaks no workflow já existente F281. Não alterados runtime, API, schema, retenção ou dados reais.

## Falha e correção
[Scanners 52397792129](https://github.com/jeffaxe81/dispatch/actions/runs/52397792129), Gitleaks: 12 sinais, incluindo o novo `generic-api-key` em `.github/workflows/v1-gps-retention-mysql.yml:27` (commit `268f5f6`); o contexto é a configuração de root do serviço descartável MySQL, não uma credencial institucional verificada. Havia ainda configuração fixa do usuário de teste e publicação de porta no runner. Não reproduzir valores.

No arquivo do workflow, gerar dois valores aleatórios independentes por execução (OpenSSL), mascará-los, iniciar MySQL 8.4 descartável com variáveis de ambiente de processo e publicação de porta efêmera em 127.0.0.1, validar binding, aguardar prontidão autenticada no schema e usuário exclusivos F281, passar a URL mascarada somente ao processo de teste e remover o contêiner via trap EXIT. O workflow mantém os gates de branch, SHA exato, opt-in, usuário/schema dedicados, real MySQL 8.4 vazio/migrado, resultado 3/3 e marcador obrigatório. Nenhum segredo persistido/rotacionado em provedor; nenhuma reescrita de histórico. Docker local indisponível; teste real em Actions.

## Verificação

| Evidência | Resultado |
|---|---|
| YAML parse (PyYAML BaseLoader), bash -n, asserções de isolamento e diff --check | PASS local (estrutura; não prova MySQL) |
| [F281 52398416001](https://github.com/jeffaxe81/dispatch/actions/runs/52398416001) · job 162080381999 | SUCCESS 3/3, 0 skip, marcador AXD_F281_MYSQL_PREVIEW_PASS |
| [Qualidade 52398416067](https://github.com/jeffaxe81/dispatch/actions/runs/52398416067) · job 162080491209 | SUCCESS; Vitest 5.178/5.178, 460/460 arquivos, Node 8/8 + 5/5 + 7/7, TypeScript, build e empacotamento Docker; imagem de recuperação SUCCESS; proposta R7 SKIPPED |
| [Scanners 52398417864](https://github.com/jeffaxe81/dispatch/actions/runs/52398417864) | FAILURE por achados, 0 erros técnicos; Gitleaks 12 sinais nas mesmas localizações históricas, Checkov 3 iguais, Semgrep 1.566 (11 segurança nas mesmas localizações, 303 boas práticas, 123 correção, 1.129 portabilidade), 1.484 arquivos |

A qualidade 52397791943 do commit documental anterior foi cancelada pela concorrência; não é usada como evidência de PASS. A nova execução do commit corretivo é a evidência válida. A redução do risco no candidato atual não apaga o apontamento histórico; verificação de provedores e rotação/invalidação institucional ainda pendentes onde aplicável. Não suprimir scanner nem alterar os dois `CKV_GHA_7` aceitos na decisão D3 ou o residual Docker ARG com digest mitigado já documentado. A triagem Semgrep anterior permanece válida nas localizações de segurança observadas, sem novas correções alegadas.

## Status e próxima ação

[Comentário na #297](https://github.com/jeffaxe81/dispatch/issues/297#issuecomment-8166285855). F07 **NO_GO**, #297/#266 abertas, #273 adiada, #326 não reabrir sem regressão. F281–F283 PASS no recorte laboratorial; F284 D8–D11 dependem de aceite explícito, F285 externo. Próximos passos: confirmar rotação/invalidação com donos dos provedores quando aplicável, confirmar parâmetros da fila offline e iniciar F284 em laboratório. GLOBAL NO_GO; sem merge, deploy, expurgo.
