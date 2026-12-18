#!/usr/bin/env bash
# sabotar/t13_sem_testes.sh — TAG_SEMTESTES: cada mutação da lista fechada (kit_nuvem/tools_execucao.txt) tem de ser
# MORDIDA por testes/t13_sem_testes.sh. Cada mutação é aplicada numa CÓPIA temporária (kit_nuvem/ + tools/); o
# original nunca é tocado. Mordida = o teste sai com rc ≠ 0 E o caso esperado aparece como "FALHA <caso>".
# Sai com rc ≠ 0 se alguma mutação sobreviver ou não puder ser aplicada (texto-alvo sumido ou repetido).
# Uso: SABOTAR_SO='TAG_SEMTESTES' [T13_RAIZ_BASE=<scratchpad>] bash kit_nuvem/sabotar/t13_sem_testes.sh
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
total=0; mordidas=0; problemas=0
nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/t13_sabot.XXXXXX") || { echo "ERRO: mktemp"; exit 2; }
  cp -R "$KIT/kit_nuvem" "$KIT/tools" "$COPIA/" || { echo "ERRO: cópia"; rm -rf "$COPIA"; exit 2; }
}
# controle: a cópia sem mutação tem de passar; senão toda mutação "morre" sem provar nada
controle() {
  local COPIA saida; nova_copia
  if ! saida=$(bash "$COPIA/kit_nuvem/testes/t13_sem_testes.sh" 2>&1); then
    echo "CONTROLE FALHOU: t13_sem_testes.sh (cópia sem mutação)"; printf '%s\n' "$saida" | tail -n 15; rm -rf "$COPIA"; exit 2
  fi
  echo "controle: cópia sem mutação passa ($(printf '%s\n' "$saida" | tail -n 1))"; rm -rf "$COPIA"
}
controle
# muta <arquivo em kit_nuvem/> <caso esperado> <descrição> <antigo> <novo> [<antigo> <novo> ...]
muta() {
  local arq="$1" caso="$2" desc="$3"; shift 3
  [ -n "${SABOTAR_SO:-}" ] && ! printf '%s' "$desc" | grep -qE -- "$SABOTAR_SO" && return 0  # SABOTAR_SO=regex
  total=$((total + 1))
  local COPIA; nova_copia
  if ! python3 - "$COPIA/kit_nuvem/$arq" "$@" <<'PY'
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
  saida=$(bash "$COPIA/kit_nuvem/testes/t13_sem_testes.sh" 2>&1); rc=$?
  rm -rf "$COPIA"
  if [ "$rc" -ne 0 ] && printf '%s\n' "$saida" | grep -q "^FALHA $caso\b"; then
    echo "MORDEU: $desc (FALHA $caso)"; mordidas=$((mordidas + 1))
  else
    echo "SOBREVIVEU: $desc (rc=$rc; esperado FALHA $caso)"
    printf '%s\n' "$saida" | grep -E '^(ok|FALHA)' | sed 's/^/    /'
  fi
}

# (i) o passo 4 volta a copiar o tools/ inteiro do kit (testes e sabotagens incluídos)
muta instalar_nuvem.sh so_a_lista "TAG_SEMTESTES (i): passo 4 volta a copiar o tools/ inteiro do kit" \
  "  done < <(kit_pastas)
" "  done < <(cd \"\$KIT/tools\" && find . -mindepth 1 -type d -printf '%P\\0')
" \
  "  done < <(kit_lista)   # passo 4: só a lista fechada" \
  "  done < <(cd \"\$KIT/tools\" && find . -type f -printf '%P\\0')"
# (ii) o verificar_instalacao.sh volta a exigir no clone o tools/ inteiro do kit (sem a lista)
muta verificar_instalacao.sh verificar_aprova "TAG_SEMTESTES (ii): verificar_instalacao.sh sem a lista (exige o tools/ inteiro)" \
  "done < <(kit_lista)
while" \
  "done < <(cd \"\$KIT/tools\" && find . -type f -printf '%P\\0')
while"
# (iii) uma subpasta do kit fora da lista (porta/fixtures) escapa para o clone
muta instalar_nuvem.sh so_a_lista "TAG_SEMTESTES (iii): subpasta porta/fixtures escapa da lista" \
  "  done < <(kit_pastas)
" "  done < <(kit_pastas; printf 'porta/fixtures\\0')
" \
  "  done < <(kit_lista)   # passo 4: só a lista fechada" \
  "  done < <(kit_lista; cd \"\$KIT/tools\" && find porta/fixtures -type f -printf '%p\\0')"
# (iv) a lista passa a comparar por PEDAÇO do nome: tools/porta.mjs (⊂ porta/porta.mjs) vira "da lista" e a sobra fica
muta instalar_nuvem.sh nome_pedaco "TAG_SEMTESTES (iv): na_lista compara por pedaço do nome (grep -qxF → -qF)" \
  'na_lista() { _lista_linhas | grep -qxF -- "$1"; }' \
  'na_lista() { _lista_linhas | grep -qF -- "$1"; }'

echo "sabotagens t13: $mordidas/$total mordidas, $problemas não aplicada(s)"
[ "$mordidas" -eq "$total" ] && [ "$problemas" -eq 0 ]
