#!/bin/bash
# sabotar/t15_candidato.sh - cada mutação da config das fichas ou do balcão tem de ser MORDIDA por
# testes/t15_candidato.mjs. Cada uma roda numa CÓPIA temporária (kit_nuvem/ + tools/); o original nunca é tocado.
# Mordida = o teste sai com rc ≠ 0 E o caso esperado aparece como "FALHOU <caso>".
# Sai rc ≠ 0 se alguma sobreviver, se um texto-alvo não aparecer exatamente 1 vez, ou se a base já estiver vermelha.
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
TMP=$(mktemp -d "${TMPDIR:-/tmp}/t15_sabot.XXXXXX") || exit 2
trap 'rm -rf "$TMP"' EXIT
total=0; mordidas=0; problemas=0
FIC=kit_nuvem/projetos/fichas.json
BAL=tools/balcao.js
ENT=tools/entregar.js

copia() { rm -rf "$TMP/k"; mkdir "$TMP/k" && cp -a "$KIT/kit_nuvem" "$KIT/tools" "$TMP/k/" || { echo "ERRO: cópia"; exit 2; }; }
roda()  { node "$TMP/k/kit_nuvem/testes/t15_candidato.mjs" >"$TMP/saida" 2>&1; }

# muta <caso esperado> <descrição> <arquivo> <antigo> <novo> [<antigo> <novo> ...]
muta() {
  local caso="$1" desc="$2" arq="$3"; shift 3
  total=$((total + 1)); copia
  if ! node -e '
    const fs = require("fs"), [f, ...p] = process.argv.slice(1); let t = fs.readFileSync(f, "utf8")
    for (let i = 0; i < p.length; i += 2) { if (t.split(p[i]).length !== 2) process.exit(3); t = t.replace(p[i], () => p[i + 1]) }
    fs.writeFileSync(f, t)' "$TMP/k/$arq" "$@"; then
    echo "NÃO APLICOU: $desc"; problemas=$((problemas + 1)); return
  fi
  if [ "$arq" != "$FIC" ] && ! node --check "$TMP/k/$arq" 2>/dev/null; then
    echo "SABOTAGEM_QUEBRADA: $desc"; problemas=$((problemas + 1)); return
  fi
  if ! roda && grep -q "^FALHOU $caso:" "$TMP/saida"; then
    echo "MORDEU: $desc (FALHOU $caso)"; mordidas=$((mordidas + 1))
  else
    echo "SOBREVIVEU: $desc (esperado FALHOU $caso)"; sed 's/^/  | /' "$TMP/saida" | tail -12; problemas=$((problemas + 1))
  fi
}

copia
if ! roda; then echo "BASE_VERMELHA: t15_candidato.mjs falha sem mutação"; sed 's/^/  | /' "$TMP/saida"; exit 1; fi

# ---- config das fichas
COD='"codigo": ["src", "tools/vnext_candidato"]'
muta red "codigo sem o candidato" "$FIC" "$COD" '"codigo": ["src"]'
muta fora_balcao "codigo abre tools/ inteira" "$FIC" "$COD" '"codigo": ["src", "tools"]'
muta fora_porta "codigo abre tools/porta" "$FIC" "$COD" '"codigo": ["src", "tools/vnext_candidato", "tools/porta"]'
# ---- balcão: contenção do caminho do GREEN
muta fora_vizinha "pasta de código vale como prefixo solto" "$BAL" \
  "if (!normal.startsWith(pasta + '/') || " "if (!normal.startsWith(pasta) || "
muta fora_ponto_ponto "caminho com .. não é normalizado nem barrado" "$BAL" \
  "const normal = path.posix.normalize(arquivo.replace(/\\\\/g, '/'));
  if (normal.startsWith('/') || normal.split('/').includes('..')) return null;" \
  "const normal = arquivo.replace(/\\\\/g, '/');
  if (normal.startsWith('/')) return null;"
muta fora_tools_solta "GREEN aceita .mjs solto em tools/" "$BAL" \
  "cfgPastas().codigo.map(c => caminhoSeguro(arquivo, c, '')).find(Boolean) || null;" \
  "cfgPastas().codigo.map(c => caminhoSeguro(arquivo, c, '')).find(Boolean) || (/^tools\\/[^\\/]+\\.mjs\$/.test(arquivo) ? arquivo : null);"
# ---- balcão: nome proibido dentro da pasta de código
muta proibido_package_json "GREEN aceita package.json" "$BAL" "if (nomeProibido(alvo)) return msgNomeProibido(alvo);" ";"
muta proibido_package_json_fundo "nome proibido só vale na caixa exata" "$ENT" "n.toLowerCase() === parte.toLowerCase()" "n === parte"
# ---- balcão: arquivo de apoio do RED
muta red_apoio "outros só aceita teste" "$BAL" "const erro = teste ? erroDoCaminho(a) : erroDoApoio(a, alvo);" "const erro = teste ? null : 'x';"
# ---- balcão: enviar
muta enviar_ramo "enviar empurra para o alvo da config" "$BAL" \
  "'refs/heads/' + atual + ':refs/heads/' + atual]" "'refs/heads/' + atual + ':refs/heads/' + cfgAlvo()]"

echo "$mordidas/$total mordidas, $problemas problema(s) (kit_nuvem/sabotar/t15_candidato.sh)"
[ "$problemas" -eq 0 ]
