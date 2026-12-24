# #316 — Matriz de capturas autênticas

**24/12/2026 — revisão documental após lote parcial: 6/34 IDs-base com capturas verificadas na revisão PDF 0.2; 28 IDs-base sem imagem e variantes pendentes.** A primeira bateria automatizada usa UI efetivamente compilada, backend rootRouter, TLS local confiável e MySQL 8.4 descartável, sem ambiente do cliente. O APK é uma bateria distinta. Não usar imagens geradas, HTML reconstruído, maquetes, CSS isolado nem capturas de produção.

| ID | Aplicação / tela observada | Controle / marcação a destacar | Situação |
| --- | --- | --- | --- |
| C01 | Central /login | Entrar; Usuário e Senha vazios | Verificada — lote parcial 51572333799 |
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
| M01 | PWA viewport móvel | Entrar, campos vazios | Verificada — PWA, não APK |
| M02 | PWA | Empresa ativa | Verificada — PWA, não C02 |
| M03 | PWA | cartão e filtros de ocorrências carregadas | Verificada — estado semeado |
| M04 | PWA despachada | Aceitar despacho / Recusar | Pendente |
| M05 | PWA aceita/em atendimento/pausada | Registro, Iniciar/Retomar, Pausar | Verificada em aceita, sem transição; pausa/retomada pendentes |
| M06 | PWA | Compartilhar localização enquanto o aplicativo estiver ativo | Verificada — controle sem transmissão |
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
Todos os passos e exceções aplicáveis têm evidência e revisão humana, em versão identificada, capturas legíveis, sem dados pessoais, possíveis erros e próximo passo. PDF revisado com índice, fluxos e instruções por tela; versão fonte e imagens associadas. PDF de revisão 0.2 existe; edição definitiva permanece pendente até completar e revisar as evidências. NO_GO de produção independente deste roteiro.



### Histórico de execução
- [51571091933](https://github.com/jeffaxe81/dispatch/actions/runs/51571091933): falha C01, sem upload.
- [51571576221](https://github.com/jeffaxe81/dispatch/actions/runs/51571576221): C01 gerada, timeout na espera da linha sintética da Central. Upload ignorado pela regra anterior. Nenhuma captura revisada.
- Próxima bateria: fluxos independentes e publicação parcial autenticada por manifesto/checksums, somente para revisão. O lote incompleto mantém FAIL.

- [51572333799](https://github.com/jeffaxe81/dispatch/actions/runs/51572333799): FAIL na fila Central (BAD_REQUEST); [artefato 17762248732](https://github.com/jeffaxe81/dispatch/actions/runs/51572333799/artifacts/17762248732) contém seis PNGs conferidos na revisão PDF 0.2. Central 03229296f1a8d4622a96719e3d3e91c3e005c1be; Mobile a4c296ae9de2ae26cafe08d6312e64ad381f8920; MySQL 8.4.13. A correção da fila pertence à [#317](https://github.com/jeffaxe81/dispatch/issues/317), aberta. O artefato tem retenção de 14 dias; preservar os originais autorizados antes de expirar.

### Próximo lote visual independente da fila

| ID | Estado / alvo | Limite da evidência |
| --- | --- | --- |
| M04 | despachada; botões **Aceitar despacho** e **Recusar** | Estado semeado; não comprova resposta do servidor |
| M05-pausa | em atendimento; **Pausar** | Estado semeado; não comprova transição |
| M05-retomada | pausada; **Iniciar/Retomar** | Estado semeado; não comprova transição |
| M07 | em atendimento; **Concluir** | Estado semeado; não comprova conclusão/formulário |
| M10-config | **Persistência opcional**, controles de resumo | Não comprova falta de rede, recuperação ou persistência efetiva |

A captura dessas variantes não deve depender do sucesso da fila da Central. Executar em contextos separados, com estado sintético identificado, sem alterar permissões operacionais nem aceitar, recusar, iniciar, pausar, concluir ou enviar GPS apenas para produzir uma imagem. Registrar novas capturas somente após CI, manifesto, integridade e revisão visual. M04/M07 podem acrescentar cobertura-base visual; variantes de M05 e M10-config não elevam a cobertura-base por si mesmas. Manter #316 e #317 abertas e NO_GO.


### Lote ampliado — resultado observado

[51651549147](https://github.com/jeffaxe81/dispatch/actions/runs/51651549147) concluiu FAIL por fila da Central (#317). Logs do job 159658570311 confirmam 11 arquivos gerados: C01, M01, M02, M03, M05, M06, M10-config, M04, M05-pausa, M07 e M05-retomada; [artefato 17794818557](https://github.com/jeffaxe81/dispatch/actions/runs/51651549147/artifacts/17794818557) publicado. As cinco novas vistas ainda exigem revisão visual do conteúdo e proveniência; **não aumentar 6/34 até aceitar as imagens**. Nenhum botão de transição foi executado para demonstrar os estados semeados. O lote completo de 13 arquivos não passou.

### GIS, mapas e geolocalização — seção 8

IDs complementares G01–G12 não alteram o denominador original de 34 IDs-base; reutilizar O02, D02, D03, M06, S01 e A conforme correspondência real. Registrar cada PNG e variante com manifesto, SHA-256, ambiente, data, estado sintético, controle realçado e limitação. Ver [capítulo](GIS-GPS.md).

| ID | Tela / destaque | Situação |
| --- | --- | --- |
| G01/G01a | Central: mapa, legenda e pop-ups Leaflet | Pendente, #317 afeta a fila |
| G02 | Nova ocorrência: local, lat/lon, Minha posição | Pendente; associado O02 |
| G03a–d | Limite de atualização, contadores e os quatro estados de idade/disponibilidade | Pendente |
| G04 | Equipes: última posição, viatura, jornada | Pendente; associado D02 |
| G05a–b | Sugestão por proximidade com ETA e sem ETA | Pendente; associado D03 |
| G06 | PWA: Compartilhar localização enquanto o aplicativo estiver ativo | Reutiliza M06 revisada; sem transmissão |
| G07a–e | Precisão estimada/assistente e faixas de qualidade | Pendente; leituras sintéticas autorizadas |
| G08a–d | GPS indisponível, falta de rede, envio pendente e conflito | Pendente |
| G09 | Compartilhamento desativado/cessação | M06 demonstra controle, cessação ainda pendente |
| G10 | Android real, tela bloqueada e notificação | Pendente; gate Mobile #4/#5 e Central #266 |
| G11 | GIS degradado e consultas autorizadas | Pendente; sem falsificar cartografia |
| G12 | Configurações gerais: Mapa operacional, provider e zoom | Pendente; evitar alteração global para screenshot |

Não misturar dados externos reais ou coordenadas do usuário com treinamento. Usar capturas autênticas, não ilustrações geradas. Não declarar G10 operacional por captura de PWA ou emulador. A aprovação da seção e sua inclusão em Ajuda permanecem pendentes.

### Anotações e registros operacionais — seção 9

Ver [capítulo AN01–AN09](ANOTACOES-REGISTROS.md). IDs complementares sem alterar denominador de 34 IDs-base. M05 (PDF 0.2, p.15) comprova o campo Registro da ocorrência e ação disponível no estado semeado, não a transição ou armazenamento da anotação.

| ID | Tela / destaque | Situação |
| --- | --- | --- |
| AN01 | Descrição inicial e detalhe da ocorrência | O02/O04 pendentes |
| AN02 | Atualizar situação → Registro operacional e confirmação | O05/D04; pendente, #317 |
| AN03 | PWA: Registro da ocorrência e Iniciar/Retomar | M05 revisada, sem envio |
| AN04/AN05 | PWA: relato de pausa e retomada | Vistas M05-pausa/M05-retomada no lote parcial, aguardam revisão |
| AN06 | PWA: relato de conclusão e formulário exigido | M07 no lote parcial, aguardando revisão |
| AN07 | Cronologia com mensagem, autor, data e hora | O04/D05/S02 pendentes; usar transição sintética confirmada |
| AN08 | Revisão alterada, sessão/rede indisponível e resposta desconhecida | Pendente; não simular como prova real |
| AN09 | Aplicativo Agente da Central, evidências/formulário | M08 pendente |

Sem nova captura neste capítulo. Usar apenas dados fictícios, originais com manifesto/SHA-256 e revisão humana. Não aumentar cobertura-base. Aprovação e publicação em Ajuda pendentes.
