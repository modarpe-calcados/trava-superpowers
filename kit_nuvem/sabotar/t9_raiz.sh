#!/usr/bin/env bash
# sabotar/t9_raiz.sh — Menor 1: cada mutação da regra da raiz falsa (raiz_teste.sh e os quatro pontos de entrada) tem
# de ser MORDIDA por testes/t9_raiz.sh. Cada mutação é aplicada numa CÓPIA temporária (kit_nuvem/ + tools/); o original
# nunca é tocado. Mordida = o teste sai com rc ≠ 0 E o caso esperado aparece como "FALHOU: <caso>".
# O t9 roda cada ponto de entrada numa jaula bwrap: mesmo sabotado, nada alcança o /etc/claude-code real.
# Sai com rc ≠ 0 se alguma mutação sobreviver ou não puder ser aplicada (texto-alvo sumido ou repetido).
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
total=0; mordidas=0; problemas=0

# nova_copia: monta em $COPIA a cópia que toda mutação usa (kit_nuvem/ + tools/ do repositório).
nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/t9_sabot.XXXXXX") || { echo "ERRO: mktemp"; exit 2; }
  cp -R "$KIT/kit_nuvem" "$KIT/tools" "$COPIA/" || { echo "ERRO: cópia"; rm -rf "$COPIA"; exit 2; }
}

# controle: a cópia montada como as mutações montam, SEM mutação, tem de passar no mesmo teste; senão toda
# mutação "morre" sem provar nada (achado na caixa do PC). Falhou -> rc=2 e nenhuma mutação roda.
controle() {
  local COPIA saida; nova_copia
  if ! saida=$(bash "$COPIA/kit_nuvem/testes/t9_raiz.sh" 2>&1); then
    echo "CONTROLE FALHOU: t9_raiz.sh (cópia sem mutação)"; printf '%s\n' "$saida" | tail -n 15; rm -rf "$COPIA"; exit 2
  fi
  echo "controle: cópia sem mutação passa ($(printf '%s\n' "$saida" | tail -n 1))"; rm -rf "$COPIA"
}
controle

# muta <caso esperado> <descrição> <arquivo relativo à cópia> <antigo> <novo> [<antigo> <novo> ...]
muta() {
  local caso="$1" desc="$2" alvo="$3"; shift 3
  total=$((total + 1))
  local COPIA; nova_copia
  if ! python3 - "$COPIA/$alvo" "$@" <<'PY'
import sys
arq, pares = sys.argv[1], sys.argv[2:]
s = open(arq, encoding="utf-8").read()
for velho, novo in zip(pares[0::2], pares[1::2]):
    n = s.count(velho)
    if n != 1:
        sys.stderr.write(f"texto-alvo aparece {n} vez(es): {velho!r}\n"); sys.exit(1)
    s = s.replace(velho, novo)
open(arq, "w", encoding="utf-8").write(s)
PY
  then
    echo "NÃO APLICOU: $desc"; problemas=$((problemas + 1)); rm -rf "$COPIA"; return
  fi
  local saida rc
  saida=$(bash "$COPIA/kit_nuvem/testes/t9_raiz.sh" 2>&1); rc=$?
  rm -rf "$COPIA"
  if [ "$rc" -ne 0 ] && printf '%s\n' "$saida" | grep -q "^FALHOU: $caso\b"; then
    echo "MORDEU: $desc (FALHOU: $caso)"; mordidas=$((mordidas + 1))
  else
    echo "SOBREVIVEU: $desc (rc=$rc; esperado FALHOU: $caso)"
    printf '%s\n' "$saida" | grep -E '^(ok|FALHOU)' | sed 's/^/    /'
    problemas=$((problemas + 1))
  fi
}

RT=kit_nuvem/raiz_teste.sh B=kit_nuvem/bootstrap_ambiente.sh I=kit_nuvem/instalar_nuvem.sh
V=kit_nuvem/verificar_instalacao.sh G=kit_nuvem/guarda_projeto.mjs
TT='[ "${TRAVA_TESTE:-}" = 1 ] || { printf '"'%s'"' "TRAVA_RAIZ_TESTE=$r sem TRAVA_TESTE=1"; return 1; }'
TMP='case "$real" in /tmp/?*)'
LNK='real=$(readlink -e -- "$r")'

# a regra (raiz_teste.sh): instalar e verificar mordem; o bootstrap leva cópia (regra_unica morde)
muta inst_recusa_b "regra sem exigir TRAVA_TESTE=1" "$RT" "$TT" ':'
muta inst_recusa_a "regra sem exigir /tmp/" "$RT" "$TMP" 'case "$real" in *)'
muta inst_recusa_c "regra sem resolver o link" "$RT" "$LNK" 'real=$r; [ -e "$r" ]'
muta ver_recusa_c "regra normaliza o caminho sem seguir o link (realpath -s)" "$RT" "$LNK" 'real=$(realpath -s -- "$r")'
muta regra_unica "raiz_teste.sh muda e o bootstrap fica com a cópia velha" "$RT" '/tmp/?*' '/tmp/?*|/var/*'
# bootstrap: cada pedaço da cópia, a chamada e o bloqueio
muta boot_recusa_b "cópia do bootstrap sem exigir TRAVA_TESTE=1" "$B" "$TT" ':'
muta boot_recusa_a "bootstrap volta a aceitar a raiz crua" "$B" 'R=$(raiz_falsa) || { RECUSA_RAIZ=$R; R=""; }' 'R="${TRAVA_RAIZ_TESTE:-}"'
muta boot_recusa_c "bootstrap recusa mas cai na raiz real sem erro (em silêncio)" "$B" \
  '[ -z "$RECUSA_RAIZ" ] || { echo "BLOQUEIO: raiz falsa recusada: $RECUSA_RAIZ" >&2; erro "BLOQUEIO: raiz falsa recusada: $RECUSA_RAIZ"; }' ':'
muta boot_recusa_a "bootstrap recusa a raiz mas grava o bloqueio nela mesmo (raiz real aberta)" "$B" \
  'RECUSA_RAIZ=$R; R="";' 'RECUSA_RAIZ=$R; R=$TRAVA_RAIZ_TESTE;'
muta base_so_em_teste "bootstrap aceita KIT_BASE_TESTE sem TRAVA_TESTE=1" "$B" \
  '[ "${TRAVA_TESTE:-}" = 1 ] || erro "kit: KIT_BASE_TESTE sem TRAVA_TESTE=1"; ' ''
muta boot_recusa_b "bootstrap recusa a raiz com rc=1 (a sessão não abre para mostrar o motivo)" "$B" \
  'exit 0; }' 'exit 1; }'
# instalar_nuvem
muta inst_recusa_a "instalar_nuvem volta a aceitar a raiz crua" "$I" \
  'if ! RAIZ=$(raiz_falsa); then echo "BLOQUEIO: raiz falsa recusada: $RAIZ" >&2; exit 3; fi' 'RAIZ="${TRAVA_RAIZ_TESTE:-}"'
muta inst_recusa_b "instalar_nuvem recusa mas segue na raiz real" "$I" \
  'echo "BLOQUEIO: raiz falsa recusada: $RAIZ" >&2; exit 3;' 'RAIZ="";'
# verificar_instalacao
muta ver_recusa_b "verificar_instalacao volta a aceitar a raiz crua" "$V" \
  'if ! R=$(raiz_falsa); then echo "VERIFICAÇÃO FALHOU: BLOQUEIO: raiz falsa recusada: $R" >&2; exit 1; fi' 'R=${TRAVA_RAIZ_TESTE:-}'
# guarda_projeto
muta guarda_recusa_b "guarda sem exigir TRAVA_TESTE=1" "$G" "if (process.env.TRAVA_TESTE !== '1')" 'if (false)'
muta guarda_recusa_a "guarda sem exigir /tmp/" "$G" '/^\/tmp\/./.test(real)' 'true'
muta guarda_recusa_c "guarda sem resolver o link" "$G" 'real = realpathSync(r);' 'real = r;'
muta guarda_recusa_a "guarda recusa mas não nega (cai na raiz real)" "$G" \
  'if (RECUSA_RAIZ) return `BLOQUEIO: raiz falsa recusada: ${RECUSA_RAIZ}`;' ''

echo "sabotagens t9_raiz: $mordidas/$total mordidas (problemas=$problemas)"
[ "$problemas" -eq 0 ]
