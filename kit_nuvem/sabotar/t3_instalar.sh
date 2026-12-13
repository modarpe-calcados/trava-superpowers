#!/usr/bin/env bash
# sabotar/t3_instalar.sh — Tarefa 3: cada mutação de kit_nuvem/instalar_nuvem.sh tem de ser MORDIDA por
# testes/t3_instalar.sh. Cada mutação é aplicada numa CÓPIA temporária (kit_nuvem/ + tools/); o original
# nunca é tocado. Mordida = o teste sai com rc ≠ 0 E o caso esperado aparece como "FALHOU <caso>".
# Sai com rc ≠ 0 se alguma mutação sobreviver ou não puder ser aplicada (texto-alvo sumido ou repetido).
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
total=0; mordidas=0; problemas=0

# muta <caso esperado> <descrição> <antigo> <novo> [<antigo> <novo> ...]
muta() {
  local caso="$1" desc="$2"; shift 2
  total=$((total + 1))
  local COPIA; COPIA=$(mktemp -d "${TMPDIR:-/tmp}/t3_sabot.XXXXXX") || { echo "ERRO: mktemp"; exit 2; }
  cp -R "$KIT/kit_nuvem" "$KIT/tools" "$COPIA/" || { echo "ERRO: cópia"; rm -rf "$COPIA"; exit 2; }
  if ! python3 - "$COPIA/kit_nuvem/instalar_nuvem.sh" "$@" <<'PY'
import sys
arq, pares = sys.argv[1], sys.argv[2:]
s = open(arq, encoding="utf-8").read()
for velho, novo in zip(pares[0::2], pares[1::2]):
    n = s.count(velho)
    if n != 1:
        sys.stderr.write(f"texto-alvo aparece {n} vez(es): {velho!r}\n"); sys.exit(1)
    s = s.replace(velho, novo)
open(arq, "w", encoding="utf-8").write(s)
PY
  then
    echo "NÃO APLICOU: $desc"; problemas=$((problemas + 1)); rm -rf "$COPIA"; return
  fi
  local saida rc
  saida=$(bash "$COPIA/kit_nuvem/testes/t3_instalar.sh" 2>&1); rc=$?
  rm -rf "$COPIA"
  if [ "$rc" -ne 0 ] && printf '%s\n' "$saida" | grep -q "^FALHOU $caso\b"; then
    echo "MORDEU: $desc (FALHOU $caso)"; mordidas=$((mordidas + 1))
  else
    echo "SOBREVIVEU: $desc (rc=$rc; esperado FALHOU $caso)"
    printf '%s\n' "$saida" | grep -E '^(OK|FALHOU)' | sed 's/^/    /'
    problemas=$((problemas + 1))
  fi
}

muta balcao_do_kit "instalar: mantém o arquivo do repositório do agente quando existe" \
  'if [ -f "$PROJ/tools/$f" ] && [ ! -L "$PROJ/tools/$f" ] && cmp -s "$KIT/tools/$f" "$PROJ/tools/$f"; then continue; fi' 'if [ -f "$PROJ/tools/$f" ]; then continue; fi' \
  '[ -z "$difere" ] || falha' 'true || falha'
muta tools_adulterado "não confere <clone>/tools com o kit (basta existir)" \
  'if [ -f "$PROJ/tools/$f" ] && [ ! -L "$PROJ/tools/$f" ] && cmp -s "$KIT/tools/$f" "$PROJ/tools/$f"; then continue; fi' 'if [ -e "$PROJ/tools/$f" ]; then continue; fi' \
  '[ -z "$difere" ] || falha' 'true || falha'
muta tools_colisao "aceita tools/ do projeto que colide com o balcão" \
  '[ -z "$colide" ] || bloqueio' 'true || bloqueio'
muta tools_colisao "tools_colisao só olha nomes (arquivo do kit versionado no projeto é sobrescrito)" \
  'cmp -s "$proj/$f" "$kit/$f" || { echo "$f"; return 0; }' ':'
muta tools_colisao "tools_colisao aceita link simbólico dentro de tools/" \
  '[ -z "$f" ] || { echo "tools/$f (link simbólico)"; return 0; }' ':'
muta tools_colisao "tools_colisao aceita pasta do projeto onde o kit tem arquivo" \
  '[ ! -e "$proj/tools/$f" ] || [ -f "$proj/tools/$f" ] || { echo "tools/$f"; return 0; }' ':'
muta tools_colisao "tools_colisao aceita arquivo do projeto onde o kit tem pasta" \
  '[ ! -e "$proj/tools/$f" ] || [ -d "$proj/tools/$f" ] || { echo "tools/$f"; return 0; }' ':'
muta tools_proprio "passo 4 troca a pasta tools/ inteira (apaga os arquivos próprios do projeto)" \
  'install -d -o root -g root -m 0755 "$PROJ/tools" ||' 'rm -rf "$PROJ/tools" && install -d -o root -g root -m 0755 "$PROJ/tools" ||'
muta tools_proprio "exclude mantém a linha /tools/ da instalação antiga" \
  '!d && $0!="/tools/"' '!d'
muta tools_proprio "exclude com /tools/ inteiro (esconde arquivos novos do projeto)" \
  "find . -type f -printf '/tools/%P\n' | LC_ALL=C sort" "echo /tools/"
muta tools_fora_do_git "arquivos do kit fora do info/exclude (sujam o git do projeto)" \
  "(cd \"\$KIT/tools\" && find . -type f -printf '/tools/%P\n' | LC_ALL=C sort); " ''
muta managed_mcp "versão antiga: managed-mcp com /opt/balcao/<sha>/balcao.js" \
  '"$CC/.managed-mcp.json.novo" "$NODE" "${PROJ#"$RAIZ"}" "$NOME"' '"$CC/.managed-mcp.json.novo" "$NODE" "/opt/balcao/$SHA" "$NOME"' \
  'args: [`${proj}/tools/balcao.js`' 'args: [`${proj}/balcao.js`'
muta servidor_real "config com teste [\"node\"] relativo (o balcão recusa teste_incompativel)" \
  'if (Array.isArray(c.teste) && c.teste[0] === "node") c.teste[0] = node' ''
muta nome_invalido "nome de projeto aceito sem validar" \
  '^[a-z0-9][a-z0-9._-]{0,63}$' '^.+$'
muta projeto_desconhecido "detectar_projeto escolhe o primeiro mesmo sem config" \
  'if [ -n "$nome" ]; then achados+=("$nome"); clones+=("$d"); else semconfig+=("$url"); fi' \
  'achados+=("${nome:-$(basename "$d")}"); clones+=("$d")' \
  '[ -f "$KIT_NUVEM/projetos/$NOME.json" ] || recusa "projeto sem config no kit: $NOME"' ':'
muta dois_repos "dois clones com config: a trava escolhe um" \
  'if [ "${#achados[@]}" -gt 1 ]; then' 'if [ "${#achados[@]}" -gt 9 ]; then'
muta nome_divergente "pedido diferente do repositório anexado é aceito" \
  '[ "$DETECTADO_NOME" = "$NOME" ] || recusa' 'true || recusa'
muta detectar "normalizar_remoto não entende https (dono errado)" \
  'local dono="${resto##*[/:]}"' 'local dono="${resto##*:}"'
muta config_instalada "config instalada com raiz errada" \
  'c.raiz = raiz' 'c.raiz = "/home/user/outro"'
muta ocultos_fechados "ocultos abertos para outros (0755)" \
  'chmod 0700 "$OC" "$PA" && chmod -R u=rwX,go= "$OC"' 'chmod 0755 "$OC" "$PA" && chmod -R u=rwX,go=rX "$OC"'
muta ocultos_fechados "versão antiga: ocultos e pareceres do usuário balcao" \
  'chown -R root:root "$OC" "$PA"' 'chown -R balcao:balcao "$OC" "$PA"'
muta arvore_do_projeto "árvore do projeto gravável por outros" \
  'chmod -R go-w,o+rX "$PROJ"' 'chmod -R o+rwX "$PROJ"'
muta arvore_do_projeto "versão antiga: árvore root:balcao com g+w (o balcao grava no projeto)" \
  'chown -R root:root "$PROJ" && chmod -R go-w,o+rX "$PROJ"' 'chown -R root:balcao "$PROJ" && chmod -R u+rwX,g+rwX,o+rX,o-w "$PROJ"'
muta managed_mcp "versão antiga: managed-mcp com runuser -u balcao" \
  'balcao: { command: node,' 'balcao: { command: "/usr/sbin/runuser",' \
  'args: [`${proj}' 'args: ["-u", "balcao", "--", node, `${proj}'
muta managed_mcp "managed-mcp com node relativo (PATH decide)" \
  '"$CC/.managed-mcp.json.novo" "$NODE"' '"$CC/.managed-mcp.json.novo" "node"'
muta nome_do_clone "versão antiga: ocultos e pareceres pelo basename do clone" \
  '"$TMPI/$NOME/tools" && cp "$KIT/tools/instalar.sh" "$TMPI/$NOME/tools/"' '"$TMPI/$(basename "$PROJ")/tools" && cp "$KIT/tools/instalar.sh" "$TMPI/$(basename "$PROJ")/tools/"' \
  'git init -q "$TMPI/$NOME"' 'git init -q "$TMPI/$(basename "$PROJ")"' \
  'bash "$TMPI/$NOME/tools/instalar.sh"' 'bash "$TMPI/$(basename "$PROJ")/tools/instalar.sh"' \
  'local OC="$RAIZ/srv/balcao-ocultos/$NOME" PA="$RAIZ/srv/balcao-pareceres/$NOME"' 'local OC="$RAIZ/srv/balcao-ocultos/$(basename "$PROJ")" PA="$RAIZ/srv/balcao-pareceres/$(basename "$PROJ")"'
muta tools_adulterado "tools/ sempre recopiado, mesmo conferindo" \
  'if [ -f "$PROJ/tools/$f" ] && [ ! -L "$PROJ/tools/$f" ] && cmp -s "$KIT/tools/$f" "$PROJ/tools/$f"; then continue; fi' 'if false; then continue; fi'
muta tools_adulterado "reaproveita conferindo só o balcao.js (outro arquivo adulterado passa)" \
  'if [ -f "$PROJ/tools/$f" ] && [ ! -L "$PROJ/tools/$f" ] && cmp -s "$KIT/tools/$f" "$PROJ/tools/$f"; then continue; fi' 'if [ "$f" != balcao.js ] || cmp -s "$KIT/tools/$f" "$PROJ/tools/$f"; then continue; fi' \
  '[ -z "$difere" ] || falha' 'true || falha'
muta liga_verificar "instalar_nuvem.sh mexe no managed-settings (só o verificar_instalacao.sh troca)" \
  'passo "11: trava.json"' 'echo "{}" > "$CC/managed-settings.json"; passo "11: trava.json"'
muta liga_versao "passo 8 não chamado (instalar_versao.sh fora do ar)" \
  'instalar_versao || falha "instalar_versao.sh (passo 8)"' 'true || falha "instalar_versao.sh (passo 8)"'
muta liga_versao "passo 8 com o versao_fixada.json errado (fora do kit)" \
  'VERSAO_FIXADA_KIT="$KIT_NUVEM/versao_fixada.json"' 'VERSAO_FIXADA_KIT="$KIT/kit_pc/versao_fixada.json"'
muta versao_falha_bloqueia "falha do instalar_versao.sh ignorada" \
  'instalar_versao || falha "instalar_versao.sh (passo 8)"' 'instalar_versao || true'
muta trava_projeto_kit "@KIT@ não removido no projeto-kit" \
  'const tira = clone === kit' 'const tira = false'
muta trava_projeto_kit "@KIT@ removido sempre (o kit fica legível para qualquer projeto)" \
  'const tira = clone === kit' 'const tira = true'
muta liga_trava "trava.json não gerado (passo 11 fora do ar)" \
  'gerar_trava "${PROJ#"$RAIZ"}" "$NOME" "${KIT#"$RAIZ"}" "$SHA" "$CC/trava.json" || falha' 'true || falha'
muta liga_trava "trava.json com o caminho da raiz falsa (o agente não vê esse caminho)" \
  'gerar_trava "${PROJ#"$RAIZ"}"' 'gerar_trava "$PROJ"'
muta liga_verificar "verificar não chamado" \
  'KIT_SHA="$SHA" VERSAO_FIXADA="$VERSAO_FIXADA_KIT" HOME_ALVO=/root bash "$PECA_VERIFICAR"' 'true'
muta liga_verificar "SETUP_T0 não exportado" \
  'SETUP_T0=$(date +%s); export SETUP_T0' ':'
muta verificar_falha "falha do verificar ignorada" \
  '|| falha "verificar_instalacao.sh (a trava não foi ativada)"' '|| true'
muta liga_ordem "verificar antes do gerar_trava" \
  '  passo "11: trava.json"
' '  KIT_SHA="$SHA" VERSAO_FIXADA="$VERSAO_FIXADA_KIT" HOME_ALVO=/root bash "$PECA_VERIFICAR" || falha x
  passo "11: trava.json"
'
muta pecas_so_no_teste "KN_TESTE_* valem sem raiz falsa (stub na nuvem)" \
  'if [ -n "$RAIZ" ]; then
  PECA_VERSAO=' 'if true; then
  PECA_VERSAO='

# 2ª revisão: git como root no clone e info/exclude por link
muta git_do_clone_isola "sem core.fsmonitor=false (o git do instalador executa o fsmonitor plantado)" \
  "git_do_clone() { git -c safe.directory='*' -c core.fsmonitor=false " "git_do_clone() { git -c safe.directory='*' "
muta git_plantado "não confere core.fsmonitor/core.hooksPath na config do clone" \
  "grep -v '^command line:')" "grep -v '^command line:'; true); plantado=''"
muta git_plantado "não confere hooks executáveis em .git/hooks" \
  '[ -z "$h" ] || bloqueio "hook executável' 'true || bloqueio "hook executável'
muta git_plantado "hook por link passa (só confere arquivo executável)" \
  "\\( -type l -o \\( -type f -perm /111 \\) \\)" "\\( -type f -perm /111 \\)"
muta exclude_seguro "aceita .git que é link ou arquivo gitdir:" \
  '{ [ -d "$g" ] && [ ! -L "$g" ]; } || bloqueio' 'true || bloqueio'
muta exclude_seguro "aceita .git/info/exclude que é link" \
  '[ ! -L "$g/info/exclude" ] || bloqueio' 'true || bloqueio'
muta exclude_seguro "aceita .git/info que é link" \
  '[ ! -L "$g/info" ] || bloqueio' 'true || bloqueio'
muta exclude_seguro "não confere se o info/exclude resolvido fica dentro de .git (commondir)" \
  'case "$e" in "$real_g"/*) ;; *)' 'case "$e" in *) ;; "$real_g"/*)'
muta inbox "instalação não chama ligar_inbox (passo 9b some)" \
  'ligar_inbox || falha "ligar_inbox (/root/.claude/settings.json)"' 'true'
muta orientacao "instalação não grava a orientação do agente (passo 10b some)" \
  'install -o root -g root -m 0644 "$KIT_NUVEM/orientacao.md" "$CC/CLAUDE.md" || falha "gravar $CC/CLAUDE.md"' 'true'
muta orientacao "orientação gravada com permissão errada (0666)" \
  'install -o root -g root -m 0644 "$KIT_NUVEM/orientacao.md"' 'install -o root -g root -m 0666 "$KIT_NUVEM/orientacao.md"'

echo "sabotagens t3_instalar: $mordidas/$total mordidas"
[ "$problemas" = 0 ]
