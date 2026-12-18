#!/usr/bin/env bash
# testes/t13_sem_testes.sh — TAG_SEMTESTES: o kit não põe os testes do balcão dentro do projeto.
# Defeito medido na nuvem (18/12): o passo 4 do instalar_nuvem.sh copiava o tools/ INTEIRO do kit para
# <clone>/tools (*.test.js, sabotar*.sh, ANCORAS_MORTAS.md...) e o `npm test` (= node --test) do projeto passava a
# achar os testes do balcão. Regra: só a lista fechada kit_nuvem/tools_execucao.txt (os 18 de execução, a mesma
# lista do PC) vai para o clone. Confere:
#   (a) o clone tem em tools/ exatamente os 18 do kit (idênticos), sem *.test.* nem sabotar* do kit;
#   (b) o verificar_instalacao.sh DE VERDADE aprova o tools/ que o instalador deixou (cenário do t5);
#   (c) arquivos do PRÓPRIO projeto em tools/ ficam intactos: tools/meu.test.js versionado e um tools/prazo_teste.js
#       versionado com o mesmo nome de um arquivo do kit fora da lista (conteúdo do projeto);
#   (d) sobra de instalação antiga (arquivos do kit fora da lista, iguais ao kit) sai do clone e o git status fica limpo.
# Raiz falsa (TRAVA_TESTE=1 + TRAVA_RAIZ_TESTE): a da instalação fica sob ${T13_RAIZ_BASE:-/tmp} (passe o
# scratchpad); a do cenário do t5 fica no $TMPDIR, como no t5 (a sonda roda como outro usuário).
# Saída: "ok <caso>" / "FALHA <caso>: <motivo>"; rc 0 só se todos passarem.
set -u
export TRAVA_TESTE=1
AQUI=$(cd "$(dirname "$0")" && pwd)
# funções do t5 (cenario, roda, ok, falha, $REPO = kit testado, $TMPS apagado no fim); nenhum caso do t5 roda
T5_SO_FUNCOES=1 . "$AQUI/t5_verificar.sh"
INST="$REPO/kit_nuvem/instalar_nuvem.sh"
SHA_FALSO=0123456789abcdef0123456789abcdef01234567
URL_FIXTURE="https://github.com/modarpe-calcados/fixture-balcao.git"
# os 18 de execução, escritos aqui (não lidos da lista do kit: a lista também é testada)
LISTA18="balcao.js
config_projeto.mjs
despacho.js
entregar.js
package.json
porta/hook_porta.json
porta/hook_porta_stop.json
porta/porta.mjs
porta/porta_agent.mjs
porta/porta_skill_aceita.mjs
porta/porta_stop.mjs
porta/porta_versao.mjs
revisor_cli.js
revisor_pedido.js
revisor_plano_prompt.md
revisor_prompt.md
revisor_resposta.js
verificar_revisao.js"

if [ "$(id -u)" -ne 0 ]; then echo "FALHA ambiente: rode como root (chown da instalação)"; exit 1; fi
id -u balcao >/dev/null 2>&1 || { echo "FALHA ambiente: usuário balcao não existe — só na nuvem"; exit 1; }

# stubs das Tarefas 6 e 5 para a instalação (têm suítes próprias; (b) roda o verificar de verdade, abaixo)
S=$(mktemp -d "${TMPDIR:-/tmp}/t13_stubs.XXXXXX") || exit 1; TMPS+=("$S")
cat > "$S/versao.sh" <<'EOF'
instalar_superpowers_pxpipe() { echo "SP_VERSAO=7.0.1"; }
conferir_claude_versao() { echo "CLAUDE_VERSAO=2.1.337 (Claude Code)"; }
gravar_versao_json() { mkdir -p "$TRAVA_RAIZ_TESTE/etc/claude-code"; printf '%s\n' "$1" "$2" > "$TRAVA_RAIZ_TESTE/etc/claude-code/versao.json"; }
EOF
printf '#!/usr/bin/env bash\nexit 0\n' > "$S/verificar.sh"; chmod 0755 "$S/verificar.sh"

# ---------- instalação real numa raiz falsa ----------
RI=$(mktemp -d "${T13_RAIZ_BASE:-/tmp}/t13_raiz.XXXXXX") || exit 1; TMPS+=("$RI"); chmod 0755 "$RI"
P="$RI/home/user/fixture-balcao"
G() { git -c safe.directory='*' -C "$P" "$@"; }
mkdir -p "$P/tools" && git init -q "$P" && G remote add origin "$URL_FIXTURE" || exit 1
echo "console.log('código do projeto')" > "$P/a.js"
echo "// balcão adulterado pelo agente — nunca pode ser o instalado" > "$P/tools/balcao.js"   # não versionado
echo "// teste do projeto" > "$P/tools/meu.test.js"
echo "// do projeto, mesmo nome de um arquivo do kit fora da lista" > "$P/tools/prazo_teste.js"
G add a.js tools/meu.test.js tools/prazo_teste.js && G -c user.name=t -c user.email=t@t commit -qm projeto || exit 1
# sobra da instalação antiga: arquivos do kit fora da lista, iguais ao kit, root:root 0644 (como o passo 4 velho deixava)
for f in balcao.test.js porta/fixtures/real_A_agent_sem_skill.jsonl; do
  install -D -o root -g root -m 0644 "$REPO/tools/$f" "$P/tools/$f" || exit 1
done
chown -R nobody "$P/a.js" "$P/tools/meu.test.js" "$P/tools/prazo_teste.js"
SAIDA=$(TRAVA_RAIZ_TESTE="$RI" KIT_SHA="$SHA_FALSO" KN_TESTE_VERSAO="$S/versao.sh" KN_TESTE_VERIFICAR="$S/verificar.sh" \
  bash "$INST" fixture-balcao 2>&1); RC=$?
mostra() { printf '%s\n' "$SAIDA" | tail -n 8 | sed 's/^/    | /'; }

if [ "$RC" != 0 ]; then falha instalacao "rc=$RC (esperado 0)"; mostra
else ok instalacao; fi

# lista do kit: os mesmos 18, um por linha
if [ "$(grep -v '^#' "$REPO/kit_nuvem/tools_execucao.txt" 2>/dev/null | grep -v '^$' | LC_ALL=C sort)" != "$LISTA18" ]; then
  falha lista_do_kit "kit_nuvem/tools_execucao.txt não tem exatamente os 18 de execução"
else ok lista_do_kit; fi

# (a) + (d): em tools/ só os 18 do kit e os 2 do projeto; cada um dos 18 idêntico ao kit; nada de teste/sabotagem do kit
esperado=$(printf '%s\nmeu.test.js\nprazo_teste.js\n' "$LISTA18" | LC_ALL=C sort)
achado=$(cd "$P/tools" 2>/dev/null && find . -type f -printf '%P\n' | LC_ALL=C sort)
difere=$(printf '%s\n' "$LISTA18" | while IFS= read -r f; do cmp -s "$REPO/tools/$f" "$P/tools/$f" || { echo "$f"; break; }; done)
if [ "$achado" != "$esperado" ]; then
  falha so_a_lista "tools/ do clone ≠ 18 do kit + 2 do projeto: $(diff <(echo "$esperado") <(echo "$achado") | grep '^[<>]' | head -6 | tr '\n' ' ')"
elif [ -n "$difere" ]; then falha so_a_lista "tools/$difere difere do kit"
elif [ -n "$(cd "$P/tools" && find . -type f \( -name '*.test.*' -o -name 'sabotar*' \) ! -name meu.test.js -print -quit)" ]; then
  falha so_a_lista "há teste/sabotagem do kit em tools/"
else ok so_a_lista; fi

# (c) arquivos do projeto intactos e ainda versionados
if [ "$(cat "$P/tools/meu.test.js" "$P/tools/prazo_teste.js" 2>&1)" != "$(printf '// teste do projeto\n// do projeto, mesmo nome de um arquivo do kit fora da lista')" ]; then
  falha projeto_intacto "tools/meu.test.js ou tools/prazo_teste.js do projeto mudou ou sumiu"
elif [ "$(G ls-files -- tools | tr '\n' ' ')" != "tools/meu.test.js tools/prazo_teste.js " ]; then
  falha projeto_intacto "versionados em tools/: $(G ls-files -- tools | tr '\n' ' ')"
else ok projeto_intacto; fi

# (d) sobra antiga saiu (inclusive a subpasta que ficou vazia) e o git do projeto não vê nada do kit
sujo=$(G status --porcelain --untracked-files=all 2>&1)
if [ -e "$P/tools/balcao.test.js" ] || [ -e "$P/tools/porta/fixtures" ]; then
  falha sobra_antiga "sobra da instalação antiga ficou: $(cd "$P/tools" && ls -d balcao.test.js porta/fixtures 2>/dev/null | tr '\n' ' ')"
elif [ -n "$sujo" ]; then falha sobra_antiga "git status do projeto = '$(printf '%s' "$sujo" | head -3 | tr '\n' ' ')' (esperado limpo)"
else ok sobra_antiga; fi

# reinstalação: idempotente (nada a copiar, nada a apagar)
SAIDA=$(TRAVA_RAIZ_TESTE="$RI" KIT_SHA="$SHA_FALSO" KN_TESTE_VERSAO="$S/versao.sh" KN_TESTE_VERIFICAR="$S/verificar.sh" \
  bash "$INST" fixture-balcao 2>&1); RC=$?
achado2=$(cd "$P/tools" && find . -type f -printf '%P\n' | LC_ALL=C sort)
if [ "$RC" != 0 ]; then falha reinstalacao "rc=$RC"; mostra
elif [ "$achado2" != "$esperado" ]; then falha reinstalacao "tools/ mudou na 2ª instalação"
elif ! printf '%s\n' "$SAIDA" | grep -q "já confere com o kit"; then falha reinstalacao "2ª instalação recopiou: $(printf '%s\n' "$SAIDA" | grep 'balcão em' | head -1)"
else ok reinstalacao; fi

# (e) nome-pedaço: arquivo do kit fora da lista cujo nome é PEDAÇO de um nome da lista (tools/porta.mjs ⊂
#     porta/porta.mjs; tools/agent.mjs ⊂ porta/porta_agent.mjs) é sobra como outra qualquer: a lista compara o nome
#     inteiro. O passo 4 só apaga sobra que existe no kit, e o kit real não tem esses arquivos: o caso instala de uma
#     CÓPIA do kit (kit_nuvem/ + tools/) que os ganha; o clone (raiz falsa própria) tem a sobra antiga idêntica.
KP=$(mktemp -d "${TMPDIR:-/tmp}/t13_kitpedaco.XXXXXX") || exit 1; TMPS+=("$KP")
cp -R "$REPO/kit_nuvem" "$REPO/tools" "$KP/" || exit 1
echo "// do kit, fora da lista: nome é pedaço de porta/porta.mjs" > "$KP/tools/porta.mjs"
echo "// do kit, fora da lista: nome é pedaço de porta/porta_agent.mjs" > "$KP/tools/agent.mjs"
RP=$(mktemp -d "${T13_RAIZ_BASE:-/tmp}/t13_raiz.XXXXXX") || exit 1; TMPS+=("$RP"); chmod 0755 "$RP"
PP="$RP/home/user/fixture-balcao"
GP() { git -c safe.directory='*' -C "$PP" "$@"; }
mkdir -p "$PP/tools" && git init -q "$PP" && GP remote add origin "$URL_FIXTURE" || exit 1
echo "console.log('código do projeto')" > "$PP/a.js"
GP add a.js && GP -c user.name=t -c user.email=t@t commit -qm projeto || exit 1
for f in porta.mjs agent.mjs; do install -o root -g root -m 0644 "$KP/tools/$f" "$PP/tools/$f" || exit 1; done
SAIDA=$(TRAVA_RAIZ_TESTE="$RP" KIT_SHA="$SHA_FALSO" KN_TESTE_VERSAO="$S/versao.sh" KN_TESTE_VERIFICAR="$S/verificar.sh" \
  bash "$KP/kit_nuvem/instalar_nuvem.sh" fixture-balcao 2>&1); RC=$?
achado=$(cd "$PP/tools" 2>/dev/null && find . -type f -printf '%P\n' | LC_ALL=C sort)
if [ "$RC" != 0 ]; then falha nome_pedaco "rc=$RC (esperado 0)"; mostra
elif [ -e "$PP/tools/porta.mjs" ] || [ -e "$PP/tools/agent.mjs" ]; then
  falha nome_pedaco "sobra com nome-pedaço ficou no clone: $(cd "$PP/tools" && ls -d porta.mjs agent.mjs 2>/dev/null | tr '\n' ' ')"
elif [ "$achado" != "$LISTA18" ]; then
  falha nome_pedaco "tools/ do clone ≠ os 18: $(diff <(echo "$LISTA18") <(echo "$achado") | grep '^[<>]' | head -6 | tr '\n' ' ')"
else ok nome_pedaco; fi

# (b) o verificar_instalacao.sh de verdade (cenário completo do t5) aprova o tools/ que o instalador deixou
cenario
rm -rf "$R/home/user/fx/tools" && cp -a "$P/tools" "$R/home/user/fx/tools" || exit 1
roda
if [ "$RC" != 0 ]; then falha verificar_aprova "rc=$RC: $(printf '%s\n' "$SAIDA" | grep -i 'falhou\|bloqueio' | head -2 | tr '\n' ' ')"
elif [ ! -f "$OK_ARQ" ]; then falha verificar_aprova "sem instalacao.ok"
else ok verificar_aprova; fi

echo "t13_sem_testes: $PASSOU ok, $FALHOU falha(s)"
[ "$FALHOU" -eq 0 ]
