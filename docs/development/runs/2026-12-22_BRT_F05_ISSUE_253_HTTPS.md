# F05 — #253: aceite técnico do tenant.selection em HTTPS real isolado

Data 22/12/2026 BRT (23/12 UTC). Repositórios jeffaxe81/dispatch e jeffaxe81/axe-despacho-mobile, branch integration/master-30-frentes. Execução verificável no GitHub Actions, com conta/agente, organizações, equipes e ocorrências sintéticas em banco descartável. **Produção NO_GO**.

## Escopo e resultados
A rota tenant.selection já existia na composição do rootRouter; nenhuma rota duplicada, migração, alteração de runtime Central/Mobile ou relaxamento de autorização foi introduzido neste lote. Foi criado teste de integração com navegador Chrome real, HTTPS por CA efêmera confiada no runner (rejeição de CA ausente, sem bypass), rootRouter efetivo, PWA compilada do commit exato e MySQL 8.4.13. O teste inicia com banco vazio, aplica migrações oficiais, usa dados sintéticos e encerra o laboratório.
 
| Critério original da #253 | Evidência |
|---|---|
| auth.login → auth.me → tenant.selection → access.me → incidents.list | Fluxo HTTP real, quatro chamadas iniciais em ordem e 200; consulta real somente após escolher organização autorizada |
| Organizações múltiplas, vínculo equipe e tenant cruzado | 401 sem sessão, 400 sem tenant ativo, duas opções sem default; somente ocorrência A, filtro forjado não amplia escopo; seleção de B com equipe A negada 403 e retorno ao login |
| Revogação durante consulta agrupada | Uma resposta real 200 retida no transporte de teste; mutation real administration.updateUser transfere equipe A → B e revoga sessão persistente; demais leituras reais retornam 401 e PWA limpa dados/ações |
| Novo escopo | Novo login seleciona B, somente ocorrência B; A negada 403; tenant inválido 400 |
| Expiração | Envelhecimento somente do registro de sessão do fixture MySQL; token antes válido rejeitado 401, auth.me retorna null; tela limpa e login obrigatório |
| Cookie e falhas | Secure, HttpOnly, SameSite=Lax, mesma origem; cookie indisponível via document.cookie; nenhum dado de outra organização exibido; ações/GPS de UI desativadas após falha |
| Auditoria | Alteração de perfil registrada uma vez para agente e administrador sintéticos; marcadores sanitizados, sem segredos ou dados reais |

## Evidência e pins
- Central runtime `9ba908150d83794335fbf3f1cf33c27daad74b59`; [Qualidade 51224623360](https://github.com/jeffaxe81/dispatch/actions/runs/51224623360) SUCCESS, 5.048/5.048 testes em 445 arquivos, 3 jobs aprovados e 1 opcional pulado.
- Mobile runtime inicial `baaab293ff2e2113e0087667755ba408473bf910`; harness `f6b7e9adbe5687ed3aade68779ffbf95a1ddd6d8`; [CI 51225938518](https://github.com/jeffaxe81/dispatch/actions/runs/51225938518), job 158227205793 SUCCESS; 1/1 teste com quatro grupos de cenários aprovados.
- Houve avanço concorrente da branch Mobile para `d8685c742f3d9af335985683321bca32450e939d`, tocando API e validação do snapshot (limite 50 → 100). Preservamos a mudança e revalidamos somente os critérios da #253; harness `ade2edcd6ff956c85508dc8056b244be8767cd37`; [CI 51226386631](https://github.com/jeffaxe81/dispatch/actions/runs/51226386631), job 158228715074 SUCCESS; 1/1 teste, zero falhas, mesmos quatro grupos de cenários aprovados no novo par.
- Marcadores reais em ambos os logs: AXD_253_MULTI_TENANT_TEAM_DENIAL_PASS; AXD_253_REVOKE_DURING_READ_PASS; AXD_253_NEW_SCOPE_ISOLATION_PASS; AXD_253_EXPIRY_UI_FAIL_CLOSED_PASS; AXD_253_TENANT_HTTPS_PASS; AXD_253_HTTPS_PAIR_PASS com os três SHAs exatos.
- Qualidade do harness inicial 51225940361 teve job agregado cancelado após nova execução; [Qualidade do harness final 51226386746](https://github.com/jeffaxe81/dispatch/actions/runs/51226386746) em execução na coleta; Central runtime inalterado, regressão da baseline acima já aprovada. Não atribuir resultado a CI ainda pendente. Aviso de CA inexistente ocorreu somente no pós-job, depois de limpeza intencional e dos marcadores PASS; não é falha de conexão/segurança.
- Mobile quality do avanço concorrente [51225357508](https://github.com/jeffaxe81/axe-despacho-mobile/actions/runs/51225357508) SUCCESS; Android desse avanço não integra o aceite PWA #253. A matriz F06 anterior permanece 4/4, sem reexecução por este lote.

## Conclusão
Critérios técnicos da [Central #253](https://github.com/jeffaxe81/dispatch/issues/253) satisfeitos na branch de integração, no laboratório real HTTPS com CA de teste e MySQL real. Encerramento técnico não é aceite institucional/produção nem homologação de aparelho físico. Login nativo/GPS produção permanecem bloqueados; preserve todas as baselines, #266 e #265 sem retrabalho. Não alterar main; nenhum merge/deploy efetuado neste lote. Não repetir a #253 na ausência de alteração funcional relacionada. Próxima pendência distinta: integração de cursor #265, somente se solicitada. NO_GO.

## Resultado final da CI agregada (coleta posterior)
[Qualidade 51226386746](https://github.com/jeffaxe81/dispatch/actions/runs/51226386746), harness `ade2edcd6ff956c85508dc8056b244be8767cd37`: **SUCCESS**, 3 jobs aprovados e 1 opcional pulado; job 158228862392 confirmou 445 arquivos, **5.048/5.048 testes**, build e Docker aprovados. Portanto 2/2 workflows finais aprovados incluindo HTTPS dedicado 51226386631. [Comentário consolidado #253](https://github.com/jeffaxe81/dispatch/issues/253#issuecomment-7976246435). Aceite técnico encerrado; issue aberta exclusivamente para aceite institucional independente conforme registro concorrente (comentário 7976194139), não para retrabalho de desenvolvimento. NO_GO.
