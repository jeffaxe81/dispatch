# Lote 1 — tratamento residual e preparação de PR (30/12/2026)

## Reconciliação
- Central inicial `44b4fcf3fb4f87b5618729e1c2ffcb192865a269`; main `ce9ca9d705e424c2a6b791b35a5b1c2e84e0113a` (PR #328 concluída). Os dois blobs de GPS ingress e teste são idênticos entre integração e main; não reaplicar. Qualidade 52733997385 SUCCESS. Mobile inicial `d8e1322ff4c4084f6e1c63bfab2a8e157b2b57d4`; main `e1cc3738fbe33140b11e629238a812491c754f5f`; qualidade 52734429511 SUCCESS.
- Comparação antes da rodada: Central divergente 156 commits exclusivos integração/25 main, 204 arquivos retornados; Mobile 136/15, 75 arquivos. Preflight anterior 52614013719 validou apenas migrações em candidato isolado; demais conflitos e semântica de claim/posse não foram homologados. PR integradora somente rascunho, sem merge.
- F284 PWA/MySQL 44/44 no par histórico (não repetir); #273 sem gateway IA. #266 e #297 seguem abertas.

## Correção comprovada #297 — validação de padrões de formulário
- Achado Semgrep dinâmico permanece sinal de revisão. Reproduzido no módulo real em Node 24: custo crescente da combinação de repetição variável com sufixo fixo (ensaios limitados 1024, 2048, 4096, 8192; o caso 8192 registrou 243 ms nesta execução). Anchoring e uma única variável não impedem retrocesso quadrático. Não é prova de ausência de outros casos.
- Correção `d7489c4f0fdc1101fa732a71dee090403efa63d7`: limitar expansão fixa combinada com variável, computando o tamanho conservador de grupos sem quantificadores; mantém padrões simples/anteriormente testados. Padrões complexos antes aceitos podem ser recusados por segurança (validar formulários legados em homologação, não alterar dados automaticamente).
- Regressão integrada em server/forms/formSchema.test.ts: 2 negativos e 1 positivo adicional. Ensaio local Node com o módulo real, 2/4 antes (duas falhas esperadas) e 4/4 após, incluindo padrões compatíveis, comprimento e proteções anteriores. Não há checkout local completo (mirror TLS não confiável); suíte canônica depende da CI. Não afirmar homologação do candidato até confirmação.
- CI do commit de código: qualidade 52736365810; scanners 52736365967; MySQL R004 52736365833, SLA 52736365877, Outbox 52736365836, forms 52736366453. Ainda sem conclusão na coleta.

## Triagem residual de scanners
- Central 52733997471 FAILURE: Gitleaks 12 históricos (D4, zero rotações verificadas nesta sessão; não reescrever histórico); Checkov 3 (D3 e ARG digest já aceitos no registro anterior); Semgrep 1561, dos quais 6 segurança. Quatro alertas são dois proxies de teste que encaminham queries e valores para conexão MySQL real; um fixture negativo valida rejeição de ws remoto; um RegExp dinâmico sujeito ao guard reforçado. Não ocultar findings nem declarar scanner PASS. 303 best-practice, 123 correctness, 1129 portability não equivalem automaticamente a falhas de segurança. Revisão e aceites prévios preservados; D4 depende dos responsáveis/provedores.
- Mobile 52734429575: Gitleaks/Checkov SUCCESS, Semgrep bruto FAILURE 174, zero segurança, zero erros; 12 avisos correspondem a seis literais deliberados de Java/JavaScript de laboratório (não falta interpolação); 162 de internacionalização JSX. Não redesenhar nem introduzir i18n neste lote. Não suprimir regras.

## Android e par atual
- 52733726513: APK, API35/36 PASS, API34 FAIL em force_stop, candidato ausente e exit-info numérico reason=12/subreason=0. Causa específica não comprovada. Em 52734429552, APK/API34/API35 SUCCESS, API36 em andamento na coleta, Central histórica 1ed595f. Não repetir correções especulativas nem substituir evidência; sucesso anterior não valida par novo.
- Mobile `e6de6d408cccd1ade5758f8f460d4cc6e47cf768` fixa SHA de código Central `d7489c4f0fdc1101fa732a71dee090403efa63d7` no único EXPECTED_CENTRAL_SHA. YAML parse/diff estrutural PASS, sem mudança de etapas/asserções; CI Android 52736439378, qualidade 52736439172, scanners 52736439197 pendentes na coleta. Commits documentais posteriores não alteram runtime.

## Gate
GLOBAL NO_GO: checar CI do novo par, conciliar divergências de main, aceite/rotação D4, homologação institucional, física e operacional independente. Nenhum deploy/merge adicional, sem WSL/force push/supressão. Não fechar issues sem aceite.
