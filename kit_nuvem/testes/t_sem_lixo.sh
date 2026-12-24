#!/usr/bin/env bash
# testes/t_sem_lixo.sh — TAG_TMPLIMPO: as suítes do kit_nuvem não podem deixar pastas no TMPDIR nem em /tmp.
# Cada suíte roda com TMPDIR = pasta vazia própria (que tem de continuar vazia) e com um mktemp espião no PATH,
# que anota tudo o que foi criado (pega também os modelos absolutos, ex. /tmp/t3_raiz.XXXXXX, sem confundir com
# sobras de outros processos). No fim, nada do que foi anotado pode existir.
# t3_interrompido: o t3 morto por SIGTERM no meio (ex.: timeout de quem chama) também não pode deixar a raiz falsa.
# Uso: bash kit_nuvem/testes/t_sem_lixo.sh [suíte ...]   (padrão: t1 t2 t3 t6 t7 t10 t14 t16). Saída "OK <caso>" / "FALHOU <caso>: <motivo>".
set -u
AQUI=$(cd "$(dirname "$0")" && pwd)
falhas=0
ok()     { echo "OK $1"; }
falhou() { echo "FALHOU $1: $2"; falhas=$((falhas+1)); }

# A base fica direto em /tmp (1777) e 0755: o t3 roda outros usuários (balcao, nobody), que precisam atravessá-la.
B=$(mktemp -d /tmp/t_sem_lixo.XXXXXX) || exit 2
chmod 0755 "$B"
trap 'rm -rf "$B"' EXIT
MKTEMP_REAL=$(command -v mktemp)
mkdir -p "$B/espiao"
cat > "$B/espiao/mktemp" <<EOF
#!/usr/bin/env bash
out=\$("$MKTEMP_REAL" "\$@") || exit \$?
printf '%s\n' "\$out" >> "$B/criados.log" 2>/dev/null
printf '%s\n' "\$out"
EOF
chmod 0755 "$B/espiao/mktemp"

# roda <caso> <suíte> [prefixo...]: roda a suíte com TMPDIR próprio e o espião; RC e $B/<caso>.out
roda() {
  local caso="$1" suite="$2"; shift 2
  mkdir -m 0755 "$B/$caso"; : > "$B/criados.log"
  TMPDIR="$B/$caso" PATH="$B/espiao:$PATH" "$@" bash "$AQUI/$suite" > "$B/$caso.out" 2>&1; RC=$?
}
# confere <caso>: o TMPDIR do caso vazio e nada do que o mktemp criou ainda existe
confere() {
  local caso="$1" sobra="" d
  sobra=$(ls -A "$B/$caso")
  while IFS= read -r d; do [ -n "$d" ] && [ -e "$d" ] && sobra="$sobra $d"; done < "$B/criados.log"
  if [ -n "$sobra" ]; then falhou "$caso" "sobrou:$(printf ' %s' $sobra | cut -c1-400)"; return 1; fi
  ok "$caso"
}
# dentro <caso>: tudo o que o mktemp criou nasceu dentro do TMPDIR do caso (nada solto em /tmp, que o trap não veja)
dentro() {
  local fora
  fora=$(grep -v "^$B/$1/" "$B/criados.log" | head -5 | tr '\n' ' ')
  if [ -n "$fora" ]; then falhou "dentro_$1" "o mktemp criou fora de $B/$1: $fora"; else ok "dentro_$1"; fi
}

declare -A ARQ=([t1]=t1_bloqueio.sh [t2]=t2_fixacao.sh [t3]=t3_instalar.sh [t6]=t6_versao.sh [t7]=t7_segredo.sh [t10]=t10_inbox.sh [t14]=t14_gerar_config.sh [t16]=t16_ponte.sh)
SUITES=("$@"); [ ${#SUITES[@]} -gt 0 ] || SUITES=(t1 t2 t3 t6 t7 t10 t14 t16)
for s in "${SUITES[@]}"; do
  [ -n "${ARQ[$s]:-}" ] || { echo "suíte desconhecida: $s"; exit 2; }
  roda "sem_lixo_$s" "${ARQ[$s]}"
  # a suíte tem de continuar passando com TMPDIR próprio (senão "sem lixo" não prova nada)
  [ "$RC" = 0 ] || falhou "passa_$s" "rc=$RC: $(tail -n 3 "$B/sem_lixo_$s.out" | tr '\n' ' ')"
  confere "sem_lixo_$s"
  [ "$s" = t3 ] && dentro "sem_lixo_$s"
done

# t3_interrompido: SIGTERM no meio da rodada (a saída anormal que deixou os /tmp/t3_raiz.* medidos)
if printf '%s\n' "${SUITES[@]}" | grep -qx t3; then
  roda t3_interrompido t3_instalar.sh timeout -s TERM "${T3_CORTE:-8}"
  if [ "$RC" != 124 ]; then falhou t3_interrompido "o corte não pegou o t3 no meio (rc=$RC); aumente a suíte ou diminua T3_CORTE"
  elif ! grep -q '/t3_raiz\.' "$B/criados.log"; then falhou t3_interrompido "o t3 foi cortado antes de criar uma raiz"
  else confere t3_interrompido; dentro t3_interrompido; fi
fi

echo "t_sem_lixo: $falhas falha(s)"
[ "$falhas" = 0 ]
