# S03a — inventário estrutural de vínculos multiempresa

Baseline homologado: PR #280, SHA 9e286f843d8ea56d3e8ce5a05962c3845e79ec65. CI 11/11 e reprodução independente WSL 23/23 conforme saída fornecida pelo operador. Produção NO-GO.

## Entrega

O módulo server/operations/roleScopeInventory.ts recebe explicitamente uma conexão Drizzle, sem ler DATABASE_URL por conta própria. Classifica vínculos ativos e inativos de perfil, organização, unidade e equipe em uma transação read-only repeatable read. Usa cursor crescente por ID e lotes de até 500 registros, com limite total de 10.000 e leitura adicional para distinguir truncamento. Retorna somente totais por motivo, quantidade analisada e indicador complete; não retorna identidade, ID do vínculo, equipe, empresa ou dado pessoal.

O inventário estrutural não determina autorização efetiva, validade temporal, status das organizações ou perfis, nem consistência completa das demais tabelas. Escopos compostos válidos continuam permitidos. Cada vínculo tem uma classificação primária; vínculos com múltiplos problemas não contam em todas as categorias. complete=false significa relatório parcial, nunca aprovação do conjunto. Nenhuma correção automática.

## Validação

Testes unitários de classificação e teste MySQL R004 com registros sintéticos ativos/inativos, relacionamentos válidos e incompatíveis, limites exato/truncado e ausência de efeitos sobre vínculos e sessões. CI ainda pendente para este candidato.

Não há endpoint, CLI, migration, execução contra banco operacional ou exposição pública do módulo. A integração com ferramenta de inventário operacional depende de autorização explícita, ambiente de homologação e revisão de privacidade. Próximas etapas: inventário das associações de ocorrências/viaturas, análise de dados históricos e governança de operações administrativas; qualquer ação corretiva deve ser planejada separadamente.

Sem merge ou deploy. Produção NO-GO.
