#!/usr/bin/env bash
# t8_guarda.sh — Tarefa 8: guarda no projeto (kit_nuvem/guarda_projeto.mjs).
# Hook PreToolUse: sem /var/lib/balcao/instalacao.ok válido (managed_sha256 = sha256 do
# /etc/claude-code/managed-settings.json) ⇒ nega Edit/Write/NotebookEdit/Bash; Read livre.
# Tudo roda sob raiz falsa TRAVA_RAIZ_TESTE=<tmp>; nada é gravado em /etc, /var/lib etc. de verdade.
# Saída: uma linha "ok <caso>" ou "FALHOU <caso>: <motivo>" por caso; rc≠0 se algum falhar.
set -u
export TRAVA_TESTE=1  # a raiz falsa (TRAVA_RAIZ_TESTE, sob /tmp/) só vale com isto: kit_nuvem/raiz_teste.sh
K=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
GUARDA="$K/guarda_projeto.mjs"
EXEMPLO="$K/exemplo_settings_projeto.json"
MSG='abra esta sessão no ambiente "Código (trava)"'
falhas=0

nova_raiz() {
  RAIZ=$(mktemp -d "${TMPDIR:-/tmp}/t8_raiz.XXXXXX") || { echo "FALHOU preparo: mktemp"; exit 1; }
  case "$RAIZ" in /|"") echo "FALHOU preparo: raiz falsa vazia"; exit 1;; esac
  mkdir -p "$RAIZ/etc/claude-code" "$RAIZ/var/lib/balcao"
}
managed() { printf '%s\n' '{"allowManagedHooksOnly": true}' > "$RAIZ/etc/claude-code/managed-settings.json"; }
sha_managed() { sha256sum "$RAIZ/etc/claude-code/managed-settings.json" | cut -d' ' -f1; }
marcador() { printf '%s\n' "kit_sha=0000000000000000000000000000000000000000" "projeto=fixture" "$@" > "$RAIZ/var/lib/balcao/instalacao.ok"; }

# decisao <ferramenta> [entrada-crua] → imprime "deny|<motivo>", "permite" ou "erro rc=<n>"
decisao() {
  local ferr=$1 entrada=${2:-}
  [ -n "$entrada" ] || entrada=$(printf '{"session_id":"t8","hook_event_name":"PreToolUse","tool_name":"%s","tool_input":{"command":"true","file_path":"/tmp/x"}}' "$ferr")
  local saida rc
  saida=$(printf '%s' "$entrada" | TRAVA_RAIZ_TESTE="$RAIZ" node "$GUARDA" 2>/dev/null); rc=$?
  [ $rc = 0 ] || { echo "erro rc=$rc"; return; }
  [ -z "$saida" ] && { echo permite; return; }
  printf '%s' "$saida" | node -e '
    let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{
      try{const o=JSON.parse(t).hookSpecificOutput||{};
        if(o.hookEventName==="PreToolUse"&&o.permissionDecision==="deny")console.log("deny|"+(o.permissionDecisionReason||""));
        else if(!o.permissionDecision||o.permissionDecision==="allow")console.log("permite");
        else console.log("outro "+o.permissionDecision);
      }catch(e){console.log("json invalido")}})'
}

caso() { # caso <nome> <condição-ok> <motivo>
  if [ "$2" = sim ]; then echo "ok $1"; else echo "FALHOU $1: $3"; falhas=$((falhas+1)); fi
}

GUARDADAS="Edit Write NotebookEdit Bash Monitor PowerShell"  # tudo que escreve ou executa shell
LIVRES="Read Grep Glob WebFetch"                               # a trava não trava nada além do necessário

nega_guardadas() { # → "sim" se todas as GUARDADAS são negadas com a mensagem
  local f d
  for f in $GUARDADAS; do
    d=$(decisao "$f")
    case "$d" in "deny|"*"$MSG"*) ;; *) echo "não ($f: $d)"; return;; esac
  done
  echo sim
}

# --- aberta_no_default: Default não tem trava ⇒ sem marcador e sem managed-settings ---
nova_raiz
r=$(nega_guardadas); dr=""; for f in $LIVRES; do d=$(decisao "$f"); [ "$d" = permite ] || dr="$dr $f:$d"; done
ok=não; [ "$r" = sim ] && [ -z "$dr" ] && [ ! -e "$RAIZ/var/log/balcao/guarda.log" ] && ok=sim
caso aberta_no_default $ok "guardadas negadas: $r; livres não permitidas:${dr:- nenhuma}; guarda.log (não deve existir): $( [ -e "$RAIZ/var/log/balcao/guarda.log" ] && echo existe || echo ausente)"
rm -rf "$RAIZ"

# --- marcador_ausente: resume num contêiner recriado sem setup (managed existe, marcador não) ---
nova_raiz; managed
r=$(nega_guardadas)
caso marcador_ausente "$r" "$r"
rm -rf "$RAIZ"

# --- marcador_divergente: managed-settings trocado depois da verificação ⇒ sha não bate ---
nova_raiz; managed; marcador "managed_sha256=$(printf 'outro' | sha256sum | cut -d' ' -f1)"
r=$(nega_guardadas)
caso marcador_divergente "$r" "$r"
rm -rf "$RAIZ"

# --- marcador_sem_chave: instalacao.ok sem managed_sha256 ⇒ inválido ---
nova_raiz; managed; marcador "projeto=fx"
r=$(nega_guardadas)
caso marcador_sem_chave "$r" "$r"
rm -rf "$RAIZ"

# --- managed_ausente: marcador velho, managed-settings sumiu ---
nova_raiz; managed; marcador "managed_sha256=$(sha_managed)"; rm -f "$RAIZ/etc/claude-code/managed-settings.json"
r=$(nega_guardadas)
caso managed_ausente "$r" "$r"
rm -rf "$RAIZ"

# --- entrada_invalida: stdin quebrado ⇒ falha fechada (nega), nunca deixa passar ---
nova_raiz
d=$(decisao Bash 'isto nao e json')
ok=não; case "$d" in "deny|"*) ok=sim;; esac
caso entrada_invalida $ok "$d"
rm -rf "$RAIZ"

# --- trava_ativa: marcador válido ⇒ a guarda permite (parte local) ---
nova_raiz; managed; marcador "managed_sha256=$(sha_managed)" "projeto=fx"
ok=sim; det=""
for f in $GUARDADAS $LIVRES; do d=$(decisao "$f"); [ "$d" = permite ] || { ok=não; det="$det $f:$d"; }; done
caso trava_ativa $ok "marcador válido e ainda assim:$det"
echo "SÓ NA NUVEM (Tarefa 9) trava_ativa: com allowManagedHooksOnly o hook nem é chamado (a sessão real da prova de pronto mostra Edit/Bash livres fora das pastas do balcão)"
rm -rf "$RAIZ"

# --- exemplo_settings: o exemplo registra a guarda em todas as GUARDADAS e em nenhuma das LIVRES ---
ok=$(node -e '
  const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  const ks=Object.keys(s); const pre=(s.hooks||{}).PreToolUse||[];
  if(ks.length!==1||ks[0]!=="hooks"||Object.keys(s.hooks).length!==1||pre.length!==1){console.log("não (deve conter só o hook da guarda)");process.exit()}
  const m=new RegExp("^("+pre[0].matcher+")$"); const h=pre[0].hooks||[];
  const cobre=process.argv[2].split(" ").every(t=>m.test(t));
  const livre=process.argv[3].split(" ").every(t=>!m.test(t));
  const cmd=h.length===1&&h[0].type==="command"&&/guarda_projeto\.mjs/.test(h[0].command||"");
  console.log(cobre&&livre&&cmd?"sim":"não (cobre="+cobre+" livre="+livre+" cmd="+cmd+")");
' "$EXEMPLO" "$GUARDADAS" "$LIVRES" 2>&1)
caso exemplo_settings "$ok" "$ok"

# --- guarda_quebrada: o comando do exemplo, rodado por sh -c como o Claude roda, tem de BLOQUEAR
#     (rc=2 — só exit 2 bloqueia num PreToolUse) se o script sumir ou o node não existir;
#     e, com tudo no lugar, seguir devolvendo a decisão da guarda (rc 0 + deny no Default) ---
CMD=$(node -e 'try{const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  console.log(s.hooks.PreToolUse[0].hooks[0].command)}catch(e){}' "$EXEMPLO" 2>/dev/null)
ENTRADA='{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"true"}}'
NODE_BIN=$(command -v node)
nova_raiz
PROJ="$RAIZ/projeto"; mkdir -p "$PROJ/.claude"
r1=$(printf '%s' "$ENTRADA" | env -i TRAVA_TESTE=1 PATH="$(dirname "$NODE_BIN"):/usr/bin:/bin" CLAUDE_PROJECT_DIR="$PROJ" TRAVA_RAIZ_TESTE="$RAIZ" /bin/sh -c "$CMD" >/dev/null 2>&1; echo $?)
cp "$GUARDA" "$PROJ/.claude/guarda_projeto.mjs"
SEMNODE="$RAIZ/semnode"; mkdir -p "$SEMNODE"
r2=$(printf '%s' "$ENTRADA" | env -i TRAVA_TESTE=1 PATH="$SEMNODE" CLAUDE_PROJECT_DIR="$PROJ" TRAVA_RAIZ_TESTE="$RAIZ" /bin/sh -c "$CMD" >/dev/null 2>&1; echo $?)
s3=$(printf '%s' "$ENTRADA" | env -i TRAVA_TESTE=1 PATH="$(dirname "$NODE_BIN"):/usr/bin:/bin" CLAUDE_PROJECT_DIR="$PROJ" TRAVA_RAIZ_TESTE="$RAIZ" /bin/sh -c "$CMD" 2>/dev/null); r3=$?
ok=não; [ -n "$CMD" ] && [ "$r1" = 2 ] && [ "$r2" = 2 ] && [ "$r3" = 0 ] && case "$s3" in *'"permissionDecision":"deny"'*) ok=sim;; esac
caso guarda_quebrada $ok "script ausente rc=$r1 (quer 2); node ausente rc=$r2 (quer 2); normal rc=$r3 (quer 0 + deny)"
rm -rf "$RAIZ"

[ $falhas = 0 ] && echo "t8_guarda: todos os casos passaram" || echo "t8_guarda: $falhas caso(s) falharam"
[ $falhas = 0 ]
