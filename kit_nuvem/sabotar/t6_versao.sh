#!/usr/bin/env bash
# sabotar/t6_versao.sh - trava da Tarefa 6: cada mutação vai numa CÓPIA temporária de kit_nuvem/instalar_versao.sh,
# o teste kit_nuvem/testes/t6_versao.sh roda contra a cópia (INSTALAR_VERSAO=<cópia>) e TEM de falhar.
# O original nunca é tocado (a "restauração" é apagar a cópia). Sai com código != 0 se alguma mutação sobreviver
# ou se alguma âncora sumiu do código (mutação que não muda nada não prova nada).
# De fora, de propósito: tirar a recusa "raiz falsa sem CLAUDE_BIN/NPM_BIN falsos" faria o teste chamar o npm e o
# claude de verdade nesta máquina; essa mutação fica para a nuvem (Tarefa 9).
set -u
AQUI=$(cd "$(dirname "$0")" && pwd)
ORIG=$AQUI/../instalar_versao.sh
TESTE=$AQUI/../testes/t6_versao.sh
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT

# NOMES[i]: o que a mutação quebra; DE[i]: trecho exato do original (tem de aparecer uma única vez); PARA[i]: troca
NOMES=(); DE=(); PARA=()
mut() { NOMES+=("$1"); DE+=("$2"); PARA+=("$3"); }
mut 'versão: árvore não conferida'               '[ "$a" = "$FIX_SP_ARVORE" ] \'                    'true \'
mut 'versão: versão do plugin não conferida'     'if [ "$spv" = "$FIX_SP_VERSAO" ]; then'           'if true; then'
mut 'pxpipe: versão não conferida'               '[ "$pxv" = "$PX_VERSAO_FIXA" ] ||'                'true ||'
mut 'superpowers: installPath fora do cache aceito' '*) _bloq "Superpowers instalado fora do cache esperado: $ip"; return 1 ;;' '*) ;;'
mut 'in_use: poda em qualquer nível'             '-path ./.in_use -prune'                           '-name .in_use -prune'
mut 'versao_fixada: chaves não conferidas'       'throw new Error("campos");'                       ';'
mut 'claude: canário ignorado'                   'CLAUDE_VERSAO_NOVA="$v" "$can" >&2 ||'            'true ||'
mut 'claude: versão nova nunca detectada'        'if [ "$v" != "$aprov" ]; then'                    'if false; then'
mut 'árvore: link para diretório some do hash'    'set -o pipefail'                                  ':'
mut 'superpowers: installPath sem realpath'       'ip=$(realpath -e -- "$ip" 2>/dev/null) ||'        'true ||'
mut 'claude: canário ausente aceito'            '[ -f "$can" ] && [ -x "$can" ] ||'                'true ||'
mut 'sp nova: conferência desligada'           '_aprovar_superpowers_nova "$spv" "$a" "$ip" "$R/var/lib/balcao/superpowers.aprovada" ||' 'true ||'
mut 'sp nova: skills da trava não conferidas'   '[ -f "$ip/skills/$s/SKILL.md" ] ||'               'true ||'
mut 'sp nova: registro não gravado'             '"$spv" "$a" > "$arq.tmp.$$" && mv -f "$arq.tmp.$$" "$arq"' '"$spv" "$a" > "$arq.tmp.$$" && rm -f "$arq.tmp.$$"'
mut 'sp nova: registro reescrito no lugar (não atômico)' '"$spv" "$a" > "$arq.tmp.$$" && mv -f "$arq.tmp.$$" "$arq"' '"$spv" "$a" > "$arq"'
mut 'sp nova: mensagem de aprovação some'       'echo "Superpowers nova: $spv (árvore $a); conferência passou' 'true "'
mut 'sp nova: aprovada com outra árvore aceita' '[ "$aa" = "$a" ] && return 0'                     'return 0'
mut 'sp nova: já aprovada regravada/bloqueada'  '[ "$aa" = "$a" ] && return 0'                     ':'
mut 'sp nova: registro anterior ignorado'       'if [ "$av" = "$spv" ]; then'                      'if false; then'
mut 'sp nova: registro link simbólico aceito'   '{ [ -f "$arq" ] && [ ! -L "$arq" ]; } || { _bloq "superpowers.aprovada' 'true || { _bloq "superpowers.aprovada'

echo "== base: o teste passa no original?"
if ! bash "$TESTE" > "$TMP/base.out" 2>&1; then cat "$TMP/base.out"; echo "SABOTAGEM INVÁLIDA: o teste já falha no original"; exit 2; fi
echo "   sim ($(tail -n 1 "$TMP/base.out"))"

SOBREVIVEU=0
for i in "${!NOMES[@]}"; do
  nome=${NOMES[$i]}; de=${DE[$i]}; para=${PARA[$i]}
  copia=$TMP/instalar_versao.sh
  if ! node -e '
const fs=require("fs");const [o,c,de,para]=process.argv.slice(1);const s=fs.readFileSync(o,"utf8");
const n=s.split(de).length-1;if(n!==1){process.stderr.write("ocorrências: "+n+"\n");process.exit(3);}
fs.writeFileSync(c,s.replace(de,()=>para));' "$ORIG" "$copia" "$de" "$para"; then
    echo "ÂNCORA MORTA  $nome (trecho não encontrado uma única vez)"; SOBREVIVEU=$((SOBREVIVEU+1)); continue
  fi
  if INSTALAR_VERSAO=$copia bash "$TESTE" > "$TMP/out" 2>&1; then
    echo "SOBREVIVEU    $nome"; SOBREVIVEU=$((SOBREVIVEU+1))
  else
    echo "MORDEU        $nome -> $(grep '^FALHA' "$TMP/out" | cut -d: -f1 | sed 's/^FALHA //' | tr '\n' ' ')"
  fi
  rm -f "$copia"
done

cmp -s "$ORIG" <(git -C "$AQUI" show HEAD:kit_nuvem/instalar_versao.sh) || echo "aviso: original difere do HEAD (sabotagem não o toca)"
echo "sabotar t6: $(( ${#NOMES[@]} - SOBREVIVEU )) de ${#NOMES[@]} mordidas"
[ "$SOBREVIVEU" = 0 ]
