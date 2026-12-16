#!/usr/bin/env bash
# testes/t11_projetos.sh — configs de projeto do kit (kit_nuvem/projetos/*.json), sempre com RAIZ FALSA.
# 1. todas_validas: TODA config do kit, sem o campo repo (como o instalar_nuvem.sh a grava), passa no validador
#    tools/config_projeto.mjs (o mesmo do PC e do balcão).
# 2. estoque_config: existe a config estoque do repositório real do sistema novo de estoque, com os valores
#    combinados (alvo = ramo só de teste, nunca o ramo de trabalho da sessão do estoque).
# 3. sem_ocultos: kit_nuvem/projetos/ só tem configs <nome>.json (o balcão novo não tem testes ocultos).
# 4. estoque_detectar: com um clone do worker-estoque-calcados e um clone da ponte (sem config) em /home/user,
#    detectar_projeto acha "estoque".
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

# --- 2. estoque_config ---
EST="$KN/projetos/estoque.json"
if [ ! -f "$EST" ]; then falhou estoque_config "sem kit_nuvem/projetos/estoque.json"
else
  dif=$(node -e '
    const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
    const esperado = {
      repo: "modarpe-calcados/worker-estoque-calcados", esquema: 1, raiz: "/home/user/worker-estoque-calcados",
      alvo: "trava/e2e-estoque", testes: { pasta: "test", padrao: "*.mjs" }, codigo: ["novo/src", "novo/teste"],
      extensoes: [".js", ".mjs"], teste: ["node"] }
    const ruim = Object.keys(esperado).filter(k => JSON.stringify(c[k]) !== JSON.stringify(esperado[k]))
    if (c.alvo === "feat/sistema-novo-estoque") ruim.push("alvo=ramo de trabalho da sessão do estoque")
    console.log(ruim.join(","))' "$EST" 2>&1)
  if [ -n "$dif" ]; then falhou estoque_config "campos diferentes do combinado: $dif"; else ok estoque_config; fi
fi

# --- 3. sem_ocultos: só configs <nome>.json em projetos/ ---
outros=$(cd "$KN/projetos" && find . -mindepth 1 -maxdepth 1 ! -name '*.json' -printf '%P ')
if [ -z "$outros" ]; then ok sem_ocultos
else falhou sem_ocultos "kit_nuvem/projetos/ tem o que não é config: $outros"; fi

# --- 4. estoque_detectar (raiz falsa) ---
R=$(mktemp -d /tmp/t11_raiz.XXXXXX) || exit 1; TMPS+=("$R"); chmod 0755 "$R"; mkdir -p "$R/home/user"
repo_falso() { local d="$R/home/user/$1"; mkdir -p "$d" && git init -q "$d" && git -C "$d" remote add origin "$2"; }
repo_falso worker-estoque-calcados "http://local_proxy@127.0.0.1:43121/git/modarpe-calcados/worker-estoque-calcados"
repo_falso ponte-code-chatgpt "https://github.com/modarpe-calcados/ponte-code-chatgpt"
SAIDA=$(TRAVA_RAIZ_TESTE="$R" bash -c '. "$1"; detectar_projeto' x "$INST" 2>&1); RC=$?
if [ "$RC" != 0 ] || [ "$SAIDA" != estoque ]; then falhou estoque_detectar "rc=$RC saída='$SAIDA' (esperado rc 0 e 'estoque')"
else ok estoque_detectar; fi

[ "$falhas" -eq 0 ] && echo "t11_projetos: tudo OK" || echo "t11_projetos: $falhas falha(s)"
[ "$falhas" -eq 0 ]
