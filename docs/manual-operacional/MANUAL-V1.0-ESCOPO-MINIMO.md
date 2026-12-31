# AXE Dispatch — Manual operacional V1.0

## Escopo mínimo aprovado

Esta versão é um manual de referência para treinamento controlado. Ela documenta somente comportamentos confrontados com a Central/Mobile e mantém explícitas as limitações de homologação. Não substitui a homologação operacional, não libera produção e não transforma estados semeados em transições aprovadas.

**Branch de referência:** `integration/master-30-frentes`  
**HEAD da rodada:** `6e5a400b1cadec48f049cc8426c6ec1ce067cbc5`  
**Dados:** exclusivamente sintéticos  
**Status:** produção **NO_GO**

## 1. Entrada e segurança

1. Acesse a Central pela origem HTTPS autorizada.
2. Informe usuário e senha sem compartilhá-los.
3. Confirme a empresa ativa e o escopo exibido.
4. Não troque de perfil, equipe ou empresa para contornar uma negativa.
5. Em sessão expirada, revogação ou erro de autorização, interrompa a operação e autentique novamente somente quando autorizado.

O servidor permanece autoritativo para autenticação, RBAC, tenant e permissões. Capturas de laboratório não autorizam operação produtiva.

## 2. Operador — registrar e revisar ocorrência

```mermaid
flowchart TD
  A[Entrar e conferir empresa] --> B[Nova ocorrência]
  B --> C[Preencher obrigatórios]
  C --> D{Validação aprovada?}
  D -- Não --> C
  D -- Sim --> E[Criar ocorrência]
  E --> F[Consultar código e detalhe]
  F --> G[Conferir cronologia]
```

- Use **Ocorrências → Nova ocorrência**.
- Preencha tipificação, prioridade, origem, local, coordenadas sintéticas no treinamento e descrição.
- Crie uma única vez e aguarde a resposta do servidor.
- Em resposta perdida, consulte o código e a cronologia antes de repetir.
- Não exclua ou repita uma mutação para desfazer dúvida operacional.

## 3. Despachador — analisar e encaminhar

```mermaid
flowchart TD
  A[Fila autorizada] --> B[Conferir prioridade e detalhe]
  B --> C[Conferir equipe, viatura e jornada]
  C --> D{Recurso apto?}
  D -- Não --> A
  D -- Sim --> E[Despachar e confirmar]
  E --> F[Acompanhar retorno]
  F --> G{Recusa ou conflito?}
  G -- Sim --> A
  G -- Não --> H[Conferir cronologia e conclusão]
```

- Se o perfil exigir equipe, selecione explicitamente uma equipe autorizada.
- Não trate posição antiga, ETA ou sugestão automática como garantia de disponibilidade.
- Em recusa ou conflito, atualize a fila e use somente as transições autorizadas.
- A fila sem equipe usa o filtro explícito de ocorrências não atribuídas quando disponível.

## 4. Agente de campo — aceitar, executar e registrar

- Abra a PWA HTTPS autorizada ou o modo de laboratório identificado.
- Confirme empresa, equipe, ocorrência e situação antes de agir.
- Aceite ou recuse o despacho uma única vez e aguarde a confirmação.
- Para iniciar, pausar, retomar ou concluir, informe o registro operacional exigido.
- Compartilhe GPS somente em atendimento ativo, com consentimento e permissão do dispositivo.
- Desative o compartilhamento ao finalizar ou interromper o atendimento.
- Em falha de rede, não repita mutações às cegas; reconecte, atualize e confira a cronologia.

**Limite:** APK debug, estados semeados e capturas de controle não equivalem a homologação física Android, GPS nativo ou produção.

## 5. Supervisor e administrador

### Supervisor

- Consulte fila, mapa, cronologia, auditoria, indicadores e jornada somente dentro do escopo autorizado.
- Use os filtros exibidos e confirme a data da última atualização.
- Em exceção, acione o responsável; não assuma silenciosamente o papel de agente.

### Administrador

- Configure organizações, unidades, equipes, viaturas, perfis e usuários com menor privilégio.
- Valide acessos com contas sintéticas separadas.
- Não use conta administrativa para operar ocorrências diariamente.
- Procedimentos de backup/restore e recuperação permanecem gates técnicos separados.

## 6. Exceções essenciais

| Situação | Conduta segura |
|---|---|
| Sem conexão | Parar mutações e GPS; reconectar, atualizar e revalidar o estado. |
| Recusa | Conferir cronologia e retornar a ocorrência à fila somente se permitido. |
| Sessão expirada/revogada | Interromper, autenticar novamente e revalidar escopo. |
| GPS indisponível | Não forçar envio; revisar permissão e consentimento. |
| Campo obrigatório ausente | Corrigir pelo fluxo da tela; não contornar validação. |
| Resposta perdida | Consultar código, situação e cronologia antes de reenviar. |
| Conflito de atribuição | Atualizar a fila e aguardar decisão autorizada. |

## 7. Evidências reais disponíveis

| Evidência | Resultado | Limite |
|---|---|---|
| `51681456235` | O03–O05 validados em HTTPS/MySQL 8.4; O05 persistido em MySQL | Dados sintéticos; não representa manual completo |
| `51668876636` | Filtros de equipe, isolamento e permissões da Central | Evidência funcional, não cobertura documental total |
| `51669906861` | Indicador manual/automático corrigido e revisado | Relacionada à #318 |
| Artefato `17806204590` | ZIP íntegro com 16 capturas | Variantes não elevam automaticamente a cobertura-base |

Não foram incorporadas imagens fictícias, capturas de produção, coordenadas reais ou credenciais.

## 8. Limitações e evolução

Esta entrega simplificada fecha o núcleo documental de referência, mas não promete:

- cobertura fotográfica de todas as 34 telas-base;
- homologação física Android ou iOS;
- GPS em tela bloqueada ou posse física do dispositivo;
- publicação de uma operação produtiva;
- backup/restore, offline ou sincronização automática além das evidências específicas já aprovadas.

A evolução posterior deve completar as capturas restantes, revisar o PDF com evidências visuais aprovadas, executar aceite didático por perfil e promover o conteúdo somente após decisão expressa de homologação.

## Referências

- [Fonte completa do manual](README.md)
- [Matriz de capturas](CAPTURAS.md)
- [GIS e GPS](GIS-GPS.md)
- [Anotações e registros](ANOTACOES-REGISTROS.md)
- [Issue #316](https://github.com/jeffaxe81/dispatch/issues/316)
