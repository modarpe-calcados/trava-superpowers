#!/bin/bash
# Sabotagens do TAG_TMPLIMPO: desfazem a correção que impede as suítes de deixar pastas no TMPDIR / em /tmp e
# exigem que testes/t_sem_lixo.sh falhe. Cada uma roda numa CÓPIA de kit_nuvem/ (mesmo nome: o t3 acha o kit por ele; + tools/ ao lado, p/ o t1)
# em mktemp -d; o repositório não é tocado.
# Âncora = texto literal que tem de aparecer exatamente 1 vez no alvo (senão ANCORA_MORTA); a cópia sabotada
# tem de passar em `bash -n` (senão SABOTAGEM_QUEBRADA). Mordeu = rc≠0 E uma linha "FALHOU <caso>: sobrou" (sem_lixo_<suíte>, t3_interrompido).
# Uso: SABOTAR_SO='TAG_TMPLIMPO' bash kit_nuvem/sabotar/t_sem_lixo.sh   ⇒ rc 0 só se todas morderem.
set -u
ORIG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
falhas=0; mordidas=0

copia() { rm -rf "$TMP/kit_nuvem" "$TMP/tools"; cp -a "$ORIG" "$TMP/kit_nuvem"; cp -a "$ORIG/../tools" "$TMP/tools"; }
roda()  { bash "$TMP/kit_nuvem/testes/t_sem_lixo.sh" "$@" >"$TMP/saida" 2>&1; }

# sabota <nome> <suíte do t_sem_lixo> <arquivo relativo a kit_nuvem> <âncora> <substituto>
sabota() {
  local nome="$1" suite="$2" alvo="$3" ancora="$4" subst="$5"
  [ -n "${SABOTAR_SO:-}" ] && ! printf '%s' "$nome" | grep -qE -- "$SABOTAR_SO" && return 0  # SABOTAR_SO=regex: só as que casam
  copia
  # controle: a cópia SEM sabotagem tem de passar no mesmo caso (senão toda sabotagem "morde" de graça)
  if ! roda "$suite"; then
    echo "BASE_VERMELHA: t_sem_lixo.sh $suite falha na cópia sem sabotagem"; sed 's/^/  | /' "$TMP/saida" | tail -5; exit 1
  fi
  if ! A="$ancora" B="$subst" node -e '
    const fs=require("fs"),f=process.argv[1],t=fs.readFileSync(f,"utf8"),a=process.env.A
    if (t.split(a).length!==2) process.exit(3)
    fs.writeFileSync(f,t.replace(a,()=>process.env.B))' "$TMP/kit_nuvem/$alvo"; then
    echo "ANCORA_MORTA: $nome"; falhas=$((falhas+1)); return
  fi
  bash -n "$TMP/kit_nuvem/$alvo" 2>/dev/null || { echo "SABOTAGEM_QUEBRADA: $nome"; falhas=$((falhas+1)); return; }
  if roda "$suite"; then echo "NAO_MORDEU: $nome"; falhas=$((falhas+1))
  elif m=$(grep -m1 '^FALHOU [a-z0-9_]*: sobrou' "$TMP/saida"); then
    echo "MORDEU: $nome"; echo "  | $(printf '%s' "$m" | cut -c1-200)"; mordidas=$((mordidas+1))
  else echo "MORDEU_ERRADO: $nome (falhou sem acusar sobra)"; sed 's/^/  | /' "$TMP/saida" | tail -5; falhas=$((falhas+1)); fi
}

sabota "TAG_TMPLIMPO: nova_raiz volta a registrar a pasta dentro do \$( ) (o trap EXIT não apaga nada)" t1 testes/comum.sh \
  "$(printf '%s\n%s' '_base="$(mktemp -d)" || exit 2; _tmps+=("$_base")' 'nova_raiz() { mktemp -d "$_base/raiz.XXXXXX"; }')" \
  'nova_raiz() { local d; d="$(mktemp -d)"; _tmps+=("$d"); echo "$d"; }'

echo "$mordidas mordidas, $falhas falhas (kit_nuvem/sabotar/t_sem_lixo.sh)"
if [ -n "${SABOTAR_SO:-}" ] && [ "$mordidas" -eq 0 ]; then echo "FILTRO_VAZIO: SABOTAR_SO=$SABOTAR_SO não casou nada"; exit 1; fi
[ "$falhas" -eq 0 ]
