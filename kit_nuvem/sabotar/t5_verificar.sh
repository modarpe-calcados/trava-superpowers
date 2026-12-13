#!/usr/bin/env bash
# sabotar/t5_verificar.sh — Tarefa 5: cada mutação do verificar/sonda tem de DERRUBAR testes/t5_verificar.sh.
# Cada mutação é aplicada numa CÓPIA temporária (kit_nuvem/ + tools/; o original nunca é tocado) e o teste roda
# com KIT_TESTADO=<cópia>; só conta como morta se o teste falhar NO CASO esperado ("FALHA <caso>:").
# Sai com rc≠0 se alguma mutação sobreviver, não aplicar, ou se o controle (cópia intacta) falhar.
set -u
REPO=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
total=0; mortas=0; problemas=0

nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/sab_t5.XXXXXX") || { echo "ERRO mktemp"; exit 1; }
  cp -r "$REPO/kit_nuvem" "$REPO/tools" "$COPIA/"
}
roda_teste() { KIT_TESTADO="$COPIA" bash "$COPIA/kit_nuvem/testes/t5_verificar.sh" 2>&1; }

# controle: sem mutação o teste tem de passar (senão a sabotagem não prova nada)
nova_copia
if roda_teste >/dev/null; then echo "controle: cópia intacta passa"
else echo "CONTROLE FALHOU: o teste não passa sem mutação"; problemas=$((problemas+1)); fi
rm -rf "$COPIA"

mut() { # mut <descrição> <caso que deve morder> <velho> <novo> [arquivo de kit_nuvem/, padrão verificar_instalacao.sh]
  local desc=$1 caso=$2 velho=$3 novo=$4 arq=${5:-verificar_instalacao.sh} saida rc
  total=$((total+1)); nova_copia
  if ! python3 -I -c 'import sys
p,a,b=sys.argv[1:4];s=open(p,encoding="utf-8").read()
assert s.count(a)==1, "ancora ausente ou repetida"
open(p,"w",encoding="utf-8").write(s.replace(a,b))' "$COPIA/kit_nuvem/$arq" "$velho" "$novo"; then
    echo "NAO APLICOU: $desc"; problemas=$((problemas+1)); rm -rf "$COPIA"; return
  fi
  saida=$(roda_teste); rc=$?
  if [ "$rc" != 0 ] && printf '%s\n' "$saida" | grep -q "^FALHA $caso:"; then
    echo "MORDEU: $desc (FALHA $caso)"; mortas=$((mortas+1))
  else
    echo "SOBREVIVEU: $desc"; printf '%s\n' "$saida" | sed 's/^/    /'
  fi
  rm -rf "$COPIA"
}

mut "verificar: sempre rc 0" usuario_com_login \
  '  echo "VERIFICAÇÃO FALHOU: $*" >&2
  exit 1' \
  '  echo "VERIFICAÇÃO FALHOU: $*" >&2
  exit 0'
mut "verificar: não apaga instalacao.ok recém-gravado se falhar depois" falha_depois_do_ok \
  "trap 'rc=\$?; [ \"\$rc\" -eq 0 ] || rm -f \"\$OK_ARQ\"; exit \"\$rc\"' EXIT" \
  ":"
mut "verificar: sandbox não conferido" sandbox_escreve_srv_e_diz_ok \
  '[ "$srv_sb" -ne 0 ] || falha "sandbox:' \
  'true || falha "sandbox:'
mut "verificar: sandbox não conferido (não sobe)" sandbox_nao_sobe \
  '[ "$rc_sb" -eq 0 ] && [ "$tmp_sb" -eq 0 ] || falha' \
  'true || falha'
mut "verificar: instalacao.ok velho só some pelo trap" morto_por_sigkill \
  'rm -f "$OK_ARQ" || falha "não consegui apagar' \
  'true || falha "não consegui apagar'
mut "verificar: versão do Claude não comparada à aprovada" claude_versao_nao_aprovada \
  '[ "$CV" = "$APROV" ] || falha' \
  'true || falha'
mut "verificar: chaves obrigatórias do trava.json não conferidas" trava_sem_deny_ocultos \
  'if(faltas.length){' \
  'if(false){'
mut "sonda: só apaga a pasta temporária se montar() terminou" sonda_limpa_se_montar_quebra \
  '    if (T) fs.rmSync(T, { recursive: true, force: true })' \
  '    if (f) fs.rmSync(f.T, { recursive: true, force: true })' sonda_balcao.mjs
mut "verificar: TEMPOS ignora SETUP_T0" tempos_setup_inteiro \
  'if [ -n "${SETUP_T0:-}" ]; then
  TEMPOS=' \
  'if false; then
  TEMPOS='
mut "verificar: rc da sonda ignorado" sonda_red_sem_falha_aceito \
  '[ "$rc" -eq 0 ] || falha "canário:' \
  'true || falha "canário:'
mut "sonda: red que passa aceito sem recusa" sonda_red_sem_falha_aceito \
  "if (!(red.erro && /RECUSADO/.test(red.texto) && /PASSOU sem código novo/.test(red.texto))) {" \
  "if (false) {" \
  sonda_balcao.mjs
mut "sonda: green sem RED aceito sem recusa" sonda_green_sem_red_aceito \
  "if (!(green.erro && /RECUSADO/.test(green.texto) && /não há RED pendente/.test(green.texto))) {" \
  "if (false) {" \
  sonda_balcao.mjs
mut "verificar: jaula não conferida" jaula_quebrada \
  '|| falha "jaula do juiz não sobe' \
  '|| true "jaula do juiz não sobe'
mut "verificar: orçamento ignorado" orcamento_estourado \
  '|| falha "verificação levou' \
  '|| true "verificação levou'
mut "verificar: managed_sha256 do managed antigo (bloqueio)" tudo_ok \
  'echo "managed_sha256=$(sha "$TRAVA")"' \
  'echo "managed_sha256=$(sha "$CC/managed-settings.json")"'
mut "verificar: balcão do clone não comparado ao do kit" balcao_do_clone_nao_e_do_kit \
  '|| falha "o balcão do clone' \
  '|| true "o balcão do clone'
mut "verificar: volta a exigir tools/ só com o kit (recusa o tools/ próprio do projeto)" tools_proprio_convive \
  'done < <(cd "$KIT/tools" && find . -type f -printf '"'"'%P\0'"'"')
while' \
  'done < <(cd "$KIT/tools" && find . -type f -printf '"'"'%P\0'"'"')
diff -rq --no-dereference "$KIT/tools" "$TOOLS_CLONE" >/dev/null 2>&1 || falha "vizinhos diferem"
while'
mut "verificar: link simbólico em tools/ aceito" tools_com_link \
  '[ -z "$lnk" ] || falha' \
  'true || falha'
mut "verificar: arquivo do kit que é link aceito (só compara conteúdo)" tools_arquivo_do_kit_e_link \
  '[ -z "$lnk" ] || falha "tools/ do clone tem link simbólico: ${lnk#"$R"}"
while IFS= read -r -d '"'"''"'"' f; do
  [ -f "$TOOLS_CLONE/$f" ] && cmp' \
  'while IFS= read -r -d '"'"''"'"' f; do
  [ -e "$TOOLS_CLONE/$f" ] && cmp'
mut "verificar: confere só o balcao.js (arquivo do kit faltando passa)" tools_falta_arquivo_do_kit \
  '[ -f "$TOOLS_CLONE/$f" ] && cmp -s "$KIT/tools/$f" "$TOOLS_CLONE/$f" \' \
  '{ [ "$f" != balcao.js ] || cmp -s "$KIT/tools/$f" "$TOOLS_CLONE/$f"; } \'
mut "verificar: só a raiz de tools/ conferida (subpastas do kit ignoradas)" tools_falta_arquivo_do_kit_em_subpasta \
  'done < <(cd "$KIT/tools" && find . -type f -printf '"'"'%P\0'"'"')
while' \
  'done < <(cd "$KIT/tools" && find . -maxdepth 1 -type f -printf '"'"'%P\0'"'"')
while'
mut "verificar: Superpowers fora da árvore aceito" superpowers_fora_da_arvore \
  'if [ "$SP_V" = "$FIX_SP_VERSAO" ] && [ "$SP_ARV" = "$FIX_SP_ARVORE" ]; then' \
  'if [ "$SP_V" = "$FIX_SP_VERSAO" ]; then'
mut "verificar: registro do Superpowers ignorado (nova aprovada recusada)" sp_nova_igual_ao_registro \
  'IFS=$'"'"'\t'"'"' read -r SP_RV SP_RA < "$SP_REG"; fi' \
  ':; fi'
mut "verificar: árvore do registro não comparada" sp_nova_arvore_diferente_do_registro \
  'elif [ "$SP_V" = "$SP_RV" ] && [ "$SP_ARV" = "$SP_RA" ]; then' \
  'elif [ "$SP_V" = "$SP_RV" ]; then'
mut "verificar: versão do registro não comparada" sp_nova_versao_diferente_do_registro \
  'elif [ "$SP_V" = "$SP_RV" ] && [ "$SP_ARV" = "$SP_RA" ]; then' \
  'elif [ "$SP_ARV" = "$SP_RA" ]; then'
mut "verificar: Superpowers nova aceita sem registro" sp_nova_sem_registro \
  'elif [ "$SP_V" = "$SP_RV" ] && [ "$SP_ARV" = "$SP_RA" ]; then' \
  'elif true; then'
mut "verificar: registro link simbólico aceito" sp_registro_link \
  'if [ -f "$SP_REG" ] && [ ! -L "$SP_REG" ]; then' \
  'if [ -f "$SP_REG" ]; then'
mut "verificar: canário troca o managed" canario_ok \
  '  sonda "$KIT/tools"
  exit 0' \
  '  sonda "$KIT/tools"
  mv -f "$CC/trava.json" "$CC/managed-settings.json"; exit 0'

mut "verificar: inbox sempre ok (não confere crossSessionInbound)" inbox_valor_errado \
  '[ "$v" = accept ] || falha' \
  'true || falha'
mut "verificar: inbox aceita settings.json ausente ou inválido" inbox_sem_settings \
  '"$H/.claude/settings.json" 2>/dev/null) || falha "crossSessionInbound:' \
  '"$H/.claude/settings.json" 2>/dev/null) || v=accept || falha "crossSessionInbound:'
mut "sonda: fixture depende do assinador de commit da máquina" sonda_sem_assinador \
  "'-c', 'commit.gpgsign=false', " \
  "" \
  sonda_balcao.mjs
echo "sabotagens t5: $mortas/$total morderam (problemas=$problemas)"
[ "$mortas" = "$total" ] && [ "$problemas" = 0 ]
