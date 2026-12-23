# AXE Despacho — preparação opt-in de Cloudflare Tunnel

Data: 23/12/2026. Decisão do usuário: Cloudflare Tunnel como ingresso externo e certificado público gerenciado pela Cloudflare. Publicação, domínio/issuer definitivo e homologação física ficam para etapa de nuvem. Nenhum ambiente foi alterado. Branch autorizada `integration/master-30-frentes`, baseline Central `2341c04052978411a193be241d528f4c288b597b`.

## Arquitetura candidata

Android/PWA → HTTPS público no domínio registrado → conexão criptografada Cloudflare Tunnel → serviço HTTP privado `app:3000` na rede Docker. O túnel não equivale a TLS até o processo Express: o último salto interno é HTTP; caso a política institucional exija TLS também nesse salto, aprovar e homologar um origin HTTPS com verificação de certificado (não desabilitar verificação TLS).

O Compose padrão publica `${APP_PORT:-3000}:3000` e o servidor Express utiliza um hop confiável quando `TRUST_PROXY=true`. Ativar confiança de proxy com porta HTTP externa aberta permite ao cliente chegar diretamente ao servidor e forjar cabeçalhos de encaminhamento. O candidato opt-in `docker-compose.cloudflare.yml` remove a publicação de portas do app somente quando carregado explicitamente, habilita a configuração de um hop confiável e coloca cloudflared em uma rede de ingresso separada, sem acesso direto à rede MySQL. A configuração local padrão e gates permanecem intactos. Não anexar contêineres não confiáveis às redes internas; não usar a opção de proxy em cenário com acesso direto à origem.

## Quando o ambiente estiver autorizado

1. Administrar o domínio no Cloudflare; criar Tunnel **remotamente gerenciado** e rota de hostname definitivo para `http://app:3000` na rede Docker `dispatch-edge`. Manter o Host público original, sem forçar Host interno. Habilitar HTTPS obrigatório e conferir o Universal SSL ativo. Não desabilitar verificações TLS de clientes.
2. Usar versão Docker Compose 2.24.4+ e uma imagem oficial cloudflared >= 2025.4.0 revisada e fixada por digest; definir `CLOUDFLARED_IMAGE` externamente. Guardar o token do túnel em arquivo protegido **fora do repositório**, acessível apenas ao operador/UID necessário, e definir `CLOUDFLARED_TOKEN_FILE` como caminho absoluto. Nunca registrar ou versionar seu valor.
3. Antes de subir, executar somente a renderização local `docker compose -f docker-compose.yml -f docker-compose.cloudflare.yml config --quiet` e verificar com `config --format json` em ambiente protegido que `app` e `mysql` não possuem portas publicadas e cloudflared não participa de `dispatch-net`. O perfil padrão não deve ser usado em paralelo expondo a mesma Central. Só subir após autorização explícita, verificar acesso externo pelo domínio e indisponibilidade de acesso direto ao IP/porta, incluindo IPv4/IPv6 e firewall.
4. Validar cookie Secure/HttpOnly/SameSite, origem de mutações, HTTPS, cabeçalhos forjados negados, IP de origem/cotas no proxy, ausência de cache de respostas autenticadas e healthchecks. Testar login, seleção de tenant, revogação, ocorrências e GPS pelo domínio autorizado. Avaliar continuidade, réplicas do túnel e capacidade; se o túnel parar, o acesso externo para. Assinatura/APK, App Links e homologação física continuam separados.
5. Para desenvolvimento local, manter Compose base com `TRUST_PROXY=false` e restringir o acesso local; não usar dados reais ou tornar o modo de laboratório público. Retirar overlay somente em janela controlada e **não** reabrir a origem de produção como contorno.

## Evidência e limitações

- PASS: inspeção do Compose base e código de confiança de proxy; configuração candidata separada (sem mudança de runtime, base, migrações ou gates).
- PASS: análise estática de YAML (tags reconhecidas) e invariantes da composição candidata; não equivale à renderização real pelo Docker Compose.
- PENDING: `docker compose config` real e teste de isolamento no host; Docker indisponível no executor atual. Token, domínio, imagem/digest, túnel real e conexão não configurados.
- **NO_GO**; sem merge, deploy, DNS, certificado solicitado ou abertura externa.

Referências oficiais: https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/ ; https://developers.cloudflare.com/tunnel/reference/run-parameters/ ; https://developers.cloudflare.com/tunnel/get-started/ ; https://docs.docker.com/reference/compose-file/merge/
