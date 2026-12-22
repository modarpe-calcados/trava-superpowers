#!/usr/bin/env bash
# sabotar/porta.sh — cada mutação dos ganchos da porta (tools/porta/*.mjs) e da ligação managed → ganchos tem de
# ser MORDIDA pelo teste indicado. A mutação roda numa CÓPIA temporária (tools/ + kit_nuvem/); o original nunca
# é tocado. Mordida = o teste sai com rc ≠ 0. Sai com rc ≠ 0 se alguma mutação sobreviver ou não aplicar
# (texto-alvo sumido ou repetido).
#   (a) porta.mjs        só exige superpowers:test-driven-development antes de registrar_red/green (principal e ajudante)
#   (c) porta_agent.mjs  só exige superpowers:dispatching-parallel-agents antes de Agent/Task (ajudante pode abrir)
#   (e) porta_stop.mjs   trabalho pelo balcão (registrar_green/juntar) exige verification-before-completion depois
#   (m) managed apontando para gancho que não existe
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
total=0; mordidas=0; problemas=0

# nova_copia: monta em $COPIA a cópia que toda mutação usa (kit_nuvem/ + tools/ do repositório).
nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/porta_sabot.XXXXXX") || { echo "ERRO: mktemp"; exit 2; }
  cp -R "$KIT/kit_nuvem" "$KIT/tools" "$COPIA/" || { echo "ERRO: cópia"; rm -rf "$COPIA"; exit 2; }
}

# controle <teste>...: cada teste roda numa cópia montada como as mutações montam, SEM mutação, e tem de passar;
# senão toda mutação "morre" sem provar nada (achado na caixa do PC). Falhou -> rc=2 e nenhuma mutação roda.
# muta só aceita teste que passou aqui (SEM CONTROLE conta como problema).
declare -A CONTROLADO=()
controle() {
  local t COPIA saida
  for t in "$@"; do
    nova_copia
    if ! saida=$(cd "$COPIA" && bash -c "$t" 2>&1); then
      echo "CONTROLE FALHOU: porta.sh, teste '$t' (cópia sem mutação)"; printf '%s\n' "$saida" | tail -n 15; rm -rf "$COPIA"; exit 2
    fi
    rm -rf "$COPIA"; CONTROLADO[$t]=1; echo "controle: cópia sem mutação passa: $t"
  done
}

# muta <arquivo relativo ao repositório> <teste (comando, roda na raiz da cópia)> <descrição> <antigo> <novo> [...]
muta() {
  local arq="$1" teste="$2" desc="$3"; shift 3
  total=$((total + 1))
  [ -n "${CONTROLADO[$teste]:-}" ] || { echo "SEM CONTROLE: $desc (o teste '$teste' não passou pelo controle)"; problemas=$((problemas + 1)); return; }
  local COPIA; nova_copia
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
  local saida rc
  saida=$(cd "$COPIA" && bash -c "$teste" 2>&1); rc=$?
  rm -rf "$COPIA"
  if [ "$rc" -ne 0 ]; then
    echo "MORDEU: $desc ($(printf '%s\n' "$saida" | grep -m1 -E '^not ok|^FALHOU|^FALHA' | cut -c1-120))"; mordidas=$((mordidas + 1))
  else
    echo "SOBREVIVEU: $desc (rc=0 em: $teste)"; problemas=$((problemas + 1))
  fi
}

T_A='node --test tools/porta/porta.test.mjs'
T_C='node --test tools/porta/porta_agent.test.mjs'
T_E='node --test tools/porta/porta_stop.test.mjs'
controle "$T_A" "$T_C" "$T_E" 'node kit_nuvem/testes/t4_trava.mjs' 'bash kit_nuvem/testes/t3_instalar.sh' \
  'bash kit_nuvem/testes/t5_verificar.sh' 'node --test --test-name-pattern v6c tools/porta/porta_versao.test.mjs'

# (a)
muta tools/porta/porta.mjs "$T_A" "(a) registrar sem a Skill TDD passa" \
  'if (!mids.length) faltam.push(g)' 'if (!mids.length) continue'
muta tools/porta/porta.mjs "$T_A" "(a) ajudante dispensado da Skill TDD" \
  'const exigidas = ajudante ? regra.ajudante : regra.principal' 'const exigidas = ajudante ? [] : regra.principal'
muta tools/porta/porta.mjs "$T_A" "(a) volta a exigir ajudante (principal não registra)" \
  'const exigidas = ajudante ? regra.ajudante : regra.principal' \
  "if (!ajudante && PORTAS.has(ent.tool_name)) nega('o principal não registra'); const exigidas = ajudante ? regra.ajudante : regra.principal"
# (c)
muta tools/porta/porta_agent.mjs "$T_C" "(c) Agent sem a Skill dispatching-parallel-agents passa" \
  'if (!mids.length) faltam.push(g)' 'if (!mids.length) { if (g[0] !== SKILL) faltam.push(g) }'
muta tools/porta/porta_agent.mjs "$T_C" "(c) volta 'subagente não abre Agent'" \
  'if (ajudante) {' "if (ajudante) { nega('subagente não abre Agent');"
muta tools/porta/porta_agent.mjs "$T_C" "(c) CR solto no front-matter mantém o passe livre" \
  "if (l.includes('\r')) return DUVIDOSO" "if (false) return DUVIDOSO"
muta tools/porta/porta_agent.mjs "$T_C" "(c) CR solto na abertura do front-matter mantém o passe livre" \
  "if (linhas[0].includes('\r') && linhas[0].trim().startsWith('---')) return DUVIDOSO" "if (false) return DUVIDOSO"
muta tools/porta/porta_agent.mjs "$T_C" "(c) CRLF normal tratado como CR solto" \
  '.split(/\r?\n/)' '.split(/\n/)'
# (e)
muta tools/porta/porta_stop.mjs "$T_E" "(e) verificação ANTES do último trabalho aceita" \
  'if (!verif.some(t => t > ultimo))' 'if (!verif.length)'
muta tools/porta/porta_stop.mjs "$T_E" "(e) Stop nunca bloqueia" \
  'if (!trabalho.length) return' 'return'
muta tools/porta/porta_stop.mjs "$T_E" "(e) trabalho dos ajudantes ignorado" \
  'for (const n of nomes) {' 'for (const n of []) {'
muta tools/porta/porta_stop.mjs "$T_E" "(e) bloqueia sessão sem trabalho" \
  'if (!trabalho.length) return' 'if (!trabalho.length) bloqueia("sem trabalho")'
# (m) managed aponta para arquivo inexistente
muta kit_nuvem/managed/trava.modelo.json 'node kit_nuvem/testes/t4_trava.mjs' "(m) modelo aponta para gancho fora de tools/porta" \
  '/etc/claude-code/porta/porta_stop.mjs' '/etc/claude-code/porta/porta_parar.mjs'
muta kit_nuvem/managed/trava.modelo.json 'bash kit_nuvem/testes/t3_instalar.sh' "(m) trava.json instalado aponta para gancho inexistente" \
  '/etc/claude-code/porta/porta_stop.mjs' '/etc/claude-code/porta/porta_parar.mjs'
muta kit_nuvem/verificar_ganchos.mjs 'bash kit_nuvem/testes/t5_verificar.sh' "(m) verificar não confere se o gancho existe" \
  'if (!ok) { erros.push(`${ev} ${nome}: aponta para arquivo inexistente: ${p}`); falta = true; }' 'if (false) {}'

# (v) porta_versao volta a contar o .in_use do topo (marcador do claude em execução): árvore ≠ instalador, todo prompt bloqueado
muta tools/porta/porta_versao.mjs 'node --test --test-name-pattern v6c tools/porta/porta_versao.test.mjs' "(v) árvore do Superpowers conta o .in_use" \
  "      if (!rel && n === '.in_use') continue;" "      if (false) continue;"

echo "porta: $mordidas/$total mordidas, $problemas problema(s)"
[ "$problemas" -eq 0 ] && [ "$mordidas" -eq "$total" ]
