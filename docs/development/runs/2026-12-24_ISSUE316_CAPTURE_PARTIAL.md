# #316 — segunda CI, primeira captura C01 gerada (não publicada)
Central 224b72d0b651640f9188f8143dfeb7c34beb6623; Mobile a4c296ae9de2ae26cafe08d6312e64ad381f8920.


- #316 CI [51571576221/job 159391330341](https://github.com/jeffaxe81/dispatch/actions/runs/51571576221/job/159391330341) FAIL: `AXD_316_CAPTURE_CREATED C01` confirma captura do login; fluxo passou por login real e tela Ocorrências, mas timeout aguardando linha sintética; upload SKIPPED pelo gate anterior, portanto nenhuma imagem recuperada/revisada. Lote seguinte separa as execuções Central e Mobile, preserva falhas e salva manifesto parcial incremental; CI publica exclusivamente PNGs manifestados com SHA-256, sem converter lote incompleto em PASS. Diagnóstico de incidents.list registra apenas status/código tRPC e quantidade de linhas. Sintaxe/YAML/guardas estáticas PASS. A causa da falta de linha permanece em investigação; novo run PENDING. Sem alterações de runtime, NO_GO.

Próximo: obter artefatos reais e revisar, diagnosticar lista do operador a partir de retorno sanitizado; sem imagens artificiais. Não publicar Ajuda. NO_GO.
