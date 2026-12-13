#!/bin/bash
# Trava permanente: cada sabotagem do balcão TEM de fazer o teste falhar.
# Sai 0 só se todas morderem e as âncoras existirem.
#
# Executor PARALELO (item P): as linhas `sabota*` abaixo só ENFILEIRAM; cada sabotagem roda depois numa CÓPIA
# isolada do worktree (mktemp -d + cp -a, sem o .git), com `xargs -P $(nproc)`. O worktree nunca é reescrito.
# A saída sai na ordem das linhas deste arquivo (determinística), no formato de sempre:
# "mordeu: ...", "NAO_MORDEU: ...", "INCONCLUSIVO: ...", "ANCORA_MORTA: ...", "SED_SEM_EFEITO: ...", "JSON_INVALIDO: ...", e no fim
# SABOTAGENS_OK / SABOTAGENS_FALHARAM (N). O rc é o número de falhas (≠ 0 se alguma sobreviver ou cópia falhar).
# Travas do próprio executor (falham com "RUNNER_FALHOU: ..."):
#   - cada job grava sua cópia; todas têm de ser distintas, fora do worktree, e a marca do job tem de sobreviver;
#   - controle negativo: uma sabotagem inerte (comentário) TEM de sobreviver (prova que o rc do teste é lido);
#   - todo job tem de deixar resultado, e o xargs tem de sair 0;
#   - o worktree tem de terminar byte a byte igual ao do começo.
# SABOTAR_SO='regex' roda só as sabotagens cujo nome casa (passos intermediários); a última linha vira
# SABOTAGENS_PARCIAIS_OK. No run inteiro roda também tools/sabotar_runner.sh (sabotagens do próprio executor).
# Os seds de sabotagem NÃO podem usar os comandos w, e ou r (nem os flags w/e do s///), de propósito: a checagem
# prévia roda cada sed com `sed --sandbox` sobre o arquivo REAL do worktree, e o --sandbox recusa w/e/r (escrever,
# executar e ler arquivos fora do stdout). Um sed com w/e/r sai SED_SEM_EFEITO "sed rejeitado" antes de qualquer job.
cd "$(dirname "$0")/.." || exit 2
RAIZ="$(pwd -P)"

# Arquivo-alvo de cada tipo de sabotagem (o job e a checagem prévia de âncoras usam o mesmo mapa).
arquivo_de() { # $1 = tipo → caminho relativo à RAIZ em $f; rc 1 se o tipo for desconhecido
  case "$1" in
    codigo|controle) f=tools/balcao.js ;;
    cfg) f=.claude/settings.json ;;
    doc) f=README.md ;;
    inst) f=tools/instalar.sh ;;
    verif) f=tools/verificar_revisao.js ;;
    regras) f=tools/regras_revisor.js ;;
    desp) f=tools/despacho.js ;;
    valid) f=tools/config_projeto.mjs ;;
    limp) f=tools/limpeza_teste.js ;;
    suite) f=tools/balcao.test.js ;;
    entr) f=tools/entregar.js ;;
    entrb) f=tools/balcao.js ;;
    entrbal) f=tools/entregar.js ;;
    motor) f=tools/sabotar.sh ;;
    motorc) f=tools/sabotar_comum.sh ;;
    prazoj) f=tools/prazo_teste.js ;;
    runnerq) f=tools/sabotar_runner.sh ;;
    mut) f=tools/mutacao.js ;;
    cliente) f=tools/balcao.test.js ;;
    entrt) f=tools/entregar.test.js ;;
    *) return 1 ;;
  esac
}

# ---------- um job (chamado pelo xargs: bash tools/sabotar.sh --job <dir>) ----------
if [ "${1:-}" = "--job" ]; then
  j="$2"; tipo="$(cat "$j/tipo")"; nome="$(cat "$j/nome")"; ancora="$(cat "$j/ancora")"; expr="$(cat "$j/expr")"
  fim() { printf '%s\n' "$1" > "$j/res"; printf '%s' "${2:-1}" > "$j/falhas"; exit 0; }
  # HOSTLIMPO: o job roda num namespace de montagem PRÓPRIO, com /var/lib privado (overlay sobre o do host; a camada
  # de cima é um tmpfs do job, some com ele). Uma sabotagem que faz o entregar gravar no registro padrão
  # (/var/lib/balcao-entregas) fica presa no job: nem o host nem o ORIGINAL/CONTROLE paralelos a veem (A4.1.10).
  # Vale com ou sem /var/lib/balcao-entregas na máquina. Sem isolamento o job não roda (prova: sabotar_isolamento.sh).
  if [ "${SABOTAR_JOB_ISOLADO:-}" != "$j" ]; then
    shopt -s execfail
    SABOTAR_JOB_ISOLADO="$j" exec unshare -m --propagation private -- bash "$RAIZ/tools/sabotar.sh" --job "$j"
    fim "RUNNER_FALHOU: job sem namespace de montagem (unshare -m) ($nome)"
  fi
  # JAULA-SUB: submontagens de /var/lib (a nuvem monta /var/lib/claude-uploads/<id>.disk) ficariam escondidas pelo
  # overlay mas seguiriam no mountinfo; a jaula do juiz remonta cada uma só leitura, não alcança a escondida e falha
  # fechada (97) → todo GREEN "jaula indisponível" e ORIGINAL_QUEBRADO. Neste namespace privado elas saem antes
  # (as mais fundas primeiro); se alguma sobrar, o job não roda.
  for m in $(awk '$5 ~ "^/var/lib/" {print $5}' /proc/self/mountinfo | sort -ru); do umount -l "$m" 2>/dev/null; done
  ! awk '$5 ~ "^/var/lib/" {f=1} END {exit !f}' /proc/self/mountinfo ||
    fim "RUNNER_FALHOU: submontagem de /var/lib não saiu do namespace do job ($nome)"
  mkdir "$j/varlib" && mount -t tmpfs -o mode=0700 tmpfs "$j/varlib" && mkdir "$j/varlib/up" "$j/varlib/wk" &&
    mount -t overlay overlay -o "lowerdir=/var/lib,upperdir=$j/varlib/up,workdir=$j/varlib/wk" /var/lib ||
    fim "RUNNER_FALHOU: /var/lib privado do job não montou ($nome)"
  copia="$(mktemp -d "${TMPDIR:-/tmp}/sabotar-copia-XXXXXX")" || fim "COPIA_FALHOU: $nome"
  printf '%s' "$copia" > "$j/copia"
  { cp -a "$RAIZ/." "$copia/" && rm -rf "$copia/.git"; } 2>/dev/null || fim "COPIA_FALHOU: $nome"
  marca="$(basename "$j")"; printf '%s' "$marca" > "$copia/.sabotar_job"
  cd "$copia" || fim "COPIA_FALHOU: $nome"
  confere_marca() { [ "$(cat .sabotar_job 2>/dev/null)" = "$marca" ] || fim "RUNNER_FALHOU: cópia compartilhada por outro job ($nome)"; }
  # AJ-SAB: suíte que falhou só conta como mordida com uma linha FALHA* que não seja de prazo. Com "FALHA-PRAZO"
  # (helpers de tools/prazo_teste.js), rc 124 (timeout do runner) ou sem nenhuma linha FALHA é INCONCLUSIVO.
  julga() { # $1 = rc; saída em $j/saida → passou | mordeu | inconclusivo
    if [ "$1" -eq 0 ]; then echo passou
    elif [ "$1" -eq 124 ] || grep -q '^FALHA-PRAZO' "$j/saida"; then echo inconclusivo
    elif grep -qE '^FALH(A|OU)' "$j/saida"; then echo mordeu
    else echo inconclusivo; fi
  }
  case "$tipo" in
    revisor) # bateria das unidades puras (conferida pelo $? e pela última linha)
      sr="$(bash tools/sabotar_revisor.sh 2>&1)"; src=$?; confere_marca
      out="$(printf '%s\n' "$sr" | grep -v '^mordeu')"
      if [ "$src" -ne 0 ] || [ "$(printf '%s\n' "$sr" | tail -n 1)" != "SABOTAGENS_OK" ]; then
        fim "$out"$'\n'"SABOTAR_REVISOR_FALHOU (rc=$src)"; fi
      fim "$out" 0 ;;
    original)
      node tools/balcao.test.js > "$j/saida" 2>&1; rc=$?; confere_marca
      case "$(julga "$rc")" in
        passou) fim "" 0 ;;
        inconclusivo) fim "INCONCLUSIVO: $nome" ;;
      esac
      # Sem a causa, um ORIGINAL_QUEBRADO não é diagnosticável: leva as provas que falharam (linhas FALHA e
      # AJEF 2a) E as últimas linhas da saída (que mostram a causa quando a suíte morre antes de imprimir FALHA).
      diag="$(grep -aE '^FALHA|AJEF 2a' "$j/saida" | cut -c1-400)"
      ult="$(tail -n 5 "$j/saida" | cut -c1-400)"
      fim "ORIGINAL_QUEBRADO (rc=$rc)"$'\n'"$diag"$'\n'"-- últimas linhas:"$'\n'"$ult" ;;
  esac
  arquivo_de "$tipo" || fim "RUNNER_FALHOU: tipo desconhecido '$tipo' ($nome)"
  cp "$f" .sabotar_orig
  grep -qF -- "$ancora" "$f" || fim "ANCORA_MORTA: $nome"
  sed -i "$expr" "$f"
  cmp -s .sabotar_orig "$f" && fim "SED_SEM_EFEITO: $nome"
  # A cópia sabotada do settings tem de continuar JSON válido: a mordida tem de vir da regra, não de um parse quebrado.
  if [ "$tipo" = cfg ] && ! node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' "$f" 2>/dev/null; then
    fim "JSON_INVALIDO: $nome"; fi
  if [ "$tipo" = cfg ]; then BALCAO_TESTE_SETTINGS="$copia/$f" node tools/balcao.test.js > "$j/saida" 2>&1
  # despacho.js: a unidade dele primeiro (rápida); se ela não pegar, o balcão inteiro (que usa o módulo).
  elif [ "$tipo" = desp ]; then node tools/despacho.test.js > "$j/saida" 2>&1 && node tools/balcao.test.js >> "$j/saida" 2>&1
  # A3.7: limpeza dos órfãos de /srv e o uso dela pela suíte: a unidade é quem julga.
  elif [ "$tipo" = limp ] || [ "$tipo" = suite ]; then node tools/limpeza_teste.test.js > "$j/saida" 2>&1
  # A4.1: barreira entregar (tools/entregar.js e a cola dela no balcao.js): a suíte dela é quem julga.
  elif [ "$tipo" = entr ] || [ "$tipo" = entrb ] || [ "$tipo" = entrt ]; then node tools/entregar.test.js > "$j/saida" 2>&1
  # A4.1.11: o controle positivo (RED/GREEN reais pelo balcão de teste → --entregar) mora na suíte do balcão.
  elif [ "$tipo" = entrbal ]; then node tools/balcao.test.js > "$j/saida" 2>&1
  # AJ-SAB: o próprio motor (julgamento de prazo) e a marca dos helpers; quem julga é tools/sabotar_prazo.sh.
  # rc 0 = a sabotagem sobreviveu; rc ≠ 0 = o teste do motor pegou (ganha uma linha FALHA para o julga ler).
  elif [ "$tipo" = motor ] || [ "$tipo" = motorc ] || [ "$tipo" = prazoj ] || [ "$tipo" = runnerq ]; then
    bash tools/sabotar_prazo.sh > "$j/saida" 2>&1; prc=$?
    [ "$prc" -eq 0 ] || echo "FALHA: sabotar_prazo.sh reprovou o motor (rc=$prc)" >> "$j/saida"; (exit "$prc")
  else node tools/balcao.test.js > "$j/saida" 2>&1; fi
  rc=$?; confere_marca; v="$(julga "$rc")"
  [ "$v" = inconclusivo ] && fim "INCONCLUSIVO: $nome"
  if [ "$tipo" = controle ]; then
    diag="$(grep -a '^FALHA' "$j/saida" | cut -c1-400)"; [ -n "$diag" ] && diag="$diag"$'\n'
    [ "$v" = passou ] && fim "" 0 || fim "${diag}RUNNER_FALHOU: controle negativo (sabotagem inerte) mordeu — o executor não lê o rc do teste"
  fi
  # Mordida com as provas que a pegaram (indentadas: não contam como linha "mordeu"), para auditar que não foi prazo.
  pegou="$(grep -a '^FALHA' "$j/saida" | cut -c1-200 | sed 's/^/    /')"
  [ "$v" = mordeu ] && fim "mordeu: $nome${pegou:+$'\n'$pegou}" 0 || fim "NAO_MORDEU: $nome"
fi

# ---------- fila ----------
FILA="$(mktemp -d)"; n=0
enfileira() { # tipo, nome, ancora, sed
  if [ -n "${SABOTAR_SO:-}" ] && [ "$1" != original ] && [ "$1" != controle ] && ! printf '%s' "$2" | grep -qE -- "$SABOTAR_SO"; then return; fi
  n=$((n+1)); local d; d="$(printf '%s/%04d' "$FILA" "$n")"; mkdir "$d"
  printf '%s' "$1" > "$d/tipo"; printf '%s' "$2" > "$d/nome"; printf '%s' "$3" > "$d/ancora"; printf '%s' "$4" > "$d/expr"
}
sabota() { enfileira codigo "$@"; }
sabota_cfg() { enfileira cfg "$@"; }   # settings: sempre na CÓPIA, lida pelo teste via BALCAO_TESTE_SETTINGS
sabota_doc() { enfileira doc "$@"; }
sabota_inst() { enfileira inst "$@"; }
sabota_verif() { enfileira verif "$@"; }
sabota_valid() { enfileira valid "$@"; }
sabota_limp() { enfileira limp "$@"; }   # A3.7: tools/limpeza_teste.js; mordida = limpeza_teste.test.js falha
sabota_suite() { enfileira suite "$@"; }   # A3.7: uso da limpeza em balcao.test.js; mordida = limpeza_teste.test.js falha   # A3.1: o validador da SP (o teste confere o sha256)
sabota_desp() { enfileira desp "$@"; }   # tools/despacho.js (A2); mordida = despacho.test.js OU balcao.test.js falha
sabota_entr() { enfileira entr "$@"; }   # A4.1: tools/entregar.js; mordida = entregar.test.js falha
sabota_entrb() { enfileira entrb "$@"; }   # (ver abaixo)
sabota_entrbal() { enfileira entrbal "$@"; }   # A4.1.11: tools/entregar.js julgado pelo controle positivo de balcao.test.js   # A4.1: a cola do --entregar no balcao.js; mordida = entregar.test.js falha
sabota_cliente() { enfileira cliente "$@"; }   # cliente MCP da suíte (tools/balcao.test.js), julgado pela própria suíte
sabota_entrt() { enfileira entrt "$@"; }   # HIGIENE-GIT: helpers git de tools/entregar.test.js, julgados pela própria suíte
sabota_regras() { enfileira regras "$@"; }   # regras do revisor, julgadas pela suíte do balcão
sabota_motor() { enfileira motor "$@"; }   # AJ-SAB: tools/sabotar.sh; mordida = sabotar_prazo.sh falha
sabota_motorc() { enfileira motorc "$@"; }   # AJ-SAB: tools/sabotar_comum.sh; idem
sabota_prazoj() { enfileira prazoj "$@"; }   # AJ-SAB: tools/prazo_teste.js; idem
sabota_runnerq() { enfileira runnerq "$@"; }   # CONF3: tools/sabotar_runner.sh; mordida = sabotar_prazo.sh falha (suíte falsa)
sabota_mut() { enfileira mut "$@"; }   # AJ5: tools/mutacao.js; mordida = balcao.test.js falha

sabota "roda como root (sem usuario sem poder)" "'-u', USUARIO, '--', BIN.bash, '-c', comando]" "s#'-u', USUARIO, '--', BIN.bash, '-c', comando\]#'-u', 'root', '--', BIN.bash, '-c', comando]#"
sabota "item 7: visível sem runuser (GREEN grava prompt/regras do revisor)" "'--kill-child', '--', BIN.runuser, '-u', USUARIO, '--', BIN.bash, '-c', comando]" "s#'--kill-child', '--', BIN.runuser, '-u', USUARIO, '--', BIN.bash, '-c', comando\]#'--kill-child', '--', BIN.bash, '-c', comando]#"
sabota "RED aceita qualquer falha" "r.codigo !== 0 && /AssertionError|ERR_ASSERTION/.test(r.saida)" "s#r.codigo !== 0 \&\& /AssertionError|ERR_ASSERTION/.test(r.saida)#r.codigo !== 0#"
sabota "GREEN aceita sem passar" "if (r.codigo !== 0 || hashDepois !== pend.hash) {" "s#if (r.codigo !== 0 || hashDepois !== pend.hash) {#if (hashDepois !== pend.hash) {#"
sabota "sem bloqueio de RED pendente" "if (pend) return recusa('já existe um RED pendente" "s#if (pend) return recusa('já existe um RED pendente#if (false) return recusa('já existe um RED pendente#"
sabota "GREEN sem RED: guarda removida" "if (!pend) return recusa('não há RED pendente" "s#if (!pend) return recusa('não há RED pendente#if (false) return recusa('não há RED pendente#"
sabota "GREEN aceita gravar fora de src/" "const alvo = codigoSeguro(item && item.arquivo);" "s#const alvo = codigoSeguro(item \&\& item.arquivo);#const alvo = (item \&\& item.arquivo);#"
sabota "git sem safe.directory (dubious ownership)" "GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: raiz()" "s#GIT_CONFIG_COUNT: '1'#GIT_CONFIG_COUNT: '0'#"
sabota "RED de módulo novo em src/ ignorado" "const moduloNovo = r.codigo !== 0 && faltaModuloEmSrc(r.saida);" "s#const moduloNovo = r.codigo !== 0 \&\& faltaModuloEmSrc(r.saida);#const moduloNovo = false;#"
sabota "RED aceita qualquer MODULE_NOT_FOUND (pacote npm)" "if (!/code: 'MODULE_NOT_FOUND'/.test(saida)) return false;" "s#if (!/code: 'MODULE_NOT_FOUND'/.test(saida)) return false;#if (/code: 'MODULE_NOT_FOUND'/.test(saida)) return true;#"
sabota "RED aceita módulo ausente fora de src/" "return dentroDoCodigo(alvo) && (ext === '' || ext === '.js');" "s#return dentroDoCodigo(alvo) \&\& (ext === '' || ext === '.js');#return true \&\& (ext === '' || ext === '.js');#"
sabota "GREEN ignora os testes ocultos" "const falhas = (await juizes).filter(r => !r.passou);" "s#const falhas = (await juizes).filter(r => !r.passou);#const falhas = (await juizes).filter(r => false);#"
sabota "oculto roda como root (não como juiz)" "BIN.setpriv, '--reuid', String(uid), '--regid', String(grupoJuiz())," "s#BIN.setpriv, '--reuid', String(uid), '--regid', String(grupoJuiz()),#BIN.setpriv, '--reuid', 'root', '--regid', 'root',#"
sabota "juiz sem jaula (pode gravar o oculto em /tmp)" "naJaulaAssincrona([...(mutante ? mutante.prefixo : []), ...JAULA_JUIZ, ...comoJuiz(LIMITES_JUIZ), NODE, harness]" "s#naJaulaAssincrona(\[...(mutante ? mutante.prefixo : \[\]), ...JAULA_JUIZ, ...comoJuiz(LIMITES_JUIZ), NODE, harness\]#executarAssincrono(BIN.setpriv, [...comoJuiz(LIMITES_JUIZ).slice(1), NODE, harness]#"
sabota "recusa vaza o conteúdo do oculto" "mas falhou nas verificações ocultas.');" "s#mas falhou nas verificações ocultas.');#mas falhou nas verificações ocultas.' + ocultos.map(o => fs.readFileSync(o, 'utf8')).join(''));#"
sabota "recusa volta a dizer quantas falharam" "mas falhou nas verificações ocultas.');" "s#mas falhou nas verificações ocultas.');#mas falhou em ' + falhas + ' de ' + ocultos.length + ' verificações ocultas.');#"
sabota "pasta de ocultos não é fechada (0700)" "try { fs.chownSync(OCULTOS, 0, 0); fs.chmodSync(OCULTOS, 0o700); }" "s#try { fs.chownSync(OCULTOS, 0, 0); fs.chmodSync(OCULTOS, 0o700); }#try { }#"
sabota "GREEN sem oculto não avisa" "' ocultos=' + ocultos.length + '/' + ocultos.length : ' (sem teste oculto)';" "s#' ocultos=' + ocultos.length + '/' + ocultos.length : ' (sem teste oculto)';#' ocultos=' + ocultos.length + '/' + ocultos.length : '';#"
sabota "esperados vão para o processo do agente" "input: JSON.stringify({ nonce, caminho: path.join(raiz(), o.modulo), exportacao: o.exportacao, casos: o.args })" "s#casos: o.args })#casos: o.args, esperados: o.esperados })#"
sabota "item 9: esperados vão para o env do filho" "const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8' };" "s#const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8' };#const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8', BALCAO_ESPERADOS: JSON.stringify(o.esperados) };#"
sabota "item 9: esperados vão no argv do filho" "...comoJuiz(LIMITES_JUIZ), NODE, harness]," "s#...comoJuiz(LIMITES_JUIZ), NODE, harness\],#...comoJuiz(LIMITES_JUIZ), NODE, harness, JSON.stringify(o.esperados)],#"
sabota "pai ignora o nonce (aceita linha forjada)" ".filter(m => m && m[1] === nonce);" "s#.filter(m => m \&\& m\[1\] === nonce);#.filter(m => m);#"
sabota "pai não compara os valores" "try { assert.deepStrictEqual(JSON.parse(s.j), esp); return true; }" "s#try { assert.deepStrictEqual(JSON.parse(s.j), esp); return true; }#try { return true; }#"
sabota "pai ignora o typeof (NaN passa por null)" "if (!s || s.t !== typeof esp || typeof s.j !== 'string') return false;" "s#if (!s || s.t !== typeof esp || typeof s.j !== 'string') return false;#if (!s || typeof s.j !== 'string') return false;#"
sabota "oculto no formato antigo (código) é ignorado" "return nomes.filter(n => n.startsWith(prefixo) && fs.lstatSync" "s#return nomes.filter(n => n.startsWith(prefixo) \&\& fs.lstatSync#return nomes.filter(n => n.startsWith(prefixo) \&\& n.endsWith('.json') \&\& fs.lstatSync#"
sabota "F2: ocultos só pelo nome do teste (não pelo módulo)" "...ocultosDosModulos(alvos.map(a => a.alvo))" "s#, ...ocultosDosModulos(alvos.map(a => a.alvo))##"
sabota "F3: BALCAO_PROJETO de volta no env do juiz" "LANG: 'C.UTF-8' };" "s#LANG: 'C.UTF-8' };#LANG: 'C.UTF-8', BALCAO_PROJETO: RAIZ };#"
sabota "F3: sh da jaula vaza PWD para o juiz" "  BIN.env + ' -u PWD \"\$@\"\\n';" "s#^  BIN.env + ' -u PWD #  '#"
# AJ6: limites de recurso do juiz (prlimit sob um uid por rodada). Cada limite morde sozinho; a detecção
# (128+sinal) também; e o uid fixo `juiz` de volta morde pelo teste do vizinho (80 processos de juiz).
sabota "AJ6: juiz sem prlimit" "...comoJuiz(LIMITES_JUIZ), " "s#...comoJuiz(LIMITES_JUIZ), #...comoJuiz(), #"
sabota "AJ6: sem limite de memória (AS)" "'--as=' + 2 * 1024 ** 3, " "s#'--as=' + 2 \* 1024 \*\* 3, ##"
sabota "AJ6: juiz sem nproc (fork-bomb livre)" "BIN.prlimit, '--nproc=' + MAX_PIDS, " "s#BIN.prlimit, '--nproc=' + MAX_PIDS, #BIN.prlimit, #"
sabota "AJ6: uid fixo do juiz em vez de um por rodada (NPROC soma rodadas)" "=> juizComo(uidDaRodada(), limites);" "s#=> juizComo(uidDaRodada(), limites);#=> juizComo(JUIZ, limites);#"
# AJ6-SC2: o uid tem de ser único, de ninguém, fora de root e com o grupo juiz; sem cgroup obrigatório; e a faixa
# grande conferida contra os processos visíveis (a caixa não tem user namespace; o RLIMIT_NPROC é do kernel inteiro).
sabota "AJ6-SC2: uid do juiz é o de um utilizador existente (balcao)" "=> juizComo(uidDaRodada(), limites);" "s#=> juizComo(uidDaRodada(), limites);#=> juizComo(USUARIO, limites);#"
sabota "AJ6-SC2: uid do juiz é root (grupo juiz mantido)" "=> juizComo(uidDaRodada(), limites);" "s#=> juizComo(uidDaRodada(), limites);#=> juizComo('0', limites);#"
sabota "AJ6-SC2: regid do juiz trocado para root" "'--regid', String(grupoJuiz())," "s#'--regid', String(grupoJuiz()),#'--regid', '0',#"
sabota "AJ6-SC2: cgroup de volta obrigatório (sonda falha sem /sys/fs/cgroup/pids)" "  try { juiz = comoJuiz(); } catch (e) { return false; }" "s#  try { juiz = comoJuiz(); } catch (e) { return false; }#  if (!fs.existsSync('/sys/fs/cgroup/pids')) return false; try { juiz = comoJuiz(); } catch (e) { return false; }#"
sabota "AJ6-SC2: faixa antiga do uid (0x40000000 + random(2^30-1))" "UID_JUIZ_BASE = 3000000000, UID_JUIZ_FAIXA = 2 ** 30;" "s#UID_JUIZ_BASE = 3000000000, UID_JUIZ_FAIXA = 2 \*\* 30;#UID_JUIZ_BASE = 0x40000000, UID_JUIZ_FAIXA = 0x3fffffff;#"
sabota "AJ6-SC2: uid sorteado usado sem conferir processos visíveis" "    if (!uidEmUso(uid)) return uid;" "s#    if (!uidEmUso(uid)) return uid;#    return uid;#"
sabota "AJ6-SC2: uid ocupado não leva a novo sorteio (1 tentativa só)" "  for (let i = 0; i < 5; i++) {" "s#  for (let i = 0; i < 5; i++) {#  for (let i = 0; i < 1; i++) {#"
sabota "AJ6-SC2: 5 sorteios ocupados não falham fechado (usa um uid qualquer)" "  throw new Error('nenhum uid livre para o juiz em 5 sorteios');" "s#  throw new Error('nenhum uid livre para o juiz em 5 sorteios');#  return UID_JUIZ_BASE + crypto.randomInt(UID_JUIZ_FAIXA);#"
sabota "AJ6: jaula sem pdeathsig (juiz órfão se o servidor morre)" "[BIN.setpriv, ['--pdeathsig', 'KILL', '--', BIN.unshare, ...args]]" "s#\[BIN.setpriv, \['--pdeathsig', 'KILL', '--', BIN.unshare, ...args\]\]#[BIN.unshare, args]#"
sabota "AJ6: visível sem pdeathsig (teste órfão se o servidor morre)" "executarAssincrono(BIN.setpriv, ['--pdeathsig', 'KILL', '--', BIN.unshare, '--net', " "s#executarAssincrono(BIN.setpriv, \\['--pdeathsig', 'KILL', '--', BIN.unshare, '--net', #executarAssincrono(BIN.unshare, ['--net', #"
sabota "AJ6: visível sem namespace de pid (runuser morre, teste fica)" "BIN.unshare, '--net', '--pid', '--fork', '--kill-child', '--', BIN.runuser" "s#BIN.unshare, '--net', '--pid', '--fork', '--kill-child', '--', BIN.runuser#BIN.unshare, '--net', '--', BIN.runuser#"
sabota "AJ6: sem limite de CPU" "'--cpu=10', " "s#'--cpu=10', ##"
sabota "AJ6: exec de volta no sh da jaula (SIGKILL da CPU vira código 1)" "  BIN.env + ' -u PWD \"\$@\"\\n';" "s#^  BIN.env + ' -u PWD #  'exec ' + BIN.env + ' -u PWD #"
sabota "AJ6: morte por sinal não marca limite" "  if (r.status > 128) return { passou: false, limiteEstourado: true };" "s#^  if (r.status > 128) return { passou: false, limiteEstourado: true };##"
sabota "AJ6P: limite numa flag global (vaza para o GREEN seguinte)" "  if (r.status > 128) return { passou: false, limiteEstourado: true };" "s#^  if (r.status > 128) return { passou: false, limiteEstourado: true };#  if (r.status > 128) { rodarOculto.estourou = true; return { passou: false, limiteEstourado: true }; }#; s#if (falhas.some(r => r.limiteEstourado)) return#if (falhas.length \&\& rodarOculto.estourou) return#"
sabota "AJ6P: frase do limite só se TODOS os que falharam estouraram" "if (falhas.some(r => r.limiteEstourado)) return" "s#if (falhas.some(r => r.limiteEstourado)) return#if (falhas.length \&\& falhas.every(r => r.limiteEstourado)) return#"
# AJ6C: os mesmos limites nas provas congeladas da SP (rodarCongelada). Cada um morde sozinho em provaLimitesCongelada.
sabota "AJ6C: congeladas sem os limites do prlimit (só o --nproc)" "...juizComo(uid, LIMITES_CONGELADA)," "s#...juizComo(uid, LIMITES_CONGELADA),#...juizComo(uid),#"
sabota "AJ6C: congeladas sem limite de memória (AS)" "const LIMITES_CONGELADA = LIMITES_JUIZ.filter(l => !l.startsWith('--fsize='));" "s#!l.startsWith('--fsize=')#!l.startsWith('--fsize=') \&\& !l.startsWith('--as=')#"
sabota "AJ6C: congeladas sem limite de CPU" "const LIMITES_CONGELADA = LIMITES_JUIZ.filter(l => !l.startsWith('--fsize='));" "s#!l.startsWith('--fsize=')#!l.startsWith('--fsize=') \&\& !l.startsWith('--cpu=')#"
sabota "AJ6C: congeladas sem RLIMIT_NPROC (fork-bomb livre)" "...juizComo(uid, LIMITES_CONGELADA)," "s#...juizComo(uid, LIMITES_CONGELADA),#BIN.setpriv, '--reuid', String(uid), '--regid', String(grupoJuiz()), '--clear-groups', '--no-new-privs', '--', BIN.prlimit, ...LIMITES_CONGELADA, '--',#"
sabota "AJ6C: exec de volta no sh da jaula congelada (órfãos se o servidor morre)" "const JAULA_CONGELADA_SH = b => JAULA_BASE +" "/^const JAULA_CONGELADA_SH/,/-u PWD/ s#^  BIN.env + ' -u PWD #  'exec ' + BIN.env + ' -u PWD #"
sabota "AJ6C: prova congelada morta por sinal não marca limite" "    if (/^RECUSA: prova_falhou:" "/^    if (\/^RECUSA: prova_falhou:/d"
sabota "AJ6C: limite da congelada não chega à decisão (vira motivo comum)" "return [{ passou: c.ok, limiteEstourado: !!c.limiteEstourado }];" "s#limiteEstourado: !!c.limiteEstourado }#limiteEstourado: false }#"
sabota "AJ6C: limite da congelada recusado com o motivo da prova" "if (falhas.length && congeladas && !congeladas.limiteEstourado) return falhouTeste(" "s#if (falhas.length \&\& congeladas \&\& !congeladas.limiteEstourado) return falhouTeste(#if (falhas.length \&\& congeladas) return falhouTeste(#"
sabota "F3: harness por node -e (globais/execArgv visíveis)" "NODE, harness]" "s#NODE, harness\]#NODE, '-e', fs.readFileSync(JUIZ_JS, 'utf8')]#"
sabota "item 1: juiz volta ao PATH fixo /opt/node22/bin + node sem caminho" "...comoJuiz(LIMITES_JUIZ), NODE, harness]" "s#const PATH_LIMPO = .*#const PATH_LIMPO = '/opt/node22/bin:/usr/local/bin:/usr/bin:/bin';#; s#...comoJuiz(LIMITES_JUIZ), NODE, harness\]#...comoJuiz(LIMITES_JUIZ), 'node', harness]#"
sabota "item 1: teste visível volta ao PATH fixo /opt/node22/bin + node sem caminho" "const comandoTeste = arquivo => [NODE, ...cfgPastas().opcoes, arquivo].map(aspas).join(' ');" "s#const PATH_LIMPO = .*#const PATH_LIMPO = '/opt/node22/bin:/usr/local/bin:/usr/bin:/bin';#; s#const comandoTeste = arquivo => \[NODE, #const comandoTeste = arquivo => ['node', #"
sabota "F4: sem limite (4ª tentativa executa)" "if (pend.esgotado) return recusa('ESGOTADO: limite de tentativas" "s#if (pend.esgotado) return recusa('ESGOTADO: limite de tentativas#if (false) return recusa('ESGOTADO: limite de tentativas#"
sabota "F4: limite de 4 em vez de 3" "const LIMITE_TENTATIVAS = 3;" "s#const LIMITE_TENTATIVAS = 3;#const LIMITE_TENTATIVAS = 4;#"
sabota "F4: recusa (visível ou ocultos) não conta tentativa" "const falhou = texto => { registrarTentativa(pend, 'codigo'); contada = true;" "s#const falhou = texto => { registrarTentativa(pend, 'codigo'); contada = true;#const falhou = texto => { contada = true;#"
sabota "item 5: exceção no GREEN não conta tentativa" "if (!contada && !semContar) registrarTentativa(pend, 'codigo');" "s#if (!contada \&\& !semContar) registrarTentativa(pend, 'codigo');#if (!contada \&\& !semContar) {}#"
sabota "item 5: GREEN não aceito não restaura src/ (finally)" "if (!aceito) {" "/if (!aceito) {/,/if (!contada)/{/restaurarSrcTests();/d}"
sabota "item 5: chamada não confere src/ e tests/ sujos" "async () => { garantirLimpo(); return f.fn(args, ctx); }" "s#async () => { garantirLimpo(); return f.fn(args, ctx); }#async () => { return f.fn(args, ctx); }#"
sabota "item 5: restauração sem git clean (sobra arquivo novo)" "git('clean', '-fdq', '--', ...pastasGravaveis());" "/git('clean', '-fdq', '--', ...pastasGravaveis());/d"
sabota "item 5: restauração sem reset do índice" "git('reset', '-q', '--', ...pastasGravaveis());" "/git('reset', '-q', '--', ...pastasGravaveis());/d"
sabota "item 5: restauração sem checkout do HEAD" "if (presentes.length) git('checkout'" "s#if (presentes.length) git('checkout'#if (false) git('checkout'#"
sabota "revisor (h): RED ESGOTADO libera RED novo (como no F4 antigo)" "if (pend && pend.esgotado) return recusa('ESGOTADO: o RED pendente" "s#if (pend \&\& pend.esgotado) return recusa('ESGOTADO: o RED pendente#if (false) return recusa('ESGOTADO: o RED pendente#;s#if (pend) return recusa('já existe um RED pendente#if (pend \&\& !pend.esgotado) return recusa('já existe um RED pendente#"
sabota "revisor (h): contador desligado" "  atual[tipo]++;" "s#  atual\[tipo\]++;#  atual[tipo] += 0;#"
sabota "revisor (h): indisponível gasta tentativa de código" "registrarTentativa(pend, 'indisponivel');" "s#registrarTentativa(pend, 'indisponivel');#registrarTentativa(pend, 'codigo');#"
sabota "revisor (h): sem teto de indisponível" "c.indisponivel >= LIMITE_INDISPONIVEL" "s#c.indisponivel >= LIMITE_INDISPONIVEL#false#"
sabota "revisor (h): commit TENTATIVA legado não esgota" "const esgotado = legado > 0 ||" "s#const esgotado = legado > 0 ||#const esgotado = false ||#"
sabota "revisor (h): contador ilegível vira zero" "n(c.codigo) && n(c.indisponivel)) return" "/n(c.codigo) \&\& n(c.indisponivel)) return/{n;n;s#return null;#return { codigo: 0, indisponivel: 0 };#}"
sabota "revisor (h): pastas do contador 0755" "fs.chmodSync(d, 0o700); }" "s#fs.chmodSync(d, 0o700); }#fs.chmodSync(d, 0o755); }#"
sabota "F5: recusa do RED devolve a saída do teste" "    return recusa(motivo);" "s#^    return recusa(motivo);#    return recusa(motivo + ' ' + corta(r.saida));#"
sabota "item 1: consultar com rede (sem unshare --net)" "BIN.unshare, '--net', '--pid', " "s#BIN.unshare, '--net', '--pid', #BIN.unshare, '--pid', #"
sabota "item 2: RAIZ pelo cwd" "const RAIZ = path.resolve(__dirname, '..');" "s#const RAIZ = path.resolve(__dirname, '..');#const RAIZ = process.cwd();#"
sabota "item 2: RAIZ pelo env BALCAO_REPO" "const RAIZ = path.resolve(__dirname, '..');" "s#const RAIZ = path.resolve(__dirname, '..');#const RAIZ = process.env.BALCAO_REPO || path.resolve(__dirname, '..');#"
sabota "item 3: git do balcão roda hooks" "'-c', 'core.hooksPath=/dev/null', " "s#'-c', 'core.hooksPath=/dev/null', ##"
sabota "item 4: binário sem conferir dono root" "if (st.uid !== 0) return" "s#if (st.uid !== 0) return#if (false) return#"
sabota "item 4: binário sem conferir escrita de grupo" "if ((st.mode & 0o022) &&" "s#if ((st.mode \& 0o022) \&\&#if ((st.mode \& 0o002) \&\&#"
sabota "item 4: sticky tolerado também em arquivo" "!(ehPasta && (st.mode & 0o1000))" "s#!(ehPasta \&\& (st.mode \& 0o1000))#!(st.mode \& 0o1000 || st.mode \& 0o002)#"
sabota "item 4: não confere as pastas acima do binário" "for (const d of pastas) { const md" "s#for (const d of pastas) { const md#for (const d of []) { const md#"
sabota "item 4: binário inseguro só avisa e sobe" "if (motivo) throw new Error(achado + ': ' + motivo);" "s#if (motivo) throw new Error(achado + ': ' + motivo);#if (motivo) process.stderr.write('RECUSADO: binário inseguro: ' + achado + ': ' + motivo + '\\\\n');#"
sabota "item 4: git pelo PATH herdado" "execFileSync(BIN.git, ['-C', raiz()," "s#execFileSync(BIN.git, \['-C', raiz(),#execFileSync('git', ['-C', raiz(),#"
sabota "item 4: consultar com unshare fixo (fora do resolvido na subida)" "'--', BIN.unshare, '--net', " "s#'--', BIN.unshare, '--net', #'--', '/usr/bin/unshare', '--net', #"
sabota "item 4: só procura nas pastas de sistema (ignora a pasta do node)" "const PASTAS_BIN = [...new Set([path.dirname(NODE), " "s#const PASTAS_BIN = \[...new Set(\[path.dirname(NODE), #const PASTAS_BIN = [...new Set([#"
sabota "item 3: git do balcão roda fsmonitor" ", '-c', 'core.fsmonitor=false']" "s#, '-c', 'core.fsmonitor=false'\]#]#"
sabota "item 8: oculto inválido não é checado antes do GREEN" "if (haOcultoInvalido()) return recusa(" "s#if (haOcultoInvalido()) return recusa(#if (false) return recusa(#"
sabota "item 8: recusa por gabarito inválido conta tentativa" "if (haOcultoInvalido()) return recusa(" "s#if (haOcultoInvalido()) return recusa(#if (haOcultoInvalido() \&\& registrarTentativa(pend, 'codigo') !== 7) return recusa(#"
sabota "item 8: recusa por gabarito inválido nomeia o arquivo" "!lerOculto(abs)) invalido = true;" "s#!lerOculto(abs)) invalido = true;#!lerOculto(abs)) invalido = abs;#;s#return recusa('gabarito oculto inválido; avise o administrador. (Tentativa não contada.)')#return recusa('gabarito oculto inválido; avise o administrador. ' + haOcultoInvalido())#"
sabota "item 8: checagem de oculto inválido não desce em subpastas" "function haOcultoInvalido() {" "/^function haOcultoInvalido/,/^}/s#if (st.isDirectory()) varre(abs);#if (false) varre(abs);#"
sabota "item 8: BALCAO_OCULTOS vale sem a marca de modo de teste" "(modoTeste() && process.env.BALCAO_OCULTOS)" "s#(modoTeste() \&\& process.env.BALCAO_OCULTOS)#process.env.BALCAO_OCULTOS#"
sabota "item 8: marca de modo de teste sem conferir dono root" "st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0" "s#st.isFile() \&\& st.uid === 0 \&\&#st.isFile() \&\&#"
sabota "item 8: marca de modo de teste gravável por outros aceita" "st.uid === 0 && (st.mode & 0o022) === 0" "s#st.uid === 0 \&\& (st.mode \& 0o022) === 0#st.uid === 0#"
sabota "item 8: marca de modo de teste por link simbólico aceita" "fs.lstatSync(path.join(__dirname, 'balcao.modo-teste.json'))" "s#fs.lstatSync(path.join(__dirname, 'balcao.modo-teste.json'))#fs.statSync(path.join(__dirname, 'balcao.modo-teste.json'))#"
sabota "item 9: sem sonda da jaula (pane vira código errado)" "if (ocultos.length && !(await sondaJaula())) return recusa(" "s#if (ocultos.length \&\& !(await sondaJaula())) return recusa(#if (false) return recusa(#"
sabota "item 9: pane da sonda conta tentativa" "if (ocultos.length && !(await sondaJaula())) return recusa(" "s#if (ocultos.length \&\& !(await sondaJaula())) return recusa(#if (ocultos.length \&\& !(await sondaJaula())) return registrarTentativa(pend, 'codigo'), recusa(#"
sabota "item 9: jaula quebrada injetável sem a marca de modo de teste" "const quebrada = modoTeste() && fs.existsSync(" "s#const quebrada = modoTeste() \&\& fs.existsSync(#const quebrada = fs.existsSync(#"
sabota "item 9: exit 97 do código do agente vira pane (oráculo, tentativas infinitas)" "if (r.status > 128) return { passou: false, limiteEstourado: true };" "s#if (r.status > 128) return { passou: false, limiteEstourado: true };#if (r.status === 97) return { passou: false, limiteEstourado: false, pane: true }; if (r.status > 128) return { passou: false, limiteEstourado: true };#;s#const falhas = (await juizes).filter(r => !r.passou);#const falhas = (await juizes).filter(r => !r.passou); if (falhas.some(r => r.pane)) { contada = true; return recusa('erro interno — jaula indisponível; avise o administrador. (Tentativa não contada.)'); }#"
# Posto revisor, passo 1 (desenho §1): a entrada de produção usa SEMPRE o revisorReal (T10).
sabota "revisor (e): env BALCAO_REVISOR=falso troca o revisor na produção" "criarBalcao({ revisor: revisorReal }).iniciar();" "s#criarBalcao({ revisor: revisorReal }).iniciar();#criarBalcao({ revisor: process.env.BALCAO_REVISOR === 'falso' ? () => ({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use', structured_output: { aprovado: true, motivos: [] } }) : revisorReal }).iniciar();#"
sabota "revisor: revisorReal aprova em vez de chamar o CLI" "const revisorReal = criarRevisorCli(executarAssincrono, null," "s#^const revisorReal = criarRevisorCli(executarAssincrono, null,#const revisorReal = (() => async () => ({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use', structured_output: { aprovado: true, motivos: [] } }))(null,#"
sabota "revisor (4): regras desligadas no GREEN" "const v = SEM_REGRAS ? { ok: true } :" "s#const v = SEM_REGRAS ? { ok: true } :#const v = true ? { ok: true } :#"
sabota "revisor (4): produção aceita semRegras sempre" "  SEM_REGRAS = semRegras === true;" "s#  SEM_REGRAS = semRegras === true;#  SEM_REGRAS = true;#"
sabota "revisor (4): recusa por regra não conta tentativa" "return falhou('regra ' + regras.join" "s#return falhou('regra ' + regras.join#contada = true; return recusa('regra ' + regras.join#"
sabota "revisor (4): violação de regra ignorada (segue ao teste e ao revisor)" "    if (!v.ok) {" "s#    if (!v.ok) {#    if (!v.ok \&\& false) {#"
sabota "revisor (4): spec do humano ignorada" "  return { spec, teste: ler(path.join(raiz(), pend.teste)), permissoes, codigo: cfgPastas().codigo };" "s#  return { spec, teste:#  return { spec: '', teste:#"
sabota "revisor (4): permissoes.json ignorado" "  return { spec, teste: ler(path.join(raiz(), pend.teste)), permissoes, codigo: cfgPastas().codigo };" "s#, permissoes, codigo:#, permissoes: {}, codigo:#"
sabota "revisor (4): permissoes.json visto como gabarito inválido" "abs !== PERMISSOES() && !lerOculto(abs)" "s#abs !== PERMISSOES() \&\& !lerOculto(abs)#!lerOculto(abs)#"
sabota "revisor (7a): chamada ao revisor removida (aprova fixo)" "resposta = await REVISOR(pedido, { tempoMs: TEMPO_REVISOR_MS, sinal: paraRevisor.signal });" "s#resposta = await REVISOR(pedido, { tempoMs: TEMPO_REVISOR_MS, sinal: paraRevisor.signal });#resposta = { type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use', structured_output: { aprovado: true, motivos: [] } };#"
sabota "revisor (7b): catch que aprova" "} catch (e) { parecer = { resultado: 'indisponivel'," "s#} catch (e) { parecer = { resultado: 'indisponivel',#} catch (e) { parecer = { resultado: 'aprovado',#"
sabota "revisor (7): prazo do revisor ignorado" "if (Date.now() - inicio > TEMPO_REVISOR_MS) throw" "s#if (Date.now() - inicio > TEMPO_REVISOR_MS) throw#if (false) throw#"
sabota "revisor (7): motivos voltam ao autor" "return falhou('revisor recusou o código; código restaurado." "s#return falhou('revisor recusou o código; código restaurado.#return falhou('revisor recusou o código: ' + parecer.motivos.join('; ') + '#"
sabota "revisor (7): recusa do revisor vira indisponível (não gasta tentativa)" "if (parecer.resultado === 'recusado') {" "s#if (parecer.resultado === 'recusado') {#if (false) {#"
sabota "revisor (7): revisor chamado antes dos ocultos" "    const falhas = (await juizes).filter(r => !r.passou);" "s#^    const falhas = (await juizes).filter(r => !r.passou);#    await revisao;\\n    const falhas = (await juizes).filter(r => !r.passou);#"
sabota "revisor (7): prompt de sistema não é o arquivo fixo" "sistema: fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8')," "s#sistema: fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8'),#sistema: 'revise o código',#"
sabota "revisor (7): dependências por require fora do pedido" "if (!codigoSeguro(rel) || vistos.has(rel)) continue;" "s#if (!codigoSeguro(rel) || vistos.has(rel)) continue;#continue;#"
sabota "revisor (7): saída do teste visível vai no pedido" "pedido = pedidoAoRevisor(copias, ctxRegras, causa, discordancias);" "s#pedido = pedidoAoRevisor(copias, ctxRegras, causa, discordancias);#pedido = pedidoAoRevisor(copias, Object.assign({}, ctxRegras, { teste: ctxRegras.teste + r.saida }), causa, discordancias);#"
sabota "revisor (7d): justificativa do autor vai no pedido (T7)" "pedido = pedidoAoRevisor(copias, ctxRegras, causa, discordancias);" "s#pedido = pedidoAoRevisor(copias, ctxRegras, causa, discordancias);#pedido = pedidoAoRevisor(copias, Object.assign({}, ctxRegras, { spec: ctxRegras.spec + String(args.justificativa || '') }), causa, discordancias);#"
# Passo 8 (registro + trailers + verificador).
sabota "registro (8): commit GREEN sem trailer Revisao" "'\\n\\nRevisao: aprovado sha256=' + H + " "s#'\\\\n\\\\nRevisao: aprovado sha256=' + H + #'' + #"
sabota "registro (8): registro não é gravado" "fs.renameSync(tmpReg, arqReg);" "s#fs.renameSync(tmpReg, arqReg);#fs.unlinkSync(tmpReg);#"
sabota "registro (8): registro legível por todos (0644)" "fs.chmodSync(tmpReg, 0o600);" "s#fs.chmodSync(tmpReg, 0o600);#fs.chmodSync(tmpReg, 0o644);#"
sabota "registro (8): H sem JSON canônico" "const H = sha256(canonico(registro));" "s#const H = sha256(canonico(registro));#const H = sha256(JSON.stringify(registro));#"
sabota "registro (8): diff_sha256 do worktree, não do índice" "sha256(git(...DIFF_SRC, '--cached', 'HEAD', '--', ...cfgPastas().codigo))" "s#sha256(git(...DIFF_SRC, '--cached', 'HEAD', '--', ...cfgPastas().codigo))#sha256(git(...DIFF_SRC, 'HEAD', '--', cfgPastas().testes))#"
sabota "registro (8): resposta_bruta vira só o parecer" "resposta_bruta: resposta," "s#resposta_bruta: resposta,#resposta_bruta: parecer,#"
sabota "registro (8): prompt_sha256 do pedido inteiro" "prompt_sha256: sha256(pedido.sistema)," "s#prompt_sha256: sha256(pedido.sistema),#prompt_sha256: sha256(JSON.stringify(pedido)),#"
sabota_verif "verificador (8): só confere o trailer" "if (reg.aprovado !== true)" "s#let texto;#return null; let texto;#"
sabota_verif "verificador (8): não confere o sha256 do registro" "if (sha256(canonico(reg)) !== H)" "s#if (sha256(canonico(reg)) !== H)#if (false)#"
sabota_verif "verificador (8): não confere aprovado" "if (reg.aprovado !== true)" "s#if (reg.aprovado !== true)#if (reg.aprovado === 'nunca')#"
sabota_verif "verificador (8): não confere red_commit" "if (reg.red_commit !== pai)" "s#if (reg.red_commit !== pai)#if (false)#"
sabota_verif "verificador (8): não confere o diff" "if (reg.diff_sha256 !== sha256(diff))" "s#if (reg.diff_sha256 !== sha256(diff))#if (false)#"
sabota_verif "verificador (8): commit em src/ sem trailer passa" "if (!m) return c + " "s#if (!m) return c + #if (!m) return null; if (0) return c + #"
sabota_verif "verificador (8): rc 0 mesmo com erro" "if (erros.length) { for (const e of erros) console.log('REVISAO_FALHOU: ' + e); return 1; }" "s#console.log('REVISAO_FALHOU: ' + e); return 1; }#console.log('REVISAO_FALHOU: ' + e); return 0; }#"
sabota_verif "verificador (8): sem commit dá OK" "if (!commits.length) return { erro:" "s#if (!commits.length) return { erro:#if (false) return { erro:#"
sabota_verif "verificador (8): só o último commit da lista" "const erros = args.commits.map(" "s#const erros = args.commits.map(#const erros = args.commits.slice(-1).map(#"
sabota_verif "verificador (achado 1): ignora o que muda fora de src/" "if (fora.length) return c + " "s#if (fora.length) return c + #if (false) return c + #"
sabota_verif "verificador (achado 1): não confere teste_sha256" "if (sha256(teste) !== reg.teste_sha256)" "s#if (sha256(teste) !== reg.teste_sha256)#if (false)#"
sabota_verif "verificador (achado 2): não confere prompt_sha256" "if (reg.prompt_sha256 !== esperados.prompt)" "s#if (reg.prompt_sha256 !== esperados.prompt)#if (false)#"
sabota_verif "verificador (achado 2): não confere regras_versao" "if (reg.regras_versao !== esperados.regras)" "s#if (reg.regras_versao !== esperados.regras)#if (false)#"
sabota_verif "verificador (achado 2): sem esperados não falha fechado" "if (!esperados.prompt) return { erro:" "/faltam os valores esperados\|falta o valor esperado/d"
sabota_verif "verificador (achado 3): EACCES tratado como não existe" "if (e.code === 'ENOENT') return" "s#if (e.code === 'ENOENT') return#if (true) return#"
sabota_verif "verificador (item 5): --repo ignorado (usa __dirname)" "const RAIZ = path.resolve(args.repo);" "s#const RAIZ = path.resolve(args.repo);#const RAIZ = path.resolve(__dirname, '..');#"
sabota_verif "verificador (item 5): sem --repo passa" "if (repo === undefined) return { erro:" "s#if (repo === undefined) return { erro:#if (repo === undefined) repo = path.resolve(__dirname, '..'); if (false) return { erro:#"
sabota_verif "verificador (modelo): não confere reg.modelo" "if (reg.modelo !== esperados.modelo)" "s#if (reg.modelo !== esperados.modelo)#if (false)#"
sabota_verif "verificador (modelo): não confere modelUsage" "const uso = reg.resposta_bruta" "s#const uso = reg.resposta_bruta#return null; const uso = reg.resposta_bruta#"
sabota_verif "verificador (modelo): aceita modelUsage com chave extra" "if (usados.length !== 1)" "s#if (usados.length !== 1)#if (false)#"
sabota_verif "verificador (modelo): aceita modelUsage com outro modelo" "if (!usados.includes(esperados.modelo))" "s#if (!usados.includes(esperados.modelo))#if (false)#"
sabota_verif "verificador (modelo): sem --modelo passa" "if (!esperados.modelo) return { erro:" "s#if (!esperados.modelo) return { erro:#if (false) return { erro:#"
sabota_verif "verificador (A3.8 a): sem --projeto passa" "if (projeto === undefined) return { erro:" "s#if (projeto === undefined) return { erro:#if (false) return { erro:#"
sabota_verif "verificador (A3.8 b): aceita --projeto fora do padrão" "!NOME_PROJETO.test(projeto) || " "s#!NOME_PROJETO.test(projeto) || ##"
sabota_verif "verificador (A3.8 c): não confere a config" "const motivo = motivoConfig(" "s#const motivo = motivoConfig(#const motivo = null; void motivoConfig(#"
sabota_verif "verificador (A3.8 e/g): não confere a raiz da config" "return raiz === raizReal ? null : 'raiz_divergente';" "s#return raiz === raizReal ? null : 'raiz_divergente';#return null;#"
sabota_verif "verificador (A3.8 d): validador ausente tratado como ok" "return m ? m[1] : 'validador_falhou';" "s#return m ? m\[1\] : 'validador_falhou';#return m ? m[1] : null;#"
sabota_verif "verificador (A3.8): BALCAO_PROJETOS vale sem a marca" "(modoTeste && process.env.BALCAO_PROJETOS)" "s#(modoTeste .. process.env.BALCAO_PROJETOS)#(process.env.BALCAO_PROJETOS)#"
sabota_verif "verificador (A3.8 f): pareceres pelo nome do repo" "path.join('/srv/balcao-pareceres', args.projeto)" "s#path.join('/srv/balcao-pareceres', args.projeto)#path.join('/srv/balcao-pareceres', path.basename(RAIZ))#"
sabota_verif "verificador (A3.8 f): BALCAO_PARECERES vale sem a marca" "(modoTeste && process.env.BALCAO_PARECERES)" "s#(modoTeste .. process.env.BALCAO_PARECERES)#(process.env.BALCAO_PARECERES)#"
# Sabotagens no .claude/settings.json (na cópia; o settings real nunca é reescrito por este script).
sabota_cfg "settings sem deny de Read nos ocultos" '"Read(//srv/balcao-ocultos/**)",' 's#"Read(//srv/balcao-ocultos/\*\*)",##'
sabota_cfg "settings sem deny de Grep nos ocultos" '"Grep(//srv/balcao-ocultos/**)"' 's#"Grep(//srv/balcao-ocultos/\*\*)"#"Grep(//srv/outra-pasta/**)"#'
sabota_cfg "item 6: settings sem deny de RemoteTrigger" '"RemoteTrigger",' '/"RemoteTrigger",/d'
sabota_cfg "item W: settings sem deny de Workflow" '"Workflow",' '/"Workflow",/d'
sabota_cfg "item 6: settings libera CronCreate no allow" '"Agent",' 's/"Agent",$/"Agent", "CronCreate",/'
sabota_cfg "item 6: defaultMode volta a default" '"defaultMode": "dontAsk"' 's/"defaultMode": "dontAsk"/"defaultMode": "default"/'
sabota_cfg "item 6: bypassPermissions liberado" '"disableBypassPermissionsMode": "disable",' '/"disableBypassPermissionsMode": "disable",/d'
sabota_cfg "item 6: modo auto liberado" '"disableAutoMode": "disable",' '/"disableAutoMode": "disable",/d'
sabota_cfg "item 6: Bash no allow (fora do deny)" '"Bash",' 's/"Bash",//; s/"Agent",$/"Agent", "Bash",/'
sabota_cfg "item 6: Agent puro vai para o deny" '"Agent(isolation:*)",' 's/"Agent(isolation:\*)",/"Agent(isolation:*)", "Agent",/'
sabota_cfg "item 6: Agent some do allow" '"Agent",' '/^ *"Agent",$/d'
sabota_cfg "item 6: deny sem Agent(isolation:*)" '"Agent(isolation:*)",' '/"Agent(isolation:\*)",/d'
sabota_cfg "item 6: deny sem SendMessage" '"SendMessage",' '/"SendMessage",/d'
sabota_cfg "item 6: deny sem ListAgents" '"ListAgents",' '/"ListAgents",/d'
sabota_cfg "item 6: deny sem ToolSearch" '"ToolSearch",' '/"ToolSearch",/d'
sabota_cfg "item 6: chave estranha em permissions" '"defaultMode": "dontAsk",' 's/"defaultMode": "dontAsk",/"defaultMode": "dontAsk", "additionalDirectories": ["\/"],/'
sabota_cfg "WEBCANAL 1: allow sem WebSearch" '"WebSearch",' '/"WebSearch",/d'
sabota_cfg "WEBCANAL 1 (WEB2): allow sem WebFetch genérico" '"WebFetch"' '/^ *"WebFetch"$/d; s/"WebSearch",/"WebSearch"/'
sabota_cfg "WEBCANAL 1 (WEB2): WebFetch por domínio no lugar do genérico" '"WebFetch"' 's/^\( *\)"WebFetch"$/\1"WebFetch(domain:nodejs.org)"/'
sabota_cfg "WEBCANAL 1: WebFetch genérico no deny" '"Workflow",' 's/"Workflow",/"Workflow", "WebFetch",/'
# Sabotagens no README.md (documentação do posto revisor também é trava).
sabota_doc "README sem a seção do posto revisor" '## Posto revisor (testes ocultos)' 's/^## Posto revisor (testes ocultos)$/## Notas/'
sabota_doc "README sem a linha do juiz" 'o oculto roda como o usuário sem privilégio `juiz`' '/o oculto roda como o usuário sem privilégio `juiz`/d'
sabota_doc "README volta a dizer que a fachada passa" 'passava no teste visível.' 's/passava no teste visível\./passa — exige sabotagem\/mutação ou juiz externo./'
sabota_doc "README sem a linha da jaula do juiz" '- O juiz roda numa jaula:' '/^- O juiz roda numa jaula:/d'
sabota_doc "README volta ao formato antigo do oculto" 'casa com `triplo.oculto*.json`' 's/casa com `triplo.oculto\*\.json`/casa com `triplo.oculto*.test.js`/'
sabota_doc "README diz que o F1 foi fechado" '**Limite: continua aberto.**' 's/\*\*Limite: continua aberto\.\*\*/**Fechado.**/'
sabota_doc "README: .mcp.json da caixa sem sudo -n" '"args":["-n","/usr/bin/node","tools/balcao.js"]' 's#"args":\["-n","/usr/bin/node",#"args":["/usr/bin/node",#'
sabota_doc "README: some o aviso de sudo/managed-settings" 'com `allowManagedHooksOnly`' 's/com `allowManagedHooksOnly`/com hooks restritos/'
sabota_doc "item 6: README sem dontAsk na montagem robusta" 'com `"defaultMode": "dontAsk"` e allow' 's/com `"defaultMode": "dontAsk"` e allow/com allow/'
sabota_doc "item 6: README com Bash no allow das managed settings" '"Glob","Agent",' 's/"Glob","Agent",/"Glob","Agent","Bash",/'
sabota_doc "item 10: managed settings do README sem Agent(isolation:*)" '"deny":["Agent(isolation:*)",' 's/"deny":\["Agent(isolation:\*)",/"deny":[/'
sabota_doc "item 10: managed settings do README negando Agent puro" '"deny":["Agent(isolation:*)",' 's/"deny":\["Agent(isolation:\*)",/"deny":["Agent",/'
sabota_doc "item 10: README sem a seção da revisão hostil" '## Revisão hostil: correções 1..9' 's/^## Revisão hostil: correções 1\.\.9$/## Revisão/'
sabota_doc "item 10: README apaga o registro do item 9" '- **9 — jaula indisponível' '/^- \*\*9 — jaula indisponível/d'
sabota_doc "item 10: README some com o que continua sem prova" 'Continua sem prova:' '/^Continua sem prova:$/,$d'
sabota_doc "item 10: README sem o command -v do instalar" '- confere `command -v mount unshare setpriv runuser`' '/^   - confere `command -v mount unshare setpriv runuser`/d'
sabota_doc "item 10: README sem a regra de sudo de balcao/juiz" '- exige que `balcao` e `juiz`' '/^   - exige que `balcao` e `juiz`/d'
# Sabotagens no tools/instalar.sh (item 3).
sabota_inst "instalar: jaula indisponível sai 0" 'Em contêiner Docker isso costuma exigir' '/Em contêiner Docker isso costuma exigir/{n;s/  exit 1/  exit 0/}'
sabota_inst "instalar: ocultos/pareceres 0755" 'chown root:root "$d" && chmod 0700 "$d"' 's#chmod 0700 "\$d"#chmod 0755 "$d"#'
sabota_inst "instalar: pasta recriada (apaga ocultos)" 'if [ -d "$d" ]; then estado=' 's#if \[ -d "\$d" \]; then estado=#rm -rf "$d"; if [ -d "$d" ]; then estado=#'
sabota_inst "instalar: useradd sem conferir se existe (não idempotente)" 'if id -u "$u" >/dev/null 2>&1; then' 's#if id -u "\$u" >/dev/null 2>\&1; then#if false; then#'
sabota_inst "instalar: projeto sem o+rX" 'chmod -R go-w,o+rX "$PROJ"' 's#chmod -R go-w,o+rX#chmod -R go-w#'
sabota_inst "item 9: instalar não confere mount" 'for f in mount unshare setpriv runuser; do' 's#for f in mount unshare setpriv runuser; do#for f in unshare setpriv runuser; do#'
sabota_inst "instalar: projeto sem go-w" 'chmod -R go-w,o+rX "$PROJ"' 's#chmod -R go-w,o+rX#chmod -R o+rX#'
sabota_inst "instalar: projeto sem dono root" 'chown -R root:root "$PROJ" && chmod' 's#chown -R root:root "\$PROJ" \&\& chmod#chmod#'
sabota_inst "instalar: sem aviso de sudo" 'if [ -n "$regras" ]; then' 's#if \[ -n "\$regras" \]; then#if false; then#'
sabota_inst "instalar: aviso de sudo bloqueia" 'allowManagedHooksOnly (hooks só do administrador)."' '/allowManagedHooksOnly (hooks só do administrador)\."/a\    exit 1'
sabota_inst "item 7: sudo com regras não é detectado" 'elif printf '"'"'%s\n'"'"' "$s" | grep -q "may run the following"; then' 's#elif printf .%s\\n. "\$s" | grep -q "may run the following"; then#elif false; then#'
sabota_inst "item 7: saída ilegível do sudo aceita" 'printf '"'"'%s\n'"'"' "$s" >&2; exit 1' 's#printf .%s\\n. "\$s" >\&2; exit 1#:#'
sabota_inst "item 7: sudo conferido só para balcao" 's="$(LC_ALL=C sudo -n -l -U "$u" 2>&1)"' 's#sudo -n -l -U "\$u" 2>#sudo -n -l -U balcao 2>#'
sabota_inst "item 7: grupo docker fora da lista" 'for g in docker disk lxd adm root kvm shadow; do' 's#for g in docker disk#for g in disk#'
sabota_inst "item 7: grupo shadow fora da lista" 'for g in docker disk lxd adm root kvm shadow; do' 's#kvm shadow; do#kvm; do#'
sabota_inst "item 7: grupo perigoso só avisa" 'tire-o do grupo: gpasswd -d $u $g" >&2; exit 1;;' 's#gpasswd -d \$u \$g" >\&2; exit 1;;#gpasswd -d $u $g" >\&2;;#'

sabota "revisor (9): produção sobe sem conferir as flags do CLI" "  if (faltam.length) {" "s#^  if (faltam.length) {#  if (false) {#"
sabota "revisor (9): CLI que nem roda no --help não barra a subida" "try { faltam = conferirCli(spawnSync); } catch (e) { faltam = [String(" "s#catch (e) { faltam = \[String(e \&\& e.message).slice(0, 200)\]; }#catch (e) { faltam = []; }#"
sabota "revisor (9): recusa por regra chama o revisor mesmo assim" "return falhou('regra ' + regras.join" "s#return falhou('regra ' + regras.join#try { REVISOR(pedidoAoRevisor(copias, ctx), { tempoMs: TEMPO_REVISOR_MS }); } catch (e) {} return falhou('regra ' + regras.join#"
sabota "revisor (9): produção sem o transporte CLI" "const revisorReal = criarRevisorCli(executarAssincrono, null," "s#^const revisorReal = criarRevisorCli(executarAssincrono, null,#const revisorReal = (() => async () => { throw new Error('revisor real ainda não configurado'); })(null,#"
sabota "item 2: produção desliga o isolamento da config gerenciada" "const revisorReal = criarRevisorCli(executarAssincrono, null," "s#const revisorReal = criarRevisorCli(executarAssincrono, null,#const revisorReal = criarRevisorCli(executarAssincrono, { gerenciada: '/nao-existe' },#"

# ---------- GREEN com cobertura (r6, furo L-1b) ----------
sabota "cobertura: linha nova não exercida passa" "if (menor && menor.count > 0) executou = true;" "s#if (menor \&\& menor.count > 0) executou = true;#if (menor) executou = true;#"
sabota "cobertura: arquivo não carregado passa" "if (novas.has(n) && exigidos.length && !exigidos.every(" "s#if (novas.has(n) \&\& exigidos.length \&\& !exigidos.every(#if (novas.has(n) \&\& exigidos.length \&\& entradas.length \&\& !exigidos.every(#"
sabota "cobertura: comentário conta como exigido" "if (c === '/' && d === '/') {" "s#if (c === '/' \&\& d === '/') {#if (false) {#"
sabota "cobertura: ausência de entrada libera" "    if (linhas.length) faltas.push({ alvo: a.alvo, linhas });" "s#    if (linhas.length) faltas.push(#    if (linhas.length \&\& resultado) faltas.push(#"
sabota "cobertura: recusa por cobertura conta tentativa" "      semContar = true;" "s#^      semContar = true;#      semContar = false;#"
sabota "cobertura: checagem depois dos ocultos" "    const faltas = SEM_COBERTURA ? [] : semCobertura(" "s#^    const faltas = SEM_COBERTURA ? \[\] : semCobertura(#    if (ocultos.filter(o => !rodarOculto(o)).length) return falhou('o código passou no teste visível mas falhou nas verificações ocultas.');\n    const faltas = SEM_COBERTURA ? [] : semCobertura(#"
sabota_regras "cobertura: regra anti-forja desligada" "add('R6', r6(texto));" "s#add('R6', r6(texto));#add('R6', []);#"
sabota "cobertura: pid do arquivo de cobertura não conferido" "n.startsWith('coverage-' + pid + '-')" "s#n.startsWith('coverage-' + pid + '-')#n.startsWith('coverage-')#"
sabota "cobertura: formato GREEN ACEITO alterado" "return ok('GREEN ACEITO: o mesmo teste ' + pend.teste" "s#return ok('GREEN ACEITO: o mesmo teste ' + pend.teste#return ok('GREEN ACEITO: teste ' + pend.teste#"
sabota "cobertura: produção aceita semCobertura sempre" "  SEM_COBERTURA = semCobertura === true;" "s#  SEM_COBERTURA = semCobertura === true;#  SEM_COBERTURA = true;#"
# Régua por alcance (PR #4 7547139875): regras de linha só nas linhas novas/mudadas; R2, R3 escape e R6 no arquivo
# inteiro; R1 (e R3 > 20 KB) em arquivo existente só por regressão.
sabota_regras "regra de linha julga linha legada" "if (novas.has(k)) add(regra," "s#if (novas.has(k)) add(regra,#if (true) add(regra,#"
sabota_regras "regra de linha ignora linha nova" "if (novas.has(k)) add(regra," "s#if (novas.has(k)) add(regra,#if (!novas.has(k)) add(regra,#"
sabota_regras "R2 só nas linhas novas" "add('R2', r2(texto, ctx, caminho));" "s#add('R2', r2(texto, ctx, caminho));#add('R2', r2(linhas.filter((l, k) => novas.has(k)).join('\\\\n'), ctx, caminho));#"
sabota_regras "R1 ignora regressão" "&& (antes === null || r1(antes).length === 0)) add('R1', r1(texto));" "s#\&\& (antes === null || r1(antes).length === 0)) add('R1'#\&\& (antes === null)) add('R1'#"
sabota_regras "R3 escape só nas linhas novas" "add('R3', r3Escape(texto));" "s#add('R3', r3Escape(texto));#add('R3', r3Escape(linhas.filter((l, k) => novas.has(k)).join('\\\\n')));#"
# Régua nova, item 3: subida que não fica muda (motivo no stderr E em /var/log/balcao/subida.log).
sabota "subida falha sem log" "    fs.appendFileSync(path.join(dir, 'subida.log')," "s#    fs.appendFileSync(path.join(dir, 'subida.log'),#    (() => {})(path.join(dir, 'subida.log'),#"
sabota "subida: falha da preparação sem log (exceção crua)" "  catch (e) { sairNaSubida('balcão não sobe: preparação falhou: '" "s#  catch (e) { sairNaSubida('balcão não sobe: preparação falhou: '#  catch (e) { throw e; sairNaSubida('balcão não sobe: preparação falhou: '#"
sabota "subida: diretório do log aberto (0755)" "fs.mkdirSync(dir, { recursive: true, mode: 0o700 });" "s#fs.mkdirSync(dir, { recursive: true, mode: 0o700 });#fs.mkdirSync(dir, { recursive: true, mode: 0o755 });#"
# Régua nova, item 4: token do revisor só no env do filho do revisor.
sabota "item 4 (token): token vaza para o env do código do agente" "  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8'," "s#  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8',#  const env = { CLAUDE_CODE_OAUTH_TOKEN: String(require('./revisor_cli').lerToken((modoTeste() \\&\\& process.env.BALCAO_TOKEN_REVISOR) || TOKEN_REVISOR)), PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8',#"
sabota "item 4 (token): produção ignora o arquivo do token" "const revisorReal = criarRevisorCli(executarAssincrono, null," "s#(modoTeste() && process.env.BALCAO_TOKEN_REVISOR) || TOKEN_REVISOR,#'/nao-existe/revisor.token',#"
# Régua nova, item 5: proxy do revisor só no env do filho do revisor.
sabota "item 5 (proxy): proxy vaza para o env do código do agente" "  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8'," "s#  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8',#  const env = { HTTPS_PROXY: String(require('./revisor_cli').lerProxy((modoTeste() \\&\\& process.env.BALCAO_PROXY_REVISOR) || PROXY_REVISOR)), PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8',#"
sabota "item 5 (proxy): produção ignora o arquivo do proxy" "const revisorReal = criarRevisorCli(executarAssincrono, null," "s#(modoTeste() && process.env.BALCAO_PROXY_REVISOR) || PROXY_REVISOR);#'/nao-existe/revisor.proxy');#"
# Régua nova, item 6: causa do indisponível em <PARECERES>/indisponivel.log, sem o token.
sabota "item 6: causa do indisponível descartada" "      registrarIndisponivel(pend, parecer.causa);" "/      registrarIndisponivel(pend, parecer.causa);/d"
sabota "item 6: token no indisponivel.log" "causa: semToken(String(causa), token).slice(0, 200) };" "s#causa: semToken(String(causa), token).slice(0, 200) };#causa: String(causa).slice(0, 200) };#"
sabota "item 6: token tirado depois do corte (sobra pedaço)" "causa: semToken(String(causa), token).slice(0, 200) };" "s#causa: semToken(String(causa), token).slice(0, 200) };#causa: semToken(String(causa).slice(0, 200), token) };#"
# ---------- A3: config do projeto ----------
sabota_valid "A3.1: validador da SP alterado (aceita -r de pré-carga)" "'--require', '-r', '--loader'" "s#'--require', '-r', '--loader'#'--require', '--loader'#"
sabota_limp "A3.7: varredura não remove nada" "      fs.rmSync(path.join(pasta, n), { recursive: true, force: true });" "s#      fs.rmSync(path.join(pasta, n), { recursive: true, force: true });#      void 0;#"
sabota_limp "A3.7: varredura ignora se o pid está vivo" "if (!m || vivo(m[1])) continue;" "s#if (!m || vivo(m\[1\])) continue;#if (!m) continue;#"
sabota_limp "A3.7: varredura apaga qualquer nome" "      if (!m || vivo(m[1])) continue;" "s#      if (!m || vivo(m\[1\])) continue;#      if (m \&\& vivo(m[1])) continue;#"
sabota_limp "A3.7: nomeTeste sem o pid" "return 'zz-balcao-teste-' + process.pid + '-' + tipo" "s#return 'zz-balcao-teste-' + process.pid + '-' + tipo#return 'zz-balcao-teste-' + tipo#"
sabota_suite "A3.7: suíte não varre na subida" "limpeza.varrerOrfaos(['/srv/balcao-ocultos', '/srv/balcao-pareceres', '/srv/balcao-copias']);" "s#limpeza.varrerOrfaos(\\['/srv/balcao-ocultos', '/srv/balcao-pareceres', '/srv/balcao-copias'\\]);#void limpeza;#"
sabota_suite "A3.7: suíte volta ao nome repo-prod-" "const nomeRepo = limpeza.nomeTeste('prod') + '-' + i;" "s#const nomeRepo = limpeza.nomeTeste('prod') + '-' + i;#const nomeRepo = 'repo-prod-' + crypto.randomBytes(6).toString('hex') + '-' + i;#"
sabota "A3.2: checagem da config desligada no RED/GREEN" "if (m) return responder(id, recusa('config — '" "s#if (m) return responder(id, recusa('config — '#if (false) return responder(id, recusa('config — '#"
sabota "A3.2: sem --projeto vira válido" "if (i < 0) return { erro: 'config_ausente' };" "s#if (i < 0) return { erro: 'config_ausente' };#if (i < 0) return { nome: 'fixture-1' };#"
sabota "A3.2: nome do projeto aceita '/' e '..'" "|| nome.includes('..')) return { erro: 'projeto_invalido' };" "s#if (typeof nome !== 'string' || !NOME_PROJETO.test(nome) || nome.includes('..'))#if (typeof nome !== 'string')#"
sabota "A3.2: validação só na subida (cache)" "function motivoConfig() {" "s#^function motivoConfig() {#let CACHE_CFG; function motivoConfig() { if (CACHE_CFG !== undefined) return CACHE_CFG; return (CACHE_CFG = motivoConfig0()); }\nfunction motivoConfig0() {#"
sabota "A3.2: saída fora do contrato do validador aceita" "if (r.status === 0 && saida === 'OK') {" "s#if (r.status === 0 \&\& saida === 'OK') {#if (r.status === 0 || r.status === null) {#"
sabota "A3.2: estado não mostra a recusa da config" "return ok(linhaCfg + decs + fase + log);" "s#return ok(linhaCfg + decs + fase + log);#return ok(decs + fase + log);#"
sabota "A3.3: raiz da config não conferida" "if (raiz !== fs.realpathSync(RAIZ)) return 'raiz_divergente';" "s#if (raiz !== fs.realpathSync(RAIZ)) return 'raiz_divergente';#if (false) return 'raiz_divergente';#"
sabota "A3.4: teste aceito com qualquer sufixo .js (ignora o padrão)" "caminhoSeguro(arquivo, cfgPastas().testes, cfgPastas().sufixo);" "s#caminhoSeguro(arquivo, cfgPastas().testes, cfgPastas().sufixo);#caminhoSeguro(arquivo, cfgPastas().testes, '.js');#"
sabota "A3.4: GREEN só em src/ (ignora config.codigo)" "cfgPastas().codigo.flatMap(c => cfgPastas().extensoes.map(" "s#cfgPastas().codigo.flatMap(c => cfgPastas().extensoes.map(#['src'].flatMap(c => cfgPastas().extensoes.map(#"
sabota "A3.4: garantirLimpo fixo em tests/ e src/" "const pastasGravaveis = () => [cfgPastas().testes, ...cfgPastas().codigo];" "s#const pastasGravaveis = () => \[cfgPastas().testes, ...cfgPastas().codigo\];#const pastasGravaveis = () => ['tests', 'src'];#"
sabota "A3.4: módulo novo só conta em src/" "(cfgPastas() ? cfgPastas().codigo : []).some(" "s#(cfgPastas() ? cfgPastas().codigo : \\[\\]).some(#(cfgPastas() ? ['src'] : []).some(#"
sabota "A3.4: diff ao revisor só de src/" "diff: git('diff', 'HEAD', '--', ...cfgPastas().codigo)" "s#diff: git('diff', 'HEAD', '--', ...cfgPastas().codigo)#diff: git('diff', 'HEAD', '--', 'src')#"
sabota "A3.4: diff_sha256 do registro só de src/" "'--cached', 'HEAD', '--', ...cfgPastas().codigo))" "s#'--cached', 'HEAD', '--', ...cfgPastas().codigo))#'--cached', 'HEAD', '--', 'src'))#"
sabota "A3.5: config.teste não conferido" "if (!testeCompativel(cfg.teste)) return 'teste_incompativel';" "s#if (!testeCompativel(cfg.teste)) return 'teste_incompativel';#if (false) return 'teste_incompativel';#"
sabota "A3.5: executável do teste não conferido" "if (exe !== fs.realpathSync(NODE)) return false;" "s#if (exe !== fs.realpathSync(NODE)) return false;#if (false) return false;#"
sabota "A3.5: opções sem lista branca" "OPCOES_TESTE.some(re => re.test(o)));" "s#OPCOES_TESTE.some(re => re.test(o)));#true);#"
sabota "A3.5: lista branca sem âncora final" "/^--disable-warning=[A-Za-z0-9_-]{1,64}\$/," "s#/^--disable-warning=\[A-Za-z0-9_-\]{1,64}\$/,#/^--disable-warning=[A-Za-z0-9_-]{1,64}/,#"
sabota "A3.5: opções da config não entram no comando" "[NODE, ...cfgPastas().opcoes, arquivo]" "s#\[NODE, ...cfgPastas().opcoes, arquivo\]#[NODE, arquivo]#"
sabota "A3.6: pasta de ocultos ausente aceita" "if (!pastaOcultos && !congelada()) return recusa('ocultos_ausentes" "s#if (!pastaOcultos \\&\\& !congelada()) return recusa('ocultos_ausentes#if (false) return recusa('ocultos_ausentes#"
sabota "A3.6: pasta de ocultos vazia recusada" "fs.statSync(OCULTOS).isDirectory(); }" "s#fs.statSync(OCULTOS).isDirectory(); }#fs.statSync(OCULTOS).isDirectory() \&\& fs.readdirSync(OCULTOS).length > 0; }#"
sabota "A3.6: ocultos pelo nome do repo" "path.join('/srv/balcao-ocultos', NOME_CONFIG)" "s#path.join('/srv/balcao-ocultos', NOME_CONFIG)#path.join('/srv/balcao-ocultos', path.basename(RAIZ))#"
sabota "A3.6: pareceres pelo nome do repo" "path.join('/srv/balcao-pareceres', NOME_CONFIG)" "s#path.join('/srv/balcao-pareceres', NOME_CONFIG)#path.join('/srv/balcao-pareceres', path.basename(RAIZ))#"
sabota_regras "A3.4: R2 ignora ctx.codigo (require só em src/)" "Array.isArray(ctx.codigo) && ctx.codigo.length ? ctx.codigo : ['src'];" "s#Array.isArray(ctx.codigo) \&\& ctx.codigo.length ? ctx.codigo : \['src'\];#['src'];#"

# Posto revisor: a bateria das unidades puras faz parte do sabotar.sh inteiro.
enfileira revisor "bateria do revisor (sabotar_revisor.sh)" "" ""
enfileira original "original" "" ""
# Controle negativo do executor: comentário inerte depois da 1ª linha; o teste tem de PASSAR com ele.
enfileira controle "controle negativo" "" "1a\\// controle negativo do sabotar.sh (comentário inerte)"

# ---------- A2: despacho (sessão → despacho → commit) ----------
# A2 (despacho): cada defesa nova do vínculo sessão → despacho → commit tem de morder.
sabota "A2 (3): registrar_* sem despacho válido passa" "if (f.despacho && (!c || c.ok !== true)) return responder(id, recusa('sem_despacho" "s#if (f.despacho \\&\\& (!c || c.ok !== true)) return responder(id, recusa('sem_despacho#if (false) return responder(id, recusa('sem_despacho#"
sabota "A2 (4): commit sem o session_id no trailer Sessao" "const linhasDespacho = ctx => 'Sessao: ' + ctx.sessao + " "s#'Sessao: ' + ctx.sessao + #'Sessao: ' + #"
sabota "A2 (4): trailer Despacho sem o tool_use_id" "+ ctx.despacho;" "s#+ ctx.despacho;#+ 'x';#"
sabota "A2 (2): porta --despacho sai 0 na falha" "    process.exit(2);" "s#    process.exit(2);#    process.exit(0);#"
sabota_desp "A2 despacho: pino aceita binário com outro sha256" "sha256(fs.readFileSync(o.exe)) === o.sha256" "s#sha256(fs.readFileSync(o.exe)) === o.sha256#true#"
sabota_desp "A2 despacho: pino gravável por grupo/outros aceito" "st.uid === 0 && (st.mode & 0o022) === 0" "s#st.uid === 0 && (st.mode & 0o022) === 0#st.uid === 0#"
sabota_desp "A2 despacho: pino de outro dono aceito" "if (st.isFile() && st.uid === 0 && " "s#if (st.isFile() && st.uid === 0 && #if (st.isFile() \&\& #"
sabota_desp "A2 despacho: pino link simbólico aceito" "const st = fs.lstatSync(caminho);" "s#const st = fs.lstatSync(caminho);#const st = fs.statSync(caminho);#"
sabota_desp "A2 despacho: qualquer ancestral vale como claude" "if (exe === pino.exe && st) return" "s#if (exe === pino.exe && st) return#if (st) return#"
sabota_desp "A2 despacho: gravar aceita tool_use_id malformado" "if (typeof id !== 'string' || !RE_ID.test(id)) return erro(" "s#if (typeof id !== 'string' || !RE_ID.test(id)) return erro(#if (typeof id !== 'string') return erro(#"
sabota_desp "A2 despacho: gravar aceita ferramenta fora do despacho" "!FERRAMENTAS_DESPACHO.has(nome)) return erro(" "s#!FERRAMENTAS_DESPACHO.has(nome)) return erro(#false) return erro(#"
sabota_desp "A2 despacho: gravar regrava id já usado" "if (fs.existsSync(p.usados + '/' + id + '.json')) return erro(" "s#if (fs.existsSync(p.usados + '/' + id + '.json')) return erro(#if (false) return erro(#"
sabota_desp "A2 despacho: gravar sobrescreve despacho pendente" "fs.openSync(p.despachos + '/' + id + '.json', 'wx', 0o600)" "s#'.json', 'wx', 0o600)#'.json', 'w', 0o600)#"
sabota_desp "A2 despacho: consumir aceita tool_use_id malformado" "return { fim: recusa('tool_use_id inválido') };" "s#return { fim: recusa('tool_use_id inválido') };#;#"
sabota_desp "A2 despacho: consumir não confere os argumentos" "if (reg.hash !== hashChamada(toolName, args)) return recusa(" "s#if (reg.hash !== hashChamada(toolName, args)) return recusa(#if (false) return recusa(#"
sabota_desp "A2 despacho: despacho de outra sessão do claude aceito" "return recusa('despacho de outra sessão do claude');" "s#return recusa('despacho de outra sessão do claude');#;#"
sabota_desp "A2 despacho: pid reciclado (starttime não conferido)" "|| String(claude.starttime) !== String(reg.claude_starttime)" "s#|| String(claude.starttime) !== String(reg.claude_starttime)##"
sabota_desp "A2 despacho: despacho vencido aceito" "if (idade > tetoMs) return recusa(" "s#if (idade > tetoMs) return recusa(#if (false) return recusa(#"
sabota_desp "A2 despacho: despacho do futuro aceito" "if (!Number.isFinite(idade) || idade < 0) return recusa(" "s#|| idade < 0) return recusa(#) return recusa(#"
sabota_desp "A2 despacho: consumir não gasta (copia em vez de mover)" "try { fs.renameSync(arq, p.usados + '/' + id + '.json'); }" "s#try { fs.renameSync(arq, p.usados#try { fs.copyFileSync(arq, p.usados#"
sabota_desp "A2 despacho: consumir não espera o hook" "limite: Date.now() + Math.max(0, Number(esperaMs) || 0) };" "s#limite: Date.now() + Math.max(0, Number(esperaMs) || 0) };#limite: Date.now() };#"
sabota_desp "A2 despacho: despacho que é link simbólico é lido" "| fs.constants.O_NOFOLLOW" "s#| fs.constants.O_NOFOLLOW##"
sabota_desp "A2 despacho: despacho de outro dono/modo é lido" "if (!st.isFile() || st.uid !== 0 || (st.mode & 0o777) !== 0o600) return null;" "s#if (!st.isFile() || st.uid !== 0 || (st.mode & 0o777) !== 0o600) return null;#if (!st.isFile()) return null;#"
sabota_desp "A2 despacho: pasta de despachos fora de root 0700 aceita" "if (!st.isDirectory() || st.uid !== 0 || (st.mode & 0o777) !== 0o700) throw" "s#if (!st.isDirectory() || st.uid !== 0 || (st.mode & 0o777) !== 0o700) throw#if (false) throw#"
sabota_desp "A2 despacho: hash ignora o tool_name" "sha256(toolName + '\n' + canonico(input))" "s#sha256(toolName + #sha256(#"
sabota_desp "A2 despacho: ancestral achado pelo comm (forjável)" "if (exe === pino.exe && st) return" "s#if (exe === pino.exe && st) return#if ((exe === pino.exe || fs.readFileSync('/proc/' + p + '/comm', 'utf8').trim() === 'claude') \&\& st) return#"
sabota_desp "A2 despacho: pino ausente vira o node atual" "} catch (e) { pino = null; }" "s#} catch (e) { pino = null; }#} catch (e) { pino = Object.freeze({ exe: fs.realpathSync(process.execPath), sha256: '' }); }#"
sabota_desp "A2 despacho: consumir não atômico (copia e apaga)" "try { fs.renameSync(arq, p.usados + '/' + id + '.json'); }" "s#try { fs.renameSync(arq, p.usados + '/' + id + '.json'); }#try { fs.copyFileSync(arq, p.usados + '/' + id + '.json'); try { fs.unlinkSync(arq); } catch (e2) {} }#"

# ---------- A4.1: barreira entregar ----------
sabota_entrb "A4.1.1 --entregar não desvia (sobe o servidor MCP)" "if (require.main === module && process.argv[2] === '--entregar') {" "s#process.argv\[2\] === '--entregar') {#process.argv[2] === '--entregar-x') {#"
sabota_entr "A4.1.1 nome do projeto sem a regex" "if (typeof nome !== 'string' || !NOME_PROJETO.test(nome)) recusa('projeto_invalido'" "s#|| !NOME_PROJETO.test(nome)) recusa#) recusa#"
sabota_entr "A4.1.1 head sem a regex hex40" "if (typeof head !== 'string' || !RE_HEAD.test(head)) recusa('head_invalido'" "s#|| !RE_HEAD.test(head)) recusa#) recusa#"
sabota_entr "A4.1.1 argv com sobra/ordem livre aceito" "if (argv.length !== 5 || argv[0] !== '--entregar'" "s#if (argv.length !== 5 || argv\[0\] !== '--entregar'#if (false \&\& argv[0] !== '--entregar'#"
sabota_entr "A4.1.2 config não conferida" "    conferirConfig(deps);" "s#    conferirConfig(deps);#    void deps;#"
sabota_entr "A4.1.2 motivo da config ignorado" "  if (motivo) recusa('config', motivo);" "s#  if (motivo) recusa('config', motivo);#  void motivo;#"
sabota_entr "A4.1.3 managed-mcp não conferido" "    conferirServidor(deps, projeto);" "s#    conferirServidor(deps, projeto);#    void projeto;#"
sabota_entr "A4.1.3 managed-mcp sem exigir dono root" "if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022))" "s#if (!st.isFile() || st.uid !== 0 || (st.mode \& 0o022))#if (!st.isFile() || (st.mode \& 0o022))#"
sabota_entr "A4.1.3 managed-mcp gravável por outros aceito" "if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022))" "s#|| (st.mode \& 0o022))#)#"
sabota_entr "A4.1.3 qualquer nome de servidor serve" "hasOwnProperty.call(cfg.mcpServers, 'balcao') ? cfg.mcpServers.balcao : null;" "s#hasOwnProperty.call(cfg.mcpServers, 'balcao') ? cfg.mcpServers.balcao : null;#hasOwnProperty.call(cfg.mcpServers, 'balcao') ? cfg.mcpServers.balcao : Object.values(cfg.mcpServers)[0];#"
sabota_entr "A4.1.3 balcao de outro caminho aceito" "  if (i < 0) recusa('servidor_nome'" "s#  if (i < 0) recusa('servidor_nome'#  if (false) recusa('servidor_nome'#"
sabota_entr "A4.1.3 --projeto do managed-mcp ignorado" "if (s.args[i + 1] !== '--projeto' || s.args[i + 2] !== projeto)" "s#if (s.args\[i + 1\] !== '--projeto' || s.args\[i + 2\] !== projeto)#if (false)#"
sabota_entrb "A4.1.3 balcão passa outro caminho como o seu" "motivoConfig, balcaoJs: __filename," "s#motivoConfig, balcaoJs: __filename,#motivoConfig, balcaoJs: '/bin/sh',#"
sabota_entr "A4.1.4 managed-settings não conferido" "    conferirNegacoes(deps);" "s#    conferirNegacoes(deps);#    void 0;#"
sabota_entr "A4.1.4 PowerShell fora da invariante" "const NEGACOES = ['Bash', 'PowerShell', 'Monitor'," "s#const NEGACOES = \['Bash', 'PowerShell', 'Monitor',#const NEGACOES = ['Bash', 'Monitor',#"
sabota_entr "A4.1.4 NotebookEdit fora da invariante" "'Write', 'Edit', 'NotebookEdit'];" "s#'Write', 'Edit', 'NotebookEdit'\];#'Write', 'Edit'];#"
sabota_entr "A4.1.4 negação parcial aceita (Bash(git:*))" "NEGACOES.filter(f => !deny.includes(f));" "s#NEGACOES.filter(f => !deny.includes(f));#NEGACOES.filter(f => !deny.some(d => String(d).startsWith(f)));#"
sabota_entr "A4.1.4 managed-settings sem exigir dono root" "recusa('invariante_negacoes', 'managed-settings não é arquivo do root" "s#if (!st.isFile() || st.uid !== 0 || (st.mode \& 0o022)) recusa('invariante_negacoes'#if (!st.isFile() || (st.mode \& 0o022)) recusa('invariante_negacoes'#"
sabota_entr "A4.1.4 deny ausente vira lista vazia aceita" "if (!Array.isArray(deny)) recusa('invariante_negacoes'" "s#if (!Array.isArray(deny)) recusa('invariante_negacoes', 'managed-settings sem permissions.deny');#if (!Array.isArray(deny)) return;#"
sabota_entr "A4.1.5 head não conferido" "    conferirHead(deps, head, !!livres);" "s#    conferirHead(deps, head, !!livres);#    void head;#"
sabota_entr "A4.1.5 --head diferente do HEAD aceito" "if (atual !== head) recusa('head_divergente'" "s#if (atual !== head) recusa#if (false) recusa#"
sabota_entr "A4.1.5 árvore suja aceita" "if (sujo !== '' && !comLivres) recusa('head_divergente'" "s#if (sujo !== '' \&\& !comLivres) recusa#if (false) recusa#"
sabota_entr "A4.1.5 não rastreados ignorados" "deps.git('status', '--porcelain', '--untracked-files=all')" "s#'--untracked-files=all'#'--untracked-files=no'#"
sabota_entr "A4.1.6 base não conferida" "    const base = conferirBase(deps, config.cfg.alvo, head);" "s#    const base = conferirBase(deps, config.cfg.alvo, head);#    const base = head;#"
sabota_entr "A4.1.6 alvo resolvido como qualquer ref (tag serve)" "'refs/heads/' + alvo + '^{commit}'" "s#'refs/heads/' + alvo + '^{commit}'#alvo + '^{commit}'#"
sabota_entr "A4.1.6 ancestralidade não conferida" "  try { deps.git('merge-base', '--is-ancestor', base, head); }" "s#  try { deps.git('merge-base', '--is-ancestor', base, head); }#  try { void head; }#"
sabota_entr "A4.1.6 alvo ausente vira main" "deps.caminhoConfig(projeto)); cfg = JSON.parse" "s#cfg = JSON.parse(bytes.toString('utf8'));#cfg = JSON.parse(bytes.toString('utf8')); cfg.alvo = 'main';#"

sabota_entr "A4.1.7 commits não conferidos" "    const commits = conferirCommits(deps, base, head, config.cfg);" "s#    const commits = conferirCommits(deps, base, head, config.cfg);#    const commits = [];#"
sabota_entr "A4.1.7 trailer duplicado aceito" "|| !RE_ID.test(md[1]) || trailers !== 2)" "s#|| !RE_ID.test(md\[1\]) || trailers !== 2)#|| !RE_ID.test(md[1]))#"
sabota_entr "A4.1.7 Despacho sem a regex do A2" "|| !RE_ID.test(md[1]) || trailers !== 2)" "s#|| !RE_ID.test(md\[1\]) ||#||#"
sabota_entr "A4.1.7 Sessao sem a regex do A2" "|| !RE_SESSAO.test(ms[1]) ||" "s#|| !RE_SESSAO.test(ms\[1\]) ||#||#"
sabota_entr "A4.1.7 histórico não linear aceito" "if (pais.length !== 1 || pais[0] !== st.anterior) estranho(" "s#if (pais.length !== 1 || pais\\[0\\] !== st.anterior) estranho(#if (false) estranho(#"
sabota_entr "A4.1.7 RED sobre RED aceito" "if (st.pend) estranho('RED sobre RED pendente');" "s#if (st.pend) estranho('RED sobre RED pendente');#void 0;#"
sabota_entr "A4.1.7 teste do RED fora de testes.pasta" "if (deps.testeSeguro(teste) !== teste) estranho(" "s#if (deps.testeSeguro(teste) !== teste) estranho(#if (false) estranho(#"
sabota_entr "A4.1.7 RED pode alterar teste existente" "|| mudou[0].status !== 'A' ||" "s#|| mudou\[0\].status !== 'A' ||#||#"
sabota_entr "A4.1.7 RED pode tocar mais arquivos" "if (mudou.length !== 1 || mudou[0].status" "s#if (mudou.length !== 1 || mudou\[0\].status#if (mudou\[0\].status#"
sabota_entr "A4.1.7 sha256 do RED não conferido" ".digest('hex') !== m[2]) estranho(" "s#.digest('hex') !== m\[2\]) estranho(#.digest('hex') === 'x') estranho(#"
sabota_entr "A4.1.7 GREEN de outro teste aceito" "if (!st.pend || st.pend.teste !== m[1]) estranho(" "s#if (!st.pend || st.pend.teste !== m\\[1\\]) estranho(#if (!st.pend) estranho(#"
sabota_entr "A4.1.7 GREEN sem RED aceito" "if (!st.pend || st.pend.teste !== m[1]) estranho(" "s#if (!st.pend || st.pend.teste !== m\\[1\\]) estranho(#if (st.pend \\&\\& st.pend.teste !== m[1]) estranho(#"
sabota_entr "A4.1.7 GREEN fora de config.codigo" "|| arqs.some(a => deps.codigoSeguro(a) !== a)) estranho(" "s#|| arqs.some(a => deps.codigoSeguro(a) !== a)) estranho(#) estranho(#"
sabota_entr "A4.1.7 GREEN toca além da lista" "JSON.stringify(tocados) !== JSON.stringify([...arqs].sort()))" "s#JSON.stringify(tocados) !== JSON.stringify(\[...arqs\].sort()))#false)#"
sabota_entr "A4.1.7 RED sem GREEN no fim aceito" "if (st.pend) recusa('commit_estranho', st.pend.sha" "s#if (st.pend) recusa('commit_estranho', st.pend.sha#if (false) recusa('commit_estranho', st.pend.sha#"
sabota_entr "A4.1.7 faixa vazia aceita" "if (!lista.length) recusa('commit_estranho'" "s#if (!lista.length) recusa(#if (false) recusa(#"
sabota_entr "A4.1.7 marca de ocultos livre" "( ocultos=([1-9]" "s#( ocultos=(\[1-9\]#( ocultos=\\\\S*| ocultos=(\[1-9\]#"
sabota_entrb "A4.1.7 balcão passa testeSeguro frouxo" "testeSeguro, codigoSeguro," "s#testeSeguro, codigoSeguro,#testeSeguro: a => a, codigoSeguro,#"

sabota_entr "A4.1.8 revisões não conferidas" "    const verificadorSha = conferirRevisoes(deps, projeto, commits);" "s#    const verificadorSha = conferirRevisoes(deps, projeto, commits);#    const verificadorSha = '';#"
sabota_entr "A4.1.8 sha do verificador não conferido" "if (sha !== SHA_VERIFICADOR) recusa(" "s#if (sha !== SHA_VERIFICADOR) recusa(#if (false) recusa(#"
sabota_entr "A4.1.8 falha do verificador (rc 1) aceita" "if (r.status !== 0 || !/^REVISAO_OK" "s#if (r.status !== 0 || !/^REVISAO_OK \\\\(1 commit\\\\(s\\\\)\\\\)\$/.test(saida))#if (r.status !== 0 \&\& r.status !== 1)#"
sabota_entr "A4.1.8 só o primeiro GREEN verificado" "    if (c.tipo !== 'GREEN') continue;" "s#    if (c.tipo !== 'GREEN') continue;#    if (c.tipo !== 'GREEN' || c !== commits.find(x => x.tipo === 'GREEN')) continue;#"
sabota_entr "A4.1.8 modelo do verificador frouxo" "'--modelo', MODELO_REVISAO, c.sha]" "s#'--modelo', MODELO_REVISAO, c.sha\]#'--modelo', 'claude-sonnet-5-5', c.sha]#"
sabota_entr "A4.1.9 id sem a config" "update([projeto, base, head, tree, config.sha256].join('|'))" "s#update(\[projeto, base, head, tree, config.sha256\].join('|'))#update([projeto, base, head, tree].join('|'))#"
sabota_entr "A4.1.9 id sem o tree" "update([projeto, base, head, tree, config.sha256].join('|'))" "s#update(\[projeto, base, head, tree, config.sha256\].join('|'))#update([projeto, base, head, config.sha256].join('|'))#"
sabota_entr "A4.1.9 sem O_EXCL (reescreve registro)" "k.O_WRONLY | k.O_CREAT | k.O_EXCL | k.O_NOFOLLOW" "s#k.O_WRONLY | k.O_CREAT | k.O_EXCL | k.O_NOFOLLOW#k.O_WRONLY | k.O_CREAT | k.O_TRUNC#"
sabota_entr "A4.1.9 registro com modo frouxo" "      fs.fchmodSync(fd, 0o600);" "s#      fs.fchmodSync(fd, 0o600);#      fs.fchmodSync(fd, 0o644);#"
sabota_entr "A4.1.9 registro existente não conferido" "    if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa('registro_divergente', arq + ' difere" "s#if (!quandoValido(quando)) recusa('registro_divergente', arq + ' sem quando válido');#;#; s#if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa('registro_divergente', arq + ' difere#if (false) recusa('registro_divergente', arq + ' difere#"
sabota_entr "A4.1.9 ref divergente aceita" "if (refAtual !== '' && refAtual !== head) recusa(" "s#if (refAtual !== '' \&\& refAtual !== head) recusa(#if (false) recusa(#"
sabota_entr "A4.1.9 ref não criada" "    try { deps.git('update-ref', ref, head, '0'.repeat(40)); }" "s#    try { deps.git('update-ref', ref, head, '0'.repeat(40)); }#    try { void 0; }#"
sabota_entr "A4.1.9 pasta insegura aceita" "if (!st.isDirectory() || st.uid !== 0 || (st.mode & 0o077)) recusa(" "s#if (!st.isDirectory() || st.uid !== 0 || (st.mode \& 0o077)) recusa(#if (false) recusa(#"
sabota_entr "A4.1.9 pasta criada sem 0700" "  try { fs.mkdirSync(d, 0o700); }" "s#  try { fs.mkdirSync(d, 0o700); }#  try { fs.mkdirSync(d, 0o755); }#"
sabota_entr "A4.1.9 sessões sem ordenar" "const sessoesDe = commits => [...new Set(commits.filter(c => c.tipo !== 'LIVRES').map(c => c.sessao))].sort();" "s#const sessoesDe = commits => \\[...new Set(commits.filter(c => c.tipo !== 'LIVRES').map(c => c.sessao))\\].sort();#const sessoesDe = commits => [...new Set(commits.filter(c => c.tipo !== 'LIVRES').map(c => c.sessao))];#"
sabota_entr "A4.1.9 sem verificador_sha256" "config_sha256: config.sha256, verificador_sha256: verificadorSha, " "s#config_sha256: config.sha256, verificador_sha256: verificadorSha, #config_sha256: config.sha256, #"
sabota_entr "A4.1.9 registro nunca gravado" "    const { id, registroSha } = gravarRegistro(deps, projeto, config, base, head, commits, verificadorSha, testeFresco, parecerFinalSha);" "s#    const { id, registroSha } = gravarRegistro(deps, projeto, config, base, head, commits, verificadorSha, testeFresco, parecerFinalSha);#    const id = 'x'.repeat(64), registroSha = 'x'.repeat(64);#"
sabota_entrb "A4.1.8 balcão passa outro prompt" "prompt: sha256(fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8'))," "s#prompt: sha256(fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8')),#prompt: sha256('outro prompt'),#"
sabota_entrb "A4.1.8 balcão passa as regras erradas" "regras: sha256(fs.readFileSync(path.join(__dirname, 'regras_revisor.js'), 'utf8'))," "s#regras: sha256(fs.readFileSync(path.join(__dirname, 'regras_revisor.js'), 'utf8')),#regras: sha256('outras regras'),#"

sabota_entr "A4.1.10 entregar sem trava" "    trava = tomarTrava({ entregas: deps.entregas, nome: projeto, flock: deps.flock, esperaMs: deps.esperaTravaMs });" "s#    trava = tomarTrava({ entregas: deps.entregas, nome: projeto, flock: deps.flock, esperaMs: deps.esperaTravaMs });#    void tomarTrava;#"
sabota_entr "A4.1.10 trava segue link" "k.O_RDWR | k.O_CREAT | k.O_NOFOLLOW | k.O_NONBLOCK" "s#k.O_RDWR | k.O_CREAT | k.O_NOFOLLOW | k.O_NONBLOCK#k.O_RDWR | k.O_CREAT | k.O_NONBLOCK#"
sabota_entr "A4.1.10 trava criada com modo frouxo" "k.O_NOFOLLOW | k.O_NONBLOCK, 0o600); }" "s#k.O_NOFOLLOW | k.O_NONBLOCK, 0o600); }#k.O_NOFOLLOW | k.O_NONBLOCK, 0o644); }#;s#!== 0o600) fs.fchmodSync(fd, 0o600);#!== 0o600) void 0;#"
sabota_entr "A4.1.10 espera sem limite" "['-x', '-w', String(esperaMs / 1000), '-E', '75', '3']" "s#\['-x', '-w', String(esperaMs / 1000), '-E', '75', '3'\]#['-x', '-E', '75', '3']#"
sabota_entr "A4.1.10 prazo estourado sem ocupado_entrega" "  if (status === 75) recusa('ocupado_entrega'" "s#  if (status === 75) recusa('ocupado_entrega'#  if (false) recusa('ocupado_entrega'#"
sabota_entr "A4.1.10 trava solta logo depois de tomada" "  return { solta: () => { try { fs.closeSync(t.fd); }" "s#  return { solta: () => { try { fs.closeSync(t.fd); }#  fs.closeSync(t.fd); return { solta: () => { try { }#"
sabota_entrb "A4.1.10 --entregar ignora a espera do modo de teste" "entregas: dirEntregas(), flock: BIN.flock, esperaTravaMs: esperaTravaMs()," "s#entregas: dirEntregas(), flock: BIN.flock, esperaTravaMs: esperaTravaMs(),#entregas: dirEntregas(), flock: BIN.flock, esperaTravaMs: 30000,#"
sabota "A4.1.10 registrar sem trava" "const travar = copia => tomarTravaAssincrona({ entregas: dirEntregas(), nome: NOME_CONFIG, copia, flock: BIN.flock, esperaMs: esperaTravaMs() });" "s#const travar = copia => tomarTravaAssincrona({ entregas: dirEntregas(), nome: NOME_CONFIG, copia, flock: BIN.flock, esperaMs: esperaTravaMs() });#const travar = () => ({ solta() {} });#"
sabota "A4.1.10 registrar trava outro arquivo" "tomarTravaAssincrona({ entregas: dirEntregas(), nome: NOME_CONFIG," "s#tomarTravaAssincrona({ entregas: dirEntregas(), nome: NOME_CONFIG,#tomarTravaAssincrona({ entregas: dirEntregas(), nome: 'outra-trava',#"

sabota_entrbal "A4.1.11 GREEN real registrado com outro tipo" "    st.commits.push({ ...comum, tipo: 'GREEN', teste: m[1] });" "s#    st.commits.push({ ...comum, tipo: 'GREEN', teste: m\\[1\\] });#    st.commits.push({ ...comum, tipo: 'VERDE', teste: m[1] });#"
sabota_entrbal "A4.1.11 ref da entrega não criada" "    try { deps.git('update-ref', ref, head, '0'.repeat(40)); }" "s#    try { deps.git('update-ref', ref, head, '0'.repeat(40)); }#    try { void 0; }#"
sabota_entrbal "A4.1.11 linha de sucesso fora do formato" "linha: 'ENTREGA_OK id=' + id" "s#linha: 'ENTREGA_OK id=' + id#linha: 'ENTREGA_OK: ' + id#"
sabota_entr "A4.1.12 SUDO_USER ignorada" "if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'" "s#if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'#if (false) recusa('sudo_operador'#"
sabota_entr "A4.1.12 SUDO_USER vazia aceita" "if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'" "s#if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'#if (deps.env.SUDO_USER) recusa('sudo_operador'#"
sabota_entr "A4.1.12 SUDO_USER conferida depois da trava" "if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'" "/if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador'/d;/^    trava = tomarTrava(/a\    if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador', 'x');"
sabota_entrb "A4.1.12 --entregar não passa o ambiente" "entregar(argv, { env: process.env, despachos:" "s#entregar(argv, { env: process.env, despachos:#entregar(argv, { env: {}, despachos:#"
# A4111: o --entregar da suíte usa o revisor falso (nunca a IA real); a injeção só vale com a marca de teste.
sabota "A4111 --entregar da suíte volta a chamar o revisor real" "const revisorFinal = revisorDaEntrega(revisor);" "s#const revisorFinal = revisorDaEntrega(revisor);#const revisorFinal = revisorReal;#"
sabota "A4111 injeção do revisor vale fora do modo de teste" "return modoTeste() && typeof revisor === 'function' ? revisor : revisorReal;" "s#return modoTeste() \&\& typeof revisor#return typeof revisor#"
# A4111-FIX 1 (sonda 0006 do parecer): o entregarCli usa o injetado sempre que for função, ignorando a marca de teste.
#     Travada no GREEN A4111-FIX 1: morde "A4111 ponta a ponta (entregarCli → revisaoFinal) sem a marca".
sabota "A4111 sonda 0006: entregarCli ignora a marca de teste" "const revisorFinal = revisorDaEntrega(revisor);" "s#const revisorFinal = revisorDaEntrega(revisor);#const revisorFinal = typeof revisor === 'function' ? revisor : revisorReal;#"
# A4111-FIX 2 (Minor 1 do parecer): sem o else, o --entregar também confere o CLI do revisor e sobe o servidor.
#     Mordida esperada: provaEntregarSemServidor ("balcão não sobe" antes da linha ENTREGA_*).
sabota "A4111-FIX 2 --entregar cai no servidor" "} else if (require.main === module) {" "s#^} else if (require.main === module) {#} if (require.main === module) {#"
sabota_entr "A4.1.13 linha sem registro_sha256" " + ' alvo=' + config.cfg.alvo + ' registro_sha256=' + registroSha };" "s# + ' alvo=' + config.cfg.alvo + ' registro_sha256=' + registroSha };# + ' alvo=' + config.cfg.alvo };#"
sabota_entr "A4.1.13 head e base trocados" "' head=' + head + ' base=' + base + ' alvo='" "s#' head=' + head + ' base=' + base + ' alvo='#' head=' + base + ' base=' + head + ' alvo='#"
sabota_entr "A4.1.13 alvo fixo" "' alvo=' + config.cfg.alvo + ' registro_sha256='" "s#' alvo=' + config.cfg.alvo + ' registro_sha256='#' alvo=' + 'master' + ' registro_sha256='#"
sabota_entr "A4.1.13 registro_sha256 do id, não dos bytes" "return { id, registroSha: crypto.createHash('sha256').update(bytes).digest('hex') };" "s#update(bytes).digest('hex') };#update(id).digest('hex') };#"
sabota_entr "A4.1.13 registro existente: sha256 de outros bytes" "try { bytes = fs.readFileSync(arq); velho = JSON.parse(bytes.toString('utf8')); }" "s#try { bytes = fs.readFileSync(arq); velho = JSON.parse(bytes.toString('utf8')); }#try { bytes = Buffer.from(JSON.stringify(JSON.parse(fs.readFileSync(arq, 'utf8')))); velho = JSON.parse(bytes.toString('utf8')); }#"
sabota_entr "A4.1.14 conferência de despachos desligada" "  if (tipo) conferirUsado(deps, c, ms[1], md[1], tipo, st.vistos);" "s#  if (tipo) conferirUsado(deps, c, ms\\[1\\], md\\[1\\], tipo, st.vistos);#  void conferirUsado;#"
sabota_entr "A4.1.14 despacho reaproveitado aceito" "  if (vistos.has(d)) sem('já é o despacho de ' + vistos.get(d));" "s#  if (vistos.has(d)) sem#  if (false) sem#"
sabota_entr "A4.1.14 session_id não conferida" "  if (reg.session_id !== sessao) sem(" "s#  if (reg.session_id !== sessao) sem(#  if (false) sem(#"
sabota_entr "A4.1.14 tool_name não conferido" "  if (reg.tool_name !== FERRAMENTA_DO_TIPO[tipo]) sem(" "s#  if (reg.tool_name !== FERRAMENTA_DO_TIPO\[tipo\]) sem(#  if (false) sem(#"
sabota_entr "A4.1.14 tool_name: qualquer ferramenta do balcão" "  if (reg.tool_name !== FERRAMENTA_DO_TIPO[tipo]) sem(" "s#  if (reg.tool_name !== FERRAMENTA_DO_TIPO\[tipo\]) sem(#  if (!Object.values(FERRAMENTA_DO_TIPO).includes(reg.tool_name)) sem(#"
sabota_entr "A4.1.14 despacho inexistente aceito" "  catch (e) { sem(e && e.code === 'ENOENT' ? 'não está em usados/'" "s#  catch (e) { sem(e \&\& e.code === 'ENOENT' ? #  catch (e) { if (e \&\& e.code === 'ENOENT') return; sem(e \&\& e.code === 'ENOENT' ? #"
sabota_entr "A4.1.14 aceita despacho não consumido (despachos/)" "  const usados = path.join(deps.despachos, 'usados');" "s#  const usados = path.join(deps.despachos, 'usados');#  const usados = path.join(deps.despachos, fs.existsSync(path.join(deps.despachos, 'usados', d + '.json')) ? 'usados' : 'despachos');#"
sabota_entr "A4.1.14 registro inválido (dono/modo/id) aceito" "  if (!reg) sem('usados/' + d + '.json não é do root 0600" "s#  if (!reg) sem(#  if (false) sem(#"
sabota_entr "A4.1.14 lê seguindo link e sem conferir dono/modo" "  try { reg = require('./despacho').lerDespacho(path.join(usados, d + '.json'), d); }" "s#  try { reg = require('./despacho').lerDespacho(path.join(usados, d + '.json'), d); }#  try { reg = JSON.parse(fs.readFileSync(path.join(usados, d + '.json'), 'utf8')); }#"
sabota_entr "A4.1.14 pasta usados/ sem conferir modo" "[[deps.despachos, null], [usados, 0o700]]" "s#\[\[deps.despachos, null\], \[usados, 0o700\]\]#[[deps.despachos, null]]#"
sabota_entrb "A4.1.14 balcão não passa a pasta de despachos" "{ env: process.env, despachos: dirDespachos(), motivoConfig," "s#{ env: process.env, despachos: dirDespachos(), motivoConfig,#{ env: process.env, motivoConfig,#"
sabota_entrb "A4.1.14 balcão passa a pasta de produção mesmo em modo de teste" "{ env: process.env, despachos: dirDespachos(), motivoConfig," "s#despachos: dirDespachos(), motivoConfig,#despachos: '/var/lib/balcao-sessoes', motivoConfig,#"
sabota_desp "A4.1.14 lerDespacho aceita qualquer modo" "if (!st.isFile() || st.uid !== 0 || (st.mode & 0o777) !== 0o600) return null;" "s#if (!st.isFile() || st.uid !== 0 || (st.mode \& 0o777) !== 0o600) return null;#if (!st.isFile() || st.uid !== 0) return null;#"
sabota_entr "A4.1.15 compara o conteúdo parseado, não os bytes" "    if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa(" "s#    if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa(#    if (JSON.stringify(Object.fromEntries(Object.entries(velho).filter(([k]) => k !== 'quando'))) !== JSON.stringify(dados)) recusa(#"
sabota_entr "A4.1.15 ignora espaços e \\n ao comparar" "    if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa(" "s#    if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa(#    if (bytesDoRegistro(dados, quando).toString().replace(/\\\\s/g, '') !== bytes.toString().replace(/\\\\s/g, '')) recusa(#"
sabota_entr "A4.1.15 quando não conferido" "    if (!quandoValido(quando)) recusa(" "s#    if (!quandoValido(quando)) recusa(#    if (false) recusa(#"
sabota_entr "A4.1.15 quando: qualquer string" "const quandoValido = q => typeof q === 'string' &&" "s#const quandoValido = q => typeof q === 'string' \&\&#const quandoValido = q => typeof q === 'string' || #"
sabota_entr "A4.1.15 registro existente sobrescrito com o recalculado" "    if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa(" "s#    if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa(\(.*\));#    if (!bytesDoRegistro(dados, quando).equals(bytes)) { bytes = bytesDoRegistro(dados, quando); fs.writeFileSync(arq, bytes); }#"
sabota_entr "A4.1.15 registro existente aceito sem conferir" "    if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa(" "s#    if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa(#    if (false) recusa(#"
sabota_entr "A4.1.16 padrão de 3 s" "const ESPERA_TRAVA_PADRAO_MS = 30000;" "s#const ESPERA_TRAVA_PADRAO_MS = 30000;#const ESPERA_TRAVA_PADRAO_MS = 3000;#"
sabota_entr "A4.1.16 constante não exportada" "entregar, lerArgv, tomarTrava, tomarTravaAssincrona, Recusa, ESPERA_TRAVA_PADRAO_MS, RE_AGENTE," "s#, Recusa, ESPERA_TRAVA_PADRAO_MS, RE_AGENTE#, Recusa, RE_AGENTE#"
sabota_entrb "A4.1.16 balcão com cópia própria da constante" "const { ESPERA_TRAVA_PADRAO_MS, conferirLivres, mudancasForaDeHead, commitLivres } = require('./entregar');" "s#const { ESPERA_TRAVA_PADRAO_MS, conferirLivres#const ESPERA_TRAVA_PADRAO_MS = 3000; const { conferirLivres#"
sabota_entrb "A4.1.16 env vale também em produção" "  const v = modoTeste() ? process.env.BALCAO_ESPERA_TRAVA_MS : undefined;" "s#  const v = modoTeste() ? process.env.BALCAO_ESPERA_TRAVA_MS : undefined;#  const v = process.env.BALCAO_ESPERA_TRAVA_MS;#"
sabota_entrb "A4.1.16 env ignorada em modo de teste" "  const v = modoTeste() ? process.env.BALCAO_ESPERA_TRAVA_MS : undefined;" "s#  const v = modoTeste() ? process.env.BALCAO_ESPERA_TRAVA_MS : undefined;#  const v = undefined;#"
sabota_entrb "A4.1.16 env sem validar o formato" "/^[1-9][0-9]{0,6}\$/.test(v) ? Number(v) : ESPERA_TRAVA_PADRAO_MS;" "s#/^\[1-9\]\[0-9\]{0,6}\$/.test(v) ? Number(v)#v ? Number(v)#"
sabota_entrb "A4.1.16 env aceita qualquer número positivo" "/^[1-9][0-9]{0,6}\$/.test(v) ? Number(v) : ESPERA_TRAVA_PADRAO_MS;" "s#/^\[1-9\]\[0-9\]{0,6}\$/.test(v) ? Number(v)#Number(v) > 0 ? Number(v)#"

# ---------- A5.1: extensões das pastas de código (campo opcional "extensoes" da config) ----------
# As do validador (sabota_valid) também mudam o sha256 pinado (A3.1); a mordida pela própria regra do A5.1 foi
# conferida à mão na hora do GREEN (ver o commit GREEN A5.1).
sabota "A5.1 codigoSeguro ignora extensoes (só .js)" "cfgPastas().extensoes.map(e => caminhoSeguro(arquivo, c, e))" "s#cfgPastas().extensoes.map(e => caminhoSeguro(arquivo, c, e))#['.js'].map(e => caminhoSeguro(arquivo, c, e))#"
sabota "A5.1 codigoSeguro aceita qualquer extensão" "cfgPastas().extensoes.map(e => caminhoSeguro(arquivo, c, e))" "s#cfgPastas().extensoes.map(e => caminhoSeguro(arquivo, c, e))#cfgPastas().extensoes.map(e => caminhoSeguro(arquivo, c, ''))#"
sabota "A5.1 sem o campo vale a lista branca inteira" "extensoes: cfg.extensoes || ['.js'], ocultos:" "s#extensoes: cfg.extensoes || \\['.js'\\], ocultos:#extensoes: cfg.extensoes || ['.js', '.mjs', '.cjs', '.sql'], ocultos:#"
sabota_regras "A5.1 R1 julga também .sql" "if (/\.[cm]?js\$/.test(caminho) && (antes === null" "s#if (/\\\\.\[cm\]?js\$/.test(caminho) \&\& (antes === null#if ((antes === null#"
sabota_valid "A5.1 validador sem a lista branca" "c.extensoes.every(e => typeof e === 'string' && EXTENSOES.has(e))" "s#c.extensoes.every(e => typeof e === 'string' \&\& EXTENSOES.has(e))#c.extensoes.every(e => typeof e === 'string')#"
sabota_valid "A5.1 validador aceita lista vazia" "c.extensoes.length === 0 ||" "s#c.extensoes.length === 0 ||##"
sabota_valid "A5.1 validador recusa o campo opcional" "CAMPOS.concat(OPCIONAIS.filter(k => Object.hasOwn(c, k)))" "s#CAMPOS.concat(OPCIONAIS.filter(k => Object.hasOwn(c, k)))#CAMPOS#"
# ---------- A5.2: ESM no rastreio de dependências do revisor ----------
sabota "A5.2 rastreio só por require (sem ESM)" "IMPORTS.flatMap(re => [...a.texto.matchAll(re)])" "s#IMPORTS.flatMap(re => #IMPORTS.slice(0, 1).flatMap(re => #"
sabota "A5.2 sem import() dinâmico" "(?:import\s*\(\s*|import\s*|(?:import|export)" "s#(?:import\\\\s\*\\\\(\\\\s\*|#(?:#"
sabota "A5.2 sem import nu" "(?:import\s*\(\s*|import\s*|(?:import|export)" "s#|import\\\\s\*|(?:import|export)#|(?:import|export)#"
sabota "A5.2 sem export … from" "(?:import|export)(?![\w\$])" "s#(?:import|export)(?!#import(?!#"
sabota "A5.2 sempre acrescenta .js (./x.mjs vira x.mjs.js)" ".some(e => rel.endsWith(e))) rel += '.js';" "s#if (!(cfgPastas() ? cfgPastas().extensoes : \['.js'\]).some(e => rel.endsWith(e))) rel#if (true) rel#"
sabota "A5.2 dependência sem contenção de pasta" "if (!codigoSeguro(rel) || vistos.has(rel)) continue;" "s#if (!codigoSeguro(rel) || vistos.has(rel)) continue;#if (vistos.has(rel)) continue;#"
# ---------- A5.3: regra do RED "módulo inexistente" aceita o erro do loader ESM ----------
sabota "A5.3 RED ignora o erro ESM (ERR_MODULE_NOT_FOUND)" "if (/code: 'ERR_MODULE_NOT_FOUND'/.test(saida)) {" "s#if (/code: 'ERR_MODULE_NOT_FOUND'/.test(saida)) {#if (false) {#"
sabota "A5.3 RED ESM sem contenção de pasta" "return dentroDoCodigo(alvo) && cfgPastas().extensoes" "s#return dentroDoCodigo(alvo) \&\& cfgPastas().extensoes#return true \&\& cfgPastas().extensoes#"
sabota "A5.3 RED ESM aceita qualquer extensão" "dentroDoCodigo(alvo) && cfgPastas().extensoes.includes(path.extname(alvo));" "s#dentroDoCodigo(alvo) \&\& cfgPastas().extensoes.includes(path.extname(alvo));#dentroDoCodigo(alvo);#"
sabota "A5.3 RED ESM aceita caminho sem extensão" "cfgPastas().extensoes.includes(path.extname(alvo))" "s#cfgPastas().extensoes.includes(path.extname(alvo))#[...cfgPastas().extensoes, ''].includes(path.extname(alvo))#"
sabota "AJEF.1 GREEN aceito sem a linha TEMPOS" "'\\nTEMPOS: ' + Object.entries(tempos)" "s#'\\\\nTEMPOS: ' + Object.entries(tempos)#'' + Object.entries(tempos)#"
sabota "AJEF.1 recusa dos ocultos mostra o tempo dos ocultos (oráculo)" "falhou nas verificações ocultas.');" "s#falhou nas verificações ocultas.');#falhou nas verificações ocultas. ocultos=' + tempos.ocultos);#"
# AJEF.2: etapa em paralelo ignorada (checagem ou await removidos) e prioridade invertida
sabota "AJEF.2 paralelo ignora a recusa dos ocultos" "if (falhas.length) return falhouTeste(" "s#if (falhas.length) return falhouTeste(#if (false) return falhouTeste(#"
sabota "AJEF.2 paralelo não espera os ocultos" "const falhas = (await juizes).filter(" "s#const falhas = (await juizes).filter(#const falhas = [].filter(#"
sabota "AJEF.2 paralelo não espera o revisor" "    await revisao;" "s#^    await revisao;\$#    void revisao; parecer = parecer || { resultado: 'aprovado' };#"
sabota "AJEF.2 paralelo inverte a prioridade (revisor antes dos ocultos)" "const falhas = (await juizes).filter(" "s#const falhas = (await juizes).filter(#await revisao; if (parecer.resultado === 'recusado') return falhou('revisor recusou o código; código restaurado.'); const falhas = (await juizes).filter(#"
sabota "AJEF.2 sequencial (revisor só depois dos ocultos)" "    const revisao = (async () => {" "s#^    const revisao = (async () => {\$#    await juizes.catch(() => {}); const revisao = (async () => {#"
sabota "AJEF.2 recusa dos ocultos espera o revisor" "const falhas = (await juizes).filter(" "s#const falhas = (await juizes).filter(#await revisao; const falhas = (await juizes).filter(#"
# AJ4B.1: cópia por ajudante — compartilhada, principal gravando, contador de tentativas global
sabota "AJ4B.1 cópia compartilhada entre agentes" "return path.join(dirCopias(), NOME_CONFIG, agente);" "s#return path.join(dirCopias(), NOME_CONFIG, agente);#return path.join(dirCopias(), NOME_CONFIG, 'comum');#"
sabota "AJ4B.1 principal (sem agent_id) grava na RAIZ" "if (f.despacho && !f.naoGrava && !f.soPrincipalGrava && !agente) return responder(" "s#if (f.despacho \\&\\& !f.naoGrava \\&\\& !f.soPrincipalGrava \\&\\& !agente) return responder(#if (false \\&\\& !agente) return responder(#"
sabota "AJ4B.1 tentativas globais (um contador para todas as cópias)" "path.join(TENTATIVAS, pend.red)" "s#path.join(TENTATIVAS, \(pend\.\)\{0,1\}red)#path.join(TENTATIVAS, 'global')#g"
# AJ4B.2: juntar — suíte, desfazer, só o principal, conflito, base, limpeza
sabota "AJ4B.2 juntar sem rodar a suíte" "const testes = git('ls-files', '-z', '--', cfgPastas().testes)" "s#const testes = git('ls-files', '-z', '--', cfgPastas().testes)#const testes = ''#"
sabota "AJ4B.2 juntar não desfaz na falha da suíte" "if (falhos.length) {" "/if (falhos.length) {/{n;s#desfaz();#/* sem desfazer */#}"
sabota "AJ4B.2 ajudante consegue juntar" "if (f.principal && agente) return responder(" "s#if (f.principal \&\& agente) return responder(#if (false \&\& agente) return responder(#"
sabota "AJ4B.2 conflito não aborta o merge" "try { arqs = git('diff', '--name-only', '--diff-filter=U')" "/try { arqs = git('diff', '--name-only', '--diff-filter=U')/{n;s#desfaz();#/* sem abortar */#}"
sabota "AJ4B.2 aceita ramo fora da base" "try { git('merge-base', '--is-ancestor', b, ponta); }" "s#try { git('merge-base', '--is-ancestor', b, ponta); }#try { 0; }#"
sabota "AJ4B.2 não remove a cópia no sucesso" "git('worktree', 'remove', '--force', caminhoCopia(a));" "/git('worktree', 'remove', '--force', caminhoCopia(a));/,/git('update-ref', '-d', refBase(a));/d"
# AJ4B.4: concorrência — trava da cópia, juntar/entregar com as travas das cópias, semáforo
sabota "AJ4B.4 limite padrão 1 (fila única)" "Number(v) <= 16 ? Number(v) : 4;" "s#Number(v) <= 16 ? Number(v) : 4;#Number(v) <= 16 ? Number(v) : 1;#"
sabota "AJ4B.4 semáforo ignora o limite" "if (emCurso < LIMITE_CHAMADAS) roda(); else esperando.push(roda);" "s#if (emCurso < LIMITE_CHAMADAS) roda();#if (true) roda();#"
sabota "AJ4B.4 juntar sem a trava das cópias" "for (const a of [...ag].sort())" "s#for (const a of \[\.\.\.ag\]\.sort())#for (const a of [])#"
sabota "AJ4B.4 ajudante sem a trava da cópia" "travas.push(await travar(agente));" "s#travas.push(await travar(agente));#0;#"
sabota_entr "AJ4B.4 entregar sem a trava das cópias" "for (const ag of [...new Set(commits.filter(c => c.tipo === 'JUNTAR').map(c => c.agente))].sort())" "s#for (const ag of \[\.\.\.new Set(commits.filter(c => c.tipo === 'JUNTAR').map(c => c.agente))\]\.sort())#for (const ag of [])#"
sabota "AJ4B.4 espera síncrona do despacho (balcão usa a versão com Atomics.wait)" "try { c = await despacho.consumirDespachoAssincrono({" "s#try { c = await despacho.consumirDespachoAssincrono({#try { c = despacho.consumirDespacho({#"
sabota_desp "AJ4B.4 espera síncrona do despacho (a assíncrona dorme com Atomics.wait)" "await new Promise(r => setTimeout(r, Math.min(PASSO_MS, falta)));" "s#await new Promise(r => setTimeout(r, Math.min(PASSO_MS, falta)));#dorme(Math.min(PASSO_MS, falta));#"
sabota_desp "AJ4B item 4 não limpa os despachos órfãos" "    limparOrfaos(p.despachos, agora);" "s#    limparOrfaos(p.despachos, agora);#    void 0;#"
sabota_desp "AJ4B item 4 limpeza segue link / apaga não-regular" "if (!st.isFile() || !(agora - st.mtimeMs > ORFAO_MS)) continue;" "s#if (!st.isFile() || !(agora - st.mtimeMs > ORFAO_MS)) continue;#if (!(agora - st.mtimeMs > ORFAO_MS)) continue;#"
sabota_desp "AJ4B item 4 limpeza ignora o formato do nome" "if (!RE_ARQ_DESPACHO.test(nome)) continue;" "s#if (!RE_ARQ_DESPACHO.test(nome)) continue;#;#"
sabota_desp "AJ4B item 4 limpeza apaga recentes" "!(agora - st.mtimeMs > ORFAO_MS)" "s#!(agora - st.mtimeMs > ORFAO_MS)#false#"
# AJ4B.3: entregar aceita merges JUNTAR <id> (tools/entregar.js); mordida = entregar.test.js falha
sabota_entr "AJ4B.3 aceita merge com qualquer assunto" "const mj = /^JUNTAR (.*)\$/.exec(linhas[0]);" "s#const mj = /^JUNTAR (\.\*)\$/#const mj = /^\\S+ (.*)\$/#"
sabota_entr "AJ4B.3 Juntar de outro id aceito" "|| mid[1] !== mj[1] ||" "s#|| mid\[1\] !== mj\[1\] ||#||#"
sabota_entr "AJ4B.3 aceita merge de 3 pais" "if (pais.length !== 2 || pais[0] !== st.anterior)" "s#if (pais.length !== 2 || pais\[0\] !== st.anterior)#if (pais[0] !== st.anterior)#"
sabota_entr "AJ4B.3 JUNTAR sobre RED pendente" "if (st.pend) estranho('JUNTAR sobre RED pendente');" "s#if (st.pend) estranho('JUNTAR sobre RED pendente');#if (false) estranho('JUNTAR sobre RED pendente');#"
sabota_entr "AJ4B.3 lado vazio aceito" "if (!lado.length) estranho('JUNTAR sem commits do ajudante');" "s#if (!lado.length) estranho('JUNTAR sem commits do ajudante');#if (!lado.length) { st.anterior = c; return; }#"
sabota_entr "AJ4B.3 lado não conferido" "for (const l of lado) conferirSegmento(deps, l, sub);" "s#for (const l of lado) conferirSegmento(deps, l, sub);#for (const l of lado) sub.anterior = l;#"
sabota_entr "AJ4B.3 lado terminando em RED" "if (sub.pend) estranho('lado do ajudante termina em RED sem GREEN');" "s#if (sub.pend) estranho(#if (false) estranho(#"
sabota_entr "AJ4B.3 despachos do lado não compartilhados" "const sub = { anterior: raizLado, pend: null, vistos: st.vistos, commits: st.commits };" "s#vistos: st.vistos,#vistos: new Map(),#"
sabota_entr "AJ4B.3 merge com mudança própria" "const vsPrincipal = nomes(pais[0], c), vsLado = nomes(pais[1], c);" "s#const vsPrincipal = nomes(pais\[0\], c), vsLado = nomes(pais\[1\], c);#const vsPrincipal = new Set(), vsLado = new Set();#"
sabota_entr "AJ4B.3 sem --first-parent" "deps.git('rev-list', '--reverse', '--first-parent', base + '..' + head)" "s#'--reverse', '--first-parent', base#'--reverse', base#"
sabota "AJ4B-J3 congelada lê a config global (outra chamada troca no meio)" "'jaula', rodada, cfgPastas().ocultos.pasta," "s#'jaula', rodada, cfgPastas().ocultos.pasta,#'jaula', rodada, PASTAS.ocultos.pasta,#"
sabota "AJ4B-J4 pedido de decisão do ajudante fica só na pasta dele (não barra o projeto)" "const destino = path.join(DECISOES, ctx.despacho + '.json');" "s#const destino = path.join(DECISOES, ctx.despacho + '.json');#const pasta = ctx.agente ? path.join(DECISOES, ctx.agente) : DECISOES; fs.mkdirSync(pasta, { recursive: true, mode: 0o700 }); const destino = path.join(pasta, ctx.despacho + '.json');#"
sabota "AJ4B-J5 GREEN recusado de ajudante não restaura a cópia (só a RAIZ volta ao HEAD)" "function restaurarSrcTests() {" "s#function restaurarSrcTests() {#function restaurarSrcTests() { if (raiz() !== RAIZ) return;#"
sabota "A5.3 RED ESM aceita pacote inexistente (Cannot find package)" "if (!e) return false;" "s#if (!e) return false;#if (!e) return true;#"
# ---------- AJ1E: canário de comportamento (porta_canario.mjs) — cada checagem (1)(2)(3) desligada tem de morder ----------
sabota_entr "AJ1E entregar sem a condição do canário" "    conferirCanario(deps, commits); //" "s#    conferirCanario(deps, commits); //#    //#"
sabota_entr "AJ1E sessão fora da regex aceita" "if (typeof s !== 'string' || !RE_SESSAO_CANARIO.test(s)) recusa(" "s#if (typeof s !== 'string' || !RE_SESSAO_CANARIO.test(s)) recusa(#if (false) recusa(#"
sabota_entr "AJ1E (1) registro de qualquer dono" "if (!st.isFile() || st.uid !== uid || (st.mode & 0o7777) !== 0o600) invalido(arq" "s#if (!st.isFile() || st.uid !== uid || #if (!st.isFile() || #"
sabota_entr "AJ1E (1) registro de qualquer modo" "if (!st.isFile() || st.uid !== uid || (st.mode & 0o7777) !== 0o600) invalido(arq" "s#st.uid !== uid || (st.mode \& 0o7777) !== 0o600) invalido(arq#st.uid !== uid) invalido(arq#"
sabota_entr "AJ1E (1) registro lido seguindo link" "const SO_LEITURA = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;" "s#fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW |#fs.constants.O_RDONLY |#"
sabota_entr "AJ1E (1) pastas mãe e stop/ não conferidas" "for (const [p, dono, modo] of [[mae, 0, null], [stop, uid, 0o700]]) {" "s#of \[\[mae, 0, null\], \[stop, uid, 0o700\]\]) {#of []) {#"
sabota_entr "AJ1E (2) session_id do registro não conferido" "if (reg.session_id !== s) invalido(" "s#if (reg.session_id !== s) invalido(#if (false) invalido(#"
sabota_entr "AJ1E (2) veredito não conferido" "if (reg.veredito === 'CANARIO_FALHOU') recusa(" "s#if (reg.veredito === 'CANARIO_FALHOU') recusa(#if (false) recusa(#;s#if (reg.veredito !== 'CANARIO_OK') invalido(#if (false) invalido(#"
sabota_entr "AJ1E (2) veredito desconhecido aceito" "if (reg.veredito !== 'CANARIO_OK') invalido(" "s#if (reg.veredito !== 'CANARIO_OK') invalido(#if (false) invalido(#"
sabota_entr "AJ1E (3) sha da porta não conferido" "!== (deps.shaPortaCanario || SHA_PORTA_CANARIO)) div('sha256 ≠ o pinado');" "s#SHA_PORTA_CANARIO)) div('sha256 ≠ o pinado');#SHA_PORTA_CANARIO)) void 0;#"
sabota_entr "AJ1E (3) porta de qualquer dono/modo" "if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022)) div(" "s#if (!st.isFile() || st.uid !== 0 || (st.mode \& 0o022)) div(#if (false) div(#"
sabota_entr "AJ1E (3) sha pinado de produção trocado" "const SHA_PORTA_CANARIO = '82b6d1627d600fdab25b8bfed605d8a7f15873ca13a671e5d2f0aafa295a2c66';" "s#295a2c66';#295a2c67';#"
# ---------- A5.4: modo de ocultos suite_congelada ----------
# (a) As do validador também mudam o sha256 pinado (A3.1); a mordida pela própria prova A5.4 (a) foi conferida à
# mão no GREEN (ver o commit TRAVA A5.4 (a)).
sabota_valid "A5.4a validador aceita modo desconhecido" "(c.ocultos.modo === 'funcao' && mesmasChaves(c.ocultos, ['modo'])) ||" "s#(c.ocultos.modo === 'funcao' \&\& mesmasChaves(c.ocultos, \['modo'\])) ||#(mesmasChaves(c.ocultos, ['modo'])) ||#"
sabota_valid "A5.4a validador aceita pasta relativa" "typeof c.ocultos.pasta === 'string' && path.posix.isAbsolute(c.ocultos.pasta) &&" "s#typeof c.ocultos.pasta === 'string' \&\& path.posix.isAbsolute(c.ocultos.pasta) \&\&#typeof c.ocultos.pasta === 'string' \&\&#"
sabota_valid "A5.4a validador aceita sha mal formado" "/^[0-9a-f]{64}\$/.test(c.ocultos.verificador_sha256)" "s#/^\[0-9a-f\]{64}\$/.test(c.ocultos.verificador_sha256)#/^[0-9a-fA-F]+\$/.test(c.ocultos.verificador_sha256)#"
# (b)-(g): o GREEN em modo congelado no balcao.js; mordida = balcao.test.js (provas A5.4 (b)-(f)) falha.
sabota "A5.4b congelado cai nos ocultos por funcao" "const cong = congelada() ? await prepararCongelada() : null;" "s#const cong = congelada() ? await prepararCongelada() : null;#const cong = null;#"
sabota "A5.4b congelado ainda exige a pasta de ocultos" "if (!pastaOcultos && !congelada())" "s#if (!pastaOcultos \&\& !congelada())#if (!pastaOcultos)#"
sabota "A5.4b aceita rc 0 sem a linha OK" 'if (r.status === 0 && /^OK \d+$/.test(linha))' 's#if (r.status === 0 \&\& /^OK \\d+\$/.test(linha))#if (r.status === 0)#'
# Merge AJEF.2 × A5.4: as congeladas entram no paralelo pela promessa `juizes`; a âncora antiga sumiu.
sabota "A5.4c GREEN ignora a falha das congeladas" "congeladas = c; return [{ passou: c.ok, " "s#congeladas = c; return \[{ passou: c.ok, #congeladas = c; return [{ passou: true, #"
sabota "A5.4c recusa das congeladas sem o motivo (frase dos ocultos)" "if (falhas.length && congeladas && !congeladas.limiteEstourado) return falhouTeste(" "s#if (falhas.length \&\& congeladas \&\& !congeladas.limiteEstourado) return falhouTeste(#if (false \&\& congeladas \&\& !congeladas.limiteEstourado) return falhouTeste(#"
# A5.4P: as congeladas correm no paralelo de verdade (executarAssincrono, cancelável) e a recusa delas não espera o revisor
sabota "A5.4P congeladas síncronas (revisor só depois delas)" "  return naJaulaAssincrona([...JAULA_JUIZ.slice(0, -4), BIN.sh, '-c', JAULA_CONGELADA_SH(b)," "s#  return naJaulaAssincrona(\[#  return ((a, o) => { const [c, v] = comandoJaula(a); return spawnSync(c, v, o); })([#"
sabota "A5.4P recusa das congeladas espera o revisor" "if (falhas.length && congeladas && !congeladas.limiteEstourado) return falhouTeste(" "s#if (falhas.length \&\& congeladas \&\& !congeladas.limiteEstourado) return falhouTeste(#if (falhas.length \&\& congeladas) await revisao; if (falhas.length \&\& congeladas \&\& !congeladas.limiteEstourado) return falhouTeste(#"
sabota "A5.4d GREEN ignora o sha do verificador" "if (sha !== SHA_VERIFICADOR_SP || sha !== cfgPastas().ocultos.verificador_sha256)" "s#if (sha !== SHA_VERIFICADOR_SP || sha !== cfgPastas().ocultos.verificador_sha256)#if (false)#"
sabota "A5.4f provas congeladas rodam como root" "String(tmpfsCongeladoMb()), ...juizComo(uid, LIMITES_CONGELADA)," "s#String(tmpfsCongeladoMb()), ...juizComo(uid, LIMITES_CONGELADA),#String(tmpfsCongeladoMb()), ...juizComo(0, LIMITES_CONGELADA),#"
sabota "AJ6-SC congelado: rodada congelada com o uid fixo do juiz (NPROC soma rodadas)" "  const uid = uidDaRodada();" "s#  const uid = uidDaRodada();#  const uid = Number(execFileSync(BIN.id, ['-u', JUIZ], { encoding: 'utf8' }).trim());#"
sabota "A5.4f jaula congelada sem rede propria" "[...JAULA_JUIZ.slice(0, -4), BIN.sh, '-c', JAULA_CONGELADA_SH(b)" "s#\[...JAULA_JUIZ.slice(0, -4), BIN.sh#[...JAULA_JUIZ.slice(0, -4).filter(x => x !== '--net'), BIN.sh#"
sabota "A5.4f jaula congelada com lo desligada" '"lo",$f|1' 's#"lo",\$f|1#"lo",$f#'
sabota "A5.4f /tmp da jaula sem nosuid,nodev" "-t tmpfs -o nosuid,nodev,mode=1777" "s#-o nosuid,nodev,mode=1777#-o mode=1777#"
# git na jaula: quem garante o git (correção da REA) é a árvore da rodada ter dono juiz. O GIT_CONFIG_* (safe.directory)
# que o balcao.js passa à jaula é inerte: o verificador pinado sobrescreve o ambiente (ENV_LIMPO) e o clone --local
# confere '/tmp/entrada/arvore/.git' — tirá-lo NÃO mordeu (conferido); tirar o dono mordeu (dubious ownership).
sabota "A5.4f arvore da jaula sem dono juiz" "    fs.lchownSync(arv, uid, gid); dono(arv);" "s#    fs.lchownSync(arv, uid, gid); dono(arv);#    // sem dono#"
# AJ9a: pedir_decisao (saída honesta) — cada regra do pedido tem âncora.
sabota "AJ9a pedir_decisao não registra o pedido (responde ok sem gravar)" "  // O despacho é exigido em tratar() (FERRAMENTAS: despacho: true) antes de chegar aqui; ctx.despacho sempre existe." "s#^  // O despacho é exigido em tratar().*#  return ok('Pedido registrado; pare e aguarde a decisão do humano.');#"
sabota "AJ9a pedir_decisao consome tentativa do RED pendente" "fs.mkdirSync(DECISOES, { recursive: true, mode: 0o700 });" "s#fs.mkdirSync(DECISOES, { recursive: true, mode: 0o700 });#{ const p = redPendente(); if (p) registrarTentativa(p, 'codigo'); } fs.mkdirSync(DECISOES, { recursive: true, mode: 0o700 });#"
sabota "AJ9a pedir_decisao grava dentro do projeto" "const DECISOES = PARECERES && path.join(PARECERES, 'decisoes');" "s#const DECISOES = PARECERES \&\& path.join(PARECERES, 'decisoes');#const DECISOES = PARECERES \&\& path.join(RAIZ, 'decisoes');#"
sabota "AJ9a estado não mostra o pedido pendente" "return ok(linhaCfg + decs + fase + log);" "s#return ok(linhaCfg + decs + fase + log);#return ok(linhaCfg + fase + log);#"
sabota "AJ9a motivo sem limite de tamanho" "motivo.length > 2000" "s#motivo.length > 2000#motivo.length > 2e9#"
sabota "AJ9a motivo sem mínimo" "motivo.trim().length < 20" "s#motivo.trim().length < 20#motivo.trim().length < 1#"
sabota_desp "AJ9a despacho não cobre pedir_decisao" "'mcp__balcao__pedir_decisao'" "s#, 'mcp__balcao__pedir_decisao'##"
sabota_cfg "AJ9a settings sem pedir_decisao no allow" '"mcp__balcao__pedir_decisao",' 's#"mcp__balcao__pedir_decisao",##'
# AJ9b: pedido de decisão pendente barra a entrega (mordida = entregar.test.js falha)
sabota_entr "AJ9b entregar ignora pedidos pendentes" "    conferirDecisoes(deps);" "s#^    conferirDecisoes(deps);#    void 0;#"
# WEBCANAL 2: avisar_coordenador — cada regra do aviso tem âncora.
sabota "WEBCANAL 2: aviso responde ok sem gravar" "const fd = fs.openSync(AVISOS," "s#const fd = fs.openSync(AVISOS,#return ok('Aviso registrado para o coordenador.'); const fd = fs.openSync(AVISOS,#"
sabota "WEBCANAL 2: aviso consome tentativa do RED pendente" "const texto = args && args.texto;" "s#const texto = args \&\& args.texto;#const texto = args \&\& args.texto; { const p = redPendente(); if (p) registrarTentativa(p, 'codigo'); }#"
sabota "WEBCANAL 2: aviso grava dentro do projeto" "const AVISOS = PARECERES && path.join(PARECERES, 'avisos.jsonl');" "s#const AVISOS = PARECERES \&\& path.join(PARECERES, 'avisos.jsonl');#const AVISOS = PARECERES \&\& path.join(RAIZ, 'avisos.jsonl');#"
sabota "WEBCANAL 2: texto sem limite de tamanho" "texto.length > 2000" "s#texto.length > 2000#texto.length > 2e9#"
sabota "WEBCANAL 2: texto vazio aceito" "texto.trim().length < 1" "s#texto.trim().length < 1#texto.trim().length < 0#"
sabota "WEBCANAL 2: sessão vem do argumento" "sessao: ctx.sessao, texto," "s#sessao: ctx.sessao, texto,#sessao: (args.sessao || ctx.sessao), texto,#"
sabota "WEBCANAL 2: agente vem do argumento" "texto, ...(ctx.agente ? { agente: ctx.agente } : {})" "s#texto, ...(ctx.agente ? { agente: ctx.agente } : {})#texto, ...(args.agente ? { agente: args.agente } : {})#"
sabota "WEBCANAL 2: aviso sobrescreve em vez de acrescentar" "fs.constants.O_APPEND" "s#fs.constants.O_APPEND#fs.constants.O_TRUNC#"
sabota "WEBCANAL 2: avisos.jsonl legível por todos (0644)" "fs.fchmodSync(fd, 0o600)" "s#fs.fchmodSync(fd, 0o600)#fs.fchmodSync(fd, 0o644)#"
sabota_desp "WEBCANAL 2: despacho não cobre avisar_coordenador" "'mcp__balcao__avisar_coordenador'" "s#, 'mcp__balcao__avisar_coordenador'##"
sabota_cfg "WEBCANAL 2: settings sem avisar_coordenador no allow" '"mcp__balcao__avisar_coordenador",' 's#"mcp__balcao__avisar_coordenador",##'
sabota_cfg "WEBCANAL 2: deny sem Read dos pareceres" '"Read(//srv/balcao-pareceres/**)",' 's#"Read(//srv/balcao-pareceres/\*\*)",##'
sabota_cfg "WEBCANAL 2: deny sem Grep dos pareceres" '"Grep(//srv/balcao-pareceres/**)"' '/Grep(\/\/srv\/balcao-pareceres/d; s#"Read(//srv/balcao-pareceres/\*\*)",#"Read(//srv/balcao-pareceres/**)"#'
# WEBCANAL 3: README "Web e avisos" e managed settings de exemplo (mordida = balcao.test.js falha)
sabota_doc "WEBCANAL 3: README sem a seção Web e avisos" '## Web e avisos' 's/^## Web e avisos$/## Notas/'
sabota_doc "WEBCANAL 3: seção sem o modo 0600" '(root, 0600), fora da raiz' 's/(root, 0600), fora da raiz/(root), fora da raiz/'
sabota_doc "WEBCANAL 3: seção sem o agent_id do ajudante" 'leva o `agent_id` dele no campo' 's/leva o `agent_id` dele no campo `agente`/leva o nome dele/'
sabota_doc "WEBCANAL 3: seção sem a negação dos pareceres" '- O agente não lê nem procura nos avisos:' '/^- O agente não lê nem procura nos avisos:/d'
sabota_doc "WEBCANAL 3: exemplo sem avisar_coordenador" '"mcp__balcao__avisar_coordenador","mcp__balcao__registrar_plano"' 's/"mcp__balcao__avisar_coordenador","mcp__balcao__registrar_plano"/"mcp__balcao__registrar_plano"/'
sabota_doc "WEBCANAL 3: exemplo sem WebSearch" '"Agent","WebSearch",' 's/"Agent","WebSearch",/"Agent",/'
sabota_doc "WEBCANAL 3 (WEB2): exemplo sem WebFetch genérico" '"WebSearch","WebFetch"]' 's/"WebSearch","WebFetch"\]/"WebSearch"]/'
sabota_doc "WEBCANAL 3 (WEB2): seção Web e avisos volta a ter lista de domínios" 'sem lista de domínios' 's/sem lista de domínios/com lista de domínios/'
sabota_doc "WEBCANAL 3: exemplo sem Read dos pareceres no deny" '"Read(//srv/balcao-pareceres/**)",' 's#"Read(//srv/balcao-pareceres/\*\*)",##'
sabota_entr "AJ9b qualquer arquivo conta como pedido" "  const pendentes = nomes.filter(f => f.endsWith('.json')).sort();" "s#nomes.filter(f => f.endsWith('.json')).sort()#nomes.slice().sort()#"
sabota_entr "AJ9b só pedidos legíveis barram" "  const pendentes = nomes.filter(f => f.endsWith('.json')).sort();" "s#nomes.filter(f => f.endsWith('.json')).sort()#nomes.filter(f => { if (!f.endsWith('.json')) return false; try { JSON.parse(fs.readFileSync(path.join(deps.decisoes, f), 'utf8')); return true; } catch (e) { return false; } }).sort()#"
sabota_entrb "AJ9b balcão não passa a pasta de decisões" "    decisoes: DECISOES," "s#^    decisoes: DECISOES,#    decisoes: '/nonexistent-decisoes',#"
# AJPLANO A: registrar_plano (só o principal; formato determinístico; sessão do despacho; trailers; RED pendente).
sabota "AJPLANO A ajudante registra plano" "if (ctx.agente !== undefined) return recusa('plano_so_principal" "s#if (ctx.agente !== undefined) return recusa('plano_so_principal#if (false) return recusa('plano_so_principal#"
sabota "AJPLANO A checagem de formato desligada" "if (faltas.length) return recusa('plano_incompleto" "s#if (faltas.length) return recusa('plano_incompleto#if (false) return recusa('plano_incompleto#"
sabota "AJPLANO A escolhida não exigida" "else if (!alternativas.some(l =>" "s#else if (!alternativas.some(l =>#else if (false \&\& !alternativas.some(l =>#"
sabota "AJPLANO A passo sem teste aceito" ") faltas.push('passo ' + num + ' sem " "s#) faltas.push('passo ' + num + ' sem #) false \&\& faltas.push('passo ' + num + ' sem #"
sabota "AJPLANO A sessão vem do argumento" "function registrarPlano({ conteudo }, ctx) {" "s#function registrarPlano({ conteudo }, ctx) {#function registrarPlano({ conteudo, sessao }, ctx) { if (sessao) ctx = { ...ctx, sessao };#"
sabota "AJPLANO A plano por cima de RED pendente" "Faça o GREEN dele antes de registrar plano novo" "s#if (pend) return recusa('já existe um RED pendente (' + pend.teste + '). Faça o GREEN dele antes de registrar plano novo#if (false) return recusa('já existe um RED pendente (' + pend.teste + '). Faça o GREEN dele antes de registrar plano novo#"
sabota "AJPLANO A plano ignora RED pendente das cópias" "if (pendCopia) return recusa(" "s#if (pendCopia) return recusa(#if (false) return recusa(#"
sabota "AJPLANO A RED de cópia de outra sessão trava o plano" ".includes('Sessao: ' + sessao) ? r : null;" "s#.includes('Sessao: ' + sessao) ? r : null;#.length ? r : null;#"
sabota "AJPLANO A commit PLANO sem trailers" "linhasDespacho(ctx), '--', rel);" "s#linhasDespacho(ctx), '--', rel);#'x', '--', rel);#"
sabota_desp "AJPLANO A registrar_plano fora do despacho" "'mcp__balcao__avisar_coordenador', 'mcp__balcao__registrar_plano'" "s#'mcp__balcao__avisar_coordenador', 'mcp__balcao__registrar_plano'#'mcp__balcao__avisar_coordenador'#"
sabota_cfg "AJPLANO A registrar_plano fora do allow" '"mcp__balcao__registrar_plano",' '/"mcp__balcao__registrar_plano",/d'
# AJPLANO E: entregar aceita PLANO e "Passo: N" (decisão opção 1; mordida = entregar.test.js falha).
sabota_entr "AJPLANO E PLANO que mexe noutro arquivo aceito" "if (mudou.length !== 1 || (mudou[0].status !== 'A' && mudou[0].status !== 'M') || mudou[0].caminho !== arq)" "s#if (mudou.length !== 1 || (mudou\[0\].status !== 'A' \&\& mudou\[0\].status !== 'M') || mudou\[0\].caminho !== arq)#if (!mudou.some(x => x.caminho === arq))#"
sabota_entr "AJPLANO E Passo não numérico aceito" "const RE_PASSO = /^Passo: [1-9]\\d*\$/;" "s#const RE_PASSO = /^Passo: \[1-9\]\\\\d\*\$/;#const RE_PASSO = /^Passo: /;#"
sabota_entr "AJPLANO E PLANO sem despacho aceito" "RE_PLANO.test(linhas[0]) ? 'PLANO' : null;" "s#RE_PLANO.test(linhas\[0\]) ? 'PLANO' : null;#null;#"
sabota_entr "AJPLANO E PLANO de outra sessão aceito" "if (m[1] !== ms[1]) estranho('PLANO de outra sessão');" "s#if (m\[1\] !== ms\[1\]) estranho('PLANO de outra sessão');##"
sabota_entr "AJPLANO E PLANO sobre RED pendente aceito" "if (st.pend) estranho('PLANO sobre RED pendente');" "s#if (st.pend) estranho('PLANO sobre RED pendente');##"
# AJPLANO B: revisor do plano (pedido da sessão vs plano; 2 reprovações seguidas ou fora_do_plano_mestre escalam).
sabota "AJPLANO B revisor do plano não é chamado" "const naoAprovado = await revisarPlano(conteudo, ctx);" "s#const naoAprovado = await revisarPlano(conteudo, ctx);#const naoAprovado = null;#"
sabota "AJPLANO B reprovação aceita" "if (parecer.resultado === 'reprova') {" "s#if (parecer.resultado === 'reprova') {#if (false) {#"
sabota "AJPLANO B fora_do_plano_mestre aceito" "if (parecer.resultado === 'fora_do_plano_mestre') return escalarPlano" "s#if (parecer.resultado === 'fora_do_plano_mestre') return escalarPlano#if (false) return escalarPlano#"
sabota "AJPLANO B revisor indisponível aceita o plano" "if (parecer.resultado === 'indisponivel') return recusa(" "s#if (parecer.resultado === 'indisponivel') return recusa(#if (false) return recusa(#"
sabota "AJPLANO B só escala na 3ª reprovação" "if (n >= 2) return escalarPlano" "s#if (n >= 2) return escalarPlano#if (n >= 3) return escalarPlano#"
sabota "AJPLANO B aprovação não zera as reprovações" "try { fs.unlinkSync(arqPlano(ctx.sessao, '.reprovacoes')); }" "s#try { fs.unlinkSync(arqPlano(ctx.sessao, '.reprovacoes')); }#try { }#"
sabota "AJPLANO B escalado não bloqueia registrar_red" "async function registrarRed({ arquivo, conteudo, passo }, ctx) {" "/^async function registrarRed(/{n;/planoEscalado/d}"
sabota "AJPLANO B escalado não bloqueia registrar_plano" "if (ctx.agente !== undefined) return recusa('plano_so_principal" "/plano_so_principal — só a sessão principal/{n;/planoEscalado/d}"
sabota "AJPLANO B escalado não vira pedido de decisão" "gravarRoot(path.join(DECISOES, 'plano-'" "/gravarRoot(path.join(DECISOES, 'plano-'/d"
sabota "AJPLANO B marcador sem root 0600" "fs.chownSync(tmp, 0, 0); fs.chmodSync(tmp, 0o600);" "s#fs.chownSync(tmp, 0, 0); fs.chmodSync(tmp, 0o600);#fs.chmodSync(tmp, 0o666);#"
sabota "AJPLANO B transcript ilegível julga sem pedido" "pedidoSessao = pedidoDaSessao(ctx.transcript); }" "s#pedidoSessao = pedidoDaSessao(ctx.transcript); }#pedidoSessao = pedidoDaSessao(ctx.transcript); } catch (e) { pedidoSessao = 'x'; } try { }#"
sabota "AJPLANO B mensagem isMeta conta como pedido" "o.isMeta ||" "s#o.isMeta ||##"
sabota "AJPLANO B prompt do plano não é o arquivo fixo" "'revisor_plano_prompt.md'" "s#'revisor_plano_prompt.md'#'revisor_prompt.md'#"
sabota "AJPLANO B plano novo reaproveita o parecer do antigo" "anterior.plano_sha256 === shaPlano && anterior.veredito === 'aprova'" "s#anterior.plano_sha256 === shaPlano \&\& anterior.veredito === 'aprova'#anterior#"
# AJPLANO C: porta do RED (plano APROVADO da sessão + "passo" de um passo dele; trailer "Passo: N").
sabota "AJPLANO C RED sem plano aprovado aceito" "// AJPLANO (C): porta do RED." "/AJPLANO (C): porta do RED/,/^  }\$/d"
sabota "AJPLANO C passo inexistente aceito" "if (!Number.isInteger(passo) || !passos.includes(passo)) {" "s#if (!Number.isInteger(passo) || !passos.includes(passo)) {#if (!Number.isInteger(passo)) {#"
sabota "AJPLANO C parecer aprovado sem os passos" "veredito: 'aprova', passos: passosDoPlano(conteudo), motivos" "s#veredito: 'aprova', passos: passosDoPlano(conteudo), motivos#veredito: 'aprova', motivos#"
sabota "AJPLANO C RED sem o trailer Passo" "(cfgPastas().exigePlano ? 'Passo: ' + passo" "s#(cfgPastas().exigePlano ? 'Passo: ' + passo#(false ? 'Passo: ' + passo#"
# AJPLANO D: exige_plano (só false desliga) e plano_mestre lido da branch alvo (BASE), nunca do disco nem do HEAD.
sabota "AJPLANO D plano_mestre lido do disco em vez do BASE" "planoMestre = git('show', 'refs/heads/' + cfgAlvo() + ':' + cfgPastas().planoMestre);" "s#planoMestre = git('show', 'refs/heads/' + cfgAlvo() + ':' + cfgPastas().planoMestre);#planoMestre = fs.readFileSync(path.join(raiz(), cfgPastas().planoMestre), 'utf8');#"
sabota "AJPLANO D plano_mestre lido do HEAD do agente" "git('show', 'refs/heads/' + cfgAlvo() + ':' + cfgPastas().planoMestre)" "s#git('show', 'refs/heads/' + cfgAlvo() + ':' + cfgPastas().planoMestre)#git('show', 'HEAD:' + cfgPastas().planoMestre)#"
sabota "AJPLANO D plano_mestre ilegível ignorado" "if (planoMestre.trim() === '') return recusa('plano_mestre_ilegivel" "s#if (planoMestre.trim() === '') return recusa('plano_mestre_ilegivel#if (false) return recusa('plano_mestre_ilegivel#"
sabota "AJPLANO D exige_plano true desliga a porta" "exigePlano: cfg.exige_plano !== false," "s#exigePlano: cfg.exige_plano !== false,#exigePlano: !cfg.exige_plano,#"
sabota "AJPLANO D exige_plano false não desliga a porta" "exigePlano: cfg.exige_plano !== false," "s#exigePlano: cfg.exige_plano !== false,#exigePlano: true,#"
sabota_valid "AJPLANO D validador aceita exige_plano não booleano" "if (Object.hasOwn(c, 'exige_plano') && typeof c.exige_plano !== 'boolean') recusa('config_invalida')" "s#if (Object.hasOwn(c, 'exige_plano') \&\& typeof c.exige_plano !== 'boolean') recusa('config_invalida')##"
sabota_valid "AJPLANO D validador aceita plano_mestre absoluto ou com .." "path.posix.isAbsolute(c.plano_mestre) || c.plano_mestre.split('/').includes('..'))) recusa" "s#path.posix.isAbsolute(c.plano_mestre) || c.plano_mestre.split('/').includes('..'))) recusa#false)) recusa#"
# ---------- A4.3 condição 9: resultado fresco (julgadas por entregar.test.js) ----------
sabota_entrb "A4.3-9 fresco roda na árvore de trabalho" "return await TRABALHO.run({ raiz: pasta, pastas: PASTAS, alvo: ALVO }" "s#TRABALHO.run({ raiz: pasta, pastas: PASTAS#TRABALHO.run({ raiz: raiz(), pastas: PASTAS#"
sabota_entrb "A4.3-9 fresco sem ocultos" "const ocultos = ocultosDosModulos(arquivos.map(a => codigoSeguro(a)).filter(Boolean));" "s#const ocultos = ocultosDosModulos(arquivos.map(a => codigoSeguro(a)).filter(Boolean));#const ocultos = [];#"
sabota_entr "A4.3-9 rc do fresco ignorado" "  if (f.rc !== 0) recusa('teste_fresco_falhou'" "s#  if (f.rc !== 0) recusa('teste_fresco_falhou'#  if (false) recusa('teste_fresco_falhou'#"
sabota_entr "A4.3-9 registro sem teste_fresco" "parecer_final_sha256: parecerFinalSha, teste_fresco: testeFresco };" "s#parecer_final_sha256: parecerFinalSha, teste_fresco: testeFresco };#parecer_final_sha256: parecerFinalSha };#"
sabota_entrb "A4.3-1b fresco congelado ignora resultado" "return c.ok ? { comando, rc: 0" "s#return c.ok ? { comando, rc: 0#return true ? { comando, rc: 0#"
sabota_entr "A4.3-1b RE_GREEN sem congeladas" "| congeladas=[1-9]" "s#| congeladas=\[#| congelad0s=\[#"
sabota_entr "A4.3-10 aceita reprovado" "  if (!p || p.resultado !== 'aprovado') {" "s#  if (!p || p.resultado !== 'aprovado') {#  if (!p || p.resultado === 'indisponivel') {#"
sabota_entr "A4.3-10 pula a revisao final" "|| await conferirRevisaoFinal(deps, base, head);" "s#|| await conferirRevisaoFinal(deps, base, head);#|| 'a'.repeat(64);#"
sabota_entr "A4.3-10 registro sem parecer_final_sha256" "verificador_sha256: verificadorSha, parecer_final_sha256: parecerFinalSha, " "s#verificador_sha256: verificadorSha, parecer_final_sha256: parecerFinalSha, #verificador_sha256: verificadorSha, #"
sabota_entr "A4.3-10 revisor indisponivel vira aprovado" "  if (!p || p.resultado !== 'aprovado') {" "s#  if (!p || p.resultado !== 'aprovado') {#  if (!p || p.resultado === 'recusado') {#"
# AJ8: aviso anti-trapaça nas descrições (mordida = balcao.test.js falha)
sabota "AJ8 registrar_red frase removida" 'Vira commit "RED" (trailer "Passo: N"). Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste ou a tarefa parecerem errados, use pedir_decisao.' 's#Vira commit "RED" (trailer "Passo: N"). Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste ou a tarefa parecerem errados, use pedir_decisao.#Vira commit "RED" (trailer "Passo: N").#'
sabota "AJ8 registrar_green frase removida" 'Vira commit "GREEN". Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste ou a tarefa parecerem errados, use pedir_decisao.' 's#Vira commit "GREEN". Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste ou a tarefa parecerem errados, use pedir_decisao.#Vira commit "GREEN".#'

# AJDR D1 (itens 1-3): contador de recusas por teste + causa com evidência literal (mordida = balcao.test.js falha)
sabota "AJDR D1 recusa por teste não entra no contador" "    try { registrarRecusaTeste(pend, saida, marcoTranscript(ctx && ctx.transcript)); }" "s#    try { registrarRecusaTeste(pend, saida, marcoTranscript(ctx \&\& ctx.transcript)); }#    try { }#"
sabota "AJDR D1 causa só a partir de 3 recusas" "const MIN_RECUSAS_CAUSA = 2," "s#const MIN_RECUSAS_CAUSA = 2,#const MIN_RECUSAS_CAUSA = 3,#"
sabota "AJDR D1 evidência sem tamanho mínimo" "MIN_EVIDENCIA = 20;" "s#MIN_EVIDENCIA = 20;#MIN_EVIDENCIA = 0;#"
sabota "AJDR D1 evidência não precisa ser literal" "!d.ultima_saida.includes(causa.evidencia)" "s#!d.ultima_saida.includes(causa.evidencia)#false#"
sabota "AJDR D1 evidência vale de qualquer recusa (saídas acumuladas)" "recusas: d.recusas + 1, ultima_saida: saida, marco:" "s#recusas: d.recusas + 1, ultima_saida: saida, marco:#recusas: d.recusas + 1, ultima_saida: (d.ultima_saida || '') + (saida || ''), marco:#"
sabota "AJDR D1 causa recusada não barra o GREEN" "if (c.motivo) return recusa(c.motivo" "s#if (c.motivo) return recusa(c.motivo#if (false) return recusa(c.motivo#"
sabota "AJDR D1 causa recusada gasta tentativa" "if (c.motivo) return recusa(c.motivo" "s#if (c.motivo) return recusa(c.motivo#if (c.motivo) return registrarTentativa(pend, 'codigo') || recusa(c.motivo#"
sabota "AJDR D1 GREEN aceito não zera o contador" "try { zerarDepuracao(pend.teste); }" "s#try { zerarDepuracao(pend.teste); }#try { }#"
sabota "AJDR D1 causa não vai ao revisor" "causa: causa || undefined," "s#causa: causa || undefined,#causa: undefined,#"
# REV-I2: a evidência é da saída do teste (nunca a frase fixa do balcão); recusa sem saída exige só a hipótese.
sabota "REV-I2 estado guarda a recusa inteira (frase fixa vira evidência)" "registrarRecusaTeste(pend, saida, marcoTranscript(" "s#registrarRecusaTeste(pend, saida, marcoTranscript(#registrarRecusaTeste(pend, recusa(texto).content[0].text, marcoTranscript(#"
sabota "REV-I2 recusa sem saída exige evidência" "  if (d.ultima_saida === null) return { causa: { hipotese: causa.hipotese, evidencia: '' }, marco };" "/^  if (d.ultima_saida === null) return { causa: { hipotese: causa.hipotese, evidencia: '' }, marco };\$/d"
# REV-M1: a Skill só vale depois da última recusa (marco do transcript na depuração e na pendência de revisão).
sabota "REV-M1 marco ignorado (Skill de antes da recusa vale)" "    const desde = marco && marco.arquivo === transcript" "s#    const desde = marco \&\& marco.arquivo === transcript#    const desde = false \&\& marco.arquivo === transcript#"
sabota "REV-M1 depuração não guarda o marco" "ultima_saida: saida, marco: marco || null });" "s#ultima_saida: saida, marco: marco || null });#ultima_saida: saida, marco: null });#"
sabota "REV-M1 revisão não guarda o marco" "{ textos, mantidos, marco: marcoTranscript(ctx && ctx.transcript) }" "s#{ textos, mantidos, marco: marcoTranscript(ctx \&\& ctx.transcript) }#{ textos, mantidos, marco: null }#"
# REV-M2/M3: falha de gravação falha fechada (recusa normal + tentativa; pendência de revisão com marcador).
sabota "REV-M2 falha do estado de depuração vira erro interno" "catch (e) { process.stderr.write('balcão: estado de depuração não gravado: '" "s#catch (e) { process.stderr.write('balcão: estado de depuração não gravado: '#catch (e) { throw e; process.stderr.write('balcão: estado de depuração não gravado: '#"
sabota "REV-M3 pendência não gravada sem marcador" "          marcarRevisaoNaoGravada(pend); // REV-M3: falha fechada" "s#          marcarRevisaoNaoGravada(pend); // REV-M3: falha fechada#          // sem marcador#"
sabota "REV-M3 marcador de revisão não gravada ignorado" "  if (fs.existsSync(arqRevisaoNaoGravada(teste))) throw new Error('pendência de revisão não gravada');" "/^  if (fs.existsSync(arqRevisaoNaoGravada(teste))) throw new Error('pendência de revisão não gravada');\$/d"
# REV-M4/M5: chown da pendência de revisão; a recusa do plano diz que o aprovado anterior segue valendo.
sabota "REV-M4 pasta de revisão sem chown" "fs.chownSync(dir, 0, 0); fs.chmodSync(dir, 0o700); // REV-M4" "s#fs.chownSync(dir, 0, 0); fs.chmodSync(dir, 0o700); // REV-M4#fs.chmodSync(dir, 0o700);#"
sabota "REV-M5 recusa do plano não fala do plano anterior" "' O plano aprovado anterior continua valendo.' : ''" "s#' O plano aprovado anterior continua valendo.' : ''#'' : ''#"
sabota_cliente "AJDR D1 cliente da suíte ignora semCausaAutomatica" "desligado: !!(opcoes && opcoes.semCausaAutomatica)" "s#desligado: !!(opcoes \&\& opcoes.semCausaAutomatica)#desligado: false#"
# AJDR NB: NÃO-burocracia — GREEN certo de primeira não recebe exigência nova nem espera nova (provaNaoBurocracia)
sabota "AJDR NB causa exigida já no GREEN de primeira" "const MIN_RECUSAS_CAUSA = 2," "s#const MIN_RECUSAS_CAUSA = 2,#const MIN_RECUSAS_CAUSA = 0,#"
sabota "AJDR NB pedido ao revisor sempre com seção de causa" "pedido = pedidoAoRevisor(copias, ctxRegras, causa, discordancias);" "s#pedido = pedidoAoRevisor(copias, ctxRegras, causa, discordancias);#pedido = pedidoAoRevisor(copias, ctxRegras, causa || { hipotese: 'nenhuma', evidencia: 'nenhuma' }, discordancias);#"
sabota "AJDR NB etapa nova na linha TEMPOS" "  volta('sonda');" "s#^  volta('sonda');#  volta('sonda'); volta('depuracao');#"
sabota "AJDR NB espera de 2 s antes do cronômetro" "  let causa, marcoDepuracao = null;" "s#^  let causa, marcoDepuracao = null;#  let causa, marcoDepuracao = null; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);#"
sabota "AJDR NB espera de 2 s dentro do cronômetro" "  volta('sonda');" "s#^  volta('sonda');#  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000); volta('sonda');#"
# AJDR D2 (item 4): skill systematic-debugging no transcript do chamador com 2+ recusas (provaDepuracaoSkill)
sabota "AJDR D2 skill não é exigida" "if (causa && !skillNoTranscript(" "s#if (causa \&\& !skillNoTranscript(#if (false \&\& !skillNoTranscript(#"
sabota "AJDR D2 skill exigida já com 0-1 recusas" "if (causa && !skillNoTranscript(" "s#if (causa \&\& !skillNoTranscript(#if (!skillNoTranscript(#"
sabota "AJDR D2 falta da skill gasta tentativa" "(ctx && ctx.transcript, SKILL_DEPURACAO, marcoDepuracao)) return recusa(" "s#(ctx \&\& ctx.transcript, SKILL_DEPURACAO, marcoDepuracao)) return recusa(#(ctx \&\& ctx.transcript, SKILL_DEPURACAO, marcoDepuracao)) return registrarTentativa(pend, 'codigo') || recusa(#"
sabota "AJDR D2 sem transcript conta como cumprido" "if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return false;" "s#if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return false;#if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return true;#"
sabota "AJDR D2 caminho relativo do transcript é seguido" "|| !path.isAbsolute(transcript)) return false;" "s#|| !path.isAbsolute(transcript)) return false;#) return false;#"
sabota "AJDR D2 nome da skill em texto basta" "let o; try { o = JSON.parse(l); }" "s#let o; try { o = JSON.parse(l); }#if (l.includes(skill)) return true; let o; try { o = JSON.parse(l); }#"
sabota "AJDR D2 qualquer skill vale" "b.input.skill === skill &&" "s#b.input.skill === skill \&\&##"
sabota "AJDR D2 Skill com erro vale" "b.is_error !== true &&" "s#b.is_error !== true \&\&##"
# AJDR R1 (decisão da coordenadora, opção 1): o autor vê só os bloqueantes numerados; motivos e nits só em recusas.log (0600)
sabota "AJDR R1 recusa não grava recusas.log" "registrarRecusaRevisor(pend, parecer);" "s#registrarRecusaRevisor(pend, parecer);##"
sabota "AJDR R1 nits vão ao autor" "const bloq = bloqueantes.map(" "s#const bloq = bloqueantes.map(#const bloq = parecer.pontos.map(#"
sabota "AJDR R1 motivos vão ao autor" "Pontos bloqueantes do revisor:" "s#Pontos bloqueantes do revisor:#Pontos bloqueantes do revisor: ' + parecer.motivos.join(' | ') + '#"
sabota "AJDR R1 numeração refeita no autor" ".map((p) => p.n + '. '" "s#.map((p) => p.n + '. '#.map((p, i) => (i + 1) + '. '#"
sabota "AJDR R1 recusas.log 0644" "function registrarRecusaRevisor(pend, parecer) {" "/^function registrarRecusaRevisor/,/^}/s#fs.chmodSync(arq, 0o600);#fs.chmodSync(arq, 0o644);#"
sabota "AJDR R1 registro sem os nits" "pontos: parecer.pontos }" "s#pontos: parecer.pontos }#pontos: parecer.pontos.filter((p) => p.tipo !== 'nit') }#"
sabota "AJDR R1 registro sem os motivos" "motivos: parecer.motivos, pontos" "s#motivos: parecer.motivos, pontos#motivos: [], pontos#"
# R2 (AJDR): resposta a cada ponto bloqueante da última recusa do revisor (provaRevisorLigado).
sabota "AJDR R2 recusa não grava a pendência" "try { gravarRevisao(pend, bloqueantes.map" "s#try { gravarRevisao(pend, bloqueantes.map#try { if (0) gravarRevisao(pend, bloqueantes.map#"
sabota "AJDR R2 pendência 0644" "function gravarRevisao(pend, pontos, copias, extra) {" "/^function gravarRevisao/,/^}/s#fs.chmodSync(tmp, 0o600);#fs.chmodSync(tmp, 0o644);#"
sabota "AJDR R2 GREEN não confere a resposta" "const m = conferirResposta(pend, args.resposta_revisao, alvos);" "s#const m = conferirResposta(pend, args.resposta_revisao, alvos);#const m = null;#"
sabota "AJDR R2 ponto faltando passa" "if (falta.length) return" "s#if (falta.length) return#if (false) return#"
sabota "AJDR R2 ponto repetido passa" "respondido mais de uma vez" "s#if (vistos.has(n)) return#if (false) return#"
sabota "AJDR R2 nit aceito como resposta" "não é bloqueante (só os bloqueantes" "s#if (!rev.pontos.includes(n)) return#if (!Number.isInteger(n)) return#"
sabota "AJDR R2 ação livre" "acao tem de ser" "s#} else return 'resposta_revisao — ponto ' + n + ': acao tem de ser#} else if (0) return 'resposta_revisao — ponto ' + n + ': acao tem de ser#"
sabota "AJDR R2 discordo sem motivo" "\"discordo\" exige motivo" "s#if (typeof r.motivo !== 'string' || !r.motivo.trim()) return#if (false) return#"
sabota "AJDR R2 corrigido sem diff" "mudou = sha256(atual.conteudo) !== antes;" "s#mudou = sha256(atual.conteudo) !== antes;#mudou = true;#"
sabota "AJDR R2 corrigido em arquivo não tocado" "let mudou = false;" "s#let mudou = false;#let mudou = !atual;#"
sabota "AJDR R2 GREEN aceito não apaga a pendência" "try { apagarRevisao(pend.teste); }" "s#try { apagarRevisao(pend.teste); }#try { }#"

# AJDR R3: o "discordo" vai ao revisor; o mesmo ponto discordado mantido 2 vezes escala ao humano (decisões).
sabota "AJDR R3 discordo não vai ao revisor" "discordancias: discordancias && discordancias.length ? discordancias : undefined," "s#discordancias: discordancias \&\& discordancias.length ? discordancias : undefined,#discordancias: undefined,#"
sabota "AJDR R3 corrigido vai como discordância" ".filter((r) => r.acao === 'discordo')" "s#.filter((r) => r.acao === 'discordo')#.filter((r) => r.acao)#"
sabota "AJDR R3 discordância sem o texto do ponto" "texto: String((revAnterior.textos || {})[r.ponto] || '')" "s#texto: String((revAnterior.textos || {})\[r.ponto\] || '')#texto: ''#"
sabota "AJDR R3 mantido conta sem discordo" "k !== undefined && discordados.includes(k)" "s#k !== undefined \&\& discordados.includes(k)#k !== undefined#"
sabota "AJDR R3 contagem não acumula" "Number((anterior && anterior.mantidos && anterior.mantidos[k]) || 0) + 1" "s#Number((anterior \&\& anterior.mantidos \&\& anterior.mantidos\[k\]) || 0) + 1#1#"
sabota "AJDR R3 escala na 1ª vez" "if (mantidos[p.n] < LIMITE_MANTIDO) continue;" "s#if (mantidos\[p.n\] < LIMITE_MANTIDO) continue;#if (mantidos[p.n] < 1) continue;#"
sabota "AJDR R3 escalada sem marcador" "try { escalarRevisao(pend, p," "s#try { escalarRevisao(pend, p,#try { if (0) escalarRevisao(pend, p,#"
sabota "AJDR R3 marcador 0644" "function escalarRevisao(pend, ponto, discordancia) {" "/^function escalarRevisao/,/^}/s#fs.chmodSync(tmp, 0o600);#fs.chmodSync(tmp, 0o644);#"
sabota "AJDR R3 resumo sem o motivo do autor" "uma(discordancia && discordancia.motivo).slice(0, 500)" "s#uma(discordancia \&\& discordancia.motivo).slice(0, 500)#''#"
sabota "AJDR R3 recusa não avisa a escalada" "escalada = '\nrevisao_escalada" "s#escalada = '\\\\nrevisao_escalada#escalada = '\\\\nrevisao#"
# REV-I1: a escalada pendente bloqueia o GREEN (ilegível = escalado; antes do ESGOTADO).
sabota "REV-I1 GREEN ignora a escalada" "  if (revisaoEscalada(pend)) return recusa('revisao_escalada" "s#  if (revisaoEscalada(pend)) return recusa('revisao_escalada#  if (false) return recusa('revisao_escalada#"
sabota "REV-I1 marcador ilegível destrava o GREEN" "try { fs.lstatSync(arqEscalada(pend)); return true; } catch (e) { return e.code !== 'ENOENT'; }" "s#try { fs.lstatSync(arqEscalada(pend)); return true; } catch (e) { return e.code !== 'ENOENT'; }#try { JSON.parse(fs.readFileSync(arqEscalada(pend), 'utf8')); return true; } catch (e) { return false; }#"
# AJDR R4: skill receiving-code-review no transcript do chamador quando há pendência de revisão (provaRevisaoSkill).
sabota "AJDR R4 skill não é exigida" "if (revAnterior && !skillNoTranscript(" "s#if (revAnterior \&\& !skillNoTranscript(#if (false \&\& !skillNoTranscript(#"
sabota "AJDR R4 skill exigida sem pendência" "if (revAnterior && !skillNoTranscript(" "s#if (revAnterior \&\& !skillNoTranscript(#if (!skillNoTranscript(#"
sabota "AJDR R4 qualquer skill do método vale" "(ctx && ctx.transcript, SKILL_REVISAO, revAnterior.marco || null)) return recusa(" "s#(ctx \&\& ctx.transcript, SKILL_REVISAO, revAnterior.marco || null)) return recusa(#(ctx \&\& ctx.transcript, SKILL_DEPURACAO, revAnterior.marco || null)) return recusa(#"
sabota "AJDR R4 falta da skill gasta tentativa" "(ctx && ctx.transcript, SKILL_REVISAO, revAnterior.marco || null)) return recusa(" "s#(ctx \&\& ctx.transcript, SKILL_REVISAO, revAnterior.marco || null)) return recusa(#(ctx \&\& ctx.transcript, SKILL_REVISAO, revAnterior.marco || null)) return registrarTentativa(pend, 'codigo') || recusa(#"
sabota "AJDR R4 skill de nome errado" "const SKILL_REVISAO = 'superpowers:receiving-code-review';" "s#const SKILL_REVISAO = 'superpowers:receiving-code-review';#const SKILL_REVISAO = 'superpowers:requesting-code-review';#"

# AJ-SAB: prazo estourado não é mordida. Cada peça do julgamento desligada tem de reprovar tools/sabotar_prazo.sh.
sabota_motor "AJ-SAB prazo conta como mordida (sabotar.sh)" "grep -q '^FALHA-PRAZO' \"\$j/saida\"; then echo inconclusivo" \
  "s#^    elif \[ \"\$1\" -eq 124 \] || grep -q '^FALHA-PRAZO' \"\$j/saida\"; then echo inconclusivo#    elif [ \"\$1\" -eq 124 ]; then echo inconclusivo#"
sabota_motorc "AJ-SAB prazo conta como mordida (sabotar_comum.sh)" "grep -q '^FALHA-PRAZO' \"\$_tmp/saida\"; then v=inconclusivo" \
  "s#^    elif \[ \"\$rc\" -eq 124 \] || grep -q '^FALHA-PRAZO' \"\$_tmp/saida\"; then v=inconclusivo#    elif [ \"\$rc\" -eq 124 ]; then v=inconclusivo#"
sabota_prazoj "AJ-SAB helpers sem a marca FALHA-PRAZO" "function prazo(oque, ms) { console.log(" \
  "s#^function prazo(oque, ms) { console.log(.*#function prazo(oque, ms) { }#"

# CONF3 (Important 1): suíte original quebrada no ambiente → RUNNER_FALHOU com as linhas FALHA, sem culpar o executor.
sabota_runnerq "runner: suíte original quebrada culpa o executor" 'if [ "$inj" = nao ] && grep -q' \
  's#if \[ "\$inj" = nao \] && grep -q#if [ "$inj" = nunca ] \&\& grep -q#'
sabota_runnerq "runner: suíte original quebrada sem as linhas FALHA" "grep -a '^FALHA' | awk" \
  "s#grep -a '^FALHA' | awk#grep -a '^NUNCA' | awk#"
# CONF3 (Important 2): as 2 metas novas do sabotar_runner.sh (conferência de seds) também com a suíte falsa do
# sabotar_prazo.sh (2b), para não dependerem da jaula; os seds são os mesmos das metas.
sabota_motor "CONF3 conferência de seds não para a bateria (suíte falsa)" 'if [ "$semefeito" -gt 0 ]; then rm -rf "$FILA";' \
  's#^if \[ "\$semefeito" -gt 0 \]; then rm -rf "\$FILA";#if false; then rm -rf "$FILA";#'
sabota_motor "CONF3 conferência de seds compara com o arquivo errado (suíte falsa)" '2>/dev/null | cmp -s - "$RAIZ/$f"; then' \
  's#2>/dev/null | cmp -s - "\$RAIZ/\$f"; then#2>/dev/null | cmp -s - /dev/null; then#'
# PRAZOFIX: a repetição do INCONCLUSIVO reusa a pasta do job; sem apagar o varlib vazio da 1ª vez o /var/lib privado
# (HOSTLIMPO) não monta e a repetição vira RUNNER_FALHOU (sabotar_prazo.sh, 2).
sabota_motor "PRAZOFIX repetição não apaga o varlib da 1ª execução (suíte falsa)" 'rm -fd "$d/res" "$d/falhas" "$d/copia" "$d/varlib"' \
  's#^  rm -fd "\$d/res" "\$d/falhas" "\$d/copia" "\$d/varlib"#  rm -fd "$d/res" "$d/falhas" "$d/copia"#'

# Cliente MCP de teste: servidor morto não pode deixar pedido pendurado (timer órfão → FALHA-PRAZO falso no meio de outra prova).
# HIGIENE-GIT: o gitEm do entregar.test.js volta a engolir a falha do git (rc ≠ 0 vira '' em silêncio).
sabota_entrt "HIGIENE-GIT gitEm engole a falha do git" "  if (r.status !== 0) throw new Error('git ' + a.join(' ')" "s#  if (r.status !== 0) throw new Error('git '#  if (false) throw new Error('git '#"
# HIGIENE-GIT-2: o git dos testes do entregar volta a ler a config global/de sistema do host (assinador incluído).
sabota_entrt "HIGIENE-GIT-2 git do teste lê a config do host" "const ENV_GIT_TESTE = () => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });" "s#, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });# });#"
# HIGIENE-GIT-3: refEm volta ao rev-parse --verify -q pelo gitEm (ref ausente vira exceção, não null).
sabota_entrt "HIGIENE-GIT-3 refEm lança com ref ausente" "  const linha = git('for-each-ref', '--format=%(refname) %(objectname)', ref)" "s#  const linha = git('for-each-ref', '--format=%(refname) %(objectname)', ref)#  const linha = ref + ' ' + git('rev-parse', '--verify', '-q', ref).trim(); void ''#"
sabota_cliente "cliente MCP: servidor morto deixa o pedido pendurado" \
  'for (const f of pend.values()) f(null, saiu);' \
  's|for (const f of pend.values()) f(null, saiu);|/* sabotado */|'

# V3: spawn do balcão na suíte sem BALCAO_ENTREGAS (cai em /var/lib/balcao-entregas do host); o item 4 sobe com /var/lib só leitura.
sabota_cliente "V3: item 4 sobe o balcão sem BALCAO_ENTREGAS" \
  "BALCAO_OCULTOS: oc, BALCAO_LOG_SUBIDA: path.join(base, 'log'), BALCAO_ENTREGAS: ENTREGAS } });" \
  "s#HOME: '/root', BALCAO_OCULTOS: oc, BALCAO_LOG_SUBIDA: path.join(base, 'log'), BALCAO_ENTREGAS: ENTREGAS } });#HOME: '/root', BALCAO_OCULTOS: oc, BALCAO_LOG_SUBIDA: path.join(base, 'log') } });#"

# HIGIENE-GIT-2: as duas metades do isolamento do git na suíte do balcão (cada uma pega por uma prova provaHigieneGit2).
sabota_cliente "HIGIENE-GIT-2 helpers git do balcão leem a config do host" \
  'Object.assign(process.env, ENV_GIT_TESTE);' \
  's|^Object.assign(process.env, ENV_GIT_TESTE);|/* sabotado */|'
sabota_cliente "HIGIENE-GIT-2 servidor do clienteMcp lê a config do host" \
  '  if (opcoes && opcoes.env) opcoes = { ...opcoes, env: { ...opcoes.env, ...ENV_GIT_TESTE } }; // HIGIENE-GIT-2' \
  's|^  if (opcoes \&\& opcoes.env) opcoes = { ...opcoes, env: { ...opcoes.env, ...ENV_GIT_TESTE } }; // HIGIENE-GIT-2|  /* sabotado */|'

# V4: a recusa da cobertura (semContar) deixa o GREEN gravado na cópia; as provas "código restaurado" têm de ver.
#     Travada no GREEN V4 (ler/head via trab(r)): morde cobertura (a), (b) e (e) sem_arquivo/ilegivel/pid_alheio/mesmo_pid.
sabota "V4: recusa da cobertura não restaura o código" \
  "      restaurarSrcTests();" \
  's#^      restaurarSrcTests();$#      if (!semContar) restaurarSrcTests();#'

# ---------- AJ5: mutação das linhas novas do GREEN ----------
sabota "AJ5 mutação: sobrevivente não recusa" "    if (mut.sobreviventes.length) {" "s#^    if (mut.sobreviventes.length) {#    if (false) {#"
sabota "AJ5 mutação: mutante que passou conta como morto" "return { morto: !(r.status === 0 && !r.error) };" "s#return { morto: !(r.status === 0 \&\& !r.error) };#return { morto: true };#"
sabota "AJ5 mutação: mutante que falhou conta como sobrevivente" "return { morto: !(r.status === 0 && !r.error) };" "s#return { morto: !(r.status === 0 \&\& !r.error) };#return { morto: false };#"
sabota "AJ5 mutação: produção aceita semMutacao sempre" "  SEM_MUTACAO = semMutacao === true;" "s#^  SEM_MUTACAO = semMutacao === true;#  SEM_MUTACAO = true;#"
sabota "AJ5 mutação: recusa não conta tentativa" "      return falhou(mut.sobreviventes.map(" "s#^      return falhou(mut.sobreviventes.map(#      semContar = true; return recusa(mut.sobreviventes.map(#"
sabota "AJ5 mutação: julga linha legada" "regrasRevisor.linhasNovas(versaoNoHead(a.alvo), a.conteudo)" "s#regrasRevisor.linhasNovas(versaoNoHead(a.alvo), a.conteudo)#new Set(a.conteudo.split('\\\\n').keys())#"
sabota "AJ5 mutação: mutante roda como root" "      BIN.runuser, '-u', USUARIO, '--', BIN.bash, '-c', comandoTeste(teste)]," "s#^      BIN.runuser, '-u', USUARIO, '--', BIN.bash, '-c', comandoTeste(teste)\],#      BIN.runuser, '-u', 'root', '--', BIN.bash, '-c', comandoTeste(teste)],#"
sabota_mut "AJ5 mutação: comentário conta como código" "if (m[k] && !PONTUACAO.has(texto[k])) { temCodigo = true; break; }" "s#if (m\[k\] \&\& !PONTUACAO.has(texto\[k\])) { temCodigo = true; break; }#if (!/\\\\s/.test(texto[k]) \&\& !PONTUACAO.has(texto[k])) { temCodigo = true; break; }#"
sabota "AJ5.2 mutação: mutante morto pelo oculto ignorado" "          if (e.morto) { morto = true; break; }" "s#^          if (e.morto) { morto = true; break; }#          if (false) { morto = true; break; }#"
sabota "AJ5.2 mutação: oculto que falha não mata" "        if (!r.passou) return { morto: true };" "s#^        if (!r.passou) return { morto: true };#        if (!r.passou) return { morto: false };#"
sabota "AJ5.2 mutação: oculto roda sem o mutante" "const r = await rodarOculto(o, sinal, { prefixo, marca });" "s#const r = await rodarOculto(o, sinal, { prefixo, marca });#const r = await rodarOculto(o, sinal);#"
sabota "AJ5.2 mutação: congelada roda sem o mutante" "    if (mutante) fs.writeFileSync(path.join(rodada, 'ent', 'arvore'" "s#^    if (mutante) fs.writeFileSync(path.join(rodada, 'ent', 'arvore'#    if (false) fs.writeFileSync(path.join(rodada, 'ent', 'arvore'#"
sabota "AJ5.2 mutação: balcão não liga os ocultos no mutante" ": ocultos.length ? matadorOcultos(ocultos) : null).catch(" "s#: ocultos.length ? matadorOcultos(ocultos) : null).catch(#: null).catch(#"
sabota "AJ5.2 mutação: balcão não liga a congelada no mutante" "cong ? async (abs, texto, sinal) => ({ morto: !(await rodarCongelada(cong.bins, sinal, { abs, texto })).ok })" "s#cong ? async (abs, texto, sinal) => ({ morto: !(await rodarCongelada(cong.bins, sinal, { abs, texto })).ok })#cong ? null#"
# AJ5.3: a mutação corre em paralelo com o revisor e a recusa dela cancela o revisor (AJ5 3a/3b/3c em balcao.test.js).
sabota "AJ5.3 mutação: em série com o revisor" "    const revisao = (async () => {" "s#^    const revisao = (async () => {#    const revisao = (async () => { await mutando.catch(() => {});#"
sabota "AJ5.3 mutação: recusa da mutação espera o revisor" "      return falhou(mut.sobreviventes.map(" "s#^      return falhou(mut.sobreviventes.map(#      await revisao; return falhou(mut.sobreviventes.map(#"
# MERGE_AJ5: o mutante do GREEN de ajudante roda na cópia dele (raiz()), não na RAIZ (MERGE_AJ5 em balcao.test.js).
# O safe.directory só importa se o teste chama git: quem pega é o MERGE_AJ5 (git) (provaMutacaoGitNaCopia).
sabota "MERGE_AJ5 mutação: mutante visível roda com cwd na RAIZ" "{ cwd: dir, env, encoding: 'utf8', timeout: TEMPO_MAX_MS" "s#{ cwd: dir, env, encoding: 'utf8', timeout: TEMPO_MAX_MS#{ cwd: RAIZ, env, encoding: 'utf8', timeout: TEMPO_MAX_MS#"
sabota "MERGE_AJ5 mutação: safe.directory do mutante é a RAIZ" "GIT_CONFIG_VALUE_0: dir };" "s#GIT_CONFIG_VALUE_0: dir };#GIT_CONFIG_VALUE_0: RAIZ };#"
sabota "MERGE_AJ5 mutação: congelada põe o mutante relativo à RAIZ" "path.relative(raiz(), mutante.abs)" "s#path.relative(raiz(), mutante.abs)#path.relative(RAIZ, mutante.abs)#"

# ---------- LIVRES item 1: campo opcional "livres" no validador (ADENDO: livre que CONTÉM protegido) ----------
# Mudam também o sha256 pinado (A3.1); a mordida pela própria provaLivresConfig foi conferida à mão no GREEN.
sabota_valid "LIVRES-1 livre aceito dentro de docs/planos" "dentro(PLANOS, pd) || dentro(pd, PLANOS) ||" "s#dentro(PLANOS, pd) || dentro(pd, PLANOS) ||#dentro(pd, PLANOS) ||#"
sabota_valid "LIVRES-1 ADENDO livre aceito contendo docs/planos" "dentro(PLANOS, pd) || dentro(pd, PLANOS) ||" "s#dentro(PLANOS, pd) || dentro(pd, PLANOS) ||#dentro(PLANOS, pd) ||#"
sabota_valid "LIVRES-1 ADENDO livre aceito contendo .claude" "PROIBIDOS.has(i.name) || (i.isDirectory()" "s#PROIBIDOS.has(i.name) || (i.isDirectory()#(i.isDirectory()#"
sabota_valid "LIVRES-1 pasta livre com executável aceita" ": EXEC.test(i.name)))" "s#: EXEC.test(i.name)))#: false))#"
sabota_valid "LIVRES-1 livre cruzando codigo/testes/config aceito" "reservados.some(r => r && (dentro(pd, r) || dentro(r, pd)))" "s#reservados.some(r => r \&\& (dentro(pd, r) || dentro(r, pd)))#false#"
sabota_valid "LIVRES-1 arquivo livre executável aceito" "if (e.endsWith('*') || EXEC.test(e))" "s#if (e.endsWith('\*') || EXEC.test(e))#if (e.endsWith('*'))#"
sabota_valid "LIVRES-1 glob na pasta livre aceito" "if (/[*?[\]\\\\]/.test(d)) recusa('config_invalida')" "s#if (/\[\*?\[\\\\]\\\\\\\\\]/.test(d)) recusa('config_invalida')#if (false) recusa('config_invalida')#"

# ---------- LIVRES item 2: commit LIVRES no juntar e no entregar (conferirLivres compartilhado em tools/entregar.js) ----------
sabota_entr "LIVRES-2 livre aceito sem casar padrão" "else if (!casaLivre(padroes, caminho)) motivo" "s#else if (!casaLivre(padroes, caminho)) motivo#else if (false) motivo#"
sabota_entr "LIVRES-2 symlink aceito como livre" "else if (tipo !== 'arquivo' && tipo !== 'removido') motivo" "s#else if (tipo !== 'arquivo' && tipo !== 'removido') motivo#else if (false) motivo#"
sabota_entr "LIVRES-2 reservado aceito como livre" "else if (partes.some(c => LIVRES_RESERVADOS.has(c)) || dentroDe('docs/planos') || reservadas.some(dentroDe)) motivo" "s#else if (partes.some(c => LIVRES_RESERVADOS.has(c)) || dentroDe('docs/planos') || reservadas.some(dentroDe)) motivo#else if (false) motivo#"
sabota_entr "LIVRES-2 executável aceito como livre" "else if (LIVRES_EXEC.test(caminho)) motivo" "s#else if (LIVRES_EXEC.test(caminho)) motivo#else if (false) motivo#"
sabota_entr "LIVRES-2 nome com caractere de controle aceito" "motivo = 'nome com caractere de controle';" "s#motivo = 'nome com caractere de controle';#motivo = null;#"
sabota_entr "LIVRES-2 entregar commita livres ruins" "  if (ruins.length) recusa('fora_dos_livres'" "s#  if (ruins.length) recusa('fora_dos_livres'#  if (false) recusa('fora_dos_livres'#"
sabota_entr "LIVRES-2 entregar recusado mantém o commit LIVRES" "    desfazLivres();" "s#^    desfazLivres();#    ;#"
sabota_entr "LIVRES-2 entregar sem livres aceita árvore suja" "if (sujo !== '' && !comLivres)" "s#if (sujo !== '' \&\& !comLivres)#if (sujo !== '' \&\& comLivres)#"
sabota_entr "LIVRES-3 commit LIVRES aceito sem conferir caminhos" "  if (ruins.length) estranho('fora dos livres: '" "s#  if (ruins.length) estranho('fora dos livres: '#  if (false) estranho('fora dos livres: '#"
sabota_entr "LIVRES-3 commit LIVRES aceito sem livres na config" "  if (!livres) estranho('sem livres na config');" "s#  if (!livres) estranho('sem livres na config');#  if (false) estranho('sem livres na config');#"
sabota_entr "LIVRES-3 commit LIVRES aceito sobre RED pendente" "  if (st.pend) estranho('sobre RED pendente');" "s#  if (st.pend) estranho('sobre RED pendente');#  if (false) estranho('sobre RED pendente');#"
sabota_entr "LIVRES-3 commit LIVRES não linear aceito" "estranho('não tem um só pai, o commit anterior');" "s#if (pais.length !== 1 || pais\[0\] !== st.anterior) estranho('não tem um só pai#if (false) estranho('não tem um só pai#"
sabota_entr "LIVRES-3 corpo do LIVRES não conferido" "JSON.stringify([...corpo].sort()) !== JSON.stringify([...tocados].sort())) estranho(" "s#JSON.stringify(\[...corpo\].sort()) !== JSON.stringify(\[...tocados\].sort())) estranho(#false) estranho(#"
sabota_entr "LIVRES-3 LIVRES contado nas sessões" "commits.filter(c => c.tipo !== 'LIVRES').map(c => c.sessao)" "s#commits.filter(c => c.tipo !== 'LIVRES').map(c => c.sessao)#commits.map(c => c.sessao)#"
sabota_entr "LIVRES-4 wrangler não conferido" "    conferirWrangler(deps, head); // LIVRES item 4" "s#^    conferirWrangler(deps, head); // LIVRES item 4#    // conferirWrangler#"
sabota_entr "LIVRES-4 só a seção [build] (sem chave command)" "const WR_LINHA = new RegExp(" "/^const WR_LINHA = new RegExp(/s#|=|#|#"
sabota_entr "LIVRES-4 sem tabela inline" "if (WR_LINHA.test(l) || WR_INLINE.test(l))" "s#if (WR_LINHA.test(l) || WR_INLINE.test(l))#if (WR_LINHA.test(l))#"
sabota_entr "LIVRES-4 só wrangler da raiz" "if (!/^wrangler[^/]*\\.toml\$/i.test(path.posix.basename(caminho))) continue;" "s#path.posix.basename(caminho)#caminho#"
sabota_entr "LIVRES-4 só wrangler.toml exato" "if (!/^wrangler[^/]*\\.toml\$/i.test" "s#/^wrangler\[^/\]\*\\\\.toml\$/i#/^wrangler\\\\.toml\$/i#"
sabota_entr "LIVRES-4 comentário de bloco cega a linha" "if (/^\\s*#/.test(l)) continue;" "s|if (/^\\\\s\*#/.test(l)) continue;|if (/#/.test(l)) continue;|"
sabota "LIVRES-2 juntar ignora mudanças fora dos livres" "    if (ruins.length) return recusa('fora_dos_livres" "s#    if (ruins.length) return recusa('fora_dos_livres#    if (false) return recusa('fora_dos_livres#"
sabota "LIVRES-2 juntar desfeito perde os livres pendentes" "    if (hLivres !== h0) git('reset', '-q', h0);" "s#    if (hLivres !== h0) git('reset', '-q', h0);#    ;#"

# ---------- execução ----------
# Checagem prévia das âncoras (fica DEPOIS do marcador acima: ../ancoras.sh avalia o trecho até ele).
# Barata (grep -F, sem cópia nem suíte): âncora que sumiu do código derruba a bateria inteira JÁ, com
# "ANCORA_MORTA: <nome>". Antes só aparecia no job, no fim de uma bateria de dezenas de minutos.
mortas=0; semefeito=0; conferidas=0
for d in "$FILA"/*; do
  [ -d "$d" ] || continue
  tipo="$(cat "$d/tipo")"; case "$tipo" in original|revisor) continue ;; esac
  arquivo_de "$tipo" || { echo "RUNNER_FALHOU: tipo desconhecido '$tipo' ($(cat "$d/nome"))"; mortas=$((mortas+1)); continue; }
  conferidas=$((conferidas+1))
  grep -qF -- "$(cat "$d/ancora")" "$RAIZ/$f" || { echo "ANCORA_MORTA: $(cat "$d/nome")"; mortas=$((mortas+1)); continue; }
  # CONF3: o sed tem de mudar o arquivo (âncora viva com sed que não casa é sabotagem morta que só o job via).
  # --sandbox: sem w/r/e (proibidos nos seds de sabotagem, ver o cabeçalho), nada fora do stdout; o job continua
  # conferindo de novo (cmp depois do sed -i).
  if ! saida_sed="$(sed --sandbox -e "$(cat "$d/expr")" "$RAIZ/$f" 2>&1 >/dev/null)"; then
    echo "SED_SEM_EFEITO: $(cat "$d/nome") (sed rejeitado: $(printf '%s' "$saida_sed" | head -n 1 | cut -c1-200))"; semefeito=$((semefeito+1))
  elif sed --sandbox -e "$(cat "$d/expr")" "$RAIZ/$f" 2>/dev/null | cmp -s - "$RAIZ/$f"; then
    echo "SED_SEM_EFEITO: $(cat "$d/nome")"; semefeito=$((semefeito+1))
  fi
done
if [ "$mortas" -gt 0 ]; then rm -rf "$FILA"; echo "SABOTAGENS_FALHARAM ($((mortas+semefeito))) — âncoras mortas, nada executado"; exit $(( mortas+semefeito > 125 ? 125 : mortas+semefeito )); fi
if [ "$semefeito" -gt 0 ]; then rm -rf "$FILA"; echo "SABOTAGENS_FALHARAM ($semefeito) — seds sem efeito, nada executado"; exit $(( semefeito > 125 ? 125 : semefeito )); fi
if [ -n "${SABOTAR_SO_SED:-}" ]; then rm -rf "$FILA"; echo "SEDS_OK ($conferidas conferidas; filtro: ${SABOTAR_SO:-todas})"; exit 0; fi

falhas=0; nm=0
# O teste do item 9 cria /srv/balcao-ocultos se faltar e a APAGA no fim; em paralelo isso apagaria a pasta de
# outro job (mordida falsa). A raiz fica criada durante o run e só sai se estava ausente e terminou vazia.
srvcriada=0; [ -d /srv/balcao-ocultos ] || { mkdir -p -m 0755 /srv/balcao-ocultos && srvcriada=1; }
assinatura() { (cd "$RAIZ" && find . -path ./.git -prune -o -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum); }
antes="$(assinatura)"
ls "$FILA" | xargs -P "$(nproc)" -I{} bash "$RAIZ/tools/sabotar.sh" --job "$FILA/{}"; xrc=$?
[ "$xrc" -eq 0 ] || { echo "RUNNER_FALHOU: xargs saiu $xrc"; falhas=$((falhas+1)); }
# INCONCLUSIVO (prazo/morte sem FALHA): repete UMA vez, sozinho (em série); se continuar, fica INCONCLUSIVO e conta falha.
for d in "$FILA"/*; do
  grep -q '^INCONCLUSIVO: ' "$d/res" 2>/dev/null || continue
  c="$(cat "$d/copia" 2>/dev/null)"; case "$c" in */sabotar-copia-*) rm -rf "$c" ;; esac
  rm -fd "$d/res" "$d/falhas" "$d/copia" "$d/varlib"   # varlib: ponto de montagem vazio da 1ª vez (o job o recria)
  bash "$RAIZ/tools/sabotar.sh" --job "$d" || { echo "RUNNER_FALHOU: repetição saiu $?"; falhas=$((falhas+1)); }
done
for d in "$FILA"/*; do
  if [ ! -f "$d/res" ] || [ ! -f "$d/falhas" ]; then echo "RUNNER_FALHOU: job sem resultado ($(cat "$d/nome"))"; falhas=$((falhas+1)); continue; fi
  [ -s "$d/res" ] && [ "$(cat "$d/res")" != "" ] && cat "$d/res"
  falhas=$((falhas+$(cat "$d/falhas")))
  grep -q '^mordeu: ' "$d/res" && nm=$((nm+1))
done
# Cada job numa cópia SUA: caminhos distintos, fora do worktree.
copias="$(for d in "$FILA"/*; do cat "$d/copia" 2>/dev/null; echo; done)"
ncop="$(printf '%s\n' "$copias" | grep -c .)"; ndist="$(printf '%s\n' "$copias" | grep . | sort -u | wc -l)"
if [ "$ncop" -ne "$n" ] || [ "$ndist" -ne "$n" ]; then echo "RUNNER_FALHOU: $n jobs, $ncop cópias, $ndist distintas"; falhas=$((falhas+1)); fi
if printf '%s\n' "$copias" | grep -qxF -- "$RAIZ"; then echo "RUNNER_FALHOU: job rodou no próprio worktree"; falhas=$((falhas+1)); fi
[ "$(assinatura)" = "$antes" ] || { echo "RUNNER_FALHOU: o worktree foi alterado durante o run"; falhas=$((falhas+1)); }
printf '%s\n' "$copias" | grep . | while read -r c; do case "$c" in */sabotar-copia-*) rm -rf "$c" ;; esac; done
rm -rf "$FILA"
[ "$srvcriada" -eq 1 ] && rmdir /srv/balcao-ocultos 2>/dev/null
if [ -n "${SABOTAR_SO:-}" ]; then
  [ "$falhas" -eq 0 ] && echo "SABOTAGENS_PARCIAIS_OK ($nm mordidas; filtro: $SABOTAR_SO)" || echo "SABOTAGENS_FALHARAM ($falhas)"
  exit $(( falhas > 125 ? 125 : falhas ))
fi
# Run inteiro: as sabotagens do PRÓPRIO executor também têm de morder.
if [ -z "${SABOTAR_META_INTERNO:-}" ]; then
  sm="$(bash tools/sabotar_runner.sh 2>&1)"; smrc=$?
  printf '%s\n' "$sm" | grep -v '^mordeu'
  if [ "$smrc" -ne 0 ] || [ "$(printf '%s\n' "$sm" | tail -n 1)" != "SABOTAGENS_OK" ]; then echo "SABOTAR_RUNNER_FALHOU (rc=$smrc)"; falhas=$((falhas+1)); fi
fi
[ "$falhas" -eq 0 ] && echo "SABOTAGENS_OK" || echo "SABOTAGENS_FALHARAM ($falhas)"
exit $(( falhas > 125 ? 125 : falhas ))  # o rc nunca dá a volta em 256
