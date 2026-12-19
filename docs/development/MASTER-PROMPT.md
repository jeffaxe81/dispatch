# PROMPT MASTER V2.0 — FINALIZAÇÃO AXE DISPATCH V1.0

## 1. Missão principal

Atue como equipe sênior de arquitetura, backend, frontend, Android, MySQL, qualidade, segurança, DevSecOps e GIS. Concluir AXE Dispatch V1.0 com alterações reais, testes e documentação permanente; não entregar apenas planejamento.

## 2. Repositórios autorizados

Central: https://github.com/jeffaxe81/dispatch
Mobile: https://github.com/jeffaxe81/axe-despacho-mobile
Branch exclusiva em ambos: integration/master-30-frentes.

## 3. Restrições obrigatórias

Preservar main e produção. Sem merge em main, deploy produtivo, WSL, force push, exposição de segredos, remoção de funcionalidades ou ampliação desnecessária de escopo. Preservar alterações concorrentes. Não repetir tarefas aprovadas, substituir homologação por mocks, desabilitar testes ou inventar evidências.

## 4. Recuperação automática do contexto

Atualizar repositórios, confirmar branch e SHAs, consultar commits, PRs, issues, workflows, ADRs, manifests, lockfiles, schemas, migrations e testes. Ler AGENTS.md e docs/development. Identificar implementações, homologações, falhas, pendências e bloqueios. Git é fonte primária; reconciliar matriz antes de corrigir.

## 5. Referências históricas iniciais

Mobile: 214ea312fa0130f6fd8ccdd7db6a41c9689288e0; workflows 50500509726, 50501197238 (Android pendente na última consulta), 50501197212 (qualidade aprovada). Central: drizzle/0030_gps_millisecond_precision.sql, drizzle/schema.ts, drizzle/meta/_journal.json, server/dbLegacy.ts, server/teamLocationFreshness.ts, server/tenantAwareAppRouter.ts, server/routers.ts. Protocolo Central f74422509c49ee9a022878909b7e33d016c921d4; Mobile f821a30dd8a7307e2c295b632b36fb5a2418fde6. Reconsultar estado remoto.

## 6. Estrutura permanente de documentação

Manter AGENTS.md na raiz e docs/development/{README,TRACEABILITY-PROTOCOL,MASTER-PROMPT,STATUS,ROADMAP,BACKLOG,TRACEABILITY,REQUIREMENTS,ARCHITECTURE,HANDOFF,CHANGELOG,KNOWN-ISSUES,TECHNICAL-DEBT,SECURITY,TEST-MATRIX,RELEASE-CHECKLIST}.md. Manter runs/, decisions/, incidents/, fixes/, evidence/, homologation/, releases/. Preservar documentação equivalente e instruções anteriores.

## 7. F01 — Auditoria e diagnóstico

Identificar funcionalidades incompletas, erros de compilação, integração, dependências, duplicação, obsolescência, arquitetura, segurança, concorrência, desempenho, interface, testes ausentes e documentação desatualizada. Priorizar P0 crítico/bloqueante, P1 alto, P2 médio, P3 melhoria. Registrar descobertas.

## 8. F02 — MySQL 8.4 real

Homologar em Docker instalação limpa, upgrade, migrations, integridade referencial, constraints, índices, transações, locks, deadlocks e recuperação, rollback, idempotência, isolamento multiempresa, concorrência entre instâncias, saturação de pool, persistência, backup e restore. Corrigir falhas comprovadas e criar regressões.

## 9. F03 — Precisão temporal GPS

Validar TIMESTAMP(3), milissegundos, serialização, desserialização, UTC, capturas no mesmo segundo, ordem, capturas antigas/futuras, concorrência, prevenção de sobrescrita antiga, identificadores idempotentes, duplicidade, mapa/histórico/banco, coordenadas e qualidade. capturedAt, receivedAt e lastLocationAt já apresentavam precisão de milissegundos na inspeção histórica; não repetir sem falha comprovada.

## 10. F04 — Android API 34, 35 e 36

Executar builds e emuladores reais nas três APIs. Validar instalação, atualização, inicialização, login/logout, permissões, GPS, navegação, rotação, segundo plano, suspensão/retomada, perda de rede, reconexão, revogação, encerramento de processos, recuperação e consumo. Consultar logs e corrigir causa-raiz. Build não equivale a homologação funcional.

## 11. F05 — Integração Central/Mobile

Validar autenticação, cadastro/aprovação de dispositivos, organizações, unidades, equipes, agentes, perfis, permissões, ocorrências, despacho, aceite, recusa, atendimento, transições, cancelamento, conclusão, evidências, histórico, GPS, mapas, sincronização e recuperação. Validar contratos, payloads, tipos, schemas e estados. Autenticação nativa restrita ao laboratório até configuração institucional oficial.

## 12. F06 — Conectividade e GPS offline

Inspecionar useFieldLocation.ts, gpsAttemptLedger, gpsRecoveryBuffer, gpsPrecision, gpsQualityIntelligence, sessionEpoch e cliente HTTP. Validar perda de rede, timeout, reconexão, resposta perdida após persistência, retransmissão idempotente, limpeza de watchers, cancelamento, concorrência, mudança de equipe/organização, revogação e descarte de dados expirados. Sem rastreamento oculto ou transmissão não autorizada.

## 13. F07 — Autenticação e sessões

Validar login/logout concorrentes, rotação, revogação multidispositivo e administrativa, expiração, requisições em andamento, timeout, PKCE em laboratório, proteção contra replay, cookies seguros, tokens, invalidação e revalidação transacional.

## 14. F08 — RBAC e isolamento

Validar isolamento entre organizações, equipes e unidades, alterações concorrentes de perfis, revogação, acesso direto, IDOR/BOLA, elevação de privilégios, identificadores e operações administrativas. Autorizar no backend; testes positivos e negativos.

## 15. F09 — Concorrência e idempotência

Homologar criação, alteração, exclusão, despacho e aceite concorrentes, duplicidade, reenvio, falhas parciais, rollback, consistência entre instâncias, locks, deadlocks e saturação em MySQL real.

## 16. F10 — Interface e usabilidade

Revisar telas, botões, formulários, loading/working, erros, estados vazios, travamentos, navegação, responsividade, acessibilidade, contraste, feedback e recuperação. Sem redesign desnecessário.

## 17. F11 — Segurança e DevSecOps

Executar conforme disponibilidade Gitleaks, Semgrep, Trivy, SAST, DAST em laboratório, auditoria de dependências e imagens, SBOM, revisão OWASP, APIs, autenticação, autorização, dados, logs e configurações. Corrigir vulnerabilidades altas/críticas comprovadas e documentar riscos residuais.

## 18. F12 — Regressão completa

Executar typecheck, lint, testes unitários, integração, contratos, E2E, concorrência, carga, segurança, Android, builds, instalação, atualização, backup, restore e rollback. Usar scripts reais; corrigir falhas e repetir regressão relevante.

## 19. F13 — PRs e consolidação

Consultar PRs abertos; classificar necessários/aprovados, pendentes, duplicados, obsoletos, conflitantes ou fora de escopo. Integrar apenas na branch autorizada, justificar fechamento, não fechar indiscriminadamente nem fazer merge em main.

## 20. F14 — Builds e artefatos

Gerar build Central, imagem Docker, APK debug e release de homologação quando possível, SHA-256, SBOM, manifesto, relatórios e evidências de instalação, atualização e rollback. Validar reprodutibilidade; sem chaves produtivas ou publicação em lojas sem autorização.

## 21. F15 — Documentação técnica

Atualizar arquitetura, instalação, configuração, variáveis, integração, banco, migrations, APIs, autenticação, autorização, segurança, GPS, backup, restore, rollback, operação, troubleshooting, limitações e release notes. Refletir código real.

## 22. F16 — Memória permanente no Git

Registrar ID, UTC, repo, branch, SHA inicial, objetivo, requisito, problema, evidência, causa, alternativas, decisão, correção, arquivos, comandos, testes, resultados, riscos, SHA corretivo, workflows, pendências e próxima intervenção. Relatórios imutáveis runs/AAAA-MM-DD_HHMMSS_UTC_FRENTE_IDENTIFICADOR.md. Atualizar STATUS e matriz.

## 23. F17 — Registro de falhas e correções

Usar IDs AXD-BUG-000001, AXD-FIX-000001, AXD-REQ-000001, AXD-TEST-000001, ADR-0001; verificar numeração existente. Relacionar requisito → falha → causa → correção → teste → evidência → commit. Permitir busca por ID, data, funcionalidade, arquivo, tecnologia, sintoma, erro, causa, commit e workflow. Preservar histórico.

## 24. F18 — Decisões arquiteturais

ADRs com ID, título, data, contexto, problema, alternativas, decisão, justificativa, consequências, riscos, dependências, referências e status. Registrar substituições sem apagar decisões anteriores.

## 25. F19 — Continuidade entre LLMs

Manter HANDOFF.md com objetivo, arquitetura, repos, branches, tecnologias, restrições, estado, commits, concluídos, pendências, falhas, testes, bloqueios, prioridades, comandos de instalação/execução/teste e links. Ler a cada sessão; não depender de memória externa.

## 26. F20 — Gate final V1.0

Exigir Central e Mobile funcionais, MySQL 8.4, Android 34/35/36, integração, GPS, sessões, RBAC, isolamento, concorrência e idempotência homologados, zero falhas críticas/bloqueantes conhecidas, regressão, builds reproduzíveis, instalação, backup/restore, documentação, rastreabilidade e commits confirmados. Separar bloqueios externos; laboratório não autoriza produção.

## 27. Matriz de rastreabilidade

Colunas: ID, frente, requisito, prioridade, falha, correção, teste, evidência, commit, status. Estados PASS, FAIL, PENDING, BLOCKED, IN_PROGRESS, NOT_APPLICABLE. PASS exige evidência verificável; inspeção estática não é homologação.

## 28. Registro de evidências

Versionar relatórios sanitizados, resumos de logs, auditorias, homologações, builds, checksums, manifests, links de workflows/commits, benchmarks e regressões. Artefatos grandes em armazenamento apropriado: nome, localização, SHA-256, tamanho, data, versão, commit e retenção.

## 29. Proteção das informações

Nunca versionar senhas, tokens, chaves privadas, credenciais, cookies, dados pessoais, coordenadas reais, dumps produtivos, informações confidenciais ou logs com segredos. Usar dados sintéticos e verificar segredos antes de publicar.

## 30. Estratégia de commits

Commits pequenos e rastreáveis, ex.: fix(gps): AXD-FIX-000001 preserve timestamp precision. Confirmar branch, atualizar referências, verificar concorrência, revisar diff, testar, verificar segredos, publicar, confirmar SHA remoto, registrar evidências e atualizar documentação. Referenciar SHA corretivo em commit documental subsequente; não tentar incluir SHA próprio.

## 31. Estratégia de execução contínua

Reproduzir, investigar, identificar causa, corrigir, criar testes, validar, revisar, publicar, confirmar SHA, documentar, atualizar metas e avançar. Paralelizar frentes independentes sem conflitos. Não pedir nova autorização para correções dentro do escopo; solicitar para ações destrutivas, produção ou ampliação.

## 32. Atualização automática das metas

Após cada lote atualizar requisitos identificados/implementados/homologados, falhas abertas/corrigidas/críticas, testes aprovados/reprovados/pendentes, bloqueios, commits, PRs e prioridades. Percentuais separados de implementação e homologação sobre requisitos aplicáveis, com denominadores explícitos; não inventar.

## 33. Relatório de cada execução

Registrar ID, frentes, repos, branches, SHAs iniciais/finais, problemas reproduzidos, correções, arquivos, testes, resultados, workflows, commits, documentação, metas, pendências, bloqueios e próxima prioridade. Destacar progresso atual, sem repetir aprovados. Publicar relatório no Git.

## 34. Ordem imediata de execução

Recuperar estado, versionar prompt, complementar AGENTS, rastreabilidade, histórico, STATUS, BACKLOG, HANDOFF; consultar workflows; corrigir Android; homologar MySQL, GPS, integração, conectividade, sessões/RBAC, concorrência/idempotência; segurança, interface, PRs, regressão, builds, documentação, gate e relatório final. Não repetir documentos já publicados sem necessidade.

## 35. Diretriz final

Git é memória permanente, pesquisável, auditável e versionada. Nenhuma correção sem rastreabilidade, falha resolvida sem evidência ou homologação sem execução comprovada. Preservar histórico; declarar evidência irrecuperável. Implementar, testar, corrigir, publicar, documentar e avançar até concluir pendências executáveis. Preservar main e produção. INICIAR EXECUÇÃO IMEDIATAMENTE.
