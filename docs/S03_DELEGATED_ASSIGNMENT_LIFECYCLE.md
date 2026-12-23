# S03c.2b.2b.2 — ciclo de vida de vínculos delegados

Baseline #287: 5f343938c9e5d431fcc3fd2fa997d13e69b95f84; CI 11/11 PASS e checkout WSL limpo confirmado.

## Entrega candidata

A entrada interna setUserRoleAssignmentActiveWithDelegation recebe o alvo explícito, o identificador do vínculo, a ação e a sessão autenticada do ator. Confere a identidade, reavalia o contrato mediante leituras bloqueantes na mesma transação, verifica a titularidade do vínculo e utiliza a lógica existente de ativação exclusiva ou desativação, revogação das sessões do alvo e registro de auditoria. A entrada legada mantém seu comportamento. Não há alterações nas rotas ou na UI.

A fixture R004 descartável foi estendida para verificar recusa de sessão revogada, vínculo de outro usuário e reativação de vínculo já ativo; reativação exclusiva; falha da auditoria e rollback da desativação; desativação válida com preservação da sessão do administrador; e recusa de reativação organizacional quando o alvo fica sem vínculo ativo. O CI deste candidato ainda precisa ser executado e conferido.

## Limites

A política ainda não foi habilitada em rotas operacionais. Antes da integração, é necessário definir e validar o comportamento efetivo do usuário após a desativação do último vínculo, incluindo compatibilidade com o modelo legado, recuperação administrativa e regras de autenticação; o teste atual prova a persistência e revogação, não a ausência de permissões após nova autenticação. Também faltam ensaios concorrentes entre alterações de sessão, catálogo e escopo, tratamento de deadlocks, aceite funcional e homologação real. Não há migração, merge ou deploy. Produção NO-GO.
