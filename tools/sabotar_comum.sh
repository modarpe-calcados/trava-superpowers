#!/bin/bash
# Auxiliar das baterias de sabotagem dos módulos puros do revisor (sabotar_pedido.sh, sabotar_resposta.sh, sabotar_cli.sh).
# Não é executado sozinho: é carregado com `source`. Não toca no repo: cada sabotagem roda numa cópia em diretório temporário,
# com cwd nesse diretório (uma sabotagem que grava no cwd não suja o worktree).
#
# Uso:
#   source tools/sabotar_comum.sh
#   inicia <modulo.js> <teste.js> [vizinho.js ...]   # copia, exige que o teste passe VERDE na cópia sem sabotagem
#   sabota <nome> <âncora literal> <substituto literal> [<âncora 2> <substituto 2> ...]
#   termina                           # SABOTAGENS_OK e exit 0, ou exit 1
#
# Cada âncora é texto literal (sem regex) e tem de aparecer exatamente uma vez no módulo; senão é ANCORA_MORTA e a bateria falha.
# A cópia sabotada tem de carregar (require) sem erro; senão é SABOTAGEM_QUEBRADA, porque um erro de sintaxe "morderia" de graça.

_TOOLS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
_falhas=0
_mordidas=0
_tmp="$(mktemp -d)"
trap 'rm -rf "$_tmp"' EXIT

# AJ-SAB: roda o teste na cópia e julga: passou | mordeu (linha FALHA*/FALHOU que não é "FALHA-PRAZO") | inconclusivo
# (FALHA-PRAZO, rc 124 do timeout ou morte sem linha de falha). Inconclusivo repete UMA vez; o 2º veredito vale.
_roda() {
  local v i
  for i in 1 2; do
    (cd "$_tmp" && timeout 60 node "$_tmp/$_teste") >"$_tmp/saida" 2>&1; local rc=$?
    if [ "$rc" -eq 0 ]; then v=passou
    elif [ "$rc" -eq 124 ] || grep -q '^FALHA-PRAZO' "$_tmp/saida"; then v=inconclusivo
    elif grep -qE '^FALH(A|OU)' "$_tmp/saida"; then v=mordeu
    else v=inconclusivo; fi
    [ "$v" = inconclusivo ] || break
  done
  echo "$v"
}

inicia() {
  _modulo="$1"; _teste="$2"; shift 2   # o resto: vizinhos que o módulo carrega (só copiados)
  local v; for v in "$_modulo" "$_teste" "$@"; do cp "$_TOOLS/$v" "$_tmp/"; done
  if [ "$(_roda)" != passou ]; then
    echo "BASE_VERMELHA: $_teste falha sem sabotagem; nada a medir"
    sed 's/^/  | /' "$_tmp/saida" | grep -v '^  | ok:' | head -20
    exit 1
  fi
}

sabota() {
  local nome="$1"; shift
  cp "$_TOOLS/$_modulo" "$_tmp/$_modulo"
  node -e '
    const fs = require("fs");
    const [f, ...pares] = process.argv.slice(1);
    if (pares.length === 0 || pares.length % 2) process.exit(4);
    let t = fs.readFileSync(f, "utf8");
    for (let i = 0; i < pares.length; i += 2) {
      const [a, s] = [pares[i], pares[i + 1]];
      const n = t.split(a).length - 1;
      if (n !== 1) { console.log(n + " (âncora " + (i / 2 + 1) + ")"); process.exit(3); }
      const novo = t.replace(a, () => s);
      if (novo === t) process.exit(4);
      t = novo;
    }
    fs.writeFileSync(f, t);
  ' "$_tmp/$_modulo" "$@" >"$_tmp/n"
  case $? in
    0) ;;
    3) echo "ANCORA_MORTA: $nome (aparece $(cat "$_tmp/n") vezes, precisa de 1)"; _falhas=$((_falhas+1)); return ;;
    *) echo "SED_SEM_EFEITO: $nome"; _falhas=$((_falhas+1)); return ;;
  esac
  if ! node -e 'require(process.argv[1])' "$_tmp/$_modulo" >/dev/null 2>&1; then
    echo "SABOTAGEM_QUEBRADA: $nome (a cópia sabotada nem carrega)"; _falhas=$((_falhas+1)); return
  fi
  case "$(_roda)" in
    passou) echo "NAO_MORDEU: $nome"; _falhas=$((_falhas+1)) ;;
    mordeu) echo "mordeu: $nome ($(grep -c '^FALHOU:' "$_tmp/saida") FALHOU)"; _mordidas=$((_mordidas+1)) ;;
    *) echo "INCONCLUSIVO: $nome"; _falhas=$((_falhas+1)) ;;
  esac
}

termina() {
  echo "$_mordidas mordidas, $_falhas falhas ($_modulo)"
  if [ "$_falhas" -ne 0 ] || [ "$_mordidas" -eq 0 ]; then exit 1; fi
  echo SABOTAGENS_OK
  exit 0
}
