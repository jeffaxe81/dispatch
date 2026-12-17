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
