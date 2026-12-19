#!/usr/bin/env bash
# verificar_instalacao.sh - Tarefa 5 do PLANO_INSTALACAO_NUVEM: verificação e troca atômica.
# Roda como root depois do instalar_nuvem.sh (Tarefa 3) e ANTES do Claude começar. Confere, nesta ordem:
#   1. usuário balcao existe e não tem login (shell nologin/false);
#   2. /srv/balcao-pareceres/<projeto>: diretório root 0700;
#   4. bwrap e socat em /usr/bin (a sandbox do Bash precisa dos dois) e sonda funcional do bwrap: com / somente-leitura
#      e /tmp gravável ele escreve em /tmp e NÃO escreve em /srv/balcao-pareceres/<projeto> (nada fica em /srv);
#      a sandbox pelo Claude de verdade continua no roteiro da Tarefa 9, "só na nuvem";
#   5. Superpowers instalado na árvore fixada (versão e arvore_sha256 do versao_fixada.json do kit_pc) ou na nova
#      aprovada sozinha pelo instalar_versao.sh (/var/lib/balcao/superpowers.aprovada, arquivo comum);
#  5b. crossSessionInbound "accept" em <HOME_ALVO>/.claude/settings.json (mensagens entre sessões; passo 9b);
#   6. managed-mcp.json: root, sem escrita de grupo/outros; command = este node; args = [<clone>/tools/balcao.js,
#      --projeto, <nome>]; <clone>/tools idêntico ao tools/ do kit (decisão (b): o balcão roda do clone);
#   7. trava.json (o managed-settings da Tarefa 4, ao lado) existe, é JSON objeto e tem sandbox.enabled true,
#      sandbox.allowUnsandboxedCommands false e allowManagedHooksOnly true;
#   8. versão do Claude legível (`claude --version`) e igual à aprovada (claude_versao.aprovada da Tarefa 6; sem ele,
#      claude.versao do versao_fixada.json);
#   9. canário (decisão do coordenador: sonda FUNCIONAL, não a bateria): kit_nuvem/sonda_balcao.mjs sobe o balcão
#      INSTALADO por stdio MCP num projeto-fixture descartável e exige `consultar` respondendo, registrar_red de teste
#      que passa RECUSADO e registrar_green sem RED pendente RECUSADO;
# Tudo certo ⇒ grava /var/lib/balcao/instalacao.ok (root 0644; managed_sha256 = sha256 do trava.json, que vira o
# managed final: é o que a guarda da Tarefa 8 confere) e, como ÚLTIMA linha, `mv` atômico trava.json →
# managed-settings.json. O instalacao.ok velho é apagado logo no início (antes de qualquer checagem; vale até
# contra SIGKILL); qualquer falha ⇒ não troca nada, rc 1: o managed-settings continua o bloqueio.json.
# CONTRATO de quem consome o instalacao.ok (guarda da Tarefa 8): compara managed_sha256 com o sha256 do
# managed-settings.json ATUAL; ausente ou divergente ⇒ trava fechada.
# Modo canário (CLAUDE_VERSAO_NOVA definido; chamado pelo instalar_versao.sh, Tarefa 6): só a sonda (9) no
# tools/ do kit; nunca troca nem grava instalacao.ok (falhou ⇒ apaga, como qualquer falha).
# Variáveis: TRAVA_RAIZ_TESTE (raiz falsa: prefixa /etc, /srv, /var, /home e o HOME_ALVO), HOME_ALVO (padrão
# /root), VERSAO_FIXADA (versao_fixada.json do kit_pc; obrigatória fora do modo canário), CLAUDE_BIN (padrão
# claude), KIT_SHA (padrão: git rev-parse HEAD do kit), NODE.
set -u
umask 022
AQUI=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)
KIT=$(cd "$AQUI/.." && pwd)
. "$AQUI/raiz_teste.sh"   # regra única da raiz falsa: resolvida sob /tmp/ e TRAVA_TESTE=1
if ! R=$(raiz_falsa); then echo "VERIFICAÇÃO FALHOU: BLOQUEIO: raiz falsa recusada: $R" >&2; exit 1; fi
CC=$R/etc/claude-code
OK_ARQ=$R/var/lib/balcao/instalacao.ok
NODE=${NODE:-$(command -v node)}
. "$AQUI/instalar_versao.sh"   # _ler_fixado e arvore_superpowers (mesmo algoritmo do kit_pc)

# qualquer saída com rc≠0 (falha, erro do bash, sinal) apaga o instalacao.ok: um velho não vale
trap 'rc=$?; [ "$rc" -eq 0 ] || rm -f "$OK_ARQ"; exit "$rc"' EXIT
trap 'exit 1' INT TERM HUP
falha() {
  echo "VERIFICAÇÃO FALHOU: $*" >&2
  exit 1
}
linha() { echo "verificar: $*"; }
# lista fechada do kit (kit_nuvem/tools_execucao.txt, a mesma do instalar_nuvem.sh e do PC): só esses arquivos de
# tools/ vão para o clone, e só eles são conferidos lá (testes e sabotagens do kit ficam fora do projeto)
_lista_linhas() { grep -v -e '^#' -e '^[[:space:]]*$' "$AQUI/tools_execucao.txt"; }
kit_lista() { _lista_linhas | tr '\n' '\0'; }
kit_pastas() { _lista_linhas | awk -F/ '{p=""; for(i=1;i<NF;i++){p=p (i>1?"/":"") $i; print p}}' | LC_ALL=C sort -u | tr '\n' '\0'; }
modo_red() { stat -c '%U %a' "$1" 2>/dev/null; }

# 9. canário: devolve as linhas da sonda; falha se a sonda não confirmou as duas recusas
sonda() {
  local s rc=0
  s=$("$NODE" "$AQUI/sonda_balcao.mjs" "$1" 2>&1) || rc=$?
  printf '%s\n' "$s" | grep '^sonda:'
  [ "$rc" -eq 0 ] || falha "canário: $(printf '%s\n' "$s" | grep 'FALHOU' | head -1)"
}

if [ -n "${CLAUDE_VERSAO_NOVA:-}" ]; then
  linha "modo canário (Claude $CLAUDE_VERSAO_NOVA): só a sonda no tools/ do kit"
  sonda "$KIT/tools"
  exit 0
fi

# um instalacao.ok velho não vale: some ANTES de qualquer checagem (o trap EXIT não roda se o processo for morto
# por SIGKILL). Contrato de quem consome o ok (guarda da Tarefa 8): compara managed_sha256 com o sha256 do
# managed-settings.json ATUAL; ok ausente ou sha divergente ⇒ trava fechada.
rm -f "$OK_ARQ" || falha "não consegui apagar o $OK_ARQ velho"

# ---------- 1. usuários sem login ----------
e=$(grep "^balcao:" "$R/etc/passwd" 2>/dev/null)
[ "$(printf '%s\n' "$e" | grep -c .)" = 1 ] || falha "usuário balcao ausente (ou repetido) em $R/etc/passwd"
case "${e##*:}" in */nologin|*/false) ;; *) falha "usuário balcao tem login (shell ${e##*:})" ;; esac
linha "usuário balcao sem login: ok"

# ---------- 6 (primeiro o nome do projeto, que as outras checagens usam): managed-mcp ----------
MCP=$CC/managed-mcp.json
{ [ -f "$MCP" ] && [ ! -L "$MCP" ]; } || falha "managed-mcp.json ausente ou link simbólico"
[ "$(stat -c '%U' "$MCP")" = root ] || falha "managed-mcp.json não é de root"
[ $(( 0$(stat -c '%a' "$MCP") & 022 )) -eq 0 ] || falha "managed-mcp.json gravável por grupo/outros ($(stat -c '%a' "$MCP"))"
m=$("$NODE" -e '
const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const s=j.mcpServers;
if(!s||Object.keys(s).length!==1||!s.balcao)throw 0;const b=s.balcao;
if(typeof b.command!=="string"||!Array.isArray(b.args)||b.args.length!==3||b.args[1]!=="--projeto")throw 0;
if(!b.args.every(a=>typeof a==="string"&&!/[\t\n]/.test(a)))throw 0;
process.stdout.write([b.command,b.args[0],b.args[2]].join("\t"));' "$MCP" 2>/dev/null) \
  || falha "managed-mcp.json fora do formato (um servidor balcao: command, args [<balcao.js>, --projeto, <nome>])"
IFS=$'\t' read -r MCP_CMD MCP_BALCAO NOME <<< "$m"
printf '%s' "$NOME" | grep -qE '^[a-z0-9][a-z0-9._-]{0,63}$' || falha "managed-mcp.json: nome de projeto inválido: $NOME"
[ "$(readlink -f "$MCP_CMD")" = "$(readlink -f "$NODE")" ] || falha "managed-mcp.json: command $MCP_CMD não é o node"
case "$MCP_BALCAO" in /home/user/*/tools/balcao.js) ;; *) falha "managed-mcp.json aponta para $MCP_BALCAO (esperado <clone>/tools/balcao.js)" ;; esac
TOOLS_CLONE=$R$(dirname "$MCP_BALCAO")
[ -f "$TOOLS_CLONE/balcao.js" ] || falha "managed-mcp.json aponta para $MCP_BALCAO, que não existe"
# O tools/ do clone pode ter arquivos PRÓPRIOS do projeto ao lado do balcão (o estoque real tem
# tools/trava_harness.mjs e tools/planilha_definitiva/): o balcão só carrega os arquivos do kit pelo nome. Exige-se
# então: nenhum link simbólico em tools/ (nem o próprio tools/); cada arquivo do tools/ do kit presente como arquivo
# regular idêntico; cada arquivo e pasta do kit (e o próprio tools/) com dono root e sem escrita de grupo/outros
# (ninguém troca nem renomeia código do balcão). Os arquivos do projeto não são conferidos. "Do kit" = da lista
# fechada (kit_lista): os testes do kit não vão para o clone e não são exigidos lá.
[ -n "$(_lista_linhas 2>/dev/null | grep -x 'balcao.js')" ] || falha "lista do kit ($AQUI/tools_execucao.txt) ausente ou sem balcao.js"
[ -d "$TOOLS_CLONE" ] && [ ! -L "$TOOLS_CLONE" ] || falha "tools/ do clone ($TOOLS_CLONE) não é uma pasta de verdade"
lnk=$(find "$TOOLS_CLONE" -type l -print -quit 2>/dev/null)
[ -z "$lnk" ] || falha "tools/ do clone tem link simbólico: ${lnk#"$R"}"
while IFS= read -r -d '' f; do
  [ -f "$TOOLS_CLONE/$f" ] && cmp -s "$KIT/tools/$f" "$TOOLS_CLONE/$f" \
    || falha "o balcão do clone ($MCP_BALCAO) não é o tools/ do kit: tools/$f ausente ou diferente"
done < <(kit_lista)
while IFS= read -r -d '' f; do
  [ -z "$(find "$TOOLS_CLONE/$f" -maxdepth 0 \( ! -user root -o -perm /022 \) -print)" ] \
    || falha "tools/ do clone com dono não-root ou gravável por grupo/outros: tools/$f"
done < <(printf '.\0'; kit_pastas; kit_lista)
linha "managed-mcp aponta para o balcão do kit ($MCP_BALCAO, projeto $NOME): ok"

# ---------- 2. pasta de pareceres 0700 em /srv ----------
p="$R/srv/balcao-pareceres/$NOME"
{ [ -d "$p" ] && [ ! -L "$p" ]; } || falha "$p ausente"
[ "$(modo_red "$p")" = "root 700" ] || falha "$p não é root 0700 ($(modo_red "$p"))"
linha "/srv/balcao-pareceres do projeto em 0700: ok"

# ---------- 4. bwrap e socat ----------
# onde o apt do instalador os põe (o Claude os acha no PATH padrão)
for b in bwrap socat; do [ -f "$R/usr/bin/$b" ] && [ -x "$R/usr/bin/$b" ] || falha "$b ausente em /usr/bin (a sandbox do Bash precisa dele)"; done
# sonda FUNCIONAL da sandbox: o próprio bwrap, com / somente-leitura e /tmp gravável, tem de escrever em /tmp
# (prova que o comando rodou) e NÃO conseguir escrever na pasta de pareceres do projeto
SB_TMP=$(mktemp -u /tmp/.sonda_sb.XXXXXX); SB_SRV=$R/srv/balcao-pareceres/$NOME/.sonda_sb
rm -f "$SB_SRV"
"$R/usr/bin/bwrap" --ro-bind / / --dev /dev --bind /tmp /tmp \
  sh -c 'echo x > "$1" && ! { echo x > "$2"; } 2>/dev/null' sonda_sb "$SB_TMP" "$SB_SRV" >/dev/null 2>&1; rc_sb=$?
[ -s "$SB_TMP" ]; tmp_sb=$?
[ -e "$SB_SRV" ]; srv_sb=$?
rm -f "$SB_TMP" "$SB_SRV"
[ "$rc_sb" -eq 0 ] && [ "$tmp_sb" -eq 0 ] || falha "sandbox: bwrap não sobe ou não roda o comando (rc=$rc_sb)"
[ "$srv_sb" -ne 0 ] || falha "sandbox: bwrap deixa escrever em /srv/balcao-pareceres/$NOME"
linha "bwrap e socat presentes; sandbox nega escrita em /srv: ok"

# ---------- 5. Superpowers na árvore fixada (ou na aprovada sozinha) ----------
_ler_fixado 2>/dev/null || falha "versao_fixada.json ilegível (${VERSAO_FIXADA:-VERSAO_FIXADA não definido})"
H=$R${HOME_ALVO:-/root}
l=$("$NODE" -e '
const fs=require("fs");const e=JSON.parse(fs.readFileSync(process.argv[1],"utf8")).plugins["superpowers@superpowers-marketplace"];
if(!Array.isArray(e)||e.length!==1||typeof e[0].installPath!=="string")throw 0;
const pj=JSON.parse(fs.readFileSync(e[0].installPath+"/.claude-plugin/plugin.json","utf8"));
const v=pj.version;process.stdout.write(e[0].installPath+"\t"+(typeof v==="string"&&/^[0-9]+\.[0-9]+\.[0-9]+$/.test(v)?v:"-"));' \
  "$H/.claude/plugins/installed_plugins.json" 2>/dev/null) || falha "Superpowers não instalado (installed_plugins.json ilegível)"
IFS=$'\t' read -r SP_DIR SP_V <<< "$l"
[[ $SP_V =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || falha "versão do Superpowers fora do formato (string N.N.N) em $SP_DIR"
SP_DIR=$(realpath -e -- "$SP_DIR" 2>/dev/null) || falha "Superpowers: caminho instalado ilegível"
case "$SP_DIR" in "$(realpath -m -- "$H/.claude/plugins/cache/superpowers-marketplace/superpowers")"/*) ;;
  *) falha "Superpowers instalado fora do cache esperado: $SP_DIR" ;; esac
SP_ARV=$(arvore_superpowers "$SP_DIR") || falha "Superpowers: árvore ilegível em $SP_DIR"
# vale a fixada ou a nova aprovada sozinha pelo instalar_versao.sh (superpowers.aprovada, arquivo comum: histórico,
# uma linha "<versao>\t<arvore>" por versão; procura a árvore aprovada da versão instalada). A versão
# fixada só vale na árvore fixada: o registro nunca a aprova.
# O registro e a pasta dele só valem com dono root (na raiz falsa, quem roda o teste) e sem escrita de grupo/outros.
SP_REG=$R/var/lib/balcao/superpowers.aprovada; SP_RV=; SP_RA=; SP_U=0; [ -z "$R" ] || SP_U=$(id -u)
if [ -f "$SP_REG" ] && [ ! -L "$SP_REG" ]; then
  for f in "$R/var/lib/balcao" "$SP_REG"; do
    [ "$(stat -c %u -- "$f")" = "$SP_U" ] && [ $(( 0$(stat -c %a -- "$f") & 022 )) -eq 0 ] \
      || falha "superpowers.aprovada: ${f#"$R"} com dono ou modo errado (quero uid $SP_U, sem escrita de grupo/outros)"
  done
  SP_RA=$(awk -F'\t' -v v="$SP_V" '$1==v{print $2; exit}' "$SP_REG" 2>/dev/null); [ -n "$SP_RA" ] && SP_RV=$SP_V
fi
if [ "$SP_V" = "$FIX_SP_VERSAO" ] && [ "$SP_ARV" = "$FIX_SP_ARVORE" ]; then
  linha "Superpowers $SP_V na árvore fixada: ok"
elif [ "$SP_V" != "$FIX_SP_VERSAO" ] && [ "$SP_V" = "$SP_RV" ] && [ "$SP_ARV" = "$SP_RA" ]; then # a fixada nunca pelo registro
  linha "Superpowers $SP_V na árvore aprovada sozinha (superpowers.aprovada): ok"
else
  falha "Superpowers instalado é $SP_V ($SP_ARV); fixado $FIX_SP_VERSAO ($FIX_SP_ARVORE), aprovado ${SP_RV:-nenhum} (${SP_RA:-})"
fi

# ---------- 5b. inbox: crossSessionInbound "accept" nas configurações do root (passo 9b do instalar_nuvem.sh) ----------
v=$("$NODE" -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).crossSessionInbound))' \
  "$H/.claude/settings.json" 2>/dev/null) || falha "crossSessionInbound: $H/.claude/settings.json ausente ou JSON inválido"
[ "$v" = accept ] || falha "crossSessionInbound é '$v' em $H/.claude/settings.json (esperado accept)"
linha "crossSessionInbound accept (mensagens entre sessões): ok"

# ---------- 7. trava.json ----------
TRAVA=$CC/trava.json
{ [ -f "$TRAVA" ] && [ ! -L "$TRAVA" ]; } || falha "trava.json ausente ou link simbólico (Tarefa 4)"
# chaves obrigatórias: sem elas o managed final não segura o agente (sandbox, hooks só gerenciados)
m=$("$NODE" -e '
const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
if(j===null||typeof j!=="object"||Array.isArray(j))throw 0;
const sb=(j.sandbox!==null&&typeof j.sandbox==="object")?j.sandbox:{}, faltas=[];
if(sb.enabled!==true)faltas.push("sandbox.enabled true");
if(sb.allowUnsandboxedCommands!==false)faltas.push("sandbox.allowUnsandboxedCommands false");
if(j.allowManagedHooksOnly!==true)faltas.push("allowManagedHooksOnly true");
if(faltas.length){process.stdout.write("sem "+faltas.join(", "));process.exit(3)}' "$TRAVA" 2>/dev/null); rc_tr=$?
[ "$rc_tr" -eq 0 ] || falha "trava.json ${m:-não é um objeto JSON}"
linha "trava.json com sandbox e allowManagedHooksOnly: ok"

# ---------- 7b. ganchos da porta: cada hook do trava.json aponta para arquivos que existem e cada gancho de
# /etc/claude-code/porta roda uma vez com uma entrada mínima válida e libera (o de versão: versao.json bate com o
# Claude e o Superpowers; detalhes em verificar_ganchos.mjs) ----------
G=$("$NODE" "$AQUI/verificar_ganchos.mjs" "$TRAVA" "$R" 2>&1) || falha "ganchos do trava.json: $(printf '%s' "$G" | tr '\n' ' ')"
printf '%s\n' "$G" | sed 's/^/verificar: /'

# ---------- 8. versão do Claude ----------
CV=$("${CLAUDE_BIN:-claude}" --version 2>/dev/null | head -n 1)
printf '%s' "$CV" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+ \(Claude Code\)$' || falha "versão do Claude ilegível: '$CV'"
# tem de ser a APROVADA (mesma regra do instalar_versao.sh, Tarefa 6): /var/lib/balcao/claude_versao.aprovada;
# sem ele, claude.versao do versao_fixada.json. Versão nova passa primeiro pelo canário do instalar_versao.sh.
ARQ_APROV=$R/var/lib/balcao/claude_versao.aprovada
if [ -e "$ARQ_APROV" ] || [ -L "$ARQ_APROV" ]; then
  { [ -f "$ARQ_APROV" ] && [ ! -L "$ARQ_APROV" ]; } || falha "versão aprovada não é arquivo comum: $ARQ_APROV"
  APROV=$(head -n 1 "$ARQ_APROV")
else
  APROV=$FIX_CLAUDE_VERSAO
fi
[ "$CV" = "$APROV" ] || falha "versão do Claude $CV não é a aprovada ($APROV)"
linha "Claude $CV (a aprovada): ok"

# ---------- 9. canário: sonda funcional do balcão instalado ----------
SONDA=$(sonda "$TOOLS_CLONE") || exit 1
printf '%s\n' "$SONDA"

# ---------- grava instalacao.ok e troca ----------
KS=${KIT_SHA:-$(git -C "$KIT" rev-parse HEAD 2>/dev/null)}
printf '%s' "$KS" | grep -qE '^[0-9a-f]{40}$' || falha "KIT_SHA inválido: '$KS'"
sha() { sha256sum < "$1" | cut -c1-64; }
install -d -m 0755 "$R/var/lib/balcao" || falha "não criei $R/var/lib/balcao"
TMP_OK=$(mktemp "$R/var/lib/balcao/.instalacao.ok.XXXXXX") || falha "mktemp em $R/var/lib/balcao"
{
  echo "kit_sha=$KS"
  echo "projeto=$NOME"
  echo "managed_sha256=$(sha "$TRAVA")"
  echo "balcao_sha256=$(sha "$TOOLS_CLONE/balcao.js")"
  echo "managed_mcp_sha256=$(sha "$MCP")"
  echo "claude_versao=$CV"
  echo "arvore_sha256=$SP_ARV"
} > "$TMP_OK" && chown root:root "$TMP_OK" && chmod 0644 "$TMP_OK" && mv -f "$TMP_OK" "$OK_ARQ" \
  || { rm -f "$TMP_OK"; falha "não gravei $OK_ARQ"; }
linha "instalacao.ok gravado"
mv -f "$TRAVA" "$CC/managed-settings.json" || falha "mv trava.json → managed-settings.json falhou"
