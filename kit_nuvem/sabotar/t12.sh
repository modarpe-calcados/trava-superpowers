#!/bin/bash
# Sabotagens das Tarefas 1 e 2 do kit_nuvem (bloqueio primeiro; kit fixado por SHA + sha256).
# Uso: bash kit_nuvem/sabotar/t12.sh   ⇒ rc 0 só se TODAS as mutações morderem.
# Cada mutação roda numa CÓPIA de kit_nuvem/ (+ tools/ ao lado, para o liga_instalar do t1) em mktemp -d (o repositório
# não é tocado) e os testes usam raiz falsa.
# Âncora = texto literal que tem de aparecer exatamente 1 vez no arquivo alvo (senão ANCORA_MORTA).
# A cópia sabotada tem de passar em `bash -n` (senão SABOTAGEM_QUEBRADA: erro de sintaxe morderia de graça).
# Mordeu = o teste sai com rc≠0 E imprime ao menos uma linha "FALHOU:".

ORIG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
falhas=0; mordidas=0

copia() { rm -rf "$TMP/kit" "$TMP/tools"; cp -a "$ORIG" "$TMP/kit"; cp -a "$ORIG/../tools" "$TMP/tools"; }
roda()  { bash "$TMP/kit/testes/$1" >"$TMP/saida" 2>&1; }

# base: sem sabotagem, os testes têm de passar na cópia
copia
for t in t1_bloqueio.sh t2_fixacao.sh; do
  [ -f "$TMP/kit/testes/$t" ] || continue
  if ! roda "$t"; then echo "BASE_VERMELHA: $t falha sem sabotagem"; sed 's/^/  | /' "$TMP/saida" | head -20; exit 1; fi
done

# sabota <nome> <teste> <arquivo relativo a kit_nuvem> <âncora> <substituto> [<âncora> <substituto> ...]
sabota() {
  local nome="$1" teste="$2" alvo="$3"; shift 3
  [ -n "${SABOTAR_SO:-}" ] && ! printf '%s' "$nome" | grep -qE -- "$SABOTAR_SO" && return 0  # SABOTAR_SO=regex: só as que casam
  copia
  node -e '
    const fs = require("fs"); const [f, ...p] = process.argv.slice(1);
    if (p.length === 0 || p.length % 2) process.exit(4);
    let t = fs.readFileSync(f, "utf8");
    for (let i = 0; i < p.length; i += 2) {
      const n = t.split(p[i]).length - 1;
      if (n !== 1) { console.log(n + " (âncora " + (i / 2 + 1) + ")"); process.exit(3); }
      const novo = t.replace(p[i], () => p[i + 1]); if (novo === t) process.exit(4); t = novo;
    }
    fs.writeFileSync(f, t);
  ' "$TMP/kit/$alvo" "$@" >"$TMP/n"
  case $? in
    0) ;;
    3) echo "ANCORA_MORTA: $nome (aparece $(cat "$TMP/n") vezes, precisa de 1)"; falhas=$((falhas+1)); return ;;
    *) echo "SED_SEM_EFEITO: $nome"; falhas=$((falhas+1)); return ;;
  esac
  if [ "${alvo##*.}" = sh ] && ! bash -n "$TMP/kit/$alvo" 2>/dev/null; then
    echo "SABOTAGEM_QUEBRADA: $nome"; falhas=$((falhas+1)); return
  fi
  if roda "$teste"; then echo "NAO_MORDEU: $nome"; falhas=$((falhas+1))
  elif grep -q '^FALHOU:' "$TMP/saida"; then
    echo "mordeu: $nome ($(grep '^FALHOU:' "$TMP/saida" | cut -d' ' -f2 | tr '\n' ' '))"; mordidas=$((mordidas+1))
  else echo "INCONCLUSIVO: $nome (rc≠0 sem linha FALHOU)"; falhas=$((falhas+1)); fi
}

MV='mv -f "$M/managed-settings.json.tmp" "$M/managed-settings.json"'

# ---- Tarefa 1
sabota "bootstrap: bloqueio depois do download" t1_bloqueio.sh bootstrap_ambiente.sh \
  "chmod 0644 \"\$M/managed-settings.json.tmp\"; $MV" 'chmod 0644 "$M/managed-settings.json.tmp"' \
  'sleep "$n"; done' "sleep \"\$n\"; done
$MV"
sabota "bootstrap: não sobrescreve trava antiga" t1_bloqueio.sh bootstrap_ambiente.sh \
  "$MV" "[ -e \"\$M/managed-settings.json\" ] || $MV"
sabota "bootstrap: instalacao.ok antigo mantido" t1_bloqueio.sh bootstrap_ambiente.sh \
  'rm -f "$E/instalacao.ok" "$E/instalacao.erro"' 'rm -f "$E/instalacao.erro"'
sabota "bootstrap: cópia embutida do bloqueio libera Bash" t1_bloqueio.sh bootstrap_ambiente.sh \
  '"deny": ["Bash", ' '"deny": ['
sabota "bloqueio.json: allow com Bash" t1_bloqueio.sh managed/bloqueio.json \
  '"allow": ["Read", "Grep", "Glob"]' '"allow": ["Read", "Grep", "Glob", "Bash"]'
sabota "bloqueio.json: hook sem o motivo" t1_bloqueio.sh managed/bloqueio.json \
  'cat /var/lib/balcao/instalacao.erro' 'cat /dev/null'
sabota "bootstrap: não apaga instalacao.erro antigo" t1_bloqueio.sh bootstrap_ambiente.sh \
  'rm -f "$E/instalacao.ok" "$E/instalacao.erro"' 'rm -f "$E/instalacao.ok"'
sabota "bootstrap: erro sem motivo gravado" t1_bloqueio.sh bootstrap_ambiente.sh \
  '|| true; echo "$1" >> "$E/instalacao.erro";' '|| true;'
# ligação bootstrap → instalar (liga_instalar): o bootstrap chama sem nome; o instalar tem de achar o projeto
sabota "instalar: sem argumento vira nome vazio" t1_bloqueio.sh instalar_nuvem.sh \
  'if [ "$#" -eq 0 ]; then detectar_projeto >/dev/null || exit $?; NOME="$DETECTADO_NOME"; else NOME="$1"; fi' 'NOME="${1:-}"'
sabota "bootstrap: não chama o instalar" t1_bloqueio.sh bootstrap_ambiente.sh \
  'bash "$D/kit_nuvem/instalar_nuvem.sh" ||' 'true ||'
# setup script da plataforma: ≤ 100 linhas, ≤ 200 BYTES por linha, sem CR nem controle (tab ok)
E100=$(printf 'é%.0s' {1..100})  # "#" + 100 × "é" = 101 caracteres, 201 bytes: só morde se contar bytes
sabota "bootstrap: linha de 201 bytes" t1_bloqueio.sh bootstrap_ambiente.sh \
  $'#!/bin/bash\n' $'#!/bin/bash\n#'"$E100"$'\n'
sabota "bootstrap: quebra com CR" t1_bloqueio.sh bootstrap_ambiente.sh \
  $'set -euo pipefail\n' $'set -euo pipefail\r\n'
sabota "bootstrap: caractere de controle" t1_bloqueio.sh bootstrap_ambiente.sh \
  $'#!/bin/bash\n' $'#!/bin/bash\n#\x01\n'
sabota "bootstrap: 101 linhas" t1_bloqueio.sh bootstrap_ambiente.sh \
  $'#!/bin/bash\n' $'#!/bin/bash\n'"$(printf '#\n%.0s' $(seq $((101 - $(wc -l < "$ORIG/bootstrap_ambiente.sh")))))"$'\n'

# ---- Tarefa 2
sabota "fixacao: aceita diferença de conteúdo" t2_fixacao.sh bootstrap_ambiente.sh \
  '[ "$I" = "$KIT_SHA256" ] ||' 'true ||'
sabota "fixacao: impressão ignora o modo" t2_fixacao.sh bootstrap_ambiente.sh \
  '"$(( 0$(stat -c %a "$f") & 0100 ? 100755 : 100644 ))"' '100644'
sabota "fixacao: impressão ignora um arquivo (o último)" t2_fixacao.sh bootstrap_ambiente.sh \
  '-print0 | LC_ALL=C sort -z |' '-print0 | LC_ALL=C sort -z | head -zn -1 |'
sabota "fixacao: impressão ignora symlinks" t2_fixacao.sh bootstrap_ambiente.sh \
  '\( -type f -o -type l \)' '-type f'
sabota "fixacao: symlink sem o alvo" t2_fixacao.sh bootstrap_ambiente.sh \
  '"$(readlink -n "$f" | sha256sum | cut -c1-64)"' '"alvo"'
sabota "fixacao: aceita nome com quebra de linha" t2_fixacao.sh bootstrap_ambiente.sh \
  " -o -name \$'*\\n*'" ''
sabota "fixacao: aceita KIT_SHA256 curto" t2_fixacao.sh bootstrap_ambiente.sh \
  '^[0-9a-f]{64}$' '^[0-9a-f]{63,64}$'
sabota "fixacao: escolhe o primeiro clone" t2_fixacao.sh bootstrap_ambiente.sh \
  '[ "${#achados[@]}" -eq 1 ]' '[ "${#achados[@]}" -ge 1 ]'
sabota "fixacao: KIT_CLONE ignorado" t2_fixacao.sh bootstrap_ambiente.sh \
  'C="${KIT_CLONE:-}"' 'C=""'
sabota "fixacao: sem trap ERR" t2_fixacao.sh bootstrap_ambiente.sh \
  "trap 'erro \"bootstrap: falha inesperada na linha \$LINENO\"' ERR" ':'
sabota "fixacao: aceita zero clones" t2_fixacao.sh bootstrap_ambiente.sh \
  '[ "${#achados[@]}" -eq 1 ]' '[ "${#achados[@]}" -le 1 ]'
sabota "fixacao: não limpa a pasta do kit antes de extrair" t2_fixacao.sh bootstrap_ambiente.sh \
  'rm -rf "$D"; ' ''
sabota "atualizar_md: comando ignora o modo" t2_fixacao.sh ATUALIZAR.md \
  '"$(( 0$(stat -c %a "$f") & 0100 ? 100755 : 100644 ))"' '"$(stat -c %a "$f")"'
sabota "kit_sha: instalar não recebe o commit" t2_fixacao.sh bootstrap_ambiente.sh \
  'env KIT_SHA="$S" bash' 'bash'
sabota "kit_sha: herdado do ambiente sobrepõe o do clone" t2_fixacao.sh bootstrap_ambiente.sh \
  'env KIT_SHA="$S" bash' 'env KIT_SHA="${KIT_SHA:-$S}" bash'
# ---- kit público (codeload): validação antes da rede, tentativas, extração, URL e o rc depois do bloqueio
sabota "publico: erro depois do bloqueio sai com rc=1 (a sessão não abre)" t1_bloqueio.sh bootstrap_ambiente.sh \
  'echo "ERRO: $1" >> "$E/bootstrap.log"; exit 0; }' 'echo "ERRO: $1" >> "$E/bootstrap.log"; exit 1; }'
sabota "publico: aceita KIT_COMMIT inválido" t1_bloqueio.sh bootstrap_ambiente.sh \
  '[[ $KIT_COMMIT =~ ^[0-9a-f]{40}$ ]] ||' 'true ||'
sabota "publico: aceita KIT_REPO inválido" t1_bloqueio.sh bootstrap_ambiente.sh \
  '[[ $KIT_REPO =~ ^[A-Za-z0-9-]+/[A-Za-z0-9_][A-Za-z0-9._-]*$ ]] ||' 'true ||'
sabota "publico: KIT_REPO aceita nome '..'" t1_bloqueio.sh bootstrap_ambiente.sh \
  '/[A-Za-z0-9_][A-Za-z0-9._-]*$ ]]' '/[A-Za-z0-9._-]+$ ]]'
sabota "publico: valida o commit depois da rede" t1_bloqueio.sh bootstrap_ambiente.sh \
  '[[ $KIT_COMMIT =~ ^[0-9a-f]{40}$ ]] || erro "kit: KIT_COMMIT inválido (exige 40 hex)"' ':' \
  'sleep "$n"; done' 'sleep "$n"; done; [[ $KIT_COMMIT =~ ^[0-9a-f]{40}$ ]] || erro "kit: KIT_COMMIT inválido (exige 40 hex)"'
sabota "publico: uma tentativa só" t1_bloqueio.sh bootstrap_ambiente.sh '[ "$n" -lt 3 ]' '[ "$n" -lt 1 ]'
sabota "publico: curl sem tempo-limite" t1_bloqueio.sh bootstrap_ambiente.sh '--max-filesize 64M --max-time 60 ' '--max-filesize 64M '
sabota "publico: curl sem falha fechada (-f)" t1_bloqueio.sh bootstrap_ambiente.sh 'curl -q -fsS ' 'curl -q -sS '
sabota "publico: URL padrão fora do codeload" t1_bloqueio.sh bootstrap_ambiente.sh \
  'U=https://codeload.github.com;' 'U=https://github.com;'
sabota "publico: padrão volta a ser o clone" t1_bloqueio.sh bootstrap_ambiente.sh \
  '"${KIT_FORNECEDOR:-publico}" != clone' '"${KIT_FORNECEDOR:-clone}" != clone'
sabota "publico: instalar recebe o KIT_SHA do ambiente" t2_fixacao.sh bootstrap_ambiente.sh \
  'S=$KIT_COMMIT;' 'S=${KIT_SHA:-$KIT_COMMIT};'
sabota "publico: extrai kit_nuvem de qualquer profundidade" t2_fixacao.sh bootstrap_ambiente.sh \
  ' --no-wildcards-match-slash' ''
sabota "publico: extrai o tar.gz inteiro" t2_fixacao.sh bootstrap_ambiente.sh \
  " --wildcards --no-wildcards-match-slash '*/kit_nuvem' '*/tools'" ''
sabota "publico: tar.gz ilegível sem motivo claro" t2_fixacao.sh bootstrap_ambiente.sh \
  '2>/dev/null || erro "kit: tar.gz ilegível ou sem kit_nuvem/ e tools/"' '2>/dev/null'
sabota "tar: sem a checagem de tipo (FIFO/dispositivo passam)" t2_fixacao.sh bootstrap_ambiente.sh \
  '\( ! -type f ! -type l ! -type d \) -o ' ''
sabota "tar: extrai com o dono do tar (sem --no-same-owner)" t2_fixacao.sh bootstrap_ambiente.sh ' --no-same-owner' ''
sabota "kit_sha: liga do t1 sem o commit" t1_bloqueio.sh bootstrap_ambiente.sh \
  'env KIT_SHA="$S" bash' 'bash'

sabota "semproj: rc 4 tratado como erro (sessão sem projeto fica bloqueada)" t1_bloqueio.sh bootstrap_ambiente.sh \
  'if [ "$c" -eq 4 ]; then' 'if false; then'
sabota "semproj: qualquer rc ≠ 0 libera (ambíguo vira sessão livre)" t1_bloqueio.sh bootstrap_ambiente.sh \
  'if [ "$c" -eq 4 ]; then' 'if [ "$c" -ne 0 ]; then'

echo "$mordidas mordidas, $falhas falhas (kit_nuvem/sabotar/t12.sh)"
[ "$falhas" -eq 0 ]
