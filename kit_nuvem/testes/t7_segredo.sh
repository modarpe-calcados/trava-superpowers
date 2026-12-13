#!/bin/bash
# t7_segredo.sh - Tarefa 7: o revisor na nuvem autentica pela rede do contêiner, sem segredo no kit.
# O passo 9 do instalar_nuvem.sh (instalar_revisor) grava /etc/balcao/revisor.token root 0600 com o marcador
# público REDE_AUTENTICA; o tools/revisor_cli.js lê o marcador e roda o filho sem CLAUDE_CODE_OAUTH_TOKEN.
# Casos: sem_segredo_no_texto, token_fechado, token_sobrescrito, revisor_ao_vivo (só na nuvem, Tarefa 9).
# Tudo numa raiz falsa (TRAVA_RAIZ_TESTE=<pasta tmp>). INSTALAR_NUVEM=<cópia> troca o código testado (a sabotagem usa isso).
source "$(dirname "$0")/comum.sh"
INSTALAR_NUVEM=${INSTALAR_NUVEM:-$KIT/instalar_nuvem.sh}
REVISOR_CLI="$(dirname "$KIT")/tools/revisor_cli.js"

# roda só o passo 9 (instalar_nuvem.sh aceita `source`) numa raiz falsa; saída em $1.saida, rc em $1.rc
passo9() {
  TRAVA_RAIZ_TESTE="$1" bash -c 'source "$1" && instalar_revisor' _ "$INSTALAR_NUVEM" >"$1.saida" 2>&1
  echo $? >"$1.rc"
}

# --- sem_segredo_no_texto: nada com cara de credencial no código da Tarefa 7, na saída do passo 9 nem no arquivo gravado
r="$(nova_raiz)"; passo9 "$r"
# Varre o kit_nuvem/ inteiro (bootstrap_ambiente.sh incluso; menos sabotar/, que planta credenciais falsas de propósito,
# e a linha SEGREDO= deste teste) + a cópia testada do passo 9 + revisor_cli.js + a saída e o arquivo gravado.
SEGREDO='sk-ant-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|CLAUDE_CODE_OAUTH_TOKEN=[A-Za-z0-9_-]{8,}'
achados=$({ grep -rhE --exclude-dir=sabotar -- "$SEGREDO" "$KIT" | grep -v "^SEGREDO='"
  cat "$INSTALAR_NUVEM" "$REVISOR_CLI" "$r.saida" "$r/etc/balcao/revisor.token" | grep -E -- "$SEGREDO"; } 2>/dev/null | grep -c .)
if [ "$achados" = 0 ]; then ok "sem_segredo_no_texto"; else falha "sem_segredo_no_texto" "$achados linha(s) com cara de credencial"; fi

# --- token_fechado: rc 0, arquivo root:root 0600, conteúdo = marcador + \n, e o revisor_cli reconhece o marcador
f="$r/etc/balcao/revisor.token"
if [ "$(cat "$r.rc")" != 0 ]; then falha "token_fechado" "passo 9 rc=$(cat "$r.rc"): $(head -3 "$r.saida")"
elif [ ! -f "$f" ]; then falha "token_fechado" "não gravou $f"
elif [ "$(stat -c '%U:%G %a' "$f")" != "root:root 600" ]; then falha "token_fechado" "permissão $(stat -c '%U:%G %a' "$f")"
elif ! printf 'REDE_AUTENTICA\n' | cmp -s - "$f"; then falha "token_fechado" "conteúdo não é exatamente o marcador"
elif [ "$(node -e 'const c = require(process.argv[1]); process.stdout.write(String(c.lerToken(process.argv[2]) === c.MARCADOR_REDE))' "$REVISOR_CLI" "$f" 2>&1)" != true ]; then
  falha "token_fechado" "revisor_cli.lerToken não devolve o marcador"
else ok "token_fechado"; fi

# --- token_sobrescrito: um token velho (outro conteúdo, 0644) é trocado pelo marcador 0600; nada sobra ao lado
r="$(nova_raiz)"; mkdir -p "$r/etc/balcao"; printf 'token-velho\n' >"$r/etc/balcao/revisor.token"; chmod 0644 "$r/etc/balcao/revisor.token"
passo9 "$r"; f="$r/etc/balcao/revisor.token"
sobra=$(find "$r/etc/balcao" -mindepth 1 ! -name revisor.token | wc -l)
if [ "$(cat "$r.rc")" = 0 ] && printf 'REDE_AUTENTICA\n' | cmp -s - "$f" && [ "$(stat -c '%a' "$f")" = 600 ] && [ "$sobra" = 0 ]; then
  ok "token_sobrescrito"
else falha "token_sobrescrito" "rc=$(cat "$r.rc") modo=$(stat -c '%a' "$f" 2>/dev/null) sobra=$sobra"; fi

# --- revisor_ao_vivo: chamar o CLI de verdade pela rede autenticada só existe na nuvem
echo "pula: revisor_ao_vivo — só na nuvem (Tarefa 9)"

fim
