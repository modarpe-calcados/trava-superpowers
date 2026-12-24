#!/usr/bin/env bash
# sabotar/t11_projetos.sh — cada mutação das configs de projeto do kit (kit_nuvem/projetos/) tem de ser MORDIDA por
# testes/t11_projetos.sh. Cada mutação roda numa CÓPIA temporária (kit_nuvem/ + tools/); o original nunca é tocado.
# Mordida = o teste sai com rc ≠ 0 E o caso esperado aparece como "FALHOU <caso>".
# Sai com rc ≠ 0 se alguma mutação sobreviver ou não puder ser aplicada (texto-alvo sumido ou repetido) ou se a
# base (cópia sem mutação) já estiver vermelha.
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
total=0; mordidas=0; problemas=0
EST=kit_nuvem/projetos/estoque.json
FIC=kit_nuvem/projetos/fichas.json
PAI=kit_nuvem/projetos/painel.json

nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/t11_sabot.XXXXXX") || { echo "ERRO: mktemp"; exit 2; }
  cp -a "$KIT/kit_nuvem" "$KIT/tools" "$COPIA/" || { echo "ERRO: cópia"; rm -rf "$COPIA"; exit 2; }
}

# confere <caso esperado> <descrição>: roda o teste na $COPIA já mutada
confere() {
  local caso="$1" desc="$2" saida rc
  saida=$(bash "$COPIA/kit_nuvem/testes/t11_projetos.sh" 2>&1); rc=$?
  rm -rf "$COPIA"
  if [ "$rc" -ne 0 ] && printf '%s\n' "$saida" | grep -q "^FALHOU $caso\b"; then
    echo "MORDEU: $desc (FALHOU $caso)"; mordidas=$((mordidas + 1))
  else
    echo "SOBREVIVEU: $desc (rc=$rc; esperado FALHOU $caso)"
    printf '%s\n' "$saida" | grep -E '^(OK|FALHOU)' | sed 's/^/    /'
    problemas=$((problemas + 1))
  fi
}

# muta <caso esperado> <descrição> <arquivo relativo ao kit> <antigo> <novo> [<antigo> <novo> ...]
muta() {
  local caso="$1" desc="$2" arq="$3"; shift 3
  total=$((total + 1)); nova_copia
  if ! python3 - "$COPIA/$arq" "$@" <<'PY'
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
  confere "$caso" "$desc"
}

# muta_cmd <caso esperado> <descrição> <comando bash, roda com cwd = cópia>
muta_cmd() {
  local caso="$1" desc="$2" cmd="$3"
  total=$((total + 1)); nova_copia
  if ! (cd "$COPIA" && bash -c "$cmd"); then
    echo "NÃO APLICOU: $desc"; problemas=$((problemas + 1)); rm -rf "$COPIA"; return
  fi
  confere "$caso" "$desc"
}

# base: sem mutação, o teste tem de passar na cópia
nova_copia
if ! saida=$(bash "$COPIA/kit_nuvem/testes/t11_projetos.sh" 2>&1); then
  echo "BASE_VERMELHA: t11_projetos.sh falha sem mutação"; printf '%s\n' "$saida" | sed 's/^/  | /'; rm -rf "$COPIA"; exit 1
fi
rm -rf "$COPIA"

# ---- estoque.json: valores combinados
EA='"alvo": "feat/sistema-novo-estoque"'
DEP='"deploy": ["npx", "wrangler", "deploy"]'
SEM_DEP=$',\n  '"$DEP"
muta estoque_config "alvo = ramo trava/e2e-estoque (antigo)" "$EST" "$EA" '"alvo": "trava/e2e-estoque"'
muta estoque_config "alvo = main" "$EST" "$EA" '"alvo": "main"'
muta estoque_config "deploy removido" "$EST" "$SEM_DEP" ''
muta estoque_config "deploy trocado por wrangler dev" "$EST" "$DEP" '"deploy": ["npx", "wrangler", "dev"]'
muta estoque_config "raiz em outra pasta" "$EST" \
  '"raiz": "/home/user/worker-estoque-calcados"' '"raiz": "/home/user/estoque"'
muta estoque_config "testes na pasta errada" "$EST" \
  '"pasta": "test"' '"pasta": "novo/test"'
muta estoque_config "padrão de teste errado" "$EST" \
  '"padrao": "*.mjs"' '"padrao": "*.test.mjs"'
muta estoque_config "codigo com pasta a mais" "$EST" \
  '"codigo": ["novo/src", "novo/teste"]' '"codigo": ["novo/src", "novo/teste", "novo/outra"]'
muta estoque_config "comando de teste trocado" "$EST" \
  '"teste": ["node"]' '"teste": ["npm"]'

# ---- fichas.json / painel.json: valores combinados (medidos nos clones reais)
muta fichas_config "alvo = ramo trava/e2e-fichas (antigo)" "$FIC" '"alvo": "main"' '"alvo": "trava/e2e-fichas"'
muta fichas_config "alvo = ramo de outro projeto" "$FIC" '"alvo": "main"' '"alvo": "feat/sistema-novo-estoque"'
muta fichas_config "deploy removido" "$FIC" "$SEM_DEP" ''
muta fichas_config "deploy trocado por wrangler dev" "$FIC" "$DEP" '"deploy": ["npx", "wrangler", "dev"]'
muta fichas_config "raiz em outra pasta" "$FIC" '"raiz": "/home/user/worker-fichas-producao"' '"raiz": "/home/user/fichas"'
muta fichas_config "testes na pasta errada" "$FIC" '"pasta": "test"' '"pasta": "test/vnext"'
muta fichas_config "padrão pega ajudantes" "$FIC" '"padrao": "*.test.js"' '"padrao": "*.js"'
muta fichas_config "codigo só vnext" "$FIC" '"codigo": ["src", "tools/vnext_candidato"]' '"codigo": ["src/vnext", "tools/vnext_candidato"]'
muta fichas_config "codigo sem o candidato" "$FIC" '"codigo": ["src", "tools/vnext_candidato"]' '"codigo": ["src"]'
# tools/ guarda os arquivos da própria trava (balcao.js, porta/): aberta inteira, o agente reescreveria a trava
muta fichas_config "codigo abre tools/ inteira" "$FIC" '"codigo": ["src", "tools/vnext_candidato"]' '"codigo": ["src", "tools"]'
muta fichas_config "comando de teste trocado" "$FIC" '"teste": ["node"]' '"teste": ["npm"]'
muta_cmd fichas_config "config removida" "rm $FIC"
muta painel_config "alvo = master" "$PAI" '"alvo": "main"' '"alvo": "master"'
muta painel_config "alvo = ramo trava/e2e-painel (antigo)" "$PAI" '"alvo": "main"' '"alvo": "trava/e2e-painel"'
muta painel_config "deploy removido" "$PAI" "$SEM_DEP" ''
muta painel_config "deploy trocado por wrangler dev" "$PAI" "$DEP" '"deploy": ["npx", "wrangler", "dev"]'
muta painel_config "raiz em outra pasta" "$PAI" '"raiz": "/home/user/worker-painel-vendas"' '"raiz": "/home/user/painel"'
muta painel_config "padrão só .test.mjs" "$PAI" '"padrao": "*.mjs"' '"padrao": "*.test.mjs"'
muta painel_config "extensão .mjs a mais" "$PAI" '"extensoes": [".js"]' '"extensoes": [".js", ".mjs"]'
muta painel_config "comando de teste trocado" "$PAI" '"teste": ["node"]' '"teste": ["npm"]'
muta_cmd painel_config "config removida" "rm $PAI"

# ---- desde: o ponto revisado de cada projeto
muta estoque_config "estoque sem o ponto do ramo e35" "$EST" ', "3d3aca25383d70768f6bc4b76eb5c79572c3574c"' ''
muta fichas_config "desde de outro commit" "$FIC" '"desde": "b59cc26b' '"desde": "0e5c8533'
muta painel_config "desde de outro commit" "$PAI" '"desde": "827fcf5c' '"desde": "386f6d55'
muta todas_validas "desde malformado" "$PAI" '"desde": "827fcf5c' '"desde": "x27fcf5c'
muta todos_com_desde "config do kit sem desde" kit_nuvem/projetos/fixture-balcao.json '  "desde": "1d1fb61b1867f162c5a74b1778d40184863e9f53",
' ''

# ---- só configs em projetos/ (sem testes ocultos)
muta_cmd sem_ocultos "volta a pasta estoque.ocultos/" "mkdir kit_nuvem/projetos/estoque.ocultos"
muta_cmd sem_ocultos "estoque.ocultos como symlink" "ln -s /tmp kit_nuvem/projetos/estoque.ocultos"

# ---- detecção pelo instalar_nuvem.sh
muta estoque_detectar "repo errado (dono)" "$EST" \
  '"repo": "modarpe-calcados/worker-estoque-calcados"' '"repo": "modarpe/worker-estoque-calcados"'
muta_cmd estoque_detectar "config com outro nome (estoque some)" \
  "mv $EST kit_nuvem/projetos/worker.json"
muta fichas_detectar "repo de outro projeto" "$FIC" '"repo": "modarpe-calcados/worker-fichas-producao"' '"repo": "modarpe-calcados/worker-painel-vendas"'
muta_cmd fichas_detectar "config com outro nome (fichas some)" "mv $FIC kit_nuvem/projetos/producao.json"
muta painel_detectar "repo errado (dono)" "$PAI" '"repo": "modarpe-calcados/worker-painel-vendas"' '"repo": "modarpe/worker-painel-vendas"'
muta_cmd painel_detectar "config com outro nome (painel some)" "mv $PAI kit_nuvem/projetos/vendas.json"

# ---- validador comum (PC, nuvem, balcão)
muta todas_validas "esquema 2" "$EST" '"esquema": 1' '"esquema": 2'
muta todas_validas "teste com pré-carga (--import)" "$EST" '"teste": ["node"]' '"teste": ["node", "--import=x.mjs"]'
muta todas_validas "codigo absoluto" "$EST" '"codigo": ["novo/src", "novo/teste"]' '"codigo": ["/home/user/worker-estoque-calcados/novo/src", "novo/teste"]'
muta todas_validas "campo desconhecido" "$EST" '"esquema": 1,' '"esquema": 1, "extra": true,'
muta_cmd todas_validas "JSON quebrado" "printf '{' >> $EST"

echo "$mordidas/$total mordidas, $problemas problema(s) (kit_nuvem/sabotar/t11_projetos.sh)"
[ "$problemas" -eq 0 ]
