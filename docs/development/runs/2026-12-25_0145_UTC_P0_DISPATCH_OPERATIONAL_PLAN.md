# Plano de evolução operacional AXE Dispatch — 24/12/2026 BRT

Gate: **NO_GO**. Branch exclusiva `integration/master-30-frentes`. Central inicial `f2bbaa291836904fc2ac708b60853c9dd154b47d`; Mobile inicial `ae5fa8c351e4c01c53aadd385c39d9d6b1762e09`. Nenhum merge, deploy, mudança de domínio, credencial produtiva ou acesso aos dados reais. A inspeção de fonte não é homologação.

## Diagnóstico reconciliado

- React/tRPC, MySQL/TiDB (MySQL 8.4 nos ensaios), schema Drizzle e API existentes. `incidents.statusRevision`, `transitionIncident`, `assignTeamToIncident`, locks de ator/sessão/incidente, escopo e auditoria na mesma transação. Não há campo de responsável individual em `incidents` nem em `incident_assignments`. Não remover histórico de atribuições.
- `AgentPage` desabilita ações remotas offline, exige revalidação; `agentOffline` guarda projeção redigida e rascunho explícito em sessionStorage com TTL 15 min. Não há fila durável de mutações. Cache expirado não é evidência de perda de uma operação já enfileirada (esta ainda não existe).
- GPS Mobile: ver `useFieldLocation`, `gpsRecoveryBuffer`, `gpsSequence`, lab Android e evidências #266; não duplicar esses mecanismos. GPS web `useAgentLocation` reiniciava watcher por dependência do objeto de mutação e não invalidava callbacks após cleanup. Corrigido no commit abaixo; não presume tracking em background, acesso físico ou replay.
- App.tsx já separa módulos por lazy loading; tamanho inicial >500 kB é relato do solicitante, falta medir SHA atual em build real. `useRefreshSettings` oferece 5/10/30/60s e manual; inventariar queries, não substituir cadências sem carga.
- `audit_logs` recebe inserts transacionais; `docs/production-readiness.md` registra restrição histórica TiDB/triggers. Não declarar imutabilidade até verificar GRANT real, backups/exportação e ameaça de DBA.
- Dockerfile Node 24, engines >=24, pnpm 10.4.1 pinado; falta comprovar consistência de todos os workflows e instalação limpa.
- `docs/signature-bundle.md`: módulo separado, health ativo e API de assinatura fechada (404 no gate); não simular assinatura certificada nem abrir API sem autenticação/consentimento.

## P0 — ordem de entrega e aceites
1. Posse individual: migração aditiva nullable, vínculo ao agente correto e revisão agregada (não reclassificar registros antigos); reutilizar autorização transacional e locks atuais. Atribuir/assumir/devolver/redistribuir com compare-and-swap, auditoria e motivo; todos os caminhos de escrita (web, Mobile, legado/tRPC e integrações) devem aplicar posse, equipe e tenant no servidor. Supervisor com grant explícito; expiração apenas por política aprovada, desativada inicialmente. Decidir semântica de ocorrências antigas em andamento antes de exigir posse. Teste MySQL 8.4 em duas conexões/instâncias: dois agentes, devolução, supervisor, falta de grant, finalizado, outra equipe/tenant, revisão antiga, revogação concorrente e rollback. UI: mostrar responsável, conflito e ação disponível, sem confiar no cliente.
2. Offline: projetar envelope versionado com UUID, escopo usuário/empresa/equipe/sessão/dispositivo, revisão esperada, tipo, payload mínimo, estado e tentativas. Armazenamento cifrado, chave vinculada ao usuário (vault nativo quando aplicável; Web não equivale a keystore), quota e acesso restrito; dados operacionais pendentes nunca apagados silenciosamente. Revogação bloqueia leitura/envio; quarentena controlada, reautenticação e decisão de supervisor. Backend receipt único por escopo + UUID + hash em transação com mutação/auditoria; mesma identidade/payload retorna resultado anterior após revalidação, divergência conflita. Sem assumir/devolver/redistribuir offline; conclusão somente política + formulários obrigatórios. Notas/atualização/pausa/retomada/chegada/evidência/GPS por tipos autorizados, sem presumir que endpoints existentes são idempotentes. Retry exponencial limitado+jitter apenas falhas transitórias; 401/403, 409 e falha permanente não reenviados cegamente; perda de ACK, restart, múltiplas ações, segregação, duplicidade e reconexão testados. UI: contador, última sincronização confirmada, ação de retry e conflito.
3. GPS: manter precisão TIMESTAMP(3), sequência/UUID original, limites #266. Qualidade, permissão, sinal, precisão, captura versus ACK, bateria, erro amigável e fila de posições conforme autorização; testar permissão negada, indisponibilidade, precisão baixa, rede, cadência, backlog e recuperação; separar web (foreground somente) de adaptador Android com consentimento e aprovação de política de localização. Primeiro lote web em 54c5778100ca9f7340f72c1f4e19925b4823824e.
4. Auditoria: ampliar metadata forma aditiva (ator/perfil/equipe/UTC/IP permitido/dispositivo/sessão/origem/ação/antes/depois/motivo/correlação), sem segredo. Separar credenciais de migração e runtime, INSERT/SELECT sem UPDATE/DELETE para audit; testar com usuário runtime real, exports sob escopo; hash encadeado com ordem serializada por tenancy, checkpoint assinado fora da base e verificador com alerta; avaliar retenção, backup/restauração e ameaças do administrador. PostgreSQL só mediante ADR se controles MySQL/TiDB insuficientes.
5. Gate homologação conforme checklist abaixo. Não liberar produção.

## P1 — após P0 estável
- Notificações: manter consulta autorizada como verdade; comparar SSE (evento unidirecional preferencial para lista), WebSocket (bidirecional se necessário), Web Push/FCM (background depende de credenciais, consentimento e Android), fallback polling. Eventos com ID/revisão e escopo, deduplicação, resync após reconnect, prazo de aceite vindo do servidor, não lido e cancelamento, banner e som opcional somente mediante integração aprovada. Testar novo, duplicado, offline, reconexão, visto, expiração e cancelado. Não enviar localização ou dados sensíveis na notificação.
- Polling: inventariar intervalos e queries; preservar configuração manual e SLA, pausar sem autorização/offline/aba oculta, refetch seletivo ao retornar. Propor 10s em operação ativa como baseline comparativo, 30–60s para telas não críticas, pausa em background, jitter/fallback após perda do canal; ajustar por teste de carga e quotas, não como resultado medido.
- Performance: auditar import estático e chunks de mapa/relatório/workflow/admin/integração; build comparável, gzip/brotli, cache de assets hash, skeletons, TTFRender/TTI, rede lenta, memória e Android básico. Não declarar economia antes de medir.
- Cobertura visual e ergonomia: preservar login, navegação fragmentada, estados offline/sem permissão/erro, leitor de tela/foco/contraste e capturas reais por perfil (reutilizar #32 e #316); testar cada fluxo funcional. Não encerrar apenas por snapshot.
- Node: verificar versão única suportada 24.x ou política >=24 explicitamente testada, pin pnpm, engines/CI/Docker/Compose/dev e mensagem de validação. Executar pnpm install --frozen-lockfile, pnpm security:check, pnpm check, pnpm test, pnpm build em ambiente limpo; registrar SHA, versão, resultado e log sanitizado.

## P2
- Assinatura: avaliar contratos e consentimento, identidade, prova, expiração/revogação, integridade do documento, armazenamento e política. Não tratar health ou desenho como assinatura válida. Manter endpoint bloqueado até testes e aprovação.
- Web Push/FCM/complementos nativos e eventual PostgreSQL apenas após justificar necessidade e preservar dados/contratos/migração reversível.

## Checklist de homologação formal
Status inicial PENDING salvo evidências específicas anteriores (não transferir PASS entre candidatos). Para cada linha registrar commit Central/Mobile, versão DB/OS, cenário, esperado/observado, link/log sanitizado, responsável, data e resultado PASS/FAIL/BLOCKED. Usar ambiente separado, DB isolado e dados sintéticos (usuários, equipes, viaturas, ocorrências, orientações, posições).

| ID | Cenário | Evidência de aceite exigida | Status |
|---|---|---|---|
| H01 | Instalação limpa / upgrade | migrations e comandos Node, DB e build | PENDING |
| H02 | Fluxo completo | criação, despacho, aceite/recusa, chegada, pausa, retomada, conclusão, histórico | PENDING |
| H03 | Posse/concorrência | 2 agentes/instâncias, 1 vencedor, devolução, supervisor, terminal, revisão | PENDING |
| H04 | RBAC e tenant | outra equipe/empresa, revogação, perfis reais aprovados | PENDING |
| H05 | Offline | ações, reinício, reconexão, ACK perdido, duplicidade, falha permanente, conflito, anexos | PENDING |
| H06 | GPS | permissão/sinal/precisão/cadência/replay/erro/retorno e política aprovada | PENDING |
| H07 | Android físico | instalação, login, tela, localização, energia, segundo plano, reconexão | BLOCKED: dispositivo/aceite externo |
| H08 | Rede corporativa | HTTPS institucional, proxy, mapas, quotas, notificação/fallback | BLOCKED: rede e domínio institucionais |
| H09 | Auditoria | UPDATE/DELETE negados, exportação por escopo, integridade/alteração detectada | PENDING |
| H10 | Performance | métricas bundle, rede lenta, aparelho simples, carga por usuário/equipe | PENDING |
| H11 | Privacidade | revisão e aprovação de retenção, consentimento, dados locais e localização | BLOCKED: aprovação institucional |
| H12 | Backup/restore e rollback | restauração isolada validada, RPO/RTO, migração/versão reversível e decisão operacional | PENDING |
| H13 | Revisão final | aceite operacional, perfis, quotas mapa, CIs e bloqueios encerrados | PENDING |

## Execução inicial
GPS web: inspeção estática provou efeito dependente de mutation, callback sem guarda, falha tardia sem isolamento. Commit 54c5778100ca9f7340f72c1f4e19925b4823824e: dependência estável mutateAsync, guarda de ciclo e erro tardio, envio único em voo, desabilita replay de mutação em pausa de rede, mensagens amigáveis e precisão aproximada após ACK. Cadência 20s e payload preservados. Cinco regressões jsdom adicionadas. Node 24.24.0: stripTypeScriptTypes + node --check PASS (sintaxe dos dois arquivos); a tentativa inicial de node --check direto não aceita TS. Clone Git local falhou por certificado TLS, não desabilitado; sem instalação completa, typecheck, Vitest ou build local. CI [Qualidade 51704102683](https://github.com/jeffaxe81/dispatch/actions/runs/51704102683) QUEUED na coleta. Nenhuma homologação nova declarada. Próxima frente funcional: posse individual sob locks e revisão, com migração aditiva e ensaio real. Sem merge/deploy, NO_GO.
