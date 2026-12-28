# Lote 1 — #297 F07 D4: quatro laboratórios MySQL de navegador

- Branch exclusiva: `integration/master-30-frentes`. Central inicial `636452895c4bfa5336add5d0584037f583cc4966`, correção publicada `07d209f13c9fa3a99fe5cd35db0e6920ad4c85d3`. Main verificada sem alteração: `73a63aaa807c46d6805522ad0672c2fa7ac8a7f0`.
- Mobile integração `33414e4b41fd172080fbfcfff4c176faef42ac19`, main `e1cc3738fbe33140b11e629238a812491c754f5f`, árvore limpa, sem alteração. Checkouts iniciais limpos.
- Evidência anterior: [#297 D4](https://github.com/jeffaxe81/dispatch/issues/297#issuecomment-8166510390), Gitleaks 12 localizações históricas; quatro workflows GL-02–GL-05 mantinham credenciais fixas de MySQL descartável. Sem divulgação/rotação institucional, sem reescrita ou supressão.
- Correção: `.github/workflows/{manual316-captures,incident-cursor-pwa-https,tenant-pwa-https,gps-pwa-https}.yml`: duas credenciais aleatórias a cada execução, máscaras, container MySQL 8.4, porta efêmera somente 127.0.0.1, readiness autenticada, URL única às duas variáveis, cleanup EXIT. Copiado o padrão R004 já executado; portas/segredos descartáveis não equivalem a credenciais produtivas.
- Preservados triggers, permissões, pins Central/Mobile, CA/TLS, etapas e corpo original de testes, marcadores e gates; nenhum runtime, manifesto produtivo ou scanner alterado.
- Regressão `server/ephemeralBrowserMysql.test.ts`: adaptador local Node 24 (somente import de Vitest substituído por node:test) RED 0/4 e GREEN 4/4; YAML analisado via PyYAML, bash -n 4/4, comparação programática do corpo original, steps, pins, triggers e permissões 4/4, git diff --check PASS. Sem Docker local; MySQL/HTTPS reais aguardam CI. Commit remoto conferido, arquivos iguais aos locais.

## CI
Baseline Central: [Qualidade 52400620937](https://github.com/jeffaxe81/dispatch/actions/runs/52400620937) SUCCESS (3 jobs, proposta R7 SKIPPED); [scanners 52400620940](https://github.com/jeffaxe81/dispatch/actions/runs/52400620940) FAILURE (Semgrep, Checkov, Gitleaks).
Mobile HEAD: [Quality 51716270489](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51716270489) e [Android 51716270463](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51716270463) SUCCESS.
Correção: [Qualidade 52402591608](https://github.com/jeffaxe81/dispatch/actions/runs/52402591608), [Scanners 52402591657](https://github.com/jeffaxe81/dispatch/actions/runs/52402591657), [Manual 52402591618](https://github.com/jeffaxe81/dispatch/actions/runs/52402591618), [Cursor 52402591659](https://github.com/jeffaxe81/dispatch/actions/runs/52402591659), [Tenant 52402591627](https://github.com/jeffaxe81/dispatch/actions/runs/52402591627), [GPS 52402591631](https://github.com/jeffaxe81/dispatch/actions/runs/52402591631), todos IN_PROGRESS na coleta. Não declarar aprovação antes dos resultados.

## Outras três frentes do lote 1
- F284: errata v3 e D8–D11 aguardam aceite específico; sem implementar recibo/fila ou mudar TTL/confirmação sem decisões. Proposta: 24 h sem expurgo, TTL 15 min e limite 10, apenas incidents.transition, metadados mínimos e revalidação sessão/escopo, confirmação manual.
- #266: F281 3/3, F282 39/39, F283 7/7, R004 42/42 anteriormente comprovados em laboratório, não repetidos; retenção D1–D7 e atribuição de legado dependem de decisão/validação, sem expurgo. Homologação física e operacional pendente.
- #273: roadmap futuro, sem gateway IA nem novo endpoint; não bloqueia V1.0.
- #297/#266/#273 abertas. GLOBAL NO_GO; sem merge, deploy, alterações de main ou gates.
