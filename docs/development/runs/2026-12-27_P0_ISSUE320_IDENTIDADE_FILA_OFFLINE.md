# P0 #320 — identidade da pendência offline do agente

- Branch: `integration/master-30-frentes`; base `6a888e183824e5cca3d3e92f70b8e81b76f4dd1a`; correção `e9b7321230da1e4d2b4b3023b3717f2b53b7dcc4`.
- Falha reproduzida em jsdom: a UI conferia e removia só pelo ID da ocorrência. Depois da substituição de uma entrada vencida, o botão antigo enviava o conteúdo vencido; o descarte antigo ou a confirmação tardia apagavam a entrada nova.
- A UI agora confere a mesma entrada antes de enviar e remove somente a que foi confirmada ou descartada. TTL, escopo, validação de revisão no servidor e envio manual não mudam. Não implementa replay ou recibo durável.
- Node 24.24.0 / Vitest 2.1.9 / jsdom: teste do componente antes, 1/4 (3 falhas esperadas); depois, componente + biblioteca, 8/8. `git diff --check` passou.

```sh
pnpm test:unit client/src/components/AgentPendingTransitions.test.tsx client/src/lib/agentPendingTransitions.test.ts --maxWorkers=1 --minWorkers=1
```

Sem reexecutar a suíte geral, CI suprimido neste lote de teste focal, sem merge/deploy ou mudança na main. Aceite operacional e replay durável continuam pendentes (NO_GO).
