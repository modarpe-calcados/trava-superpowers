#!/usr/bin/env bash
# testes/t11_projetos.sh — configs de projeto do kit (kit_nuvem/projetos/*.json), sempre com RAIZ FALSA.
# 1. todas_validas: TODA config do kit, sem o campo repo (como o instalar_nuvem.sh a grava), passa no validador
#    tools/config_projeto.mjs (o mesmo do PC e do balcão).
# 2. <nome>_config (estoque, fichas, painel): existe a config do repositório real, com os valores combinados
#    (alvo = ramo só de teste trava/e2e-<nome>, nunca main/master nem o ramo de trabalho da sessão do estoque).
#    boletos (boletos-automacao) NÃO tem config: código e testes na raiz e testes em Python (o validador recusa
#    codigo/testes na raiz e o balcão só roda node).
# 3. sem_ocultos: kit_nuvem/projetos/ só tem configs <nome>.json (o balcão novo não tem testes ocultos).
# 4. <nome>_detectar: com um clone do repositório do projeto e um clone da ponte (sem config) em /home/user,
#    detectar_projeto acha "<nome>".
# Saída: "OK <caso>" ou "FALHOU <caso>: <motivo>"; rc 0 só se todos passarem.
# Os caminhos são relativos a ESTE arquivo (a sabotagem roda numa cópia de kit_nuvem/ + tools/).
set -u
export TRAVA_TESTE=1  # a raiz falsa (TRAVA_RAIZ_TESTE, sob /tmp/) só vale com isto: kit_nuvem/raiz_teste.sh
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
KN="$KIT/kit_nuvem"
VALIDADOR="$KIT/tools/config_projeto.mjs"
INST="$KN/instalar_nuvem.sh"
falhas=0
ok()     { echo "OK $1"; }
falhou() { echo "FALHOU $1: $2"; falhas=$((falhas+1)); }
TMPS=()
trap 'rm -rf "${TMPS[@]}"' EXIT

if [ "$(id -u)" -ne 0 ]; then echo "FALHOU ambiente: rode como root (o validador exige config de root)"; exit 1; fi
[ -f "$VALIDADOR" ] || { echo "FALHOU ambiente: sem $VALIDADOR"; exit 1; }

# --- 1. todas_validas ---
D=$(mktemp -d /tmp/t11_cfg.XXXXXX) || exit 1; TMPS+=("$D"); chmod 0755 "$D"
n=0; ruins=""
for cfg in "$KN"/projetos/*.json; do
  [ -f "$cfg" ] || continue
  n=$((n+1)); nome=$(basename "$cfg")
  node -e 'const fs=require("fs"); const c=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); delete c.repo
    fs.writeFileSync(process.argv[2], JSON.stringify(c, null, 2) + "\n")' "$cfg" "$D/$nome" 2>/dev/null \
    || { ruins="$ruins $nome(JSON)"; continue; }
  chmod 0644 "$D/$nome"
  v=$(node "$VALIDADOR" "$D/$nome")
  [ "$v" = OK ] || ruins="$ruins $nome($v)"
done
if [ "$n" -eq 0 ]; then falhou todas_validas "nenhuma config em kit_nuvem/projetos"
elif [ -n "$ruins" ]; then falhou todas_validas "recusadas:$ruins"
else ok todas_validas; fi

# --- 2. <nome>_config: valores combinados de cada projeto (medidos no clone real, 17/12) ---
# confere_config <nome> <json esperado> [<ramo de trabalho que o alvo nunca pode ser>]
confere_config() {
  local nome="$1" esperado="$2" proibido="${3:-}" arq="$KN/projetos/$1.json" dif
  if [ ! -f "$arq" ]; then falhou "${nome}_config" "sem kit_nuvem/projetos/$nome.json"; return; fi
  dif=$(node -e '
    const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
    const esperado = JSON.parse(process.argv[2])
    const ruim = Object.keys(esperado).filter(k => JSON.stringify(c[k]) !== JSON.stringify(esperado[k]))
    if (process.argv[3] && c.alvo === process.argv[3]) ruim.push("alvo=ramo de trabalho da sessão")
    console.log(ruim.join(","))' "$arq" "$esperado" "$proibido" 2>&1)
  if [ -n "$dif" ]; then falhou "${nome}_config" "campos diferentes do combinado: $dif"; else ok "${nome}_config"; fi
}
confere_config estoque '{"repo": "modarpe-calcados/worker-estoque-calcados", "esquema": 1,
  "raiz": "/home/user/worker-estoque-calcados", "alvo": "feat/sistema-novo-estoque", "testes": {"pasta": "test", "padrao": "*.mjs"},
  "codigo": ["novo/src", "novo/teste"], "extensoes": [".js", ".mjs"], "teste": ["node"],
  "deploy": ["npx", "wrangler", "deploy"],
  "desde": ["9204c08f988e9ccbf68ed21f7e4c85f5a000bfaf", "3d3aca25383d70768f6bc4b76eb5c79572c3574c"]}'
# fichas: código em src/ (e src/vnext) e em tools/vnext_candidato (só ela: o resto de tools/ é da trava); testes node:test test/**/*.test.js (ajudantes util_* fora); `node <arquivo>`
confere_config fichas '{"repo": "modarpe-calcados/worker-fichas-producao", "esquema": 1,
  "raiz": "/home/user/worker-fichas-producao", "alvo": "main", "testes": {"pasta": "test", "padrao": "*.test.js"},
  "codigo": ["src", "tools/vnext_candidato"], "extensoes": [".js", ".mjs"], "livres": ["db/**"], "teste": ["node"],
  "deploy": ["npx", "wrangler", "deploy"],
  "desde": "b59cc26ba7c4272547592a30dcdada12c1c00c22"}'
# painel: código em src/; provas standalone test/*.mjs (process.exit 0/1) e trava_*.test.mjs; `node <arquivo>`
confere_config painel '{"repo": "modarpe-calcados/worker-painel-vendas", "esquema": 1,
  "raiz": "/home/user/worker-painel-vendas", "alvo": "main", "testes": {"pasta": "test", "padrao": "*.mjs"},
  "codigo": ["src"], "extensoes": [".js"], "teste": ["node"],
  "deploy": ["npx", "wrangler", "deploy"],
  "desde": "827fcf5cd5309e64b660fe1f6708a6964d2c1010"}'

# --- 2b. todos_com_desde: nenhuma config do kit fica sem o ponto de partida da conferência (o instalador recusa) ---
sem=$(cd "$KN/projetos" && for c in *.json; do node -e 'process.exit("desde" in JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")) ? 0 : 1)' "$c" || printf '%s ' "$c"; done)
if [ -z "$sem" ]; then ok todos_com_desde; else falhou todos_com_desde "sem desde: $sem"; fi

# --- 3. sem_ocultos: só configs <nome>.json em projetos/ ---
outros=$(cd "$KN/projetos" && find . -mindepth 1 -maxdepth 1 ! -name '*.json' -printf '%P ')
if [ -z "$outros" ]; then ok sem_ocultos
else falhou sem_ocultos "kit_nuvem/projetos/ tem o que não é config: $outros"; fi

# --- 4. <nome>_detectar (raiz falsa própria por projeto: o clone dele + a ponte, sem config) ---
# Uma raiz por caso: dois clones com config juntos dão rc 3 (ambíguo), por desenho.
# confere_detectar <nome> <pasta do clone> <url do remoto origin>
confere_detectar() {
  local nome="$1" R saida rc
  R=$(mktemp -d /tmp/t11_raiz.XXXXXX) || exit 1; TMPS+=("$R"); chmod 0755 "$R"; mkdir -p "$R/home/user"
  repo_falso() { local d="$R/home/user/$1"; mkdir -p "$d" && git init -q "$d" && git -C "$d" remote add origin "$2"; }
  repo_falso "$2" "$3"
  repo_falso ponte-code-chatgpt "https://github.com/modarpe-calcados/ponte-code-chatgpt"
  saida=$(TRAVA_RAIZ_TESTE="$R" bash -c '. "$1"; detectar_projeto' x "$INST" 2>&1); rc=$?
  if [ "$rc" != 0 ] || [ "$saida" != "$nome" ]; then falhou "${nome}_detectar" "rc=$rc saída='$saida' (esperado rc 0 e '$nome')"
  else ok "${nome}_detectar"; fi
}
confere_detectar estoque worker-estoque-calcados "http://local_proxy@127.0.0.1:43121/git/modarpe-calcados/worker-estoque-calcados"
confere_detectar fichas worker-fichas-producao "http://local_proxy@127.0.0.1:43121/git/modarpe-calcados/worker-fichas-producao"
# painel: remoto no formato do clone medido em /home/user (github https)
confere_detectar painel worker-painel-vendas "https://github.com/modarpe-calcados/worker-painel-vendas"

[ "$falhas" -eq 0 ] && echo "t11_projetos: tudo OK" || echo "t11_projetos: $falhas falha(s)"
[ "$falhas" -eq 0 ]
