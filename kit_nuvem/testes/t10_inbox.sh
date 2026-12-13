#!/bin/bash
# t10_inbox.sh - mensagens entre sessões (item 2): a sessão da nuvem RECEBE mensagens de outras sessões.
# O instalar_nuvem.sh (ligar_inbox) grava "crossSessionInbound": "accept" em /root/.claude/settings.json,
# preservando as outras chaves que já estiverem lá. Casos: grava, preserva, troca, idempotente, json_invalido.
# Tudo numa raiz falsa (TRAVA_RAIZ_TESTE=<pasta tmp>). INSTALAR_NUVEM=<cópia> troca o código testado (a sabotagem usa isso).
source "$(dirname "$0")/comum.sh"
INSTALAR_NUVEM=${INSTALAR_NUVEM:-$KIT/instalar_nuvem.sh}

# liga <raiz>: roda só ligar_inbox (instalar_nuvem.sh aceita `source`); RC recebe o código de saída
liga() { RC=0; TRAVA_RAIZ_TESTE="$1" bash -c 'source "$1" && ligar_inbox' _ "$INSTALAR_NUVEM" >"$1.saida" 2>&1 || RC=$?; }
cfg() { echo "$1/root/.claude/settings.json"; }
# chave <raiz> <nome>: valor JSON da chave no settings.json (ou ERRO)
chave() { node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(JSON.stringify(c[process.argv[2]]))' "$(cfg "$1")" "$2" 2>/dev/null || echo ERRO; }

# --- grava: sem settings.json ⇒ cria com crossSessionInbound "accept", dono root
r="$(nova_raiz)"; liga "$r"
if [ "$RC" != 0 ]; then falha grava "rc=$RC: $(head -3 "$r.saida")"
elif [ "$(chave "$r" crossSessionInbound)" != '"accept"' ]; then falha grava "crossSessionInbound=$(chave "$r" crossSessionInbound)"
elif [ "$(stat -c %U "$(cfg "$r")")" != root ]; then falha grava "dono não é root"
else ok grava; fi

# --- preserva: as chaves que já existem ficam como estavam
r="$(nova_raiz)"; mkdir -p "$r/root/.claude"
printf '{"model":"opus","env":{"A":"1"}}\n' > "$(cfg "$r")"; liga "$r"
if [ "$RC" != 0 ]; then falha preserva "rc=$RC: $(head -3 "$r.saida")"
elif [ "$(chave "$r" crossSessionInbound)" != '"accept"' ]; then falha preserva "crossSessionInbound=$(chave "$r" crossSessionInbound)"
elif [ "$(chave "$r" model)" != '"opus"' ] || [ "$(chave "$r" env)" != '{"A":"1"}' ]; then falha preserva "outras chaves mudaram: $(cat "$(cfg "$r")" | tr '\n' ' ')"
else ok preserva; fi

# --- troca: um valor diferente (ex.: "deny") vira "accept"
r="$(nova_raiz)"; mkdir -p "$r/root/.claude"
printf '{"crossSessionInbound":"deny"}\n' > "$(cfg "$r")"; liga "$r"
if [ "$RC" != 0 ] || [ "$(chave "$r" crossSessionInbound)" != '"accept"' ]; then falha troca "rc=$RC valor=$(chave "$r" crossSessionInbound)"
else ok troca; fi

# --- idempotente: a 2ª rodada não muda um byte
r="$(nova_raiz)"; liga "$r"; a="$(sha256sum "$(cfg "$r")" 2>/dev/null | cut -d' ' -f1)"; liga "$r"; b="$(sha256sum "$(cfg "$r")" 2>/dev/null | cut -d' ' -f1)"
if [ "$RC" != 0 ] || [ -z "$a" ] || [ "$a" != "$b" ]; then falha idempotente "rc=$RC; a 2ª rodada mudou o arquivo"
else ok idempotente; fi

# --- json_invalido: settings.json quebrado ⇒ falha (rc≠0) e o arquivo fica intacto (nunca sobrescreve às cegas)
r="$(nova_raiz)"; mkdir -p "$r/root/.claude"; printf '{quebrado' > "$(cfg "$r")"; liga "$r"
if [ "$RC" = 0 ]; then falha json_invalido "rc=0 com settings.json inválido"
elif [ "$(cat "$(cfg "$r")")" != '{quebrado' ]; then falha json_invalido "o arquivo inválido foi sobrescrito"
else ok json_invalido; fi

fim
