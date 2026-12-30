# Lote 1 — F07: proteção de diagnósticos visuais e escopo de credenciais

Branch: integration/master-30-frentes. Baseline 2f3d8e6a3a0d8036fa8f9dea6f6f5a308e93efdc. Registro local BRT de 29/12/2026.

## Reconciliação

No baseline, 7/8 workflows oficiais aprovados, incluindo [Qualidade 52660024653](https://github.com/jeffaxe81/dispatch/actions/runs/52660024653) e [R004 52660024604](https://github.com/jeffaxe81/dispatch/actions/runs/52660024604) 44/44. [Scanners 52660024689](https://github.com/jeffaxe81/dispatch/actions/runs/52660024689) FAILURE por achados, zero erros técnicos: Gitleaks 12, Checkov 3, Semgrep 1564 (9 security).

## Barreiras verificáveis

- Sanitização única das URLs de diagnóstico NEO: eliminar username/password, query e fragmento; protocolos desconhecidos retornam marcador fixo. Preservar caminho ordinário HTTP/HTTPS, estados about:blank, data e blob redigidos. Não significa prova de ausência de valores sensíveis em caminhos arbitrários; manter uso de dados sintéticos em homologação.
- Scripts GIS/NEO: localizar Chrome por arquivo executável sem interpolar shell; limitar HTTP a loopback 127.0.0.1 e porta explícita, sem redirecionamento, com timeout e prazo de prontidão. DevTools deve usar ws local, porta exata e caminho de página. Não fornecer credenciais NEO a processos filhos Chrome/Vite. Nenhuma chamada ao NEO externo nesta rodada.
- Workflow de homologação externa Inventory: falhar na confirmação incorreta antes de checkout/instalação, não persistir checkout credentials, restringir HOMOLOGATION_AUTH_TOKEN às etapas de configuração/preflight/execução. Preservar input obrigatório, ambiente homologation, condição main, allowlist offline e testes anteriores. Não executar workflow manual, nem alterar produção.

## Evidência local

RED: 4/4 falhas esperadas (URL com credenciais, protocolo arbitrário, caminho de executável com espaço, redirecionamento local). GREEN: 8/8 testes Node locais, incluindo recusa de destinos externos, WebSocket inválida, isolamento de env e timeout. YAML original falhou 4/4 invariantes; candidato aprovado 4/4 por validação estrutural com PyYAML; confirmação bash 3/3 (ausente, incorreta e frase exata), sintaxe MJS/YAML verificada. Teste Node da política do workflow foi incorporado à CI; execução local equivalente via PyYAML/bash não substitui CI oficial, navegador real ou homologação externa. Não houve uso de credenciais reais, conexões ao NEO nem serviços produtivos.

## Reconciliação D4

Inventário anterior [GL-01–GL-12](2026-12-28_223400_UTC_ISSUE297_D4_GITLEAKS_CONTEXT_R004.md) permanece aplicável. Verificação estrutural no baseline dos seis workflows (GPS retention, manual316, incident cursor, tenant, GPS PWA e R004): todos possuem geração aleatória, mascaramento e loopback, sem bloco de service MySQL com root password fixa. Nenhuma nova correção nesses seis. As demais localizações históricas foram classificadas no inventário como fixtures e registros simulados. Nenhum valor de segredo extraído ou publicado; não se comprovou reutilização externa, validade, revogação ou inatividade junto aos responsáveis. D4 segue pendente de atestação sanitizada independente por localização/identificador. Não reescrever Git, não suprimir scanners.

## Limites

Nenhuma aplicação de alterações na main, merge, deploy, homologação física/institucional, autorização de chamada externa ou fechamento de issue. O resultado bruto dos scanners continua determinante; não se presume PASS. GLOBAL NO_GO.
