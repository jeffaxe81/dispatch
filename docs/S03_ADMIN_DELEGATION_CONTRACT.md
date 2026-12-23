# S03c.2b.1 — contrato candidato de delegação administrativa

Baseline #284 e5162916c09a975f33e898fd5da6faeea13e92e9, 11/11 CI PASS.

## Objetivo e regra candidata

O catálogo permanece global conforme S03c.2a. O módulo puro administrativeDelegationContract.ts define uma decisão de revisão, não uma autorização de escrita. Para atribuição, reativação e desativação, propõe:

- Ator ativo, com identidade válida e roles.assign explícito.
- Alvo existente, ativo e diferente do ator.
- Administração global: decisão separada de revisão, após validação do escopo solicitado. As regras atuais de perfis especiais, validade, sessão e auditoria continuam aplicáveis.
- Administração organizacional: exatamente um perfil administrador com escopo organização explícito, sem unidade/equipe subordinada, com relações verificadas.
- Alvo comum, com vínculos atuais explicitamente relacionados à mesma organização. Alvos sem vínculo ativo, ambíguos, protegidos ou com escopos inconsistentes ficam fora da delegação local.
- Perfil solicitado não global, com organização explícita correspondente. Perfis administrativos e reservados de homologação não são delegáveis. Permissões operacionais em lista explícita e também presentes nas permissões efetivas do ator. Códigos desconhecidos ou administrativos não são delegáveis. A lista é inicial e não equivale à aprovação de todas as operações operacionais.
- Mesma regra conservadora para as três operações. Por isso, a reativação de um alvo que ficou sem vínculo atual requer revisão global. A eventual exceção para recuperação de conta exige contrato separado.

## Limites e aceite

As entradas são snapshots sintéticos tipados. Nenhum campo, inclusive relationshipsVerified, pode ser aceito do cliente como prova. Integração futura deve derivar identidade, perfis ativos/não expirados, permissões efetivas, vínculos atuais e históricos e relações a partir de dados autorizados, validar a operação e o alvo dentro da transação e coordenar a sessão do ator. A decisão allow_*_review não é autorização de persistência. A representação não contém o ID da atribuição histórica a reativar/desativar; a integração terá que verificar esse vínculo e sua titularidade independentemente. O pré-cadastro e as credenciais ainda não são tratados.

Não há alteração nas rotas, nas permissões existentes, no banco, no catálogo ou na interface. Não se presume aceitação funcional das restrições (inclusive contas inativas, autoatribuição, ausência de escopo, e lista de permissões). Testes unitários sintéticos cobrem a regra proposta; o novo SHA requer CI. Próxima etapa: S03c.2b.2, integração transacional após validação do contrato. Sem merge/deploy; produção NO-GO.
