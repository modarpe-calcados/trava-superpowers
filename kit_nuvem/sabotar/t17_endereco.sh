#!/usr/bin/env bash
# sabotar/t17_endereco.sh — endereço de serviço do dono em arquivo do kit público: cada mutação põe um endereço (fictício)
# num arquivo de uma CÓPIA temporária (kit_nuvem/ + tools/) e tem de ser MORDIDA por testes/t17_endereco.sh. O original
# nunca é tocado. Mordida = o teste sai com rc ≠ 0 E o caso esperado aparece como "FALHOU: <caso>".
# Sai com rc ≠ 0 se alguma mutação sobreviver ou não puder ser aplicada (texto-alvo sumido ou repetido).
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
total=0; mordidas=0; problemas=0

# nova_copia: monta em $COPIA a cópia que toda mutação usa (kit_nuvem/ + tools/ do repositório).
nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/t17_sabot.XXXXXX") || { echo "ERRO: mktemp"; exit 2; }
  cp -R "$KIT/kit_nuvem" "$KIT/tools" "$COPIA/" || { echo "ERRO: cópia"; rm -rf "$COPIA"; exit 2; }
}

# controle: a cópia montada como as mutações montam, SEM mutação, tem de passar no mesmo teste; senão toda
# mutação "morre" sem provar nada (achado na caixa do PC). Falhou -> rc=2 e nenhuma mutação roda.
controle() {
  local COPIA saida; nova_copia
  if ! saida=$(bash "$COPIA/kit_nuvem/testes/t17_endereco.sh" 2>&1); then
    echo "CONTROLE FALHOU: t17_endereco.sh (cópia sem mutação)"; printf '%s\n' "$saida" | tail -n 15; rm -rf "$COPIA"; exit 2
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
  saida=$(bash "$COPIA/kit_nuvem/testes/t17_endereco.sh" 2>&1); rc=$?
  rm -rf "$COPIA"
  if [ "$rc" -ne 0 ] && printf '%s\n' "$saida" | grep -q "^FALHOU: $caso\b"; then
    echo "MORDEU: $desc (FALHOU: $caso)"; mordidas=$((mordidas + 1))
  else
    echo "SOBREVIVEU: $desc (rc=$rc; esperado FALHOU: $caso)"
    printf '%s\n' "$saida" | grep -E '^(ok|FALHOU)' | sed 's/^/    /'
    problemas=$((problemas + 1))
  fi
}

# Endereços montados em pedaços: esta sabotagem também é publicada e varrida pelo t17.
W="fulano.workers.""dev"; H="https://servico"".fulano.com.br/mcp"
muta sem_dominio_de_worker "endereço de Worker no modelo da ponte" kit_nuvem/managed/ponte_navegador.json '@PONTE_URL@' "https://$W/mcp"
muta sem_dominio_de_worker "endereço de Worker sem https num comentário" kit_nuvem/instalar_nuvem.sh '# O kit é público:' "# $W O kit é público:"
muta sem_dominio_de_worker "endereço de Worker em maiúsculas num teste" kit_nuvem/testes/comum.sh 'unset PONTE_NAVEGADOR_URL #' "unset PONTE_NAVEGADOR_URL # ${W^^}"
muta sem_dominio_de_worker "endereço de Worker em tools/" tools/config_projeto.mjs '// v10 D7/P1b: desde = ' "// $W v10 D7/P1b: desde = "
muta so_hosts_conhecidos "serviço em domínio próprio" kit_nuvem/ATUALIZAR.md '## Passos' "## Passos $H"
echo "sabotagens t17_endereco: $mordidas/$total mordidas"
[ "$problemas" = 0 ]
