#!/usr/bin/env bash
# sabotar/t7_segredo.sh — Tarefa 7: cada mutação do passo 9 (instalar_revisor em kit_nuvem/instalar_nuvem.sh) tem de
# ser MORDIDA por testes/t7_segredo.sh. Cada mutação é aplicada numa CÓPIA temporária (kit_nuvem/ + tools/); o original
# nunca é tocado. Mordida = o teste sai com rc ≠ 0 E o caso esperado aparece como "FALHOU: <caso>".
# Sai com rc ≠ 0 se alguma mutação sobreviver ou não puder ser aplicada (texto-alvo sumido ou repetido).
# As mutações do lado do revisor_cli.js (marcador, filho sem CLAUDE_CODE_OAUTH_TOKEN) ficam em tools/sabotar_cli.sh.
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
total=0; mordidas=0; problemas=0

# nova_copia: monta em $COPIA a cópia que toda mutação usa (kit_nuvem/ + tools/ do repositório).
nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/t7_sabot.XXXXXX") || { echo "ERRO: mktemp"; exit 2; }
  cp -R "$KIT/kit_nuvem" "$KIT/tools" "$COPIA/" || { echo "ERRO: cópia"; rm -rf "$COPIA"; exit 2; }
}

# controle: a cópia montada como as mutações montam, SEM mutação, tem de passar no mesmo teste; senão toda
# mutação "morre" sem provar nada (achado na caixa do PC). Falhou -> rc=2 e nenhuma mutação roda.
controle() {
  local COPIA saida; nova_copia
  if ! saida=$(bash "$COPIA/kit_nuvem/testes/t7_segredo.sh" 2>&1); then
    echo "CONTROLE FALHOU: t7_segredo.sh (cópia sem mutação)"; printf '%s\n' "$saida" | tail -n 15; rm -rf "$COPIA"; exit 2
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
  saida=$(bash "$COPIA/kit_nuvem/testes/t7_segredo.sh" 2>&1); rc=$?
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
muta sem_segredo_no_texto "passo 9 grava uma credencial em vez do marcador" "$I" \
  "printf 'REDE_AUTENTICA\\n' >" "printf 'sk-ant-oat01-AAAAAAAAAAAAAAAA\\n' >"
muta sem_segredo_no_texto "passo 9 ecoa uma credencial na saída" "$I" \
  'mkdir -p "$d" || return 1' 'mkdir -p "$d" || return 1; echo "CLAUDE_CODE_OAUTH_TOKEN=abcdefgh12345678"'
muta token_fechado "passo 9 não grava nada (volta ao stub)" "$I" \
  "(umask 077 && printf 'REDE_AUTENTICA\\n' >\"\$d/.revisor.token.novo\") \\" "(umask 077 && : >\"\$d/.revisor.token.novo\") && false \\"
muta token_fechado "token legível por todos (0644)" "$I" \
  'chmod 0600 "$d/.revisor.token.novo"' 'chmod 0644 "$d/.revisor.token.novo"'
muta token_fechado "marcador com outra grafia (o revisor_cli não reconhece)" "$I" \
  "printf 'REDE_AUTENTICA\\n' >" "printf 'rede_autentica\\n' >"
muta token_fechado "marcador sem fim de linha" "$I" \
  "printf 'REDE_AUTENTICA\\n' >" "printf 'REDE_AUTENTICA' >"
muta token_fechado "falha do passo 9 engolida (rc 0 sem arquivo)" "$I" \
  '&& mv -f "$d/.revisor.token.novo" "$d/revisor.token"' '&& false; return 0'
muta token_sobrescrito "token velho mantido (não sobrescreve)" "$I" \
  'mv -f "$d/.revisor.token.novo" "$d/revisor.token"' '{ [ -e "$d/revisor.token" ] || mv -f "$d/.revisor.token.novo" "$d/revisor.token"; }'
muta token_fechado "revisor_cli sem o marcador (lerToken devolve o texto cru)" tools/revisor_cli.js \
  'if (token === MARCADOR_REDE) delete env.CLAUDE_CODE_OAUTH_TOKEN;' 'if (false) delete env.CLAUDE_CODE_OAUTH_TOKEN;' \
  "const MARCADOR_REDE = 'REDE_AUTENTICA';" "const MARCADOR_REDE = 'OUTRO_MARCADOR';"

muta sem_segredo_no_texto "token no bootstrap" kit_nuvem/bootstrap_ambiente.sh \
  "# TRAVA_RAIZ_TESTE e KIT_BASE_TESTE só valem em teste (TRAVA_TESTE=1); KIT_FORNECEDOR=clone: só em teste. Sem segredo." "export CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-AAAAAAAAAAAAAAAA"
muta sem_segredo_no_texto "token do GitHub noutro arquivo do kit" kit_nuvem/guarda_projeto.mjs \
  "#!/usr/bin/env node" "#!/usr/bin/env node
const TOK = 'ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';"
muta sem_segredo_no_texto "github_pat no bootstrap" kit_nuvem/bootstrap_ambiente.sh \
  "# TRAVA_RAIZ_TESTE e KIT_BASE_TESTE só valem em teste (TRAVA_TESTE=1); KIT_FORNECEDOR=clone: só em teste. Sem segredo." "# github_pat_AAAAAAAAAAAAAAAAAAAAAA_BBBBBBBBBBBBBBBB"

echo "sabotagens t7_segredo: $mordidas/$total mordidas"
[ "$problemas" = 0 ]
