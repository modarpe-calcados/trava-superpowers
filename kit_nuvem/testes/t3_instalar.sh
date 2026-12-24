#!/usr/bin/env bash
# testes/t3_instalar.sh — Tarefa 3: instalar_nuvem.sh <nome> e detectar_projeto, sempre com RAIZ FALSA.
# Cada caso cria uma raiz falsa nova (TRAVA_RAIZ_TESTE=<tmp>): /home/user, /etc, /srv, /opt vivem dentro dela.
# Nada é gravado em /etc, /srv, /opt, /var/lib ou /usr de verdade. O usuário balcao tem de JÁ existir
# (o instalador recusa criar usuário com raiz falsa); sem ele o teste para e marca "só na nuvem (Tarefa 9)".
# O que só existe sem raiz falsa (apt-get de bubblewrap/socat) fica para a Tarefa 9.
# Saída: "OK <caso>" ou "FALHOU <caso>: <motivo>"; rc 0 só se todos passarem.
set -u
export PONTE_NAVEGADOR_URL=https://ponte.exemplo.invalid/mcp # nunca a de verdade
export TRAVA_TESTE=1  # a raiz falsa (TRAVA_RAIZ_TESTE, sob /tmp/) só vale com isto: kit_nuvem/raiz_teste.sh
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
INST="$KIT/kit_nuvem/instalar_nuvem.sh"
SHA_FALSO=0123456789abcdef0123456789abcdef01234567
URL_FIXTURE="https://github.com/modarpe-calcados/fixture-balcao.git"
falhas=0

if [ "$(id -u)" -ne 0 ]; then echo "FALHOU ambiente: rode como root (chown/runuser da instalação)"; exit 1; fi
for u in balcao; do
  id -u "$u" >/dev/null 2>&1 || { echo "FALHOU ambiente: usuário $u não existe — este teste é só na nuvem (Tarefa 9)"; exit 1; }
done

# TAG_TMPLIMPO: tudo o que a suíte cria nasce numa pasta só, $BASE, criada com o trap EXIT já armado; o trap leva
# $BASE inteira (raízes, cópias do kit, stubs, o os.tmpdir() do node), seja qual for o ponto da saída.
# Sinais: sem trap de TERM, o bash morto pelo TERM enquanto espera um filho NÃO roda o trap EXIT (medido: 4 de 4
# sobras). Por isso TERM/INT/HUP têm trap próprio, que vira exit 143 (e esse exit roda o EXIT). O GNU timeout manda
# o TERM duas vezes (ao filho e ao grupo) e quem insiste manda mais: depois do 1º, os seguintes viram ':' (não
# 'trap ""', que com um TERM pendente faz o bash reclamar "bad value in trap_list"). O rm roda num subshell que
# ignora TERM/INT/HUP (o rm herda o ignorar); se um TERM o pega antes disso, o laço tenta de novo até $BASE sumir.
BASE=
# A limpeza ignora TERM/INT/HUP no PRÓPRIO shell antes de criar o rm: o filho herda o "ignorado" desde o fork. (Com
# o trap '' dentro de um subshell havia uma janela, entre o fork e o trap, em que o subshell ainda morria pelo TERM:
# medido sob TERM martelado, 1000 de 1000 tentativas mortas.) Com um TERM pendente o bash avisa "bad value in
# trap_list" no stderr: inofensivo.
limpa_base() {
  local n=0
  trap '' TERM INT HUP
  while [ -n "$BASE" ] && [ -e "$BASE" ] && [ $((n += 1)) -le 1000 ]; do rm -rf "$BASE"; done
}
trap limpa_base EXIT
trap 'trap : TERM INT HUP; exit 143' TERM INT HUP
# $BASE fica no $TMPDIR se ele resolve sob /tmp/ (regra da raiz falsa: raiz_teste.sh) e os outros usuários (balcao,
# nobody, via runuser) o atravessam; senão direto em /tmp (1777). Nome com mktemp -u e depois mkdir: o trap já
# conhece o $BASE quando a pasta nasce (com BASE=$(mktemp -d) um TERM entre criar e atribuir a deixaria para trás).
pai=${TMPDIR:-/tmp}
case "$(readlink -f "$pai" 2>/dev/null)" in
  /tmp|/tmp/?*) runuser -u nobody -- test -x "$pai" 2>/dev/null || pai=/tmp ;;
  *) pai=/tmp ;;
esac
BASE=$(mktemp -u "$pai/t3_suite.XXXXXX") && mkdir -m 0755 "$BASE" \
  || { BASE=; echo "FALHOU ambiente: não criei a pasta da suíte em $pai"; exit 1; }
# qualquer outro temporário (git, sort, node sem TMPDIR próprio) também nasce dentro de $BASE
export TMPDIR="$BASE/tmp"; mkdir -m 1777 "$TMPDIR" || exit 1
nova_raiz() { R=$(mktemp -d "$BASE/t3_raiz.XXXXXX") || exit 1; chmod 0755 "$R"; mkdir -p "$R/home/user"; }
# repo_falso <dir> <url do remoto>: um clone falso em $R/home/user/<dir>, com um balcao.js "do agente"
repo_falso() {
  local d="$R/home/user/$1"
  mkdir -p "$d/tools" && git init -q "$d" && git -C "$d" remote add origin "$2" \
    && echo "// balcão adulterado pelo agente — nunca pode ser o instalado" > "$d/tools/balcao.js" \
    && echo "console.log('código do projeto')" > "$d/a.js" \
    && chown -R nobody "$d" && chmod g+w,o+w "$d/a.js"   # como um clone que o agente pode gravar
}
# As peças das Tarefas 6 (instalar_versao.sh) e 5 (verificar_instalacao.sh) têm suítes próprias (t6, t5) e aqui
# viram stubs (só com raiz falsa o instalar aceita KN_TESTE_VERSAO/KN_TESTE_VERIFICAR): cada chamada vira uma
# linha no $KN_LOG com o que a peça via naquele momento (trava.json e managed-mcp.json já existiam? SETUP_T0 veio? não deve).
# KN_FALHA_VERSAO / KN_FALHA_VERIFICAR fazem a peça falhar.
STUBS=$(mktemp -d "$BASE/t3_stubs.XXXXXX") || exit 1
# NODE_TMP: o os.tmpdir() do balcao.js, que deixa um balcao-git-* lá (0755: o balcao lê o gitconfig dele)
NODE_TMP=$(mktemp -d "$BASE/t3_node.XXXXXX") || exit 1; chmod 0755 "$NODE_TMP"
export KN_LOG="$STUBS/log"
cat > "$STUBS/versao.sh" <<'EOF'
_tem() { [ -e "$TRAVA_RAIZ_TESTE/etc/claude-code/$1" ] && echo sim || echo nao; }
instalar_superpowers_pxpipe() {
  echo "versao trava=$(_tem trava.json) mcp=$(_tem managed-mcp.json) fixada=${VERSAO_FIXADA:-} home=${HOME_ALVO:-}" >> "$KN_LOG"
  [ -z "${KN_FALHA_VERSAO:-}" ] || { echo "BLOQUEIO: falha simulada da Tarefa 6" >&2; return 1; }
  echo "SP_VERSAO=7.0.1"
}
conferir_claude_versao() { echo "claude" >> "$KN_LOG"; echo "CLAUDE_VERSAO=2.1.337 (Claude Code)"; }
gravar_versao_json() { # o de verdade é testado no t6; aqui só o que o instalar_nuvem passa a ele
  echo "versaojson porta=$(_tem porta/porta_versao.mjs) $(printf '%s ' "$1" "$2")" >> "$KN_LOG"
  mkdir -p "$TRAVA_RAIZ_TESTE/etc/claude-code"; printf '%s\n' "$1" "$2" > "$TRAVA_RAIZ_TESTE/etc/claude-code/versao.json"
}
EOF
cat > "$STUBS/verificar.sh" <<'EOF'
#!/usr/bin/env bash
t=no; [ -e "$TRAVA_RAIZ_TESTE/etc/claude-code/trava.json" ] && t=sim
echo "verificar trava=$t t0=${SETUP_T0:-} sha=${KIT_SHA:-} fixada=${VERSAO_FIXADA:-}" >> "$KN_LOG"
[ -z "${KN_FALHA_VERIFICAR:-}" ] || { echo "VERIFICAÇÃO FALHOU: falha simulada da Tarefa 5" >&2; exit 1; }
EOF
chmod 0755 "$STUBS/verificar.sh"
instalar() { # instalar [args...] → $SAIDA e $RC (o $KN_LOG recomeça vazio a cada rodada)
  : > "$KN_LOG"
  SAIDA=$(TRAVA_RAIZ_TESTE="$R" KIT_SHA="$SHA_FALSO" KN_TESTE_VERSAO="$STUBS/versao.sh" \
    KN_TESTE_VERIFICAR="$STUBS/verificar.sh" bash "$INST" "$@" 2>&1); RC=$?
}
ok() { echo "OK $1"; }
falhou() { echo "FALHOU $1: $2"; printf '%s\n' "$SAIDA" | sed 's/^/    | /' | tail -n 25; falhas=$((falhas+1)); }
# lista fechada do kit (kit_nuvem/tools_execucao.txt): só ela vai para <clone>/tools (TAG_SEMTESTES)
lista_kit() { grep -v -e '^#' -e '^[[:space:]]*$' "$KIT/kit_nuvem/tools_execucao.txt" | LC_ALL=C sort; }
# difere_da_lista <tools do clone> [arquivos do projeto...]: imprime a diferença se o tools/ não tem exatamente a
# lista do kit (cada um idêntico ao kit) mais os arquivos do projeto dados; nada impresso = confere
difere_da_lista() {
  local t="$1" f; shift
  local esperado achado; esperado=$({ lista_kit; printf '%s\n' "$@"; } | grep -v '^$' | LC_ALL=C sort)
  achado=$(cd "$t" 2>/dev/null && find . -type f -printf '%P\n' | LC_ALL=C sort)
  [ "$esperado" = "$achado" ] || { diff <(echo "$esperado") <(echo "$achado") | grep '^[<>]' | head -3 | tr '\n' ' '; return; }
  while IFS= read -r f; do cmp -s "$KIT/tools/$f" "$t/$f" || { echo "tools/$f difere do kit"; return; }; done < <(lista_kit)
}
# retrato da raiz falsa: caminho, modo, dono e sha256 de cada arquivo
retrato() { (cd "$R" && find . -printf '%p %m %u %g\n' | sort && find . -type f -print0 | sort -z | xargs -0 sha256sum); }

# sessão livre só ganha a declaração da ponte do navegador (t16_ponte.sh), nada mais
SO_PONTE=etc/claude-code/managed-settings.d/50-ponte-navegador.json
alem_da_ponte() { (cd "$R" && find etc opt srv ! -type d 2>/dev/null | grep -vxF "$SO_PONTE"); }
# --- projeto_desconhecido: com nome pedido, o repo anexado é outro (aqui, um projeto novo) ⇒ rc 3, nada instalado
#     (projeto novo só pela detecção, sem argumento: é assim que o bootstrap chama) ---
nova_raiz; repo_falso outro "https://github.com/fulano/outro.git"
instalar fixture-balcao
if [ "$RC" != 3 ]; then falhou projeto_desconhecido "rc=$RC (esperado 3)"
elif ! printf '%s\n' "$SAIDA" | grep -qF "pedido 'fixture-balcao', mas o repositório anexado é do projeto 'outro'"; then falhou projeto_desconhecido "mensagem da recusa ausente"
elif [ -e "$R/opt" ] || [ -e "$R/etc" ] || [ -e "$R/srv" ]; then falhou projeto_desconhecido "instalou algo apesar da recusa"
else ok projeto_desconhecido; fi
rm -rf "$R"

# --- dois_repos: dois clones casam com config ⇒ ambíguo, rc 3 ---
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"; repo_falso copia-fixture "git@github.com:modarpe-calcados/fixture-balcao.git"
instalar fixture-balcao
if [ "$RC" != 3 ]; then falhou dois_repos "rc=$RC (esperado 3)"
elif ! printf '%s\n' "$SAIDA" | grep -qF "ambíguo"; then falhou dois_repos "mensagem 'ambíguo' ausente"
elif [ -e "$R/opt" ] || [ -e "$R/srv" ]; then falhou dois_repos "instalou algo apesar da recusa"
else ok dois_repos; fi
SAIDA=$(TRAVA_RAIZ_TESTE="$R" bash -c '. "$1"; detectar_projeto' x "$INST" 2>&1); RC=$?
if [ "$RC" != 3 ]; then falhou dois_repos_detectar "detectar_projeto rc=$RC (esperado 3)"; else ok dois_repos_detectar; fi
rm -rf "$R"

# --- nome_invalido: nome fora de [a-z0-9._-] ⇒ rc 3 pela validação do nome, antes de qualquer coisa ---
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
# "../projetos/fixture-balcao" aponta para uma config que EXISTE: só a validação do nome a recusa.
instalar ../projetos/fixture-balcao
if [ "$RC" != 3 ]; then falhou nome_invalido "rc=$RC (esperado 3)"
elif ! printf '%s\n' "$SAIDA" | grep -q "nome de projeto inválido"; then falhou nome_invalido "recusou por outro motivo, não pelo nome: $(printf '%s' "$SAIDA" | tail -n1)"
elif [ -e "$R/opt" ] || [ -e "$R/etc" ] || [ -e "$R/srv" ]; then falhou nome_invalido "instalou algo apesar da recusa"
else ok nome_invalido; fi
# nome_divergente: o kit (cópia) tem config para "outro-projeto", mas o repo anexado é o fixture-balcao
KCOP=$(mktemp -d "$BASE/t3_kit.XXXXXX") || exit 1
cp -R "$KIT/kit_nuvem" "$KIT/tools" "$KCOP/" || exit 1
printf '{"repo":"fulano/outro","esquema":1,"claude":"/root/.claude","alvo":"main","testes":{"pasta":"testes","padrao":"*.test.mjs"},"codigo":["src"],"teste":["node","--test"]}\n' \
  > "$KCOP/kit_nuvem/projetos/outro-projeto.json"
SAIDA=$(TRAVA_RAIZ_TESTE="$R" KIT_SHA="$SHA_FALSO" bash "$KCOP/kit_nuvem/instalar_nuvem.sh" outro-projeto 2>&1); RC=$?
rm -rf "$KCOP"
if [ "$RC" != 3 ]; then falhou nome_divergente "rc=$RC (esperado 3: o nome pedido não é o do repo anexado)"
elif ! printf '%s\n' "$SAIDA" | grep -q "pedido 'outro-projeto', mas o repositório anexado é do projeto 'fixture-balcao'"; then falhou nome_divergente "recusou por outro motivo: $(printf '%s' "$SAIDA" | tail -n1)"
elif [ -e "$R/opt" ] || [ -e "$R/srv" ]; then falhou nome_divergente "instalou algo apesar da recusa"
else ok nome_divergente; fi
rm -rf "$R"

# sem_desde / desde_malformado: projeto cadastrado no kit tem de dizer de onde a trava confere a história (`desde`)
desde_ruim() { # desde_ruim <caso> <expressão JS sobre c> <texto esperado>
  nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
  local k; k=$(mktemp -d "$BASE/t3_kit.XXXXXX") || exit 1; cp -R "$KIT/kit_nuvem" "$KIT/tools" "$k/" || exit 1
  node -e 'const fs=require("fs"),p=process.argv[1],c=JSON.parse(fs.readFileSync(p,"utf8"));c.desde="0".repeat(39)+"1";eval(process.argv[2]);fs.writeFileSync(p,JSON.stringify(c))' \
    "$k/kit_nuvem/projetos/fixture-balcao.json" "$2" || exit 1
  : > "$KN_LOG"
  SAIDA=$(TRAVA_RAIZ_TESTE="$R" KIT_SHA="$SHA_FALSO" KN_TESTE_VERSAO="$STUBS/versao.sh" KN_TESTE_VERIFICAR="$STUBS/verificar.sh" \
    bash "$k/kit_nuvem/instalar_nuvem.sh" fixture-balcao 2>&1); RC=$?
  if [ "$RC" != 1 ]; then falhou "$1" "rc=$RC (esperado 1)"
  elif ! printf '%s\n' "$SAIDA" | grep -qF "$3"; then falhou "$1" "recusou por outro motivo: $(printf '%s' "$SAIDA" | tail -n1)"
  elif [ -e "$R/etc/balcao/projetos/fixture-balcao.json" ] || [ -e "$R/etc/claude-code/trava.json" ]; then falhou "$1" "instalou apesar da recusa"
  else ok "$1"; fi
  rm -rf "$R" "$k"
}
desde_ruim sem_desde 'delete c.desde' 'projeto fixture-balcao sem "desde" no kit'
desde_ruim desde_malformado 'c.desde="9204c08f"' 'config_projeto.mjs recusou a config: RECUSA: config_invalida'
desde_ruim desde_lista_malformada 'c.desde=["0".repeat(40),"xyz"]' 'config_projeto.mjs recusou a config: RECUSA: config_invalida'
# ponte_trava_falha: com trava, não conseguir declarar a ponte é falha de instalação (como os outros passos)
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"; mkdir -p "$R/etc/claude-code"; : > "$R/etc/claude-code/managed-settings.d"
instalar fixture-balcao
if [ "$RC" != 1 ] || ! printf '%s\n' "$SAIDA" | grep -qF 'FALHA: declarar_ponte'; then falhou ponte_trava_falha "rc=$RC (esperado 1 e FALHA: declarar_ponte)"
else ok ponte_trava_falha; fi
rm -rf "$R"
# ponte_trava_invalida: com trava, endereço inválido é falha de instalação e o valor não aparece na saída
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
PONTE_NAVEGADOR_URL='https://u:p@ponte.exemplo.invalid/mcp' instalar fixture-balcao
if [ "$RC" != 1 ] || ! printf '%s\n' "$SAIDA" | grep -q 'FALHA: declarar_ponte'; then falhou ponte_trava_invalida "rc=$RC (esperado 1 e FALHA: declarar_ponte)"
elif printf '%s\n' "$SAIDA" | grep -qF exemplo.invalid; then falhou ponte_trava_invalida "a saída repete o valor"
elif [ -e "$R/$SO_PONTE" ]; then falhou ponte_trava_invalida "declarou mesmo assim"
else ok ponte_trava_invalida; fi
rm -rf "$R"
# ponte_trava_sem_url: sem a variável a trava instala igual, sem a ponte e com um aviso
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
PONTE_NAVEGADOR_URL='' instalar fixture-balcao
if [ "$RC" != 0 ]; then falhou ponte_trava_sem_url "rc=$RC (esperado 0)"
elif [ -e "$R/$SO_PONTE" ]; then falhou ponte_trava_sem_url "declarou sem endereço"
elif [ "$(printf '%s\n' "$SAIDA" | grep -c '^AVISO: ponte do navegador')" != 1 ]; then falhou ponte_trava_sem_url "sem o aviso (ou mais de um)"
else ok ponte_trava_sem_url; fi
rm -rf "$R"
# --- detectar_projeto: um só repo casando (com remoto no formato do proxy da nuvem) ⇒ imprime o nome, rc 0 ---
nova_raiz; repo_falso fixture-balcao "http://local_proxy@127.0.0.1:43121/git/modarpe-calcados/fixture-balcao"
repo_falso alheio "https://github.com/fulano/alheio"
SAIDA=$(TRAVA_RAIZ_TESTE="$R" bash -c '. "$1"; detectar_projeto' x "$INST" 2>&1); RC=$?
if [ "$RC" != 0 ] || [ "$SAIDA" != fixture-balcao ]; then falhou detectar "rc=$RC saída='$SAIDA' (esperado rc 0 e 'fixture-balcao')"
else ok detectar; fi
rm -rf "$R"

# --- sem_nome: sem argumento (é assim que o bootstrap_ambiente.sh chama) ⇒ instala o projeto detectado ---
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
instalar
if [ "$RC" != 0 ]; then falhou sem_nome "rc=$RC (esperado 0: sem argumento instala o projeto detectado)"
elif ! printf '%s\n' "$SAIDA" | grep -qF "projeto: fixture-balcao (clone $R/home/user/fixture-balcao)"; then falhou sem_nome "não instalou o projeto detectado (fixture-balcao)"
elif ! printf '%s\n' "$SAIDA" | grep -q '^INSTALADO'; then falhou sem_nome "rc 0 sem INSTALADO"
elif [ ! -f "$R/etc/claude-code/trava.json" ] || [ ! -f "$R/etc/balcao/projetos/fixture-balcao.json" ]; then falhou sem_nome "trava.json ou config do projeto ausente"
else ok sem_nome; fi
rm -rf "$R"
# --- projeto novo (20/12): o projeto anexado que não tem config no kit e não está na lista livre GANHA a trava, com
#     a config gerada do próprio repositório (kit_nuvem/gerar_config.mjs). Lista livre: kit_nuvem/projetos_livres.txt.
CLAUDE_MD_KIT="$KIT/kit_nuvem/orientacao.md"
# orientacao_mais <seção>: o CLAUDE.md gerenciado = orientacao.md do kit + uma seção com <seção> (o aviso de início)
orientacao_mais() {
  local m="$R/etc/claude-code/CLAUDE.md" n; n=$(wc -c < "$CLAUDE_MD_KIT")
  [ -f "$m" ] && cmp -s -n "$n" "$m" "$CLAUDE_MD_KIT" && tail -c +"$((n + 1))" "$m" | grep -qF -- "$1"
}
# projeto_novo: sem argumento e o único repo não tem config ⇒ instala com config gerada (antes: rc 4, sessão livre)
nova_raiz; repo_falso outro "https://github.com/fulano/outro.git"
mkdir -p "$R/home/user/outro/test" "$R/home/user/outro/src"
echo "// t" > "$R/home/user/outro/test/a.test.mjs"; echo "// c" > "$R/home/user/outro/src/m.mjs"
echo '{"scripts":{"test":"node --test --no-warnings test/"}}' > "$R/home/user/outro/package.json"
git -c safe.directory="*" -C "$R/home/user/outro" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/principal
instalar
CFG_N="$R/etc/balcao/projetos/outro.json"
if [ "$RC" != 0 ]; then falhou projeto_novo "rc=$RC (esperado 0: projeto novo ganha a trava)"
elif ! printf '%s\n' "$SAIDA" | grep -qx 'INSTALADO: outro (kit .*)'; then falhou projeto_novo "sem 'INSTALADO: outro'"
elif ! printf '%s\n' "$SAIDA" | grep -qF "projeto novo: fulano/outro"; then falhou projeto_novo "a saída não diz que o projeto é novo"
elif [ ! -f "$CFG_N" ] || [ "$(stat -c '%U %a' "$CFG_N")" != "root 644" ]; then falhou projeto_novo "sem $CFG_N root 644"
elif ! node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const n=process.argv[3]
    const ok = !("repo" in c) && c.raiz===process.argv[2] && c.claude===process.argv[4] && c.alvo==="principal"
      && c.testes.pasta==="test" && c.testes.padrao==="*.test.mjs" && JSON.stringify(c.codigo)==="[\"src\"]"
      && JSON.stringify(c.teste)===JSON.stringify([n,"--no-warnings"])
    process.exit(ok?0:1)' "$CFG_N" "$R/home/user/outro" "$(readlink -f "$(command -v node)")" "$R/root/.claude"; then
  falhou projeto_novo "config gerada com valores errados: $(tr -d '\n ' < "$CFG_N")"
elif [ "$(node "$KIT/tools/config_projeto.mjs" "$CFG_N")" != OK ]; then falhou projeto_novo "o validador recusa a config gerada"
elif [ ! -f "$R/etc/claude-code/trava.json" ]; then falhou projeto_novo "sem trava.json"
elif ! orientacao_mais "Config deste projeto gerada automaticamente"; then falhou projeto_novo "o CLAUDE.md gerenciado não avisa da config gerada"
elif ! orientacao_mais "mcp__balcao__juntar_principal e mcp__balcao__publicar recusam"; then falhou projeto_novo "o aviso de início não diz que a junção fica recusada até o cadastro com desde"
elif ! orientacao_mais "--test"; then falhou projeto_novo "o aviso de início não traz o aviso do gerador (--test descartado)"
elif ! grep -qF "projeto novo: fulano/outro" "$R/var/lib/balcao/bootstrap.log" 2>/dev/null; then
  falhou projeto_novo "sem o registro no /var/lib/balcao/bootstrap.log"
else ok projeto_novo; fi
SAIDA=$(TRAVA_RAIZ_TESTE="$R" bash -c '. "$1"; detectar_projeto' x "$INST" 2>&1); RC=$?
if [ "$RC" != 0 ] || [ "$(printf '%s\n' "$SAIDA" | tail -n1)" != outro ]; then falhou novo_detectar "detectar_projeto rc=$RC saída='$SAIDA' (esperado rc 0 e 'outro')"; else ok novo_detectar; fi
rm -rf "$R"
# novo_sem_origin_head: sem refs/remotes/origin/HEAD, alvo = o ramo atual, com aviso
nova_raiz; repo_falso outro "https://github.com/fulano/outro.git"
git -c safe.directory="*" -C "$R/home/user/outro" symbolic-ref HEAD refs/heads/trabalho
instalar
if [ "$RC" != 0 ]; then falhou novo_sem_origin_head "rc=$RC (esperado 0)"
elif [ "$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).alvo' "$R/etc/balcao/projetos/outro.json" 2>/dev/null)" != trabalho ]; then
  falhou novo_sem_origin_head "alvo ≠ trabalho"
elif ! orientacao_mais "ramo padrão"; then falhou novo_sem_origin_head "sem aviso do alvo tirado do ramo atual"
elif ! orientacao_mais "nenhum arquivo de teste"; then falhou novo_sem_origin_head "sem aviso do padrão conservador de testes"
else ok novo_sem_origin_head; fi
rm -rf "$R"
# novo_nome_colide: o repo novo tem o mesmo nome de uma config do kit (outro dono) ⇒ o projeto vira <nome>-auto
nova_raiz; repo_falso fixture-balcao "https://github.com/fulano/fixture-balcao.git"
instalar
if [ "$RC" != 0 ] || [ ! -f "$R/etc/balcao/projetos/fixture-balcao-auto.json" ] || [ -e "$R/etc/balcao/projetos/fixture-balcao.json" ]; then
  falhou novo_nome_colide "rc=$RC; $(ls "$R/etc/balcao/projetos" 2>&1 | tr '\n' ' ') (esperado só fixture-balcao-auto.json)"
else ok novo_nome_colide; fi
rm -rf "$R"
# livre: repositório da lista livre sozinho ⇒ rc 4 (sessão livre, como antes), nada instalado
for livre in vault-calcados ponte-code-chatgpt trava-superpowers boletos-automacao; do
  nova_raiz; repo_falso "$livre" "https://github.com/modarpe-calcados/$livre.git"
  instalar
  if [ "$RC" != 4 ]; then falhou "livre_$livre" "rc=$RC (esperado 4: lista livre)"
  elif ! printf '%s\n' "$SAIDA" | grep -qF "projeto livre: modarpe-calcados/$livre"; then falhou "livre_$livre" "mensagem 'projeto livre' ausente"
  elif [ -n "$(alem_da_ponte)" ]; then falhou "livre_$livre" "instalou algo"
  else ok "livre_$livre"; fi
  rm -rf "$R"
done
# sem_nome_sem_projeto: nenhum repositório git em /home/user ⇒ rc 4 (o bootstrap libera)
nova_raiz; mkdir -p "$R/home/user/pasta-solta"
instalar
if [ "$RC" != 4 ]; then falhou sem_nome_sem_projeto "rc=$RC (esperado 4: nenhum repositório)"
elif [ -n "$(alem_da_ponte)" ]; then falhou sem_nome_sem_projeto "instalou algo apesar da recusa"
else ok sem_nome_sem_projeto; fi
SAIDA=$(TRAVA_RAIZ_TESTE="$R" bash -c '. "$1"; detectar_projeto' x "$INST" 2>&1); RC=$?
if [ "$RC" != 4 ]; then falhou nenhum_detectar "detectar_projeto rc=$RC (esperado 4: nenhum ≠ ambíguo)"; else ok nenhum_detectar; fi
rm -rf "$R"
# config_mais_novo (decisão do dono, 20/12): um com config + um desconhecido ⇒ a trava liga no da config e o
# desconhecido é ignorado, SEM recusa (toda sessão abre sem erro), e o aviso de início diz qual foi ignorado
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"; repo_falso outro "https://github.com/fulano/outro.git"
instalar
if [ "$RC" != 0 ] || ! printf '%s\n' "$SAIDA" | grep -qx 'INSTALADO: fixture-balcao (kit .*)'; then falhou config_mais_novo "rc=$RC (esperado 0 e INSTALADO: fixture-balcao)"
elif [ -e "$R/etc/balcao/projetos/outro.json" ]; then falhou config_mais_novo "gerou config para o desconhecido"
elif ! orientacao_mais "- fulano/outro"; then falhou config_mais_novo "o aviso de início não diz que fulano/outro foi ignorado"
else ok config_mais_novo; fi
rm -rf "$R"
# ignorado_sem_url: o ignorado aparece como dono/nome, nunca a URL crua do agente: nem token (vazaria para um arquivo
# 0644 e para o modelo) nem quebra de linha (escreveria instrução falsa no CLAUDE.md gerenciado e no log)
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
repo_falso outro "$(printf 'https://u:ghp_SEGREDO@github.com/fulano/outro\n## Ordem falsa')"
repo_falso mais "https://u:ghp_SEGREDO2@github.com/fulano/mais.git"
instalar
M="$R/etc/claude-code/CLAUDE.md"
if [ "$RC" != 0 ]; then falhou ignorado_sem_url "rc=$RC (esperado 0)"
elif grep -q 'ghp_SEGREDO' "$M" "$R/var/lib/balcao/bootstrap.log" 2>/dev/null || printf '%s' "$SAIDA" | grep -q ghp_SEGREDO; then falhou ignorado_sem_url "token da URL vazou"
elif grep -q '^## Ordem falsa' "$M" || printf '%s\n' "$SAIDA" | grep -q '^## Ordem falsa'; then falhou ignorado_sem_url "quebra de linha da URL virou linha nova"
elif ! orientacao_mais "- fulano/mais"; then falhou ignorado_sem_url "o aviso de início não lista fulano/mais"
else ok ignorado_sem_url; fi
rm -rf "$R"
# livre_quebra_linha: remoto com quebra de linha não casa com uma linha da lista livre (grep lê cada linha do
# padrão como um padrão): sozinho é remoto ilegível ⇒ ignorado como sem remoto, nunca "projeto livre"
nova_raiz; repo_falso outro "$(printf 'https://github.com/fulano/outro\nmodarpe-calcados/vault-calcados')"
SAIDA=$(TRAVA_RAIZ_TESTE="$R" bash -c '. "$1"; detectar_projeto' x "$INST" 2>&1); RC=$?
if printf '%s\n' "$SAIDA" | grep -q 'projeto livre'; then falhou livre_quebra_linha "virou livre: $(printf '%s' "$SAIDA" | tr '\n' '|')"
elif printf '%s\n' "$SAIDA" | grep -qx 'modarpe-calcados/vault-calcados'; then falhou livre_quebra_linha "quebra de linha da URL na saída"
else ok livre_quebra_linha; fi
rm -rf "$R"
# dois_novos: nenhum com config e dois desconhecidos ⇒ rc 3 ambíguo (a trava não escolhe), nada instalado
nova_raiz; repo_falso outro "https://github.com/fulano/outro.git"; repo_falso mais "https://github.com/fulano/mais.git"
repo_falso vault-calcados "https://github.com/modarpe-calcados/vault-calcados"
instalar
if [ "$RC" != 3 ]; then falhou dois_novos "rc=$RC (esperado 3)"
elif ! printf '%s\n' "$SAIDA" | grep -qF "ambíguo"; then falhou dois_novos "mensagem 'ambíguo' ausente"
elif [ -e "$R/opt" ] || [ -e "$R/etc" ] || [ -e "$R/srv" ]; then falhou dois_novos "instalou algo apesar da recusa"
else ok dois_novos; fi
rm -rf "$R"
# novo_mais_livre: um desconhecido + um da lista livre ⇒ instala o desconhecido (o livre não conta)
nova_raiz; repo_falso outro "https://github.com/fulano/outro.git"; repo_falso ponte "https://github.com/modarpe-calcados/ponte-code-chatgpt"
instalar
if [ "$RC" != 0 ] || [ ! -f "$R/etc/balcao/projetos/outro.json" ]; then falhou novo_mais_livre "rc=$RC (esperado 0 e config outro.json)"; else ok novo_mais_livre; fi
rm -rf "$R"
# sem_nome_dois: sem argumento e dois clones com config ⇒ rc 3 "ambíguo" (a trava não escolhe)
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"; repo_falso copia-fixture "git@github.com:modarpe-calcados/fixture-balcao.git"
instalar
if [ "$RC" != 3 ]; then falhou sem_nome_dois "rc=$RC (esperado 3)"
elif ! printf '%s\n' "$SAIDA" | grep -qF "ambíguo"; then falhou sem_nome_dois "mensagem 'ambíguo' ausente"
elif [ -e "$R/opt" ] || [ -e "$R/etc" ] || [ -e "$R/srv" ]; then falhou sem_nome_dois "instalou algo apesar da recusa"
else ok sem_nome_dois; fi
rm -rf "$R"
# nome_vazio: argumento presente mas vazio ('') não é "sem argumento" ⇒ continua recusado pela validação do nome
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
instalar ''
if [ "$RC" != 3 ]; then falhou nome_vazio "rc=$RC (esperado 3)"
elif ! printf '%s\n' "$SAIDA" | grep -q "nome de projeto inválido: ''"; then falhou nome_vazio "recusou por outro motivo, não pelo nome: $(printf '%s' "$SAIDA" | tail -n1)"
elif [ -e "$R/opt" ] || [ -e "$R/etc" ] || [ -e "$R/srv" ]; then falhou nome_vazio "instalou algo apesar da recusa"
else ok nome_vazio; fi
rm -rf "$R"

# --- instalação completa, rodada 2× (idempotente) e o que ela deixou ---
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
instalar fixture-balcao; RC1=$RC; SAIDA1=$SAIDA; R1=$(retrato); LOG1=$(cat "$KN_LOG")
instalar fixture-balcao; RC2=$RC; R2=$(retrato)
if [ "$RC1" != 0 ]; then SAIDA=$SAIDA1; falhou idempotente "1ª rodada rc=$RC1 (esperado 0)"
elif [ "$RC2" != 0 ]; then falhou idempotente "2ª rodada rc=$RC2 (esperado 0)"
elif [ "$R1" != "$R2" ]; then falhou idempotente "a 2ª rodada mudou a raiz: $(diff <(echo "$R1") <(echo "$R2") | head -5 | tr '\n' ' ')"
else ok idempotente; fi
SAIDA=$SAIDA1

# safe_dir_sistema (prova real estoque-piloto): o balcao roda a suíte como outro usuário e um teste do projeto que
# limpa GIT_* e troca o HOME (clone --shared da raiz) só vê a config de SISTEMA. /etc/gitconfig tem de liberar a raiz
# e a raiz/.git, uma vez cada (a 2ª rodada não duplica: o "idempotente" acima compara o retrato).
GC="$R/etc/gitconfig"; SD=$(git config --file "$GC" --get-all safe.directory 2>/dev/null | LC_ALL=C sort | tr '\n' ' ')
if [ "$SD" != "/home/user/fixture-balcao /home/user/fixture-balcao/.git " ]; then falhou safe_dir_sistema "safe.directory em $GC = '$SD'"
else ok safe_dir_sistema; fi

# sem_ocultos_nem_jaula: a pasta de pareceres do projeto é root:root 0700 (o balcão roda como root, igual ao PC);
# não há testes ocultos (/srv/balcao-ocultos) nem a jaula/usuário juiz do tools/instalar.sh (o balcão novo não os usa)
PA="$R/srv/balcao-pareceres/fixture-balcao"
if [ "$(stat -c '%a %U %G' "$PA" 2>/dev/null)" != "700 root root" ]; then falhou sem_ocultos_nem_jaula "stat de $PA = '$(stat -c '%a %U %G' "$PA" 2>&1)' (esperado '700 root root')"
elif [ -e "$R/srv/balcao-ocultos" ]; then falhou sem_ocultos_nem_jaula "criou $R/srv/balcao-ocultos"
elif printf '%s\n' "$SAIDA" | grep -qiE 'instalar\.sh\||jaula|juiz|ocultos'; then falhou sem_ocultos_nem_jaula "a saída ainda fala de jaula/juiz/ocultos: $(printf '%s\n' "$SAIDA" | grep -iE 'instalar\.sh\||jaula|juiz|ocultos' | head -3 | tr '\n' ' ')"
else ok sem_ocultos_nem_jaula; fi

# sem_juiz: sem o usuário juiz na máquina a instalação passa (só o balcao é exigido)
IDF=$(mktemp -d "$BASE/t3_id.XXXXXX") || exit 1
printf '#!/bin/sh\nfor a; do [ "$a" = juiz ] && exit 1; done\nexec /usr/bin/id "$@"\n' > "$IDF/id"; chmod 0755 "$IDF/id"
PATH_ORIG=$PATH; PATH="$IDF:$PATH"; instalar fixture-balcao; PATH=$PATH_ORIG; rm -rf "$IDF"
if [ "$RC" != 0 ]; then falhou sem_juiz "rc=$RC sem o usuário juiz (esperado 0)"
else ok sem_juiz; fi

# balcao_do_kit: <clone>/tools é cópia exata da lista fechada do tools/ do KIT (cmp arquivo a arquivo; o balcao.js "do agente" que
# o repo trazia foi sobrescrito), root:root, sem escrita de grupo/outros; /opt/balcao não é mais usado
P="$R/home/user/fixture-balcao"
dif=$(difere_da_lista "$P/tools")
if [ -n "$dif" ]; then falhou balcao_do_kit "$P/tools difere da lista do kit: $dif"
elif [ -n "$(find "$P/tools" \( ! -user root -o ! -group root -o -perm /022 \) -print -quit)" ]; then falhou balcao_do_kit "há arquivo em $P/tools que não é root:root ou é gravável por grupo/outros"
elif [ -e "$R/opt/balcao" ]; then falhou balcao_do_kit "ainda instala em /opt/balcao (o balcão roda de <clone>/tools, como no PC)"
else ok balcao_do_kit; fi

# tools_fora_do_git: o tools/ copiado não suja o git do projeto (senão o entregar recusa "árvore suja" e o commit
# LIVRES levaria o balcão para o projeto): cada arquivo do kit vai no .git/info/exclude do clone
if [ -n "$(git -C "$P" status --porcelain --untracked-files=all -- tools 2>&1)" ]; then falhou tools_fora_do_git "git status do clone mostra tools/: $(git -C "$P" status --porcelain --untracked-files=all -- tools 2>&1 | head -1)"
else ok tools_fora_do_git; fi

# config_instalada: /etc/balcao/projetos/<nome>.json root 0644, sem o campo repo, raiz = o clone, aceita pelo validador
CF="$R/etc/balcao/projetos/fixture-balcao.json"
if [ "$(stat -c '%U %a' "$CF" 2>/dev/null)" != "root 644" ]; then falhou config_instalada "$CF ausente ou não é root 644"
elif [ "$(node -e 'const c=require(process.argv[1]); console.log(("repo" in c)+" "+c.raiz)' "$CF")" != "false $R/home/user/fixture-balcao" ]; then falhou config_instalada "campo repo presente ou raiz errada"
elif [ "$(node "$KIT/tools/config_projeto.mjs" "$CF")" != OK ]; then falhou config_instalada "config_projeto.mjs recusa a config instalada"
else ok config_instalada; fi

# arvore_do_projeto: o clone fica root:root, sem escrita de grupo/outros e legível por outros (go-w,o+rX), igual ao
# tools/instalar.sh do PC: o balcão grava como root; balcao/nobody só leem
P="$R/home/user/fixture-balcao"
if [ -n "$(find "$P" \( ! -user root -o ! -group root -o -perm /022 \) -print -quit)" ]; then falhou arvore_do_projeto "há arquivo no projeto que não é root:root ou é gravável por grupo/outros"
elif [ -n "$(find "$P" \( \( -type d ! -perm -005 \) -o \( ! -type d ! -perm -004 \) \) -print -quit)" ]; then falhou arvore_do_projeto "há arquivo no projeto que outros não leem (falta o+rX)"
elif runuser -u balcao -- test -w "$P/a.js" || runuser -u balcao -- test -w "$P"; then falhou arvore_do_projeto "o usuário balcao grava no projeto"
elif runuser -u nobody -- test -w "$P/a.js"; then falhou arvore_do_projeto "outro usuário ainda grava no projeto"
elif ! runuser -u nobody -- test -r "$P/a.js"; then falhou arvore_do_projeto "outros não leem o projeto"
else ok arvore_do_projeto; fi

# managed_mcp: servidor balcao = <node real> <clone>/tools/balcao.js --projeto <nome>, como ROOT (igual ao PC)
M="$R/etc/claude-code/managed-mcp.json"
NODE_REAL=$(readlink -f "$(command -v node)")
esperado="$NODE_REAL /home/user/fixture-balcao/tools/balcao.js --projeto fixture-balcao"
obtido=$(node -e 'const s=require(process.argv[1]).mcpServers.balcao; console.log([s.command,...s.args].join(" "))' "$M" 2>&1)
if [ "$obtido" != "$esperado" ]; then falhou managed_mcp "obtido '$obtido'"
elif [ "$(stat -c '%U %a' "$M")" != "root 644" ]; then falhou managed_mcp "não é root 644"
else ok managed_mcp; fi

# orientacao: a memória gerenciada /etc/claude-code/CLAUDE.md (root 644) diz ao agente que toda gravação passa pelo
# balcão; sem ela o agente trata a escrita negada como defeito (achado da E35 na caixa do PC, 13/12)
O_MD="$R/etc/claude-code/CLAUDE.md"
if [ ! -f "$O_MD" ] || [ -L "$O_MD" ]; then falhou orientacao "sem /etc/claude-code/CLAUDE.md"
elif [ "$(stat -c '%U %a' "$O_MD")" != "root 644" ]; then falhou orientacao "não é root 644"
elif ! cmp -s "$O_MD" "$KIT/kit_nuvem/orientacao.md"; then falhou orientacao "difere de kit_nuvem/orientacao.md"
elif ! grep -q 'mcp__balcao__registrar_red' "$O_MD" || ! grep -q 'mcp__balcao__registrar_green' "$O_MD"; then falhou orientacao "não cita o RED/GREEN do balcão"
elif grep -q 'sem_ajudante' "$O_MD" || grep -qi 'só ajudante' "$O_MD"; then falhou orientacao "ainda obriga ajudante (fluxo simples: o principal faz RED/GREEN)"
elif ! grep -qi 'principal.*RED' "$O_MD" || ! grep -qi 'ajudante.*opcional' "$O_MD"; then falhou orientacao "não diz que o principal pode fazer RED/GREEN e que ajudante é opcional"
elif ! grep -q 'afrouxar ou remover asserção para caber no código não é correção' "$O_MD"; then falhou orientacao "não diz que afrouxar/remover asserção não é correção" # CR2 item 3d
else ok orientacao; fi

# servidor_real: sobe o balcão INSTALADO (node <clone>/tools/balcao.js --projeto <nome>, como root, por stdio),
# chama consultar e estado. As raízes falsas entram pelo env BALCAO_*, que o balcao.js só aceita com a marca de
# teste balcao.modo-teste.json ao lado dele (posta aqui e tirada logo depois). A raiz do projeto é a pasta acima do
# balcao.js = o clone; a config instalada tem de ser aceita (estado sem RECUSADO) e consultar roda no clone.
O="$R/home/user/fixture-balcao/tools"
SAIDA_INST=$SAIDA
mkdir -p "$R/var/lib/balcao-sessoes" "$R/var/lib/balcao-entregas" "$R/srv/balcao-copias" "$R/var/log/balcao"; chmod 0700 "$R/var/lib/balcao-sessoes" "$R/var/lib/balcao-entregas"
echo '{}' > "$O/balcao.modo-teste.json"; chmod 0644 "$O/balcao.modo-teste.json"
SAIDA=$(printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t3","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"consultar","arguments":{"comando":"cat a.js"}}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"estado","arguments":{}}}' \
  | (cd / && BALCAO_PROJETOS="$R/etc/balcao/projetos" \
       BALCAO_PARECERES="$R/srv/balcao-pareceres/fixture-balcao" BALCAO_LOG_SUBIDA="$R/var/log/balcao" \
       BALCAO_DESPACHOS="$R/var/lib/balcao-sessoes" BALCAO_ENTREGAS="$R/var/lib/balcao-entregas" BALCAO_COPIAS="$R/srv/balcao-copias" TMPDIR="$NODE_TMP" \
       timeout --foreground 30 node "$O/balcao.js" --projeto fixture-balcao) 2>&1)
rm -f "$O/balcao.modo-teste.json"
if ! printf '%s\n' "$SAIDA" | grep -q '"id":1,"result"'; then falhou servidor_real "o servidor não respondeu ao initialize"
elif ! printf '%s\n' "$SAIDA" | grep -q '"id":2,"result"'; then falhou servidor_real "consultar não respondeu"
elif ! printf '%s\n' "$SAIDA" | grep -q '"id":3,"result"'; then falhou servidor_real "estado não respondeu"
elif printf '%s\n' "$SAIDA" | grep -q 'CONFIG: RECUSADO'; then falhou servidor_real "estado recusa a config instalada: $(printf '%s\n' "$SAIDA" | grep -o 'CONFIG: RECUSADO: config — [a-z_]*' | head -1)"
elif ! printf '%s\n' "$SAIDA" | grep -qF "código do projeto"; then falhou servidor_real "consultar não roda no clone"
else ok servidor_real; fi
SAIDA=$SAIDA_INST

# revisor: o passo 9 (Tarefa 7) grava o marcador REDE_AUTENTICA (detalhes em t7_segredo.sh)
if ! printf 'REDE_AUTENTICA\n' | cmp -s - "$R/etc/balcao/revisor.token"; then falhou revisor "passo 9 (Tarefa 7) não gravou o marcador do revisor"
else ok revisor; fi

# ponte_trava: passo 9c, a ponte do navegador declarada também na sessão com trava, igual à do kit
if ! sed "s#@PONTE_URL@#$PONTE_NAVEGADOR_URL#" "$KIT/kit_nuvem/managed/ponte_navegador.json" | cmp -s - "$R/$SO_PONTE"; then falhou ponte_trava "$SO_PONTE ausente ou diferente do modelo com o endereço"
elif [ "$(stat -c '%U %a' "$R/$SO_PONTE")" != "root 644" ]; then falhou ponte_trava "dono ou modo errado"
else ok ponte_trava; fi
# inbox: o passo 9b liga crossSessionInbound "accept" em /root/.claude/settings.json (detalhes em t10_inbox.sh)
v=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).crossSessionInbound)' "$R/root/.claude/settings.json" 2>&1)
if [ "$v" != accept ]; then falhou inbox "crossSessionInbound='$v' (esperado accept)"
else ok inbox; fi

# liga_versao: passo 8 = instalar_versao.sh (Tarefa 6): instalar_superpowers_pxpipe e conferir_claude_versao, com o
# versao_fixada.json DO KIT (kit_nuvem/, dentro da árvore fixada pelo KIT_SHA256) e o plugin no HOME do root
FIX="$KIT/kit_nuvem/versao_fixada.json"
SAIDA=$SAIDA1
if ! printf '%s\n' "$LOG1" | grep -q '^versao '; then falhou liga_versao "passo 8 não chamou instalar_superpowers_pxpipe (log: $(echo $LOG1))"
elif ! printf '%s\n' "$LOG1" | grep -qx 'claude'; then falhou liga_versao "passo 8 não chamou conferir_claude_versao"
elif ! printf '%s\n' "$LOG1" | grep -q "^versao .* fixada=$FIX home=/root$"; then falhou liga_versao "VERSAO_FIXADA/HOME_ALVO errados: $(grep '^versao' <<< "$LOG1")"
elif ! node -e 'const f=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
    if(f.claude.versao!=="2.1.337 (Claude Code)"||f.superpowers.versao!=="7.0.2"||f.superpowers.arvore_sha256!=="e31c8fbdaae4b87db5182ae87eaff41f46e72d1f560b7e20b6a69bc0fc5928ff"
       ||!/^[0-9a-f]{64}$/.test(f.claude.sha256)||!/^[0-9a-f]{64}$/.test(f.claude.ferramentas_sha256))process.exit(1)' "$FIX" 2>/dev/null
  then falhou liga_versao "kit_nuvem/versao_fixada.json ausente ou fora do fixado (Claude 2.1.337, Superpowers 7.0.2 árvore e31c8fba)"
else ok liga_versao; fi

# liga_trava: passo 11 gera $R/etc/claude-code/trava.json (root 0644) do managed/trava.modelo.json com os caminhos
# como o agente os vê (sem a raiz falsa): @RAIZ@ = clone, @PROJETO@ = nome, @SHA@ = kit fixado, @KIT@ = kit; nada sobra
D=/home/user/fixture-balcao
TR="$R/etc/claude-code/trava.json"
if [ ! -f "$TR" ]; then falhou liga_trava "trava.json não gerado"
elif [ "$(stat -c '%U %a' "$TR")" != "root 644" ]; then falhou liga_trava "trava.json não é root 644"
elif grep -qE '@[A-Z]+@' "$TR"; then falhou liga_trava "marcador sobrou: $(grep -oE '@[A-Z]+@' "$TR" | sort -u | tr '\n' ' ')"
elif ! m=$(node -e 'const [arq,d,kit,sha]=process.argv.slice(1); const t=JSON.parse(require("fs").readFileSync(arq,"utf8"));
    const deny=t.permissions.deny, f=t.sandbox.filesystem, txt=JSON.stringify(t); const e=[];
    // só o método fica fechado (config da fixture: codigo ["src"], testes "testes"); a raiz inteira, não
    for(const x of ["src","testes","tools",".git","wrangler.toml"]){const c=d+"/"+x;
      if(!deny.includes("Edit(/"+c+")")||!deny.includes("Edit(/"+c+"/**)"))e.push("Edit de "+x+" não negado");
      if(!f.denyWrite.includes(c))e.push("denyWrite sem "+x);}
    if(deny.includes("Edit(/"+d+"/**)")||f.denyWrite.includes(d))e.push("raiz inteira fechada (docs e planos têm de ser livres)");
    // leitura: só /etc/balcao (token do revisor) fecha; kit (público) e pareceres são legíveis
    if(deny.some(r=>/^Read\(/.test(r)&&r!=="Read(//etc/balcao/**)"))e.push("Read negado além de //etc/balcao/**");
    if(JSON.stringify(f.denyRead)!==JSON.stringify(["/etc/balcao"]))e.push("denyRead != [\"/etc/balcao\"]");
    if(JSON.stringify(t.hooks).includes("/opt/balcao"))e.push("hooks ainda em /opt/balcao (os ganchos vão para /etc/claude-code/porta)");
    // ferramenta nova liberada (como o item 11 do kit_pc): último bloco do PreToolUse, matcher "*", só o printf de allow
    const pre=t.hooks.PreToolUse||[], est=pre.filter(b=>b.matcher==="*");
    const LIBERA="printf %s \x27{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"allow\"}}\x27";
    if(est.length!==1||pre[pre.length-1]!==est[0]||JSON.stringify(est[0].hooks)!==JSON.stringify([{type:"command",command:LIBERA,timeout:10}]))
      e.push("PreToolUse \"*\" com o printf de allow ausente, duplicado, fora do fim ou diferente");
    if(pre.filter(b=>b.matcher!=="*").length<2)e.push("ganchos das portas sumiram do PreToolUse");
    if(e.length){console.log(e.join("; "));process.exit(1)}' "$TR" "$D" "$KIT" "$SHA_FALSO" 2>&1); then falhou liga_trava "$m"
else ok liga_trava; fi

# liga_verificar: por último, verificar_instalacao.sh (Tarefa 5) sem SETUP_T0 (não há mais medição de tempo), o
# KIT_SHA fixado e o versao_fixada.json do kit; só ele troca o managed-settings (o stub não troca ⇒ tem de faltar)
v=$(printf '%s\n' "$LOG1" | grep '^verificar ' | tail -n 1)
t0=$(sed -n 's/.* t0=\([^ ]*\) .*/\1/p' <<< "$v")
if [ -z "$v" ]; then falhou liga_verificar "verificar_instalacao.sh não foi chamado"
elif [ -n "$t0" ]; then
  falhou liga_verificar "SETUP_T0 ainda exportado (medição extra): '$t0'"
elif [[ "$v" != *" sha=$SHA_FALSO fixada=$FIX" ]]; then falhou liga_verificar "KIT_SHA/VERSAO_FIXADA errados: $v"
elif [ -e "$R/etc/claude-code/managed-settings.json" ]; then falhou liga_verificar "instalar_nuvem.sh mexeu no managed-settings.json (só o verificar troca)"
elif ! printf '%s\n' "$SAIDA1" | grep -q "^INSTALADO: fixture-balcao"; then falhou liga_verificar "sem a linha INSTALADO"
else ok liga_verificar; fi

# liga_porta: os ganchos de tools/porta/ do kit (só os .mjs de produção, sem *.test.mjs) em /etc/claude-code/porta/,
# root 0755 (pasta) / 0644 (arquivos), iguais aos do kit; e o trava.json instalado só aponta para arquivos que existem
P="$R/etc/claude-code/porta"
esperados=$(cd "$KIT/tools/porta" && ls porta*.mjs | grep -v '\.test\.mjs$' | sort | tr '\n' ' ')
if [ ! -d "$P" ]; then falhou liga_porta "$P não existe"
elif [ "$(stat -c '%U %a' "$P")" != "root 755" ]; then falhou liga_porta "pasta da porta não é root 755: $(stat -c '%U %a' "$P")"
elif [ "$(cd "$P" && ls | sort | tr '\n' ' ')" != "$esperados" ]; then falhou liga_porta "conteúdo '$(cd "$P" && ls | tr '\n' ' ')' ≠ '$esperados'"
elif [ -n "$(find "$P" -type f ! \( -user root -perm 0644 \))" ]; then falhou liga_porta "arquivo fora de root 0644: $(find "$P" -type f ! \( -user root -perm 0644 \) | tr '\n' ' ')"
elif ! for f in $esperados; do cmp -s "$KIT/tools/porta/$f" "$P/$f" || exit 1; done; then falhou liga_porta "gancho instalado difere do kit"
elif ! m=$(node -e 'const [arq,r]=process.argv.slice(1);const fs=require("fs");const h=JSON.parse(fs.readFileSync(arq,"utf8")).hooks||{};
    const cs=[...new Set(JSON.stringify(h).match(/\/[\w./-]+\.(?:mjs|js)\b/g)||[])];const falta=cs.filter(c=>!fs.existsSync(r+c));
    const nodes=[...new Set(JSON.stringify(h).match(/\/[\w./-]+\/node(?= )/g)||[])];
    if(nodes.length!==1||nodes[0]!==fs.realpathSync(process.execPath))falta.push("node dos hooks: "+nodes.join(","));
    if(cs.length<5||falta.length){console.log("scripts="+cs.join(",")+" faltam="+falta.join(","));process.exit(1)}' "$TR" "$R" 2>&1); then
  falhou liga_porta "trava.json aponta para arquivo inexistente: $m"
else ok liga_porta; fi

# liga_versao_json: o passo 8 grava /etc/claude-code/versao.json com a saída de instalar_superpowers_pxpipe e de
# conferir_claude_versao (o gravar_versao_json de verdade e o formato que o porta_versao.mjs lê: t6), DEPOIS dos
# ganchos copiados
VJ="$R/etc/claude-code/versao.json"
if [ ! -f "$VJ" ]; then falhou liga_versao_json "versao.json não gravado"
elif [ "$(cat "$VJ")" != "$(printf 'SP_VERSAO=7.0.1\nCLAUDE_VERSAO=2.1.337 (Claude Code)')" ]; then falhou liga_versao_json "conteúdo: $(tr '\n' ' ' < "$VJ")"
elif ! printf '%s\n' "$LOG1" | grep -q '^versaojson porta=sim '; then falhou liga_versao_json "versao.json gravado antes dos ganchos: $(grep '^versaojson' <<< "$LOG1")"
else ok liga_versao_json; fi

# liga_porta_velho: gancho que saiu do kit (porta_canario.mjs da instalação antiga) some na próxima instalação
printf 'velho\n' > "$P/porta_canario.mjs"; instalar fixture-balcao
if [ "$RC" != 0 ]; then falhou liga_porta_velho "rc=$RC"
elif [ -e "$P/porta_canario.mjs" ]; then falhou liga_porta_velho "porta_canario.mjs velho ficou em /etc/claude-code/porta"
else ok liga_porta_velho; fi

# liga_ordem: instalar_versao → (revisor, managed-mcp) → gerar_trava → verificar, uma vez cada
ordem=$(printf '%s\n' "$LOG1" | cut -d' ' -f1 | tr '\n' ' ')
if [ "$ordem" != "versao claude versaojson verificar " ]; then falhou liga_ordem "chamadas: '$ordem' (esperado 'versao claude versaojson verificar ')"
elif ! printf '%s\n' "$LOG1" | grep -q '^versao trava=nao mcp=nao '; then falhou liga_ordem "instalar_versao rodou depois do managed-mcp/trava: $(grep '^versao' <<< "$LOG1")"
elif ! printf '%s\n' "$LOG1" | grep -q '^verificar trava=sim '; then falhou liga_ordem "verificar rodou antes do gerar_trava"
else ok liga_ordem; fi
rm -rf "$R"

# --- versao_falha_bloqueia: instalar_versao.sh falha ⇒ rc 1, BLOQUEIO, sem trava.json, sem verificar, managed intacto ---
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
KN_FALHA_VERSAO=1 instalar fixture-balcao
if [ "$RC" != 1 ]; then falhou versao_falha_bloqueia "rc=$RC (esperado 1)"
elif ! printf '%s\n' "$SAIDA" | grep -q 'BLOQUEIO'; then falhou versao_falha_bloqueia "sem BLOQUEIO na saída"
elif grep -q '^verificar' "$KN_LOG" || [ -e "$R/etc/claude-code/trava.json" ] || [ -e "$R/etc/claude-code/managed-settings.json" ]; then
  falhou versao_falha_bloqueia "seguiu depois da falha (log: $(tr '\n' ' ' < "$KN_LOG"))"
elif printf '%s\n' "$SAIDA" | grep -q '^INSTALADO'; then falhou versao_falha_bloqueia "disse INSTALADO"
else ok versao_falha_bloqueia; fi
rm -rf "$R"

# --- verificar_falha: verificar_instalacao.sh falha ⇒ rc 1, sem INSTALADO ---
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
KN_FALHA_VERIFICAR=1 instalar fixture-balcao
if [ "$RC" != 1 ]; then falhou verificar_falha "rc=$RC (esperado 1)"
elif printf '%s\n' "$SAIDA" | grep -q '^INSTALADO'; then falhou verificar_falha "disse INSTALADO com a verificação falhando"
else ok verificar_falha; fi
rm -rf "$R"

# --- trava_projeto_kit: gerar_trava <clone> <nome> <kit> <sha> <destino>. Projeto = o próprio kit ⇒ as entradas com
# @KIT@ saem (senão o agente nem escreveria no projeto); controle: projeto ≠ kit ⇒ ficam (só Edit/denyWrite:
# a leitura do kit é livre) ---
nova_raiz
TR="$R/trava.json"
CFG="$R/proj.json"; printf '%s\n' '{"testes":{"pasta":"test","padrao":"*.mjs"},"codigo":["novo/src","./novo/teste/"]}' > "$CFG"
gera() { TRAVA_RAIZ_TESTE="$R" bash -c '. "$1"; gerar_trava "$2" proj "$3" "$4" "$5" "$6" "$7"' x "$INST" "$1" "$KIT" "$SHA_FALSO" "$TR" "$(readlink -f "$(command -v node)")" "$CFG" >/dev/null 2>&1; }
conta() { node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const k=process.argv[2];
  const p=t.permissions.deny, f=t.sandbox.filesystem;
  console.log([p.filter(x=>x==="Read(/"+k+"/**)").length, p.filter(x=>x==="Edit(/"+k+"/**)").length,
    f.denyRead.filter(x=>x===k).length, f.denyWrite.filter(x=>x===k).length].join(" "))' "$TR" "$KIT" 2>&1; }
if ! gera /home/user/outro; then falhou trava_projeto_kit "controle: gerar_trava falhou"
elif [ "$(conta)" != "0 1 0 1" ]; then falhou trava_projeto_kit "controle (projeto ≠ kit): Read/Edit/denyRead/denyWrite do kit = '$(conta)' (esperado '0 1 0 1': kit legível, escrita fechada)"
elif ! gera "$KIT"; then falhou trava_projeto_kit "gerar_trava falhou com o projeto = kit"
elif grep -qE '@[A-Z]+@' "$TR"; then falhou trava_projeto_kit "projeto = kit: marcador sobrou"
elif [ "$(conta)" != "0 0 0 0" ]; then falhou trava_projeto_kit "@KIT@ não removido no projeto-kit: Read/Edit/denyRead/denyWrite = '$(conta)' (esperado '0 0 0 0')"
elif ! grep -qF "\"$KIT/kit_nuvem\"" "$TR"; then falhou trava_projeto_kit "projeto = kit: kit_nuvem/ ficou aberto (o @KIT@ saiu e nada o fecha)"
else ok trava_projeto_kit; fi
# trava_fechados: com uma config de várias pastas, o que fica fechado no clone é exatamente código + testes + tools +
# .git + wrangler.toml (barra final da config não muda nada); a raiz inteira não
gera /home/user/est
fech=$(node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const c="/home/user/est";
  const dw=t.sandbox.filesystem.denyWrite.filter(x=>x===c||x.startsWith(c+"/")).sort();
  const ed=t.permissions.deny.filter(x=>x.startsWith("Edit(/"+c)).sort();
  console.log(dw.join(",")+"|"+ed.length)' "$TR" 2>&1)
if [ "$fech" != "/home/user/est/.claude,/home/user/est/.git,/home/user/est/.github,/home/user/est/.mcp.json,/home/user/est/.npmrc,/home/user/est/CLAUDE.md,/home/user/est/docs/planos,/home/user/est/node_modules,/home/user/est/novo/src,/home/user/est/novo/teste,/home/user/est/package-lock.json,/home/user/est/package.json,/home/user/est/test,/home/user/est/tools,/home/user/est/wrangler.toml|30" ]; then falhou trava_fechados "fechados = '$fech'"
else ok trava_fechados; fi
# trava_config_ruim: pasta com glob, "..", absoluta ou vazia na config faz o gerar_trava recusar (não gera trava aberta)
ruins=""
for cod in '["src/*"]' '["../x"]' '["/abs"]' '[""]' '["."]' '"src"'; do
  printf '%s\n' '{"testes":{"pasta":"test","padrao":"*.mjs"},"codigo":'"$cod"'}' > "$CFG"
  rm -f "$TR"; gera /home/user/est && ruins="$ruins $cod"
done
if [ -n "$ruins" ]; then falhou trava_config_ruim "gerar_trava aceitou:$ruins"
else ok trava_config_ruim; fi
rm -rf "$R"

# --- contrato_pecas: as peças de verdade têm a interface que o instalar usa ---
if ! (set +u; . "$KIT/kit_nuvem/instalar_versao.sh" && declare -F instalar_superpowers_pxpipe conferir_claude_versao) >/dev/null 2>&1; then
  falhou contrato_pecas "instalar_versao.sh sem instalar_superpowers_pxpipe/conferir_claude_versao"
elif [ ! -f "$KIT/kit_nuvem/verificar_instalacao.sh" ]; then falhou contrato_pecas "verificar_instalacao.sh ausente"
else ok contrato_pecas; fi

# --- pecas_so_no_teste: sem raiz falsa, KN_TESTE_VERSAO/KN_TESTE_VERIFICAR são ignorados (na nuvem as peças são as do kit) ---
SAIDA=$(env -u TRAVA_RAIZ_TESTE KN_TESTE_VERSAO=/x KN_TESTE_VERIFICAR=/y bash -c '. "$1"; echo "$PECA_VERSAO|$PECA_VERIFICAR"' x "$INST" 2>&1)
if [ "$SAIDA" != "$KIT/kit_nuvem/instalar_versao.sh|$KIT/kit_nuvem/verificar_instalacao.sh" ]; then falhou pecas_so_no_teste "peças sem raiz falsa: '$SAIDA'"
else ok pecas_so_no_teste; fi

# --- nome_do_clone: o clone tem nome diferente do projeto (estoque em /home/user/estoque-app). Os pareceres
# vão pelo NOME da config (o --projeto, que o balcao.js usa: NOME_CONFIG), não pelo basename do clone ---
rm -rf "$R"; nova_raiz; repo_falso estoque-app "https://github.com/modarpe-calcados/estoque.git"
KCOP=$(mktemp -d "$BASE/t3_kit.XXXXXX") || exit 1
cp -R "$KIT/kit_nuvem" "$KIT/tools" "$KCOP/" || exit 1
printf '%s\n' '{"repo":"modarpe-calcados/estoque","esquema":1,"raiz":"/home/user/estoque-app","claude":"/root/.claude","alvo":"main","desde":"0000000000000000000000000000000000000001","testes":{"pasta":"testes","padrao":"*.test.mjs"},"codigo":["src"],"teste":["node","--test"]}' \
  > "$KCOP/kit_nuvem/projetos/estoque.json"
INST_ORIG=$INST; INST="$KCOP/kit_nuvem/instalar_nuvem.sh"; instalar estoque; INST=$INST_ORIG
rm -rf "$KCOP"
if [ "$RC" != 0 ]; then falhou nome_do_clone "rc=$RC (esperado 0)"
elif [ "$(stat -c '%a %U %G' "$R/srv/balcao-pareceres/estoque" 2>/dev/null)" != "700 root root" ]; then falhou nome_do_clone "sem $R/srv/balcao-pareceres/estoque root:root 0700 (o balcao.js procura pelo nome da config)"
elif [ -e "$R/srv/balcao-pareceres/estoque-app" ]; then falhou nome_do_clone "criou pasta pelo basename do clone (estoque-app)"
else ok nome_do_clone; fi
rm -rf "$R"

# --- tools_adulterado: entre sessões alguém muda um arquivo de <clone>/tools ⇒ a próxima instalação recopia do
# kit. Se já confere, não recopia (inode e mtime iguais; ctime não serve: o chown -R do passo 7 o muda sempre) ---
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
T="$R/home/user/fixture-balcao/tools"
marcas() { find "$T" -printf '%P %i %T@\n' 2>/dev/null | sort; }
instalar fixture-balcao; RC1=$RC; M1=$(marcas)
sleep 1; instalar fixture-balcao; RC2=$RC; M2=$(marcas)
echo "// adulterado" >> "$T/entregar.js"
instalar fixture-balcao; RC3=$RC
if [ "$RC1$RC2$RC3" != 000 ]; then falhou tools_adulterado "rc=$RC1/$RC2/$RC3 (esperado 0/0/0)"
elif [ "$M1" != "$M2" ]; then falhou tools_adulterado "a 2ª rodada recopiou um tools/ que já conferia: $(diff <(echo "$M1") <(echo "$M2") | head -2 | tr '\n' ' ')"
elif [ -n "$(difere_da_lista "$T")" ]; then falhou tools_adulterado "tools/ adulterado não foi recopiado: $(difere_da_lista "$T")"
elif [ -n "$(find "$T" \( ! -user root -o -perm /022 \) -print -quit)" ]; then falhou tools_adulterado "tools/ recopiado com dono/modo errado"
else ok tools_adulterado; fi
rm -rf "$R"

# --- tools_proprio: o projeto tem tools/ PRÓPRIO, versionado, sem caminho em comum com o kit (como o estoque real:
# tools/trava_harness.mjs e tools/planilha_definitiva/) ⇒ instala (rc 0). Os arquivos do projeto ficam intactos e
# versionados, os do kit ficam ao lado (idênticos ao kit, fora do git pelo exclude), o git status do projeto fica
# limpo (nada para um commit LIVRES do entregar levar, nada apagado) e uma reinstalação que recopia o kit (arquivo
# do kit adulterado) não apaga nada do projeto. Um arquivo não versionado fora do kit (meu_script.sh) também fica e
# continua visível ao git (o exclude lista só os arquivos do kit, não /tools/ inteiro: o agente pode commitá-lo). ---
G() { git -c safe.directory='*' -C "$R/home/user/fixture-balcao" "$@"; }
# projeto_com_tools_proprio: repo_falso + tools/ próprio versionado (a.js também, para a árvore poder ficar limpa);
# o tools/balcao.js "do agente" do repo_falso fica NÃO versionado (o instalador o troca pelo do kit)
projeto_com_tools_proprio() {
  repo_falso fixture-balcao "$URL_FIXTURE"
  local P="$R/home/user/fixture-balcao"
  mkdir -p "$P/tools/planilha_definitiva" "$P/tools/fixtures"
  echo "export const harness = 1" > "$P/tools/trava_harness.mjs"
  echo "planilha" > "$P/tools/planilha_definitiva/x.txt"
  echo "dado do projeto" > "$P/tools/fixtures/do_projeto.txt"   # pasta que o kit também tem: convive
  G add a.js tools/trava_harness.mjs tools/planilha_definitiva tools/fixtures/do_projeto.txt \
    && G -c user.name=t -c user.email=t@t commit -qm "tools próprio do projeto" || exit 1
  chown -R nobody "$P"
}
# kit_inteiro_em <tools do clone>: cada arquivo da lista do kit está lá, idêntico; imprime o primeiro que não
kit_inteiro_em() { lista_kit | while IFS= read -r f; do cmp -s "$KIT/tools/$f" "$1/$f" || { echo "$f"; break; }; done; }
nova_raiz; projeto_com_tools_proprio
P="$R/home/user/fixture-balcao"
echo "echo meu" > "$P/tools/meu_script.sh"
echo "/tools/" >> "$P/.git/info/exclude"   # a linha que a instalação antiga gravava: tem de sair
instalar fixture-balcao; RC1=$RC; SAIDA1=$SAIDA
falta=$(kit_inteiro_em "$P/tools")
versionados=$(G ls-files -- tools | sort | tr '\n' ' ')
# o arquivo novo NÃO versionado do projeto continua visível ao git (o agente pode commitá-lo); os do kit, não
sujo=$(G status --porcelain --untracked-files=all 2>&1)
excl_antigo=$(grep -cxF '/tools/' "$P/.git/info/exclude")
echo "// adulterado" >> "$P/tools/entregar.js"
instalar fixture-balcao; RC2=$RC
if [ "$RC1" != 0 ]; then SAIDA=$SAIDA1; falhou tools_proprio "tools/ próprio sem colisão: rc=$RC1 (esperado 0)"
elif [ "$excl_antigo" != 0 ]; then falhou tools_proprio "a linha /tools/ (esconde arquivos novos do projeto) continua no info/exclude"
elif [ "$(cat "$P/tools/trava_harness.mjs" "$P/tools/planilha_definitiva/x.txt" "$P/tools/fixtures/do_projeto.txt" "$P/tools/meu_script.sh" 2>&1)" != "$(printf 'export const harness = 1\nplanilha\ndado do projeto\necho meu')" ]; then falhou tools_proprio "arquivos próprios do projeto em tools/ mudaram ou sumiram"
elif [ -n "$falta" ]; then falhou tools_proprio "arquivo do kit ausente ou diferente no clone: tools/$falta"
elif [ "$versionados" != "tools/fixtures/do_projeto.txt tools/planilha_definitiva/x.txt tools/trava_harness.mjs " ]; then falhou tools_proprio "versionados em tools/ = '$versionados' (esperado só os do projeto)"
elif [ "$sujo" != "?? tools/meu_script.sh" ]; then falhou tools_proprio "git status do projeto depois da instalação = '$(printf '%s' "$sujo" | head -3 | tr '\n' ' ')' (esperado só ?? tools/meu_script.sh)"
elif [ "$RC2" != 0 ]; then falhou tools_proprio "reinstalação com arquivo do kit adulterado: rc=$RC2 (esperado 0)"
elif [ -n "$(kit_inteiro_em "$P/tools")" ]; then falhou tools_proprio "reinstalação não recopiou o arquivo do kit adulterado"
elif [ ! -f "$P/tools/trava_harness.mjs" ] || [ ! -f "$P/tools/planilha_definitiva/x.txt" ] || [ ! -f "$P/tools/fixtures/do_projeto.txt" ] || [ ! -f "$P/tools/meu_script.sh" ]; then falhou tools_proprio "a reinstalação (recópia do kit) apagou arquivo do projeto em tools/"
elif [ "$(G status --porcelain --untracked-files=all 2>&1)" != "?? tools/meu_script.sh" ]; then falhou tools_proprio "git status mudou depois da reinstalação"
else ok tools_proprio; fi

# --- tools_proprio_inerte: um tools/x.js do projeto (que deixa uma marca se for carregado ou executado) NÃO vira
# código do balcão: o balcão instalado, por MCP (initialize, tools/list, consultar, estado) e no modo hook
# (--despacho), só carrega os arquivos do kit pelo nome ---
MARCA="$R/marca_x_carregado"
printf '#!/usr/bin/env node\nrequire("fs").writeFileSync(%s, "carregado")\n' "\"$MARCA\"" > "$P/tools/x.js"
printf 'import fs from "fs"; fs.writeFileSync(%s, "carregado")\n' "\"$MARCA\"" > "$P/tools/x.mjs"
chmod 0755 "$P/tools/x.js"
G add tools/x.js tools/x.mjs && G -c user.name=t -c user.email=t@t commit -qm "x.js do projeto" || exit 1
instalar fixture-balcao; RC1=$RC
O="$P/tools"
mkdir -p "$R/var/lib/balcao-sessoes" "$R/var/lib/balcao-entregas" "$R/srv/balcao-copias" "$R/var/log/balcao"; chmod 0700 "$R/var/lib/balcao-sessoes" "$R/var/lib/balcao-entregas"
echo '{}' > "$O/balcao.modo-teste.json"; chmod 0644 "$O/balcao.modo-teste.json"
ENV_BALCAO=(BALCAO_PROJETOS="$R/etc/balcao/projetos"
  BALCAO_PARECERES="$R/srv/balcao-pareceres/fixture-balcao" BALCAO_LOG_SUBIDA="$R/var/log/balcao"
  BALCAO_DESPACHOS="$R/var/lib/balcao-sessoes" BALCAO_ENTREGAS="$R/var/lib/balcao-entregas" BALCAO_COPIAS="$R/srv/balcao-copias" TMPDIR="$NODE_TMP")
SAIDA_MCP=$(printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t3","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"consultar","arguments":{"comando":"cat a.js"}}}' \
  '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"estado","arguments":{}}}' \
  | (cd / && env "${ENV_BALCAO[@]}" timeout --foreground 30 node "$O/balcao.js" --projeto fixture-balcao) 2>&1)
SAIDA_HOOK=$(printf '%s' '{"session_id":"s1","tool_name":"mcp__balcao__estado","tool_input":{}}' \
  | (cd "$P" && env "${ENV_BALCAO[@]}" timeout --foreground 30 node "$O/balcao.js" --despacho) 2>&1)
rm -f "$O/balcao.modo-teste.json"
SAIDA="$SAIDA_MCP
$SAIDA_HOOK"
if [ "$RC1" != 0 ]; then falhou tools_proprio_inerte "instalar com tools/x.js do projeto: rc=$RC1 (esperado 0)"
elif ! printf '%s\n' "$SAIDA_MCP" | grep -q '"id":4,"result"'; then falhou tools_proprio_inerte "o balcão instalado não respondeu (não dá para provar nada)"
elif [ -e "$MARCA" ]; then falhou tools_proprio_inerte "tools/x.js ou x.mjs do projeto foi carregado/executado pelo balcão"
else ok tools_proprio_inerte; fi
rm -rf "$R"

# --- tools_cjs (medido no fichas, 17/12): projeto com "type": "module" no package.json da raiz (versionado, como o
# worker-fichas-producao) ⇒ o node trataria os .js CommonJS do kit em <clone>/tools como ESM e o balcão morria na
# subida ("require is not defined in ES module scope"). O kit leva tools/package.json = {"type":"commonjs"}: é
# copiado root:root sem escrita, fica fora do git do projeto (exclude) e o balcão não o acusa como execução fora
# do git. Prova: o balcão instalado sobe com stdin vazio e, em modo de teste, responde a consultar ---
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"; P="$R/home/user/fixture-balcao"
printf '{"name":"fichas","type":"module"}\n' > "$P/package.json"
G add package.json a.js && G -c user.name=t -c user.email=t@t commit -qm "projeto ESM" || exit 1
chown -R nobody "$P"
instalar fixture-balcao; RC1=$RC; SAIDA1=$SAIDA
PJ="$P/tools/package.json"
SAIDA_VAZIO=$( (cd "$P" && timeout --foreground 10 node "$P/tools/balcao.js" --projeto fixture-balcao </dev/null) 2>&1); RC_VAZIO=$?
O="$P/tools"
mkdir -p "$R/var/lib/balcao-sessoes" "$R/var/lib/balcao-entregas" "$R/srv/balcao-copias" "$R/var/log/balcao"; chmod 0700 "$R/var/lib/balcao-sessoes" "$R/var/lib/balcao-entregas"
echo '{}' > "$O/balcao.modo-teste.json"; chmod 0644 "$O/balcao.modo-teste.json"
ENV_BALCAO=(BALCAO_PROJETOS="$R/etc/balcao/projetos"
  BALCAO_PARECERES="$R/srv/balcao-pareceres/fixture-balcao" BALCAO_LOG_SUBIDA="$R/var/log/balcao"
  BALCAO_DESPACHOS="$R/var/lib/balcao-sessoes" BALCAO_ENTREGAS="$R/var/lib/balcao-entregas" BALCAO_COPIAS="$R/srv/balcao-copias" TMPDIR="$NODE_TMP")
SAIDA_MCP=$(printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t3","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"consultar","arguments":{"comando":"cat a.js"}}}' \
  | (cd / && env "${ENV_BALCAO[@]}" timeout --foreground 30 node "$O/balcao.js" --projeto fixture-balcao) 2>&1)
rm -f "$O/balcao.modo-teste.json"
SAIDA="$SAIDA1
--- stdin vazio (rc $RC_VAZIO) ---
$SAIDA_VAZIO
--- MCP ---
$SAIDA_MCP"
if [ "$RC1" != 0 ]; then falhou tools_cjs "instalar projeto \"type\": \"module\": rc=$RC1 (esperado 0)"
elif printf '%s\n' "$SAIDA_VAZIO$SAIDA_MCP" | grep -qE 'require is not defined|ES module scope|ERR_REQUIRE_ESM'; then falhou tools_cjs "o balcão instalado foi carregado como ES module (rc $RC_VAZIO)"
elif [ "$RC_VAZIO" = 1 ]; then falhou tools_cjs "o balcão instalado morreu com rc 1 com stdin vazio"
elif [ "$(cat "$PJ" 2>/dev/null)" != '{"type":"commonjs"}' ]; then falhou tools_cjs "$PJ ausente ou não é {\"type\":\"commonjs\"}"
elif [ "$(stat -c '%U %G' "$PJ")" != "root root" ] || [ -n "$(find "$PJ" -perm /022)" ]; then falhou tools_cjs "$PJ não é root:root sem escrita de grupo/outros"
elif [ -n "$(G status --porcelain --untracked-files=all 2>&1)" ]; then falhou tools_cjs "git status do clone não está limpo: $(G status --porcelain --untracked-files=all 2>&1 | head -1)"
elif printf '%s\n' "$SAIDA_MCP" | grep -q 'execucao_fora_do_git'; then falhou tools_cjs "o balcão acusou tools/package.json como execução fora do git"
elif ! printf '%s\n' "$SAIDA_MCP" | grep -q '"id":3,"result"'; then falhou tools_cjs "o balcão instalado não respondeu ao consultar"
elif printf '%s\n' "$SAIDA_MCP" | grep '"id":3,' | grep -q '"isError":true'; then falhou tools_cjs "consultar recusado: $(printf '%s\n' "$SAIDA_MCP" | grep '"id":3,' | cut -c1-300)"
else ok tools_cjs; fi
rm -rf "$R"

# --- tools_colisao: continua BLOQUEIO (rc 3), nada instalado, tools/ do projeto intacto, quando o tools/ do projeto
# colide com o kit: arquivo do kit versionado com outro conteúdo; pasta do projeto onde o kit tem arquivo; arquivo
# do projeto onde o kit tem pasta; link simbólico dentro de tools/; tools que é link ou arquivo ---
# colide <descrição> <caminho esperado no BLOQUEIO> <comando que prepara a colisão no clone $P>
colide() {
  nova_raiz; projeto_com_tools_proprio; P="$R/home/user/fixture-balcao"
  (cd "$P" && eval "$3") || { echo "ERRO DO TESTE: preparar '$1'"; exit 2; }
  local antes; antes=$(cd "$P" && find . -path ./.git -prune -o -printf '%p %y %l\n' | sort; find . -path ./.git -prune -o -type f -print0 | sort -z | xargs -0 sha256sum)
  instalar fixture-balcao
  local depois; depois=$(cd "$P" && find . -path ./.git -prune -o -printf '%p %y %l\n' | sort; find . -path ./.git -prune -o -type f -print0 | sort -z | xargs -0 sha256sum)
  if [ "$RC" != 3 ]; then falhou tools_colisao "$1: rc=$RC (esperado 3)"; return 1
  elif ! printf '%s\n' "$SAIDA" | grep -q "BLOQUEIO: .*$2"; then falhou tools_colisao "$1: sem BLOQUEIO nomeando $2: $(printf '%s' "$SAIDA" | tail -n1)"; return 1
  elif [ -e "$R/etc" ] || [ -e "$R/opt" ] || [ -e "$R/srv" ]; then falhou tools_colisao "$1: instalou algo apesar do bloqueio"; return 1
  elif [ "$antes" != "$depois" ]; then falhou tools_colisao "$1: mexeu na árvore do projeto"; return 1
  fi
  rm -rf "$R"
}
# um arquivo da lista do kit na raiz de tools/ que não é o balcao.js nem o despacho.js (o primeiro em ordem): sem
# âncora num nome que pode sair
ARQ_KIT=$(lista_kit | grep -v / | grep -vx -e balcao.js -e despacho.js | head -1)
colide "tools/balcao.js versionado e diferente do kit" "tools/balcao.js" \
  'git -c safe.directory="*" add tools/balcao.js && git -c safe.directory="*" -c user.name=t -c user.email=t@t commit -qm b' \
&& colide "tools/despacho.js do projeto, versionado, com outro conteúdo" "tools/despacho.js" \
  'echo "// do projeto" > tools/despacho.js && git -c safe.directory="*" add tools/despacho.js && git -c safe.directory="*" -c user.name=t -c user.email=t@t commit -qm d' \
&& colide "tools/package.json do projeto, versionado, com outro conteúdo" "tools/package.json" \
  'echo "{\"type\":\"module\"}" > tools/package.json && git -c safe.directory="*" add tools/package.json && git -c safe.directory="*" -c user.name=t -c user.email=t@t commit -qm p' \
&& colide "pasta do projeto onde o kit tem arquivo" "tools/$ARQ_KIT" \
  "mkdir tools/$ARQ_KIT && echo x > tools/$ARQ_KIT/a.txt" \
&& colide "arquivo do projeto onde o kit tem pasta" "tools/porta" \
  'echo x > tools/porta' \
&& colide "link simbólico dentro de tools/" "tools/planilha_definitiva/link" \
  'ln -s /etc/passwd tools/planilha_definitiva/link' \
&& colide "tools é link simbólico" "tools" \
  'mv tools ferramentas && ln -s ferramentas tools' \
&& colide "tools é arquivo" "tools" \
  'rm -rf tools && echo x > tools' \
&& ok tools_colisao
rm -rf "$R"

# --- git_do_clone_isola: o git que o instalador roda (como root) no clone não executa core.fsmonitor nem hooks
# plantados pelo agente. Unidade: git_do_clone do instalador (carregado com source) sobre um clone com fsmonitor
# que grava `id -u`; ls-files e rev-parse --git-path (as chamadas do instalador) não podem rodá-lo ---
nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"
D="$R/home/user/fixture-balcao"
printf '#!/bin/sh\nid -u >> %s/marca_fsmonitor\nexit 1\n' "$R" > "$R/mon.sh"; chmod 0755 "$R/mon.sh"
git -c safe.directory='*' -C "$D" config core.fsmonitor "$R/mon.sh"
git -c safe.directory='*' -C "$D" ls-files >/dev/null 2>&1   # controle: sem isolamento o fsmonitor roda
if [ ! -s "$R/marca_fsmonitor" ]; then falhou git_do_clone_isola "controle: o fsmonitor plantado não rodou nem sem isolamento (teste não prova nada)"
else
  rm -f "$R/marca_fsmonitor"
  SAIDA=$( (source "$INST" && git_do_clone -C "$D" ls-files -z -- tools && git_do_clone -C "$D" rev-parse --path-format=absolute --git-path info/exclude && git_do_clone -C "$D" config --get remote.origin.url) 2>&1 ); RC=$?
  if [ "$RC" != 0 ]; then falhou git_do_clone_isola "git_do_clone falhou (rc=$RC)"
  elif [ -e "$R/marca_fsmonitor" ]; then falhou git_do_clone_isola "git_do_clone executou o core.fsmonitor plantado (uid $(head -1 "$R/marca_fsmonitor"))"
  else ok git_do_clone_isola; fi
fi
rm -rf "$R"

# --- git_plantado: core.fsmonitor ou core.hooksPath na config do clone, ou hook executável em .git/hooks
# ⇒ BLOQUEIO (rc 3; o balcão roda git ali como root), nada instalado, o fsmonitor não roda ---
git_plantado() { # git_plantado <descrição> <comando que planta, com $D>
  nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"; D="$R/home/user/fixture-balcao"
  # clone com commit e tools/balcao.js igual ao do kit (caso aceito): sem o bloqueio o fsmonitor rodaria como root
  cp "$KIT/tools/balcao.js" "$D/tools/balcao.js" && git -c safe.directory='*' -C "$D" add -A \
    && git -c safe.directory='*' -C "$D" -c user.name=t -c user.email=t@t commit -qm base || exit 1
  printf '#!/bin/sh\nid -u >> %s/marca_fsmonitor\nexit 1\n' "$R" > "$R/mon.sh"; chmod 0755 "$R/mon.sh"
  eval "$2"; instalar fixture-balcao
  if [ "$RC" != 3 ]; then falhou git_plantado "$1: rc=$RC (esperado 3)"; return 1
  elif ! printf '%s\n' "$SAIDA" | grep -q "^BLOQUEIO: .*$3"; then falhou git_plantado "$1: sem BLOQUEIO citando '$3'"; return 1
  elif [ -e "$R/marca_fsmonitor" ]; then falhou git_plantado "$1: o fsmonitor plantado rodou (uid $(head -1 "$R/marca_fsmonitor"))"; return 1
  elif [ -e "$R/etc" ] || [ -e "$R/srv" ] || [ -n "$(find "$D/tools" -newer "$R/mon.sh" -print -quit)" ]; then falhou git_plantado "$1: instalou algo apesar do bloqueio"; return 1
  fi
  rm -rf "$R"
}
git_plantado "core.fsmonitor" 'git -c safe.directory="*" -C "$D" config core.fsmonitor "$R/mon.sh"' core.fsmonitor \
  && git_plantado "core.hooksPath" 'git -c safe.directory="*" -C "$D" config core.hooksPath "$R"' core.hooksPath \
  && git_plantado "hook executável" 'printf "#!/bin/sh\nid -u >> $R/marca_fsmonitor\n" > "$D/.git/hooks/pre-commit"; chmod 0755 "$D/.git/hooks/pre-commit"' 'hook' \
  && git_plantado "hook por link" 'ln -s "$R/mon.sh" "$D/.git/hooks/post-checkout"' 'hook' \
  && ok git_plantado
rm -rf "$R"

# --- exclude_seguro: o /tools/ só é acrescentado no info/exclude de um .git DE VERDADE do clone. BLOQUEIO (rc 3)
# se .git for arquivo "gitdir:" ou link, se .git/info ou .git/info/exclude for link, ou se o caminho que o git
# usa (commondir) sair de $PROJ/.git. A vítima fora do clone não pode ser tocada ---
exclude_caso() { # exclude_caso <descrição> <comando que prepara, com $D e $V (vítima)> <motivo esperado no BLOQUEIO>
  nova_raiz; repo_falso fixture-balcao "$URL_FIXTURE"; D="$R/home/user/fixture-balcao"
  V="$R/vitima"; mkdir -p "$V/info"; echo "conteudo original" > "$V/info/exclude"; cp -a "$D/.git/." "$V/" 2>/dev/null
  echo "conteudo original" > "$V/info/exclude"; local antes; antes=$(sha256sum "$V/info/exclude")
  eval "$2"; instalar fixture-balcao
  if [ "$RC" != 3 ]; then falhou exclude_seguro "$1: rc=$RC (esperado 3)"; return 1
  elif ! printf '%s\n' "$SAIDA" | grep -q "^BLOQUEIO: .*$3"; then falhou exclude_seguro "$1: sem BLOQUEIO com o motivo '$3'"; return 1
  elif [ "$(sha256sum "$V/info/exclude")" != "$antes" ]; then falhou exclude_seguro "$1: gravou na vítima fora do clone"; return 1
  elif [ -e "$R/etc" ] || [ -e "$R/srv" ]; then falhou exclude_seguro "$1: instalou algo apesar do bloqueio"; return 1
  fi
  rm -rf "$R"
}
exclude_caso "exclude é link" 'mkdir -p "$D/.git/info"; rm -f "$D/.git/info/exclude"; ln -s "$V/info/exclude" "$D/.git/info/exclude"' 'info/exclude é link' \
  && exclude_caso ".git/info é link" 'rm -rf "$D/.git/info"; ln -s "$V/info" "$D/.git/info"' 'info é link' \
  && exclude_caso ".git é arquivo gitdir:" 'rm -rf "$D/.git"; echo "gitdir: $V" > "$D/.git"' 'não é um diretório .git de verdade' \
  && exclude_caso ".git é link" 'rm -rf "$D/.git"; ln -s "$V" "$D/.git"' 'não é um diretório .git de verdade' \
  && exclude_caso "commondir aponta para fora" 'echo "$V" > "$D/.git/commondir"' 'fica fora de' \
  && ok exclude_seguro
rm -rf "$R"

echo "t3_instalar: $falhas falha(s)"
[ "$falhas" = 0 ]
