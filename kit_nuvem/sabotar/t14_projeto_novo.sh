#!/usr/bin/env bash
# sabotar/t14_projeto_novo.sh — cada mutação do projeto novo (kit_nuvem/gerar_config.mjs, a detecção e a instalação
# no kit_nuvem/instalar_nuvem.sh) tem de ser MORDIDA por testes/t14_gerar_config.sh ou testes/t3_instalar.sh.
# Cada mutação roda numa CÓPIA temporária (kit_nuvem/ + tools/); o original nunca é tocado.
# Mordida = o teste sai com rc ≠ 0 e o caso esperado aparece como "FALHOU <caso>".
# Sai com rc ≠ 0 se alguma mutação sobreviver ou não puder ser aplicada (texto-alvo sumido ou repetido) ou se a base
# (cópia sem mutação) já estiver vermelha. Uso: bash kit_nuvem/sabotar/t14_projeto_novo.sh [t14|t3]  (padrão: os dois)
set -u
KIT=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
SO="${1:-}"
total=0; mordidas=0; problemas=0
declare -A TESTE=([t14]=kit_nuvem/testes/t14_gerar_config.sh [t3]=kit_nuvem/testes/t3_instalar.sh)

nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/t14_sabot.XXXXXX") || { echo "ERRO: mktemp"; exit 2; }
  cp -R "$KIT/kit_nuvem" "$KIT/tools" "$COPIA/" || { echo "ERRO: cópia"; rm -rf "$COPIA"; exit 2; }
}
# base <suíte>: sem mutação o teste passa na cópia
base() {
  nova_copia; local s; s=$(bash "$COPIA/${TESTE[$1]}" 2>&1); local rc=$?; rm -rf "$COPIA"
  if [ "$rc" -ne 0 ]; then echo "BASE_VERMELHA $1: rc=$rc"; printf '%s\n' "$s" | grep '^FALHOU' | head -5; problemas=$((problemas + 1)); return 1; fi
  echo "base $1: verde"
}
# muta <suíte> <caso esperado> <descrição> <arquivo relativo ao kit> <antigo> <novo>: troca exata, 1 ocorrência
muta() {
  local su="$1" caso="$2" desc="$3" arq="$4"
  [ -z "$SO" ] || [ "$SO" = "$su" ] || return 0
  total=$((total + 1)); nova_copia
  if ! python3 - "$COPIA/$arq" "$5" "$6" <<'PY'
import sys
p, velho, novo = sys.argv[1:4]
s = open(p, encoding='utf-8').read()
n = s.count(velho)
if n != 1:
    sys.stderr.write('texto-alvo aparece %d vez(es)\n' % n); sys.exit(1)
open(p, 'w', encoding='utf-8').write(s.replace(velho, novo))
PY
  then echo "NÃO APLICOU: $desc"; problemas=$((problemas + 1)); rm -rf "$COPIA"; return; fi
  local saida rc; saida=$(bash "$COPIA/${TESTE[$su]}" 2>&1); rc=$?; rm -rf "$COPIA"
  if [ "$rc" -ne 0 ] && printf '%s\n' "$saida" | grep -q "^FALHOU $caso\b"; then
    echo "MORDEU: $desc (FALHOU $caso)"; mordidas=$((mordidas + 1))
  else
    echo "SOBREVIVEU: $desc (rc=$rc; esperado FALHOU $caso)"
    printf '%s\n' "$saida" | grep -E '^FALHOU' | head -3 | sed 's/^/    /'
    problemas=$((problemas + 1))
  fi
}

G=kit_nuvem/gerar_config.mjs
I=kit_nuvem/instalar_nuvem.sh
for s in t14 t3; do { [ -z "$SO" ] || [ "$SO" = "$s" ]; } && base "$s"; done
[ "$problemas" -eq 0 ] || { echo "a base está vermelha: nada a sabotar"; exit 1; }

# --- gerar_config.mjs (t14) ---
muta t14 node_test "a opção da lista branca não entra no comando" "$G" \
  "if (OPCOES_TESTE.some(re => re.test(o))) teste.push(o); else fora.push(o)" "fora.push(o)"
muta t14 npm_nao_node_aviso "sem aviso quando o npm test não é node" "$G" \
  "    avisos.push('\"npm test\" do projeto não começa com node (' +" "    if (0) avisos.push('\"npm test\" do projeto não começa com node (' +"
muta t14 sufixo_spec "padrão pela extensão, ignorando o sufixo composto" "$G" \
  "compostos.length ? maisFrequente(compostos)" "false ? maisFrequente(compostos)"
muta t14 mais_arquivos "fica a primeira candidata, não a com mais arquivos" "$G" \
  "if (a.length > arqs.length) { pasta = c; arqs = a }" "if (pasta === null && a.length) { pasta = c; arqs = a }"
muta t14 subpasta "testes só na raiz (sem X/test)" "$G" \
  "for (const t of PASTAS_TESTE) if (ehPasta(path.join(raiz, x, t))) c.push(x + '/' + t)" ";"
muta t14 nao_entra "conta pasta de teste dentro de src/" "$G" \
  "NAO_MAE.has(x) || PASTAS_CODIGO.includes(x) || PASTAS_TESTE.includes(x)" "NAO_MAE.has(x) || PASTAS_TESTE.includes(x)"
muta t14 sem_seguir_link_teste "segue link simbólico (stat em vez de lstat)" "$G" \
  "const ehPasta = p => { try { return fs.lstatSync(p).isDirectory() }" "const ehPasta = p => { try { return fs.statSync(p).isDirectory() }"
muta t14 sem_seguir_link "lê package.json que é link" "$G" \
  "if (!st.isFile() || st.size > 1024 * 1024) return null" "if (st.size > 1024 * 1024) return null"
muta t14 vazio "sem testes, pasta conservadora errada" "$G" \
  "pasta = 'test'; padrao = '*.test.js'" "pasta = 'tests'; padrao = '*.test.js'"
muta t14 uso_errado "aceita repo malformado" "$G" \
  "!/^[a-z0-9._-]+\/[a-z0-9._-]+\$/.test(repo || '')" "!repo"
muta t14 mesma_lista "lista branca diferente da do balcão" "$G" \
  "|max-old-space-size)=[0-9]{1,6}\$/," "|max-old-space-size|max-semi-space-size)=[0-9]{1,6}\$/,"

muta t14 pasta_proibida "test/ dentro de CLAUDE.md/, package.json/ ou tools/ vira pasta de teste" "$G" \
  "PULADAS.has(x) || NAO_MAE.has(x) || PASTAS_CODIGO" "PULADAS.has(x) || PASTAS_CODIGO"
muta t14 caminho_com_espaco "caminho do kit com espaço: sai sem imprimir nada" "$G" \
  "path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)" "path.resolve(process.argv[1]) === new URL(import.meta.url).pathname"

# --- instalar_nuvem.sh (t3) ---
muta t3 livre_boletos-automacao "a lista livre não é consultada" "$I" \
  "elif grep -v '^#' \"\$KIT_NUVEM/projetos_livres.txt\" | grep -qxF -- \"\$norm\"; then" "elif false; then"
muta t3 dois_novos "dois novos: escolhe o primeiro em vez de recusar" "$I" \
  "  if [ \"\${#novos[@]}\" -gt 1 ]; then" "  if false; then"
muta t3 config_mais_novo "com config + desconhecido: não registra o ignorado" "$I" \
  "    DETECTADO_IGNORADOS=(\"\${novos_repo[@]}\")" "    :"
muta t3 projeto_novo "projeto novo sem trava (volta a rc 4)" "$I" \
  "  if [ \"\${#novos[@]}\" -eq 1 ]; then" "  if false; then"
muta t3 novo_nome_colide "nome do novo colide com config do kit" "$I" \
  "[ -e \"\$KIT_NUVEM/projetos/\$nome.json\" ] && nome=\"\$nome-auto\"" ":"
muta t3 projeto_novo "alvo fixo em main, sem ler origin/HEAD" "$I" \
  "    if alvo=\$(git_do_clone -C \"\$PROJ\" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null) && [ \"\${alvo#origin/}\" != \"\$alvo\" ]; then" \
  "    if alvo=main; then"
muta t3 projeto_novo "sem a seção de config gerada no aviso de início" "$I" \
  "      printf '\\n## Config deste projeto gerada automaticamente\\n\\n'" "      printf '\\n'"
muta t3 projeto_novo "sem o registro no bootstrap.log" "$I" \
  "\"\$RAIZ/var/lib/balcao/bootstrap.log\" || falha \"gravar bootstrap.log\"" "/dev/null || falha \"gravar bootstrap.log\""
muta t3 novo_sem_origin_head "sem os avisos da geração no aviso de início" "$I" \
  "      [ -z \"\$AVISOS_NOVO\" ] || { printf '\\nAvisos da geração:\\n\\n'" "      true || { printf '\\nAvisos da geração:\\n\\n'"

muta t3 livre_quebra_linha "remoto fora de dono/nome estrito (quebra de linha) casa com a lista livre" "$I" \
  "  [[ \"\$n\" =~ ^[a-z0-9._-]+/[a-z0-9._-]+\$ ]] || return 1" "  :"
muta t3 ignorado_sem_url "o ignorado vai com a URL crua (token, quebra de linha)" "$I" \
  "    else novos+=(\"\$d\"); novos_repo+=(\"\$norm\"); fi" "    else novos+=(\"\$d\"); novos_repo+=(\"\$url\"); fi"

echo "mordidas $mordidas/$total, problemas $problemas (sabotar/t14_projeto_novo.sh)"
[ "$problemas" -eq 0 ]
