#!/usr/bin/env bash
# t5_verificar.sh - Tarefa 5: verificação e troca atômica (kit_nuvem/verificar_instalacao.sh).
# Tabela: cada linha quebra UMA checagem sozinha num cenário que, inteiro, passa. Quebrou ⇒ rc≠0,
# managed-settings.json continua = bloqueio.json byte a byte, instalacao.ok ausente (um instalacao.ok velho é
# posto antes, para provar que some). Tudo numa raiz falsa (TRAVA_RAIZ_TESTE=<pasta tmp>); claude, bwrap e socat
# são falsos. A sonda do balcão roda de verdade (balcão copiado para um projeto-fixture em /tmp, apagado no fim).
# Pré-requisito: /usr/local/bin/claude-comprimido e o claude desta máquina (o balcão confere as flags do revisor ao subir).
# Uso: bash kit_nuvem/testes/t5_verificar.sh   (KIT_TESTADO=<cópia do repo> troca o código testado; a sabotagem usa)
set -u
export TRAVA_TESTE=1  # a raiz falsa (TRAVA_RAIZ_TESTE, sob /tmp/) só vale com isto: kit_nuvem/raiz_teste.sh
AQUI=$(cd "$(dirname "$0")" && pwd)
REPO=${KIT_TESTADO:-$(cd "$AQUI/../.." && pwd)}
NODE_REAL=$(readlink -f "$(command -v node)")
PASSOU=0; FALHOU=0
ok()    { PASSOU=$((PASSOU+1)); echo "ok    $1"; }
falha() { FALHOU=$((FALHOU+1)); echo "FALHA $1: $2"; }
TMPS=(); trap 'rm -rf "${TMPS[@]}"' EXIT

# sha canônico da árvore do Superpowers (cópia independente do arvoreSha do kit_pc, em node)
arvore_ref() {
  node -e '
const fs=require("fs"),path=require("path"),c=require("crypto");const dir=process.argv[1];const l=[];
const andar=(rel)=>{for(const n of fs.readdirSync(path.join(dir,rel))){const r=rel?rel+"/"+n:n;
  if(fs.lstatSync(path.join(dir,r)).isDirectory())andar(r);else l.push(r);}};andar("");
l.sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)));
const t=l.map(r=>c.createHash("sha256").update(fs.readFileSync(path.join(dir,r))).digest("hex")+"  ./"+r).join("\n")+"\n";
process.stdout.write(c.createHash("sha256").update(t).digest("hex"));' "$1"
}

# kit_copia <destino> [sed do balcao.js]: kit_nuvem/ + tools/ do repo testado; o sed (se houver) muda o balcao.js
kit_copia() {
  mkdir -p "$1" && cp -R "$REPO/kit_nuvem" "$REPO/tools" "$1/"
  if [ -n "${2:-}" ]; then
    sed -i "$2" "$1/tools/balcao.js"
    cmp -s "$1/tools/balcao.js" "$REPO/tools/balcao.js" && { echo "ERRO DO TESTE: o sed '$2' não mudou o balcao.js"; exit 2; }
  fi
}

# bwrap_falso <setpriv|root|mente|morto>: setpriv = isola (roda como nobody); root = roda o comando sem isolar;
# mente = roda sem isolar e diz rc 0; morto = exit 1
bwrap_falso() {
  local roda='exec setpriv --reuid 65534 --regid 65534 --clear-groups "$@"'
  case $1 in root) roda='exec "$@"' ;; mente) roda='"$@"; exit 0' ;; morto) roda='exit 1' ;; esac
  printf '#!/bin/sh\nwhile [ $# -gt 0 ]; do case $1 in --ro-bind|--bind) shift 3 ;; --dev|--proc|--tmpfs) shift 2 ;; --*) shift ;; *) break ;; esac; done\n%s\n' \
    "$roda" > "$R/usr/bin/bwrap"
  chmod +x "$R/usr/bin/bwrap"
}

# grava_vj <versão do Superpowers>: versao.json pelo gravar_versao_json de verdade, como o passo 8 do instalar_nuvem.sh
# (a cada instalação, então também depois de uma versão nova aprovada)
grava_vj() {
  ( export TRAVA_RAIZ_TESTE="$R" CLAUDE_BIN="$T/cli/claude" CLAUDE_EXE="$T/cli/claude-exe" NODE="$NODE_REAL" \
      PORTA_VERSAO_MJS="$K/tools/porta/porta_versao.mjs"
    . "$K/kit_nuvem/instalar_versao.sh" && gravar_versao_json "$(printf 'SP_VERSAO=%s\nSP_DIR=%s\nSP_ARVORE=%s' "$1" "$SP_DIR" "$(arvore_ref "$SP_DIR")")" \
      "CLAUDE_VERSAO=2.1.337 (Claude Code)" ) > /dev/null || { echo "ERRO DO TESTE: gravar_versao_json"; exit 2; }
}

# cenario [sed do balcao.js]: cenário que passa inteiro. Variáveis: T, R (raiz falsa), K (kit), CC, OK_ARQ, BLOQ.
cenario() {
  T=$(mktemp -d); TMPS+=("$T"); R=$T/raiz; K=$T/kit
  kit_copia "$K" "${1:-}"
  BLOQ=$K/kit_nuvem/managed/bloqueio.json
  # usuários sem login
  mkdir -p "$R/etc"
  printf 'root:x:0:0::/root:/bin/bash\nbalcao:x:996:995::/tmp:/usr/sbin/nologin\n' > "$R/etc/passwd"
  # pasta de pareceres 0700 root (sem juiz, jaula nem /srv/balcao-ocultos: o balcão novo não os usa)
  install -d -m 0700 "$R/srv/balcao-pareceres/fx"
  # clone com o balcão do kit em <clone>/tools (decisão (b))
  mkdir -p "$R/home/user/fx" && cp -R "$K/tools" "$R/home/user/fx/"
  # managed-mcp, managed-settings = bloqueio, trava.json = o modelo da Tarefa 4 com os marcadores preenchidos
  CC=$R/etc/claude-code; install -d -m 0755 "$CC"
  printf '{"mcpServers":{"balcao":{"command":"%s","args":["/home/user/fx/tools/balcao.js","--projeto","fx"]}}}\n' "$NODE_REAL" > "$CC/managed-mcp.json"
  chmod 0644 "$CC/managed-mcp.json"
  cp "$BLOQ" "$CC/managed-settings.json"
  "$NODE_REAL" -e 'const fs=require("fs");const [m,s,node]=process.argv.slice(1);
fs.writeFileSync(s,fs.readFileSync(m,"utf8").replaceAll("@FECHADO@","/home/user/fx/src").replaceAll("@RAIZ@","/home/user/fx").replaceAll("@PROJETO@","fx")
  .replaceAll("@SHA@","0123456789abcdef0123456789abcdef01234567").replaceAll("@KIT@","/home/user/kitx").replaceAll("@NODE@",node))' \
    "$K/kit_nuvem/managed/trava.modelo.json" "$CC/trava.json" "$NODE_REAL"
  # ganchos da porta onde o instalar_nuvem.sh os põe (passo 7b)
  install -d -m 0755 "$CC/porta"
  for f in "$K/tools/porta"/porta*.mjs; do case $f in *.test.mjs) ;; *) install -m 0644 "$f" "$CC/porta/" ;; esac; done
  # Superpowers instalado no cache do plugin, como o claude plugin install deixa
  local d=$R/root/.claude/plugins/cache/superpowers-marketplace/superpowers/7.0.1
  mkdir -p "$d/.claude-plugin" "$d/skills/brainstorming"
  printf '{"name":"superpowers","version":"7.0.1"}\n' > "$d/.claude-plugin/plugin.json"
  printf 'brainstorming\n' > "$d/skills/brainstorming/SKILL.md"
  printf '{"version":2,"plugins":{"superpowers@superpowers-marketplace":[{"scope":"user","installPath":"%s","version":"7.0.1"}]}}\n' \
    "$d" > "$R/root/.claude/plugins/installed_plugins.json"
  SP_DIR=$d
  # versao.json da porta de versão, gravado pelo gravar_versao_json de verdade (passo 8 do instalar_nuvem.sh)
  # (o binário fixado é o claude-exe, que não muda; os casos de versão abaixo trocam só o claude do --version)
  mkdir -p "$T/cli"; printf '#!/bin/sh\necho binario-do-claude\n' > "$T/cli/claude-exe"; chmod +x "$T/cli/claude-exe"
  grava_vj 7.0.1
  # inbox de mensagens entre sessões (passo 9b do instalar_nuvem.sh), com outra chave que tem de ficar
  printf '{"outra":1,"crossSessionInbound":"accept"}\n' > "$R/root/.claude/settings.json"
  printf '{"claude":{"versao":"2.1.337 (Claude Code)","sha256":"%s","ferramentas_sha256":"%s"},"superpowers":{"versao":"7.0.1","arvore_sha256":"%s"}}\n' \
    "$(printf a%.0s {1..64})" "$(printf b%.0s {1..64})" "$(arvore_ref "$d")" > "$T/versao_fixada.json"
  # claude, bwrap e socat falsos
  # bwrap e socat falsos onde o apt os põe (/usr/bin da raiz)
  # o bwrap falso "isola": pula as opções e roda o comando como nobody (escreve em /tmp, não na pasta root 0700 de /srv)
  mkdir -p "$R/usr/bin"; bwrap_falso setpriv; printf '#!/bin/sh\nexit 0\n' > "$R/usr/bin/socat"
  chmod +x "$R/usr/bin/socat"
  # o claude falso fica FORA do PATH (só CLAUDE_BIN): o balcão da sonda roda /usr/local/bin/claude-comprimido,
  # que chama o claude do PATH (o de verdade desta máquina) no --help da subida
  mkdir -p "$T/bin" "$T/cli"
  printf '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.337 (Claude Code)"\n' > "$T/cli/claude"
  chmod +x "$T/cli/claude"
  # instalacao.ok velho: tem de sumir em qualquer falha
  OK_ARQ=$R/var/lib/balcao/instalacao.ok
  mkdir -p "$R/var/lib/balcao"; echo "managed_sha256=$(printf 0%.0s {1..64})" > "$OK_ARQ"
  EXTRA_ENV=()
}

roda() {
  RC=0
  SAIDA=$(cd / && env TRAVA_RAIZ_TESTE="$R" HOME_ALVO=/root VERSAO_FIXADA="$T/versao_fixada.json" CLAUDE_BIN="$T/cli/claude" \
    KIT_SHA=0123456789abcdef0123456789abcdef01234567 PATH="$T/bin:$PATH" "${EXTRA_ENV[@]}" \
    bash "$K/kit_nuvem/verificar_instalacao.sh" 2>&1) || RC=$?
}

# confere_quebra <nome> [texto esperado na saída]
confere_quebra() {
  if [ "$RC" -eq 0 ]; then falha "$1" "rc=0 com a checagem quebrada"
  elif ! cmp -s "$CC/managed-settings.json" "$BLOQ"; then falha "$1" "managed-settings.json mudou"
  elif [ -e "$OK_ARQ" ]; then falha "$1" "instalacao.ok presente"
  elif [ -n "${2:-}" ] && ! printf '%s\n' "$SAIDA" | grep -qF -- "$2"; then falha "$1" "saída sem '$2': $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
  else ok "$1"; fi
}

# carregado com T5_SO_FUNCOES=1 (por outro teste, ex.: t13_sem_testes.sh): só as funções acima, nenhum caso roda
[ -n "${T5_SO_FUNCOES:-}" ] && return 0

# ---------- tudo certo: troca feita, instalacao.ok com managed_sha256 do managed FINAL ----------
cenario; TRAVA_BYTES=$(cat "$CC/trava.json"); roda
GRAVADO=$(sed -n 's/^managed_sha256=//p' "$OK_ARQ" 2>/dev/null)
if [ "$RC" -ne 0 ]; then falha tudo_ok "rc=$RC: $(printf '%s\n' "$SAIDA" | tail -5 | tr '\n' ' ')"
elif [ "$(cat "$CC/managed-settings.json")" != "$TRAVA_BYTES" ]; then falha tudo_ok "managed-settings.json não é o trava.json"
elif [ -e "$CC/trava.json" ]; then falha tudo_ok "trava.json continua lá (não foi mv)"
elif [ ! -f "$OK_ARQ" ] || [ "$(stat -c '%U %a' "$OK_ARQ")" != "root 644" ]; then falha tudo_ok "instalacao.ok ausente ou não root 0644"
elif [ "$GRAVADO" != "$(sha256sum < "$CC/managed-settings.json" | cut -c1-64)" ] \
     || ! grep -qxE 'managed_sha256=[0-9a-f]{64}' "$OK_ARQ"; then falha tudo_ok "linha managed_sha256 errada: '$GRAVADO'"
elif ! grep -qx 'kit_sha=0123456789abcdef0123456789abcdef01234567' "$OK_ARQ" || ! grep -qx 'projeto=fx' "$OK_ARQ" \
     || ! grep -qx "balcao_sha256=$(sha256sum < "$K/tools/balcao.js" | cut -c1-64)" "$OK_ARQ" \
     || ! grep -qx 'claude_versao=2.1.337 (Claude Code)' "$OK_ARQ" \
     || ! grep -qx "arvore_sha256=$(arvore_ref "$SP_DIR")" "$OK_ARQ" \
     || grep -q '^TEMPOS=' "$OK_ARQ"; then falha tudo_ok "campos do instalacao.ok: $(tr '\n' ' ' < "$OK_ARQ")"
elif ! printf '%s\n' "$SAIDA" | grep -q 'sonda: green_sem_red recusado'; then falha tudo_ok "sonda não mediu o GREEN sem RED"
else ok tudo_ok; printf '%s\n' "$SAIDA" | grep '^sonda:' | sed 's/^/      /'; fi

# ---------- uma quebra por linha ----------
cenario; sed -i 's#^balcao:\(.*\):/usr/sbin/nologin$#balcao:\1:/bin/bash#' "$R/etc/passwd"; roda; confere_quebra usuario_com_login "balcao"
cenario; sed -i '/^balcao:/d' "$R/etc/passwd"; roda; confere_quebra usuario_ausente "balcao"
cenario; chmod 0750 "$R/srv/balcao-pareceres/fx"; roda; confere_quebra pareceres_nao_0700 "balcao-pareceres"
cenario; rm "$R/usr/bin/bwrap"; roda; confere_quebra sem_bwrap "bwrap"
cenario; chmod -x "$R/usr/bin/socat"; roda; confere_quebra sem_socat "socat"
cenario; bwrap_falso morto; roda; confere_quebra sandbox_nao_sobe "sandbox"
cenario; bwrap_falso root; roda; confere_quebra sandbox_deixa_escrever_srv "sandbox"
if ls "$R/srv/balcao-pareceres/fx/.sonda_sb" >/dev/null 2>&1; then falha sandbox_deixa_escrever_srv "sonda deixou .sonda_sb em /srv"; fi
cenario; bwrap_falso mente; roda; confere_quebra sandbox_escreve_srv_e_diz_ok "deixa escrever em /srv"
cenario; echo mexido >> "$SP_DIR/skills/brainstorming/SKILL.md"; roda; confere_quebra superpowers_fora_da_arvore "Superpowers instalado é"
# a versão fixada só vale na árvore fixada: registro com a versão fixada e a árvore mexida não a aprova
cenario; echo mexido >> "$SP_DIR/skills/brainstorming/SKILL.md"; mkdir -p "$R/var/lib/balcao"
printf '7.0.1\t%s\n' "$(arvore_ref "$SP_DIR")" > "$R/var/lib/balcao/superpowers.aprovada"; roda
confere_quebra fixada_aprovada_pelo_registro "Superpowers instalado é"
# Superpowers nova aprovada sozinha pelo instalar_versao.sh (Tarefa 6): vale se (versão, árvore) == superpowers.aprovada
sp_nova() { # o instalado vira 7.1.0 (plugin.json e installed_plugins.json)
  printf '{"name":"superpowers","version":"7.1.0"}\n' > "$SP_DIR/.claude-plugin/plugin.json"
  printf '{"version":2,"plugins":{"superpowers@superpowers-marketplace":[{"scope":"user","installPath":"%s","version":"7.1.0"}]}}\n' \
    "$SP_DIR" > "$R/root/.claude/plugins/installed_plugins.json"
  grava_vj 7.1.0   # o instalador regrava o versao.json a cada instalação
}
SP_REG=var/lib/balcao/superpowers.aprovada
cenario; sp_nova; printf '7.1.0\t%s\n' "$(arvore_ref "$SP_DIR")" > "$R/$SP_REG"; roda
if [ "$RC" -ne 0 ]; then falha sp_nova_igual_ao_registro "rc=$RC: $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
elif ! grep -qx "arvore_sha256=$(arvore_ref "$SP_DIR")" "$OK_ARQ"; then falha sp_nova_igual_ao_registro "arvore_sha256 errado no instalacao.ok"
else ok sp_nova_igual_ao_registro; fi
cenario; sp_nova; printf '7.1.0\t%s\n' "$(printf c%.0s {1..64})" > "$R/$SP_REG"; roda; confere_quebra sp_nova_arvore_diferente_do_registro "Superpowers"
# registro é histórico (uma linha por versão): a instalada procurada pela versão, em qualquer linha
cenario; sp_nova; printf '7.0.9\t%s\n7.1.0\t%s\n7.2.0\t%s\n' "$(printf c%.0s {1..64})" "$(arvore_ref "$SP_DIR")" "$(printf d%.0s {1..64})" > "$R/$SP_REG"; roda
if [ "$RC" -ne 0 ]; then falha sp_nova_no_meio_do_historico "rc=$RC: $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
else ok sp_nova_no_meio_do_historico; fi
cenario; sp_nova; printf '7.2.0\t%s\n' "$(arvore_ref "$SP_DIR")" > "$R/$SP_REG"; roda; confere_quebra sp_nova_versao_diferente_do_registro "Superpowers"
cenario; sp_nova; roda; confere_quebra sp_nova_sem_registro "Superpowers"
# registro ou /var/lib/balcao com dono não-root (na raiz falsa, quem roda o teste) ou gravável por grupo/outros:
# recusa mesmo com a linha certa (falha fechada)
for caso in reg_dono reg_0666 reg_0620 dir_dono dir_0777 dir_0757; do
  cenario; sp_nova; printf '7.1.0\t%s\n' "$(arvore_ref "$SP_DIR")" > "$R/$SP_REG"; chmod 0644 "$R/$SP_REG"; chmod 0755 "$R/var/lib/balcao"
  case $caso in
    reg_dono) chown 65534 "$R/$SP_REG" ;; reg_0666) chmod 0666 "$R/$SP_REG" ;; reg_0620) chmod 0620 "$R/$SP_REG" ;;
    dir_dono) chown 65534 "$R/var/lib/balcao" ;; dir_0777) chmod 0777 "$R/var/lib/balcao" ;; dir_0757) chmod 0757 "$R/var/lib/balcao" ;;
  esac
  roda; confere_quebra "sp_registro_dono_modo_$caso" "dono ou modo errado"
done
cenario; sp_nova; printf '7.1.0\t%s\n' "$(arvore_ref "$SP_DIR")" > "$T/reg"; ln -s "$T/reg" "$R/$SP_REG"; roda; confere_quebra sp_registro_link "Superpowers"
# versão do plugin.json fora de string ^[0-9]+.[0-9]+.[0-9]+$ -> recusa, mesmo com registro "<versão>\t<árvore>" que bata
n=0
for pj in ',"version":7' '' ',"version":""' ',"version":"7.1.0\nlixo"' ',"version":"7.1.0\tlixo"' ',"version":"7.1.0-rc1"' ',"version":["7.1.0"]'; do
  n=$((n+1)); cenario; sp_nova; printf '{"name":"superpowers"%s}\n' "$pj" > "$SP_DIR/.claude-plugin/plugin.json"
  printf '7.1.0\t%s\n' "$(arvore_ref "$SP_DIR")" > "$R/$SP_REG"; roda; confere_quebra "sp_versao_fora_do_formato_$n" "fora do formato"
done
cenario; rm -f "$R/root/.claude/settings.json"; roda; confere_quebra inbox_sem_settings "crossSessionInbound"
cenario; printf '{"crossSessionInbound":"deny"}\n' > "$R/root/.claude/settings.json"; roda; confere_quebra inbox_valor_errado "crossSessionInbound"
cenario; printf '{"crossSessionInbound":"accept"\n' > "$R/root/.claude/settings.json"; roda; confere_quebra inbox_json_invalido "crossSessionInbound"
cenario; sed -i 's#/home/user/fx/tools/balcao.js#/home/user/outro/tools/balcao.js#' "$CC/managed-mcp.json"; roda; confere_quebra mcp_aponta_outro "managed-mcp"
cenario; chmod 0666 "$CC/managed-mcp.json"; roda; confere_quebra mcp_gravavel "managed-mcp"
cenario; echo '// mexido' >> "$R/home/user/fx/tools/balcao.js"; roda; confere_quebra balcao_do_clone_nao_e_do_kit "balcao.js"
# tools/ próprio do projeto (como o estoque real) ao lado do balcão do kit: passa; colisões com o kit não
tools_do_projeto() { mkdir -p "$R/home/user/fx/tools/planilha_definitiva" && echo h > "$R/home/user/fx/tools/trava_harness.mjs" \
  && echo p > "$R/home/user/fx/tools/planilha_definitiva/x.txt" && echo d > "$R/home/user/fx/tools/fixtures/do_projeto.txt"; }
cenario; tools_do_projeto; roda
if [ "$RC" -ne 0 ]; then falha tools_proprio_convive "rc=$RC com tools/ próprio do projeto sem colisão: $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
elif [ ! -f "$OK_ARQ" ]; then falha tools_proprio_convive "instalacao.ok ausente"
else ok tools_proprio_convive; fi
# um arquivo da lista fechada do kit (kit_nuvem/tools_execucao.txt; só ela vai para o clone) na raiz de tools/ que
# não é o balcao.js, e um numa subpasta (os primeiros em ordem): sem âncora num nome que pode sair do kit. Exige a mensagem da
# checagem do kit: todo arquivo da lista é carregado pelo balcão, então a sonda também cai e não pode mascarar a checagem
_lista_t5() { grep -v -e '^#' -e '^[[:space:]]*$' "$K/kit_nuvem/tools_execucao.txt" | LC_ALL=C sort; }
ARQ_KIT=$(_lista_t5 | grep -v / | grep -vx balcao.js | head -1)
ARQ_SUB=$(_lista_t5 | grep / | head -1)
cenario; tools_do_projeto; rm "$R/home/user/fx/tools/$ARQ_KIT"; roda; confere_quebra tools_falta_arquivo_do_kit "não é o tools/ do kit: tools/$ARQ_KIT ausente"
cenario; tools_do_projeto; rm "$R/home/user/fx/tools/$ARQ_SUB"; roda; confere_quebra tools_falta_arquivo_do_kit_em_subpasta "não é o tools/ do kit: tools/$ARQ_SUB ausente"
cenario; tools_do_projeto; ln -s /etc/passwd "$R/home/user/fx/tools/planilha_definitiva/link"; roda; confere_quebra tools_com_link "link simbólico"
cenario; tools_do_projeto; rm "$R/home/user/fx/tools/$ARQ_KIT"; ln -s "$K/tools/$ARQ_KIT" "$R/home/user/fx/tools/$ARQ_KIT"; roda; confere_quebra tools_arquivo_do_kit_e_link "link simbólico"
cenario; rm "$CC/trava.json"; roda; confere_quebra sem_trava "trava.json"
cenario; echo '{' > "$CC/trava.json"; roda; confere_quebra trava_invalida "trava.json"
# chaves obrigatórias da trava (uma faltando por linha)
trava_sem() { "$NODE_REAL" -e 'const fs=require("fs"),p=process.argv[1],j=JSON.parse(fs.readFileSync(p,"utf8"));
new Function("j",process.argv[2])(j);fs.writeFileSync(p,JSON.stringify(j))' "$CC/trava.json" "$1"; }
cenario; trava_sem 'j.sandbox.enabled=false'; roda; confere_quebra trava_sandbox_desligada "sandbox.enabled"
cenario; trava_sem 'delete j.sandbox'; roda; confere_quebra trava_sem_sandbox "sandbox.enabled"
cenario; trava_sem 'j.sandbox.allowUnsandboxedCommands=true'; roda; confere_quebra trava_permite_fora_da_sandbox "allowUnsandboxedCommands"
cenario; trava_sem 'delete j.allowManagedHooksOnly'; roda; confere_quebra trava_hooks_nao_gerenciados "allowManagedHooksOnly"
cenario; printf '#!/bin/sh\necho "sei la"\n' > "$T/cli/claude"; roda; confere_quebra claude_versao_ilegivel "Claude"
# versão do Claude diferente da aprovada (claude_versao.aprovada da Tarefa 6; sem ele, a fixada no versao_fixada.json)
cenario; printf '#!/bin/sh\necho "2.2.0 (Claude Code)"\n' > "$T/cli/claude"; roda; confere_quebra claude_versao_nao_aprovada "aprovada"
cenario; echo "2.0.0 (Claude Code)" > "$R/var/lib/balcao/claude_versao.aprovada"; roda; confere_quebra claude_diferente_da_aprovada "aprovada"
cenario; printf '#!/bin/sh\necho "2.2.0 (Claude Code)"\n' > "$T/cli/claude"; echo "2.2.0 (Claude Code)" > "$R/var/lib/balcao/claude_versao.aprovada"; roda
if [ "$RC" -ne 0 ]; then falha claude_aprovada_pelo_canario "rc=$RC: $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
elif ! grep -qx 'claude_versao=2.2.0 (Claude Code)' "$OK_ARQ"; then falha claude_aprovada_pelo_canario "claude_versao errado no instalacao.ok"
else ok claude_aprovada_pelo_canario; fi
# falha DEPOIS de gravar o instalacao.ok (o mv final não consegue: managed-settings.json é pasta com uma pasta
# trava.json dentro) ⇒ o ok recém-gravado some (trap EXIT) e o trava.json fica
cenario; rm "$CC/managed-settings.json"; mkdir -p "$CC/managed-settings.json/trava.json/x"; roda
if [ "$RC" -eq 0 ]; then falha falha_depois_do_ok "rc=0 com o mv impossível"
elif [ -e "$OK_ARQ" ]; then falha falha_depois_do_ok "instalacao.ok presente"
elif [ ! -f "$CC/trava.json" ]; then falha falha_depois_do_ok "trava.json sumiu"
else ok falha_depois_do_ok; fi
# sem medições (item 6 da trava simples): orçamento e SETUP_T0 não mudam nada; instalacao.ok sem TEMPOS
cenario; EXTRA_ENV=(VERIFICAR_ORCAMENTO_S=0 SETUP_T0=ontem); roda
if [ "$RC" -ne 0 ] || [ ! -f "$OK_ARQ" ]; then falha sem_medicoes "rc=$RC com orçamento 0 e SETUP_T0=ontem (esperado rc 0 e ok)"
elif grep -q '^TEMPOS=' "$OK_ARQ" || printf '%s' "$SAIDA" | grep -q 'TEMPOS'; then falha sem_medicoes "ainda mede TEMPOS"
else ok sem_medicoes; fi
# morto por SIGKILL no meio (o trap EXIT não roda): o instalacao.ok velho já tem de ter sumido no início
cenario; cat > "$T/cli/claude" <<'MATA'
#!/bin/sh
p=$PPID
while [ "$p" -gt 1 ]; do
  pp=$(awk '{print $4}' "/proc/$p/stat" 2>/dev/null) || break
  grep -q verificar_instalacao "/proc/$p/cmdline" 2>/dev/null && kill -9 "$p"
  p=$pp
done
exit 0
MATA
roda; confere_quebra morto_por_sigkill
# sonda funcional: balcão (do kit e do clone, iguais) que ACEITA o que tem de recusar
cenario 's/if (!porAssercao \&\& !moduloNovo) {/if (false) {/'; roda; confere_quebra sonda_red_sem_falha_aceito "red_sem_falha"
cenario "/if (!pend) return recusa('não há RED pendente/d"; roda; confere_quebra sonda_green_sem_red_aceito "green_sem_red"

# sonda que quebra no meio da montagem (sem git no PATH: lança depois do mkdtemp) não deixa a pasta temporária
cenario; mkdir -p "$T/tmpd"
SAIDA=$(env -i PATH=/nao-existe TMPDIR="$T/tmpd" "$NODE_REAL" "$K/kit_nuvem/sonda_balcao.mjs" "$K/tools" 2>&1); RC=$?
if [ "$RC" -eq 0 ]; then falha sonda_limpa_se_montar_quebra "rc=0 sem git"
elif ! printf '%s\n' "$SAIDA" | grep -q '^sonda: FALHOU'; then falha sonda_limpa_se_montar_quebra "sem 'sonda: FALHOU': $SAIDA"
elif [ -n "$(ls -A "$T/tmpd")" ]; then falha sonda_limpa_se_montar_quebra "sobrou em TMPDIR: $(ls -A "$T/tmpd" | tr '\n' ' ')"
else ok sonda_limpa_se_montar_quebra; fi

# sonda com assinatura de commit obrigatória no git do usuário e assinador ausente (a máquina da nuvem tem
# commit.gpgsign=true no /root/.gitconfig): o repositório-fixture é descartável e não pode depender do assinador
# (achado no ensaio real, 13/12: "git ... commit -q -m base" falhou e o canário bloqueou a versão nova do Claude)
cenario; printf '[user]\n\tsigningkey = /nao-existe.pub\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tprogram = /nao-existe-assinador\n[commit]\n\tgpgsign = true\n' > "$T/gitcfg_assina"
SAIDA=$(GIT_CONFIG_GLOBAL="$T/gitcfg_assina" "$NODE_REAL" "$K/kit_nuvem/sonda_balcao.mjs" "$K/tools" 2>&1); RC=$?
if printf '%s\n' "$SAIDA" | grep -q 'Command failed: git'; then falha sonda_sem_assinador "$(printf '%s\n' "$SAIDA" | grep -m1 'Command failed')"
elif [ "$RC" -ne 0 ]; then falha sonda_sem_assinador "rc=$RC: $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
else ok sonda_sem_assinador; fi

# ---------- ganchos da porta: cada gancho do trava.json existe e, rodado uma vez com uma entrada mínima válida do
# seu evento (PreToolUse de Read, SessionStart startup, Stop sem trabalho), libera; o de versão no SessionStart, sem
# Claude ancestral, só avisa (nunca nega); e o versao.json tem de bater com o binário do Claude e com a árvore do
# Superpowers. Nenhum gancho no UserPromptSubmit (18/12: morto por tempo, bloqueava o prompt e descartava a mensagem
# do humano) ----------
cenario; roda
if [ "$RC" -ne 0 ]; then falha ganchos_rodados "rc=$RC: $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
elif ! { printf '%s\n' "$SAIDA" | grep -q 'gancho PreToolUse porta.mjs: liberou' \
    && printf '%s\n' "$SAIDA" | grep -q 'gancho PreToolUse porta_agent.mjs: liberou' \
    && printf '%s\n' "$SAIDA" | grep -q 'gancho Stop porta_stop.mjs: liberou' \
    && printf '%s\n' "$SAIDA" | grep -q 'gancho SessionStart porta_versao.mjs: versao.json bate; sem Claude fixado acima, só avisou'; }; then
  falha ganchos_rodados "saída sem as linhas dos ganchos: $(printf '%s\n' "$SAIDA" | grep gancho | tr '\n' ' ')"
else ok ganchos_rodados; fi
gancho_vira() { printf '%s\n' "$2" > "$CC/porta/$1"; }
cenario; rm "$CC/porta/porta_stop.mjs"; roda; confere_quebra gancho_inexistente "arquivo inexistente"
cenario; trava_sem 'j.hooks.Stop[0].hooks[0].command=j.hooks.Stop[0].hooks[0].command.replace("porta_stop.mjs","porta_parar.mjs")'; roda
confere_quebra managed_aponta_inexistente "porta_parar.mjs"
cenario; trava_sem 'for(const b of j.hooks.PreToolUse)for(const h of b.hooks)h.command=h.command.replace(/\S+\/node /,"/nao/existe/node ")'; roda
confere_quebra node_do_gancho_inexistente "/nao/existe/node"
cenario; gancho_vira porta_agent.mjs 'import x from "./nao_existe.mjs"'; roda; confere_quebra gancho_quebrado "porta_agent.mjs"
cenario; gancho_vira porta.mjs 'process.stderr.write("nego\n"); process.exit(2)'; roda; confere_quebra gancho_nega_read "porta.mjs"
cenario; gancho_vira porta_stop.mjs 'process.stdout.write(JSON.stringify({decision:"block",reason:"x"}))'; roda
confere_quebra stop_bloqueia_sem_trabalho "porta_stop.mjs"
cenario; gancho_vira porta_agent.mjs 'process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny"}}))'; roda
confere_quebra gancho_nega_por_json "porta_agent.mjs"
cenario; rm "$CC/versao.json"; roda; confere_quebra versao_json_ausente "porta_versao.mjs"
vj_muda() { "$NODE_REAL" -e 'const fs=require("fs"),p=process.argv[1],j=JSON.parse(fs.readFileSync(p,"utf8"));
new Function("j",process.argv[2])(j);fs.writeFileSync(p,JSON.stringify(j))' "$CC/versao.json" "$1"; }
cenario; vj_muda 'j.claude.tamanho="1"'; roda; confere_quebra versao_json_claude_diverge "porta_versao.mjs"
cenario; echo x >> "$T/cli/claude-exe"; roda; confere_quebra claude_trocado_sem_versao_json "porta_versao.mjs"
cenario; vj_muda 'j.claude.sha256="0".repeat(64)'; roda; confere_quebra versao_json_sha_diverge "porta_versao.mjs"
cenario; vj_muda 'j.superpowers.arvore_sha256="0".repeat(64)'; roda; confere_quebra versao_json_arvore_diverge "porta_versao.mjs"
cenario; vj_muda 'delete j.claude.exe'; roda; confere_quebra versao_json_malformado "porta_versao.mjs"
cenario; gancho_vira porta_versao.mjs 'process.exit(0)'; roda   # liberou sem Claude fixado acima: a porta não confere
confere_quebra versao_libera_sem_claude "porta_versao.mjs"
# ganchos VIVOS, não verde vazio (REA 16/12): o SessionStart sem Claude acima tem de AVISAR
cenario; sed -i 's/^function avisa(motivo) {$/function avisa(motivo) { return;/' "$CC/porta/porta_versao.mjs"; roda
confere_quebra versao_sessionstart_sem_aviso "porta_versao.mjs"
# gancho por mensagem recolocado (qualquer comando) no trava.json: recusa (bloqueio descarta a mensagem do humano)
cenario; trava_sem 'j.hooks.UserPromptSubmit=[{hooks:[{...j.hooks.SessionStart[0].hooks[0],onFailure:"block"}]}]'; roda
confere_quebra gancho_por_mensagem "UserPromptSubmit"
cenario; trava_sem 'j.hooks.UserPromptSubmit=[{hooks:[{type:"command",command:"true",timeout:5}]}]'; roda
confere_quebra gancho_por_mensagem_qualquer "UserPromptSubmit"

# ---------- modo canário (CLAUDE_VERSAO_NOVA, chamado pelo instalar_versao.sh): só a sonda; nunca troca nem grava ok;
# falhou ⇒ apaga o instalacao.ok como qualquer falha ----------
cenario; rm -f "$OK_ARQ"; rm "$CC/managed-mcp.json"; EXTRA_ENV=(CLAUDE_VERSAO_NOVA="2.2.0 (Claude Code)"); roda
if [ "$RC" -ne 0 ]; then falha canario_ok "rc=$RC: $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
elif ! cmp -s "$CC/managed-settings.json" "$BLOQ" || [ -e "$OK_ARQ" ] || [ ! -e "$CC/trava.json" ]; then falha canario_ok "modo canário trocou o managed ou gravou instalacao.ok"
else ok canario_ok; fi
cenario 's/if (!porAssercao \&\& !moduloNovo) {/if (false) {/'; EXTRA_ENV=(CLAUDE_VERSAO_NOVA="2.2.0 (Claude Code)"); roda
confere_quebra canario_sonda_aceita "red_sem_falha"

echo "$PASSOU ok, $FALHOU falhas (t5_verificar.sh)"
[ "$FALHOU" -eq 0 ]
