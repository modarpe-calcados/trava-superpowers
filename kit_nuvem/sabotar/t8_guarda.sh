#!/usr/bin/env bash
# sabotar/t8_guarda.sh — Tarefa 8: cada mutação da guarda tem de DERRUBAR testes/t8_guarda.sh.
# Cada mutação é aplicada numa CÓPIA temporária do kit_nuvem (o original nunca é tocado);
# só conta como morta se o teste falhar NO CASO esperado ("FALHOU <caso>").
# Sai com rc≠0 se alguma mutação sobreviver, não aplicar, ou se o controle (cópia intacta) falhar.
set -u
K=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
total=0; mortas=0; problemas=0

nova_copia() {
  COPIA=$(mktemp -d "${TMPDIR:-/tmp}/sab_t8.XXXXXX") || { echo "ERRO mktemp"; exit 1; }
  cp -r "$K" "$COPIA/kit_nuvem"
}

# controle: sem mutação o teste tem de passar (senão a sabotagem não prova nada)
nova_copia
if bash "$COPIA/kit_nuvem/testes/t8_guarda.sh" >/dev/null 2>&1; then echo "controle: cópia intacta passa"
else echo "CONTROLE FALHOU: o teste não passa sem mutação"; problemas=$((problemas+1)); fi
rm -rf "$COPIA"

mut() { # mut <descrição> <caso que deve morder> <velho> <novo> [arquivo do kit, padrão guarda_projeto.mjs]
  local desc=$1 caso=$2 velho=$3 novo=$4 arq=${5:-guarda_projeto.mjs} saida
  total=$((total+1)); nova_copia
  if ! python3 -I -c 'import sys
p,a,b=sys.argv[1:4];s=open(p,encoding="utf-8").read()
assert s.count(a)==1, "ancora ausente ou repetida"
open(p,"w",encoding="utf-8").write(s.replace(a,b))' "$COPIA/kit_nuvem/$arq" "$velho" "$novo"; then
    echo "NAO APLICOU: $desc"; problemas=$((problemas+1)); rm -rf "$COPIA"; return
  fi
  saida=$(bash "$COPIA/kit_nuvem/testes/t8_guarda.sh" 2>&1)
  if [ $? != 0 ] && printf '%s\n' "$saida" | grep -q "^FALHOU $caso:"; then
    echo "MORDEU: $desc (FALHOU $caso)"; mortas=$((mortas+1))
  else
    echo "SOBREVIVEU: $desc"; printf '%s\n' "$saida" | sed 's/^/    /'
  fi
  rm -rf "$COPIA"
}

mut "guarda: aceita sem marcador" aberta_no_default \
  "catch { return 'instalacao.ok ausente'; } // sem marcador" \
  "catch { return null; } // sem marcador"
mut "guarda: não confere sha256" marcador_divergente \
  "if (atual !== m[1]) return" \
  "if (false) return"
mut "guarda: entrada quebrada deixa passar" entrada_invalida \
  "negar('entrada do hook inválida');" \
  "process.exit(0);"
mut "guarda: ignora a lista de ferramentas guardadas" aberta_no_default \
  "if (!GUARDADAS.has(ferramenta))" \
  "if (false)"
mut "guarda: Monitor fora de GUARDADAS" aberta_no_default \
  "'Bash', 'Monitor', 'PowerShell'" \
  "'Bash', 'PowerShell'"
mut "guarda: volta a gravar guarda.log" aberta_no_default \
  "    if (motivo) negar(motivo);" \
  "    try { const fs = process.getBuiltinModule('node:fs'); fs.mkdirSync(RAIZ + '/var/log/balcao', { recursive: true }); fs.appendFileSync(RAIZ + '/var/log/balcao/guarda.log', ferramenta + '\\n'); } catch {}
    if (motivo) negar(motivo);"
mut "guarda: managed ausente aceito" managed_ausente \
  "catch { return 'managed-settings.json ausente'; }" \
  "catch { return null; }"
mut "guarda: marcador sem chave aceito" marcador_sem_chave \
  "if (!m) return 'instalacao.ok sem managed_sha256 válido';" \
  "if (!m) return null;"
mut "exemplo: sem o fallback exit 2 (guarda quebrada deixa passar)" guarda_quebrada \
  ">&2; exit 2; }" \
  ">&2; }" \
  exemplo_settings_projeto.json

echo "sabotagens t8: $mortas/$total morderam (problemas=$problemas)"
[ "$mortas" = "$total" ] && [ "$problemas" = 0 ]
