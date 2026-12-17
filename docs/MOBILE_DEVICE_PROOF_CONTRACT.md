# Prova de posse do dispositivo — candidato ML04/ML05/ML06

Biblioteca isolada, sem endpoint, sem migração e sem ativar login. Não substitui OAuth PKCE, RBAC ou atestação. Nenhuma chave de campo deve ser usada neste laboratório.

## Contrato candidato

- Chave pública EC P-256 SPKI DER em base64url, obtida exclusivamente de cadastro administrativo autorizado; assinatura SHA256withECDSA DER em base64url.
- Nonce aleatório de 256 bits, validade de 60 segundos, consumo único atômico entre réplicas. O armazenamento simulado dos testes não é apropriado para operação.
- Mensagem UTF-8 de 10 campos separados por LF, sem LF final: `AXE-DISPATCH-DEVICE-PROOF-V1`, `code-exchange`, nonce, hash do dispositivo, userId, organizationId, teamId, hash SHA-256 do código PKCE, issuedAtMs, expiresAtMs. IDs e tempos em decimal canônico.
- O sucesso só confirma assinatura com a chave fornecida pelo repositório confiável e o escopo esperado. Não autoriza acesso, não atesta hardware e não comprova a identidade por si só.

## Gates de integração

1. Revisar protocolo com segurança; preferir padrão consolidado quando aplicável. Definir provisionamento administrativo, vínculo da chave, rotação, revogação e prova inicial de posse.
2. Implementar adaptador MySQL com consumo transacional, vínculo entre código PKCE/nonce/dispositivo e revalidação de autorização corrente, protegidos contra corridas com revogação. Não aceitar flags de autorização ou chave pública diretamente da requisição.
3. Implementar assinatura nativa Keystore P-256 e vetores comuns Java/TypeScript; não exportar chave privada ou material de sessão à WebView.
4. Definir contrato HTTPS isolado, rate limit, erros genéricos, consentimento, auditoria sem segredos, sem fallback por cookies cross-origin; validar domínio e App Links oficiais.
5. Homologar rejeição de replay, troca de tenant/equipe, dispositivo revogado, concorrência entre instâncias e perda de rede em MySQL descartável e Android físico. Não habilitar produção até aprovação independente.

## Persistência candidata ML04–ML06

`mobileDeviceProofMySqlStore.ts` usa bloqueios MySQL na ordem dispositivo → código → desafio, com nova leitura sob bloqueio. Persiste apenas SHA-256 do nonce; um índice único restringe a emissão a um desafio por código PKCE. A validade do desafio não pode exceder a do código. Dispositivo revogado, código expirado/consumido ou desafio reutilizado são recusados. O smoke CI cria e remove a tabela candidata apenas no MySQL descartável, sem registrar migração de produção. Testa 12 consumos concorrentes, hash em repouso, emissão duplicada e revogação.

Limites: a chave pública aprovada ainda é um snapshot de teste; não existe cadastro de chaves persistente, vínculo transacional da verificação da assinatura com emissão de sessão, endpoint, política de retenção ou migração aprovada. A revogação bloqueia o consumo por consulta à tabela de dispositivos, mas não remove desafios pendentes. A validação atual é uma peça de infraestrutura, não autorização operacional.
