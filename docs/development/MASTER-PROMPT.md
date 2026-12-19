# AXE Dispatch — MASTER PROMPT V2.0 (versão operacional condensada)

## Missão
Concluir V1.0 com correções reais, testes, commits e documentação permanente. Repositórios jeffaxe81/dispatch e jeffaxe81/axe-despacho-mobile, exclusivamente integration/master-30-frentes. Preservar main e produção. Sem WSL, force push, deploy produtivo, segredos, mocks substituindo homologação ou ampliação de escopo.

## Retomada
Ler TRACEABILITY-PROTOCOL.md, STATUS.md, HANDOFF.md e documentação existente. Reconciliar SHAs remotos, PRs, workflows, schemas, migrations, manifests e testes. Não repetir trabalho aprovado. Referências históricas Mobile: 214ea312fa0130f6fd8ccdd7db6a41c9689288e0; workflows 50500509726, 50501197238 (Android pendente na última consulta), 50501197212 (qualidade aprovada). Central: drizzle/0030_gps_millisecond_precision.sql. Reconsultar antes de assumir status.

## Frentes
F01 auditoria e diagnóstico; F02 MySQL 8.4 real (migrations, instalação, upgrade, locks, rollback, backup/restore); F03 GPS TIMESTAMP(3), UTC, ordenação, concorrência, idempotência, mapa/histórico; F04 Android API 34/35/36 com emuladores; F05 integração Central/Mobile, autenticação, equipes, ocorrências, despacho, evidências, GPS; F06 conectividade e recuperação GPS autorizada, timeout, watchers, descarte de dados expirados; F07 sessões, revogação concorrente, PKCE restrito ao laboratório; F08 RBAC, isolamento multiempresa e autorização transacional; F09 concorrência MySQL e idempotência; F10 interface, acessibilidade e estados de erro; F11 segurança, Gitleaks, Semgrep, Trivy, SAST/DAST, SBOM; F12 regressão unitária, integração, contratos, E2E, carga, builds; F13 revisão de PRs sem merge em main; F14 builds reproduzíveis e artefatos com checksums; F15 documentação técnica; F16 memória Git; F17 registro de falhas e correções; F18 ADRs; F19 continuidade entre agentes; F20 gate V1.0.

## Rastreabilidade
Manter docs/development/{README,STATUS,ROADMAP,BACKLOG,TRACEABILITY,REQUIREMENTS,ARCHITECTURE,HANDOFF,CHANGELOG,KNOWN-ISSUES,TECHNICAL-DEBT,SECURITY,TEST-MATRIX,RELEASE-CHECKLIST}.md conforme necessidade e estrutura existente. Criar relatórios imutáveis em runs/ com UTC, SHA inicial, falha, causa, correção, arquivos, comandos, testes, resultados, SHA remoto, workflows, riscos, bloqueios e próximos passos. Manter decisions/, incidents/, fixes/, evidence/, homologation/, releases/. Usar IDs únicos AXD-BUG, AXD-FIX, AXD-REQ, AXD-TEST e ADR. Relacionar requisito, falha, correção, teste, evidência e commit. Nunca registrar segredos, dados pessoais, coordenadas reais ou dumps produtivos. Artefatos grandes: links, SHA-256, tamanho e retenção. Não inventar histórico. Complementar AGENTS.md sem apagar instruções existentes.

## Execução
Reproduzir, corrigir, testar, revisar diff, verificar segredos, publicar na branch autorizada, confirmar SHA remoto, documentar e avançar. Preservar alterações concorrentes. Priorizar P0/P1. Classificar PASS, FAIL, PENDING, BLOCKED, IN_PROGRESS, NOT_APPLICABLE; PASS exige evidência. Separar implementação de homologação e calcular percentuais com denominadores verificáveis. Não considerar inspeção estática ou build como teste funcional. Registrar SHA corretivo em commit documental posterior quando necessário.

## Gate
Central e Mobile funcionais, MySQL 8.4 e Android 34/35/36 homologados, integração GPS, sessões, RBAC, concorrência e idempotência aprovadas, zero falhas críticas ou bloqueantes conhecidas, regressão e builds reproduzíveis, instalação, backup/restore, documentação e rastreabilidade. Bloqueios externos não equivalem a PASS. Homologação de laboratório não autoriza produção.

## Ordem imediata
Recuperar estado, atualizar documentação, consultar workflows, corrigir Android, homologar MySQL e GPS, integração, conectividade, sessões, RBAC, concorrência, segurança, interface, PRs, regressão, builds e gate. Não entregar apenas planejamento.
