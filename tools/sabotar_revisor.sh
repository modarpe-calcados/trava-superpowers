#!/bin/bash
# Todas as travas do revisor: regras determinísticas, pedido, resposta e transporte CLI.
# Falha (exit 1) se qualquer parte faltar, sair com código != 0 ou não terminar em SABOTAGENS_OK.
# Roda todas as partes mesmo depois de uma falha, para o relatório ficar completo.
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PARTES=(sabotar_regras.sh sabotar_pedido.sh sabotar_resposta.sh sabotar_cli.sh)
falhas=0
total=0
for p in "${PARTES[@]}"; do
  if [ ! -f "$DIR/$p" ]; then echo "PARTE_AUSENTE: $p"; falhas=$((falhas+1)); continue; fi
  saida="$(bash "$DIR/$p" 2>&1)"; rc=$?
  ultima="$(printf '%s\n' "$saida" | tail -n 1)"
  n="$(printf '%s\n' "$saida" | grep -c '^mordeu: ')"
  if [ "$rc" -eq 0 ] && [ "$ultima" = "SABOTAGENS_OK" ]; then
    echo "OK: $p ($n mordidas)"; total=$((total+n))
  else
    echo "PARTE_FALHOU: $p (exit=$rc)"; printf '%s\n' "$saida" | grep -v '^mordeu: ' | sed 's/^/  /'
    falhas=$((falhas+1))
  fi
done
if [ "$falhas" -ne 0 ]; then echo "SABOTAR_REVISOR_FALHOU ($falhas de ${#PARTES[@]} partes)"; exit 1; fi
echo "$total mordidas em ${#PARTES[@]} partes"
echo "SABOTAGENS_OK"
