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
TMPS=(); trap 'rm -rf "${TMPS[@]}"' EXIT   # cada cenario() registra o seu $T (TAG_TMPLIMPO)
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
  T=$(mktemp -d); TMPS+=("$T")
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
    if [ -n "${FAKE_SP_PJ_VERSAO+x}" ]; then printf '{"name":"superpowers"%s}\n' "$FAKE_SP_PJ_VERSAO" > "$d/.claude-plugin/plugin.json"
    else printf '{"name":"superpowers","version":"%s"}\n' "$FAKE_SP_VERSAO" > "$d/.claude-plugin/plugin.json"; fi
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
  unset FAKE_CANARIO_RC FAKE_SEM_PLUGIN FAKE_INSTALL_PATH FAKE_SP_PJ_VERSAO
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
# v10 A (item 6): as 13 cobradas (todas as da 7.1.0 menos writing-skills e diagnosing-superpowers).
SKILLS_TRAVA="using-superpowers brainstorming writing-plans using-git-worktrees executing-plans subagent-driven-development
 dispatching-parallel-agents test-driven-development systematic-debugging requesting-code-review receiving-code-review
 verification-before-completion finishing-a-development-branch"
# --- skills_citadas_na_lista: toda Skill que as portas e o balcão citam está na lista do instalador (a lista não envelhece)
LISTA=$( . "$INSTALAR_VERSAO" >/dev/null 2>&1; echo ${SKILLS_DA_TRAVA:-} )
CITADAS=$(find "$AQUI/../../tools/porta" "$AQUI/../../tools/balcao.js" -maxdepth 1 -type f \( -name '*.mjs' -o -name balcao.js \) ! -name '*.test.mjs' \
  -exec grep -ohE "superpowers:[a-z][a-z-]+|SP \+ '[a-z-]+'" {} + | sed "s/^superpowers://; s/^SP + '//; s/'\$//" | sort -u)
FORA=; for s in $CITADAS; do case " $LISTA " in *" $s "*) ;; *) FORA="$FORA $s" ;; esac; done
if [ -z "$FORA" ] && [ "$(echo "$CITADAS" | wc -l)" -ge 12 ]; then ok skills_citadas_na_lista
else falha skills_citadas_na_lista "citadas fora da lista do instalador:$FORA (citadas: $(echo $CITADAS))"; fi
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

# --- sp_nova_acrescenta_ao_historico: registro com outra versão (7.0.9) -> confere e ACRESCENTA a nova no fim
#     (superpowers.aprovada é histórico, uma linha "<versao>\t<arvore>" por versão; a 7.0.9 continua lá)
cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; mkdir -p "$T/raiz/var/lib/balcao"
printf '7.0.9\t%s\n' "$(printf c%.0s {1..64})" > "$T/$SPAPROV"; INODE=$(stat -c %i "$T/$SPAPROV")
rodar instalar_superpowers_pxpipe; A=$(arvore_instalada)
# troca atômica (tmp+mv): o registro novo é outro inode, nunca o antigo reescrito no lugar; não sobra tmp
if [ "$RC" = 0 ] && [ "$(cat "$T/$SPAPROV")" = "$(printf '7.0.9\t%s\n7.1.0\t%s' "$(printf c%.0s {1..64})" "$A")" ] \
   && grep -q "aprovada sozinha" "$T/out" && [ "$(stat -c %i "$T/$SPAPROV")" != "$INODE" ] \
   && [ "$(ls -A "$T/raiz/var/lib/balcao")" = superpowers.aprovada ]; then ok sp_nova_acrescenta_ao_historico
else falha sp_nova_acrescenta_ao_historico "rc=$RC reg='$(cat "$T/$SPAPROV")' $(tr '\n' ' ' < "$T/out")"; fi

# --- sp_alternancia: 7.1.0(A) -> 7.2.0(B) -> 7.1.0 de volta. Com a mesma árvore A: segue sem regravar (rollback);
#     com outra árvore C: bloqueia (a 7.1.0 continua aprovada só com A, mesmo depois de outra versão no meio)
cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; rodar instalar_superpowers_pxpipe; A=$(arvore_instalada); RC1=$RC
SK=$FAKE_SP_FONTE/skills/brainstorming/SKILL.md; cp "$SK" "$T/sk.orig"
printf 'b\n' >> "$SK"; export FAKE_SP_VERSAO=7.2.0; rodar instalar_superpowers_pxpipe
B=$(arvore_instalada); RC2=$RC; HIST=$(printf '7.1.0\t%s\n7.2.0\t%s' "$A" "$B")
cp "$T/sk.orig" "$SK"; export FAKE_SP_VERSAO=7.1.0; INODE=$(stat -c %i "$T/$SPAPROV"); rodar instalar_superpowers_pxpipe
if [ "$RC1$RC2$RC" = 000 ] && [ "$(arvore_instalada)" = "$A" ] && [ "$(cat "$T/$SPAPROV")" = "$HIST" ] \
   && [ "$(stat -c %i "$T/$SPAPROV")" = "$INODE" ] && ! grep -q "aprovada sozinha" "$T/out"; then ok sp_alternancia_volta_mesma_arvore
else falha sp_alternancia_volta_mesma_arvore "rc=$RC1$RC2$RC reg='$(cat "$T/$SPAPROV")' $(tr '\n' ' ' < "$T/out")"; fi
rm -f "$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido"
printf 'c\n' >> "$FAKE_SP_FONTE/skills/brainstorming/SKILL.md"; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "Superpowers 7.1.0 já aprovada com outra árvore" "$T/out" && [ "$(cat "$T/$SPAPROV")" = "$HIST" ] \
   && [ ! -e "$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido" ]; then ok sp_alternancia_outra_arvore_bloqueia
else falha sp_alternancia_outra_arvore_bloqueia "rc=$RC reg='$(cat "$T/$SPAPROV")' $(tr '\n' ' ' < "$T/out")"; fi
# --- sp_historico_fora_da_1a_linha: a versão procurada NÃO está na 1ª linha (7.0.9 em cima, 7.1.0 com outra árvore
#     embaixo) -> bloqueia sem regravar. Quem só olha a 1ª linha aprovaria a 7.1.0 de novo (achado: a sabotagem
#     "só a 1ª linha procurada" sobrevivia; nos outros casos a versão procurada estava sempre na 1ª linha)
cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; mkdir -p "$T/raiz/var/lib/balcao"
HIST=$(printf '7.0.9\t%s\n7.1.0\t%s' "$(printf c%.0s {1..64})" "$(printf d%.0s {1..64})")
printf '%s\n' "$HIST" > "$T/$SPAPROV"; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "Superpowers 7.1.0 já aprovada com outra árvore" "$T/out" && [ "$(cat "$T/$SPAPROV")" = "$HIST" ] \
   && [ ! -e "$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido" ]; then ok sp_historico_fora_da_1a_linha
else falha sp_historico_fora_da_1a_linha "rc=$RC reg='$(cat "$T/$SPAPROV")' $(tr '\n' ' ' < "$T/out")"; fi

# --- sp_versao_fora_do_formato_<n>: version do plugin.json não é string ^[0-9]+.[0-9]+.[0-9]+$ -> bloqueia,
#     sem registro nem claude-comprimido (tab/quebra de linha cortariam a versão no read; número/ausente viram texto)
n=0
for pj in ',"version":7' ',"version":7.1' '' ',"version":""' ',"version":"7.1.0\tlixo"' ',"version":"7.1.0\nlixo"' \
          ',"version":"7.1.0-rc1"' ',"version":"v7.1.0"' ',"version":"7.1.0 "' ',"version":["7.1.0"]'; do
  n=$((n+1)); cenario; com_skills; export FAKE_SP_VERSAO=7.1.0 FAKE_SP_PJ_VERSAO=$pj; rodar instalar_superpowers_pxpipe
  if [ "$RC" != 0 ] && grep -q "versão do Superpowers fora do formato" "$T/out" && [ ! -e "$T/$SPAPROV" ] \
     && [ ! -e "$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido" ]; then ok "sp_versao_fora_do_formato_$n"
  else falha "sp_versao_fora_do_formato_$n ($pj)" "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi
done
unset FAKE_SP_PJ_VERSAO

# --- sp_aprovada_link: o registro é link simbólico -> bloqueia sem seguir o link
cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; mkdir -p "$T/raiz/var/lib/balcao"; printf '7.0.9\tx\n' > "$T/alvo"
ln -s "$T/alvo" "$T/$SPAPROV"; rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "superpowers.aprovada não é arquivo comum" "$T/out" && [ "$(cat "$T/alvo")" = "$(printf '7.0.9\tx')" ] \
   && [ -L "$T/$SPAPROV" ]; then ok sp_aprovada_link
else falha sp_aprovada_link "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi

# --- sp_registro_dono_modo_<caso>: registro ou /var/lib/balcao com dono que não é root (na raiz falsa, quem roda o
#     teste) ou gravável por grupo/outros -> bloqueia sem tocar no registro (falha fechada)
for caso in reg_dono reg_0666 reg_0620 dir_dono dir_0777 dir_0757; do
  cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; mkdir -p "$T/raiz/var/lib/balcao"; chmod 0755 "$T/raiz/var/lib/balcao"
  printf '7.0.9\t%s\n' "$(printf c%.0s {1..64})" > "$T/$SPAPROV"; chmod 0644 "$T/$SPAPROV"; ANTES=$(cat "$T/$SPAPROV")
  case $caso in
    reg_dono) chown 65534 "$T/$SPAPROV" ;; reg_0666) chmod 0666 "$T/$SPAPROV" ;; reg_0620) chmod 0620 "$T/$SPAPROV" ;;
    dir_dono) chown 65534 "$T/raiz/var/lib/balcao" ;; dir_0777) chmod 0777 "$T/raiz/var/lib/balcao" ;;
    dir_0757) chmod 0757 "$T/raiz/var/lib/balcao" ;;
  esac
  rodar instalar_superpowers_pxpipe
  if [ "$RC" != 0 ] && grep -q "dono ou modo errado" "$T/out" && [ "$(cat "$T/$SPAPROV")" = "$ANTES" ] \
     && [ ! -e "$TRAVA_RAIZ_TESTE/usr/local/bin/claude-comprimido" ]; then ok "sp_registro_dono_modo_$caso"
  else falha "sp_registro_dono_modo_$caso" "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi
done
# --- sp_registro_dir_novo_gravavel: sem registro, mas /var/lib/balcao já existe gravável -> bloqueia sem criar registro
cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; mkdir -p "$T/raiz/var/lib/balcao"; chmod 0777 "$T/raiz/var/lib/balcao"
rodar instalar_superpowers_pxpipe
if [ "$RC" != 0 ] && grep -q "dono ou modo errado" "$T/out" && [ ! -e "$T/$SPAPROV" ]; then ok sp_registro_dir_novo_gravavel
else falha sp_registro_dir_novo_gravavel "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi
# --- sp_registro_umask_000: chamador com umask 000 -> registro e pasta nascem sem escrita de grupo/outros
cenario; com_skills; export FAKE_SP_VERSAO=7.1.0; rm -rf "$T/raiz/var/lib/balcao"; umask 000; rodar instalar_superpowers_pxpipe; umask 022
if [ "$RC" = 0 ] && [ "$(stat -c '%u %a' "$T/$SPAPROV")" = "$(id -u) 644" ] \
   && [ $(( 0$(stat -c %a "$T/raiz/var/lib/balcao") & 022 )) -eq 0 ]; then ok sp_registro_umask_000
else falha sp_registro_umask_000 "rc=$RC reg=$(stat -c '%u %a' "$T/$SPAPROV" 2>&1) dir=$(stat -c %a "$T/raiz/var/lib/balcao" 2>&1)"; fi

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

# --- comprimido_certificado: o lançador gravado é o do ambiente Default — fixa o HOME e exporta o certificado da
# rede (quem chama com ambiente enxuto, o revisor da trava, não o traz; sem ele o Pxpipe falha e o revisor fica indisponível)
if grep -qxF ': "${HOME:=/root}"; export HOME' "$CC" \
   && grep -qxF '[ -n "${NODE_EXTRA_CA_CERTS:-}" ] || { [ -r /root/.ccr/ca-bundle.crt ] && export NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt; }' "$CC"; then ok comprimido_certificado
else falha comprimido_certificado "lançador sem a linha do HOME ou do NODE_EXTRA_CA_CERTS: $CC"; fi

# --- comprimido_modelos_*: o atalho gravado roda de verdade, com pxpipe e curl falsos (a porta 47821 e o /tmp/pxpipe.log
#     reais não são tocados). O Pxpipe só comprime os modelos de PXPIPE_MODELS, lido quando ele INICIA; o 5.5 é o do revisor.
mkdir -p "$T/pxbin"; ln -s "$T/bin/claude" "$T/pxbin/claude"
cat > "$T/pxbin/curl" <<'EOF'
#!/usr/bin/env bash
[ -e "$PX_NO_AR" ] || exit 7
EOF
cat > "$T/pxbin/pxpipe" <<'EOF'
#!/usr/bin/env bash
if [ "${1:-}" = warp ]; then echo "WARP $*" >> "$PX_REG"; else echo "INICIO ,${PXPIPE_MODELS:-}," >> "$PX_REG"; : > "$PX_NO_AR"; fi
EOF
chmod +x "$T/pxbin/curl" "$T/pxbin/pxpipe"
sed "s#/tmp/pxpipe.log#$T/pxpipe.log#" "$CC" > "$T/cc_teste"
atalho() { # [args do claude]: roda o atalho com o pxpipe fora do ar; registro em $T/pxreg
  rm -f "$T/pxreg" "$T/px_no_ar"
  env -u PXPIPE_MODELS PX_REG="$T/pxreg" PX_NO_AR="$T/px_no_ar" HOME="$TRAVA_RAIZ_TESTE/root" PATH="$T/pxbin:/usr/bin:/bin" \
    bash "$T/cc_teste" "$@" > "$T/out" 2>&1; RC=$?
}
atalho -p oi
for m in claude-opus-5-6 claude-opus-5-5; do
  if [ "$RC" = 0 ] && grep -q "^INICIO .*,$m," "$T/pxreg"; then ok "comprimido_modelos_$m"
  else falha "comprimido_modelos_$m" "rc=$RC $(tr '\n' ' ' < "$T/pxreg")"; fi
done
if [ "$RC" = 0 ] && grep -qxF 'WARP warp -- claude --model claude-opus-5-6 --effort high -p oi' "$T/pxreg"; then ok comprimido_modelo_padrao
else falha comprimido_modelo_padrao "rc=$RC $(tr '\n' ' ' < "$T/pxreg")"; fi
atalho --model claude-opus-5-5 -p oi
if [ "$RC" = 0 ] && grep -qxF 'WARP warp -- claude --effort high --model claude-opus-5-5 -p oi' "$T/pxreg"; then ok comprimido_modelo_pedido
else falha comprimido_modelo_pedido "rc=$RC $(tr '\n' ' ' < "$T/pxreg")"; fi

# --- canario_executavel: o canário padrão do kit (verificar_instalacao.sh) é executável como sai do git, senão
# conferir_claude_versao o dá por "ausente" e toda versão nova do Claude bloqueia (achado no ensaio real, 13/12)
CAN_PADRAO=$(dirname "$INSTALAR_VERSAO")/verificar_instalacao.sh
if [ -f "$CAN_PADRAO" ] && [ -x "$CAN_PADRAO" ]; then ok canario_executavel
else falha canario_executavel "kit_nuvem/verificar_instalacao.sh sem bit de execução"; fi

# --- versao.json (/etc/claude-code/versao.json, o que o porta_versao.mjs lê): gravar_versao_json grava, com o
# exe real do Claude (aqui CLAUDE_EXE = uma cópia do bash, que faz o papel do binário), dev/ino/tamanho/ctime_ns/
# sha256 dele e a árvore do Superpowers instalado. Prova de que bate: o porta_versao.mjs DO KIT, rodando com um
# ancestral cujo /proc/<pid>/exe é esse exe, libera o SessionStart SEM aviso (a conferência do Claude só avisa, REA
# 16/12). A árvore do Superpowers é conferida nos campos (não há mais gancho UserPromptSubmit, 18/12).
export PORTA_VERSAO_MJS=$AQUI/../../tools/porta/porta_versao.mjs
fluxo() { # o que o instalar_nuvem.sh faz no passo 8
  rodar bash -c '. "$1"; sp=$(instalar_superpowers_pxpipe) && cl=$(conferir_claude_versao) && printf "%s\n" "$sp" "$cl" && gravar_versao_json "$sp" "$cl"' x "$INSTALAR_VERSAO"
}
VJ() { echo "$TRAVA_RAIZ_TESTE/etc/claude-code/versao.json"; }
porta_libera() { # <evento>: roda o porta_versao.mjs com o "claude" falso como ancestral
  printf '{"hook_event_name":"%s","tool_name":"Read","tool_input":{"file_path":"/x"}}' "$1" \
    | "$CLAUDE_EXE" -c 'VERSAO_JSON="$1" node "$2"; echo "rc=$?"' x "$(VJ)" "$PORTA_VERSAO_MJS" 2>&1
}
campos() { node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const c=v.claude,s=v.superpowers;
process.stdout.write([c.versao,c.exe,c.sha256,c.dev,c.ino,c.tamanho,c.ctime_ns,s.versao,s.dir,s.arvore_sha256].join("|"))' "$(VJ)"; }
real() { node -e 'const fs=require("fs"),c=require("crypto");const f=process.argv[1];const st=fs.statSync(f,{bigint:true});
process.stdout.write([c.createHash("sha256").update(fs.readFileSync(f)).digest("hex"),st.dev,st.ino,st.size,st.ctimeNs].join("|"))' "$1"; }

cenario; cp /bin/bash "$T/bin/claude-exe"; export CLAUDE_EXE=$T/bin/claude-exe; fluxo
SPD=$TRAVA_RAIZ_TESTE/root/.claude/plugins/cache/superpowers-marketplace/superpowers/7.0.1
if [ "$RC" != 0 ] || [ ! -f "$(VJ)" ]; then falha versao_json_grava "rc=$RC sem versao.json $(tr '\n' ' ' < "$T/out")"
elif [ "$(stat -c '%u %a' "$(VJ)")" != "0 644" ]; then falha versao_json_grava "dono/modo $(stat -c '%u %a' "$(VJ)")"
elif [ "$(campos)" != "2.1.337 (Claude Code)|$CLAUDE_EXE|$(real "$CLAUDE_EXE")|7.0.1|$SPD|$ARV" ]; then falha versao_json_grava "campos: $(campos)"
elif [ "$(porta_libera SessionStart)" != "rc=0" ]; then falha versao_json_grava "porta_versao avisa/nega no SessionStart: $(porta_libera SessionStart)"
else ok versao_json_grava; fi

# --- versao_json_aprovacao_regrava: Claude novo (outro binário, outra versão) aprovado sozinho pelo canário ⇒ o
# versao.json é regravado com ele, e o porta_versao libera o novo (e não o velho)
cp "$CLAUDE_EXE" "$T/bin/claude-velho"; printf 'x' >> "$CLAUDE_EXE"; export FAKE_CLAUDE_VERSAO="2.1.400 (Claude Code)"; fluxo
if [ "$RC" != 0 ]; then falha versao_json_aprovacao_regrava "rc=$RC $(tr '\n' ' ' < "$T/out")"
elif ! grep -q "aprovada sozinha" "$T/out"; then falha versao_json_aprovacao_regrava "não passou pela aprovação sozinha"
elif [ "$(campos | cut -d'|' -f1,3)" != "2.1.400 (Claude Code)|$(real "$CLAUDE_EXE" | cut -d'|' -f1)" ]; then falha versao_json_aprovacao_regrava "não regravou: $(campos)"
elif [ "$(porta_libera SessionStart)" != "rc=0" ]; then falha versao_json_aprovacao_regrava "porta_versao avisa do novo: $(porta_libera SessionStart)"
elif ! CLAUDE_EXE=$T/bin/claude-velho porta_libera SessionStart | grep -q '^AVISO VERSAO: claude em execução não é o fixado 2.1.400'; then falha versao_json_aprovacao_regrava "porta_versao não avisa do velho"
else ok versao_json_aprovacao_regrava; fi

# --- pino_claude (prova real na nuvem): o balcão (--despacho, porta das ferramentas) só aceita chamada vinda do
# Claude fixado em /etc/balcao/claude.json ({exe, sha256}, root, sem escrita de grupo/outros). Sem ele TODO
# registrar_* é recusado ("pino do claude inválido ou ausente"). O passo do versao.json grava o pino junto, e
# regrava quando um Claude novo é aprovado. Prova: o carregarPino do tools/despacho.js DO KIT aceita o arquivo.
PINO() { echo "$TRAVA_RAIZ_TESTE/etc/balcao/claude.json"; }
pino_ok() { node -e 'const d=require(process.argv[1]);const p=d.carregarPino(process.argv[2]);
process.stdout.write(p?p.exe+"|"+p.sha256:"nulo")' "$AQUI/../../tools/despacho.js" "$(PINO)"; }
if [ ! -f "$(PINO)" ]; then falha pino_claude "sem $(PINO)"
elif [ "$(stat -c '%u %a' "$(PINO)")" != "0 644" ]; then falha pino_claude "dono/modo $(stat -c '%u %a' "$(PINO)")"
elif [ "$(pino_ok)" != "$CLAUDE_EXE|$(real "$CLAUDE_EXE" | cut -d'|' -f1)" ]; then falha pino_claude "carregarPino: $(pino_ok)"
else ok pino_claude; fi

# --- versao_json_sem_exe: exe do Claude ilegível ⇒ bloqueia e não grava versao.json
cenario; export CLAUDE_EXE=$T/bin/nao-existe; fluxo
if [ "$RC" != 0 ] && grep -q "BLOQUEIO" "$T/out" && [ ! -e "$(VJ)" ]; then ok versao_json_sem_exe
else falha versao_json_sem_exe "rc=$RC $(tr '\n' ' ' < "$T/out")"; fi
unset CLAUDE_EXE

echo "t6_versao: $PASSOU ok, $FALHOU falha(s)"
[ "$FALHOU" = 0 ]
