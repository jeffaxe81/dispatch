# Lote 1 — F284: correções residuais do contrato e revogação local

Branch exclusiva: integration/master-30-frentes. Base Central: 602a9f6c42f22cbc0605001b15f41ae1809d5a52. D8–D11 apenas laboratoriais.

## Falhas e correções

- O descritor retornado por confirmSend omitira expectedAssignedTeamId, obrigatório em incidents.transitionDurable. Agora deriva da equipe persistida e revalidada. Os estados de destino são limitados aos três do gate laboratório (em_atendimento, pausada, concluida).
- Uma instância viva podia recriar a fila após revoke, pois reload tratava ausência como fila vazia. Agora ausência ou epoch divergente bloqueia operações; persist não reescreve o marcador. Revogação invalida marcador independentemente da exclusão e sinaliza falha se ambas as operações falharem.
- Validação de todos os itens exige escopo correspondente, UUID único, máximo 10; ACK exige equipe, revisão, status e envio prévio; retrocesso de relógio descarta item. TTL mantém 15 min. Nenhum contrato legado alterado.
- Testes de regressão no arquivo Vitest da fila. Verificação local independente com Node 24 --experimental-transform-types e node:assert/strict: 8/8 cenários (payload/ACK, status, logout/instância antiga, falha de exclusão, escopo adulterado, perda de resposta, TTL/relógio, confirmação). git diff --check PASS. Suíte Vitest completa não executada localmente por ausência de dependências; aguarda CI no SHA publicado.

## Limites

Não há conexão à UI/tRPC nem à autenticação real no cliente nesta alteração. A fila segue componente laboratorial e operações multiaba reais e falhas simultâneas de storage requerem homologação (não há transação storage atômica). Android, homologações física, institucional e operacional independentes pendentes. Não declarar F284 fechada. #266 e #297 preservadas; scanners não declarados verdes; #273 sem gateway IA. Sem expurgo, merge ou deploy. GLOBAL NO_GO.
