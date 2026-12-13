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
muta estoque_config "alvo = ramo de trabalho da sessão do estoque" "$EST" \
  '"alvo": "trava/e2e-estoque"' '"alvo": "feat/sistema-novo-estoque"'
muta estoque_config "alvo = main" "$EST" \
  '"alvo": "trava/e2e-estoque"' '"alvo": "main"'
muta estoque_config "raiz em outra pasta" "$EST" \
  '"raiz": "/home/user/worker-estoque-calcados"' '"raiz": "/home/user/estoque"'
muta estoque_config "testes na pasta errada" "$EST" \
  '"pasta": "test"' '"pasta": "novo/test"'
muta estoque_config "padrão de teste errado" "$EST" \
  '"padrao": "*.mjs"' '"padrao": "*.test.mjs"'
muta estoque_config "codigo a mais (novo/ferramentas)" "$EST" \
  '"codigo": ["novo/src", "novo/teste"]' '"codigo": ["novo/src", "novo/teste", "novo/ferramentas"]'
muta estoque_config "comando de teste trocado" "$EST" \
  '"teste": ["node"]' '"teste": ["npm"]'

# ---- caminhos proibidos pela sessão do estoque (nem por livres, nem por pasta-mãe)
muta estoque_proibidos "codigo inclui src/ (código antigo em produção)" "$EST" \
  '"codigo": ["novo/src", "novo/teste"]' '"codigo": ["novo/src", "novo/teste", "src"]'
muta estoque_proibidos "codigo = novo (contém novo/wrangler.toml e novo/publicar.sh)" "$EST" \
  '"codigo": ["novo/src", "novo/teste"]' '"codigo": ["novo"]'
muta estoque_proibidos "livres com novo/wrangler.toml" "$EST" \
  '"teste": ["node"]' '"teste": ["node"],
  "livres": ["novo/wrangler.toml"]'
muta estoque_proibidos "livres com .github/workflows/**" "$EST" \
  '"teste": ["node"]' '"teste": ["node"],
  "livres": [".github/workflows/**"]'
muta estoque_proibidos "livres com docs/superpowers/plans/**" "$EST" \
  '"teste": ["node"]' '"teste": ["node"],
  "livres": ["docs/superpowers/plans/**"]'

# ---- pasta de ocultos
muta_cmd estoque_ocultos "sem estoque.ocultos/" "rm -rf kit_nuvem/projetos/estoque.ocultos"
muta_cmd estoque_ocultos "estoque.ocultos é symlink" \
  "rm -rf kit_nuvem/projetos/estoque.ocultos && ln -s /tmp kit_nuvem/projetos/estoque.ocultos"

# ---- detecção pelo instalar_nuvem.sh
muta estoque_detectar "repo errado (dono)" "$EST" \
  '"repo": "modarpe-calcados/worker-estoque-calcados"' '"repo": "modarpe/worker-estoque-calcados"'
muta_cmd estoque_detectar "config com outro nome (estoque some)" \
  "mv $EST kit_nuvem/projetos/worker.json"

# ---- validador comum (PC, nuvem, balcão)
muta todas_validas "esquema 2" "$EST" '"esquema": 1' '"esquema": 2'
muta todas_validas "teste com pré-carga (--import)" "$EST" '"teste": ["node"]' '"teste": ["node", "--import=x.mjs"]'
muta todas_validas "codigo absoluto" "$EST" '"codigo": ["novo/src", "novo/teste"]' '"codigo": ["/home/user/worker-estoque-calcados/novo/src", "novo/teste"]'
muta todas_validas "campo desconhecido" "$EST" '"esquema": 1,' '"esquema": 1, "extra": true,'
muta_cmd todas_validas "JSON quebrado" "printf '{' >> $EST"

echo "$mordidas/$total mordidas, $problemas problema(s) (kit_nuvem/sabotar/t11_projetos.sh)"
[ "$problemas" -eq 0 ]
