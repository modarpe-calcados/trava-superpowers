#!/usr/bin/env bash
# sabotar/t10_inbox.sh — mensagens entre sessões: cada mutação do passo 9b (ligar_inbox em kit_nuvem/instalar_nuvem.sh) tem de
# ser MORDIDA por testes/t10_inbox.sh. Cada mutação é aplicada numa CÓPIA temporária (kit_nuvem/ + tools/); o original
# nunca é tocado. Mordida = o teste sai com rc ≠ 0 E o caso esperado aparece como "FALHOU: <caso>".
# Sai com rc ≠ 0 se alguma mutação sobreviver ou não puder ser aplicada (texto-alvo sumido ou repetido).
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
total=0; mordidas=0; problemas=0

# nova_copia: monta em $COPIA a cópia que toda mutação usa (kit_nuvem/ + tools/ do repositório).
nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/t10_sabot.XXXXXX") || { echo "ERRO: mktemp"; exit 2; }
  cp -R "$KIT/kit_nuvem" "$KIT/tools" "$COPIA/" || { echo "ERRO: cópia"; rm -rf "$COPIA"; exit 2; }
}

# controle: a cópia montada como as mutações montam, SEM mutação, tem de passar no mesmo teste; senão toda
# mutação "morre" sem provar nada (achado na caixa do PC). Falhou -> rc=2 e nenhuma mutação roda.
controle() {
  local COPIA saida; nova_copia
  if ! saida=$(bash "$COPIA/kit_nuvem/testes/t10_inbox.sh" 2>&1); then
    echo "CONTROLE FALHOU: t10_inbox.sh (cópia sem mutação)"; printf '%s\n' "$saida" | tail -n 15; rm -rf "$COPIA"; exit 2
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
  saida=$(bash "$COPIA/kit_nuvem/testes/t10_inbox.sh" 2>&1); rc=$?
  rm -rf "$COPIA"
  if [ "$rc" -ne 0 ] && printf '%s\n' "$saida" | grep -q "^FALHOU: $caso\b"; then
    echo "MORDEU: $desc (FALHOU: $caso)"; mordidas=$((mordidas + 1))
  else
    echo "SOBREVIVEU: $desc (rc=$rc; esperado FALHOU: $caso)"
    printf '%s\n' "$saida" | grep -E '^(ok|FALHOU)' | sed 's/^/    /'
    problemas=$((problemas + 1))
  fi
}

I=kit_nuvem/instalar_nuvem.sh
muta grava "não grava nada (função vazia)" "$I" \
  'c.crossSessionInbound = "accept"' 'process.exit(0)'
muta grava "grava outro valor" "$I" \
  'c.crossSessionInbound = "accept"' 'c.crossSessionInbound = "deny"'
muta grava "arquivo do usuário errado (não chown root)" "$I" \
  'chown root:root "$d/settings.json"' 'chown nobody "$d/settings.json"'
muta preserva "sobrescreve tudo (perde as outras chaves)" "$I" \
  'c = JSON.parse(fs.readFileSync(f, "utf8"))' 'c = {}; JSON.parse(fs.readFileSync(f, "utf8"))'
muta troca "valor existente não é trocado" "$I" \
  'if (c.crossSessionInbound === "accept") process.exit(0)' 'if ("crossSessionInbound" in c) process.exit(0)'
muta json_invalido "JSON inválido vira {} e é sobrescrito" "$I" \
  'c = JSON.parse(fs.readFileSync(f, "utf8"))' 'try { c = JSON.parse(fs.readFileSync(f, "utf8")) } catch { c = {} }'
muta json_invalido "falha engolida (rc 0)" "$I" \
  '"$d/settings.json" || return 1' '"$d/settings.json" || return 0'

echo "sabotagens t10_inbox: $mordidas/$total mordidas"
[ "$problemas" = 0 ]
