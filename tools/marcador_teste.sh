#!/bin/bash
# O ../ancoras.sh (conferidor estático das âncoras) lê do sabotar.sh só o trecho
#   sed -n '/^sabota() {/,/^# ---------- execução ----------/p'
# e faz eval dele. Se o marcador sumir ou mudar, o intervalo do sed vai até o FIM do
# arquivo e o eval roda a bateria inteira. Este teste falha nesse caso.
# Uso: tools/marcador_teste.sh [sabotar.sh]   (padrão: tools/sabotar.sh)
cd "$(dirname "$0")/.." || exit 2
f="${1:-tools/sabotar.sh}"
MARCADOR='# ---------- execução ----------'
falha() { echo "MARCADOR_FALHOU: $*"; exit 1; }
[ -f "$f" ] || falha "$f não existe"
n=$(grep -c -x -F -- "$MARCADOR" "$f")
[ "$n" -eq 1 ] || falha "o marcador \"$MARCADOR\" aparece $n vez(es) em $f (tem de ser 1)"
grep -q '^sabota() {' "$f" || falha "início do trecho (\"sabota() {\") ausente em $f"
trecho="$(sed -n "/^sabota() {/,/^# ---------- execução ----------/p" "$f")"   # o mesmo sed do ancoras.sh
[ "$(tail -n 1 <<<"$trecho")" = "$MARCADOR" ] || falha "o trecho lido pelo ancoras.sh não termina no marcador"
[ "$(wc -l <<<"$trecho")" -lt "$(wc -l < "$f")" ] || falha "o trecho lido pelo ancoras.sh vai até o fim de $f"
echo "MARCADOR_OK"
