# Inventário tRPC após posse individual

- Branch integration/master-30-frentes; SHA inicial f70b20f.
- Falha: CI "Instalação, testes e build" (job 159846555929): 127 procedimentos encontrados, 126 esperados.
- Causa: incidents.changeOwnership (f70b20f) sem atualização do inventário.
- Correção: contagem 127 no gerador e no teste, asserção do novo procedimento, documento regenerado.
- Local (Node 22.24.0; projeto pede >=24): pnpm check PASS; pnpm test:unit 450 arquivos / 5081 testes PASS.
- PENDING: CI do novo commit, build, MySQL. NO_GO; sem merge/deploy.
