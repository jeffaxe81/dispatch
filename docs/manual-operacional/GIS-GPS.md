# 8. GIS, mapas e geolocalização — AXE Despacho V1.0

**Complemento à revisão PDF 0.2 — 24/12/2026 (BRT). Fonte para revisão e treinamento; não homologada.** Issue [#316](https://github.com/jeffaxe81/dispatch/issues/316), Central `c2e94520b2e049b4f5fe43c55899945d679f58c6` e Mobile `a4c296ae9de2ae26cafe08d6312e64ad381f8920` consultados. Esta seção não autoriza produção, não altera permissões e não cria funcionalidades. **NO_GO.**

## Objetivo e perfis

O GIS apresenta a localização das ocorrências e a última posição conhecida das equipes autorizadas. O GPS do agente coleta uma estimativa da posição do dispositivo mediante ação explícita. São informações distintas: o endereço do atendimento não muda quando a equipe se desloca; o GPS da equipe não é garantia de chegada nem rastreador independente da viatura.

| Perfil | Uso do recurso |
| --- | --- |
| Operador | Registrar e revisar endereço e coordenadas da ocorrência. |
| Despachador | Consultar mapa e recursos, verificar idade da posição e usar sugestão de proximidade/ETA se disponível; decidir e confirmar despacho autorizado. |
| Agente de campo | Compartilhar a localização da equipe durante atendimento autorizado, acompanhar qualidade, interromper envio quando necessário. |
| Supervisor | Monitorar mapa, posição antiga/indisponível, conflitos, fila e confirmar estado operacional. |
| Administrador autorizado | Configurar provedor cartográfico global, ponto de abertura e zoom; revisar auditoria e contingência. |

Pré-requisitos: conta individual, empresa ativa correta, perfil e escopo autorizados, ambiente homologado HTTPS, GPS/permissões para o agente, equipe/ocorrência vinculadas e conexão válida. Utilizar exclusivamente dados e coordenadas sintéticos em treinamento e nas capturas.

## 8.1 Fluxo integrado

```mermaid
flowchart TD
  O[Operador: endereço e coordenadas] --> V{Local conferido?}
  V -- Não --> O
  V -- Sim --> C[Central: ocorrência no mapa]
  C --> D[Despachador: consultar equipes e última posição]
  D --> F{Posição confiável e recurso apto?}
  F -- Não --> M[Confirmar por canal autorizado ou escolher outro recurso apto]
  F -- Sim --> E[Consultar sugestão por proximidade e ETA quando disponível]
  E --> M
  M --> H[Confirmar despacho autorizado]
  H --> A[Agente: aceitar e conferir atribuição]
  A --> G{GPS consentido e sessão válida?}
  G -- Não --> X[Sem compartilhamento; informar supervisão se necessário]
  G -- Sim --> P[Coletar leitura e verificar precisão]
  P --> Q{Leitura admissível?}
  Q -- Não --> P
  Q -- Sim --> R[Enviar via HTTPS autenticado; servidor valida]
  R --> S[Central: consultar posição recebida e idade]
  S --> T{Atendimento encerrado ou acesso perdido?}
  T -- Não --> P
  T -- Sim --> U[Desativar compartilhamento e confirmar cessação]
  X --> U
```

Diagrama didático; não é evidência de execução. Se houver recusa, voltar à fila conforme estado autorizado; a geolocalização não substitui confirmação de situação.

## 8.2 Central — mapa operacional

### G01 — Abrir e interpretar o mapa

1. Entre na Central, confirme **Empresa ativa** e abra a página inicial **Central** (`/`).
2. Localize **Mapa operacional**. Consulte os contadores de ocorrência(s) e equipe(s) posicionada(s).
3. Leia a legenda: baixa (azul/verde-azulado), média (amarelo), alta (laranja), crítica (vermelho); equipe (azul).
4. No mapa OpenStreetMap, selecione o marcador para consultar código/categoria da ocorrência ou código/nome/situação da equipe, conforme o conteúdo apresentado. No modo Google, os marcadores utilizam símbolos e títulos; não presumir os mesmos pop-ups.
5. Para abrir a ocorrência, use a fila correspondente em **Ocorrências**, pelo código. Não supor que clicar no marcador abra automaticamente seu detalhe.

**Resultado a validar:** marcadores correspondem aos registros autorizados e à legenda; equipe sem coordenadas não deve ser tratada como posicionada. A página inicial consulta a primeira página de até 100 ocorrências; o contador mostra o recorte entregue ao componente, não um inventário completo de todas as ocorrências da empresa.

**Captura G01:** mapa real com legenda e marcadores de treinamento; G01a: pop-up de ocorrência/equipe. Pendentes de revisão visual; o mapa base externo não pode ser substituído por imagem inventada.

### G02 — Registrar ou revisar o local da ocorrência

1. Abra **Ocorrências** → **Nova ocorrência**.
2. Preencha **Local da ocorrência**, **Latitude** e **Longitude**. Confirme endereço e coordenadas com origem autorizada. Latitude entre −90 e 90; longitude entre −180 e 180. Não inverter sinais ou campos.
3. **Minha posição** obtém a posição do dispositivo usado pelo operador; utilize apenas se realmente estiver no local da ocorrência e houver autorização. Não localiza automaticamente um endereço digitado.
4. Clique em **Criar ocorrência** apenas após conferir os dados; aguarde confirmação. Caso tenha sido gravada, consulte o código antes de qualquer repetição.
5. Abra o detalhe e confira o local. Se necessário e autorizado, use **Editar dados** e os campos apresentados; confirme alteração e cronologia.

**Resultado a validar:** endereço e coordenadas corretos no registro e marcador correspondente no mapa quando incluído no recorte. Em treinamento, exemplo de coordenada sintética 0,0 não representa um local real de atendimento. O formulário continua sujeito ao bloqueio [#317](https://github.com/jeffaxe81/dispatch/issues/317) observado em laboratório.

**Captura G02:** reutilizar/estender O02; realçar Local da ocorrência, Latitude, Longitude e Minha posição.

### G03 — Atualizar mapa e identificar posição antiga

1. Na Central, ajuste **Intervalo de atualização automática**: a cada 5, 10, 30 segundos, 1 minuto ou **Somente manual**.
2. Clique em **Atualizar agora** para consultar os dados. Se aparecer **Não foi possível atualizar. Verifique a conexão e tente novamente**, trate a tela como possivelmente antiga.
3. No mapa, confira **Limite de atualização (min)**. O estado inicial do componente é 5 minutos; campo aceita valores inteiros de 1 a 1440. O limite classifica a idade da posição exibida; não muda a frequência de coleta GPS nem a cadência de consulta.
4. Confira o contador de posição(ões) desatualizada(s), sem horário confiável e sem localização disponível. Em **Equipes**, confirme o horário em **Última posição**.
5. Se a posição não for recente e confiável, confirme por canal operacional autorizado antes de decidir despacho. Nunca assumir que o marcador antigo representa a posição atual.

| Estado | Interpretação | Conduta |
| --- | --- | --- |
| Atual | Coordenadas válidas, horário válido dentro do limite escolhido. | Conferir equipe, disponibilidade e contexto; não é prova de precisão nem chegada. |
| Desatualizada | Coordenadas válidas, horário anterior ao limite. | Confirmar posição; no OpenStreetMap consultar também o texto/pop-up e contador; não depender da cor. |
| Horário desconhecido | Coordenadas válidas com horário ausente, inválido ou futuro. | Não considerar recente; consultar a equipe/supervisão. |
| Indisponível | Coordenadas ausentes ou inválidas. | Não considerar a equipe posicionada; consultar **Equipes** e confirmar por canal autorizado. |

**Capturas G03a–G03d:** estados acima com dados sintéticos e limite exibido. Em OpenStreetMap o marcador de equipe é azul mesmo quando a posição está antiga (indicação textual e resumo); no Google a cor pode distinguir atraso/horário desconhecido. Não usar a cor como único critério.

### G04 — Conferir a equipe e a viatura

1. Abra **Equipes** (`/equipes`) e identifique o código da equipe.
2. Confira **Viatura**, **Jornada**, situação de disponibilidade e **Última posição**.
3. Caso conste **Sem localização** ou haja divergência, não assuma que a equipe está no endereço do atendimento. Atualize a consulta ou acione o responsável.
4. Retorne ao detalhe da ocorrência quando estiver autorizado.

**Resultado a validar:** vínculo de equipe/viatura e idade de posição coerentes. A posição vem da equipe; não comprova telemetria autônoma do veículo. Jornada ativa, por si só, não significa recurso disponível.

**Captura G04:** cartão real de Equipes, com Viatura, Jornada e Última posição, associado a D02.

### G05 — Despachar por proximidade e ETA

1. Abra a ocorrência apta a despacho e clique **Despachar equipe**.
2. Durante **Calculando proximidade e ETA das equipes posicionadas...**, aguarde o retorno.
3. Quando houver **Sugestão por proximidade**, leia equipe, distância e **ETA aproximado**. Se estiver indicado **km em linha reta · ETA indisponível**, distância não representa trajeto rodoviário nem prazo de chegada.
4. Verifique a posição recente, disponibilidade, jornada, escopo, capacidade e necessidades do atendimento. Não selecionar automaticamente a equipe só porque o sistema a sugeriu.
5. Use a sugestão para pré-selecionar ou escolha **Equipe disponível**. Clique **Confirmar despacho** somente quando a seleção estiver correta; valide atribuição e cronologia.

**Resultado a validar:** uma única atribuição autorizada. ETA é estimativa, não SLA, tempo de deslocamento garantido nem prova de chegada. Pode ocorrer **Não foi possível calcular ETA agora. O despacho manual continua disponível.** Não inventar uma previsão; decidir pelo fluxo manual autorizado. Não presumir navegação curva a curva ou rota desenhada no mapa inicial.

**Capturas G05a/G05b:** diálogo real com sugestão/ETA e cenário sem ETA, identificado como contingência (sem forçar serviço externo ou usar dados de cliente).

## 8.3 Mobile — GPS do agente de campo

### G06 — Iniciar compartilhamento

1. Abra a **PWA no endereço HTTPS autorizado**. Entre na central, confira **Equipe e organização** e a ocorrência em **Ocorrências atribuídas**.
2. Aceite o despacho quando autorizado; confirme a atualização. A localização só pode ser compartilhada com exatamente uma ocorrência ativa e sessão/escopo recentes.
3. Abra **Localização da equipe** e marque **Compartilhar localização enquanto o aplicativo estiver ativo**. Conceda a permissão do navegador/dispositivo quando solicitada, somente se autorizado.
4. Aguarde **Aguardando posição...** ou mensagem orientativa; confira o monitor de precisão.
5. O despachador deve consultar a **Última posição** em Equipes e a idade no mapa. O interruptor ligado não comprova entrega; a confirmação exige posição efetivamente recebida pela Central.

**Evidência disponível:** M06 da revisão PDF 0.2, p. 16 — captura PWA em 412 × 915, lote [51572333799](https://github.com/jeffaxe81/dispatch/actions/runs/51572333799), sem transmissão e com ocorrência semeada. Prova o controle visível, não GPS em movimento. Ver [matriz](CAPTURAS.md).

### G07 — Interpretar a precisão e qualidade do sinal

Na seção **Localização da equipe**, leia **Precisão atual (estimada)**, qualidade e indicação do **Assistente de qualidade GPS** (tendência, mediana estimada e leituras recentes). A precisão horizontal estimada é expressa em metros; quanto menor, melhor, sem garantia de posição exata.

| Precisão horizontal estimada | Classificação apresentada | Orientação |
| --- | --- | --- |
| Até 20 m | Excelente | Dentro da meta operacional; conferir contexto e autorização. |
| Acima de 20 e até 50 m | Boa | Dentro da meta de 50 m. |
| Acima de 50 e até 250 m | Precisão reduzida | Leitura pode ser enviada se todos os demais requisitos forem atendidos; aguarde sinal melhor quando possível. |
| Acima de 250 m | Não confiável | Leitura não é enviada. Aguarde ou procure área segura com melhor recepção. |
| Sem leitura recente (ou sem compartilhamento) | Aguardando medição | Não tratar como posição atual. Confirme permissão, sessão e sinal. |

O monitor considera a leitura recente por até 30 segundos quando ativo; não confundir este intervalo com o limite de idade do mapa. O assistente é análise estatística local, sem IA externa conectada; não altera coordenadas ou autoriza envio. Não utilizar a precisão como prova de presença em endereço.

**Capturas G07a–G07e:** monitor de precisão/assistente em estado inativo e leituras sintéticas de cada faixa. Só após teste controlado; não registrar coordenada pessoal nem enviar GPS real para obter imagem.

### G08 — Perda de rede, permissão ou envio sem confirmação

```mermaid
flowchart TD
  A[GPS em primeiro plano] --> B{Rede, sessão, escopo e permissão válidos?}
  B -- Sim --> C{Precisão admissível?}
  C -- Sim --> D[Enviar leitura e aguardar retorno]
  C -- Não --> E[Aguardar leitura melhor sem forçar envio]
  E --> B
  B -- Não --> F[Interromper compartilhamento; revalidar Central]
  D --> G{Envio confirmado?}
  G -- Sim --> B
  G -- Não --> H[Envio pendente sem confirmação]
  H --> I{Mesma atribuição e autorização revalidadas, prazo vigente e controle habilitado?}
  I -- Sim --> J[Consentir novamente e Confirmar nova tentativa]
  I -- Não --> K[Descartar]
  J --> L[Conferir retorno sem repetir às cegas]
  K --> F
```

- **GPS indisponível / permissão revogada:** verifique permissão do dispositivo, sinal e conexão, sem contornar bloqueio; reative apenas após revalidar a operação.
- **Sem conexão / sessão revogada / escopo alterado:** parar compartilhamento; ao recuperar, **Atualizar**, revalidar empresa, equipe e atribuição. Se a sessão expirou ou foi revogada, reentrar somente quando permitido.
- **Envio GPS sem confirmação:** a PWA exibe opção por até 30 s. Valide a Central, reative o compartilhamento com consentimento e use **Confirmar nova tentativa** somente se estiver habilitada, na mesma atribuição autorizada; caso contrário **Descartar**. Não repetir automaticamente. A sequência persistente/idempotência definitiva deve ser homologada separadamente na [Central #266](https://github.com/jeffaxe81/dispatch/issues/266).
- **Conflito de múltiplas ocorrências ativas:** controles e GPS ficam bloqueados; acione despacho/supervisão para saneamento. Não trocar de conta para contornar.
- **Privacidade:** resumo opcional da PWA contém apenas código/categoria/estado por até 15 min; não contém coordenadas, endereço, descrição ou credenciais. Não autoriza ações offline.

**Capturas G08a–G08d:** permissão/sinal, rede interrompida, recuperação pendente/Descartar e conflito. Produzir com falhas controladas e dados sintéticos, sem gerar tela fictícia.

### G09 — Encerrar compartilhamento

1. Quando não houver mais necessidade operacional, desmarque **Compartilhar localização enquanto o aplicativo estiver ativo**.
2. Confirme **Compartilhamento desativado**. Ao finalizar, siga a conclusão da ocorrência e jornada quando aplicável e use **Sair**.
3. A Central pode manter a última posição anteriormente recebida; esse marcador não significa continuidade do envio. Verifique horário e classificação no mapa. No teste operacional, exigir evidência de cessação da transmissão, inclusive após perda de autorização.

**Captura G09:** controle desativado e mensagem; M06 preexistente é evidência de tela, não prova de cessação após rastreamento.

### G10 — Android nativo e tela bloqueada (GATE ABERTO)

O APK debug é prévia técnica; a PWA em primeiro plano não é rastreamento nativo com tela bloqueada. Na base consultada a PWA informa que a função de segundo plano requer serviço nativo homologado, permissões e notificação persistente e não está ativa na versão atual. Não divulgar como recurso operacional validado.

Na homologação Android 14/15/16: validar autenticação nativa ([Mobile #4](https://github.com/jeffaxe81/axe-despacho-mobile/issues/4)), início explícito de compartilhamento, notificação, tela bloqueada, economia de bateria, rede interrompida, GPS desligado, permissão revogada, interrupção do processo e encerramento; correlacionar com posição recebida e proteção contra replay ([Mobile #5](https://github.com/jeffaxe81/axe-despacho-mobile/issues/5), [Central #266](https://github.com/jeffaxe81/dispatch/issues/266)). Emulador não substitui teste físico. Não instruir usuário a habilitar permissões de segundo plano como se funcionalidade estivesse liberada.

**Captura G10:** separada por dispositivo/API e cenário, com data, SHA e estado; pendente de homologação.

## 8.4 Supervisão, contingência e administração

### G11 — Acompanhar cenário degradado

```mermaid
flowchart TD
  A[Supervisor: verificar mapa e contadores] --> B{Mapa base ou ETA indisponível?}
  B -- Não --> C[Conferir idade das posições e fila]
  B -- Sim --> D[GIS degradado: confirmar aviso]
  D --> E[Usar Equipes, Ocorrências e cronologia autorizadas]
  E --> F[Confirmar posição por canal autorizado e despachar manualmente]
  F --> G[Acionar suporte e registrar exceção]
  G --> C
```

No aviso **GIS degradado**, não tratar ausência de mapa base como ausência de ocorrência ou perda automática do GPS. Use **Equipes**, **Ocorrências** e cronologia, confirmando que as consultas operacionais estão efetivamente disponíveis. Em **Google Maps indisponível**, não altere provedor se não possuir função administrativa. Se a fila também falhar, informe suporte e opere conforme contingência institucional; não declare o sistema plenamente utilizável apenas porque o componente mantém seu aviso.

**Captura G11:** falha cartográfica controlada, aviso e dados operacionais disponíveis quando autorizados; distinguir de falha do backend.

### G12 — Configurar mapa operacional (administração)

1. Com conta administrativa autorizada entre em **Configurações gerais** (`/administracao/configuracoes`) → **Mapa operacional**.
2. Configure **Latitude do centro** (−90 a 90), **Longitude do centro** (−180 a 180) e **Zoom padrão** (8 a 20), conforme política aprovada.
3. **Tipo de mapa**: Mapa padrão, Satélite, Terreno, Híbrido; **Trânsito**. Estes controles são do formulário e sua aplicação depende do provedor; não presumir suporte no OpenStreetMap.
4. Selecione **Provider de mapa**: **OpenStreetMap preferencial (recomendado)**, **Somente OpenStreetMap** ou **Google Maps (transição)** conforme política. Os dois primeiros usam Leaflet/OpenStreetMap na base consultada; não afirmar failover bidirecional automático. Google é opção legada de transição.
5. **Ajuste automático** aparece como reservado na configuração; o componente Leaflet enquadra quando há múltiplos pontos, mas não afirmar que a chave governa todos os modos.
6. Clique **Salvar configurações** em ambiente autorizado, verifique retorno, reabra mapa e consulte log quando permitido. A configuração é global: não a altere em produção para testes ou capturas. Não acessar reinicialização de dados.

**Captura G12:** formulário administrativo real, sem dados sensíveis; preferencialmente em leitura, sem alterar parâmetros globais.

## 8.5 Matriz de treinamento e aceite

| Cenário | Resultado exigido | Estado documental |
| --- | --- | --- |
| G01/G02: mapa, coordenada e legenda | Marcadores e dados do mesmo escopo; coordenada do atendimento conferida | Redação baseada em código, imagem pendente (#317) |
| G03/G04: posição recente, antiga, desconhecida e indisponível | Idade e vínculo conferidos; posição velha nunca tratada como atual | Redação baseada em código; imagens e demonstração pendentes |
| G05: sugestão/ETA e indisponibilidade | Decisão humana e atribuição autorizada, sem ETA fictício | Redação baseada em código; capturas pendentes |
| G06/G09: ativar e interromper | Consentimento explícito, entrega confirmada, cessação comprovada | M06: imagem real do controle, não operação GPS; demais evidências pendentes |
| G07: faixas de precisão e assistente | Estimativa correta, leitura acima de 250 m não transmitida | Redação baseada em código; execução e imagens pendentes |
| G08: recuperação e conflito | Sem envio indevido; revalidação e decisão explícita | Pendente de demonstração/revisão |
| G10: Android nativo | Aparelhos físicos e fluxo autenticado com tela bloqueada | Gate aberto, sem aprovação |
| G11/G12: contingência e configuração | Aviso real; consultas verificadas; configuração autorizada e auditada | Pendente de captura e validação |

Critério de publicação: simular casos positivos e negativos com perfis e dados sintéticos; verificar versão, SHA, manifesto, integridade, revisão visual, ausência de dados pessoais e evidência de retorno do servidor. Aprovação expressa do responsável antes de incorporar ao PDF definitivo e à seção Manuais e Ajuda. Não confundir captura de controle, fixture semeada, teste automatizado e homologação operacional.

### Fontes versionadas consultadas

- [Página inicial e consultas](../../client/src/pages/Home.tsx), [Mapa operacional](../../client/src/components/OperationalMap.tsx), [Leaflet](../../client/src/components/LeafletOperationalMap.tsx), [classificação temporal](../../client/src/lib/teamPositionFreshness.ts), [controles de atualização](../../client/src/components/RefreshControls.tsx).
- [Ocorrências](../../client/src/pages/IncidentsPage.tsx), [Detalhe e sugestão por proximidade](../../client/src/pages/IncidentDetailPage.tsx), [Equipes](../../client/src/pages/TeamsPage.tsx), [Configurações gerais](../../client/src/pages/GeneralSettingsPage.tsx), [Aplicativo Agente da Central](../../client/src/pages/AgentPage.tsx).
- [Mobile PWA](https://github.com/jeffaxe81/axe-despacho-mobile/blob/a4c296ae9de2ae26cafe08d6312e64ad381f8920/src/App.tsx), [limites de precisão](https://github.com/jeffaxe81/axe-despacho-mobile/blob/a4c296ae9de2ae26cafe08d6312e64ad381f8920/src/lib/gpsPrecision.ts), [monitor](https://github.com/jeffaxe81/axe-despacho-mobile/blob/a4c296ae9de2ae26cafe08d6312e64ad381f8920/src/components/GpsPrecisionMonitor.tsx), [assistente local](https://github.com/jeffaxe81/axe-despacho-mobile/blob/a4c296ae9de2ae26cafe08d6312e64ad381f8920/src/components/GpsQualityAssistant.tsx).
- [D-005 — Arquitetura GIS](../D-005-GIS-OPEN-SOURCE.md) como referência arquitetural/roadmap, não prova de disponibilidade de heatmap, trilhas históricas, geofencing ou monitoramento em segundo plano.
