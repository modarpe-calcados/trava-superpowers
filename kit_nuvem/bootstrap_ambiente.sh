#!/bin/bash
# Setup script do ambiente "Código (trava)": colar inteiro. Bloqueio primeiro; qualquer erro deixa o bloqueio.
# Depois do bloqueio, erro sai com rc=0: a sessão abre só com Read/Grep/Glob e mostra o motivo (TRAVA AUSENTE).
# Kit: tar.gz do repositório público KIT_REPO no KIT_COMMIT, conferido pela impressão KIT_SHA256 (ATUALIZAR.md).
# PONTE_NAVEGADOR_URL (opcional, https://<host>/mcp): exportada antes deste trecho, só no setup (privado). Nunca no kit, que é público.
# TRAVA_RAIZ_TESTE e KIT_BASE_TESTE só valem em teste (TRAVA_TESTE=1); KIT_FORNECEDOR=clone: só em teste. Sem segredo.
KIT_REPO=modarpe-calcados/trava-superpowers
KIT_COMMIT=SEM_CANDIDATO
KIT_SHA256=SEM_CANDIDATO
set -euo pipefail
raiz_falsa() {
  local r="${TRAVA_RAIZ_TESTE:-}" real; [ -n "$r" ] || return 0
  [ "${TRAVA_TESTE:-}" = 1 ] || { printf '%s' "TRAVA_RAIZ_TESTE=$r sem TRAVA_TESTE=1"; return 1; }
  real=$(readlink -e -- "$r") || { printf '%s' "TRAVA_RAIZ_TESTE=$r não existe"; return 1; }
  case "$real" in /tmp/?*) printf '%s' "$real" ;;
    *) printf '%s' "TRAVA_RAIZ_TESTE=$r resolve para $real, fora de /tmp/"; return 1 ;; esac
}
RECUSA_RAIZ=""; R=$(raiz_falsa) || { RECUSA_RAIZ=$R; R=""; }; M="$R/etc/claude-code"; E="$R/var/lib/balcao"; P="$R/var/lib/balcao/kit.tar.gz"; D="$E/kit"
install -d -m 0755 "$M" "$E"
cat > "$M/managed-settings.json.tmp" <<'BLOQUEIO'
{
  "permissions": {"defaultMode": "dontAsk", "allow": ["Read", "Grep", "Glob"], "deny": ["Bash", "Edit", "Write", "NotebookEdit", "mcp__*"], "disableBypassPermissionsMode": "disable"},
  "allowManagedHooksOnly": true,
  "hooks": {"SessionStart": [{"hooks": [{"type": "command", "command": "echo \"TRAVA AUSENTE: $(cat /var/lib/balcao/instalacao.erro 2>/dev/null || echo motivo desconhecido)\""}]}]}
}
BLOQUEIO
chmod 0644 "$M/managed-settings.json.tmp"; mv -f "$M/managed-settings.json.tmp" "$M/managed-settings.json"
erro() { rm -rf -- "$D" "$P" || true; echo "$1" >> "$E/instalacao.erro"; echo "ERRO: $1" >> "$E/bootstrap.log"; exit 0; }
trap 'erro "bootstrap: falha inesperada na linha $LINENO"' ERR; g() { git -c safe.directory='*' -C "$@"; }
rm -f "$E/instalacao.ok" "$E/instalacao.erro"; echo "bloqueio gravado" > "$E/bootstrap.log"
[ -z "$RECUSA_RAIZ" ] || { echo "BLOQUEIO: raiz falsa recusada: $RECUSA_RAIZ" >&2; erro "BLOQUEIO: raiz falsa recusada: $RECUSA_RAIZ"; }
[[ $KIT_SHA256 =~ ^[0-9a-f]{64}$ ]] || erro "kit: KIT_SHA256 inválido (exige 64 hex)"
if [ "${KIT_FORNECEDOR:-publico}" != clone ]; then  # padrão: público, sem credencial (M8)
  [[ $KIT_REPO =~ ^[A-Za-z0-9-]+/[A-Za-z0-9_][A-Za-z0-9._-]*$ ]] || erro "kit: KIT_REPO inválido (exige dono/nome)"
  [[ $KIT_COMMIT =~ ^[0-9a-f]{40}$ ]] || erro "kit: KIT_COMMIT inválido (exige 40 hex)"
  U=https://codeload.github.com; S=$KIT_COMMIT; n=0
  if [ -n "${KIT_BASE_TESTE:-}" ]; then [ "${TRAVA_TESTE:-}" = 1 ] || erro "kit: KIT_BASE_TESTE sem TRAVA_TESTE=1"; U=$KIT_BASE_TESTE; fi
  until curl -q -fsS --proto "=https${KIT_BASE_TESTE:+,file}" --max-filesize 64M --max-time 60 -o "$P" "$U/$KIT_REPO/tar.gz/$S"; do
    n=$((n + 1)); [ "$n" -lt 3 ] || erro "kit: download falhou após 3 tentativas"; sleep "$n"; done
else  # clone local de ponte-code-chatgpt (só teste): KIT_CLONE ou o ÚNICO repositório em /home/user/* com esse remoto
  [ "${TRAVA_TESTE:-}" = 1 ] || erro "kit: KIT_FORNECEDOR=clone sem TRAVA_TESTE=1"
  C="${KIT_CLONE:-}"; achados=()
  if [ -z "$C" ]; then
    for d in "$R"/home/user/*/; do
      if [[ "$(g "$d" remote get-url origin 2>/dev/null || true)" =~ /ponte-code-chatgpt(\.git)?/?$ ]]; then achados+=("$d"); fi
    done
    [ "${#achados[@]}" -eq 1 ] || erro "kit: clone de ponte-code-chatgpt ausente ou ambíguo (${#achados[@]} achados)"
    C="${achados[0]}"; fi
  S=$(g "$C" rev-parse --verify 'HEAD^{commit}') || erro "kit: sem commit HEAD no clone $C"  # vira o KIT_SHA do instalar
  g "$C" archive --format=tar --prefix=kit/ "$S" kit_nuvem tools > "$P" || erro "kit: git archive do HEAD falhou no clone $C"
fi
rm -rf "$D"; install -d -m 0755 "$D"  # só <prefixo>/kit_nuvem e <prefixo>/tools, sem o prefixo
tar -xf "$P" -C "$D" --no-same-owner --no-same-permissions --strip-components=1 --wildcards --no-wildcards-match-slash '*/kit_nuvem' '*/tools' \
  2>/dev/null || erro "kit: tar.gz ilegível ou sem kit_nuvem/ e tools/"  # impressão: ATUALIZAR.md
[ -z "$(cd "$D" && find kit_nuvem tools \( ! -type f ! -type l ! -type d \) -o -name $'*\n*')" ] || erro "kit: entrada não suportada (só arquivo/symlink/pasta, nome sem quebra de linha)"
chmod -R u=rwX,go=rX "$D"  # modos do tar não valem: sem setuid/setgid/sticky nem escrita de grupo/outros
I="$(cd "$D" && find kit_nuvem tools \( -type f -o -type l \) -print0 | LC_ALL=C sort -z | while IFS= read -r -d '' f; do
  if [ -L "$f" ]; then printf '120000 %s %s\n' "$(readlink -n "$f" | sha256sum | cut -c1-64)" "$f"
  else printf '%s %s %s\n' "$(( 0$(stat -c %a "$f") & 0100 ? 100755 : 100644 ))" "$(sha256sum < "$f" | cut -c1-64)" "$f"; fi
done | sha256sum | cut -c1-64)"
[ "$I" = "$KIT_SHA256" ] || erro "kit: conteúdo diferente do fixado (obtido $I)"
c=0; env KIT_SHA="$S" bash "$D/kit_nuvem/instalar_nuvem.sh" || c=$?
# rc 4 = nenhum clone anexado tem config: sessão sem projeto com trava, tira o bloqueio; outro rc ≠ 0: bloqueio fica
if [ "$c" -eq 4 ]; then rm -rf -- "$D" "$P"; rm -f "$M/managed-settings.json" || erro "liberar: rm falhou"
  echo "sem projeto com trava: sessão livre" >> "$E/bootstrap.log"; exit 0; fi
[ "$c" -eq 0 ] || erro "instalar: instalar_nuvem.sh falhou (rc=$c)"
