#!/usr/bin/env bash
# instalar_versao.sh - Tarefa 6 do PLANO_INSTALACAO_NUVEM: Superpowers e Pxpipe fixados no ambiente "Código (trava)".
# Biblioteca: a Tarefa 3 (instalar_nuvem.sh) faz ". kit_nuvem/instalar_versao.sh" e chama, nesta ordem:
#   instalar_superpowers_pxpipe   -> imprime SP_VERSAO=, SP_ARVORE=, SP_DIR=, PX_VERSAO= (para o instalacao.ok)
#   conferir_claude_versao        -> imprime CLAUDE_VERSAO=
#   gravar_versao_json "<saída do 1º>" "<saída do 2º>" -> grava /etc/claude-code/versao.json (o que a porta
#                                    tools/porta/porta_versao.mjs lê), root 0644. Roda a cada instalação, então a
#                                    aprovação sozinha de versão nova (Claude ou Superpowers) também o regrava.
# Qualquer falha: mensagem "BLOQUEIO: ..." no stderr e código 1 (falha fechada; quem chama mantém o bloqueio).
#
# Como o ambiente Default já faz: pxpipe-proxy@0.18.4 pelo npm, atalho /usr/local/bin/claude-comprimido e plugin
# superpowers do marketplace obra/superpowers-marketplace. A diferença: a árvore do plugin instalado é conferida
# contra superpowers.arvore_sha256 do versao_fixada.json do kit_pc (mesmo algoritmo do arvoreSha de
# kit_pc/porta_versao.mjs). Na versão fixada a árvore tem de bater; versão nova (string N.N.N) é aprovada sozinha
# se tem as skills da trava e fica no histórico /var/lib/balcao/superpowers.aprovada. Senão bloqueia, sem claude-comprimido.
# Ignora só o diretório <plugin>/.in_use do topo (o claude grava ali um marcador por processo enquanto roda).
#
# Versão do Claude (decisão do Ewerton, substitui o "padrão: bloqueia" do plano): se a versão difere da última
# aprovada (/var/lib/balcao/claude_versao.aprovada; na primeira vez, claude.versao do versao_fixada.json), roda o
# canário ($CANARIO, padrão kit_nuvem/verificar_instalacao.sh da Tarefa 5). Passou -> grava a nova como aprovada e
# segue sem chamar ninguém. Falhou ou não existe -> bloqueia.
#
# Variáveis: VERSAO_FIXADA (obrigatória: caminho do versao_fixada.json do kit_pc), TRAVA_RAIZ_TESTE (raiz falsa:
# prefixa todo caminho de sistema; com ela, CLAUDE_BIN e NPM_BIN falsos são obrigatórios), HOME_ALVO (dono do
# plugin, padrão $HOME), CLAUDE_BIN, NPM_BIN, NODE, CANARIO.

PX_VERSAO_FIXA=0.18.4
INSTALAR_VERSAO_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PORTA_VERSAO_MJS=${PORTA_VERSAO_MJS:-$INSTALAR_VERSAO_DIR/../tools/porta/porta_versao.mjs}

_bloq() { echo "BLOQUEIO: $*" >&2; return 1; }

# com raiz falsa, nunca chamar o claude/npm de verdade (instalariam em /opt e no HOME da coordenadora)
_conferir_falsos() {
  [ -z "${TRAVA_RAIZ_TESTE:-}" ] && return 0
  local v
  for v in "$@"; do
    [ -n "${!v:-}" ] || { _bloq "raiz falsa (TRAVA_RAIZ_TESTE) sem $v falso: recuso instalar de verdade"; return 1; }
  done
}

# lê versao_fixada.json (sem link simbólico, chaves exatas, formatos conferidos) -> FIX_CLAUDE_VERSAO FIX_SP_VERSAO FIX_SP_ARVORE
_ler_fixado() {
  local arq=${VERSAO_FIXADA:-} linha
  [ -n "$arq" ] || { _bloq "VERSAO_FIXADA não definido (caminho do versao_fixada.json do kit_pc)"; return 1; }
  { [ -f "$arq" ] && [ ! -L "$arq" ]; } || { _bloq "versao_fixada.json ausente ou link simbólico: $arq"; return 1; }
  linha=$("${NODE:-node}" -e '
const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
const so=(o,k)=>o!==null&&typeof o==="object"&&!Array.isArray(o)&&JSON.stringify(Object.keys(o).sort())===JSON.stringify(k);
if(!so(v,["claude","superpowers"])||!so(v.claude,["ferramentas_sha256","sha256","versao"])||!so(v.superpowers,["arvore_sha256","versao"]))throw new Error("campos");
const c=v.claude,p=v.superpowers,h=(x)=>typeof x==="string"&&/^[0-9a-f]{64}$/.test(x);
if(typeof c.versao!=="string"||!/^[0-9]+\.[0-9]+\.[0-9]+ \(Claude Code\)$/.test(c.versao)||!h(c.sha256)||!h(c.ferramentas_sha256)
  ||typeof p.versao!=="string"||!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(p.versao)||!h(p.arvore_sha256))throw new Error("formato");
process.stdout.write([c.versao,p.versao,p.arvore_sha256].join("\t"));' "$arq" 2>/dev/null) \
    || { _bloq "versao_fixada.json inválido (campos ou formato): $arq"; return 1; }
  IFS=$'\t' read -r FIX_CLAUDE_VERSAO FIX_SP_VERSAO FIX_SP_ARVORE <<< "$linha"
}

# sha canônico da árvore: linhas "<sha256>  ./<caminho>" ordenadas pelos bytes do caminho; sha256 do texto.
# Igual ao arvoreSha do kit_pc/porta_versao.mjs (link para diretório ou nome estranho -> erro ou divergência = bloqueio).
arvore_superpowers() (
  set -o pipefail
  cd "$1" 2>/dev/null || exit 1
  find . -path ./.in_use -prune -o ! -type d -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum | sha256sum | cut -c1-64
)

# o mesmo atalho do ambiente Default (recusa rodar sem o Superpowers; passa o claude pelo pxpipe)
_escrever_comprimido() {
  cat > "$1" <<'EOF'
#!/bin/bash
# Roda um agente do Claude pelo Pxpipe (modo warp). Sem Superpowers, instala antes; se não conseguir, recusa.
: "${HOME:=/root}"; export HOME
if [ ! -d "$HOME/.claude/plugins/cache/superpowers-marketplace/superpowers" ]; then
  claude plugin marketplace add obra/superpowers-marketplace >/dev/null 2>&1
  claude plugin install superpowers@superpowers-marketplace >/dev/null 2>&1
  [ -d "$HOME/.claude/plugins/cache/superpowers-marketplace/superpowers" ] || { echo "RECUSADO: Superpowers não instalado nesta máquina" >&2; exit 3; }
fi
# O Pxpipe precisa do certificado da rede da nuvem; quem chama com ambiente enxuto (o revisor da trava) não o traz.
[ -n "${NODE_EXTRA_CA_CERTS:-}" ] || { [ -r /root/.ccr/ca-bundle.crt ] && export NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt; }
# Modelos comprimidos: o Pxpipe 0.18.4 não traz o Opus 5.6 na lista. O 5.5 fica porque o revisor da trava usa.
export PXPIPE_MODELS=claude-fable-5,claude-opus-5-6,claude-opus-5-5,gemini
if ! curl -s --noproxy '*' -o /dev/null http://127.0.0.1:47821/; then
  nohup pxpipe >/tmp/pxpipe.log 2>&1 &
  for i in $(seq 1 40); do curl -s --noproxy '*' -o /dev/null http://127.0.0.1:47821/ && break; sleep 0.5; done
fi
export NO_PROXY=localhost,127.0.0.1,::1 no_proxy=localhost,127.0.0.1,::1
extra=()
[[ " $* " == *" --model "* ]] || extra+=(--model claude-opus-5-6)
[[ " $* " == *" --effort "* ]] || extra+=(--effort high)
exec pxpipe warp -- claude "${extra[@]}" "$@"
EOF
}

# Superpowers numa versão que não é a fixada (decisão do Ewerton, 13/12/2026, mesma regra do conferir_claude_versao):
# superpowers.aprovada é histórico, uma linha "<versao>\t<arvore>" por versão, só acrescenta. Versão já no
# histórico com a mesma árvore -> ok sem regravar; com outra árvore -> bloqueia (mesmo que outra versão tenha vindo depois);
# senão confere que as skills que a trava usa existem e acrescenta a linha nova no fim (tmp de mktemp + mv).
# O registro e a pasta dele: dono root (na raiz falsa, quem roda o teste), sem escrita de grupo/outros; senão bloqueia.
_dono_modo_ok() { # <caminho> <uid esperado>
  [ "$(stat -c %u -- "$1" 2>/dev/null)" = "$2" ] && [ $(( 0$(stat -c %a -- "$1") & 022 )) -eq 0 ]
}
# v10 A: as Skills que a trava cobra, uma lista só. t6_versao.sh confere que toda Skill citada em tools/porta/*.mjs e no
# balcao.js está aqui. Fora dela, de propósito: writing-skills e diagnosing-superpowers.
SKILLS_DA_TRAVA="using-superpowers brainstorming writing-plans using-git-worktrees executing-plans subagent-driven-development \
dispatching-parallel-agents test-driven-development systematic-debugging requesting-code-review receiving-code-review \
verification-before-completion finishing-a-development-branch"
_aprovar_superpowers_nova() {
  local spv=$1 a=$2 ip=$3 arq=$4 aa s t d u=0
  d=$(dirname "$arq"); [ -z "${TRAVA_RAIZ_TESTE:-}" ] || u=$(id -u)
  if [ -e "$d" ] || [ -L "$d" ]; then
    _dono_modo_ok "$d" "$u" || { _bloq "superpowers.aprovada: pasta $d com dono ou modo errado (quero uid $u, sem escrita de grupo/outros)"; return 1; }
  fi
  if [ -e "$arq" ] || [ -L "$arq" ]; then
    { [ -f "$arq" ] && [ ! -L "$arq" ]; } || { _bloq "superpowers.aprovada não é arquivo comum: $arq"; return 1; }
    _dono_modo_ok "$arq" "$u" || { _bloq "superpowers.aprovada com dono ou modo errado (quero uid $u, sem escrita de grupo/outros): $arq"; return 1; }
    aa=$(awk -F'\t' -v v="$spv" '$1==v{print $2; exit}' "$arq") || { _bloq "não li $arq"; return 1; }
    if [ -n "$aa" ]; then
      [ "$aa" = "$a" ] && return 0
      _bloq "versão: Superpowers $spv já aprovada com outra árvore ($aa; instalável $a): mesma versão, conteúdo diferente"
      return 1
    fi
  fi
  for s in $SKILLS_DA_TRAVA; do
    [ -f "$ip/skills/$s/SKILL.md" ] || { _bloq "Superpowers nova $spv sem a skill $s; não instalei o claude-comprimido"; return 1; }
  done
  { [ -d "$d" ] || install -d -m 0755 "$d"; } && t=$(mktemp "$arq.XXXXXX") \
    && { if [ -f "$arq" ]; then awk 1 "$arq"; fi; printf '%s\t%s\n' "$spv" "$a"; } > "$t" && chmod 0644 "$t" && mv -f "$t" "$arq" \
    || { [ -z "$t" ] || rm -f "$t"; _bloq "não gravei a Superpowers aprovada em $arq"; return 1; }
  echo "Superpowers nova: $spv (árvore $a); conferência passou; aprovada sozinha (decisão do Ewerton)"
}

instalar_superpowers_pxpipe() {
  local R=${TRAVA_RAIZ_TESTE:-}
  _conferir_falsos CLAUDE_BIN NPM_BIN || return 1
  _ler_fixado || return 1
  local CL=${CLAUDE_BIN:-claude} NP=${NPM_BIN:-npm} H="$R${HOME_ALVO:-$HOME}"
  local raiz_npm pxv linha ip spv a cache cc

  # 1. Pxpipe, como o Default, na versão fixa
  "$NP" install -g "pxpipe-proxy@$PX_VERSAO_FIXA" >/dev/null 2>&1 \
    || { _bloq "npm não instalou pxpipe-proxy@$PX_VERSAO_FIXA"; return 1; }
  raiz_npm=$("$NP" root -g 2>/dev/null) \
    && pxv=$("${NODE:-node}" -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version))' \
             "$raiz_npm/pxpipe-proxy/package.json" 2>/dev/null) \
    || { _bloq "pxpipe-proxy instalado ilegível"; return 1; }
  [ "$pxv" = "$PX_VERSAO_FIXA" ] || { _bloq "versão: pxpipe-proxy instalado é $pxv, fixado $PX_VERSAO_FIXA"; return 1; }

  # 2. Superpowers pelo marketplace do Default (o add pode dizer "já existe": vale o que o install deixar)
  HOME="$H" "$CL" plugin marketplace add obra/superpowers-marketplace >/dev/null 2>&1
  HOME="$H" "$CL" plugin install superpowers@superpowers-marketplace >/dev/null 2>&1
  cache="$H/.claude/plugins/cache/superpowers-marketplace/superpowers/"
  linha=$("${NODE:-node}" -e '
const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const e=j.plugins["superpowers@superpowers-marketplace"];
if(!Array.isArray(e)||e.length!==1||typeof e[0].installPath!=="string")throw new Error("entrada");
const pj=JSON.parse(require("fs").readFileSync(e[0].installPath+"/.claude-plugin/plugin.json","utf8"));
const v=pj.version;process.stdout.write(e[0].installPath+"\t"+(typeof v==="string"&&/^[0-9]+\.[0-9]+\.[0-9]+$/.test(v)?v:"-"));' \
    "$H/.claude/plugins/installed_plugins.json" 2>/dev/null) \
    || { _bloq "Superpowers não instalado (claude plugin install falhou ou installed_plugins.json ilegível)"; return 1; }
  IFS=$'\t' read -r ip spv <<< "$linha"
  [[ $spv =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { _bloq "versão do Superpowers fora do formato (string N.N.N) em $ip"; return 1; }
  # resolve ".." e links antes de comparar: "<cache>../../x" começa com o cache mas está fora dele
  ip=$(realpath -e -- "$ip" 2>/dev/null) || { _bloq "Superpowers instalado fora do cache esperado: caminho ilegível"; return 1; }
  cache=$(realpath -m -- "$cache")/
  case "$ip" in "$cache"*) ;; *) _bloq "Superpowers instalado fora do cache esperado: $ip"; return 1 ;; esac
  a=$(arvore_superpowers "$ip") || { _bloq "versão: árvore do Superpowers não conferida (ilegível em $ip)"; return 1; }
  # versão fixada: tem de estar na árvore fixada (mesma versão com conteúdo diferente = adulteração);
  # versão nova (o marketplace aponta para a ponta do obra/superpowers): conferência sozinha, sem chamar ninguém
  if [ "$spv" = "$FIX_SP_VERSAO" ]; then
    [ "$a" = "$FIX_SP_ARVORE" ] \
      || { _bloq "versão: árvore do Superpowers não conferida ($ip: $a; fixado $FIX_SP_ARVORE)"; return 1; }
  else
    _aprovar_superpowers_nova "$spv" "$a" "$ip" "$R/var/lib/balcao/superpowers.aprovada" || return 1
  fi

  # 3. atalho claude-comprimido, só depois de tudo conferido
  install -d "$R/usr/local/bin" || { _bloq "não criei $R/usr/local/bin"; return 1; }
  cc="$R/usr/local/bin/claude-comprimido"
  _escrever_comprimido "$cc.tmp.$$" && chmod 0755 "$cc.tmp.$$" && mv -f "$cc.tmp.$$" "$cc" \
    || { rm -f "$cc.tmp.$$"; _bloq "não instalei $cc"; return 1; }

  echo "SP_VERSAO=$spv"
  echo "SP_ARVORE=$a"
  echo "SP_DIR=$ip"
  echo "PX_VERSAO=$pxv"
}

conferir_claude_versao() {
  local R=${TRAVA_RAIZ_TESTE:-}
  _conferir_falsos CLAUDE_BIN || return 1
  _ler_fixado || return 1
  local CL=${CLAUDE_BIN:-claude} v aprov can arq="$R/var/lib/balcao/claude_versao.aprovada"
  v=$("$CL" --version 2>/dev/null | head -n 1)
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+\ \(Claude\ Code\)$ ]] || { _bloq "versão do Claude ilegível: '$v'"; return 1; }
  if [ -e "$arq" ] || [ -L "$arq" ]; then
    { [ -f "$arq" ] && [ ! -L "$arq" ]; } || { _bloq "versão aprovada não é arquivo comum: $arq"; return 1; }
    aprov=$(head -n 1 "$arq")
  else
    aprov=$FIX_CLAUDE_VERSAO
  fi
  if [ "$v" != "$aprov" ]; then
    echo "versão do Claude nova: $v (última aprovada: $aprov); rodando o canário"
    can=${CANARIO:-$INSTALAR_VERSAO_DIR/verificar_instalacao.sh}
    [ -f "$can" ] && [ -x "$can" ] || { _bloq "versão do Claude nova: $v; canário ausente ($can)"; return 1; }
    CLAUDE_VERSAO_NOVA="$v" "$can" >&2 || { _bloq "versão do Claude nova: $v; canário falhou, bloqueado"; return 1; }
    install -d "$R/var/lib/balcao" && printf '%s\n' "$v" > "$arq.tmp.$$" && mv -f "$arq.tmp.$$" "$arq" \
      || { rm -f "$arq.tmp.$$"; _bloq "não gravei a versão aprovada em $arq"; return 1; }
    echo "versão do Claude nova: $v; canário passou; aprovada sozinha (decisão do Ewerton)"
  fi
  echo "CLAUDE_VERSAO=$v"
}

# versao.json da porta de versão (tools/porta/porta_versao.mjs):
#   {"claude":{"versao","exe","sha256","dev","ino","tamanho","ctime_ns"},"superpowers":{"versao","dir","arvore_sha256"}}
# claude.exe = realpath do binário que o processo do Claude roda (o porta_versao procura um ancestral com
# /proc/<pid>/exe igual a ele); dev/ino/tamanho/ctime_ns/sha256 desse arquivo, do jeito que o porta_versao compara
# (stat bigint do node). superpowers.dir = pasta instalada (SP_DIR) e a árvore conferida de novo PELO PRÓPRIO
# porta_versao.mjs --arvore (tem de bater com SP_ARVORE: algoritmo único). CLAUDE_EXE troca o exe, só com raiz falsa
# (lá o CLAUDE_BIN é um script falso). Os caminhos ficam como resolvidos (sem raiz falsa = como o agente os vê).
gravar_versao_json() {
  local R=${TRAVA_RAIZ_TESTE:-}
  _conferir_falsos CLAUDE_BIN CLAUDE_EXE || return 1
  local spv spd spa cv exe a dest="$R/etc/claude-code/versao.json"
  spv=$(printf '%s\n' "$1" | sed -n 's/^SP_VERSAO=//p'); spd=$(printf '%s\n' "$1" | sed -n 's/^SP_DIR=//p')
  spa=$(printf '%s\n' "$1" | sed -n 's/^SP_ARVORE=//p'); cv=$(printf '%s\n' "$2" | sed -n 's/^CLAUDE_VERSAO=//p')
  [ -n "$spv" ] && [ -n "$spd" ] && [ -n "$spa" ] && [ -n "$cv" ] \
    || { _bloq "versao.json: faltam SP_VERSAO/SP_DIR/SP_ARVORE/CLAUDE_VERSAO"; return 1; }
  if [ -n "$R" ]; then exe=$CLAUDE_EXE; else exe=$(command -v "${CLAUDE_BIN:-claude}") || exe=; fi
  exe=$(readlink -e -- "$exe" 2>/dev/null) && [ -f "$exe" ] || { _bloq "versao.json: binário do Claude ilegível"; return 1; }
  a=$("${NODE:-node}" "$PORTA_VERSAO_MJS" --arvore "$spd" 2>/dev/null) \
    || { _bloq "versao.json: porta_versao.mjs --arvore falhou em $spd"; return 1; }
  [ "$a" = "$spa" ] || { _bloq "versao.json: árvore do porta_versao.mjs ($a) ≠ SP_ARVORE ($spa)"; return 1; }
  install -d -o root -g root -m 0755 "$R/etc/claude-code" || return 1
  "${NODE:-node}" -e '
const fs = require("fs"), c = require("crypto"); const [saida, cv, exe, spv, spd, spa] = process.argv.slice(1)
const st = fs.statSync(exe, { bigint: true })
const v = { claude: { versao: cv, exe, sha256: c.createHash("sha256").update(fs.readFileSync(exe)).digest("hex"),
  dev: String(st.dev), ino: String(st.ino), tamanho: String(st.size), ctime_ns: String(st.ctimeNs) },
  superpowers: { versao: spv, dir: spd, arvore_sha256: spa } }
fs.writeFileSync(saida, JSON.stringify(v, null, 2) + "\n", { mode: 0o644 })' "$dest.novo" "$cv" "$exe" "$spv" "$spd" "$spa" \
    && chown root:root "$dest.novo" && chmod 0644 "$dest.novo" && mv -f "$dest.novo" "$dest" \
    || { rm -f "$dest.novo"; _bloq "versao.json: não gravei $dest"; return 1; }
  # Pino do balcão (/etc/balcao/claude.json = {exe, sha256} do MESMO Claude): o balcão só aceita registrar_* vindo
  # dele (tools/despacho.js carregarPino). Sem o pino toda chamada é recusada (achado da prova real na nuvem).
  local pino="$R/etc/balcao/claude.json"
  install -d -o root -g root -m 0755 "$R/etc/balcao" \
    && "${NODE:-node}" -e 'const fs=require("fs");const v=JSON.parse(fs.readFileSync(process.argv[1],"utf8")).claude
fs.writeFileSync(process.argv[2],JSON.stringify({exe:v.exe,sha256:v.sha256})+"\n",{mode:0o644})' "$dest" "$pino.novo" \
    && chown root:root "$pino.novo" && chmod 0644 "$pino.novo" && mv -f "$pino.novo" "$pino" \
    || { rm -f "$pino.novo"; _bloq "pino do balcão: não gravei $pino"; return 1; }
  echo "VERSAO_JSON=$dest"
}
