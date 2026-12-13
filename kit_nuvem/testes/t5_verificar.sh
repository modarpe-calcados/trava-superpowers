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

# cenario [sed do balcao.js]: cenário que passa inteiro. Variáveis: T, R (raiz falsa), K (kit), CC, OK_ARQ, BLOQ.
cenario() {
  T=$(mktemp -d); TMPS+=("$T"); R=$T/raiz; K=$T/kit
  kit_copia "$K" "${1:-}"
  BLOQ=$K/kit_nuvem/managed/bloqueio.json
  # usuários sem login
  mkdir -p "$R/etc"
  printf 'root:x:0:0::/root:/bin/bash\nbalcao:x:996:995::/tmp:/usr/sbin/nologin\njuiz:x:995:994::/tmp:/usr/sbin/nologin\n' > "$R/etc/passwd"
  # pastas de ocultos/pareceres 0700 root
  install -d -m 0700 "$R/srv/balcao-ocultos/fx" "$R/srv/balcao-pareceres/fx"
  # clone com o balcão do kit em <clone>/tools (decisão (b))
  mkdir -p "$R/home/user/fx" && cp -R "$K/tools" "$R/home/user/fx/"
  # managed-mcp, managed-settings = bloqueio, trava.json falso mínimo (o da Tarefa 4 ainda não está neste ramo)
  CC=$R/etc/claude-code; install -d -m 0755 "$CC"
  printf '{"mcpServers":{"balcao":{"command":"%s","args":["/home/user/fx/tools/balcao.js","--projeto","fx"]}}}\n' "$NODE_REAL" > "$CC/managed-mcp.json"
  chmod 0644 "$CC/managed-mcp.json"
  cp "$BLOQ" "$CC/managed-settings.json"
  # (com as chaves que a verificação exige da trava da Tarefa 4)
  printf '{"permissions":{"defaultMode":"default","deny":["Write(/srv/**)","Read(//srv/balcao-ocultos/**)"]},%s\n' \
    '"allowManagedHooksOnly":true,"sandbox":{"enabled":true,"allowUnsandboxedCommands":false},"trava_falsa_do_t5":true}' > "$CC/trava.json"
  # Superpowers instalado no cache do plugin, como o claude plugin install deixa
  local d=$R/root/.claude/plugins/cache/superpowers-marketplace/superpowers/7.0.1
  mkdir -p "$d/.claude-plugin" "$d/skills/brainstorming"
  printf '{"name":"superpowers","version":"7.0.1"}\n' > "$d/.claude-plugin/plugin.json"
  printf 'brainstorming\n' > "$d/skills/brainstorming/SKILL.md"
  printf '{"version":2,"plugins":{"superpowers@superpowers-marketplace":[{"scope":"user","installPath":"%s","version":"7.0.1"}]}}\n' \
    "$d" > "$R/root/.claude/plugins/installed_plugins.json"
  SP_DIR=$d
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
     || ! grep -qxE 'TEMPOS=verificacao=[0-9]+(\.[0-9]+)? sonda=[0-9]+(\.[0-9]+)?' "$OK_ARQ"; then falha tudo_ok "campos do instalacao.ok: $(tr '\n' ' ' < "$OK_ARQ")"
elif ! printf '%s\n' "$SAIDA" | grep -q 'sonda: green_sem_red recusado'; then falha tudo_ok "sonda não mediu o GREEN sem RED"
else ok tudo_ok; echo "      $(grep '^TEMPOS=' "$OK_ARQ")"; printf '%s\n' "$SAIDA" | grep '^sonda:' | sed 's/^/      /'; fi

# ---------- uma quebra por linha ----------
cenario; sed -i 's#^juiz:\(.*\):/usr/sbin/nologin$#juiz:\1:/bin/bash#' "$R/etc/passwd"; roda; confere_quebra usuario_com_login "juiz"
cenario; sed -i '/^balcao:/d' "$R/etc/passwd"; roda; confere_quebra usuario_ausente "balcao"
cenario; chmod 0755 "$R/srv/balcao-ocultos/fx"; roda; confere_quebra ocultos_nao_0700 "balcao-ocultos"
cenario; chmod 0750 "$R/srv/balcao-pareceres/fx"; roda; confere_quebra pareceres_nao_0700 "balcao-pareceres"
cenario; printf '#!/bin/sh\nexit 1\n' > "$T/bin/unshare"; chmod +x "$T/bin/unshare"; roda; confere_quebra jaula_quebrada "jaula"
cenario; rm "$R/usr/bin/bwrap"; roda; confere_quebra sem_bwrap "bwrap"
cenario; chmod -x "$R/usr/bin/socat"; roda; confere_quebra sem_socat "socat"
cenario; bwrap_falso morto; roda; confere_quebra sandbox_nao_sobe "sandbox"
cenario; bwrap_falso root; roda; confere_quebra sandbox_deixa_escrever_srv "sandbox"
if ls "$R/srv/balcao-ocultos/fx/.sonda_sb" >/dev/null 2>&1; then falha sandbox_deixa_escrever_srv "sonda deixou .sonda_sb em /srv"; fi
cenario; bwrap_falso mente; roda; confere_quebra sandbox_escreve_srv_e_diz_ok "deixa escrever em /srv"
cenario; echo mexido >> "$SP_DIR/skills/brainstorming/SKILL.md"; roda; confere_quebra superpowers_fora_da_arvore "Superpowers"
# Superpowers nova aprovada sozinha pelo instalar_versao.sh (Tarefa 6): vale se (versão, árvore) == superpowers.aprovada
sp_nova() { # o instalado vira 7.1.0 (plugin.json e installed_plugins.json)
  printf '{"name":"superpowers","version":"7.1.0"}\n' > "$SP_DIR/.claude-plugin/plugin.json"
  printf '{"version":2,"plugins":{"superpowers@superpowers-marketplace":[{"scope":"user","installPath":"%s","version":"7.1.0"}]}}\n' \
    "$SP_DIR" > "$R/root/.claude/plugins/installed_plugins.json"
}
SP_REG=var/lib/balcao/superpowers.aprovada
cenario; sp_nova; printf '7.1.0\t%s\n' "$(arvore_ref "$SP_DIR")" > "$R/$SP_REG"; roda
if [ "$RC" -ne 0 ]; then falha sp_nova_igual_ao_registro "rc=$RC: $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
elif ! grep -qx "arvore_sha256=$(arvore_ref "$SP_DIR")" "$OK_ARQ"; then falha sp_nova_igual_ao_registro "arvore_sha256 errado no instalacao.ok"
else ok sp_nova_igual_ao_registro; fi
cenario; sp_nova; printf '7.1.0\t%s\n' "$(printf c%.0s {1..64})" > "$R/$SP_REG"; roda; confere_quebra sp_nova_arvore_diferente_do_registro "Superpowers"
cenario; sp_nova; printf '7.2.0\t%s\n' "$(arvore_ref "$SP_DIR")" > "$R/$SP_REG"; roda; confere_quebra sp_nova_versao_diferente_do_registro "Superpowers"
cenario; sp_nova; roda; confere_quebra sp_nova_sem_registro "Superpowers"
cenario; sp_nova; printf '7.1.0\t%s\n' "$(arvore_ref "$SP_DIR")" > "$T/reg"; ln -s "$T/reg" "$R/$SP_REG"; roda; confere_quebra sp_registro_link "Superpowers"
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
cenario; tools_do_projeto; rm "$R/home/user/fx/tools/juiz.js"; roda; confere_quebra tools_falta_arquivo_do_kit "tools/juiz.js"
cenario; tools_do_projeto; rm "$R/home/user/fx/tools/sp_congelados/involucro_prova.mjs"; roda; confere_quebra tools_falta_arquivo_do_kit_em_subpasta "tools/sp_congelados/involucro_prova.mjs"
cenario; tools_do_projeto; ln -s /etc/passwd "$R/home/user/fx/tools/planilha_definitiva/link"; roda; confere_quebra tools_com_link "link simbólico"
cenario; tools_do_projeto; rm "$R/home/user/fx/tools/juiz.js"; ln -s "$K/tools/juiz.js" "$R/home/user/fx/tools/juiz.js"; roda; confere_quebra tools_arquivo_do_kit_e_link "link simbólico"
cenario; rm "$CC/trava.json"; roda; confere_quebra sem_trava "trava.json"
cenario; echo '{' > "$CC/trava.json"; roda; confere_quebra trava_invalida "trava.json"
# chaves obrigatórias da trava (uma faltando por linha)
trava_sem() { "$NODE_REAL" -e 'const fs=require("fs"),p=process.argv[1],j=JSON.parse(fs.readFileSync(p,"utf8"));
new Function("j",process.argv[2])(j);fs.writeFileSync(p,JSON.stringify(j))' "$CC/trava.json" "$1"; }
cenario; trava_sem 'j.sandbox.enabled=false'; roda; confere_quebra trava_sandbox_desligada "sandbox.enabled"
cenario; trava_sem 'delete j.sandbox'; roda; confere_quebra trava_sem_sandbox "sandbox.enabled"
cenario; trava_sem 'j.sandbox.allowUnsandboxedCommands=true'; roda; confere_quebra trava_permite_fora_da_sandbox "allowUnsandboxedCommands"
cenario; trava_sem 'delete j.allowManagedHooksOnly'; roda; confere_quebra trava_hooks_nao_gerenciados "allowManagedHooksOnly"
cenario; trava_sem 'j.permissions.deny=j.permissions.deny.filter(r=>!r.includes("balcao-ocultos"))'; roda; confere_quebra trava_sem_deny_ocultos "balcao-ocultos"
cenario; printf '#!/bin/sh\necho "sei la"\n' > "$T/cli/claude"; roda; confere_quebra claude_versao_ilegivel "Claude"
# versão do Claude diferente da aprovada (claude_versao.aprovada da Tarefa 6; sem ele, a fixada no versao_fixada.json)
cenario; printf '#!/bin/sh\necho "2.2.0 (Claude Code)"\n' > "$T/cli/claude"; roda; confere_quebra claude_versao_nao_aprovada "aprovada"
cenario; echo "2.0.0 (Claude Code)" > "$R/var/lib/balcao/claude_versao.aprovada"; roda; confere_quebra claude_diferente_da_aprovada "aprovada"
cenario; printf '#!/bin/sh\necho "2.2.0 (Claude Code)"\n' > "$T/cli/claude"; echo "2.2.0 (Claude Code)" > "$R/var/lib/balcao/claude_versao.aprovada"; roda
if [ "$RC" -ne 0 ]; then falha claude_aprovada_pelo_canario "rc=$RC: $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
elif ! grep -qx 'claude_versao=2.2.0 (Claude Code)' "$OK_ARQ"; then falha claude_aprovada_pelo_canario "claude_versao errado no instalacao.ok"
else ok claude_aprovada_pelo_canario; fi
cenario; EXTRA_ENV=(VERIFICAR_ORCAMENTO_S=0); roda; confere_quebra orcamento_estourado "orçamento"
# falha DEPOIS de gravar o instalacao.ok (o mv final não consegue: managed-settings.json é pasta com uma pasta
# trava.json dentro) ⇒ o ok recém-gravado some (trap EXIT) e o trava.json fica
cenario; rm "$CC/managed-settings.json"; mkdir -p "$CC/managed-settings.json/trava.json/x"; roda
if [ "$RC" -eq 0 ]; then falha falha_depois_do_ok "rc=0 com o mv impossível"
elif [ -e "$OK_ARQ" ]; then falha falha_depois_do_ok "instalacao.ok presente"
elif [ ! -f "$CC/trava.json" ]; then falha falha_depois_do_ok "trava.json sumiu"
else ok falha_depois_do_ok; fi
# SETUP_T0 (epoch do início do instalar_nuvem.sh): TEMPOS mede o setup inteiro, rotulado
cenario; EXTRA_ENV=(SETUP_T0=$(( $(date +%s) - 50 ))); roda
L=$(grep '^TEMPOS=' "$OK_ARQ" 2>/dev/null)
if [ "$RC" -ne 0 ]; then falha tempos_setup_inteiro "rc=$RC: $(printf '%s\n' "$SAIDA" | tail -3 | tr '\n' ' ')"
elif ! printf '%s' "$L" | grep -qxE 'TEMPOS=setup=[0-9]+\.[0-9]+ verificacao=[0-9]+\.[0-9]+ sonda=[0-9]+\.[0-9]+'; then falha tempos_setup_inteiro "linha: '$L'"
elif ! awk -v l="$L" 'BEGIN{split(l,a,/[= ]/); exit !(a[3] >= 50 && a[3] < 600)}'; then falha tempos_setup_inteiro "setup não conta desde SETUP_T0: '$L'"
else ok tempos_setup_inteiro; echo "      $L"; fi
cenario; EXTRA_ENV=(SETUP_T0=ontem); roda; confere_quebra setup_t0_invalido "SETUP_T0"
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
