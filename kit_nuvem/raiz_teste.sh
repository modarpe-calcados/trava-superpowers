# kit_nuvem/raiz_teste.sh — regra única da raiz falsa (TRAVA_RAIZ_TESTE). Carregado com `source`.
# Usada por instalar_nuvem.sh e verificar_instalacao.sh; o bootstrap_ambiente.sh (colado inteiro) leva cópia exata
# da função e o guarda_projeto.mjs a mesma regra em JS (testes/t9_raiz.sh confere os quatro).
# Sem TRAVA_RAIZ_TESTE: raiz real (imprime nada, rc 0). Com ela: só vale se TRAVA_TESTE=1 E o caminho resolvido (sem
# links) estiver sob /tmp/; imprime a raiz resolvida. Recusa: imprime o motivo e sai com rc 1 (quem chama bloqueia).
raiz_falsa() {
  local r="${TRAVA_RAIZ_TESTE:-}" real; [ -n "$r" ] || return 0
  [ "${TRAVA_TESTE:-}" = 1 ] || { printf '%s' "TRAVA_RAIZ_TESTE=$r sem TRAVA_TESTE=1"; return 1; }
  real=$(readlink -e -- "$r") || { printf '%s' "TRAVA_RAIZ_TESTE=$r não existe"; return 1; }
  case "$real" in /tmp/?*) printf '%s' "$real" ;;
    *) printf '%s' "TRAVA_RAIZ_TESTE=$r resolve para $real, fora de /tmp/"; return 1 ;; esac
}
