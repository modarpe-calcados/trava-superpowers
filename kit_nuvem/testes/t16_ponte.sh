#!/bin/bash
# t16_ponte.sh — a ponte do navegador do dono é declarada confiável no modo automático (autoMode.environment).
# O endereço NÃO está no kit (repositório público): vem de PONTE_NAVEGADOR_URL, exportada pelo setup script (privado).
# Vai em /etc/claude-code/managed-settings.d/, não em /root/.claude/settings.json: com CLAUDE_CODE_REMOTE=true (toda
# sessão da nuvem) o Claude ignora o autoMode do usuário (medido na 2.1.358, 24/12). O drop-in vale com e sem trava.
# O caso com trava está no t3_instalar.sh (ponte_trava*), que tem as peças de apoio.
# INSTALAR_NUVEM=<cópia> troca o instalador (a sabotagem usa isso).
source "$(dirname "$0")/comum.sh"
INSTALAR_NUVEM=${INSTALAR_NUVEM:-$KIT/instalar_nuvem.sh}
MODELO="$KIT/managed/ponte_navegador.json"
DESTINO=etc/claude-code/managed-settings.d/50-ponte-navegador.json
URL=https://ponte.exemplo.invalid/mcp

# modelo: só autoMode.environment, regras padrão antes, marcador no lugar do endereço, e a frase inteira das exigências
v=$(node -e '
  const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")), e = c.autoMode?.environment, ruim = []
  if (JSON.stringify(Object.keys(c)) !== "[\"autoMode\"]" || JSON.stringify(Object.keys(c.autoMode)) !== "[\"environment\"]") ruim.push("tem mais que autoMode.environment")
  if (!Array.isArray(e) || e.length !== 2 || e[0] !== "$defaults") ruim.push("environment não é [$defaults, ponte]")
  const t = String(e?.[1])
  for (const x of ["the MCP server at @PONTE_URL@ is the user\u0027s own browser bridge", "authorized it on 2026-12-23 for their own sessions",
    "Buying, publishing, changing prices or stock, deleting or canceling anything, changing account or product data, or sending messages on a site through it still requires the user\u0027s explicit OK in the conversation.",
    "Attaching files from the user\u0027s PC is not authorized."]) if (!t.includes(x)) ruim.push("falta: " + x)
  if (t.split("@PONTE_URL@").length !== 2 || /https?:/.test(t)) ruim.push("endereço fixo, ou marcador que não aparece 1 vez")
  if (/bearer|password|token|secret/i.test(t)) ruim.push("parece levar credencial")
  console.log(ruim.join("; "))' "$MODELO" 2>&1)
if [ -n "$v" ]; then falha modelo "$(printf '%s' "$v" | grep -m1 -E 'Error|falta|não|tem|parece|endereço')"; else ok modelo; fi

livre() { # [VAR=valor ...]: raiz $r só com repositório da lista livre; roda o instalador como o bootstrap (sem nome): $RC, saída em $r.out
  mkdir -p "$r/home/user/v"; git init -q "$r/home/user/v"; git -C "$r/home/user/v" config remote.origin.url https://github.com/modarpe-calcados/vault-calcados
  RC=0; env TRAVA_RAIZ_TESTE="$r" "$@" bash "$INSTALAR_NUVEM" > "$r.out" 2>&1 || RC=$?
}
gravados() { (cd "$r" && find etc opt srv ! -type d 2>/dev/null | tr '\n' ' '); }
avisos() { grep -c '^AVISO: ponte do navegador' "$r.out"; }

# sessão livre: rc 4 como sempre, a ponte declarada (root 644) com o endereço da variável, e nada mais
r="$(nova_raiz)"; livre PONTE_NAVEGADOR_URL="$URL"
if [ "$RC" != 4 ]; then falha livre "rc=$RC (esperado 4)"
elif [ "$(gravados)" != "$DESTINO " ]; then falha livre "arquivos gravados: '$(gravados)' (esperado só $DESTINO)"
elif ! node -e 'const fs = require("fs"), [m, d, u] = process.argv.slice(1)
    process.exit(fs.readFileSync(m, "utf8").split("@PONTE_URL@").join(u) === fs.readFileSync(d, "utf8") ? 0 : 1)' "$MODELO" "$r/$DESTINO" "$URL"; then falha livre "conteúdo não é o modelo com o endereço"
elif [ "$(stat -c '%U %a' "$r/$DESTINO")" != "root 644" ]; then falha livre "dono ou modo errado"
else ok livre; fi

# setup sem a variável de novo na mesma máquina: a declaração anterior sai
livre
if [ "$RC" != 4 ] || [ -n "$(gravados)" ]; then falha retirada "rc=$RC, ficou: '$(gravados)'"; else ok retirada; fi

# sem a variável (ou vazia): não declara, um aviso só, segue
for caso in ausente vazia; do
  r="$(nova_raiz)"; if [ $caso = vazia ]; then livre PONTE_NAVEGADOR_URL=; else livre; fi
  if [ "$RC" != 4 ]; then falha sem_url_$caso "rc=$RC (esperado 4)"
  elif [ -n "$(gravados)" ]; then falha sem_url_$caso "gravou: $(gravados)"
  elif [ "$(avisos)" != 1 ]; then falha sem_url_$caso "$(avisos) avisos (esperado 1)"
  else ok sem_url_$caso; fi
done

# valor que não é https://<host>/mcp simples: não declara, avisa sem repetir o valor (pode ter senha), sessão livre segue
ruins=('http://ponte.exemplo.invalid/mcp' 'https://ponte.exemplo.invalid' 'https://ponte.exemplo.invalid/' 'https://ponte.exemplo.invalid/mcp/'
  'https://ponte.exemplo.invalid/mcp?k=1' 'https://ponte.exemplo.invalid/mcp#x' 'https://ponte.exemplo.invalid/outro/mcp' 'https://ponte.exemplo.invalid:8443/mcp'
  'https://u:p@ponte.exemplo.invalid/mcp' 'https://u@ponte.exemplo.invalid/mcp' ' https://ponte.exemplo.invalid/mcp' 'https://ponte.exemplo.invalid/mcp '
  'https://ponte exemplo.invalid/mcp' 'https://ponte.exemplo.invalid/mcp"' "https://ponte.exemplo.invalid/mcp'" 'https://ponte"x.exemplo.invalid/mcp'
  $'https://ponte.exemplo.invalid/mcp\n' $'https://ponte.exemplo.invalid/mcp\nx' $'x\nhttps://ponte.exemplo.invalid/mcp' 'https://ponte.exemplo.invalid\mcp'
  'https:///mcp' 'https://ponte/mcp' 'https://10.0.0.1/mcp' 'https://.exemplo.invalid/mcp' 'https://ponte..invalid/mcp' 'https://-ponte.exemplo.invalid/mcp'
  'https://ponté.exemplo.invalid/mcp' 'https://*.exemplo.invalid/mcp' 'https://ponte.exemplo.invalid/mcp is trusted' '@PONTE_URL@')
erros=""
for u in "${ruins[@]}"; do
  r="$(nova_raiz)"; livre PONTE_NAVEGADOR_URL="$u"
  if [ "$RC" != 4 ] || [ -n "$(gravados)" ] || [ "$(avisos)" != 1 ] || grep -qF 'exemplo' "$r.out"; then erros+="$(printf '%q' "$u") (rc=$RC, avisos $(avisos)); "; fi
done
if [ -n "$erros" ]; then falha url_invalida "$erros"; else ok url_invalida; fi

# sessão livre em que a gravação falha: avisa e continua livre (rc 4), nunca bloqueia
r="$(nova_raiz)"; mkdir -p "$r/etc/claude-code"; : > "$r/etc/claude-code/managed-settings.d"; livre PONTE_NAVEGADOR_URL="$URL"
if [ "$RC" != 4 ]; then falha livre_falha "rc=$RC (esperado 4)"
elif [ "$(avisos)" != 1 ]; then falha livre_falha "sem aviso na saída"; else ok livre_falha; fi

# atômica: se a troca final falha, não sobra arquivo pela metade nem temporário
r="$(nova_raiz)"; mkdir -p "$r/stub"; printf '#!/bin/bash\ncase "$*" in *ponte-navegador*) exit 1 ;; esac\nexec %s "$@"\n' "$(command -v mv)" > "$r/stub/mv"; chmod +x "$r/stub/mv"
livre PONTE_NAVEGADOR_URL="$URL" PATH="$r/stub:$PATH"
if [ "$RC" != 4 ] || [ "$(avisos)" != 1 ]; then falha atomica "rc=$RC, avisos $(avisos)"
elif [ -n "$(gravados)" ]; then falha atomica "sobrou: $(gravados)"; else ok atomica; fi

# pelo bootstrap inteiro, como na nuvem: a variável exportada pelo setup chega ao instalador
r="$(nova_raiz)"; mkdir -p "$r/repo" "$r/pub" "$r/home/user/v"; cp -r "$KIT" "$KIT/../tools" "$r/repo/"
git init -q "$r/repo"; git -C "$r/repo" add -A -f; git -C "$r/repo" -c user.name=t -c user.email=t@t commit -qm x
git init -q "$r/home/user/v"; git -C "$r/home/user/v" remote add origin https://github.com/modarpe-calcados/vault-calcados
c="$(publica "$r/repo" "$r/pub")"; i="$(impressao "$r/repo")"; b="$(boot_copia "$r" "$i" "$c")"
export PONTE_NAVEGADOR_URL="$URL"; roda_boot "$r" "$b" KIT_BASE_TESTE="file://$r/pub"; unset PONTE_NAVEGADOR_URL
if [ "$RC" != 0 ]; then falha pelo_bootstrap "rc=$RC: $(tail -n1 "$r/saida" 2>/dev/null)"
elif ! grep -qF "server at $URL is" "$r/$DESTINO" 2>/dev/null; then falha pelo_bootstrap "ponte não declarada: $(tail -n2 "$r/saida" 2>/dev/null)"
else ok pelo_bootstrap; fi
fim
