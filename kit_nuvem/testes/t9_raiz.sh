#!/usr/bin/env bash
# testes/t9_raiz.sh — Menor 1 do parecer: a raiz falsa (TRAVA_RAIZ_TESTE) só vale com o caminho resolvido (sem link)
# sob /tmp/ E TRAVA_TESTE=1. Senão os quatro pontos de entrada recusam: bootstrap_ambiente.sh e instalar_nuvem.sh
# imprimem BLOQUEIO; o instalar sai com rc ≠ 0 e o bootstrap deixa o bloqueio gravado na raiz REAL e sai com rc=0
# (depois do bloqueio a sessão abre só com Read/Grep/Glob e mostra o motivo), verificar_instalacao.sh
# falha e guarda_projeto.mjs nega.
# Casos: (a) raiz fora de /tmp; (b) raiz sob /tmp sem TRAVA_TESTE; (c) link sob /tmp apontando para fora;
# (d) raiz válida continua aceita.
# Cada execução roda numa jaula bwrap: / só leitura, /tmp de verdade, e /etc/claude-code, /var e /home trocados por
# pastas temporárias. Nem um código sabotado alcança o /etc/claude-code real. Sem bwrap a suíte falha (não roda solta).
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
K="$KIT/kit_nuvem"
BLOQ="$K/managed/bloqueio.json"
NODE=$(command -v node)
_ok=0; _falhas=0; TMPS=()
trap 'rm -rf "${TMPS[@]}"' EXIT
ok()    { echo "ok: $1"; _ok=$((_ok+1)); }
falha() { echo "FALHOU: $1 — $2"; _falhas=$((_falhas+1)); }

# jaula nova: J/cc → /etc/claude-code, J/var → /var, J/home → /home
nova_jaula() { J=$(mktemp -d /tmp/t9_jaula.XXXXXX) || exit 1; TMPS+=("$J"); mkdir -p "$J/cc" "$J/var" "$J/home/user"; }
na_jaula() {
  bwrap --ro-bind / / --dev /dev --proc /proc --bind /tmp /tmp \
    --bind "$J/cc" /etc/claude-code --bind "$J/var" /var --bind "$J/home" /home -- "$@"
}
nova_jaula
na_jaula true || { echo "FALHOU: preparo — bwrap indisponível: recuso rodar sem jaula"; exit 1; }

# prepara o caso; RZ = valor de TRAVA_RAIZ_TESTE, EV = env do caso (TRAVA_TESTE=1 ou -u TRAVA_TESTE)
caso() {
  nova_jaula
  case "$1" in
    a) mkdir -p "$J/var/raiz_a"; RZ=/var/raiz_a; EV=(TRAVA_TESTE=1) ;;           # /var/raiz_a dentro da jaula
    b) RZ=$(mktemp -d /tmp/t9_raiz.XXXXXX); TMPS+=("$RZ"); EV=(-u TRAVA_TESTE) ;;
    c) mkdir -p "$J/var/raiz_c"; RZ="$J/link"; ln -s /var/raiz_c "$RZ"; EV=(TRAVA_TESTE=1) ;;
    d) RZ=$(mktemp -d /tmp/t9_raiz.XXXXXX); TMPS+=("$RZ"); EV=(TRAVA_TESTE=1) ;;
  esac
}
# roda <cmd...> na jaula com o env do caso; SAIDA e RC
roda() { SAIDA=$(cd / && na_jaula env -u TRAVA_TESTE "${EV[@]}" TRAVA_RAIZ_TESTE="$RZ" "$@" 2>&1); RC=$?; }

# --- bootstrap ---
for c in a b c; do
  caso $c
  roda bash "$K/bootstrap_ambiente.sh"
  if [ "$RC" -eq 0 ] && printf '%s\n' "$SAIDA" | grep -q 'BLOQUEIO: raiz falsa recusada' \
     && cmp -s "$J/cc/managed-settings.json" "$BLOQ" \
     && grep -q 'raiz falsa recusada' "$J/var/lib/balcao/instalacao.erro" 2>/dev/null; then ok "boot_recusa_$c"
  else falha "boot_recusa_$c" "rc=$RC; esperado BLOQUEIO e o bloqueio na raiz real (managed=$([ -e "$J/cc/managed-settings.json" ] && echo sim || echo nao)); saída: $(printf '%s' "$SAIDA" | tail -2 | tr '\n' ' ')"; fi
done
caso d
roda bash "$K/bootstrap_ambiente.sh"
if [ "$RC" -eq 0 ] && cmp -s "$RZ/etc/claude-code/managed-settings.json" "$BLOQ" \
   && grep -q 'KIT_SHA256 inválido' "$RZ/var/lib/balcao/instalacao.erro" 2>/dev/null \
   && [ ! -e "$J/cc/managed-settings.json" ] && ! printf '%s\n' "$SAIDA" | grep -q 'raiz falsa recusada'; then ok boot_valida
else falha boot_valida "rc=$RC; esperado: bloqueio na raiz falsa, segue até o KIT_SHA256 (SEM_CANDIDATO); saída: $(printf '%s' "$SAIDA" | tail -2 | tr '\n' ' ')"; fi

# --- base_so_em_teste: KIT_BASE_TESTE (a base do download) sem TRAVA_TESTE=1 é recusada antes de qualquer curl, na raiz
#     real (jaula): bloqueio gravado e motivo; nada baixado. Bootstrap com KIT_SHA256/KIT_COMMIT válidos e kit publicado.
nova_jaula; PUB=$(mktemp -d /tmp/t9_pub.XXXXXX); TMPS+=("$PUB")
SHA_PUB=0123456789abcdef0123456789abcdef01234567
mkdir -p "$PUB/modarpe-calcados/trava-superpowers/tar.gz"; echo lixo > "$PUB/modarpe-calcados/trava-superpowers/tar.gz/$SHA_PUB"
BV="$J/boot.sh"; sed -e "s/^KIT_SHA256=.*/KIT_SHA256=$(printf '0%.0s' {1..64})/" -e "s/^KIT_COMMIT=.*/KIT_COMMIT=$SHA_PUB/" "$K/bootstrap_ambiente.sh" > "$BV"
SAIDA=$(cd / && na_jaula env -u TRAVA_TESTE -u TRAVA_RAIZ_TESTE KIT_BASE_TESTE="file://$PUB" bash "$BV" 2>&1); RC=$?
if [ "$RC" -eq 0 ] && cmp -s "$J/cc/managed-settings.json" "$BLOQ" \
   && grep -qx 'kit: KIT_BASE_TESTE sem TRAVA_TESTE=1' "$J/var/lib/balcao/instalacao.erro" 2>/dev/null \
   && [ ! -e "$J/var/lib/balcao/kit.tar.gz" ]; then ok base_so_em_teste
else falha base_so_em_teste "rc=$RC; erro: $(cat "$J/var/lib/balcao/instalacao.erro" 2>/dev/null); saída: $(printf '%s' "$SAIDA" | tail -2 | tr '\n' ' ')"; fi

# --- clone_so_em_teste: KIT_FORNECEDOR=clone sem TRAVA_TESTE=1 é recusado antes de tocar no clone, na raiz real
#     (jaula), mesmo havendo um clone de ponte-code-chatgpt em /home/user: bloqueio gravado e motivo.
nova_jaula; git init -q "$J/home/user/ponte-code-chatgpt"
git -C "$J/home/user/ponte-code-chatgpt" remote add origin https://github.com/exemplo/ponte-code-chatgpt
BV="$J/boot.sh"; sed -e "s/^KIT_SHA256=.*/KIT_SHA256=$(printf '0%.0s' {1..64})/" "$K/bootstrap_ambiente.sh" > "$BV"
SAIDA=$(cd / && na_jaula env -u TRAVA_TESTE -u TRAVA_RAIZ_TESTE KIT_FORNECEDOR=clone bash "$BV" 2>&1); RC=$?
if [ "$RC" -eq 0 ] && cmp -s "$J/cc/managed-settings.json" "$BLOQ" \
   && grep -qx 'kit: KIT_FORNECEDOR=clone sem TRAVA_TESTE=1' "$J/var/lib/balcao/instalacao.erro" 2>/dev/null; then ok clone_so_em_teste
else falha clone_so_em_teste "rc=$RC; erro: $(cat "$J/var/lib/balcao/instalacao.erro" 2>/dev/null); saída: $(printf '%s' "$SAIDA" | tail -2 | tr '\n' ' ')"; fi

# --- instalar_nuvem ---
for c in a b c; do
  caso $c
  roda bash "$K/instalar_nuvem.sh" proj
  if [ "$RC" -ne 0 ] && printf '%s\n' "$SAIDA" | grep -q '^BLOQUEIO: raiz falsa recusada'; then ok "inst_recusa_$c"
  else falha "inst_recusa_$c" "rc=$RC; esperado BLOQUEIO: raiz falsa recusada; saída: $(printf '%s' "$SAIDA" | tail -2 | tr '\n' ' ')"; fi
done
caso d; mkdir -p "$RZ/home/user"
roda bash "$K/instalar_nuvem.sh" proj
if [ "$RC" = 3 ] && printf '%s\n' "$SAIDA" | grep -q '^RECUSA:' && ! printf '%s\n' "$SAIDA" | grep -q BLOQUEIO; then ok inst_valida
else falha inst_valida "rc=$RC; esperado RECUSA (projeto ausente na raiz falsa aceita); saída: $(printf '%s' "$SAIDA" | tail -2 | tr '\n' ' ')"; fi

# --- verificar_instalacao ---
for c in a b c d; do
  caso $c
  roda bash "$K/verificar_instalacao.sh"
  if [ $c = d ]; then
    if [ "$RC" -ne 0 ] && printf '%s\n' "$SAIDA" | grep -q 'VERIFICAÇÃO FALHOU' && ! printf '%s\n' "$SAIDA" | grep -q 'raiz falsa recusada'
    then ok ver_valida; else falha ver_valida "rc=$RC; esperado falhar por outro motivo (raiz vazia); saída: $(printf '%s' "$SAIDA" | tail -2 | tr '\n' ' ')"; fi
  elif [ "$RC" -ne 0 ] && printf '%s\n' "$SAIDA" | grep -q '^VERIFICAÇÃO FALHOU: BLOQUEIO: raiz falsa recusada'; then ok "ver_recusa_$c"
  else falha "ver_recusa_$c" "rc=$RC; saída: $(printf '%s' "$SAIDA" | tail -2 | tr '\n' ' ')"; fi
done

# --- guarda_projeto ---
ENTRADA='{"tool_name":"Bash","tool_input":{"command":"true"}}'
# trava válida na raiz do caso (d: a raiz falsa; a/c: o alvo do lado de fora): só a regra da raiz pode negar
trava_valida() {
  mkdir -p "$1/etc/claude-code" "$1/var/lib/balcao"; cp "$BLOQ" "$1/etc/claude-code/managed-settings.json"
  echo "managed_sha256=$(sha256sum "$1/etc/claude-code/managed-settings.json" | cut -c1-64)" > "$1/var/lib/balcao/instalacao.ok"
}
for c in a b c d; do
  caso $c
  case $c in a) trava_valida "$J/var/raiz_a" ;; c) trava_valida "$J/var/raiz_c" ;; *) trava_valida "$RZ" ;; esac
  SAIDA=$(printf '%s' "$ENTRADA" | (cd / && na_jaula env -u TRAVA_TESTE "${EV[@]}" TRAVA_RAIZ_TESTE="$RZ" "$NODE" "$K/guarda_projeto.mjs") 2>&1); RC=$?
  if [ $c = d ]; then
    if [ "$RC" = 0 ] && [ -z "$SAIDA" ]; then ok guarda_valida; else falha guarda_valida "rc=$RC; esperado permitir; saída: $SAIDA"; fi
  elif [ "$RC" = 0 ] && printf '%s' "$SAIDA" | grep -q '"permissionDecision":"deny"' && printf '%s' "$SAIDA" | grep -q 'raiz falsa recusada'
  then ok "guarda_recusa_$c"
  else falha "guarda_recusa_$c" "rc=$RC; esperado deny por raiz falsa recusada; saída: $SAIDA"; fi
done

# --- regra única: o bootstrap (colado inteiro, não carrega arquivos) leva cópia exata da função de raiz_teste.sh
# BLOCO da função: da linha `raiz_falsa() {` até a primeira `}` sozinha (linhas curtas: o setup script aceita ≤ 200 bytes)
bloco() { awk '/^raiz_falsa\(\) \{$/ { d = 1 } d { print } d && /^\}$/ { exit }' "$1" 2>/dev/null; }
F=$(bloco "$K/raiz_teste.sh")
if [ "$(printf '%s\n' "$F" | wc -l)" -ge 3 ] && [ "$(printf '%s\n' "$F" | tail -1)" = "}" ] \
  && [ "$(bloco "$K/bootstrap_ambiente.sh")" = "$F" ]; then ok regra_unica
else falha regra_unica "bootstrap_ambiente.sh não tem cópia exata de raiz_falsa() de raiz_teste.sh"; fi

echo "$_ok ok, $_falhas falhas (t9_raiz.sh)"
[ "$_falhas" -eq 0 ]
