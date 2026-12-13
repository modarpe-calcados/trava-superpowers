#!/usr/bin/env bash
# kit_nuvem/instalar_nuvem.sh [<nome>] — Tarefa 3: instala a trava do projeto <nome> no ambiente da nuvem, em ordem.
# Sem <nome> (como o bootstrap chama): o projeto detectado no único clone anexado com config.
# Cada passo só roda se o anterior passou. Ordem: ... → 8 instalar_versao.sh (Tarefa 6) → 9 revisor → 10 managed-mcp →
# 11 trava.json (Tarefa 4, ao lado) → verificar_instalacao.sh (Tarefa 5) por último: só ele troca o managed-settings.
#
# rc 0 = instalado; rc 3 = recusa de entrada (nome inválido, projeto sem config, ambíguo); rc 1 = falha.
#
# TRAVA_RAIZ_TESTE=<pasta>: raiz falsa. Todo caminho de sistema (/home/user, /etc, /srv, /opt) ganha esse prefixo.
#   Só vale com TRAVA_TESTE=1 e a pasta resolvida sob /tmp/ (raiz_teste.sh); senão BLOQUEIO, rc 3.
#   Com raiz falsa: não roda apt-get e não cria usuários (os dois só na nuvem, Tarefa 9).
# KIT_SHA=<40 hex>: commit de onde veio o kit; o bootstrap passa o KIT_COMMIT (padrão, público) ou o HEAD do clone
# (modo clone, só teste): o kit extraído não é repositório git. Ausente: o HEAD do repositório do kit (uso local).
# SETUP_T0: exportado no começo do principal (epoch), o verificar_instalacao.sh mede o setup inteiro a partir dele.
# KN_TESTE_VERSAO / KN_TESTE_VERIFICAR: só COM raiz falsa trocam instalar_versao.sh / verificar_instalacao.sh (stubs
#   do t3_instalar.sh; as peças têm suítes próprias, t6 e t5). Sem raiz falsa são ignorados.
#
# Também pode ser carregado com `source` para usar só a função detectar_projeto (imprime <nome> ou sai 3).
set -u
umask 022

KIT_NUVEM="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd -P)"
KIT="$(dirname "$KIT_NUVEM")"
. "$KIT_NUVEM/raiz_teste.sh"   # regra única da raiz falsa: resolvida sob /tmp/ e TRAVA_TESTE=1
if ! RAIZ=$(raiz_falsa); then echo "BLOQUEIO: raiz falsa recusada: $RAIZ" >&2; exit 3; fi
PECA_VERSAO="$KIT_NUVEM/instalar_versao.sh"
PECA_VERIFICAR="$KIT_NUVEM/verificar_instalacao.sh"
if [ -n "$RAIZ" ]; then
  PECA_VERSAO="${KN_TESTE_VERSAO:-$PECA_VERSAO}"; PECA_VERIFICAR="${KN_TESTE_VERIFICAR:-$PECA_VERIFICAR}"
fi
# versão fixada (Claude, Superpowers) DENTRO do kit: vem junto com a árvore conferida pelo KIT_SHA256
VERSAO_FIXADA_KIT="$KIT_NUVEM/versao_fixada.json"

# owner/repo em minúsculas, de qualquer forma de remoto: https://github.com/o/r(.git),
# git@github.com:o/r.git, http://local_proxy@127.0.0.1:<porta>/git/o/r (proxy da nuvem).
normalizar_remoto() {
  local u="${1%/}"; u="${u%.git}"; u="${u%/}"
  local repo="${u##*/}" resto="${u%/*}"
  local dono="${resto##*[/:]}"
  [ -n "$repo" ] && [ -n "$dono" ] && [ "$resto" != "$u" ] || return 1
  printf '%s/%s\n' "$dono" "$repo" | tr '[:upper:]' '[:lower:]'
}

# campo "repo" de uma config do kit, normalizado
repo_da_config() {
  local r
  r=$(node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if (typeof c.repo !== "string") process.exit(1); console.log(c.repo)' "$1" 2>/dev/null) || return 1
  normalizar_remoto "$r"
}

# detectar_projeto: o ÚNICO repositório git em $RAIZ/home/user/* cujo remoto bate com o campo repo de um
# kit_nuvem/projetos/*.json. Imprime "<nome>" (e grava DETECTADO_NOME e DETECTADO_CLONE). Zero ou dois ⇒ rc 3.
detectar_projeto() {
  local d url norm cfg nome achados=() clones=() semconfig=()
  for d in "$RAIZ"/home/user/*; do
    [ -d "$d" ] && [ ! -L "$d" ] && [ -e "$d/.git" ] || continue
    url=$(git_do_clone -C "$d" config --get remote.origin.url 2>/dev/null) || { semconfig+=("$d (sem remoto origin)"); continue; }
    norm=$(normalizar_remoto "$url") || { semconfig+=("$url"); continue; }
    nome=""
    for cfg in "$KIT_NUVEM"/projetos/*.json; do
      [ -f "$cfg" ] || continue
      [ "$(repo_da_config "$cfg")" = "$norm" ] && { nome="$(basename "$cfg" .json)"; break; }
    done
    if [ -n "$nome" ]; then achados+=("$nome"); clones+=("$d"); else semconfig+=("$url"); fi
  done
  if [ "${#achados[@]}" -eq 0 ]; then
    if [ "${#semconfig[@]}" -eq 0 ]; then echo "projeto sem config: nenhum repositório git em /home/user" >&2
    else for url in "${semconfig[@]}"; do echo "projeto sem config: $url" >&2; done; fi
    return 3
  fi
  if [ "${#achados[@]}" -gt 1 ]; then
    echo "projeto ambíguo: ${#achados[@]} repositórios com config (${clones[*]}); a trava não escolhe" >&2
    return 3
  fi
  DETECTADO_CLONE="${clones[0]}"; DETECTADO_NOME="${achados[0]}"
  printf '%s\n' "${achados[0]}"
}

passo() { echo "== passo $1"; }
falha() { echo "FALHA: $1" >&2; exit 1; }
recusa() { echo "RECUSA: $1" >&2; exit 3; }
bloqueio() { echo "BLOQUEIO: $1" >&2; exit 3; }

# git_do_clone: TODO git que o instalador roda no clone do agente (como root) passa por aqui. O clone é gravável
# pelo agente: a config dele não é confiável, então core.fsmonitor (executa um programa a cada ls-files/status)
# e core.hooksPath são anulados na linha de comando, que vence a config do repositório.
git_do_clone() { git -c safe.directory='*' -c core.fsmonitor=false -c core.hooksPath=/dev/null "$@"; }

# conferir_git_do_clone <clone>: o balcão roda git no clone como root (status, commit do entregar), sem as
# anulações acima. BLOQUEIO se o agente plantou algo que esse git executaria ou que desvia gravações do root:
#  - .git que não é diretório de verdade (arquivo "gitdir:" ou link): config, hooks e exclude moram fora do clone;
#  - core.fsmonitor ou core.hooksPath na config do clone (inclusive por include);
#  - hook em .git/hooks executável ou link (os *.sample o git nunca executa), ou .git/hooks que é link;
#  - .git/info ou .git/info/exclude que é link, ou caminho do info/exclude (commondir) fora de <clone>/.git.
# Define EXCL_CLONE = o info/exclude conferido, onde o passo 4 acrescenta /tools/.
conferir_git_do_clone() {
  local p="$1" g="$1/.git" plantado h
  { [ -d "$g" ] && [ ! -L "$g" ]; } || bloqueio "$g não é um diretório .git de verdade (arquivo gitdir: ou link): a config e os hooks do git ficariam fora do clone"
  plantado=$(git_do_clone -C "$p" config --show-origin --get-regexp '^core\.(fsmonitor|hookspath)$' 2>/dev/null | grep -v '^command line:')
  [ -z "$plantado" ] || bloqueio "a config git do clone define $(printf '%s' "$plantado" | awk '{print $2}' | tr '\n' ' ')(core.fsmonitor/core.hooksPath executam programas quando o balcão roda git ali como root): remova da config e rode de novo"
  [ ! -L "$g/hooks" ] || bloqueio "$g/hooks é link: o balcão roda git ali como root"
  if [ -d "$g/hooks" ]; then
    h=$(find "$g/hooks" -mindepth 1 -maxdepth 1 ! -name '*.sample' \( -type l -o \( -type f -perm /111 \) \) -printf '%f ' 2>/dev/null)
    [ -z "$h" ] || bloqueio "hook executável em $g/hooks: $h(o balcão roda git ali como root): remova e rode de novo"
  fi
  [ ! -L "$g/info" ] || bloqueio "$g/info é link: o instalador (root) gravaria fora do clone"
  [ ! -L "$g/info/exclude" ] || bloqueio "$g/info/exclude é link: o instalador (root) gravaria fora do clone"
  local e real_g
  e=$(git_do_clone -C "$p" rev-parse --path-format=absolute --git-path info/exclude 2>/dev/null) || bloqueio "achar o info/exclude de $g"
  real_g=$(realpath -e "$g") && e=$(realpath -m "$e") || bloqueio "resolver o caminho de $g"
  case "$e" in "$real_g"/*) ;; *) bloqueio "o info/exclude do clone ($e) fica fora de $g (commondir?): o instalador (root) gravaria fora do clone" ;; esac
  EXCL_CLONE="$e"
}

# tools_colisao <clone> <kit>: o balcão vive em <clone>/tools (como no PC) AO LADO de um tools/ próprio do
# projeto (o estoque real tem tools/trava_harness.mjs e tools/planilha_definitiva/ versionados): o balcão só
# carrega os arquivos do kit pelo nome, e o passo 4 só escreve nos caminhos do kit. Imprime o primeiro caminho
# onde os dois colidem: tools/ que é link ou não é pasta; qualquer link simbólico dentro de tools/ (a cópia como
# root seguiria o link); pasta do projeto onde o kit tem arquivo, ou o contrário; arquivo do kit versionado no git
# do projeto com conteúdo diferente (a cópia sujaria a árvore e o balcão recusaria raiz_suja). Nada impresso =
# pode instalar. Arquivos do kit presentes e NÃO versionados (o tools/balcao.js "do agente") são sobrescritos.
tools_colisao() {
  local proj="$1" kit="$2" f
  [ -e "$proj/tools" ] || [ -L "$proj/tools" ] || return 0
  if [ -L "$proj/tools" ] || [ ! -d "$proj/tools" ]; then echo "tools"; return 0; fi
  f=$(find "$proj/tools" -type l -printf '%P\n' -quit 2>/dev/null)
  [ -z "$f" ] || { echo "tools/$f (link simbólico)"; return 0; }
  while IFS= read -r -d '' f; do
    if [ -d "$kit/tools/$f" ]; then [ ! -e "$proj/tools/$f" ] || [ -d "$proj/tools/$f" ] || { echo "tools/$f"; return 0; }
    else [ ! -e "$proj/tools/$f" ] || [ -f "$proj/tools/$f" ] || { echo "tools/$f"; return 0; }
    fi
  done < <(cd "$kit/tools" && find . -mindepth 1 -printf '%P\0')
  while IFS= read -r -d '' f; do
    [ -f "$kit/$f" ] || continue
    cmp -s "$proj/$f" "$kit/$f" || { echo "$f"; return 0; }
  done < <(git_do_clone -C "$proj" ls-files -z -- tools)
}

# kit_confere <tools do kit> <tools do clone>: imprime o primeiro arquivo do kit ausente (ou não regular) ou
# diferente no clone; nada impresso = cada arquivo do kit está lá, idêntico (os do projeto não entram na conta)
kit_confere() {
  local f
  while IFS= read -r -d '' f; do
    { [ -f "$2/$f" ] && [ ! -L "$2/$f" ] && cmp -s "$1/$f" "$2/$f"; } || { echo "tools/$f"; return 0; }
  done < <(cd "$1" && find . -type f -printf '%P\0')
}

# Tarefa 6: Superpowers + Pxpipe fixados e a versão do Claude conferida (numa subshell: as funções e variáveis da
# biblioteca não vazam para cá). Qualquer falha dela já diz "BLOQUEIO: ..." e devolve 1.
instalar_versao() {
  ( export VERSAO_FIXADA="$VERSAO_FIXADA_KIT" HOME_ALVO=/root
    . "$PECA_VERSAO" && instalar_superpowers_pxpipe && conferir_claude_versao )
}
# Tarefa 7: /etc/balcao/revisor.token root 0600 com o marcador público REDE_AUTENTICA (não é segredo). Com ele o
# tools/revisor_cli.js roda o CLI do revisor sem CLAUDE_CODE_OAUTH_TOKEN e a rede do contêiner autentica.
# Num PC isso não abre nada: sem rede que autentique o revisor fica indisponível e o GREEN é recusado (fail-closed).
instalar_revisor() {
  local d="$RAIZ/etc/balcao"
  mkdir -p "$d" || return 1
  (umask 077 && printf 'REDE_AUTENTICA\n' >"$d/.revisor.token.novo") \
    && chown root:root "$d/.revisor.token.novo" && chmod 0600 "$d/.revisor.token.novo" \
    && mv -f "$d/.revisor.token.novo" "$d/revisor.token"
}
# mensagens entre sessões: ligar_inbox grava "crossSessionInbound": "accept" em /root/.claude/settings.json
# (a sessão da nuvem RECEBE mensagens de outras sessões), preservando as outras chaves. JSON inválido ⇒ falha
# sem tocar no arquivo. Idempotente: valor já certo ⇒ não regrava.
ligar_inbox() {
  local d="$RAIZ/root/.claude"
  install -d -m 0700 "$d" || return 1
  node -e '
    const fs = require("fs"); const [f] = process.argv.slice(1)
    let c = {}
    if (fs.existsSync(f)) { c = JSON.parse(fs.readFileSync(f, "utf8"))
      if (!c || typeof c !== "object" || Array.isArray(c)) throw new Error(f + " não é um objeto JSON") }
    if (c.crossSessionInbound === "accept") process.exit(0)
    c.crossSessionInbound = "accept"
    fs.writeFileSync(f + ".novo", JSON.stringify(c, null, 2) + "\n")
    fs.renameSync(f + ".novo", f)' "$d/settings.json" || return 1
  chown root:root "$d/settings.json"
}
# Tarefa 4: gerar_trava <clone> <nome> <kit> <sha> <destino> — trava.json (root 0644) a partir de
# managed/trava.modelo.json, caminhos como o agente os vê. Quando o projeto É o kit, as entradas com @KIT@ saem
# (senão o agente nem leria o próprio projeto); as do @RAIZ@ ficam e já fecham a escrita. Não ativa nada.
gerar_trava() {
  local clone="$1" nome="$2" kit="$3" sha="$4" dest="$5"
  node -e '
    const fs = require("fs"); const [modelo, clone, nome, kit, sha, saida] = process.argv.slice(1)
    const tira = clone === kit
    const troca = (v) => {
      if (typeof v === "string") return v.replaceAll("@RAIZ@", clone).replaceAll("@PROJETO@", nome)
        .replaceAll("@SHA@", sha).replaceAll("@KIT@", kit)
      if (Array.isArray(v)) return v.filter((x) => !(tira && typeof x === "string" && x.includes("@KIT@"))).map(troca)
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, troca(x)]))
      return v
    }
    const t = troca(JSON.parse(fs.readFileSync(modelo, "utf8")))
    const txt = JSON.stringify(t, null, 2) + "\n"
    const sobra = txt.match(/@[A-Z]+@/); if (sobra) { console.error("marcador sem valor: " + sobra[0]); process.exit(1) }
    fs.writeFileSync(saida, txt)' "$KIT_NUVEM/managed/trava.modelo.json" "$clone" "$nome" "$kit" "$sha" "$dest.novo" \
    && chown root:root "$dest.novo" && chmod 0644 "$dest.novo" && mv -f "$dest.novo" "$dest" \
    || { rm -f "$dest.novo"; return 1; }
}

principal() {
  SETUP_T0=$(date +%s); export SETUP_T0
  # sem argumento (é assim que o bootstrap chama: o setup é um só para todo projeto) ⇒ o projeto do único clone
  # anexado que tem config; nenhum ou mais de um ⇒ a recusa do detectar_projeto, rc 3. Argumento vazio NÃO é ausência.
  local NOME
  if [ "$#" -eq 0 ]; then detectar_projeto >/dev/null || exit 3; NOME="$DETECTADO_NOME"; else NOME="$1"; fi
  [[ "$NOME" =~ ^[a-z0-9][a-z0-9._-]{0,63}$ ]] || recusa "nome de projeto inválido: '$NOME'"
  [ "$(id -u)" -eq 0 ] || falha "rode como root"
  [ -f "$KIT_NUVEM/projetos/$NOME.json" ] || recusa "projeto sem config no kit: $NOME"

  local SHA="${KIT_SHA:-}"
  [ -n "$SHA" ] || SHA=$(git -c safe.directory='*' -C "$KIT" rev-parse HEAD 2>/dev/null) || falha "sem KIT_SHA e o kit não é repositório git"
  [[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || falha "KIT_SHA inválido: '$SHA'"

  # 1. pacotes de sistema e node
  passo "1: pacotes (bubblewrap, socat) e node >= 20"
  if [ -n "$RAIZ" ]; then
    echo "pacotes: não instalados com raiz falsa (só na nuvem, Tarefa 9)"
  else
    # máquina nova da nuvem nasce sem a lista de pacotes: sem o update o apt não acha nada (Tarefa 9, 13/12)
    DEBIAN_FRONTEND=noninteractive apt-get update -q >/dev/null || falha "apt-get update"
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q bubblewrap socat >/dev/null || falha "apt-get install bubblewrap socat"
  fi
  local NODE; NODE=$(readlink -f "$(command -v node)") || falha "node não encontrado"
  local maior; maior=$("$NODE" -p 'process.versions.node.split(".")[0]') || falha "node não roda"
  [ "$maior" -ge 20 ] || falha "node $maior < 20"

  # 2. detectar projeto
  passo "2: detectar o projeto anexado"
  DETECTADO_NOME=""; DETECTADO_CLONE=""
  detectar_projeto >/dev/null || exit 3
  local PROJ="$DETECTADO_CLONE"
  [ "$DETECTADO_NOME" = "$NOME" ] || recusa "pedido '$NOME', mas o repositório anexado é do projeto '$DETECTADO_NOME'"
  echo "projeto: $NOME (clone $PROJ)"
  conferir_git_do_clone "$PROJ"
  local colide; colide=$(tools_colisao "$PROJ" "$KIT")
  [ -z "$colide" ] || bloqueio "o tools/ do projeto colide com o balcão do kit em $colide. O balcão vive em $PROJ/tools, como no PC, ao lado dos arquivos próprios do projeto, mas não por cima deles: renomeie esse caminho no projeto e rode de novo."

  # 3. config do projeto: sem o campo repo, raiz = o clone; validada pelo mesmo validador do PC
  passo "3: config do projeto"
  local ETC_P="$RAIZ/etc/balcao/projetos"
  install -d -o root -g root -m 0755 "$RAIZ/etc" "$RAIZ/etc/balcao" "$ETC_P" || falha "mkdir $ETC_P"
  local tmpcfg="$ETC_P/.$NOME.json.novo"
  node -e '
    const fs = require("fs"); const [kit, destino, raiz, claude, node] = process.argv.slice(1)
    const c = JSON.parse(fs.readFileSync(kit, "utf8")); delete c.repo
    c.raiz = raiz; c.claude = claude
    // o balcão só aceita teste = [node dele] (+ opções da lista branca A3.5), pelo realpath; "node" vira o caminho
    // absoluto, como nas rodadas do PC
    if (Array.isArray(c.teste) && c.teste[0] === "node") c.teste[0] = node
    fs.writeFileSync(destino, JSON.stringify(c, null, 2) + "\n")' \
    "$KIT_NUVEM/projetos/$NOME.json" "$tmpcfg" "$PROJ" "$RAIZ/root/.claude" "$NODE" || falha "gerar config"
  chown root:root "$tmpcfg" && chmod 0644 "$tmpcfg" || falha "chown/chmod config"
  local v; v=$(node "$KIT/tools/config_projeto.mjs" "$tmpcfg")
  [ "$v" = OK ] || { rm -f "$tmpcfg"; falha "config_projeto.mjs recusou a config: $v"; }
  mv -f "$tmpcfg" "$ETC_P/$NOME.json" || falha "mv config"

  # 4. balcão: tools/ do KIT (nunca do repositório do agente) em <clone>/tools, como no PC ($RAIZ/tools/balcao.js;
  #    RAIZ do balcao.js = pasta acima dele = o clone), AO LADO do tools/ próprio do projeto, se houver: só os
  #    caminhos do kit são escritos (sem colisão, conferido no passo 2), nada do projeto é apagado nem trocado.
  #    Arquivo a arquivo, a cada instalação: confere com o kit = fica; ausente ou diferente = recopiado (cópia ao
  #    lado + mv, atômico). Arquivos e pastas do kit (e o próprio tools/) ficam root:root sem escrita de
  #    grupo/outros; os do projeto ficam como estão. /opt/balcao/<sha> não é mais usado (desenho do PC).
  passo "4: balcão do kit em $PROJ/tools"
  local f d trocados=0
  install -d -o root -g root -m 0755 "$PROJ/tools" || falha "BLOQUEIO: criar $PROJ/tools"
  while IFS= read -r -d '' d; do
    install -d -o root -g root -m 0755 "$PROJ/tools/$d" || falha "BLOQUEIO: criar $PROJ/tools/$d"
  done < <(cd "$KIT/tools" && find . -mindepth 1 -type d -printf '%P\0')
  while IFS= read -r -d '' f; do
    if [ -f "$PROJ/tools/$f" ] && [ ! -L "$PROJ/tools/$f" ] && cmp -s "$KIT/tools/$f" "$PROJ/tools/$f"; then continue; fi
    local modo=0644; [ -x "$KIT/tools/$f" ] && modo=0755
    local novo="$PROJ/tools/$f.balcao-novo.$$"
    { install -o root -g root -m "$modo" "$KIT/tools/$f" "$novo" && mv -f "$novo" "$PROJ/tools/$f"; } \
      || { rm -f "$novo"; falha "BLOQUEIO: copiar tools/$f do kit para $PROJ/tools"; }
    trocados=$((trocados + 1))
  done < <(cd "$KIT/tools" && find . -type f -printf '%P\0')
  while IFS= read -r -d '' f; do
    chown root:root "$PROJ/tools/$f" && chmod go-w "$PROJ/tools/$f" || falha "BLOQUEIO: chown/chmod de $PROJ/tools/$f"
  done < <(printf '.\0'; cd "$KIT/tools" && find . -mindepth 1 -printf '%P\0')
  local difere; difere=$(kit_confere "$KIT/tools" "$PROJ/tools")
  [ -z "$difere" ] || falha "BLOQUEIO: $PROJ/$difere difere do kit depois da cópia"
  if [ "$trocados" = 0 ]; then echo "balcão em $PROJ/tools já confere com o kit"; else echo "balcão em $PROJ/tools: $trocados arquivo(s) do kit copiado(s)"; fi
  # Os arquivos do kit ficam fora do git do projeto: senão o entregar recusa "árvore suja" e um commit LIVRES
  # levaria o balcão para dentro do projeto. Um bloco marcado no info/exclude lista CADA arquivo do kit (não
  # /tools/ inteiro: um arquivo novo do projeto em tools/ continua visível e commitável); o bloco é refeito a cada
  # instalação, e a linha /tools/ da instalação antiga sai.
  # (o caminho já foi conferido por conferir_git_do_clone: info/exclude de um .git de verdade, sem links)
  local EXCL="$EXCL_CLONE" INI='# >>> balcão (kit_nuvem): arquivos do kit em tools/' FIM='# <<< balcão (kit_nuvem)'
  mkdir -p "$(dirname "$EXCL")" && {
    { [ -f "$EXCL" ] && awk -v i="$INI" -v f="$FIM" '$0==i{d=1;next} $0==f{d=0;next} !d && $0!="/tools/"' "$EXCL"
      echo "$INI"; (cd "$KIT/tools" && find . -type f -printf '/tools/%P\n' | LC_ALL=C sort); echo "$FIM"
    } > "$EXCL.balcao-novo.$$" && mv -f "$EXCL.balcao-novo.$$" "$EXCL"; } \
    || { rm -f "$EXCL.balcao-novo.$$"; falha "BLOQUEIO: gravar os arquivos do kit em $EXCL"; }

  # 5. usuários e jaula: tools/instalar.sh, rodado de uma cópia descartável <tmp>/<nome>/tools/instalar.sh
  #    (ele deriva projeto e <repo> da própria localização: o chown dele cai na cópia, não no clone).
  #    O argumento "root" é o usuário real do agente: na nuvem o Claude roda como root. O instalar.sh usa esse nome
  #    só para conferir e avisar (sudo/grupos do agente); quem segura o agente na nuvem é o sandbox + as
  #    permissões gerenciadas (Tarefa 4), não o dono dos arquivos.
  passo "5: usuários balcao/juiz e jaula (tools/instalar.sh)"
  local u
  for u in balcao juiz; do
    id -u "$u" >/dev/null 2>&1 && continue
    [ -z "$RAIZ" ] || falha "usuário $u não existe e com raiz falsa não se criam usuários (só na nuvem, Tarefa 9)"
  done
  # A cópia descartável se chama <nome da config>, não <basename do clone>: o instalar.sh cria ocultos/pareceres
  # pelo nome da pasta do repo, e o balcao.js procura pelo nome da config (NOME_CONFIG, o --projeto).
  local TMPI; TMPI=$(mktemp -d) || falha "mktemp"
  mkdir -p "$TMPI/$NOME/tools" && cp "$KIT/tools/instalar.sh" "$TMPI/$NOME/tools/" \
    && git init -q "$TMPI/$NOME" || { rm -rf "$TMPI"; falha "cópia descartável do instalar.sh"; }
  local saida_i
  saida_i=$(BALCAO_PREFIXO="$RAIZ" bash "$TMPI/$NOME/tools/instalar.sh" root 2>&1); local rci=$?
  rm -rf "$TMPI"
  printf '%s\n' "$saida_i" | sed 's/^/  instalar.sh| /'
  [ "$rci" -eq 0 ] || falha "tools/instalar.sh rc=$rci"

  # 6. ocultos do kit para /srv/balcao-ocultos/<nome> (root:root 0700, como no PC: o balcão roda como root)
  passo "6: testes ocultos"
  local OC="$RAIZ/srv/balcao-ocultos/$NOME" PA="$RAIZ/srv/balcao-pareceres/$NOME"
  [ -d "$OC" ] || falha "instalar.sh não criou $OC"
  # Esvazia antes de copiar: o kit é a fonte dos ocultos; um oculto tirado do kit tem de sumir daqui
  # (senão a 2ª instalação deixaria um teste velho que ninguém vê). Os pareceres/contadores ficam: não são do kit.
  find "$OC" -mindepth 1 -delete || falha "limpar $OC"
  if [ -d "$KIT_NUVEM/projetos/$NOME.ocultos" ]; then
    cp -R --no-preserve=all "$KIT_NUVEM/projetos/$NOME.ocultos/." "$OC/" || falha "copiar ocultos"
  else
    echo "aviso: o kit não tem ocultos para $NOME"
  fi
  chown -R root:root "$OC" "$PA" && chmod 0700 "$OC" "$PA" && chmod -R u=rwX,go= "$OC" || falha "chown/chmod dos ocultos"

  # 7. árvore do projeto: root:root, go-w,o+rX, como no tools/instalar.sh do PC (o balcão grava como root; o agente lê)
  passo "7: árvore do projeto"
  chown -R root:root "$PROJ" && chmod -R go-w,o+rX "$PROJ" \
    && find "$PROJ" -type d -exec chmod g-s {} + || falha "chown/chmod em $PROJ"

  # 8. Superpowers + Pxpipe + versão do Claude (Tarefa 6)
  passo "8: Superpowers + Pxpipe (instalar_versao.sh)"; instalar_versao || falha "instalar_versao.sh (passo 8)"
  passo "9: revisor"; instalar_revisor || falha "instalar_revisor"
  passo "9b: mensagens entre sessões"; ligar_inbox || falha "ligar_inbox (/root/.claude/settings.json)"

  # 10. managed-mcp: o servidor balcao roda como ROOT, como no PC (sem runuser; caminhos reais, sem o prefixo da raiz falsa)
  passo "10: managed-mcp.json"
  local CC="$RAIZ/etc/claude-code"
  install -d -o root -g root -m 0755 "$CC" || falha "mkdir $CC"
  node -e '
    const [destino, node, proj, nome] = process.argv.slice(1)
    const m = { mcpServers: { balcao: { command: node,
      args: [`${proj}/tools/balcao.js`, "--projeto", nome] } } }
    require("fs").writeFileSync(destino, JSON.stringify(m, null, 2) + "\n")' \
    "$CC/.managed-mcp.json.novo" "$NODE" "${PROJ#"$RAIZ"}" "$NOME" || falha "gerar managed-mcp"
  chown root:root "$CC/.managed-mcp.json.novo" && chmod 0644 "$CC/.managed-mcp.json.novo" \
    && mv -f "$CC/.managed-mcp.json.novo" "$CC/managed-mcp.json" || falha "gravar managed-mcp"

  # 10b. memória gerenciada: o agente sabe que toda gravação no projeto passa pelo balcão (achado E35, 13/12)
  passo "10b: orientação do agente (CLAUDE.md gerenciado)"
  install -o root -g root -m 0644 "$KIT_NUVEM/orientacao.md" "$CC/CLAUDE.md" || falha "gravar $CC/CLAUDE.md"

  # 11. trava.json ao lado, sem ativar (Tarefa 4)
  passo "11: trava.json"
  gerar_trava "${PROJ#"$RAIZ"}" "$NOME" "${KIT#"$RAIZ"}" "$SHA" "$CC/trava.json" || falha "gerar_trava"

  # 12. verificação e troca atômica do managed-settings (Tarefa 5): por último, só ela ativa a trava
  passo "12: verificar_instalacao.sh"
  KIT_SHA="$SHA" VERSAO_FIXADA="$VERSAO_FIXADA_KIT" HOME_ALVO=/root bash "$PECA_VERIFICAR" \
    || falha "verificar_instalacao.sh (a trava não foi ativada)"

  echo "INSTALADO: $NOME (kit $SHA)"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then principal "$@"; exit 0; fi
