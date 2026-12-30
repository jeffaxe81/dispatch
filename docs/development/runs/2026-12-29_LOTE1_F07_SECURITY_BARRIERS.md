# Lote 1 — F07: reexecução de scanners e barreiras adicionais

Data local: 29/12/2026. Branch exclusiva: integration/master-30-frentes.
Baseline: b939a62c45f3fdef3ae35d4a18c36dfce75336b9.

## Scanner oficial no baseline

[Execução 52614343676, tentativa 2](https://github.com/jeffaxe81/dispatch/actions/runs/52614343676/attempts/2): concluída em FAILURE por achados, sem erros técnicos dos scanners.

| Scanner | Achados | Erros técnicos | Comparação com tentativa 1 |
|---|---:|---:|---|
| Gitleaks | 12 históricos | 0 | Mesmo conjunto de localizações |
| Checkov | 3 (CKV_GHA_7 x2; CKV_DOCKER_7 x1) | 0 | Mesmas localizações |
| Semgrep | 1566 (11 security, 303 best-practice, 123 correctness, 1129 portability) | 0 | Mesmas regras/contagens e localizações de security; 1511 arquivos verificados |

## Barreiras incrementais, sem supressão de regras

1. **Regex de formulários**: reproduzido o não bloqueio de repetições através de grupos aninhados e outros padrões que excedem a política de custo. Centralizar a compilação em uma única fronteira; propagar a presença de quantificadores e alternações entre grupos aninhados; recusar retroreferências, mais de uma repetição variável, excesso de alternações e limites exagerados; exigir âncora inicial sem alternativa de topo para repetições variáveis ou fixas extensas. Limitar respostas com padrão a 100.000 caracteres (limite do schema). Não é uma prova de tempo constante de todas as regex: a política é conservadora e requer conferir compatibilidade de padrões legados antes de promover o candidato. Padrões simples fixos e ancorados demonstrados permanecem aceitos.
2. **Leitura SQL de recuperação**: fronteira com allowlist exata das 13 consultas existentes (7 contagens de tabelas e 6 consultas fixas). Recusar qualquer consulta não reconhecida antes de chamar o driver, sem alterar a SQL permitida ou as operações de escrita parametrizadas existentes.
3. **Roteador de tenant**: preservar objetos sem protótipo e chaves proibidas; rejeitar segmentos vazios e colisões de prefixo nos dois sentidos. Somente descer em namespaces criados pelo próprio montador, nunca em um objeto de procedimento existente.

## Verificação

Teste local isolado em Node.js 24, usando as implementações de fronteira, extraídas do baseline para RED quando necessário e o candidato para GREEN. Reproduzidos 7 casos de regex aceitos indevidamente no baseline, 3 consultas não autorizadas que alcançavam o driver fake e 3 casos de colisão/caminho inválido. Foram adicionados testes positivos/negativos no Vitest existente. Sintaxe TypeScript verificada 8/8; testes locais isolados 38/38 PASS (16 regex, 17 leitura SQL, 5 roteamento). Não equivale a execução da suíte completa, TypeScript typecheck, MySQL real ou homologação independente. A comprovação oficial depende das novas CIs por SHA.

## Residuais e decisão

- Não remover ou mascarar achados históricos; Gitleaks exige prova sanitizada de fixture/inatividade ou revogação junto aos responsáveis. Nenhum valor de segredo acessado/publicado.
- Checkov: manter aceites documentados de política/ARG por digest enquanto a evidência permanecer aplicável; não alterar workflow_dispatch nem parametrização da imagem só para tornar o scanner verde.
- Semgrep: reavaliar apontamentos após alteração; as barreiras são controles efetivos, não promessas de que o scanner deixará de sinalizar operações dinâmicas.
- #273 gateway IA segue adiado. Nenhum merge, deploy, migração produtiva, alteração de scanners, supressão ou encerramento de issue. GLOBAL NO_GO.
