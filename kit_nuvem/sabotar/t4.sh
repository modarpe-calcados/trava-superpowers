#!/bin/bash
# Sabotagens da Tarefa 4: cada uma corrompe UMA cópia temporária de managed/trava.modelo.json e exige que
# testes/t4_trava.mjs falhe nela. Nunca toca no modelo real. Mesmo veredito de tools/sabotar_comum.sh:
# âncora literal que não aparece exatamente uma vez = ANCORA_MORTA; cópia que não é JSON = SABOTAGEM_QUEBRADA.
# Uso: bash kit_nuvem/sabotar/t4.sh   (saída SABOTAGENS_OK e exit 0, ou exit 1)
set -u
K="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOD="$K/managed/trava.modelo.json"; TESTE="$K/testes/t4_trava.mjs"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
falhas=0; mordidas=0

roda() { TRAVA_MODELO="$1" timeout 60 node --test "$TESTE" >"$T/saida" 2>&1; }

roda "$MOD" || { echo "BASE_VERMELHA: t4_trava.mjs falha sem sabotagem"; exit 1; }
# controle: a cópia montada como sabota monta (cp para $T/<nome>.json), SEM sabotagem, tem de passar; a base acima roda
# no modelo real, não na cópia. Senão toda sabotagem "morde" sem provar nada (achado na caixa do PC). Falhou -> rc=2.
cp "$MOD" "$T/controle.json"
roda "$T/controle.json" || { echo "CONTROLE FALHOU: t4.sh (cópia sem sabotagem $T/controle.json)"; tail -n 15 "$T/saida"; exit 2; }
echo "controle: cópia sem sabotagem passa"

sabota() {
  local nome="$1"; shift
  [ -n "${SABOTAR_SO:-}" ] && ! printf '%s' "$nome" | grep -qE -- "$SABOTAR_SO" && return 0  # SABOTAR_SO=regex: só as que casam
  local c="$T/$nome.json"
  cp "$MOD" "$c"
  while [ $# -ge 2 ]; do
    if ! A="$1" B="$2" node -e '
      const fs=require("fs"),f=process.argv[1],t=fs.readFileSync(f,"utf8"),a=process.env.A
      if (t.split(a).length!==2) process.exit(3)
      fs.writeFileSync(f,t.replace(a,()=>process.env.B))' "$c"; then
      echo "ANCORA_MORTA: $nome: $1"; falhas=$((falhas+1)); return
    fi
    shift 2
  done
  if ! node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8").replace(/@\w+@/g,"x"))' "$c" 2>/dev/null; then
    echo "SABOTAGEM_QUEBRADA: $nome (JSON inválido)"; falhas=$((falhas+1)); return
  fi
  if roda "$c"; then echo "NAO_MORDEU: $nome"; falhas=$((falhas+1))
  else echo "MORDEU: $nome ($(grep -m1 -oE '^not ok [0-9]+ - [a-z_]+' "$T/saida"))"; mordidas=$((mordidas+1)); fi
}

# web_livre
sabota webfetch_negado '"Agent(isolation:*)",' '"Agent(isolation:*)", "WebFetch",'
sabota sendmessage_fora '"SendMessage", ' ''
# mensagens_entre_sessoes
sabota remote_fora_allow ' "mcp__claude-code-remote__*",' ''
sabota remote_negado '"Agent(isolation:*)",' '"Agent(isolation:*)", "mcp__claude-code-remote__send_message",'
sabota strict_allowlist '"network": {' '"network": { "strictAllowlist": true,'
# rede livre: voltar a uma lista de domínios (só .com, ou .com + .org) ou negar um host tem de morder
sabota rede_so_com '"allowedDomains": ["*"]' '"allowedDomains": ["*.com"]'
sabota rede_lista_tld '"allowedDomains": ["*"]' '"allowedDomains": ["*", "*.com", "*.org"]'
sabota rede_negada '"allowedDomains": ["*"]' '"allowedDomains": ["*"], "deniedDomains": ["*.org"]'
# terminal_livre
sabota bash_fora_allow '"Bash", ' ''
sabota sem_escrita_tmp '"allowWrite": ["/"]' '"allowWrite": ["~", "/home/user"]'
sabota sem_escrita_casa '"allowWrite": ["/"]' '"allowWrite": ["/tmp", "/home/user"]'
# bash_instala_fora_da_casa: voltar o allowWrite antigo (só /tmp, casa e /home/user) barra apt, npm -g, /usr/local, /opt
sabota allowwrite_antigo '"allowWrite": ["/"]' '"allowWrite": ["/tmp", "~", "/home/user"]'
sabota allowwrite_sem_opt '"allowWrite": ["/"]' '"allowWrite": ["/tmp", "~", "/home/user", "/usr/local"]'
# codigo_so_pelo_balcao
sabota edit_fechado_livre '"Edit(/@FECHADO@/**)",' ''
sabota edit_arquivo_fechado_livre '"Edit(/@FECHADO@)",' ''
sabota edit_srv_livre '"Edit(//srv/**)",' ''
sabota bash_grava_fechado '"denyWrite": ["@FECHADO@", ' '"denyWrite": ['
# (com allowWrite ["/"], tirar um item do denyWrite já é violação sozinho)
sabota bash_grava_opt '"/opt/balcao", "/var/lib/balcao",' '"/var/lib/balcao",'
sabota bash_grava_etc '"/etc", ' ''
sabota edit_tudo_negado '"Agent(isolation:*)",' '"Agent(isolation:*)", "Edit(//**)",'
# sandbox_ligado
sabota sandbox_desligado '"enabled": true' '"enabled": false'
sabota fura_sandbox '"allowUnsandboxedCommands": false' '"allowUnsandboxedCommands": true'
sabota falha_aberta '"failIfUnavailable": true' '"failIfUnavailable": false'
sabota comando_excluido '"failIfUnavailable": true,' '"failIfUnavailable": true, "excludedCommands": ["git *"],'
# sem_bypass
sabota bypass_liberado '"disableBypassPermissionsMode": "disable"' '"disableBypassPermissionsMode": "enable"'
sabota regras_do_usuario '"allowManagedPermissionRulesOnly": true' '"allowManagedPermissionRulesOnly": false'
sabota agent_isolado '"Agent(isolation:*)",' ''
# ferramenta_livre: voltar a lista fechada (dontAsk), travar o modo auto ou negar ferramenta inteira tem de morder
sabota lista_fechada '"permissions": {' '"permissions": { "defaultMode": "dontAsk",'
sabota auto_travado '"permissions": {' '"permissions": { "disableAutoMode": "disable",'
sabota outro_mcp_negado '"Agent(isolation:*)",' '"Agent(isolation:*)", "mcp__*",'
sabota ferramenta_nova_negada '"Agent(isolation:*)",' '"Agent(isolation:*)", "FerramentaNova",'
# hooks_so_managed
sabota hooks_do_usuario '"allowManagedHooksOnly": true' '"allowManagedHooksOnly": false'
sabota sem_porta_agent '"matcher": "Agent|Task"' '"matcher": "Agentx"'
# item 7: tira do matcher do despacho, uma por vez, cada ferramenta com despacho: true no balcao.js
MATCHER_DESP="$(node -e '
  const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).hooks.PreToolUse.map(x=>x.matcher).find(x=>/mcp__balcao__/.test(x)); console.log(m)' "$MOD")"
DESP="$(node -e '
  const b=(require("fs").readFileSync(process.argv[1],"utf8").match(/\nconst FERRAMENTAS = \[([\s\S]*?)\n\];/)||[])[1]||""
  console.log(b.split(/\n  \{ name: /).slice(1).filter(e=>/\bdespacho: true\b/.test(e)).map(e=>e.match(/^.([a-z_]+)/)[1]).join(" "))' "$K/../tools/balcao.js")"
[ "$(wc -w <<<"$DESP")" -ge 5 ] || { echo "ANCORA_MORTA: FERRAMENTAS do balcao.js não lida ($DESP)"; falhas=$((falhas+1)); }
for n in $DESP; do
  SEM="$(printf '%s' "$MATCHER_DESP" | tr '|' '\n' | grep -vx "mcp__balcao__$n" | paste -sd'|')"
  sabota "despacho_sem_$n" "\"matcher\": \"$MATCHER_DESP\"" "\"matcher\": \"$SEM\""
done
sabota hook_fora_porta '/etc/claude-code/porta/porta_stop.mjs' '/tmp/porta_stop.mjs'
sabota hook_porta_inexistente '/etc/claude-code/porta/porta_stop.mjs' '/etc/claude-code/porta/porta_parar.mjs'
sabota sp_nao_forcado '"superpowers@superpowers-marketplace": true' '"superpowers@superpowers-marketplace": false'
sabota sem_stop '"Stop": [' '"StopX": ['
# sem_gancho_por_mensagem (18/12): gancho no UserPromptSubmit morto por tempo descartava a mensagem do humano
sabota volta_gancho_por_mensagem '"Stop": [' '"UserPromptSubmit": [ { "hooks": [ { "type": "command", "command": "VERSAO_JSON=/etc/claude-code/versao.json /usr/bin/timeout -s KILL 20 @NODE@ /etc/claude-code/porta/porta_versao.mjs || exit 2", "timeout": 30, "onFailure": "block" } ] } ], "Stop": ['
# plugins_sem_escrita: a árvore do Superpowers se protege estática (Bash no sandbox e Edit)
sabota plugins_gravavel_bash '"/root/.claude/projects", "/root/.claude/plugins"]' '"/root/.claude/projects"]'
sabota plugins_edit_livre '"Edit(//root/.claude/plugins/**)"' '"Edit(//root/.claude/plugins-x/**)"'
sabota sessionstart_sem_versao '/etc/claude-code/porta/porta_versao.mjs || exit 2", "timeout": 30 }' '/etc/claude-code/porta/porta_stop.mjs || exit 2", "timeout": 30 }'

# sem_ocultos
sabota volta_ocultos '"Read(//etc/balcao/**)"' '"Read(//srv/balcao-ocultos/**)", "Read(//etc/balcao/**)"'
# pareceres_legiveis_sem_escrita: voltar a negar a leitura dos pareceres tem de ser pego (regra e sandbox)
sabota read_pareceres_negado '"Read(//etc/balcao/**)"' '"Read(//srv/balcao-pareceres/**)", "Read(//etc/balcao/**)"'
sabota bash_nao_le_pareceres '"denyRead": ["/etc/balcao"]' '"denyRead": ["/srv/balcao-pareceres", "/etc/balcao"]'
# etc_balcao_sem_leitura (revisor.token): tirar /etc/balcao do deny ou do denyRead tem de ser pego
sabota read_etc_balcao_livre '"Edit(/@KIT@/**)",' '"Edit(/@KIT@/**)"' '"Read(//etc/balcao/**)"' ''
sabota bash_le_etc_balcao '"denyRead": ["/etc/balcao"]' '"denyRead": []'
# var_lib_balcao_sem_escrita
sabota edit_var_lib_livre '"Edit(//var/lib/balcao*/**)",' ''
sabota bash_grava_entregas '"/var/lib/balcao-entregas", ' ''
# arvore_do_projeto_sem_escrita (tools/ e testes/ além de src e .git)
sabota edit_so_src_git '"Edit(/@FECHADO@/**)",' '"Edit(/@RAIZ@/src/**)", "Edit(/@RAIZ@/.git/**)",'
sabota bash_grava_tools '"denyWrite": ["@FECHADO@", ' '"denyWrite": ["@RAIZ@/src", "@RAIZ@/.git", '
# raiz_livre_fora_do_fechado (prova real 16/12): voltar a fechar a raiz inteira tem de ser pego
sabota edit_raiz_inteira_fechada '"Edit(/@FECHADO@/**)",' '"Edit(/@FECHADO@/**)", "Edit(/@RAIZ@/**)",'
sabota bash_raiz_inteira_fechada '"denyWrite": ["@FECHADO@", ' '"denyWrite": ["@FECHADO@", "@RAIZ@", '
# item 5 do parecer: ferramenta a mais no matcher do despacho (o matcher é exatamente FERRAMENTAS_DESPACHO)
sabota despacho_a_mais "\"matcher\": \"$MATCHER_DESP\"" "\"matcher\": \"$MATCHER_DESP|mcp__balcao__fantasma\""
# kit_legivel_sem_escrita: kit é público (leitura livre), escrita continua fechada
sabota read_kit_negado '"Read(//etc/balcao/**)"' '"Read(/@KIT@/**)", "Read(//etc/balcao/**)"'
sabota bash_nao_le_kit '"denyRead": ["/etc/balcao"]' '"denyRead": ["/etc/balcao", "@KIT@"]'
sabota edit_kit_livre '"Edit(/@KIT@/**)",' ''
sabota bash_grava_kit '"/var/lib/balcao-sessoes", "@KIT@"' '"/var/lib/balcao-sessoes"'
# transcript_protegido (regra B): o agente não forja mensagem humana no .jsonl das conversas
sabota bash_grava_transcript '"@KIT@", "/root/.claude/projects", ' '"@KIT@", '
sabota edit_transcript_livre '"Edit(//root/.claude/projects/**)",' ''
# leitura_livre_fora_dos_segredos (excesso)
sabota read_tudo_negado '"Read(//etc/balcao/**)"' '"Read(//etc/balcao/**)", "Read(//**)"'
sabota read_negado_inteiro '"Read(//etc/balcao/**)"' '"Read(//etc/balcao/**)", "Read"'
sabota bash_nao_le_casa '"denyRead": [' '"denyRead": ["/home/user", "~", '
sabota bash_nao_le_etc '"denyRead": ["/etc/balcao"]' '"denyRead": ["/etc"]'
sabota bash_nao_le_srv '"denyRead": ["/etc/balcao"]' '"denyRead": ["/srv", "/etc/balcao"]'
sabota allowread_reabre '"denyRead": [' '"allowRead": ["/srv"], "denyRead": ['
# ferramenta nova liberada (PreToolUse "*" com allow fixo, como o item 11 do kit_pc)
LIB='{ "type": "command", "command": "printf %s '"'"'{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"allow\"}}'"'"'", "timeout": 10 }'
POR_AGENT='porta_agent.mjs || exit 2", "timeout": 30, "onFailure": "block" }'
sabota libera_sem_allow '\"permissionDecision\":\"allow\"' '\"permissionDecision\":\"ask\"'
sabota libera_removido "$(printf '      },\n      {\n        "matcher": "*",\n        "hooks": [\n          %s\n        ]\n      }\n    ],' "$LIB")" '      }
    ],'
sabota libera_matcher_x '"matcher": "*",' '"matcher": "x",'
sabota libera_juntado_na_porta "$POR_AGENT" "$POR_AGENT, $LIB" '"matcher": "*",' '"matcher": "x",'
sabota libera_duplicado "$LIB" "$LIB, $LIB"
sabota libera_primeiro '"PreToolUse": [' "\"PreToolUse\": [ { \"matcher\": \"*\", \"hooks\": [ $LIB ] },"
sabota libera_tira_exit2_porta "$POR_AGENT" 'porta_agent.mjs", "timeout": 30, "onFailure": "block" }'
sabota libera_tira_deny_agent '"Agent(isolation:*)",' ''
sabota libera_desliga_regras_managed '"allowManagedPermissionRulesOnly": true' '"allowManagedPermissionRulesOnly": false'

# GitHub só pelo balcão: o Bash do sandbox não pode alcançar o GitHub nem sair do sandbox
sabota ghbalcao:sem_github_com '["github.com", ' '['
sabota ghbalcao:sem_curinga_github '"*.github.com", ' ''
sabota ghbalcao:fora_do_sandbox '"allowUnsandboxedCommands": false' '"allowUnsandboxedCommands": true'
# v10 B: a API da Cloudflare fica fora do Bash, e só ela
sabota v10b_cloudflare_livre ', "api.cloudflare.com"]' ']'
sabota v10b_cloudflare_so_curinga_errado '"api.cloudflare.com"' '"*.api.cloudflare.com"'
sabota v10b_cloudflare_inteira '"api.cloudflare.com"' '"api.cloudflare.com", "*.cloudflare.com"'

# prazo da ferramenta MCP: a nuvem corta em 60 s; o managed tem de cobrir testes + revisor do balcão
sabota mcpprazo:sem_chave '"MCP_TOOL_TIMEOUT": "2400000"' ''
sabota mcpprazo:60000 '"MCP_TOOL_TIMEOUT": "2400000"' '"MCP_TOOL_TIMEOUT": "60000"'

echo "mordidas=$mordidas falhas=$falhas"
if [ -n "${SABOTAR_SO:-}" ]; then  # filtro que não casa nada não prova nada
  [ "$falhas" -eq 0 ] && [ "$mordidas" -gt 0 ] && { echo "SABOTAGENS_PARCIAIS_OK ($mordidas mordidas; filtro: $SABOTAR_SO)"; exit 0; }
  echo SABOTAGENS_FALHARAM; exit 1
fi
[ "$falhas" -eq 0 ] && { echo SABOTAGENS_OK; exit 0; }
echo SABOTAGENS_FALHARAM; exit 1
