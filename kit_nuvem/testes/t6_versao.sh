#!/usr/bin/env bash
# t6_versao.sh - Tarefa 6: Superpowers e Pxpipe fixados no ambiente.
# Tudo numa raiz falsa (TRAVA_RAIZ_TESTE=<pasta tmp>); claude e npm são falsos (nada de rede, nada em /opt ou /usr).
# Casos: arvore_ok, arvore_divergente, sp_nova_* / sp_aprovada_* (Superpowers nova aprovada sozinha se tem as skills), pxpipe_versao_errada, sem_versao_fixada,
#        claude_versao_igual, claude_versao_nova (canário passa -> segue; canário falha -> bloqueia),
#        comprimido_sem_plugin.
# Uso: bash kit_nuvem/testes/t6_versao.sh   (INSTALAR_VERSAO=<cópia> troca o código testado; a sabotagem usa isso)
set -u
export TRAVA_TESTE=1  # a raiz falsa (TRAVA_RAIZ_TESTE, sob /tmp/) só vale com isto: kit_nuvem/raiz_teste.sh
AQUI=$(cd "$(dirname "$0")" && pwd)
INSTALAR_VERSAO=${INSTALAR_VERSAO:-$AQUI/../instalar_versao.sh}
PASSOU=0; FALHOU=0
ok()    { PASSOU=$((PASSOU+1)); echo "ok    $1"; }
falha() { FALHOU=$((FALHOU+1)); echo "FALHA $1: $2"; }

# sha canônico da árvore, mesmo algoritmo do arvoreSha do kit_pc/porta_versao.mjs (cópia independente, em node)
arvore_ref() {
  node -e '
const fs=require("fs"),path=require("path"),c=require("crypto");const dir=process.argv[1];const l=[];
const andar=(rel)=>{for(const n of fs.readdirSync(path.join(dir,rel))){const r=rel?rel+"/"+n:n;
  if(fs.lstatSync(path.join(dir,r)).isDirectory())andar(r);else l.push(r);}};andar("");
l.sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)));
const t=l.map(r=>c.createHash("sha256").update(fs.readFileSync(path.join(dir,r))).digest("hex")+"  ./"+r).join("\n")+"\n";
process.stdout.write(c.createHash("sha256").update(t).digest("hex"));' "$1"
}

# monta um cenário novo: raiz falsa, plugin-fonte, claude e npm falsos, versao_fixada.json e canário
cenario() {
  T=$(mktemp -d)
  export TRAVA_RAIZ_TESTE=$T/raiz HOME_ALVO=/root
  mkdir -p "$TRAVA_RAIZ_TESTE/root" "$T/bin" "$T/npmroot"
  FONTE=$T/sp_fonte
  mkdir -p "$FONTE/.claude-plugin" "$FONTE/skills/brainstorming"
  printf '{"name":"superpowers","version":"7.0.1"}\n' > "$FONTE/.claude-plugin/plugin.json"
  printf 'brainstorming\n' > "$FONTE/skills/brainstorming/SKILL.md"
  ARV=$(arvore_ref "$FONTE")
  export VERSAO_FIXADA=$T/versao_fixada.json
  printf '{"claude":{"versao":"2.1.337 (Claude Code)","sha256":"%s","ferramentas_sha256":"%s"},"superpowers":{"versao":"7.0.1","arvore_sha256":"%s"}}\n' \
    "$(printf a%.0s {1..64})" "$(printf b%.0s {1..64})" "$ARV" > "$VERSAO_FIXADA"
  export FAKE_SP_FONTE=$FONTE FAKE_SP_VERSAO=7.0.1 FAKE_CLAUDE_VERSAO="2.1.337 (Claude Code)" \
         FAKE_NPM_ROOT=$T/npmroot FAKE_PX_VERSAO=0.18.4 FAKE_LOG=$T/log
  : > "$FAKE_LOG"
  cat > "$T/bin/claude" <<'EOF'
#!/usr/bin/env bash
echo "claude $*" >> "$FAKE_LOG"
case "$1 ${2:-} ${3:-}" in
  "--version  ") echo "$FAKE_CLAUDE_VERSAO" ;;
  "plugin marketplace add") exit 0 ;;
  "plugin install superpowers@superpowers-marketplace")
    [ -n "${FAKE_SEM_PLUGIN:-}" ] && exit 1
    d=${FAKE_INSTALL_PATH:-$HOME/.claude/plugins/cache/superpowers-marketplace/superpowers/$FAKE_SP_VERSAO}
    mkdir -p "$d" "$HOME/.claude/plugins" && cp -a "$FAKE_SP_FONTE/." "$d/"
    printf '{"name":"superpowers","version":"%s"}\n' "$FAKE_SP_VERSAO" > "$d/.claude-plugin/plugin.json"
    printf '{"version":2,"plugins":{"superpowers@superpowers-marketplace":[{"scope":"user","installPath":"%s","version":"%s"}]}}\n' \
      "$d" "$FAKE_SP_VERSAO" > "$HOME/.claude/plugins/installed_plugins.json" ;;
  *) exit 1 ;;
esac
EOF
  cat > "$T/bin/npm" <<'EOF'
#!/usr/bin/env bash
echo "npm $*" >> "$FAKE_LOG"
case "$*" in
  "root -g") echo "$FAKE_NPM_ROOT" ;;
  "install -g pxpipe-proxy@0.18.4")
    mkdir -p "$FAKE_NPM_ROOT/pxpipe-proxy"
    printf '{"name":"pxpipe-proxy","version":"%s"}\n' "$FAKE_PX_VERSAO" > "$FAKE_NPM_ROOT/pxpipe-proxy/package.json" ;;
  *) exit 1 ;;
esac
EOF
  printf '#!/usr/bin/env bash\necho canario >> "$FAKE_LOG"\nexit "${FAKE_CANARIO_RC:-0}"\n' > "$T/bin/canario"
  chmod +x "$T/bin/"*
  export CLAUDE_BIN=$T/bin/claude NPM_BIN=$T/bin/npm CANARIO=$T/bin/canario
  unset FAKE_CANARIO_RC FAKE_SEM_PLUGIN FAKE_INSTALL_PATH
}

# roda uma função do instalador num subshell; saída em $T/out, código em RC
rodar() { ( . "$INSTALAR_VERSAO" && "$@" ) > "$T/out" 2>&1; RC=$?; }

APROV=raiz/var/lib/balcao/claude_versao.aprovada

# --- arvore_ok: plugin e pxpipe conferidos -> rc 0, claude-comprimido instalado na raiz falsa
cenario; rodar instalar_superpowers_pxpipe
if [ "$RC" = 0 ] && [ -x "$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido" ] \
   && grep -q "plugin marketplace add obra/superpowers-marketplace" "$FAKE_LOG" \
   && grep -q "^SP_ARVORE=$ARV\$" "$T/out" && [ ! -e "$T/raiz/var/lib/balcao/superpowers.aprovada" ]; then ok arvore_ok
else falha arvore_ok "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- arvore_divergente: um byte a mais numa skill -> bloqueia citando a árvore, sem claude-comprimido
cenario; printf 'x' >> "$FAKE_SP_FONTE/skills/brainstorming/SKILL.md"; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "versão: árvore do Superpowers não conferida" "$T/out" \
   && [ ! -e "$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido" ] \
   && [ ! -e "$T/raiz/var/lib/balcao/superpowers.aprovada" ]; then ok arvore_divergente
else falha arvore_divergente "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- arvore_divergente com arquivo a mais (como o agents/code-reviewer.md do snapshot do PC)
cenario; mkdir -p "$FAKE_SP_FONTE/agents"; printf 'r\n' > "$FAKE_SP_FONTE/agents/code-reviewer.md"; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "árvore do Superpowers não conferida" "$T/out"; then ok arvore_arquivo_a_mais
else falha arvore_arquivo_a_mais "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- in_use_ignorado: o claude cria <plugin>/.in_use/<pid> enquanto roda (marcador, não conteúdo) -> não conta na árvore;
#     mas um .in_use dentro de uma skill conta (só o do topo é ignorado)
cenario; mkdir -p "$FAKE_SP_FONTE/.in_use"; printf '2289\n' > "$FAKE_SP_FONTE/.in_use/2289"; rodar instalar_superpowers_pxpipe
if [ "$RC" = 0 ] && grep -q "^SP_ARVORE=$ARV\$" "$T/out"; then ok in_use_ignorado
else falha in_use_ignorado "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi
cenario; mkdir -p "$FAKE_SP_FONTE/skills/.in_use"; printf 'x\n' > "$FAKE_SP_FONTE/skills/.in_use/1"; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "árvore do Superpowers não conferida" "$T/out"; then ok in_use_so_no_topo
else falha in_use_so_no_topo "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- Superpowers nova (o marketplace aponta para a ponta do obra/superpowers): sem chamar ninguém, confere que as
#     skills que a trava usa existem; passou -> grava $SPAPROV ("<versao>\t<arvore>") e segue com a nova
SKILLS_TRAVA="test-driven-development systematic-debugging receiving-code-review requesting-code-review verification-before-completion"
com_skills() { local s; for s in $SKILLS_TRAVA; do mkdir -p "$FAKE_SP_FONTE/skills/$s"; printf '%s\n' "$s" > "$FAKE_SP_FONTE/skills/$s/SKILL.md"; done; }
arvore_instalada() { arvore_ref "$TRAVA_RAIZ_TESTE/root/.claude/plugins/cache/superpowers-marketplace/superpowers/$FAKE_SP_VERSAO"; }
SPAPROV=raiz/var/lib/balcao/superpowers.aprovada

# --- sp_nova_aprovada: 7.1.0 com as 5 skills -> rc 0, registro gravado (arquivo comum, uma linha), mensagem, saída da nova
cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; rodar instalar_superpowers_pxpipe; A=$(arvore_instalada)
if [ "$RC" = 0 ] && [ -f "$T/$SPAPROV" ] && [ ! -L "$T/$SPAPROV" ] && [ "$(wc -l < "$T/$SPAPROV")" = 1 ] \
   && [ "$(cat "$T/$SPAPROV")" = "$(printf '7.1.0\t%s' "$A")" ] \
   && grep -qF "Superpowers nova: 7.1.0 (árvore $A); conferência passou; aprovada sozinha (decisão do Ewerton)" "$T/out" \
   && grep -q "^SP_VERSAO=7.1.0\$" "$T/out" && grep -q "^SP_ARVORE=$A\$" "$T/out" \
   && [ -x "$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido" ]; then ok sp_nova_aprovada
else falha sp_nova_aprovada "rc=$RC reg='$(cat "$T/$SPAPROV" 2>/dev/null)' $(tr '\n' ' ' < "$T/out")"; fi
# --- sp_nova_ja_aprovada: segunda rodada com a mesma (versão, árvore) -> rc 0 sem regravar (mesmo inode, sem mensagem)
INODE=$(stat -c %i "$T/$SPAPROV" 2>/dev/null); rodar instalar_superpowers_pxpipe
if [ "$RC" = 0 ] && [ -n "$INODE" ] && [ "$(stat -c %i "$T/$SPAPROV")" = "$INODE" ] && ! grep -q "aprovada sozinha" "$T/out" \
   && grep -q "^SP_VERSAO=7.1.0\$" "$T/out"; then ok sp_nova_ja_aprovada
else falha sp_nova_ja_aprovada "rc=$RC inode=$INODE $(tr '\n' ' ' < "$T/out")"; fi

# --- sp_nova_sem_skill_<nome>: falta uma skill que a trava usa -> bloqueia dizendo qual, sem registro nem claude-comprimido
for s in $SKILLS_TRAVA; do
  cenario; com_skills; rm -r "$FAKE_SP_FONTE/skills/$s"; export FAKE_SP_VERSAO=7.1.0; rodar instalar_superpowers_pxpipe
  if [ "$RC" != 0 ] && grep -qF "Superpowers nova 7.1.0 sem a skill $s" "$T/out" && [ ! -e "$T/$SPAPROV" ] \
     && [ ! -e "$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido" ]; then ok "sp_nova_sem_skill_$s"
  else falha "sp_nova_sem_skill_$s" "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi
done

# --- sp_aprovada_arvore_diferente: 7.1.0 já aprovada com outra árvore -> bloqueia (mesma versão, conteúdo diferente)
cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; mkdir -p "$T/raiz/var/lib/balcao"
printf '7.1.0\t%s\n' "$(printf c%.0s {1..64})" > "$T/$SPAPROV"; ANTES=$(cat "$T/$SPAPROV"); rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "Superpowers 7.1.0 já aprovada com outra árvore" "$T/out" && [ "$(cat "$T/$SPAPROV")" = "$ANTES" ] \
   && [ ! -e "$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido" ]; then ok sp_aprovada_arvore_diferente
else falha sp_aprovada_arvore_diferente "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- sp_nova_troca_aprovada_antiga: registro de outra versão (7.0.9) -> confere e grava a nova por cima
cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; mkdir -p "$T/raiz/var/lib/balcao"
printf '7.0.9\t%s\n' "$(printf c%.0s {1..64})" > "$T/$SPAPROV"; INODE=$(stat -c %i "$T/$SPAPROV")
rodar instalar_superpowers_pxpipe; A=$(arvore_instalada)
# troca atômica (tmp+mv): o registro novo é outro inode, nunca o antigo reescrito no lugar; não sobra .tmp
if [ "$RC" = 0 ] && [ "$(cat "$T/$SPAPROV")" = "$(printf '7.1.0\t%s' "$A")" ] && grep -q "aprovada sozinha" "$T/out" \
   && [ "$(stat -c %i "$T/$SPAPROV")" != "$INODE" ] && [ "$(ls -A "$T/raiz/var/lib/balcao")" = superpowers.aprovada ]; then ok sp_nova_troca_aprovada_antiga
else falha sp_nova_troca_aprovada_antiga "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- sp_aprovada_link: o registro é link simbólico -> bloqueia sem seguir o link
cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; mkdir -p "$T/raiz/var/lib/balcao"; printf '7.0.9\tx\n' > "$T/alvo"
ln -s "$T/alvo" "$T/$SPAPROV"; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "superpowers.aprovada não é arquivo comum" "$T/out" && [ "$(cat "$T/alvo")" = "$(printf '7.0.9\tx')" ] \
   && [ -L "$T/$SPAPROV" ]; then ok sp_aprovada_link
else falha sp_aprovada_link "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- plugin_nao_instala: o claude plugin install falha -> bloqueia
cenario; export FAKE_SEM_PLUGIN=1; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "Superpowers não instalado" "$T/out"; then ok plugin_nao_instala
else falha plugin_nao_instala "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- installpath_fora_do_cache: installed_plugins.json aponta para fora do cache do marketplace -> bloqueia
cenario; export FAKE_INSTALL_PATH=$T/fora; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "fora do cache esperado" "$T/out"; then ok installpath_fora_do_cache
else falha installpath_fora_do_cache "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi
# --- installpath_ponto_ponto: começa com o cache mas sai dele por ".." -> bloqueia (o caminho é resolvido antes)
cenario; export FAKE_INSTALL_PATH=$TRAVA_RAIZ_TESTE/root/.claude/plugins/cache/superpowers-marketplace/superpowers/../../x
rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "fora do cache esperado" "$T/out"; then ok installpath_ponto_ponto
else falha installpath_ponto_ponto "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- arvore_link_para_diretorio: link para diretório na árvore -> o sha256sum falha no meio do pipe e bloqueia
cenario; ln -s skills "$FAKE_SP_FONTE/lnk"; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "não conferida (ilegível" "$T/out"; then ok arvore_link_para_diretorio
else falha arvore_link_para_diretorio "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- pxpipe_versao_errada: npm entregou outra versão -> bloqueia
cenario; export FAKE_PX_VERSAO=0.18.5; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "pxpipe-proxy instalado é 0.18.5" "$T/out"; then ok pxpipe_versao_errada
else falha pxpipe_versao_errada "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- sem_versao_fixada / versao_fixada com chave a mais -> bloqueia antes de instalar
cenario; rm -f "$VERSAO_FIXADA"; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "versao_fixada.json" "$T/out" && ! grep -q "plugin install" "$FAKE_LOG"; then ok sem_versao_fixada
else falha sem_versao_fixada "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi
cenario; sed -i 's/"7.0.1",/"7.0.1","extra":1,/' "$VERSAO_FIXADA"; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "versao_fixada.json" "$T/out"; then ok versao_fixada_chave_a_mais
else falha versao_fixada_chave_a_mais "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- raiz_falsa_sem_falsos: com TRAVA_RAIZ_TESTE e sem CLAUDE_BIN/NPM_BIN falsos, recusa (nunca instala de verdade)
cenario; unset CLAUDE_BIN NPM_BIN; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "raiz falsa" "$T/out" && [ ! -s "$FAKE_LOG" ]; then ok raiz_falsa_sem_falsos
else falha raiz_falsa_sem_falsos "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- claude_versao_igual: mesma versão da última aprovada -> segue sem rodar o canário
cenario; rodar conferir_claude_versao
if [ "$RC" = 0 ] && ! grep -q canario "$FAKE_LOG" && grep -q '^CLAUDE_VERSAO=2.1.337 (Claude Code)$' "$T/out"; then ok claude_versao_igual
else falha claude_versao_igual "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- claude_versao_nova + canário passa -> segue sozinho e grava a nova como aprovada (decisão do Ewerton)
cenario; export FAKE_CLAUDE_VERSAO="2.1.400 (Claude Code)"; rodar conferir_claude_versao
if [ "$RC" = 0 ] && grep -q canario "$FAKE_LOG" && grep -q "versão do Claude nova: 2.1.400 (Claude Code)" "$T/out" \
   && [ "$(cat "$T/$APROV" 2>/dev/null)" = "2.1.400 (Claude Code)" ]; then ok claude_versao_nova_canario_passa
else falha claude_versao_nova_canario_passa "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi
# ... e na rodada seguinte a mesma versão já é a aprovada: não roda o canário de novo
: > "$FAKE_LOG"; rodar conferir_claude_versao
if [ "$RC" = 0 ] && ! grep -q canario "$FAKE_LOG"; then ok claude_versao_nova_depois_aprovada
else falha claude_versao_nova_depois_aprovada "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- claude_versao_nova + canário falha -> bloqueia e não aprova
cenario; export FAKE_CLAUDE_VERSAO="2.1.400 (Claude Code)" FAKE_CANARIO_RC=1; rodar conferir_claude_versao
if [ "$RC" != 0 ] && grep -q "canário falhou" "$T/out" && [ ! -e "$T/$APROV" ]; then ok claude_versao_nova_canario_falha
else falha claude_versao_nova_canario_falha "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- claude_versao_nova sem canário executável -> bloqueia (falha fechada)
cenario; export FAKE_CLAUDE_VERSAO="2.1.400 (Claude Code)" CANARIO=$T/nao_existe; rodar conferir_claude_versao
if [ "$RC" != 0 ] && grep -q "canário ausente" "$T/out" && [ ! -e "$T/$APROV" ]; then ok claude_versao_nova_sem_canario
else falha claude_versao_nova_sem_canario "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- comprimido_sem_plugin: o claude-comprimido instalado recusa rodar sem o Superpowers (exit 3, RECUSADO)
cenario; rodar instalar_superpowers_pxpipe
CC=$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido
VAZIO=$T/home_vazio; mkdir -p "$VAZIO" "$T/soclaude"; ln -s "$T/bin/claude" "$T/soclaude/claude"; : > "$FAKE_LOG"
FAKE_SEM_PLUGIN=1 HOME=$VAZIO PATH=$T/soclaude:/usr/bin:/bin "$CC" -p oi > "$T/out" 2>&1; RC=$?
if [ "$RC" = 3 ] && grep -q "RECUSADO: Superpowers não instalado" "$T/out" && ! grep -q pxpipe "$FAKE_LOG"; then ok comprimido_sem_plugin
else falha comprimido_sem_plugin "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- canario_executavel: o canário padrão do kit (verificar_instalacao.sh) é executável como sai do git, senão
# conferir_claude_versao o dá por "ausente" e toda versão nova do Claude bloqueia (achado no ensaio real, 13/12)
CAN_PADRAO=$(dirname "$INSTALAR_VERSAO")/verificar_instalacao.sh
if [ -f "$CAN_PADRAO" ] && [ -x "$CAN_PADRAO" ]; then ok canario_executavel
else falha canario_executavel "kit_nuvem/verificar_instalacao.sh sem bit de execução"; fi

echo "t6_versao: $PASSOU ok, $FALHOU falha(s)"
[ "$FALHOU" = 0 ]
