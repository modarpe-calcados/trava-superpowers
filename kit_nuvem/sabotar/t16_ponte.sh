#!/usr/bin/env bash
# sabotar/t16_ponte.sh — ponte do navegador: cada mutação de declarar_ponte (kit_nuvem/instalar_nuvem.sh) e do managed/ponte_navegador.json tem de
# ser MORDIDA por testes/t16_ponte.sh. Cada mutação é aplicada numa CÓPIA temporária (kit_nuvem/ + tools/); o original
# nunca é tocado. As mutações do passo 9c com trava estão em sabotar/t3_instalar.sh. Mordida = o teste sai com rc ≠ 0 E o caso esperado aparece como "FALHOU: <caso>".
# Sai com rc ≠ 0 se alguma mutação sobreviver ou não puder ser aplicada (texto-alvo sumido ou repetido).
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
total=0; mordidas=0; problemas=0

# nova_copia: monta em $COPIA a cópia que toda mutação usa (kit_nuvem/ + tools/ do repositório).
nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/t16_sabot.XXXXXX") || { echo "ERRO: mktemp"; exit 2; }
  cp -R "$KIT/kit_nuvem" "$KIT/tools" "$COPIA/" || { echo "ERRO: cópia"; rm -rf "$COPIA"; exit 2; }
}

# controle: a cópia montada como as mutações montam, SEM mutação, tem de passar no mesmo teste; senão toda
# mutação "morre" sem provar nada (achado na caixa do PC). Falhou -> rc=2 e nenhuma mutação roda.
controle() {
  local COPIA saida; nova_copia
  if ! saida=$(bash "$COPIA/kit_nuvem/testes/t16_ponte.sh" 2>&1); then
    echo "CONTROLE FALHOU: t16_ponte.sh (cópia sem mutação)"; printf '%s\n' "$saida" | tail -n 15; rm -rf "$COPIA"; exit 2
  fi
  echo "controle: cópia sem mutação passa ($(printf '%s\n' "$saida" | tail -n 1))"; rm -rf "$COPIA"
}
controle

# muta <caso esperado> <descrição> <arquivo relativo à cópia> <antigo> <novo> [<antigo> <novo> ...]
muta() {
  local caso="$1" desc="$2" alvo="$3"; shift 3
  [ -n "${SABOTAR_SO:-}" ] && ! printf '%s' "$caso: $desc" | grep -qE -- "$SABOTAR_SO" && return 0  # SABOTAR_SO=regex: só as que casam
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
  saida=$(bash "$COPIA/kit_nuvem/testes/t16_ponte.sh" 2>&1); rc=$?
  rm -rf "$COPIA"
  if [ "$rc" -ne 0 ] && printf '%s\n' "$saida" | grep -q "^FALHOU: $caso\b"; then
    echo "MORDEU: $desc (FALHOU: $caso)"; mordidas=$((mordidas + 1))
  else
    echo "SOBREVIVEU: $desc (rc=$rc; esperado FALHOU: $caso)"
    printf '%s\n' "$saida" | grep -E '^(ok|FALHOU)' | sed 's/^/    /'
    problemas=$((problemas + 1))
  fi
}

I=kit_nuvem/instalar_nuvem.sh; P=kit_nuvem/managed/ponte_navegador.json
R='=~ ^https://($r\.)+[a-z]([a-z0-9-]*[a-z0-9])?/mcp$ ]]'
muta modelo "apaga as regras padrão (sem \$defaults)" "$P" '"$defaults",' ''
muta modelo "exigência vira dispensa" "$P" 'still requires' 'no longer requires'
muta modelo "libera compra sem o ok" "$P" 'Buying, publishing' 'Publishing'
muta modelo "libera excluir sem o ok" "$P" 'deleting or canceling anything, ' ''
muta modelo "libera anexar arquivo do PC" "$P" 'is not authorized.' 'is authorized.'
muta modelo "endereço fixo no modelo" "$P" '@PONTE_URL@' 'https://ponte.exemplo.invalid/mcp'
muta modelo "ganha regra de allow" "$P" '"environment": [' '"allow": ["x"], "environment": ['
muta livre "sessão livre não declara a ponte" "$I" '[ "$c" -ne 4 ] || declarar_ponte ||' 'true ||'
muta livre "arquivo gravável por qualquer um" "$I" 'chmod 0644 "$f.novo" && mv' 'chmod 0666 "$f.novo" && mv'
muta livre "grava em pasta que o Claude não lê" "$I" 'local d="$RAIZ/etc/claude-code/managed-settings.d"' 'local d="$RAIZ/etc/claude-code/managed.d"'
muta livre "não troca o marcador" "$I" '"${m//@PONTE_URL@/$u}"' '"$m"'
muta retirada "sem a variável, deixa a declaração anterior" "$I" 'rm -f "$f" || return 1' 'true'
muta sem_url_ausente "sem a variável não avisa" "$I" 'echo "AVISO: ponte do navegador não declarada: o setup' 'true "AVISO: ponte do navegador não declarada: o setup'
muta url_invalida "aceita qualquer valor" "$I" 'if ! url_da_ponte_ok "$u"' 'if false'
muta url_invalida "aceita sobra no fim (query, aspas, texto)" "$I" "$R" "${R/\$ ]]/ ]]}"
muta url_invalida "aceita sobra no começo" "$I" "$R" "${R/^/}"
muta url_invalida "aceita http" "$I" "$R" "${R/https/https?}"
muta url_invalida "aceita porta" "$I" "$R" "${R/\/mcp/(:[0-9]+)?/mcp}"
muta url_invalida "aceita usuário e senha" "$I" "$R" "${R/:\/\//://([a-z:]+@)?}"
muta url_invalida "aceita IP" "$I" "$R" "${R/'+[a-z]('/'+[a-z0-9]('}"
muta url_invalida "aceita host sem ponto" "$I" "$R" "${R/)+/)*}"
muta url_invalida "repete o valor na mensagem" "$I" 'não é https://<host>/mcp simples"' 'não é https://<host>/mcp simples: $u"'
muta livre_falha "falha da ponte bloqueia a sessão livre" "$I" 'echo "AVISO: ponte do navegador não declarada (sessão livre segue): $PONTE_ERRO" >&2' 'exit 1'
muta atomica "grava direto no destino" "$I" '> "$f.novo" && chown' '> "$f" && cp "$f" "$f.novo" && chown'
muta atomica "deixa o temporário quando falha" "$I" '|| { rm -f "$f.novo"; return 1; }' '|| return 1'
muta pelo_bootstrap "o bootstrap não passa a variável" kit_nuvem/bootstrap_ambiente.sh 'KIT_SHA="$S" bash "$D/kit_nuvem/instalar_nuvem.sh"' 'KIT_SHA="$S" env -u PONTE_NAVEGADOR_URL bash "$D/kit_nuvem/instalar_nuvem.sh"'
echo "sabotagens t16_ponte: $mordidas/$total mordidas"
[ "$problemas" = 0 ] && [ "$total" -gt 0 ]
