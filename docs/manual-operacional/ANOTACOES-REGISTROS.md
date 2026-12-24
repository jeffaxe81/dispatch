# 9. Anotações e registros operacionais — AXE Despacho V1.0

**Complemento à revisão PDF 0.2 — 24/12/2026 (BRT). Fonte para revisão e treinamento; não homologada.** Issue [#316](https://github.com/jeffaxe81/dispatch/issues/316). Código confrontado: Central `3e10107c085f77ece8a01854d5c1b9d73cb77eca`, Mobile `a4c296ae9de2ae26cafe08d6312e64ad381f8920`. Sem alterar funcionalidades, permissões ou regras do atendimento. **NO_GO.**

## 9.1 Objetivo e diferença entre os registros

Uma anotação operacional explica a ação realizada, seu motivo ou a atualização relevante. Nesta versão não deve ser confundida com um bloco de notas livre independente ou uma mensagem de chat. As funções verificadas são:

| Registro | Onde | Finalidade |
| --- | --- | --- |
| Descrição inicial | Central > Nova ocorrência | Descrever o fato conhecido no momento do registro. |
| Registro operacional | Central > detalhe > Atualizar situação | Explicar mudança de situação autorizada. |
| Registro da ocorrência | PWA Mobile > Atendimento | Justificar início, pausa, retomada ou conclusão autorizada. |
| Cronologia | Central > detalhe da ocorrência | Consultar eventos, mensagem, data/hora, autor e equipe quando disponível. |
| Auditoria | Central, conforme permissão | Rastrear mudanças autorizadas e responsáveis. |
| Evidências e anexos | Aplicativo Agente da Central (/agente), quando permitido | Anexar documentos e completar formulários exigidos. Não confundir com o campo textual da PWA. |

**Texto digitado não equivale a registro confirmado.** O campo Mobile aceita até 1.000 caracteres; o servidor valida o texto de transição após retirar espaços nas extremidades (mínimo de 3 e máximo de 1.000 caracteres). A Central também exige o mínimo para confirmar a transição, mas não presumir que o formulário limite fisicamente a digitação a 1.000. A anotação de transição depende da autorização efetiva, organização, equipe, situação/revisão atual, sessão e confirmação da Central. A conclusão exige permissão específica e pode exigir formulário adicional.

## 9.2 Perfis

| Perfil | Conduta |
| --- | --- |
| Operador | Registrar descrição inicial; complementar dados autorizados e usar o registro operacional ao encaminhar situação permitida. |
| Despachador | Consultar histórico, registrar motivo de atualização autorizada, verificar situação e origem antes de despachar ou reatribuir. |
| Agente de campo | Selecionar ocorrência atribuída, escrever o relato no momento da ação e confirmar transição permitida. |
| Supervisor | Verificar cronologia e auditoria no escopo permitido; identificar discrepâncias e solicitar esclarecimento pelo fluxo institucional. |
| Administrador | Conferir permissões de transição/consulta/conclusão e orientar recuperação; não assumir acesso operacional irrestrito. |

## 9.3 Fluxo do registro do agente

```mermaid
flowchart TD
  A[Ocorrências atribuídas] --> B[Selecionar a ocorrência e conferir código e situação]
  B --> C[Digitar Registro da ocorrência]
  C --> D{Texto válido e ação habilitada?}
  D -->|Não| E[Revisar dados, conexão e autorização]
  E --> B
  D -->|Sim| F[Acionar Iniciar/Retomar, Pausar ou Concluir]
  F --> G{Central confirmou?}
  G -->|Sim| H[Conferir nova situação e cronologia na Central]
  G -->|Não ou desconhecido| I[Não repetir às cegas; atualizar e conferir estado]
  I --> B
```

## 9.4 Passo a passo por tela

### AN01 — Registrar descrição inicial (Operador;O02)
1. Na Central, abra **Ocorrências > Nova ocorrência**.
2. Preencha os dados obrigatórios e **Descrição inicial**, com fatos conhecidos e contexto suficiente para o recurso autorizado.
3. Clique **Criar ocorrência**. Aguarde retorno, confira código e descrição no detalhe.
4. Se precisar corrigir dados autorizados, utilize **Editar dados > Salvar alterações**. Não substituir o histórico por uma descrição reescrita nem usar exclusão para corrigir relato.

### AN02 — Registrar mudança na Central (Operador/Despachador autorizado; O05/D04)
1. Abra a ocorrência correta e confira código, situação, equipe e organização.
2. Quando disponível, clique **Atualizar situação**, escolha **Próxima situação** e preencha **Registro operacional**.
3. Explique a razão ou atualização relevante. Clique **Confirmar alteração**.
4. Confira a nova situação e **Cronologia**. Caso haja erro de permissão, situação inválida ou revisão desatualizada, atualize a tela e reavalie; não tente contornar a restrição.
5. O Kanban, quando permitido, pode gerar mensagem padrão da ação em vez de uma descrição digitada; utilize o detalhe quando houver necessidade de explicação específica e a transição estiver autorizada.

### AN03 — Início de atendimento (Agente; M05)
1. Na PWA autorizada, selecione a ocorrência atribuída em situação aceita.
2. Em **Registro da ocorrência**, informe a ação e o contexto. Exemplo fictício: "Equipe iniciou avaliação do local e conferiu o chamado."
3. Toque **Iniciar/Retomar** quando habilitado. Confira a situação retornada.
4. O botão desabilitado pode indicar texto curto, ausência de revisão, sessão/escopo não validado, falta de rede, conflito ou operação em curso. Não insista em comandos bloqueados.
5. A captura real **M05** (PDF 0.2, p. 15) demonstra apenas o preenchimento e o botão no estado aceita, sem executar a transição.

### AN04 — Pausar atendimento (Agente; M05-pausa)
Na situação em atendimento, escreva o motivo objetivo (exemplo fictício: "Atendimento pausado; aguardando material de apoio.") e toque **Pausar** quando habilitado. Verifique a mudança para pausada. Não tratar pausa do atendimento como pausa da jornada.

### AN05 — Retomar (Agente; M05-retomada)
Na ocorrência pausada, escreva o fato que permitiu a retomada (exemplo: "Material disponibilizado; iniciada nova avaliação do local."). Use **Iniciar/Retomar** quando habilitado. Confirme a situação em atendimento.

### AN06 — Concluir (Agente; M07)
Em atendimento, preencha um relato com resultado e eventual pendência ou encaminhamento. Exemplo: "Verificação concluída; local inspecionado e orientação registrada. Sem pendência de campo identificada." Use **Concluir** somente quando autorizado e confirme a ação. Se a Central exigir formulário de conclusão, use o canal homologado que apresenta o formulário; não force encerramento nem declare serviço concluído sem confirmação.

### AN07 — Conferir histórico (Central; O04/D05/S02)
1. Abra a ocorrência pelo código e consulte **Cronologia**.
2. Confira mensagem da transição, situação, data/hora, autor e equipe quando exibida. O servidor registra evento de mudança e auditoria.
3. Havendo divergência ou resposta desconhecida, confira a situação atual e consulte supervisão antes de qualquer tentativa adicional.
4. Não instruir edição ou remoção de eventos já auditados como recurso comum. Se houver erro factual, encaminhar a correção pelo procedimento autorizado, preservando rastreabilidade.

### AN08 — Rascunho, perda de rede e conflito (Agente; M10/X)
O rascunho de Registro da ocorrência é mantido em memória enquanto o componente está ativo e associado a organização, usuário, equipe, ocorrência, estado e revisão. A mudança desse contexto, seleção de outro cartão, revogação ou saída pode limpar o texto; após êxito a PWA limpa o campo. Não presumir persistência em disco, sincronização offline ou recuperação após fechamento. O resumo offline opcional contém apenas informação mínima autorizada, não o relato completo.

- Sem rede: não executar transições; aguarde conexão e revalide a ocorrência. Se o texto não estiver mais disponível, redija novamente após conferir o estado.
- Timeout ou retorno desconhecido: **não repetir às cegas**. Consultar situação e cronologia e só agir se necessário e autorizado.
- Conflito/revisão alterada: atualizar, confirmar situação e escrever novo registro coerente com o contexto atual. Não copiar relato de outra ocorrência.
- Campo obrigatório ausente: preencher informação real pertinente; não usar caracteres aleatórios para liberar o botão.

### AN09 — Anexos e formulário (Agente; M08)
No Aplicativo Agente da Central, quando autorizado, seguir **Evidências e anexos** e o formulário efetivamente exibido. Não incluir fotos, documentos, coordenadas ou dados pessoais desnecessários. Informar no relato apenas o contexto adequado, sem inventar que o campo textual do Mobile dedicado faz upload. Consultar o capítulo de GIS/GPS para localização.

## 9.5 Como escrever anotações úteis

Estrutura didática sugerida (não são campos adicionais da interface):

- **Fato:** o que foi observado.
- **Ação:** o que a equipe fez.
- **Resultado:** o que se verificou, inclusive se não foi possível concluir.
- **Pendência/próximo passo:** o que falta e quem deve acompanhar, se aplicável.

Escrever com clareza e objetividade, diferenciar observação de hipótese e evitar abreviações ambíguas. Não registrar senha, token, dados pessoais excessivos, informações de outros atendimentos ou coordenadas fictícias como se fossem reais. Não inventar resultados para cumprir o mínimo de caracteres.

## 9.6 Acessibilidade e treinamento

O rótulo **Registro da ocorrência** identifica o campo textual. Treinar navegação de teclado, foco e leitor de tela na sequência seleção > relato > ação, inclusive foco após confirmação e erro. O resultado deve ser comunicado sem depender exclusivamente de cores. Os testes automatizados da issue Mobile #32 não equivalem a homologação física; validar TalkBack, fonte grande e zoom. Usar o ambiente de homologação com dados sintéticos, jamais o APK debug como operação real.

## 9.7 Matriz de evidências e aceite

| ID | Captura / prova requerida | Estado |
| --- | --- | --- |
| AN01 | Nova ocorrência, descrição inicial e detalhe confirmado | Associado O02/O04, sem imagem revisada. |
| AN02 | Diálogo Central Atualizar situação, Registro operacional, confirmação e cronologia | Pendente; #317 afeta a fila. |
| AN03 | PWA Registro da ocorrência, botão Iniciar/Retomar | M05 autenticada em PDF 0.2, p.15; não demonstra envio. |
| AN04/AN05 | Pausar e retomar; texto e situação semeada | Vistas do lote 51651549147 ainda não aceitas visualmente; demonstrar transição separadamente. |
| AN06 | Conclusão e variante formulário exigido | M07 no lote parcial, revisão pendente. |
| AN07 | Cronologia com autor/data e nota sintética após transição confirmada | Pendente. |
| AN08 | Falta de rede, revisão alterada, texto limpo/reentrada, resposta desconhecida | Pendente; usar fixture autorizada e mostrar limitação. |
| AN09 | Aplicativo Agente da Central, evidências/formulários autorizados | Pendente. |

Registrar cada captura real com manifesto e SHA-256, versão, data, contexto sintético e limitações. AN01–AN09 são IDs complementares, não aumentam os 34 IDs-base. O aceite exige treinamento por perfil, validação realista dos fluxos e aprovação expressa antes de publicar no módulo Manuais e Ajuda. Não alegar funcionalidade autônoma de notas, edição de cronologia, fila offline ou sincronização automática sem implementação/evidência específica.

Fontes de código: [Central — detalhe](https://github.com/jeffaxe81/dispatch/blob/3e10107c085f77ece8a01854d5c1b9d73cb77eca/client/src/pages/IncidentDetailPage.tsx), [validação de transição](https://github.com/jeffaxe81/dispatch/blob/3e10107c085f77ece8a01854d5c1b9d73cb77eca/server/tenantAwareAppRouter.ts), [Mobile — interface](https://github.com/jeffaxe81/axe-despacho-mobile/blob/a4c296ae9de2ae26cafe08d6312e64ad381f8920/src/App.tsx), [rascunho](https://github.com/jeffaxe81/axe-despacho-mobile/blob/a4c296ae9de2ae26cafe08d6312e64ad381f8920/src/lib/incidentDraft.ts). **NO_GO.**
