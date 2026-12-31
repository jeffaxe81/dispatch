# AXE Despacho — Manual operacional V1.0

**Fonte de trabalho — escopo mínimo V1.0 publicado como referência controlada.** A versão resumida está em [MANUAL-V1.0-ESCOPO-MINIMO.md](MANUAL-V1.0-ESCOPO-MINIMO.md); esta fonte completa permanece como material de evolução e rastreabilidade.

Escopo: issue [#316](https://github.com/jeffaxe81/dispatch/issues/316).
Base consultada: [Central b61dc6a](https://github.com/jeffaxe81/dispatch/tree/b61dc6a45972fb9597074ada2165a26582f39cac) (pacote 2.19.0-rc.1) e [Mobile a4c296a](https://github.com/jeffaxe81/axe-despacho-mobile/tree/a4c296ae9de2ae26cafe08d6312e64ad381f8920). Os rótulos/rotas abaixo foram confrontados com o código; os passos ainda precisam ser demonstrados nas telas executadas. Não há aprovação de produção (NO_GO).

## Índice
- [Escopo mínimo aprovado](MANUAL-V1.0-ESCOPO-MINIMO.md)
- [Antes de começar](#antes-de-começar)
- [Operador](#1-operador)
- [Despachador](#2-despachador)
- [Agente de campo](#3-agente-de-campo)
- [Supervisor](#4-supervisor)
- [Administrador](#5-administrador)
- [Fluxo interligado](#6-fluxo-interligado)
- [Exceções e recuperação](#7-exceções-e-recuperação)
- [8. GIS, mapas e geolocalização](GIS-GPS.md)
- [9. Anotações e registros operacionais](ANOTACOES-REGISTROS.md)
- [Capturas reais e revisão](CAPTURAS.md)
- [Roteiro de treinamento e evidência por estado](#roteiro-de-treinamento-e-evidência-por-estado)

## Antes de começar

Use a instância de homologação fornecida pelo responsável. Trabalhe apenas com conta individual autorizada, organização/escopo e equipe vinculados quando necessários. Nenhum dado pessoal, endereço real, credencial, captura GPS real ou evidência de cliente deve entrar neste manual. Os caminhos indicam navegação na Central; o servidor decide quais funções estão autorizadas. Se uma ação não estiver disponível, consulte a administração, não troque de perfil ou de organização para contornar restrições.

**Entrada comum à Central (C01–C02):**
1. Abra a Central; a página de entrada contém **Usuário**, **Senha**, **Entrar** (/login). Preencha suas credenciais sem expô-las.
2. Se solicitada, escolha a empresa em **Selecione a empresa ativa**; em sessões com múltiplas empresas, confira **Empresa ativa** antes de operar.
3. Confira o menu do seu perfil. Se aparecer **Nenhuma empresa autorizada**, solicite configuração do escopo. Ao finalizar, use **Sair**. Não compartilhe a sessão.

## 1. Operador

Objetivo: registrar, qualificar e acompanhar uma ocorrência, sem atribuir equipe sem autorização. Pré-requisitos: perfil operacional compatível e permissões efetivas de consulta e criação no escopo.

```mermaid
flowchart TD
  A[Entrar e conferir empresa] --> B[Ocorrências: Nova ocorrência]
  B --> C[Tipificação, prioridade, origem, local e descrição]
  C --> D{Obrigatórios válidos?}
  D -- Não --> C
  D -- Sim --> E[Criar ocorrência]
  E --> F[Consultar código e detalhe]
  F --> G{Pode encaminhar?}
  G -- Sim --> H[Atualizar situação para aguardando despacho quando permitido]
  G -- Não --> I[Solicitar avaliação do despachador]
  H --> J[Acompanhar cronologia]
  I --> J
```

| ID | Tela e ação | Resultado esperado a validar |
| --- | --- | --- |
| O01 | **Ocorrências** (/ocorrencias) → **Nova ocorrência**. | Formulário aberto. |
| O02 | Preencha **Tipificação**, **Prioridade**, **Origem**, **Local da ocorrência**, **Latitude**, **Longitude**, **Descrição inicial**. Solicitante/Contato apenas quando necessários. Use **Minha posição** somente se corresponder ao local e houver consentimento; em treinamento, use coordenada sintética 0,0. | Campos revisados; dados obrigatórios preenchidos. |
| O03 | Clique **Criar ocorrência**. Aguarde retorno; registre o código apresentado na lista. | Ocorrência criada uma única vez, visível na fila. |
| O04 | Use **Buscar por código, tipificação ou endereço**, situação/prioridade; escolha a linha. Confira **Local**, **Descrição inicial**, **Cronologia**. Se precisar corrigir, **Editar dados** → **Salvar alterações**; mudança de prioridade exige justificativa mínima de cinco caracteres. | Informação revisada, alteração auditável. |
| O05 | No detalhe, **Atualizar situação** → **Próxima situação** → aguardando despacho se a origem for Triagem e estiver autorizada; informe **Registro operacional** → **Confirmar alteração**. Caso não autorizado, encaminhe a referência ao despachador. | Ocorrência disponível para avaliação e histórico atualizado. |

Em caso de falta de campo, complete-o; resposta desconhecida após envio, consulte lista/código antes de repetir. Não use exclusão como forma de desfazer um erro operacional.

## 2. Despachador

Objetivo: escolher recurso autorizado e acompanhar o atendimento. Pré-requisitos: acesso à fila e autorização efetiva de despacho; equipe ativa, disponível e compatível com a empresa.

```mermaid
flowchart TD
  A[Central / Ocorrências / Kanban] --> B[Analisar prioridade e detalhe]
  B --> C[Conferir equipe, jornada, viatura e posição]
  C --> D{Recurso apto?}
  D -- Não --> E[Manter na fila / escalar]
  E --> B
  D -- Sim --> F[Despachar equipe e confirmar]
  F --> G{Retorno da equipe}
  G -- Recusa / conflito --> H[Revalidar detalhe e fila]
  H --> C
  G -- Aceite --> I[Acompanhar atendimento]
  I --> J[Validar situação final e cronologia]
```

| ID | Tela e ação | Resultado esperado a validar |
| --- | --- | --- |
| D01 | **Central** (/) ou **Ocorrências**; quando habilitado, **Kanban** (/kanban), filtre prioridade/equipe, confira código e situação. Ordenação de cartões do Kanban refere-se à página. | Fila consistente e ocorrência selecionada. |
| D02 | **Equipes** (/equipes) e, se permitido, **Operação de Jornada**: confira disponibilidade, jornada, última posição e viatura vinculada. Jornada ativa não implica disponibilidade. **Viaturas** é módulo administrativo. | Recurso realmente apto; posição antiga não tratada como atual. |
| D03 | Abra o detalhe, clique **Despachar equipe**, selecione **Equipe disponível**. A sugestão por proximidade/ETA é apoio, não obrigação; se ETA não disponível, confira manualmente. **Confirmar despacho**. | Atribuição pendente e evento/auditoria; despacho confirmado no servidor. |
| D04 | Acompanhe **Despacho atual** e **Cronologia**; se houver recusa, indisponibilidade ou conflito, atualize a tela, confira a situação e use somente as transições/ações autorizadas. Quando voltar a aguardando despacho, selecione outro recurso apto. | Sem atribuição concorrente indevida; estado conciliado. |
| D05 | Consulte o atendimento até conclusão/cancelamento autorizado; consulte histórico e, se permitido, exporte o recorte CSV. | Última situação e trilha de auditoria conferidas. |

Não inventar botão de reagendamento: use somente o que a tela exibir e a política permitir. Antes de uma reatribuição, confirme a recusa ou retorno à fila.

## 3. Agente de campo

**Escolha o modo correto:** Mobile PWA na mesma origem HTTPS da API para testar operações autenticadas; APK Android debug = prévia técnica e treinamento fictício, sem autorização operacional. O aplicativo **Aplicativo Agente** (/agente) na Central possui funções adicionais de formulários/evidências e jornada, sujeitas a permissões. Não confundir as capacidades da PWA dedicada com as da página da Central.

```mermaid
flowchart TD
  A[Abrir modo autorizado] --> B{PWA HTTPS ou APK debug?}
  B -- APK debug --> Z[Simulador / laboratório; não atende casos reais]
  B -- PWA --> C[Entrar na central e confirmar empresa/equipe]
  C --> D{Sessão e atribuição recentes?}
  D -- Não --> E[Atualizar / solicitar suporte]
  E --> D
  D -- Sim --> F[Ocorrências atribuídas: abrir caso]
  F --> G{Aceitar?}
  G -- Recusar --> H[Recusar e confirmar; Central acompanha]
  G -- Aceitar --> I[Aceitar despacho]
  I --> J[Registro da ocorrência; Iniciar/Retomar]
  J --> K{GPS necessário e autorizado?}
  K -- Sim --> L[Compartilhar manualmente em primeiro plano]
  K -- Não --> M[Atender]
  L --> M
  M --> N{Pausa?}
  N -- Sim --> O[Pausar com registro; retomar]
  O --> M
  N -- Não --> P[Formulários exigidos / evidências no canal habilitado]
  P --> Q[Concluir com registro e confirmação]
  Q --> R[Verificar retorno Central; desligar GPS; jornada e sair quando aplicável]
```

| ID | Tela e ação | Resultado esperado a validar |
| --- | --- | --- |
| M01 | No dispositivo, abrir o endereço autorizado da PWA. **Entrar na central** → **Usuário**, **Senha**, **Entrar**. | Sessão autenticada pela Central; não armazenar senha. |
| M02 | **Equipe e organização** → **Empresa ativa**: escolha a organização autorizada, confira perfil agente e equipe; vínculo não é escolha livre no dispositivo. | Escopo confirmado. |
| M03 | **Ocorrências atribuídas** → **Atualizar**; busque por código/categoria e filtre situação. A pesquisa cobre somente registros carregados. Toque no cartão. | **Atendimento** mostra código, prioridade, endereço e situação corretos. |
| M04 | Em despachada, **Aceitar despacho** ou **Recusar**, confirmando a recusa. | Retorno confirmado antes de novo comando. |
| M05 | Em aceita, **Registro da ocorrência** com mínimo 3 caracteres → **Iniciar/Retomar**. Em atendimento, **Pausar**; após pausa, preencha o registro e **Iniciar/Retomar**. | Transição autorizada e exibida pela Central. |
| M06 | **Localização da equipe** → **Compartilhar localização enquanto o aplicativo estiver ativo** apenas com uma ocorrência ativa, conexão, sessão/escopo recentes e permissão do dispositivo. Confira mensagens; desative ao terminar. | Localização consentida; segundo plano não está ativo nesta versão. |
| M07 | Em atendimento, com `occurrences.close`, preencha registro → **Concluir** → confirmação. Se servidor exigir formulário, não force a conclusão; use o canal homologado que oferece o formulário. | Conclusão confirmada, sem duplicar comando. |
| M08 | **Aplicativo Agente** da Central (/agente): em atendimento autorizado, **Evidências e anexos** → **Selecionar arquivos** → **Enviar N arquivo(s)** (até 10 por lote; JPEG/PNG/WEBP/PDF, até 8 MB por arquivo); preencha formulário exibido quando exigido. | Anexo/ formulário confirmado/auditado, sem dados irrelevantes. |
| M09 | Quando habilitada, jornada no painel da Central **Equipes** ou **Aplicativo Agente**: siga controles exibidos para iniciar/pausar/retomar/encerrar, sem confundir jornada e situação de atendimento. Ao finalizar, desative GPS e **Sair**. | Jornada e/ou sessão encerrada com confirmação. |
| M10 | **Persistência opcional**: **Manter resumo após fechar a aba** / **Salvar resumo** / **Ver resumo** (até 15 minutos, somente código/categoria/estado). Em rede ruim, não efetuar mutações; atualize/revalide ao reconectar. | Só leitura mínima autorizada, sem enviar comando offline. |
| N01 | APK debug Android: **Android · prévia técnica**, **Simulador de atendimento Android** e laboratórios. Use dados demonstrativos; não envie senha nem GPS real. Abra **Manual e trilhas guiadas** para treinamento. | Evidência demonstrativa, separada de homologação operacional. |

A homologação física Android 14/15/16, autenticação nativa, GPS com tela bloqueada e aceite institucional continuam gates separados. Consulte [manual Mobile existente](https://github.com/jeffaxe81/axe-despacho-mobile/blob/a4c296ae9de2ae26cafe08d6312e64ad381f8920/docs/MANUAL_TRILHAS.md) e [gates Mobile](https://github.com/jeffaxe81/axe-despacho-mobile/blob/a4c296ae9de2ae26cafe08d6312e64ad381f8920/docs/quality/mobile-release-gates.json).

## 4. Supervisor

Objetivo: monitorar fila, recursos, situação, indicadores e exceções com o escopo liberado, sem assumir automaticamente o papel de agente. Pré-requisitos: permissões efetivas de consulta/relatórios/auditoria conforme a função.

```mermaid
flowchart TD
  A[Entrar / empresa ativa] --> B[Central e fila]
  B --> C[Equipes, mapa, Kanban, jornada quando autorizados]
  C --> D{Exceção detectada?}
  D -- Sim --> E[Consultar detalhe/cronologia e acionar responsável]
  E --> B
  D -- Não --> F[Dashboards e Relatórios]
  F --> G[Conferir filtros e exportar se autorizado]
```

| ID | Tela e ação | Resultado esperado a validar |
| --- | --- | --- |
| S01 | **Central** e **Kanban** quando liberado: conferir fila prioritária, situação e mapa; validar atualização antes de interpretar posição/ETA. | Situação operacional compreendida. |
| S02 | **Ocorrências** → detalhe → **Cronologia**, **Auditoria** e **Despacho atual**, quando autorizado. | Responsáveis e transições rastreáveis. |
| S03 | **Dashboards e Relatórios** (/dashboards-relatorios): configure **Data inicial**, **Data final**, **Equipe**; interprete indicadores no recorte atual, CSV se autorizado. | Indicadores filtrados, exportação coerente. |
| S04 | **Operação de Jornada**: selecionar equipe/situação → **Atualizar**, revisar **Pendências operacionais**; **Assumir** somente se autorizado. | Exceção identificada sem extrapolar escopo. |

## 5. Administrador

Objetivo: configurar a organização, perfis/escopos e recursos com menor privilégio; orientar suporte e recuperação. Pré-requisitos: autorização administrativa efetiva. Não usar conta de administrador para operação diária.

```mermaid
flowchart TD
  A[Entrada autorizada] --> B{Primeira empresa?}
  B -- Sim --> C[Cadastre a primeira empresa]
  B -- Não --> D[Escopos organizacionais]
  C --> D
  D --> E[Perfis e acessos]
  E --> F[Equipes / Viaturas]
  F --> G[Usuários e acessos / vincular perfil e equipe]
  G --> H[Validar acesso com contas separadas]
  H --> I{Problema?}
  I -- Sim --> J[Diagnosticar sem ampliar privilégio]
  J --> H
  I -- Não --> K[Consultar logs / suporte / recuperação controlada]
```

| ID | Tela e ação | Resultado esperado a validar |
| --- | --- | --- |
| A01 | Se autorizado e sistema sem empresa, **Cadastre a primeira empresa** → Código, Nome da empresa → **Criar empresa e continuar**. | Empresa inicial criada. |
| A02 | Menu **Escopos** (/administracao/escopos), **Nova organização**, **Nova unidade**, revisar vínculo e código, **Editar** quando preciso. | Hierarquia e alcance coerentes. |
| A03 | **Perfis** (/administracao/perfis) → **Perfis e acessos**, **Criar perfil**, **Matriz de permissões**. Preserve perfis padrão protegidos; conceda só permissões necessárias. | Perfil ativo com escopo mínimo. |
| A04 | **Equipes** → cadastrar código, nome, órgão, organização/unidade e conferir situação. **Viaturas** → **Cadastrar viatura**, Prefixo, Placa, Tipo, Modelo opcional e vínculo. | Recursos registrados e disponíveis apenas quando aptos. |
| A05 | **Usuários** (/administracao/usuarios) → **Novo usuário** / pré-cadastro → perfil inicial, organização/unidade, equipe obrigatória para agente. **Alterar perfil** para vínculo único; em **Administração** (/administracao) confira **Salvar vínculo** se aplicável. Use **Credenciais locais** conforme política, sem divulgar senha. | Conta individual, perfil/escopo e equipe confirmados. |
| A06 | Teste com conta sintética de cada perfil, incluindo acesso negado a outra empresa e perfil sem permissão. Consulte **Log de operações**, quando autorizado. | Acesso mínimo e isolamento demonstrados. |
| A07 | Em falha de recuperação, escalar para responsável técnico e seguir apenas procedimento controlado e testado de backup/restauração. Não executar restore produtivo a partir do manual; não afirmar cobertura 100% sem evidência. | Diagnóstico e recuperação conforme gate. |

## 6. Fluxo interligado

```mermaid
flowchart LR
  subgraph OP[Operador]
    O1[Registrar / revisar] --> O2[Encaminhar fila]
  end
  subgraph DE[Despachador]
    D1[Priorizar / verificar recurso] --> D2[Confirmar despacho]
    D3[Revalidar e reatribuir quando permitido] --> D1
  end
  subgraph AG[Agente]
    A1[Consultar] --> A2{Aceite?}
    A2 -- Sim --> A3[Iniciar / pausar / retomar]
    A2 -- Não --> A4[Recusar]
    A3 --> A5[Concluir com requisitos]
  end
  subgraph CE[Central / Supervisor]
    C1[Validar sessão, escopo, estado e revisão]
    C2[Atualizar fila, cronologia e mapa autorizado]
    C3[Verificar conclusão / auditoria]
    C4[Bloquear / reconciliar exceção]
  end
  O2 --> D1
  D2 --> A1
  A4 --> C4 --> D3
  A3 --> C1 --> C2
  C2 --> D1
  A5 --> C3
```

O diagrama é didático; cada mutação requer validação do estado e autorização no servidor. A supervisão acompanha exceções e dados, não substitui o agente.

## 7. Exceções e recuperação

| Exceção | Conduta |
| --- | --- |
| Falta de rede | Parar comandos/GPS; ao reconectar, **Atualizar**/revalidar atribuições; confirmar estado. |
| Recusa | Central consulta cronologia e disponibilidade; reatribuir somente quando autorizada. |
| Revogação / sessão expirada | Parar, reentrar somente quando liberado. Em **Saída remota pendente**, **Confirmar saída na central** sem senha até servidor confirmar. |
| GPS indisponível / sem consentimento | Não forçar envio; revisar permissão e estado autorizado. GPS pendente sem confirmação: revalidar, consentir novamente e usar **Confirmar nova tentativa** somente se habilitado e dentro de 30 s; caso contrário **Descartar**. |
| Obrigatório ausente / formulário de conclusão | Preencher campo ou formulário exigido no canal habilitado; não contornar validação. |
| Resposta perdida / timeout | Não repetir às cegas; consultar código, situação e cronologia. Registrar dúvida para supervisão. |
| Conflito de atribuição ou revisão | Atualizar, conferir se o comando já foi realizado, aguardar resolução na Central; PWA bloqueia ações/GPS se múltiplas ocorrências ativas. |
| Organização inexistente/errada | Não prosseguir; revisar empresa ativa e pedir ajuste ao administrador. |

## 8. GIS, mapas e geolocalização

Consulte o [capítulo específico de GIS e GPS](GIS-GPS.md) com 12 procedimentos G01–G12, três fluxogramas, regras de qualidade e idade de posição, contingência, perfis e matriz de treinamento. M06 é a captura real disponível do controle de GPS; não comprova envio. As etapas complementares aguardam revisão visual e homologação.

## 9. Anotações e registros operacionais

Consulte [o capítulo de anotações](ANOTACOES-REGISTROS.md): AN01–AN09, descrição inicial, registro operacional da Central, registro do agente, cronologia, rascunho em memória, tratamento de falhas e exemplos por estado. M05 demonstra o campo na PWA, mas não comprova envio. Os demais passos aguardam revisão visual e homologação.

## Aceite do documento

- [x] Primeira redação por perfil, diagramas e caminhos alternativos.
- [x] Escopo mínimo V1.0 publicado com limites explícitos e referências de evidência real.
- [ ] Capturas reais com IDs e destaques, revisão passo a passo em versão homologada. Consultar [matriz](CAPTURAS.md).
- [ ] PDF navegável ilustrado com capturas revisadas, índice e versão.
- [ ] Aceite didático por representante de cada perfil / aparelho físico.
- [ ] Após aprovação expressa de Jefferson: disponibilizar conteúdo em **Manuais e Ajuda** (/manuais-ajuda), mantendo referência à versão; avaliar link no Mobile sem ampliar lógica.

**A correlação estática não certifica o funcionamento.** A revisão PDF 0.2 contém seis capturas de laboratório verificadas (C01, M01, M02, M03, M05 em aceita, M06 sem transmissão); consulte [a matriz](CAPTURAS.md) para a proveniência e o bloqueio #317. A publicação segue pendente.


## Roteiro de treinamento e evidência por estado

Usar somente conta de agente sintética, uma ocorrência ativa por equipe, organização autorizada e conexão HTTPS do laboratório. Antes de cada passo, conferir código, estado e equipe. Nesta seção, **estado semeado** significa que a base de teste foi preparada com o estado indicado — não é confirmação de que o comando anterior funcionou. Não usar este roteiro em atendimento real até aceite operacional.

| Etapa | Onde agir na PWA | Conferência antes da ação | Resultado a validar em execução operacional |
| --- | --- | --- | --- |
| M04 | Em **Atendimento**, com estado despachada, localizar **Aceitar despacho** e **Recusar**. | Ocorrência correta, sessão vigente e controles habilitados. | Ao aceitar, confirmar estado aceita na Central; ao recusar, confirmar a recusa e o retorno à fila quando aplicável. |
| M05-inicio | Em aceita, preencher **Registro da ocorrência** (mínimo 3 caracteres) e localizar **Iniciar/Retomar**. | O registro corresponde à ocorrência selecionada. | Estado em atendimento e cronologia atualizada, uma única vez. |
| M05-pausa | Em atendimento, registrar o motivo e localizar **Pausar**. | Não confundir pausa de atendimento com pausa de jornada. | Estado pausada e registro auditável. |
| M05-retomada | Em pausada, preencher registro e localizar **Iniciar/Retomar**. | Atribuição e sessão revalidadas. | Estado em atendimento e cronologia atualizada. |
| M07 | Em atendimento e com permissão de conclusão, preencher registro e localizar **Concluir**. | Verificar requisitos de formulário/evidência e ler confirmação. | Estado concluída confirmado na Central; desativar GPS ao encerrar. |
| M10-config | Em **Persistência opcional**, localizar **Manter resumo após fechar a aba**, **Salvar resumo** e **Ver resumo**. | Não há autorização para mutação offline. | Somente código, categoria e estado, retenção de até 15 minutos; revalidar ao reconectar. |

No roteiro visual, M04/M05-pausa/M05-retomada/M07 podem ser capturados em estados semeados separados, sem executar os botões. M10-config demonstra somente a configuração de resumo, não a recuperação offline. O aceite de cada transição depende de verificar resposta do servidor, estado atualizado na Central e histórico. Se resultado não for confirmado, não repetir a ação às cegas; consulte a supervisão.
