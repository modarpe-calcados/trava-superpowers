#!/bin/bash
# Sabotagens do PRÓPRIO executor paralelo (tools/sabotar.sh, item P). Cada uma estraga uma CÓPIA do sabotar.sh
# (numa cópia do worktree, sem .git) e roda o executor sabotado com um filtro pequeno; ele TEM de se desviar do
# comportamento certo (função certo). Controles: o executor sadio se comporta certo com e sem a inerte injetada.
# No fim, a TRAVA do HOSTLIMPO: tools/sabotar_isolamento.sh aprova o executor sadio e reprova o de isolamento desligado.
# Saída: "mordeu: ..." por sabotagem; última linha SABOTAGENS_OK (rc 0) ou SABOTAGENS_FALHARAM (N).
cd "$(dirname "$0")/.." || exit 2
RAIZ="$(pwd -P)"; falhas=0
REAL='^GREEN aceita sem passar$'                     # uma sabotagem real e barata (tem de morder)
INERTE='sabota "inerte do meta" "#!/usr/bin/env node" "1a\\// inerte do meta (comentário)"'
MORTA='sabota "morta do meta" "âncora que não existe em lugar nenhum (meta)" "1a\\// morta do meta"'
SEMEFEITO='sabota "sed morto do meta" "#!/usr/bin/env node" "s#trecho que não existe em lugar nenhum (meta)#x#"'
copia() { local w; w="$(mktemp -d)"; cp -a "$RAIZ/." "$w/" && rm -rf "$w/.git" && echo "$w"; }
injeta() { # pasta, linha (padrão: a inerte)
  L="${2:-$INERTE}" awk '/^enfileira revisor /{print ENVIRON["L"]} {print}' "$1/tools/sabotar.sh" > "$1/s.tmp" && mv "$1/s.tmp" "$1/tools/sabotar.sh"; }
# Prepara a cópia para o modo (nao/sim/morta/semefeito) e devolve o filtro.
prepara() { # pasta, modo
  case "$2" in sim) injeta "$1"; echo "$REAL|^inerte do meta$" ;; morta) injeta "$1" "$MORTA"; echo "$REAL|^morta do meta$" ;;
    semefeito) injeta "$1" "$SEMEFEITO"; echo "$REAL|^sed morto do meta$" ;; *) echo "$REAL" ;; esac; }
roda() { SABOTAR_META_INTERNO=1 SABOTAR_SO="$1" bash "$2/tools/sabotar.sh" 2>&1; }

# Comportamento CERTO do executor, com o filtro pequeno:
#   sem injeção: rc 0, "mordeu: GREEN aceita sem passar" e última linha SABOTAGENS_PARCIAIS_OK;
#   com a inerte injetada: rc ≠ 0, a mesma mordida, "NAO_MORDEU: inerte do meta" e última linha SABOTAGENS_FALHARAM;
#   com uma âncora morta na fila (modo morta): a checagem prévia para TUDO antes de executar — rc ≠ 0,
#   "ANCORA_MORTA: morta do meta", nenhuma linha "mordeu:" e última linha "... âncoras mortas, nada executado";
#   com uma âncora viva cujo sed não casa (modo semefeito): a mesma parada prévia (CONF3) — rc ≠ 0,
#   "SED_SEM_EFEITO: sed morto do meta", nenhuma linha "mordeu:" e última linha "... seds sem efeito, nada executado".
certo() { # modo (nao/sim/morta/semefeito), saida, rc
  if [ "$1" = semefeito ]; then
    [ "$3" -ne 0 ] && grep -q '^SED_SEM_EFEITO: sed morto do meta$' <<<"$2" && ! grep -q '^mordeu:' <<<"$2" &&
      [ "$(tail -n 1 <<<"$2")" = "SABOTAGENS_FALHARAM (1) — seds sem efeito, nada executado" ]; return
  fi
  if [ "$1" = morta ]; then
    [ "$3" -ne 0 ] && grep -q '^ANCORA_MORTA: morta do meta$' <<<"$2" && ! grep -q '^mordeu:' <<<"$2" &&
      [ "$(tail -n 1 <<<"$2")" = "SABOTAGENS_FALHARAM (1) — âncoras mortas, nada executado" ]; return
  fi
  grep -q '^mordeu: GREEN aceita sem passar$' <<<"$2" || return 1
  if [ "$1" = sim ]; then [ "$3" -ne 0 ] && grep -q '^NAO_MORDEU: inerte do meta$' <<<"$2" && tail -n 1 <<<"$2" | grep -q '^SABOTAGENS_FALHARAM'
  else [ "$3" -eq 0 ] && tail -n 1 <<<"$2" | grep -q '^SABOTAGENS_PARCIAIS_OK'; fi
}
# Controles: o executor sadio se comporta certo nos quatro modos.
for inj in nao sim morta semefeito; do
  w="$(copia)"; filtro="$(prepara "$w" "$inj")"
  out="$(roda "$filtro" "$w")"; rc=$?; rm -rf "$w"
  # Suíte original quebrada no ambiente (ex.: sem jaula): a culpa não é do executor e nenhum controle ou meta
  # é julgável. Diz isso com as primeiras linhas FALHA da suíte e para.
  if [ "$inj" = nao ] && grep -q '^ORIGINAL_QUEBRADO' <<<"$out"; then
    echo "RUNNER_FALHOU: suíte original quebrada no ambiente ($(grep -m1 '^ORIGINAL_QUEBRADO' <<<"$out"), executor sadio sem injeção) — controles e metas não julgados"
    sed -n '/^ORIGINAL_QUEBRADO/,$p' <<<"$out" | grep -a '^FALHA' | awk '!v[$0]++' | head -n 5 | cut -c1-300 | sed 's/^/  /'
    echo "SABOTAGENS_FALHARAM (1) — suíte original quebrada no ambiente, nada julgado"; exit 1
  fi
  if ! certo "$inj" "$out" "$rc"; then echo "CONTROLE_FALHOU: executor sadio, injeção=$inj (rc=$rc)"; printf '%s\n' "$out" | sed 's/^/  /'; falhas=$((falhas+1)); fi
done

# Sabotagem do executor "morde" quando o executor sabotado deixa de se comportar certo.
meta() { # nome, ancora, sed, modo (nao/sim/morta/semefeito)
  local nome="$1" ancora="$2" expr="$3" inj="$4" w out rc filtro
  w="$(copia)" || { echo "COPIA_FALHOU: $nome"; falhas=$((falhas+1)); return; }
  local f="$w/tools/sabotar.sh"; cp "$f" "$w/orig.sh"
  if ! grep -qF -- "$ancora" "$f"; then echo "ANCORA_MORTA: $nome"; falhas=$((falhas+1)); rm -rf "$w"; return; fi
  sed -i "$expr" "$f"
  if cmp -s "$w/orig.sh" "$f"; then echo "SED_SEM_EFEITO: $nome"; falhas=$((falhas+1)); rm -rf "$w"; return; fi
  filtro="$(prepara "$w" "$inj")"
  out="$(roda "$filtro" "$w")"; rc=$?
  if ! certo "$inj" "$out" "$rc"; then echo "mordeu: $nome"; else echo "NAO_MORDEU: $nome"; falhas=$((falhas+1)); fi
  rm -rf "$w"
}
meta "runner: todas as cópias no mesmo diretório" 'copia="$(mktemp -d "${TMPDIR:-/tmp}/sabotar-copia-XXXXXX")"' \
  's#copia="$(mktemp -d "${TMPDIR:-/tmp}/sabotar-copia-XXXXXX")"#copia="${TMPDIR:-/tmp}/sabotar-copia-unica"; mkdir -p "$copia"#' nao
meta "runner: job roda no próprio worktree" '  cd "$copia" || fim' 's#^  cd "$copia" || fim#  cd "$RAIZ" || fim#' nao
meta "runner: rc do teste ignorado" '  rc=$?; confere_marca; v="$(julga "$rc")"' 's#^  rc=\$?; confere_marca; v=#  rc=1; confere_marca; v=#' nao
meta "runner: falhas dos jobs ignoradas" '  falhas=$((falhas+$(cat "$d/falhas")))' 's#^  falhas=\$((falhas+\$(cat "\$d/falhas")))#  :#' sim
meta "runner: rc final ignorado" '  exit $(( falhas > 125 ? 125 : falhas ))' 's#^  exit \$(( falhas > 125 ? 125 : falhas ))#  exit 0#' sim
meta "runner: job sem resultado aceito (checagens desligadas)" 'if [ ! -f "$d/res" ] || [ ! -f "$d/falhas" ]; then' \
  's#^  fim() { printf .%s\\n. "\$1" > "\$j/res"; printf .%s. "\${2:-1}" > "\$j/falhas"; exit 0; }#  fim() { exit 0; }#; s#if \[ ! -f "\$d/res" \] || \[ ! -f "\$d/falhas" \]; then#if false; then#; s#\[ "\$xrc" -eq 0 \] ||#true ||#' nao
meta "runner: checagem prévia desligada" 'if [ "$mortas" -gt 0 ]; then rm -rf "$FILA";' 's#^if \[ "\$mortas" -gt 0 \]; then rm -rf "\$FILA";#if false; then rm -rf "$FILA";#' morta

# HOSTLIMPO: cada job com o /var/lib privado dele. Quem julga é tools/sabotar_isolamento.sh (escritor × leitores
# num sandbox de fora; o /var/lib real da máquina nunca é tocado). Controle: o executor sadio isola.
iso="$(bash tools/sabotar_isolamento.sh "$RAIZ" 2>&1)"; rc=$?
if [ "$rc" -ne 0 ] || [ "$(tail -n 1 <<<"$iso")" != ISOLAMENTO_OK ]; then
  echo "CONTROLE_FALHOU: isolamento do executor sadio (rc=$rc)"; printf '%s\n' "$iso" | sed 's/^/  /'; falhas=$((falhas+1)); fi
# Sabotagem do isolamento "morde" quando a prova deixa de dar ISOLAMENTO_OK para o executor sabotado.
meta_iso() { # nome, ancora, sed
  local nome="$1" w f out rc
  w="$(copia)" || { echo "COPIA_FALHOU: $nome"; falhas=$((falhas+1)); return; }
  f="$w/tools/sabotar.sh"; cp "$f" "$w/orig.sh"
  if ! grep -qF -- "$2" "$f"; then echo "ANCORA_MORTA: $nome"; falhas=$((falhas+1)); rm -rf "$w"; return; fi
  sed -i "$3" "$f"
  if cmp -s "$w/orig.sh" "$f"; then echo "SED_SEM_EFEITO: $nome"; falhas=$((falhas+1)); rm -rf "$w"; return; fi
  rm -f "$w/orig.sh"
  out="$(bash tools/sabotar_isolamento.sh "$w" 2>&1)"; rc=$?
  if [ "$rc" -ne 0 ] && grep -q '^ISOLAMENTO_FALHOU' <<<"$out"; then echo "mordeu: $nome"
  else echo "NAO_MORDEU: $nome (rc=$rc)"; printf '%s\n' "$out" | sed 's/^/  /'; falhas=$((falhas+1)); fi
  rm -rf "$w"
}
meta_iso "runner: isolamento dos jobs desligado" 'SABOTAR_JOB_ISOLADO="$j" exec unshare -m' \
  '/^  if \[ "\${SABOTAR_JOB_ISOLADO:-}" != "\$j" \]; then$/,/fim "RUNNER_FALHOU: \/var\/lib privado do job não montou/d'
meta_iso "runner: job sem /var/lib privado (só unshare)" 'mount -t overlay overlay -o "lowerdir=/var/lib,' \
  '/^  mkdir "\$j\/varlib" && mount -t tmpfs/,/fim "RUNNER_FALHOU: \/var\/lib privado do job não montou/d'
meta "runner: conferência de seds não para a bateria" 'if [ "$semefeito" -gt 0 ]; then rm -rf "$FILA";' \
  's#^if \[ "\$semefeito" -gt 0 \]; then rm -rf "\$FILA";#if false; then rm -rf "$FILA";#' semefeito
meta "runner: conferência de seds compara com o arquivo errado" '2>/dev/null | cmp -s - "$RAIZ/$f"; then' \
  's#2>/dev/null | cmp -s - "\$RAIZ/\$f"; then#2>/dev/null | cmp -s - /dev/null; then#' semefeito
[ "$falhas" -eq 0 ] && echo "SABOTAGENS_OK" || echo "SABOTAGENS_FALHARAM ($falhas)"
exit $(( falhas > 125 ? 125 : falhas ))
