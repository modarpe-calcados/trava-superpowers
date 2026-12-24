#!/usr/bin/env bash
# kit_nuvem/instalar_nuvem.sh [<nome>] — Tarefa 3: instala a trava do projeto <nome> no ambiente da nuvem, em ordem.
# Sem <nome> (como o bootstrap chama): o projeto detectado no único clone anexado com config.
# Cada passo só roda se o anterior passou. Ordem: ... → 7b ganchos da porta (/etc/claude-code/porta) → 8 instalar_versao.sh (Tarefa 6, + versao.json) → 9 revisor → 10 managed-mcp →
# 11 trava.json (Tarefa 4, ao lado) → verificar_instalacao.sh (Tarefa 5) por último: só ele troca o managed-settings.
#
# rc 0 = instalado; rc 3 = recusa de entrada (nome inválido, projeto sem config, ambíguo); rc 1 = falha.
#
# TRAVA_RAIZ_TESTE=<pasta>: raiz falsa. Todo caminho de sistema (/home/user, /etc, /srv, /opt) ganha esse prefixo.
#   Só vale com TRAVA_TESTE=1 e a pasta resolvida sob /tmp/ (raiz_teste.sh); senão BLOQUEIO, rc 3.
#   Com raiz falsa: não roda apt-get e não cria usuários (os dois só na nuvem, Tarefa 9).
# KIT_SHA=<40 hex>: commit de onde veio o kit; o bootstrap passa o KIT_COMMIT (padrão, público) ou o HEAD do clone
# (modo clone, só teste): o kit extraído não é repositório git. Ausente: o HEAD do repositório do kit (uso local).
# KN_TESTE_VERSAO / KN_TESTE_VERIFICAR: só COM raiz falsa trocam instalar_versao.sh / verificar_instalacao.sh (stubs
#   do t3_instalar.sh; as peças têm suítes próprias, t6 e t5). Sem raiz falsa são ignorados.
#
# Também pode ser carregado com `source` para usar só a função detectar_projeto (imprime <nome>; sai 4 se nenhum, 3 se ambíguo).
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
# Lista fechada (kit_nuvem/tools_execucao.txt, a mesma do PC): os arquivos de tools/ que o balcão usa em execução.
# Só eles vão para <clone>/tools e só eles são conferidos; testes (*.test.*), sabotagens e notas do kit ficam fora
# (o `npm test` = `node --test` do projeto os acharia). Vale em todo lugar que percorre o tools/ do kit para o projeto.
LISTA_TOOLS="$KIT_NUVEM/tools_execucao.txt"
_lista_linhas() { grep -v -e '^#' -e '^[[:space:]]*$' "$LISTA_TOOLS"; }
# kit_lista: os caminhos da lista (relativos a tools/), separados por NUL
kit_lista() { _lista_linhas | tr '\n' '\0'; }
# kit_pastas: as subpastas que a lista usa (porta, ...), separadas por NUL, a mãe antes das filhas
kit_pastas() { _lista_linhas | awk -F/ '{p=""; for(i=1;i<NF;i++){p=p (i>1?"/":"") $i; print p}}' | LC_ALL=C sort -u | tr '\n' '\0'; }
# na_lista <caminho relativo a tools/>: rc 0 se está na lista
na_lista() { _lista_linhas | grep -qxF -- "$1"; }
# conferir_lista: lista legível e não vazia; cada caminho relativo, sem "." nem "..", arquivo regular (não link) no kit
conferir_lista() {
  local f n=0
  [ -f "$LISTA_TOOLS" ] && [ ! -L "$LISTA_TOOLS" ] || falha "BLOQUEIO: lista do kit ausente: $LISTA_TOOLS"
  while IFS= read -r f; do
    [[ "$f" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*(/[A-Za-z0-9_][A-Za-z0-9._-]*)*$ ]] && [[ "/$f/" != */../* ]] \
      || falha "BLOQUEIO: caminho inválido na lista do kit: '$f'"
    [ -f "$KIT/tools/$f" ] && [ ! -L "$KIT/tools/$f" ] || falha "BLOQUEIO: a lista do kit cita tools/$f, que não é arquivo do kit"
    n=$((n + 1))
  done < <(_lista_linhas)
  [ "$n" -gt 0 ] || falha "BLOQUEIO: lista do kit vazia: $LISTA_TOOLS"
}

# versão fixada (Claude, Superpowers) DENTRO do kit: vem junto com a árvore conferida pelo KIT_SHA256
VERSAO_FIXADA_KIT="$KIT_NUVEM/versao_fixada.json"

# owner/repo em minúsculas, de qualquer forma de remoto: https://github.com/o/r(.git),
# git@github.com:o/r.git, http://local_proxy@127.0.0.1:<porta>/git/o/r (proxy da nuvem).
normalizar_remoto() {
  local u="${1%/}"; u="${u%.git}"; u="${u%/}"
  local repo="${u##*/}" resto="${u%/*}"
  local dono="${resto##*[/:]}"
  [ -n "$repo" ] && [ -n "$dono" ] && [ "$resto" != "$u" ] || return 1
  local n; n=$(printf '%s/%s' "$dono" "$repo" | tr '[:upper:]' '[:lower:]')
  # só dono/nome estrito: uma quebra de linha no remoto (grep -x lê cada linha como padrão) faria casar com uma linha
  # da lista livre, e o texto vai para o log e o CLAUDE.md gerenciado. Fora disso: remoto ilegível.
  [[ "$n" =~ ^[a-z0-9._-]+/[a-z0-9._-]+$ ]] || return 1
  printf '%s\n' "$n"
}

# campo "repo" de uma config do kit, normalizado
repo_da_config() {
  local r
  r=$(node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if (typeof c.repo !== "string") process.exit(1); console.log(c.repo)' "$1" 2>/dev/null) || return 1
  normalizar_remoto "$r"
}

# detectar_projeto: o projeto de $RAIZ/home/user/*. Um repositório git ali (com remoto origin legível) é:
#   - "com config": o remoto bate com o campo repo de um kit_nuvem/projetos/*.json;
#   - "livre": dono/nome está em kit_nuvem/projetos_livres.txt (nunca ganha a trava);
#   - "novo": nenhum dos dois (projeto novo, 20/12: ganha config gerada do próprio repositório).
# Regra: um com config ⇒ ele (os novos ficam sem trava e vão em DETECTADO_IGNORADOS, para o aviso de início: decisão
# do dono, toda sessão abre sem erro); dois ou mais com config ⇒ rc 3 (ambíguo). Nenhum com config: um novo ⇒ ele
# (DETECTADO_NOVO = dono/nome); dois ou mais novos ⇒ rc 3; nenhum ⇒ rc 4 (a sessão não é de projeto com trava).
# Imprime "<nome>" e grava DETECTADO_NOME e DETECTADO_CLONE. Sem remoto (ou ilegível, inclusive fora de dono/nome
# estrito): ignorado, como antes. Mensagens e listas só levam dono/nome, nunca a URL crua do agente.
detectar_projeto() {
  local d url norm cfg nome achados=() clones=() semconfig=() livres=() novos=() novos_repo=()
  DETECTADO_NOVO=""; DETECTADO_IGNORADOS=()
  for d in "$RAIZ"/home/user/*; do
    [ -d "$d" ] && [ ! -L "$d" ] && [ -e "$d/.git" ] || continue
    url=$(git_do_clone -C "$d" config --get remote.origin.url 2>/dev/null) || { semconfig+=("$d (sem remoto origin)"); continue; }
    norm=$(normalizar_remoto "$url") || { semconfig+=("$d (remoto ilegível)"); continue; }
    nome=""
    for cfg in "$KIT_NUVEM"/projetos/*.json; do
      [ -f "$cfg" ] || continue
      [ "$(repo_da_config "$cfg")" = "$norm" ] && { nome="$(basename "$cfg" .json)"; break; }
    done
    if [ -n "$nome" ]; then achados+=("$nome"); clones+=("$d")
    elif grep -v '^#' "$KIT_NUVEM/projetos_livres.txt" | grep -qxF -- "$norm"; then livres+=("$norm")
    else novos+=("$d"); novos_repo+=("$norm"); fi
  done
  if [ "${#achados[@]}" -gt 1 ]; then
    echo "projeto ambíguo: ${#achados[@]} repositórios com config (${clones[*]}); a trava não escolhe" >&2
    return 3
  fi
  if [ "${#achados[@]}" -eq 1 ]; then
    DETECTADO_CLONE="${clones[0]}"; DETECTADO_NOME="${achados[0]}"
    DETECTADO_IGNORADOS=("${novos_repo[@]}")
    printf '%s\n' "${achados[0]}"; return 0
  fi
  if [ "${#novos[@]}" -gt 1 ]; then
    echo "projeto ambíguo: ${#novos[@]} repositórios novos (${novos[*]}); a trava não escolhe" >&2
    return 3
  fi
  if [ "${#novos[@]}" -eq 1 ]; then
    # nome = o do repositório saneado; colide com config do kit (de outro dono) ⇒ <nome>-auto
    nome=$(printf '%s' "${novos_repo[0]##*/}" | sed 's/[^a-z0-9._-]/-/g; s/^[^a-z0-9]*//' | cut -c1-59)
    [ -n "$nome" ] || nome=projeto
    [ -e "$KIT_NUVEM/projetos/$nome.json" ] && nome="$nome-auto"
    DETECTADO_CLONE="${novos[0]}"; DETECTADO_NOME="$nome"; DETECTADO_NOVO="${novos_repo[0]}"
    echo "projeto novo: ${novos_repo[0]} (config gerada do próprio repositório)" >&2
    printf '%s\n' "$nome"; return 0
  fi
  for url in "${livres[@]}"; do echo "projeto livre: $url" >&2; done
  for url in "${semconfig[@]}"; do echo "projeto sem config: $url" >&2; done
  [ "${#livres[@]}${#semconfig[@]}" = 00 ] && echo "projeto sem config: nenhum repositório git em /home/user" >&2
  return 4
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
# "Do kit" = da lista fechada (kit_lista): um arquivo do projeto com o nome de um teste do kit não colide.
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
  done < <(kit_pastas; kit_lista)
  while IFS= read -r -d '' f; do
    na_lista "${f#tools/}" || continue
    cmp -s "$proj/$f" "$kit/$f" || { echo "$f"; return 0; }
  done < <(git_do_clone -C "$proj" ls-files -z -- tools)
}

# kit_confere <tools do kit> <tools do clone>: imprime o primeiro arquivo da lista do kit ausente (ou não regular) ou
# diferente no clone; nada impresso = cada arquivo do kit está lá, idêntico (os do projeto não entram na conta)
kit_confere() {
  local f
  while IFS= read -r -d '' f; do
    { [ -f "$2/$f" ] && [ ! -L "$2/$f" ] && cmp -s "$1/$f" "$2/$f"; } || { echo "tools/$f"; return 0; }
  done < <(kit_lista)
}

# Tarefa 6: Superpowers + Pxpipe fixados e a versão do Claude conferida (numa subshell: as funções e variáveis da
# biblioteca não vazam para cá). Qualquer falha dela já diz "BLOQUEIO: ..." e devolve 1.
instalar_versao() {
  # também grava /etc/claude-code/versao.json (porta de versão) com o que foi instalado e conferido: a cada
  # instalação, então a aprovação sozinha de versão nova (Claude pelo canário, Superpowers com as skills) o regrava
  ( export VERSAO_FIXADA="$VERSAO_FIXADA_KIT" HOME_ALVO=/root
    . "$PECA_VERSAO" || exit 1
    sp=$(instalar_superpowers_pxpipe) || exit 1
    cl=$(conferir_claude_versao) || exit 1
    printf '%s\n' "$sp" "$cl"
    gravar_versao_json "$sp" "$cl" )
}

# Ganchos da porta (tools/porta/porta*.mjs do KIT, sem os *.test.mjs) em /etc/claude-code/porta/, onde o managed
# (trava.modelo.json) os chama: pasta root:root 0755, arquivos root:root 0644 (cópia ao lado + mv, atômico). O que
# não é gancho do kit sai da pasta (gancho tirado do kit, como o porta_canario.mjs, não pode ficar para trás).
instalar_porta() {
  local d="$RAIZ/etc/claude-code/porta" f b n=0
  install -d -o root -g root -m 0755 "$RAIZ/etc/claude-code" "$d" && [ -d "$d" ] && [ ! -L "$d" ] \
    && chown root:root "$d" && chmod 0755 "$d" || { echo "BLOQUEIO: pasta $d" >&2; return 1; }
  for f in "$KIT/tools/porta"/porta*.mjs; do
    b=${f##*/}
    case $b in *.test.mjs) continue ;; esac
    [ -f "$f" ] && [ ! -L "$f" ] || { echo "BLOQUEIO: gancho do kit não é arquivo comum: $f" >&2; return 1; }
    install -o root -g root -m 0644 "$f" "$d/.$b.novo" && mv -f "$d/.$b.novo" "$d/$b" \
      || { rm -f "$d/.$b.novo"; echo "BLOQUEIO: não copiei $b" >&2; return 1; }
    n=$((n + 1))
  done
  [ "$n" -ge 4 ] || { echo "BLOQUEIO: só $n gancho(s) em $KIT/tools/porta" >&2; return 1; }
  for f in "$d"/* "$d"/.[!.]*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    b=${f##*/}
    case $b in porta*.mjs) case $b in *.test.mjs) ;; *) [ -f "$KIT/tools/porta/$b" ] && [ ! -L "$f" ] && continue ;; esac ;; esac
    rm -rf -- "$f" || return 1
  done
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
# Tarefa 4: gerar_trava <clone> <nome> <kit> <sha> <destino> <node> <config> — trava.json (root 0644) a partir de
# managed/trava.modelo.json, caminhos como o agente os vê. Quando o projeto É o kit, as entradas com @KIT@ saem
# (senão o agente nem leria o próprio projeto) e kit_nuvem/ entra nas pastas fechadas. @NODE@ = o node resolvido
# (o mesmo do managed-mcp; /usr/bin/node pode não existir). Não ativa nada.
gerar_trava() {
  local clone="$1" nome="$2" kit="$3" sha="$4" dest="$5" node="$6" cfg="$7"
  [ -n "$node" ] && [ -x "$node" ] || { echo "BLOQUEIO: node inválido para os hooks: $node" >&2; return 1; }
  [ -f "$cfg" ] || { echo "BLOQUEIO: config do projeto ausente para a trava: $cfg" >&2; return 1; }
  node -e '
    const fs = require("fs"); const [modelo, clone, nome, kit, sha, saida, node, cfgArq] = process.argv.slice(1)
    const tira = clone === kit
    // @FECHADO@: só o método fica trancado no clone = pastas de código e de testes da config + tools/ (balcão do kit)
    // + .git + wrangler.toml + docs/planos (destino do registrar_plano: aberto, o agente trocaria a pasta por um link
    // no meio da revisão) + o que muda como o código roda ou o que a sessão carrega (os PROIBIDOS do config_projeto).
    // O resto do projeto (docs, outros arquivos da raiz) fica livre. Pasta-mãe de fechado não é renomeável: o sandbox
    // nativo "pina" (vira ponto de montagem) todo ancestral de caminho protegido. Projeto = kit: kit_nuvem/ também.
    const cfg = JSON.parse(fs.readFileSync(cfgArq, "utf8"))
    if (!Array.isArray(cfg.codigo) || !cfg.testes || typeof cfg.testes.pasta !== "string") { console.error("config com pasta inválida"); process.exit(1) }
    const norm = (p) => {
      if (typeof p !== "string" || !/^[A-Za-z0-9._\/-]+$/.test(p) || p.startsWith("/") || p.split("/").includes("..")) return null
      const n = require("path").posix.normalize(p).replace(/\/+$/, "")
      return n && n !== "." ? n : null
    }
    const fixos = ["tools", ".git", "wrangler.toml", "docs/planos", ".claude", ".github", ".mcp.json", "CLAUDE.md",
      "node_modules", "package.json", "package-lock.json", ".npmrc", ...(tira ? ["kit_nuvem"] : [])]
    const rel = [...cfg.codigo, cfg.testes.pasta].map(norm)
    if (rel.some((p) => p === null)) { console.error("config com pasta inválida"); process.exit(1) }
    const fechados = [...new Set([...rel, ...fixos])].map((p) => clone + "/" + p)
    const troca = (v) => {
      if (typeof v === "string") return v.replaceAll("@RAIZ@", clone).replaceAll("@PROJETO@", nome)
        .replaceAll("@SHA@", sha).replaceAll("@KIT@", kit).replaceAll("@NODE@", node)
      if (Array.isArray(v)) return v.filter((x) => !(tira && typeof x === "string" && x.includes("@KIT@")))
        .flatMap((x) => typeof x === "string" && x.includes("@FECHADO@") ? fechados.map((f) => x.replaceAll("@FECHADO@", f)) : [x]).map(troca)
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, troca(x)]))
      return v
    }
    const t = troca(JSON.parse(fs.readFileSync(modelo, "utf8")))
    const txt = JSON.stringify(t, null, 2) + "\n"
    const sobra = txt.match(/@[A-Z]+@/); if (sobra) { console.error("marcador sem valor: " + sobra[0]); process.exit(1) }
    fs.writeFileSync(saida, txt)' "$KIT_NUVEM/managed/trava.modelo.json" "$clone" "$nome" "$kit" "$sha" "$dest.novo" "$node" "$cfg" \
    && chown root:root "$dest.novo" && chmod 0644 "$dest.novo" && mv -f "$dest.novo" "$dest" \
    || { rm -f "$dest.novo"; return 1; }
}

# Endereço da ponte: só https://<host com ponto>/mcp, minúsculo, sem porta, usuário, query nem nada em volta.
url_da_ponte_ok() {
  local LC_ALL=C r='[a-z0-9]([a-z0-9-]*[a-z0-9])?'
  [ "${#1}" -le 253 ] && [[ "$1" =~ ^https://($r\.)+[a-z]([a-z0-9-]*[a-z0-9])?/mcp$ ]]
}
# Declara a ponte do navegador do dono como confiável no modo automático (managed/ponte_navegador.json, autoMode.environment).
# O kit é público: o endereço vem de PONTE_NAVEGADOR_URL (setup script, privado) e nunca aparece em mensagem.
# Sem a variável: avisa e segue. Erro: rc 1 e o motivo em PONTE_ERRO. Nos dois casos não sobra declaração anterior.
# Drop-in gerenciado, e não /root/.claude/settings.json: com CLAUDE_CODE_REMOTE=true o Claude ignora o autoMode do usuário.
# Vale com trava e em sessão livre (o bootstrap só tira o managed-settings.json). Ação sensível segue exigindo o ok do dono.
declarar_ponte() {
  local d="$RAIZ/etc/claude-code/managed-settings.d" u="${PONTE_NAVEGADOR_URL:-}" f m
  f="$d/50-ponte-navegador.json"
  if [ -z "$u" ]; then
    PONTE_ERRO="não apaguei a declaração anterior"; rm -f "$f" || return 1
    echo "AVISO: ponte do navegador não declarada: o setup script não exporta PONTE_NAVEGADOR_URL" >&2; return 0
  fi
  if ! url_da_ponte_ok "$u"; then rm -f "$f"; PONTE_ERRO="PONTE_NAVEGADOR_URL não é https://<host>/mcp simples"; return 1; fi
  PONTE_ERRO="não gravei em managed-settings.d"
  m="$(cat "$KIT_NUVEM/managed/ponte_navegador.json")" && install -d -o root -g root -m 0755 "$RAIZ/etc/claude-code" "$d" \
    && printf '%s\n' "${m//@PONTE_URL@/$u}" > "$f.novo" && chown root:root "$f.novo" && chmod 0644 "$f.novo" && mv -f "$f.novo" "$f" \
    || { rm -f "$f.novo"; return 1; }
}

principal() {
  # sem argumento (é assim que o bootstrap chama: o setup é um só para todo projeto) ⇒ o projeto do único clone
  # anexado que tem config, ou do único projeto novo (config gerada); nenhum ⇒ rc 4 (o bootstrap libera a sessão);
  # mais de um ⇒ rc 3 (recusa, bloqueio fica). Veja detectar_projeto.
  # Com nome pedido e nada casando é recusa (rc 3). Argumento vazio NÃO é ausência.
  local NOME
  if [ "$#" -eq 0 ]; then
    detectar_projeto >/dev/null || {
      local c=$?   # rc 4 = sessão livre: só a ponte é declarada, e falhar nisso não bloqueia a sessão
      [ "$c" -ne 4 ] || declarar_ponte || echo "AVISO: ponte do navegador não declarada (sessão livre segue): $PONTE_ERRO" >&2
      exit "$c"; }
    NOME="$DETECTADO_NOME"
  else NOME="$1"; fi
  [[ "$NOME" =~ ^[a-z0-9][a-z0-9._-]{0,63}$ ]] || recusa "nome de projeto inválido: '$NOME'"
  [ "$(id -u)" -eq 0 ] || falha "rode como root"
  # com nome pedido, só projeto com config no kit (projeto novo é só pela detecção, sem argumento)
  [ -n "${DETECTADO_NOVO:-}" ] || [ -f "$KIT_NUVEM/projetos/$NOME.json" ] || recusa "projeto sem config no kit: $NOME"
  conferir_lista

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
  local ign; for ign in "${DETECTADO_IGNORADOS[@]}"; do echo "ignorado pela trava (sem config, ao lado de $NOME): $ign"; done
  conferir_git_do_clone "$PROJ"
  local colide; colide=$(tools_colisao "$PROJ" "$KIT")
  [ -z "$colide" ] || bloqueio "o tools/ do projeto colide com o balcão do kit em $colide. O balcão vive em $PROJ/tools, como no PC, ao lado dos arquivos próprios do projeto, mas não por cima deles: renomeie esse caminho no projeto e rode de novo."

  # 3. config do projeto: sem o campo repo, raiz = o clone; validada pelo mesmo validador do PC
  passo "3: config do projeto"
  local ETC_P="$RAIZ/etc/balcao/projetos"
  install -d -o root -g root -m 0755 "$RAIZ/etc" "$RAIZ/etc/balcao" "$ETC_P" || falha "mkdir $ETC_P"
  local tmpcfg="$ETC_P/.$NOME.json.novo"
  # projeto novo: a config sai do próprio repositório (gerar_config.mjs, só leitura e sem seguir link) no molde das
  # do kit; os avisos do gerador e do alvo vão para AVISOS_NOVO (aviso de início, passo 10b) e para o bootstrap.log
  local origem="$KIT_NUVEM/projetos/$NOME.json" AVISOS_NOVO="" alvo gerada=""
  if [ -n "${DETECTADO_NOVO:-}" ]; then
    if alvo=$(git_do_clone -C "$PROJ" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null) && [ "${alvo#origin/}" != "$alvo" ]; then
      alvo="${alvo#origin/}"
    elif alvo=$(git_do_clone -C "$PROJ" symbolic-ref --short HEAD 2>/dev/null); then
      AVISOS_NOVO="AVISO: o clone não tem o ramo padrão do remoto (origin/HEAD): alvo = o ramo atual, $alvo"$'\n'
    else
      alvo=main; AVISOS_NOVO="AVISO: o clone não tem o ramo padrão do remoto (origin/HEAD) nem ramo atual: alvo = main"$'\n'
    fi
    gerada=$(mktemp "$ETC_P/.$NOME.gerada.XXXXXX") || falha "mktemp config gerada"
    local avg; avg=$(node "$KIT_NUVEM/gerar_config.mjs" "$PROJ" "$DETECTADO_NOVO" "$alvo" 2>&1 >"$gerada") \
      || { rm -f "$gerada"; falha "gerar_config.mjs falhou: $avg"; }
    [ -z "$avg" ] || AVISOS_NOVO+="$avg"$'\n'
    origem="$gerada"
    echo "projeto novo: config gerada de $DETECTADO_NOVO (alvo $alvo)"
    [ -z "$AVISOS_NOVO" ] || printf '%s' "$AVISOS_NOVO"
  else  # cadastrado no kit: tem de trazer o ponto revisado de onde a trava confere a história (o formato é do validador)
    node -e 'process.exit("desde" in JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")) ? 0 : 1)' "$origem" \
      || falha "projeto $NOME sem \"desde\" no kit (kit_nuvem/projetos/$NOME.json): ponha o commit revisado do alvo"
  fi
  node -e '
    const fs = require("fs"); const [kit, destino, raiz, claude, node] = process.argv.slice(1)
    const c = JSON.parse(fs.readFileSync(kit, "utf8")); delete c.repo
    c.raiz = raiz; c.claude = claude
    // o balcão só aceita teste = [node dele] (+ opções da lista branca A3.5), pelo realpath; "node" vira o caminho
    // absoluto, como nas rodadas do PC
    if (Array.isArray(c.teste) && c.teste[0] === "node") c.teste[0] = node
    fs.writeFileSync(destino, JSON.stringify(c, null, 2) + "\n")' \
    "$origem" "$tmpcfg" "$PROJ" "$RAIZ/root/.claude" "$NODE" || { [ -z "$gerada" ] || rm -f "$gerada"; falha "gerar config"; }
  [ -z "$gerada" ] || rm -f "$gerada"
  chown root:root "$tmpcfg" && chmod 0644 "$tmpcfg" || falha "chown/chmod config"
  local v; v=$(node "$KIT/tools/config_projeto.mjs" "$tmpcfg")
  [ "$v" = OK ] || { rm -f "$tmpcfg"; falha "config_projeto.mjs recusou a config: $v"; }
  mv -f "$tmpcfg" "$ETC_P/$NOME.json" || falha "mv config"
  if [ -n "${DETECTADO_NOVO:-}" ]; then
    cat "$ETC_P/$NOME.json"
    # registro: o bootstrap reescreve o log antes de chamar o instalador, então o acréscimo fica
    install -d -o root -g root -m 0755 "$RAIZ/var" "$RAIZ/var/lib" "$RAIZ/var/lib/balcao" || falha "mkdir /var/lib/balcao"
    { echo "projeto novo: $DETECTADO_NOVO → $NOME (config gerada)"
      cat "$ETC_P/$NOME.json"; printf '%s' "$AVISOS_NOVO"; } >> "$RAIZ/var/lib/balcao/bootstrap.log" || falha "gravar bootstrap.log"
  fi

  # 4. balcão: tools/ do KIT (nunca do repositório do agente) em <clone>/tools, como no PC ($RAIZ/tools/balcao.js;
  #    RAIZ do balcao.js = pasta acima dele = o clone), AO LADO do tools/ próprio do projeto, se houver: só os
  #    caminhos do kit são escritos (sem colisão, conferido no passo 2), nada do projeto é apagado nem trocado.
  #    Arquivo a arquivo, a cada instalação: confere com o kit = fica; ausente ou diferente = recopiado (cópia ao
  #    lado + mv, atômico). Arquivos e pastas do kit (e o próprio tools/) ficam root:root sem escrita de
  #    grupo/outros; os do projeto ficam como estão. /opt/balcao/<sha> não é mais usado (desenho do PC).
  #    Só a lista fechada (kit_lista) vai para o clone: testes e sabotagens do kit ficam fora do projeto.
  passo "4: balcão do kit em $PROJ/tools"
  local f d trocados=0 apagados=0
  install -d -o root -g root -m 0755 "$PROJ/tools" || falha "BLOQUEIO: criar $PROJ/tools"
  # sobra de instalação antiga (que copiava o tools/ inteiro): sai do clone o arquivo que existe no kit, NÃO está
  # na lista, é igual ao do kit e não é versionado no projeto; depois as pastas do kit fora da lista que ficaram
  # vazias. Nunca arquivo do projeto (diferente do kit, ou versionado).
  while IFS= read -r -d '' f; do
    na_lista "$f" && continue
    [ -f "$PROJ/tools/$f" ] && [ ! -L "$PROJ/tools/$f" ] && cmp -s "$KIT/tools/$f" "$PROJ/tools/$f" || continue
    git_do_clone -C "$PROJ" ls-files --error-unmatch -- "tools/$f" >/dev/null 2>&1 && continue
    rm -f -- "$PROJ/tools/$f" || falha "BLOQUEIO: apagar a sobra antiga $PROJ/tools/$f"
    apagados=$((apagados + 1))
  done < <(cd "$KIT/tools" && find . -type f -printf '%P\0')
  while IFS= read -r d; do
    kit_pastas | tr '\0' '\n' | grep -qxF -- "$d" && continue
    [ -d "$PROJ/tools/$d" ] && [ ! -L "$PROJ/tools/$d" ] && rmdir -- "$PROJ/tools/$d" 2>/dev/null || true
  done < <(cd "$KIT/tools" && find . -mindepth 1 -type d -printf '%P\n' | LC_ALL=C sort -r)
  [ "$apagados" = 0 ] || echo "balcão em $PROJ/tools: $apagados arquivo(s) de teste/sobra do kit apagado(s) (instalação antiga)"
  while IFS= read -r -d '' d; do
    install -d -o root -g root -m 0755 "$PROJ/tools/$d" || falha "BLOQUEIO: criar $PROJ/tools/$d"
  done < <(kit_pastas)
  while IFS= read -r -d '' f; do
    if [ -f "$PROJ/tools/$f" ] && [ ! -L "$PROJ/tools/$f" ] && cmp -s "$KIT/tools/$f" "$PROJ/tools/$f"; then continue; fi
    local modo=0644; [ -x "$KIT/tools/$f" ] && modo=0755
    local novo="$PROJ/tools/$f.balcao-novo.$$"
    { install -o root -g root -m "$modo" "$KIT/tools/$f" "$novo" && mv -f "$novo" "$PROJ/tools/$f"; } \
      || { rm -f "$novo"; falha "BLOQUEIO: copiar tools/$f do kit para $PROJ/tools"; }
    trocados=$((trocados + 1))
  done < <(kit_lista)   # passo 4: só a lista fechada
  while IFS= read -r -d '' f; do
    chown root:root "$PROJ/tools/$f" && chmod go-w "$PROJ/tools/$f" || falha "BLOQUEIO: chown/chmod de $PROJ/tools/$f"
  done < <(printf '.\0'; kit_pastas; kit_lista)
  local difere; difere=$(kit_confere "$KIT/tools" "$PROJ/tools")
  [ -z "$difere" ] || falha "BLOQUEIO: $PROJ/$difere difere do kit depois da cópia"
  if [ "$trocados" = 0 ]; then echo "balcão em $PROJ/tools já confere com o kit"; else echo "balcão em $PROJ/tools: $trocados arquivo(s) do kit copiado(s)"; fi
  # Os arquivos do kit ficam fora do git do projeto: senão o entregar recusa "árvore suja" e um commit LIVRES
  # levaria o balcão para dentro do projeto. Um bloco marcado no info/exclude lista CADA arquivo da lista do kit (não
  # /tools/ inteiro: um arquivo novo do projeto em tools/ continua visível e commitável); o bloco é refeito a cada
  # instalação, e a linha /tools/ da instalação antiga sai.
  # (o caminho já foi conferido por conferir_git_do_clone: info/exclude de um .git de verdade, sem links)
  local EXCL="$EXCL_CLONE" INI='# >>> balcão (kit_nuvem): arquivos do kit em tools/' FIM='# <<< balcão (kit_nuvem)'
  mkdir -p "$(dirname "$EXCL")" && {
    { [ -f "$EXCL" ] && awk -v i="$INI" -v f="$FIM" '$0==i{d=1;next} $0==f{d=0;next} !d && $0!="/tools/"' "$EXCL"
      echo "$INI"; (kit_lista | tr '\0' '\n' | sed 's#^#/tools/#' | LC_ALL=C sort); echo "$FIM"
    } > "$EXCL.balcao-novo.$$" && mv -f "$EXCL.balcao-novo.$$" "$EXCL"; } \
    || { rm -f "$EXCL.balcao-novo.$$"; falha "BLOQUEIO: gravar os arquivos do kit em $EXCL"; }

  # 5. usuário balcao (sem login; o balcão grava como ele) e /srv/balcao-pareceres/<nome> root:root 0700, pelo
  #    NOME da config (o --projeto, que o balcao.js usa: NOME_CONFIG), não pelo basename do clone. Na nuvem o
  #    Claude roda como root: quem segura o agente é o sandbox + as permissões gerenciadas (Tarefa 4).
  passo "5: usuário balcao e pasta de pareceres"
  if ! id -u balcao >/dev/null 2>&1; then
    [ -z "$RAIZ" ] || falha "usuário balcao não existe e com raiz falsa não se criam usuários (só na nuvem, Tarefa 9)"
    useradd -r -M -d /nonexistent -s "$(command -v nologin || echo /usr/sbin/nologin)" balcao || falha "criar o usuário balcao"
  fi
  # balcao-deploy: só o publicar roda como ele (o código do agente, como balcao, não lê o env nem o HOME do deploy).
  if ! id -u balcao-deploy >/dev/null 2>&1; then
    [ -z "$RAIZ" ] || falha "usuário balcao-deploy não existe e com raiz falsa não se criam usuários (só na nuvem, Tarefa 9)"
    useradd -r -M -d /nonexistent -s "$(command -v nologin || echo /usr/sbin/nologin)" balcao-deploy || falha "criar o usuário balcao-deploy"
  fi
  local PA="$RAIZ/srv/balcao-pareceres/$NOME"
  mkdir -p "$PA" && chown -R root:root "$PA" && chmod 0700 "$PA" || falha "criar $PA (root:root 0700)"

  # 7. árvore do projeto: root:root, go-w,o+rX, como no PC (o balcão grava como root; o agente lê)
  passo "7: árvore do projeto"
  chown -R root:root "$PROJ" && chmod -R go-w,o+rX "$PROJ" \
    && find "$PROJ" -type d -exec chmod g-s {} + || falha "chown/chmod em $PROJ"

  # 7a. safe.directory de SISTEMA para o projeto (raiz e raiz/.git): o balcão roda a suíte como o usuário balcao e o
  #     repo é do root; um teste do projeto que limpa GIT_* e troca o HOME (ex.: git clone --shared da raiz) só vê a
  #     config de sistema (achado da prova real na estoque-piloto). Só acrescenta o que falta: idempotente.
  passo "7a: safe.directory do projeto em /etc/gitconfig"
  local GC="$RAIZ/etc/gitconfig" sd
  for sd in "${PROJ#"$RAIZ"}" "${PROJ#"$RAIZ"}/.git"; do
    git config --file "$GC" --fixed-value --get-all safe.directory "$sd" >/dev/null 2>&1 \
      || git config --file "$GC" --add safe.directory "$sd" || falha "gravar safe.directory $sd em $GC"
  done
  chown root:root "$GC" && chmod 0644 "$GC" || falha "chown/chmod de $GC"

  # 7b. ganchos da porta (antes do versao.json, que o porta_versao.mjs lê)
  passo "7b: ganchos da porta em /etc/claude-code/porta"; instalar_porta || falha "instalar_porta (passo 7b)"
  # 8. Superpowers + Pxpipe + versão do Claude (Tarefa 6) + /etc/claude-code/versao.json
  passo "8: Superpowers + Pxpipe + versao.json (instalar_versao.sh)"; instalar_versao || falha "instalar_versao.sh (passo 8)"
  passo "9: revisor"; instalar_revisor || falha "instalar_revisor"
  passo "9b: mensagens entre sessões"; ligar_inbox || falha "ligar_inbox (/root/.claude/settings.json)"
  passo "9c: ponte do navegador (autoMode)"; declarar_ponte || falha "declarar_ponte: $PONTE_ERRO"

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
  # aviso de início: orientacao.md + o que esta sessão tem de diferente (config gerada, repositórios ignorados)
  local md="$CC/.CLAUDE.md.novo"
  { cat "$KIT_NUVEM/orientacao.md"
    if [ -n "${DETECTADO_NOVO:-}" ]; then
      printf '\n## Config deste projeto gerada automaticamente\n\n'
      printf 'O repositório %s não tinha config no kit: a trava foi ligada com a config gerada abaixo (%s).\n' \
        "$DETECTADO_NOVO" "/etc/balcao/projetos/$NOME.json"
      printf 'Se ela não descreve o projeto (pasta de testes, padrão, pastas de código), diga ao humano: o certo é\n'
      printf 'cadastrar a config em kit_nuvem/projetos/ do trava-superpowers. Não contorne a trava.\nSem esse cadastro, com o ponto `desde`, mcp__balcao__juntar_principal e mcp__balcao__publicar recusam neste projeto: avise o humano no começo do trabalho.\n\n```json\n'
      cat "$ETC_P/$NOME.json"; printf '```\n'
      [ -z "$AVISOS_NOVO" ] || { printf '\nAvisos da geração:\n\n'; printf '%s' "$AVISOS_NOVO" | sed 's/^AVISO: /- /'; }
    fi
    if [ "${#DETECTADO_IGNORADOS[@]}" -gt 0 ]; then
      printf '\n## Repositórios ignorados pela trava\n\n'
      printf 'A trava está ligada só em %s. Estes repositórios anexados não têm config e ficaram SEM trava\n' "$NOME"
      printf '(decisão do dono: a sessão abre sem erro). Não trabalhe neles sem avisar o humano:\n\n'
      printf -- '- %s\n' "${DETECTADO_IGNORADOS[@]}"
    fi
  } > "$md" || falha "gerar $CC/CLAUDE.md"
  chown root:root "$md" && chmod 0644 "$md" && mv -f "$md" "$CC/CLAUDE.md" || { rm -f "$md"; falha "gravar $CC/CLAUDE.md"; }

  # 11. trava.json ao lado, sem ativar (Tarefa 4)
  passo "11: trava.json"
  gerar_trava "${PROJ#"$RAIZ"}" "$NOME" "${KIT#"$RAIZ"}" "$SHA" "$CC/trava.json" "$NODE" "$ETC_P/$NOME.json" || falha "gerar_trava"

  # 12. verificação e troca atômica do managed-settings (Tarefa 5): por último, só ela ativa a trava
  passo "12: verificar_instalacao.sh"
  KIT_SHA="$SHA" VERSAO_FIXADA="$VERSAO_FIXADA_KIT" HOME_ALVO=/root bash "$PECA_VERIFICAR" \
    || falha "verificar_instalacao.sh (a trava não foi ativada)"

  echo "INSTALADO: $NOME (kit $SHA)"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then principal "$@"; exit 0; fi
