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
# o teste confere o canário padrão AO LADO do instalar_versao.sh (canario_executavel): sem ele na cópia, a cópia
# já nasce vermelha e toda mutação "morre" de graça (achado: o controle falhou aqui antes desta linha).
cp -p "$AQUI/../verificar_instalacao.sh" "$TMP/"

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
mut 'sp nova: registro não gravado'             '&& mv -f "$t" "$arq"'                            '&& rm -f "$t"'
mut 'sp nova: registro reescrito no lugar (não atômico)' '"$a"; } > "$t" && chmod 0644 "$t" && mv -f "$t" "$arq"' '"$a"; } > "$arq" && chmod 0644 "$arq"'
mut 'sp registro: dono não conferido'           '[ "$(stat -c %u -- "$1" 2>/dev/null)" = "$2" ] &&' 'true &&'
mut 'sp registro: modo não conferido'           '[ $(( 0$(stat -c %a -- "$1") & 022 )) -eq 0 ]'  'true'
mut 'sp registro: escrita de grupo aceita'      '& 022 )) -eq 0 ]'                                  '& 002 )) -eq 0 ]'
mut 'sp registro: pasta não conferida'          '_dono_modo_ok "$d" "$u" ||'                        'true ||'
mut 'sp registro: arquivo não conferido'        '_dono_modo_ok "$arq" "$u" ||'                      'true ||'
mut 'sp registro: pasta nasce com a umask'      'install -d -m 0755 "$d"'                           'mkdir -p "$d"' # install -d sem -m já dá 0755 (coreutils): era mutação equivalente, escondida pelo canário
mut 'sp registro: modo do tmp mantido'          '&& chmod 0644 "$t" &&'                             '&&'
mut 'sp nova: mensagem de aprovação some'       'echo "Superpowers nova: $spv (árvore $a); conferência passou' 'true "'
mut 'sp nova: aprovada com outra árvore aceita' '[ "$aa" = "$a" ] && return 0'                     'return 0'
mut 'sp nova: já aprovada regravada/bloqueada'  '[ "$aa" = "$a" ] && return 0'                     ':'
mut 'sp nova: registro anterior ignorado'       'if [ -n "$aa" ]; then'                            'if false; then'
mut 'sp histórico: só a 1ª linha procurada'      "'\$1==v{print \$2; exit}'"                       "'NR==1&&\$1==v{print \$2}'"
mut 'sp histórico: linha nova sobrescreve'       'if [ -f "$arq" ]; then awk 1 "$arq"; fi;'         ':;'
mut 'sp nova: registro link simbólico aceito'   '{ [ -f "$arq" ] && [ ! -L "$arq" ]; } || { _bloq "superpowers.aprovada' 'true || { _bloq "superpowers.aprovada'

mut 'sp versão: formato não conferido (bash)'   '[[ $spv =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] ||'      'true ||'
mut 'sp versão: tipo/formato não conferido no JSON' '(typeof v==="string"&&/^[0-9]+\.[0-9]+\.[0-9]+$/.test(v)?v:"-")' 'v'
mut 'pino do balcão não gravado'               '  local pino="$R/etc/balcao/claude.json"'           '  return 0; local pino="$R/etc/balcao/claude.json"'
mut 'lançador: certificado da rede não exportado' '[ -n "${NODE_EXTRA_CA_CERTS:-}" ] || { [ -r /root/.ccr/ca-bundle.crt ] && export NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt; }' ''
mut 'comprimido: 5.6 fora da lista do Pxpipe' 'claude-fable-5,claude-opus-5-6,' 'claude-fable-5,'
mut 'comprimido: 5.5 (revisor) fora da lista do Pxpipe' ',claude-opus-5-5,gemini' ',gemini'
EXPORTA='export PXPIPE_MODELS=claude-fable-5,claude-opus-5-6,claude-opus-5-5,gemini
'
INICIA="if ! curl -s --noproxy '*' -o /dev/null http://127.0.0.1:47821/; then
  nohup pxpipe >/tmp/pxpipe.log 2>&1 &
"
mut 'comprimido: lista exportada depois de iniciar o Pxpipe' "$EXPORTA$INICIA" "$INICIA  $EXPORTA"
mut 'comprimido: modelo padrão volta ao 5.5' 'extra+=(--model claude-opus-5-6)' 'extra+=(--model claude-opus-5-5)'

echo "== base: o teste passa no original?"
if ! bash "$TESTE" > "$TMP/base.out" 2>&1; then cat "$TMP/base.out"; echo "SABOTAGEM INVÁLIDA: o teste já falha no original"; exit 2; fi
echo "   sim ($(tail -n 1 "$TMP/base.out"))"

# controle: a cópia montada como as mutações montam, SEM mutação, tem de passar no mesmo teste; senão toda
# mutação "morre" sem provar nada (achado na caixa do PC). Falhou -> rc=2 e nenhuma mutação roda.
echo "== controle: o teste passa na cópia sem mutação?"
copia=$TMP/instalar_versao.sh
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[2],fs.readFileSync(process.argv[1],"utf8"));' "$ORIG" "$copia"
if ! INSTALAR_VERSAO=$copia bash "$TESTE" > "$TMP/controle.out" 2>&1; then
  echo "CONTROLE FALHOU: t6_versao.sh (cópia $copia)"; tail -n 15 "$TMP/controle.out"; exit 2
fi
echo "   sim ($(tail -n 1 "$TMP/controle.out"))"
rm -f "$copia"

SOBREVIVEU=0
for i in "${!NOMES[@]}"; do
  nome=${NOMES[$i]}; de=${DE[$i]}; para=${PARA[$i]}
  # SABOTAR_SO='regex' roda só as mutações cujo nome casa (como no tools/sabotar.sh)
  if [ -n "${SABOTAR_SO:-}" ] && ! printf '%s' "$nome" | grep -qE -- "$SABOTAR_SO"; then unset "NOMES[$i]"; continue; fi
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
