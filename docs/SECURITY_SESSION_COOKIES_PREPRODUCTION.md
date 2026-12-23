# Política de cookies de sessão — S02.4a

Candidato pré-produção derivado do PR #278 (7424b9c1, CI 11/11 PASS). Readaptação seletiva do PR #239.

O cookie mantém nome, Path=/, HttpOnly, ausência de Domain e Secure quando Express identifica HTTPS. SameSite=Lax passa a ser usado também em HTTPS. A proteção de origem do tRPC, a validação do JWT e a revogação persistente permanecem intactas.

## Homologação

Testes unitários verificam atributos e serialização real de cabeçalhos Set-Cookie para emissão e remoção no Express. Listener HTTP descartável em 127.0.0.1; configuração trust proxy igual à da aplicação (false ou 1). Cabeçalhos encaminhados sintéticos não equivalem a TLS real ou a comportamento de navegador. O teste verifica também que a proteção de origem continua ativa.

Antes da integração autorizada, verificar HTTPS real com o proxy implantado (inclusive que somente o proxy pode alcançar a aplicação e que ele normaliza os cabeçalhos), login/logout e reconexão, PWA em dispositivos, acesso direto e aplicações incorporadas no Chrome, Firefox e Safari. Inventariar fluxos em que a própria central esteja incorporada em sites externos: Lax pode impedir envio de cookie nesses contextos. A existência de iframes externos na central não demonstra, por si só, dependência do cookie da central nesses iframes.

Não reduzir a política de origem ou desativar Secure para contornar incompatibilidades. Nenhum ajuste de CORS, migração, sessão nativa, RBAC ou implantação neste candidato. Se houver dependência cross-site legítima, decidir o contrato de integração separadamente e validar antes de merge.

S02.4b: revisão seletiva dos escopos do PR #237 sem alterar a semântica de organização + equipe já homologada. Produção NO-GO.
