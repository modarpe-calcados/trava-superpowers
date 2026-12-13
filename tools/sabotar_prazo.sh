#!/bin/bash
# AJ-SAB: prazo estourado NÃO é mordida. Teste do próprio motor de sabotagens, com suítes FALSAS (roda em segundos):
#   - tools/prazo_teste.js: spawnSync/execFileSync que estouram o timeout imprimem uma linha "FALHA-PRAZO ..."
#     (e devolvem/lançam o mesmo de sempre); os que não estouram não imprimem nada;
#   - sabotar.sh, com uma balcao.test.js falsa: a sabotagem que só estoura prazo (FALHA-PRAZO + a FALHA que o atraso
#     causa) e a que faz a suíte morrer sem linha FALHA saem "INCONCLUSIVO: <nome>" depois de rodar 2 vezes, nunca
#     "mordeu"; a que falha de verdade continua "mordeu"; o original que estoura o prazo só na 1ª vez é repetido e passa;
#   - sabotar_comum.sh (baterias do revisor): a mesma regra.
# Saída: os desvios do motor, e a última linha PRAZO_OK (rc 0) ou PRAZO_FALHOU (rc 1).
cd "$(dirname "$0")/.." || exit 2
RAIZ="$(pwd -P)"
copia() { local w; w="$(mktemp -d)"; cp -a "$RAIZ/." "$w/" && rm -rf "$w/.git" && echo "$w"; }

# cenario <cópia>: monta as suítes falsas na cópia, roda o motor dela e imprime um "- ..." por desvio do certo.
cenario() {
  local w="$1" t out rc ln
  t="$(mktemp -d)"; cp "$w/tools/balcao.js" "$t/balcao.js"; : > "$t/log"
  conta() { grep -cx -- "$1" "$t/log"; }

  # 1) a marca nos helpers de espera
  out="$(cd "$t" && node -e '
    const p = require(process.argv[1]);
    const r = p.spawnSync("sleep", ["5"], { timeout: 100 });
    console.log("R " + (r.error && r.error.code));
    p.spawnSync("true", [], { timeout: 5000 });
    try { p.execFileSync("sleep", ["5"], { timeout: 100 }); console.log("E nao lancou"); } catch (e) { console.log("E " + e.code); }
    p.execFileSync("true", [], { timeout: 5000 });' "$w/tools/prazo_teste.js" 2>&1)"
  [ "$(grep -c '^FALHA-PRAZO ' <<<"$out")" -eq 2 ] || echo "- prazo_teste.js: esperava 2 linhas FALHA-PRAZO (só os 2 que estouram): $(tr '\n' '|' <<<"$out" | cut -c1-200)"
  grep -qx 'R ETIMEDOUT' <<<"$out" && grep -qx 'E ETIMEDOUT' <<<"$out" || echo "- prazo_teste.js: o resultado do spawnSync/execFileSync mudou"

  # 2) sabotar.sh com balcao.test.js falsa
  cat > "$w/tools/balcao.test.js" <<'EOF'
const fs = require('fs'), path = require('path'), D = process.env.FALSA_DIR;
const b = fs.readFileSync(path.join(__dirname, 'balcao.js'), 'utf8');
const log = q => fs.appendFileSync(path.join(D, 'log'), q + '\n');
const prazo = () => { console.log('FALHA-PRAZO spawnSync node estourou 30000 ms'); console.log('FALHA- consequência do atraso'); process.exit(1); };
if (b.includes('// prazo-falso')) { log('prazo'); prazo(); }
if (b.includes('// morte-falsa')) { log('morte'); process.exit(1); }
if (b.includes('// mordida-falsa')) { console.log('FALHA- pegou o defeito'); process.exit(1); }
if (b === fs.readFileSync(path.join(D, 'balcao.js'), 'utf8')) {
  log('original');
  if (!fs.existsSync(path.join(D, 'orig1'))) { fs.writeFileSync(path.join(D, 'orig1'), ''); prazo(); }
}
console.log('TODOS_OK');
EOF
  L='sabota "prazo falso" "#!/usr/bin/env node" "1a\\// prazo-falso"
sabota "morte falsa" "#!/usr/bin/env node" "1a\\// morte-falsa"
sabota "mordida falsa" "#!/usr/bin/env node" "1a\\// mordida-falsa"' \
    awk '/^enfileira revisor /{print ENVIRON["L"]} {print}' "$w/tools/sabotar.sh" > "$t/s" && cp "$t/s" "$w/tools/sabotar.sh"
  out="$(FALSA_DIR="$t" SABOTAR_META_INTERNO=1 SABOTAR_SO='^(prazo falso|morte falsa|mordida falsa)$' bash "$w/tools/sabotar.sh" 2>&1)"; rc=$?
  for n in 'prazo falso' 'morte falsa'; do
    grep -qx "INCONCLUSIVO: $n" <<<"$out" || echo "- sabotar.sh: \"$n\" não saiu INCONCLUSIVO"
    grep -q "^mordeu: $n" <<<"$out" && echo "- sabotar.sh: \"$n\" contou como mordida"
  done
  [ "$(conta prazo)" -eq 2 ] && [ "$(conta morte)" -eq 2 ] || echo "- sabotar.sh: inconclusivas rodaram $(conta prazo)/$(conta morte) vezes (tem de ser 2: repete uma vez)"
  grep -qx 'mordeu: mordida falsa' <<<"$out" || echo "- sabotar.sh: a mordida real deixou de morder"
  [ "$(conta original)" -eq 2 ] || echo "- sabotar.sh: original rodou $(conta original) vez(es) (estoura o prazo só na 1ª: tem de ser 2)"
  grep -qE '^(ORIGINAL_QUEBRADO|INCONCLUSIVO: original)' <<<"$out" && echo "- sabotar.sh: original/controle condenado por prazo"
  grep '^RUNNER_FALHOU' <<<"$out" | sed 's/^/- sabotar.sh: /'   # ex.: a repetição (mesmo job) não montou o /var/lib privado
  { [ "$rc" -ne 0 ] && tail -n 1 <<<"$out" | grep -q '^SABOTAGENS_FALHARAM'; } || echo "- sabotar.sh: INCONCLUSIVO não reprovou a bateria (rc=$rc)"
  [ -n "${PRAZO_VERBOSO:-}" ] && sed 's/^/    | /' <<<"$out"

  # 2b) CONF3: sed sem efeito (âncora viva, sed que não casa) é pego na checagem prévia, sem rodar suíte nenhuma;
  #     SABOTAR_SO_SED=1 só confere âncora + efeito do sed e sai (SEDS_OK quando tudo tem efeito).
  L='sabota "sed morto falso" "#!/usr/bin/env node" "s#trecho que não existe no balcao.js (sed morto)#x#"' \
    awk '/^enfileira revisor /{print ENVIRON["L"]} {print}' "$w/tools/sabotar.sh" > "$t/s" && cp "$t/s" "$w/tools/sabotar.sh"
  local origs; origs="$(conta original)"
  for modo in sed bateria; do
    out="$(FALSA_DIR="$t" SABOTAR_META_INTERNO=1 SABOTAR_SO_SED="$([ "$modo" = sed ] && echo 1)" SABOTAR_SO='^(sed morto falso|mordida falsa)$' bash "$w/tools/sabotar.sh" 2>&1)"; rc=$?
    grep -qx 'SED_SEM_EFEITO: sed morto falso' <<<"$out" || echo "- sabotar.sh ($modo): sed sem efeito não acusado na checagem prévia"
    grep -q '^SED_SEM_EFEITO: mordida falsa' <<<"$out" && echo "- sabotar.sh ($modo): sed com efeito acusado"
    { [ "$rc" -ne 0 ] && [ "$(tail -n 1 <<<"$out")" = "SABOTAGENS_FALHARAM (1) — seds sem efeito, nada executado" ]; } || echo "- sabotar.sh ($modo): sed sem efeito não parou tudo antes de executar (rc=$rc): $(tail -n 1 <<<"$out")"
    grep -q '^mordeu: ' <<<"$out" && echo "- sabotar.sh ($modo): executou sabotagens com um sed sem efeito na fila"
  done
  out="$(FALSA_DIR="$t" SABOTAR_META_INTERNO=1 SABOTAR_SO_SED=1 SABOTAR_SO='^mordida falsa$' bash "$w/tools/sabotar.sh" 2>&1)"; rc=$?
  { [ "$rc" -eq 0 ] && [ "$(tail -n 1 <<<"$out")" = "SEDS_OK (2 conferidas; filtro: ^mordida falsa$)" ]; } || echo "- sabotar.sh SABOTAR_SO_SED=1 sadio: esperava rc 0 e SEDS_OK (2 conferidas) (rc=$rc): $(tail -n 1 <<<"$out")"
  grep -q '^mordeu: ' <<<"$out" && echo "- sabotar.sh SABOTAR_SO_SED=1: rodou suíte (tem de só conferir os seds)"
  [ "$(conta original)" -eq "$origs" ] || echo "- sabotar.sh: a checagem de seds rodou a suíte (original $origs → $(conta original))"
  [ -n "${PRAZO_VERBOSO:-}" ] && sed 's/^/    | /' <<<"$out"

  # 3) sabotar_comum.sh com uma bateria falsa
  printf 'module.exports = 1; // ALVO\n' > "$w/tools/falso.js"
  cat > "$w/tools/falso.test.js" <<'EOF'
const fs = require('fs'), path = require('path');
const m = fs.readFileSync(path.join(__dirname, 'falso.js'), 'utf8');
const log = q => fs.appendFileSync(path.join(process.env.FALSA_DIR, 'log'), q + '\n');
if (m.includes('MORTO')) { log('morto'); process.exit(1); }
if (m.includes('MARCA')) { log('marca'); console.log('FALHA-PRAZO spawnSync estourou 5000 ms'); console.log('FALHOU: consequência do atraso'); process.exit(1); }
if (m.includes('REAL')) { console.log('FALHOU: pegou'); process.exit(1); }
console.log('TODOS_OK');
EOF
  cat > "$w/tools/sabotar_falso.sh" <<'EOF'
source "$(dirname "$0")/sabotar_comum.sh"
inicia falso.js falso.test.js
sabota "morreu sem FALHOU" "// ALVO" "// MORTO"
sabota "prazo marcado" "// ALVO" "// MARCA"
sabota "real" "// ALVO" "// REAL"
termina
EOF
  out="$(FALSA_DIR="$t" bash "$w/tools/sabotar_falso.sh" 2>&1)"; rc=$?
  for n in 'morreu sem FALHOU' 'prazo marcado'; do
    grep -qx "INCONCLUSIVO: $n" <<<"$out" || echo "- sabotar_comum.sh: \"$n\" não saiu INCONCLUSIVO"
    grep -q "^mordeu: $n" <<<"$out" && echo "- sabotar_comum.sh: \"$n\" contou como mordida"
  done
  [ "$(conta morto)" -eq 2 ] && [ "$(conta marca)" -eq 2 ] || echo "- sabotar_comum.sh: inconclusivas rodaram $(conta morto)/$(conta marca) vezes (tem de ser 2)"
  grep -q '^mordeu: real' <<<"$out" || echo "- sabotar_comum.sh: a mordida real deixou de morder"
  [ "$rc" -ne 0 ] || echo "- sabotar_comum.sh: INCONCLUSIVO não reprovou a bateria (rc=0)"
  [ -n "${PRAZO_VERBOSO:-}" ] && sed 's/^/    | /' <<<"$out"

  # 4) sabotar_runner.sh com a suíte original quebrada no ambiente (balcao.test.js falsa que sempre falha):
  #    o runner diz que a SUÍTE quebrou (RUNNER_FALHOU com as primeiras linhas FALHA), não culpa o executor
  #    (CONTROLE_FALHOU) e não julga metas sobre um controle inválido.
  cat > "$w/tools/balcao.test.js" <<'EOF'
console.log('ok   - prova que passa');
console.log('FALHA- ambiente falso: jaula indisponível');
console.log('FALHOU (1)');
process.exit(1);
EOF
  out="$(bash "$w/tools/sabotar_runner.sh" 2>&1)"; rc=$?
  grep -q '^RUNNER_FALHOU: suíte original quebrada no ambiente' <<<"$out" || echo "- sabotar_runner.sh: suíte original quebrada não saiu RUNNER_FALHOU"
  [ "$(sed -n '/^RUNNER_FALHOU: suíte original quebrada/{n;p;q}' <<<"$out")" = '  FALHA- ambiente falso: jaula indisponível' ] || echo "- sabotar_runner.sh: RUNNER_FALHOU sem as linhas FALHA da suíte"
  grep -q '^CONTROLE_FALHOU' <<<"$out" && echo "- sabotar_runner.sh: culpou o executor (CONTROLE_FALHOU) pela suíte quebrada"
  grep -qE '^(mordeu|NAO_MORDEU): runner' <<<"$out" && echo "- sabotar_runner.sh: julgou metas com a suíte original quebrada"
  { [ "$rc" -ne 0 ] && tail -n 1 <<<"$out" | grep -q '^SABOTAGENS_FALHARAM'; } || echo "- sabotar_runner.sh: suíte quebrada não reprovou (rc=$rc): $(tail -n 1 <<<"$out")"
  [ -n "${PRAZO_VERBOSO:-}" ] && sed 's/^/    | /' <<<"$out"
  rm -rf "$t"
}

w="$(copia)" || { echo "COPIA_FALHOU"; echo PRAZO_FALHOU; exit 1; }
d="$(cenario "$w")"; rm -rf "$w"
if [ -n "$d" ]; then echo "MOTOR_ERRADO:"; printf '%s\n' "$d"; echo PRAZO_FALHOU; exit 1; fi
echo PRAZO_OK
