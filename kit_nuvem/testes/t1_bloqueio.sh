#!/bin/bash
# Tarefa 1 — bloqueio primeiro (falha fechada). Uso: bash kit_nuvem/testes/t1_bloqueio.sh
# Tudo roda em raiz falsa (TRAVA_RAIZ_TESTE); nada toca /etc, /var/lib ou /home de verdade.
source "$(dirname "${BASH_SOURCE[0]}")/comum.sh"

SHA256_QQ=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
COMMIT_QQ=0123456789abcdef0123456789abcdef01234567
BASE_FECHADA="http://127.0.0.1:1"   # porta 1: ninguém escuta ⇒ conexão recusada, sem rede de verdade
MOTIVO_REDE="kit: download falhou após 3 tentativas"
# boot_fechado <raiz> [env...]: bootstrap de modo público (o padrão) com a base de download na porta fechada
boot_fechado() { local r="$1"; shift; roda_boot "$r" "$(boot_copia "$r" $SHA256_QQ $COMMIT_QQ)" KIT_BASE_TESTE="$BASE_FECHADA" "$@"; }

# --- bloqueio_conteudo: o arquivo de bloqueio tem exatamente as regras do plano
if [ ! -f "$BLOQUEIO_REF" ]; then falha bloqueio_conteudo "managed/bloqueio.json não existe"
elif m="$(node -e '
  const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const p = j.permissions || {}; const e = [];
  const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (p.defaultMode !== "dontAsk") e.push("defaultMode");
  if (!igual(p.allow, ["Read", "Grep", "Glob"])) e.push("allow");
  if (!igual(p.deny, ["Bash", "Edit", "Write", "NotebookEdit", "mcp__*"])) e.push("deny");
  if (p.disableBypassPermissionsMode !== "disable") e.push("disableBypassPermissionsMode");
  if (j.allowManagedHooksOnly !== true) e.push("allowManagedHooksOnly");
  const h = (((j.hooks || {}).SessionStart || [])[0] || {}).hooks || [];
  if (!(h.length === 1 && h[0].type === "command" && /TRAVA AUSENTE: /.test(h[0].command) && /\/var\/lib\/balcao\/instalacao\.erro/.test(h[0].command))) e.push("hook SessionStart");
  console.log(e.join(", "));
' "$BLOQUEIO_REF" 2>&1)" && [ -z "$m" ]; then ok bloqueio_conteudo
else falha bloqueio_conteudo "campos errados: $m"; fi

# --- rede_caida: kit inalcançável ⇒ managed-settings = bloqueio byte a byte, motivo gravado e rc=0: depois do
#     bloqueio a sessão TEM de abrir (só Read/Grep/Glob) para o hook mostrar o motivo; com rc≠0 a plataforma nem abre.
R="$(nova_raiz)"; boot_fechado "$R"
if [ "$RC" -ne 0 ]; then falha rede_caida "rc=$RC com o bloqueio gravado (esperado 0: a sessão abre e mostra o motivo)"
elif ! cmp -s "$(ms "$R")" "$BLOQUEIO_REF"; then falha rede_caida "managed-settings.json ≠ bloqueio.json"
elif [ "$(stat -c %a "$(ms "$R")")" != 644 ] || [ "$(stat -c %a "$R/etc/claude-code")" != 755 ]; then falha rede_caida "permissões erradas"
elif ! erro "$R" | grep -qF "$MOTIVO_REDE"; then falha rede_caida "instalacao.erro sem '$MOTIVO_REDE': $(erro "$R")"
else ok rede_caida; fi

# --- hook_mensagem: o hook SessionStart do bloqueio mostra o motivo gravado (caminho trocado para a raiz falsa)
if [ -f "$BLOQUEIO_REF" ]; then
  cmd="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).hooks.SessionStart[0].hooks[0].command)' "$BLOQUEIO_REF" 2>/dev/null)"
  saida="$(sh -c "${cmd//\/var\/lib\/balcao/$R/var/lib/balcao}" 2>&1)"
  if [ "$saida" = "TRAVA AUSENTE: $MOTIVO_REDE" ]; then ok hook_mensagem
  else falha hook_mensagem "saída do hook: '$saida'"; fi
else falha hook_mensagem "managed/bloqueio.json não existe"; fi

# --- primeira_acao: o bloqueio está gravado ANTES de qualquer acesso à rede (espiões em curl e git) e é a linha 1 do log
R="$(nova_raiz)"; boot_fechado "$R" PATH="$(espioes "$R")"
if [ ! -s "$R/rede.log" ]; then falha primeira_acao "nenhum acesso à rede observado (espião mudo)"
elif grep -q SEM_BLOQUEIO "$R/rede.log"; then falha primeira_acao "rede acessada sem bloqueio gravado: $(tr '\n' ' ' < "$R/rede.log")"
elif [ "$(head -1 "$R/var/lib/balcao/bootstrap.log" 2>/dev/null)" != "bloqueio gravado" ]; then falha primeira_acao "linha 1 do log não é 'bloqueio gravado'"
else ok primeira_acao; fi

# --- ja_existia_trava: managed-settings, instalacao.ok e instalacao.erro de uma trava antiga são substituídos pelo
#     bloqueio no início; o instalacao.erro final tem só o motivo novo
R="$(nova_raiz)"
mkdir -p "$R/etc/claude-code" "$R/var/lib/balcao"
echo '{"permissions":{"defaultMode":"acceptEdits"},"trava":"antiga"}' > "$(ms "$R")"
echo "ok antigo" > "$R/var/lib/balcao/instalacao.ok"
echo "motivo antigo" > "$R/var/lib/balcao/instalacao.erro"
boot_fechado "$R" PATH="$(espioes "$R")"
if ! cmp -s "$(ms "$R")" "$BLOQUEIO_REF"; then falha ja_existia_trava "managed-settings antigo não foi sobrescrito"
elif [ ! -s "$R/rede.log" ] || grep -q SEM_BLOQUEIO "$R/rede.log"; then falha ja_existia_trava "trava antiga ainda valia quando a rede foi acessada"
elif [ -e "$R/var/lib/balcao/instalacao.ok" ]; then falha ja_existia_trava "instalacao.ok antigo sobreviveu"
elif [ "$(erro "$R")" != "$MOTIVO_REDE" ]; then falha ja_existia_trava "instalacao.erro sem só o motivo novo: $(erro "$R" | tr '\n' ' ')"
else ok ja_existia_trava; fi

# --- tres_tentativas: curl falha fechada (-f), com tempo-limite, 3 tentativas, sempre na URL do codeload montada de
#     KIT_REPO e KIT_COMMIT (aqui sobre a base de teste)
R="$(nova_raiz)"; boot_fechado "$R" PATH="$(espioes "$R")"
U="$BASE_FECHADA/modarpe-calcados/trava-superpowers/tar.gz/$COMMIT_QQ"
n=$(grep -c '^curl bloqueio ' "$R/rede.log" 2>/dev/null); n=${n:-0}
if [ "$n" != 3 ]; then falha tres_tentativas "$n chamadas de curl (esperado 3): $(tr '\n' ' ' < "$R/rede.log" 2>/dev/null)"
elif grep '^curl ' "$R/rede.log" | grep -vqF " $U"; then falha tres_tentativas "curl fora da URL $U: $(grep '^curl ' "$R/rede.log" | head -1)"
elif grep '^curl ' "$R/rede.log" | grep -vqE -- ' -[a-zA-Z]*f[a-zA-Z]* .*--max-time [0-9]+ '; then
  falha tres_tentativas "curl sem -f ou sem --max-time: $(grep '^curl ' "$R/rede.log" | head -1)"
else ok tres_tentativas; fi

# --- url_codeload: sem KIT_BASE_TESTE, a URL é a do codeload do GitHub (um curl falso anota e falha; sem rede)
R="$(nova_raiz)"; mkdir -p "$R/falso"
printf '#!/bin/bash\nfor a in "$@"; do case "$a" in http*|file*) echo "$a" >> "%s/urls";; esac; done; exit 7\n' "$R" > "$R/falso/curl"
chmod +x "$R/falso/curl"
roda_boot "$R" "$(boot_copia "$R" $SHA256_QQ $COMMIT_QQ)" PATH="$R/falso:$PATH"
U="https://codeload.github.com/modarpe-calcados/trava-superpowers/tar.gz/$COMMIT_QQ"
if [ "$(sort -u "$R/urls" 2>/dev/null)" != "$U" ]; then falha url_codeload "URLs: $(cat "$R/urls" 2>/dev/null | tr '\n' ' '); esperado $U"
elif [ "$RC" -ne 0 ] || ! erro "$R" | grep -qF "$MOTIVO_REDE"; then falha url_codeload "rc=$RC; erro: $(erro "$R")"
else ok url_codeload; fi

# --- valida_antes_da_rede: KIT_COMMIT (40 hex) e KIT_REPO (dono/nome) inválidos ⇒ motivo gravado, rc=0, e NENHUM curl
# sem_rede <caso> <motivo esperado>: confere a raiz R depois do bootstrap
sem_rede() {
  if [ "$RC" -ne 0 ]; then falha "$1" "rc=$RC (esperado 0 depois do bloqueio)"
  elif ! cmp -s "$(ms "$R")" "$BLOQUEIO_REF"; then falha "$1" "managed-settings ≠ bloqueio"
  elif grep -q '^curl ' "$R/rede.log" 2>/dev/null; then falha "$1" "curl chamado: $(grep '^curl ' "$R/rede.log" | head -1)"
  elif ! erro "$R" | grep -qF "$2"; then falha "$1" "instalacao.erro sem '$2': $(erro "$R")"
  else ok "$1"; fi
}
i=0
for c in SEM_CANDIDATO "${COMMIT_QQ:0:39}" "${COMMIT_QQ}0" "$(echo "$COMMIT_QQ" | tr a-f A-F)"; do i=$((i+1))
  R="$(nova_raiz)"; roda_boot "$R" "$(boot_copia "$R" $SHA256_QQ "$c")" KIT_BASE_TESTE="$BASE_FECHADA" PATH="$(espioes "$R")"
  sem_rede "commit_invalido_$i" 'kit: KIT_COMMIT inválido (exige 40 hex)'
done
i=0
for r in 'modarpe-calcados' 'modarpe-calcados/trava superpowers' '../etc/x' 'a/b/c' 'modarpe-calcados/trava-superpowers?x=1' 'modarpe-calcados/..'; do i=$((i+1))
  R="$(nova_raiz)"; B="$(boot_copia "$R" $SHA256_QQ $COMMIT_QQ)"; sed -i "s|^KIT_REPO=.*|KIT_REPO='$r'|" "$B"
  grep -qxF "KIT_REPO='$r'" "$B" || { falha "repo_invalido_$i" "SETUP: KIT_REPO não trocado"; continue; }
  roda_boot "$R" "$B" KIT_BASE_TESTE="$BASE_FECHADA" PATH="$(espioes "$R")"
  sem_rede "repo_invalido_$i" 'kit: KIT_REPO inválido (exige dono/nome)'
done

# --- antes_do_bloqueio: se nem o bloqueio pôde ser gravado (aqui <raiz>/etc é um arquivo), rc≠0: a sessão não abre
R="$(nova_raiz)"; echo "não é pasta" > "$R/etc"; boot_fechado "$R"
if [ "$RC" -eq 0 ]; then falha antes_do_bloqueio "rc=0 sem bloqueio gravado"
elif [ -e "$R/etc/claude-code" ]; then falha antes_do_bloqueio "SETUP: $R/etc virou pasta"
else ok antes_do_bloqueio; fi

# --- linhas_fixas: KIT_REPO (o repositório público), KIT_COMMIT e KIT_SHA256, uma vez cada, no topo (≤ linha 10)
if [ "$(grep -nxF 'KIT_REPO=modarpe-calcados/trava-superpowers' "$BOOT_ORIG" | cut -d: -f1)" -le 10 ] 2>/dev/null \
   && [ "$(grep -c '^KIT_REPO=' "$BOOT_ORIG")" = 1 ] && [ "$(grep -c '^KIT_COMMIT=' "$BOOT_ORIG")" = 1 ] \
   && [ "$(grep -n '^KIT_COMMIT=' "$BOOT_ORIG" | cut -d: -f1)" -le 10 ] && [ "$(grep -n '^KIT_SHA256=' "$BOOT_ORIG" | cut -d: -f1)" -le 10 ]
then ok linhas_fixas; else falha linhas_fixas "KIT_REPO/KIT_COMMIT/KIT_SHA256 ausentes, repetidos ou fora do topo"; fi

# --- tamanho_e_segredo: KIT_SHA256 uma vez (e nenhum KIT_SHA), nenhum segredo em texto (o tamanho: cabe_no_setup)
if [ ! -f "$BOOT_ORIG" ]; then falha tamanho_e_segredo "bootstrap_ambiente.sh não existe"
elif [ "$(grep -c '^KIT_SHA=' "$BOOT_ORIG")" != 0 ] || [ "$(grep -c '^KIT_SHA256=' "$BOOT_ORIG")" != 1 ]; then falha tamanho_e_segredo "KIT_SHA256 não aparece uma vez, ou KIT_SHA ainda existe"
elif grep -rqE 'sk-ant-|ghp_|github_pat_|CLAUDE_CODE_OAUTH_TOKEN=[^ ]' "$BOOT_ORIG" "$KIT/managed"; then falha tamanho_e_segredo "segredo em texto"
else ok tamanho_e_segredo; fi

# --- cabe_no_setup: o setup script da plataforma aceita ≤ 100 linhas de ≤ 200 BYTES, UTF-8, sem CR nem controle (tab ok)
if [ ! -f "$BOOT_ORIG" ]; then falha cabe_no_setup "bootstrap_ambiente.sh não existe"
elif [ "$(LC_ALL=C awk 'END { print NR }' "$BOOT_ORIG")" -gt 100 ]; then
  falha cabe_no_setup "$(LC_ALL=C awk 'END { print NR }' "$BOOT_ORIG") linhas (> 100)"
elif L=$(LC_ALL=C awk 'length($0) > 200 { print NR ": " length($0) " bytes"; exit }' "$BOOT_ORIG"); [ -n "$L" ]; then
  falha cabe_no_setup "linha $L (> 200)"
elif ! iconv -f UTF-8 -t UTF-8 < "$BOOT_ORIG" > /dev/null 2>&1; then falha cabe_no_setup "não é UTF-8 válido"
elif [ "$(LC_ALL=C tr -d '\t\n\040-\176\200-\377' < "$BOOT_ORIG" | wc -c)" != 0 ]; then
  falha cabe_no_setup "CR ou caractere de controle (além de tab)"
else ok cabe_no_setup; fi

# --- liga_instalar: a ligação bootstrap → instalar_nuvem.sh, rodada DE VERDADE em raiz falsa. O kit deste checkout
#     (kit_nuvem/ + tools/) vira um repositório de brinquedo FORA de /home/user e, em /home/user, fica o clone do projeto
#     configurado (fixture-balcao). O brinquedo é publicado como o codeload o entrega (tar.gz com pasta-prefixo) e o
#     bootstrap baixa no modo padrão (público), confere a impressão e chama o instalar real do jeito DELE (o
#     setup é o mesmo para todo projeto, não traz nome): o instalar tem de achar o projeto sozinho e instalar.
#     Só as peças com suíte própria viram stubs (instalar_versao.sh: t6; verificar_instalacao.sh: t5), o que o
#     instalar só aceita com raiz falsa. SEM KIT_SHA no ambiente (a nuvem não tem): o bootstrap passa o KIT_COMMIT.
#     Exige root e o usuário balcao (a instalação faz chown/runuser), como o t3: só na nuvem.
# liga_prepara <raiz>: kit de brinquedo (C, fora de /home/user), stubs (S) e publicação; grava LIGA_H (HEAD
#     publicado) e LIGA_B (bootstrap com a impressão calculada à parte, sobre o que o git archive entrega).
liga_prepara() {
  local R="$1" C="$1/fonte_kit" S="$1/stubs" A="$1/arvore"
  [ -d "$R" ] || { echo "SETUP: mktemp"; return 1; }
  chmod 0755 "$R"   # em /tmp e 0755: runuser (balcao, nobody) precisa atravessar a raiz
  mkdir -p "$C" "$S" "$A" "$R/home/user"
  { cp -R "$KIT" "$C/kit_nuvem" && cp -R "$KIT/../tools" "$C/tools" && git -C "$C" init -q \
    && git -C "$C" remote add origin https://github.com/modarpe-calcados/ponte-code-chatgpt \
    && git -C "$C" add -A -f && git -C "$C" -c user.name=t -c user.email=t@t commit -qm kit \
    && git -C "$C" archive --format=tar HEAD kit_nuvem tools | tar -xf - -C "$A"; } || { echo "SETUP: kit de brinquedo"; return 1; }
  printf '%s\n' 'instalar_superpowers_pxpipe() { echo "SP_VERSAO=7.0.1"; }' \
    'conferir_claude_versao() { echo "CLAUDE_VERSAO=2.1.337 (Claude Code)"; }' \
    'gravar_versao_json() { :; }' > "$S/versao.sh"
  printf '#!/usr/bin/env bash\necho "verificar (stub) chamado"\n' > "$S/verificar.sh"
  LIGA_H=$(publica "$C" "$R/pub") || { echo "SETUP: publica"; return 1; }
  LIGA_B=$(boot_copia "$R" "$(impressao "$A")" "$LIGA_H")
}
# clone_user <raiz> <pasta> <remoto>: repositório de brinquedo anexado em <raiz>/home/user/<pasta>
clone_user() {
  local F="$1/home/user/$2"
  { mkdir -p "$F" && git -C "$F" init -q && git -C "$F" remote add origin "$3" \
    && echo "console.log('código do projeto')" > "$F/a.js"; } || { echo "SETUP: clone $2"; return 1; }
}
# liga_boot <raiz>: o setup do jeito da nuvem (modo público, SEM KIT_SHA; o setup não traz nome de projeto)
liga_boot() {
  roda_boot "$1" "$LIGA_B" KIT_BASE_TESTE="file://$1/pub" KN_TESTE_VERSAO="$1/stubs/versao.sh" KN_TESTE_VERIFICAR="$1/stubs/verificar.sh"
}
liga_instalar() {
  [ "$(id -u)" -eq 0 ] && id -u balcao >/dev/null 2>&1 \
    || { echo "ambiente: exige root e o usuário balcao (só na nuvem, Tarefa 9)"; return; }
  local R="$1" F="$1/home/user/fixture-balcao"
  liga_prepara "$R" && clone_user "$R" fixture-balcao https://github.com/modarpe-calcados/fixture-balcao.git || return
  liga_boot "$R"; local H="$LIGA_H"
  if [ "$RC" -ne 0 ] || [ -s "$R/var/lib/balcao/instalacao.erro" ]; then echo "rc=$RC; erro: $(erro "$R" | tr '\n' ' '); saída: $(tail -n 3 "$R/saida" | tr '\n' ' ')"
  elif ! grep -qF "projeto: fixture-balcao (clone $F)" "$R/saida"; then echo "o instalar não instalou o projeto detectado"
  elif ! grep -qxF "INSTALADO: fixture-balcao (kit $H)" "$R/saida"; then
    echo "o instalar não recebeu o KIT_COMMIT como KIT_SHA: $(grep '^INSTALADO' "$R/saida")"
  elif ! grep -q '^INSTALADO' "$R/saida" || ! grep -q '^verificar (stub) chamado' "$R/saida"; then echo "rc 0 sem INSTALADO ou sem verificar"
  elif grep -qF "sem projeto com trava" "$R/var/lib/balcao/bootstrap.log"; then echo "instalou, mas o log diz sessão livre"
  elif [ -s "$R/var/lib/balcao/instalacao.erro" ]; then echo "instalacao.erro não vazio: $(erro "$R")"; fi
}
R_LIGA=$(mktemp -d /tmp/tmp.XXXXXX); _tmps+=("$R_LIGA")   # fora do $( ): a limpeza do EXIT precisa ver a raiz
M=$(liga_instalar "$R_LIGA"); [ -z "$M" ] && ok liga_instalar || falha liga_instalar "$M"

# --- sem_projeto: ambiente PADRÃO, usado por toda sessão. Nenhum repositório anexado tem config em
#     kit_nuvem/projetos/ e o anexado é da lista livre (kit_nuvem/projetos_livres.txt, ex.: o vault) ⇒ a trava
#     não se aplica: rc 0, NENHUM managed-settings.json em /etc/claude-code, nada da trava instalado e o log diz
#     "sem projeto com trava: sessão livre". (Fora da lista livre é projeto novo: ver novo_instalar abaixo.)
sem_projeto() {
  local R="$1"
  liga_prepara "$R" && clone_user "$R" vault-calcados https://github.com/modarpe-calcados/vault-calcados.git || return
  liga_boot "$R"
  if [ "$RC" -ne 0 ]; then echo "rc=$RC (esperado 0)"
  elif [ -e "$(ms "$R")" ]; then echo "managed-settings.json ficou ($(cmp -s "$(ms "$R")" "$BLOQUEIO_REF" && echo bloqueio || echo outro)); saída: $(tail -n 3 "$R/saida" | tr '\n' ' ')"
  elif ! grep -qxF "sem projeto com trava: sessão livre" "$R/var/lib/balcao/bootstrap.log" 2>/dev/null; then
    echo "log sem 'sem projeto com trava: sessão livre': $(tr '\n' ' ' < "$R/var/lib/balcao/bootstrap.log")"
  elif [ -s "$R/var/lib/balcao/instalacao.erro" ]; then echo "instalacao.erro não vazio: $(erro "$R")"
  elif [ -e "$R/etc/claude-code/trava.json" ] || grep -q '^INSTALADO' "$R/saida"; then echo "instalou a trava sem projeto"; fi
}
R_SP=$(mktemp -d /tmp/tmp.XXXXXX); _tmps+=("$R_SP")
M=$(sem_projeto "$R_SP"); [ -z "$M" ] && ok sem_projeto || falha sem_projeto "$M"

# --- novo_instalar: projeto novo (20/12). O anexado não tem config e não é da lista livre ⇒ o setup do jeito da
#     nuvem instala a trava com a config gerada: rc 0, INSTALADO, a config em /etc/balcao/projetos, e o
#     bootstrap.log registra o projeto novo (nada de "sessão livre").
novo_instalar() {
  [ "$(id -u)" -eq 0 ] && id -u balcao >/dev/null 2>&1 \
    || { echo "ambiente: exige root e o usuário balcao (só na nuvem, Tarefa 9)"; return; }
  local R="$1"
  liga_prepara "$R" && clone_user "$R" vault https://github.com/fulano/vault.git || return
  liga_boot "$R"
  if [ "$RC" -ne 0 ] || [ -s "$R/var/lib/balcao/instalacao.erro" ]; then echo "rc=$RC; erro: $(erro "$R" | tr '\n' ' '); saída: $(tail -n 3 "$R/saida" | tr '\n' ' ')"
  elif ! grep -q '^INSTALADO: vault (kit ' "$R/saida"; then echo "o instalar não instalou o projeto novo: $(tail -n 3 "$R/saida" | tr '\n' ' ')"
  elif [ ! -f "$R/etc/balcao/projetos/vault.json" ]; then echo "sem a config gerada em /etc/balcao/projetos/vault.json"
  elif ! grep -qF "projeto novo: fulano/vault → " "$R/var/lib/balcao/bootstrap.log"; then echo "o bootstrap.log não registra o projeto novo"
  elif grep -qF "sem projeto com trava" "$R/var/lib/balcao/bootstrap.log"; then echo "instalou, mas o log diz sessão livre"; fi
}
R_NV=$(mktemp -d /tmp/tmp.XXXXXX); _tmps+=("$R_NV")
M=$(novo_instalar "$R_NV"); [ -z "$M" ] && ok novo_instalar || falha novo_instalar "$M"

# --- dois_com_config: dois repositórios anexados casam com config ⇒ ambíguo: o bloqueio FICA (rc 0 do setup,
#     sessão só leitura com o motivo), nada de "sessão livre".
dois_com_config() {
  local R="$1"
  liga_prepara "$R" && clone_user "$R" fixture-balcao https://github.com/modarpe-calcados/fixture-balcao.git \
    && clone_user "$R" copia-fixture git@github.com:modarpe-calcados/fixture-balcao.git || return
  liga_boot "$R"
  if [ "$RC" -ne 0 ]; then echo "rc=$RC (esperado 0: depois do bloqueio o setup sai 0)"
  elif ! cmp -s "$(ms "$R")" "$BLOQUEIO_REF"; then echo "managed-settings.json não é o bloqueio"
  elif ! grep -qF "instalar: instalar_nuvem.sh falhou (rc=3)" "$R/var/lib/balcao/instalacao.erro" 2>/dev/null; then echo "motivo ausente: $(erro "$R")"
  elif ! grep -qF "ambíguo" "$R/saida"; then echo "mensagem 'ambíguo' ausente"
  elif grep -qF "sem projeto com trava" "$R/var/lib/balcao/bootstrap.log"; then echo "ambíguo tratado como sessão livre"; fi
}
R_DC=$(mktemp -d /tmp/tmp.XXXXXX); _tmps+=("$R_DC")
M=$(dois_com_config "$R_DC"); [ -z "$M" ] && ok dois_com_config || falha dois_com_config "$M"

fim
