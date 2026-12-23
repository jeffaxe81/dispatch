# M14 — Experiência do ativo dentro do Despacho

## Objetivo

Disponibilizar contexto de ativos dentro do detalhe de uma ocorrência sem duplicar o módulo de Inventário e sem criar dependência operacional do Motor de Ativos para o núcleo do Despacho.

## Fluxo operacional

Na tela de detalhe da ocorrência, o painel **Ativo relacionado** permite:

1. pesquisar ativos por código ou nome;
2. selecionar um ativo e carregar seu resumo contextual;
3. consultar a localização do ativo, quando disponível;
4. visualizar ativo e ocorrência no mapa operacional;
5. registrar no Motor de Ativos a referência da ocorrência;
6. abrir o prontuário completo no produto de Inventário configurado.

## Degradação controlada

Se o Motor de Ativos estiver indisponível, apenas o painel de Inventário apresenta estado de erro e opção de nova tentativa. Consulta, edição, despacho, transições, NEO e demais funções da ocorrência continuam operacionais.

## Contratos e isolamento

- O Despacho utiliza somente o `AssetInventoryClient` REST versionado.
- Não há consulta ou escrita direta no banco do Motor de Ativos.
- A sessão e o RBAC da Central determinam a organização ativa e o operador. O backend seleciona exclusivamente o token da organização autorizada; nunca usa fallback nem credenciais do navegador.
- O Motor autentica a credencial de serviço Bearer e valida `X-Inventory-Expected-Tenant` antes de executar a operação. A asserção não concede identidade ou permissão. O tenant dos dados retornados também é validado pela Central.
- O `X-Correlation-Id` é propagado se válido (8–160 caracteres ASCII alfanuméricos ou _.:-); caso contrário a Central gera UUID. O Motor registra a identidade de serviço, não a identidade individual do operador. Identidade delegada exige contrato futuro aprovado.
- Sem credencial, ou se a configuração estiver inválida, o painel fica indisponível para aquela organização sem desabilitar o Despacho.

## Configuração

- `ASSET_INVENTORY_BASE_URL`: somente origem HTTPS (HTTP permitido apenas em loopback literal para laboratório local).
- `ASSET_INVENTORY_WEB_URL`: URL do produto responsável pelo prontuário completo.
- `ASSET_INVENTORY_CLIENTS_JSON`: segredo exclusivo do servidor, lista JSON de objetos com `tenantId` (ID numérico da organização em string) e `token` (43 caracteres base64url, 32 bytes aleatórios). Não repetir token/tenant; no Motor configurar o hash SHA-256 correspondente e o mesmo tenant, com `assets:read` e, para vínculo, `assets:write`. Não colocar tokens em variáveis VITE, cliente, Mobile, logs ou Git. A antiga variável `ASSET_INVENTORY_TENANT_ID` não concede acesso.
- `ASSET_INVENTORY_TIMEOUT_MS`: timeout do cliente REST; padrão 3000 ms.

## Correção complementar da M13

A M14 completa uma lacuna identificada na M13: o cliente REST passa a expor `getLocation`, correspondente a `GET /api/v1/assets/:id/location`, requisito já previsto no plano aprovado da M13.

## Segurança e autorização

A leitura do contexto requer acesso a ocorrências. Agentes podem visualizar o contexto, mas não registrar vínculo de ocorrência com o ativo. O vínculo é idempotente no Motor de Ativos e não altera automaticamente estado crítico do Despacho.

## Rollback

O rollback da M14 consiste em retirar o `IncidentAssetContext` da tela e remover o `assetInventoryRoot` do `rootRouter`. Não há migration de banco do Despacho nem alteração de dados operacionais existente.

## Fora de escopo

- replicação do prontuário no Despacho;
- consultas SQL entre produtos;
- sincronização por polling obrigatório;
- regras automáticas de despacho baseadas no ativo;
- grants, migration ou deploy produtivo.


## Prova local entre os dois projetos

Após build de um checkout local do Motor com a validação de `X-Inventory-Expected-Tenant`, executar na Central:

```sh
AXE_MOTOR_CHECKOUT=/caminho/local/motor node --test scripts/inventory-motor-contract.test.mjs
```

A prova usa o cliente REST efetivo e o servidor Fastify compilado do Motor em HTTP de loopback, com credenciais descartáveis e repositório em memória. Verifica busca, detalhe, localização sintética, vínculo, replay, isolamento e ausência de escritura com credencial trocada. Não é homologação PostgreSQL/MySQL integrada, nem substitui HTTPS e credenciais institucionais. Para rollback/desativação, retirar a configuração da origem e dos tokens; não há migration ou acesso cruzado a bancos. O harness externo de M16 ainda exige adaptação às credenciais por tenant, endpoints e autorização independente; Outbox não é ativado por esta integração REST. NO_GO.
