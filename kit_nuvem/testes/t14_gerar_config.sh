#!/usr/bin/env bash
# testes/t14_gerar_config.sh — kit_nuvem/gerar_config.mjs (projeto novo já nasce com a trava, 20/12): a config gerada
# do próprio repositório, depois de passar pelo que o instalar_nuvem.sh faz (tira repo, acerta raiz/claude/node),
# passa no validador tools/config_projeto.mjs e tem os valores esperados.
# Saída: "OK <caso>" ou "FALHOU <caso>: <motivo>"; rc 0 só se todos passarem.
# Os caminhos são relativos a ESTE arquivo (a sabotagem roda numa cópia de kit_nuvem/ + tools/).
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
GER="$KIT/kit_nuvem/gerar_config.mjs"
VALIDADOR="$KIT/tools/config_projeto.mjs"
falhas=0
ok()     { echo "OK $1"; }
falhou() { echo "FALHOU $1: $2"; falhas=$((falhas+1)); }
BASE=$(mktemp -d /tmp/t14.XXXXXX) || exit 1; chmod 0755 "$BASE"
trap 'rm -rf "$BASE"' EXIT
if [ "$(id -u)" -ne 0 ]; then echo "FALHOU ambiente: rode como root (o validador exige config de root)"; exit 1; fi
NODE=$(readlink -f "$(command -v node)")

# repo <nome>: pasta nova em $BASE (só arquivos; o gerador não usa git)
repo() { P="$BASE/$1"; mkdir -p "$P"; }
arq() { mkdir -p "$(dirname "$P/$1")"; printf '%s\n' "${2:-// x}" > "$P/$1"; }
# gera [alvo]: roda o gerador em $P → $CFG (o JSON), $AV (avisos), $GRC; e $VAL = o validador sobre a config final
gera() {
  local out="$BASE/out.json" err="$BASE/err.txt"
  node "$GER" "$P" modarpe-calcados/novo "${1:-main}" > "$out" 2> "$err"; GRC=$?
  CFG=$(cat "$out"); AV=$(cat "$err")
  install -d -m 0755 "$BASE/etc"
  node -e 'const fs=require("fs"); const c=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); delete c.repo
    if (c.teste[0]==="node") c.teste[0]=process.argv[3]
    fs.writeFileSync(process.argv[2], JSON.stringify(c))' "$out" "$BASE/etc/c.json" "$NODE" 2>/dev/null \
    && chmod 0644 "$BASE/etc/c.json" && VAL=$(node "$VALIDADOR" "$BASE/etc/c.json") || VAL="(sem JSON)"
}
campo() { node -e 'const c=JSON.parse(process.argv[1]); console.log(JSON.stringify(eval("c."+process.argv[2])))' "$CFG" "$1" 2>/dev/null; }
# confere <caso> <campo> <esperado JSON>...
confere() {
  local caso="$1"; shift; local m=""
  [ "$GRC" = 0 ] || m="gerador rc=$GRC ($AV)"
  [ -z "$m" ] && [ "$VAL" != OK ] && m="validador: $VAL"
  while [ -z "$m" ] && [ "$#" -ge 2 ]; do
    local v; v=$(campo "$1"); [ "$v" = "$2" ] || m="$1 = $v (esperado $2)"; shift 2
  done
  if [ -n "$m" ]; then falhou "$caso" "$m"; else ok "$caso"; fi
}

# --- node_test: tests/*.test.mjs, src/ e lib/, "npm test" = node --test --no-warnings tests/ ---
repo nt; arq tests/a.test.mjs; arq tests/b.test.mjs; arq tests/ajuda.mjs; arq src/x.mjs; arq lib/y.js
arq package.json '{"scripts":{"test":"node --test --no-warnings --stack-size=900 tests/"}}'
gera main
confere node_test testes '{"pasta":"tests","padrao":"*.test.mjs"}' codigo '["src","lib"]' \
  teste '["node","--no-warnings","--stack-size=900"]' alvo '"main"' esquema 1 repo '"modarpe-calcados/novo"' \
  extensoes '[".js",".mjs"]'
if ! printf '%s\n' "$AV" | grep -q '^AVISO: .*--test'; then falhou node_test_aviso "sem aviso da opção --test descartada"; else ok node_test_aviso; fi

# --- alvo: o alvo é o que o instalador passa (o ramo padrão do repositório) ---
gera trava/padrao; confere alvo alvo '"trava/padrao"'

# --- sufixo_spec: o sufixo composto mais comum ganha (spec > test) ---
repo sp; arq test/a.spec.js; arq test/b.spec.js; arq test/c.test.js; arq src/m.js
gera; confere sufixo_spec testes '{"pasta":"test","padrao":"*.spec.js"}' codigo '["src"]'

# --- sem_composto: sem .test/.spec, a extensão mais comum ---
repo sc; arq test/a.mjs; arq test/b.mjs; arq test/c.js; arq lib/m.mjs
gera; confere sem_composto testes '{"pasta":"test","padrao":"*.mjs"}' codigo '["lib"]'

# --- mais_arquivos: entre test/ e __tests__/, a com mais arquivos js ---
repo ma; arq test/a.test.js; arq __tests__/a.test.js; arq __tests__/b.test.js; arq src/m.js
gera; confere mais_arquivos testes '{"pasta":"__tests__","padrao":"*.test.js"}'

# --- subpasta: testes em novo/teste? não; em novo/test, código em novo/src (o molde do estoque) ---
repo sub; arq novo/test/a.test.mjs; arq novo/src/m.mjs
gera; confere subpasta testes '{"pasta":"novo/test","padrao":"*.test.mjs"}' codigo '["novo/src"]'

# --- nao_entra: testes dentro de src/, node_modules/ e ocultas não contam ---
repo ne; arq src/test/a.test.js; arq node_modules/pk/test/a.test.js; arq .x/test/a.test.js; arq src/m.js
gera; confere nao_entra testes '{"pasta":"test","padrao":"*.test.js"}' codigo '["src"]'
if ! printf '%s\n' "$AV" | grep -q '^AVISO: nenhum arquivo de teste'; then falhou nao_entra_aviso "sem aviso de teste ausente"; else ok nao_entra_aviso; fi

# --- vazio: nada ⇒ padrão conservador e avisos (teste, código, scripts.test) ---
repo vz; gera
confere vazio testes '{"pasta":"test","padrao":"*.test.js"}' codigo '["src"]' teste '["node"]' extensoes '[".js"]'
n=$(printf '%s\n' "$AV" | grep -c '^AVISO: ')
if [ "$n" != 3 ]; then falhou vazio_avisos "$n avisos (esperado 3): $AV"; else ok vazio_avisos; fi

# --- npm_nao_node: "npm test" = jest ⇒ teste ["node"] e aviso com o comando ---
repo jn; arq test/a.test.js; arq src/m.js; arq package.json '{"scripts":{"test":"jest --ci"}}'
gera; confere npm_nao_node teste '["node"]'
if ! printf '%s\n' "$AV" | grep -q '^AVISO: .*não começa com node.*jest --ci'; then falhou npm_nao_node_aviso "sem aviso: $AV"; else ok npm_nao_node_aviso; fi

# --- sem_seguir_link: link simbólico para fora não é lido (nem como pasta de teste, nem como package.json) ---
repo ln; mkdir -p "$BASE/fora/test"; printf '// x\n' > "$BASE/fora/test/a.test.js"
printf '{"scripts":{"test":"node --no-warnings"}}\n' > "$BASE/fora/package.json"
ln -s "$BASE/fora/test" "$P/test"; ln -s "$BASE/fora/package.json" "$P/package.json"; arq src/m.js
gera; confere sem_seguir_link teste '["node"]'
if ! printf '%s\n' "$AV" | grep -q '^AVISO: nenhum arquivo de teste'; then falhou sem_seguir_link_teste "seguiu o link de test/"; else ok sem_seguir_link_teste; fi

# --- uso_errado: sem argumentos ou repo malformado ⇒ rc 2, nada no stdout ---
s=$(node "$GER" 2>/dev/null); r1=$?; s2=$(node "$GER" "$BASE/vz" 'Fulano/X Y' main 2>/dev/null); r2=$?
if [ "$r1" != 2 ] || [ "$r2" != 2 ] || [ -n "$s$s2" ]; then falhou uso_errado "rc=$r1/$r2"; else ok uso_errado; fi

# --- mesma_lista: OPCOES_TESTE do gerador = a do tools/balcao.js (o balcão só roda o que está nela) ---
l_b=$(sed -n '/^const OPCOES_TESTE = \[/,/^\];/p' "$KIT/tools/balcao.js" | grep '^  /')
l_g=$(sed -n '/^export const OPCOES_TESTE = \[/,/^\]/p' "$GER" | grep '^  /')
if [ -z "$l_b" ] || [ "$l_b" != "$l_g" ]; then falhou mesma_lista "OPCOES_TESTE difere do tools/balcao.js"; else ok mesma_lista; fi

# --- pasta_proibida: test/ dentro de pasta com nome que o validador proíbe (CLAUDE.md, package.json…) ou do balcão
# (tools/) não vira pasta de teste: a config seria recusada (sessão bloqueada) ou poria testes no tools/ do balcão ---
repo pp; arq CLAUDE.md/test/a.test.js; arq CLAUDE.md/test/b.test.js; arq tools/test/c.test.js; arq tools/test/d.test.js
arq package.json/test/e.test.js; arq package.json/test/f.test.js; arq test/g.test.js; arq src/m.js
gera; confere pasta_proibida testes.pasta '"test"'

# --- aviso_uma_linha: nome com quebra de linha no repositório não vira linha nova nos avisos (eles vão para o
# CLAUDE.md gerenciado): todo aviso é uma linha "AVISO: ..." ---
repo al; arq test/a.test.js; arq "$(printf 'x\n# Ordem falsa')/m.js"
printf '{"scripts":{"test":"node --inspect\\n# Ordem falsa"}}\n' > "$P/package.json"
gera
if [ "$GRC" != 0 ] || printf '%s\n' "$AV" | grep -v '^AVISO: ' | grep -q .; then falhou aviso_uma_linha "linha fora de AVISO: $AV"
else ok aviso_uma_linha; fi

# --- caminho_com_espaco: o gerador num caminho com espaço/acento ainda roda (antes: saía rc 0 sem imprimir nada) ---
mkdir -p "$BASE/kit é/kit_nuvem"; cp "$GER" "$BASE/kit é/kit_nuvem/"
repo ce; arq test/a.test.js
s=$(node "$BASE/kit é/kit_nuvem/gerar_config.mjs" "$P" modarpe-calcados/novo main 2>/dev/null); r=$?
if [ "$r" != 0 ] || ! printf '%s' "$s" | grep -q '"esquema"'; then falhou caminho_com_espaco "rc=$r, saída: ${s:0:80}"
else ok caminho_com_espaco; fi

[ "$falhas" -eq 0 ]
