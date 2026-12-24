# #316 — Matriz de capturas autênticas

**24/12/2026 — planejamento e executor inicial; 0 capturas revisadas nesta revisão.** A primeira bateria automatizada usa UI efetivamente compilada, backend rootRouter, TLS local confiável e MySQL 8.4 descartável, sem ambiente do cliente. O APK é uma bateria distinta. Não usar imagens geradas, HTML reconstruído, maquetes, CSS isolado nem capturas de produção.

| ID | Aplicação / tela observada | Controle / marcação a destacar | Situação |
| --- | --- | --- | --- |
| C01 | Central /login | Entrar; Usuário e Senha vazios | CI lote 1, pendente |
| C02 | Central seleção de organização | Selecione a empresa ativa / Empresa ativa | Pendente |
| O01 | Central /ocorrencias | Nova ocorrência | CI lote 1, pendente |
| O02 | Central formulário de ocorrência | campos obrigatórios e Criar ocorrência | CI lote 1, pendente (sem gravar) |
| O03 | Central fila após gravação | código e Triagem | Pendente |
| O04 | Central detalhe | Cronologia e Editar dados | Pendente |
| O05 | Central detalhe, diálogo | Atualizar situação / Confirmar alteração | Pendente |
| D01 | Central fila / Kanban | prioridade, cartão, filtro | Pendente |
| D02 | Equipes e Operação de Jornada | situação, jornada e recurso vinculado | Pendente |
| D03 | Detalhe | Despachar equipe / Confirmar despacho | Pendente |
| D04 | Detalhe pós-recusa | Despacho atual e Cronologia | Pendente |
| D05 | Fila / detalhe final | concluída e histórico | Pendente |
| M01 | PWA viewport móvel | Entrar, campos vazios | CI lote 1, pendente |
| M02 | PWA | Empresa ativa | CI lote 1, pendente |
| M03 | PWA | cartão e filtros de ocorrências carregadas | CI lote 1, pendente |
| M04 | PWA despachada | Aceitar despacho / Recusar | Pendente |
| M05 | PWA aceita/em atendimento/pausada | Registro, Iniciar/Retomar, Pausar | CI lote 1: aceita apenas, pendente; outros estados pendentes |
| M06 | PWA | Compartilhar localização enquanto o aplicativo estiver ativo | CI lote 1: controle sem transmitir, pendente |
| M07 | PWA em atendimento | Concluir + confirmação / eventual requisito de formulário | Pendente |
| M08 | Central /agente em dispositivo móvel | Evidências e formulário exigido | Pendente |
| M09 | Central /agente ou /equipes | jornada; Sair | Pendente |
| M10 | PWA rede suspensa/retorno | Persistência opcional / Atualizar | Pendente |
| N01 | APK Android real 14/15/16 | prévia técnica, simulador, ajuda; sem senha ou GPS operacional | Pendente em emulador/aparelho |
| S01 | Central / e /kanban | fila/mapa/filtros | Pendente |
| S02 | Detalhe | cronologia e auditoria | Pendente |
| S03 | /dashboards-relatorios | filtros, indicadores, exportação permitida | Pendente |
| S04 | /operacao-jornada | pendências e controles permitidos | Pendente |
| A01 | Configuração inicial | Criar empresa e continuar | Pendente |
| A02 | /administracao/escopos | Nova organização / Nova unidade | Pendente |
| A03 | /administracao/perfis | Criar perfil / Matriz de permissões | Pendente |
| A04 | /equipes /viaturas | cadastro e situação | Pendente |
| A05 | /administracao/usuarios /administracao | Novo usuário / Alterar perfil / Salvar vínculo | Pendente |
| A06 | Diferentes contas sintéticas | escopo permitido e acesso negado | Pendente |
| A07 | /administracao/log-operacoes e procedimento técnico autorizado | logs sanitizados; backup/restore separado | Pendente |

Exceções: X01 falta de rede, X02 recusa, X03 revogação/expiração, X04 GPS indisponível, X05 campo obrigatório ausente, X06 resposta perdida, X07 conflito. Criar variantes com sufixos por estado, por exemplo M05-pausa, somente após observar a tela real.

## Como coletar

1. Conferir commit/versão da Central e Mobile; executar apenas em ambiente descartável e contas sintéticas, nenhum dado real.
2. Lote 1: workflow [manual316-captures.yml](../../.github/workflows/manual316-captures.yml) roda em push específico na branch de integração. Faz build da Central e do Mobile fixado, cria MySQL vazio e CA descartável, sem chamadas externas pelo navegador; usa o processo R004 já existente. Captura oito PNGs do navegador com Playwright. Login real de laboratório, sem operações de despacho ou GPS. O estado aceita é semeado diretamente na base de teste; não é evidência de aceite de despacho.
3. Conferir ação com nome e ID; aguardar resposta real da Central antes de capturar estados que exigem uma operação. Capturar lista, diálogo, retorno e erros legitimamente gerados conforme roteiro. Em Mobile, capturar a PWA com viewport de 412×915 no lote 1, sem apresentá-la como aparelho físico. No Android, instalar o APK do commit confirmado no emulador e em aparelho de teste quando disponível; coletar imagem nativa separada e registrar modelo/API (não serial). Não usar screenshot WebView simulado como físico.
4. Baixar artefato **manual316-captures-[SHA]** com manifesto validado. Em CI reprovada, o manifesto parcial deve listar exclusivamente capturas geradas e etapas com falha; não interpretar sucesso de upload como sucesso do teste. Manifesto contém ID, aplicação, versão via commits, data UTC, resolução, caixa do elemento, bytes, SHA-256, versão MySQL e ID do run. Verificar os arquivos relacionados ao manifesto e checksums; para lote completo exigir oito imagens; conferir visualmente conteúdo, legibilidade e ausência de dados sensíveis. Credenciais/cookies/tokens, console, DOM, dumps e logs brutos não devem integrar o artefato.
5. Preservar PNG original. Sobre uma cópia, usar caixa/ seta numerada contrastante para indicar o elemento descrito, sem ocultá-lo ou modificar o texto/estado exibido. Para múltiplos campos, recortar com contexto ou criar capturas adicionais. Registrar original e anotação (SHA-256) e legenda com passo, objetivo e resultado. Não considerar a mera existência do retângulo como revisão.
6. Relacionar cada imagem ao ID no [manual](README.md). Uso somente após aprovação de revisão visual e segurança, não apenas CI verde. Publicar PDF e ajuda somente após aceite expresso, sem merge/deploy. Se uma tela não existir ou não estiver autorizada, documentar limitação, jamais inventar captura.

## Critério de pronto
Todos os passos e exceções aplicáveis têm evidência e revisão humana, em versão identificada, capturas legíveis, sem dados pessoais, possíveis erros e próximo passo. PDF revisado com índice, fluxos e instruções por tela; versão fonte e imagens associadas. PDF permanece pendente enquanto não houver imagens verificadas. NO_GO de produção independente deste roteiro.



### Histórico de execução
- [51571091933](https://github.com/jeffaxe81/dispatch/actions/runs/51571091933): falha C01, sem upload.
- [51571576221](https://github.com/jeffaxe81/dispatch/actions/runs/51571576221): C01 gerada, timeout na espera da linha sintética da Central. Upload ignorado pela regra anterior. Nenhuma captura revisada.
- Próxima bateria: fluxos independentes e publicação parcial autenticada por manifesto/checksums, somente para revisão. O lote incompleto mantém FAIL.
